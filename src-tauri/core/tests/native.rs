use disk_core::{scan, Metric, Query};
use std::{
    fs::{self, File},
    sync::atomic::{AtomicBool, Ordering},
};
use tempfile::tempdir;

#[test]
fn real_allocation_links_scope_and_changed_target() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    fs::create_dir(base.join("B")).unwrap();
    fs::create_dir(base.join("A")).unwrap();
    let a = base.join("A").join("big.dat");
    let b = base.join("B").join("shared.dat");
    let buffered = vec![1u8; 65_536];
    fs::write(&b, &buffered).unwrap();
    fs::hard_link(&b, &a).unwrap();
    let cancel = AtomicBool::new(false);
    let s = scan(base, &cancel, |_| {}).unwrap();
    let v = s.query(&Query::default()).unwrap();
    assert_eq!(v.scope.count, "2");
    assert_eq!(v.scope.skipped, "0");
    assert_ne!(v.scope.bytes, "0");
    assert_eq!(v.scope.bytes, v.rows[0].bytes);
    assert_eq!(v.rows[0].name, "big.dat");
    assert_eq!(v.rows[0].allocated, v.rows[1].allocated);
    assert_eq!(v.rows[1].bytes, "0");
    assert_eq!(v.rows[0].identity, v.rows[1].identity);
    assert_eq!(v.rows[1].alias.as_ref(), Some(&v.rows[0].path));
    assert_eq!(s.validate(v.rows[0].id).unwrap(), a);
    assert_eq!(s.validate(v.rows[1].id).unwrap(), b);
    assert!(s.validate_subtree(v.rows[0].id).is_err());
    assert!(s.validate_subtree(0).is_err());
    assert!(s.validate(1 << 31).is_err());
    let logical = s
        .query(&Query {
            metric: Metric::Logical,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(logical.scope.bytes, "131072");
    fs::remove_file(&a).unwrap();
    assert!(s.validate(v.rows[0].id).is_err());
    assert!(s.validate(v.rows[1].id).is_err());
    let rescanned = scan(base, &cancel, |_| {})
        .unwrap()
        .query(&Query::default())
        .unwrap();
    assert_eq!(rescanned.rows[0].name, "shared.dat");
    assert_eq!(rescanned.rows[0].alias, None);
}

#[test]
fn reject_replaced_leaf_or_subtree_after_confirmation() {
    let dir = tempdir().unwrap();
    let folder = dir.path().join("folder");
    fs::create_dir(&folder).unwrap();
    let target = folder.join("report.txt");
    fs::write(&target, b"first").unwrap();
    let s = scan(dir.path(), &AtomicBool::new(false), |_| {}).unwrap();
    let v = s.query(&Query::default()).unwrap();
    let (parent, leaf) = (v.legend[0].id, v.rows[0].id);
    assert_eq!(s.validate_subtree(parent).unwrap(), folder);
    assert_eq!(s.validate_subtree(leaf).unwrap(), target);
    fs::rename(&target, folder.join("old")).unwrap();
    fs::write(&target, b"second").unwrap();
    assert!(s.validate_subtree(parent).is_err());
    assert!(s.validate_subtree(leaf).is_err());
}

#[test]
fn deep_unicode_empty_and_cancellation() {
    let dir = tempdir().unwrap();
    let mut path = dir.path().to_owned();
    for _ in 0..46 {
        path.push("test-depth");
        fs::create_dir(&path).unwrap();
    }
    let leaf = path.join("日本 ' 🗺.txt");
    File::create(&leaf).unwrap();
    let cancel = AtomicBool::new(false);
    let s = scan(dir.path(), &cancel, |_| {}).unwrap();
    let root = s.query(&Query::default()).unwrap();
    assert_eq!(root.scope.skipped, "0");
    assert_eq!(root.rows[0].logical.as_deref(), Some("0"));
    assert_eq!(s.validate(root.rows[0].id).unwrap(), leaf);
    let partial = scan(dir.path(), &cancel, |_| {
        cancel.store(true, Ordering::Relaxed)
    })
    .unwrap();
    assert!(partial.is_cancelled());
    assert!(partial.query(&Query::default()).unwrap().cancelled);
}

#[cfg(target_os = "linux")]
#[test]
fn unix_opaque_paths_sparse_links_sockets_and_no_open() {
    use std::{
        ffi::OsString,
        os::unix::{
            ffi::OsStringExt,
            fs::{symlink, MetadataExt},
            net::UnixListener,
        },
    };
    let dir = tempdir().unwrap();
    let path = dir.path().join(OsString::from_vec(vec![0xfe, b'b']));
    File::create(&path).unwrap().set_len(4_194_304).unwrap();
    symlink(dir.path(), dir.path().join("loop")).unwrap();
    let _socket = UnixListener::bind(dir.path().join("socket")).unwrap();
    let before = fs::metadata(&path).unwrap();
    let snap = scan(dir.path(), &AtomicBool::new(false), |_| {}).unwrap();
    let v = snap.query(&Query::default()).unwrap();
    assert_eq!(snap.validate(v.rows[0].id).unwrap(), path);
    assert_eq!(v.rows[0].bytes, (before.blocks() * 512).to_string());
    assert_eq!(v.scope.skipped, "2");
    assert_eq!(v.rows[0].logical.as_deref(), Some("4194304"));
    let after = fs::metadata(&path).unwrap();
    assert_eq!(
        (before.atime(), before.atime_nsec()),
        (after.atime(), after.atime_nsec())
    );
}

#[cfg(windows)]
#[test]
fn windows_sparse_compressed_and_resident_match_native_queries() {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::{
        Storage::FileSystem::GetCompressedFileSizeW,
        System::{
            Ioctl::{FSCTL_SET_COMPRESSION, FSCTL_SET_SPARSE},
            IO::DeviceIoControl,
        },
    };
    let dir = tempdir().unwrap();
    for (code, name) in [
        (FSCTL_SET_SPARSE, "sparse"),
        (FSCTL_SET_COMPRESSION, "compressed"),
    ] {
        let path = dir.path().join(name);
        let mut handle = File::options()
            .write(true)
            .read(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        if name == "compressed" {
            use std::io::Write;
            handle.write_all(&vec![1u8; 1_048_576]).unwrap();
            handle.sync_all().unwrap();
        }
        let mut returned = 0;
        let mut format = 1u16; // COMPRESSION_FORMAT_DEFAULT
        let (input, len) = if name == "sparse" {
            (std::ptr::null_mut(), 0)
        } else {
            ((&mut format as *mut u16).cast(), 2)
        };
        // SAFETY: Inputs are either absent or a valid u16. This synchronous
        // operation references only a disposable test-owned handle.
        let ok = unsafe {
            DeviceIoControl(
                handle.as_raw_handle(),
                code,
                input,
                len,
                std::ptr::null_mut(),
                0,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            eprintln!(
                "Filesystem did not allow {name}: {}",
                std::io::Error::last_os_error()
            );
            continue;
        }
        if name == "sparse" {
            handle.set_len(1_048_576).unwrap();
        }
        drop(handle);
        let encoded: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut high = 0;
        // SAFETY: NUL-terminated local path and valid high DWORD storage.
        let low = unsafe { GetCompressedFileSizeW(encoded.as_ptr(), &mut high) };
        assert_ne!(low, u32::MAX);
        let observed = ((high as u64) << 32) | low as u64;
        let s = scan(dir.path(), &AtomicBool::new(false), |_| {}).unwrap();
        let v = s.query(&Query::default()).unwrap();
        let row = v.rows.iter().find(|r| r.name == name).unwrap();
        assert_eq!(row.logical.as_deref(), Some("1048576"));
        assert_eq!(row.bytes, observed.to_string());
        eprintln!("{name}: {observed} allocated bytes");
    }
    fs::write(dir.path().join("tiny"), b"hello").unwrap();
    let s = scan(dir.path(), &AtomicBool::new(false), |_| {}).unwrap();
    let v = s.query(&Query::default()).unwrap();
    let tiny = v.rows.iter().find(|r| r.name == "tiny").unwrap();
    assert_eq!(tiny.logical.as_deref(), Some("5"));
    assert!(tiny.allocated.is_some());
    eprintln!("tiny: {} allocated bytes", tiny.bytes);
}

#[cfg(windows)]
#[test]
fn file_data_read_denied_during_scan() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempdir().unwrap();
    let file = dir.path().join("in-use.txt");
    fs::write(&file, b"metadata only").unwrap();
    let _guard = File::options()
        .read(true)
        .share_mode(0)
        .open(&file)
        .unwrap();
    assert!(File::open(&file).is_err());
    let s = scan(dir.path(), &AtomicBool::new(false), |_| {}).unwrap();
    let v = s.query(&Query::default()).unwrap();
    assert_eq!(v.scope.skipped, "0");
    assert_eq!(v.rows[0].logical.as_deref(), Some("13"));
}

#[test]
fn rescan_preserves_the_named_identity_but_rejects_replacement() {
    let dir = tempdir().unwrap();
    let report = dir.path().join("report.txt");
    fs::write(&report, b"keep").unwrap();
    let cancel = AtomicBool::new(false);
    let read = || scan(dir.path(), &cancel, |_| {}).unwrap();
    let first = read();
    let saved = first.bookmark(1).unwrap();
    assert!(first.bookmark(1 << 31).is_none());
    fs::write(dir.path().join("a.dat"), b"also here").unwrap();
    let next = read();
    assert_eq!(next.path(next.restore(&saved).unwrap()).unwrap(), report);
    fs::rename(&report, dir.path().join("old.txt")).unwrap();
    fs::write(&report, b"changed").unwrap();
    assert!(read().restore(&saved).is_none());
}

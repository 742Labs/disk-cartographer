use super::*;
use disk_core::scan;
use std::{fs, sync::atomic::AtomicBool};

fn snapshot(root: &Path) -> Snapshot {
    scan(root, &AtomicBool::new(false), |_| {}).unwrap()
}

#[test]
fn unavailable_media_does_not_look_empty() {
    let drive = |space| Volume::new("id".into(), "Test".into(), PathBuf::new(), space);
    for invalid in [None, Some((0, 0)), Some((10, 11))] {
        let result = drive(invalid);
        assert!(result.unavailable.is_some() && result.used.is_none() && result.free.is_none());
    }
    let huge = drive(Some((u64::MAX, 1)));
    assert_eq!(huge.used, Some((u64::MAX - 1).to_string()));
}

#[test]
fn ambiguous_names_delegate_to_file_manager() {
    for name in [
        "launcher.desktop",
        "link.lnk",
        "e.EXE",
        "run.cmd",
        "script.sh",
        "file.bat",
        "photo.png.exe",
        "program.exe.jpg",
        "report.ps1",
        "run.js",
        "stream:doc.txt",
        "data\u{202e}.jpg",
        ".txt",
        "file",
        "name.pdf ",
    ] {
        assert!(!document(Path::new(name)));
    }
    assert!(document(Path::new("Quarterly report.PDF")));
    assert!(document(Path::new("普通のファイル.txt")));
}

#[test]
fn selection_uses_exact_path_and_reports_parent_fallback() {
    let path = Path::new("Test").join("Workshop's #1, video.mp4");
    let result = reveal(
        &path,
        |item| item == path,
        |_| panic!("unexpected fallback"),
    );
    assert!(result.is_ok());
    let text = reveal(
        &path,
        |_| false,
        |dir| {
            assert_eq!(dir, path.parent().unwrap());
            Ok(())
        },
    )
    .unwrap();
    assert!(text.contains("containing folder"));
    assert!(reveal(&path, |_| false, |_| Err("Disconnected".into())).is_err());
}

#[test]
fn scan_roots_groups_and_hard_links_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("a.txt");
    fs::write(&first, b"sample").unwrap();
    fs::hard_link(&first, dir.path().join("b.txt")).unwrap();
    let index = snapshot(dir.path());
    for id in [0, 1, 2, 1 << 31, u32::MAX] {
        assert!(checked_target(&index, id).is_err());
    }
    for op in [
        Action::Reveal,
        Action::Open,
        Action::OpenFolder,
        Action::Trash,
    ] {
        assert!(action(&index, 1 << 31, op).is_err());
    }
}

#[test]
fn recycle_fails_closed_on_replacement_after_confirmation() {
    let dir = tempfile::tempdir().unwrap();
    let filename = dir.path().join("report.txt");
    fs::write(&filename, b"original").unwrap();
    let index = snapshot(dir.path());
    let path = checked_target(&index, 1).unwrap();
    assert_eq!(path, filename);
    // Keep the original alive so the new file cannot reuse its ID.
    fs::rename(&filename, dir.path().join("original.txt")).unwrap();
    fs::write(&filename, b"replaced").unwrap();
    assert!(recycle(&index, 1, &path, |_| panic!("called OS on a replacement")).is_err());
    assert!(filename.exists());
}

#[test]
fn recycle_checks_descendants_and_propagates_interruption() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("Project");
    let file = folder.join("test.txt");
    fs::create_dir(&folder).unwrap();
    fs::write(&file, b"keep").unwrap();
    let index = snapshot(dir.path());
    let target = checked_target(&index, 1).unwrap();
    for reason in ["Trash unavailable", "Cancelled by user"] {
        let result = recycle(&index, 1, &target, |p| {
            assert_eq!(p, folder);
            Err(reason.into())
        });
        assert_eq!(result.unwrap_err(), reason);
        assert!(file.exists());
    }
    fs::write(&file, b"changed during confirmation").unwrap();
    assert!(recycle(&index, 1, &target, |_| panic!(
        "called OS on a changed folder"
    ))
    .is_err());
    assert!(file.exists());
}

#[test]
#[ignore = "Requires a disposable interactive desktop or ephemeral CI runner"]
fn isolated_recycle() {
    assert_eq!(
        std::env::var("DISK_CARTOGRAPHER_ISOLATED_TRASH").as_deref(),
        Ok("1")
    );
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap();
    let dir = tempfile::Builder::new()
        .prefix("DiskCartographer-")
        .tempdir_in(home)
        .unwrap();
    let path = dir.path().join("disposable-sample.txt");
    fs::write(&path, b"Disposable test file for Disk Cartographer").unwrap();
    let index = snapshot(dir.path());
    can_trash(&index, 1).unwrap();
    assert_eq!(checked_target(&index, 1).unwrap(), path);
    action(&index, 1, Action::Trash).unwrap();
    assert!(!path.try_exists().unwrap());
    // Only the runner's temporary folder is cleaned up. Never empty Trash.
}

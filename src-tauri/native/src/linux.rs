use crate::Volume;
use gio::{
    glib::variant::ToVariant, prelude::*, AppInfo, AppLaunchContext, BusType, Cancellable,
    DBusCallFlags, File, FileQueryInfoFlags,
};
use std::{
    ffi::{CString, OsString},
    fs::{self, Metadata},
    os::unix::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
    },
    path::{Path, PathBuf},
};

#[derive(Debug)]
struct Mount {
    id: String,
    path: PathBuf,
    local: bool,
    subtree: bool,
}

// mountinfo escapes whitespace and backslashes as \ooo. Retain all native
// bytes, including names that cannot be represented by the UI's UTF-8.
fn unescape(mut bytes: &[u8]) -> Option<PathBuf> {
    let mut name = Vec::with_capacity(bytes.len());
    while let Some((&byte, rest)) = bytes.split_first() {
        bytes = rest;
        if byte == b'\\' {
            let octal = std::str::from_utf8(bytes.get(..3)?).ok()?;
            name.push(u8::from_str_radix(octal, 8).ok()?);
            bytes = &bytes[3..];
        } else {
            name.push(byte);
        }
    }
    Some(OsString::from_vec(name).into())
}

fn mount(line: &[u8]) -> Option<Mount> {
    let mut fields = line.split(|b| *b == b' ');
    let id = std::str::from_utf8(fields.next()?).ok()?.to_owned();
    let root = fields.nth(2)?;
    let path = unescape(fields.next()?)?;
    fields.find(|x| *x == b"-")?;
    let fs = fields.next()?;
    let local = matches!(
        fs,
        b"ext2"
            | b"ext3"
            | b"ext4"
            | b"xfs"
            | b"btrfs"
            | b"f2fs"
            | b"vfat"
            | b"exfat"
            | b"ntfs3"
            | b"ntfs"
            | b"zfs"
            | b"bcachefs"
            | b"jfs"
            | b"udf"
            | b"hfsplus"
    ) || (fs == b"fuseblk" && fields.next()?.starts_with(b"/dev/"));
    Some(Mount {
        id,
        path,
        local,
        subtree: root != b"/" && fs != b"btrfs",
    })
}

fn mounts() -> Option<Vec<Mount>> {
    let data = fs::read("/proc/self/mountinfo").ok()?;
    data.split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
        .map(mount)
        .collect()
}

fn space(path: &Path) -> Option<(u64, u64)> {
    let name = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::uninit();
    // The path is NUL-terminated and the kernel fills the entire struct on success.
    let stats: libc::statvfs = unsafe {
        if libc::statvfs(name.as_ptr(), stats.as_mut_ptr()) != 0 {
            return None;
        }
        stats.assume_init()
    };
    let unit = if stats.f_frsize == 0 {
        stats.f_bsize
    } else {
        stats.f_frsize
    };
    Some((
        stats.f_blocks.checked_mul(unit)?,
        stats.f_bfree.checked_mul(unit)?,
    ))
}

pub fn volumes() -> Vec<Volume> {
    let mut drives = vec![];
    let Some(mounts) = mounts() else {
        return drives;
    };
    for m in &mounts {
        if !m.local
            || m.subtree
            || ["/proc", "/dev", "/sys", "/snap", "/boot"]
                .iter()
                .any(|x| m.path.starts_with(x))
        {
            continue;
        }
        let name = m
            .path
            .file_name()
            .map(|x| x.to_string_lossy().into_owned())
            .unwrap_or_else(|| "System disk".into());
        drives.push(Volume::new(
            format!("mount-{}", m.id),
            name,
            m.path.clone(),
            space(&m.path),
        ));
    }
    drives.sort_by(|a, b| a.path.cmp(&b.path));
    drives
}

pub(crate) fn select(path: &Path) -> bool {
    const MANAGER: &str = "org.freedesktop.FileManager1";
    let Ok(bus) = gio::bus_get_sync(BusType::Session, Cancellable::NONE) else {
        return false;
    };
    let uri = File::for_path(path).uri();
    let args = (vec![uri.as_str()], "").to_variant();
    bus.call_sync(
        Some(MANAGER),
        "/org/freedesktop/FileManager1",
        MANAGER,
        "ShowItems",
        Some(&args),
        None,
        DBusCallFlags::NONE,
        5_000,
        Cancellable::NONE,
    )
    .is_ok()
}

pub(crate) fn can_launch(meta: &Metadata) -> bool {
    meta.mode() & 0o111 == 0
}

pub(crate) fn open(path: &Path, _folder: bool) -> Result<(), String> {
    let uri = File::for_path(path).uri();
    AppInfo::launch_default_for_uri(&uri, AppLaunchContext::NONE)
        .map_err(|_| "No associated app or access denied.".into())
}

const PROTECTED: &str = "Trash is limited to local user data under your home folder.";
const NO_TRASH: &str = "Trash is unavailable here. Check permissions and drive support.";

pub(crate) fn can_trash(path: &Path) -> Result<(), String> {
    let home = gio::glib::home_dir()
        .canonicalize()
        .map_err(|_| PROTECTED)?;
    let relative = path.strip_prefix(&home).map_err(|_| PROTECTED)?;
    let meta = path.symlink_metadata().map_err(|_| NO_TRASH)?;
    // Restrict to the signed-in user's data, never other users, hidden
    // configuration, the home folder, or a top-level folder such as ~/Desktop.
    // SAFETY: geteuid has no arguments or failure conditions.
    let uid = unsafe { libc::geteuid() };
    if uid == 0
        || meta.uid() != uid
        || relative.iter().any(|p| p.as_bytes().starts_with(b"."))
        || (meta.is_dir() && relative.iter().count() < 2)
    {
        return Err(PROTECTED.into());
    }
    let mounts = mounts().ok_or(NO_TRASH)?;
    let volume = mounts
        .iter()
        .filter(|m| path.starts_with(&m.path))
        .max_by_key(|m| m.path.as_os_str().len())
        .ok_or(NO_TRASH)?;
    if !volume.local
        || volume.subtree
        || !home.starts_with(&volume.path)
        || mounts.iter().any(|m| m.path.starts_with(path))
    {
        return Err(NO_TRASH.into());
    }
    let info = File::for_path(path)
        .query_info(
            "access::can-trash",
            FileQueryInfoFlags::NOFOLLOW_SYMLINKS,
            Cancellable::NONE,
        )
        .map_err(|_| NO_TRASH)?;
    if !info.boolean("access::can-trash") {
        return Err(NO_TRASH.into());
    }
    Ok(())
}

pub(crate) fn trash(index: &crate::Snapshot, id: u32, path: &Path) -> Result<String, String> {
    can_trash(path)?;
    crate::recycle(index, id, path, |checked| {
        File::for_path(checked)
            .trash(Cancellable::NONE)
            .map_err(|_| NO_TRASH)?;
        Ok("Moved to Trash.".into())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_excludes_virtual_network_and_bind_subtrees() {
        let media = mount(br"42 1 8:1 / /media/Disk\0401 rw shared:4 - ext4 /dev/sda1 rw").unwrap();
        assert_eq!(media.path, Path::new("/media/Disk 1"));
        assert!(media.local && !media.subtree);
        assert!(
            mount(b"1 2 8:1 /sub /mnt rw - ext4 /dev/sda rw")
                .unwrap()
                .subtree
        );
        for fs in [
            "nfs4",
            "proc",
            "fuse.sshfs",
            "cifs",
            "tmpfs",
            "sysfs",
            "overlay",
            "squashfs",
        ] {
            let line = format!("8 4 0:8 / /mount rw - {fs} remote rw");
            assert!(!mount(line.as_bytes()).unwrap().local);
        }
        assert!(mount(b"broken").is_none());
    }

    #[test]
    fn uri_encoding_is_lossless_and_not_a_shell_command() {
        let name = OsString::from_vec(b"/tmp/a\xff b'\";,(\n).txt".to_vec());
        let uri = File::for_path(&name).uri();
        assert_eq!(File::for_uri(&uri).path().unwrap().as_os_str(), name);
    }
}

use super::*;
use libc::*;
use std::{
    ffi::CString,
    fs,
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::ffi::OsStrExt,
    },
};

// O_PATH grants no read access. RESOLVE_NO_SYMLINKS also prevents following
// a swapped ancestor, unlike AT_SYMLINK_NOFOLLOW on a full path by itself.
fn pin(path: &Path) -> Result<OwnedFd, Reason> {
    let name = CString::new(path.as_os_str().as_bytes()).map_err(|_| "Invalid path")?;
    // SAFETY: open_how consists of unsigned integers, with zeroed extensions.
    let mut how: open_how = unsafe { std::mem::zeroed() };
    how.flags = (O_CLOEXEC | O_PATH | O_NOFOLLOW) as u64;
    how.resolve = RESOLVE_NO_SYMLINKS;
    // SAFETY: name and how describe valid, live input buffers.
    let fd = unsafe {
        syscall(
            SYS_openat2,
            AT_FDCWD,
            name.as_ptr(),
            &how,
            std::mem::size_of_val(&how),
        )
    };
    if fd >= 0 {
        // SAFETY: a successful openat2 returns a newly owned descriptor.
        return Ok(unsafe { OwnedFd::from_raw_fd(fd as i32) });
    }
    let err = io::Error::last_os_error();
    if !matches!(err.raw_os_error(), Some(ENAMETOOLONG | ENOSYS | EPERM)) {
        return Err(failure(err));
    }
    // Paths longer than PATH_MAX and systems without openat2 are walked
    // component by component. At most two descriptors are live at a time.
    let mut parent: Option<OwnedFd> = None;
    for component in path.components() {
        let p = CString::new(component.as_os_str().as_bytes()).map_err(|_| "Invalid path")?;
        let base = parent.as_ref().map_or(AT_FDCWD, AsRawFd::as_raw_fd);
        // SAFETY: p is NUL-terminated; no O_CREAT or mode parameter.
        let raw = unsafe { openat(base, p.as_ptr(), O_CLOEXEC | O_PATH | O_NOFOLLOW) };
        if raw < 0 {
            return Err(failure(io::Error::last_os_error()));
        }
        // SAFETY: a successful openat returns a newly owned descriptor.
        parent = Some(unsafe { OwnedFd::from_raw_fd(raw) });
    }
    parent.ok_or("Invalid path")
}

fn inspect(fd: i32) -> Result<Metadata, Reason> {
    let flags = AT_NO_AUTOMOUNT | AT_SYMLINK_NOFOLLOW | AT_STATX_DONT_SYNC | AT_EMPTY_PATH;
    // SAFETY: the name is NUL-terminated and statx writes to an aligned, fully
    // allocated statx buffer. Consult the returned mask before using fields.
    let mut s: statx = unsafe { std::mem::zeroed() };
    if unsafe {
        statx(
            fd,
            c"".as_ptr(),
            flags,
            STATX_BASIC_STATS | STATX_MNT_ID,
            &mut s,
        )
    } != 0
    {
        return Err(failure(io::Error::last_os_error()));
    }
    let has = |mask| s.stx_mask & mask == mask;
    if !has(STATX_TYPE | STATX_INO | STATX_MNT_ID | STATX_NLINK)
        || s.stx_ino == 0
        || s.stx_nlink == 0
    {
        return Err(UNCERTAIN);
    }
    let folder = match s.stx_mode as mode_t & S_IFMT {
        S_IFDIR => true,
        S_IFREG => false,
        S_IFLNK => return Err("Symbolic link"),
        _ => return Err("Device, socket or pipe"),
    };
    if !folder && !has(STATX_SIZE) {
        return Err("Unknown length");
    }
    Ok(Metadata {
        identity: Identity {
            volume: ((s.stx_dev_major as u64) << 32) | s.stx_dev_minor as u64,
            file: (s.stx_ino as u128).to_le_bytes(),
        },
        mount: s.stx_mnt_id,
        folder,
        logical: s.stx_size,
        allocated: has(STATX_BLOCKS)
            .then(|| s.stx_blocks.checked_mul(512))
            .flatten(),
        modified: has(STATX_MTIME)
            .then(|| s.stx_mtime.tv_sec as i128 * 1_000_000_000 + s.stx_mtime.tv_nsec as i128),
        links: s.stx_nlink,
    })
}

impl Provider for Native {
    fn metadata(&self, path: &Path) -> Result<Metadata, Reason> {
        if ["/sys", "/proc", "/dev"]
            .iter()
            .any(|v| path.starts_with(v))
        {
            return Err("Virtual filesystem");
        }
        inspect(pin(path)?.as_raw_fd())
    }
    fn entries<'a>(&'a self, path: &Path, expected: Identity) -> Result<Names<'a>, Reason> {
        let guard = pin(path)?;
        let fd = guard.as_raw_fd();
        let meta = inspect(fd)?;
        if meta.identity != expected || !meta.folder {
            return Err(CHANGED);
        }
        // Re-open only the checked directory descriptor, never an untrusted
        // procfs path. No user files or procfs contents are read.
        let reader = fs::read_dir(format!("/proc/self/fd/{fd}")).map_err(failure)?;
        Ok(Box::new(reader.map(move |item| {
            let _keep_open = &guard;
            item.map(|e| e.file_name()).map_err(failure)
        })))
    }
}

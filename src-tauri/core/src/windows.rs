use super::*;
use std::{
    fs::{self, File, OpenOptions},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Prefix,
};
use windows_sys::Win32::Storage::FileSystem::*;

// Use verbatim local paths even for short names so trailing dots/spaces and
// names resembling DOS devices cannot resolve to another object.
fn native_path(path: &Path) -> Result<PathBuf, Reason> {
    match path.components().next() {
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)) => {
            let mut value = OsString::from(r"\\?\");
            value.push(path);
            Ok(PathBuf::from(value))
        }
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::VerbatimDisk(_)) => {
            Ok(path.to_owned())
        }
        _ => Err("Choose a local drive or folder"),
    }
}

fn properties(handle: &File) -> Result<Metadata, Reason> {
    // SAFETY: Each invocation pairs a concrete info class with its documented
    // output type, whose buffer remains initialized and live through the call.
    macro_rules! info {
        ($class:ident,$ty:ty) => {{
            let mut out = <$ty>::default();
            let ok = unsafe {
                GetFileInformationByHandleEx(
                    handle.as_raw_handle(),
                    $class,
                    (&mut out as *mut $ty).cast(),
                    std::mem::size_of::<$ty>() as u32,
                )
            };
            if ok == 0 {
                Err(failure(io::Error::last_os_error()))
            } else {
                Ok(out)
            }
        }};
    }
    let basic = info!(FileBasicInfo, FILE_BASIC_INFO)?;
    let attributes = basic.FileAttributes;
    check_attributes(attributes)?;
    let standard = info!(FileStandardInfo, FILE_STANDARD_INFO)?;
    if standard.DeletePending {
        return Err("Disappeared while scanning");
    }
    let id = info!(FileIdInfo, FILE_ID_INFO).map_err(|_| UNCERTAIN)?;
    if id.FileId.Identifier == [0; 16] || standard.NumberOfLinks == 0 {
        return Err(UNCERTAIN);
    }
    // GetCompressedFileSizeW follows symlinks. Use its handle counterpart on
    // the *same* non-following handle for sparse and compressed streams.
    let allocated = if !standard.Directory
        && attributes & (FILE_ATTRIBUTE_SPARSE_FILE | FILE_ATTRIBUTE_COMPRESSED) != 0
    {
        info!(FileCompressionInfo, FILE_COMPRESSION_INFO)
            .ok()
            .and_then(|c| u64::try_from(c.CompressedFileSize).ok())
    } else {
        u64::try_from(standard.AllocationSize).ok()
    };
    Ok(Metadata {
        identity: Identity {
            volume: id.VolumeSerialNumber,
            file: id.FileId.Identifier,
        },
        mount: id.VolumeSerialNumber,
        folder: standard.Directory,
        logical: u64::try_from(standard.EndOfFile).map_err(|_| "Invalid length")?,
        allocated,
        links: standard.NumberOfLinks,
        modified: Some((basic.LastWriteTime as i128 - 116_444_736_000_000_000) * 100),
    })
}

fn check_attributes(attributes: u32) -> Result<(), Reason> {
    if attributes
        & (FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
        != 0
    {
        return Err("Offline or cloud placeholder");
    }
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("Link, junction or reparse point");
    }
    if attributes & FILE_ATTRIBUTE_DEVICE != 0 {
        return Err("Device");
    }
    Ok(())
}

fn open_metadata(path: &Path, share: u32) -> Result<File, Reason> {
    use std::os::windows::ffi::OsStrExt;
    // Check offline attributes before opening; check again by handle in case
    // the entry changed between calls. Never request FILE_READ_DATA.
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: path components are native OS names; wide is NUL-terminated.
    let attributes = unsafe { GetFileAttributesW(wide.as_ptr()) };
    if attributes == INVALID_FILE_ATTRIBUTES {
        return Err(failure(io::Error::last_os_error()));
    }
    check_attributes(attributes)?;
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(share)
        .custom_flags(
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL,
        )
        .open(path)
        .map_err(failure)
}
impl Provider for Native {
    fn metadata(&self, path: &Path) -> Result<Metadata, Reason> {
        properties(&open_metadata(
            &native_path(path)?,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        )?)
    }
    fn entries<'a>(&'a self, path: &Path, expected: Identity) -> Result<Names<'a>, Reason> {
        let dir = native_path(path)?;
        // Keep a non-delete-sharing handle for the duration of enumeration to
        // prevent replacing this directory by a junction after checking it.
        let guard = open_metadata(&dir, FILE_SHARE_READ | FILE_SHARE_WRITE)?;
        if properties(&guard)?.identity != expected {
            return Err(CHANGED);
        }
        let reader = fs::read_dir(dir).map_err(failure)?;
        Ok(Box::new(reader.map(move |item| {
            let _keep_open = &guard;
            item.map(|e| e.file_name()).map_err(failure)
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conservatively_exclude_cloud_and_redirection() {
        for bit in [
            FILE_ATTRIBUTE_OFFLINE,
            FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
            FILE_ATTRIBUTE_RECALL_ON_OPEN,
            FILE_ATTRIBUTE_REPARSE_POINT,
        ] {
            assert!(check_attributes(bit).is_err());
        }
        assert!(check_attributes(FILE_ATTRIBUTE_COMPRESSED).is_ok());
    }
}

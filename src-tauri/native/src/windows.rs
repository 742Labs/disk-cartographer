use crate::Volume;
use std::{
    fs::Metadata,
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::{Component, Path, PathBuf, Prefix},
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
        },
        System::{
            Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
            Diagnostics::Debug::{
                GetThreadErrorMode, SetThreadErrorMode, SEM_FAILCRITICALERRORS, THREAD_ERROR_MODE,
            },
            WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE},
        },
        UI::{
            Shell::{
                BHID_Transfer, FOLDERID_RecycleBinFolder, IShellItem, ITransferSource,
                SHCreateItemFromParsingName, SHGetKnownFolderItem, SHOpenFolderAndSelectItems,
                SHParseDisplayName, SHQueryRecycleBinW, ShellExecuteW, KF_FLAG_DEFAULT,
                SHQUERYRBINFO, TSF_DELETE_RECYCLE_IF_POSSIBLE,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
};

pub fn volumes() -> Vec<Volume> {
    // Suppress removable-drive critical error dialogs on the worker only.
    // All output buffers are stack-allocated for the duration of each call.
    unsafe {
        let old = THREAD_ERROR_MODE(GetThreadErrorMode());
        if SetThreadErrorMode(old | SEM_FAILCRITICALERRORS, None).is_err() {
            return vec![];
        }
        let mask = GetLogicalDrives();
        let mut drives = Vec::new();
        for i in 0..26 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = (b'A' + i) as char;
            let path = format!("{letter}:\\");
            let wide = [letter as u16, 58, 92, 0];
            let root = PCWSTR(wide.as_ptr());
            let kind = match GetDriveTypeW(root) {
                DRIVE_FIXED => "Local disk",
                DRIVE_REMOVABLE => "Removable drive",
                _ => continue,
            };
            let mut label = [0; 261];
            let mut serial = 0;
            let ok =
                GetVolumeInformationW(root, Some(&mut label), Some(&mut serial), None, None, None)
                    .is_ok();
            let len = label.iter().position(|&c| c == 0).unwrap_or(0);
            let name = if ok && len > 0 {
                String::from_utf16_lossy(&label[..len])
            } else {
                kind.into()
            };
            let (mut total, mut free) = (0, 0);
            let space = GetDiskFreeSpaceExW(root, Some(&mut free), Some(&mut total), None)
                .ok()
                .map(|_| (total, free));
            drives.push(Volume::new(
                format!("{letter}-{serial:08x}"),
                name,
                path.into(),
                space,
            ));
        }
        let _ = SetThreadErrorMode(old, None);
        drives
    }
}

// Shell APIs require STA. Do not change the apartment of a pooled worker.
fn sta<T: Send>(f: impl FnOnce() -> Result<T, String> + Send) -> Result<T, String> {
    std::thread::scope(|scope| {
        let worker = std::thread::Builder::new()
            .spawn_scoped(scope, || {
                // A successful CoInitializeEx (including S_FALSE) is balanced on
                // this same thread, after all of the Shell objects are dropped.
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                    .ok()
                    .map_err(|_| "Windows Shell unavailable.")?;
                let result = f();
                unsafe { CoUninitialize() };
                result
            })
            .map_err(|_| "Could not start Windows Shell.")?;
        worker.join().map_err(|_| "Windows Shell interrupted.")?
    })
}

// Use ordinary absolute drive names only when Windows will interpret every
// component literally. Never pass ambiguous NT namespace paths to the Shell.
fn shell_path(path: &Path) -> Result<Vec<u16>, String> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err("Expected a local path.".into());
    };
    let letter = match prefix.kind() {
        Prefix::Disk(d) | Prefix::VerbatimDisk(d) if path.is_absolute() => d,
        _ => return Err("The Shell requires a local drive.".into()),
    };
    let mut plain = PathBuf::from(format!("{}:\\", letter as char));
    for part in components {
        match part {
            Component::RootDir => continue,
            Component::Normal(s) => {
                let name = s.to_string_lossy();
                let basename = name
                    .split('.')
                    .next()
                    .unwrap_or_default()
                    .trim_end()
                    .to_ascii_uppercase();
                if name.ends_with(['.', ' '])
                    || name.contains([':', '/', '\\', '?', '*', '"', '<', '>', '|'])
                    || name.contains(".{")
                    || matches!(
                        basename.as_str(),
                        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
                    )
                    || (basename.starts_with("LPT") || basename.starts_with("COM"))
                        && basename.chars().count() == 4
                        && basename.ends_with(|c: char| c.is_numeric())
                {
                    return Err("Ambiguous Windows Shell path.".into());
                }
                plain.push(s);
            }
            _ => return Err("Invalid folder component.".into()),
        }
    }
    let mut wide: Vec<u16> = plain.as_os_str().encode_wide().collect();
    if wide.contains(&0) || wide.len() >= 260 {
        return Err("Path cannot be represented safely in the Windows Shell.".into());
    }
    wide.push(0);
    Ok(wide)
}

pub(crate) fn select(path: &Path) -> bool {
    sta(|| {
        let name = shell_path(path)?;
        let mut pidl = std::ptr::null_mut();
        // With zero child IDs, the full PIDL itself is selected in its parent.
        // The Shell allocates the ID list with COM's task allocator.
        unsafe {
            SHParseDisplayName(PCWSTR(name.as_ptr()), None, &mut pidl, 0, None)
                .map_err(|_| "No Shell item.")?;
            let result = SHOpenFolderAndSelectItems(pidl, None, 0);
            CoTaskMemFree(Some(pidl.cast()));
            result.map_err(|_| "Selection unavailable.".into())
        }
    })
    .is_ok()
}

pub(crate) fn can_launch(meta: &Metadata) -> bool {
    meta.file_attributes() & (FILE_ATTRIBUTE_SYSTEM.0 | FILE_ATTRIBUTE_REPARSE_POINT.0) == 0
}

pub(crate) fn open(path: &Path, folder: bool) -> Result<(), String> {
    sta(|| {
        let name = shell_path(path)?;
        let verb = if folder { w!("explore") } else { w!("open") };
        // Pass a filename and a fixed verb. No command line is constructed.
        let result =
            unsafe { ShellExecuteW(None, verb, PCWSTR(name.as_ptr()), None, None, SW_SHOWNORMAL) };
        if result.0 as isize <= 32 {
            Err("No associated app or access denied.".into())
        } else {
            Ok(())
        }
    })
}

const NO_RECYCLE: &str = "Windows cannot confirm Recycle Bin support for this item.";
const PROTECTED: &str = "Only local items inside your profile's data folders can be recycled.";

// Limit the operation to user data. Reject the profile itself, known-folder
// roots, AppData, shell aliases, hidden configuration directories and SUBST
// aliases that could present a different path to the user.
fn user_data(path: &Path) -> Result<(), String> {
    let home = std::env::var_os("USERPROFILE").ok_or(PROTECTED)?;
    let home = Path::new(&home).canonicalize().map_err(|_| PROTECTED)?;
    let canonical = path.canonicalize().map_err(|_| PROTECTED)?;
    if shell_path(&canonical)? != shell_path(path)? {
        return Err(PROTECTED.into());
    }
    let relative = canonical.strip_prefix(home).map_err(|_| PROTECTED)?;
    let mut parts = relative.iter();
    let first = parts
        .next()
        .ok_or(PROTECTED)?
        .to_string_lossy()
        .to_ascii_lowercase();
    if first == "appdata"
        || first.starts_with("ntuser")
        || relative
            .iter()
            .any(|p| p.to_string_lossy().starts_with(['.', '$']))
    {
        return Err(PROTECTED.into());
    }
    let meta = path.symlink_metadata().map_err(|_| PROTECTED)?;
    if !can_launch(&meta) || (meta.is_dir() && parts.next().is_none()) {
        return Err(PROTECTED.into());
    }
    Ok(())
}

struct RecycleTarget {
    source: ITransferSource,
    item: IShellItem,
    bin: IShellItem,
}

fn target(path: &Path) -> Result<RecycleTarget, String> {
    user_data(path)?;
    let name = shell_path(path)?;
    let drive = [name[0], 58, 92, 0];
    let root = PCWSTR(drive.as_ptr());
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    // COM objects stay within the current STA. Bind specifically to the
    // filesystem parent and the OS Recycle Bin, never a caller destination.
    unsafe {
        if GetDriveTypeW(root) != DRIVE_FIXED || SHQueryRecycleBinW(root, &mut info).is_err() {
            return Err(NO_RECYCLE.into());
        }
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR(name.as_ptr()), None).map_err(|_| NO_RECYCLE)?;
        let parent = item.GetParent().map_err(|_| NO_RECYCLE)?;
        let source = parent
            .BindToHandler(None, &BHID_Transfer)
            .map_err(|_| NO_RECYCLE)?;
        let bin = SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None)
            .map_err(|_| NO_RECYCLE)?;
        Ok(RecycleTarget { source, item, bin })
    }
}

pub(crate) fn can_trash(path: &Path) -> Result<(), String> {
    sta(|| target(path).map(drop))
}

pub(crate) fn trash(index: &crate::Snapshot, id: u32, path: &Path) -> Result<String, String> {
    sta(|| {
        let RecycleTarget { source, item, bin } = target(path)?;
        crate::recycle(index, id, path, |_| {
            // Request only the Shell's explicit recycle operation. Never use
            // RemoveItem, DeleteItem or an API that can silently choose deletion.
            let _destination =
                unsafe { source.RecycleItem(&item, &bin, TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32) }
                    .map_err(|_| {
                        "Windows could not confirm recycling. Check the item and rescan."
                    })?;
            Ok("Moved to the Recycle Bin.".into())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_paths_preserve_unicode_and_reject_ambiguous_names() {
        let name = r"C:\Data\Notes & plans\テスト.txt";
        let wide = shell_path(Path::new(&format!(r"\\?\{name}"))).unwrap();
        assert_eq!(String::from_utf16(&wide[..wide.len() - 1]).unwrap(), name);
        for unsafe_path in [
            r"\\server\share\foo",
            r"\\.\PhysicalDrive0",
            r"C:\tmp\file.txt:ads",
            r"C:\tmp\file.txt.",
            r"C:\tmp\CON.pdf",
            r"C:\tmp\com1.txt",
            r"C:\tmp\..\child",
            r"C:\tmp\folder.{abc}",
        ] {
            assert!(shell_path(Path::new(unsafe_path)).is_err());
        }
    }

    #[test]
    fn drive_discovery_has_a_local_system_disk() {
        let drive = std::env::var("SystemDrive").unwrap() + "\\";
        assert!(volumes()
            .iter()
            .any(|v| v.path == Path::new(&drive) && v.capacity.is_some()));
    }

    #[test]
    #[ignore = "Requires a live Windows Shell and a project directory inside the user profile"]
    fn check_recycle_binding_only() {
        let dir = tempfile::Builder::new()
            .prefix("DiskCartographer-")
            .tempdir_in(env!("CARGO_MANIFEST_DIR"))
            .unwrap();
        let path = dir.path().join("ordinary.txt");
        std::fs::write(&path, b"check").unwrap();
        can_trash(&path).unwrap();
        assert!(path.exists());
    }
}

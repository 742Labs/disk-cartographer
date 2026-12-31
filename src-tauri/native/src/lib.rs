//! Narrow integration with the operating system. Paths for actions always
//! come from the immutable, authorized scan, never from the WebView.

use disk_core::{Metric, Snapshot};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;

pub use platform::volumes;

#[derive(Debug, Clone, Serialize)]
pub struct Volume {
    pub id: String,
    pub name: String,
    // Serialize a display path only. Preserve the host OS bytes internally.
    #[serde(serialize_with = "display_path")]
    pub path: PathBuf,
    pub capacity: Option<String>,
    pub free: Option<String>,
    pub used: Option<String>,
    pub unavailable: Option<String>,
}

fn display_path<S: serde::Serializer>(path: &Path, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&path.to_string_lossy())
}

impl Volume {
    fn new(id: String, name: String, path: PathBuf, space: Option<(u64, u64)>) -> Self {
        let space = space.filter(|(total, free)| *total > 0 && free <= total);
        Self {
            id,
            name,
            path,
            capacity: space.map(|(total, _)| total.to_string()),
            free: space.map(|(_, free)| free.to_string()),
            used: space.map(|(total, free)| (total - free).to_string()),
            unavailable: space
                .is_none()
                .then(|| "Check the drive connection and permissions.".into()),
        }
    }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Reveal,
    OpenFolder,
    Open,
    Trash,
}

fn ambiguous(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn document(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|x| x.to_str()) else {
        return false;
    };
    if ambiguous(name) || name.contains(':') || name.matches('.').count() != 1 {
        return false;
    }
    let Some(ext) = path.extension().and_then(|x| x.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "txt"
            | "pdf"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "tiff"
            | "tif"
            | "mp3"
            | "wav"
            | "mp4"
            | "mov"
            | "flac"
            | "ogg"
            | "docx"
            | "xlsx"
            | "pptx"
            | "odt"
            | "ods"
            | "odp"
    )
}

fn checked_target(index: &Snapshot, id: u32) -> Result<PathBuf, String> {
    if id == 0 {
        return Err("A scan root cannot be moved.".into());
    }
    let item = index.detail(id, Metric::Allocated).ok_or("Unknown item.")?;
    if index.is_cancelled()
        || !matches!(item.kind.as_str(), "file" | "folder")
        || item.skipped != "0"
        || (item.kind == "file" && item.links != "1")
        || item.identity.is_none()
        || item.reason.is_some()
        || item.alias.is_some()
    {
        return Err("Only fully measured, independent items can be moved.".into());
    }
    let path = index.validate(id)?;
    if !path.is_absolute() || path.to_str().is_none_or(ambiguous) {
        return Err("The exact path cannot be shown safely for confirmation.".into());
    }
    Ok(path)
}

/// Eligibility for a disabled-state explanation and before asking for consent.
/// This is never sufficient authorization to perform the move.
pub fn can_trash(index: &Snapshot, id: u32) -> Result<(), String> {
    platform::can_trash(&checked_target(index, id)?)
}

/// The caller must authorize the current generation and obtain explicit
/// confirmation for Trash. Check the target *again* after that confirmation.
pub fn action(index: &Snapshot, id: u32, action: Action) -> Result<String, String> {
    if action == Action::Trash {
        let path = checked_target(index, id)?;
        return platform::trash(index, id, &path);
    }
    let path = index.validate(id)?;
    let meta = path
        .symlink_metadata()
        .map_err(|_| "Item unavailable. Rescan.")?;
    if !meta.is_file() && !meta.is_dir() {
        return Err("Links and special items cannot be opened.".into());
    }
    match action {
        Action::OpenFolder => {
            let folder = if meta.is_dir() {
                &path
            } else {
                path.parent().ok_or("No parent folder.")?
            };
            platform::open(folder, true)?;
            Ok("Opened folder.".into())
        }
        Action::Open if meta.is_file() && document(&path) && platform::can_launch(&meta) => {
            platform::open(&path, false)?;
            Ok("Sent to the default app.".into())
        }
        Action::Open | Action::Reveal => {
            let message = reveal(&path, platform::select, |p| platform::open(p, true))?;
            if action == Action::Open {
                Ok(format!(
                    "Use the file manager for this file type. {message}"
                ))
            } else {
                Ok(message)
            }
        }
        Action::Trash => unreachable!(),
    }
}

fn reveal(
    path: &Path,
    select: impl FnOnce(&Path) -> bool,
    open: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<String, String> {
    if select(path) {
        return Ok("Requested selection in the file manager.".into());
    }
    open(path.parent().ok_or("Cannot reveal the drive root.")?)?;
    Ok("Selection unavailable. Opened the containing folder.".into())
}

fn recycle(
    index: &Snapshot,
    id: u32,
    path: &Path,
    operation: impl FnOnce(&Path) -> Result<String, String>,
) -> Result<String, String> {
    let current = index.validate_subtree(id)?;
    if current != path {
        return Err("The target changed. Rescan.".into());
    }
    // This is deliberately the only call. No deletion fallback on failure.
    operation(&current)
}

#[cfg(test)]
mod tests;

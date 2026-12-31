//! Synthetic providers live outside the application dependency graph.
use disk_core::{scan_with, Identity, Metadata, Names, Provider, Snapshot};
use std::{
    collections::HashMap,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

pub fn entry(id: u128, folder: bool, bytes: u64) -> Metadata {
    Metadata {
        identity: Identity {
            volume: 1,
            file: id.to_le_bytes(),
        },
        mount: 1,
        folder,
        logical: bytes,
        allocated: Some(bytes),
        modified: Some(1_700_000_000_000_000_000),
        links: 1,
    }
}

#[derive(Default)]
pub struct Memory {
    pub nodes: HashMap<PathBuf, Result<Metadata, &'static str>>,
    pub names: HashMap<PathBuf, Vec<OsString>>,
    pub denied: Option<PathBuf>,
}
impl Provider for Memory {
    fn metadata(&self, path: &Path) -> Result<Metadata, &'static str> {
        self.nodes[path]
    }
    fn entries<'a>(&'a self, path: &Path, _: Identity) -> Result<Names<'a>, &'static str> {
        if self.denied.as_deref() == Some(path) {
            return Err("Permission denied");
        }
        Ok(Box::new(
            self.names.get(path).into_iter().flatten().cloned().map(Ok),
        ))
    }
}
impl Memory {
    pub fn put(&mut self, path: impl AsRef<Path>, folder: bool, bytes: u64) {
        let path = path.as_ref();
        self.names
            .entry(path.parent().unwrap().into())
            .or_default()
            .push(path.file_name().unwrap().to_owned());
        self.nodes.insert(
            path.into(),
            Ok(entry(1 + self.nodes.len() as u128, folder, bytes)),
        );
    }
    pub fn build(&self) -> Snapshot {
        scan_with(
            self,
            Path::new("Documents"),
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap()
    }
}

pub fn fixture(many: bool) -> Snapshot {
    const MB: u64 = 1_000_000;
    const GB: u64 = 1_000 * MB;
    let mut store = Memory::default();
    let mut p = PathBuf::new();
    for dir in [
        "Documents",
        "Projects",
        "Studio",
        "Builds",
        "Windows",
        "VMs",
        "Archive",
    ] {
        p.push(dir);
        store.put(&p, true, 0);
    }
    if many {
        for i in 1..=9600 {
            store.put(p.join(format!("Frame-{i:04}.exr")), false, 5 * MB);
        }
    } else {
        store.put(p.join("Studio.vhdx"), false, 48 * GB);
    }
    let root = Path::new("Documents");
    for dir in ["Projects/Studio/Assets", "Recordings", "Backups", "Notes"] {
        store.put(root.join(dir), true, 0);
    }
    for i in 1..=8 {
        store.put(
            root.join(format!("Projects/Studio/Assets/Material-{i:02}.tif")),
            false,
            500 * MB,
        );
    }
    for (file, size) in [
        ("Recordings/Workshop.mp4", 7),
        ("Recordings/Bench.mp4", 3),
        ("Recordings/Intro.mp4", 2),
        ("Backups/January.zip", 6),
        ("Backups/February.zip", 2),
    ] {
        store.put(root.join(file), false, size * GB);
    }
    for i in 1..=15625 {
        store.put(root.join(format!("Notes/Page-{i:05}.pdf")), false, 512_000);
    }
    store.build()
}

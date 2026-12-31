//! Metadata-only scanning and bounded queries. A snapshot owns all native names.
//! Only integer IDs travel back from the UI. Never reconstruct an OS path from
//! a display name (which may contain escaped bytes).
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    ffi::{OsStr, OsString},
    io,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
mod query;
pub use query::{Item, Metric, Query, Tile, View};

const GROUP: u32 = 1 << 31;
type Reason = &'static str;
const CHANGED: Reason = "Item changed or became unavailable. Rescan before continuing.";
const UNCERTAIN: Reason = "Unsupported or uncertain identity";
const ALLOCATION: Reason = "Allocation unavailable";

fn failure(err: io::Error) -> Reason {
    match err.kind() {
        io::ErrorKind::PermissionDenied => "Permission denied",
        io::ErrorKind::NotFound => "Disappeared while scanning",
        _ => "Device or metadata unavailable",
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Identity {
    pub volume: u64,
    pub file: [u8; 16],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Metadata {
    pub identity: Identity,
    pub mount: u64,
    pub folder: bool,
    pub logical: u64,
    pub allocated: Option<u64>,
    /// Nanoseconds since Unix epoch. Preserve native precision for revalidation.
    pub modified: Option<i128>,
    pub links: u32,
}

pub type Names<'a> = Box<dyn Iterator<Item = Result<OsString, Reason>> + 'a>;

/// Deliberately no API for reading the contents of a file. A provider enumerates
/// a single directory lazily and returns one basename at a time.
pub trait Provider {
    fn metadata(&self, path: &Path) -> Result<Metadata, Reason>;
    fn entries<'a>(&'a self, path: &Path, expected: Identity) -> Result<Names<'a>, Reason>;
}

struct Native;

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub files: String,
    pub folders: String,
    pub bytes: String,
    pub skipped: String,
    pub elapsed_ms: String,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Kind {
    File,
    Folder,
    Skipped,
}
impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Folder => "folder",
            Self::Skipped => "skipped",
        }
    }
}

struct Node {
    name: Box<OsStr>,
    parent: u32,
    children: Vec<u32>,
    kind: Kind,
    // Folder values are the sum of attributed children. For a file the raw
    // allocation is retained even when attributed to a different hard link.
    allocated: u128,
    logical: u128,
    identity: Option<Identity>,
    modified: Option<i128>,
    owner: Option<u32>,
    reason: Option<Reason>,
    count: u32,
    skipped: u32,
    color: u32,
    links: u32,
}

impl Node {
    fn new(name: OsString, parent: u32, meta: Result<Metadata, Reason>) -> Self {
        let m = meta.ok();
        let kind = match m {
            Some(x) if x.folder => Kind::Folder,
            Some(_) => Kind::File,
            None => Kind::Skipped,
        };
        let reason = meta.err().or_else(|| {
            m.filter(|x| !x.folder && x.allocated.is_none())
                .map(|_| ALLOCATION)
        });
        Self {
            name: name.into_boxed_os_str(),
            parent,
            kind,
            children: Vec::new(),
            allocated: m
                .filter(|x| !x.folder)
                .and_then(|x| x.allocated)
                .unwrap_or(0) as u128,
            logical: m.filter(|x| !x.folder).map_or(0, |x| x.logical as u128),
            identity: m.map(|x| x.identity),
            modified: m.and_then(|x| x.modified),
            links: m.map_or(0, |x| x.links),
            owner: None,
            reason,
            count: u32::from(kind == Kind::File),
            skipped: u32::from(reason.is_some()),
            color: 0,
        }
    }
    fn bytes(&self, metric: Metric) -> u128 {
        match metric {
            Metric::Allocated if self.owner.is_some() => 0,
            Metric::Allocated => self.allocated,
            // Logical view counts every named path, including aliases.
            Metric::Logical => self.logical,
        }
    }
}

pub struct Snapshot {
    root: PathBuf,
    mount: u64,
    nodes: Vec<Node>,
    cancelled: bool,
    native: bool,
    cache: Mutex<Option<query::Cache>>,
}

/// A small, process-local record of a selected path across two scans.
/// It never authorizes a file operation and never leaves Rust.
pub struct Bookmark(Vec<(Box<OsStr>, Identity)>);

impl Snapshot {
    pub fn bookmark(&self, id: u32) -> Option<Bookmark> {
        self.nodes.get(id as usize)?;
        self.chain(id)
            .into_iter()
            .map(|n| {
                let node = self.node(n);
                Some((node.name.clone(), node.identity?))
            })
            .collect::<Option<_>>()
            .map(Bookmark)
    }
    pub fn restore(&self, saved: &Bookmark) -> Option<u32> {
        let mut current = 0;
        for (depth, (name, identity)) in saved.0.iter().enumerate() {
            let corresponds = |i| {
                let node = self.node(i);
                &node.name == name && node.identity == Some(*identity)
            };
            if depth == 0 {
                if !corresponds(0) {
                    return None;
                }
            } else {
                current = self
                    .node(current)
                    .children
                    .iter()
                    .copied()
                    .find(|&i| corresponds(i))?;
            }
        }
        Some(current)
    }

    fn node(&self, id: u32) -> &Node {
        &self.nodes[id as usize]
    }
    fn chain(&self, mut id: u32) -> Vec<u32> {
        let mut ids = vec![id];
        while id != 0 {
            id = self.node(id).parent;
            ids.push(id);
        }
        ids.reverse();
        ids
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled
    }

    pub fn path(&self, id: u32) -> Option<PathBuf> {
        self.nodes.get(id as usize)?;
        let mut path = self.root.clone();
        for n in self.chain(id).into_iter().skip(1) {
            path.push(self.node(n).name.as_ref());
        }
        Some(path)
    }

    /// Re-check the entire path from the volume root. Targets must still have
    /// the same identity, link count, size and timestamp. No synthetic IDs.
    pub fn validate(&self, id: u32) -> Result<PathBuf, String> {
        if !self.native || self.nodes.get(id as usize).is_none() {
            return Err("Unknown item".into());
        }
        check_ancestors(&self.root)?;
        let mut path = self.root.clone();
        for n in self.chain(id) {
            let old = self.node(n);
            if n != 0 {
                path.push(old.name.as_ref());
            }
            let now = Native.metadata(&path).map_err(|_| CHANGED)?;
            if old.identity != Some(now.identity)
                || now.mount != self.mount
                || now.folder != (old.kind == Kind::Folder)
            {
                return Err(CHANGED.into());
            }
            if n == id
                && (old.modified.is_none()
                    || now.modified != old.modified
                    || now.links != old.links
                    || (!now.folder
                        && (Some(old.allocated) != now.allocated.map(u128::from)
                            || old.logical != now.logical as u128)))
            {
                return Err(CHANGED.into());
            }
        }
        Ok(path)
    }

    /// Stronger check for a confirmed destructive operation, including additions
    /// and removals within directories. The OS operation must still fail closed.
    pub fn validate_subtree(&self, id: u32) -> Result<PathBuf, String> {
        let path = self.validate(id)?;
        if id == 0 || self.cancelled || self.node(id).skipped != 0 {
            return Err("Cannot recycle a scan root or partially scanned item".into());
        }
        let mut stack = vec![id];
        while let Some(child) = stack.pop() {
            let entry = self.node(child);
            if entry.kind == Kind::File && entry.links != 1 {
                return Err("Hard-linked files cannot be recycled here".into());
            }
            let target = self.validate(child)?;
            if entry.kind == Kind::Folder {
                let mut names: HashSet<&OsStr> = entry
                    .children
                    .iter()
                    .map(|&n| self.node(n).name.as_ref())
                    .collect();
                for name in Native.entries(&target, entry.identity.ok_or(CHANGED)?)? {
                    if !names.remove(name?.as_os_str()) {
                        return Err(CHANGED.into());
                    }
                }
                if !names.is_empty() {
                    return Err(CHANGED.into());
                }
                stack.extend_from_slice(&entry.children);
            }
        }
        self.validate(id)?;
        Ok(path)
    }
}

fn check_ancestors(root: &Path) -> Result<(), String> {
    if !root.is_absolute()
        || root
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err("Select an absolute local folder".into());
    }
    let entries: Vec<_> = root
        .ancestors()
        .skip(1)
        .filter(|p| p.is_absolute())
        .collect();
    for p in entries.into_iter().rev() {
        if !Native.metadata(p)?.folder {
            return Err(CHANGED.into());
        }
    }
    Ok(())
}

pub fn scan(
    root: &Path,
    cancel: &AtomicBool,
    progress: impl FnMut(Progress),
) -> Result<Snapshot, String> {
    check_ancestors(root)?;
    let mut result = scan_with(&Native, root, cancel, progress)?;
    result.native = true;
    Ok(result)
}

/// Same scanner for native providers, deterministic fixtures and benchmarks.
/// Snapshots created here are never eligible for native actions.
pub fn scan_with(
    provider: &impl Provider,
    root: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<Snapshot, String> {
    let start = Instant::now();
    let mut last = start;
    let mut bytes = 0u128;
    let (mut files, mut folders, mut skipped) = (0u32, 0u32, 0u32);
    let root_meta = provider.metadata(root)?;
    if !root_meta.folder {
        return Err("Choose a directory".into());
    }
    let mut seen = HashSet::from([root_meta.identity]);
    let mut linked: HashMap<Identity, u32> = HashMap::new();
    let mut pending = vec![0u32];
    let mut snapshot = Snapshot {
        root: root.to_owned(),
        mount: root_meta.mount,
        nodes: vec![Node::new(
            root.file_name().unwrap_or(root.as_os_str()).to_owned(),
            0,
            Ok(root_meta),
        )],
        cancelled: false,
        native: false,
        cache: Mutex::new(None),
    };
    macro_rules! report {
        () => {
            progress(Progress {
                files: files.to_string(),
                folders: folders.to_string(),
                bytes: bytes.to_string(),
                skipped: skipped.to_string(),
                elapsed_ms: start.elapsed().as_millis().to_string(),
            })
        };
    }
    report!();
    'scan: while let Some(parent) = pending.pop() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let dir = snapshot.path(parent).unwrap();
        let expected = snapshot.node(parent).identity.unwrap();
        let entries = provider.entries(&dir, expected);
        let mut iter = match entries {
            Ok(iter) => iter,
            Err(reason) => {
                let folder = &mut snapshot.nodes[parent as usize];
                folder.reason = Some(reason);
                folder.skipped += 1;
                skipped += 1;
                continue;
            }
        };
        loop {
            if cancel.load(Ordering::Relaxed) {
                break 'scan;
            }
            let name = match iter.next() {
                Some(Ok(n)) => n,
                Some(Err(reason)) => {
                    let folder = &mut snapshot.nodes[parent as usize];
                    folder.reason = Some(reason);
                    folder.skipped += 1;
                    skipped += 1;
                    break;
                }
                None => break,
            };
            let path = dir.join(&name);
            let id = snapshot.nodes.len() as u32;
            if id >= GROUP {
                return Err("Too many entries for one scan. Choose a smaller folder.".into());
            }
            let meta = provider.metadata(&path).and_then(|m| {
                if m.mount != root_meta.mount || m.identity.volume != root_meta.identity.volume {
                    Err("Mount boundary")
                } else if m.folder && !seen.insert(m.identity) {
                    Err("Repeated directory or cycle")
                } else {
                    Ok(m)
                }
            });
            let mut node = Node::new(name, parent, meta);
            if let Ok(m) = meta {
                if m.folder {
                    folders += 1;
                    pending.push(id);
                } else {
                    files += 1;
                    if m.links > 1 {
                        // Enumeration order varies. Choose the smallest native
                        // path and reconcile every alias once traversal ends.
                        if let Some(&owner) = linked.get(&m.identity) {
                            if path < snapshot.path(owner).unwrap() {
                                bytes -= snapshot.node(owner).allocated;
                                linked.insert(m.identity, id);
                            } else {
                                node.owner = Some(owner);
                            }
                        } else {
                            linked.insert(m.identity, id);
                        }
                    }
                    bytes += node.bytes(Metric::Allocated);
                }
            }
            skipped += node.skipped;
            snapshot.nodes.push(node);
            snapshot.nodes[parent as usize].children.push(id);
            if last.elapsed() >= Duration::from_millis(100) {
                report!();
                last = Instant::now();
            }
        }
    }
    drop(seen);
    snapshot.cancelled = cancel.load(Ordering::Relaxed);
    report!();
    // The arena always inserts a parent first. Reverse iteration aggregates
    // every node exactly once without recursion or counting directory data.
    let nodes = &mut snapshot.nodes;
    for i in (1..nodes.len()).rev() {
        let (prefix, suffix) = nodes.split_at_mut(i);
        let n = &mut suffix[0];
        if n.kind == Kind::File && n.links > 1 {
            n.owner = linked
                .get(&n.identity.unwrap())
                .copied()
                .filter(|&id| id != i as u32);
        }
        let parent = &mut prefix[n.parent as usize];
        parent.allocated += n.bytes(Metric::Allocated);
        parent.logical += n.logical;
        parent.count += n.count;
        parent.skipped += n.skipped;
    }
    drop(linked);
    // Colors are assigned once from the initial allocated ranking, including
    // stable name tie breaks, and then inherited on every drill-down.
    let mut top: Vec<_> = nodes[0]
        .children
        .iter()
        .copied()
        .filter(|&i| nodes[i as usize].kind == Kind::Folder)
        .collect();
    top.sort_unstable_by(|&a, &b| {
        let (a, b) = (&nodes[a as usize], &nodes[b as usize]);
        b.allocated
            .cmp(&a.allocated)
            .then_with(|| a.name.cmp(&b.name))
    });
    for (color, id) in top.iter().enumerate() {
        nodes[*id as usize].color = color as u32;
    }
    for i in 1..nodes.len() {
        let parent = nodes[i].parent as usize;
        if parent != 0 {
            nodes[i].color = nodes[parent].color;
        } else if nodes[i].kind != Kind::Folder {
            nodes[i].color = top.len() as u32;
        }
    }
    snapshot.cancelled |= cancel.load(Ordering::Relaxed);
    Ok(snapshot)
}

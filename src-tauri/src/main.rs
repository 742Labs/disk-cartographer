#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dialog;

use disk_core::{Bookmark, Metric, Progress, Query, Snapshot, View};
use disk_native::{Action, Volume};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, Manager, State, WebviewWindow};

const STALE: &str = "This scan is no longer active.";
const BUSY: &str = "A scan or file operation is already in progress.";
type Answer<T> = Result<T, String>;

#[derive(Default)]
struct Session {
    serial: u32,
    root: Option<PathBuf>,
    snapshot: Option<Arc<Snapshot>>,
    restore: Option<(Bookmark, Option<Bookmark>)>,
    drives: Vec<Volume>,
    cancel: Arc<AtomicBool>,
    running: bool,
    acting: bool,
    clipboard: Option<arboard::Clipboard>,
}
impl Session {
    fn current(&self, serial: u32) -> Answer<Arc<Snapshot>> {
        if self.serial != serial {
            return Err(STALE.into());
        }
        self.snapshot.clone().ok_or_else(|| STALE.into())
    }
    fn reserve(&mut self, root: PathBuf) -> Answer<u32> {
        if self.running || self.acting {
            return Err(BUSY.into());
        }
        self.serial = self
            .serial
            .checked_add(1)
            .ok_or("Restart the application.")?;
        self.root = Some(root);
        self.cancel = Arc::default();
        self.snapshot = None;
        Ok(self.serial)
    }
}

type Shared = Mutex<Session>;
type App<'a> = State<'a, Shared>;

#[derive(serde::Serialize)]
struct Choices {
    drives: Vec<Volume>,
    documents: bool,
    windows: bool,
}

fn documents(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().document_dir().ok().filter(|p| p.is_absolute())
}

#[tauri::command]
async fn choices(app: tauri::AppHandle, state: App<'_>) -> Answer<Choices> {
    let drives = background(disk_native::volumes).await?;
    state.lock().unwrap().drives = drives.clone();
    Ok(Choices {
        drives,
        documents: documents(&app).is_some(),
        windows: cfg!(windows),
    })
}

#[tauri::command]
fn begin(
    window: WebviewWindow,
    state: App<'_>,
    source: String,
    previous: Option<(u32, u32, Option<u32>)>,
) -> Answer<Option<u32>> {
    // The renderer supplies a choice, never a native path.
    let path = match source.as_str() {
        "folder" => match dialog::pick(&window) {
            Some(p) => Some(p),
            None => return Ok(None),
        },
        "documents" => documents(window.app_handle()),
        "rescan" => state.lock().unwrap().root.clone(),
        _ => state
            .lock()
            .unwrap()
            .drives
            .iter()
            .find(|d| d.id == source && d.unavailable.is_none())
            .map(|d| d.path.clone()),
    }
    .ok_or("That location is unavailable. Refresh your drives.")?;
    let mut s = state.lock().unwrap();
    let saved = if let ("rescan", Some((generation, scope, selected))) = (source.as_str(), previous)
    {
        let old = s.current(generation)?;
        old.bookmark(scope)
            .map(|folder| (folder, selected.and_then(|id| old.bookmark(id))))
    } else {
        None
    };
    let serial = s.reserve(path)?;
    s.restore = saved;
    Ok(Some(serial))
}

async fn background<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Answer<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "Background operation interrupted.".into())
}

#[tauri::command]
async fn scan(
    state: App<'_>,
    serial: u32,
    progress: Channel<Progress>,
) -> Answer<Option<(u32, Option<u32>)>> {
    let (root, cancel, saved) = {
        let mut s = state.lock().unwrap();
        if s.serial != serial || s.running || s.acting || s.snapshot.is_some() {
            return Err(STALE.into());
        }
        let root = s.root.clone().ok_or(STALE)?;
        s.running = true;
        (root, s.cancel.clone(), s.restore.take())
    };
    let result = background(move || {
        let snapshot = disk_core::scan(&root, &cancel, |p| {
            let _ = progress.send(p);
        })?;
        let resume = saved.and_then(|(folder, selection)| {
            let scope = snapshot.restore(&folder)?;
            let selected = selection.and_then(|item| snapshot.restore(&item));
            Some((scope, selected))
        });
        Ok::<_, String>((snapshot, resume))
    })
    .await;
    let mut s = state.lock().unwrap();
    s.running = false;
    if serial != s.serial {
        return Err(STALE.into());
    }
    let (snapshot, resume) = result??;
    s.snapshot = Some(Arc::new(snapshot));
    Ok(resume)
}

#[tauri::command]
fn cancel(state: App<'_>, serial: u32) -> Answer<()> {
    let s = state.lock().unwrap();
    if serial != s.serial {
        return Err(STALE.into());
    }
    s.cancel.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
async fn query(state: App<'_>, serial: u32, request: Query) -> Answer<View> {
    let index = state.lock().unwrap().current(serial)?;
    background(move || index.query(&request)).await?
}

#[tauri::command]
fn copy_path(state: App<'_>, serial: u32, id: u32) -> Answer<()> {
    let mut s = state.lock().unwrap();
    let path = s.current(serial)?.path(id).ok_or("Unknown item.")?;
    let text = path
        .to_str()
        .ok_or("This path cannot be copied losslessly as text.")?;
    if s.clipboard.is_none() {
        s.clipboard = Some(arboard::Clipboard::new().map_err(|_| "Clipboard unavailable.")?)
    }
    s.clipboard
        .as_mut()
        .unwrap()
        .set_text(text)
        .map_err(|_| "Clipboard unavailable.".into())
}

#[tauri::command]
async fn eligibility(state: App<'_>, serial: u32, id: u32) -> Answer<()> {
    let index = state.lock().unwrap().current(serial)?;
    if index.is_cancelled() {
        return Err("Finish a complete scan before moving items.".into());
    }
    background(move || disk_native::can_trash(&index, id)).await?
}

#[derive(serde::Serialize)]
struct Outcome {
    message: String,
    refresh: bool,
}

async fn perform(
    window: WebviewWindow,
    index: Arc<Snapshot>,
    id: u32,
    action: Action,
) -> Answer<Outcome> {
    if action == Action::Trash {
        if index.is_cancelled() {
            return Err("Finish a complete scan before moving items.".into());
        }
        let copy = index.clone();
        background(move || disk_native::can_trash(&copy, id)).await??;
        let item = index.detail(id, Metric::Allocated).ok_or(STALE)?;
        let exact = index.path(id).ok_or(STALE)?;
        let prompt=format!("Move this {} and all its contents?\n\n{}\n\n{} bytes attributed on disk · {} files\n{} skipped in this item. Space recovered can differ.",
            item.kind,exact.display(),item.bytes,item.count,item.skipped);
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let parent = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(dialog::confirm(&parent, prompt));
            })
            .map_err(|_| "Dialog unavailable.")?;
        if !background(move || rx.recv().unwrap_or(false)).await? {
            return Ok(Outcome {
                message: "Move cancelled.".into(),
                refresh: false,
            });
        }
    }
    // The active scan is pinned by 'acting' across the native confirmation.
    let message = background(move || disk_native::action(&index, id, action)).await??;
    Ok(Outcome {
        message,
        refresh: action == Action::Trash,
    })
}

#[tauri::command]
async fn file_action(
    window: WebviewWindow,
    state: App<'_>,
    serial: u32,
    id: u32,
    action: Action,
) -> Answer<Outcome> {
    let index = {
        let mut s = state.lock().unwrap();
        if s.acting {
            return Err(BUSY.into());
        }
        let index = s.current(serial)?;
        s.acting = true;
        index
    };
    let result = perform(window, index, id, action).await;
    let mut s = state.lock().unwrap();
    s.acting = false;
    if result.as_ref().is_ok_and(|out| out.refresh) {
        s.snapshot = None;
    }
    result
}

fn local_page(url: &tauri::Url) -> bool {
    matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None)
    ) || (cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(1420))
}

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("local-navigation")
                .on_navigation(|_, url| local_page(url))
                .build(),
        )
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![
            choices,
            begin,
            scan,
            cancel,
            query,
            copy_path,
            eligibility,
            file_action
        ])
        .run(tauri::generate_context!())
        .expect("desktop runtime failed");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_local_pages_can_navigate() {
        for address in ["tauri://localhost/", "http://tauri.localhost/"] {
            assert!(local_page(&address.parse().unwrap()));
        }
        for address in [
            "https://example.org/",
            "http://tauri.localhost.example.org",
            "file:///some/file",
        ] {
            assert!(!local_page(&address.parse().unwrap()));
        }
    }
    #[test]
    fn active_operations_pin_the_generation() {
        let mut s = Session::default();
        let old = s.reserve("mock".into()).unwrap();
        s.acting = true;
        assert!(s.reserve("replacement".into()).is_err());
        s.acting = false;
        assert_ne!(old, s.reserve("replacement".into()).unwrap());
        assert!(s.current(old).is_err());
    }
}

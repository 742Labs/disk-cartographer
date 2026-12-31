//! Run a single case per process for an independent peak resident set.
//! cargo run --release --example bench -- 1000000 wide
use disk_core::{scan_with, Identity, Metadata, Names, Provider, Query};
use std::{
    cell::Cell,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};

struct Generated<'a> {
    entries: usize,
    wide: bool,
    stop: Option<&'a AtomicBool>,
    requested: Cell<Option<Instant>>,
}

impl Provider for Generated<'_> {
    fn metadata(&self, path: &Path) -> Result<Metadata, &'static str> {
        let name = path.file_name().unwrap().to_str().unwrap();
        let folder = !name.starts_with('F');
        let id = if name == "Root" {
            0
        } else {
            name[1..].parse::<u64>().unwrap() + 1
        };
        if let Some(stop) = self.stop {
            if !folder && id == 50_000 {
                self.requested.set(Some(Instant::now()));
                stop.store(true, Ordering::Relaxed);
            }
        }
        let size = (1 + id.wrapping_mul(2_654_435_761) % 1_000_003) * 4096;
        Ok(Metadata {
            identity: Identity {
                volume: 1,
                file: ((id as u128) * 2 + u128::from(folder)).to_le_bytes(),
            },
            folder,
            mount: 1,
            logical: size,
            allocated: Some(size),
            links: 1,
            modified: Some(0),
        })
    }
    fn entries<'a>(&'a self, path: &Path, _: Identity) -> Result<Names<'a>, &'static str> {
        let name = path.file_name().unwrap().to_str().unwrap();
        if !self.wide && name == "Root" {
            return Ok(Box::new(
                (0..self.entries.div_ceil(1000)).map(|i| Ok(format!("D{i}").into())),
            ));
        }
        let (start, end) = if self.wide {
            (0, self.entries)
        } else {
            let start = name[1..].parse::<usize>().unwrap() * 1000;
            (start, self.entries.min(start + 1000))
        };
        Ok(Box::new((start..end).map(|i| Ok(format!("F{i}").into()))))
    }
}

#[cfg(windows)]
fn peak_kib() -> usize {
    use windows_sys::Win32::System::{
        ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::GetCurrentProcess,
    };
    let mut info = PROCESS_MEMORY_COUNTERS::default();
    let size = std::mem::size_of_val(&info) as u32;
    // SAFETY: The pseudo-handle is the current process and the buffer has
    // exactly the layout and size required by GetProcessMemoryInfo.
    assert_ne!(
        unsafe { GetProcessMemoryInfo(GetCurrentProcess(), &mut info, size) },
        0
    );
    info.PeakWorkingSetSize / 1024
}
#[cfg(target_os = "linux")]
fn peak_kib() -> usize {
    // SAFETY: getrusage initializes this properly sized output structure.
    let mut info: libc::rusage = unsafe { std::mem::zeroed() };
    assert_eq!(unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut info) }, 0);
    info.ru_maxrss as usize
}

fn main() {
    let entries = std::env::args().nth(1).unwrap().parse::<usize>().unwrap();
    let wide = std::env::args().nth(2).unwrap() == "wide";
    assert!(matches!(entries, 100_000 | 1_000_000));
    let flag = AtomicBool::new(false);
    let mut provider = Generated {
        entries,
        wide,
        stop: None,
        requested: Cell::new(None),
    };
    let mut first = None;
    let start = Instant::now();
    let snapshot = scan_with(&provider, Path::new("Root"), &flag, |p| {
        if p.files != "0" && first.is_none() {
            first = Some(start.elapsed());
        }
    })
    .unwrap();
    let scan = start.elapsed();
    let mut q = Query::default();
    let view = snapshot.query(&q).unwrap();
    assert_eq!(view.total, entries.to_string());
    if std::env::args().nth(3).as_deref() == Some("--snapshot") {
        serde_json::to_writer(std::io::stdout().lock(), &view).unwrap();
        return;
    }
    let ready = start.elapsed();
    let mut timings = vec![];
    for (i, row) in view.rows.iter().enumerate().take(40) {
        q.offset = (entries - 80) * i / 40;
        q.selected = Some(row.id);
        let t = Instant::now();
        let result = snapshot.query(&q).unwrap();
        std::hint::black_box(serde_json::to_vec(&result).unwrap());
        timings.push(t.elapsed());
    }
    timings.sort();
    let peak = peak_kib();
    drop(snapshot);
    provider.stop = Some(&flag);
    let partial = scan_with(&provider, Path::new("Root"), &flag, |_| {}).unwrap();
    let cancel = provider.requested.get().unwrap().elapsed();
    assert!(partial.is_cancelled());
    println!("files={entries} wide={wide} first_progress={:?} scan={scan:?} first_view={ready:?} peak_kib={peak} page_select_serialize_p50={:?} p95={:?} cancellation={cancel:?}",first.unwrap(),timings[19],timings[37]);
}

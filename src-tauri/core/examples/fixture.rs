//! One JSON request per line. No native access or scanning of input paths.
#[path = "../tests/support/mod.rs"]
mod support;
use disk_core::Query;
use serde::Deserialize;
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
struct Request {
    many: bool,
    query: Query,
}
fn main() -> io::Result<()> {
    let maps = [support::fixture(false), support::fixture(true)];
    let mut out = io::stdout().lock();
    for input in io::stdin().lock().lines() {
        let request = serde_json::from_str::<Request>(&input?).map_err(|e| e.to_string());
        match request.and_then(|r| maps[usize::from(r.many)].query(&r.query)) {
            Ok(view) => serde_json::to_writer(&mut out, &view)?,
            Err(error) => serde_json::to_writer(&mut out, &serde_json::json!({"error":error}))?,
        }
        writeln!(out)?;
        out.flush()?;
    }
    Ok(())
}

# Scanner and camera benchmarks

The Rust core produced a first query result for one million synthetic files in about one second on the reference machine. The two experiments below time the index and the camera separately. They exclude real drive latency and the desktop bridge.

## Reference run

Windows 11 Pro x64, build 26300, Intel Core i7-13620H with 16 logical processors, Rust 1.101.0, Cargo release profile. Each case ran once in a fresh process. Times are in milliseconds. Peak memory is in KiB.

| Files | Shape | First progress | Scan | First view | Peak KiB | Query p50 | Query p95 | Cancel |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100,000 | Wide | 50.78 | 52.55 | 73.75 | 30,124 | 0.120 | 0.178 | 0.756 |
| 100,000 | Tree | 53.29 | 55.06 | 82.09 | 30,340 | 0.560 | 0.987 | 0.693 |
| 1,000,000 | Wide | 100.00 | 625.78 | 1,001.41 | 221,548 | 0.138 | 0.151 | 0.756 |
| 1,000,000 | Tree | 100.01 | 541.53 | 957.67 | 225,368 | 3.870 | 7.345 | 22.315 |

## Reproduce on Windows or Linux

From the repository root, run each command separately.

```sh
cargo run --release --manifest-path src-tauri/core/Cargo.toml --example bench -- 100000 wide
cargo run --release --manifest-path src-tauri/core/Cargo.toml --example bench -- 100000 tree
cargo run --release --manifest-path src-tauri/core/Cargo.toml --example bench -- 1000000 wide
cargo run --release --manifest-path src-tauri/core/Cargo.toml --example bench -- 1000000 tree
```

[The benchmark provider](../src-tauri/core/examples/bench.rs) generates short names, distinct identities and deterministic sizes on demand. Wide places every file in the root. Tree has one level of subfolders with 1,000 files each. Only metadata exists in memory.

- **First progress** measures time from scan start to the first callback with a nonzero file count. Short scans reach their final callback before the normal 100 ms reporting interval.
- **Scan** includes enumeration, aggregation and color assignment. **First view** starts at the same point and includes the initial ranking and map query. It ends before serialization.
- **Peak memory** samples the process high-water mark after query timing, before the cancellation run. Windows reports [peak working set](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters) in bytes, divided here by 1,024. Linux reports [maximum resident set](https://man7.org/linux/man-pages/man2/getrusage.2.html) in KiB.
- **Query p50 and p95** are the 20th and 38th times in 40 sorted samples. Each sample changes the selected item and page offset, reuses the ranking, builds an 80-row view with map data and serializes it to JSON. The tree exposes more separate folder parcels, increasing work per response.
- **Cancel** measures time from setting the cancellation flag at synthetic file ID 50,000 until a second scan returns a partial snapshot. The tree visits folders in reverse insertion order, so it reaches this ID later than the wide case. Native calls that block can exceed the two-second target.

## Camera navigation

Use `node tests/camera-bench.mjs` after installing the frontend dependencies and Playwright Chromium. This optional benchmark builds the production frontend under `.local/camera-bench` and serves it on the loopback interface at port 1422. Playwright supplies each Rust benchmark's initial query response to the app. The run fails if camera movement requests another query.

We used the Windows machine above with headless Chromium 161.0.8219.4, ANGLE Vulkan SwiftShader WebGL2, 1280 × 720 and a device pixel ratio of 1. Each gesture starts with a 12-step warmup. The middle-button drag then moves 720 pixels across and 120 down. The left-button drag moves 180 across and 120 down. Both use 180 input steps.

| Files | Shape | Parcels | Orbit updates/s | Orbit p50 / p95 ms | Pan updates/s | Pan p50 / p95 ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100,000 | Wide | 2 | 60.0 | 16.7 / 18.0 | 60.0 | 16.7 / 18.1 |
| 100,000 | Tree | 100 | 60.0 | 16.7 / 18.1 | 60.0 | 16.8 / 18.2 |
| 1,000,000 | Wide | 2 | 60.0 | 16.8 / 18.2 | 60.0 | 16.7 / 18.3 |
| 1,000,000 | Tree | 1,000 | 57.2 | 17.3 / 20.2 | 44.8 | 16.7 / 18.2 |

The wide views draw the selected file and one group. The trees draw one group per folder. The benchmark pairs each pointer event with the first animation frame that observes its new camera position after the render call. It counts distinct updates between the first and last observed positions. Each case produced 180 orbit updates and 178 pan updates because the first two pan steps fall below the drag threshold.

On a second run, the million-file tree again had the slowest pan at 44.3 updates/s. Its orbit measured 58.0 updates/s. The other cases ranged from 59.7 to 60.0 updates/s. The tree draws 1,000 parcels throughout the drag. No case triggered extra queries.

These rates reflect browser scheduling and software rendering. The 30 fps desktop goal still needs confirmation on packaged WebView2 and WebKitGTK with a physical mouse. Display presentation time and physical input latency were outside this measurement.

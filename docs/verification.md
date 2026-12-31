# Verification record for 0.1.0

Use the [Desktop job list](https://github.com/742Labs/disk-cartographer/actions/workflows/desktop.yml) to check the exact commit you are installing. Each package artifact contains a SHA-256 manifest. Binaries from different build machines can have different hashes. Check the corresponding manifest after extracting the archive.

## Synthetic acceptance data

The [Rust fixture provider](../src-tauri/core/tests/support/mod.rs) builds each 80 GB tree from metadata in memory. The [browser tests](../tests/map.spec.ts) send normal queries to that same Rust code. Synthetic data and test routing are excluded from production.

| Documents | Dominant folder | What explains the space | Largest real file |
| --- | --- | --- | --- |
| [15,639 files](images/one-default.png) | Projects, 52 GB (65%) | Studio.vhdx, 48 GB (60%) | Studio.vhdx, 48 GB |
| [25,238 files](images/many-default.png) | Projects, 52 GB (65%) | Archive, 9,600 frames, 48 GB (60%) | Workshop.mp4, 7 GB (8.75%) |

In the first scan, the selected path is `Documents/Projects/Studio/Builds/Windows/VMs/Archive/Studio.vhdx`. Its share changes to 92.31% in Projects and returns to 60% on Back. In the second scan, the Archive mosaic opens the real frames. Neither Archive nor the 15,625 PDFs grouped under Notes appears as a file in the ranking.

## Design comparison

The two-axis design reference and working frontend were exercised at 1280 × 720 in dark mode. Both datasets were inspected in 3D and overhead, including diagonal rotation, ranked selection, entering Projects and going back. The initial camera, map footprint, folder colors, raised selection, contours, mosaic, upright labels, legend, rankings and inspector use the same visual conventions.

| View | One large file | Many small files |
| --- | --- | --- |
| Default | [3D](images/one-default.png) | [3D](images/many-default.png) |
| Middle drag 138 px right and 62 px up | [Rotated](images/one-rotated.png) | [Rotated](images/many-rotated.png) |
| Directly overhead | [Flat](images/one-flat.png) | [Flat](images/many-flat.png) |

The app replaces sample switches with scan and filter controls. It adds Forward, Up, coverage, tilt, fit and focus controls, plus a third list tab and native actions. Paths use the platform separator. Paging reserves a line under the rankings. Equal-size rows break ties by native name. Squarified rows can differ from binary splits for arbitrary trees. Instanced faces, lighting and label collision checks change small edges and sometimes reduce secondary labels to sizes. The map area and scope total remain consistent across projections.

## Automated evidence

- **Local Windows 11 Pro x64 build 26300** used WebView2 159.0.4402.78. A per-user NSIS install launched, displayed drives and scanned a disposable folder through the native picker. The real 3D map selected Workshop.mp4, highlighted the corresponding row and showed its path. Explorer opened Recordings with one 3.00 MiB item selected. Keyboard rotation, Flat, Enter and Back retained selection and restored 26.43% after viewing 100% in Recordings. Adding Interview.mp4 and rescanning changed 92 files to 93 and moved it to first place. The subsequent identity-preserving build kept Studio.vhdx selected across an added 94th file, updating its share from 37.47% to 32.85%. Both installations were removed. WebGL2 rendered in the installed app. The specific GPU backend was not captured.
- **Headless frontend** used Chromium 161 and SwiftShader on Windows. Fifteen unit and property tests and fourteen Playwright scenarios passed. They cover layout, percentages, camera history, pointer interruptions, repeated turns, tilt limits, wheel suppression, both software fallback paths, stale responses, search, 760 × 580 high contrast and keyboard navigation. The test bridge records native requests. The no-network assertion observes browser requests during the fixture workflow.
- **Ubuntu 24.04.5 LTS x64** passed the [installed .deb test](https://github.com/742Labs/disk-cartographer/actions/runs/52911282034/job/163809091472) under Xvfb with WebKitGTK 2.52.6, Mesa 25.2.8 and llvmpipe (LLVM 20.1.2). X11 input opened the native folder picker, scanned a temporary directory and exercised selection, diagonal middle drag, pan, zoom, Flat, keyboard control and Reset. A stationary middle click in Flat changed zero map pixels. Nautilus displayed the selected sample, the new file appeared on rescan and the package was removed. This was a virtual desktop with software graphics.
- **Windows and Ubuntu CI** run native tests, browser scenarios and packaging independently. Isolated runners have recycled a test-owned file using Windows Shell and Linux GIO. No user Trash was touched. Consult each run for the installed package smoke-test result. A compiled package alone does not establish successful desktop interaction.
- **Native and simulated cases** include native Windows sparse, compressed, resident, long Unicode and data-read-denied files. Linux native tests cover sparse allocation, invalid UTF-8, links and special files. Both exercise target replacement and hard-link attribution. Synthetic tests cover permission denial, disappearing media, mount boundaries, huge counters and deep trees. Windows cloud policy and unavailable or interrupted recycling also use deterministic test doubles.

[Benchmarks](benchmarks.md) report the Rust and browser measurements separately.

## Physical desktop checklist

Physical mouse checks remain outstanding on both targets. On each test machine record OS, webview, display scale, GPU and driver. Use only disposable files.

1. Verify the package hash, install, launch and choose the test folder. Check a known file against native allocation. Reveal it and verify the exact selection.
2. Select a file, pan, scroll and orbit past a full turn. Try both tilt limits, diagonal drags, stationary middle clicks, release outside, window switching, Flat and Back. Check for autoscroll or paste. Verify toolbar and keyboard alternatives.
3. Scroll the list, filter, clear, cancel a longer scan and rescan. Compare numbers after a change. Check the software fallback on a machine without WebGL2.
4. Only in an isolated desktop, cancel a recycle request, try a changed target and then move one disposable item. Confirm it appears in the OS bin. Never empty the bin. Uninstall the test build.

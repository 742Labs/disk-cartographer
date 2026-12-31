# Disk Cartographer

**742 Labs · Desktop preview 0.1.0 · Windows 11 x64 and Ubuntu 24.04 x86-64**

Explore what takes up space on your drives with an interactive 3D map of files and folders.

![Synthetic 80 GB Documents scan with a 48 GB virtual disk selected](docs/images/one-default.png)

## Try it

Download the artifact for your platform from a successful [Desktop workflow run](https://github.com/742Labs/disk-cartographer/actions/workflows/desktop.yml). Extract it and compare the installer’s SHA-256 with `SHA256SUMS`. The packages are unsigned. There is no release tag or automatic updater.

- **Windows** — Run `Get-FileHash -Algorithm SHA256 .\*.exe` in the extracted folder, then start the per-user setup program. Launch Disk Cartographer from Start.
- **Ubuntu** — Run `sha256sum -c SHA256SUMS` in the extracted folder, then `sudo apt install ./*.deb`. Start `disk-cartographer` as your normal user.

Select **Choose folder**, **Documents**, or **Scan drive**. The app reads file metadata after your choice. **Largest files** reaches into every subfolder. **Folders** shows the next level, and **All entries** also includes direct files, skipped entries and measured zeros. The inspector’s folder icon reveals the selection in your file manager. Its information icon opens exact sizes and other actions. Click the partial-coverage message to inspect skipped paths.

| One large file, rotated | Many small files, overhead |
| --- | --- |
| ![Selected virtual disk after orbiting](docs/images/one-rotated.png) | ![Archive contains 9,600 EXR frames](docs/images/many-flat.png) |

## Controls

| Task | Mouse | Keyboard |
| --- | --- | --- |
| Inspect | Click a parcel or row | Focus a row and press Space |
| Explore a folder or a file’s parent | Double-click | Enter |
| Pan | Drag with the left button | Focus the map and press an arrow key |
| Rotate and tilt | Hold the wheel down and drag horizontally or vertically, or do both together | Shift + arrows on the map |
| Zoom | Scroll over the map | + or − |
| Focus, fit or reset | Crosshair, Fit or Reset camera | Z to focus, 0 to reset |
| Projection | 3D or Flat | 3 or F |
| Navigate | Back, Forward, Up or a breadcrumb | Alt + Left, Right or Up |
| Find | Search or Filters | Ctrl + F, Escape clears |
| Reveal | Reveal in Explorer or Show in file manager | Ctrl + Enter |
| Scan | Choose folder on the start screen, Locations or Rescan in results | Ctrl + O, Ctrl + R |

A stationary middle click changes nothing. A middle drag leaves Flat and restores 3D when available. Rotate buttons step 15°, tilt spans 20° to 87° and zoom spans 0.6× to 4×. Tab reaches toolbar controls and rankings. A file opens only through an explicit action. Ambiguous launch targets go to the file manager.

## Reading the map

Area represents attributed storage in decimal units. The raised surface marks a selection. A mosaic represents many entries in one folder. Select it to list members. Search dims nonmatches and reports matched bytes separately. Direct files account for any portion missing from immediate folder totals.

**On disk** counts a hard-linked file once, at its first path in native lexical order. **Logical size** counts file length at each name. The app excludes directory metadata, links to other locations, nested mounts, unreadable paths and unsupported providers. Allocated, shared and compressed bytes may differ from the space recovered by moving a file. A drive’s used space can include snapshots and other data the scan cannot measure.

Scan results stay in memory. The scanner does not open file data streams, generate previews, upload paths or index in the background. Copy, reveal and open hand information to your desktop. Recycling is restricted to eligible local user data, requires native confirmation and rechecks the item. No permanent-delete fallback is implemented.

## Build from a clean checkout

Use Git, Node.js 24, pnpm 11.25.0 and stable Rust with Clippy and rustfmt. The reference build used Rust 1.101.0. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) and [WebView versions](https://v2.tauri.app/reference/webview-versions/).

**Windows** requires the MSVC x64 Rust target, Visual Studio 2022 Build Tools with Desktop development with C++, a Windows SDK and Edge WebView2. Use PowerShell. Tauri obtains its NSIS tools on the first installer build.

**Ubuntu 24.04** requires the GNU x86-64 Rust target and desktop development libraries. Use Bash.

```sh
sudo apt update
sudo apt install build-essential curl git pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libssl-dev libxdo-dev libdbus-1-dev
```

With Node and Rust installed, run these commands on either platform.

```sh
git clone https://github.com/742Labs/disk-cartographer.git
cd disk-cartographer
rustup toolchain install stable --profile minimal --component rustfmt --component clippy
npm install -g pnpm@11.25.0
pnpm install --frozen-lockfile
pnpm tauri dev
```

After closing the development window, run the [checks](CONTRIBUTING.md#checks). Package from the repository root.

| Target | Command | Output |
| --- | --- | --- |
| Windows x64 | `pnpm tauri build --bundles nsis` | `src-tauri/target/release/bundle/nsis/` |
| Ubuntu x86-64 | `pnpm tauri build --bundles deb` | `src-tauri/target/release/bundle/deb/` |

## Limits and evidence

The complete index consumes memory proportional to the number and length of names. Native calls can block cancellation. Windows skips all reparse points, including some pinned cloud folders. Long paths can be measurable yet unavailable to the Windows Shell. Linux requires mount IDs and procfs. Without WebGL2 the lists and a CPU-rendered Flat map remain available. A live scan cannot provide an atomic filesystem snapshot.

See [architecture and future ports](docs/architecture.md), [test evidence](docs/verification.md), [benchmarks](docs/benchmarks.md), [security guidance](SECURITY.md) and [contributing](CONTRIBUTING.md). The owner has not selected a project license. [Third-party notices](THIRD_PARTY.md) apply to their respective components.

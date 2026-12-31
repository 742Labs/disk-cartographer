# Third-party software

[THIRD-PARTY.txt](notices/THIRD-PARTY.txt) lists package versions, upstream licenses, source links and the full notice texts collected for the two desktop builds. Each number in its index points to a notice. Identical notices appear once. Only the named third-party components are covered. The owner has not selected a license for Disk Cartographer.

## What the inventory includes

- The web interface embeds React, React DOM, Scheduler, Three.js, Lucide icons, the Tauri JavaScript API and generated runtime code from Vite and Rolldown. Lucide's notice includes the MIT attribution for icons derived from Feather.
- The native inventory combines normal and build dependencies of the Windows MSVC and Linux GNU x86-64 targets from [Cargo.lock](src-tauri/Cargo.lock). Some packages only generate code or apply to one OS. The unmodified MPL 2.0 sources are available from the exact crate archive links for [cssparser](https://crates.io/crates/cssparser/0.38.0), [cssparser-macros](https://crates.io/crates/cssparser-macros/0.7.1), [dtoa-short](https://crates.io/crates/dtoa-short/0.3.5), [option-ext](https://crates.io/crates/option-ext/0.2.0) and [selectors](https://crates.io/crates/selectors/0.41.0).
- The Windows build links Microsoft's [WebView2 SDK loader](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47). Its SDK license and NOTICE are included alongside the Rust bindings' MIT notice. The installer uses [NSIS 3.13](https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/), Modern UI 2, the LZMA module and [nsis_tauri_utils](https://github.com/tauri-apps/nsis-tauri-utils).
- The [Rust standard library](https://doc.rust-lang.org/stable/COPYRIGHT-library.html) has additional toolchain-specific notices. See `share/doc/rust/COPYRIGHT-library.html` under the build's `rustc --print sysroot` when the documentation component is installed. The WebView2 Runtime, Linux GTK, WebKitGTK and other system libraries are separately supplied and updated by their respective vendors or distributions. The [Microsoft runtime distribution guide](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) describes WebView2 installation.

## Refreshing notices

From the repository root, install the versions in [pnpm-lock.yaml](pnpm-lock.yaml), fetch Cargo's locked sources and run the generator. The generator reads installed packages and cached registry sources offline.

```sh
pnpm install --frozen-lockfile
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
node notices/generate.mjs
node notices/generate.mjs --check
```

Review the resulting changes before packaging. Check platform SDK versions, installer tools, generated helpers, dependencies with separate embedded components, and the files under [notices/upstream](notices/upstream). The generator checks the package inventory. It cannot determine every file linked into a binary or replace a release-specific review.

Most texts come directly from package archives. For archives that omit a workspace license, the additional sources are the [dlopen2 workspace](https://github.com/OpenByteDev/dlopen2/blob/cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE), [webview2-rs bindings](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) and [macros](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE). The [alloc-stdlib workspace notice](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) matches alloc-no-stdlib. The [clipboard-win Boost license](https://github.com/DoumanAsh/clipboard-win/blob/f5c82a7986ab40b61fc11969cdc10a243e73c175/LICENSE) matches error-code. The [selectors source header](https://github.com/servo/stylo/blob/34d25f741765a0bdb894f8271852e633299352d8/selectors/lib.rs) refers to the MPL 2.0 text also supplied by cssparser.

The other supplemental texts come from the [Rust 1.101.0 repository](https://github.com/rust-lang/rust/blob/1.101.0/LICENSE-MIT), the Microsoft.Web.WebView2 1.0.3800.47 NuGet archive and the NSIS 3.13 and nsis_tauri_utils 0.6.1 archives used for the Windows installer.

# Contributing to Disk Cartographer

Start a change on a branch from current `main`. Keep storage and identity logic in the Rust core, native capabilities in the platform adapters, and camera input independent of layout. Include a regression test for behavior changes. Use synthetic names and test-owned directories. Keep local paths, volume IDs, account information, real scan images and private documents out of commits and issues.

## Checks

From a [clean checkout with the platform prerequisites](README.md#build-from-a-clean-checkout), run the following on Windows or Ubuntu.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium --only-shell
pnpm lint
pnpm test
pnpm build
pnpm e2e
```

The browser suite uses a loopback-only test server and a Rust example that supplies metadata-only fixtures. It regenerates synthetic images in `docs/images/`. Review those separately before committing because fonts and antialiasing differ across machines.

Run native checks in **Windows PowerShell**.

```powershell
foreach ($crate in 'src-tauri/core', 'src-tauri/native', 'src-tauri') {
    cargo fmt --manifest-path "$crate/Cargo.toml" --check
    if ($LASTEXITCODE) { throw 'Formatting failed' }
    cargo clippy --locked --release --manifest-path "$crate/Cargo.toml" --all-targets -- -D warnings
    if ($LASTEXITCODE) { throw 'Lint failed' }
    cargo test --locked --release --manifest-path "$crate/Cargo.toml"
    if ($LASTEXITCODE) { throw 'Tests failed' }
}
pnpm tauri build --bundles nsis
Get-FileHash -Algorithm SHA256 src-tauri/target/release/bundle/nsis/*.exe
```

Run native checks in **Ubuntu Bash**.

```bash
set -e
for crate in src-tauri/core src-tauri/native src-tauri; do
  cargo fmt --manifest-path "$crate/Cargo.toml" --check
  cargo clippy --locked --release --manifest-path "$crate/Cargo.toml" --all-targets -- -D warnings
  cargo test --locked --release --manifest-path "$crate/Cargo.toml"
done
pnpm tauri build --bundles deb
sha256sum src-tauri/target/release/bundle/deb/*.deb
```

[The workflow](.github/workflows/desktop.yml) supplies desktop test dependencies and runs installation checks. The installed Windows and recycle tests are reserved for disposable machines. Never run them against a personal profile, point them at user data or empty Trash. Use [the verification checklist](docs/verification.md) for physical testing.

Changes to dependencies should update lockfiles and [third-party notices](THIRD_PARTY.md). Include the target OS, renderer and exact checks performed in a pull request. Follow [security guidance](SECURITY.md) for private reports. The project owner controls licensing, signing, tags and releases.

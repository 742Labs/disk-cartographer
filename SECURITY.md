# Security

## Report a vulnerability privately

Use [Report a vulnerability](https://github.com/742Labs/disk-cartographer/security/advisories/new) if available. If the repository has no private reporting form, [ask for a private contact](https://github.com/742Labs/disk-cartographer/issues/new) without describing the problem in public. [GitHub explains how private reporting works](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).

Include the version or commit, OS and WebView versions, impact, expected behavior and a minimal reproduction using disposable files. Keep personal paths, volume identifiers, scan results, credentials, screenshots of real data and exploit details out of public issues, logs and pull requests. Test recycling only in an isolated environment.

## Threat model

Disk Cartographer runs with the signed-in user's permissions. Its main risks are exposing sensitive paths, crossing a filesystem boundary, launching an unintended program or moving the wrong item. It treats filenames, mount topology and requests from the WebView as untrusted.

- **Scanning.** A user chooses a location. The scanner reads directory entries and metadata, keeps its index in memory and skips unsupported boundaries. It requests no elevation, file contents, thumbnails, analytics or uploads. A filesystem driver, file picker or explicitly invoked external app may perform its own I/O.
- **WebView.** The production [content security policy and capabilities](src-tauri/tauri.conf.json) limit scripts to the app, connections to IPC, and grant no generic shell or filesystem plugin permissions. Names render as text. The Rust side resolves choices and item IDs into native paths and checks the scan generation. The renderer can see metadata for an active scan, so treat the app window and copied paths as sensitive.
- **File actions.** Selecting a file never launches it. Explicit open uses a document allowlist and sends ambiguous types to the file manager. External apps and clipboard managers can retain information. A move requires native confirmation with Cancel selected, a pinned scan, eligibility checks and revalidation of the target, ancestry and folder contents. Unsupported locations, links and partial targets are refused. The only move destinations are the OS Recycle Bin and Trash. There is no permanent deletion fallback.
- **Limits.** Revalidation and the OS operation are separate calls. Another process could change a path between them. Avoid moving items from a directory controlled by an untrusted writer. Very large trees and blocked OS calls can consume memory or delay cancellation. The app relies on the OS, WebView, desktop services, default document handlers and filesystem drivers. It cannot protect against a compromised host or guarantee recovery after recycling.

## Build and release

Review dependency and [third-party notice](THIRD_PARTY.md) changes together. Use locked dependencies and run pull requests without signing or publication secrets. A checksum can detect changed bytes against a trusted reference. Treat unsigned packages as unsigned and verify their source before installation.

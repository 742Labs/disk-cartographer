# Architecture and storage semantics

Disk Cartographer builds one in-memory index for each location the user selects. The desktop shell owns the native paths. The map, rankings and inspector share one view of the index.

## From a folder to a map

1. [The Tauri host](../src-tauri/src/main.rs) resolves a drive ID, the native folder picker, Documents or the previous scan root. It assigns a new scan number and invalidates earlier item IDs. A running scan or file action holds its place until it finishes.
2. [The Rust scanner](../src-tauri/core/src/lib.rs) runs on one background worker. Its provider can enumerate names and read metadata. An explicit stack holds pending directory IDs. The worker checks cancellation between entries, reports counts and bytes roughly every 100 ms while advancing, then aggregates children into parents in reverse insertion order. Cancellation returns a partial index. An outstanding OS call can delay completion.
3. [Queries](../src-tauri/core/src/query.rs) take a scope, metric, filters, ordering, page and selection. Rust caches one matching set and ranking per snapshot. Paging and selection reuse that work. A changed scope, filter, metric or sort may traverse and sort the subtree again. React discards superseded responses.
4. [The layout](../src/layout.ts) squarifies each set of siblings by weight, breaking ties by item ID. Each parent contributes exactly its children's area before borders. [The viewport](../src/map/index.tsx) uses Three.js instancing, an orthographic camera and a canvas overlay for labels. A failed or lost WebGL context switches to a canvas overhead map with the same hit testing and list navigation. Camera movement stays in the webview.

## What the numbers mean

| Measure | Interpretation |
| --- | --- |
| Logical | File length for every named entry, including hard-link aliases. |
| Allocated | Storage the provider reports for that file. An unavailable value stays unknown. A measured zero is valid. |
| Attributed | Allocation assigned once per hard-linked file within a scan. The first path in native lexical order owns the bytes. Its aliases still show the shared identity and reported allocation. |
| Folder size | Sum of child weights in the selected metric, including direct files. Directory metadata contributes no extra map area. |
| Matched bytes | Union of matching subtrees. A matching folder and a matching child contribute the child's bytes once. Percentages still use the full current scope. |

Drilling into a folder keeps the original hard-link owner, even if it lies outside the new view. A fresh scan chooses an owner among the paths it sees. Scanning a changing tree can therefore yield different results. Volume usage also includes inaccessible data, filesystem overhead and snapshots. Compression, sharing and clones can affect how much storage a removal frees.

Byte sums use Rust `u128`. Counts and byte values cross the application boundary as decimal strings. TypeScript uses `BigInt` for weights and converts ratios and drawing coordinates to floating point. One GB means 1,000,000,000 bytes.

## Platform boundaries

- **Windows** uses verbatim Unicode drive paths, attribute-only handles, no-recall and open-reparse-point flags. The scanner skips offline entries and all reparse points, including some locally available cloud folders. It reads [allocation and end of file](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_standard_info), [volume and file identity](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info) and [compressed or sparse size](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_compression_info) from the handle. The Windows fixture compares sparse and compressed results with [GetCompressedFileSizeW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getcompressedfilesizew).
- **Linux** preserves native filename bytes. The scanner pins paths with [openat2](https://man7.org/linux/man-pages/man2/openat2.2.html) or walks components without following links. It checks [statx](https://man7.org/linux/man-pages/man2/statx.2.html) field availability and multiplies allocated blocks by 512 with overflow checking. It requires mount IDs and procfs. A changed mount ID excludes nested mounts, including bind mounts. Devices, sockets, pipes and virtual kernel trees are skipped.
- **Actions** resolve real item IDs through [the native adapters](../src-tauri/native/src/lib.rs). After confirmation, recycling checks identity, ancestry, measurements and folder membership again. Unknown targets, partial subtrees, hard links and scan roots are ineligible. Windows uses [RecycleItem](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-itransfersource-recycleitem) and Linux uses [GIO Trash](https://docs.gtk.org/gio/method.File.trash.html). Failure ends the operation. Another process can still change a path between the final check and the OS handoff.

## Bounds and tradeoffs

A response includes at most 256 rows, 16 legend entries, 32 breadcrumbs and 3,200 map nodes. The map groups positive sibling weights below 1/1,400 of the scope within their parent. Selecting a grouped file can split out its own parcel. Deep single-child paths share a footprint, so the renderer can omit redundant levels. Use Entries to inspect zero-byte items, unknowns and groups. Synthetic group IDs reserve the high bit and cannot target native actions.

The full index still grows with entry count and name length. See [benchmark measurements](benchmarks.md) for the difference between indexing a tree and querying a cached ranking.

## Future ports

**macOS** would need a native folder picker, Finder and Trash adapters, plus an allocation provider that accounts for APFS sharing. For a sandboxed build, use [user-selected file access](https://developer.apple.com/documentation/security/accessing-files-from-the-macos-app-sandbox), balance security-scoped URL access and report denied locations as partial coverage. Keep persistent bookmarks opt-in.

**Android and Android on ChromeOS** would need provider-specific locators in place of the desktop provider's path arguments. Use the [Storage Access Framework](https://developer.android.com/training/data-storage/shared/documents-files) and `ACTION_OPEN_DOCUMENT_TREE` to request a user-selected tree. Keep URI grants and document IDs on the native side. Handle revoked access, restricted directories and unavailable sizes explicitly. Offer a clearly labeled logical view when allocation is unavailable and disable actions without a safe provider equivalent.

# html-FileNest

> Web-based local file manager — browse, preview, upload, and manage files from your browser. Single EXE, zero dependencies, no installation.

🌐 **Website**: [fatfatyoung.github.io/html-FileNest](https://fatfatyoung.github.io/html-FileNest/) — downloads, changelog, and the auto-update manifest ([latest.json](https://fatfatyoung.github.io/html-FileNest/latest.json)).

## Introduction

html-FileNest is a lightweight web-based file manager that runs locally on Windows. It provides a clean, modern UI (similar to VS Code's file explorer) for browsing directories, previewing files, uploading/downloading, and performing file operations — all from a web browser.

### Key Features

- 📂 **Full File Management** — Browse, create, rename, copy, move, delete, and upload files/folders
- 👁️ **Rich Preview** — Images, videos, audio, PDF, text/code (UTF-8/UTF-16/GB18030), Office (doc/docx/xls/xlsx/ppt/pptx), Design (PSD/PSB/AI), Archive browsing (ZIP/JAR/TAR/GZ/TGZ/RAR/7Z/BZ2/XZ)
- 🗂️ **Archives as Folder** — Click a ZIP/JAR/TAR/GZ/TGZ/RAR/7Z to browse its contents like a regular folder in the main file list; navigate subdirectories, preview/download files inside; archive contents are read-only (no rename/delete/copy/move) but support preview, download, and open with system handler
- 📂 **System Open** — Open any file or folder with its default system application
- 🌐 **Customizable Web UI** — Standalone `index.html` for easy personalization; dark-themed grid/list views, filename search, directory tree sidebar, sorting, and grouping
- 🔒 **Secure** — Whitelist root paths, block executables, local-origin enforcement, optional auth token
- 📁 **Full Character Support** — Perfectly handles Tibetan, Emoji, special symbols, super-long paths
- 🛡️ **Crash-Proof** — Global exception catching keeps the service alive
- ⚡ **One-Click Deploy** — Double-click to deploy, auto-start on boot, HTTPS with self-signed certificate
- 🗑️ **One-Click Uninstall** — `--uninstall` removes the service and certificates completely
- 🔄 **Service Control** — `--restart` / `--stop` commands, plus a restart button at the bottom of the left sidebar with icon and label (for config/ certificate changes and upgrades)
- 🤖 **AI-Ready API** — A file interface with a damage ceiling for machine callers: caller allowlist, scoped roots, path blacklist, recycle-by-default (see "AI-Ready File Interface" below)

## AI-Ready File Interface

When an AI agent manipulates files, the real question is not speed — it is the blast radius. Direct file access hands the agent the whole machine and relies on prompt-level discipline; html-FileNest puts **code-enforced boundaries** between the agent and your disk. Its REST API was built for machine callers from day one — the legacy `/ping`, `/open`, `/exists`, `/reveal`, `/open-folder` endpoints are kept compatible with [htmlFileAgent](https://github.com/FatFatYoung/htmlFileAgent), and the full `/api/*` surface (list, read, write, rename, move, upload, recycle, search, ...) is a stable contract for automation.

### What the API layer gives you that direct file access cannot

Direct file access has no notion of *who is calling*, *where they may reach*, or *how to take it back*. The HTTP layer adds all three — enforced by code, not by good intentions:

- 🛂 **Caller identity** — Every request is gated by the webpage allowlist (`security.allowedOrigins`): a forged `Host`, a cross-site `Origin`, or `Origin: null` gets 403 before any file is touched. The app's own UI is always allowed; every other caller must be registered explicitly. Direct file access has no equivalent gate at all.
- 🎯 **Scope** — `roots` bounds where callers can reach, and `deniedPaths` hides and locks sensitive trees entirely — the install directory holding `config.json`, certificates and cache is always denied and cannot be un-denied (the only exception is the app-managed recycle bin, which stays readable for the recycle UI's preview and download — writes remain blocked), and junction/symlink redirects into denied trees are resolved to real paths and blocked.
- ♻️ **Reversibility** — `/api/rm` moves items to the app-level recycle bin by default and only truly deletes with an explicit `purge: true`; blocked executable extensions are enforced on every write path (upload, rename, move, copy, save, new-file creation). Even a fully tricked agent has a damage ceiling.

### Where it fits

| Caller | Recommended path |
| --- | --- |
| Trusted local agent with a human in the loop | Direct file access is fine and faster |
| Web pages, remote clients, third-party agents | Through the API — the allowlist gate exists exactly for this |
| Unattended batch jobs | Through the API — recycle-by-default keeps every change recoverable |

The point is not "an AI platform" — it is the **boundary**: a bounded, reversible file surface for callers you do not fully trust, while full-power direct access stays reserved for callers you do.

> **Integration discipline for agents**: when the API is unavailable, stop and report — never fall back to raw shell access. A fallback replaces the code-enforced boundaries above with prompt-level discipline and voids every guarantee at once.

### Development direction

- ✂️ **Precise edit (`edit`/`patch`)** — change a few lines without rewriting the whole file; whole-file overwrite amplifies the risk surface (a concurrent change between read and write gets clobbered), so this gap comes first
- 📒 **Structured audit log (JSONL)** — every API call recorded with caller, action, result and timing, so "who touched what" is always answerable
- 🔁 **Idempotency keys for mutating endpoints** — a retried or timed-out delete can never delete twice
- 🔌 **MCP adapter layer** — translate standard MCP file tools onto the existing REST API so Claude/Cursor-class clients connect with zero adaptation, while the human UI and the htmlFileAgent compatibility layer stay untouched

## Architecture

```text
Browser (Chrome / Edge / Firefox)
    ↓ HTTP / HTTPS (127.0.0.1:20000 / 20443)
html-FileNest.exe (Node.js)
    ↓ File system operations (fs)
Local disk / Network shares
```

## Quick Start

### 1. Build

Prerequisites: Install [Bun](https://bun.sh) (recommended) or Node.js ≥ 18 + [pkg](https://github.com/vercel/pkg).

```bash
# Bun (recommended)
bun install
bun run build.ts

# Node.js + pkg (alternative)
npm install
npm install -g pkg
pkg src/html-FileNest.js --targets node18-win-x64 --output dist/html-FileNest.exe
```

### 2. Deploy

Send `html-FileNest.exe` to the target machine and double-click. It will automatically:
- Copy itself to `C:\html-FileNest\` (if double-clicked directly from a UNC share or mapped network drive, it first stages itself locally in `%TEMP%` before elevation)
- Deploy `index.html` to `C:\html-FileNest\index.html` (auto-extracted from the exe; edit this file to customize the UI)
- Generate `config.json` and a self-signed HTTPS certificate (skipped when `ports.https` is `0`)
- Create a scheduled task (auto-start on login) and configure least-privilege ACLs on data/cache directories
- Start the service and open a confirmation dialog

### 3. Open the File Manager

Navigate to **`http://127.0.0.1:20000/`** in your browser.

### 4. Verify

Open `http://127.0.0.1:20000/ping` — a JSON response with `"ok": true` means everything is running.

## API Reference

All API endpoints are protected by a webpage allowlist: the app's own UI origin - localhost/127.0.0.1 on the ports configured in `config.json` (hot-reloaded, so changing `ports` takes effect without restart; defaults `http://127.0.0.1:20000`, `https://127.0.0.1:20443`) is always allowed and is not subject to the list; same-origin calls whose `Origin` host matches the request `Host` are always allowed as well. Other sites must be registered in `security.allowedOrigins`, either as a full origin (`http://192.168.1.10` - exact scheme, host and port) or as a bare domain (`192.168.1.10` - exact hostname, any scheme or port). Matching is exact: no wildcards and no subdomain inheritance - `b.a.com` needs its own entry even when `a.com` is listed. An empty list (default) rejects every other site; `Origin: null` is always rejected. Requests with no `Origin` (curl, local scripts) are allowed. With `lan_mode: true` the service binds to `0.0.0.0` and the Host header gate additionally accepts this machine's hostname and interface IPs, so LAN peers can use the UI while forged hostnames remain rejected.

### Health Check

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/ping` | Service status, version, configuration summary |

### File Operations (legacy, compatible with htmlFileAgent)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/open?path=<abs>` | Open file with system default handler |
| GET | `/exists?path=<abs>` | Check if a file exists |
| GET | `/reveal?path=<abs>` | Reveal file in Explorer |
| GET | `/open-folder?path=<abs>` | Open containing folder in Explorer |

### Cache

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/cache/clear` | Clear the server-side cache (thumbnails, extracted previews) |

### File Manager API

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/roots` | List configured root directories |
| GET | `/api/drives` | List available drives (A–Z) and network share host roots; pass `?refresh=1` to force-refresh cached network share discovery |
| GET | `/api/desktop` | List the user's Desktop folder (path + entries) |
| GET | `/api/ls?path=<dir>&sort=<key>&asc=<0-1>&fast=<0-1>` | List directory contents; sort=key is name/size/mtime/ctime/type, asc=0 or 1 (source-side sort), fast=1 skips per-file stat |
| GET | `/api/stat?path=<abs>` | Get file/directory metadata (including SMB-safe creation time `ctime`) |
| POST | `/api/stat-batch` | Batched stat lookup `{paths: []}` (max 2000 per request, read-only) |
| GET | `/api/raw?path=<abs>` | Stream file content (supports Range) |
| GET | `/api/raw?path=<abs>&download=1` | Download file as attachment |
| GET | `/api/read?path=<abs>` | Read text file content (max 5 MB) |
| GET | `/api/office-preview?path=<abs>` | Office/Design preview (doc/docx/xls/xlsx/ppt/pptx/psd/psb/ai) |
| GET | `/api/thumb?path=<abs>&edge=<64-512>` | Thumbnail JPEG for images/PSD/PSB/AI (default 64px edge; optional `edge` up to 512px with cache preserved while the source file is unchanged); SVG passthrough; `.lnk` shortcuts serve the target's Explorer icon (PNG 32px); 404 when none |
| GET | `/api/file-index?root=<dir>&ext=<list>&sub=<0-1>&q=<kw>&sort=<key>&asc=<0-1>&limit=<n>&offset=<n>&scan=<0-1>` | Generic read-only local SQLite index query (guarded by origin, token, roots, deniedPaths, and extension policies); returns indexed file rows with `mtime` and `ctime` |
| GET | `/api/shortcut-info?path=<abs>` | Resolve a `.lnk` shortcut's real target (`kind`: dir/file/url). Directory and network-location targets (`\\server` host roots, `\\server\share` share roots) return `dir` — the manager navigates into them in place (host roots list their shares), matching the home page network-drive entry; file targets open by type. Roots/path-blacklist/extension policy applies to the target. If `.lnk` is listed in `blockedExtensions`, shortcuts are fully banned (open/preview/icon/create all reject) |
| GET | `/api/archive-list?path=<abs>&subdir=<dir>` | List archive contents (ZIP/JAR/TAR/GZ/TGZ/RAR/7Z, virtual directory) |
| GET | `/api/archive-extract?path=<abs>&entry=<name>` | Extract single file from archive (multi-format) |
| POST | `/api/mkdir` | Create folder `{path, name}` |
| POST | `/api/mkfile` | Create an empty file `{path, name}` (fails if the name exists) |
| GET | `/api/newfile-types` | File types registered in the Windows "New" context menu (registry `ShellNew`) |
| GET | `/api/favorites` | List favorite folders/files |
| POST | `/api/favorites` | Add a favorite `{path, type}` |
| POST | `/api/unfavorite` | Remove a favorite `{path}` |
| POST | `/api/rename` | Rename `{path, newName}` |
| POST | `/api/rm` | Move to recycle bin `{path, recursive?}` (truly deletes only with `purge: true`) |
| GET | `/api/recycle` | List recycle-bin items (original path, deletion time) |
| POST | `/api/recycle-restore` | Restore a recycled item `{id}` (name collisions get a " (restored)" suffix) |
| POST | `/api/recycle-restore-all` | Restore every recycled item at once `{}` |
| POST | `/api/recycle-purge` | Permanently delete one recycled item `{id}` |
| POST | `/api/recycle-empty` | Permanently delete everything in the recycle bin |
| GET | `/api/search?path=<abs>&q=<text>` | Recursive file/folder name search under `path` (cap 500 hits) |
| POST | `/api/props` | File/folder properties `{path}` — size, times, MD5/SHA-256 |
| POST | `/api/extract-all` | Extract a whole archive into its own folder `{path}` (skip-existing, Zip-Slip safe) |
| POST | `/api/zip-create` | Pack multiple paths into one ZIP `{paths: []}` and return it as a download |
| POST | `/api/mv` | Move `{from, to}` |
| POST | `/api/cp` | Copy `{from, to}` (recursive) |
| POST | `/api/write` | Write text file `{path, content}` |
| POST | `/api/open` | Open file/folder with system handler `{path}` |
| POST | `/api/upload?path=<dir>&name=<file>` | Upload file (stream body) |
| POST | `/api/share-copy` | Copy files to the Windows clipboard as a file drop `{paths: []}` (max 50, files only — folders reject) for sharing: paste (Ctrl+V) into a chat app and send. Local-machine callers only (403 for LAN peers); same path guards as the other file APIs (roots, path blacklist, blocked extensions) |

## Configuration

Installing or upgrading backs the current `config.json` up to `config.json.bak`, then rewrites it on the latest template: values you have set are kept (nested objects merged), keys new in this version are added with their defaults, and obsolete keys are preserved as-is. Listen binding changes need `html-FileNest.exe --restart`.

Edit `C:\html-FileNest\config.json`:

```json
{
  "ports": { "http": 20000, "https": 20443 },
  "lan_mode": false,
  "mode": "whitelist",
  "sources": {
    "default": {
      "type": "local",
      "tryAll": true,
      "roots": ["*"]
    }
  },
  "allowedExtensions": [],
  "blockExecutables": true,
  "blockedExtensions": [
    ".exe", ".bat", ".cmd", ".com", ".scr", ".ps1", ".vbs", ".vbe",
    ".js", ".jse", ".wsf", ".wsh", ".msi", ".cpl", ".hta", ".pif",
    ".reg", ".inf", ".url", ".dll"
  ],
  "cacheDir": "C:\\html-FileNest\\cache",
  "cacheMaxAgeHours": 24,
  "downloadTimeoutMs": 120000,
  "updateCheck": true,
  "allowedHosts": [],
  "deniedPaths": [],
  "security": {
    "requireLocalOrigin": true,
    "allowedOrigins": [],
    "authToken": ""
  }
}
```

### Key Configuration Options

| Field | Description |
|-------|-------------|
| `ports` | HTTP/HTTPS listening ports (default: 20000/20443) |
| `lan_mode` | `false` = listen on `127.0.0.1` only (default). `true` = listen on `0.0.0.0` so LAN peers can reach the service. Takes effect after `html-FileNest.exe --restart`. In LAN mode the Host header gate additionally accepts this machine's hostname and interface IPs (foreign hostnames are still rejected); open the firewall for the ports and consider `security.authToken`. |
| `sources.*.roots` | Allowed root paths. `"*"` = all drives. Use `"C:\\Users\\me\\*"` to restrict scope |
| `allowedExtensions` | Whitelist of allowed extensions. Empty array = no restriction |
| `deniedPaths` | Path blacklist: listed files/folders cannot be browsed, searched, read or modified (hidden from listings too). The app's own install directory is always denied (except the app-managed recycle bin, which stays readable for its preview/download; writes still blocked) |
| `blockExecutables` | Reject executable files (default: true) |
| `cacheMaxAgeHours` | Max age in hours before cached files and non-favorite thumbnails are removed by automatic cache cleanup (default: 24). Thumbnails belonging to files in your favorite folders, as well as custom `edge` thumbnails whose source file still exists unchanged, are preserved during automatic cleanup; manual `/cache/clear` still clears everything |
| `updateCheck` | Enable periodic and startup update checks against GitHub Releases (default: `true`). Set to `false` on air-gapped or LAN-only machines to disable update checks and polling cleanly |
| `security.allowedOrigins` | Webpage allowlist for API callers. The app's own UI origin (localhost/127.0.0.1 on the configured ports; defaults 20000/20443; same-origin calls with matching `Host` included) is always allowed and not subject to the list; entries are full origins (`http://192.168.1.10`: exact scheme+host+port) or bare domains (`192.168.1.10`: exact hostname, any scheme/port); exact match only - no wildcards, no subdomain inheritance (`b.a.com` needs its own entry); empty list (default) rejects every other site; `Origin: null` is always rejected |
| `security.requireLocalOrigin` | Only accept requests from localhost (default: true) |
| `security.authToken` | Optional auth token checked on `/api/*` requests via the `x-auth-token` header. The non-`/api` routes (`/ping`, `/open`, `/exists`, `/reveal`, `/open-folder`, `/cache/clear`) do not check it - they are restricted to localhost instead |

### Environment Variables

Service-level environment variable:

| Variable | Description |
|----------|-------------|
| `FIN_INSTALL_DIR` | Overrides the product install directory (default `C:\html-FileNest`). The active install directory is always kept in the path blacklist; this variable exists mainly for sandboxed testing |

Config values support `${VAR}` syntax for dynamic expansion:

```json
{
  "sources": {
    "docs": {
      "type": "local",
      "roots": ["${USERPROFILE}\\Documents"]
    }
  }
}
```

## Web UI Features

- **Customizable UI** — The UI is a standalone `index.html` file. Source at `src/index.html`; deployed to `C:\html-FileNest\index.html` on install and refreshed on upgrade. Edit the deployed file to personalize — restarting from the installed location never overwrites it (hot-reloads on refresh)
- **Grid / List views** — Toggle between visual grid and detailed list
- **Directory tree sidebar** — Clickable tree showing current path hierarchy and subdirectories; "All Locations" root node for quick return; network shares are shown as host roots (`\\host`) rather than flattened sub-shares, with known shares merged when opening a host root
- **Collapsible sidebar** — Collapse/expand the directory tree via the toolbar button or `Ctrl+B`; the choice is remembered across sessions
- **Desktop entry** — The "All Locations" page shows a "Desktop" folder entry alongside the drives, opening the user's Desktop folder like any directory
- **Filename search** — Press Enter to search file/folder names — the current folder first, then optionally continue into subfolders after a confirmation
- **Sorting** — Sort by name, size, modified time, created time, or type (ascending/descending); the choice is remembered across sessions
- **Grouping** — Group files by category (folders, images, archives, and extensions) with collapsible group headers; both the grouping toggle and collapsed group states are remembered across sessions
- **File preview** — Single-click to preview images, video, audio, PDF, text/code, Office (doc/docx/xls/xlsx/ppt/pptx), Design (PSD/PSB/AI); clicking a file already shown in the open preview pane keeps it intact without reloading; click archives (ZIP/JAR/TAR/GZ/RAR/7Z) to browse like a folder (navigate subdirectories, preview/download files inside); drag the left edge of the preview panel to resize; opening, closing, or resizing the preview pane (as well as toggling the sidebar or grid/list view) keeps the selected/previewed file scrolled in view with a brief focus highlight
- **Adaptive layout** — Filenames wrap naturally at any zoom level; list columns scale with font size
- **Preview header** — ⭐ favorite, 🚀 open with system handler, ⬇ download, 🗑️ delete, and ✕ close; favorite, open with system handler, and download are hidden for Recycle Bin items (inline preview and permanent delete remain available)
- **Open with system handler** — Double-click a file to open it directly with its default system application without opening or switching the preview pane (or use the 🚀 button in the preview header)
- **Context menu** — Right-click for Open, Preview, Reveal, Rename, Copy to…, Move to…, Delete; archive files add "Extract here" (unpack the whole archive into its own folder); files inside an archive show Preview / Download / Open with system handler
- **Drag & drop upload** — Drag files into the window to upload
- **Keyboard shortcuts** — `Enter` (open selected), `Delete` (delete selected), `F2` (rename), `Backspace` (up), `Alt+←/→` (back/forward), `F5` (refresh), `Ctrl+B` (collapse/expand sidebar), `Ctrl+L` (path bar), `Ctrl+Shift+N` (new folder), `Ctrl+U` (upload)

## Restart / Stop the service

After changing `config.json` (ports, certificates) or replacing the program, restart the service:

- **UI**: click the ⏻ button at the right end of the toolbar and confirm
- **Command line**: `html-FileNest.exe --restart` (restart) or `html-FileNest.exe --stop` (stop)

Both work on the deployed copy: the old `--serve` process is stopped, then the service is
relaunched automatically about 2 seconds later (config re-read on startup, so port and
certificate changes take effect). No reboot or logoff needed.

## Uninstall

Run in an **elevated** command prompt:
```bash
html-FileNest.exe --uninstall
```

This removes the scheduled task, the local certificate and the UI file (`index.html`); the exe itself, `config.json` and its install-time backup `config.json.bak` remain in `C:\html-FileNest\` (delete the folder manually for a full cleanup).

Or manually:
1. Delete the scheduled task `html-FileNest` (taskschd.msc)
2. Kill the process and delete `C:\html-FileNest\`
3. Remove the `CN=html-FileNest Local` certificate (certlm.msc → Trusted Root Certification Authorities)

## Project Structure

```
html-FileNest/
├── src/
│   ├── html-FileNest.js    # Backend source code (Node.js/Bun)
│   └── index.html          # Standalone web UI (edit to customize)
├── dist/                   # Build output (gitignored)
│   └── html-FileNest.exe   # Compiled executable (self-contained, auto-deploys index.html)
├── build.ts                # Build script (bun run build.ts)
├── package.json            # Dependency manifest
├── bun.lock                # Dependency lock file
├── README.md
├── THIRD-PARTY-NOTICES.txt
├── LICENSE
└── .gitignore
```

## FAQ

**Q: The page shows "Not Found"?**
- A: Make sure the service is running. Check `http://127.0.0.1:20000/ping`.

**Q: HTTPS certificate warning?**
- A: Self-signed certificates trigger browser warnings. This is expected for local use.

**Q: How do I restrict which directories are accessible?**
- A: Edit `sources.default.roots` in `config.json`, e.g. `["D:\\Docs", "\\\\server\\share"]`.

**Q: How do I restrict file types?**
- A: Set `allowedExtensions`, e.g. `[".pdf", ".docx", ".xlsx", ".txt"]`.

**Q: API returns "origin not allowed"?**
- A: The request's `Origin` header is not the app's own UI origin and not registered in `security.allowedOrigins`. Register the calling site in `config.json` (full origin or bare domain - see the API Reference above); the change takes effect without restart.

## Changelog

**v2.8.0.1 (Latest)**

  **Fixes**
  - **No redundant preview reload on repeat clicks**: clicking a file that is already displayed in the open preview pane now keeps the existing preview intact without clearing the pane, re-fetching content, or re-triggering layout reflow. Closing the preview pane, switching folders, or deleting/moving/renaming the previewed file clears the cached state so subsequent clicks open cleanly.
  - **Double-click opens directly without triggering preview**: double-clicking a file now opens it directly with its default system application (and double-clicking a folder navigates directly into it) without first opening or switching the preview pane. Single-click selection remains immediate, while single-click preview is deferred slightly so double-clicks cancel pending preview loads cleanly.

**v2.8.0.0**

  **New features**
  - **Created time column, sorting, and SMB-safe indexing**: SQLite `files` index now stores each file's creation time (`ctime`, with automatic migration for existing databases), guards against SMB/sync-root timestamps that report scan-time as creation time, supports sorting by created time in both backend and UI, and exposes consistent creation times in file properties.
  - **Configurable update check**: added `updateCheck` (default `true`) in `config.json` so air-gapped or LAN-only deployments can disable automatic update checks cleanly without affecting default behavior.
  - **High-resolution thumbnail option & read-only index API**: `/api/thumb` now accepts an optional `edge` parameter (64–512, defaulting to 64px with unchanged cache keys), preserves custom-edge thumbnails while source files remain unchanged, and adds `Access-Control-Max-Age: 600` for preflight caching. Added a generic read-only `GET /api/file-index` endpoint guarded by existing origin, token, root, denied-path, and extension policies.

  **Improvements**
  - **Shared-folder install & SMB credential compatibility**: launching the installer directly from a UNC path or mapped network drive first stages the executable locally; non-elevated setup context pre-scans configured UNC roots before UAC elevation, supports de-elevated user-context fallback scanning and service launch via desktop shell, registers the autostart task as `/rl limited` with least-privilege data ACLs, falls back to `%LOCALAPPDATA%\html-FileNest\file-index.db` on permission errors, and never adds network `SELF_DIR` to `deniedPaths`.
  - **Network share discovery**: network share listing no longer caches empty results for 10 minutes, merges known shares when opening a `\\host` root, displays host roots cleanly in All Locations and the sidebar tree without flattening individual shares, and supports explicit drive refresh (`/api/drives?refresh=1`).
  - **Faster and more reliable PSD/PSB thumbnails**: reads only the PSD `Image Resources` section instead of pre-reading 64 MB over SMB, broadens embedded JPEG resource parsing (`8BIM`/`MeSa`/`PHUT`/`AgHg`/`DCSR`, format 0/1), and deduplicates concurrent thumbnail requests for the same file.
  - **Hardened installer/uninstaller progress UI & indexing**: `uihost.exe` now stages by content hash (`SHA-256` prefix) to avoid stale binary reuse or file locks, uses independent per-run step files with truncation recovery and slot-based in-place progress updates, separates temporary status updates into a `.stat` side-file, keeps internal diagnostics out of the user wizard, widens the window (`720x520`) to prevent clipping, increments steps cleanly, and preserves `ctime` while protecting failed-stat entries during incremental directory index writes.
  - **Selected file kept in view on layout changes**: opening, closing, or resizing the preview pane, toggling the sidebar, switching between grid/list views, or resizing the window now keeps the selected/previewed file scrolled in view (in both standard and virtualized views, avoiding sticky group headers) and highlights it with a subtle focus pulse.

  **Fixes**
  - **HTTPS disabled (`ports.https: 0`)**: `isSelfOrigin()`, certificate generation, completion dialog display, uninstall port cleanup, and server HTTPS listen gate now consistently respect `ports.https: 0`.
  - **Config tolerance & UAC desktop path**: manually edited `config.json` entries omitting `"type"` default to `"local"` instead of silently dropping `roots`; UAC elevation forwards `--fin-desktop` and `--fin-userprofile` so Desktop does not fall back to an administrator profile; `isAdmin()` falls back when `net session` is unavailable.

**v2.7.3.0**

  **Fixes**
  - **Download button hidden for non-local clients in LAN mode**: `isLocalRequest()` now resolves the real client IP from reverse-proxy headers (`X-Real-Ip`, `CF-Connecting-IP`, `True-Client-IP`, `X-Forwarded-For`, `Forwarded`) on both loopback and own-interface connections, detects locally proxied/taken-over requests (gateway/proxy headers or non-listen-port `Host`) so LAN clients always receive `isLocal: false` and see the preview-pane download button (now rendered as a crisp inline SVG icon) and context-menu download actions, and re-syncs preview/list visibility immediately when `/ping` resolves.

**v2.7.2.0**

  **Improvements**
  - **Download and sharing no longer blocked by extension restrictions**: single-file downloads, archive entry downloads, multi-select zip downloads, and clipboard sharing now work for any allowed-path file regardless of `blockExecutables` or `allowedExtensions` (while system open, upload, rename, and Recycle Bin download restrictions remain enforced).
  - **Cleaner local-mode UI**: when browsing on the local machine, download controls (preview pane download button, context-menu download for files and archive entries, and multi-select download-as-zip, along with fallback download hints) are hidden since downloading to the same machine is redundant.

  **Fixes**
  - **Garbled Chinese labels in the New file menu**: ShellNew registry enumeration now emits its JSON payload via a Base64-encoded UTF-8 sentinel over a temporary script, preventing Windows PowerShell's default CP936/GBK stdout encoding from corrupting non-ASCII file type names.

**v2.7.1.0**

  **Improvements**
  - **Grouping preferences remembered across restarts**: toggling grouped view on/off and expanding or collapsing individual file groups are now persisted across sessions, so your layout is restored on the next launch.
  - **Favorites-aware background scanning**: when favorites exist at startup, the background indexer scans only your favorite folders instead of walking every drive on the machine, and refreshes them every 60 minutes while idle (falling back to a full scan only when there are no favorites). Entering any subfolder still cancels the active background scan immediately.
  - **Faster cold directory enumeration and sorting**: on Windows, cold directory listings and background scans now read file names, sizes, and timestamps in a single `FindFirstFileExW` pass (with automatic `fs` fallback) instead of calling `stat` on every file, and reuse a cached `Intl.Collator` for sorting. A one-time startup log marker (`dirEnum: win32 (FindFirstFileExW)` / `dirEnum: fs-fallback`) reports which path is active.

  **Fixes**
  - **Preview open/close grid jump**: opening, closing, or resizing the preview panel now re-packs the virtual file grid against the target width immediately instead of lagging behind the CSS width transition and shifting selection on the next render.
  - **Duplicate installer progress window on UAC elevation**: the installer now forwards `--fin-ui-spawned` across UAC elevation so the elevated process does not spawn a second progress window.
  - **Recycle Bin preview restrictions**: the preview pane hides favorite, download, and open-with-system-handler buttons for Recycle Bin items, and the backend also blocks downloading or system-opening Recycle Bin files while keeping inline preview working.
  - **Favorite thumbnails preserved across auto-cleanup**: automatic cache cleanup keeps thumbnails for files inside your favorite folders as long as the source file still exists (only removing them once the source file is deleted), while non-favorite cache entries continue to expire according to `cacheMaxAgeHours`.
  - **No flashing PowerShell console windows**: all background PowerShell invocations now pass Win32 `CREATE_NO_WINDOW` (`0x08000000`) and `-NonInteractive`, and certificate generation and removal during install/uninstall now run natively via the embedded `uihost.exe` helper without spawning PowerShell.

  **v2.7.0.0**

  **New features**
  - **One-click uninstaller**: a tiny uninstall.exe now ships next to the main executable and runs the standard uninstall flow with its own progress window and a single completion line.
  - **Faster windows and deletes**: install/uninstall windows appear instantly instead of waiting on slow script startup, and deleting a single file on very large indexes is now near-instant (previously it could take half a minute).

  **Improvements**
  - **Batch operations run three at a time**: multi-select delete, move, copy and rename used to process items strictly one by one — they now run up to three items in parallel, cutting total time on large selections.
  - **Copies and moves keep timestamps and attributes**: file modification times and attributes are preserved, and partial failures are reported per file instead of silently swallowed.
  - **Cross-drive moves verify before deleting the source**: a cross-drive move now checks the copied result (file count and total bytes) before removing the source — on any mismatch the source is kept, so nothing is lost.
  - **Incremental index updates**: disk changes now refresh the index incrementally as they happen (with a periodic reconciliation sweep) instead of triggering full rescans.

  **Fixes**
  - **Shortcuts with Chinese targets**: opening a shortcut whose target path contains Chinese characters no longer fails with "shortcut target not found (stat failed)" — target candidates are decoded from the system codepage and validated against the disk before use.
  - **Copy/move onto a folder**: copy and move now append the source file name when the destination is an existing directory instead of failing with an access error.
  - **Recycle bin empty**: the confirmation now shows the correct item count instead of "undefined items".
  - **Copy verification**: verifying large-tree copies no longer blocks directory listing while it runs.
  - **Folder picker and favorites**: fixed a crash when picking a virtual root and a stale favorites list after cancelling the picker.
  - **One-shot commands close their windows on completion**: commands such as --uninstall now exit cleanly instead of leaving a window hanging.

  **v2.6.1.0**

  **Fixes**
  - **Update module manual entry (missing in 2.6.0.0)**: the update module could previously only be opened from the update banner; the sidebar product name now shows the current version in small text beside it, an orange dot appears at its top-right when a newer version exists, and clicking the version opens the update module (notes, download progress, install with automatic rollback) as a manual check/update entry. Clicking when already up to date shows a centered "You are on the latest version" toast; the click entry is available to host-local clients only, consistent with the update feature itself.
  - **Grouped view flicker while scrolling**: file rows used to peek through the 12px strip between the toolbar and a pinned group header while scrolling (stray icon bottoms and sliced name fragments showing above the header); the header now docks flush to the top of the list so scrolling content never shows above it.
  - **Footer copyright link**: the © FatFatYoung link at the bottom right now opens the product homepage (https://fatfatyoung.github.io/html-FileNest) instead of the GitHub profile.

  **v2.6.0.0**

  **New features**
  - **Auto update**: the service silently checks GitHub Releases (30s after startup, then every 4 hours) and shows a banner when a newer version is available. After explicit user confirmation the update is downloaded, verified (SHA-256 when published by the release, plus size/PE/version metadata), and installed in place via the new build's own installer; if the post-restart health check fails it rolls back to the previous version automatically. User config, certificates and the index database are preserved across updates. Updates never install themselves silently and are only available to host-local clients.

  **v2.5.0.0**

  **New features**
  - **Share for files (single-machine)**: right-click one or more files → "Share" copies them to the clipboard as a file drop and shows a centered hint that the files are ready — press Ctrl+V in the chat window to share. Folders are never shareable and a mixed file/folder selection shows no entry. Available only to host-local clients (hidden in the UI and rejected with 403 for LAN peers).

  **Improvements**
  - **Operation feedback moved to a centered overlay toast** (previously small status-bar text): every operation result now appears as a large centered overlay on the main view with fade-in/out, green/red ring by result; the status bar now shows item counts only.

  **v2.4.1.0**

  **Fixes**
  - **System-open actions disabled for non-host clients under LAN mode**: "Open with system app" and "Reveal in Explorer" (preview button, context menu, double-click, shortcut targets) are now hidden and disabled when the page is accessed from another machine, since these actions only have an effect on the host.

  **v2.4.0.0**

  **New features**
  - **Browse button on path dialogs**: the Go-to, Copy-to and Move-to dialogs (single and batch) now have a Browse button that opens a server-side folder picker with root shortcuts, up-level navigation and "choose this folder". The picker lists folders through the same access-controlled API as the main view, so the picked path is always a server-side path (correct under LAN mode) and blacklisted or out-of-roots paths are never shown.

**v2.3.0.0**

  **New features**
  - **LAN mode (`lan_mode` config key)**: `false` (default) keeps listening on `127.0.0.1` for this machine only; `true` binds `0.0.0.0` so LAN peers can reach the service. In LAN mode the Host-header gate additionally accepts this machine's hostname and interface IPs (forged hostnames are still rejected; DNS-rebinding protection kept). Changing the value needs `html-FileNest.exe --restart`; the startup log and install dialog then show the real access URL.

  **Improvements**
  - **Config upgrades now merge instead of freezing**: installing or upgrading backs `config.json` up to `config.json.bak` verbatim and rewrites it on the latest template — every value you have set is kept (nested objects merged), keys new in this version are added with their defaults, and obsolete keys are preserved as-is. Previously an existing `config.json` was never touched, so new keys never appeared after an upgrade.
  - `index.html` is no longer backed up to `index.html.bak` on deploy — the config backup covers what actually needs backup; a leftover `index.html.bak` from older versions is cleaned up on install, and `--uninstall` now keeps `config.json.bak` alongside `config.json`.

**v2.2.2.2**

  **Security**
  - Embedded Ghostscript extraction now validates every archive entry name before writing anything (all-or-nothing): names with parent-directory segments (`..`) or drive prefixes are rejected and abort the extraction entirely. Hardening only — the bundled payload is built from source in this repository; this guards against a tampered build payload.

**v2.2.2.1**

  **Improvements**
  - **Sharp, transparent file-type icons**: shortcut icons now inherit the Explorer icon at full jumbo resolution (256px transparent PNG) instead of a small bitmap — crisp at grid size and on high-DPI screens, with properly transparent backgrounds. The "New" menu type icons now show the real Explorer icon as well (previously blank on some systems), also with transparent backgrounds; icon tiles no longer sit on a gray plate.
  - **EPS files now preview and thumbnail like AI files**: `.eps` files extract whatever preview the file carries — a DOS EPS TIFF preview, a PDF-compatible segment, an embedded JPEG, an EPSI ASCII preview (the classic `%%BeginPreview` block), or an embedded Photoshop resource block (`%BeginPhotoshop`) — for both list thumbnails and the preview pane.
  - **Thumbnails for vector-only PDF-compatible AI/EPS**: when a `.ai`/`.eps` file carries no embedded preview but is PDF-compatible (pure vector artwork), the list thumbnail is now a real rendered first page (via the Windows built-in PDF renderer — no third-party dependency) instead of a default icon.
  - **Real rendering for legacy PostScript EPS/AI**: pure PostScript artwork (`%!PS-Adobe`, Illustrator ≤10 / FreeHand exports) with no embedded preview is now rendered to an actual image (thumbnail + preview pane) via a bundled minimal Ghostscript, invoked as a sandboxed independent process (`-dSAFER`, hard timeout). Ghostscript is a separate AGPL-3.0 program distributed by aggregation — see `THIRD-PARTY-NOTICES.txt` §9; it can be replaced or disabled (`FIN_GS_PATH=off`), in which case these files keep a clear "open in Illustrator" note.
  - **Preview for browser-incapable image formats**: TIFF / TIF / HEIC / HEIF / TGA files now preview in the preview pane via server-side transcoding (thumbnails already worked; the pane previously failed because browsers cannot decode these formats).

  **Fixes**
  - PSB files now preview in the preview pane: raw RGB thumbnail resources are honored (common in PSB), and the merged-image fallback now parses PSB correctly (8-byte layer-section length, 4-byte RLE row counts) — previously only thumbnails worked. The same merged-image parser also no longer mis-reads the first row of each channel in multi-channel RLE PSD/PSB files.
  - Forced downloads of browser-active content (HTML / JS / XML / MHT) again keep the original file name (regression in v2.2.2.0).
  - Restoring from the recycle bin revalidates the entry's original path against the currently allowed roots — an entry that now falls outside the roots stays in the recycle bin instead of being written out of bounds.
  - English mode: shortcut card and shortcut dialog strings (resolving target, new-shortcut prompts, open errors) now translate instead of falling back to Chinese.
  - Network entries on the home page (mapped drive letters, remembered UNC shares) no longer go missing: enumeration now runs on the built-in `reg.exe`/`net.exe` instead of PowerShell, so a slow or broken PowerShell at service startup can no longer blank them out. A failed enumeration never overwrites good cached entries and retries automatically within two minutes. Hosts referenced by your configured roots and favorites are always listed too, so a share used only through the manager (never mapped or browsed in Explorer) still shows its host entry on the home page.

**v2.2.2.0**

  **Security**
  - Windows device namespace paths (`\\.\` and `\\?\`) are now rejected at the path gate — raw device access such as `\\.\PhysicalDrive0` through the file APIs is impossible.
  - DOS reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9, including forms like `CON.txt`) are rejected in every path and file-name operation, and skipped inside archive extraction — writes to such names would silently land on system devices instead of files.
  - Browser-active content (HTML / XHTML / JS / MJS / XML / MHT) served by `GET /api/raw` and `GET /api/archive-extract` is now forced to download instead of rendering inside the app's origin (in-app previews are unaffected — they read content as text). SVG keeps inline rendering for image previews but is now served with a `Content-Security-Policy: sandbox` header, so opening it directly can no longer run scripts.
  - Archive extraction (`rar` / `7z` / `bz2` / `xz`) no longer merges symbolic links out of the temporary extraction folder — a crafted archive cannot smuggle file contents out through a link.

**v2.2.1.0**

  **New features**
  - **Instant folder opening on slow storage (two-phase loading)**: a folder now opens immediately showing names and icons while file sizes and modification times stream in right behind them — a 10 000-entry folder on a slow NAS opens in about a second instead of 20+ seconds. Directories already covered by the SQLite index still open instantly with full details.
  - **Clean upgrade, nothing lost**: running a newer installer now removes the previous version automatically (running service, scheduled task, program files) and installs fresh — everything that belongs to the user is inherited untouched: `config.json`, favorites, the recycle bin, the HTTPS certificate (no browser re-trust after upgrading), and the `file-index.db` SQLite index (carried over, never rebuilt).
  - **Shortcut (`.lnk`) tracing**: double-clicking a shortcut opens its real target — folders enter the manager, files open by type, URLs jump in the browser. Chained shortcuts resolve hop by hop (up to 4 hops). Full target policy applies (roots, path blacklist, extension blacklist), so a shortcut can never bypass a blacklist; when `.lnk` is listed in `blockedExtensions` shortcuts are fully banned instead. Shortcut icons inherit the icon Explorer shows (`SHGetFileInfo`), and the preview pane shows a shortcut info card (`GET /api/shortcut-info`) instead of the old raw error.

  **Improvements**
  - **Grid view: icons twice the size**: grid icons are now 64px (was 32px) with taller rows (128px), so long file names wrap to two lines comfortably.
  - Double-clicking the installer while the service is running now upgrades in place instead of showing "already running".
  - Shortcut targets on the network (`\\server` host roots, `\\server\share` share roots) navigate into the manager in place — server roots list their shares — instead of launching a system window that never appears (double-click used to look like "nothing happened").

  **Fixes**
  - Default listing order is newest-first by modification time; the fast two-phase loading skeleton now engages in every sort mode.

**v2.2.0.0**

  **New features**
  - **SQLite metadata index — instant directory listings**: a background global scan builds a local index (`file-index.db` next to the config), and directory listings are answered straight from it — a 3000-entry folder now responds in ~20 ms instead of a multi-second disk walk. Freshness is maintained two ways: entering a folder runs an incremental disk calibration (`?fresh=1`) that updates the index in place, and every write operation (create / delete / rename / move / copy / upload / recycle restore / extract) synchronizes the index immediately — no stale "ghost" entries after page operations. A folder the index has not seen yet falls back to a real-time scan (never an empty screen), a damaged index degrades gracefully to scan mode, and the full-tree scan stops as soon as you enter a folder so browsing never waits on the indexer.

  **v2.1.0.4**

  **New features**
  - **File thumbnails in list icons (images / PSD / AI)**: new `GET /api/thumb` returns a low-resolution (64px-edge JPEG) thumbnail for image files, PSD/PSB (embedded JPEG preview) and AI files (best-effort embedded preview), with SVG passthrough; files without an extractable thumbnail keep their type icon. Icons swap progressively as each thumbnail arrives (visible rows first, 3 concurrent requests) and never block directory loading. Generated thumbnails are cached under `cacheDir/thumbs`, keyed by mtime+size.

  **v2.1.0.3**

**New features**
- **New folder-open flow ("enter first, read once, stream in")**: opening a folder enters it immediately with a "Loading" state, reads the complete listing in one request pre-sorted by the user's chosen sort order (sorted at the source), then streams the files into the page in batches. The UI no longer uses the two-phase `fast=1` + `stat-batch` backfill — one request per folder open instead of one plus a series of backfill calls. (`GET /api/ls?fast=1` and `POST /api/stat-batch` remain available for API consumers.)
- `GET /api/ls` accepts `sort=<key>` (name / size / mtime / type) and `asc=0/1` to return the listing in the requested order — folders always first, name as tiebreaker, same semantics as the UI sort. `sort=size/mtime` implies a full stat read even with `fast=1`, so the order is always exact.

**Improvements**
- Dead network shares no longer stall the server: an unreachable UNC host is rejected instantly for 5 minutes after its first slow failure instead of repeatedly blocking the fs thread pool, and network share enumeration now has a 15-second timeout, negative caching and startup warm-up — a dead SMB mapping can no longer drag the drives page.

**Fixes**
- Background right-click now always shows the app's New / Upload / Refresh menu. Previously it fell back to the browser's context menu when the click landed on virtual-scroll spacers, group headers, empty states or grid gaps (i.e. in most large folders).
- The preview pane now closes automatically and releases its Blob memory when you navigate to a different folder; refreshing the same folder keeps it open.
- `POST /api/stat-batch` is usable again: a parameter-count defect made every call fail, and an abort-detection defect silently returned empty results on live requests.
- The desktop entry no longer disappears from the first screen after background loading (stale view cache).

**v2.1.0.2**

**New features**
- **Two-phase directory loading ("open first, stream details")**: `GET /api/ls?fast=1` returns the listing immediately with names/types only (zero per-file `stat` calls — types come from the directory read itself), and the new `POST /api/stat-batch` endpoint fills in size/modified time in batches of 1000 while the folder is already open and usable. Large folders that used to block for seconds now open in a fraction of a second; size/modified columns show "…" until backfilled, and the list re-sorts once when backfill completes. Plain `/api/ls` (no `fast`) behaves exactly as before, including the response fields.
- `POST /api/stat-batch`: read-only batched `stat` lookup (max 2000 paths per request) with the same path guards as `/api/ls`.

**Improvements**
- **Rapid navigation never stacks operations**: starting a new navigation immediately aborts every in-flight listing/backfill/search request and discards late responses from the previous one, and the server stops processing a request the moment the client disconnects (no orphaned stat loops starving the next request). Repeatedly entering and leaving large folders stays smooth instead of getting progressively laggier.
- **Virtual scrolling for large lists**: lists over 400 rows render only the visible window (~60 DOM rows regardless of folder size) instead of rebuilding a 10,000-row DOM tree on every navigation, removing accumulated GC pressure in long sessions. Smaller lists render exactly as before.
- **Bounded directory cache**: visited directories are served instantly from cache for 90 seconds (back/forward is immediate), capped at 20 directories with automatic expiry; sort results are memoized, so re-entering a folder does not re-sort thousands of items.
- Directory listing metadata lookup is now concurrent (batches of 200) instead of one-by-one serial `stat`; listing time no longer scales with per-file latency — on a 10,000-file folder this step dropped from ~700ms to ~200ms locally, far more on slow disks/UNC shares (it was ~73% of total listing time).
- The Web UI enters the folder on the first response and backfills size/modified columns progressively without blocking interaction; huge lists render through `DocumentFragment` aggregation to avoid thousands of reflows.
- Filesystem thread pool widened to 64 (`UV_THREADPOOL_SIZE=64`) in the service process and `start.vbs`, so slow or unreachable network shares can no longer monopolize the default 4-thread pool; existing `start.vbs` files are upgraded automatically on deploy.
- Back/forward navigation is instant: visited listings are cached client-side for 90 seconds (any write operation invalidates the cache), so returning to a folder shows it immediately without re-fetching or re-backfilling.
- `/api/stat-batch` per-batch limit raised to 2000 and its real-path blacklist guard now resolves the parent directory once per folder and detects symlinks via `lstat` (same junction-safe rejection semantics as before, far fewer system calls).

**v2.1.0.1**

**New features**
- **Path blacklist (`deniedPaths`) for tamper-proofing**: files and folders on the blacklist cannot be browsed, searched, read or modified — they are hidden from directory listings and search results, and every operation (preview, download, open, save, rename, move, copy, delete, pack) rejects them with 403. The app's own install directory (config, certificates, cache) is always denied and cannot be un-denied (the only exception is the app-managed recycle bin, which stays readable for the recycle UI's preview and download — writes remain blocked); `deniedPaths` in `config.json` adds more entries and takes effect on hot reload. Junction/symlink redirects into denied trees are blocked via real-path resolution.

**Fixes**
- The "New" menu no longer misses "Text Document" and "BMP Image" on Windows 11: registrations without a creation value (`Handler`-only or empty `ShellNew` keys) now appear for text/document/image perceived types, exactly like the Windows 11 menu.
- Pseudo registrations that Windows keeps out (compressed-folder leftovers, third-party entries such as FontCreator projects) no longer appear in the "New" menu.
- Menu labels for types registered by several applications (e.g. Office and WPS) now match Windows exactly by resolving the default association per user first (UserChoice, then HKCU over HKLM).
- The "New" menu now matches Windows' own right-click "New" menu exactly, item by item. The `ShellNew` registry lookup covers every registration location Windows consults - the top-level `.ext\ShellNew` key, the nested `.ext\<ProgID>\ShellNew` key (the standard registration spot for Office/WPS documents and compressed folders, e.g. `.docx\Word.Document.12\ShellNew`), the 32-bit (WOW64) registry view used by 32-bit applications such as WPS, every loaded user's `Software\Classes` hive, and the Explorer New-menu cache as a fallback - and items Windows leaves out stay out: types without a default `ProgID`, registrations without a file-creation mechanism, and handler-based registrations without a label source (e.g. Library Folder) are filtered exactly like Explorer does.
- Menu labels now read exactly like Windows': the file type's friendly name (`FriendlyTypeName`, indirect resource strings resolved), no "(.ext)" suffix, sorted the Windows way (folder, shortcut, then by extension). Previously the ShellNew `ItemName` string was shown instead, which never matches the Explorer menu text.
- New files are now created exactly the way Windows creates them, per the type's `ShellNew` registration: template copy (`FileName`), initial content (`Data`), creation command (`Command`, run with `%1` = the new file path), or empty file (`NullFile`). Previously every new file was created empty regardless of type.

**Improvements**
- "New" menu entries carry the real Windows file type icons.
- "Shortcut" (`.lnk`) is now offered in the "New" menu and creates a real shortcut (target dialog, `WScript.Shell`); the executable/`.lnk` write block stays in force for every other path.

**v2.1.0.0**

**New features**
- **Caller webpage allowlist (`security.allowedOrigins`)**: the app's own UI origin (localhost/127.0.0.1 on the configured ports - default `http://127.0.0.1:20000`, `https://127.0.0.1:20443`; same-origin calls with matching `Host` are also always allowed) is always allowed and is not subject to the whitelist. The whitelist only applies to other sites - entries may be full origins (`http://192.168.1.10`) or bare domains (`192.168.1.10`); an empty list (the default) rejects every other site. `Origin: null` is always rejected. Requests with no `Origin` (curl, local scripts) are allowed as before.
- **One-command service restart/stop for deployed installs**: CLI commands `--restart` (stop then relaunch the service) and `--stop`, endpoint `POST /api/service-restart`, and a restart button at the bottom of the left sidebar (with icon, label, confirmation and auto-reload). Service control runs through a one-shot VBS that kills only the same-exe `--serve` instance (per-install precise), so multiple installs never affect each other.

**v2.0.1.0**

**Fixes** (security)
- Upload names `.` / `..` are now rejected — `POST /api/upload` with `name=..` wrote the file into the *parent* directory of the target folder (CWE-22), letting a crafted upload escape the selected folder.
- The extension policy now covers every write path: upload, rename, move, copy, save and new-file creation all reject blocked executable extensions, including trailing-dot/space name variants such as `evil.exe.` / `evil.exe ` (Windows silently rewrites them to `evil.exe`). Previously any of these paths could plant an executable the policy was meant to block.
- The Host/Origin security gate now also protects the six non-`/api` routes (`/ping`, `/open`, `/exists`, `/reveal`, `/open-folder`, `/cache/clear`) and `/api/*`: a forged `Host: evil.example` or a cross-site `Origin` receives 403 instead of a served response with a reflected `Access-Control-Allow-Origin`. Requests carrying neither header (curl, local scripts) are unaffected.

Security fixes contributed by [@sucloudflare](https://github.com/sucloudflare) via [#1](https://github.com/FatFatYoung/html-FileNest/pull/1) — thanks!

**v2.0.0.0**

**New features**
- Collapsible sidebar — collapse/expand the directory tree from a toolbar button or `Ctrl+B`; the preference persists across sessions.
- "Desktop" entry alongside the drives on the "All Locations" page — opens the user's Desktop folder like any directory. The path is resolved by the new `/api/desktop` endpoint (redirected Desktops via the User Shell Folders registry key; configured `roots` restrictions respected).
- "New file" alongside "New folder" — toolbar button and blank-area context menu create an empty file in the current folder via the new `POST /api/mkfile` (never overwrites an existing name).
- Network shares in "All locations" — mapped network drives, remembered UNC shares and active SMB connections (remote shares on the user's machine) are listed alongside local drives with a 🌐 marker (via `net` in `GET /api/drives`, refreshed every 60s). A single product-level rule applies to every entry on every machine: any UNC path of any depth (`\\host\share\...`, from any source) normalizes to the host root `\\server`, deduplicated case-insensitively, so the list sits at the same level as `C:\`/`D:\` and browsing one entry shows all of that host's shares instead of a single visited subdirectory; mapped drive letters keep the letter as the entry.
- "My Favorites" — a favorites module below the drives on the All-Locations page plus a folder node in the sidebar; right-click any file/folder and pick "Add to Favorites" / "Remove from Favorites" (toggle), or use the ☆ button in the preview pane header. Persisted to `favorites.json` (new `GET/POST /api/favorites`, `POST /api/unfavorite`).
- Unified "New" menu — "New folder" and "New file" merge into one hover flyout menu (expands to the right on mouse-over, auto-closes when the pointer leaves) listing folder plus every file type registered in the Windows "New" context menu (live from registry `ShellNew` via `GET /api/newfile-types`); the create dialog pre-fills the matching extension and auto-appends it if removed.
- Multi-select with batch operations — `Ctrl+Click` toggles items, `Shift+Click` selects a range, `Ctrl+A` selects all, and dragging on empty space draws a rubber-band box that selects everything it touches (`Esc` or a plain click on empty space clears). With several items selected the context menu switches to batch actions: pack-and-download as one ZIP (`POST /api/zip-create`), batch rename (pattern with `{name}`/`{n}`, extension preserved, iterates `POST /api/rename`), batch copy/move into a target folder and batch delete.
- Recycle bin — deleting moves items into an app-level recycle bin instead of destroying them. A "Recycle Bin" node sits in the sidebar and beside the drives on the All-Locations page; deleted items keep their original path and deletion time and can be restored (name collisions get a " (restored)" suffix), permanently deleted one by one, or purged all at once. New `GET /api/recycle` and `POST /api/recycle-restore` / `/api/recycle-purge` / `/api/recycle-empty`; `POST /api/rm` now recycles by default and only truly deletes with `purge: true`.
- "Extract here" for archives — a banner button at the top of the archive browse view and the file context menu unpack the whole zip/jar/tar/gz/tgz/rar/7z/bz2/xz into its own folder in one step (`POST /api/extract-all`); existing files are skipped, never overwritten; entry paths are validated against Zip-Slip. zip/tar/gz are handled in-process, rar/7z/bz2/xz via 7-Zip.
- Tree search — pressing Enter in the search box matches file and folder names in the current folder first, then asks "Current folder searched. Continue into subfolders?"; confirming continues with the recursive search across the whole tree (`GET /api/search`, capped at 500 hits shown as relative paths with a truncated notice). Typing alone never triggers a search — only Enter does. Double-clicking a hit opens it; clearing the box returns to the folder.
- Properties dialog — right-click any item for name, type, location, size (contained-item count for folders), created/modified times and MD5/SHA-256 for files (`POST /api/props`).
- `Enter` opens the selected item (double-click equivalent) and `Delete` deletes it via the confirm dialog.
- The recycle bin gains batch restore-to-original-location and batch permanent-delete (sidebar and multi-select context menus).
- Language switcher — a dropdown to the right of the toolbar upload buttons, persisted in `localStorage.fn_lang`; every label, button, menu, dialog, toast, group title, tooltip and the window title switches language live.

**Improvements**
- Friendly delete confirmation — deletion asks via the in-app dialog (multiline message, Esc / click-outside cancels) instead of the browser's native confirm/alert; success shows a status toast.
- Delete button in the preview header (next to download) deletes the file currently being previewed through the same confirmation flow.
- Recycle-bin items can be previewed like normal files (single-click or context menu); the preview header's delete button permanently deletes recycled items and the favorite button is hidden for them.
- Context menu gains "Copy filename" (full name with extension, to the clipboard); file groups in the list expand/collapse when their header is clicked (▾/▸); the preview pane's open/delete buttons now use the same icons as the context menu.
- Sorting defaults to modification time descending and the chosen sort is remembered across sessions; grouping keeps folders/images/archives as fixed leading groups and breaks the remaining items out by extension (extension-less files in their own group); entry cards no longer take part in sorting/grouping. Entry-card context menus slim down to open / reveal / properties.

**Fixes**
- Shortcuts no longer fire while typing in inputs / the preview text editor, or while a dialog is open.
- UI file lifecycle. Installing or upgrading now always refreshes `index.html` to the new version's UI — previously a leftover `index.html` from an old install was never overwritten, so UI updates never reached the deployment. The replaced file is backed up to `index.html.bak` first, and launching from the installed location still leaves the UI untouched so user customizations survive restarts. `--uninstall` now also removes `index.html` and `index.html.bak` (previously they were left behind and poisoned the next install).
- "Extract here" in the file context menu now actually appears for archives — the extension test compared the dot-less value returned by the normalizer against a dotted list and never matched, so the menu item never showed for any file.
- Whole-archive extraction no longer rejects every entry with "unsafe entry path" when the archive sits at a drive root — the containment prefix gained a doubled separator at a root, so every entry failed the prefix check even with a clean name. The Zip-Slip guard is also hardened: leading separators are stripped from entry names, and `..` segments or drive-qualified names are rejected outright.

**v1.4.2.3**
- Security: archive extraction hardening (three fixes). (1) `extract7zEntry` (7z/RAR extraction) now passes `-spd -y --`: wildcard characters in entry names are matched literally and cannot redirect extraction, and entry names starting with `-` cannot be parsed as 7-Zip options. (2) TAR extraction now validates `dataOffset + size` against the buffer before slicing — a TAR header declaring an out-of-range size used to be silently truncated by `Buffer.slice`, producing a corrupted download with no error; it is now rejected as `corrupted archive: entry size out of range`. (3) Single-file GZ extraction now verifies the requested entry name against the virtual entry name — previously the `entryPath` argument was ignored and the entire decompressed content was returned for any request.
- Robustness: review pass over the remaining audit items. Archive entries: filename decoding now resolves very short names (≤5 bytes) by comparing UTF-8 vs GB18030 plausibility (fixes GBK-encoded names that happen to also be valid UTF-8 byte sequences); TAR parsing stops at the target entry instead of scanning the whole archive; `archive-extract` reuses the full MIME table (`.webm`/`.mkv`/`.flac`/Office types inside archives no longer fall back to `application/octet-stream`); entry listing sorts with a fixed `zh` locale; all 7z invocations pass `-y`; a missing 7z.exe now raises a clear error instead of a silent spawn failure.
- Robustness: temporary-file lifecycle. Upload leftovers (`*.upload.<pid>.<ts>`) left behind by crashes/power loss are now tracked via a directory journal and swept after 24h; extracted "open with system" copies under `%TEMP%\html-FileNest-open` are deleted shortly after use and swept as a fallback; in-flight upload temp files are cleaned up on process exit.
- Robustness: `/reveal` degrades to opening the containing folder when the path contains a comma (`explorer /select,` misparses it); `/api/write` accepts bodies up to 50MB (was 10MB) so large text files can be saved; config `${ENV_VAR}` expansion is restricted to a safe variable whitelist and roots must be absolute paths — drive-letter or UNC network paths (relative paths are rejected).
- UI: preview internals deduplicated — archive-in preview and normal-file preview now share a single renderer (adds one preview type in one place). Fixed a Blob memory leak: Object URLs created for PDF/AI previews are now tracked and revoked on preview switch/close (previously they accumulated for the lifetime of the page). Removed a dead unreachable preview branch.

**v1.4.2.2**
- Security: fixed HTML injection in Office document preview (P1 #3). Preview HTML (mammoth output for DOCX) was assigned to `innerHTML` unsanitized — a crafted document could execute script in the app origin. All preview HTML now passes DOMPurify 3.4.17 (vendored pinned copy); the file-tree error message (which can embed hostile filenames) is sanitized as well.
- License compliance: full third-party license texts (Bun, JSZip, mammoth, word-extractor, SheetJS, DOMPurify, jimp, 7-Zip notice) are now embedded inside the executable. Run `html-FileNest.exe --licenses` to display them at any time.
- Docs: corrected the SheetJS license note — v0.20.3 (SheetJS CDN) is Apache-2.0, same license as before; the previous "newer versions use a different license" statement was outdated.

**v1.4.2.1**
- Security: fixed command injection in `/api/open`. The endpoint used `cmd.exe /c start`, where `cmd.exe` interprets shell metacharacters (`&`, `|`, …) — a crafted filename could execute arbitrary commands. It now launches files via `explorer.exe` (argv passing, no shell interpretation) with a `rundll32 url.dll,FileProtocolHandler` fallback, matching the `/open` file-op implementation.
- `/api/open` now rejects paths/entries containing Windows-invalid filename characters (quotes, `<>|*?`, control chars) as an extra hardening layer. Legal metacharacters (`&`, `%`, …) remain allowed since they are inert in argv passing.

**v1.4.1.2**
- Security: `blockedExtensions` is now enforced on `/api/raw`, `/api/read`, `/api/archive-extract` and `/api/open`. Previously only the `/open`/`/reveal` file ops checked it, so blocked executables could still be downloaded, read or opened directly through the API.
- `checkExtension` now ignores trailing dots/spaces before matching (prevents `evil.exe.` / `evil.exe ` bypasses, since Windows silently strips them).

**v1.4.1.1**
- Security: upgraded `xlsx` to SheetJS 0.20.3, fixing GHSA-4r6h-8v6p-xvw6 (prototype pollution, CVSS 7.8) and GHSA-5pgg-2g8v-p4x9 (ReDoS, CVE-2024-22363, CVSS 7.5).
- The `xlsx` dependency is intentionally pinned to the SheetJS CDN tarball (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`). npm's `xlsx` package is frozen at 0.18.5 and never receives these fixes — do NOT switch back to an npm version range, and do NOT merge Dependabot "upgrade xlsx" PRs (they reintroduce the vulnerabilities).

**v1.4.0**
- Multi-format archive support: added RAR, 7Z (via 7-Zip CLI), TAR (native parser), GZ/TGZ (zlib + TAR), JAR (JSZip) — all open as navigable folders like ZIP.
- Unified archive interface: `/api/archive-list` and `/api/archive-extract` now dispatch by format (JSZip / TAR parser / 7z CLI).
- Archive entries support preview, download, and system-handler open across all formats.

**v1.3.0**
- Added legacy Office format preview: `.doc` (text extraction via word-extractor), `.xls` (via SheetJS), `.ppt` (binary text scan).
- Fixed non-ASCII (Chinese/CJK) filename preview failure: `Content-Disposition` header now uses RFC 5987 dual encoding to avoid `ERR_INVALID_CHAR`.
- Extension normalization: multi-dot filenames (`.tar.gz` → `gz`) via `lastIndexOf('.')`.
- Image format support expanded to 17 formats (added `jpe`, `jfif`, `heic`, `heif`, `apng`).

**v1.2.0**
- ZIP archives now open as folders in the main file list (click to enter, navigate subdirectories, preview/download inside) instead of the preview pane.
- ZIP contents are read-only (rename/delete/copy/move disabled) but support preview, download, and open with system handler (extracted to temp).
- Breadcrumb shows ZIP virtual path navigation.

**v1.1.0**
- Fixed AI file preview: PDF-compatible AI renders in iframe via Blob URL; PostScript AI shows system-handler prompt.
- Fixed browser auto-downloading raw files on preview: added `Content-Disposition: inline` for non-download responses.
- Removed 20MB file size limit for PSD/AI/Office preview.
- PSD composite image extraction: added ZIP compression (2/3) and 16-bit depth support; fixed header offset parsing.
- Added ZIP archive browsing (navigate subfolders, preview/download files inside) and `/api/open` system-handler endpoint.
- Pinned dependency versions (xlsx 0.18.5, jszip 3.10.2, mammoth 1.13.0) for license compliance.

**v1.0.0**
- Initial release.
- Compatible with htmlFileAgent's `/open`, `/exists`, `/reveal`, `/open-folder` endpoints.

## Acknowledgments

### Own Projects

- **[htmlFileAgent](https://github.com/FatFatYoung/htmlFileAgent)** — html-FileNest inherits and extends htmlFileAgent's file-opening architecture, including the `/open`, `/exists`, `/reveal`, `/open-folder` API design, multi-source `roots` path resolution, wildcard matching, crash-proof armor pattern, and deployment model (single EXE, double-click deploy, `--uninstall`).

### Third-Party Open Source

| Project | Role | License |
|---------|------|---------|
| [Node.js](https://nodejs.org) | Runtime environment (fs, http, https, crypto, child_process, etc.) | MIT |
| [Bun](https://bun.sh) | Recommended build toolchain & single-EXE compiler | MIT (bundles JavaScriptCore, LGPL-2) |
| [pkg](https://github.com/vercel/pkg) | Alternative Node.js-to-EXE compiler | MIT |
| [mammoth](https://www.npmjs.com/package/mammoth) | DOCX → HTML conversion for document preview | BSD-2-Clause |
| [word-extractor](https://www.npmjs.com/package/word-extractor) | Legacy .doc (OLE2) text extraction | MIT |
| [SheetJS (xlsx)](https://sheetjs.com) | XLSX/XLS spreadsheet parsing for table preview | Apache-2.0 |
| [DOMPurify](https://github.com/cure53/DOMPurify) | HTML sanitization for document preview (XSS/HTML injection defense) | Apache-2.0 (elected from MPL-2.0 OR Apache-2.0) |
| [JSZip](https://stuk.github.io/jszip/) | ZIP/JAR archive browsing/extract + PPTX slide text parsing | MIT/GPL-3.0 |
| [jimp](https://github.com/jimp-dev/jimp) | Image decode/scale for file list thumbnails (bundles jpeg-js, pngjs, tinycolor2) | MIT (jpeg-js BSD-3-Clause) |
| [7-Zip](https://www.7-zip.org) | RAR/7Z/BZ2/XZ archive listing & extraction (CLI, runtime dependency) | LGPL-2.1+ |

> **Note**: Office document "open with system handler" uses the OS file association (`explorer.exe`/`cmd /c start`) — no third-party Office software is bundled or required. SheetJS is pinned to v0.20.3 from the official SheetJS CDN (Apache-2.0). Full third-party license texts are embedded in the executable and can be displayed with `html-FileNest.exe --licenses`.

### Standards & Specifications

- **RFC 7233** — HTTP Range Requests (used for `/api/raw` video/audio streaming)
- **RFC 6838** — Media Type specifications (MIME mapping in `/api/raw`)
- **BOM / Unicode** — UTF-8 (EF BB BF), UTF-16 LE (FF FE), UTF-16 BE (FE FF) encoding auto-detection
- **GB18030 / GBK** — Chinese text encoding fallback when UTF-8 decoding produces replacement characters

## License

[MIT](LICENSE) © 2026 [FatFatYoung](https://github.com/FatFatYoung)

## Author

**FatFatYoung** — [github.com/FatFatYoung](https://github.com/FatFatYoung)

# Open Workspace Desktop

Lightweight desktop sync client and native OS notification center for **Open Workspace**. Rust backend (sync, mount, tray, self-update) with an HTML/CSS/JS UI (`ui.html`, embedded in the binary) rendered in the OS WebView via wry/tao — WebView2 on Windows, WKWebView on macOS, webkit2gtk on Linux; no bundled Chromium. Primary target: Windows; UI is in Czech.

## UI architecture
`src/main.rs` owns all state and pushes a JSON snapshot to the page (`window.__owState`) whenever anything changes; the page sends user actions back as JSON over wry IPC. Design tokens are the web UI's CSS variables; the user `theme.css` is parsed in Rust (`src/theme.rs`) and re-emitted as `:root` variables, so themes carry between web and desktop. To restyle, edit `ui.html` (layout/components) or `theme.css` (tokens) — no other files need to change.

## Features
- **Single instance:** launching the app again activates the already-running window instead of starting another copy (named mutex on Windows). Closing the window hides it to the system tray; left-clicking the tray icon (or double-clicking it, or "Otevřít Open Workspace" in its menu) restores and focuses it.
- **Multi-account & multi-server** support (personal + work instances simultaneously).
- **Browser-based sign-in** (`/auth/desktop-link`) — works with Authentik OIDC SSO, Passkeys, and passwords; stores revocable tokens in the OS keychain (Windows Credential Manager).
- **Selectable Drive sync mode per account:**
  - **Network drive (WebDAV, recommended):** mounts `/webdav/` as a Windows drive letter via `net use`, files stream on open and use no local disk space. Mount failures are reported in plain language with the fix (e.g. starting the Windows WebClient service).
  - **Offline folder (Mirror):** downloads files into a local folder with SHA-256 change detection and conflict copies that never overwrite local edits.
- **Shared drives:** the Overview lists each account's shared drives (`GET /api/drive/shared-drives`) with a folder_shared icon, a "Sdílený disk" badge, the user's role and member count. On the WebDAV letter a shared drive is a top-level folder (`W:\<name>`) indistinguishable from an own folder in Explorer, so the list shows that path and opens it; the app deliberately writes no marker files (desktop.ini) into a folder other members share. Mirror mode does not download shared drives — the list links to the web page instead.
- **Native OS notifications** over `/api/realtime` WebSocket (0 polling) for Mail, Chat, Calendar & Tasks, Drive, Forms, and Meet, with per-account/per-app toggles and Do Not Disturb. Preference changes apply immediately.
- **Autostart at login.**
- **Native file types (`.open*`):** the whole set — `.opendocs`,
  `.opensheets`, `.openslides`, `.openforms`, `.openkeep`,
  `.opentasks`, `.openchat`, `.openautomate` (plus the legacy
  `.epdoc`/`.epsheet`/`.epslides` names) — is
  registered per-user in Windows (HKCU ProgIds, "Open with",
  Default Apps capabilities), each with its own icon. Double-clicking
  such a file — in Explorer, the WebDAV mount or a mirror folder —
  hands the path to the running instance (named pipe) and opens the
  document in the browser on the right instance/account, using
  metadata embedded in the file (deep link, or instance + file id);
  without metadata it opens a Drive search for the file name on the
  matching account and explains itself in a banner. `.pptx` is
  deliberately not claimed. The installer registers the associations
  and removes them on uninstall; the app also self-registers on
  startup so portable/self-updated installs keep them.
- **Colour mode auto/light/dark** (Settings → Vzhled, remembered in
  `config.json`): auto follows the Windows light/dark app mode and
  switches live when the system does. Both palettes are the web UI
  tokens (`:root` light / `.dark` dark in `src/app/globals.css`);
  `theme.css` can override per mode (`:root` both, `.dark`/`.light`
  one mode).
- **Self-update without an installer, per channel:** the app checks the channel chosen in Settings → Aktualizace (**stable** by default, **beta** opt-in with a warning) — the rolling `desktop-stable` / `desktop-beta` GitHub Release and its `desktop-stable.json` / `desktop-beta.json` manifest (channel, version, commit, changelog). Builds reach a channel only by manual assignment (workflow dispatch channel choice or a `desktop-vX.Y.Z` / `desktop-beta-vX.Y.Z` tag); a push to `main` publishes only `desktop-latest`, which self-update does not read. Returning from beta to stable never downgrades silently: it waits for a higher stable version and explains itself in Settings. "Aktualizovat a restartovat" downloads the raw `OpenWorkspaceDesktop-x86_64.exe` asset, verifies its size and SHA-256 (from the manifest / `SHA256SUMS.txt`), renames the running exe to `.old`, moves the new binary into place, and restarts. Configuration and accounts (in AppData) are preserved; the `.old` file is cleaned up on the next start. If anything fails before the swap, the installed version is left untouched.

## Icon & Windows installer
Per-file-type icons live in `assets/filetypes/` — one SVG source and
one multi-size `.ico` (16–256) per registered extension
(`opendocs` … `openautomate`, legacy `epdoc`/`epsheet`/`epslides`
with a grey badge), mirroring the web format icons in
`public/icons/formats/`.
Regenerate them with `python3 assets/generate_filetype_icons.py`
(after editing an SVG; geometry is mirrored in the script). The
installer ships them to `{app}\icons`; the exe also embeds them and
writes copies to `filetype-icons\` next to `config.json` for
self-registration.
The app icon (blue gradient, four white tiles, same motif as the web
`overview` app icon) lives in `assets/` (`icon.png` 512, `icon.ico`
16–256, `icon-64.rgba` embedded for tray/window); regenerate it with
`python3 assets/generate_icon.py`. On Windows, `build.rs` embeds the
icon and version info into the exe via `winresource`. The Inno Setup
installer (`installer/windows.iss`) installs per-user by default to
`%LOCALAPPDATA%\Programs\OpenWorkspace Desktop` without a UAC prompt,
so the in-app self-update can replace the exe in place; an existing
installation directory/mode is reused on upgrade.

## Build locally
```bash
cd desktop
cargo build --release
```

## Releases & updates

CI (`.github/workflows/build-desktop.yml`) publishes installers and the
self-update binary to GitHub Releases; see
[docs/desktop-release.md](../docs/desktop-release.md) for the release
model, optional code signing, and the manual Windows checklist.

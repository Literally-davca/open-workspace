# Open Workspace Desktop

Lightweight pure-Rust desktop sync client and native OS notification center for **Open Workspace** (~10 MB RAM, no Chromium/WebView).

## Features
- **Multi-account & multi-server** support (personal + work instances simultaneously).
- **Browser-based sign-in** (`/auth/desktop-link`) — works with Authentik OIDC SSO, Passkeys, and passwords; stores revocable tokens in OS Keychain.
- **Selectable Drive sync mode per account:**
  - **Mirror:** Offline bidirectional folder sync with SHA-256 change detection and safe conflict preservation (`file (conflict YYYY-MM-DD)`).
  - **Stream (WebDAV):** Mounts `/webdav/` without consuming local disk space.
- **Native OS notifications** over `/api/realtime` WebSocket (0 polling) for Mail, Chat, Calendar & Tasks, Drive, Forms, and Meet, with per-app toggles and Do Not Disturb.
- **Autostart at login** & GitHub Releases update checker.

## Build locally
```bash
cd desktop
cargo build --release
```

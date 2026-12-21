# Open Workspace Desktop — Native Components & Roadmap

Status: **Draft (aligned via `/grill-me`, 2026-12-21)**  
Scope: Planning only — no code changes yet.  
Target: Keep **Core** ultra-light for small teams while offering **opt-in native components** for warehouse and power users via installer checkboxes.

---

## 1. Current Baseline (`desktop/`)
- Lightweight **Rust + wry/tao** client (OS WebView2/WKWebView/webkit2gtk, no bundled Chromium), single binary, `opt-level = "z"`, `lto = true`.
- Features today: multi-account & multi-server, WebDAV / Mirror Drive sync, Shared Drives list, WebSocket OS notifications (Mail, Chat, Calendar & Tasks, Drive, Forms, Meet), `.open*` associations (missing `.openmind`), auto/light/dark theme synced with web CSS tokens, self-update (`stable` / `beta` channel).
- Pain point: `desktop/src/main.rs` is **2,003 lines** (all state + IPC in one file).

---

## 2. Agreed Architecture

### 2.1 Single Binary + Opt-In Installer Components
- Keep **one lightweight binary** so CI and self-update stay simple (single `OpenWorkspaceDesktop-x86_64.exe`).
- Add Inno Setup `Components` checkboxes in `desktop/installer/windows.iss` that write enabled flags into `config.json`.
- **Default checked on install: Core only** (sync, notifications, `.open*` file associations incl. `.openmind`).
- Every optional native component is **OFF by default** and can be toggled on/off later in **Settings → Komponenty**.
- Visibility and activation always respect the **server-side module toggles and central module access matrix** (`ep_module_access`).

### 2.2 Selected Native Components

1. **Core Improvements (always included)**
   - Register `.openmind` file type alongside `.opendocs` … `.openautomate` (`desktop/src/filetypes.rs`, icons via `assets/generate_filetype_icons.py`).
   - Expand WebSocket OS notifications (`desktop/src/notifications.rs`) for:
     - **OpenCRM**: new deal, stage change, assigned ticket.
     - **OpenWarehouse**: low-stock alert, batch expiry.
     - **OpenAutomate**: pending approval with direct **Approve / Open** actions.

2. **OpenWarehouse Hardware Bridge (opt-in)**
   - New module: `desktop/src/warehouse_bridge.rs`.
   - **USB/HID barcode scanner listener** (EAN-13 / Code 128 / SKU).
   - **Silent label printing**:
     - RAW **ZPL** output over TCP / USB for Zebra-style thermal printers.
     - Standard **OS silent print** (SVG/PDF label) for regular printers.
   - **Web ↔ Desktop transport & security**:
     - Loopback-only HTTP/WS bridge bound strictly to `127.0.0.1`.
     - Protected by a **per-install random pairing token** + strict **Origin allow-list** (only paired OpenWorkspace servers from `config.json`).
     - Graceful degradation: `/warehouse` works normally in the browser when the bridge is not installed or not running.

3. **Global Hotkey Mini-Launcher (opt-in)**
   - New module: `desktop/src/quick_launcher.rs`.
   - System-wide hotkey (default `Ctrl+Shift+Space`, configurable) opening a compact floating popup for:
     - Quick search across workspace
     - New task / note
     - Quick CRM activity (when CRM is enabled & permitted)
     - AI Assistant shortcut

4. **Windows Explorer Context Menu (opt-in)**
   - New module: `desktop/src/explorer_menu.rs`.
   - Per-user HKCU shell context menu actions on synced files/folders:
     - **"Otevřít ve webu"** (Open in browser)
     - **"Sdílet odkaz"** (Copy share link)

### 2.3 Maintainability Refactor
- As each component is added, split IPC handlers out of `desktop/src/main.rs` (`2,003` lines) into focused modules (`warehouse_bridge.rs`, `quick_launcher.rs`, `explorer_menu.rs`).

---

## 3. Suggested Implementation Order
1. **Core polish**: `.openmind` file association + icon + notifications for CRM, Warehouse, and Automate approvals.
2. **Installer & component toggles**: `config.json` component flags, `installer/windows.iss` checkboxes (Core only by default), **Settings → Komponenty** UI.
3. **OpenWarehouse Hardware Bridge**: `127.0.0.1` token + origin-guarded bridge, HID scanner input, ZPL + OS silent printing.
4. **Global Hotkey Mini-Launcher** (`Ctrl+Shift+Space`).
5. **Windows Explorer Context Menu** (HKCU open in web / share link).

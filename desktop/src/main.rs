//! Open Workspace Desktop.
//!
//! Rust backend (WebDAV mount, mirror sync, realtime notifications,
//! tray, single-instance, self-update, accounts) with an HTML/CSS/JS
//! UI (`ui.html`, embedded via `include_str!`) rendered in the OS
//! WebView through wry/tao: WebView2 on Windows, WKWebView on macOS,
//! webkit2gtk on Linux. The UI is a pure view: Rust pushes a JSON
//! state snapshot (`window.__owState`) whenever anything changes and
//! the page sends user actions back as JSON over wry IPC. Design
//! tokens are the web UI's CSS variables; the user `theme.css` is
//! parsed by `theme.rs` and re-emitted as `:root` variables.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod config;
mod explorer_menu;
mod filetypes;
mod notifications;
mod platform;
mod quick_launcher;
mod sync;
mod theme;
mod tray;
mod updater;
mod warehouse_bridge;

use config::{
    default_drive_letter, default_sync_dir, delete_token, load_config, read_token, save_config,
    store_token, AccountConfig, DesktopConfig, NotificationPrefs, SyncMode, ThemeMode,
    UpdateChannel, UpdateCheckInterval,
};
use notifications::{AccountRegistry, DesktopNotificationItem};
use platform::WakeHandle;
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use sync::{SyncHealth, SyncStatus};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use tray::{build_app_rgba_icon, TrayAction, TrayController};
use updater::{UpdateCheckResult, UpdateProgress};

/// The whole HTML/CSS/JS UI, embedded in the binary (no files on disk,
/// no local server, nothing to tamper with at runtime).
const UI_HTML: &str = include_str!("../ui.html");

#[derive(Clone, Copy, PartialEq, Eq)]
enum BannerAction {
    /// Mount failed with Windows error 67/53: offer WebClient help actions.
    WebClientHelp,
}

#[derive(Clone)]
struct Banner {
    /// "success" | "warning" | "danger" | "primary" | "muted" —
    /// stored as a kind, not a colour, so a banner stays correctly
    /// styled when the colour mode switches under it.
    kind: &'static str,
    title: String,
    body: Option<String>,
    action: Option<BannerAction>,
}

/// Events delivered to the tao event loop from other threads / the page.
enum UserEvent {
    /// Background state changed; re-push the snapshot to the page.
    Refresh,
    /// JSON action from the page (`window.ipc.postMessage`).
    Ipc(String),
}

struct App {
    rt: tokio::runtime::Runtime,
    http: Client,
    cfg: DesktopConfig,
    wake: WakeHandle,
    new_server_url: String,
    auth_busy: Arc<Mutex<bool>>,
    banner: Arc<Mutex<Option<Banner>>>,
    sync_statuses: Arc<Mutex<HashMap<String, SyncStatus>>>,
    sync_in_flight: Arc<Mutex<bool>>,
    /// Shared drives per account id, fetched from
    /// `GET /api/drive/shared-drives` so the UI can mark them with an
    /// icon/badge (on the WebDAV letter they look like own folders).
    shared_drives: Arc<Mutex<HashMap<String, sync::SharedDrivesSnapshot>>>,
    shared_drives_in_flight: Arc<Mutex<bool>>,
    registry: AccountRegistry,
    dnd_shared: Arc<Mutex<bool>>,
    update_interval_shared: Arc<Mutex<UpdateCheckInterval>>,
    update_channel_shared: Arc<Mutex<UpdateChannel>>,
    bridge_cfg: Arc<Mutex<DesktopConfig>>,
    notifications: Arc<Mutex<Vec<DesktopNotificationItem>>>,
    notifications_seen: usize,
    pending_account: Arc<Mutex<Option<AccountConfig>>>,
    update_info: Arc<Mutex<Option<UpdateCheckResult>>>,
    update_progress: Arc<Mutex<Option<UpdateProgress>>>,
    update_busy: Arc<Mutex<bool>>,
    exit_after_update: Arc<Mutex<bool>>,
    tray: Option<TrayController>,
    /// False while the first-run wizard still has to pick drive mode.
    wizard_done: bool,
    wizard_letter: String,
    wizard_mode: SyncMode,
    /// Cached drive-letter mounted state, probed off the UI thread.
    /// `Path::exists` on a network drive can block for seconds.
    mounted_cache: Arc<Mutex<HashMap<char, bool>>>,
    last_tray_tooltip: String,
    /// Token presence per account id, refreshed on demand (keyring reads
    /// are not free and must not run on every snapshot).
    token_present: HashMap<String, bool>,
    /// Status line of the last theme.css load (Settings -> Vzhled).
    theme_status: String,
    /// Last snapshot JSON pushed to the page (dedupe).
    last_snapshot: String,
    /// Native files handed over by secondary launches (double-click
    /// on .opendocs etc.), resolved off the UI thread.
    open_queue: filetypes::OpenQueue,
    /// Quick-connect URIs handed over by secondary launches
    /// (`openworkspace://connect?…` while already running).
    connect_queue: filetypes::ConnectQueue,
    /// Last pairing code handed to the exchange, with when — the
    /// same single-use code can be delivered twice (initial launch
    /// argument + hand-off, double browser invocation) and the
    /// second attempt must not overwrite the success banner with
    /// "invalid or expired".
    last_pairing_code: Option<(String, std::time::Instant)>,
    /// Resolved open actions waiting to be applied on the UI thread.
    open_actions: Arc<Mutex<Vec<filetypes::OpenAction>>>,
    /// Resolved colour mode (true = dark palette in effect).
    resolved_dark: bool,
    /// Last known OS light/dark preference (auto mode).
    system_dark: Option<bool>,
    /// Throttle for OS theme polling in auto mode.
    last_theme_check: std::time::Instant,
}

impl App {
    fn new(wake: WakeHandle, initial_open: Option<std::path::PathBuf>) -> Self {
        // Colour mode first: config decides auto/light/dark, auto
        // resolves against the OS preference. Then the user theme
        // (theme.css) over that mode's palette, before the first
        // frame; creates the sample file on first run. Invalid
        // content falls back to the built-in palette, see
        // theme::load_user_theme.
        let cfg = load_config();
        let system_dark = platform::system_prefers_dark();
        let resolved_dark = cfg.theme_mode.resolve_dark(system_dark);
        let theme_report = theme::load_user_theme(true, resolved_dark);

        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        let http = Client::builder()
            .user_agent("open-workspace-desktop/0.1")
            .build()
            .expect("reqwest client");
        let dnd_shared = Arc::new(Mutex::new(cfg.dnd));
        let update_interval_shared = Arc::new(Mutex::new(cfg.update_interval));
        let update_channel_shared = Arc::new(Mutex::new(cfg.update_channel));
        let installed_channel = cfg.installed_channel;
        let notifications = Arc::new(Mutex::new(Vec::new()));
        let sync_statuses = Arc::new(Mutex::new(HashMap::new()));
        let update_info = Arc::new(Mutex::new(None));
        let banner: Arc<Mutex<Option<Banner>>> = Arc::new(Mutex::new(None));
        let registry = notifications::registry_from_accounts(&cfg.accounts);
        let bridge_cfg = Arc::new(Mutex::new(cfg.clone()));
        let wizard_done = !cfg.accounts.is_empty();

        // Opt-in OpenWarehouse Hardware Bridge (127.0.0.1 loopback; idle until enabled).
        {
            let bridge_cfg_c = Arc::clone(&bridge_cfg);
            rt.spawn(async move {
                warehouse_bridge::run_bridge_loop(bridge_cfg_c).await;
            });
        }

        // Background update scheduler.
        {
            let http_c = http.clone();
            let interval_c = Arc::clone(&update_interval_shared);
            let channel_c = Arc::clone(&update_channel_shared);
            let dnd_c = Arc::clone(&dnd_shared);
            let info_c = Arc::clone(&update_info);
            let wake_c = wake.clone();
            rt.spawn(async move {
                updater::run_update_scheduler(
                    http_c,
                    interval_c,
                    channel_c,
                    installed_channel,
                    dnd_c,
                    info_c,
                    wake_c,
                )
                .await;
            });
        }

        // Realtime notifications + auto-mount (without popping Explorer).
        for acc in &cfg.accounts {
            if !acc.enabled {
                continue;
            }
            spawn_listener(
                rt.handle(),
                acc.clone(),
                &registry,
                &dnd_shared,
                &notifications,
                wake.clone(),
            );
            if acc.sync_mode == SyncMode::WebDavStream && !cfg.sync_paused {
                spawn_mount(
                    rt.handle(),
                    http.clone(),
                    acc.clone(),
                    false,
                    Arc::clone(&sync_statuses),
                    Arc::clone(&banner),
                    wake.clone(),
                    false,
                );
            }
        }

        let tray = TrayController::try_new(wake.clone());
        if let Some(tray) = &tray {
            tray.sync_state(cfg.sync_paused, cfg.dnd);
        }

        // Double-click hand-off: secondary launches send file paths
        // over the named pipe (Windows) / request files (elsewhere).
        let open_queue = filetypes::new_open_queue();
        if let Some(path) = initial_open {
            if let Ok(mut q) = open_queue.lock() {
                q.push(path);
            }
        }
        let connect_queue = filetypes::new_connect_queue();
        filetypes::spawn_open_request_server(
            Arc::clone(&open_queue),
            Arc::clone(&connect_queue),
            wake.clone(),
        );
        // Refresh .open* file associations + icons for this user
        // (portable/self-updated installs have no installer run).
        std::thread::spawn(filetypes::ensure_file_associations);

        let app = Self {
            rt,
            http,
            cfg,
            wake,
            new_server_url: "https://workspace.emptypockets.eu".to_string(),
            auth_busy: Arc::new(Mutex::new(false)),
            banner,
            sync_statuses,
            sync_in_flight: Arc::new(Mutex::new(false)),
            shared_drives: Arc::new(Mutex::new(HashMap::new())),
            shared_drives_in_flight: Arc::new(Mutex::new(false)),
            registry,
            dnd_shared,
            update_interval_shared,
            update_channel_shared,
            bridge_cfg,
            notifications,
            notifications_seen: 0,
            pending_account: Arc::new(Mutex::new(None)),
            update_info,
            update_progress: Arc::new(Mutex::new(None)),
            update_busy: Arc::new(Mutex::new(false)),
            exit_after_update: Arc::new(Mutex::new(false)),
            tray,
            wizard_done,
            wizard_letter: default_drive_letter(),
            wizard_mode: SyncMode::WebDavStream,
            mounted_cache: Arc::new(Mutex::new(HashMap::new())),
            last_tray_tooltip: String::new(),
            token_present: HashMap::new(),
            theme_status: theme_report.summary(),
            last_snapshot: String::new(),
            open_queue,
            connect_queue,
            last_pairing_code: None,
            open_actions: Arc::new(Mutex::new(Vec::new())),
            resolved_dark,
            system_dark,
            last_theme_check: std::time::Instant::now(),
        };
        app.spawn_mounted_probe();
        app.refresh_shared_drives();
        // Re-assert the autostart registration: the exe may have moved
        // (self-update, reinstall) since the toggle was last touched.
        app.apply_autostart();
        app
    }

    fn set_banner(&self, kind: &'static str, title: impl Into<String>, body: Option<String>) {
        if let Ok(mut b) = self.banner.lock() {
            *b = Some(Banner {
                kind,
                title: title.into(),
                body,
                action: None,
            });
        }
    }

    fn save_cfg(&self) {
        if let Ok(mut shared) = self.bridge_cfg.lock() {
            *shared = self.cfg.clone();
        }
        if let Err(e) = save_config(&self.cfg) {
            self.set_banner(
                "danger",
                "Nastavení se nepodařilo uložit",
                Some(format!(
                    "Změny platí jen do ukončení aplikace. Podrobnosti: {e}"
                )),
            );
        }
        self.refresh_registry();
        if let Some(tray) = &self.tray {
            tray.sync_state(self.cfg.sync_paused, self.cfg.dnd);
        }
    }

    fn open_external(banner: &Arc<Mutex<Option<Banner>>>, target: &str, action: &str) {
        if let Err(error) = open::that(target) {
            set_banner_shared(
                banner,
                "danger",
                format!("Nepodařilo se {action}"),
                Some(error.to_string()),
            );
        }
    }

    fn open_local_folder(banner: &Arc<Mutex<Option<Banner>>>, path: &str) {
        if let Err(error) = std::fs::create_dir_all(path) {
            set_banner_shared(
                banner,
                "danger",
                "Složku se nepodařilo otevřít",
                Some(error.to_string()),
            );
            return;
        }
        Self::open_external(banner, path, "otevřít složku");
    }

    fn refresh_registry(&self) {
        if let Ok(mut map) = self.registry.lock() {
            *map = self
                .cfg
                .accounts
                .iter()
                .filter(|a| a.enabled)
                .map(|a| (a.id.clone(), a.notifications.clone()))
                .collect();
        }
    }

    fn primary_account(&self) -> Option<AccountConfig> {
        self.cfg
            .accounts
            .iter()
            .find(|a| a.enabled)
            .cloned()
            .or_else(|| self.cfg.accounts.first().cloned())
    }

    fn account(&self, id: &str) -> Option<AccountConfig> {
        self.cfg.accounts.iter().find(|a| a.id == id).cloned()
    }

    fn is_mounted(&self, letter: char) -> bool {
        self.mounted_cache
            .lock()
            .ok()
            .and_then(|m| m.get(&letter).copied())
            .unwrap_or(false)
    }

    /// Background probe of mapped drive letters; the UI only reads the
    /// cache, so it never waits on the network redirector.
    fn spawn_mounted_probe(&self) {
        let cache = Arc::clone(&self.mounted_cache);
        let wake = self.wake.clone();
        let letters: Vec<char> = self
            .cfg
            .accounts
            .iter()
            .filter(|a| a.sync_mode == SyncMode::WebDavStream)
            .map(|a| a.drive_letter_char())
            .collect();
        if letters.is_empty() {
            return;
        }
        self.rt.spawn(async move {
            loop {
                let letters = letters.clone();
                let probed = tokio::task::spawn_blocking(move || {
                    letters
                        .into_iter()
                        .map(|l| (l, std::path::Path::new(&format!("{l}:\\")).exists()))
                        .collect::<Vec<_>>()
                })
                .await
                .unwrap_or_default();
                let mut changed = false;
                if let Ok(mut map) = cache.lock() {
                    for (letter, mounted) in probed {
                        if map.insert(letter, mounted) != Some(mounted) {
                            changed = true;
                        }
                    }
                }
                if changed {
                    wake();
                }
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        });
    }

    fn refresh_token_presence(&mut self) {
        self.token_present = self
            .cfg
            .accounts
            .iter()
            .map(|a| (a.id.clone(), read_token(&a.id).is_some()))
            .collect();
    }

    /// Reloads every enabled account's shared drives in the
    /// background. A failed fetch keeps the previous list and records
    /// the error for the UI instead of pretending there are none.
    fn refresh_shared_drives(&self) {
        {
            let mut in_flight = self
                .shared_drives_in_flight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if *in_flight {
                return;
            }
            *in_flight = true;
        }
        let accounts: Vec<AccountConfig> = self
            .cfg
            .accounts
            .iter()
            .filter(|a| a.enabled)
            .cloned()
            .collect();
        let http = self.http.clone();
        let store = Arc::clone(&self.shared_drives);
        let in_flight = Arc::clone(&self.shared_drives_in_flight);
        let wake = self.wake.clone();
        self.rt.spawn(async move {
            for acc in accounts {
                let res = sync::fetch_shared_drives(&http, &acc).await;
                if let Ok(mut map) = store.lock() {
                    let entry = map.entry(acc.id.clone()).or_default();
                    match res {
                        Ok(drives) => {
                            entry.drives = drives;
                            entry.loaded = true;
                            entry.error = None;
                        }
                        Err(err) => entry.error = Some(err),
                    }
                }
                wake();
            }
            if let Ok(mut f) = in_flight.lock() {
                *f = false;
            }
            wake();
        });
    }

    /// Opens one shared drive: its top-level folder on the mounted
    /// WebDAV letter, or the web page in mirror mode (the offline
    /// folder only mirrors the user's own files). The drive is looked
    /// up by id in the fetched list, so the page cannot steer the
    /// Explorer path.
    fn open_shared_drive(&self, acc: &AccountConfig, drive_id: &str) {
        let drive = self.shared_drives.lock().ok().and_then(|map| {
            map.get(&acc.id)
                .and_then(|snap| snap.drives.iter().find(|d| d.id == drive_id).cloned())
        });
        let Some(drive) = drive else {
            self.set_banner(
                "warning",
                "Sdílený disk se nepodařilo najít",
                Some("Seznam sdílených disků se mezitím změnil. Obnovte ho tlačítkem u nadpisu Sdílené disky.".to_string()),
            );
            self.refresh_shared_drives();
            return;
        };
        match acc.sync_mode {
            SyncMode::WebDavStream => {
                let letter = acc.drive_letter_char();
                if !self.is_mounted(letter) {
                    self.set_banner(
                        "primary",
                        format!("Připojuji disk {letter}:…"),
                        Some(format!(
                            "Sdílený disk „{}“ pak najdete jako složku {letter}:\\{} v Průzkumníku.",
                            drive.name, drive.name
                        )),
                    );
                    spawn_mount(
                        self.rt.handle(),
                        self.http.clone(),
                        acc.clone(),
                        true,
                        Arc::clone(&self.sync_statuses),
                        Arc::clone(&self.banner),
                        self.wake.clone(),
                        true,
                    );
                    return;
                }
                match sync::shared_drive_local_path(letter, &drive.name) {
                    Some(path) => Self::open_external(
                        &self.banner,
                        &path,
                        "otevřít sdílený disk v Průzkumníku",
                    ),
                    None => Self::open_external(
                        &self.banner,
                        &format!("{}/shared-drives", acc.server_base()),
                        "otevřít sdílené disky v prohlížeči",
                    ),
                }
            }
            SyncMode::Mirror => Self::open_external(
                &self.banner,
                &format!("{}/shared-drives", acc.server_base()),
                "otevřít sdílené disky v prohlížeči",
            ),
        }
    }

    fn open_primary_drive_folder(&self) {
        let Some(acc) = self.primary_account() else {
            self.set_banner(
                "warning",
                "Nejdřív připojte účet",
                Some("Bez účtu není co otevřít. Připojení najdete v Nastavení.".to_string()),
            );
            return;
        };
        self.open_drive_folder(&acc);
    }

    fn open_drive_folder(&self, acc: &AccountConfig) {
        match acc.sync_mode {
            SyncMode::WebDavStream => {
                let letter = acc.drive_letter_char();
                if self.is_mounted(letter) {
                    Self::open_external(
                        &self.banner,
                        &format!("{letter}:\\"),
                        "otevřít disk v Průzkumníku",
                    );
                } else {
                    // Mount in the background: `net use` can block for tens
                    // of seconds and must never freeze the window.
                    self.set_banner(
                        "primary",
                        format!("Připojuji disk {letter}:…"),
                        Some("Může to chvíli trvat.".to_string()),
                    );
                    spawn_mount(
                        self.rt.handle(),
                        self.http.clone(),
                        acc.clone(),
                        true,
                        Arc::clone(&self.sync_statuses),
                        Arc::clone(&self.banner),
                        self.wake.clone(),
                        true,
                    );
                }
            }
            SyncMode::Mirror => {
                let _ = std::fs::create_dir_all(&acc.local_dir);
                if open::that(&acc.local_dir).is_err() {
                    self.set_banner(
                        "danger",
                        "Složku se nepodařilo otevřít",
                        Some(acc.local_dir.clone()),
                    );
                }
            }
        }
    }

    fn mount_account(&self, acc: AccountConfig, open_explorer: bool) {
        let letter = acc.drive_letter_char();
        self.set_banner("primary", format!("Připojuji disk {letter}:…"), None);
        spawn_mount(
            self.rt.handle(),
            self.http.clone(),
            acc,
            open_explorer,
            Arc::clone(&self.sync_statuses),
            Arc::clone(&self.banner),
            self.wake.clone(),
            true,
        );
    }

    fn unmount_account(&self, acc: AccountConfig) {
        let letter = acc.drive_letter_char();
        let statuses = Arc::clone(&self.sync_statuses);
        let banner = Arc::clone(&self.banner);
        let wake = self.wake.clone();
        self.rt.spawn(async move {
            let acc_c = acc.clone();
            let res = tokio::task::spawn_blocking(move || sync::unmount_webdav_drive(&acc_c)).await;
            match res {
                Ok(Ok(msg)) => {
                    set_banner_shared(&banner, "warning", msg, None);
                    if let Ok(mut map) = statuses.lock() {
                        map.insert(
                            acc.id.clone(),
                            SyncStatus {
                                detail: format!("Disk {letter}: je odpojený."),
                                health: SyncHealth::Paused,
                                ..Default::default()
                            },
                        );
                    }
                }
                Ok(Err(err)) => {
                    set_banner_shared(&banner, "danger", "Odpojení se nezdařilo", Some(err))
                }
                Err(_) => set_banner_shared(
                    &banner,
                    "danger",
                    "Odpojení se nezdařilo",
                    Some("Neočekávaná chyba.".to_string()),
                ),
            }
            wake();
        });
    }

    fn trigger_sync_all(&self) {
        if self.cfg.sync_paused {
            self.set_banner(
                "warning",
                "Synchronizace je pozastavená",
                Some("Obnovíte ji tlačítkem „Obnovit\" nahoře nebo v nabídce u hodin.".to_string()),
            );
            return;
        }
        // Guard against overlapping syncs racing on the same files.
        {
            let mut in_flight = self
                .sync_in_flight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if *in_flight {
                return;
            }
            *in_flight = true;
        }
        let accounts: Vec<AccountConfig> = self
            .cfg
            .accounts
            .iter()
            .filter(|a| a.enabled)
            .cloned()
            .collect();
        if accounts.is_empty() {
            if let Ok(mut f) = self.sync_in_flight.lock() {
                *f = false;
            }
            self.set_banner(
                "warning",
                "Není připojený žádný účet",
                Some("Připojte účet v Nastavení.".to_string()),
            );
            return;
        }
        for acc in &accounts {
            if let Ok(mut map) = self.sync_statuses.lock() {
                let previous = map.get(&acc.id).cloned().unwrap_or_default();
                map.insert(
                    acc.id.clone(),
                    SyncStatus {
                        last_sync: previous.last_sync,
                        recent_items: previous.recent_items,
                        ..SyncStatus::working("Synchronizuji…")
                    },
                );
            }
        }
        let http = self.http.clone();
        let statuses = Arc::clone(&self.sync_statuses);
        let in_flight = Arc::clone(&self.sync_in_flight);
        let wake = self.wake.clone();
        self.rt.spawn(async move {
            for acc in accounts {
                let res = sync::sync_account_once(&http, &acc).await;
                if let Ok(mut map) = statuses.lock() {
                    match res {
                        Ok(st) => {
                            map.insert(acc.id.clone(), st);
                        }
                        Err(err) => {
                            map.insert(acc.id.clone(), SyncStatus::error(err));
                        }
                    }
                }
                wake();
            }
            if let Ok(mut f) = in_flight.lock() {
                *f = false;
            }
            wake();
        });
    }

    fn start_pairing_connect(&mut self, server: String, code: String) {
        // Single-use code delivered twice (browser + hand-off, or a
        // double click on "Open app again"): ignore the repeat for a
        // minute instead of failing the exchange and replacing the
        // success banner with an error.
        let now = std::time::Instant::now();
        if let Some((last_code, last_at)) = &self.last_pairing_code {
            if *last_code == code
                && now.duration_since(*last_at) < std::time::Duration::from_secs(60)
            {
                return;
            }
        }
        self.last_pairing_code = Some((code.clone(), now));
        let banner = Arc::clone(&self.banner);
        let pending = Arc::clone(&self.pending_account);
        let registry = Arc::clone(&self.registry);
        let dnd_c = Arc::clone(&self.dnd_shared);
        let notif_c = Arc::clone(&self.notifications);
        let wake = self.wake.clone();
        let rt_handle = self.rt.handle().clone();

        set_banner_shared(
            &banner,
            "primary",
            "Připojuji aplikaci k účtu…",
            Some(server.clone()),
        );
        self.rt.spawn(async move {
            match auth::exchange_pairing_code(&server, &code).await {
                Ok(res) => {
                    let id = format!("acc_{}", res.email.replace('@', "_"));
                    if let Err(e) = store_token(&id, &res.token) {
                        set_banner_shared(
                            &banner,
                            "danger",
                            "Přihlašovací údaje se nepodařilo uložit",
                            Some(format!("Zabezpečené úložiště Windows hlásí: {e}")),
                        );
                    } else {
                        let account = AccountConfig {
                            id,
                            server_url: server.clone(),
                            email: res.email.clone(),
                            name: res.name,
                            sync_mode: SyncMode::WebDavStream,
                            local_dir: default_sync_dir(&res.email),
                            drive_letter: default_drive_letter(),
                            selected_folders: Vec::new(),
                            notifications: NotificationPrefs::default(),
                            enabled: true,
                        };
                        if let Ok(mut map) = registry.lock() {
                            map.insert(account.id.clone(), account.notifications.clone());
                        }
                        spawn_listener(
                            &rt_handle,
                            account.clone(),
                            &registry,
                            &dnd_c,
                            &notif_c,
                            wake.clone(),
                        );
                        if let Ok(mut p) = pending.lock() {
                            *p = Some(account);
                        }
                        set_banner_shared(
                            &banner,
                            "success",
                            "Aplikace úspěšně připojena",
                            Some(res.email),
                        );
                    }
                }
                Err(err) => {
                    set_banner_shared(
                        &banner,
                        "danger",
                        "Rychlé připojení se nezdařilo",
                        Some(err),
                    );
                }
            }
            wake();
        });
    }

    fn start_browser_login(&self) {
        let server = self.new_server_url.trim().trim_end_matches('/').to_string();
        {
            let mut busy = self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
            if *busy {
                return;
            }
            *busy = true;
        }
        self.set_banner(
            "primary",
            "Čekám na přihlášení v prohlížeči…",
            Some(
                "Dokončete přihlášení (SSO, passkey nebo heslo) v otevřené kartě prohlížeče. \
                 Pokud se karta neotevřela, zkontrolujte adresu serveru."
                    .to_string(),
            ),
        );

        let busy = Arc::clone(&self.auth_busy);
        let banner = Arc::clone(&self.banner);
        let pending = Arc::clone(&self.pending_account);
        let registry = Arc::clone(&self.registry);
        let dnd_c = Arc::clone(&self.dnd_shared);
        let notif_c = Arc::clone(&self.notifications);
        let wake = self.wake.clone();
        let rt_handle = self.rt.handle().clone();

        self.rt.spawn(async move {
            match auth::run_browser_login(&server).await {
                Ok(res) => {
                    let id = format!("acc_{}", res.email.replace('@', "_"));
                    if let Err(e) = store_token(&id, &res.token) {
                        set_banner_shared(
                            &banner,
                            "danger",
                            "Přihlašovací údaje se nepodařilo uložit",
                            Some(format!("Zabezpečené úložiště Windows hlásí: {e}")),
                        );
                    } else {
                        let account = AccountConfig {
                            id,
                            server_url: server.clone(),
                            email: res.email.clone(),
                            name: res.name,
                            sync_mode: SyncMode::WebDavStream,
                            local_dir: default_sync_dir(&res.email),
                            drive_letter: default_drive_letter(),
                            selected_folders: Vec::new(),
                            notifications: NotificationPrefs::default(),
                            enabled: true,
                        };
                        // Register before spawning so the listener does not
                        // immediately exit as "account removed".
                        if let Ok(mut map) = registry.lock() {
                            map.insert(account.id.clone(), account.notifications.clone());
                        }
                        spawn_listener(
                            &rt_handle,
                            account.clone(),
                            &registry,
                            &dnd_c,
                            &notif_c,
                            wake.clone(),
                        );
                        if let Ok(mut p) = pending.lock() {
                            *p = Some(account);
                        }
                        set_banner_shared(
                            &banner,
                            "success",
                            format!("Účet {} je připojený", res.email),
                            None,
                        );
                    }
                }
                Err(err) => {
                    set_banner_shared(&banner, "danger", "Přihlášení se nezdařilo", Some(err));
                }
            }
            if let Ok(mut b) = busy.lock() {
                *b = false;
            }
            wake();
        });
    }

    fn start_self_update(&self) {
        let Some(info) = self.update_info.lock().ok().and_then(|i| i.clone()) else {
            return;
        };
        {
            let mut busy = self.update_busy.lock().unwrap_or_else(|e| e.into_inner());
            if *busy {
                return; // no double-clicking an update
            }
            *busy = true;
        }
        if let Ok(mut p) = self.update_progress.lock() {
            *p = Some(UpdateProgress::Downloading {
                done: 0,
                total: info.exe_size,
            });
        }
        let http = self.http.clone();
        let progress = Arc::clone(&self.update_progress);
        let busy = Arc::clone(&self.update_busy);
        let exit = Arc::clone(&self.exit_after_update);
        let banner = Arc::clone(&self.banner);
        let wake = self.wake.clone();
        self.rt.spawn(async move {
            match updater::download_and_install_update(
                &http,
                &info,
                Arc::clone(&progress),
                wake.clone(),
            )
            .await
            {
                Ok(()) => {
                    // New version is running; ask the UI to exit cleanly.
                    if let Ok(mut e) = exit.lock() {
                        *e = true;
                    }
                }
                Err(err) => {
                    if let Ok(mut p) = progress.lock() {
                        *p = Some(UpdateProgress::Failed(err.clone()));
                    }
                    set_banner_shared(&banner, "danger", "Aktualizace se nezdařila", Some(err));
                    if let Ok(mut b) = busy.lock() {
                        *b = false;
                    }
                }
            }
            wake();
        });
    }

    fn check_updates(&self) {
        let http_c = self.http.clone();
        let info_c = Arc::clone(&self.update_info);
        let banner_c = Arc::clone(&self.banner);
        let wake = self.wake.clone();
        let channel = self.cfg.update_channel;
        let installed_channel = self.cfg.installed_channel;
        self.rt.spawn(async move {
            match updater::check_for_updates(&http_c, channel, installed_channel).await {
                Ok(res) => {
                    if res.has_update {
                        set_banner_shared(
                            &banner_c,
                            "success",
                            format!(
                                "Je dostupná nová verze {} (kanál {})",
                                res.latest,
                                res.channel.as_str()
                            ),
                            Some(
                                "Nainstalujete ji tlačítkem „Aktualizovat a restartovat\"."
                                    .to_string(),
                            ),
                        );
                    } else if let Some(notice) = &res.notice {
                        // E.g. back on stable while stable is still older
                        // than the installed beta: explain, don't claim
                        // the version is current and don't downgrade.
                        set_banner_shared(
                            &banner_c,
                            "warning",
                            "Aktualizace se zatím nenabízí",
                            Some(notice.clone()),
                        );
                    } else {
                        set_banner_shared(
                            &banner_c,
                            "success",
                            format!(
                                "Máte aktuální verzi ({}, kanál {})",
                                res.current,
                                res.channel.as_str()
                            ),
                            None,
                        );
                    }
                    if let Ok(mut i) = info_c.lock() {
                        *i = Some(res);
                    }
                }
                Err(err) => {
                    set_banner_shared(
                        &banner_c,
                        "danger",
                        "Kontrola aktualizací selhala",
                        Some(err),
                    );
                }
            }
            wake();
        });
    }

    fn apply_autostart(&self) {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_str) = exe.to_str() {
                #[cfg(target_os = "macos")]
                let auto = auto_launch::AutoLaunch::new(
                    "OpenWorkspaceDesktop",
                    exe_str,
                    false,
                    &[] as &[&str],
                );
                #[cfg(not(target_os = "macos"))]
                let auto =
                    auto_launch::AutoLaunch::new("OpenWorkspaceDesktop", exe_str, &[] as &[&str]);
                if self.cfg.autostart {
                    let _ = auto.enable();
                } else {
                    let _ = auto.disable();
                }
            }
        }
    }

    fn remove_account(&mut self, id: &str) {
        if let Some(acc) = self.account(id) {
            if acc.sync_mode == SyncMode::WebDavStream {
                self.unmount_account(acc);
            }
        }
        delete_token(id);
        self.cfg.accounts.retain(|a| a.id != id);
        if self.cfg.accounts.is_empty() {
            self.wizard_done = false;
        }
        self.save_cfg();
        self.refresh_token_presence();
        self.set_banner("warning", "Účet byl odebrán", None);
    }

    /// Overall state for the header/sidebar/tray tooltip.
    fn overall_state(&self) -> (&'static str, &'static str) {
        if self.cfg.accounts.is_empty() {
            return ("warning", "Nepřipojeno");
        }
        if self.cfg.sync_paused {
            return ("warning", "Pozastaveno");
        }
        if *self
            .sync_in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
        {
            return ("primary", "Synchronizuji…");
        }
        let statuses = self.sync_statuses.lock().ok();
        let mut any_ok = false;
        if let Some(map) = statuses.as_ref() {
            for acc in self.cfg.accounts.iter().filter(|a| a.enabled) {
                match map.get(&acc.id).map(|s| s.health) {
                    Some(SyncHealth::Error) => return ("danger", "Vyžaduje pozornost"),
                    Some(SyncHealth::Working) => return ("primary", "Synchronizuji…"),
                    Some(SyncHealth::Ok) => any_ok = true,
                    _ => {}
                }
            }
        }
        if any_ok {
            ("success", "Vše je aktuální")
        } else {
            ("muted", "Připojeno")
        }
    }

    /// Absorb a newly connected account from the browser login.
    fn absorb_pending(&mut self) {
        let pending = self.pending_account.lock().ok().and_then(|mut p| p.take());
        if let Some(acc) = pending {
            let first_account = self.cfg.accounts.is_empty();
            // Re-login of an existing account keeps its settings.
            if let Some(existing) = self.cfg.accounts.iter_mut().find(|a| a.id == acc.id) {
                existing.server_url = acc.server_url;
                existing.name = acc.name;
                existing.enabled = true;
            } else {
                self.cfg.accounts.push(acc);
            }
            self.save_cfg();
            self.refresh_token_presence();
            self.spawn_mounted_probe();
            self.refresh_shared_drives();
            if first_account {
                // First run: let the user choose drive letter / offline
                // folder before mounting anything (wizard in the UI).
                self.wizard_done = false;
            } else if let Some(acc) = self.cfg.accounts.last().cloned() {
                if acc.sync_mode == SyncMode::WebDavStream {
                    self.mount_account(acc, false);
                } else {
                    self.trigger_sync_all();
                }
            }
        }
    }

    /// JSON snapshot for the page. Everything the UI renders comes
    /// from here; the page holds no state of its own besides the tab.
    fn snapshot(&self) -> String {
        let (state_color, state_label) = self.overall_state();
        let statuses = self.sync_statuses.lock().ok();
        let shared = self.shared_drives.lock().ok();
        let accounts: Vec<serde_json::Value> = self
            .cfg
            .accounts
            .iter()
            .map(|a| {
                let st = statuses
                    .as_ref()
                    .and_then(|m| m.get(&a.id).cloned())
                    .unwrap_or_default();
                let sd = shared
                    .as_ref()
                    .and_then(|m| m.get(&a.id).cloned())
                    .unwrap_or_default();
                serde_json::json!({
                    "id": a.id,
                    "name": a.name,
                    "email": a.email,
                    "serverUrl": a.server_url,
                    "serverBase": a.server_base(),
                    "syncMode": match a.sync_mode {
                        SyncMode::WebDavStream => "webdav",
                        SyncMode::Mirror => "mirror",
                    },
                    "localDir": a.local_dir,
                    "driveLetter": a.drive_letter_char().to_string(),
                    "mounted": self.is_mounted(a.drive_letter_char()),
                    "enabled": a.enabled,
                    "tokenPresent": self.token_present.get(&a.id).copied().unwrap_or(false),
                    "sharedDrivesLoaded": sd.loaded,
                    "sharedDrivesError": sd.error,
                    "sharedDrives": sd.drives.iter().map(|d| serde_json::json!({
                        "id": d.id,
                        "name": d.name,
                        "description": d.description,
                        "role": d.role,
                        "memberCount": d.member_count,
                        "localPath": match a.sync_mode {
                            SyncMode::WebDavStream =>
                                sync::shared_drive_local_path(a.drive_letter_char(), &d.name),
                            SyncMode::Mirror => None,
                        },
                    })).collect::<Vec<_>>(),
                    "notifications": {
                        "mail": a.notifications.mail,
                        "chat": a.notifications.chat,
                        "calendarTasks": a.notifications.calendar_tasks,
                        "drive": a.notifications.drive,
                        "formsMeet": a.notifications.forms_meet,
                        "crm": a.notifications.crm,
                        "warehouse": a.notifications.warehouse,
                        "automate": a.notifications.automate,
                    },
                    "status": {
                        "health": match st.health {
                            SyncHealth::Ok => "ok",
                            SyncHealth::Working => "working",
                            SyncHealth::Error => "error",
                            SyncHealth::Paused => "paused",
                            SyncHealth::Unknown => "unknown",
                        },
                        "detail": st.detail,
                        "lastSync": st.last_sync,
                        "syncedFiles": st.synced_files,
                        "conflicts": st.conflicts,
                        "recentItems": st.recent_items.iter().map(|it| serde_json::json!({
                            "name": it.name,
                            "sizeLabel": it.size_label,
                            "status": it.status,
                        })).collect::<Vec<_>>(),
                    },
                })
            })
            .collect();
        let notifications: Vec<serde_json::Value> = self
            .notifications
            .lock()
            .map(|list| {
                list.iter()
                    .map(|n| {
                        serde_json::json!({
                            "time": n.time,
                            "accountEmail": n.account_email,
                            "category": n.category,
                            "title": n.title,
                            "body": n.body,
                            "url": n.url,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let unread = notifications.len().saturating_sub(self.notifications_seen);
        let banner = self.banner.lock().ok().and_then(|b| {
            b.as_ref().map(|b| {
                serde_json::json!({
                    "kind": b.kind,
                    "title": b.title,
                    "body": b.body,
                    "action": match b.action {
                        Some(BannerAction::WebClientHelp) => "webclient",
                        None => "",
                    },
                })
            })
        });
        let update = self.update_info.lock().ok().and_then(|i| {
            i.as_ref().map(|i| {
                serde_json::json!({
                    "current": i.current,
                    "latest": i.latest,
                    "hasUpdate": i.has_update,
                    "channel": i.channel.as_str(),
                    "commit": i.commit,
                    "changelog": i.changelog,
                    "notice": i.notice,
                    "downloadUrl": i.download_url,
                })
            })
        });
        let update_progress = self.update_progress.lock().ok().and_then(|p| {
            p.as_ref().map(|p| {
                let percent = p.fraction().map(|f| (f * 100.0).round() as u64);
                serde_json::json!({ "label": p.label(), "percent": percent })
            })
        });
        serde_json::json!({
            "version": env!("CARGO_PKG_VERSION"),
            "stateKind": state_color,
            "stateLabel": state_label,
            "accounts": accounts,
            "primaryId": self.primary_account().map(|a| a.id),
            "notifications": notifications,
            "unread": unread,
            "banner": banner,
            "update": update,
            "updateProgress": update_progress,
            "updateBusy": *self.update_busy.lock().unwrap_or_else(|e| e.into_inner()),
            "authBusy": *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner()),
            "syncInFlight": *self.sync_in_flight.lock().unwrap_or_else(|e| e.into_inner()),
            "syncPaused": self.cfg.sync_paused,
            "dnd": self.cfg.dnd,
            "autostart": self.cfg.autostart,
            "newServerUrl": self.new_server_url,
            "wizard": if self.cfg.accounts.is_empty() {
                "server"
            } else if self.wizard_done {
                "done"
            } else {
                "drive"
            },
            "wizardMode": match self.wizard_mode {
                SyncMode::WebDavStream => "webdav",
                SyncMode::Mirror => "mirror",
            },
            "wizardLetter": self.wizard_letter,
            "themeStatus": self.theme_status,
            "themeMode": self.cfg.theme_mode.as_str(),
            "themeModeLabel": self.cfg.theme_mode.label(),
            "components": &self.cfg.components,
            "resolvedTheme": if self.resolved_dark { "dark" } else { "light" },
            "systemTheme": match self.system_dark {
                Some(true) => "dark",
                Some(false) => "light",
                None => "unknown",
            },
            "updateInterval": match self.cfg.update_interval {
                UpdateCheckInterval::Off => "off",
                UpdateCheckInterval::OnStartup => "onStartup",
                UpdateCheckInterval::Hourly => "hourly",
                UpdateCheckInterval::Daily => "daily",
                UpdateCheckInterval::Weekly => "weekly",
                UpdateCheckInterval::CustomHours(_) => "custom",
            },
            "updateIntervalLabel": self.cfg.update_interval.label(),
            "customUpdateHours": self.cfg.custom_update_hours,
            "updateChannel": self.cfg.update_channel.as_str(),
            "updateChannelLabel": self.cfg.update_channel.label(),
            "installedChannel": self.cfg.installed_channel.map(|c| c.as_str()),
        })
        .to_string()
    }

    /// Push the snapshot (and tray tooltip) if anything changed.
    fn push_state(&mut self, webview: &wry::WebView) {
        self.absorb_pending();
        let (_, state_label) = self.overall_state();
        let tooltip = format!(
            "Open Workspace — {state_label}\nKliknutím otevřete aplikaci, pravým tlačítkem zobrazíte nabídku."
        );
        if tooltip != self.last_tray_tooltip {
            if let Some(tray) = &self.tray {
                tray.set_tooltip(&tooltip);
            }
            self.last_tray_tooltip = tooltip;
        }
        let snap = self.snapshot();
        if snap != self.last_snapshot {
            self.last_snapshot = snap.clone();
            let _ = webview.evaluate_script(&format!("window.__owState({snap})"));
        }
    }

    fn push_theme(&self, webview: &wry::WebView) {
        let css = theme::palette().to_css_variables();
        let css_json = serde_json::to_string(&css).unwrap_or_else(|_| "\"\"".to_string());
        let _ = webview.evaluate_script(&format!("window.__owTheme({css_json})"));
    }

    /// One JSON action from the page.
    fn handle_ipc(&mut self, raw: &str, webview: &wry::WebView, window: &tao::window::Window) {
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(raw) else {
            return;
        };
        let action = msg["action"].as_str().unwrap_or_default();
        let id = msg["id"].as_str().unwrap_or_default().to_string();
        match action {
            "ready" => {
                self.refresh_token_presence();
                self.refresh_shared_drives();
                self.last_snapshot.clear();
                self.push_theme(webview);
            }
            "refreshSharedDrives" => self.refresh_shared_drives(),
            "openSharedDrive" => {
                if let Some(acc) = self.account(&id) {
                    let drive_id = msg["driveId"].as_str().unwrap_or_default();
                    self.open_shared_drive(&acc, drive_id);
                }
            }
            "refreshTokens" => self.refresh_token_presence(),
            "notificationsSeen" => {
                self.notifications_seen = self.notifications.lock().map(|v| v.len()).unwrap_or(0);
            }
            "clearNotifications" => {
                if let Ok(mut list) = self.notifications.lock() {
                    list.clear();
                }
                self.notifications_seen = 0;
            }
            "dismissBanner" => {
                if let Ok(mut b) = self.banner.lock() {
                    *b = None;
                }
            }
            "openServices" => open_services_msc(),
            "copiedWebclient" => self.set_banner(
                "success",
                "Příkazy zkopírovány",
                Some("Spusťte je v PowerShellu jako správce.".to_string()),
            ),
            "openUrl" => {
                // Only web URLs ever leave the app this way (app tiles,
                // notification links, release page).
                let url = msg["url"].as_str().unwrap_or_default();
                if url.starts_with("https://") || url.starts_with("http://") {
                    Self::open_external(&self.banner, url, "otevřít odkaz v prohlížeči");
                }
            }
            "search" => {
                if let Some(acc) = self.primary_account() {
                    let q = msg["query"].as_str().unwrap_or_default().trim();
                    let url = if q.is_empty() {
                        format!("{}/drive", acc.server_base())
                    } else {
                        format!("{}/drive?q={}", acc.server_base(), urlencoding::encode(q))
                    };
                    Self::open_external(&self.banner, &url, "otevřít Disk v prohlížeči");
                }
            }
            "openPrimary" => self.open_primary_drive_folder(),
            "openDrive" => {
                if let Some(acc) = self.account(&id) {
                    self.open_drive_folder(&acc);
                }
            }
            "openFolder" => {
                if let Some(acc) = self.account(&id) {
                    Self::open_local_folder(&self.banner, &acc.local_dir);
                }
            }
            "mount" => {
                if let Some(acc) = self.account(&id) {
                    self.mount_account(acc, false);
                }
            }
            "unmount" => {
                if let Some(acc) = self.account(&id) {
                    self.unmount_account(acc);
                }
            }
            "syncNow" => {
                self.refresh_shared_drives();
                self.trigger_sync_all();
            }
            "togglePause" => {
                self.cfg.sync_paused = !self.cfg.sync_paused;
                self.save_cfg();
                if !self.cfg.sync_paused {
                    self.trigger_sync_all();
                }
            }
            "toggle" => match msg["key"].as_str().unwrap_or_default() {
                "dnd" => {
                    self.cfg.dnd = !self.cfg.dnd;
                    if let Ok(mut d) = self.dnd_shared.lock() {
                        *d = self.cfg.dnd;
                    }
                    self.save_cfg();
                }
                "syncPaused" => {
                    self.cfg.sync_paused = !self.cfg.sync_paused;
                    self.save_cfg();
                    if !self.cfg.sync_paused {
                        self.trigger_sync_all();
                    }
                }
                "autostart" => {
                    self.cfg.autostart = !self.cfg.autostart;
                    self.save_cfg();
                    self.apply_autostart();
                }
                _ => {}
            },
            "login" => {
                if let Some(url) = msg["serverUrl"].as_str() {
                    self.new_server_url = url.trim().to_string();
                }
                self.start_browser_login();
            }
            "relogin" => {
                if let Some(acc) = self.account(&id) {
                    self.new_server_url = acc.server_url.clone();
                    self.start_browser_login();
                }
            }
            "pairingConnect" => {
                // Manual fallback for quick connect: the short code
                // (XXXX-XXXX) shown in Settings > Desktop app plus
                // the instance URL. This is the path that works even
                // when the `openworkspace://` protocol handler is
                // missing/blocked in the browser.
                let server = msg["serverUrl"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .trim_end_matches('/')
                    .to_string();
                let code = msg["code"].as_str().unwrap_or_default().trim().to_string();
                if server.is_empty() || code.is_empty() {
                    self.set_banner(
                        "warning",
                        "Chybí adresa serveru nebo párovací kód",
                        Some(
                            "Zadejte adresu instance a kód ve tvaru XXXX-XXXX z Nastavení → Desktopová aplikace na webu."
                                .to_string(),
                        ),
                    );
                } else {
                    self.new_server_url = server.clone();
                    self.start_pairing_connect(server, code);
                }
            }
            "wizardFinish" => {
                let mode = if msg["mode"].as_str() == Some("mirror") {
                    SyncMode::Mirror
                } else {
                    SyncMode::WebDavStream
                };
                let letter = msg["letter"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .chars()
                    .next()
                    .filter(|c| c.is_ascii_alphabetic())
                    .map(|c| c.to_ascii_uppercase().to_string())
                    .unwrap_or_else(|| "W".to_string());
                self.wizard_mode = mode;
                self.wizard_letter = letter.clone();
                if let Some(first) = self.cfg.accounts.first_mut() {
                    first.sync_mode = mode;
                    first.drive_letter = letter;
                }
                self.save_cfg();
                self.wizard_done = true;
                self.spawn_mounted_probe();
                if let Some(acc) = self.cfg.accounts.first().cloned() {
                    if acc.sync_mode == SyncMode::WebDavStream {
                        self.mount_account(acc, true);
                    } else {
                        self.trigger_sync_all();
                    }
                }
            }
            "makePrimary" => {
                if let Some(pos) = self.cfg.accounts.iter().position(|a| a.id == id) {
                    let acc = self.cfg.accounts.remove(pos);
                    self.cfg.accounts.insert(0, acc);
                    self.save_cfg();
                }
            }
            "toggleAccount" => {
                let mut unmount = None;
                if let Some(acc) = self.cfg.accounts.iter_mut().find(|a| a.id == id) {
                    acc.enabled = !acc.enabled;
                    if !acc.enabled && acc.sync_mode == SyncMode::WebDavStream {
                        unmount = Some(acc.clone());
                    }
                }
                self.save_cfg();
                if let Some(acc) = unmount {
                    self.unmount_account(acc);
                } else {
                    self.refresh_shared_drives();
                }
            }
            "removeAccount" => self.remove_account(&id),
            "accountEnabled" => {
                let value = msg["value"].as_bool().unwrap_or(true);
                if let Some(acc) = self.cfg.accounts.iter_mut().find(|a| a.id == id) {
                    acc.enabled = value;
                }
                self.save_cfg();
                if value {
                    self.refresh_shared_drives();
                }
            }
            "accountMode" => {
                let mode = if msg["value"].as_str() == Some("mirror") {
                    SyncMode::Mirror
                } else {
                    SyncMode::WebDavStream
                };
                if let Some(acc) = self.cfg.accounts.iter_mut().find(|a| a.id == id) {
                    acc.sync_mode = mode;
                }
                self.save_cfg();
                self.spawn_mounted_probe();
                if let Some(acc) = self.account(&id) {
                    if acc.enabled && acc.sync_mode == SyncMode::WebDavStream {
                        self.mount_account(acc, false);
                    } else if acc.enabled {
                        self.trigger_sync_all();
                    }
                }
            }
            "accountLetter" => {
                let letter = msg["value"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .chars()
                    .next()
                    .filter(|c| c.is_ascii_alphabetic())
                    .map(|c| c.to_ascii_uppercase().to_string());
                if let Some(letter) = letter {
                    if let Some(acc) = self.cfg.accounts.iter_mut().find(|a| a.id == id) {
                        acc.drive_letter = letter;
                    }
                    self.save_cfg();
                    self.spawn_mounted_probe();
                }
            }
            "accountNotif" => {
                let key = msg["key"].as_str().unwrap_or_default();
                let value = msg["value"].as_bool().unwrap_or(true);
                if let Some(acc) = self.cfg.accounts.iter_mut().find(|a| a.id == id) {
                    match key {
                        "mail" => acc.notifications.mail = value,
                        "chat" => acc.notifications.chat = value,
                        "calendarTasks" => acc.notifications.calendar_tasks = value,
                        "drive" => acc.notifications.drive = value,
                        "formsMeet" => acc.notifications.forms_meet = value,
                        "crm" => acc.notifications.crm = value,
                        "warehouse" => acc.notifications.warehouse = value,
                        "automate" => acc.notifications.automate = value,
                        _ => {}
                    }
                }
                self.save_cfg();
            }
            "updateInterval" => {
                let hours = msg["hours"]
                    .as_u64()
                    .unwrap_or(self.cfg.custom_update_hours);
                self.cfg.custom_update_hours = hours.clamp(1, 720);
                self.cfg.update_interval = match msg["value"].as_str().unwrap_or_default() {
                    "off" => UpdateCheckInterval::Off,
                    "onStartup" => UpdateCheckInterval::OnStartup,
                    "hourly" => UpdateCheckInterval::Hourly,
                    "weekly" => UpdateCheckInterval::Weekly,
                    "custom" => UpdateCheckInterval::CustomHours(self.cfg.custom_update_hours),
                    _ => UpdateCheckInterval::Daily,
                };
                if let Ok(mut iv) = self.update_interval_shared.lock() {
                    *iv = self.cfg.update_interval;
                }
                self.save_cfg();
            }
            "updateChannel" => {
                let channel = UpdateChannel::from_str(msg["value"].as_str().unwrap_or_default());
                if channel != self.cfg.update_channel {
                    self.cfg.update_channel = channel;
                    if let Ok(mut ch) = self.update_channel_shared.lock() {
                        *ch = channel;
                    }
                    // The previous result belongs to the other channel.
                    if let Ok(mut i) = self.update_info.lock() {
                        *i = None;
                    }
                    self.save_cfg();
                    self.check_updates();
                }
            }
            "checkUpdates" => self.check_updates(),
            "selfUpdate" => self.start_self_update(),
            "themeMode" => {
                let mode = ThemeMode::from_str(msg["value"].as_str().unwrap_or_default());
                if mode != self.cfg.theme_mode {
                    self.cfg.theme_mode = mode;
                    self.save_cfg();
                    self.apply_resolved_theme(window, webview, true);
                }
            }
            "reloadTheme" => {
                let report = theme::load_user_theme(false, self.resolved_dark);
                self.theme_status = report.summary();
                self.push_theme(webview);
            }
            "setComponents" => {
                if let Some(v) = msg["warehouseBridge"].as_bool() {
                    self.cfg.components.warehouse_bridge = v;
                    if v && self.cfg.components.warehouse_bridge_token.is_empty() {
                        self.cfg.components.warehouse_bridge_token =
                            warehouse_bridge::generate_pairing_token();
                    }
                }
                if let Some(v) = msg["quickLauncher"].as_bool() {
                    self.cfg.components.quick_launcher = v;
                }
                if let Some(v) = msg["explorerMenu"].as_bool() {
                    self.cfg.components.explorer_menu = v;
                    if let Ok(exe) = std::env::current_exe() {
                        let icon = exe
                            .parent()
                            .map(|p| p.join("icon.ico"))
                            .unwrap_or_else(|| exe.clone());
                        let _ = explorer_menu::sync_explorer_menu(v, &exe, &icon);
                    }
                }
                if let Some(port) = msg["warehouseBridgePort"].as_u64() {
                    if (1024..=65535).contains(&port) {
                        self.cfg.components.warehouse_bridge_port = port as u16;
                    }
                }
                if let Some(host) = msg["zebraPrinterHost"].as_str() {
                    self.cfg.components.zebra_printer_host = host.trim().to_string();
                }
                if let Some(hk) = msg["quickLauncherHotkey"].as_str() {
                    self.cfg.components.quick_launcher_hotkey =
                        quick_launcher::normalize_hotkey(hk);
                }
                self.save_cfg();
            }
            "rotateBridgeToken" => {
                self.cfg.components.warehouse_bridge_token =
                    warehouse_bridge::generate_pairing_token();
                self.save_cfg();
            }
            "quickAction" => {
                let kind_str = msg["kind"].as_str().unwrap_or_default();
                let query = msg["query"].as_str().unwrap_or_default();
                if let Some(kind) = quick_launcher::QuickActionKind::from_str(kind_str) {
                    if let Some(url) = quick_launcher::resolve_quick_action_url(&self.cfg, kind, query) {
                        let _ = open::that(url);
                    }
                }
            }
            "openThemeFolder" => {
                let path = theme::theme_css_path();
                match theme::ensure_theme_file() {
                    Ok(true) => {
                        self.theme_status =
                            "Vytvořen vzorový soubor theme.css s výchozím vzhledem.".to_string()
                    }
                    Ok(false) => {}
                    Err(e) => {
                        self.theme_status = format!("Soubor theme.css se nepodařilo vytvořit: {e}")
                    }
                }
                if let Some(parent) = path.parent() {
                    Self::open_local_folder(&self.banner, &parent.to_string_lossy());
                }
            }
            _ => {}
        }
        let _ = window;
        self.push_state(webview);
    }

    /// Re-resolves the colour mode (config + OS preference), reloads
    /// the palette for it and pushes it to the page and the window
    /// frame. `force` re-applies even when the resolved mode did not
    /// change (explicit mode switch in Settings).
    fn apply_resolved_theme(
        &mut self,
        window: &tao::window::Window,
        webview: &wry::WebView,
        force: bool,
    ) {
        let dark = self.cfg.theme_mode.resolve_dark(self.system_dark);
        if !force && dark == self.resolved_dark {
            return;
        }
        self.resolved_dark = dark;
        let report = theme::load_user_theme(false, dark);
        self.theme_status = report.summary();
        window.set_theme(Some(if dark {
            tao::window::Theme::Dark
        } else {
            tao::window::Theme::Light
        }));
        self.push_theme(webview);
        self.last_snapshot.clear();
    }

    /// Auto mode: poll the OS light/dark preference (registry read
    /// on Windows; throttled because other platforms shell out) and
    /// switch live when the user flips the system mode.
    fn check_system_theme(&mut self, window: &tao::window::Window, webview: &wry::WebView) {
        if self.cfg.theme_mode != ThemeMode::Auto {
            return;
        }
        if self.last_theme_check.elapsed() < std::time::Duration::from_secs(2) {
            return;
        }
        self.last_theme_check = std::time::Instant::now();
        let system_dark = platform::system_prefers_dark();
        if system_dark != self.system_dark {
            self.system_dark = system_dark;
            self.apply_resolved_theme(window, webview, false);
        }
    }

    /// Takes queued native-file paths (double-clicks handed over by
    /// secondary launches, plus the initial launch argument) and
    /// resolves them off the UI thread — reading a file on the
    /// WebDAV mount can block. Results land in `open_actions`.
    /// Takes quick-connect URIs handed over by secondary launches
    /// and starts the pairing exchange, surfacing the window so the
    /// result banner is actually seen (the app usually sits hidden
    /// in the tray when the browser invokes the protocol).
    fn process_connect_requests(&mut self, window: &tao::window::Window) {
        let uris: Vec<String> = self
            .connect_queue
            .lock()
            .map(|mut q| q.drain(..).collect())
            .unwrap_or_default();
        for uri in uris {
            if let Some(link) = auth::parse_connect_deep_link(&uri) {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
                self.start_pairing_connect(link.server_url, link.code);
            }
        }
    }

    fn process_open_requests(&mut self) {
        filetypes::drain_open_request_files(&self.open_queue, &self.connect_queue, &self.wake);
        let paths: Vec<std::path::PathBuf> = self
            .open_queue
            .lock()
            .map(|mut q| q.drain(..).collect())
            .unwrap_or_default();
        if paths.is_empty() {
            return;
        }
        let accounts = self.cfg.accounts.clone();
        let actions = Arc::clone(&self.open_actions);
        let wake = self.wake.clone();
        self.rt.spawn(async move {
            for path in paths {
                let accounts = accounts.clone();
                let resolved = tokio::task::spawn_blocking(move || {
                    let meta = filetypes::read_metadata(&path);
                    filetypes::resolve_open(&path, &meta, &accounts)
                })
                .await;
                if let Ok(action) = resolved {
                    if let Ok(mut list) = actions.lock() {
                        list.push(action);
                    }
                    wake();
                }
            }
        });
    }

    /// Applies resolved double-click actions: open the editor/search
    /// URL in the browser, show the fallback banner and window when
    /// the file carried no usable metadata.
    fn apply_open_actions(&mut self, window: &tao::window::Window) {
        let actions: Vec<filetypes::OpenAction> = self
            .open_actions
            .lock()
            .map(|mut list| list.drain(..).collect())
            .unwrap_or_default();
        for action in actions {
            if let Some((kind, title, body)) = action.banner {
                self.set_banner(kind, title, body);
            }
            if let Some(url) = &action.url {
                Self::open_external(&self.banner, url, "otevřít soubor v prohlížeči");
            }
            if action.show_window {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
            }
        }
    }

    /// Tray actions; returns true when the app should exit.
    fn handle_tray(&mut self, window: &tao::window::Window) -> bool {
        let actions = match &self.tray {
            Some(t) => t.take_actions(),
            None => Vec::new(),
        };
        for action in actions {
            match action {
                TrayAction::ShowWindow => {
                    window.set_visible(true);
                    window.set_minimized(false);
                    window.set_focus();
                }
                TrayAction::SyncNow => self.trigger_sync_all(),
                TrayAction::TogglePause => {
                    self.cfg.sync_paused = !self.cfg.sync_paused;
                    self.save_cfg();
                }
                TrayAction::ToggleDnd => {
                    self.cfg.dnd = !self.cfg.dnd;
                    if let Ok(mut d) = self.dnd_shared.lock() {
                        *d = self.cfg.dnd;
                    }
                    self.save_cfg();
                }
                TrayAction::Quit => return true,
            }
        }
        false
    }
}

fn set_banner_shared(
    banner: &Arc<Mutex<Option<Banner>>>,
    kind: &'static str,
    title: impl Into<String>,
    body: Option<String>,
) {
    if let Ok(mut b) = banner.lock() {
        *b = Some(Banner {
            kind,
            title: title.into(),
            body,
            action: None,
        });
    }
}

/// Opens the Windows Services console so the user can start WebClient.
/// Never elevates or starts the service itself — that stays the user's call.
fn open_services_msc() {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", "services.msc"])
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = open::that("services.msc");
    }
}

fn spawn_listener(
    rt: &tokio::runtime::Handle,
    account: AccountConfig,
    registry: &AccountRegistry,
    dnd: &Arc<Mutex<bool>>,
    history: &Arc<Mutex<Vec<DesktopNotificationItem>>>,
    wake: WakeHandle,
) {
    let registry = Arc::clone(registry);
    let dnd = Arc::clone(dnd);
    let history = Arc::clone(history);
    rt.spawn(async move {
        notifications::run_realtime_listener(account, registry, dnd, history, wake).await;
    });
}

/// Mounts a WebDAV drive off the UI thread and reports the result.
/// `announce` controls whether success/failure also becomes a banner
/// (silent for the automatic mount at startup, loud for manual actions —
/// but a startup failure is still recorded in the account status).
#[allow(clippy::too_many_arguments)]
fn spawn_mount(
    rt: &tokio::runtime::Handle,
    http: Client,
    account: AccountConfig,
    open_explorer: bool,
    statuses: Arc<Mutex<HashMap<String, SyncStatus>>>,
    banner: Arc<Mutex<Option<Banner>>>,
    wake: WakeHandle,
    announce: bool,
) {
    let rt = rt.clone();
    rt.spawn(async move {
        let acc_c = account.clone();
        let res =
            tokio::task::spawn_blocking(move || sync::mount_webdav_drive(&acc_c, open_explorer))
                .await;
        match res {
            Ok(Ok(msg)) => {
                if announce {
                    set_banner_shared(&banner, "success", msg.clone(), None);
                }
                if let Ok(mut map) = statuses.lock() {
                    map.insert(
                        account.id.clone(),
                        SyncStatus {
                            last_sync: chrono::Local::now().format("%H:%M").to_string(),
                            detail: msg,
                            health: SyncHealth::Ok,
                            ..Default::default()
                        },
                    );
                }
            }
            Ok(Err(err)) => {
                // Error 67/53 usually means the Windows WebClient service is
                // stopped, but it can also mean the server is unreachable.
                // Probe the server over HTTPS so the banner can say which.
                let webclient_suspect = err.contains("WebClient");
                let mut detail = err.clone();
                if webclient_suspect {
                    let probe = http
                        .get(format!("{}/webdav/", account.server_base()))
                        .timeout(std::time::Duration::from_secs(8))
                        .send()
                        .await;
                    match probe {
                        Ok(resp) => {
                            detail.push_str(&format!(
                                " Diagnostika: server přes HTTPS odpovídá (HTTP {}), takže problém je na tomto počítači — nejčastěji neběží služba WebClient.",
                                resp.status().as_u16()
                            ));
                        }
                        Err(e) => {
                            detail.push_str(&format!(
                                " Diagnostika: server přes HTTPS neodpovídá ({e}), takže nejdřív zkontrolujte adresu serveru a připojení k síti; služba WebClient může být v pořádku."
                            ));
                        }
                    }
                }
                if announce {
                    if let Ok(mut b) = banner.lock() {
                        *b = Some(Banner {
                            kind: "danger",
                            title: "Disk se nepodařilo připojit".to_string(),
                            body: Some(detail.clone()),
                            action: webclient_suspect.then_some(BannerAction::WebClientHelp),
                        });
                    }
                }
                let err = detail;
                if let Ok(mut map) = statuses.lock() {
                    map.insert(account.id.clone(), SyncStatus::error(err));
                }
            }
            Err(_) => {
                if let Ok(mut map) = statuses.lock() {
                    map.insert(
                        account.id.clone(),
                        SyncStatus::error(
                            "Připojení disku skončilo neočekávanou chybou.".to_string(),
                        ),
                    );
                }
            }
        }
        wake();
    });
}

fn main() {
    // Elevated self-update helper (--apply-update): must run before the
    // single-instance guard, the parent process holds the mutex.
    if let Some(result) = updater::try_handle_apply_update_args() {
        std::process::exit(match result {
            Ok(()) => 0,
            Err(msg) => {
                eprintln!("{msg}");
                1
            }
        });
    }
    // Single instance: a second launch must not open another copy (users
    // ended up with 3+ running instances); it activates the existing
    // window instead and exits.
    match platform::acquire_instance_or_activate() {
        platform::InstanceGuard::Primary => {}
        platform::InstanceGuard::Secondary => return,
    }
    platform::cleanup_update_leftovers();

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let wake: WakeHandle = Arc::new(move || {
        let _ = proxy.send_event(UserEvent::Refresh);
    });

    let (icon_rgba, icon_w, icon_h) = build_app_rgba_icon();
    let window = WindowBuilder::new()
        .with_title(platform::WINDOW_TITLE)
        .with_inner_size(tao::dpi::LogicalSize::new(1040.0, 700.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(760.0, 520.0))
        .with_window_icon(tao::window::Icon::from_rgba(icon_rgba, icon_w, icon_h).ok())
        .build(&event_loop)
        .expect("main window");

    let ipc_proxy = event_loop.create_proxy();
    let webview = wry::WebViewBuilder::new()
        .with_html(UI_HTML)
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc(req.body().clone()));
        })
        // The page is embedded and must never navigate away (links open
        // in the system browser through IPC instead).
        .with_navigation_handler(|url| url == "about:blank" || url.starts_with("data:"))
        .build(&window)
        .expect("webview (WebView2/WKWebView/webkit2gtk)");

    // Double-click on a native file (.opendocs …) as the first
    // launch: resolve it like a handed-over request. The window
    // starts hidden (tray permitting) so a clean deep-link open
    // goes straight to the browser; the fallback path shows it.
    let initial_open = filetypes::file_argument(std::env::args());
    let initial_connect = std::env::args()
        .skip(1)
        .find_map(|arg| auth::parse_connect_deep_link(&arg));
    let mut app = App::new(wake, initial_open.clone());
    if let Some(link) = initial_connect {
        app.start_pairing_connect(link.server_url, link.code);
    }
    app.refresh_token_presence();
    window.set_theme(Some(if app.resolved_dark {
        tao::window::Theme::Dark
    } else {
        tao::window::Theme::Light
    }));
    if initial_open.is_some() && app.tray.is_some() {
        window.set_visible(false);
    }

    event_loop.run(move |event, _, control_flow| {
        // 1 s tick: catches pending accounts, tray actions and update
        // completion even if a wake was coalesced; snapshots are deduped.
        *control_flow =
            ControlFlow::WaitUntil(std::time::Instant::now() + std::time::Duration::from_secs(1));
        match event {
            Event::UserEvent(UserEvent::Ipc(raw)) => {
                app.handle_ipc(&raw, &webview, &window);
            }
            Event::UserEvent(UserEvent::Refresh) | Event::NewEvents(_) => {
                app.check_system_theme(&window, &webview);
                app.process_open_requests();
                app.process_connect_requests(&window);
                app.apply_open_actions(&window);
                if app.handle_tray(&window) {
                    *control_flow = ControlFlow::Exit;
                    return;
                }
                // Self-update finished and the new version is running.
                if *app
                    .exit_after_update
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                {
                    *control_flow = ControlFlow::Exit;
                    return;
                }
                app.push_state(&webview);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                // Closing hides to the tray instead of quitting (only
                // when a tray icon actually exists).
                if app.tray.is_some() {
                    window.set_visible(false);
                } else {
                    *control_flow = ControlFlow::Exit;
                }
            }
            _ => {}
        }
    });
}

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod config;
mod notifications;
mod platform;
mod sync;
mod theme;
mod tray;
mod updater;

use config::{
    default_drive_letter, default_sync_dir, delete_token, load_config, read_token, save_config,
    store_token, AccountConfig, DesktopConfig, NotificationPrefs, SyncMode, UpdateCheckInterval,
};
use eframe::egui::{self, Color32, Margin, RichText, Rounding, Stroke, Vec2};
use notifications::{AccountRegistry, DesktopNotificationItem};
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use sync::{SyncHealth, SyncStatus};
use tray::{build_app_rgba_icon, TrayAction, TrayController};
use updater::{UpdateCheckResult, UpdateProgress};

#[derive(PartialEq, Eq, Clone, Copy)]
enum Tab {
    Home,
    Accounts,
    Activity,
    Notifications,
    Settings,
}

/// First-run wizard steps (no account connected yet).
#[derive(PartialEq, Eq, Clone, Copy)]
enum WizardStep {
    Server,
    Login,
    DriveChoice,
    Done,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BannerAction {
    /// Mount failed with Windows error 67/53: offer WebClient help actions.
    WebClientHelp,
}

#[derive(Clone)]
struct Banner {
    color: Color32,
    title: String,
    body: Option<String>,
    action: Option<BannerAction>,
}

struct OpenWorkspaceDesktopApp {
    rt: tokio::runtime::Runtime,
    http: Client,
    cfg: DesktopConfig,
    tab: Tab,
    search_query: String,
    new_server_url: String,
    auth_busy: Arc<Mutex<bool>>,
    banner: Arc<Mutex<Option<Banner>>>,
    sync_statuses: Arc<Mutex<HashMap<String, SyncStatus>>>,
    sync_in_flight: Arc<Mutex<bool>>,
    registry: AccountRegistry,
    dnd_shared: Arc<Mutex<bool>>,
    update_interval_shared: Arc<Mutex<UpdateCheckInterval>>,
    notifications: Arc<Mutex<Vec<DesktopNotificationItem>>>,
    notifications_seen: usize,
    pending_account: Arc<Mutex<Option<AccountConfig>>>,
    update_info: Arc<Mutex<Option<UpdateCheckResult>>>,
    update_progress: Arc<Mutex<Option<UpdateProgress>>>,
    update_busy: Arc<Mutex<bool>>,
    exit_after_update: Arc<Mutex<bool>>,
    confirm_remove_id: Option<String>,
    tray: Option<TrayController>,
    allow_exit: bool,
    wizard_step: WizardStep,
    wizard_letter: String,
    wizard_mode: SyncMode,
    /// Cached drive-letter mounted state, probed off the UI thread.
    /// `Path::exists` on a network drive can block for seconds and was
    /// called every frame — the main cause of scroll jank.
    mounted_cache: Arc<Mutex<HashMap<char, bool>>>,
    last_tray_tooltip: String,
    /// Token presence per account id, refreshed on demand (keyring reads
    /// are not free and must not run per frame).
    token_present: HashMap<String, bool>,
    /// Status line of the last theme.css load (Settings -> Vzhled).
    theme_status: String,
}

impl OpenWorkspaceDesktopApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        // User theme (theme.css) before the first frame; creates the
        // sample file on first run. Invalid content falls back to the
        // built-in palette, see theme::load_user_theme.
        let theme_report = theme::load_user_theme(true);
        theme::apply_workspace_theme(&cc.egui_ctx);

        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        let http = Client::builder()
            .user_agent("open-workspace-desktop/0.1")
            .build()
            .expect("reqwest client");
        let cfg = load_config();
        let dnd_shared = Arc::new(Mutex::new(cfg.dnd));
        let update_interval_shared = Arc::new(Mutex::new(cfg.update_interval));
        let notifications = Arc::new(Mutex::new(Vec::new()));
        let sync_statuses = Arc::new(Mutex::new(HashMap::new()));
        let update_info = Arc::new(Mutex::new(None));
        let banner: Arc<Mutex<Option<Banner>>> = Arc::new(Mutex::new(None));
        let registry = notifications::registry_from_accounts(&cfg.accounts);

        // Background update scheduler.
        {
            let http_c = http.clone();
            let interval_c = Arc::clone(&update_interval_shared);
            let dnd_c = Arc::clone(&dnd_shared);
            let info_c = Arc::clone(&update_info);
            let ctx_c = cc.egui_ctx.clone();
            rt.spawn(async move {
                updater::run_update_scheduler(http_c, interval_c, dnd_c, info_c, ctx_c).await;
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
                cc.egui_ctx.clone(),
            );
            if acc.sync_mode == SyncMode::WebDavStream && !cfg.sync_paused {
                spawn_mount(
                    rt.handle(),
                    http.clone(),
                    acc.clone(),
                    false,
                    Arc::clone(&sync_statuses),
                    Arc::clone(&banner),
                    cc.egui_ctx.clone(),
                    false,
                );
            }
        }

        let tray = TrayController::try_new(cc.egui_ctx.clone());
        if let Some(tray) = &tray {
            tray.sync_state(cfg.sync_paused, cfg.dnd);
        }

        let app = Self {
            rt,
            http,
            cfg,
            tab: Tab::Home,
            search_query: String::new(),
            new_server_url: "https://workspace.emptypockets.eu".to_string(),
            auth_busy: Arc::new(Mutex::new(false)),
            banner,
            sync_statuses,
            sync_in_flight: Arc::new(Mutex::new(false)),
            registry,
            dnd_shared,
            update_interval_shared,
            notifications,
            notifications_seen: 0,
            pending_account: Arc::new(Mutex::new(None)),
            update_info,
            update_progress: Arc::new(Mutex::new(None)),
            update_busy: Arc::new(Mutex::new(false)),
            exit_after_update: Arc::new(Mutex::new(false)),
            confirm_remove_id: None,
            tray,
            allow_exit: false,
            wizard_step: WizardStep::Server,
            wizard_letter: default_drive_letter(),
            wizard_mode: SyncMode::WebDavStream,
            mounted_cache: Arc::new(Mutex::new(HashMap::new())),
            last_tray_tooltip: String::new(),
            token_present: HashMap::new(),
            theme_status: theme_report.summary(),
        };
        app.spawn_mounted_probe(cc.egui_ctx.clone());
        // Re-assert the autostart registration: the exe may have moved
        // (self-update, reinstall) since the toggle was last touched.
        app.apply_autostart();
        app
    }

    fn set_banner(&self, color: Color32, title: impl Into<String>, body: Option<String>) {
        if let Ok(mut b) = self.banner.lock() {
            *b = Some(Banner {
                color,
                title: title.into(),
                body,
                action: None,
            });
        }
    }

    fn save_cfg(&self) {
        if let Err(e) = save_config(&self.cfg) {
            self.set_banner(
                theme::palette().danger,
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
                theme::palette().danger,
                format!("Nepodařilo se {action}"),
                Some(error.to_string()),
            );
        }
    }

    fn open_local_folder(banner: &Arc<Mutex<Option<Banner>>>, path: &str) {
        if let Err(error) = std::fs::create_dir_all(path) {
            set_banner_shared(
                banner,
                theme::palette().danger,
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

    fn is_mounted(&self, letter: char) -> bool {
        self.mounted_cache
            .lock()
            .ok()
            .and_then(|m| m.get(&letter).copied())
            .unwrap_or(false)
    }

    /// Background probe of mapped drive letters; the UI only reads the
    /// cache, so scrolling never waits on the network redirector.
    fn spawn_mounted_probe(&self, ctx: egui::Context) {
        let cache = Arc::clone(&self.mounted_cache);
        let letters: Vec<char> = self
            .cfg
            .accounts
            .iter()
            .filter(|a| a.sync_mode == SyncMode::WebDavStream)
            .map(|a| a.drive_letter_char())
            .collect();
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
                    ctx.request_repaint();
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

    fn open_primary_drive_folder(&self, ctx: &egui::Context) {
        let Some(acc) = self.primary_account() else {
            self.set_banner(
                theme::palette().warning,
                "Nejdřív připojte účet",
                Some("Bez účtu není co otevřít. Připojení najdete v Nastavení.".to_string()),
            );
            return;
        };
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
                        theme::palette().primary,
                        format!("Připojuji disk {letter}:…"),
                        Some("Může to chvíli trvat.".to_string()),
                    );
                    spawn_mount(
                        self.rt.handle(),
                        self.http.clone(),
                        acc,
                        true,
                        Arc::clone(&self.sync_statuses),
                        Arc::clone(&self.banner),
                        ctx.clone(),
                        true,
                    );
                }
            }
            SyncMode::Mirror => {
                let _ = std::fs::create_dir_all(&acc.local_dir);
                if open::that(&acc.local_dir).is_err() {
                    self.set_banner(
                        theme::palette().danger,
                        "Složku se nepodařilo otevřít",
                        Some(acc.local_dir.clone()),
                    );
                }
            }
        }
    }

    fn mount_account(&self, acc: AccountConfig, ctx: &egui::Context, open_explorer: bool) {
        let letter = acc.drive_letter_char();
        self.set_banner(
            theme::palette().primary,
            format!("Připojuji disk {letter}:…"),
            None,
        );
        spawn_mount(
            self.rt.handle(),
            self.http.clone(),
            acc,
            open_explorer,
            Arc::clone(&self.sync_statuses),
            Arc::clone(&self.banner),
            ctx.clone(),
            true,
        );
    }

    fn unmount_account(&self, acc: AccountConfig, ctx: &egui::Context) {
        let letter = acc.drive_letter_char();
        let statuses = Arc::clone(&self.sync_statuses);
        let banner = Arc::clone(&self.banner);
        let ctx_c = ctx.clone();
        self.rt.spawn(async move {
            let acc_c = acc.clone();
            let res = tokio::task::spawn_blocking(move || sync::unmount_webdav_drive(&acc_c)).await;
            match res {
                Ok(Ok(msg)) => {
                    set_banner_shared(&banner, theme::palette().warning, msg, None);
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
                Ok(Err(err)) => set_banner_shared(
                    &banner,
                    theme::palette().danger,
                    "Odpojení se nezdařilo",
                    Some(err),
                ),
                Err(_) => set_banner_shared(
                    &banner,
                    theme::palette().danger,
                    "Odpojení se nezdařilo",
                    Some("Neočekávaná chyba.".to_string()),
                ),
            }
            ctx_c.request_repaint();
        });
    }

    fn trigger_sync_all(&self, ctx: &egui::Context) {
        if self.cfg.sync_paused {
            self.set_banner(
                theme::palette().warning,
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
                theme::palette().warning,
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
        let ctx_c = ctx.clone();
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
                ctx_c.request_repaint();
            }
            if let Ok(mut f) = in_flight.lock() {
                *f = false;
            }
            ctx_c.request_repaint();
        });
    }

    fn start_browser_login(&self, ctx: &egui::Context) {
        let server = self.new_server_url.trim().trim_end_matches('/').to_string();
        {
            let mut busy = self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
            if *busy {
                return;
            }
            *busy = true;
        }
        self.set_banner(
            theme::palette().primary,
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
        let ctx_c = ctx.clone();
        let rt_handle = self.rt.handle().clone();

        self.rt.spawn(async move {
            match auth::run_browser_login(&server).await {
                Ok(res) => {
                    let id = format!("acc_{}", res.email.replace('@', "_"));
                    if let Err(e) = store_token(&id, &res.token) {
                        set_banner_shared(
                            &banner,
                            theme::palette().danger,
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
                            ctx_c.clone(),
                        );
                        if let Ok(mut p) = pending.lock() {
                            *p = Some(account);
                        }
                        set_banner_shared(
                            &banner,
                            theme::palette().success,
                            format!("Účet {} je připojený", res.email),
                            None,
                        );
                    }
                }
                Err(err) => {
                    set_banner_shared(
                        &banner,
                        theme::palette().danger,
                        "Přihlášení se nezdařilo",
                        Some(err),
                    );
                }
            }
            if let Ok(mut b) = busy.lock() {
                *b = false;
            }
            ctx_c.request_repaint();
        });
    }

    fn start_self_update(&self, ctx: &egui::Context) {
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
        let ctx_c = ctx.clone();
        self.rt.spawn(async move {
            match updater::download_and_install_update(
                &http,
                &info,
                Arc::clone(&progress),
                ctx_c.clone(),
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
                    set_banner_shared(
                        &banner,
                        theme::palette().danger,
                        "Aktualizace se nezdařila",
                        Some(err),
                    );
                    if let Ok(mut b) = busy.lock() {
                        *b = false;
                    }
                }
            }
            ctx_c.request_repaint();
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

    fn handle_tray_events(&mut self, ctx: &egui::Context) {
        let actions = match &self.tray {
            Some(t) => t.take_actions(),
            None => Vec::new(),
        };
        for action in actions {
            match action {
                TrayAction::ShowWindow => {
                    // The window was already shown via Win32 by the tray
                    // handler (frames don't run while hidden); re-assert
                    // through egui so its internal state matches, and make
                    // sure a minimised window is restored, not just focused.
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                TrayAction::SyncNow => {
                    self.trigger_sync_all(ctx);
                }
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
                TrayAction::Quit => {
                    self.allow_exit = true;
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                }
            }
        }
    }

    /// Overall state for the header/sidebar/tray tooltip.
    fn overall_state(&self) -> (Color32, &'static str) {
        if self.cfg.accounts.is_empty() {
            return (theme::palette().warning, "Nepřipojeno");
        }
        if self.cfg.sync_paused {
            return (theme::palette().warning, "Pozastaveno");
        }
        if *self
            .sync_in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
        {
            return (theme::palette().primary, "Synchronizuji…");
        }
        let statuses = self.sync_statuses.lock().ok();
        let mut any_ok = false;
        if let Some(map) = statuses.as_ref() {
            for acc in self.cfg.accounts.iter().filter(|a| a.enabled) {
                match map.get(&acc.id).map(|s| s.health) {
                    Some(SyncHealth::Error) => {
                        return (theme::palette().danger, "Vyžaduje pozornost")
                    }
                    Some(SyncHealth::Working) => {
                        return (theme::palette().primary, "Synchronizuji…")
                    }
                    Some(SyncHealth::Ok) => any_ok = true,
                    _ => {}
                }
            }
        }
        if any_ok {
            (theme::palette().success, "Vše je aktuální")
        } else {
            (theme::palette().text_muted, "Připojeno")
        }
    }
}

fn set_banner_shared(
    banner: &Arc<Mutex<Option<Banner>>>,
    color: Color32,
    title: impl Into<String>,
    body: Option<String>,
) {
    if let Ok(mut b) = banner.lock() {
        *b = Some(Banner {
            color,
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
    ctx: egui::Context,
) {
    let registry = Arc::clone(registry);
    let dnd = Arc::clone(dnd);
    let history = Arc::clone(history);
    rt.spawn(async move {
        notifications::run_realtime_listener(account, registry, dnd, history, ctx).await;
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
    ctx: egui::Context,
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
                    set_banner_shared(&banner, theme::palette().success, msg.clone(), None);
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
                            color: theme::palette().danger,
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
        ctx.request_repaint();
    });
}

impl eframe::App for OpenWorkspaceDesktopApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.handle_tray_events(ctx);

        // Self-update finished and the new version is already running.
        if *self
            .exit_after_update
            .lock()
            .unwrap_or_else(|e| e.into_inner())
        {
            self.allow_exit = true;
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }

        // Closing the window hides it to the tray instead of quitting
        // (only when a tray icon actually exists).
        if ctx.input(|i| i.viewport().close_requested()) && !self.allow_exit && self.tray.is_some()
        {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
            return;
        }

        // Absorb a newly connected account from the browser login.
        let pending = self.pending_account.lock().ok().and_then(|mut p| p.take());
        if let Some(acc) = pending {
            let first_account = self.cfg.accounts.is_empty();
            self.cfg.accounts.retain(|a| a.id != acc.id);
            self.cfg.accounts.push(acc);
            self.save_cfg();
            self.refresh_token_presence();
            if first_account {
                // First run: let the user choose drive letter / offline
                // folder before mounting anything.
                self.wizard_step = WizardStep::DriveChoice;
                self.tab = Tab::Home;
            } else {
                self.tab = Tab::Accounts;
                let acc = self.cfg.accounts.last().cloned();
                if let Some(acc) = acc {
                    if acc.sync_mode == SyncMode::WebDavStream {
                        self.mount_account(acc, ctx, false);
                    } else {
                        self.trigger_sync_all(ctx);
                    }
                }
            }
        }

        let notification_count = self.notifications.lock().map(|v| v.len()).unwrap_or(0);
        if self.tab == Tab::Notifications {
            self.notifications_seen = notification_count;
        }
        let unread = notification_count.saturating_sub(self.notifications_seen);
        let primary_account = self.primary_account();
        let (state_color, state_label) = self.overall_state();
        let tooltip = format!(
            "Open Workspace — {state_label}\nKliknutím otevřete aplikaci, pravým tlačítkem zobrazíte nabídku."
        );
        if tooltip != self.last_tray_tooltip {
            if let Some(tray) = &self.tray {
                tray.set_tooltip(&tooltip);
            }
            self.last_tray_tooltip = tooltip;
        }

        // ---- Top bar -----------------------------------------------------
        egui::TopBottomPanel::top("top_bar")
            .exact_height(if ctx.screen_rect().width() < 900.0 {
                106.0
            } else {
                78.0
            })
            .frame(
                egui::Frame::none()
                    .fill(theme::palette().bg_shell)
                    .inner_margin(Margin::symmetric(20.0, 12.0)),
            )
            .show(ctx, |ui| {
                ui.horizontal_wrapped(|ui| {
                    theme::logo(ui, 36.0);
                    ui.add_space(4.0);
                    ui.vertical(|ui| {
                        ui.label(
                            RichText::new("Open Workspace")
                                .size(17.0)
                                .strong()
                                .color(theme::palette().text_primary),
                        );
                        ui.horizontal(|ui| {
                            theme::state_dot(ui, state_color);
                            ui.label(
                                RichText::new(state_label)
                                    .size(11.5)
                                    .color(theme::palette().text_muted),
                            );
                        });
                    });
                    ui.add_space(if ctx.screen_rect().width() < 900.0 {
                        12.0
                    } else {
                        28.0
                    });

                    // Search opens Drive on the web; disabled without an
                    // account instead of being a dead control.
                    let search_enabled = primary_account.is_some();
                    egui::Frame::none()
                        .fill(theme::palette().bg_card)
                        .rounding(Rounding::same(theme::palette().radius_canvas))
                        .inner_margin(Margin::symmetric(14.0, 6.0))
                        .show(ui, |ui| {
                            ui.add_enabled_ui(search_enabled, |ui| {
                                let edit = ui.add(
                                    egui::TextEdit::singleline(&mut self.search_query)
                                        .desired_width(if ctx.screen_rect().width() < 900.0 {
                                            150.0
                                        } else {
                                            280.0
                                        })
                                        .frame(false)
                                        .hint_text(if search_enabled {
                                            "Hledat na Disku…"
                                        } else {
                                            "Hledání je dostupné po připojení účtu"
                                        }),
                                );
                                let submitted = edit.lost_focus()
                                    && ui.input(|i| i.key_pressed(egui::Key::Enter));
                                if submitted {
                                    if let Some(acc) = &primary_account {
                                        let q = self.search_query.trim();
                                        let url = if q.is_empty() {
                                            format!("{}/drive", acc.server_base())
                                        } else {
                                            format!(
                                                "{}/drive?q={}",
                                                acc.server_base(),
                                                urlencoding::encode(q)
                                            )
                                        };
                                        Self::open_external(
                                            &self.banner,
                                            &url,
                                            "otevřít Disk v prohlížeči",
                                        );
                                    }
                                }
                            });
                        });

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let initials = primary_account
                            .as_ref()
                            .map(|a| {
                                a.name
                                    .split_whitespace()
                                    .take(2)
                                    .filter_map(|w| w.chars().next())
                                    .collect::<String>()
                                    .to_uppercase()
                            })
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| "?".to_string());
                        let avatar = egui::Button::new(
                            RichText::new(initials)
                                .color(Color32::WHITE)
                                .strong()
                                .size(12.5),
                        )
                        .fill(theme::palette().primary_solid)
                        .stroke(Stroke::NONE)
                        .rounding(Rounding::same(theme::palette().radius_card))
                        .min_size(Vec2::splat(36.0));
                        let hover = primary_account
                            .as_ref()
                            .map(|a| format!("{} ({})\nNastavení a účty", a.name, a.email))
                            .unwrap_or_else(|| "Nastavení a účty".to_string());
                        if ui.add(avatar).on_hover_text(hover).clicked() {
                            self.refresh_token_presence();
                            self.tab = Tab::Accounts;
                        }

                        let settings_active = self.tab == Tab::Settings;
                        let settings_btn = egui::Button::new(
                            RichText::new("⚙  Nastavení")
                                .color(if settings_active {
                                    theme::palette().nav_active_fg
                                } else {
                                    theme::palette().text_primary
                                })
                                .size(13.0),
                        )
                        .fill(if settings_active {
                            theme::palette().nav_active_bg
                        } else {
                            theme::palette().bg_card
                        })
                        .stroke(Stroke::NONE)
                        .rounding(Rounding::same(theme::palette().radius_card));
                        if ui.add(settings_btn).clicked() {
                            self.tab = Tab::Settings;
                        }

                        let pause_label = if self.cfg.sync_paused {
                            "▶  Obnovit"
                        } else {
                            "⏸  Pozastavit"
                        };
                        let pause_btn = egui::Button::new(
                            RichText::new(pause_label)
                                .color(if self.cfg.sync_paused {
                                    theme::palette().warning
                                } else {
                                    theme::palette().text_primary
                                })
                                .size(13.0),
                        )
                        .fill(theme::palette().bg_card)
                        .stroke(Stroke::NONE)
                        .rounding(Rounding::same(theme::palette().radius_card));
                        if ui
                            .add(pause_btn)
                            .on_hover_text(if self.cfg.sync_paused {
                                "Obnovit synchronizaci a připojování disků"
                            } else {
                                "Dočasně pozastavit synchronizaci"
                            })
                            .clicked()
                        {
                            self.cfg.sync_paused = !self.cfg.sync_paused;
                            self.save_cfg();
                            if !self.cfg.sync_paused {
                                self.trigger_sync_all(ctx);
                            }
                        }
                    });
                });
            });

        // ---- Left navigation ---------------------------------------------
        egui::SidePanel::left("left_nav")
            .resizable(false)
            .exact_width(232.0)
            .frame(
                egui::Frame::none()
                    .fill(theme::palette().bg_shell)
                    .inner_margin(Margin::symmetric(14.0, 10.0)),
            )
            .show(ctx, |ui| {
                let open_label = match primary_account.as_ref().map(|a| a.sync_mode) {
                    Some(SyncMode::WebDavStream) => {
                        let letter = primary_account
                            .as_ref()
                            .map(|a| a.drive_letter_char())
                            .unwrap_or('W');
                        format!("📁  Otevřít disk {letter}:")
                    }
                    Some(SyncMode::Mirror) => "📁  Otevřít složku Disku".to_string(),
                    None => "📁  Otevřít Disk".to_string(),
                };
                let open_btn = egui::Button::new(
                    RichText::new(open_label)
                        .color(theme::palette().text_primary)
                        .size(14.0)
                        .strong(),
                )
                .fill(theme::palette().bg_elevated)
                .stroke(Stroke::new(1.0_f32, theme::palette().border))
                .rounding(Rounding::same(theme::palette().radius_card))
                .min_size(Vec2::new(ui.available_width(), 48.0));
                if ui.add(open_btn).clicked() {
                    self.open_primary_drive_folder(ctx);
                }

                ui.add_space(18.0);
                for (tab_id, icon, label) in [
                    (Tab::Home, "🏠", "Přehled"),
                    (Tab::Accounts, "👤", "Účty"),
                    (Tab::Activity, "🔄", "Aktivita synchronizace"),
                    (Tab::Notifications, "🔔", "Oznámení"),
                    (Tab::Settings, "⚙", "Nastavení"),
                ] {
                    let active = self.tab == tab_id;
                    let text = if tab_id == Tab::Notifications && unread > 0 {
                        format!("{icon}  {label}  ({unread})")
                    } else {
                        format!("{icon}  {label}")
                    };
                    let btn = egui::Button::new(
                        RichText::new(text)
                            .color(if active {
                                theme::palette().nav_active_fg
                            } else {
                                theme::palette().text_primary
                            })
                            .size(13.5),
                    )
                    .fill(if active {
                        theme::palette().nav_active_bg
                    } else {
                        Color32::TRANSPARENT
                    })
                    .stroke(Stroke::NONE)
                    .rounding(Rounding::same(theme::palette().radius_card))
                    .min_size(Vec2::new(ui.available_width(), 40.0));
                    if ui.add(btn).clicked() {
                        if tab_id == Tab::Accounts {
                            self.refresh_token_presence();
                        }
                        self.tab = tab_id;
                    }
                }

                // Account summary pinned to the bottom of the sidebar.
                ui.with_layout(egui::Layout::bottom_up(egui::Align::LEFT), |ui| {
                    if let Some(acc) = &primary_account {
                        ui.label(
                            RichText::new(&acc.server_url)
                                .size(11.0)
                                .color(theme::palette().text_faint),
                        );
                        ui.label(
                            RichText::new(&acc.email)
                                .size(12.0)
                                .color(theme::palette().text_muted),
                        );
                        ui.horizontal(|ui| {
                            theme::state_dot(ui, state_color);
                            ui.label(
                                RichText::new(&acc.name)
                                    .size(13.0)
                                    .strong()
                                    .color(theme::palette().text_primary),
                            );
                        });
                        ui.separator();
                    }
                    ui.label(
                        RichText::new(format!("Verze {}", env!("CARGO_PKG_VERSION")))
                            .size(11.0)
                            .color(theme::palette().text_faint),
                    );
                });
            });

        // ---- Central panel -----------------------------------------------
        egui::CentralPanel::default()
            .frame(
                egui::Frame::none()
                    .fill(theme::palette().bg_shell)
                    .inner_margin(Margin {
                        left: 4.0,
                        right: 20.0,
                        top: 8.0,
                        bottom: 20.0,
                    }),
            )
            .show(ctx, |ui| {
                self.render_banner(ui);
                self.render_update_banner(ui, ctx);
                egui::ScrollArea::vertical()
                    .auto_shrink([false, false])
                    .show(ui, |ui| match self.tab {
                        Tab::Home => self.render_home(ui, ctx),
                        Tab::Accounts => self.render_accounts(ui, ctx),
                        Tab::Activity => self.render_activity(ui, ctx),
                        Tab::Notifications => self.render_notifications(ui),
                        Tab::Settings => self.render_settings(ui, ctx),
                    });
            });
    }
}

impl OpenWorkspaceDesktopApp {
    fn render_banner(&mut self, ui: &mut egui::Ui) {
        let snapshot = self.banner.lock().ok().and_then(|b| b.clone());
        let Some(banner) = snapshot else { return };
        egui::Frame::none()
            .fill(Color32::from_rgba_unmultiplied(
                banner.color.r(),
                banner.color.g(),
                banner.color.b(),
                26,
            ))
            .stroke(Stroke::new(
                1.0_f32,
                Color32::from_rgba_unmultiplied(
                    banner.color.r(),
                    banner.color.g(),
                    banner.color.b(),
                    130,
                ),
            ))
            .rounding(Rounding::same(theme::palette().radius_card))
            .inner_margin(Margin::symmetric(16.0, 12.0))
            .show(ui, |ui| {
                // Reserve a fixed column for the buttons so long body text
                // wraps inside its own column instead of running underneath
                // "Zavřít" (the overlap in the reported screenshot).
                let buttons_width = if banner.action.is_some() { 190.0 } else { 84.0 };
                let text_width = (ui.available_width() - buttons_width - 28.0).max(180.0);
                ui.horizontal_top(|ui| {
                    theme::state_dot(ui, banner.color);
                    ui.allocate_ui_with_layout(
                        Vec2::new(text_width, 0.0),
                        egui::Layout::top_down(egui::Align::LEFT),
                        |ui| {
                            ui.label(
                                RichText::new(&banner.title)
                                    .strong()
                                    .size(13.5)
                                    .color(theme::palette().text_primary),
                            );
                            if let Some(body) = &banner.body {
                                ui.label(
                                    RichText::new(body).size(12.5).color(theme::palette().text_muted),
                                );
                            }
                        },
                    );
                    ui.allocate_ui_with_layout(
                        Vec2::new(buttons_width, 0.0),
                        egui::Layout::top_down(egui::Align::RIGHT),
                        |ui| {
                            if theme::text_button(ui, "Zavřít").clicked() {
                                if let Ok(mut b) = self.banner.lock() {
                                    *b = None;
                                }
                            }
                            if banner.action == Some(BannerAction::WebClientHelp) {
                                if theme::text_button(ui, "Otevřít services.msc").clicked() {
                                    open_services_msc();
                                }
                                if theme::text_button(ui, "Kopírovat příkazy")
                                    .on_hover_text(
                                        "Zkopíruje příkazy pro spuštění služby WebClient;                                          spusťte je v PowerShellu jako správce.",
                                    )
                                    .clicked()
                                {
                                    ui.ctx().copy_text(
                                        "sc.exe config WebClient start= auto\r\nnet start WebClient"
                                            .to_string(),
                                    );
                                }
                            }
                        },
                    );
                });
            });
        ui.add_space(12.0);
    }

    fn render_update_banner(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let progress = self.update_progress.lock().ok().and_then(|p| p.clone());
        let info = self.update_info.lock().ok().and_then(|i| i.clone());
        let busy = *self.update_busy.lock().unwrap_or_else(|e| e.into_inner());

        let show_progress = busy || matches!(progress, Some(UpdateProgress::Failed(_)));
        if !show_progress && !info.as_ref().map(|i| i.has_update).unwrap_or(false) {
            return;
        }

        egui::Frame::none()
            .fill(Color32::from_rgba_unmultiplied(
                theme::palette().success_solid.r(),
                theme::palette().success_solid.g(),
                theme::palette().success_solid.b(),
                26,
            ))
            .stroke(Stroke::new(1.0_f32, theme::palette().success_solid))
            .rounding(Rounding::same(theme::palette().radius_card))
            .inner_margin(Margin::symmetric(16.0, 12.0))
            .show(ui, |ui| {
                if busy {
                    let label = progress
                        .as_ref()
                        .map(|p| p.label())
                        .unwrap_or_else(|| "Aktualizuji…".to_string());
                    ui.label(RichText::new(label).strong().color(theme::palette().text_primary));
                    ui.add_space(6.0);
                    let fraction = progress.as_ref().and_then(|p| p.fraction());
                    match fraction {
                        Some(f) => {
                            ui.add(egui::ProgressBar::new(f).desired_width(ui.available_width()));
                        }
                        None => {
                            ui.add(egui::Spinner::new());
                        }
                    }
                    ui.label(
                        RichText::new("Aplikace se po dokončení sama restartuje. Vaše účty a nastavení zůstanou zachované.")
                            .size(12.0)
                            .color(theme::palette().text_muted),
                    );
                } else if let Some(info) = &info {
                    ui.horizontal(|ui| {
                        ui.vertical(|ui| {
                            ui.label(
                                RichText::new(format!(
                                    "Je dostupná nová verze {} (máte {})",
                                    info.latest, info.current
                                ))
                                .strong()
                                .color(theme::palette().text_primary),
                            );
                            ui.label(
                                RichText::new(
                                    "Aktualizace proběhne přímo v aplikaci, bez instalátoru, a aplikace se sama restartuje.",
                                )
                                .size(12.0)
                                .color(theme::palette().text_muted),
                            );
                        });
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if theme::text_button(ui, "Co je nového").clicked() {
                                Self::open_external(&self.banner, &info.download_url, "otevřít stránku vydání");
                            }
                            if theme::accent_button(ui, "Aktualizovat a restartovat", theme::palette().success_solid)
                                .clicked()
                            {
                                self.start_self_update(ctx);
                            }
                        });
                    });
                }
            });
        ui.add_space(12.0);
    }
}

impl OpenWorkspaceDesktopApp {
    fn account_status(&self, acc: &AccountConfig) -> SyncStatus {
        self.sync_statuses
            .lock()
            .ok()
            .and_then(|m| m.get(&acc.id).cloned())
            .unwrap_or_default()
    }

    fn health_pill(&self, ui: &mut egui::Ui, acc: &AccountConfig, status: &SyncStatus) {
        if !acc.enabled {
            theme::status_pill(ui, "Pozastavený účet", theme::palette().text_muted);
        } else if self.cfg.sync_paused {
            theme::status_pill(ui, "Synchronizace pozastavena", theme::palette().warning);
        } else {
            match status.health {
                SyncHealth::Ok => {
                    theme::status_pill(ui, "Vše je aktuální", theme::palette().success)
                }
                SyncHealth::Working => {
                    theme::status_pill(ui, "Synchronizuji…", theme::palette().primary)
                }
                SyncHealth::Error => {
                    theme::status_pill(ui, "Vyžaduje pozornost", theme::palette().danger)
                }
                SyncHealth::Paused => {
                    theme::status_pill(ui, "Pozastaveno", theme::palette().warning)
                }
                SyncHealth::Unknown => {
                    theme::status_pill(ui, "Připojeno", theme::palette().text_muted)
                }
            }
        }
    }

    fn render_home(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        // First-run wizard: server -> browser sign-in -> drive choice.
        if self.cfg.accounts.is_empty() || self.wizard_step == WizardStep::DriveChoice {
            self.render_wizard(ui, ctx);
            return;
        }

        let accounts = self.cfg.accounts.clone();
        let narrow = ui.available_width() < 860.0;

        // Account cards: one per account, state visible at a glance.
        for acc in &accounts {
            let status = self.account_status(acc);
            theme::card().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.vertical(|ui| {
                        ui.label(
                            RichText::new(if acc.name.is_empty() {
                                &acc.email
                            } else {
                                &acc.name
                            })
                            .size(17.0)
                            .strong()
                            .color(theme::palette().text_primary),
                        );
                        ui.label(
                            RichText::new(format!("{} · {}", acc.email, acc.server_url))
                                .size(12.0)
                                .color(theme::palette().text_muted),
                        );
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        self.health_pill(ui, acc, &status);
                    });
                });
                ui.add_space(8.0);
                ui.label(
                    RichText::new(&status.detail)
                        .size(13.5)
                        .color(theme::palette().text_primary),
                );
                ui.label(
                    RichText::new(match acc.sync_mode {
                        SyncMode::WebDavStream => format!(
                            "Síťový disk {}: · naposledy ověřeno {}",
                            acc.drive_letter_char(),
                            status.last_sync
                        ),
                        SyncMode::Mirror => format!(
                            "Offline složka {} · naposledy synchronizováno {}",
                            acc.local_dir, status.last_sync
                        ),
                    })
                    .size(12.0)
                    .color(theme::palette().text_muted),
                );
                ui.add_space(12.0);
                ui.horizontal_wrapped(|ui| {
                    match acc.sync_mode {
                        SyncMode::WebDavStream => {
                            let letter = acc.drive_letter_char();
                            let mounted = self.is_mounted(letter);
                            if mounted {
                                if theme::primary_button(ui, &format!("Otevřít disk {letter}:"))
                                    .clicked()
                                {
                                    Self::open_external(
                                        &self.banner,
                                        &format!("{letter}:\\"),
                                        "otevřít disk v Průzkumníku",
                                    );
                                }
                                if theme::outline_button(ui, "Odpojit disk").clicked() {
                                    self.unmount_account(acc.clone(), ctx);
                                }
                            } else if theme::primary_button(ui, &format!("Připojit disk {letter}:"))
                                .clicked()
                            {
                                self.mount_account(acc.clone(), ctx, true);
                            }
                        }
                        SyncMode::Mirror => {
                            if theme::primary_button(ui, "Synchronizovat nyní").clicked() {
                                self.trigger_sync_all(ctx);
                            }
                            if theme::outline_button(ui, "Otevřít složku").clicked() {
                                let _ = std::fs::create_dir_all(&acc.local_dir);
                                Self::open_local_folder(&self.banner, &acc.local_dir);
                            }
                        }
                    }
                    if theme::outline_button(ui, "Otevřít Disk na webu").clicked() {
                        Self::open_external(
                            &self.banner,
                            &format!("{}/drive", acc.server_base()),
                            "otevřít Disk v prohlížeči",
                        );
                    }
                    if theme::text_button(ui, "Aktivita").clicked() {
                        self.tab = Tab::Activity;
                    }
                });
            });
            ui.add_space(14.0);
        }

        // Apps + notifications summary, side by side when there is room.
        let primary = self.primary_account();
        let notif_count = self.notifications.lock().map(|v| v.len()).unwrap_or(0);
        let banner = self.banner.clone();
        let render_apps = |ui: &mut egui::Ui, app: &mut Self| {
            theme::card().show(ui, |ui| {
                theme::section_title(
                    ui,
                    "Aplikace Workspace",
                    Some("Otevřou se v prohlížeči, přihlášené vaším účtem."),
                );
                ui.add_space(12.0);
                if let Some(acc) = &primary {
                    let base = acc.server_base().to_string();
                    let apps: [(&str, &str, Color32); 8] = [
                        ("✉  Pošta", "/inbox", theme::palette().danger),
                        ("📄  Dokumenty", "/docs", theme::palette().primary_solid),
                        ("📊  Tabulky", "/sheets", theme::palette().success_solid),
                        ("📽  Prezentace", "/slides", theme::palette().warning),
                        ("🗒  Poznámky", "/keep", theme::palette().warning),
                        ("💬  Chat", "/chat", theme::palette().cyan),
                        ("🎥  Meet", "/meet", theme::palette().success_solid),
                        ("📝  Formuláře", "/forms", theme::palette().violet),
                    ];
                    // Two-column grid of app tiles.
                    for pair in apps.chunks(2) {
                        ui.columns(2, |cols| {
                            for (i, (label, path, color)) in pair.iter().enumerate() {
                                let btn = egui::Button::new(
                                    RichText::new(*label)
                                        .color(Color32::WHITE)
                                        .strong()
                                        .size(13.0),
                                )
                                .fill(*color)
                                .stroke(Stroke::NONE)
                                .rounding(Rounding::same(theme::palette().radius_card * 0.7))
                                .min_size(Vec2::new(cols[i].available_width(), 42.0));
                                if cols[i].add(btn).clicked() {
                                    Self::open_external(
                                        &banner,
                                        &format!("{base}{path}"),
                                        "otevřít aplikaci v prohlížeči",
                                    );
                                }
                            }
                        });
                        ui.add_space(8.0);
                    }
                }
            });
            let _ = app;
        };
        let render_notif_summary = |ui: &mut egui::Ui, app: &mut Self| {
            theme::card().show(ui, |ui| {
                if notif_count == 0 {
                    theme::section_title(ui, "Oznámení", None);
                    theme::empty_state(
                        ui,
                        "🔔",
                        "Vše je vyřízené",
                        "Nová oznámení z Pošty, Chatu, Kalendáře a Disku se objeví tady.",
                    );
                } else {
                    theme::section_title(
                        ui,
                        &format!("Oznámení ({notif_count})"),
                        Some("Nejnovější oznámení ze všech účtů."),
                    );
                    ui.add_space(10.0);
                    if let Ok(list) = app.notifications.lock() {
                        for item in list.iter().take(4) {
                            ui.horizontal(|ui| {
                                theme::status_pill(
                                    ui,
                                    category_label(&item.category),
                                    category_color(&item.category),
                                );
                                ui.label(
                                    RichText::new(&item.title)
                                        .size(13.0)
                                        .color(theme::palette().text_primary),
                                );
                            });
                            ui.add_space(4.0);
                        }
                    }
                    ui.add_space(6.0);
                    if theme::outline_button(ui, "Zobrazit všechna oznámení").clicked() {
                        app.tab = Tab::Notifications;
                    }
                }
            });
        };

        if narrow {
            render_apps(ui, self);
            ui.add_space(14.0);
            render_notif_summary(ui, self);
        } else {
            ui.columns(2, |cols| {
                render_apps(&mut cols[0], self);
                render_notif_summary(&mut cols[1], self);
            });
        }
    }

    /// First-run wizard shown until the first account is fully set up.
    fn render_wizard(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let step_no = match self.wizard_step {
            WizardStep::Server => 1,
            WizardStep::Login => 2,
            WizardStep::DriveChoice => 3,
            WizardStep::Done => 3,
        };
        theme::surface_card().show(ui, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(16.0);
                theme::logo(ui, 64.0);
                ui.add_space(12.0);
                ui.label(
                    RichText::new("Vítejte v Open Workspace")
                        .size(24.0)
                        .strong()
                        .color(theme::palette().text_primary),
                );
                ui.add_space(4.0);
                ui.label(
                    RichText::new(format!("Krok {step_no} ze 3"))
                        .size(12.5)
                        .color(theme::palette().text_muted),
                );
                // Progress dots.
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    ui.add_space((ui.available_width() - 54.0) / 2.0);
                    for i in 1..=3 {
                        let color = if i <= step_no {
                            theme::palette().primary_solid
                        } else {
                            theme::palette().border
                        };
                        let (rect, _) =
                            ui.allocate_exact_size(Vec2::splat(10.0), egui::Sense::hover());
                        ui.painter().circle_filled(rect.center(), 5.0, color);
                    }
                });
            });
            ui.add_space(18.0);

            match self.wizard_step {
                WizardStep::Server | WizardStep::Login => {
                    ui.label(
                        RichText::new(
                            "Přihlaste se ke svému serveru Open Workspace. Disk se vám pak                              objeví jako síťový disk ve Windows a budete dostávat oznámení                              o nových e-mailech, zprávách a událostech.",
                        )
                        .size(13.5)
                        .color(theme::palette().text_muted),
                    );
                    ui.add_space(14.0);
                    ui.label(
                        RichText::new("Adresa serveru")
                            .size(13.0)
                            .strong()
                            .color(theme::palette().text_primary),
                    );
                    ui.add_space(4.0);
                    ui.add(
                        egui::TextEdit::singleline(&mut self.new_server_url)
                            .desired_width(ui.available_width())
                            .hint_text("https://workspace.example.eu"),
                    );
                    let url = self.new_server_url.trim();
                    let url_ok = url.starts_with("https://") || url.starts_with("http://");
                    if !url.is_empty() && !url_ok {
                        ui.add_space(6.0);
                        ui.label(
                            RichText::new("Adresa musí začínat https://")
                                .size(12.5)
                                .color(theme::palette().warning),
                        );
                    }
                    ui.add_space(16.0);
                    let is_busy = *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
                    ui.horizontal(|ui| {
                        ui.add_enabled_ui(url_ok && !is_busy, |ui| {
                            if theme::primary_button(
                                ui,
                                if is_busy {
                                    "Čekám na přihlášení v prohlížeči…"
                                } else {
                                    "Přihlásit se v prohlížeči"
                                },
                            )
                            .clicked()
                            {
                                self.wizard_step = WizardStep::Login;
                                self.start_browser_login(ctx);
                            }
                        });
                        if is_busy {
                            ui.add(egui::Spinner::new());
                        }
                    });
                    ui.add_space(8.0);
                    ui.label(
                        RichText::new(
                            "Otevře se prohlížeč, kde se přihlásíte jako obvykle (SSO, passkey                              nebo heslo). Heslo aplikace nikdy neuvidí; uloží si jen přístupový                              token do zabezpečeného úložiště Windows.",
                        )
                        .size(12.5)
                        .color(theme::palette().text_muted),
                    );
                }
                WizardStep::DriveChoice => {
                    let acc = self.cfg.accounts.first().cloned();
                    if let Some(acc) = &acc {
                        ui.label(
                            RichText::new(format!(
                                "Přihlášeno jako {} ({}).",
                                acc.name, acc.email
                            ))
                            .size(14.0)
                            .strong()
                            .color(theme::palette().text_primary),
                        );
                    }
                    ui.add_space(8.0);
                    ui.label(
                        RichText::new("Jak má být Disk dostupný v tomto počítači?")
                            .size(13.5)
                            .color(theme::palette().text_muted),
                    );
                    ui.add_space(10.0);
                    ui.radio_value(
                        &mut self.wizard_mode,
                        SyncMode::WebDavStream,
                        "Síťový disk (doporučeno) — soubory se stahují až při otevření",
                    );
                    if self.wizard_mode == SyncMode::WebDavStream {
                        ui.horizontal(|ui| {
                            ui.add_space(24.0);
                            ui.label(RichText::new("Písmeno disku").color(theme::palette().text_muted));
                            ui.add(
                                egui::TextEdit::singleline(&mut self.wizard_letter)
                                    .desired_width(36.0)
                                    .char_limit(1),
                            );
                        });
                    }
                    ui.radio_value(
                        &mut self.wizard_mode,
                        SyncMode::Mirror,
                        "Offline složka — soubory se stáhnou do počítače",
                    );
                    ui.add_space(16.0);
                    if theme::primary_button(ui, "Dokončit nastavení").clicked() {
                        if let Some(first) = self.cfg.accounts.first_mut() {
                            first.sync_mode = self.wizard_mode;
                            first.drive_letter = self
                                .wizard_letter
                                .trim()
                                .chars()
                                .next()
                                .filter(|c| c.is_ascii_alphabetic())
                                .map(|c| c.to_ascii_uppercase().to_string())
                                .unwrap_or_else(|| "W".to_string());
                        }
                        self.save_cfg();
                        self.wizard_step = WizardStep::Done;
                        self.spawn_mounted_probe(ctx.clone());
                        if let Some(acc) = self.cfg.accounts.first().cloned() {
                            if acc.sync_mode == SyncMode::WebDavStream {
                                self.mount_account(acc, ctx, true);
                            } else {
                                self.trigger_sync_all(ctx);
                            }
                        }
                    }
                }
                WizardStep::Done => {}
            }
            ui.add_space(8.0);
        });
    }

    /// Account manager: add / remove / switch primary / re-sign-in,
    /// token presence and per-account state at a glance.
    fn render_accounts(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.label(
            RichText::new("Účty")
                .size(22.0)
                .strong()
                .color(theme::palette().text_primary),
        );
        ui.add_space(4.0);
        ui.label(
            RichText::new(
                "Připojené účty, jejich přihlášení a stav Disku. Hlavní účet se používá                  pro hledání a tlačítko Otevřít disk.",
            )
            .size(13.0)
            .color(theme::palette().text_muted),
        );
        ui.add_space(16.0);

        let mut make_primary: Option<String> = None;
        let mut relogin: Option<AccountConfig> = None;
        let mut remove_id: Option<String> = None;
        let mut toggle_enabled: Option<String> = None;

        if self.cfg.accounts.is_empty() {
            theme::surface_card().show(ui, |ui| {
                theme::empty_state(
                    ui,
                    "👤",
                    "Zatím není připojený žádný účet",
                    "První účet připojíte průvodcem na Přehledu.",
                );
                ui.vertical_centered(|ui| {
                    if theme::primary_button(ui, "Spustit průvodce").clicked() {
                        self.wizard_step = WizardStep::Server;
                        self.tab = Tab::Home;
                    }
                });
            });
            ui.add_space(14.0);
        }

        for (index, acc) in self.cfg.accounts.clone().iter().enumerate() {
            let status = self.account_status(acc);
            let token_ok = self.token_present.get(&acc.id).copied().unwrap_or(false);
            theme::card().show(ui, |ui| {
                ui.horizontal(|ui| {
                    // Avatar with initials, like the web header.
                    let initials: String = acc
                        .name
                        .split_whitespace()
                        .take(2)
                        .filter_map(|w| w.chars().next())
                        .collect::<String>()
                        .to_uppercase();
                    let (rect, _) =
                        ui.allocate_exact_size(Vec2::splat(40.0), egui::Sense::hover());
                    ui.painter().circle_filled(rect.center(), 20.0, theme::palette().primary_solid);
                    ui.painter().text(
                        rect.center(),
                        egui::Align2::CENTER_CENTER,
                        if initials.is_empty() { "?" } else { &initials },
                        egui::FontId::proportional(14.0),
                        Color32::WHITE,
                    );
                    ui.vertical(|ui| {
                        ui.horizontal(|ui| {
                            ui.label(
                                RichText::new(if acc.name.is_empty() {
                                    &acc.email
                                } else {
                                    &acc.name
                                })
                                .size(16.0)
                                .strong()
                                .color(theme::palette().text_primary),
                            );
                            if index == 0 {
                                theme::status_pill(ui, "Hlavní účet", theme::palette().primary);
                            }
                            if !acc.enabled {
                                theme::status_pill(ui, "Pozastavený", theme::palette().text_muted);
                            }
                        });
                        ui.label(
                            RichText::new(format!("{} · {}", acc.email, acc.server_url))
                                .size(12.0)
                                .color(theme::palette().text_muted),
                        );
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        self.health_pill(ui, acc, &status);
                    });
                });
                ui.add_space(10.0);
                ui.horizontal_wrapped(|ui| {
                    if token_ok {
                        theme::status_pill(ui, "Přihlášení uloženo", theme::palette().success);
                    } else {
                        theme::status_pill(ui, "Chybí přihlášení — přihlaste se znovu", theme::palette().danger);
                    }
                    theme::status_pill(
                        ui,
                        &match acc.sync_mode {
                            SyncMode::WebDavStream => {
                                format!("Síťový disk {}:", acc.drive_letter_char())
                            }
                            SyncMode::Mirror => "Offline složka".to_string(),
                        },
                        theme::palette().text_muted,
                    );
                });
                ui.add_space(6.0);
                ui.label(
                    RichText::new(
                        "Platnost přihlášení řídí server; když token vyprší nebo ho správce                          zruší, aplikace to pozná při synchronizaci a nabídne nové přihlášení.",
                    )
                    .size(12.0)
                    .color(theme::palette().text_faint),
                );
                ui.add_space(10.0);
                ui.horizontal_wrapped(|ui| {
                    if index != 0 && theme::outline_button(ui, "Nastavit jako hlavní").clicked() {
                        make_primary = Some(acc.id.clone());
                    }
                    if theme::outline_button(ui, "Přihlásit se znovu").clicked() {
                        relogin = Some(acc.clone());
                    }
                    if theme::outline_button(
                        ui,
                        if acc.enabled {
                            "Pozastavit účet"
                        } else {
                            "Obnovit účet"
                        },
                    )
                    .clicked()
                    {
                        toggle_enabled = Some(acc.id.clone());
                    }
                    if self.confirm_remove_id.as_deref() == Some(acc.id.as_str()) {
                        if theme::accent_button(ui, "Opravdu odebrat", theme::palette().danger_solid).clicked()
                        {
                            remove_id = Some(acc.id.clone());
                            self.confirm_remove_id = None;
                        }
                        if theme::text_button(ui, "Zrušit").clicked() {
                            self.confirm_remove_id = None;
                        }
                    } else if theme::danger_button(ui, "Odebrat účet").clicked() {
                        self.confirm_remove_id = Some(acc.id.clone());
                    }
                });
                if self.confirm_remove_id.as_deref() == Some(acc.id.as_str()) {
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(
                            "Účet se odpojí, síťový disk se odpojí a uložený token se smaže.                              Soubory na serveru zůstanou nedotčené.",
                        )
                        .size(12.5)
                        .color(theme::palette().warning),
                    );
                }
            });
            ui.add_space(14.0);
        }

        if let Some(id) = make_primary {
            if let Some(pos) = self.cfg.accounts.iter().position(|a| a.id == id) {
                let acc = self.cfg.accounts.remove(pos);
                self.cfg.accounts.insert(0, acc);
                self.save_cfg();
            }
        }
        if let Some(id) = toggle_enabled {
            if let Some(acc) = self.cfg.accounts.iter_mut().find(|a| a.id == id) {
                acc.enabled = !acc.enabled;
            }
            self.save_cfg();
        }
        if let Some(acc) = relogin {
            self.new_server_url = acc.server_url.clone();
            self.start_browser_login(ctx);
        }
        if let Some(id) = remove_id {
            if let Some(acc) = self.cfg.accounts.iter().find(|a| a.id == id).cloned() {
                if acc.sync_mode == SyncMode::WebDavStream {
                    self.unmount_account(acc, ctx);
                }
            }
            delete_token(&id);
            self.cfg.accounts.retain(|a| a.id != id);
            self.refresh_token_presence();
            self.save_cfg();
            self.set_banner(theme::palette().warning, "Účet byl odebrán", None);
        }

        // Add another account.
        theme::card().show(ui, |ui| {
            theme::section_title(
                ui,
                "Přidat další účet",
                Some("Přihlášení proběhne v prohlížeči, stejně jako u prvního účtu."),
            );
            ui.add_space(12.0);
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("Adresa serveru")
                        .color(theme::palette().text_muted)
                        .size(13.0),
                );
                ui.add(
                    egui::TextEdit::singleline(&mut self.new_server_url)
                        .desired_width(if ctx.screen_rect().width() < 900.0 {
                            180.0
                        } else {
                            340.0
                        })
                        .hint_text("https://workspace.example.eu"),
                );
                let is_busy = *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
                ui.add_enabled_ui(!is_busy, |ui| {
                    if theme::primary_button(
                        ui,
                        if is_busy {
                            "Čekám na přihlášení…"
                        } else {
                            "Přihlásit se v prohlížeči"
                        },
                    )
                    .clicked()
                    {
                        self.start_browser_login(ctx);
                    }
                });
                if is_busy {
                    ui.add(egui::Spinner::new());
                }
            });
        });
    }

    fn render_activity(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let (state_color, state_label) = self.overall_state();
        theme::surface_card().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    ui.horizontal(|ui| {
                        theme::state_dot(ui, state_color);
                        ui.label(
                            RichText::new(state_label)
                                .size(20.0)
                                .strong()
                                .color(theme::palette().text_primary),
                        );
                    });
                    let last = self
                        .cfg
                        .accounts
                        .iter()
                        .map(|a| self.account_status(a).last_sync)
                        .max()
                        .unwrap_or_else(|| "zatím nikdy".to_string());
                    ui.label(
                        RichText::new(format!("Naposledy ověřeno: {last}"))
                            .size(12.5)
                            .color(theme::palette().text_muted),
                    );
                });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let syncing = *self
                        .sync_in_flight
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    ui.add_enabled_ui(!syncing && !self.cfg.accounts.is_empty(), |ui| {
                        if theme::primary_button(
                            ui,
                            if syncing {
                                "Synchronizuji…"
                            } else {
                                "Synchronizovat nyní"
                            },
                        )
                        .clicked()
                        {
                            self.trigger_sync_all(ctx);
                        }
                    });
                });
            });
            ui.add_space(16.0);

            if self.cfg.accounts.is_empty() {
                theme::empty_state(
                    ui,
                    "🔄",
                    "Zatím žádná aktivita",
                    "Po připojení účtu tady uvidíte průběh synchronizace souborů.",
                );
                return;
            }

            let mut any_items = false;
            for acc in self.cfg.accounts.clone() {
                let status = self.account_status(&acc);
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new(&acc.email)
                            .size(14.0)
                            .strong()
                            .color(theme::palette().text_primary),
                    );
                    self.health_pill(ui, &acc, &status);
                });
                ui.label(
                    RichText::new(&status.detail)
                        .size(12.5)
                        .color(theme::palette().text_muted),
                );
                if status.synced_files > 0 || status.conflicts > 0 {
                    ui.label(
                        RichText::new(format!(
                            "Synchronizováno souborů: {} · konfliktních kopií: {}",
                            status.synced_files, status.conflicts
                        ))
                        .size(12.0)
                        .color(theme::palette().text_faint),
                    );
                }
                ui.add_space(8.0);
                if !status.recent_items.is_empty() {
                    any_items = true;
                    ui.columns(3, |cols| {
                        cols[0].label(
                            RichText::new("Soubor")
                                .size(11.5)
                                .color(theme::palette().text_faint),
                        );
                        cols[1].label(
                            RichText::new("Velikost")
                                .size(11.5)
                                .color(theme::palette().text_faint),
                        );
                        cols[2].label(
                            RichText::new("Stav")
                                .size(11.5)
                                .color(theme::palette().text_faint),
                        );
                    });
                    ui.separator();
                    for item in &status.recent_items {
                        ui.columns(3, |cols| {
                            cols[0].label(
                                RichText::new(&item.name)
                                    .size(13.0)
                                    .color(theme::palette().text_primary),
                            );
                            cols[1].label(
                                RichText::new(&item.size_label)
                                    .size(12.5)
                                    .color(theme::palette().text_muted),
                            );
                            let color = if item.status.contains("Konflikt") {
                                theme::palette().warning
                            } else {
                                theme::palette().success
                            };
                            cols[2].label(RichText::new(&item.status).size(12.5).color(color));
                        });
                        ui.add_space(2.0);
                    }
                }
                ui.add_space(14.0);
            }
            if !any_items {
                theme::empty_state(
                    ui,
                    "📂",
                    "Žádné nedávné přenosy souborů",
                    "Jakmile se soubory začnou synchronizovat, objeví se tady.",
                );
            }
        });
    }

    fn render_notifications(&mut self, ui: &mut egui::Ui) {
        theme::surface_card().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    ui.label(
                        RichText::new("Oznámení")
                            .size(20.0)
                            .strong()
                            .color(theme::palette().text_primary),
                    );
                    ui.label(
                        RichText::new(if self.cfg.dnd {
                            "Režim Nerušit je zapnutý – oznámení se zobrazují jen tady, ne jako vyskakovací okna."
                        } else {
                            "Oznámení z Pošty, Chatu, Kalendáře, Úkolů, Disku a Formulářů."
                        })
                        .size(12.5)
                        .color(theme::palette().text_muted),
                    );
                });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let count = self.notifications.lock().map(|v| v.len()).unwrap_or(0);
                    ui.add_enabled_ui(count > 0, |ui| {
                        if theme::outline_button(ui, "Smazat vše").clicked() {
                            if let Ok(mut list) = self.notifications.lock() {
                                list.clear();
                            }
                            self.notifications_seen = 0;
                        }
                    });
                    let mut dnd = self.cfg.dnd;
                    if ui.checkbox(&mut dnd, "Nerušit").changed() {
                        self.cfg.dnd = dnd;
                        if let Ok(mut d) = self.dnd_shared.lock() {
                            *d = dnd;
                        }
                        self.save_cfg();
                    }
                });
            });
            ui.add_space(14.0);

            // Clone only the newest 100 for rendering; cloning the whole
            // history every frame made scrolling stutter as it grew.
            let (items, total) = self
                .notifications
                .lock()
                .map(|v| (v.iter().take(100).cloned().collect::<Vec<_>>(), v.len()))
                .unwrap_or_default();
            if items.is_empty() {
                theme::empty_state(
                    ui,
                    "🔔",
                    "Vše je vyřízené",
                    "Až vám přijde e-mail, zpráva nebo připomínka, uvidíte ji tady.",
                );
            } else {
                for item in &items {
                    theme::card().show(ui, |ui| {
                        ui.horizontal(|ui| {
                            theme::status_pill(
                                ui,
                                category_label(&item.category),
                                category_color(&item.category),
                            );
                            ui.label(
                                RichText::new(&item.title)
                                    .strong()
                                    .size(14.0)
                                    .color(theme::palette().text_primary),
                            );
                            ui.with_layout(
                                egui::Layout::right_to_left(egui::Align::Center),
                                |ui| {
                                    ui.label(
                                        RichText::new(format!(
                                            "{} · {}",
                                            item.time, item.account_email
                                        ))
                                        .size(11.5)
                                        .color(theme::palette().text_faint),
                                    );
                                },
                            );
                        });
                        ui.add_space(4.0);
                        ui.label(RichText::new(&item.body).size(13.0).color(theme::palette().text_muted));
                        ui.add_space(6.0);
                        if theme::text_button(ui, "Otevřít v prohlížeči →").clicked() {
                            Self::open_external(&self.banner, &item.url, "otevřít oznámení v prohlížeči");
                        }
                    });
                    ui.add_space(10.0);
                }
                if total > items.len() {
                    ui.label(
                        RichText::new(format!(
                            "Zobrazeno {} nejnovějších z {} oznámení.",
                            items.len(),
                            total
                        ))
                        .size(12.0)
                        .color(theme::palette().text_faint),
                    );
                }
            }
        });
    }
}

fn category_label(category: &str) -> &'static str {
    match category {
        "mail" => "Pošta",
        "chat" => "Chat",
        "calendar" => "Kalendář",
        "tasks" => "Úkoly",
        "drive" => "Disk",
        "forms" => "Formuláře",
        "meet" => "Meet",
        _ => "Workspace",
    }
}

fn category_color(category: &str) -> Color32 {
    match category {
        "mail" => theme::palette().danger,
        "chat" => theme::palette().cyan,
        "drive" => theme::palette().success,
        "calendar" | "tasks" => theme::palette().primary,
        _ => theme::palette().violet,
    }
}

impl OpenWorkspaceDesktopApp {
    fn render_settings(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.label(
            RichText::new("Nastavení a účty")
                .size(22.0)
                .strong()
                .color(theme::palette().text_primary),
        );
        ui.add_space(4.0);
        ui.label(
            RichText::new("Účty, způsob připojení Disku, oznámení a aktualizace.")
                .size(13.0)
                .color(theme::palette().text_muted),
        );
        ui.add_space(16.0);

        // --- Connect a new account ---
        theme::card().show(ui, |ui| {
            theme::section_title(
                ui,
                "Připojit účet",
                Some(
                    "Přihlášení proběhne v prohlížeči (SSO, passkey nebo heslo). \
                     Přístupový token se uloží do zabezpečeného úložiště Windows.",
                ),
            );
            ui.add_space(12.0);
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("Adresa serveru")
                        .color(theme::palette().text_muted)
                        .size(13.0),
                );
                ui.add(
                    egui::TextEdit::singleline(&mut self.new_server_url)
                        .desired_width(if ctx.screen_rect().width() < 900.0 {
                            180.0
                        } else {
                            340.0
                        })
                        .hint_text("https://workspace.example.eu"),
                );
                let is_busy = *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
                ui.add_enabled_ui(!is_busy, |ui| {
                    if theme::primary_button(
                        ui,
                        if is_busy {
                            "Čekám na přihlášení…"
                        } else {
                            "Přihlásit se v prohlížeči"
                        },
                    )
                    .clicked()
                    {
                        self.start_browser_login(ctx);
                    }
                });
                if is_busy {
                    ui.add(egui::Spinner::new());
                }
            });
            let url = self.new_server_url.trim();
            if !url.is_empty() && !url.starts_with("https://") && !url.starts_with("http://") {
                ui.add_space(6.0);
                ui.label(
                    RichText::new("Adresa musí začínat https:// nebo http://")
                        .size(12.5)
                        .color(theme::palette().warning),
                );
            }
        });
        ui.add_space(14.0);

        if self.cfg.accounts.is_empty() {
            theme::surface_card().show(ui, |ui| {
                theme::empty_state(
                    ui,
                    "👤",
                    "Zatím není připojený žádný účet",
                    "Po připojení se tady objeví nastavení Disku a oznámení pro každý účet.",
                );
            });
            ui.add_space(14.0);
        }

        // --- Existing accounts ---
        let mut remove_id: Option<String> = None;
        let mut changed = false;
        let mut mount_req: Option<AccountConfig> = None;
        let mut unmount_req: Option<AccountConfig> = None;

        // Clone-edit-writeback per account: rendering needs &mut self
        // (confirm state, banner) while the card edits the account.
        for acc_index in 0..self.cfg.accounts.len() {
            let mut acc_owned = self.cfg.accounts[acc_index].clone();
            let acc = &mut acc_owned;
            let status = self
                .sync_statuses
                .lock()
                .ok()
                .and_then(|m| m.get(&acc.id).cloned())
                .unwrap_or_default();
            theme::card().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.vertical(|ui| {
                        ui.label(
                            RichText::new(if acc.name.is_empty() { &acc.email } else { &acc.name })
                                .size(16.0)
                                .strong()
                                .color(theme::palette().text_primary),
                        );
                        ui.label(
                            RichText::new(format!("{} · {}", acc.email, acc.server_url))
                                .size(12.0)
                                .color(theme::palette().text_muted),
                        );
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if self.confirm_remove_id.as_deref() == Some(acc.id.as_str()) {
                            if theme::text_button(ui, "Zrušit").clicked() {
                                self.confirm_remove_id = None;
                            }
                            if theme::accent_button(ui, "Opravdu odebrat", theme::palette().danger_solid)
                                .clicked()
                            {
                                remove_id = Some(acc.id.clone());
                                self.confirm_remove_id = None;
                            }
                        } else if theme::danger_button(ui, "Odebrat účet").clicked() {
                            self.confirm_remove_id = Some(acc.id.clone());
                        }
                    });
                });
                if self.confirm_remove_id.as_deref() == Some(acc.id.as_str()) {
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(
                            "Účet se odpojí, síťový disk se odpojí a uložený token se smaže. \
                             Soubory na serveru zůstanou nedotčené.",
                        )
                        .size(12.5)
                        .color(theme::palette().warning),
                    );
                }
                ui.add_space(10.0);

                let mut enabled = acc.enabled;
                if ui
                    .checkbox(&mut enabled, "Účet je aktivní (synchronizace a oznámení)")
                    .changed()
                {
                    acc.enabled = enabled;
                    changed = true;
                }
                ui.add_space(8.0);

                ui.label(
                    RichText::new("Jak má být Disk dostupný?")
                        .strong()
                        .size(13.5)
                        .color(theme::palette().text_primary),
                );
                ui.add_space(4.0);
                ui.horizontal_wrapped(|ui| {
                    changed |= ui
                        .radio_value(
                            &mut acc.sync_mode,
                            SyncMode::WebDavStream,
                            "Síťový disk (doporučeno)",
                        )
                        .on_hover_text(
                            "Soubory se zobrazí jako disk ve Windows a stahují se až při otevření. \
                             Nezabírá místo na disku, vyžaduje připojení k serveru.",
                        )
                        .changed();
                    changed |= ui
                        .radio_value(
                            &mut acc.sync_mode,
                            SyncMode::Mirror,
                            "Offline složka",
                        )
                        .on_hover_text(
                            "Soubory se stáhnou do složky v počítači a budou dostupné i bez připojení.",
                        )
                        .changed();
                });

                if acc.sync_mode == SyncMode::WebDavStream {
                    let letter = acc.drive_letter_char();
                    let mounted = self.is_mounted(letter);
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("Písmeno disku").color(theme::palette().text_muted));
                        let resp = ui.add(
                            egui::TextEdit::singleline(&mut acc.drive_letter)
                                .desired_width(36.0)
                                .char_limit(1),
                        );
                        if resp.changed() {
                            // Normalise immediately so the UI never shows
                            // a value that would silently fall back.
                            let normalised = acc.drive_letter_char().to_string();
                            if acc.drive_letter != normalised {
                                acc.drive_letter = normalised;
                            }
                            changed = true;
                        }
                        if mounted {
                            theme::status_pill(ui, &format!("Disk {letter}: je připojený"), theme::palette().success);
                            if theme::outline_button(ui, "Otevřít").clicked() {
                                Self::open_external(&self.banner, &format!("{letter}:\\"), "otevřít disk v Průzkumníku");
                            }
                            if theme::outline_button(ui, "Odpojit").clicked() {
                                unmount_req = Some(acc.clone());
                            }
                        } else {
                            theme::status_pill(ui, &format!("Disk {letter}: není připojený"), theme::palette().warning);
                            if theme::primary_button(ui, &format!("Připojit disk {letter}:"))
                                .clicked()
                            {
                                mount_req = Some(acc.clone());
                            }
                        }
                    });
                    if status.health == SyncHealth::Error {
                        ui.add_space(6.0);
                        ui.label(RichText::new(&status.detail).size(12.5).color(theme::palette().danger));
                    }
                } else {
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("Složka v počítači").color(theme::palette().text_muted));
                        changed |= ui
                            .add(
                                egui::TextEdit::singleline(&mut acc.local_dir)
                                    .desired_width(if ctx.screen_rect().width() < 900.0 { 180.0 } else { 360.0 }),
                            )
                            .changed();
                        if theme::outline_button(ui, "Otevřít složku").clicked() {
                            let _ = std::fs::create_dir_all(&acc.local_dir);
                            Self::open_local_folder(&self.banner, &acc.local_dir);
                        }
                    });
                }

                ui.add_space(12.0);
                ui.label(
                    RichText::new("Oznámení z tohoto účtu")
                        .strong()
                        .size(13.5)
                        .color(theme::palette().text_primary),
                );
                ui.add_space(4.0);
                ui.horizontal_wrapped(|ui| {
                    changed |= ui.checkbox(&mut acc.notifications.mail, "Pošta").changed();
                    changed |= ui.checkbox(&mut acc.notifications.chat, "Chat").changed();
                    changed |= ui
                        .checkbox(&mut acc.notifications.calendar_tasks, "Kalendář a úkoly")
                        .changed();
                    changed |= ui.checkbox(&mut acc.notifications.drive, "Disk").changed();
                    changed |= ui
                        .checkbox(&mut acc.notifications.forms_meet, "Formuláře a Meet")
                        .changed();
                });
            });
            self.cfg.accounts[acc_index] = acc_owned;
            ui.add_space(14.0);
        }

        if let Some(acc) = mount_req {
            self.mount_account(acc, ctx, true);
        }
        if let Some(acc) = unmount_req {
            self.unmount_account(acc, ctx);
        }
        if let Some(id) = remove_id {
            if let Some(acc) = self.cfg.accounts.iter().find(|a| a.id == id).cloned() {
                if acc.sync_mode == SyncMode::WebDavStream {
                    self.unmount_account(acc, ctx);
                }
            }
            delete_token(&id);
            self.cfg.accounts.retain(|a| a.id != id);
            if let Ok(mut map) = self.sync_statuses.lock() {
                map.remove(&id);
            }
            changed = true;
            self.set_banner(theme::palette().warning, "Účet byl odebrán", None);
        }
        if changed {
            self.save_cfg();
        }

        // --- General: DND, pause, autostart ---
        theme::card().show(ui, |ui| {
            theme::section_title(ui, "Obecné", None);
            ui.add_space(10.0);
            let mut dnd = self.cfg.dnd;
            if ui
                .checkbox(&mut dnd, "Nerušit – nezobrazovat vyskakovací oznámení")
                .changed()
            {
                self.cfg.dnd = dnd;
                if let Ok(mut d) = self.dnd_shared.lock() {
                    *d = dnd;
                }
                self.save_cfg();
            }
            let mut paused = self.cfg.sync_paused;
            if ui
                .checkbox(&mut paused, "Pozastavit synchronizaci")
                .changed()
            {
                self.cfg.sync_paused = paused;
                self.save_cfg();
                if !paused {
                    self.trigger_sync_all(ctx);
                }
            }
            let mut autostart = self.cfg.autostart;
            if ui
                .checkbox(&mut autostart, "Spouštět aplikaci po přihlášení do Windows")
                .changed()
            {
                self.cfg.autostart = autostart;
                self.apply_autostart();
                self.save_cfg();
            }
            ui.add_space(6.0);
            ui.label(
                RichText::new(
                    "Zavřením okna se aplikace schová do systémové lišty u hodin a dál běží na pozadí. \
                     Úplně ji ukončíte pravým kliknutím na ikonu u hodin → Ukončit.",
                )
                .size(12.5)
                .color(theme::palette().text_muted),
            );
        });
        ui.add_space(14.0);

        // --- Appearance: user theme (theme.css) ---
        theme::card().show(ui, |ui| {
            theme::section_title(
                ui,
                "Vzhled",
                Some(
                    "Vlastní barvy a zaoblení si můžete nastavit v souboru theme.css \
                     (stejné tokeny jako webové UI, např. --background a --primary). Změny se projeví po \
                     opětovném načtení, bez restartu aplikace.",
                ),
            );
            ui.add_space(10.0);
            ui.label(
                RichText::new(theme::theme_css_path().display().to_string())
                    .size(12.0)
                    .monospace()
                    .color(theme::palette().text_muted),
            );
            ui.add_space(8.0);
            ui.horizontal_wrapped(|ui| {
                if theme::outline_button(ui, "Otevřít složku tématu").clicked() {
                    // Make sure there is a sample to edit even if the
                    // user deleted it since startup.
                    match theme::ensure_theme_file() {
                        Ok(true) => {
                            self.theme_status =
                                "Vytvořen vzorový soubor theme.css s výchozím vzhledem."
                                    .to_string();
                        }
                        Ok(false) => {}
                        Err(e) => {
                            self.theme_status =
                                format!("Soubor theme.css se nepodařilo vytvořit: {e}");
                        }
                    }
                    if let Some(dir) = theme::theme_css_path().parent() {
                        Self::open_local_folder(&self.banner, &dir.display().to_string());
                    }
                }
                if theme::primary_button(ui, "Znovu načíst téma").clicked() {
                    let report = theme::load_user_theme(false);
                    theme::apply_workspace_theme(ctx);
                    ctx.request_repaint();
                    self.theme_status = report.summary();
                }
            });
            if !self.theme_status.is_empty() {
                ui.add_space(8.0);
                ui.label(
                    RichText::new(&self.theme_status)
                        .size(12.5)
                        .color(theme::palette().text_muted),
                );
            }
        });
        ui.add_space(14.0);

        // --- Updates ---
        theme::card().show(ui, |ui| {
            theme::section_title(
                ui,
                "Aktualizace",
                Some("Nová verze se nainstaluje přímo v aplikaci, bez instalátoru, a aplikace se sama restartuje."),
            );
            ui.add_space(10.0);
            ui.label(
                RichText::new(format!(
                    "Aktuální verze {} · kontrola {}",
                    env!("CARGO_PKG_VERSION"),
                    self.cfg.update_interval.label()
                ))
                .size(13.0)
                .color(theme::palette().text_muted),
            );
            ui.add_space(8.0);
            let mut iv_changed = false;
            ui.horizontal_wrapped(|ui| {
                iv_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Off, "Jen ručně")
                    .changed();
                iv_changed |= ui
                    .radio_value(
                        &mut self.cfg.update_interval,
                        UpdateCheckInterval::OnStartup,
                        "Při spuštění",
                    )
                    .changed();
                iv_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Hourly, "Každou hodinu")
                    .changed();
                iv_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Daily, "Denně")
                    .changed();
                iv_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Weekly, "Týdně")
                    .changed();
                let custom_h = self.cfg.custom_update_hours.clamp(1, 720);
                let is_custom = matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_));
                if ui.radio(is_custom, "Vlastní interval").clicked() {
                    self.cfg.update_interval = UpdateCheckInterval::CustomHours(custom_h);
                    iv_changed = true;
                }
            });
            if matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_)) {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("Kontrolovat každých").color(theme::palette().text_muted));
                    if ui
                        .add(egui::DragValue::new(&mut self.cfg.custom_update_hours).range(1..=720))
                        .changed()
                    {
                        self.cfg.update_interval = UpdateCheckInterval::CustomHours(
                            self.cfg.custom_update_hours.clamp(1, 720),
                        );
                        iv_changed = true;
                    }
                    ui.label(RichText::new("hodin").color(theme::palette().text_muted));
                });
            }
            if iv_changed {
                if let Ok(mut iv) = self.update_interval_shared.lock() {
                    *iv = self.cfg.update_interval;
                }
                self.save_cfg();
            }
            ui.add_space(12.0);

            let info = self.update_info.lock().ok().and_then(|i| i.clone());
            let busy = *self.update_busy.lock().unwrap_or_else(|e| e.into_inner());
            ui.horizontal_wrapped(|ui| {
                if info.as_ref().map(|i| i.has_update).unwrap_or(false) {
                    ui.add_enabled_ui(!busy, |ui| {
                        if theme::accent_button(ui, "Aktualizovat a restartovat", theme::palette().success_solid)
                            .clicked()
                        {
                            self.start_self_update(ctx);
                        }
                    });
                }
                if theme::outline_button(ui, "Zkontrolovat aktualizace").clicked() {
                    let http_c = self.http.clone();
                    let info_c = Arc::clone(&self.update_info);
                    let banner_c = Arc::clone(&self.banner);
                    let ctx_c = ctx.clone();
                    self.rt.spawn(async move {
                        match updater::check_for_updates(&http_c).await {
                            Ok(res) => {
                                if res.has_update {
                                    set_banner_shared(
                                        &banner_c,
                                        theme::palette().success,
                                        format!("Je dostupná nová verze {}", res.latest),
                                        Some(
                                            "Nainstalujete ji tlačítkem „Aktualizovat a restartovat\"."
                                                .to_string(),
                                        ),
                                    );
                                } else {
                                    set_banner_shared(
                                        &banner_c,
                                        theme::palette().success,
                                        format!("Máte aktuální verzi ({})", res.current),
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
                                    theme::palette().danger,
                                    "Kontrola aktualizací selhala",
                                    Some(err),
                                );
                            }
                        }
                        ctx_c.request_repaint();
                    });
                }
                if let Some(info) = &info {
                    if theme::text_button(ui, "Stránka vydání").clicked() {
                        Self::open_external(&self.banner, &info.download_url, "otevřít stránku vydání");
                    }
                }
            });
        });
    }
}

fn main() -> eframe::Result<()> {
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
        platform::InstanceGuard::Secondary => return Ok(()),
    }
    platform::cleanup_update_leftovers();

    let (icon_rgba, icon_w, icon_h) = build_app_rgba_icon();
    let options = eframe::NativeOptions {
        renderer: eframe::Renderer::Wgpu,
        viewport: egui::ViewportBuilder::default()
            .with_title(platform::WINDOW_TITLE)
            .with_inner_size([1040.0, 700.0])
            .with_min_inner_size([760.0, 520.0])
            .with_icon(Arc::new(egui::IconData {
                rgba: icon_rgba,
                width: icon_w,
                height: icon_h,
            })),
        ..Default::default()
    };
    eframe::run_native(
        platform::WINDOW_TITLE,
        options,
        Box::new(|cc| Ok(Box::new(OpenWorkspaceDesktopApp::new(cc)))),
    )
}

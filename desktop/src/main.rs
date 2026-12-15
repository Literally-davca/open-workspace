#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod config;
mod notifications;
mod sync;
mod updater;

use config::{
    default_sync_dir, delete_token, load_config, save_config, store_token, AccountConfig,
    DesktopConfig, NotificationPrefs, SyncMode, UpdateCheckInterval,
};
use eframe::egui;
use notifications::DesktopNotificationItem;
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use sync::SyncStatus;
use updater::UpdateCheckResult;

#[derive(PartialEq, Eq)]
enum Tab {
    Overview,
    Notifications,
    Accounts,
    Settings,
}

struct OpenWorkspaceDesktopApp {
    rt: tokio::runtime::Runtime,
    http: Client,
    cfg: DesktopConfig,
    tab: Tab,
    new_server_url: String,
    auth_busy: Arc<Mutex<bool>>,
    status_banner: Arc<Mutex<Option<String>>>,
    sync_statuses: Arc<Mutex<HashMap<String, SyncStatus>>>,
    dnd_shared: Arc<Mutex<bool>>,
    update_interval_shared: Arc<Mutex<UpdateCheckInterval>>,
    notifications: Arc<Mutex<Vec<DesktopNotificationItem>>>,
    pending_account: Arc<Mutex<Option<AccountConfig>>>,
    update_info: Arc<Mutex<Option<UpdateCheckResult>>>,
}

impl OpenWorkspaceDesktopApp {
    fn new() -> Self {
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

        {
            let http_c = http.clone();
            let interval_c = Arc::clone(&update_interval_shared);
            let dnd_c = Arc::clone(&dnd_shared);
            let info_c = Arc::clone(&update_info);
            rt.spawn(async move {
                updater::run_update_scheduler(http_c, interval_c, dnd_c, info_c).await;
            });
        }

        for acc in &cfg.accounts {
            if acc.enabled {
                let acc_clone = acc.clone();
                let dnd_c = Arc::clone(&dnd_shared);
                let notif_c = Arc::clone(&notifications);
                rt.spawn(async move {
                    notifications::run_realtime_listener(acc_clone, dnd_c, notif_c).await;
                });
            }
        }

        Self {
            rt,
            http,
            cfg,
            tab: Tab::Overview,
            new_server_url: "https://workspace.emptypockets.eu".to_string(),
            auth_busy: Arc::new(Mutex::new(false)),
            status_banner: Arc::new(Mutex::new(None)),
            sync_statuses,
            dnd_shared,
            update_interval_shared,
            notifications,
            pending_account: Arc::new(Mutex::new(None)),
            update_info,
        }
    }

    fn trigger_sync_all(&self) {
        if self.cfg.sync_paused {
            return;
        }
        for acc in &self.cfg.accounts {
            let acc_c = acc.clone();
            let http_c = self.http.clone();
            let map_c = Arc::clone(&self.sync_statuses);
            self.rt.spawn(async move {
                let res = sync::sync_account_once(&http_c, &acc_c).await;
                if let Ok(mut map) = map_c.lock() {
                    match res {
                        Ok(st) => {
                            map.insert(acc_c.id.clone(), st);
                        }
                        Err(err) => {
                            map.insert(
                                acc_c.id.clone(),
                                SyncStatus {
                                    detail: err,
                                    ..Default::default()
                                },
                            );
                        }
                    }
                }
            });
        }
    }

    fn start_browser_login(&self) {
        let server = self.new_server_url.trim().to_string();
        let busy = Arc::clone(&self.auth_busy);
        let banner = Arc::clone(&self.status_banner);
        let pending = Arc::clone(&self.pending_account);
        let dnd_c = Arc::clone(&self.dnd_shared);
        let notif_c = Arc::clone(&self.notifications);

        if let Ok(mut b) = busy.lock() {
            if *b {
                return;
            }
            *b = true;
        }
        if let Ok(mut s) = banner.lock() {
            *s = Some("Opened browser for sign-in (Authentik / Passkey / password)…".to_string());
        }

        self.rt.spawn(async move {
            match auth::run_browser_login(&server).await {
                Ok(res) => {
                    let id = format!("acc_{}", res.email.replace('@', "_"));
                    if let Err(e) = store_token(&id, &res.token) {
                        if let Ok(mut s) = banner.lock() {
                            *s = Some(format!("Keychain error: {e}"));
                        }
                    } else {
                        let account = AccountConfig {
                            id,
                            server_url: server.trim_end_matches('/').to_string(),
                            email: res.email.clone(),
                            name: res.name,
                            sync_mode: SyncMode::Mirror,
                            local_dir: default_sync_dir(&res.email),
                            selected_folders: Vec::new(),
                            notifications: NotificationPrefs::default(),
                            enabled: true,
                        };
                        let listener_acc = account.clone();
                        tokio::spawn(async move {
                            notifications::run_realtime_listener(listener_acc, dnd_c, notif_c).await;
                        });
                        if let Ok(mut p) = pending.lock() {
                            *p = Some(account);
                        }
                        if let Ok(mut s) = banner.lock() {
                            *s = Some(format!("Connected {}!", res.email));
                        }
                    }
                }
                Err(err) => {
                    if let Ok(mut s) = banner.lock() {
                        *s = Some(format!("Sign-in failed: {err}"));
                    }
                }
            }
            if let Ok(mut b) = busy.lock() {
                *b = false;
            }
        });
    }

    fn apply_autostart(&self) {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_str) = exe.to_str() {
                #[cfg(target_os = "macos")]
                let auto = auto_launch::AutoLaunch::new("OpenWorkspaceDesktop", exe_str, false, &[] as &[&str]);
                #[cfg(not(target_os = "macos"))]
                let auto = auto_launch::AutoLaunch::new("OpenWorkspaceDesktop", exe_str, &[] as &[&str]);
                if self.cfg.autostart {
                    let _ = auto.enable();
                } else {
                    let _ = auto.disable();
                }
            }
        }
    }
}

impl eframe::App for OpenWorkspaceDesktopApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // Absorb newly connected account from background browser-login task
        if let Ok(mut p) = self.pending_account.lock() {
            if let Some(acc) = p.take() {
                self.cfg.accounts.retain(|a| a.id != acc.id);
                self.cfg.accounts.push(acc);
                let _ = save_config(&self.cfg);
                self.trigger_sync_all();
            }
        }

        egui::TopBottomPanel::top("top_bar").show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.heading("Open Workspace Desktop");
                ui.separator();
                ui.selectable_value(&mut self.tab, Tab::Overview, "Overview & Sync");
                ui.selectable_value(&mut self.tab, Tab::Notifications, "Notifications");
                ui.selectable_value(&mut self.tab, Tab::Accounts, "Accounts");
                ui.selectable_value(&mut self.tab, Tab::Settings, "Settings");
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.checkbox(&mut self.cfg.dnd, "Do Not Disturb").changed() {
                        if let Ok(mut d) = self.dnd_shared.lock() {
                            *d = self.cfg.dnd;
                        }
                        let _ = save_config(&self.cfg);
                    }
                    if ui.checkbox(&mut self.cfg.sync_paused, "Pause Sync").changed() {
                        let _ = save_config(&self.cfg);
                    }
                });
            });
        });

        egui::CentralPanel::default().show(ctx, |ui| {
            if let Ok(banner) = self.status_banner.lock() {
                if let Some(msg) = banner.as_ref() {
                    ui.group(|ui| {
                        ui.label(msg);
                    });
                    ui.add_space(6.0);
                }
            }

            match self.tab {
                Tab::Overview => {
                    ui.horizontal(|ui| {
                        if ui.button("Sync now").clicked() {
                            self.trigger_sync_all();
                        }
                        if let Some(first) = self.cfg.accounts.first() {
                            let base = first.server_url.trim_end_matches('/');
                            for (label, path) in [
                                ("Drive", "/drive"),
                                ("Mail", "/inbox"),
                                ("Docs", "/docs"),
                                ("Sheets", "/sheets"),
                                ("Slides", "/slides"),
                                ("Chat", "/chat"),
                                ("Meet", "/meet"),
                            ] {
                                if ui.button(label).clicked() {
                                    let _ = open::that(format!("{base}{path}"));
                                }
                            }
                        }
                    });
                    ui.separator();

                    if self.cfg.accounts.is_empty() {
                        ui.label("No accounts connected yet. Open the Accounts tab to connect your Open Workspace server.");
                    } else {
                        let statuses = self.sync_statuses.lock().ok();
                        for acc in &self.cfg.accounts {
                            ui.group(|ui| {
                                ui.horizontal(|ui| {
                                    ui.strong(&acc.name);
                                    ui.label(format!("({}) — {}", acc.email, acc.server_url));
                                });
                                let mode_str = match acc.sync_mode {
                                    SyncMode::Mirror => format!("Mirror folder: {}", acc.local_dir),
                                    SyncMode::WebDavStream => format!("WebDAV Stream: {}/webdav/", acc.server_url),
                                };
                                ui.label(mode_str);
                                if let Some(st) = statuses.as_ref().and_then(|m| m.get(&acc.id)) {
                                    ui.label(format!("Status: {} (last sync: {})", st.detail, st.last_sync));
                                }
                                ui.horizontal(|ui| {
                                    if acc.sync_mode == SyncMode::Mirror && ui.button("Open folder").clicked() {
                                        let _ = open::that(&acc.local_dir);
                                    }
                                    if acc.sync_mode == SyncMode::WebDavStream && ui.button("Mount WebDAV").clicked() {
                                        let _ = sync::open_webdav_mount(&acc.server_url);
                                    }
                                });
                            });
                            ui.add_space(4.0);
                        }
                    }
                }
                Tab::Notifications => {
                    ui.heading("Recent Workspace Notifications");
                    ui.add_space(6.0);
                    egui::ScrollArea::vertical().show(ui, |ui| {
                        if let Ok(list) = self.notifications.lock() {
                            if list.is_empty() {
                                ui.label("No notifications received yet. Real-time WebSocket listeners are active.");
                            } else {
                                for item in list.iter() {
                                    ui.group(|ui| {
                                        ui.horizontal(|ui| {
                                            ui.strong(format!("[{}] {}", item.category.to_uppercase(), item.title));
                                            ui.label(format!("· {} · {}", item.time, item.account_email));
                                        });
                                        ui.label(&item.body);
                                        if ui.link("Open in browser").clicked() {
                                            let _ = open::that(&item.url);
                                        }
                                    });
                                }
                            }
                        }
                    });
                }
                Tab::Accounts => {
                    ui.heading("Add Open Workspace Account");
                    ui.horizontal(|ui| {
                        ui.label("Server URL:");
                        ui.text_edit_singleline(&mut self.new_server_url);
                        let is_busy = *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
                        if ui.add_enabled(!is_busy, egui::Button::new("Sign in via Browser")).clicked() {
                            self.start_browser_login();
                        }
                    });
                    ui.separator();

                    let mut remove_id: Option<String> = None;
                    let mut changed = false;
                    for acc in &mut self.cfg.accounts {
                        ui.group(|ui| {
                            ui.horizontal(|ui| {
                                ui.strong(&acc.email);
                                ui.label(&acc.server_url);
                                if ui.button("Remove").clicked() {
                                    remove_id = Some(acc.id.clone());
                                }
                            });
                            ui.horizontal(|ui| {
                                ui.label("Sync mode:");
                                if ui.radio_value(&mut acc.sync_mode, SyncMode::Mirror, "Mirror (offline folder)").changed() {
                                    changed = true;
                                }
                                if ui.radio_value(&mut acc.sync_mode, SyncMode::WebDavStream, "Stream (WebDAV)").changed() {
                                    changed = true;
                                }
                            });
                            if acc.sync_mode == SyncMode::Mirror {
                                ui.horizontal(|ui| {
                                    ui.label("Local folder:");
                                    if ui.text_edit_singleline(&mut acc.local_dir).changed() {
                                        changed = true;
                                    }
                                });
                            }
                            ui.horizontal(|ui| {
                                ui.label("Notify:");
                                changed |= ui.checkbox(&mut acc.notifications.mail, "Mail").changed();
                                changed |= ui.checkbox(&mut acc.notifications.chat, "Chat").changed();
                                changed |= ui.checkbox(&mut acc.notifications.calendar_tasks, "Calendar & Tasks").changed();
                                changed |= ui.checkbox(&mut acc.notifications.drive, "Drive").changed();
                                changed |= ui.checkbox(&mut acc.notifications.forms_meet, "Forms & Meet").changed();
                            });
                        });
                    }
                    if let Some(id) = remove_id {
                        delete_token(&id);
                        self.cfg.accounts.retain(|a| a.id != id);
                        changed = true;
                    }
                    if changed {
                        let _ = save_config(&self.cfg);
                    }
                }
                Tab::Settings => {
                    ui.heading("Application Settings");
                    if ui.checkbox(&mut self.cfg.autostart, "Start Open Workspace Desktop at login").changed() {
                        self.apply_autostart();
                        let _ = save_config(&self.cfg);
                    }
                    ui.add_space(10.0);
                    ui.separator();
                    ui.add_space(6.0);
                    ui.heading("Automatic Update Checks");
                    ui.label(format!(
                        "Current version: v{} · Schedule: {}",
                        env!("CARGO_PKG_VERSION"),
                        self.cfg.update_interval.label()
                    ));
                    ui.add_space(4.0);

                    let mut interval_changed = false;
                    ui.horizontal_wrapped(|ui| {
                        interval_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Off, "Off (manual)").changed();
                        interval_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::OnStartup, "On startup").changed();
                        interval_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Hourly, "Hourly").changed();
                        interval_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Daily, "Daily").changed();
                        interval_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Weekly, "Weekly").changed();
                        let custom_h = self.cfg.custom_update_hours.clamp(1, 720);
                        let is_custom = matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_));
                        if ui.radio(is_custom, "Custom (hours)").clicked() {
                            self.cfg.update_interval = UpdateCheckInterval::CustomHours(custom_h);
                            interval_changed = true;
                        }
                    });
                    if matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_)) {
                        ui.horizontal(|ui| {
                            ui.label("Check every (hours, 1–720):");
                            if ui.add(egui::DragValue::new(&mut self.cfg.custom_update_hours).range(1..=720)).changed() {
                                self.cfg.update_interval = UpdateCheckInterval::CustomHours(self.cfg.custom_update_hours.clamp(1, 720));
                                interval_changed = true;
                            }
                        });
                    }
                    if interval_changed {
                        if let Ok(mut iv) = self.update_interval_shared.lock() {
                            *iv = self.cfg.update_interval;
                        }
                        let _ = save_config(&self.cfg);
                    }

                    ui.add_space(8.0);
                    if ui.button("Check for updates now").clicked() {
                        let http_c = self.http.clone();
                        let info_c = Arc::clone(&self.update_info);
                        let banner_c = Arc::clone(&self.status_banner);
                        self.rt.spawn(async move {
                            match updater::check_for_updates(&http_c).await {
                                Ok(res) => {
                                    if let Ok(mut i) = info_c.lock() {
                                        *i = Some(res);
                                    }
                                }
                                Err(err) => {
                                    if let Ok(mut b) = banner_c.lock() {
                                        *b = Some(format!("Update check failed: {err}"));
                                    }
                                }
                            }
                        });
                    }
                    if let Ok(info) = self.update_info.lock() {
                        if let Some(u) = info.as_ref() {
                            if u.has_update {
                                ui.horizontal(|ui| {
                                    ui.label(format!("New version v{} available!", u.latest));
                                    if ui.link("Download release").clicked() {
                                        let _ = open::that(&u.download_url);
                                    }
                                });
                            } else {
                                ui.label(format!("You are up to date (v{}).", u.current));
                            }
                        }
                    }
                }
            }
        });

        ctx.request_repaint_after(std::time::Duration::from_millis(500));
    }
}

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([780.0, 540.0])
            .with_min_inner_size([560.0, 400.0]),
        ..Default::default()
    };
    eframe::run_native(
        "Open Workspace Desktop",
        options,
        Box::new(|_cc| Ok(Box::new(OpenWorkspaceDesktopApp::new()))),
    )
}

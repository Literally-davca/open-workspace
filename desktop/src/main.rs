#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod config;
mod notifications;
mod sync;
mod theme;
mod tray;
mod updater;

use config::{
    default_drive_letter, default_sync_dir, delete_token, load_config, save_config, store_token,
    AccountConfig, DesktopConfig, NotificationPrefs, SyncMode, UpdateCheckInterval,
};
use eframe::egui::{self, Color32, Margin, RichText, Rounding, Stroke, Vec2};
use notifications::DesktopNotificationItem;
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use sync::SyncStatus;
use tray::{build_app_rgba_icon, TrayAction, TrayController};
use updater::UpdateCheckResult;

#[derive(PartialEq, Eq, Clone, Copy)]
enum Tab {
    Dashboard,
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
    status_banner: Arc<Mutex<Option<(Color32, String)>>>,
    sync_statuses: Arc<Mutex<HashMap<String, SyncStatus>>>,
    dnd_shared: Arc<Mutex<bool>>,
    update_interval_shared: Arc<Mutex<UpdateCheckInterval>>,
    notifications: Arc<Mutex<Vec<DesktopNotificationItem>>>,
    pending_account: Arc<Mutex<Option<AccountConfig>>>,
    update_info: Arc<Mutex<Option<UpdateCheckResult>>>,
    tray: Option<TrayController>,
    allow_exit: bool,
}

impl OpenWorkspaceDesktopApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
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

        let tray = TrayController::try_new();

        Self {
            rt,
            http,
            cfg,
            tab: Tab::Dashboard,
            new_server_url: "https://workspace.emptypockets.eu".to_string(),
            auth_busy: Arc::new(Mutex::new(false)),
            status_banner: Arc::new(Mutex::new(None)),
            sync_statuses,
            dnd_shared,
            update_interval_shared,
            notifications,
            pending_account: Arc::new(Mutex::new(None)),
            update_info,
            tray,
            allow_exit: false,
        }
    }

    fn set_banner(&self, color: Color32, msg: impl Into<String>) {
        if let Ok(mut b) = self.status_banner.lock() {
            *b = Some((color, msg.into()));
        }
    }

    fn trigger_sync_all(&self) {
        if self.cfg.sync_paused {
            self.set_banner(theme::AMBER, "Sync is paused. Resume sync to update files.");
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
            *s = Some((
                theme::BLUE,
                "Opened browser for sign-in (Authentik / Passkey / password)…".to_string(),
            ));
        }

        self.rt.spawn(async move {
            match auth::run_browser_login(&server).await {
                Ok(res) => {
                    let id = format!("acc_{}", res.email.replace('@', "_"));
                    if let Err(e) = store_token(&id, &res.token) {
                        if let Ok(mut s) = banner.lock() {
                            *s = Some((theme::RED, format!("Keychain error: {e}")));
                        }
                    } else {
                        let account = AccountConfig {
                            id,
                            server_url: server.trim_end_matches('/').to_string(),
                            email: res.email.clone(),
                            name: res.name,
                            sync_mode: SyncMode::WebDavStream,
                            local_dir: default_sync_dir(&res.email),
                            drive_letter: default_drive_letter(),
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
                            *s = Some((theme::GREEN, format!("Connected {} successfully!", res.email)));
                        }
                    }
                }
                Err(err) => {
                    if let Ok(mut s) = banner.lock() {
                        *s = Some((theme::RED, format!("Sign-in failed: {err}")));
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

    fn handle_tray_events(&mut self, ctx: &egui::Context) {
        let actions = match &self.tray {
            Some(t) => t.poll_actions(),
            None => Vec::new(),
        };
        for action in actions {
            match action {
                TrayAction::ShowWindow => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                TrayAction::SyncNow => {
                    self.trigger_sync_all();
                }
                TrayAction::TogglePause => {
                    self.cfg.sync_paused = !self.cfg.sync_paused;
                    let _ = save_config(&self.cfg);
                }
                TrayAction::ToggleDnd => {
                    self.cfg.dnd = !self.cfg.dnd;
                    if let Ok(mut d) = self.dnd_shared.lock() {
                        *d = self.cfg.dnd;
                    }
                    let _ = save_config(&self.cfg);
                }
                TrayAction::Quit => {
                    self.allow_exit = true;
                    ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                }
            }
        }
    }
}

impl eframe::App for OpenWorkspaceDesktopApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.handle_tray_events(ctx);

        // Minimize to System Tray instead of quitting when clicking the window close (X) button
        if ctx.input(|i| i.viewport().close_requested()) && !self.allow_exit && self.tray.is_some() {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
        }

        // Absorb newly connected account from background browser-login task
        if let Ok(mut p) = self.pending_account.lock() {
            if let Some(acc) = p.take() {
                self.cfg.accounts.retain(|a| a.id != acc.id);
                self.cfg.accounts.push(acc);
                let _ = save_config(&self.cfg);
                self.trigger_sync_all();
            }
        }

        let unread_count = self.notifications.lock().map(|v| v.len()).unwrap_or(0);

        // Left Sidebar Navigation (Google Workspace style)
        egui::SidePanel::left("workspace_sidebar")
            .resizable(false)
            .exact_width(210.0)
            .frame(
                egui::Frame::none()
                    .fill(theme::BG_SIDEBAR)
                    .stroke(Stroke::new(1.0, theme::BORDER_SUBTLE))
                    .inner_margin(Margin::same(16.0)),
            )
            .show(ctx, |ui| {
                // Brand header with 4-color dots
                ui.horizontal(|ui| {
                    for c in [theme::BLUE, theme::GREEN, theme::AMBER, theme::RED] {
                        let (rect, _) = ui.allocate_exact_size(Vec2::splat(9.0), egui::Sense::hover());
                        ui.painter().circle_filled(rect.center(), 4.5, c);
                    }
                });
                ui.add_space(4.0);
                ui.label(RichText::new("Open Workspace").size(18.0).strong().color(theme::TEXT_PRIMARY));
                ui.label(RichText::new("Drive & Notifications").size(11.5).color(theme::TEXT_MUTED));
                ui.add_space(18.0);

                let nav_items = [
                    (Tab::Dashboard, "Dashboard", theme::BLUE),
                    (Tab::Notifications, "Notifications", theme::AMBER),
                    (Tab::Accounts, "Accounts & Drive", theme::GREEN),
                    (Tab::Settings, "Settings", theme::VIOLET),
                ];

                for (tab_id, label, accent) in nav_items {
                    let active = self.tab == tab_id;
                    let fill = if active {
                        Color32::from_rgba_unmultiplied(accent.r(), accent.g(), accent.b(), 42)
                    } else {
                        Color32::TRANSPARENT
                    };
                    let text_color = if active { accent } else { theme::TEXT_PRIMARY };
                    let text = if tab_id == Tab::Notifications && unread_count > 0 {
                        format!("{label} ({unread_count})")
                    } else {
                        label.to_string()
                    };
                    let btn = egui::Button::new(RichText::new(text).color(text_color).size(13.5).strong())
                        .fill(fill)
                        .stroke(if active {
                            Stroke::new(1.0, Color32::from_rgba_unmultiplied(accent.r(), accent.g(), accent.b(), 120))
                        } else {
                            Stroke::NONE
                        })
                        .rounding(Rounding::same(12.0))
                        .min_size(Vec2::new(ui.available_width(), 36.0));
                    if ui.add(btn).clicked() {
                        self.tab = tab_id;
                    }
                }

                ui.with_layout(egui::Layout::bottom_up(egui::Align::LEFT), |ui| {
                    ui.add_space(4.0);
                    if self.tray.is_some() {
                        ui.label(
                            RichText::new("Runs in System Tray when closed")
                                .size(10.5)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                    ui.add_space(8.0);
                    if ui.checkbox(&mut self.cfg.dnd, "Do Not Disturb").changed() {
                        if let Ok(mut d) = self.dnd_shared.lock() {
                            *d = self.cfg.dnd;
                        }
                        let _ = save_config(&self.cfg);
                    }
                    if ui.checkbox(&mut self.cfg.sync_paused, "Pause Drive Sync").changed() {
                        let _ = save_config(&self.cfg);
                    }
                });
            });

        // Main Content Area
        egui::CentralPanel::default()
            .frame(egui::Frame::none().fill(theme::BG_CANVAS).inner_margin(Margin::same(22.0)))
            .show(ctx, |ui| {
                // Status banner
                let banner_snapshot = self.status_banner.lock().ok().and_then(|b| b.clone());
                if let Some((color, msg)) = banner_snapshot {
                    egui::Frame::none()
                        .fill(Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 30))
                        .stroke(Stroke::new(1.0, Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 130)))
                        .rounding(Rounding::same(12.0))
                        .inner_margin(Margin::symmetric(14.0, 10.0))
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(&msg).color(theme::TEXT_PRIMARY).size(12.5));
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    if ui.small_button("Dismiss").clicked() {
                                        if let Ok(mut b) = self.status_banner.lock() {
                                            *b = None;
                                        }
                                    }
                                });
                            });
                        });
                    ui.add_space(12.0);
                }

                // Update available banner
                let update_snapshot = self.update_info.lock().ok().and_then(|u| u.clone());
                if let Some(u) = update_snapshot {
                    if u.has_update {
                        egui::Frame::none()
                            .fill(Color32::from_rgba_unmultiplied(52, 168, 83, 30))
                            .stroke(Stroke::new(1.0, theme::GREEN))
                            .rounding(Rounding::same(12.0))
                            .inner_margin(Margin::symmetric(14.0, 10.0))
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(
                                        RichText::new(format!("Update v{} is available!", u.latest))
                                            .color(theme::GREEN)
                                            .strong(),
                                    );
                                    if theme::accent_button(ui, "Download installer", theme::GREEN).clicked() {
                                        let _ = open::that(&u.download_url);
                                    }
                                });
                            });
                        ui.add_space(12.0);
                    }
                }

                egui::ScrollArea::vertical().show(ui, |ui| match self.tab {
                    Tab::Dashboard => self.render_dashboard(ui),
                    Tab::Notifications => self.render_notifications(ui),
                    Tab::Accounts => self.render_accounts(ui),
                    Tab::Settings => self.render_settings(ui),
                });
            });

        ctx.request_repaint_after(std::time::Duration::from_millis(300));
    }
}

impl OpenWorkspaceDesktopApp {
    fn render_dashboard(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label(RichText::new("Workspace Dashboard").size(22.0).strong());
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if theme::accent_button(ui, "Sync now", theme::BLUE).clicked() {
                    self.trigger_sync_all();
                }
            });
        });
        ui.add_space(14.0);

        // Quick App Launcher Cards
        if let Some(first) = self.cfg.accounts.first() {
            let base = first.server_url.trim_end_matches('/').to_string();
            theme::card_frame().show(ui, |ui| {
                ui.label(RichText::new("Quick Launch").size(13.0).color(theme::TEXT_MUTED).strong());
                ui.add_space(6.0);
                ui.horizontal_wrapped(|ui| {
                    for (label, path, color) in [
                        ("Drive", "/drive", theme::GREEN),
                        ("Mail", "/inbox", theme::RED),
                        ("Docs", "/docs", theme::BLUE),
                        ("Sheets", "/sheets", theme::GREEN),
                        ("Slides", "/slides", theme::AMBER),
                        ("Keep", "/keep", theme::AMBER),
                        ("Chat", "/chat", theme::CYAN),
                        ("Meet", "/meet", theme::GREEN),
                        ("Forms", "/forms", theme::VIOLET),
                    ] {
                        if theme::accent_button(ui, label, color).clicked() {
                            let _ = open::that(format!("{base}{path}"));
                        }
                    }
                });
            });
            ui.add_space(14.0);
        }

        if self.cfg.accounts.is_empty() {
            theme::card_frame().show(ui, |ui| {
                ui.label(RichText::new("Welcome to Open Workspace Desktop").size(16.0).strong());
                ui.add_space(4.0);
                ui.label(
                    RichText::new("Connect your server to mount Drive as a Windows network drive (W:) or offline sync folder, and receive instant OS notifications.")
                        .color(theme::TEXT_MUTED),
                );
                ui.add_space(10.0);
                if theme::accent_button(ui, "Connect your first account", theme::BLUE).clicked() {
                    self.tab = Tab::Accounts;
                }
            });
            return;
        }

        let statuses = self.sync_statuses.lock().ok();
        let accounts_snapshot = self.cfg.accounts.clone();
        for acc in &accounts_snapshot {
            theme::card_frame().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(&acc.name).size(15.5).strong());
                    ui.label(RichText::new(&acc.email).color(theme::TEXT_MUTED));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        match acc.sync_mode {
                            SyncMode::WebDavStream => {
                                theme::pill_badge(ui, &format!("Network Drive {}:", acc.drive_letter), theme::BLUE)
                            }
                            SyncMode::Mirror => theme::pill_badge(ui, "Offline Mirror", theme::GREEN),
                        }
                    });
                });
                ui.label(RichText::new(&acc.server_url).size(12.0).color(theme::TEXT_MUTED));

                if let Some(st) = statuses.as_ref().and_then(|m| m.get(&acc.id)) {
                    ui.add_space(4.0);
                    ui.label(
                        RichText::new(format!("Status: {} · Last sync: {}", st.detail, st.last_sync))
                            .size(12.5)
                            .color(theme::TEXT_PRIMARY),
                    );
                }

                ui.add_space(8.0);
                ui.horizontal(|ui| match acc.sync_mode {
                    SyncMode::WebDavStream => {
                        if theme::accent_button(
                            ui,
                            &format!("Mount Network Drive ({}:)", acc.drive_letter),
                            theme::BLUE,
                        )
                        .clicked()
                        {
                            match sync::mount_webdav_drive(acc) {
                                Ok(msg) => self.set_banner(theme::GREEN, msg),
                                Err(err) => self.set_banner(theme::RED, err),
                            }
                        }
                        if ui.button("Unmount").clicked() {
                            match sync::unmount_webdav_drive(acc) {
                                Ok(msg) => self.set_banner(theme::AMBER, msg),
                                Err(err) => self.set_banner(theme::RED, err),
                            }
                        }
                    }
                    SyncMode::Mirror => {
                        if theme::accent_button(ui, "Open Sync Folder", theme::GREEN).clicked() {
                            let _ = std::fs::create_dir_all(&acc.local_dir);
                            let _ = open::that(&acc.local_dir);
                        }
                    }
                });
            });
            ui.add_space(10.0);
        }
    }

    fn render_notifications(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label(RichText::new("Notifications").size(22.0).strong());
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.button("Clear all").clicked() {
                    if let Ok(mut list) = self.notifications.lock() {
                        list.clear();
                    }
                }
            });
        });
        ui.add_space(12.0);

        if let Ok(list) = self.notifications.lock() {
            if list.is_empty() {
                theme::card_frame().show(ui, |ui| {
                    ui.label(RichText::new("All caught up!").size(15.0).strong());
                    ui.label(
                        RichText::new("Live WebSocket notification listeners are connected in the background.")
                            .color(theme::TEXT_MUTED),
                    );
                });
            } else {
                for item in list.iter() {
                    let badge_color = match item.category.as_str() {
                        "mail" => theme::RED,
                        "chat" => theme::CYAN,
                        "drive" => theme::GREEN,
                        "calendar" | "tasks" => theme::BLUE,
                        _ => theme::VIOLET,
                    };
                    theme::card_frame().show(ui, |ui| {
                        ui.horizontal(|ui| {
                            theme::pill_badge(ui, &item.category.to_uppercase(), badge_color);
                            ui.label(RichText::new(&item.title).strong().size(14.0));
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                ui.label(RichText::new(&item.time).size(11.5).color(theme::TEXT_MUTED));
                            });
                        });
                        ui.add_space(4.0);
                        ui.label(&item.body);
                        ui.add_space(4.0);
                        if ui.link("Open in browser").clicked() {
                            let _ = open::that(&item.url);
                        }
                    });
                    ui.add_space(8.0);
                }
            }
        }
    }

    fn render_accounts(&mut self, ui: &mut egui::Ui) {
        ui.label(RichText::new("Accounts & Drive Mode").size(22.0).strong());
        ui.add_space(12.0);

        theme::card_frame().show(ui, |ui| {
            ui.label(RichText::new("Connect Open Workspace Server").size(14.5).strong());
            ui.label(
                RichText::new("Opens your browser for Authentik SSO, Passkey, or password sign-in. Token is stored securely in OS Keychain.")
                    .size(12.0)
                    .color(theme::TEXT_MUTED),
            );
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                ui.add(
                    egui::TextEdit::singleline(&mut self.new_server_url)
                        .desired_width(340.0)
                        .hint_text("https://workspace.emptypockets.eu"),
                );
                let is_busy = *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
                ui.add_enabled_ui(!is_busy, |ui| {
                    if theme::accent_button(ui, "Sign in via Browser", theme::BLUE).clicked() {
                        self.start_browser_login();
                    }
                });
            });
        });
        ui.add_space(14.0);

        let mut remove_id: Option<String> = None;
        let mut changed = false;
        let mut mount_req: Option<AccountConfig> = None;

        for acc in &mut self.cfg.accounts {
            theme::card_frame().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(&acc.email).size(15.0).strong());
                    ui.label(RichText::new(&acc.server_url).color(theme::TEXT_MUTED));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if theme::accent_button(ui, "Remove", theme::RED).clicked() {
                            remove_id = Some(acc.id.clone());
                        }
                    });
                });
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    ui.label(RichText::new("Drive mode:").strong());
                    changed |= ui
                        .radio_value(&mut acc.sync_mode, SyncMode::WebDavStream, "Network Drive (WebDAV Stream)")
                        .changed();
                    changed |= ui
                        .radio_value(&mut acc.sync_mode, SyncMode::Mirror, "Offline Folder (Mirror)")
                        .changed();
                });

                if acc.sync_mode == SyncMode::WebDavStream {
                    ui.horizontal(|ui| {
                        ui.label("Drive letter (Windows):");
                        if ui
                            .add(egui::TextEdit::singleline(&mut acc.drive_letter).desired_width(40.0))
                            .changed()
                        {
                            changed = true;
                        }
                        if theme::accent_button(ui, "Mount now", theme::BLUE).clicked() {
                            mount_req = Some(acc.clone());
                        }
                    });
                } else {
                    ui.horizontal(|ui| {
                        ui.label("Local folder:");
                        if ui
                            .add(egui::TextEdit::singleline(&mut acc.local_dir).desired_width(340.0))
                            .changed()
                        {
                            changed = true;
                        }
                    });
                }

                ui.add_space(6.0);
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("Notifications:").strong());
                    changed |= ui.checkbox(&mut acc.notifications.mail, "Mail").changed();
                    changed |= ui.checkbox(&mut acc.notifications.chat, "Chat").changed();
                    changed |= ui.checkbox(&mut acc.notifications.calendar_tasks, "Calendar & Tasks").changed();
                    changed |= ui.checkbox(&mut acc.notifications.drive, "Drive").changed();
                    changed |= ui.checkbox(&mut acc.notifications.forms_meet, "Forms & Meet").changed();
                });
            });
            ui.add_space(10.0);
        }

        if let Some(acc) = mount_req {
            match sync::mount_webdav_drive(&acc) {
                Ok(msg) => self.set_banner(theme::GREEN, msg),
                Err(err) => self.set_banner(theme::RED, err),
            }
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

    fn render_settings(&mut self, ui: &mut egui::Ui) {
        ui.label(RichText::new("Settings").size(22.0).strong());
        ui.add_space(12.0);

        theme::card_frame().show(ui, |ui| {
            ui.label(RichText::new("Startup & Background").size(15.0).strong());
            ui.add_space(6.0);
            if ui
                .checkbox(&mut self.cfg.autostart, "Start Open Workspace Desktop automatically at login")
                .changed()
            {
                self.apply_autostart();
                let _ = save_config(&self.cfg);
            }
            ui.label(
                RichText::new("Closing this window minimizes Open Workspace Desktop to the System Tray so Drive sync and notifications stay active.")
                    .size(12.0)
                    .color(theme::TEXT_MUTED),
            );
        });
        ui.add_space(12.0);

        theme::card_frame().show(ui, |ui| {
            ui.label(RichText::new("Automatic Update Checks").size(15.0).strong());
            ui.label(
                RichText::new(format!(
                    "Installed version: v{} · Schedule: {}",
                    env!("CARGO_PKG_VERSION"),
                    self.cfg.update_interval.label()
                ))
                .size(12.5)
                .color(theme::TEXT_MUTED),
            );
            ui.add_space(8.0);

            let mut interval_changed = false;
            ui.horizontal_wrapped(|ui| {
                interval_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Off, "Off (manual)")
                    .changed();
                interval_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::OnStartup, "On startup")
                    .changed();
                interval_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Hourly, "Hourly")
                    .changed();
                interval_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Daily, "Daily")
                    .changed();
                interval_changed |= ui
                    .radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Weekly, "Weekly")
                    .changed();
                let custom_h = self.cfg.custom_update_hours.clamp(1, 720);
                let is_custom = matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_));
                if ui.radio(is_custom, "Custom (hours)").clicked() {
                    self.cfg.update_interval = UpdateCheckInterval::CustomHours(custom_h);
                    interval_changed = true;
                }
            });

            if matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_)) {
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    ui.label("Check every (hours, 1–720):");
                    if ui
                        .add(egui::DragValue::new(&mut self.cfg.custom_update_hours).range(1..=720))
                        .changed()
                    {
                        self.cfg.update_interval =
                            UpdateCheckInterval::CustomHours(self.cfg.custom_update_hours.clamp(1, 720));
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

            ui.add_space(10.0);
            if theme::accent_button(ui, "Check for updates now", theme::VIOLET).clicked() {
                let http_c = self.http.clone();
                let info_c = Arc::clone(&self.update_info);
                let banner_c = Arc::clone(&self.status_banner);
                self.rt.spawn(async move {
                    match updater::check_for_updates(&http_c).await {
                        Ok(res) => {
                            if !res.has_update {
                                if let Ok(mut b) = banner_c.lock() {
                                    *b = Some((theme::GREEN, format!("You are up to date (v{}).", res.current)));
                                }
                            }
                            if let Ok(mut i) = info_c.lock() {
                                *i = Some(res);
                            }
                        }
                        Err(err) => {
                            if let Ok(mut b) = banner_c.lock() {
                                *b = Some((theme::RED, format!("Update check failed: {err}")));
                            }
                        }
                    }
                });
            }
        });
    }
}

fn main() -> eframe::Result<()> {
    let (icon_rgba, icon_w, icon_h) = build_app_rgba_icon();
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([920.0, 620.0])
            .with_min_inner_size([680.0, 460.0])
            .with_icon(Arc::new(egui::IconData {
                rgba: icon_rgba,
                width: icon_w,
                height: icon_h,
            })),
        ..Default::default()
    };
    eframe::run_native(
        "Open Workspace Desktop",
        options,
        Box::new(|cc| Ok(Box::new(OpenWorkspaceDesktopApp::new(cc)))),
    )
}

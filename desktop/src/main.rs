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
    Home,
    Activity,
    Notifications,
    Settings,
}

struct OpenWorkspaceDesktopApp {
    rt: tokio::runtime::Runtime,
    http: Client,
    cfg: DesktopConfig,
    tab: Tab,
    search_query: String,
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
        let status_banner: Arc<Mutex<Option<(Color32, String)>>> = Arc::new(Mutex::new(None));

        // Background update scheduler
        {
            let http_c = http.clone();
            let interval_c = Arc::clone(&update_interval_shared);
            let dnd_c = Arc::clone(&dnd_shared);
            let info_c = Arc::clone(&update_info);
            let ctx_c = cc.egui_ctx.clone();
            rt.spawn(async move {
                updater::run_update_scheduler(http_c, interval_c, dnd_c, info_c).await;
                ctx_c.request_repaint();
            });
        }

        // Realtime WebSocket notifications + Auto-mount Network Drive on startup
        for acc in &cfg.accounts {
            if !acc.enabled {
                continue;
            }
            let acc_clone = acc.clone();
            let dnd_c = Arc::clone(&dnd_shared);
            let notif_c = Arc::clone(&notifications);
            rt.spawn(async move {
                notifications::run_realtime_listener(acc_clone, dnd_c, notif_c).await;
            });

            if acc.sync_mode == SyncMode::WebDavStream && !cfg.sync_paused {
                let acc_mount = acc.clone();
                let acc_id = acc.id.clone();
                let statuses_c = Arc::clone(&sync_statuses);
                let ctx_c = cc.egui_ctx.clone();
                rt.spawn(async move {
                    let res = tokio::task::spawn_blocking(move || sync::mount_webdav_drive(&acc_mount)).await;
                    if let Ok(mount_res) = res {
                        let detail = match mount_res {
                            Ok(msg) => msg,
                            Err(err) => err,
                        };
                        if let Ok(mut map) = statuses_c.lock() {
                            map.insert(
                                acc_id,
                                SyncStatus {
                                    last_sync: chrono::Local::now().format("%H:%M").to_string(),
                                    detail,
                                    ..Default::default()
                                },
                            );
                        }
                        ctx_c.request_repaint();
                    }
                });
            }
        }

        let tray = TrayController::try_new(cc.egui_ctx.clone());

        Self {
            rt,
            http,
            cfg,
            tab: Tab::Home,
            search_query: String::new(),
            new_server_url: "https://workspace.emptypockets.eu".to_string(),
            auth_busy: Arc::new(Mutex::new(false)),
            status_banner,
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

    fn open_primary_drive_folder(&self) {
        let Some(acc) = self.cfg.accounts.first() else {
            self.set_banner(theme::AMBER, "Connect an account in Settings first.");
            return;
        };
        match acc.sync_mode {
            SyncMode::WebDavStream => {
                let letter = acc.drive_letter.trim().trim_end_matches(':');
                let drive_root = format!("{letter}:\\");
                if std::path::Path::new(&drive_root).exists() {
                    let _ = open::that(&drive_root);
                } else {
                    match sync::mount_webdav_drive(acc) {
                        Ok(msg) => self.set_banner(theme::GREEN, msg),
                        Err(err) => self.set_banner(theme::RED, err),
                    }
                }
            }
            SyncMode::Mirror => {
                let _ = std::fs::create_dir_all(&acc.local_dir);
                let _ = open::that(&acc.local_dir);
            }
        }
    }

    fn trigger_sync_all(&self, ctx: &egui::Context) {
        if self.cfg.sync_paused {
            self.set_banner(theme::AMBER, "Sync is paused. Click Resume in the top bar.");
            return;
        }
        for acc in &self.cfg.accounts {
            let acc_c = acc.clone();
            let http_c = self.http.clone();
            let map_c = Arc::clone(&self.sync_statuses);
            let ctx_c = ctx.clone();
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
                ctx_c.request_repaint();
            });
        }
    }

    fn start_browser_login(&self, ctx: &egui::Context) {
        let server = self.new_server_url.trim().to_string();
        let busy = Arc::clone(&self.auth_busy);
        let banner = Arc::clone(&self.status_banner);
        let pending = Arc::clone(&self.pending_account);
        let dnd_c = Arc::clone(&self.dnd_shared);
        let notif_c = Arc::clone(&self.notifications);
        let ctx_c = ctx.clone();

        if let Ok(mut b) = busy.lock() {
            if *b {
                return;
            }
            *b = true;
        }
        if let Ok(mut s) = banner.lock() {
            *s = Some((
                theme::BLUE,
                "Opened browser for sign-in (Authentik SSO / Passkey / password)…".to_string(),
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
                            *s = Some((theme::GREEN, format!("Connected {}!", res.email)));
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
            ctx_c.request_repaint();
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
            Some(t) => t.take_actions(),
            None => Vec::new(),
        };
        for action in actions {
            match action {
                TrayAction::ShowWindow => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                }
                TrayAction::SyncNow => {
                    self.trigger_sync_all(ctx);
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

        // Minimize to System Tray instead of quitting when clicking X
        if ctx.input(|i| i.viewport().close_requested()) && !self.allow_exit && self.tray.is_some() {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
        }

        // Absorb newly connected account from browser login
        if let Ok(mut p) = self.pending_account.lock() {
            if let Some(acc) = p.take() {
                let acc_for_mount = acc.clone();
                self.cfg.accounts.retain(|a| a.id != acc.id);
                self.cfg.accounts.push(acc);
                let _ = save_config(&self.cfg);
                if acc_for_mount.sync_mode == SyncMode::WebDavStream {
                    match sync::mount_webdav_drive(&acc_for_mount) {
                        Ok(msg) => self.set_banner(theme::GREEN, msg),
                        Err(err) => self.set_banner(theme::AMBER, err),
                    }
                }
                self.trigger_sync_all(ctx);
            }
        }

        let unread_count = self.notifications.lock().map(|v| v.len()).unwrap_or(0);
        let primary_account = self.cfg.accounts.first().cloned();

        // 1. TOP BAR (Google Drive for Desktop style: Brand + Search pill + Pause + Settings + Avatar)
        egui::TopBottomPanel::top("drive_top_bar")
            .exact_height(64.0)
            .frame(egui::Frame::none().fill(theme::BG_SHELL).inner_margin(Margin::symmetric(20.0, 12.0)))
            .show(ctx, |ui| {
                ui.horizontal_centered(|ui| {
                    // 4-color Drive brand
                    for c in [theme::BLUE_SOLID, theme::GREEN_SOLID, theme::AMBER, theme::RED] {
                        let (rect, _) = ui.allocate_exact_size(Vec2::splat(7.0), egui::Sense::hover());
                        ui.painter().circle_filled(rect.center(), 3.5, c);
                    }
                    ui.add_space(4.0);
                    ui.label(RichText::new("OpenDrive").size(20.0).color(theme::TEXT_PRIMARY));
                    ui.add_space(40.0);

                    // Rounded Search pill
                    egui::Frame::none()
                        .fill(theme::BG_CARD)
                        .rounding(Rounding::same(22.0))
                        .inner_margin(Margin::symmetric(14.0, 6.0))
                        .show(ui, |ui| {
                            let search_edit = ui.add(
                                egui::TextEdit::singleline(&mut self.search_query)
                                    .desired_width(320.0)
                                    .frame(false)
                                    .hint_text("Search in OpenDrive"),
                            );
                            if search_edit.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
                                if let Some(acc) = &primary_account {
                                    let q = urlencoding::encode(self.search_query.trim());
                                    let _ = open::that(format!("{}/drive?q={q}", acc.server_url));
                                }
                            }
                        });

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        // Account Avatar Circle -> opens Settings/Accounts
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
                        let avatar_btn = egui::Button::new(RichText::new(initials).color(Color32::WHITE).strong().size(12.5))
                            .fill(theme::BLUE_SOLID)
                            .stroke(Stroke::NONE)
                            .rounding(Rounding::same(16.0))
                            .min_size(Vec2::splat(32.0));
                        if ui.add(avatar_btn).on_hover_text("Accounts & Settings").clicked() {
                            self.tab = Tab::Settings;
                        }

                        // Settings gear button
                        let settings_active = self.tab == Tab::Settings;
                        let gear_btn = egui::Button::new(
                            RichText::new("Settings")
                                .color(if settings_active { theme::NAV_ACTIVE_FG } else { theme::TEXT_PRIMARY })
                                .size(12.5),
                        )
                        .fill(if settings_active { theme::NAV_ACTIVE_BG } else { theme::BG_CARD })
                        .stroke(Stroke::NONE)
                        .rounding(Rounding::same(16.0));
                        if ui.add(gear_btn).clicked() {
                            self.tab = Tab::Settings;
                        }

                        // Pause / Resume button
                        let pause_label = if self.cfg.sync_paused { "Resume" } else { "Pause" };
                        let pause_btn = egui::Button::new(
                            RichText::new(pause_label)
                                .color(if self.cfg.sync_paused { theme::AMBER } else { theme::TEXT_PRIMARY })
                                .size(12.5),
                        )
                        .fill(theme::BG_CARD)
                        .stroke(Stroke::NONE)
                        .rounding(Rounding::same(16.0));
                        if ui.add(pause_btn).clicked() {
                            self.cfg.sync_paused = !self.cfg.sync_paused;
                            let _ = save_config(&self.cfg);
                        }
                    });
                });
            });

        // 2. LEFT SIDEBAR (Google Drive for Desktop: "Open Drive folder" + Home / Activity / Notifications)
        egui::SidePanel::left("drive_left_nav")
            .resizable(false)
            .exact_width(230.0)
            .frame(egui::Frame::none().fill(theme::BG_SHELL).inner_margin(Margin::symmetric(16.0, 8.0)))
            .show(ctx, |ui| {
                // Elevated "Open Drive folder" button
                let open_btn = egui::Button::new(
                    RichText::new("  Open Drive folder")
                        .color(theme::TEXT_PRIMARY)
                        .size(14.0)
                        .strong(),
                )
                .fill(theme::BG_ELEVATED)
                .stroke(Stroke::new(1.0, theme::BORDER_SUBTLE))
                .rounding(Rounding::same(16.0))
                .min_size(Vec2::new(ui.available_width(), 48.0));
                if ui.add(open_btn).clicked() {
                    self.open_primary_drive_folder();
                }

                ui.add_space(16.0);

                for (tab_id, label) in [
                    (Tab::Home, "Home"),
                    (Tab::Activity, "Sync activity"),
                    (Tab::Notifications, "Notifications"),
                ] {
                    let active = self.tab == tab_id;
                    let text = if tab_id == Tab::Notifications && unread_count > 0 {
                        format!("{label}  ({unread_count})")
                    } else {
                        label.to_string()
                    };
                    let btn = egui::Button::new(
                        RichText::new(text)
                            .color(if active { theme::NAV_ACTIVE_FG } else { theme::TEXT_PRIMARY })
                            .size(13.5),
                    )
                    .fill(if active { theme::NAV_ACTIVE_BG } else { Color32::TRANSPARENT })
                    .stroke(Stroke::NONE)
                    .rounding(Rounding::same(18.0))
                    .min_size(Vec2::new(ui.available_width(), 38.0));
                    if ui.add(btn).clicked() {
                        self.tab = tab_id;
                    }
                }
            });

        // 3. CENTRAL PANEL
        egui::CentralPanel::default()
            .frame(egui::Frame::none().fill(theme::BG_SHELL).inner_margin(Margin {
                left: 6.0,
                right: 20.0,
                top: 8.0,
                bottom: 20.0,
            }))
            .show(ctx, |ui| {
                // Dismissible status banner
                let banner_snapshot = self.status_banner.lock().ok().and_then(|b| b.clone());
                if let Some((color, msg)) = banner_snapshot {
                    egui::Frame::none()
                        .fill(Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 28))
                        .stroke(Stroke::new(1.0, Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 120)))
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
                    ui.add_space(10.0);
                }

                // Update banner
                let update_snapshot = self.update_info.lock().ok().and_then(|u| u.clone());
                if let Some(u) = update_snapshot {
                    if u.has_update {
                        egui::Frame::none()
                            .fill(Color32::from_rgba_unmultiplied(52, 168, 83, 28))
                            .stroke(Stroke::new(1.0, theme::GREEN_SOLID))
                            .rounding(Rounding::same(12.0))
                            .inner_margin(Margin::symmetric(14.0, 10.0))
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(format!("Update v{} available!", u.latest)).color(theme::GREEN).strong());
                                    if theme::accent_pill_button(ui, "Download installer", theme::GREEN_SOLID).clicked() {
                                        let _ = open::that(&u.download_url);
                                    }
                                });
                            });
                        ui.add_space(10.0);
                    }
                }

                egui::ScrollArea::vertical().show(ui, |ui| match self.tab {
                    Tab::Home => self.render_home(ui, ctx, primary_account.as_ref()),
                    Tab::Activity => self.render_activity(ui, ctx),
                    Tab::Notifications => self.render_notifications(ui),
                    Tab::Settings => self.render_settings(ui, ctx),
                });
            });
    }
}

impl OpenWorkspaceDesktopApp {
    fn render_home(&mut self, ui: &mut egui::Ui, ctx: &egui::Context, primary: Option<&AccountConfig>) {
        if primary.is_none() {
            theme::bento_card().show(ui, |ui| {
                ui.label(RichText::new("Connect OpenWorkspace").size(20.0).strong());
                ui.add_space(6.0);
                ui.label(
                    RichText::new("Sign in with Authentik SSO, Passkey, or password to mount Drive as a network drive (W:) and receive live notifications.")
                        .color(theme::TEXT_MUTED),
                );
                ui.add_space(12.0);
                if theme::accent_pill_button(ui, "Connect your account", theme::BLUE_SOLID).clicked() {
                    self.tab = Tab::Settings;
                }
            });
            return;
        }
        let acc = primary.unwrap();
        let status_opt = self.sync_statuses.lock().ok().and_then(|m| m.get(&acc.id).cloned());
        let notif_count = self.notifications.lock().map(|v| v.len()).unwrap_or(0);

        ui.columns(2, |cols| {
            // LEFT COLUMN: Sync status + Workspace Apps + Shared with me
            cols[0].vertical(|ui| {
                // Card 1: Sync Status
                theme::bento_card().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("Sync status").size(18.0).strong());
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if self.cfg.sync_paused {
                                theme::pill_badge(ui, "Paused", theme::AMBER);
                            } else {
                                theme::pill_badge(ui, "Up to date", theme::GREEN);
                            }
                        });
                    });
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(
                            status_opt
                                .as_ref()
                                .map(|s| s.detail.as_str())
                                .unwrap_or("Your files are up to date"),
                        )
                        .size(13.5)
                        .color(theme::TEXT_PRIMARY),
                    );
                    ui.label(
                        RichText::new(match acc.sync_mode {
                            SyncMode::WebDavStream => format!("Network drive {}: · {}", acc.drive_letter, acc.server_url),
                            SyncMode::Mirror => format!("Offline folder · {}", acc.local_dir),
                        })
                        .size(12.0)
                        .color(theme::TEXT_MUTED),
                    );
                    ui.add_space(10.0);
                    ui.horizontal(|ui| {
                        if acc.sync_mode == SyncMode::WebDavStream {
                            if theme::outline_pill_button(ui, &format!("Mount {}:", acc.drive_letter)).clicked() {
                                match sync::mount_webdav_drive(acc) {
                                    Ok(msg) => self.set_banner(theme::GREEN, msg),
                                    Err(err) => self.set_banner(theme::RED, err),
                                }
                            }
                        } else if theme::outline_pill_button(ui, "Sync now").clicked() {
                            self.trigger_sync_all(ctx);
                        }
                        if theme::outline_pill_button(ui, "View activity").clicked() {
                            self.tab = Tab::Activity;
                        }
                    });
                });

                ui.add_space(14.0);

                // Card 2: Workspace Apps
                theme::bento_card().show(ui, |ui| {
                    ui.label(RichText::new("OpenWorkspace Apps").size(18.0).strong());
                    ui.add_space(4.0);
                    ui.label(
                        RichText::new("Open your self-hosted tools in one click")
                            .size(12.5)
                            .color(theme::TEXT_MUTED),
                    );
                    ui.add_space(10.0);
                    let base = acc.server_url.trim_end_matches('/');
                    ui.horizontal_wrapped(|ui| {
                        for (label, path, color) in [
                            ("OpenMail", "/inbox", theme::RED),
                            ("OpenDocs", "/docs", theme::BLUE_SOLID),
                            ("OpenSheets", "/sheets", theme::GREEN_SOLID),
                            ("OpenSlides", "/slides", theme::AMBER),
                            ("OpenKeep", "/keep", theme::AMBER),
                            ("OpenChat", "/chat", theme::CYAN),
                            ("OpenMeet", "/meet", theme::GREEN_SOLID),
                            ("OpenForms", "/forms", theme::VIOLET),
                        ] {
                            let btn = egui::Button::new(RichText::new(label).color(Color32::WHITE).strong().size(12.0))
                                .fill(color)
                                .stroke(Stroke::NONE)
                                .rounding(Rounding::same(16.0));
                            if ui.add(btn).clicked() {
                                let _ = open::that(format!("{base}{path}"));
                            }
                        }
                    });
                });

                ui.add_space(14.0);

                // Card 3: Shared with me
                theme::bento_card().show(ui, |ui| {
                    ui.label(RichText::new("Shared with you").size(18.0).strong());
                    ui.add_space(4.0);
                    ui.label(
                        RichText::new("Keep track of files and Shared Drives colleagues share with you.")
                            .size(12.5)
                            .color(theme::TEXT_MUTED),
                    );
                    ui.add_space(10.0);
                    if theme::outline_pill_button(ui, "View all").clicked() {
                        let _ = open::that(format!("{}/drive", acc.server_url.trim_end_matches('/')));
                    }
                });
            });

            // RIGHT COLUMN: Notifications summary + Quick links
            cols[1].vertical(|ui| {
                theme::bento_card().show(ui, |ui| {
                    if notif_count == 0 {
                        ui.label(RichText::new("You're all caught up.").size(18.0).strong());
                        ui.add_space(4.0);
                        ui.label(
                            RichText::new("Notifications from Mail, Chat, Calendar, Tasks, Drive, and Forms appear here.")
                                .size(12.5)
                                .color(theme::TEXT_MUTED),
                        );
                    } else {
                        ui.label(RichText::new(format!("{notif_count} new notifications")).size(18.0).strong());
                        ui.add_space(6.0);
                        if let Ok(list) = self.notifications.lock() {
                            for item in list.iter().take(3) {
                                ui.label(RichText::new(format!("• [{}] {}", item.category, item.title)).size(12.5));
                            }
                        }
                        ui.add_space(8.0);
                        if theme::outline_pill_button(ui, "Open notifications").clicked() {
                            self.tab = Tab::Notifications;
                        }
                    }
                });

                ui.add_space(18.0);
                ui.label(RichText::new("Quick links").size(15.0).strong());
                ui.add_space(8.0);

                if theme::outline_pill_button(ui, "+ Add account or change sync mode").clicked() {
                    self.tab = Tab::Settings;
                }
                if theme::outline_pill_button(ui, "Open Drive on the web").clicked() {
                    let _ = open::that(format!("{}/drive", acc.server_url.trim_end_matches('/')));
                }
                if acc.sync_mode == SyncMode::WebDavStream {
                    if theme::outline_pill_button(ui, &format!("Unmount Network Drive ({}:)", acc.drive_letter)).clicked() {
                        match sync::unmount_webdav_drive(acc) {
                            Ok(msg) => self.set_banner(theme::AMBER, msg),
                            Err(err) => self.set_banner(theme::RED, err),
                        }
                    }
                }
                if theme::outline_pill_button(ui, "Check for Desktop updates").clicked() {
                    self.tab = Tab::Settings;
                }
            });
        });
    }

    fn render_activity(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        theme::dark_panel_card().show(ui, |ui| {
            ui.set_min_height(460.0);
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new(if self.cfg.sync_paused { "Sync paused" } else { "Up to date" })
                        .size(22.0)
                        .strong()
                        .color(if self.cfg.sync_paused { theme::AMBER } else { theme::GREEN }),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if theme::outline_pill_button(ui, "Sync now").clicked() {
                        self.trigger_sync_all(ctx);
                    }
                });
            });

            let statuses = self.sync_statuses.lock().ok();
            let last_sync = statuses
                .as_ref()
                .and_then(|m| m.values().next())
                .map(|s| s.last_sync.clone())
                .unwrap_or_else(|| "Ready".to_string());
            ui.label(RichText::new(format!("Last checked: {last_sync}")).size(12.5).color(theme::TEXT_MUTED));
            ui.add_space(16.0);

            // Table header: Name | File size | Status
            ui.columns(3, |cols| {
                cols[0].label(RichText::new("Name").size(12.0).color(theme::TEXT_MUTED));
                cols[1].label(RichText::new("File size").size(12.0).color(theme::TEXT_MUTED));
                cols[2].label(RichText::new("Status").size(12.0).color(theme::TEXT_MUTED));
            });
            ui.separator();

            let mut all_items = Vec::new();
            if let Some(map) = statuses.as_ref() {
                for st in map.values() {
                    all_items.extend(st.recent_items.clone());
                }
            }

            if all_items.is_empty() {
                ui.add_space(90.0);
                ui.vertical_centered(|ui| {
                    ui.label(RichText::new("No recent file transfers").size(15.0).strong());
                    ui.label(
                        RichText::new("Activities involving your files and folders will appear here.")
                            .size(12.5)
                            .color(theme::TEXT_MUTED),
                    );
                });
            } else {
                for item in all_items {
                    ui.columns(3, |cols| {
                        cols[0].label(RichText::new(&item.name).size(13.0));
                        cols[1].label(RichText::new(&item.size_label).size(12.5).color(theme::TEXT_MUTED));
                        cols[2].label(RichText::new(&item.status).size(12.5).color(theme::GREEN));
                    });
                    ui.add_space(4.0);
                }
            }
        });
    }

    fn render_notifications(&mut self, ui: &mut egui::Ui) {
        theme::dark_panel_card().show(ui, |ui| {
            ui.set_min_height(460.0);
            ui.horizontal(|ui| {
                ui.label(RichText::new("Notifications").size(22.0).strong());
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if theme::outline_pill_button(ui, "Clear all").clicked() {
                        if let Ok(mut list) = self.notifications.lock() {
                            list.clear();
                        }
                    }
                    if ui.checkbox(&mut self.cfg.dnd, "Do Not Disturb").changed() {
                        if let Ok(mut d) = self.dnd_shared.lock() {
                            *d = self.cfg.dnd;
                        }
                        let _ = save_config(&self.cfg);
                    }
                });
            });
            ui.add_space(14.0);

            if let Ok(list) = self.notifications.lock() {
                if list.is_empty() {
                    ui.add_space(110.0);
                    ui.vertical_centered(|ui| {
                        ui.label(RichText::new("You're all caught up.").size(16.0).strong());
                        ui.add_space(4.0);
                        ui.label(
                            RichText::new("Items that need your attention from Mail, Chat, Drive, Calendar, Tasks, and Forms appear here.")
                                .size(12.5)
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
                        theme::bento_card().show(ui, |ui| {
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
        });
    }

    fn render_settings(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        ui.label(RichText::new("Settings & Accounts").size(22.0).strong());
        ui.add_space(12.0);

        // Add account card
        theme::bento_card().show(ui, |ui| {
            ui.label(RichText::new("Connect OpenWorkspace Account").size(15.0).strong());
            ui.label(
                RichText::new("Supports Authentik SSO, Passkeys, and passwords. Stores token in OS Keychain + encrypted fallback.")
                    .size(12.0)
                    .color(theme::TEXT_MUTED),
            );
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.new_server_url).desired_width(340.0));
                let is_busy = *self.auth_busy.lock().unwrap_or_else(|e| e.into_inner());
                ui.add_enabled_ui(!is_busy, |ui| {
                    if theme::accent_pill_button(ui, "Sign in via Browser", theme::BLUE_SOLID).clicked() {
                        self.start_browser_login(ctx);
                    }
                });
            });
        });
        ui.add_space(12.0);

        let mut remove_id: Option<String> = None;
        let mut changed = false;
        let mut mount_req: Option<AccountConfig> = None;

        for acc in &mut self.cfg.accounts {
            theme::bento_card().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(&acc.name).size(15.0).strong());
                    ui.label(RichText::new(&acc.email).color(theme::TEXT_MUTED));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if theme::outline_pill_button(ui, "Remove").clicked() {
                            remove_id = Some(acc.id.clone());
                        }
                    });
                });
                ui.add_space(6.0);
                ui.horizontal(|ui| {
                    ui.label("Drive mode:");
                    changed |= ui.radio_value(&mut acc.sync_mode, SyncMode::WebDavStream, "Network Drive (WebDAV)").changed();
                    changed |= ui.radio_value(&mut acc.sync_mode, SyncMode::Mirror, "Offline Folder (Mirror)").changed();
                });

                if acc.sync_mode == SyncMode::WebDavStream {
                    ui.horizontal(|ui| {
                        ui.label("Drive letter:");
                        changed |= ui.add(egui::TextEdit::singleline(&mut acc.drive_letter).desired_width(36.0)).changed();
                        if theme::accent_pill_button(ui, "Mount now", theme::BLUE_SOLID).clicked() {
                            mount_req = Some(acc.clone());
                        }
                    });
                } else {
                    ui.horizontal(|ui| {
                        ui.label("Local folder:");
                        changed |= ui.add(egui::TextEdit::singleline(&mut acc.local_dir).desired_width(340.0)).changed();
                    });
                }

                ui.add_space(4.0);
                ui.horizontal_wrapped(|ui| {
                    ui.label("Notify:");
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

        // Startup & Update schedule
        theme::bento_card().show(ui, |ui| {
            ui.label(RichText::new("Startup & Automatic Updates").size(15.0).strong());
            ui.add_space(6.0);
            if ui.checkbox(&mut self.cfg.autostart, "Start OpenWorkspace Desktop at login").changed() {
                self.apply_autostart();
                let _ = save_config(&self.cfg);
            }
            ui.add_space(6.0);
            ui.label(
                RichText::new(format!(
                    "Version v{} · Update check: {}",
                    env!("CARGO_PKG_VERSION"),
                    self.cfg.update_interval.label()
                ))
                .size(12.5)
                .color(theme::TEXT_MUTED),
            );
            let mut iv_changed = false;
            ui.horizontal_wrapped(|ui| {
                iv_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Off, "Off").changed();
                iv_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::OnStartup, "On startup").changed();
                iv_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Hourly, "Hourly").changed();
                iv_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Daily, "Daily").changed();
                iv_changed |= ui.radio_value(&mut self.cfg.update_interval, UpdateCheckInterval::Weekly, "Weekly").changed();
                let custom_h = self.cfg.custom_update_hours.clamp(1, 720);
                let is_custom = matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_));
                if ui.radio(is_custom, "Custom (hours)").clicked() {
                    self.cfg.update_interval = UpdateCheckInterval::CustomHours(custom_h);
                    iv_changed = true;
                }
            });
            if matches!(self.cfg.update_interval, UpdateCheckInterval::CustomHours(_)) {
                ui.horizontal(|ui| {
                    ui.label("Hours (1–720):");
                    if ui.add(egui::DragValue::new(&mut self.cfg.custom_update_hours).range(1..=720)).changed() {
                        self.cfg.update_interval = UpdateCheckInterval::CustomHours(self.cfg.custom_update_hours.clamp(1, 720));
                        iv_changed = true;
                    }
                });
            }
            if iv_changed {
                if let Ok(mut iv) = self.update_interval_shared.lock() {
                    *iv = self.cfg.update_interval;
                }
                let _ = save_config(&self.cfg);
            }
            ui.add_space(8.0);
            if theme::outline_pill_button(ui, "Check for updates now").clicked() {
                let http_c = self.http.clone();
                let info_c = Arc::clone(&self.update_info);
                let banner_c = Arc::clone(&self.status_banner);
                let ctx_c = ctx.clone();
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
                    ctx_c.request_repaint();
                });
            }
        });
    }
}

fn main() -> eframe::Result<()> {
    let (icon_rgba, icon_w, icon_h) = build_app_rgba_icon();
    let options = eframe::NativeOptions {
        renderer: eframe::Renderer::Wgpu,
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([960.0, 640.0])
            .with_min_inner_size([720.0, 480.0])
            .with_icon(Arc::new(egui::IconData {
                rgba: icon_rgba,
                width: icon_w,
                height: icon_h,
            })),
        ..Default::default()
    };
    eframe::run_native(
        "OpenWorkspace Drive",
        options,
        Box::new(|cc| Ok(Box::new(OpenWorkspaceDesktopApp::new(cc)))),
    )
}

use eframe::egui;
use std::sync::{Arc, Mutex};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

pub enum TrayAction {
    ShowWindow,
    SyncNow,
    TogglePause,
    ToggleDnd,
    Quit,
}

pub struct TrayController {
    _tray: TrayIcon,
    queue: Arc<Mutex<Vec<TrayAction>>>,
}

/// Generates a crisp 32x32 RGBA 4-color Open Workspace icon in memory.
pub fn build_app_rgba_icon() -> (Vec<u8>, u32, u32) {
    let size = 32u32;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let idx = ((y * size + x) * 4) as usize;
            let dx = (x as f32 - 15.5).abs();
            let dy = (y as f32 - 15.5).abs();
            let inside = dx <= 14.0 && dy <= 14.0 && !(dx > 10.0 && dy > 10.0 && (dx - 10.0).hypot(dy - 10.0) > 4.0);
            if !inside {
                continue;
            }
            let (r, g, b, a) = if x >= 4 && x <= 14 && y >= 4 && y <= 14 {
                (66, 133, 244, 255)
            } else if x >= 17 && x <= 27 && y >= 4 && y <= 14 {
                (52, 168, 83, 255)
            } else if x >= 4 && x <= 14 && y >= 17 && y <= 27 {
                (251, 188, 5, 255)
            } else if x >= 17 && x <= 27 && y >= 17 && y <= 27 {
                (234, 67, 53, 255)
            } else {
                (24, 25, 28, 255)
            };
            rgba[idx] = r;
            rgba[idx + 1] = g;
            rgba[idx + 2] = b;
            rgba[idx + 3] = a;
        }
    }
    (rgba, size, size)
}

impl TrayController {
    pub fn try_new(ctx: egui::Context) -> Option<Self> {
        let (rgba, w, h) = build_app_rgba_icon();
        let icon = Icon::from_rgba(rgba, w, h).ok()?;

        let menu = Menu::new();
        let item_show = MenuItem::new("Open OpenWorkspace", true, None);
        let item_sync = MenuItem::new("Sync OpenDrive now", true, None);
        let item_pause = MenuItem::new("Pause / Resume sync", true, None);
        let item_dnd = MenuItem::new("Toggle Do Not Disturb", true, None);
        let item_quit = MenuItem::new("Quit OpenWorkspace Desktop", true, None);

        let id_show = item_show.id().clone();
        let id_sync = item_sync.id().clone();
        let id_pause = item_pause.id().clone();
        let id_dnd = item_dnd.id().clone();
        let id_quit = item_quit.id().clone();

        let _ = menu.append(&item_show);
        let _ = menu.append(&PredefinedMenuItem::separator());
        let _ = menu.append(&item_sync);
        let _ = menu.append(&item_pause);
        let _ = menu.append(&item_dnd);
        let _ = menu.append(&PredefinedMenuItem::separator());
        let _ = menu.append(&item_quit);

        let tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("OpenWorkspace Desktop — OpenDrive & Notifications")
            .with_icon(icon)
            .build()
            .ok()?;

        let queue = Arc::new(Mutex::new(Vec::new()));

        // Event-driven handlers wake up egui ONLY when a tray event arrives (0 idle repaints -> zero flicker!)
        let q_menu = Arc::clone(&queue);
        let ctx_menu = ctx.clone();
        MenuEvent::set_event_handler(Some(move |ev: MenuEvent| {
            let action = if ev.id == id_show {
                Some(TrayAction::ShowWindow)
            } else if ev.id == id_sync {
                Some(TrayAction::SyncNow)
            } else if ev.id == id_pause {
                Some(TrayAction::TogglePause)
            } else if ev.id == id_dnd {
                Some(TrayAction::ToggleDnd)
            } else if ev.id == id_quit {
                Some(TrayAction::Quit)
            } else {
                None
            };
            if let Some(a) = action {
                if let Ok(mut q) = q_menu.lock() {
                    q.push(a);
                }
                ctx_menu.request_repaint();
            }
        }));

        let q_icon = Arc::clone(&queue);
        TrayIconEvent::set_event_handler(Some(move |ev: TrayIconEvent| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = ev
            {
                if let Ok(mut q) = q_icon.lock() {
                    q.push(TrayAction::ShowWindow);
                }
                ctx.request_repaint();
            }
        }));

        Some(Self { _tray: tray, queue })
    }

    pub fn take_actions(&self) -> Vec<TrayAction> {
        self.queue
            .lock()
            .map(|mut q| std::mem::take(&mut *q))
            .unwrap_or_default()
    }
}

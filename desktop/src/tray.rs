use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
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
    id_show: MenuId,
    id_sync: MenuId,
    id_pause: MenuId,
    id_dnd: MenuId,
    id_quit: MenuId,
}

/// Generates a crisp 32x32 RGBA 4-color Open Workspace icon in memory (no external PNG files needed).
pub fn build_app_rgba_icon() -> (Vec<u8>, u32, u32) {
    let size = 32u32;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let idx = ((y * size + x) * 4) as usize;
            // Rounded square mask
            let dx = (x as f32 - 15.5).abs();
            let dy = (y as f32 - 15.5).abs();
            let inside = dx <= 14.0 && dy <= 14.0 && !(dx > 10.0 && dy > 10.0 && (dx - 10.0).hypot(dy - 10.0) > 4.0);
            if !inside {
                continue;
            }
            // Inner dark background with 4 Google Workspace colored tiles
            let (r, g, b, a) = if x >= 4 && x <= 14 && y >= 4 && y <= 14 {
                (66, 133, 244, 255) // Google Blue
            } else if x >= 17 && x <= 27 && y >= 4 && y <= 14 {
                (52, 168, 83, 255) // Google Green
            } else if x >= 4 && x <= 14 && y >= 17 && y <= 27 {
                (251, 188, 5, 255) // Google Amber
            } else if x >= 17 && x <= 27 && y >= 17 && y <= 27 {
                (234, 67, 53, 255) // Google Red
            } else {
                (24, 25, 28, 255) // Dark frame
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
    pub fn try_new() -> Option<Self> {
        let (rgba, w, h) = build_app_rgba_icon();
        let icon = Icon::from_rgba(rgba, w, h).ok()?;

        let menu = Menu::new();
        let item_show = MenuItem::new("Open Open Workspace", true, None);
        let item_sync = MenuItem::new("Sync Drive now", true, None);
        let item_pause = MenuItem::new("Pause / Resume sync", true, None);
        let item_dnd = MenuItem::new("Toggle Do Not Disturb", true, None);
        let item_quit = MenuItem::new("Quit Open Workspace Desktop", true, None);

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
            .with_tooltip("Open Workspace Desktop — Drive & Notifications")
            .with_icon(icon)
            .build()
            .ok()?;

        Some(Self {
            _tray: tray,
            id_show,
            id_sync,
            id_pause,
            id_dnd,
            id_quit,
        })
    }

    pub fn poll_actions(&self) -> Vec<TrayAction> {
        let mut actions = Vec::new();
        while let Ok(ev) = MenuEvent::receiver().try_recv() {
            if ev.id == self.id_show {
                actions.push(TrayAction::ShowWindow);
            } else if ev.id == self.id_sync {
                actions.push(TrayAction::SyncNow);
            } else if ev.id == self.id_pause {
                actions.push(TrayAction::TogglePause);
            } else if ev.id == self.id_dnd {
                actions.push(TrayAction::ToggleDnd);
            } else if ev.id == self.id_quit {
                actions.push(TrayAction::Quit);
            }
        }
        while let Ok(ev) = TrayIconEvent::receiver().try_recv() {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = ev
            {
                actions.push(TrayAction::ShowWindow);
            }
        }
        actions
    }
}

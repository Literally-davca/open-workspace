use crate::platform;
use eframe::egui;
use std::sync::{Arc, Mutex};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
    item_pause: CheckMenuItem,
    item_dnd: CheckMenuItem,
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
            let inside = dx <= 14.0
                && dy <= 14.0
                && !(dx > 10.0 && dy > 10.0 && (dx - 10.0).hypot(dy - 10.0) > 4.0);
            if !inside {
                continue;
            }
            let (r, g, b, a) = if (4..=14).contains(&x) && (4..=14).contains(&y) {
                (66, 133, 244, 255)
            } else if (17..=27).contains(&x) && (4..=14).contains(&y) {
                (52, 168, 83, 255)
            } else if (4..=14).contains(&x) && (17..=27).contains(&y) {
                (251, 188, 5, 255)
            } else if (17..=27).contains(&x) && (17..=27).contains(&y) {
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
        let item_show = MenuItem::new("Otevřít Open Workspace", true, None);
        let item_sync = MenuItem::new("Synchronizovat nyní", true, None);
        let item_pause = CheckMenuItem::new("Pozastavit synchronizaci", true, false, None);
        let item_dnd = CheckMenuItem::new("Nerušit (vypnout oznámení)", true, false, None);
        let item_quit = MenuItem::new("Ukončit Open Workspace", true, None);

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
            // Left click opens the app (Google Drive for Desktop behaviour);
            // the menu is on right click. The crate default shows the menu
            // on left click too, which made the icon feel broken.
            .with_menu_on_left_click(false)
            .with_tooltip("Open Workspace — kliknutím otevřete aplikaci")
            .with_icon(icon)
            .build()
            .ok()?;

        let queue = Arc::new(Mutex::new(Vec::new()));

        // IMPORTANT: while the window is hidden in the tray, eframe/winit
        // does not run `App::update`, so actions that only sit in `queue`
        // waiting for the next frame would never be processed — that was
        // the "clicking Open in the tray does nothing" bug. ShowWindow (and
        // Quit, which must also work from the tray) are therefore acted on
        // immediately through Win32; the queued action then just re-syncs
        // egui state once frames resume.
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
                if a == TrayAction::ShowWindow || a == TrayAction::Quit {
                    // Quit also needs the window visible first, otherwise
                    // the close command is queued behind a hidden viewport
                    // and the app never exits.
                    platform::show_main_window();
                }
                if let Ok(mut q) = q_menu.lock() {
                    q.push(a);
                }
                ctx_menu.request_repaint();
            }
        }));

        let q_icon = Arc::clone(&queue);
        TrayIconEvent::set_event_handler(Some(move |ev: TrayIconEvent| {
            let open = matches!(
                ev,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            );
            if open {
                platform::show_main_window();
                if let Ok(mut q) = q_icon.lock() {
                    q.push(TrayAction::ShowWindow);
                }
                ctx.request_repaint();
            }
        }));

        Some(Self {
            _tray: tray,
            queue,
            item_pause,
            item_dnd,
        })
    }

    pub fn take_actions(&self) -> Vec<TrayAction> {
        self.queue
            .lock()
            .map(|mut q| std::mem::take(&mut *q))
            .unwrap_or_default()
    }

    /// Keeps the checkmarks in the tray menu in sync with app state, no
    /// matter whether the state changed from the tray or from the window.
    pub fn sync_state(&self, sync_paused: bool, dnd: bool) {
        if self.item_pause.is_checked() != sync_paused {
            self.item_pause.set_checked(sync_paused);
        }
        if self.item_dnd.is_checked() != dnd {
            self.item_dnd.set_checked(dnd);
        }
    }

    pub fn set_tooltip(&self, text: &str) {
        let _ = self._tray.set_tooltip(Some(text));
    }
}

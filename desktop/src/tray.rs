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

/// Raw 64x64 RGBA raster of the service logo (blue gradient rounded
/// square, four white tiles — same motif as `public/icons/apps/overview.svg`
/// and `desktop/assets/icon.png`). Regenerate with
/// `python3 desktop/assets/generate_icon.py`; embedded at compile time so
/// no image decoder dependency is needed.
static APP_ICON_RGBA: &[u8] = include_bytes!("../assets/icon-64.rgba");
const APP_ICON_SIZE: u32 = 64;

/// The app icon as `(rgba, width, height)`, for the tray icon and the
/// main window icon (`egui::IconData` in main.rs). 64x64 downscales
/// cleanly to tray (16/32) and taskbar sizes.
pub fn build_app_rgba_icon() -> (Vec<u8>, u32, u32) {
    debug_assert_eq!(
        APP_ICON_RGBA.len(),
        (APP_ICON_SIZE * APP_ICON_SIZE * 4) as usize
    );
    (APP_ICON_RGBA.to_vec(), APP_ICON_SIZE, APP_ICON_SIZE)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_icon_raster_matches_declared_size() {
        let (rgba, w, h) = build_app_rgba_icon();
        assert_eq!((w, h), (64, 64));
        assert_eq!(rgba.len(), (w * h * 4) as usize);
        // Transparent corner, opaque white top-left tile.
        assert_eq!(rgba[3], 0);
        let tile = ((23 * w + 23) * 4) as usize;
        assert_eq!(&rgba[tile..tile + 4], &[255, 255, 255, 255]);
    }
}


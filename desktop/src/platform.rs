//! Platform helpers, primarily for Windows:
//! - single-instance guard (named mutex on Windows, lock file elsewhere),
//! - activating/restoring the main window from outside the egui frame loop
//!   (tray clicks must work while the window is hidden in the tray, when
//!   eframe/winit does not call `App::update`),
//! - decoding output of Windows console tools (`net use`, …), which emit
//!   bytes in the OEM codepage (e.g. CP852 for Czech), not UTF-8.

/// Title of the main window. Must stay in sync with `eframe::run_native`.
pub const WINDOW_TITLE: &str = "OpenWorkspace Drive";

// ---------------------------------------------------------------------------
// Windows implementation (raw Win32 FFI, no extra dependency)
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod win {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicIsize, Ordering};

    pub type Hwnd = isize;

    const SW_RESTORE: i32 = 9;
    const SW_SHOW: i32 = 5;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const CP_OEMCP: u32 = 1;
    const CP_ACP: u32 = 0;

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class_name: *const u16, window_name: *const u16) -> Hwnd;
        fn ShowWindow(hwnd: Hwnd, cmd_show: i32) -> i32;
        fn IsIconic(hwnd: Hwnd) -> i32;
        fn IsWindowVisible(hwnd: Hwnd) -> i32;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
        fn BringWindowToTop(hwnd: Hwnd) -> i32;
        fn GetForegroundWindow() -> Hwnd;
        fn GetWindowThreadProcessId(hwnd: Hwnd, process_id: *mut u32) -> u32;
        fn AttachThreadInput(id_attach: u32, id_attach_to: u32, attach: i32) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            attrs: *const std::ffi::c_void,
            initial_owner: i32,
            name: *const u16,
        ) -> isize;
        fn GetLastError() -> u32;
        fn GetCurrentThreadId() -> u32;
        fn MultiByteToWideChar(
            code_page: u32,
            flags: u32,
            multi_byte: *const u8,
            multi_byte_len: i32,
            wide_char: *mut u16,
            wide_char_len: i32,
        ) -> i32;
        fn GetOEMCP() -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    static MUTEX_HANDLE: AtomicIsize = AtomicIsize::new(0);

    /// Tries to claim the single-instance mutex.
    /// Returns `true` if this process is the (only) running instance.
    pub fn try_acquire_single_instance() -> bool {
        let name = wide("Local\\OpenWorkspaceDesktop-SingleInstance-v1");
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            if handle == 0 {
                // If we cannot create the mutex at all, do not block startup.
                return true;
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(handle);
                return false;
            }
            // Keep the handle open for the whole process lifetime; Windows
            // releases the named mutex automatically when the process exits
            // (also after a crash), so there is no stale-lock problem.
            MUTEX_HANDLE.store(handle, Ordering::SeqCst);
            true
        }
    }

    /// Releases the single-instance mutex (used right before spawning the
    /// updated binary during self-update, so the new process can claim it).
    pub fn release_single_instance() {
        let handle = MUTEX_HANDLE.swap(0, Ordering::SeqCst);
        if handle != 0 {
            unsafe { CloseHandle(handle) };
        }
    }

    pub fn find_main_window() -> Option<Hwnd> {
        let title = wide(super::WINDOW_TITLE);
        let hwnd = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
        if hwnd == 0 {
            None
        } else {
            Some(hwnd)
        }
    }

    /// Shows, restores and focuses the main window directly through Win32.
    /// This works even while the window is hidden in the tray, where the
    /// egui frame loop is not running and viewport commands would sit in a
    /// queue nobody drains. Returns true if a window was found.
    pub fn show_main_window() -> bool {
        let Some(hwnd) = find_main_window() else {
            return false;
        };
        unsafe {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            } else if IsWindowVisible(hwnd) == 0 {
                ShowWindow(hwnd, SW_SHOW);
            }
            // SetForegroundWindow is restricted when another process owns
            // the foreground; temporarily attaching input queues is the
            // standard workaround used by tray applications.
            let foreground = GetForegroundWindow();
            let mut fg_pid = 0u32;
            let fg_thread = if foreground != 0 {
                GetWindowThreadProcessId(foreground, &mut fg_pid)
            } else {
                0
            };
            let our_thread = GetCurrentThreadId();
            let attached = fg_thread != 0 && fg_thread != our_thread && {
                AttachThreadInput(our_thread, fg_thread, 1) != 0
            };
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
            if attached {
                AttachThreadInput(our_thread, fg_thread, 0);
            }
        }
        true
    }

    /// Lets the already-running instance bring itself to the foreground when
    /// a second instance was launched (called by the second instance).
    pub fn activate_existing_instance() {
        // The first instance may still be starting (window not created yet),
        // so retry briefly before giving up.
        for _ in 0..30 {
            if show_main_window() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    /// Decodes bytes produced by a Windows console program. `net.exe` and
    /// friends write in the OEM codepage (CP852 on Czech Windows), so
    /// `String::from_utf8_lossy` turns diacritics into replacement chars.
    pub fn decode_console_bytes(bytes: &[u8]) -> String {
        if bytes.is_empty() {
            return String::new();
        }
        if let Ok(s) = std::str::from_utf8(bytes) {
            return s.to_string();
        }
        for code_page in [unsafe { GetOEMCP() }, CP_OEMCP, CP_ACP] {
            if code_page == 0 {
                continue;
            }
            let needed = unsafe {
                MultiByteToWideChar(
                    code_page,
                    0,
                    bytes.as_ptr(),
                    bytes.len() as i32,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if needed <= 0 {
                continue;
            }
            let mut wide_buf = vec![0u16; needed as usize];
            let written = unsafe {
                MultiByteToWideChar(
                    code_page,
                    0,
                    bytes.as_ptr(),
                    bytes.len() as i32,
                    wide_buf.as_mut_ptr(),
                    needed,
                )
            };
            if written > 0 {
                return String::from_utf16_lossy(&wide_buf[..written as usize]);
            }
        }
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[cfg(target_os = "windows")]
pub use win::{
    activate_existing_instance, decode_console_bytes, release_single_instance, show_main_window,
    try_acquire_single_instance,
};

// ---------------------------------------------------------------------------
// Non-Windows fallback (development builds): lock file with PID, stale locks
// from crashed processes are detected via /proc on Linux.
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "windows"))]
mod fallback {
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::Mutex;

    static LOCK_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);

    fn lock_path() -> PathBuf {
        let dir = directories::ProjectDirs::from("eu", "emptypockets", "OpenWorkspaceDesktop")
            .map(|d| d.config_dir().to_path_buf())
            .unwrap_or_else(std::env::temp_dir);
        let _ = std::fs::create_dir_all(&dir);
        dir.join("instance.lock")
    }

    fn pid_alive(pid: u32) -> bool {
        #[cfg(target_os = "linux")]
        {
            std::path::Path::new(&format!("/proc/{pid}")).exists()
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = pid;
            true
        }
    }

    pub fn try_acquire_single_instance() -> bool {
        let path = lock_path();
        for _ in 0..2 {
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut f) => {
                    let _ = writeln!(f, "{}", std::process::id());
                    if let Ok(mut slot) = LOCK_PATH.lock() {
                        *slot = Some(path);
                    }
                    return true;
                }
                Err(_) => {
                    let holder = std::fs::read_to_string(&path)
                        .ok()
                        .and_then(|s| s.trim().parse::<u32>().ok());
                    match holder {
                        Some(pid) if pid != std::process::id() && pid_alive(pid) => {
                            return false;
                        }
                        _ => {
                            // Stale lock from a crashed process: remove and retry.
                            let _ = std::fs::remove_file(&path);
                        }
                    }
                }
            }
        }
        true
    }

    pub fn release_single_instance() {
        if let Ok(mut slot) = LOCK_PATH.lock() {
            if let Some(path) = slot.take() {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    pub fn show_main_window() -> bool {
        false
    }

    pub fn activate_existing_instance() {}

    pub fn decode_console_bytes(bytes: &[u8]) -> String {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[cfg(not(target_os = "windows"))]
pub use fallback::{
    activate_existing_instance, decode_console_bytes, release_single_instance, show_main_window,
    try_acquire_single_instance,
};

/// Result of the single-instance check performed before the UI starts.
pub enum InstanceGuard {
    /// This process is the running instance; keep going.
    Primary,
    /// Another instance is already running and was asked to show itself;
    /// this process should exit quietly.
    Secondary,
}

/// Claims the single-instance slot. When the process was just spawned by the
/// self-updater (`--after-update`), the previous instance may still be
/// shutting down, so wait for the slot instead of activating a dying window.
pub fn acquire_instance_or_activate() -> InstanceGuard {
    let after_update = std::env::args().any(|a| a == "--after-update");
    if after_update {
        for _ in 0..100 {
            if try_acquire_single_instance() {
                return InstanceGuard::Primary;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        // Previous instance did not exit in time; fall through to normal
        // behaviour (activate it) rather than running two copies.
    } else if try_acquire_single_instance() {
        return InstanceGuard::Primary;
    }
    activate_existing_instance();
    InstanceGuard::Secondary
}

/// Removes leftovers from a previous self-update (`<exe>.old`, `<exe>.new`)
/// next to the running executable. Retries in the background because the
/// previous process may still be exiting and holding the file.
pub fn cleanup_update_leftovers() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let leftovers: Vec<std::path::PathBuf> = ["old", "new"]
        .iter()
        .map(|ext| {
            exe.with_extension(format!(
                "{}.{}",
                exe.extension().and_then(|e| e.to_str()).unwrap_or("exe"),
                ext
            ))
        })
        .collect();
    std::thread::spawn(move || {
        for _ in 0..20 {
            let mut all_gone = true;
            for path in &leftovers {
                if path.exists() && std::fs::remove_file(path).is_err() {
                    all_gone = false;
                }
            }
            if all_gone {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    });
}

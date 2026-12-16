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
        fn WaitForSingleObject(handle: isize, milliseconds: u32) -> u32;
        fn GetExitCodeProcess(handle: isize, exit_code: *mut u32) -> i32;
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

    #[link(name = "advapi32")]
    extern "system" {
        fn RegCreateKeyExW(
            key: isize,
            sub_key: *const u16,
            reserved: u32,
            class: *mut u16,
            options: u32,
            desired_access: u32,
            security_attributes: *const std::ffi::c_void,
            result: *mut isize,
            disposition: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            key: isize,
            value_name: *const u16,
            reserved: u32,
            value_type: u32,
            data: *const u8,
            data_len: u32,
        ) -> i32;
        fn RegCloseKey(key: isize) -> i32;
    }

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        mask: u32,
        hwnd: isize,
        verb: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show: i32,
        inst_app: isize,
        id_list: *mut std::ffi::c_void,
        class: *const u16,
        key_class: isize,
        hot_key: u32,
        icon_or_monitor: isize,
        process: isize,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteExW(info: *mut ShellExecuteInfoW) -> i32;
        fn SHChangeNotify(
            event_id: i32,
            flags: u32,
            item1: *const std::ffi::c_void,
            item2: *const std::ffi::c_void,
        );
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

    const HKEY_CURRENT_USER: isize = -2_147_483_647; // 0x8000_0001 sign-extended
    const KEY_WRITE: u32 = 0x0002_0006;
    const REG_SZ: u32 = 1;

    fn reg_set_string(key_path: &str, value_name: Option<&str>, value: &str) -> Result<(), String> {
        let key_path_w = wide(key_path);
        let mut key: isize = 0;
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                key_path_w.as_ptr(),
                0,
                std::ptr::null_mut(),
                0,
                KEY_WRITE,
                std::ptr::null(),
                &mut key,
                std::ptr::null_mut(),
            )
        };
        if rc != 0 {
            return Err(format!(
                "RegCreateKeyExW selhalo (chyba {rc}) pro {key_path}"
            ));
        }
        let name_w = value_name.map(wide);
        let value_w = wide(value);
        let rc = unsafe {
            RegSetValueExW(
                key,
                name_w.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
                0,
                REG_SZ,
                value_w.as_ptr().cast::<u8>(),
                (value_w.len() * 2) as u32,
            )
        };
        unsafe { RegCloseKey(key) };
        if rc != 0 {
            return Err(format!(
                "RegSetValueExW selhalo (chyba {rc}) pro {key_path}"
            ));
        }
        Ok(())
    }

    /// Sets the Explorer label (and icon) of a mapped network drive.
    /// Explorer derives the label from the last UNC path segment ("webdav")
    /// unless HKCU\...\Explorer\MountPoints2\<unc-with-#>\<_LabelFromReg>
    /// overrides it — the same value Explorer itself writes when the user
    /// renames a network drive. Per-user only, no admin rights needed.
    /// Best-effort: callers must not fail the mount when this fails.
    pub fn set_network_drive_label(
        remote_unc: &str,
        label: &str,
        icon_exe: Option<&std::path::Path>,
        drive_root: Option<&str>,
    ) -> Result<(), String> {
        let key = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\{}",
            super::mount_points2_key(remote_unc)
        );
        reg_set_string(&key, Some("_LabelFromReg"), label)?;
        if let Some(exe) = icon_exe {
            // DefaultIcon default value: "<path to exe>,<icon index>".
            let _ = reg_set_string(
                &format!(r"{key}\DefaultIcon"),
                None,
                &format!("{},0", exe.display()),
            );
        }
        if let Some(root) = drive_root {
            // Ask Explorer to refresh the drive entry so the new label
            // shows without waiting for a new Explorer window.
            const SHCNE_UPDATEDIR: i32 = 0x0000_1000;
            const SHCNF_PATHW: u32 = 0x0005;
            let root_w = wide(root);
            unsafe {
                SHChangeNotify(
                    SHCNE_UPDATEDIR,
                    SHCNF_PATHW,
                    root_w.as_ptr().cast::<std::ffi::c_void>(),
                    std::ptr::null(),
                );
            }
        }
        Ok(())
    }

    /// Runs `program` elevated via the UAC prompt (ShellExecute "runas")
    /// and waits for it to finish. Returns the child's exit code.
    /// `Err(Cancelled)` means the user declined the UAC prompt.
    pub fn run_elevated_and_wait(
        program: &std::path::Path,
        args: &[String],
        timeout: std::time::Duration,
    ) -> Result<i32, super::ElevatedRunError> {
        const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
        const SW_SHOWNORMAL: i32 = 1;
        const ERROR_CANCELLED: u32 = 1223;
        const WAIT_TIMEOUT: u32 = 0x0000_0102;

        let verb = wide("runas");
        let file = wide(&program.to_string_lossy());
        let params = wide(&super::join_windows_args(args));
        let mut info = ShellExecuteInfoW {
            cb_size: std::mem::size_of::<ShellExecuteInfoW>() as u32,
            mask: SEE_MASK_NOCLOSEPROCESS,
            hwnd: 0,
            verb: verb.as_ptr(),
            file: file.as_ptr(),
            parameters: params.as_ptr(),
            directory: std::ptr::null(),
            show: SW_SHOWNORMAL,
            inst_app: 0,
            id_list: std::ptr::null_mut(),
            class: std::ptr::null(),
            key_class: 0,
            hot_key: 0,
            icon_or_monitor: 0,
            process: 0,
        };
        if unsafe { ShellExecuteExW(&mut info) } == 0 {
            let err = unsafe { GetLastError() };
            return Err(if err == ERROR_CANCELLED {
                super::ElevatedRunError::Cancelled
            } else {
                super::ElevatedRunError::Failed(format!(
                    "ShellExecuteExW selhalo (chyba Windows {err})"
                ))
            });
        }
        if info.process == 0 {
            return Err(super::ElevatedRunError::Failed(
                "Windows nevrátily handle zvýšeného procesu.".to_string(),
            ));
        }
        let wait_ms = timeout.as_millis().min(u32::MAX as u128) as u32;
        let wait_rc = unsafe { WaitForSingleObject(info.process, wait_ms) };
        if wait_rc == WAIT_TIMEOUT {
            unsafe { CloseHandle(info.process) };
            return Err(super::ElevatedRunError::Failed(
                "Zvýšený pomocný proces běží příliš dlouho.".to_string(),
            ));
        }
        let mut exit_code: u32 = 1;
        let ok = unsafe { GetExitCodeProcess(info.process, &mut exit_code) };
        unsafe { CloseHandle(info.process) };
        if ok == 0 {
            return Err(super::ElevatedRunError::Failed(
                "Nepodařilo se zjistit výsledek zvýšeného procesu.".to_string(),
            ));
        }
        Ok(exit_code as i32)
    }
}

#[cfg(target_os = "windows")]
pub use win::{
    activate_existing_instance, decode_console_bytes, release_single_instance,
    run_elevated_and_wait, set_network_drive_label, show_main_window, try_acquire_single_instance,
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

    #[allow(dead_code)]
    pub fn set_network_drive_label(
        _remote_unc: &str,
        _label: &str,
        _icon_exe: Option<&std::path::Path>,
        _drive_root: Option<&str>,
    ) -> Result<(), String> {
        Ok(())
    }

    #[allow(dead_code)]
    pub fn run_elevated_and_wait(
        _program: &std::path::Path,
        _args: &[String],
        _timeout: std::time::Duration,
    ) -> Result<i32, super::ElevatedRunError> {
        Err(super::ElevatedRunError::Failed(
            "Zvýšení práv přes UAC je dostupné jen ve Windows.".to_string(),
        ))
    }
}

#[cfg(not(target_os = "windows"))]
pub use fallback::{
    activate_existing_instance, decode_console_bytes, release_single_instance,
    run_elevated_and_wait, set_network_drive_label, show_main_window, try_acquire_single_instance,
};

/// Why an elevated (UAC) helper run did not produce an exit code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ElevatedRunError {
    /// The user declined the UAC prompt.
    Cancelled,
    /// Anything else, with a Czech explanation for the UI/log.
    Failed(String),
}

/// Registry subkey name under
/// `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2`
/// for a mapped remote: the UNC path with every `\` replaced by `#`,
/// e.g. `\\host@SSL\DavWWWRoot\webdav` -> `##host@SSL#DavWWWRoot#webdav`.
#[allow(dead_code)] // Windows build + tests
pub fn mount_points2_key(remote_unc: &str) -> String {
    remote_unc.trim().trim_end_matches('\\').replace('\\', "#")
}

/// Quotes one argument for a Windows command line (CommandLineToArgvW
/// rules): backslashes are literal except before a quote, where they
/// escape it. Only quotes when the argument needs it.
#[allow(dead_code)] // used by the Windows build and by tests
pub fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n('\\', backslashes));
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
    out
}

#[allow(dead_code)] // used by the Windows build and by tests
pub fn join_windows_args(args: &[String]) -> String {
    args.iter()
        .map(|a| quote_windows_arg(a))
        .collect::<Vec<_>>()
        .join(" ")
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mount_points2_key_replaces_backslashes() {
        assert_eq!(
            mount_points2_key(r"\\workspace.emptypockets.eu@SSL\DavWWWRoot\webdav"),
            "##workspace.emptypockets.eu@SSL#DavWWWRoot#webdav"
        );
        assert_eq!(
            mount_points2_key(r"\\host@SSL@8443\DavWWWRoot\webdav\"),
            "##host@SSL@8443#DavWWWRoot#webdav"
        );
    }

    #[test]
    fn windows_arg_quoting() {
        assert_eq!(quote_windows_arg("--apply-update"), "--apply-update");
        assert_eq!(
            quote_windows_arg(r"C:\Users\Jan Novák\AppData\Local\Temp\update.exe"),
            r#""C:\Users\Jan Novák\AppData\Local\Temp\update.exe""#
        );
        assert_eq!(quote_windows_arg(r#"a"b"#), r#""a\"b""#);
        assert_eq!(
            quote_windows_arg(r"C:\Program Files\"),
            r#""C:\Program Files\\""#
        );
        assert_eq!(quote_windows_arg(""), "\"\"");
        assert_eq!(
            join_windows_args(&[
                "--apply-update".to_string(),
                r"C:\Temp\a b.exe".to_string(),
                "--sha256".to_string(),
                "abc".to_string(),
            ]),
            r#"--apply-update "C:\Temp\a b.exe" --sha256 abc"#
        );
    }
}

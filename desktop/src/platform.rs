//! Platform helpers, primarily for Windows:
//! - single-instance guard (named mutex on Windows, lock file elsewhere),
//! - activating/restoring the main window from outside the UI event loop
//!   (tray clicks must work while the window is hidden in the tray, when
//!   eframe/winit does not call `App::update`),
//! - decoding output of Windows console tools (`net use`, …), which emit
//!   bytes in the OEM codepage (e.g. CP852 for Czech), not UTF-8.

/// Title of the main window. Must stay in sync with `eframe::run_native`.
pub const WINDOW_TITLE: &str = "OpenWorkspace Drive";

/// Nudges the UI event loop from any thread (background sync,
/// notifications, tray, updater) so it re-reads shared state and
/// pushes a fresh snapshot into the WebView. Replaces the old
/// `egui::Context::request_repaint` plumbing.
pub type WakeHandle = std::sync::Arc<dyn Fn() + Send + Sync>;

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
        fn CreateNamedPipeW(
            name: *const u16,
            open_mode: u32,
            pipe_mode: u32,
            max_instances: u32,
            out_buffer_size: u32,
            in_buffer_size: u32,
            default_timeout: u32,
            security_attributes: *const std::ffi::c_void,
        ) -> isize;
        fn ConnectNamedPipe(pipe: isize, overlapped: *mut std::ffi::c_void) -> i32;
        fn DisconnectNamedPipe(pipe: isize) -> i32;
        fn CreateFileW(
            file_name: *const u16,
            desired_access: u32,
            share_mode: u32,
            security_attributes: *const std::ffi::c_void,
            creation_disposition: u32,
            flags_and_attributes: u32,
            template_file: isize,
        ) -> isize;
        fn ReadFile(
            file: isize,
            buffer: *mut u8,
            bytes_to_read: u32,
            bytes_read: *mut u32,
            overlapped: *mut std::ffi::c_void,
        ) -> i32;
        fn WriteFile(
            file: isize,
            buffer: *const u8,
            bytes_to_write: u32,
            bytes_written: *mut u32,
            overlapped: *mut std::ffi::c_void,
        ) -> i32;
        fn WaitNamedPipeW(name: *const u16, timeout: u32) -> i32;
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
        fn RegOpenKeyExW(
            key: isize,
            sub_key: *const u16,
            options: u32,
            desired_access: u32,
            result: *mut isize,
        ) -> i32;
        fn RegQueryValueExW(
            key: isize,
            value_name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            data_len: *mut u32,
        ) -> i32;
        fn RegDeleteValueW(key: isize, value_name: *const u16) -> i32;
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
        fn SHUpdateImageW(hash_item: *const u16, index: i32, flags: u32, image_index: i32);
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
    /// UI event loop is not processing and commands would sit in a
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
    const HKEY_LOCAL_MACHINE: isize = -2_147_483_646; // 0x8000_0002 sign-extended
    const KEY_READ: u32 = 0x0002_0019;
    const KEY_WRITE: u32 = 0x0002_0006;
    const REG_SZ: u32 = 1;
    const REG_EXPAND_SZ: u32 = 2;

    fn hive_handle(hive: super::RegHive) -> isize {
        match hive {
            super::RegHive::CurrentUser => HKEY_CURRENT_USER,
            super::RegHive::LocalMachine => HKEY_LOCAL_MACHINE,
        }
    }

    fn reg_set_string(
        hive: super::RegHive,
        key_path: &str,
        value_name: Option<&str>,
        value: &str,
    ) -> Result<(), String> {
        let key_path_w = wide(key_path);
        let mut key: isize = 0;
        let rc = unsafe {
            RegCreateKeyExW(
                hive_handle(hive),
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

    /// Reads a string value (default value when `value_name` is None).
    /// `None` on any error (missing key/value, wrong type, …).
    fn reg_get_string(
        hive: super::RegHive,
        key_path: &str,
        value_name: Option<&str>,
    ) -> Option<String> {
        let key_path_w = wide(key_path);
        let mut key: isize = 0;
        let rc = unsafe {
            RegOpenKeyExW(
                hive_handle(hive),
                key_path_w.as_ptr(),
                0,
                KEY_READ,
                &mut key,
            )
        };
        if rc != 0 {
            return None;
        }
        let name_w = value_name.map(wide);
        let name_ptr = name_w.as_ref().map_or(std::ptr::null(), |n| n.as_ptr());
        let mut value_type: u32 = 0;
        let mut data_len: u32 = 0;
        let rc = unsafe {
            RegQueryValueExW(
                key,
                name_ptr,
                std::ptr::null_mut(),
                &mut value_type,
                std::ptr::null_mut(),
                &mut data_len,
            )
        };
        if rc != 0 || (value_type != REG_SZ && value_type != REG_EXPAND_SZ) || data_len == 0 {
            unsafe { RegCloseKey(key) };
            return None;
        }
        let mut buf = vec![0u16; (data_len as usize).div_ceil(2)];
        let rc = unsafe {
            RegQueryValueExW(
                key,
                name_ptr,
                std::ptr::null_mut(),
                &mut value_type,
                buf.as_mut_ptr().cast::<u8>(),
                &mut data_len,
            )
        };
        unsafe { RegCloseKey(key) };
        if rc != 0 {
            return None;
        }
        let units = (data_len as usize / 2).min(buf.len());
        let text = String::from_utf16_lossy(&buf[..units]);
        Some(text.trim_end_matches('\0').to_string())
    }

    fn reg_delete_value(
        hive: super::RegHive,
        key_path: &str,
        value_name: Option<&str>,
    ) -> Result<(), String> {
        let key_path_w = wide(key_path);
        let mut key: isize = 0;
        let rc = unsafe {
            RegOpenKeyExW(
                hive_handle(hive),
                key_path_w.as_ptr(),
                0,
                KEY_WRITE,
                &mut key,
            )
        };
        if rc != 0 {
            return Err(format!("RegOpenKeyExW selhalo (chyba {rc}) pro {key_path}"));
        }
        let name_w = value_name.map(wide);
        let rc = unsafe {
            RegDeleteValueW(
                key,
                name_w.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
            )
        };
        unsafe { RegCloseKey(key) };
        if rc != 0 {
            return Err(format!(
                "RegDeleteValueW selhalo (chyba {rc}) pro {key_path}"
            ));
        }
        Ok(())
    }

    /// Tells Explorer to re-read drive icons/labels. `SHCNE_UPDATEDIR`
    /// alone (the old code) only refreshes a folder listing — it does
    /// not invalidate the cached drive icon. `SHCNE_ASSOCCHANGED` is
    /// the documented "icon associations changed" broadcast and
    /// `SHUpdateImage` drops the specific icon from the shell image
    /// list; `SHCNE_DRIVEADD`/`DRIVEREMOVED` refresh the drive entry
    /// itself in This PC / the navigation pane.
    fn notify_drive_icon_changed(
        drive_root: Option<&str>,
        icon_path: Option<&std::path::Path>,
        added: bool,
    ) {
        const SHCNE_DRIVEREMOVED: i32 = 0x0000_0080;
        const SHCNE_DRIVEADD: i32 = 0x0000_0100;
        const SHCNE_UPDATEDIR: i32 = 0x0000_1000;
        const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
        const SHCNF_IDLIST: u32 = 0x0000;
        const SHCNF_PATHW: u32 = 0x0005;
        unsafe {
            if let Some(root) = drive_root {
                let root_w = wide(root);
                let ptr = root_w.as_ptr().cast::<std::ffi::c_void>();
                SHChangeNotify(
                    if added {
                        SHCNE_DRIVEADD
                    } else {
                        SHCNE_DRIVEREMOVED
                    },
                    SHCNF_PATHW,
                    ptr,
                    std::ptr::null(),
                );
                SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW, ptr, std::ptr::null());
            }
            if let Some(icon) = icon_path {
                let icon_w = wide(&icon.display().to_string());
                SHUpdateImageW(icon_w.as_ptr(), 0, 0, 0);
            }
            SHChangeNotify(
                SHCNE_ASSOCCHANGED,
                SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }

    /// Sets the Explorer label and icon of a mapped network drive.
    ///
    /// The label comes from `HKCU\...\Explorer\MountPoints2\<unc-with-#>`
    /// (`_LabelFromReg`, the value Explorer itself writes on rename) —
    /// that part always worked. The icon did not: modern Explorer does
    /// not read `DefaultIcon` from the MountPoints2 UNC key (that only
    /// ever applied to volume-GUID keys). The documented drive-icon
    /// location is per drive *letter*:
    /// `HKLM\...\Explorer\DriveIcons\<letter>\DefaultIcon`, which needs
    /// admin rights, plus the per-user equivalent
    /// `HKCU\Software\Classes\Applications\Explorer.exe\Drives\<letter>\DefaultIcon`.
    /// We therefore write every relevant shape (see
    /// `super::drive_icon_targets`): all MountPoints2 UNC variants, the
    /// per-user letter keys, and best-effort the HKLM key (silently
    /// skipped without admin rights). The icon value points at a
    /// standalone `.ico` in the config directory
    /// (`super::ensure_drive_icon_file`), quoted, so spaces/diacritics
    /// in the profile path and exe relocation cannot break it.
    /// Best-effort: callers must not fail the mount when this fails.
    pub fn set_network_drive_label(
        remote_unc: &str,
        label: &str,
        icon_path: Option<&std::path::Path>,
        drive_root: Option<&str>,
    ) -> Result<(), String> {
        let letter = drive_root.and_then(super::drive_letter_from_root);
        let mut label_ok = false;
        let mut last_err = String::new();
        for variant in super::mount_points2_variants(remote_unc) {
            let key = format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\{variant}"
            );
            match reg_set_string(
                super::RegHive::CurrentUser,
                &key,
                Some("_LabelFromReg"),
                label,
            ) {
                Ok(()) => label_ok = true,
                Err(e) => last_err = e,
            }
        }
        if let Some(icon) = icon_path {
            let value = super::icon_registry_value(icon);
            for target in super::drive_icon_targets(remote_unc, letter) {
                // HKLM without admin rights fails here — expected and
                // harmless, the per-user keys above carry the icon.
                let _ = reg_set_string(target.hive, &target.key, None, &value);
            }
        }
        notify_drive_icon_changed(drive_root, icon_path, true);
        if label_ok {
            Ok(())
        } else {
            Err(last_err)
        }
    }

    /// Removes our drive-letter icon overrides after unmount, so the
    /// letter does not keep showing the Open Workspace icon when it is
    /// later reused by an unrelated drive. Only values that still
    /// point at our icon/exe are deleted — a user's own customisation
    /// is left alone. The MountPoints2 UNC entries stay: they are tied
    /// to our remote and make the next mount show label+icon at once.
    pub fn clear_network_drive_icon(letter: char) {
        for target in super::drive_letter_icon_targets(letter) {
            if let Some(value) = reg_get_string(target.hive, &target.key, None) {
                if super::is_our_icon_value(&value) {
                    let _ = reg_delete_value(target.hive, &target.key, None);
                }
            }
        }
        notify_drive_icon_changed(Some(&format!("{letter}:\\")), None, false);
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
    /// HKCU string write for file-association registration
    /// (src/filetypes.rs). Thin wrapper over reg_set_string.
    pub fn reg_set_hkcu(key: &str, name: Option<&str>, value: &str) -> Result<(), String> {
        reg_set_string(super::RegHive::CurrentUser, key, name, value)
    }

    /// HKCU string read; `None` when missing/not a string.
    pub fn reg_get_hkcu(key: &str, name: Option<&str>) -> Option<String> {
        reg_get_string(super::RegHive::CurrentUser, key, name)
    }

    /// HKCU DWORD read (e.g. Themes\\Personalize\\AppsUseLightTheme).
    pub fn reg_get_hkcu_dword(key: &str, name: &str) -> Option<u32> {
        const REG_DWORD: u32 = 4;
        let key_w = wide(key);
        let mut handle: isize = 0;
        let rc =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, key_w.as_ptr(), 0, KEY_READ, &mut handle) };
        if rc != 0 {
            return None;
        }
        let name_w = wide(name);
        let mut value_type: u32 = 0;
        let mut data: u32 = 0;
        let mut data_len: u32 = 4;
        let rc = unsafe {
            RegQueryValueExW(
                handle,
                name_w.as_ptr(),
                std::ptr::null_mut(),
                &mut value_type,
                (&mut data as *mut u32).cast::<u8>(),
                &mut data_len,
            )
        };
        unsafe { RegCloseKey(handle) };
        (rc == 0 && value_type == REG_DWORD).then_some(data)
    }

    /// Windows light/dark app mode: `AppsUseLightTheme` = 1 light,
    /// 0 dark. `None` when the value is absent (older Windows).
    pub fn system_prefers_dark() -> Option<bool> {
        reg_get_hkcu_dword(
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
            "AppsUseLightTheme",
        )
        .map(|light| light == 0)
    }

    /// Tells Explorer file associations/icons changed
    /// (SHCNE_ASSOCCHANGED), so new .open* icons show without a
    /// logoff.
    pub fn notify_assoc_changed() {
        const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
        const SHCNF_IDLIST: u32 = 0x0000;
        unsafe {
            SHChangeNotify(
                SHCNE_ASSOCCHANGED,
                SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }

    const OPEN_PIPE_NAME: &str = r"\\.\pipe\OpenWorkspaceDesktop-Open-v1";

    /// Secondary launch: hand a file path to the running instance
    /// over the named pipe. The pipe lives in the user's session
    /// namespace with the default DACL (same user only). Retries
    /// briefly — the primary may be between pipe instances.
    pub fn send_open_request_pipe(path: &std::path::Path) -> bool {
        send_pipe_line(&path.to_string_lossy())
    }

    /// Secondary launch: hand an `openworkspace://connect?…` URI to
    /// the running instance over the same pipe, prefixed so the
    /// primary can tell it apart from a file path.
    pub fn send_connect_request_pipe(uri: &str) -> bool {
        send_pipe_line(&format!(
            "{}{uri}",
            crate::filetypes::CONNECT_REQUEST_PREFIX
        ))
    }

    fn send_pipe_line(line: &str) -> bool {
        const GENERIC_WRITE: u32 = 0x4000_0000;
        const OPEN_EXISTING: u32 = 3;
        let name = wide(OPEN_PIPE_NAME);
        let payload = format!("{line}\n");
        for _ in 0..20 {
            let handle = unsafe {
                CreateFileW(
                    name.as_ptr(),
                    GENERIC_WRITE,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    0,
                )
            };
            if handle != -1 {
                let mut written: u32 = 0;
                let ok = unsafe {
                    WriteFile(
                        handle,
                        payload.as_ptr(),
                        payload.len() as u32,
                        &mut written,
                        std::ptr::null_mut(),
                    )
                };
                unsafe { CloseHandle(handle) };
                return ok != 0 && written as usize == payload.len();
            }
            // Pipe exists but all instances busy: wait, then retry.
            unsafe { WaitNamedPipeW(name.as_ptr(), 100) };
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        false
    }

    /// Primary instance: serve the named pipe forever on a background
    /// thread, one connection (one UTF-8 line per request: a file
    /// path, or a prefixed connect URI) at a time — double-clicks
    /// are rare and the client retries while busy.
    pub fn spawn_open_request_pipe_server<F>(on_line: F)
    where
        F: Fn(String) + Send + 'static,
    {
        const PIPE_ACCESS_INBOUND: u32 = 0x0000_0001;
        const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
        const PIPE_WAIT: u32 = 0x0000_0000;
        const ERROR_PIPE_CONNECTED: u32 = 535;
        std::thread::spawn(move || {
            let name = wide(OPEN_PIPE_NAME);
            loop {
                let pipe = unsafe {
                    CreateNamedPipeW(
                        name.as_ptr(),
                        PIPE_ACCESS_INBOUND,
                        PIPE_TYPE_BYTE | PIPE_WAIT,
                        1,
                        4096,
                        4096,
                        0,
                        std::ptr::null(),
                    )
                };
                if pipe == -1 {
                    // Another primary already serves it (should not
                    // happen behind the mutex); do not spin.
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    continue;
                }
                let connected = unsafe { ConnectNamedPipe(pipe, std::ptr::null_mut()) } != 0
                    || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                if connected {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    loop {
                        let mut read: u32 = 0;
                        let ok = unsafe {
                            ReadFile(
                                pipe,
                                chunk.as_mut_ptr(),
                                chunk.len() as u32,
                                &mut read,
                                std::ptr::null_mut(),
                            )
                        };
                        if ok == 0 || read == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..read as usize]);
                        if buf.len() > 64 * 1024 {
                            break; // a path is never this long
                        }
                    }
                    for line in String::from_utf8_lossy(&buf).lines() {
                        let line = line.trim();
                        if !line.is_empty() {
                            on_line(line.to_string());
                        }
                    }
                }
                unsafe {
                    DisconnectNamedPipe(pipe);
                    CloseHandle(pipe);
                }
            }
        });
    }
}

#[cfg(target_os = "windows")]
pub use win::{
    activate_existing_instance, clear_network_drive_icon, decode_console_bytes,
    notify_assoc_changed, reg_get_hkcu, reg_set_hkcu, release_single_instance,
    run_elevated_and_wait, send_connect_request_pipe, send_open_request_pipe,
    set_network_drive_label, show_main_window, spawn_open_request_pipe_server, system_prefers_dark,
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
    pub fn clear_network_drive_icon(_letter: char) {}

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

    /// System light/dark preference, best-effort off Windows:
    /// macOS `AppleInterfaceStyle`, GNOME `color-scheme`. `None`
    /// when unknown (the caller falls back to the dark palette, the
    /// historical desktop default).
    pub fn system_prefers_dark() -> Option<bool> {
        #[cfg(target_os = "macos")]
        {
            let out = std::process::Command::new("defaults")
                .args(["read", "-g", "AppleInterfaceStyle"])
                .output()
                .ok()?;
            // The key only exists in dark mode.
            return Some(String::from_utf8_lossy(&out.stdout).trim() == "Dark");
        }
        #[cfg(target_os = "linux")]
        {
            let out = std::process::Command::new("gsettings")
                .args(["get", "org.gnome.desktop.interface", "color-scheme"])
                .output()
                .ok()?;
            let value = String::from_utf8_lossy(&out.stdout).to_lowercase();
            if value.contains("dark") {
                return Some(true);
            }
            if value.contains("light") || value.contains("default") {
                return Some(false);
            }
            return None;
        }
        #[allow(unreachable_code)]
        None
    }
}

#[cfg(not(target_os = "windows"))]
#[allow(unused_imports)] // re-exported for Windows parity; unused off Windows
pub use fallback::{
    activate_existing_instance, clear_network_drive_icon, decode_console_bytes,
    release_single_instance, run_elevated_and_wait, set_network_drive_label, show_main_window,
    system_prefers_dark, try_acquire_single_instance,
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

/// Registry hive a drive-icon value is written to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)] // Windows build + tests
pub enum RegHive {
    CurrentUser,
    LocalMachine,
}

/// One `DefaultIcon` registry key (its default value holds the icon).
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)] // Windows build + tests
pub struct DriveIconTarget {
    pub hive: RegHive,
    pub key: String,
}

/// All `MountPoints2` subkey names Explorer may use for one WebDAV
/// remote. The exact shape depends on how the mapping was created and
/// read back (`DavWWWRoot` present or not, host case), and Explorer
/// only honours the key that matches its own bookkeeping — so write
/// the label/icon under every plausible variant. Order: as-reported
/// first, then lower-cased host, then DavWWWRoot toggled.
#[allow(dead_code)] // Windows build + tests
pub fn mount_points2_variants(remote_unc: &str) -> Vec<String> {
    let segments: Vec<&str> = remote_unc
        .trim()
        .split('\\')
        .filter(|seg| !seg.is_empty())
        .collect();
    if segments.is_empty() {
        return Vec::new();
    }
    let mut variants: Vec<Vec<String>> = Vec::new();
    let mut push = |segs: Vec<String>| {
        if !segs.is_empty() && !variants.contains(&segs) {
            variants.push(segs);
        }
    };
    let base: Vec<String> = segments.iter().map(|s| s.to_string()).collect();
    push(base.clone());
    let mut lower_host = base.clone();
    lower_host[0] = lower_host[0].to_lowercase();
    push(lower_host.clone());
    // Toggle the DavWWWRoot segment WebClient inserts for WebDAV.
    for segs in [base, lower_host] {
        if segs.len() > 1 && segs[1].eq_ignore_ascii_case("DavWWWRoot") {
            let mut without = segs.clone();
            without.remove(1);
            push(without);
        } else if segs.len() > 1 {
            let mut with = segs.clone();
            with.insert(1, "DavWWWRoot".to_string());
            push(with);
        }
    }
    variants
        .iter()
        .map(|segs| format!("##{}", segs.join("#")))
        .collect()
}

/// Drive letter from a root path like `W:\\` (upper-case, ASCII only).
#[allow(dead_code)] // Windows build + tests
pub fn drive_letter_from_root(drive_root: &str) -> Option<char> {
    drive_root
        .chars()
        .next()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_uppercase())
}

/// Per-letter `DefaultIcon` keys. Explorer resolves a drive's icon by
/// letter, not by UNC: `HKLM\...\Explorer\DriveIcons\<letter>` is the
/// documented location (admin rights), the
/// `HKCU\Software\Classes\Applications\Explorer.exe\Drives\<letter>`
/// key is its per-user equivalent, and the HKCU `DriveIcons` /
/// `MountPoints2\<letter>` shapes are read by some Explorer builds.
/// All are written; whichever this Windows honours wins.
#[allow(dead_code)] // Windows build + tests
pub fn drive_letter_icon_targets(letter: char) -> Vec<DriveIconTarget> {
    let letter = letter.to_ascii_uppercase();
    vec![
        DriveIconTarget {
            hive: RegHive::CurrentUser,
            key: format!(r"Software\Classes\Applications\Explorer.exe\Drives\{letter}\DefaultIcon"),
        },
        DriveIconTarget {
            hive: RegHive::CurrentUser,
            key: format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\DriveIcons\{letter}\DefaultIcon"
            ),
        },
        DriveIconTarget {
            hive: RegHive::CurrentUser,
            key: format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\{letter}\DefaultIcon"
            ),
        },
        DriveIconTarget {
            hive: RegHive::LocalMachine,
            key: format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\DriveIcons\{letter}\DefaultIcon"
            ),
        },
    ]
}

/// Every `DefaultIcon` key written for a mounted drive: the
/// MountPoints2 UNC variants (harmless if ignored, correct on builds
/// that do read them) plus the per-letter keys that actually drive
/// the icon in This PC.
#[allow(dead_code)] // Windows build + tests
pub fn drive_icon_targets(remote_unc: &str, letter: Option<char>) -> Vec<DriveIconTarget> {
    let mut targets: Vec<DriveIconTarget> = mount_points2_variants(remote_unc)
        .into_iter()
        .map(|variant| DriveIconTarget {
            hive: RegHive::CurrentUser,
            key: format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\{variant}\DefaultIcon"
            ),
        })
        .collect();
    if let Some(letter) = letter {
        for target in drive_letter_icon_targets(letter) {
            if !targets.contains(&target) {
                targets.push(target);
            }
        }
    }
    targets
}

/// `DefaultIcon` default value: quoted icon path + zero-based index.
/// The quotes matter — profile paths routinely contain spaces and
/// diacritics (`C:\\Users\\Jan Novák\\…`), and an unquoted value is
/// parsed by the shell only up to the first space on some builds.
#[allow(dead_code)] // Windows build + tests
pub fn icon_registry_value(icon_path: &std::path::Path) -> String {
    format!("\"{}\",0", icon_path.display())
}

/// True when a `DefaultIcon` value is one we wrote (standalone
/// `drive-icon.ico`, or the old exe-based value), so unmount cleanup
/// never deletes a user's own drive icon.
#[allow(dead_code)] // Windows build + tests
pub fn is_our_icon_value(value: &str) -> bool {
    let lower = value.to_lowercase();
    lower.contains("drive-icon.ico") || lower.contains("open-workspace-desktop")
}

/// The app icon as a standalone `.ico`, embedded at build time.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const DRIVE_ICON_ICO: &[u8] = include_bytes!("../assets/icon.ico");

/// Writes the embedded app icon to `drive-icon.ico` in the config
/// directory (next to `config.json`) and returns its path. A stable
/// standalone file beats pointing Explorer into the exe: the exe path
/// changes across installs/self-updates, and Explorer loading an icon
/// resource from a binary that is being replaced is exactly the kind
/// of race that leaves a generic icon behind. Rewritten only when the
/// content differs (app update with a new icon).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn ensure_drive_icon_file() -> Option<std::path::PathBuf> {
    let mut path = crate::config::config_path();
    path.set_file_name("drive-icon.ico");
    if std::fs::read(&path).is_ok_and(|existing| existing == DRIVE_ICON_ICO) {
        return Some(path);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ok()?;
    }
    let tmp = path.with_extension("ico.tmp");
    std::fs::write(&tmp, DRIVE_ICON_ICO).ok()?;
    std::fs::rename(&tmp, &path).ok()?;
    Some(path)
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
///
/// A secondary launch carrying a native file (double-click on a
/// `.opendocs` etc.) hands the path to the running instance instead
/// of activating its window: the file opens in the browser, and the
/// running instance only shows itself when it has something to say
/// (fallback banner). See src/filetypes.rs.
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
    // Quick-connect deep link: the browser launches us with
    // `openworkspace://connect?…` while an instance is already
    // running (tray/autostart — the normal case). Forward the URI;
    // merely activating the window would drop the single-use,
    // 5-minute pairing code and quick connect would silently do
    // nothing.
    if let Some(uri) = std::env::args()
        .skip(1)
        .find(|arg| crate::auth::parse_connect_deep_link(arg).is_some())
    {
        if crate::filetypes::send_connect_request(&uri) {
            // Also surface the window so the user sees the
            // "connecting / connected" banner instead of wondering
            // whether the click did anything.
            activate_existing_instance();
            return InstanceGuard::Secondary;
        }
        // Hand-off failed (primary still starting?): fall through to
        // activating it; the code is lost, but the user at least
        // sees the app and can retry from Settings.
    }
    if let Some(path) = crate::filetypes::file_argument(std::env::args()) {
        if crate::filetypes::send_open_request(&path) {
            return InstanceGuard::Secondary;
        }
        // Hand-off failed (primary still starting?): fall through to
        // activating it; the file argument is lost, but the user at
        // least sees the app instead of nothing happening.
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
    fn mount_points2_variants_cover_unc_shapes() {
        assert_eq!(
            mount_points2_variants(r"\\Workspace.Example.EU@SSL\DavWWWRoot\webdav"),
            vec![
                "##Workspace.Example.EU@SSL#DavWWWRoot#webdav",
                "##workspace.example.eu@ssl#DavWWWRoot#webdav",
                "##Workspace.Example.EU@SSL#webdav",
                "##workspace.example.eu@ssl#webdav",
            ]
        );
        // Without DavWWWRoot as reported: the with-DavWWWRoot shape is added.
        assert_eq!(
            mount_points2_variants(r"\\host@SSL@8443\webdav\"),
            vec![
                "##host@SSL@8443#webdav",
                "##host@ssl@8443#webdav",
                "##host@SSL@8443#DavWWWRoot#webdav",
                "##host@ssl@8443#DavWWWRoot#webdav",
            ]
        );
        // Already lower-case: no duplicate variants.
        assert_eq!(
            mount_points2_variants(r"\\host\share"),
            vec!["##host#share", "##host#DavWWWRoot#share"]
        );
        assert!(mount_points2_variants("").is_empty());
        assert!(mount_points2_variants(r"\\").is_empty());
    }

    #[test]
    fn drive_icon_targets_include_letter_keys() {
        let targets = drive_icon_targets(r"\\host@SSL\DavWWWRoot\webdav", Some('w'));
        let keys: Vec<(&RegHive, &str)> =
            targets.iter().map(|t| (&t.hive, t.key.as_str())).collect();
        // MountPoints2 UNC variants first (label key shape).
        assert!(keys.contains(&(
            &RegHive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\##host@SSL#DavWWWRoot#webdav\DefaultIcon"
        )));
        // Per-user letter key (the one that works without admin rights).
        assert!(keys.contains(&(
            &RegHive::CurrentUser,
            r"Software\Classes\Applications\Explorer.exe\Drives\W\DefaultIcon"
        )));
        assert!(keys.contains(&(
            &RegHive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\DriveIcons\W\DefaultIcon"
        )));
        assert!(keys.contains(&(
            &RegHive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\W\DefaultIcon"
        )));
        // Documented machine-wide key, best-effort.
        assert!(keys.contains(&(
            &RegHive::LocalMachine,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\DriveIcons\W\DefaultIcon"
        )));
        // No duplicates.
        let mut dedup = targets.clone();
        dedup.dedup();
        assert_eq!(dedup.len(), targets.len());
        // Without a letter only the UNC variants are written.
        let no_letter = drive_icon_targets(r"\\host\share", None);
        assert!(no_letter.iter().all(|t| t.key.contains(r"MountPoints2\##")));
    }

    #[test]
    fn icon_value_is_quoted_with_index() {
        assert_eq!(
            icon_registry_value(std::path::Path::new(
                r"C:\Users\Jan Novák\AppData\Roaming\OpenWorkspaceDesktop\drive-icon.ico"
            )),
            r#""C:\Users\Jan Novák\AppData\Roaming\OpenWorkspaceDesktop\drive-icon.ico",0"#
        );
    }

    #[test]
    fn our_icon_value_recognition() {
        assert!(is_our_icon_value(r#""C:\Users\x\drive-icon.ico",0"#));
        assert!(is_our_icon_value(r"C:\Apps\open-workspace-desktop.exe,0"));
        assert!(!is_our_icon_value(r"C:\Icons\my-drive.ico,0"));
        assert!(!is_our_icon_value(""));
    }

    #[test]
    fn drive_letter_from_root_parsing() {
        assert_eq!(drive_letter_from_root(r"W:\"), Some('W'));
        assert_eq!(drive_letter_from_root("w:"), Some('W'));
        assert_eq!(drive_letter_from_root(""), None);
        assert_eq!(drive_letter_from_root(r"\\host\share"), None);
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

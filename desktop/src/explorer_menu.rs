//! Opt-in per-user Windows Explorer context menu (`HKCU\Software\Classes\*\shell`).
//!
//! Registers/unregisters "Otevřít v Open Workspace (web)" and "Kopírovat odkaz Open Workspace"
//! without requiring UAC elevation, and resolves synced paths back to the matching account.

use crate::config::AccountConfig;
use std::path::Path;

/// Check whether a local path belongs to one of the configured accounts' sync folders or drive letters.
pub fn match_account_for_path<'a>(accounts: &'a [AccountConfig], path: &Path) -> Option<&'a AccountConfig> {
    let raw = path.to_string_lossy().to_ascii_lowercase();
    for acc in accounts.iter().filter(|a| a.enabled) {
        let drive_prefix = format!("{}:\\", acc.drive_letter_char().to_ascii_lowercase());
        if raw.starts_with(&drive_prefix) {
            return Some(acc);
        }
        let local = acc.local_dir.trim().to_ascii_lowercase();
        if !local.is_empty() && raw.starts_with(&local) {
            return Some(acc);
        }
    }
    None
}

/// Apply or remove per-user HKCU Explorer context menu entries on Windows.
#[cfg(windows)]
pub fn sync_explorer_menu(enabled: bool, exe_path: &Path, icon_path: &Path) -> Result<(), String> {
    use std::process::Command;

    let keys = [
        r"HKCU\Software\Classes\*\shell\OpenWorkspace.OpenInWeb",
        r"HKCU\Software\Classes\*\shell\OpenWorkspace.CopyLink",
    ];

    if !enabled {
        for key in keys {
            let _ = Command::new("reg").args(["delete", key, "/f"]).output();
        }
        return Ok(());
    }

    let exe = exe_path.to_string_lossy();
    let icon = format!("\"{}\",0", icon_path.to_string_lossy());
    let entries = [
        (keys[0], "Otevřít v Open Workspace (web)", format!("\"{exe}\" \"--open-web\" \"%1\"")),
        (keys[1], "Kopírovat odkaz Open Workspace", format!("\"{exe}\" \"--copy-link\" \"%1\"")),
    ];

    for (key, label, cmd) in entries {
        let _ = Command::new("reg")
            .args(["add", key, "/ve", "/d", label, "/f"])
            .output();
        let _ = Command::new("reg")
            .args(["add", key, "/v", "Icon", "/d", &icon, "/f"])
            .output();
        let cmd_key = format!(r"{key}\command");
        let _ = Command::new("reg")
            .args(["add", &cmd_key, "/ve", "/d", &cmd, "/f"])
            .output();
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn sync_explorer_menu(_enabled: bool, _exe_path: &Path, _icon_path: &Path) -> Result<(), String> {
    Ok(())
}

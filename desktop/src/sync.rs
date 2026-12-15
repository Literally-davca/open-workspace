use crate::config::{read_token, AccountConfig, SyncMode};
use chrono::Local;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct SyncActivityEntry {
    pub name: String,
    pub size_label: String,
    pub status: String,
}

#[derive(Debug, Clone)]
pub struct SyncStatus {
    pub last_sync: String,
    pub synced_files: usize,
    pub conflicts: usize,
    pub detail: String,
    pub recent_items: Vec<SyncActivityEntry>,
}

impl Default for SyncStatus {
    fn default() -> Self {
        Self {
            last_sync: "Never".to_string(),
            synced_files: 0,
            conflicts: 0,
            detail: "Idle".to_string(),
            recent_items: Vec::new(),
        }
    }
}

fn fmt_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    }
}

#[derive(Debug, Deserialize)]
struct DriveListResponse {
    #[serde(default)]
    items: Vec<RemoteDriveItem>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteDriveItem {
    id: String,
    name: String,
    kind: String,
    #[serde(default)]
    size: u64,
}

fn sha256_bytes(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

fn conflict_path(original: &Path) -> PathBuf {
    let date = Local::now().format("%Y-%m-%d").to_string();
    let stem = original
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = original.extension().and_then(|e| e.to_str());
    let filename = match ext {
        Some(e) => format!("{stem} (conflict {date}).{e}"),
        None => format!("{stem} (conflict {date})"),
    };
    original.with_file_name(filename)
}

/// Runs one synchronization cycle for an account based on its selected SyncMode.
pub async fn sync_account_once(client: &Client, account: &AccountConfig) -> Result<SyncStatus, String> {
    if !account.enabled {
        return Ok(SyncStatus {
            detail: "Account paused".to_string(),
            ..Default::default()
        });
    }

    match account.sync_mode {
        SyncMode::WebDavStream => {
            let webdav_url = format!("{}/webdav/", account.server_url.trim_end_matches('/'));
            Ok(SyncStatus {
                last_sync: Local::now().format("%H:%M:%S").to_string(),
                synced_files: 0,
                conflicts: 0,
                detail: format!("WebDAV Stream ready ({webdav_url})"),
                recent_items: Vec::new(),
            })
        }
        SyncMode::Mirror => sync_mirror(client, account).await,
    }
}

async fn sync_mirror(client: &Client, account: &AccountConfig) -> Result<SyncStatus, String> {
    let token = read_token(&account.id)
        .ok_or_else(|| "Missing credentials in OS Keychain — reconnect account.".to_string())?;
    let base = account.server_url.trim_end_matches('/');
    let root_dir = PathBuf::from(&account.local_dir);
    fs::create_dir_all(&root_dir).map_err(|e| format!("Cannot create sync folder: {e}"))?;

    let list_url = format!("{base}/api/drive/items");
    let resp = client
        .get(&list_url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| format!("Network error: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Drive list failed (HTTP {})", resp.status()));
    }

    let payload: DriveListResponse = resp.json().await.map_err(|e| e.to_string())?;
    let mut synced = 0usize;
    let mut conflicts = 0usize;
    let mut recent_items = Vec::new();

    for item in payload.items {
        if item.kind != "file" {
            continue;
        }
        if !account.selected_folders.is_empty()
            && !account
                .selected_folders
                .iter()
                .any(|f| item.name.starts_with(f))
        {
            continue;
        }

        let safe_name = item.name.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
        let dest = root_dir.join(&safe_name);

        let dl_url = format!("{base}/api/drive/items/{}/download", item.id);
        let dl_resp = match client.get(&dl_url).bearer_auth(&token).send().await {
            Ok(r) if r.status().is_success() => r,
            _ => continue,
        };
        let remote_bytes = match dl_resp.bytes().await {
            Ok(b) => b,
            Err(_) => continue,
        };

        let mut item_status = "Synced".to_string();
        if dest.exists() {
            if let Ok(local_bytes) = fs::read(&dest) {
                if sha256_bytes(&local_bytes) == sha256_bytes(&remote_bytes) {
                    synced += 1;
                    if recent_items.len() < 30 {
                        recent_items.push(SyncActivityEntry {
                            name: item.name,
                            size_label: fmt_size(item.size.max(remote_bytes.len() as u64)),
                            status: "Up to date".to_string(),
                        });
                    }
                    continue;
                }
                let backup = conflict_path(&dest);
                let _ = fs::write(&backup, &local_bytes);
                conflicts += 1;
                item_status = "Conflict preserved".to_string();
            }
        }

        if fs::write(&dest, &remote_bytes).is_ok() {
            synced += 1;
            if recent_items.len() < 30 {
                recent_items.push(SyncActivityEntry {
                    name: item.name,
                    size_label: fmt_size(item.size.max(remote_bytes.len() as u64)),
                    status: item_status,
                });
            }
        }
    }

    Ok(SyncStatus {
        last_sync: Local::now().format("%H:%M:%S").to_string(),
        synced_files: synced,
        conflicts,
        detail: if conflicts > 0 {
            format!("Synced {synced} files ({conflicts} conflicts preserved)")
        } else {
            format!("Up to date ({synced} files)")
        },
        recent_items,
    })
}

/// Mounts the user's Open Workspace Drive as a native OS network drive via WebDAV.
/// On Windows, runs `net use <letter>: <url> /user:<email> <token> /persistent:yes` and opens Explorer.
pub fn mount_webdav_drive(account: &AccountConfig) -> Result<String, String> {
    let token = read_token(&account.id)
        .ok_or_else(|| "Missing credentials in OS Keychain — reconnect account first.".to_string())?;
    let webdav_url = format!("{}/webdav/", account.server_url.trim_end_matches('/'));

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let letter = account
            .drive_letter
            .trim()
            .trim_end_matches(':')
            .chars()
            .next()
            .unwrap_or('W')
            .to_ascii_uppercase();
        let drive = format!("{letter}:");

        // Ensure any stale mapping on the same letter is cleared first (best-effort)
        let _ = std::process::Command::new("net")
            .args(["use", &drive, "/delete", "/yes"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();

        let output = std::process::Command::new("net")
            .args([
                "use",
                &drive,
                &webdav_url,
                &format!("/user:{}", account.email),
                &token,
                "/persistent:yes",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("Could not execute net use: {e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(format!(
                "Windows network drive mount failed ({msg}). Tip: ensure Windows 'WebClient' service is running (services.msc) and server uses HTTPS."
            ));
        }

        let _ = open::that(format!("{drive}\\"));
        return Ok(format!("Mounted as network drive {drive}\\ ({webdav_url})"));
    }

    #[cfg(target_os = "macos")]
    {
        let script = format!("mount volume \"{webdav_url}\"");
        let output = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        return Ok(format!("Mounted WebDAV volume ({webdav_url})"));
    }

    #[cfg(target_os = "linux")]
    {
        let dav_url = webdav_url
            .replacen("https://", "davs://", 1)
            .replacen("http://", "dav://", 1);
        let _ = std::process::Command::new("gio").args(["mount", &dav_url]).spawn();
        return Ok(format!("Requested gio WebDAV mount ({dav_url})"));
    }
}

/// Unmounts the mapped Windows WebDAV network drive.
pub fn unmount_webdav_drive(account: &AccountConfig) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let letter = account
            .drive_letter
            .trim()
            .trim_end_matches(':')
            .chars()
            .next()
            .unwrap_or('W')
            .to_ascii_uppercase();
        let drive = format!("{letter}:");
        let output = std::process::Command::new("net")
            .args(["use", &drive, "/delete", "/yes"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            return Ok(format!("Disconnected network drive {drive}"));
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = account;
        Ok("Unmount is handled by your OS file manager.".to_string())
    }
}

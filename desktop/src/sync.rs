use crate::config::{read_token, AccountConfig, SyncMode};
use chrono::Local;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct SyncStatus {
    pub last_sync: String,
    pub synced_files: usize,
    pub conflicts: usize,
    pub detail: String,
}

impl Default for SyncStatus {
    fn default() -> Self {
        Self {
            last_sync: "Never".to_string(),
            synced_files: 0,
            conflicts: 0,
            detail: "Idle".to_string(),
        }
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

        if dest.exists() {
            if let Ok(local_bytes) = fs::read(&dest) {
                if sha256_bytes(&local_bytes) == sha256_bytes(&remote_bytes) {
                    synced += 1;
                    continue;
                }
                // Conflict policy: preserve both versions (never overwrite user edits silently)
                let backup = conflict_path(&dest);
                let _ = fs::write(&backup, &local_bytes);
                conflicts += 1;
            }
        }

        if fs::write(&dest, &remote_bytes).is_ok() {
            synced += 1;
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
    })
}

/// Opens or mounts the WebDAV share using the native OS mechanism.
pub fn open_webdav_mount(server_url: &str) -> Result<(), String> {
    let webdav_url = format!("{}/webdav/", server_url.trim_end_matches('/'));
    open::that(&webdav_url).map_err(|e| e.to_string())
}

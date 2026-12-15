use crate::config::UpdateCheckInterval;
use reqwest::Client;
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MANIFEST_URL: &str =
    "https://github.com/Literally-davca/open-workspace/releases/download/desktop-latest/desktop-latest.json";
const RELEASE_TAG_API: &str =
    "https://api.github.com/repos/Literally-davca/open-workspace/releases/tags/desktop-latest";
const RELEASE_PAGE_URL: &str =
    "https://github.com/Literally-davca/open-workspace/releases/tag/desktop-latest";

#[derive(Debug, Deserialize)]
struct DesktopManifest {
    version: String,
    #[serde(default)]
    commit: String,
    #[serde(default)]
    release_url: String,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    html_url: String,
}

#[derive(Debug, Clone)]
pub struct UpdateCheckResult {
    pub current: String,
    pub latest: String,
    pub has_update: bool,
    pub download_url: String,
}

pub fn current_build_sha() -> &'static str {
    option_env!("OPEN_WORKSPACE_BUILD_SHA").unwrap_or("")
}

pub async fn check_for_updates(client: &Client) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let local_sha = current_build_sha();

    // 1. Prefer lightweight desktop-latest.json published alongside the release binaries
    if let Ok(resp) = client
        .get(MANIFEST_URL)
        .header("User-Agent", "open-workspace-desktop")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(manifest) = resp.json::<DesktopManifest>().await {
                let latest = manifest.version.trim_start_matches('v').to_string();
                let sha_changed = !local_sha.is_empty()
                    && !manifest.commit.is_empty()
                    && !manifest.commit.starts_with(local_sha)
                    && !local_sha.starts_with(&manifest.commit);
                let has_update = latest != current || sha_changed;
                let download_url = if manifest.release_url.is_empty() {
                    RELEASE_PAGE_URL.to_string()
                } else {
                    manifest.release_url
                };
                let latest_display = if sha_changed && latest == current {
                    format!("{latest} ({})", &manifest.commit[..manifest.commit.len().min(7)])
                } else {
                    latest
                };
                return Ok(UpdateCheckResult {
                    current,
                    latest: latest_display,
                    has_update,
                    download_url,
                });
            }
        }
    }

    // 2. Fallback to GitHub Releases API tag desktop-latest
    let resp = client
        .get(RELEASE_TAG_API)
        .header("User-Agent", "open-workspace-desktop")
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("GitHub Releases returned HTTP {}", resp.status()));
    }
    let rel: GithubRelease = resp.json().await.map_err(|e| e.to_string())?;
    let latest = rel.tag_name.trim_start_matches('v').to_string();
    let has_update = latest != current && latest != "desktop-latest";

    Ok(UpdateCheckResult {
        current,
        latest,
        has_update,
        download_url: rel.html_url,
    })
}

/// Periodically checks for Desktop updates according to the user's configured UpdateCheckInterval.
pub async fn run_update_scheduler(
    client: Client,
    interval_shared: Arc<Mutex<UpdateCheckInterval>>,
    dnd_shared: Arc<Mutex<bool>>,
    update_info: Arc<Mutex<Option<UpdateCheckResult>>>,
) {
    let mut ran_startup = false;
    let mut elapsed_secs = 0u64;
    let mut last_notified_version = String::new();

    loop {
        let interval = *interval_shared.lock().unwrap_or_else(|e| e.into_inner());
        let should_run = match interval {
            UpdateCheckInterval::Off => false,
            UpdateCheckInterval::OnStartup => {
                if !ran_startup {
                    ran_startup = true;
                    true
                } else {
                    false
                }
            }
            _ => {
                if !ran_startup {
                    ran_startup = true;
                    true
                } else if let Some(period) = interval.seconds() {
                    elapsed_secs >= period
                } else {
                    false
                }
            }
        };

        if should_run {
            elapsed_secs = 0;
            if let Ok(res) = check_for_updates(&client).await {
                if res.has_update && res.latest != last_notified_version {
                    last_notified_version = res.latest.clone();
                    let is_dnd = *dnd_shared.lock().unwrap_or_else(|e| e.into_inner());
                    if !is_dnd {
                        let _ = notify_rust::Notification::new()
                            .summary("Open Workspace Desktop update available")
                            .body(&format!("Version {} is ready to download.", res.latest))
                            .show();
                    }
                }
                if let Ok(mut info) = update_info.lock() {
                    *info = Some(res);
                }
            }
        }

        // Sleep in 60s ticks so changing the interval in Settings takes effect promptly without busy-waiting
        tokio::time::sleep(Duration::from_secs(60)).await;
        elapsed_secs = elapsed_secs.saturating_add(60);
    }
}

use reqwest::Client;
use serde::Deserialize;

const RELEASES_API: &str = "https://api.github.com/repos/Literally-davca/open-workspace/releases/latest";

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

pub async fn check_for_updates(client: &Client) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let resp = client
        .get(RELEASES_API)
        .header("User-Agent", "open-workspace-desktop")
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("GitHub Releases returned HTTP {}", resp.status()));
    }
    let rel: GithubRelease = resp.json().await.map_err(|e| e.to_string())?;
    let clean_latest = rel.tag_name.trim_start_matches('v').to_string();
    let has_update = clean_latest != current && !clean_latest.starts_with("craft-wasm");

    Ok(UpdateCheckResult {
        current,
        latest: clean_latest,
        has_update,
        download_url: rel.html_url,
    })
}

use crate::config::UpdateCheckInterval;
use eframe::egui;
use futures_util::StreamExt;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const RELEASE_DOWNLOAD_BASE: &str =
    "https://github.com/Literally-davca/open-workspace/releases/download/desktop-latest";
const MANIFEST_URL: &str =
    "https://github.com/Literally-davca/open-workspace/releases/download/desktop-latest/desktop-latest.json";
const RELEASE_TAG_API: &str =
    "https://api.github.com/repos/Literally-davca/open-workspace/releases/tags/desktop-latest";
const RELEASE_PAGE_URL: &str =
    "https://github.com/Literally-davca/open-workspace/releases/tag/desktop-latest";
/// Raw Windows binary published by the desktop workflow for self-update.
pub const WINDOWS_EXE_ASSET: &str = "OpenWorkspaceDesktop-x86_64.exe";

/// Argument that turns this executable into the elevated update helper:
/// `--apply-update <staged-exe> --sha256 <hex>`. See
/// [`try_handle_apply_update_args`], which `main` must call before the
/// single-instance check.
pub const APPLY_UPDATE_ARG: &str = "--apply-update";
/// Companion argument carrying the expected SHA-256 of the staged exe.
pub const APPLY_UPDATE_SHA256_ARG: &str = "--sha256";

#[derive(Debug, Deserialize)]
struct DesktopManifest {
    version: String,
    #[serde(default)]
    commit: String,
    #[serde(default)]
    release_url: String,
    /// Direct download of the raw Windows .exe (self-update, no installer).
    #[serde(default)]
    windows_exe_url: String,
    #[serde(default)]
    windows_exe_sha256: String,
    #[serde(default)]
    windows_exe_size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Clone)]
pub struct UpdateCheckResult {
    pub current: String,
    pub latest: String,
    pub has_update: bool,
    /// Release page (fallback / "what's new").
    pub download_url: String,
    /// Raw exe for in-place self-update, when the release provides one.
    pub exe_url: Option<String>,
    pub exe_sha256: Option<String>,
    pub exe_size: Option<u64>,
}

pub fn current_build_sha() -> &'static str {
    option_env!("OPEN_WORKSPACE_BUILD_SHA").unwrap_or("")
}

/// Numeric semver-ish comparison: "0.10.0" > "0.9.0", and an older release
/// is never offered as an "update" (the old code used string inequality).
fn version_newer(latest: &str, current: &str) -> bool {
    fn parts(v: &str) -> Vec<u64> {
        v.trim_start_matches('v')
            .split(|c: char| !c.is_ascii_digit())
            .filter(|s| !s.is_empty())
            .map(|s| s.parse::<u64>().unwrap_or(0))
            .collect()
    }
    let (a, b) = (parts(latest), parts(current));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x > y;
        }
    }
    false
}

pub async fn check_for_updates(client: &Client) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let local_sha = current_build_sha();

    // 1. Prefer the lightweight desktop-latest.json manifest.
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
                let has_update =
                    version_newer(&latest, &current) || (latest == current && sha_changed);
                let download_url = if manifest.release_url.is_empty() {
                    RELEASE_PAGE_URL.to_string()
                } else {
                    manifest.release_url
                };
                let latest_display = if sha_changed && latest == current {
                    format!(
                        "{latest} ({})",
                        &manifest.commit[..manifest.commit.len().min(7)]
                    )
                } else {
                    latest
                };
                // Older manifests have no exe fields: fall back to the
                // well-known asset name; the checksum is then fetched from
                // SHA256SUMS.txt during the update itself.
                let exe_url = if manifest.windows_exe_url.is_empty() {
                    Some(format!("{RELEASE_DOWNLOAD_BASE}/{WINDOWS_EXE_ASSET}"))
                } else {
                    Some(manifest.windows_exe_url)
                };
                return Ok(UpdateCheckResult {
                    current,
                    latest: latest_display,
                    has_update,
                    download_url,
                    exe_url,
                    exe_sha256: (!manifest.windows_exe_sha256.is_empty())
                        .then_some(manifest.windows_exe_sha256),
                    exe_size: (manifest.windows_exe_size > 0).then_some(manifest.windows_exe_size),
                });
            }
        }
    }

    // 2. Fallback to the GitHub Releases API.
    let resp = client
        .get(RELEASE_TAG_API)
        .header("User-Agent", "open-workspace-desktop")
        .send()
        .await
        .map_err(|e| format!("Nepodařilo se spojit s GitHubem: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Kontrola aktualizací selhala (GitHub vrátil HTTP {}).",
            resp.status().as_u16()
        ));
    }
    let rel: GithubRelease = resp
        .json()
        .await
        .map_err(|e| format!("Nečitelná odpověď GitHubu: {e}"))?;
    let latest = rel.tag_name.trim_start_matches('v').to_string();
    // The rolling "desktop-latest" tag is not a version; without a manifest
    // we cannot tell whether it is newer, so only offer it when the tag
    // really looks like a newer version.
    let has_update = latest != "desktop-latest" && version_newer(&latest, &current);
    let exe_asset = rel.assets.iter().find(|a| a.name == WINDOWS_EXE_ASSET);

    Ok(UpdateCheckResult {
        current,
        latest,
        has_update,
        download_url: rel.html_url,
        exe_url: exe_asset.map(|a| a.browser_download_url.clone()),
        exe_sha256: exe_asset.and_then(|a| {
            a.digest
                .as_ref()
                .and_then(|d| d.strip_prefix("sha256:").map(|s| s.to_string()))
        }),
        exe_size: exe_asset.map(|a| a.size).filter(|s| *s > 0),
    })
}

/// Progress of a running self-update, shown in the UI.
#[derive(Debug, Clone)]
pub enum UpdateProgress {
    Downloading { done: u64, total: Option<u64> },
    Verifying,
    Installing,
    Restarting,
    Failed(String),
}

impl UpdateProgress {
    pub fn label(&self) -> String {
        match self {
            UpdateProgress::Downloading { done, total } => match total {
                Some(total) if *total > 0 => format!(
                    "Stahuji aktualizaci… {} %",
                    (*done as f64 / *total as f64 * 100.0).round() as u64
                ),
                _ => format!("Stahuji aktualizaci… {:.1} MB", *done as f64 / 1_048_576.0),
            },
            UpdateProgress::Verifying => "Ověřuji stažený soubor…".to_string(),
            UpdateProgress::Installing => "Instaluji aktualizaci…".to_string(),
            UpdateProgress::Restarting => "Restartuji aplikaci…".to_string(),
            UpdateProgress::Failed(msg) => msg.clone(),
        }
    }

    pub fn fraction(&self) -> Option<f32> {
        match self {
            UpdateProgress::Downloading { done, total } => total
                .filter(|t| *t > 0)
                .map(|t| (*done as f32 / t as f32).clamp(0.0, 1.0)),
            UpdateProgress::Verifying => Some(0.95),
            UpdateProgress::Installing | UpdateProgress::Restarting => Some(1.0),
            UpdateProgress::Failed(_) => None,
        }
    }
}

fn sibling_with_suffix(exe: &std::path::Path, suffix: &str) -> PathBuf {
    let ext = exe.extension().and_then(|e| e.to_str()).unwrap_or("exe");
    exe.with_extension(format!("{ext}.{suffix}"))
}

/// Fetches the expected SHA-256 for the exe asset from SHA256SUMS.txt
/// published next to it. Returns None when unavailable.
async fn fetch_expected_sha256(client: &Client) -> Option<String> {
    let url = format!("{RELEASE_DOWNLOAD_BASE}/SHA256SUMS.txt");
    let text = client
        .get(&url)
        .header("User-Agent", "open-workspace-desktop")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;
    parse_sha256sums(&text, WINDOWS_EXE_ASSET)
}

fn parse_sha256sums(text: &str, asset: &str) -> Option<String> {
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let (Some(hash), Some(name)) = (parts.next(), parts.next()) else {
            continue;
        };
        if name.trim_start_matches('*') == asset
            && hash.len() == 64
            && hash.chars().all(|c| c.is_ascii_hexdigit())
        {
            return Some(hash.to_lowercase());
        }
    }
    None
}

/// Result of streaming a download to disk: everything verification needs
/// without re-reading the file.
#[derive(Debug)]
struct DownloadedFile {
    size: u64,
    sha256: String,
    head: [u8; 2],
}

/// Streams `url` to `path`, hashing as it goes. On any failure the partial
/// file is removed so a truncated download can never be installed.
async fn download_to_file(
    client: &Client,
    url: &str,
    path: &std::path::Path,
    expected_size: Option<u64>,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<DownloadedFile, String> {
    let resp = client
        .get(url)
        .header("User-Agent", "open-workspace-desktop")
        .send()
        .await
        .map_err(|e| format!("Stažení aktualizace selhalo: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Stažení aktualizace selhalo (server vrátil HTTP {}). Zkuste to prosím později.",
            resp.status().as_u16()
        ));
    }
    let total = resp.content_length().or(expected_size);
    let mut stream = resp.bytes_stream();
    let mut file = std::fs::File::create(path).map_err(|e| {
        format!(
            "Nelze zapisovat do složky {}: {e}. Zkontrolujte, že je na disku dost místa a složka není jen pro čtení.",
            path.parent().map(|p| p.display().to_string()).unwrap_or_default()
        )
    })?;
    let mut hasher = Sha256::new();
    let mut done: u64 = 0;
    let mut head = [0u8; 2];
    let mut head_filled = 0usize;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| {
            let _ = std::fs::remove_file(path);
            format!("Stažení aktualizace bylo přerušeno: {e}")
        })?;
        if head_filled < 2 {
            let take = (2 - head_filled).min(chunk.len());
            head[head_filled..head_filled + take].copy_from_slice(&chunk[..take]);
            head_filled += take;
        }
        hasher.update(&chunk);
        file.write_all(&chunk).map_err(|e| {
            let _ = std::fs::remove_file(path);
            format!("Zápis aktualizace na disk selhal: {e}")
        })?;
        done += chunk.len() as u64;
        on_progress(done, total);
    }
    file.sync_all().ok();
    Ok(DownloadedFile {
        size: done,
        sha256: format!("{:x}", hasher.finalize()),
        head,
    })
}

/// Verifies a downloaded update before the installed binary is touched:
/// non-empty, PE ("MZ") header, expected size and SHA-256 when known.
fn verify_download(
    downloaded: &DownloadedFile,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
) -> Result<(), String> {
    if downloaded.size == 0 || downloaded.head != *b"MZ" {
        return Err(
            "Stažený soubor není platná aplikace pro Windows. Aktualizace byla zrušena, vaše verze zůstává beze změny.".to_string(),
        );
    }
    if let Some(expected_size) = expected_size {
        if downloaded.size != expected_size {
            return Err(format!(
                "Stažený soubor má jinou velikost, než se čekalo ({} místo {expected_size} B). Aktualizace byla zrušena.",
                downloaded.size
            ));
        }
    }
    if let Some(expected) = expected_sha256 {
        if downloaded.sha256 != expected.to_lowercase() {
            return Err(
                "Kontrolní součet staženého souboru nesouhlasí. Aktualizace byla zrušena, vaše verze zůstává beze změny.".to_string(),
            );
        }
    }
    Ok(())
}

/// Moves a file, falling back to copy+delete across volumes (the staged
/// update for the elevated helper lives in %TEMP%, which is not
/// guaranteed to be on the same drive as the installation).
fn move_file(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    match std::fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(_) => {
            std::fs::copy(from, to)?;
            let _ = std::fs::remove_file(from);
            Ok(())
        }
    }
}

/// Swaps the downloaded binary into place: current -> `<exe>.old`,
/// `<exe>.new` -> current. A failure in the second step rolls the old
/// binary back, so the installation is never left without an executable.
fn swap_binaries(
    current_exe: &std::path::Path,
    new_path: &std::path::Path,
    old_path: &std::path::Path,
) -> Result<(), String> {
    let _ = std::fs::remove_file(old_path);
    std::fs::rename(current_exe, old_path).map_err(|e| {
        format!(
            "Aktualizaci se nepodařilo nainstalovat (nelze přejmenovat běžící aplikaci): {e}. \
             Pokud je aplikace nainstalovaná v Program Files, aktualizace potřebuje práva správce."
        )
    })?;
    if let Err(e) = move_file(new_path, current_exe) {
        // Roll back: remove any partial copy, put the old binary back.
        let _ = std::fs::remove_file(current_exe);
        let _ = std::fs::rename(old_path, current_exe);
        return Err(format!(
            "Aktualizaci se nepodařilo dokončit: {e}. Původní verze byla obnovena."
        ));
    }
    Ok(())
}

/// True when the folder containing `exe` accepts new files — i.e. an
/// in-place self-update can work without elevation. Per-user installs
/// pass; a Program Files install run without admin rights does not.
/// Probed with a real create+delete, because ACLs make metadata checks
/// (`readonly()`) unreliable on Windows.
fn install_dir_writable_for(exe: &std::path::Path) -> bool {
    let Some(dir) = exe.parent() else {
        return false;
    };
    for attempt in 0..10 {
        let probe = dir.join(format!(
            ".ow-update-write-test-{}-{attempt}",
            std::process::id()
        ));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe)
        {
            Ok(mut f) => {
                let wrote = f.write_all(b"ok").is_ok();
                drop(f);
                let _ = std::fs::remove_file(&probe);
                return wrote;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return false,
        }
    }
    false
}

/// Whether the running installation can self-update in place, or will
/// need the UAC helper / a per-user reinstall. The UI can use this to
/// warn before the user clicks "Aktualizovat".
#[allow(dead_code)] // for the UI; not wired yet
pub fn install_folder_is_writable() -> bool {
    std::env::current_exe()
        .map(|exe| install_dir_writable_for(&exe))
        .unwrap_or(false)
}

fn is_program_files_path(exe: &std::path::Path) -> bool {
    let path = exe.to_string_lossy().replace('/', "\\").to_lowercase();
    path.contains("\\program files\\") || path.contains("\\program files (x86)\\")
}

/// Czech, actionable explanation for a Program Files install that cannot
/// be updated in place, with both ways out.
fn admin_required_guidance(exe: &std::path::Path, download_url: &str) -> String {
    let location = if is_program_files_path(exe) {
        "Aplikace je nainstalovaná v Program Files, kam bez práv správce nelze zapisovat"
    } else {
        "Do složky aplikace nelze zapisovat bez práv správce"
    };
    format!(
        "{location} ({}), takže aktualizaci nelze nainstalovat přímo. \
         Máte dvě možnosti: 1) zkuste aktualizaci znovu a potvrďte výzvu Windows (UAC) \
         k povolení změn – aktualizace se pak dokončí se zvýšenými právy; \
         2) přeinstalujte aplikaci instalátorem pro jednoho uživatele (bez práv správce) \
         ze stránky vydání: {download_url} – účty a nastavení v AppData zůstanou zachované.",
        exe.parent()
            .map(|p| p.display().to_string())
            .unwrap_or_default()
    )
}

fn sha256_of_file(path: &std::path::Path) -> Result<String, String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("Nelze otevřít stažený soubor {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buf)
            .map_err(|e| format!("Nelze přečíst stažený soubor {}: {e}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Installs a staged update over `current_exe` (the elevated helper's
/// core). The staged file is re-verified here — PE header and the exact
/// SHA-256 the unelevated parent computed after download — so nothing
/// that swapped the temp file in between can get itself installed with
/// admin rights. Rollback matches the normal self-update path.
fn apply_staged_update(
    staged: &std::path::Path,
    expected_sha256: &str,
    current_exe: &std::path::Path,
) -> Result<(), String> {
    if staged == current_exe {
        return Err("Stažený soubor aktualizace je totožný s běžící aplikací.".to_string());
    }
    let head = {
        use std::io::Read;
        let mut buf = [0u8; 2];
        let mut file = std::fs::File::open(staged).map_err(|e| {
            format!(
                "Stažený soubor aktualizace {} nelze otevřít: {e}",
                staged.display()
            )
        })?;
        file.read_exact(&mut buf).map_err(|_| {
            "Stažený soubor aktualizace je poškozený. Aktualizace byla zrušena.".to_string()
        })?;
        buf
    };
    if head != *b"MZ" {
        return Err(
            "Stažený soubor není platná aplikace pro Windows. Aktualizace byla zrušena, původní verze zůstává beze změny.".to_string(),
        );
    }
    if sha256_of_file(staged)? != expected_sha256.to_lowercase() {
        return Err(
            "Kontrolní součet staženého souboru nesouhlasí. Aktualizace byla zrušena, původní verze zůstává beze změny.".to_string(),
        );
    }
    let old_path = sibling_with_suffix(current_exe, "old");
    swap_binaries(current_exe, staged, &old_path)
}

/// Elevated-helper entry point. `main` must call this FIRST, before the
/// single-instance check (the unelevated parent is still running and
/// holds the mutex while the helper swaps the binary):
///
/// ```ignore
/// fn main() -> eframe::Result<()> {
///     if let Some(result) = updater::try_handle_apply_update_args() {
///         std::process::exit(match result {
///             Ok(()) => 0,
///             Err(msg) => { eprintln!("{msg}"); 1 }
///         });
///     }
///     // … existing startup (single instance, cleanup, UI) …
/// }
/// ```
///
/// Returns `None` for a normal launch. When `--apply-update <file>
/// --sha256 <hex>` is present, installs the staged file over this
/// executable, starts the new version with `--after-update`, and returns
/// the outcome; the caller exits with 0/1 so the parent can report
/// success or show the Czech guidance instead of vanishing silently.
#[allow(dead_code)] // main must call this; see doc comment
pub fn try_handle_apply_update_args() -> Option<Result<(), String>> {
    let args: Vec<String> = std::env::args().collect();
    let pos = args.iter().position(|a| a == APPLY_UPDATE_ARG)?;
    let staged = args.get(pos + 1).map(PathBuf::from);
    let sha256 = args
        .iter()
        .position(|a| a == APPLY_UPDATE_SHA256_ARG)
        .and_then(|i| args.get(i + 1))
        .cloned();
    Some((|| {
        let staged = staged.ok_or_else(|| {
            "Chybí cesta ke staženému souboru aktualizace (--apply-update <soubor>).".to_string()
        })?;
        // Mandatory: the helper must never install an unverified file
        // with admin rights.
        let sha256 = sha256.ok_or_else(|| {
            "Chybí kontrolní součet aktualizace (--sha256 <hex>). Aktualizace byla zrušena."
                .to_string()
        })?;
        let current_exe = std::env::current_exe()
            .map_err(|e| format!("Nepodařilo se zjistit umístění aplikace: {e}"))?;
        apply_staged_update(&staged, &sha256, &current_exe)?;
        // Start the new version; --after-update makes it wait for the
        // unelevated parent (still holding the single-instance mutex)
        // to exit instead of activating its window.
        std::process::Command::new(&current_exe)
            .arg("--after-update")
            .spawn()
            .map_err(|e| {
                format!(
                    "Nová verze je nainstalovaná, ale nepodařilo se ji spustit: {e}. Spusťte prosím aplikaci ručně."
                )
            })?;
        Ok(())
    })())
}

/// Downloads the new binary, verifies it, swaps it in place of the running
/// executable and spawns the new version. No installer involved.
///
/// On Windows a running .exe cannot be overwritten but *can* be renamed,
/// so: current exe -> `<exe>.old`, downloaded `<exe>.new` -> exe name,
/// spawn it with `--after-update` (so single-instance waits for us to exit
/// instead of activating this dying window), then the caller exits.
/// Any failure before the swap leaves the installation untouched; a failure
/// during the swap rolls the old binary back. Configuration and accounts
/// live in AppData and are not touched. `<exe>.old` is cleaned up on the
/// next start (see platform::cleanup_update_leftovers).
pub async fn download_and_install_update(
    client: &Client,
    info: &UpdateCheckResult,
    progress: Arc<Mutex<Option<UpdateProgress>>>,
    ctx: egui::Context,
) -> Result<(), String> {
    let set_progress = |p: UpdateProgress| {
        if let Ok(mut slot) = progress.lock() {
            *slot = Some(p);
        }
        ctx.request_repaint();
    };

    let exe_url = info.exe_url.clone().ok_or_else(|| {
        "Tato verze zatím neobsahuje soubor pro automatickou aktualizaci. Stáhněte prosím instalátor ze stránky vydání.".to_string()
    })?;
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Nepodařilo se zjistit umístění aplikace: {e}"))?;
    let old_path = sibling_with_suffix(&current_exe, "old");

    // --- Decide BEFORE downloading whether the install folder is
    // writable. A Program Files install used to download the whole
    // update and only then fail creating <exe>.new with a cryptic
    // error. Now it stages the download in %TEMP% and finishes through
    // the elevated helper (UAC), with a Czech explanation if the user
    // declines. ---
    let writable = install_dir_writable_for(&current_exe);
    let new_path = if writable {
        // Same directory => same volume, so the final rename is atomic
        // and cannot half-copy.
        sibling_with_suffix(&current_exe, "new")
    } else {
        std::env::temp_dir().join(format!(
            "OpenWorkspaceDesktop-update-{}.exe",
            std::process::id()
        ))
    };
    let _ = std::fs::remove_file(&new_path);
    set_progress(UpdateProgress::Downloading {
        done: 0,
        total: info.exe_size,
    });
    let downloaded = download_to_file(client, &exe_url, &new_path, info.exe_size, |done, total| {
        set_progress(UpdateProgress::Downloading { done, total });
    })
    .await?;

    // --- Verify before touching the installed binary. ---
    set_progress(UpdateProgress::Verifying);
    let expected_sha = match &info.exe_sha256 {
        Some(s) => Some(s.to_lowercase()),
        None => fetch_expected_sha256(client).await,
    };
    if let Err(msg) = verify_download(&downloaded, info.exe_size, expected_sha.as_deref()) {
        let _ = std::fs::remove_file(&new_path);
        return Err(msg);
    }

    // --- Install. ---
    set_progress(UpdateProgress::Installing);
    if !writable {
        // Program Files (or otherwise unwritable) install: hand the
        // verified staged file to an elevated copy of ourselves. The
        // helper re-checks the SHA-256 before swapping, and we wait for
        // its exit code so a failure is reported here instead of the
        // app silently closing. This blocks the calling tokio worker
        // while the UAC prompt is up; the UI thread is unaffected.
        #[cfg(target_os = "windows")]
        {
            let args = vec![
                APPLY_UPDATE_ARG.to_string(),
                new_path.to_string_lossy().into_owned(),
                APPLY_UPDATE_SHA256_ARG.to_string(),
                downloaded.sha256.clone(),
            ];
            let result = crate::platform::run_elevated_and_wait(
                &current_exe,
                &args,
                Duration::from_secs(180),
            );
            let _ = std::fs::remove_file(&new_path);
            return match result {
                Ok(0) => {
                    // The helper already started the new version with
                    // --after-update; release the mutex so it can claim
                    // the single-instance slot immediately, then the
                    // caller exits.
                    crate::platform::release_single_instance();
                    set_progress(UpdateProgress::Restarting);
                    Ok(())
                }
                Ok(code) => Err(format!(
                    "Aktualizaci se zvýšenými právy se nepodařilo dokončit (pomocný proces skončil s kódem {code}). Původní verze zůstává nainstalovaná. {}",
                    admin_required_guidance(&current_exe, &info.download_url)
                )),
                Err(crate::platform::ElevatedRunError::Cancelled) => Err(format!(
                    "Aktualizace byla zrušena, protože nebyla potvrzena výzva Windows (UAC) k povolení změn. {}",
                    admin_required_guidance(&current_exe, &info.download_url)
                )),
                Err(crate::platform::ElevatedRunError::Failed(msg)) => Err(format!(
                    "Nepodařilo se spustit aktualizaci se zvýšenými právy: {msg} {}",
                    admin_required_guidance(&current_exe, &info.download_url)
                )),
            };
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = std::fs::remove_file(&new_path);
            return Err(admin_required_guidance(&current_exe, &info.download_url));
        }
    }

    // Swap binaries, with rollback.
    if let Err(msg) = swap_binaries(&current_exe, &new_path, &old_path) {
        let _ = std::fs::remove_file(&new_path);
        return Err(msg);
    }

    // --- Spawn the new version and let the caller exit. ---
    set_progress(UpdateProgress::Restarting);
    // Release the single-instance mutex first so the new process can claim
    // it immediately; --after-update additionally makes it wait for us.
    crate::platform::release_single_instance();
    match std::process::Command::new(&current_exe)
        .arg("--after-update")
        .spawn()
    {
        Ok(_) => Ok(()),
        Err(e) => Err(format!(
            "Nová verze je nainstalovaná, ale nepodařilo se ji spustit: {e}. Spusťte prosím aplikaci ručně."
        )),
    }
}

/// Periodically checks for updates according to the configured interval.
pub async fn run_update_scheduler(
    client: Client,
    interval_shared: Arc<Mutex<UpdateCheckInterval>>,
    dnd_shared: Arc<Mutex<bool>>,
    update_info: Arc<Mutex<Option<UpdateCheckResult>>>,
    ctx: egui::Context,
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
                            .summary("Open Workspace – je dostupná aktualizace")
                            .body(&format!(
                                "Verze {} je připravená. Nainstalujete ji jedním kliknutím v aplikaci.",
                                res.latest
                            ))
                            .show();
                    }
                }
                if let Ok(mut info) = update_info.lock() {
                    *info = Some(res);
                }
                // The banner must appear without waiting for a mouse move.
                ctx.request_repaint();
            }
        }

        tokio::time::sleep(Duration::from_secs(60)).await;
        elapsed_secs = elapsed_secs.saturating_add(60);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comparison_is_numeric_and_directional() {
        assert!(version_newer("0.10.0", "0.9.0"));
        assert!(version_newer("v1.0.0", "0.9.9"));
        assert!(!version_newer("0.9.0", "0.10.0"));
        assert!(!version_newer("0.1.0", "0.1.0"));
        assert!(!version_newer("desktop-latest", "0.1.0"));
    }

    #[test]
    fn parses_sha256sums() {
        let text = "abc  OpenWorkspaceDesktop-Setup-x86_64.exe\n\
                    0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  OpenWorkspaceDesktop-x86_64.exe\n";
        assert_eq!(
            parse_sha256sums(text, WINDOWS_EXE_ASSET).as_deref(),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert_eq!(parse_sha256sums(text, "missing.exe"), None);
    }
    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ow-desktop-updater-test-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    #[test]
    fn verify_download_accepts_valid_pe_and_rejects_bad_files() {
        let bytes = b"MZ fake pe payload";
        let ok = DownloadedFile {
            size: bytes.len() as u64,
            sha256: sha256_hex(bytes),
            head: *b"MZ",
        };
        assert!(verify_download(&ok, Some(bytes.len() as u64), Some(&sha256_hex(bytes))).is_ok());
        // No expected size/hash known: header check still applies.
        assert!(verify_download(&ok, None, None).is_ok());

        let not_pe = DownloadedFile {
            head: *b"PK",
            ..DownloadedFile {
                size: ok.size,
                sha256: ok.sha256.clone(),
                head: ok.head,
            }
        };
        assert!(verify_download(&not_pe, None, None).is_err());
        let empty = DownloadedFile {
            size: 0,
            sha256: sha256_hex(b""),
            head: [0, 0],
        };
        assert!(verify_download(&empty, None, None).is_err());
        assert!(verify_download(&ok, Some(999), None).is_err());
        assert!(verify_download(&ok, None, Some(&sha256_hex(b"other"))).is_err());
    }

    #[test]
    fn swap_binaries_installs_new_and_keeps_old() {
        let dir = temp_dir("swap-ok");
        let current = dir.join("app.exe");
        let new = dir.join("app.exe.new");
        let old = dir.join("app.exe.old");
        std::fs::write(&current, b"MZ old").unwrap();
        std::fs::write(&new, b"MZ new").unwrap();
        swap_binaries(&current, &new, &old).unwrap();
        assert_eq!(std::fs::read(&current).unwrap(), b"MZ new");
        assert_eq!(std::fs::read(&old).unwrap(), b"MZ old");
        assert!(!new.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn swap_binaries_rolls_back_when_new_is_missing() {
        let dir = temp_dir("swap-rollback");
        let current = dir.join("app.exe");
        let new = dir.join("app.exe.new");
        let old = dir.join("app.exe.old");
        std::fs::write(&current, b"MZ old").unwrap();
        // `new` deliberately absent: second rename fails, old must return.
        assert!(swap_binaries(&current, &new, &old).is_err());
        assert_eq!(std::fs::read(&current).unwrap(), b"MZ old");
        assert!(!old.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn install_dir_writability_probe() {
        let dir = temp_dir("writable");
        let exe = dir.join("app.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        assert!(install_dir_writable_for(&exe));
        // The probe file must not be left behind.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&dir);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = temp_dir("readonly");
            let exe = dir.join("app.exe");
            std::fs::write(&exe, b"MZ").unwrap();
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
            let writable = install_dir_writable_for(&exe);
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
            // Root ignores directory permissions; only assert otherwise.
            let euid_is_root = std::fs::read_to_string("/proc/self/status")
                .map(|s| {
                    s.lines()
                        .find(|l| l.starts_with("Uid:"))
                        .and_then(|l| l.split_whitespace().nth(2))
                        .is_some_and(|uid| uid == "0")
                })
                .unwrap_or(false);
            if !euid_is_root {
                assert!(!writable);
            }
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn program_files_guidance_is_actionable() {
        let exe = PathBuf::from(r"C:\Program Files\Open Workspace\OpenWorkspaceDesktop.exe");
        assert!(is_program_files_path(&exe));
        assert!(!is_program_files_path(&PathBuf::from(
            r"C:\Users\david\AppData\Local\Programs\Open Workspace\app.exe"
        )));
        let msg = admin_required_guidance(&exe, "https://example.eu/releases");
        assert!(msg.contains("Program Files"), "{msg}");
        assert!(msg.contains("UAC"), "{msg}");
        assert!(msg.contains("jednoho uživatele"), "{msg}");
        assert!(msg.contains("https://example.eu/releases"), "{msg}");
    }

    #[test]
    fn apply_staged_update_verifies_before_swapping() {
        let dir = temp_dir("apply-staged");
        let current = dir.join("app.exe");
        let staged = dir.join("staged.exe");
        std::fs::write(&current, b"MZ old").unwrap();
        std::fs::write(&staged, b"MZ new").unwrap();

        // Wrong checksum: nothing is touched.
        assert!(apply_staged_update(&staged, &sha256_hex(b"other"), &current).is_err());
        assert_eq!(std::fs::read(&current).unwrap(), b"MZ old");
        assert!(staged.exists());

        // Not a PE binary: refused even with a matching checksum.
        let not_pe = dir.join("not-pe.exe");
        std::fs::write(&not_pe, b"PK zip").unwrap();
        assert!(apply_staged_update(&not_pe, &sha256_hex(b"PK zip"), &current).is_err());
        assert_eq!(std::fs::read(&current).unwrap(), b"MZ old");

        // Correct staged file installs, old binary kept for cleanup.
        apply_staged_update(&staged, &sha256_hex(b"MZ new"), &current).unwrap();
        assert_eq!(std::fs::read(&current).unwrap(), b"MZ new");
        assert_eq!(std::fs::read(dir.join("app.exe.old")).unwrap(), b"MZ old");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn download_to_file_streams_hashes_and_verifies() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let payload: Vec<u8> = b"MZ"
            .iter()
            .copied()
            .chain((0..100_000u32).map(|i| (i % 251) as u8))
            .collect();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let body = payload.clone();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
        });
        let dir = temp_dir("download");
        let path = dir.join("app.exe.new");
        let client = Client::new();
        let downloaded = download_to_file(
            &client,
            &format!("http://{addr}/OpenWorkspaceDesktop-x86_64.exe"),
            &path,
            Some(payload.len() as u64),
            |_, _| {},
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(downloaded.size, payload.len() as u64);
        assert_eq!(downloaded.sha256, sha256_hex(&payload));
        assert_eq!(std::fs::read(&path).unwrap(), payload);
        verify_download(
            &downloaded,
            Some(payload.len() as u64),
            Some(&sha256_hex(&payload)),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn download_to_file_rejects_http_error_without_leaving_file() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf).await;
            socket
                .write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let dir = temp_dir("download-404");
        let path = dir.join("app.exe.new");
        let client = Client::new();
        let result = download_to_file(
            &client,
            &format!("http://{addr}/missing.exe"),
            &path,
            None,
            |_, _| {},
        )
        .await;
        server.await.unwrap();
        assert!(result.is_err());
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

use crate::config::{read_token, AccountConfig, SyncMode};
#[cfg_attr(target_os = "linux", allow(unused_imports))]
use crate::platform::decode_console_bytes;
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

/// Health of one account, derived from the last operation. The UI must
/// never claim "up to date" when the last operation actually failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncHealth {
    Unknown,
    Ok,
    Paused,
    Error,
    Working,
}

#[derive(Debug, Clone)]
pub struct SyncStatus {
    pub last_sync: String,
    pub synced_files: usize,
    pub conflicts: usize,
    pub detail: String,
    pub health: SyncHealth,
    pub recent_items: Vec<SyncActivityEntry>,
}

impl Default for SyncStatus {
    fn default() -> Self {
        Self {
            last_sync: "zatím nikdy".to_string(),
            synced_files: 0,
            conflicts: 0,
            detail: "Zatím neproběhla žádná synchronizace.".to_string(),
            health: SyncHealth::Unknown,
            recent_items: Vec::new(),
        }
    }
}

impl SyncStatus {
    pub fn error(detail: impl Into<String>) -> Self {
        Self {
            last_sync: Local::now().format("%H:%M").to_string(),
            detail: detail.into(),
            health: SyncHealth::Error,
            ..Default::default()
        }
    }

    pub fn working(detail: impl Into<String>) -> Self {
        Self {
            detail: detail.into(),
            health: SyncHealth::Working,
            ..Default::default()
        }
    }
}

fn fmt_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} kB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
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

/// One shared drive the account belongs to, as shown in the desktop UI
/// with a folder_shared icon + badge. On the mounted WebDAV drive the
/// same drive is just a top-level folder (`W:\<name>`) that Explorer
/// cannot tell apart from the user's own folders, so the desktop app
/// lists them explicitly instead of writing marker files (desktop.ini)
/// into a folder other members share.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedDriveInfo {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// "manager" | "editor" | "viewer"; None for an admin who sees a
    /// drive they are not a member of.
    pub role: Option<String>,
    pub member_count: usize,
}

/// Last shared-drive fetch for one account. `loaded` separates "not
/// fetched yet / fetch failed" from a genuinely empty list, so the UI
/// never claims the user has no shared drives on a network error.
#[derive(Debug, Clone, Default)]
pub struct SharedDrivesSnapshot {
    pub drives: Vec<SharedDriveInfo>,
    pub loaded: bool,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SharedDrivesResponse {
    #[serde(default)]
    shared_drives: Vec<RemoteSharedDrive>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RemoteSharedDrive {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    my_role: Option<String>,
    #[serde(default)]
    members: Vec<serde_json::Value>,
}

/// Tolerant parse of `GET /api/drive/shared-drives`: unknown fields are
/// ignored, entries without an id/name are dropped and an unknown role
/// is shown as no role rather than leaking a raw server string to the UI.
fn parse_shared_drives(payload: SharedDrivesResponse) -> Vec<SharedDriveInfo> {
    payload
        .shared_drives
        .into_iter()
        .filter(|d| !d.id.trim().is_empty() && !d.name.trim().is_empty())
        .map(|d| SharedDriveInfo {
            id: d.id,
            name: d.name.trim().to_string(),
            description: d
                .description
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            role: d
                .my_role
                .filter(|r| matches!(r.as_str(), "manager" | "editor" | "viewer")),
            member_count: d.members.len(),
        })
        .collect()
}

/// Fetches the account's shared drives from the existing web API; the
/// desktop bearer token is accepted there (`requireUser`), so no
/// server change is needed.
pub async fn fetch_shared_drives(
    client: &Client,
    account: &AccountConfig,
) -> Result<Vec<SharedDriveInfo>, String> {
    let token = read_token(&account.id).ok_or_else(|| {
        "Chybí přihlašovací údaje v zabezpečeném úložišti. Připojte účet znovu v Nastavení."
            .to_string()
    })?;
    let url = format!("{}/api/drive/shared-drives", account.server_base());
    let resp = client
        .get(&url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| {
            format!("Server není dostupný ({e}). Zkontrolujte připojení a adresu serveru.")
        })?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(
            "Přihlášení vypršelo nebo bylo zrušeno. Připojte účet znovu v Nastavení.".to_string(),
        );
    }
    if !resp.status().is_success() {
        return Err(format!(
            "Server vrátil chybu při načítání sdílených disků (HTTP {}).",
            resp.status().as_u16()
        ));
    }
    let payload: SharedDrivesResponse = resp
        .json()
        .await
        .map_err(|e| format!("Server vrátil nečitelnou odpověď: {e}"))?;
    Ok(parse_shared_drives(payload))
}

/// Explorer path of a shared drive on the mounted WebDAV letter. The
/// name comes from the server and must stay a single path segment:
/// anything with a separator or a dot-segment is rejected so the UI
/// can never be steered outside the drive root.
pub fn shared_drive_local_path(letter: char, name: &str) -> Option<String> {
    let name = name.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(|c| c.is_control())
    {
        return None;
    }
    Some(format!("{letter}:\\{name}"))
}

fn sha256_bytes(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

/// Conflict copy path that never overwrites an earlier conflict copy
/// (the old version reused the same date-stamped name all day).
fn conflict_path(original: &Path) -> PathBuf {
    let stamp = Local::now().format("%Y-%m-%d %H%M%S").to_string();
    let stem = original
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("soubor");
    let ext = original.extension().and_then(|e| e.to_str());
    let make = |suffix: &str| {
        let filename = match ext {
            Some(e) => format!("{stem} (konflikt {stamp}{suffix}).{e}"),
            None => format!("{stem} (konflikt {stamp}{suffix})"),
        };
        original.with_file_name(filename)
    };
    let first = make("");
    if !first.exists() {
        return first;
    }
    for i in 2..100 {
        let candidate = make(&format!(" {i}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    first
}

/// Write via a temp file + rename so a crash mid-download never leaves a
/// truncated file that looks synced.
fn write_atomically(dest: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = dest.with_extension(format!(
        "{}.ow-part",
        dest.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));
    fs::write(&tmp, bytes)?;
    match fs::rename(&tmp, dest) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Runs one synchronization cycle for an account based on its selected SyncMode.
pub async fn sync_account_once(
    client: &Client,
    account: &AccountConfig,
) -> Result<SyncStatus, String> {
    if !account.enabled {
        return Ok(SyncStatus {
            detail: "Účet je pozastavený.".to_string(),
            health: SyncHealth::Paused,
            ..Default::default()
        });
    }

    match account.sync_mode {
        SyncMode::WebDavStream => {
            // Report the real mount state instead of always claiming the
            // stream is "ready" (it may not be mounted at all).
            let letter = account.drive_letter_char();
            #[cfg(target_os = "windows")]
            let mounted = Path::new(&format!("{letter}:\\")).exists();
            #[cfg(not(target_os = "windows"))]
            let mounted = false;
            if mounted {
                Ok(SyncStatus {
                    last_sync: Local::now().format("%H:%M").to_string(),
                    detail: format!("Disk {letter}: je připojený a soubory jsou dostupné."),
                    health: SyncHealth::Ok,
                    ..Default::default()
                })
            } else {
                Ok(SyncStatus {
                    last_sync: Local::now().format("%H:%M").to_string(),
                    detail: format!(
                        "Disk {letter}: zatím není připojený. Připojíte ho tlačítkem „Připojit disk {letter}:\"."
                    ),
                    health: SyncHealth::Error,
                    ..Default::default()
                })
            }
        }
        SyncMode::Mirror => sync_mirror(client, account).await,
    }
}

async fn sync_mirror(client: &Client, account: &AccountConfig) -> Result<SyncStatus, String> {
    let token = read_token(&account.id).ok_or_else(|| {
        "Chybí přihlašovací údaje v zabezpečeném úložišti. Připojte účet znovu v Nastavení."
            .to_string()
    })?;
    let base = account.server_base();
    let root_dir = PathBuf::from(&account.local_dir);
    fs::create_dir_all(&root_dir).map_err(|e| {
        format!(
            "Nelze vytvořit složku pro synchronizaci {}: {e}",
            root_dir.display()
        )
    })?;

    let list_url = format!("{base}/api/drive/items");
    let resp = client
        .get(&list_url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| {
            format!("Server není dostupný ({e}). Zkontrolujte připojení a adresu serveru.")
        })?;

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(
            "Přihlášení vypršelo nebo bylo zrušeno. Připojte účet znovu v Nastavení.".to_string(),
        );
    }
    if !resp.status().is_success() {
        return Err(format!(
            "Server vrátil chybu při načítání souborů (HTTP {}).",
            resp.status().as_u16()
        ));
    }

    let payload: DriveListResponse = resp
        .json()
        .await
        .map_err(|e| format!("Server vrátil nečitelnou odpověď: {e}"))?;
    let mut synced = 0usize;
    let mut conflicts = 0usize;
    let mut failed = 0usize;
    let mut recent_items = Vec::new();
    // Sanitised local names can collide ("a/b" and "a:b" both become
    // "a_b"); disambiguate instead of silently overwriting each other.
    let mut used_names: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();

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

        let mut safe_name = item
            .name
            .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
        if safe_name.trim().is_empty() || safe_name == "." || safe_name == ".." {
            safe_name = format!("soubor-{}", item.id);
        }
        if let Some(owner) = used_names.get(&safe_name) {
            if owner != &item.id {
                let stem = Path::new(&safe_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("soubor")
                    .to_string();
                let ext = Path::new(&safe_name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| format!(".{e}"))
                    .unwrap_or_default();
                safe_name = format!("{stem} ({}){ext}", &item.id[..item.id.len().min(6)]);
            }
        }
        used_names.insert(safe_name.clone(), item.id.clone());
        let dest = root_dir.join(&safe_name);

        // Native-format rename (.epdoc -> .opendocs, .epsheet ->
        // .opensheets): if the local copy still carries the legacy
        // name and the new name is free, rename it in place instead
        // of downloading a duplicate and orphaning the old file.
        // The unchanged check below then decides by size/hash.
        if !dest.exists() {
            if let Some(legacy) = crate::filetypes::legacy_name_for(&safe_name) {
                let legacy_path = root_dir.join(&legacy);
                if legacy_path.exists() {
                    let _ = fs::rename(&legacy_path, &dest);
                }
            }
        }

        // Cheap unchanged check: same size on disk as the server reports.
        // (Content is still verified by hash after download when sizes
        // differ or the file is missing.)
        if item.size > 0 {
            if let Ok(meta) = fs::metadata(&dest) {
                if meta.len() == item.size {
                    synced += 1;
                    if recent_items.len() < 30 {
                        recent_items.push(SyncActivityEntry {
                            name: item.name.clone(),
                            size_label: fmt_size(item.size),
                            status: "Aktuální".to_string(),
                        });
                    }
                    continue;
                }
            }
        }

        let dl_url = format!("{base}/api/drive/items/{}/download", item.id);
        let dl_resp = match client.get(&dl_url).bearer_auth(&token).send().await {
            Ok(r) if r.status().is_success() => r,
            _ => {
                failed += 1;
                continue;
            }
        };
        let remote_bytes = match dl_resp.bytes().await {
            Ok(b) => b,
            Err(_) => {
                failed += 1;
                continue;
            }
        };

        let mut item_status = "Staženo".to_string();
        if dest.exists() {
            if let Ok(local_bytes) = fs::read(&dest) {
                if sha256_bytes(&local_bytes) == sha256_bytes(&remote_bytes) {
                    synced += 1;
                    if recent_items.len() < 30 {
                        recent_items.push(SyncActivityEntry {
                            name: item.name,
                            size_label: fmt_size(item.size.max(remote_bytes.len() as u64)),
                            status: "Aktuální".to_string(),
                        });
                    }
                    continue;
                }
                // Local copy differs: keep it as a conflict copy, never
                // silently destroy the user's local edits.
                let backup = conflict_path(&dest);
                if write_atomically(&backup, &local_bytes).is_ok() {
                    conflicts += 1;
                    item_status = "Konflikt – místní kopie zachována".to_string();
                }
            }
        }

        match write_atomically(&dest, &remote_bytes) {
            Ok(()) => {
                synced += 1;
                if recent_items.len() < 30 {
                    recent_items.push(SyncActivityEntry {
                        name: item.name,
                        size_label: fmt_size(item.size.max(remote_bytes.len() as u64)),
                        status: item_status,
                    });
                }
            }
            Err(_) => failed += 1,
        }
    }

    let (detail, health) = if failed > 0 {
        (
            format!(
                "Synchronizováno {synced} souborů, {failed} se nepodařilo stáhnout. Zkuste synchronizaci zopakovat."
            ),
            SyncHealth::Error,
        )
    } else if conflicts > 0 {
        (
            format!(
                "Vše synchronizováno ({synced} souborů). U {conflicts} souborů vznikla konfliktní kopie – zkontrolujte složku."
            ),
            SyncHealth::Ok,
        )
    } else if synced == 0 {
        (
            "Na serveru zatím nejsou žádné soubory ke stažení.".to_string(),
            SyncHealth::Ok,
        )
    } else {
        (
            format!("Vše je aktuální ({synced} souborů)."),
            SyncHealth::Ok,
        )
    };

    Ok(SyncStatus {
        last_sync: Local::now().format("%H:%M").to_string(),
        synced_files: synced,
        conflicts,
        detail,
        health,
        recent_items,
    })
}

// ---------------------------------------------------------------------------
// WebDAV network drive mount (Windows `net use`)
// ---------------------------------------------------------------------------

/// Extracts the numeric Windows system error from `net use` output
/// ("Došlo k systémové chybě 67." / "System error 67 has occurred.").
fn parse_system_error_code(text: &str) -> Option<u32> {
    let lower = text.to_lowercase();
    for marker in ["chybě ", "chyba ", "error "] {
        if let Some(pos) = lower.find(marker) {
            let rest = &lower[pos + marker.len()..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(code) = digits.parse::<u32>() {
                return Some(code);
            }
        }
    }
    None
}

/// Turns a `net use` failure into a message a non-technical user can act on.
fn friendly_mount_error(raw_output: &str, letter: char, server_url: &str) -> String {
    let code = parse_system_error_code(raw_output);
    let hint = match code {
        Some(67) | Some(53) | Some(1203) => Some(
            "Windows se k serveru nemůže připojit jako k síťovému disku. Nejčastější příčina: \
             neběží služba WebClient, nebo server neběží přes HTTPS. Otevřete services.msc, \
             najděte službu „WebClient\", nastavte její spuštění na Automaticky a spusťte ji. \
             Pak zkuste připojení znovu.",
        ),
        Some(86) | Some(1326) | Some(1909) => Some(
            "Server přihlašovací údaje odmítl. Odpojte účet v Nastavení a připojte ho znovu, \
             aby se vytvořil nový přístupový token.",
        ),
        Some(1219) => Some(
            "Windows už má k tomuto serveru připojení pod jinými údaji. Odpojte stávající \
             síťové disky k tomuto serveru (Průzkumník → Tento počítač) a zkuste to znovu.",
        ),
        Some(85) => Some(
            "Písmeno disku už používá jiné připojení. Zvolte v Nastavení jiné písmeno disku.",
        ),
        Some(1231) | Some(1232) => Some(
            "Server není ze sítě dostupný. Zkontrolujte připojení k internetu/VPN a adresu serveru.",
        ),
        _ => None,
    };
    match hint {
        Some(hint) => format!("Disk {letter}: se nepodařilo připojit. {hint}"),
        None => {
            let detail = raw_output.trim();
            if detail.is_empty() {
                format!(
                    "Disk {letter}: se nepodařilo připojit k {server_url}. Zkontrolujte, že server běží přes HTTPS a služba Windows WebClient je spuštěná."
                )
            } else {
                format!(
                    "Disk {letter}: se nepodařilo připojit. Windows hlásí: {detail} Zkontrolujte, že server běží přes HTTPS a služba Windows WebClient je spuštěná."
                )
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn run_net_use(args: &[&str]) -> Result<std::process::Output, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("net")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Nepodařilo se spustit příkaz Windows pro připojení disku: {e}"))
}

/// A mapped remote reduced to the parts that identify our WebDAV drive,
/// regardless of which shape Windows reports it in.
///
/// `net use` does NOT echo back the `https://host/webdav/` URL we mounted
/// with: the WebDAV redirector reports the mapping in UNC form,
/// `\\host@SSL\DavWWWRoot\webdav` (with `@port` for non-default ports, and
/// without `@SSL` for plain http). Comparing the raw string with the URL
/// therefore made our own drive look like a foreign mapping after every
/// restart/update and produced a bogus "letter already used" conflict.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct NormalizedMapping {
    /// Lower-cased host name (no port, no `@SSL` marker).
    host: String,
    /// Effective port (scheme default filled in: 443 https / 80 http).
    port: u16,
    secure: bool,
    /// Lower-cased path with a leading `/`, no trailing `/`
    /// (e.g. `/webdav`); empty for the server root.
    path: String,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && (bytes[i + 1] as char).is_ascii_hexdigit()
            && (bytes[i + 2] as char).is_ascii_hexdigit()
        {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("0");
            out.push(u8::from_str_radix(hex, 16).unwrap_or(b'%'));
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn normalize_path(raw: &str) -> String {
    let decoded = percent_decode(raw).replace('\\', "/");
    let trimmed = decoded.trim().trim_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("/{}", trimmed.to_lowercase())
    }
}

/// Parses every shape a WebDAV mapping can be reported in:
/// `https://host[:port]/webdav/`, `http://…`,
/// `\\host@SSL\DavWWWRoot\webdav`, `\\host@SSL@8443\DavWWWRoot\webdav`,
/// `\\host@8080\DavWWWRoot\webdav`, `\\host\DavWWWRoot\webdav`.
/// Returns `None` for anything else — in particular a plain SMB share
/// (`\\host\share`), which must never be mistaken for our drive.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn parse_mapping_target(raw: &str) -> Option<NormalizedMapping> {
    let raw = raw.trim().trim_matches('"');
    let lower = raw.to_lowercase();

    // URL form.
    for (scheme, secure, default_port) in [("https://", true, 443u16), ("http://", false, 80)] {
        if let Some(rest) = lower.strip_prefix(scheme) {
            let (authority, path) = match rest.find('/') {
                Some(pos) => (&rest[..pos], &rest[pos..]),
                None => (rest, ""),
            };
            // Strip any userinfo; the host is what identifies the server.
            let authority = authority.rsplit('@').next().unwrap_or(authority);
            let (host, port) = split_host_port(authority, default_port)?;
            return Some(NormalizedMapping {
                host,
                port,
                secure,
                path: normalize_path(path),
            });
        }
    }

    // UNC form: \\host[@SSL][@port]\DavWWWRoot\<path>
    // (the @SSL / @port markers may appear in either order).
    let unc = raw.replace('/', "\\");
    let rest = unc.strip_prefix("\\\\")?;
    let mut segments = rest.split('\\').filter(|s| !s.is_empty());
    let host_segment = segments.next()?.to_lowercase();
    let mut host_parts = host_segment.split('@');
    let host = host_parts.next()?.to_string();
    if host.is_empty() {
        return None;
    }
    let mut secure = false;
    let mut explicit_port: Option<u16> = None;
    let mut has_webdav_marker = false;
    for marker in host_parts {
        if marker == "ssl" {
            secure = true;
            has_webdav_marker = true;
        } else if let Ok(port) = marker.parse::<u16>() {
            explicit_port = Some(port);
            has_webdav_marker = true;
        } else {
            return None;
        }
    }
    let rest_segments: Vec<&str> = segments.collect();
    let path_segments: &[&str] = if rest_segments
        .first()
        .is_some_and(|s| s.eq_ignore_ascii_case("DavWWWRoot"))
    {
        has_webdav_marker = true;
        &rest_segments[1..]
    } else {
        &rest_segments
    };
    if !has_webdav_marker {
        // Plain SMB share \\host\share — not a WebDAV mapping.
        return None;
    }
    Some(NormalizedMapping {
        host,
        port: explicit_port.unwrap_or(if secure { 443 } else { 80 }),
        secure,
        path: normalize_path(&path_segments.join("/")),
    })
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn split_host_port(authority: &str, default_port: u16) -> Option<(String, u16)> {
    if authority.is_empty() {
        return None;
    }
    // IPv6 literal: [::1]:8443
    if let Some(end) = authority.find(']') {
        let host = &authority[..=end];
        let port = match authority[end + 1..].strip_prefix(':') {
            Some(p) => p.parse().ok()?,
            None if authority.len() == end + 1 => default_port,
            None => return None,
        };
        return Some((host.to_string(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() => Some((host.to_string(), port.parse().ok()?)),
        _ => Some((authority.to_string(), default_port)),
    }
}

/// How an existing mapping on our letter relates to the drive we want.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
enum MappingRelation {
    /// Our drive, same endpoint: take it over silently.
    Own,
    /// Our drive (same host + path) but a stale endpoint — different
    /// port, or plain http where we now mount https: safe to remap with
    /// a fresh token.
    OwnStale,
    /// Somebody else's mapping: never delete it, report it.
    Foreign,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn classify_mapping(existing_remote: &str, expected_webdav_url: &str) -> MappingRelation {
    let (Some(existing), Some(expected)) = (
        parse_mapping_target(existing_remote),
        parse_mapping_target(expected_webdav_url),
    ) else {
        return MappingRelation::Foreign;
    };
    if existing.host != expected.host || existing.path != expected.path {
        return MappingRelation::Foreign;
    }
    if existing.port == expected.port && existing.secure == expected.secure {
        MappingRelation::Own
    } else {
        MappingRelation::OwnStale
    }
}

/// The UNC form Windows will report for a WebDAV URL, used to derive the
/// Explorer label registry key when `net use` cannot be re-read.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn webdav_unc_for_url(webdav_url: &str) -> Option<String> {
    let parsed = parse_mapping_target(webdav_url)?;
    let mut host_segment = parsed.host.clone();
    if parsed.secure {
        host_segment.push_str("@SSL");
    }
    if parsed.port != if parsed.secure { 443 } else { 80 } {
        host_segment.push_str(&format!("@{}", parsed.port));
    }
    let path = parsed.path.replace('/', "\\");
    Some(format!("\\\\{host_segment}\\DavWWWRoot{path}"))
}

/// What `net use <letter>:` reports about an existing mapping.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
struct CurrentMapping {
    /// Remote target as Windows reports it (UNC for WebDAV). Empty when
    /// a mapping exists but its target could not be read from the output.
    remote: String,
    /// `net use` status is Disconnected/Unavailable: the letter is
    /// reserved but the connection is dead (stale token, server was
    /// down at logon, …) and must be remapped, not taken over.
    disconnected: bool,
}

/// Parses `net use <letter>:` output (Czech or English Windows).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn parse_net_use_output(text: &str) -> CurrentMapping {
    let mut remote = String::new();
    let mut disconnected = false;
    for line in text.lines() {
        let line = line.trim();
        let lower = line.to_lowercase();
        if remote.is_empty() {
            if let Some(pos) = lower.find("http://").or_else(|| lower.find("https://")) {
                remote = line[pos..].trim().to_string();
                continue;
            }
            if let Some(pos) = line.find("\\\\") {
                remote = line[pos..].trim().to_string();
                continue;
            }
        }
        // "Stav                OK" / "Status              Disconnected"
        if lower.starts_with("stav") || lower.starts_with("status") {
            let value = lower
                .trim_start_matches("stav")
                .trim_start_matches("status")
                .trim();
            disconnected = value.contains("disconnect")
                || value.contains("odpojen")
                || value.contains("unavailable")
                || value.contains("nedostup")
                || value.contains("chyba")
                || value.contains("error");
        }
    }
    CurrentMapping {
        remote,
        disconnected,
    }
}

/// What `net use <letter>:` currently reports, if a mapping exists.
#[cfg(target_os = "windows")]
fn current_mapping(letter: char) -> Option<CurrentMapping> {
    let drive = format!("{letter}:");
    let output = run_net_use(&["use", &drive]).ok()?;
    if !output.status.success() {
        return None;
    }
    Some(parse_net_use_output(&decode_console_bytes(&output.stdout)))
}

/// Explorer label for the mounted drive. Without it Explorer shows the
/// last UNC segment ("webdav") and the raw `\\host@SSL\…` path.
/// Best-effort: a registry failure must never fail the mount itself.
#[cfg(target_os = "windows")]
fn apply_drive_label(letter: char, webdav_url: &str) {
    let remote_unc = current_mapping(letter)
        .map(|m| m.remote)
        .filter(|r| r.starts_with("\\\\"))
        .or_else(|| webdav_unc_for_url(webdav_url));
    let Some(remote_unc) = remote_unc else {
        return;
    };
    // Standalone .ico in the config directory (stable path, quoted in
    // the registry); the exe itself is only a fallback. Pointing
    // Explorer into the exe left a generic icon after updates moved
    // or replaced the binary.
    let icon = crate::platform::ensure_drive_icon_file().or_else(|| std::env::current_exe().ok());
    let _ = crate::platform::set_network_drive_label(
        &remote_unc,
        "Open Workspace",
        icon.as_deref(),
        Some(&format!("{letter}:\\")),
    );
}

/// Mounts the Drive as a Windows network drive via WebDAV.
/// `open_explorer` must be false for automatic mounts at startup/login —
/// popping an Explorer window on every launch is hostile.
pub fn mount_webdav_drive(account: &AccountConfig, open_explorer: bool) -> Result<String, String> {
    let token = read_token(&account.id).ok_or_else(|| {
        "Chybí přihlašovací údaje v zabezpečeném úložišti. Připojte účet znovu v Nastavení."
            .to_string()
    })?;
    #[cfg(not(target_os = "windows"))]
    let _ = &token;
    let webdav_url = format!("{}/webdav/", account.server_base());
    let letter = account.drive_letter_char();

    #[cfg(target_os = "windows")]
    {
        let drive = format!("{letter}:");

        // Already mapped? Windows reports our own WebDAV drive in UNC
        // form (\\host@SSL\DavWWWRoot\webdav), not as the https URL we
        // mounted with, so compare normalised host+path — a raw string
        // comparison flagged our own drive as a foreign conflict after
        // every restart. A foreign mapping is never deleted.
        if let Some(existing) = current_mapping(letter) {
            match classify_mapping(&existing.remote, &webdav_url) {
                MappingRelation::Own if !existing.disconnected => {
                    apply_drive_label(letter, &webdav_url);
                    if open_explorer {
                        let _ = open::that(format!("{drive}\\"));
                    }
                    return Ok(format!("Disk {drive} už je připojený."));
                }
                MappingRelation::Own | MappingRelation::OwnStale => {
                    // Our drive, but disconnected/stale endpoint: drop the
                    // dead mapping and remap below with a fresh token.
                    let _ = run_net_use(&["use", &drive, "/delete", "/yes"]);
                }
                MappingRelation::Foreign if !existing.remote.is_empty() => {
                    return Err(format!(
                        "Písmeno {drive} už používá jiné připojení ({}), které nepatří Open Workspace, takže jsme ho neodpojili. Zvolte v Nastavení jiné písmeno disku, nebo stávající připojení odpojte v Průzkumníku (Tento počítač → pravé tlačítko na disk → Odpojit).",
                        existing.remote
                    ));
                }
                MappingRelation::Foreign => {
                    // Mapping exists but target unreadable: clear and retry.
                    let _ = run_net_use(&["use", &drive, "/delete", "/yes"]);
                }
            }
        }

        let output = run_net_use(&[
            "use",
            &drive,
            &webdav_url,
            &format!("/user:{}", account.email),
            &token,
            "/persistent:yes",
        ])?;

        if !output.status.success() {
            // `net use` writes in the OEM codepage (CP852 on Czech
            // Windows); decoding as UTF-8 produced the "chyb□ 67" mojibake.
            let stderr = decode_console_bytes(&output.stderr);
            let stdout = decode_console_bytes(&output.stdout);
            let raw = if stderr.trim().is_empty() {
                stdout
            } else {
                stderr
            };
            return Err(friendly_mount_error(&raw, letter, account.server_base()));
        }

        apply_drive_label(letter, &webdav_url);
        if open_explorer {
            let _ = open::that(format!("{drive}\\"));
        }
        return Ok(format!(
            "Disk {drive} je připojený. Soubory najdete v Průzkumníku pod písmenem {drive}"
        ));
    }

    #[cfg(target_os = "macos")]
    {
        let _ = (letter, open_explorer);
        let script = format!("mount volume \"{webdav_url}\"");
        let output = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(decode_console_bytes(&output.stderr).trim().to_string());
        }
        return Ok(format!("WebDAV disk je připojený ({webdav_url})."));
    }

    #[cfg(target_os = "linux")]
    {
        let _ = (letter, open_explorer);
        let dav_url = webdav_url
            .replacen("https://", "davs://", 1)
            .replacen("http://", "dav://", 1);
        let _ = std::process::Command::new("gio")
            .args(["mount", &dav_url])
            .spawn();
        return Ok(format!("Požádáno o připojení WebDAV disku ({dav_url})."));
    }

    #[allow(unreachable_code)]
    Err("Připojení síťového disku není na této platformě podporované.".to_string())
}

/// Unmounts the mapped Windows WebDAV network drive.
pub fn unmount_webdav_drive(account: &AccountConfig) -> Result<String, String> {
    let letter = account.drive_letter_char();
    #[cfg(target_os = "windows")]
    {
        let drive = format!("{letter}:");
        let Some(existing) = current_mapping(letter) else {
            return Ok(format!("Disk {drive} není připojený."));
        };
        // Never tear down somebody else's mapping that happens to sit on
        // our letter.
        let webdav_url = format!("{}/webdav/", account.server_base());
        if !existing.remote.is_empty()
            && classify_mapping(&existing.remote, &webdav_url) == MappingRelation::Foreign
        {
            return Err(format!(
                "Písmeno {drive} používá jiné připojení ({}), které nepatří Open Workspace, takže jsme ho neodpojili. Odpojit ho můžete v Průzkumníku.",
                existing.remote
            ));
        }
        let output = run_net_use(&["use", &drive, "/delete", "/yes"])?;
        if output.status.success() {
            // Drop our per-letter icon override so a later, unrelated
            // drive on this letter does not inherit our icon.
            crate::platform::clear_network_drive_icon(letter);
            return Ok(format!("Disk {drive} byl odpojený."));
        }
        let raw = decode_console_bytes(&output.stderr);
        let detail = raw.trim();
        Err(if detail.is_empty() {
            format!("Disk {drive} se nepodařilo odpojit. Možná ho právě používá jiný program.")
        } else {
            format!("Disk {drive} se nepodařilo odpojit. Windows hlásí: {detail}")
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = letter;
        Ok("Odpojení disku proveďte prosím ve správci souborů.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_czech_and_english_system_errors() {
        assert_eq!(
            parse_system_error_code("Došlo k systémové chybě 67.\r\nSíťový název nelze nalézt."),
            Some(67)
        );
        assert_eq!(
            parse_system_error_code("System error 1326 has occurred."),
            Some(1326)
        );
        assert_eq!(parse_system_error_code("něco jiného"), None);
    }

    #[test]
    fn own_mapping_recognised_in_unc_and_url_forms() {
        let url = "https://workspace.emptypockets.eu/webdav/";
        // The exact shape from the field: Windows reports the UNC form.
        assert_eq!(
            classify_mapping(r"\\workspace.emptypockets.eu@SSL\DavWWWRoot\webdav", url),
            MappingRelation::Own
        );
        assert_eq!(classify_mapping(url, url), MappingRelation::Own);
        assert_eq!(
            classify_mapping("https://WORKSPACE.EmptyPockets.EU/WebDAV", url),
            MappingRelation::Own
        );
        assert_eq!(
            classify_mapping(r"\\Workspace.EmptyPockets.EU@ssl\DavWWWRoot\WEBDAV\", url),
            MappingRelation::Own
        );
        // Explicit default port is still the same endpoint.
        assert_eq!(
            classify_mapping(
                r"\\workspace.emptypockets.eu@SSL@443\DavWWWRoot\webdav",
                url
            ),
            MappingRelation::Own
        );
        assert_eq!(
            classify_mapping(
                r"\\workspace.emptypockets.eu@443@SSL\DavWWWRoot\webdav",
                url
            ),
            MappingRelation::Own
        );
    }

    #[test]
    fn own_mapping_with_custom_port_and_http_variant() {
        let url = "https://example.eu:8443/webdav/";
        assert_eq!(
            classify_mapping(r"\\example.eu@SSL@8443\DavWWWRoot\webdav", url),
            MappingRelation::Own
        );
        // Same host+path on the old port: ours, but remap.
        assert_eq!(
            classify_mapping(r"\\example.eu@SSL\DavWWWRoot\webdav", url),
            MappingRelation::OwnStale
        );
        // Plain-http mapping of the same drive: ours, but upgrade to https.
        assert_eq!(
            classify_mapping(
                r"\\example.eu\DavWWWRoot\webdav",
                "https://example.eu/webdav/"
            ),
            MappingRelation::OwnStale
        );
        assert_eq!(
            classify_mapping(
                r"\\example.eu@8080\DavWWWRoot\webdav",
                "http://example.eu:8080/webdav/"
            ),
            MappingRelation::Own
        );
        assert_eq!(
            classify_mapping("http://example.eu/webdav/", "https://example.eu/webdav/"),
            MappingRelation::OwnStale
        );
    }

    #[test]
    fn foreign_mappings_are_never_ours() {
        let url = "https://workspace.emptypockets.eu/webdav/";
        for foreign in [
            r"\\other.example.eu@SSL\DavWWWRoot\webdav", // different host
            r"\\workspace.emptypockets.eu@SSL\DavWWWRoot\other", // different path
            r"\\workspace.emptypockets.eu\webdav",       // plain SMB share
            r"\\nas\zalohy",                             // SMB share
            "https://other.example.eu/webdav/",
            "",
            "neco uplne jineho",
        ] {
            assert_eq!(
                classify_mapping(foreign, url),
                MappingRelation::Foreign,
                "{foreign}"
            );
        }
    }

    #[test]
    fn webdav_unc_derivation_for_label_key() {
        assert_eq!(
            webdav_unc_for_url("https://workspace.emptypockets.eu/webdav/").as_deref(),
            Some(r"\\workspace.emptypockets.eu@SSL\DavWWWRoot\webdav")
        );
        assert_eq!(
            webdav_unc_for_url("https://example.eu:8443/webdav/").as_deref(),
            Some(r"\\example.eu@SSL@8443\DavWWWRoot\webdav")
        );
        assert_eq!(
            webdav_unc_for_url("http://example.eu:8080/webdav/").as_deref(),
            Some(r"\\example.eu@8080\DavWWWRoot\webdav")
        );
    }

    #[test]
    fn parses_net_use_output_czech_and_english() {
        let cz = "Místní název        W:\r\n\
                  Vzdálený název      \\\\workspace.emptypockets.eu@SSL\\DavWWWRoot\\webdav\r\n\
                  Typ prostředku      Disk\r\n\
                  Stav                OK\r\n\
                  # Otevření           0\r\n\
                  # Připojení          1\r\n";
        let parsed = parse_net_use_output(cz);
        assert_eq!(
            parsed.remote,
            r"\\workspace.emptypockets.eu@SSL\DavWWWRoot\webdav"
        );
        assert!(!parsed.disconnected);

        let en_disconnected = "Local name        W:\r\n\
                               Remote name       \\\\host@SSL\\DavWWWRoot\\webdav\r\n\
                               Resource type     Disk\r\n\
                               Status            Disconnected\r\n";
        assert!(parse_net_use_output(en_disconnected).disconnected);

        let cz_disconnected = "Vzdálený název      \\\\host@SSL\\DavWWWRoot\\webdav\r\n\
                               Stav                Odpojeno\r\n";
        assert!(parse_net_use_output(cz_disconnected).disconnected);
    }

    #[test]
    fn parses_shared_drives_response() {
        let payload: SharedDrivesResponse = serde_json::from_str(
            r#"{"canCreate":true,"sharedDrives":[
                {"id":"shd_1","name":" Testování ","description":" Týmový disk ",
                 "quotaBytes":null,"createdBy":"u1","myRole":"manager",
                 "members":[{"userId":"u1","role":"manager"},{"userId":"u2","role":"viewer"}]},
                {"id":"shd_2","name":"Cizí disk","description":null,"myRole":null,"members":[]},
                {"id":"","name":"Bez id","myRole":"editor","members":[]},
                {"id":"shd_3","name":"  ","myRole":"editor","members":[]},
                {"id":"shd_4","name":"Divná role","myRole":"owner","members":[{}]}
            ]}"#,
        )
        .unwrap();
        let drives = parse_shared_drives(payload);
        assert_eq!(drives.len(), 3);
        assert_eq!(drives[0].name, "Testování");
        assert_eq!(drives[0].description.as_deref(), Some("Týmový disk"));
        assert_eq!(drives[0].role.as_deref(), Some("manager"));
        assert_eq!(drives[0].member_count, 2);
        assert_eq!(drives[1].role, None);
        assert_eq!(drives[1].description, None);
        // Unknown role strings never reach the UI.
        assert_eq!(drives[2].role, None);
        assert_eq!(drives[2].member_count, 1);
    }

    #[test]
    fn shared_drive_path_stays_on_the_drive() {
        assert_eq!(
            shared_drive_local_path('W', "Testování").as_deref(),
            Some(r"W:\Testování")
        );
        for bad in ["", "  ", ".", "..", r"..\Windows", "a/b", r"a\b", "C:evil"] {
            assert_eq!(shared_drive_local_path('W', bad), None, "{bad}");
        }
    }

    #[test]
    fn mount_error_67_is_actionable() {
        let msg = friendly_mount_error(
            "Došlo k systémové chybě 67. Síťový název nelze nalézt.",
            'W',
            "https://workspace.example.eu",
        );
        assert!(msg.contains("WebClient"), "{msg}");
        assert!(!msg.contains('\u{fffd}'), "{msg}");
    }
}

use crate::config::{read_token, AccountConfig, SyncMode};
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

/// What `net use <letter>:` currently reports: the mapped remote path, if any.
#[cfg(target_os = "windows")]
fn current_mapping(letter: char) -> Option<String> {
    let drive = format!("{letter}:");
    let output = run_net_use(&["use", &drive]).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = decode_console_bytes(&output.stdout);
    for line in text.lines() {
        let line = line.trim();
        if line.contains("http://") || line.contains("https://") || line.contains("\\\\") {
            // "Vzdálený název   https://…" / "Remote name   https://…"
            if let Some(pos) = line.find("http") {
                return Some(line[pos..].trim().to_string());
            }
            if let Some(pos) = line.find("\\\\") {
                return Some(line[pos..].trim().to_string());
            }
        }
    }
    Some(String::new())
}

/// Mounts the Drive as a Windows network drive via WebDAV.
/// `open_explorer` must be false for automatic mounts at startup/login —
/// popping an Explorer window on every launch is hostile.
pub fn mount_webdav_drive(account: &AccountConfig, open_explorer: bool) -> Result<String, String> {
    let token = read_token(&account.id).ok_or_else(|| {
        "Chybí přihlašovací údaje v zabezpečeném úložišti. Připojte účet znovu v Nastavení."
            .to_string()
    })?;
    let webdav_url = format!("{}/webdav/", account.server_base());
    let letter = account.drive_letter_char();

    #[cfg(target_os = "windows")]
    {
        let drive = format!("{letter}:");

        // Already mapped to the same server? Nothing to do. The old code
        // deleted the mapping unconditionally first — including mappings
        // the user created themselves — and lost them when re-mount failed.
        if let Some(existing) = current_mapping(letter) {
            let same = existing
                .trim_end_matches('/')
                .eq_ignore_ascii_case(webdav_url.trim_end_matches('/'));
            if same {
                if open_explorer {
                    let _ = open::that(format!("{drive}\\"));
                }
                return Ok(format!("Disk {drive} už je připojený."));
            }
            if !existing.is_empty() {
                return Err(format!(
                    "Písmeno {drive} už používá jiné připojení ({existing}). Zvolte v Nastavení jiné písmeno disku, nebo stávající připojení odpojte v Průzkumníku."
                ));
            }
            // Mapping exists but target unreadable: clear it and retry.
            let _ = run_net_use(&["use", &drive, "/delete", "/yes"]);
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
        if current_mapping(letter).is_none() {
            return Ok(format!("Disk {drive} není připojený."));
        }
        let output = run_net_use(&["use", &drive, "/delete", "/yes"])?;
        if output.status.success() {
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

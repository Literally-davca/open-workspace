use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

const KEYRING_SERVICE: &str = "eu.emptypockets.open-workspace-desktop";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum SyncMode {
    #[default]
    Mirror,
    WebDavStream,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationPrefs {
    #[serde(default = "default_true")]
    pub mail: bool,
    #[serde(default = "default_true")]
    pub chat: bool,
    #[serde(default = "default_true")]
    pub calendar_tasks: bool,
    #[serde(default = "default_true")]
    pub drive: bool,
    #[serde(default = "default_true")]
    pub forms_meet: bool,
    #[serde(default = "default_true")]
    pub crm: bool,
    #[serde(default = "default_true")]
    pub warehouse: bool,
    #[serde(default = "default_true")]
    pub automate: bool,
}

fn default_true() -> bool {
    true
}

impl Default for NotificationPrefs {
    fn default() -> Self {
        Self {
            mail: true,
            chat: true,
            calendar_tasks: true,
            drive: true,
            forms_meet: true,
            crm: true,
            warehouse: true,
            automate: true,
        }
    }
}

// Every field has a serde default so that a config written by an older (or
// newer) version still loads instead of silently resetting all accounts.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountConfig {
    pub id: String,
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub sync_mode: SyncMode,
    #[serde(default)]
    pub local_dir: String,
    #[serde(default = "default_drive_letter")]
    pub drive_letter: String,
    #[serde(default)]
    pub selected_folders: Vec<String>,
    #[serde(default)]
    pub notifications: NotificationPrefs,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

impl AccountConfig {
    /// Normalised drive letter: a single ASCII letter, upper-case.
    pub fn drive_letter_char(&self) -> char {
        self.drive_letter
            .trim()
            .trim_end_matches(':')
            .chars()
            .next()
            .filter(|c| c.is_ascii_alphabetic())
            .map(|c| c.to_ascii_uppercase())
            .unwrap_or('W')
    }

    pub fn server_base(&self) -> &str {
        self.server_url.trim().trim_end_matches('/')
    }
}

pub fn default_drive_letter() -> String {
    "W".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum UpdateCheckInterval {
    Off,
    OnStartup,
    Hourly,
    #[default]
    Daily,
    Weekly,
    CustomHours(u64),
}

impl UpdateCheckInterval {
    pub fn seconds(self) -> Option<u64> {
        match self {
            Self::Off | Self::OnStartup => None,
            Self::Hourly => Some(3600),
            Self::Daily => Some(86_400),
            Self::Weekly => Some(7 * 86_400),
            Self::CustomHours(h) => Some(h.clamp(1, 720) * 3600),
        }
    }

    pub fn label(self) -> String {
        match self {
            Self::Off => "jen ručně".to_string(),
            Self::OnStartup => "při spuštění".to_string(),
            Self::Hourly => "každou hodinu".to_string(),
            Self::Daily => "denně".to_string(),
            Self::Weekly => "týdně".to_string(),
            Self::CustomHours(h) => format!("každých {h} h"),
        }
    }
}

/// Self-update channel, chosen by the user in Settings → Aktualizace.
///
/// Builds reach a channel only when the maintainer assigns them by hand
/// (workflow dispatch with a channel choice, or a `desktop-vX.Y.Z` /
/// `desktop-beta-vX.Y.Z` tag — see docs/desktop-release.md). A push to
/// `main` publishes only the rolling `desktop-latest` build and never
/// touches either channel, so the default here is the safe one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

// Manual Deserialize: an unknown channel name (written by a newer
// version) falls back to stable instead of failing the whole config.
impl<'de> Deserialize<'de> for UpdateChannel {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Ok(Self::from_str(&value))
    }
}

impl UpdateChannel {
    /// Value stored in config.json and sent to the UI.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Beta => "beta",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "beta" => Self::Beta,
            _ => Self::Stable,
        }
    }

    /// Czech label shown in the UI and notifications.
    pub fn label(self) -> &'static str {
        match self {
            Self::Stable => "stable (doporučený)",
            Self::Beta => "beta (testovací)",
        }
    }
}

/// Colour mode chosen in Settings → Vzhled. `Auto` (default) follows
/// the operating system (Windows light/dark app mode) and reacts to
/// changes while running; `Light`/`Dark` pin the palette. The actual
/// colours are the web UI tokens (see theme.rs / theme.css).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    Auto,
    Light,
    Dark,
}

// Manual Deserialize: an unknown mode name (written by a newer
// version) falls back to auto instead of failing the whole config.
impl<'de> Deserialize<'de> for ThemeMode {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Ok(Self::from_str(&value))
    }
}

impl ThemeMode {
    /// Value stored in config.json and sent to the UI.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "light" => Self::Light,
            "dark" => Self::Dark,
            _ => Self::Auto,
        }
    }

    /// Czech label shown in the UI.
    pub fn label(self) -> &'static str {
        match self {
            Self::Auto => "Automaticky (dle systému)",
            Self::Light => "Světlý",
            Self::Dark => "Tmavý",
        }
    }

    /// Resolves the mode to "dark palette?" given the OS preference
    /// (`None` = unknown; auto then keeps the historical dark
    /// default rather than guessing light).
    pub fn resolve_dark(self, system_prefers_dark: Option<bool>) -> bool {
        match self {
            Self::Dark => true,
            Self::Light => false,
            Self::Auto => system_prefers_dark.unwrap_or(true),
        }
    }
}

/// Opt-in native desktop components. All optional components default to `false`
/// so a Core-only installation stays minimal; users opt in via installer checkboxes
/// or Settings -> Komponenty.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopComponents {
    #[serde(default)]
    pub warehouse_bridge: bool,
    #[serde(default)]
    pub quick_launcher: bool,
    #[serde(default)]
    pub explorer_menu: bool,
    #[serde(default = "default_bridge_port")]
    pub warehouse_bridge_port: u16,
    #[serde(default)]
    pub warehouse_bridge_token: String,
    #[serde(default)]
    pub zebra_printer_host: String,
    #[serde(default = "default_quick_launcher_hotkey")]
    pub quick_launcher_hotkey: String,
}

fn default_bridge_port() -> u16 {
    47291
}

fn default_quick_launcher_hotkey() -> String {
    "Ctrl+Shift+Space".to_string()
}

impl Default for DesktopComponents {
    fn default() -> Self {
        Self {
            warehouse_bridge: false,
            quick_launcher: false,
            explorer_menu: false,
            warehouse_bridge_port: default_bridge_port(),
            warehouse_bridge_token: String::new(),
            zebra_printer_host: String::new(),
            quick_launcher_hotkey: default_quick_launcher_hotkey(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopConfig {
    #[serde(default)]
    pub accounts: Vec<AccountConfig>,
    #[serde(default)]
    pub dnd: bool,
    #[serde(default)]
    pub sync_paused: bool,
    #[serde(default)]
    pub autostart: bool,
    /// Colour mode: auto (system) / light / dark. Default auto.
    #[serde(default)]
    pub theme_mode: ThemeMode,
    #[serde(default)]
    pub update_interval: UpdateCheckInterval,
    #[serde(default = "default_custom_update_hours")]
    pub custom_update_hours: u64,
    /// Channel self-update checks (default stable; beta is opt-in).
    #[serde(default)]
    pub update_channel: UpdateChannel,
    /// Channel the currently running build was installed from via
    /// self-update, recorded after a successful swap. `None` for
    /// installer installs / builds predating channels. Used to refuse a
    /// silent beta → stable downgrade (see updater::evaluate_update).
    #[serde(default)]
    pub installed_channel: Option<UpdateChannel>,
    #[serde(default)]
    pub installed_version: String,
    #[serde(default)]
    pub installed_commit: String,
    #[serde(default)]
    pub components: DesktopComponents,
}

fn default_custom_update_hours() -> u64 {
    12
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            accounts: Vec::new(),
            dnd: false,
            sync_paused: false,
            autostart: false,
            theme_mode: ThemeMode::Auto,
            update_interval: UpdateCheckInterval::Daily,
            custom_update_hours: 12,
            update_channel: UpdateChannel::Stable,
            installed_channel: None,
            installed_version: String::new(),
            installed_commit: String::new(),
            components: DesktopComponents::default(),
        }
    }
}

pub fn config_path() -> PathBuf {
    if let Some(dirs) = ProjectDirs::from("eu", "emptypockets", "OpenWorkspaceDesktop") {
        let dir = dirs.config_dir();
        let _ = fs::create_dir_all(dir);
        return dir.join("config.json");
    }
    PathBuf::from("open-workspace-desktop.json")
}

pub fn default_sync_dir(email: &str) -> String {
    let safe = email.replace(
        |c: char| !c.is_ascii_alphanumeric() && c != '@' && c != '.',
        "_",
    );
    if let Some(user_dirs) = directories::UserDirs::new() {
        return user_dirs
            .home_dir()
            .join("Open Workspace")
            .join(safe)
            .to_string_lossy()
            .to_string();
    }
    format!("./OpenWorkspace/{safe}")
}

pub fn load_config() -> DesktopConfig {
    let path = config_path();
    let Ok(raw) = fs::read_to_string(&path) else {
        return DesktopConfig::default();
    };
    match serde_json::from_str::<DesktopConfig>(&raw) {
        Ok(mut cfg) => {
            cfg.custom_update_hours = cfg.custom_update_hours.clamp(1, 720);
            cfg
        }
        Err(_) => {
            // Never silently throw the user's accounts away: keep the
            // unreadable file around for manual recovery instead of
            // overwriting it with defaults on the next save.
            let backup = path.with_extension("json.corrupt");
            let _ = fs::rename(&path, &backup);
            DesktopConfig::default()
        }
    }
}

pub fn save_config(cfg: &DesktopConfig) -> Result<(), String> {
    save_config_inner(cfg, true)
}

fn save_config_inner(cfg: &DesktopConfig, preserve_installed: bool) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // The installed_* provenance is written by record_installed_update
    // from the update task while the UI still holds its in-memory copy;
    // a settings save in between must not roll it back. No UI edits
    // these fields, so the on-disk values win.
    let mut owned;
    let cfg = if preserve_installed {
        match fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<DesktopConfig>(&raw).ok())
        {
            Some(on_disk) if on_disk.installed_channel.is_some() => {
                owned = cfg.clone();
                owned.installed_channel = on_disk.installed_channel;
                owned.installed_version = on_disk.installed_version;
                owned.installed_commit = on_disk.installed_commit;
                &owned
            }
            _ => cfg,
        }
    } else {
        cfg
    };
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    // Atomic write: a crash/power loss mid-write must not corrupt the config.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Records which channel/version/commit a successful self-update just
/// installed, so the next launch knows its own provenance (the beta →
/// stable downgrade guard needs it). Best-effort load-modify-save of the
/// on-disk config; the running app's in-memory copy is about to exit.
pub fn record_installed_update(channel: UpdateChannel, version: &str, commit: &str) {
    let mut cfg = load_config();
    cfg.installed_channel = Some(channel);
    cfg.installed_version = version.to_string();
    cfg.installed_commit = commit.to_string();
    let _ = save_config_inner(&cfg, false);
}

fn fallback_tokens_path() -> PathBuf {
    let mut p = config_path();
    p.set_file_name("tokens.dat");
    p
}

// NOTE: this XOR mask is obfuscation, not encryption. The fallback file is
// therefore only written when the OS keychain is unavailable, and removed
// again as soon as the keychain works.
fn xor_hex_encode(input: &str) -> String {
    const MASK: &[u8] = b"OpenWorkspaceDesktopKeyMask2026!";
    input
        .as_bytes()
        .iter()
        .enumerate()
        .map(|(i, b)| format!("{:02x}", b ^ MASK[i % MASK.len()]))
        .collect()
}

fn xor_hex_decode(hex: &str) -> Option<String> {
    const MASK: &[u8] = b"OpenWorkspaceDesktopKeyMask2026!";
    if !hex.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    for (i, chunk) in hex.as_bytes().chunks(2).enumerate() {
        let s = std::str::from_utf8(chunk).ok()?;
        let byte = u8::from_str_radix(s, 16).ok()?;
        out.push(byte ^ MASK[i % MASK.len()]);
    }
    String::from_utf8(out).ok()
}

fn load_fallback_map() -> std::collections::HashMap<String, String> {
    let path = fallback_tokens_path();
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_fallback_map(map: &std::collections::HashMap<String, String>) {
    let path = fallback_tokens_path();
    if map.is_empty() {
        let _ = fs::remove_file(&path);
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(map) {
        let tmp = path.with_extension("dat.tmp");
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

fn remove_fallback_token(account_id: &str) {
    let mut map = load_fallback_map();
    if map.remove(account_id).is_some() {
        save_fallback_map(&map);
    }
}

pub fn store_token(account_id: &str, token: &str) -> Result<(), String> {
    let keyring_res = keyring::Entry::new(KEYRING_SERVICE, account_id)
        .and_then(|entry| entry.set_password(token));
    match keyring_res {
        Ok(()) => {
            // Keychain works: the obfuscated fallback copy must not linger.
            remove_fallback_token(account_id);
            Ok(())
        }
        Err(e) => {
            let mut map = load_fallback_map();
            map.insert(account_id.to_string(), xor_hex_encode(token));
            save_fallback_map(&map);
            if fallback_tokens_path().exists() {
                Ok(())
            } else {
                Err(e.to_string())
            }
        }
    }
}

pub fn read_token(account_id: &str) -> Option<String> {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, account_id) {
        if let Ok(pw) = entry.get_password() {
            if !pw.is_empty() {
                // Clean up fallback copies left by older versions that
                // always wrote both stores.
                remove_fallback_token(account_id);
                return Some(pw);
            }
        }
    }
    load_fallback_map()
        .get(account_id)
        .and_then(|enc| xor_hex_decode(enc))
}

pub fn delete_token(account_id: &str) {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, account_id) {
        let _ = entry.delete_credential();
    }
    remove_fallback_token(account_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_letter_is_normalised() {
        let mut acc = AccountConfig {
            id: "a".into(),
            server_url: String::new(),
            email: String::new(),
            name: String::new(),
            sync_mode: SyncMode::Mirror,
            local_dir: String::new(),
            drive_letter: "x:".into(),
            selected_folders: Vec::new(),
            notifications: NotificationPrefs::default(),
            enabled: true,
        };
        assert_eq!(acc.drive_letter_char(), 'X');
        acc.drive_letter = "9".into();
        assert_eq!(acc.drive_letter_char(), 'W');
        acc.drive_letter = String::new();
        assert_eq!(acc.drive_letter_char(), 'W');
    }

    #[test]
    fn old_config_without_new_fields_loads() {
        let raw = r#"{"accounts":[{"id":"a1","server_url":"https://x","email":"a@b.c","name":"A","sync_mode":"Mirror","local_dir":"/tmp"}],"dnd":false,"sync_paused":false,"autostart":true}"#;
        let cfg: DesktopConfig = serde_json::from_str(raw).expect("old config must load");
        assert_eq!(cfg.accounts.len(), 1);
        assert!(cfg.accounts[0].enabled);
        assert_eq!(cfg.custom_update_hours, 12);
        // Pre-channel configs default to the stable channel.
        assert_eq!(cfg.update_channel, UpdateChannel::Stable);
        assert_eq!(cfg.installed_channel, None);
    }

    #[test]
    fn theme_mode_defaults_resolves_and_round_trips() {
        // Pre-theme-mode configs default to auto.
        let cfg: DesktopConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg.theme_mode, ThemeMode::Auto);
        let cfg: DesktopConfig = serde_json::from_str(r#"{"theme_mode":"light"}"#).unwrap();
        assert_eq!(cfg.theme_mode, ThemeMode::Light);
        // Unknown names fall back to auto, never fail the config.
        let cfg: DesktopConfig = serde_json::from_str(r#"{"theme_mode":"midnight"}"#).unwrap();
        assert_eq!(cfg.theme_mode, ThemeMode::Auto);
        assert_eq!(
            serde_json::to_string(&ThemeMode::Dark).unwrap(),
            r#""dark""#
        );
        // Resolution: pinned modes ignore the system; auto follows it
        // and keeps dark when the system preference is unknown.
        assert!(ThemeMode::Dark.resolve_dark(Some(false)));
        assert!(!ThemeMode::Light.resolve_dark(Some(true)));
        assert!(ThemeMode::Auto.resolve_dark(Some(true)));
        assert!(!ThemeMode::Auto.resolve_dark(Some(false)));
        assert!(ThemeMode::Auto.resolve_dark(None));
    }

    #[test]
    fn update_channel_round_trips_and_unknown_values_fall_back_to_stable() {
        let raw =
            r#"{"update_channel":"beta","installed_channel":"beta","installed_version":"0.2.0"}"#;
        let cfg: DesktopConfig = serde_json::from_str(raw).expect("beta config must load");
        assert_eq!(cfg.update_channel, UpdateChannel::Beta);
        assert_eq!(cfg.installed_channel, Some(UpdateChannel::Beta));
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains(r#""update_channel":"beta""#), "{json}");

        // A channel name from a newer version must not corrupt the config.
        let raw = r#"{"update_channel":"nightly"}"#;
        let cfg: DesktopConfig = serde_json::from_str(raw).expect("unknown channel must load");
        assert_eq!(cfg.update_channel, UpdateChannel::Stable);
        assert_eq!(UpdateChannel::from_str("beta"), UpdateChannel::Beta);
        assert_eq!(UpdateChannel::from_str("stable"), UpdateChannel::Stable);
        assert_eq!(UpdateChannel::from_str(""), UpdateChannel::Stable);
    }
}

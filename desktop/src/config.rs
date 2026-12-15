use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

const KEYRING_SERVICE: &str = "eu.emptypockets.open-workspace-desktop";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SyncMode {
    Mirror,
    WebDavStream,
}

impl Default for SyncMode {
    fn default() -> Self {
        Self::Mirror
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationPrefs {
    pub mail: bool,
    pub chat: bool,
    pub calendar_tasks: bool,
    pub drive: bool,
    pub forms_meet: bool,
}

impl Default for NotificationPrefs {
    fn default() -> Self {
        Self {
            mail: true,
            chat: true,
            calendar_tasks: true,
            drive: true,
            forms_meet: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountConfig {
    pub id: String,
    pub server_url: String,
    pub email: String,
    pub name: String,
    pub sync_mode: SyncMode,
    pub local_dir: String,
    #[serde(default = "default_drive_letter")]
    pub drive_letter: String,
    pub selected_folders: Vec<String>,
    pub notifications: NotificationPrefs,
    pub enabled: bool,
}

pub fn default_drive_letter() -> String {
    "W".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UpdateCheckInterval {
    Off,
    OnStartup,
    Hourly,
    Daily,
    Weekly,
    CustomHours(u64),
}

impl Default for UpdateCheckInterval {
    fn default() -> Self {
        Self::Daily
    }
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
            Self::Off => "Manual only (Off)".to_string(),
            Self::OnStartup => "On startup".to_string(),
            Self::Hourly => "Every hour".to_string(),
            Self::Daily => "Daily".to_string(),
            Self::Weekly => "Weekly".to_string(),
            Self::CustomHours(h) => format!("Every {h}h"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopConfig {
    pub accounts: Vec<AccountConfig>,
    pub dnd: bool,
    pub sync_paused: bool,
    pub autostart: bool,
    #[serde(default)]
    pub update_interval: UpdateCheckInterval,
    #[serde(default)]
    pub custom_update_hours: u64,
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            accounts: Vec::new(),
            dnd: false,
            sync_paused: false,
            autostart: false,
            update_interval: UpdateCheckInterval::Daily,
            custom_update_hours: 12,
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
    let safe = email.replace(|c: char| !c.is_ascii_alphanumeric() && c != '@' && c != '.', "_");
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
    fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<DesktopConfig>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_config(cfg: &DesktopConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

pub fn store_token(account_id: &str, token: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, account_id).map_err(|e| e.to_string())?;
    entry.set_password(token).map_err(|e| e.to_string())
}

pub fn read_token(account_id: &str) -> Option<String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, account_id).ok()?;
    entry.get_password().ok()
}

pub fn delete_token(account_id: &str) {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, account_id) {
        let _ = entry.delete_credential();
    }
}

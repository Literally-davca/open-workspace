//! Opt-in Global Hotkey Mini-Launcher (`Ctrl+Shift+Space` by default).
//!
//! Keeps configuration and quick-action URL resolution isolated from `main.rs`
//! so toggling the component on/off is instant and testable.

use crate::config::DesktopConfig;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuickActionKind {
    Search,
    NewTask,
    NewNote,
    CrmDeal,
    Assistant,
}

impl QuickActionKind {
    pub fn from_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "search" => Some(Self::Search),
            "task" | "new_task" => Some(Self::NewTask),
            "note" | "new_note" => Some(Self::NewNote),
            "crm" | "crm_deal" => Some(Self::CrmDeal),
            "assistant" => Some(Self::Assistant),
            _ => None,
        }
    }
}

/// Resolve the target workspace URL for a quick-launcher action on the primary enabled account.
pub fn resolve_quick_action_url(cfg: &DesktopConfig, kind: QuickActionKind, query: &str) -> Option<String> {
    let account = cfg.accounts.iter().find(|a| a.enabled && !a.server_base().is_empty())?;
    let base = account.server_base();
    let encoded = urlencoding::encode(query.trim());
    let path = match kind {
        QuickActionKind::Search => {
            if encoded.is_empty() {
                "/overview".to_string()
            } else {
                format!("/drive?q={encoded}")
            }
        }
        QuickActionKind::NewTask => "/tasks".to_string(),
        QuickActionKind::NewNote => "/keep".to_string(),
        QuickActionKind::CrmDeal => "/crm/deals".to_string(),
        QuickActionKind::Assistant => "/overview".to_string(),
    };
    Some(format!("{base}{path}"))
}

pub fn normalize_hotkey(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 48 {
        "Ctrl+Shift+Space".to_string()
    } else {
        trimmed.to_string()
    }
}

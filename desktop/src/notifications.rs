use crate::config::{read_token, AccountConfig, NotificationPrefs};
use chrono::Local;
use futures_util::StreamExt;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

#[derive(Debug, Clone)]
pub struct DesktopNotificationItem {
    pub time: String,
    pub account_email: String,
    pub category: String,
    pub title: String,
    pub body: String,
    pub url: String,
}

/// Live view of which accounts exist and what they want to be notified
/// about. Listeners consult this on every event, so changing preferences,
/// disabling or removing an account takes effect immediately — previously
/// each listener kept the snapshot from spawn time forever, removed
/// accounts kept notifying, and re-adding an account stacked duplicates.
pub type AccountRegistry = Arc<Mutex<HashMap<String, NotificationPrefs>>>;

pub fn registry_from_accounts(accounts: &[AccountConfig]) -> AccountRegistry {
    let map = accounts
        .iter()
        .filter(|a| a.enabled)
        .map(|a| (a.id.clone(), a.notifications.clone()))
        .collect();
    Arc::new(Mutex::new(map))
}

#[derive(Debug, Deserialize)]
struct RealtimeEvent {
    #[serde(rename = "type")]
    event_type: Option<String>,
    title: Option<String>,
    body: Option<String>,
    subject: Option<String>,
    from: Option<String>,
    url: Option<String>,
    room: Option<String>,
}

fn should_notify(prefs: &NotificationPrefs, category: &str) -> bool {
    match category {
        "mail" => prefs.mail,
        "chat" => prefs.chat,
        "calendar" | "tasks" => prefs.calendar_tasks,
        "drive" => prefs.drive,
        "forms" | "meet" => prefs.forms_meet,
        "crm" => prefs.crm,
        "warehouse" => prefs.warehouse,
        "automate" => prefs.automate,
        _ => true,
    }
}

fn classify_event(ev: &RealtimeEvent, base_url: &str) -> Option<(String, String, String, String)> {
    let kind = ev.event_type.as_deref().unwrap_or("");
    let lower = kind.to_lowercase();

    // Chat before mail: "chat.message" must not be classified as e-mail.
    if lower.contains("chat") {
        let title = ev
            .title
            .clone()
            .unwrap_or_else(|| "Nová zpráva v Chatu".to_string());
        let body = ev
            .body
            .clone()
            .unwrap_or_else(|| "Někdo napsal do Workspace Chatu.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/chat"));
        return Some(("chat".to_string(), title, body, url));
    }
    if lower.contains("mail") || lower.contains("message") || lower.contains("inbox") {
        let title = ev
            .title
            .clone()
            .or_else(|| ev.from.clone())
            .unwrap_or_else(|| "Nový e-mail".to_string());
        let body = ev
            .body
            .clone()
            .or_else(|| ev.subject.clone())
            .unwrap_or_else(|| "Přišla vám nová zpráva.".to_string());
        let url = ev
            .url
            .clone()
            .unwrap_or_else(|| format!("{base_url}/inbox"));
        return Some(("mail".to_string(), title, body, url));
    }
    if lower.contains("calendar") || lower.contains("task") {
        let title = ev.title.clone().unwrap_or_else(|| "Připomínka".to_string());
        let body = ev
            .body
            .clone()
            .unwrap_or_else(|| "Blíží se událost nebo úkol.".to_string());
        let url = ev
            .url
            .clone()
            .unwrap_or_else(|| format!("{base_url}/calendar"));
        return Some(("calendar".to_string(), title, body, url));
    }
    if lower.contains("drive") || lower.contains("share") || lower.contains("comment") {
        let title = ev
            .title
            .clone()
            .unwrap_or_else(|| "Aktivita na Disku".to_string());
        let body = ev
            .body
            .clone()
            .unwrap_or_else(|| "Soubor byl sdílen nebo upraven.".to_string());
        let url = ev
            .url
            .clone()
            .unwrap_or_else(|| format!("{base_url}/drive"));
        return Some(("drive".to_string(), title, body, url));
    }
    if lower.contains("crm") || lower.contains("deal") || lower.contains("ticket") {
        let title = ev
            .title
            .clone()
            .unwrap_or_else(|| "Aktualizace v OpenCRM".to_string());
        let body = ev
            .body
            .clone()
            .unwrap_or_else(|| "Nový obchod, změna fáze nebo přiřazený ticket.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/crm"));
        return Some(("crm".to_string(), title, body, url));
    }
    if lower.contains("warehouse") || lower.contains("stock") || lower.contains("expiry") {
        let title = ev
            .title
            .clone()
            .unwrap_or_else(|| "Upozornění skladu".to_string());
        let body = ev
            .body
            .clone()
            .unwrap_or_else(|| "Nízký stav zásob nebo blížící se expirace šarže.".to_string());
        let url = ev
            .url
            .clone()
            .unwrap_or_else(|| format!("{base_url}/warehouse"));
        return Some(("warehouse".to_string(), title, body, url));
    }
    if lower.contains("automate") || lower.contains("approval") {
        let title = ev
            .title
            .clone()
            .unwrap_or_else(|| "Čekající schválení (OpenAutomate)".to_string());
        let body = ev
            .body
            .clone()
            .unwrap_or_else(|| "Tok čeká na vaše schválení nebo zamítnutí.".to_string());
        let url = ev
            .url
            .clone()
            .unwrap_or_else(|| format!("{base_url}/automate"));
        return Some(("automate".to_string(), title, body, url));
    }
    if lower.contains("form") || lower.contains("meet") {
        let title = ev
            .title
            .clone()
            .unwrap_or_else(|| "Nová aktivita".to_string());
        let body = ev
            .body
            .clone()
            .or_else(|| ev.room.clone())
            .unwrap_or_else(|| "Nová aktivita ve Formulářích nebo Meet.".to_string());
        let url = ev
            .url
            .clone()
            .unwrap_or_else(|| format!("{base_url}/forms"));
        return Some(("forms".to_string(), title, body, url));
    }
    None
}

/// Maintains a WebSocket connection to `/api/realtime` for one account and
/// dispatches native OS notifications. Exits when the account disappears
/// from the registry (removed/disabled).
pub async fn run_realtime_listener(
    account: AccountConfig,
    registry: AccountRegistry,
    dnd: Arc<Mutex<bool>>,
    history: Arc<Mutex<Vec<DesktopNotificationItem>>>,
    wake: crate::platform::WakeHandle,
) {
    let mut backoff_secs = 2u64;
    let base = account.server_base().to_string();
    let ws_base = base
        .replacen("https://", "wss://", 1)
        .replacen("http://", "ws://", 1);
    let ws_url = format!("{ws_base}/api/realtime");

    loop {
        // Account removed or disabled in the meantime: stop for good.
        let still_wanted = registry
            .lock()
            .map(|map| map.contains_key(&account.id))
            .unwrap_or(false);
        if !still_wanted {
            return;
        }

        let Some(token) = read_token(&account.id) else {
            tokio::time::sleep(Duration::from_secs(30)).await;
            continue;
        };

        let mut req = match ws_url.clone().into_client_request() {
            Ok(r) => r,
            Err(_) => {
                tokio::time::sleep(Duration::from_secs(30)).await;
                continue;
            }
        };
        if let Ok(val) = HeaderValue::from_str(&format!("Bearer {token}")) {
            req.headers_mut().insert("Authorization", val);
        }

        if let Ok((ws_stream, _)) = tokio_tungstenite::connect_async(req).await {
            backoff_secs = 2;
            let (_, mut read) = ws_stream.split();
            while let Some(Ok(msg)) = read.next().await {
                let Ok(text) = msg.into_text() else { continue };
                let Ok(ev) = serde_json::from_str::<RealtimeEvent>(&text) else {
                    continue;
                };
                let Some((category, title, body, url)) = classify_event(&ev, &base) else {
                    continue;
                };

                // Consult live preferences, not the spawn-time snapshot.
                let prefs = registry
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&account.id).cloned());
                let Some(prefs) = prefs else {
                    return; // account removed/disabled
                };
                if !should_notify(&prefs, &category) {
                    continue;
                }

                let is_dnd = *dnd.lock().unwrap_or_else(|e| e.into_inner());
                if !is_dnd {
                    let _ = notify_rust::Notification::new()
                        .summary(&format!("Open Workspace · {title}"))
                        .body(&body)
                        .show();
                }

                if let Ok(mut list) = history.lock() {
                    list.insert(
                        0,
                        DesktopNotificationItem {
                            time: Local::now().format("%H:%M").to_string(),
                            account_email: account.email.clone(),
                            category,
                            title,
                            body,
                            url,
                        },
                    );
                    list.truncate(50);
                }
                // Without this the badge/list only refreshed on the next
                // unrelated mouse move.
                wake();
            }
        }

        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
        backoff_secs = (backoff_secs * 2).min(60);
    }
}

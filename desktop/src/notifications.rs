use crate::config::{read_token, AccountConfig, NotificationPrefs};
use chrono::Local;
use futures_util::StreamExt;
use serde::Deserialize;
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
        _ => true,
    }
}

fn classify_event(ev: &RealtimeEvent, base_url: &str) -> Option<(String, String, String, String)> {
    let kind = ev.event_type.as_deref().unwrap_or("");
    let lower = kind.to_lowercase();

    if lower.contains("mail") || lower.contains("message") || lower.contains("inbox") {
        let title = ev.title.clone().or_else(|| ev.from.clone()).unwrap_or_else(|| "New email".to_string());
        let body = ev.body.clone().or_else(|| ev.subject.clone()).unwrap_or_else(|| "You received a new message.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/inbox"));
        return Some(("mail".to_string(), title, body, url));
    }
    if lower.contains("chat") {
        let title = ev.title.clone().unwrap_or_else(|| "New Chat message".to_string());
        let body = ev.body.clone().unwrap_or_else(|| "Someone posted in Workspace Chat.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/chat"));
        return Some(("chat".to_string(), title, body, url));
    }
    if lower.contains("calendar") || lower.contains("task") {
        let title = ev.title.clone().unwrap_or_else(|| "Workspace reminder".to_string());
        let body = ev.body.clone().unwrap_or_else(|| "Upcoming event or task due.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/calendar"));
        return Some(("calendar".to_string(), title, body, url));
    }
    if lower.contains("drive") || lower.contains("share") || lower.contains("comment") {
        let title = ev.title.clone().unwrap_or_else(|| "Drive activity".to_string());
        let body = ev.body.clone().unwrap_or_else(|| "A file was shared or updated.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/drive"));
        return Some(("drive".to_string(), title, body, url));
    }
    if lower.contains("form") || lower.contains("meet") {
        let title = ev.title.clone().unwrap_or_else(|| "Workspace alert".to_string());
        let body = ev.body.clone().or_else(|| ev.room.clone()).unwrap_or_else(|| "New activity in Forms or Meet.".to_string());
        let url = ev.url.clone().unwrap_or_else(|| format!("{base_url}/forms"));
        return Some(("forms".to_string(), title, body, url));
    }
    None
}

/// Maintains a lightweight WebSocket connection to `/api/realtime` for one account and dispatches native OS notifications.
pub async fn run_realtime_listener(
    account: AccountConfig,
    dnd: Arc<Mutex<bool>>,
    history: Arc<Mutex<Vec<DesktopNotificationItem>>>,
) {
    let mut backoff_secs = 2u64;
    let base = account.server_url.trim_end_matches('/').to_string();
    let ws_base = base
        .replacen("https://", "wss://", 1)
        .replacen("http://", "ws://", 1);
    let ws_url = format!("{ws_base}/api/realtime");

    loop {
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
                let Ok(ev) = serde_json::from_str::<RealtimeEvent>(&text) else { continue };
                let Some((category, title, body, url)) = classify_event(&ev, &base) else { continue };
                if !should_notify(&account.notifications, &category) {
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
            }
        }

        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
        backoff_secs = (backoff_secs * 2).min(60);
    }
}

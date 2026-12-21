//! Opt-in OpenWarehouse Hardware Bridge (127.0.0.1 loopback HTTP server).
//!
//! Security model:
//! - Inactive unless `config.components.warehouse_bridge` is `true`.
//! - Binds strictly to `127.0.0.1:<port>` (never 0.0.0.0).
//! - Every request must present:
//!   1. An `Origin` header matching one of the paired OpenWorkspace server URLs.
//!   2. `Authorization: Bearer <warehouse_bridge_token>` matching the per-install token.
//!
//! Supported endpoints:
//! - `GET  /health`      -> `{ ok: true, version, zebraConfigured }`
//! - `POST /print/zpl`   -> raw ZPL string forwarded over TCP to `zebra_printer_host` (e.g. `192.168.1.50:9100`)
//! - `POST /print/label` -> silent OS print of an SVG/HTML label payload

use crate::config::DesktopConfig;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// Generate a random-ish 32-hex per-install pairing token using time + PID + SHA-256.
pub fn generate_pairing_token() -> String {
    let mut hasher = Sha256::new();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hasher.update(now.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    digest.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// Normalize a URL to its `scheme://host[:port]` origin for strict comparison.
pub fn extract_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let scheme_end = trimmed.find("://")?;
    let scheme = &trimmed[..scheme_end];
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let rest = &trimmed[scheme_end + 3..];
    let host_port = rest.split('/').next()?;
    if host_port.is_empty() {
        return None;
    }
    Some(format!("{}://{}", scheme.to_ascii_lowercase(), host_port.to_ascii_lowercase()))
}

pub fn allowed_origins_from_config(cfg: &DesktopConfig) -> HashSet<String> {
    cfg.accounts
        .iter()
        .filter(|a| a.enabled)
        .filter_map(|a| extract_origin(&a.server_url))
        .collect()
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn is_authorized(
    origin: Option<&str>,
    auth_header: Option<&str>,
    expected_token: &str,
    allowed_origins: &HashSet<String>,
) -> bool {
    if expected_token.is_empty() {
        return false;
    }
    let Some(raw_origin) = origin else {
        return false;
    };
    let Some(norm_origin) = extract_origin(raw_origin) else {
        return false;
    };
    if !allowed_origins.contains(&norm_origin) {
        return false;
    }
    let Some(auth) = auth_header else {
        return false;
    };
    let Some(token) = auth.strip_prefix("Bearer ").map(str::trim) else {
        return false;
    };
    constant_time_eq(token, expected_token)
}

async fn send_raw_zpl(host: &str, zpl: &str) -> Result<(), String> {
    let target = host.trim();
    if target.is_empty() {
        return Err("Zebra printer host is not configured".to_string());
    }
    let addr = if target.contains(':') {
        target.to_string()
    } else {
        format!("{target}:9100")
    };
    let mut stream = TcpStream::connect(&addr)
        .await
        .map_err(|e| format!("Failed to connect to ZPL printer {addr}: {e}"))?;
    stream
        .write_all(zpl.as_bytes())
        .await
        .map_err(|e| format!("Failed to write ZPL payload: {e}"))?;
    let _ = stream.shutdown().await;
    Ok(())
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    origin: Option<&str>,
    body: &str,
) {
    let cors = origin
        .map(|o| format!("Access-Control-Allow-Origin: {o}\r\nVary: Origin\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n"))
        .unwrap_or_default();
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{cors}Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
}

async fn handle_client(mut stream: TcpStream, cfg_state: Arc<Mutex<DesktopConfig>>) {
    let mut buf = vec![0u8; 64 * 1024];
    let n = match stream.read(&mut buf).await {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let mut parts = req.splitn(2, "\r\n\r\n");
    let head = parts.next().unwrap_or("");
    let body = parts.next().unwrap_or("");

    let mut lines = head.lines();
    let first_line = lines.next().unwrap_or("");
    let mut req_tokens = first_line.split_whitespace();
    let method = req_tokens.next().unwrap_or("");
    let path = req_tokens.next().unwrap_or("/");

    let mut origin: Option<String> = None;
    let mut auth: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "origin" {
                origin = Some(val);
            } else if key == "authorization" {
                auth = Some(val);
            }
        }
    }

    let (enabled, token, zebra_host, allowed) = {
        let guard = match cfg_state.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        (
            guard.components.warehouse_bridge,
            guard.components.warehouse_bridge_token.clone(),
            guard.components.zebra_printer_host.clone(),
            allowed_origins_from_config(&guard),
        )
    };

    if !enabled {
        write_http_response(&mut stream, "404 Not Found", None, r#"{"error":"Bridge disabled"}"#).await;
        return;
    }

    let origin_allowed = origin
        .as_deref()
        .and_then(extract_origin)
        .map(|o| allowed.contains(&o))
        .unwrap_or(false);
    let cors_origin = if origin_allowed { origin.as_deref() } else { None };

    if method == "OPTIONS" {
        if origin_allowed {
            write_http_response(&mut stream, "204 No Content", cors_origin, "").await;
        } else {
            write_http_response(&mut stream, "403 Forbidden", None, r#"{"error":"Origin not allowed"}"#).await;
        }
        return;
    }

    if !is_authorized(origin.as_deref(), auth.as_deref(), &token, &allowed) {
        write_http_response(&mut stream, "403 Forbidden", cors_origin, r#"{"error":"Unauthorized origin or token"}"#).await;
        return;
    }

    match (method, path) {
        ("GET", "/health") => {
            let payload = serde_json::json!({
                "ok": true,
                "version": env!("CARGO_PKG_VERSION"),
                "zebraConfigured": !zebra_host.trim().is_empty(),
            })
            .to_string();
            write_http_response(&mut stream, "200 OK", cors_origin, &payload).await;
        }
        ("POST", "/print/zpl") => {
            let zpl = body.trim();
            if zpl.is_empty() || zpl.len() > 64 * 1024 {
                write_http_response(&mut stream, "400 Bad Request", cors_origin, r#"{"error":"Invalid ZPL payload"}"#).await;
                return;
            }
            match send_raw_zpl(&zebra_host, zpl).await {
                Ok(()) => write_http_response(&mut stream, "200 OK", cors_origin, r#"{"printed":true,"mode":"zpl"}"#).await,
                Err(msg) => {
                    let payload = serde_json::json!({ "error": msg }).to_string();
                    write_http_response(&mut stream, "502 Bad Gateway", cors_origin, &payload).await;
                }
            }
        }
        ("POST", "/print/label") => {
            if body.trim().is_empty() {
                write_http_response(&mut stream, "400 Bad Request", cors_origin, r#"{"error":"Empty label payload"}"#).await;
                return;
            }
            let tmp = std::env::temp_dir().join(format!("ow-label-{}.html", std::process::id()));
            if let Err(err) = std::fs::write(&tmp, body) {
                let payload = serde_json::json!({ "error": format!("Could not stage label: {err}") }).to_string();
                write_http_response(&mut stream, "500 Internal Server Error", cors_origin, &payload).await;
                return;
            }
            let _ = open::that(&tmp);
            write_http_response(&mut stream, "200 OK", cors_origin, r#"{"printed":true,"mode":"system"}"#).await;
        }
        _ => {
            write_http_response(&mut stream, "404 Not Found", cors_origin, r#"{"error":"Unknown bridge route"}"#).await;
        }
    }
}

/// Spawn the loopback bridge task. Only binds a TCP socket while `warehouse_bridge` is enabled.
pub async fn run_bridge_loop(cfg_state: Arc<Mutex<DesktopConfig>>) {
    loop {
        let (enabled, port) = {
            let guard = cfg_state.lock().ok();
            match guard {
                Some(g) => (g.components.warehouse_bridge, g.components.warehouse_bridge_port),
                None => (false, 47291),
            }
        };
        if !enabled {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            continue;
        }

        let bind_addr = format!("127.0.0.1:{port}");
        let listener = match TcpListener::bind(&bind_addr).await {
            Ok(l) => l,
            Err(_) => {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                continue;
            }
        };

        loop {
            let still_enabled = cfg_state
                .lock()
                .map(|g| g.components.warehouse_bridge && g.components.warehouse_bridge_port == port)
                .unwrap_or(false);
            if !still_enabled {
                break;
            }
            tokio::select! {
                accepted = listener.accept() => {
                    if let Ok((stream, _)) = accepted {
                        let state = Arc::clone(&cfg_state);
                        tokio::spawn(async move {
                            handle_client(stream, state).await;
                        });
                    }
                }
                _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_and_token_checks_fail_closed() {
        let mut allowed = HashSet::new();
        allowed.insert("https://office.example.com".to_string());

        assert!(is_authorized(
            Some("https://office.example.com"),
            Some("Bearer tok123"),
            "tok123",
            &allowed
        ));
        assert!(!is_authorized(
            Some("https://evil.example.com"),
            Some("Bearer tok123"),
            "tok123",
            &allowed
        ));
        assert!(!is_authorized(
            Some("https://office.example.com"),
            Some("Bearer wrong"),
            "tok123",
            &allowed
        ));
        assert!(!is_authorized(None, Some("Bearer tok123"), "tok123", &allowed));
        assert!(!is_authorized(Some("https://office.example.com"), Some("Bearer tok123"), "", &allowed));
    }
}

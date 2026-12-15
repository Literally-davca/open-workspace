use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Debug, Clone)]
pub struct BrowserAuthResult {
    pub token: String,
    pub email: String,
    pub name: String,
}

fn parse_query(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let k_space = k.replace('+', " ");
            let v_space = v.replace('+', " ");
            let dk = urlencoding::decode(&k_space)
                .map(|s| s.into_owned())
                .unwrap_or(k_space);
            let dv = urlencoding::decode(&v_space)
                .map(|s| s.into_owned())
                .unwrap_or(v_space);
            map.insert(dk, dv);
        }
    }
    map
}

/// Runs a browser-based login flow against `<server_url>/auth/desktop-link` using an ephemeral loopback port.
/// Works seamlessly with Authentik OIDC SSO, Passkeys, and password accounts.
pub async fn run_browser_login(server_url: &str) -> Result<BrowserAuthResult, String> {
    let base = server_url.trim().trim_end_matches('/');
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("Server URL must start with http:// or https://".to_string());
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Could not open local callback listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| format!("ow_{}", d.as_nanos()))
        .unwrap_or_else(|_| "ow_nonce".to_string());

    let device_name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Desktop".to_string());

    let auth_url = format!(
        "{base}/auth/desktop-link?port={port}&state={}&device={}",
        urlencoding::encode(&nonce),
        urlencoding::encode(&device_name),
    );

    open::that(&auth_url).map_err(|e| format!("Could not open system browser: {e}"))?;

    let accept_res = tokio::time::timeout(std::time::Duration::from_secs(180), listener.accept())
        .await
        .map_err(|_| "Sign-in timed out after 3 minutes.".to_string())?
        .map_err(|e| format!("Callback accept failed: {e}"))?;

    let (mut stream, _) = accept_res;
    let mut buf = vec![0u8; 8192];
    let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
    let req_text = String::from_utf8_lossy(&buf[..n]);
    let first_line = req_text.lines().next().unwrap_or("");
    let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("");
    let query = path_and_query.split_once('?').map(|(_, q)| q).unwrap_or("");
    let params = parse_query(query);

    let html_ok = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><html><body style='font-family:system-ui;background:#131314;color:#e3e3e3;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div><h2>Connected to OpenWorkspace Desktop</h2><p>You can close this tab now.</p></div></body></html>";
    let _ = stream.write_all(html_ok.as_bytes()).await;

    if params.get("state").map(String::as_str) != Some(nonce.as_str()) {
        return Err("Invalid OAuth state nonce in desktop callback.".to_string());
    }
    let token = params
        .get("token")
        .filter(|s| !s.is_empty())
        .cloned()
        .ok_or_else(|| "Missing token in desktop callback.".to_string())?;
    let email = params.get("email").cloned().unwrap_or_else(|| "user".to_string());
    let name = params.get("name").cloned().unwrap_or_else(|| email.clone());

    Ok(BrowserAuthResult { token, email, name })
}

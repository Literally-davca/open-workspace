use std::collections::HashMap;
use std::time::Duration;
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

/// 128 bits of OS randomness, hex-encoded. The previous nonce was just the
/// current timestamp in nanoseconds, i.e. guessable by any local process
/// that wanted to race the real browser callback.
fn random_nonce() -> String {
    let mut buf = [0u8; 16];
    #[cfg(target_os = "windows")]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(
                algorithm: isize,
                buffer: *mut u8,
                buffer_len: u32,
                flags: u32,
            ) -> i32;
        }
        const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
        let status = unsafe {
            BCryptGenRandom(
                0,
                buf.as_mut_ptr(),
                buf.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            fill_fallback_random(&mut buf);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        use std::io::Read;
        let filled = std::fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut buf))
            .is_ok();
        if !filled {
            fill_fallback_random(&mut buf);
        }
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn fill_fallback_random(buf: &mut [u8]) {
    // Last resort only (OS RNG unavailable): mix time, pid and addresses.
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0)
        ^ (std::process::id() as u64) << 32;
    for chunk in buf.chunks_mut(8) {
        let mut hasher = DefaultHasher::new();
        seed.hash(&mut hasher);
        seed = hasher.finish();
        chunk.copy_from_slice(&seed.to_le_bytes()[..chunk.len()]);
    }
}

const CALLBACK_OK_HTML: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><html lang='cs'><head><meta charset='utf-8'><title>Open Workspace</title></head><body style='font-family:system-ui;background:#131314;color:#e3e3e3;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center'><div><h2>✓ Připojeno k Open Workspace</h2><p>Tuto kartu můžete zavřít a vrátit se do aplikace.</p></div></body></html>";

/// Runs a browser-based login flow against `<server_url>/auth/desktop-link`
/// using an ephemeral loopback port. Works with Authentik OIDC SSO,
/// Passkeys, and password accounts.
pub async fn run_browser_login(server_url: &str) -> Result<BrowserAuthResult, String> {
    let base = server_url.trim().trim_end_matches('/');
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("Adresa serveru musí začínat https:// (nebo http://).".to_string());
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Nepodařilo se otevřít lokální port pro přihlášení: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let nonce = random_nonce();

    let device_name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Desktop".to_string());

    let auth_url = format!(
        "{base}/auth/desktop-link?port={port}&state={}&device={}",
        urlencoding::encode(&nonce),
        urlencoding::encode(&device_name),
    );

    open::that(&auth_url).map_err(|e| format!("Nepodařilo se otevřít prohlížeč: {e}"))?;

    // Accept connections until the real callback arrives. Browsers also open
    // speculative/preconnect sockets and request /favicon.ico; the previous
    // implementation took the very first connection, so any of those (or a
    // request split across TCP segments, or longer than one 8 KiB read)
    // broke sign-in.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err("Přihlášení vypršelo po 3 minutách. Zkuste to prosím znovu.".to_string());
        }
        let (mut stream, _) = tokio::time::timeout(remaining, listener.accept())
            .await
            .map_err(|_| "Přihlášení vypršelo po 3 minutách. Zkuste to prosím znovu.".to_string())?
            .map_err(|e| format!("Chyba lokálního přihlašovacího portu: {e}"))?;

        // Read the full request head (until CRLF CRLF), with a sane cap.
        let mut buf = Vec::with_capacity(4096);
        let mut chunk = [0u8; 4096];
        let read_deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 64 * 1024 {
                break;
            }
            let remaining = read_deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            match tokio::time::timeout(remaining, stream.read(&mut chunk)).await {
                Ok(Ok(0)) | Err(_) => break,
                Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
                Ok(Err(_)) => break,
            }
        }

        let req_text = String::from_utf8_lossy(&buf);
        let first_line = req_text.lines().next().unwrap_or("");
        let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("");
        let query = path_and_query.split_once('?').map(|(_, q)| q).unwrap_or("");
        let params = parse_query(query);

        let _ = stream.write_all(CALLBACK_OK_HTML.as_bytes()).await;
        let _ = stream.shutdown().await;

        if params.get("state").map(String::as_str) != Some(nonce.as_str()) {
            // Not our callback (favicon, preconnect, …): keep waiting.
            continue;
        }
        let token = params
            .get("token")
            .filter(|s| !s.is_empty())
            .cloned()
            .ok_or_else(|| {
                "Server nevrátil přihlašovací token. Zkuste to prosím znovu.".to_string()
            })?;
        let email = params
            .get("email")
            .cloned()
            .unwrap_or_else(|| "user".to_string());
        let name = params.get("name").cloned().unwrap_or_else(|| email.clone());

        return Ok(BrowserAuthResult { token, email, name });
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectDeepLink {
    pub server_url: String,
    pub code: String,
}

/// Parses an `openworkspace://connect?server=...&code=...` quick-connect URI.
///
/// Scheme and host are case-insensitive per RFC 3986 and Windows /
/// browsers do not guarantee the casing they hand over, so match them
/// case-insensitively while keeping the query (server + code) exact.
/// A trailing `#fragment` some browsers append is ignored.
pub fn parse_connect_deep_link(uri: &str) -> Option<ConnectDeepLink> {
    let trimmed = uri.trim().trim_matches('"');
    let lower = trimmed.to_ascii_lowercase();
    let rest = if lower.starts_with("openworkspace://connect?") {
        &trimmed["openworkspace://connect?".len()..]
    } else if lower.starts_with("openworkspace://connect/?") {
        &trimmed["openworkspace://connect/?".len()..]
    } else {
        return None;
    };
    let rest = rest.split('#').next().unwrap_or(rest);
    let params = parse_query(rest);
    let server = params
        .get("server")?
        .trim()
        .trim_end_matches('/')
        .to_string();
    let code = params.get("code")?.trim().to_string();
    if code.is_empty() || code.len() > 128 {
        return None;
    }
    // The server must be a plain http(s) origin (optionally with a
    // path prefix for sub-path installs): no credentials, no query,
    // no fragment — anything else would send the pairing code to a
    // place the user did not intend.
    let authority_and_path = server
        .strip_prefix("https://")
        .or_else(|| server.strip_prefix("http://"))?;
    if authority_and_path.is_empty()
        || authority_and_path.contains('@')
        || authority_and_path.contains('?')
        || authority_and_path.contains('#')
        || authority_and_path.chars().any(char::is_whitespace)
    {
        return None;
    }
    Some(ConnectDeepLink {
        server_url: server,
        code,
    })
}

/// Exchanges a single-use pairing token or 8-char short code from Settings > Desktop app
/// for a revocable desktop session token.
pub async fn exchange_pairing_code(
    server_url: &str,
    code: &str,
) -> Result<BrowserAuthResult, String> {
    let base = server_url.trim().trim_end_matches('/');
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("Adresa serveru musí začínat https:// (nebo http://).".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP klient se nepodařilo inicializovat: {e}"))?;
    let res = client
        .post(format!("{base}/api/auth/app-pairing/exchange"))
        .json(&serde_json::json!({ "code": code.trim() }))
        .send()
        .await
        .map_err(|e| format!("Nepodařilo se spojit se serverem: {e}"))?;
    if !res.status().is_success() {
        let status = res.status();
        let detail = res
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|body| body["error"].as_str().map(str::to_string))
            .unwrap_or_default();
        return Err(if status.as_u16() == 429 {
            "Příliš mnoho pokusů o připojení. Počkejte prosím chvíli a vygenerujte nový kód."
                .to_string()
        } else if status.as_u16() == 401 {
            "Párovací kód je neplatný, už použitý, nebo vypršel (platí 5 minut). Vygenerujte prosím nový v Nastavení → Desktopová aplikace."
                .to_string()
        } else if detail.is_empty() {
            format!("Server odmítl připojení (HTTP {status}). Zkontrolujte adresu instance.")
        } else {
            format!("Server odmítl připojení (HTTP {status}): {detail}")
        });
    }
    let body: serde_json::Value = res
        .json()
        .await
        .map_err(|e| format!("Neplatná odpověď serveru: {e}"))?;
    let token = body["token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Server nevrátil platný token.".to_string())?
        .to_string();
    let email = body["user"]["email"].as_str().unwrap_or("user").to_string();
    let name = body["user"]["name"].as_str().unwrap_or(&email).to_string();
    Ok(BrowserAuthResult { token, email, name })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_openworkspace_connect_uri() {
        let uri = "openworkspace://connect?server=https%3A%2F%2Fow.example.com&code=abc123XYZ";
        let parsed = parse_connect_deep_link(uri).expect("should parse valid connect URI");
        assert_eq!(parsed.server_url, "https://ow.example.com");
        assert_eq!(parsed.code, "abc123XYZ");
    }

    #[test]
    fn rejects_invalid_scheme_or_missing_code() {
        assert!(parse_connect_deep_link("https://ow.example.com").is_none());
        assert!(parse_connect_deep_link(
            "openworkspace://connect?server=javascript:alert(1)&code=x"
        )
        .is_none());
        assert!(parse_connect_deep_link(
            "openworkspace://connect?server=https://ow.example.com&code="
        )
        .is_none());
        // Credentials in the server URL would leak the code elsewhere.
        assert!(parse_connect_deep_link(
            "openworkspace://connect?server=https%3A%2F%2Fuser%3Apw%40ow.example.com&code=x"
        )
        .is_none());
    }

    #[test]
    fn parses_case_insensitive_scheme_and_host() {
        // Windows/browsers may hand the URI over with different casing.
        let uri = "OpenWorkspace://Connect?server=https%3A%2F%2Fow.example.com%2F&code=ABCD-1234";
        let parsed = parse_connect_deep_link(uri).expect("should parse mixed-case URI");
        assert_eq!(parsed.server_url, "https://ow.example.com");
        assert_eq!(parsed.code, "ABCD-1234");
        // Trailing slash before the query and a browser fragment.
        let uri = "openworkspace://connect/?server=https%3A%2F%2Fow.example.com&code=xyz#frag";
        assert_eq!(parse_connect_deep_link(uri).unwrap().code, "xyz");
    }
}

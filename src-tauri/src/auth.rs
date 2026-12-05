use serde::Deserialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tiny_http::{Header, Method, Response, Server};
use url::Url;

pub const AUTH_PORT: u16 = 49200;

#[derive(Default)]
struct AuthDedup {
    last_code: Option<String>,
    last_token: Option<String>,
}

static AUTH_DEDUP: std::sync::OnceLock<Mutex<AuthDedup>> = std::sync::OnceLock::new();

fn dedup() -> &'static Mutex<AuthDedup> {
    AUTH_DEDUP.get_or_init(|| Mutex::new(AuthDedup::default()))
}

#[derive(Debug, Deserialize)]
struct TokenPayload {
    access_token: Option<String>,
    refresh_token: Option<String>,
    code: Option<String>,
}

pub fn bring_window_to_front(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn open_external_google_auth(app: &AppHandle, custom_url: Option<String>) -> Result<(), String> {
    let loopback = format!("http://127.0.0.1:{AUTH_PORT}/callback");
    let oauth_url = match custom_url {
        Some(raw) if !raw.trim().is_empty() => {
            if let Ok(mut parsed) = Url::parse(&raw) {
                let pairs: Vec<(String, String)> = parsed
                    .query_pairs()
                    .map(|(k, v)| {
                        if k == "redirect_to" || k == "redirect_url" {
                            (k.to_string(), loopback.clone())
                        } else {
                            (k.to_string(), v.to_string())
                        }
                    })
                    .collect();
                parsed.query_pairs_mut().clear().extend_pairs(pairs);
                parsed.to_string()
            } else {
                raw
            }
        }
        _ => format!(
            "https://gmwieijbrrztukqpfwkg.supabase.co/auth/v1/authorize?provider=google&redirect_to={}",
            url::form_urlencoded::byte_serialize(loopback.as_bytes()).collect::<String>()
        ),
    };

    app.opener()
        .open_url(&oauth_url, None::<&str>)
        .map_err(|e| e.to_string())
}

pub fn handle_deep_link_url(app: &AppHandle, deep_link: &str) {
    let cleaned = deep_link.trim().trim_matches('"').trim_matches('\'');
    if !cleaned.starts_with("dtunes://") {
        return;
    }

    // Parse query and fragment parameters safely
    let normalized = cleaned.replacen("dtunes://", "https://dtunes.local/", 1);
    let Ok(parsed) = Url::parse(&normalized) else {
        bring_window_to_front(app);
        return;
    };

    let mut access_token: Option<String> = None;
    let mut refresh_token: Option<String> = None;
    let mut code: Option<String> = None;

    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "access_token" => access_token = Some(v.to_string()),
            "refresh_token" => refresh_token = Some(v.to_string()),
            "code" => code = Some(v.to_string()),
            _ => {}
        }
    }

    if let Some(frag) = parsed.fragment() {
        for (k, v) in url::form_urlencoded::parse(frag.as_bytes()) {
            match k.as_ref() {
                "access_token" if access_token.is_none() => access_token = Some(v.to_string()),
                "refresh_token" if refresh_token.is_none() => refresh_token = Some(v.to_string()),
                "code" if code.is_none() => code = Some(v.to_string()),
                _ => {}
            }
        }
    }

    if let (Some(at), Some(rt)) = (access_token, refresh_token) {
        apply_session_to_window(app, &at, &rt);
    } else if let Some(c) = code {
        apply_code_to_window(app, &c);
    } else {
        bring_window_to_front(app);
    }
}

pub fn apply_code_to_window(app: &AppHandle, code: &str) {
    if code.is_empty() {
        return;
    }
    if let Ok(mut state) = dedup().lock() {
        if state.last_code.as_deref() == Some(code) {
            bring_window_to_front(app);
            return;
        }
        state.last_code = Some(code.to_string());
    }

    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let code_json = serde_json::to_string(code).unwrap_or_else(|_| "\"\"".to_string());
    let script = format!(
        r#"(async () => {{
          try {{
            let attempts = 0;
            while ((!window.dverse || !window.dverse.supabase) && attempts < 50) {{
              await new Promise(r => setTimeout(r, 100));
              attempts++;
            }}
            if (!window.dverse || !window.dverse.supabase) return;
            let {{ data: resData, error: resError }} = await window.dverse.supabase.auth.exchangeCodeForSession({code_json});
            if (resError) {{
              const {{ data: curSession }} = await window.dverse.supabase.auth.getSession();
              if (curSession?.session) resData = curSession;
              else return;
            }}
            if (resData?.session) {{
              const session = resData.session;
              try {{
                localStorage.setItem('dverse_session_cache', JSON.stringify({{
                  access_token: session.access_token,
                  refresh_token: session.refresh_token
                }}));
              }} catch (_) {{}}
              if (window.cloudLibrary) {{
                window.cloudLibrary.session = session;
                window.cloudLibrary.updateUI();
                await window.cloudLibrary.load();
              }}
              if (window.ui?.updateProfileUI) window.ui.updateProfileUI();
              if (window.ui?.showToast) window.ui.showToast('Signed in successfully! Cloud library synced.', 'success');
            }}
          }} catch (e) {{
            console.error('[Tauri Auth] Code exchange error:', e);
          }}
        }})();"#
    );
    let _ = win.eval(&script);
    bring_window_to_front(app);
}

pub fn apply_session_to_window(app: &AppHandle, access_token: &str, refresh_token: &str) {
    if access_token.is_empty() {
        return;
    }
    if let Ok(mut state) = dedup().lock() {
        if state.last_token.as_deref() == Some(access_token) {
            bring_window_to_front(app);
            return;
        }
        state.last_token = Some(access_token.to_string());
    }

    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let at_json = serde_json::to_string(access_token).unwrap_or_else(|_| "\"\"".to_string());
    let rt_json = serde_json::to_string(refresh_token).unwrap_or_else(|_| "\"\"".to_string());
    let script = format!(
        r#"(async () => {{
          try {{
            localStorage.setItem('dverse_session_cache', JSON.stringify({{
              access_token: {at_json},
              refresh_token: {rt_json}
            }}));
            let attempts = 0;
            while ((!window.dverse || !window.dverse.supabase) && attempts < 50) {{
              await new Promise(r => setTimeout(r, 100));
              attempts++;
            }}
            if (window.dverse && window.dverse.supabase) {{
              const {{ data: resData, error }} = await window.dverse.supabase.auth.setSession({{
                access_token: {at_json},
                refresh_token: {rt_json}
              }});
              if (!error && resData?.session) {{
                if (window.cloudLibrary) {{
                  window.cloudLibrary.session = resData.session;
                  window.cloudLibrary.updateUI();
                  await window.cloudLibrary.load();
                }}
                if (window.ui?.updateProfileUI) window.ui.updateProfileUI();
                if (window.ui?.showToast) window.ui.showToast('Signed in successfully! Cloud library synced.', 'success');
              }}
            }}
          }} catch (e) {{
            console.error('[Tauri Auth] Session apply error:', e);
          }}
        }})();"#
    );
    let _ = win.eval(&script);
    bring_window_to_front(app);
}

const CALLBACK_HTML: &str = r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>D'Tunes - Sign In Successful</title>
  <style>
    body { background:#09090b; color:#f4f4f5; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; text-align:center; }
    .card { background:rgba(24,24,27,0.85); border:1px solid rgba(255,255,255,0.12); padding:2.5rem 3rem; border-radius:1.5rem; box-shadow:0 20px 40px rgba(0,0,0,0.5); max-width:380px; }
    .check { width:56px; height:56px; border-radius:50%; background:rgba(34,211,238,0.15); color:#22d3ee; display:inline-flex; align-items:center; justify-content:center; font-size:28px; margin-bottom:1.25rem; }
    h1 { font-size:1.45rem; margin:0 0 0.5rem; font-weight:700; color:#fff; }
    p { color:#a1a1aa; font-size:0.95rem; margin:0 0 1.5rem; line-height:1.4; }
    .btn { display:inline-block; background:#22d3ee; color:#000; font-weight:700; font-size:0.9rem; padding:0.65rem 1.4rem; border-radius:9999px; text-decoration:none; }
  </style>
</head>
<body>
  <div class="card">
    <div class="check">&#10003;</div>
    <h1>Signed In Successfully</h1>
    <p id="status-msg">Returning you to D'Tunes...</p>
    <a id="btn-open-app" href="dtunes://auth" class="btn">Open D'Tunes</a>
  </div>
  <script>
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const searchParams = new URLSearchParams(window.location.search.replace(/^\?/, ''));
    const payload = {
      access_token: hashParams.get('access_token') || searchParams.get('access_token'),
      refresh_token: hashParams.get('refresh_token') || searchParams.get('refresh_token'),
      code: searchParams.get('code') || hashParams.get('code')
    };
    const deepLinkUrl = 'dtunes://auth' + window.location.search + (window.location.hash || '');
    const openBtn = document.getElementById('btn-open-app');
    if (openBtn) openBtn.href = deepLinkUrl;
    fetch('/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).finally(() => {
      const status = document.getElementById('status-msg');
      if (status) status.textContent = 'You can close this tab now.';
      setTimeout(() => { window.close(); }, 1200);
    });
  </script>
</body>
</html>"#;

/// Starts the localhost loopback OAuth listener on 127.0.0.1:49200.
pub fn spawn_loopback_server(app: AppHandle) {
    std::thread::spawn(move || {
        let addr = format!("127.0.0.1:{AUTH_PORT}");
        let Ok(server) = Server::http(&addr) else {
            eprintln!("[Tauri Auth] Could not bind loopback server on {addr}");
            return;
        };

        for mut request in server.incoming_requests() {
            let cors_origin = Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]).unwrap();
            let cors_methods = Header::from_bytes(&b"Access-Control-Allow-Methods"[..], &b"GET, POST, OPTIONS"[..]).unwrap();
            let cors_headers = Header::from_bytes(&b"Access-Control-Allow-Headers"[..], &b"Content-Type, Authorization"[..]).unwrap();
            let pna = Header::from_bytes(&b"Access-Control-Allow-Private-Network"[..], &b"true"[..]).unwrap();

            if request.method() == &Method::Options {
                let resp = Response::empty(204)
                    .with_header(cors_origin)
                    .with_header(cors_methods)
                    .with_header(cors_headers)
                    .with_header(pna);
                let _ = request.respond(resp);
                continue;
            }

            let raw_url = request.url().to_string();
            let parsed = Url::parse(&format!("http://127.0.0.1:{AUTH_PORT}{raw_url}")).ok();
            let path = parsed
                .as_ref()
                .map(|u| u.path().to_string())
                .unwrap_or_default();

            if path == "/callback" {
                if let Some(ref u) = parsed {
                    let mut at = None;
                    let mut rt = None;
                    let mut code = None;
                    for (k, v) in u.query_pairs() {
                        match k.as_ref() {
                            "access_token" => at = Some(v.to_string()),
                            "refresh_token" => rt = Some(v.to_string()),
                            "code" => code = Some(v.to_string()),
                            _ => {}
                        }
                    }
                    if let (Some(a), Some(r)) = (at, rt) {
                        apply_session_to_window(&app, &a, &r);
                    } else if let Some(c) = code {
                        apply_code_to_window(&app, &c);
                    }
                }

                let ct = Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]).unwrap();
                let resp = Response::from_string(CALLBACK_HTML)
                    .with_status_code(200)
                    .with_header(ct)
                    .with_header(cors_origin)
                    .with_header(pna);
                let _ = request.respond(resp);
                continue;
            }

            if path == "/token" && request.method() == &Method::Post {
                let mut body = String::new();
                let _ = request.as_reader().read_to_string(&mut body);
                if let Ok(payload) = serde_json::from_str::<TokenPayload>(&body) {
                    if let (Some(at), Some(rt)) = (payload.access_token, payload.refresh_token) {
                        apply_session_to_window(&app, &at, &rt);
                    } else if let Some(c) = payload.code {
                        apply_code_to_window(&app, &c);
                    }
                }
                let ct = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
                let resp = Response::from_string(r#"{"ok":true}"#)
                    .with_status_code(200)
                    .with_header(ct)
                    .with_header(cors_origin)
                    .with_header(pna);
                let _ = request.respond(resp);
                continue;
            }

            let _ = request.respond(Response::empty(404));
        }
    });
}

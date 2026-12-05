mod auth;
mod offline;
mod ota;
mod win_taskbar;
mod win_volume;

use offline::{DownloadTrackRequest, DownloadTrackResponse, OfflineTrackEntry, SimpleResult};
use ota::{BundleInfo, OtaManager};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;

const MODERN_CHROME_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const TAURI_BRIDGE_JS: &str = include_str!("tauri_bridge.js");

struct AppState {
    app_data_dir: PathBuf,
    ota: Arc<OtaManager>,
}

#[derive(Debug, Deserialize, Default)]
struct MediaStatePayload {
    #[serde(default)]
    playing: bool,
    #[serde(default)]
    position: f64,
    #[serde(default)]
    duration: f64,
    #[serde(rename = "hasTrack", default)]
    has_track: bool,
}

#[derive(Debug, Serialize)]
struct OkResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Serialize)]
struct SpotifyEmbedResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_maximize(window: tauri::WebviewWindow) {
    if let Ok(is_max) = window.is_maximized() {
        if is_max {
            let _ = window.unmaximize();
        } else {
            let _ = window.maximize();
        }
    }
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
fn is_window_maximized(window: tauri::WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn app_start_google_login(app: AppHandle, custom_url: Option<String>) -> OkResponse {
    match auth::open_external_google_auth(&app, custom_url) {
        Ok(()) => OkResponse {
            ok: true,
            error: None,
        },
        Err(e) => OkResponse {
            ok: false,
            error: Some(e),
        },
    }
}

#[tauri::command]
fn app_open_external_url(app: AppHandle, target_url: String) -> OkResponse {
    match app.opener().open_url(&target_url, None::<&str>) {
        Ok(()) => OkResponse {
            ok: true,
            error: None,
        },
        Err(e) => OkResponse {
            ok: false,
            error: Some(e.to_string()),
        },
    }
}

#[tauri::command]
fn app_clear_storage_and_logout(window: tauri::WebviewWindow) {
    let _ = window.eval(
        "try { localStorage.clear(); sessionStorage.clear(); } catch (_) {} window.location.reload();",
    );
}

#[tauri::command]
fn media_state_update(window: tauri::WebviewWindow, state: MediaStatePayload) {
    let _ = state.playing;
    win_taskbar::update_taskbar_progress(&window, state.has_track, state.position, state.duration);
}

#[tauri::command]
async fn download_track(
    state: State<'_, AppState>,
    data: DownloadTrackRequest,
) -> Result<DownloadTrackResponse, String> {
    Ok(offline::download_track(&state.app_data_dir, data).await)
}

#[tauri::command]
fn offline_list(state: State<'_, AppState>) -> Vec<OfflineTrackEntry> {
    offline::read_offline_index(&state.app_data_dir)
        .into_values()
        .collect()
}

#[tauri::command]
fn offline_delete(state: State<'_, AppState>, id: String) -> SimpleResult {
    offline::delete_offline_track(&state.app_data_dir, &id)
}

#[tauri::command]
fn system_volume_set(value: f32) {
    win_volume::set_master_volume(value);
}

#[tauri::command]
fn system_volume_get() -> Option<f32> {
    win_volume::get_master_volume()
}

#[tauri::command]
async fn net_is_online() -> bool {
    check_online_once().await
}

#[tauri::command]
async fn fetch_spotify_embed(embed_url: String) -> SpotifyEmbedResponse {
    let client = match reqwest::Client::builder()
        .user_agent(MODERN_CHROME_UA)
        .timeout(Duration::from_secs(15))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return SpotifyEmbedResponse {
                ok: false,
                status: None,
                html: None,
                error: Some(e.to_string()),
            }
        }
    };

    match client
        .get(&embed_url)
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status().as_u16();
            if !resp.status().is_success() {
                return SpotifyEmbedResponse {
                    ok: false,
                    status: Some(status),
                    html: None,
                    error: Some(format!("HTTP {status}")),
                };
            }
            match resp.text().await {
                Ok(html) => SpotifyEmbedResponse {
                    ok: true,
                    status: Some(status),
                    html: Some(html),
                    error: None,
                },
                Err(e) => SpotifyEmbedResponse {
                    ok: false,
                    status: Some(status),
                    html: None,
                    error: Some(e.to_string()),
                },
            }
        }
        Err(e) => SpotifyEmbedResponse {
            ok: false,
            status: None,
            html: None,
            error: Some(e.to_string()),
        },
    }
}

#[tauri::command]
fn get_bundle_info(state: State<'_, AppState>) -> BundleInfo {
    state.ota.info()
}

async fn check_online_once() -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
    else {
        return true;
    };
    client
        .head("https://tunes.d-verse.in/manifest.json")
        .send()
        .await
        .is_ok()
}

fn spawn_network_monitor(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last = check_online_once().await;
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let cur = check_online_once().await;
            if cur != last {
                last = cur;
                let _ = app.emit("network-status-changed", cur);
            }
        }
    });
}

fn serve_app_asset(
    ota: &OtaManager,
    app: &AppHandle,
    request: &http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let req_path = request.uri().path();
    let Some(clean_rel) = ota::sanitize_web_path(req_path) else {
        return http::Response::builder()
            .status(400)
            .body(b"Invalid path".to_vec())
            .unwrap();
    };

    // 1. Prefer the active OTA-downloaded web bundle if present
    if let Some(bytes) = ota.read_active_file(&clean_rel) {
        let mime = mime_guess::from_path(&clean_rel)
            .first_or_octet_stream()
            .to_string();
        return http::Response::builder()
            .status(200)
            .header("Content-Type", mime)
            .header("Cache-Control", "no-cache")
            .body(bytes)
            .unwrap();
    }

    // 2. Fall back to the embedded dist-web/ assets bundled inside the Tauri binary
    let candidates = [
        clean_rel.clone(),
        format!("{clean_rel}/index.html"),
        "index.html".to_string(),
    ];
    for candidate in &candidates {
        if let Some(asset) = app.asset_resolver().get(candidate.clone()) {
            let mime = asset.mime_type.clone();
            return http::Response::builder()
                .status(200)
                .header("Content-Type", mime)
                .header("Cache-Control", "no-cache")
                .body(asset.bytes.to_vec())
                .unwrap();
        }
    }

    http::Response::builder()
        .status(404)
        .body(b"Not found".to_vec())
        .unwrap()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            auth::bring_window_to_front(app);
            for arg in argv {
                if arg.contains("dtunes://") {
                    auth::handle_deep_link_url(app, &arg);
                    break;
                }
            }
        }))
        .register_uri_scheme_protocol("dtunes-app", |ctx, request| {
            let app = ctx.app_handle();
            let state = app.state::<AppState>();
            serve_app_asset(&state.ota, app, &request)
        })
        .register_uri_scheme_protocol("dtunes-media", |ctx, request| {
            let app = ctx.app_handle();
            let state = app.state::<AppState>();
            offline::handle_media_protocol(&state.app_data_dir, &request)
        })
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("D-Tunes"));
            let _ = std::fs::create_dir_all(&app_data_dir);

            let shell_version = app.package_info().version.to_string();

            // Promote any verified OTA web bundle downloaded during the previous run
            // and immediately scrap old version directories before the window opens.
            let ota_manager = Arc::new(OtaManager::init_and_promote(&app_data_dir, &shell_version));

            // Spawn background OTA checker (downloads newer web bundles for next launch)
            ota::spawn_background_updater(
                app.handle().clone(),
                ota_manager.bundles_root.clone(),
                ota_manager.shell_version.clone(),
                ota_manager.active_version.clone(),
                ota_manager.pending_version.clone(),
            );

            app.manage(AppState {
                app_data_dir,
                ota: ota_manager,
            });

            // Start loopback OAuth server (127.0.0.1:49200)
            auth::spawn_loopback_server(app.handle().clone());

            // Start native Windows Core Audio volume watcher & network monitor
            win_volume::spawn_volume_watcher(app.handle().clone());
            spawn_network_monitor(app.handle().clone());

            // Handle deep links delivered via OS registration
            let deep_handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    auth::handle_deep_link_url(&deep_handle, url.as_str());
                }
            });

            // Build the frameless Mezzotint main window pointing at dtunes-app://
            let nav_handle = app.handle().clone();
            #[cfg(windows)]
            let start_url_str = "http://dtunes-app.localhost/index.html";
            #[cfg(not(windows))]
            let start_url_str = "dtunes-app://localhost/index.html";
            let start_url: url::Url = start_url_str
                .parse()
                .expect("valid custom protocol url");

            let main_win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_url))
                .title("D'Tunes")
                .inner_size(1280.0, 840.0)
                .min_inner_size(920.0, 640.0)
                .decorations(false)
                .background_color(Color(9, 9, 11, 255))
                .user_agent(MODERN_CHROME_UA)
                .initialization_script(TAURI_BRIDGE_JS)
                .on_navigation(move |target| {
                    let s = target.as_str();
                    if s.contains("accounts.google.com") || s.contains("provider=google") {
                        let _ = auth::open_external_google_auth(&nav_handle, Some(s.to_string()));
                        return false;
                    }
                    let is_internal = s.starts_with("dtunes-app://")
                        || s.starts_with("http://dtunes-app.localhost")
                        || s.starts_with("https://dtunes-app.localhost")
                        || s.starts_with("https://tunes.d-verse.in")
                        || s.starts_with("https://d-verse.in");
                    if !is_internal && (s.starts_with("http://") || s.starts_with("https://")) {
                        let _ = nav_handle.opener().open_url(s, None::<&str>);
                        return false;
                    }
                    true
                })
                .build()?;

            // Emit maximize state changes to keep the pill icon synced
            let resize_win = main_win.clone();
            main_win.on_window_event(move |event| {
                if matches!(event, WindowEvent::Resized(_)) {
                    if let Ok(is_max) = resize_win.is_maximized() {
                        let _ = resize_win.emit("window-maximized-change", is_max);
                    }
                }
            });

            // Process any dtunes:// deep link passed on initial cold launch
            for arg in std::env::args().skip(1) {
                if arg.contains("dtunes://") {
                    auth::handle_deep_link_url(app.handle(), &arg);
                    break;
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window_minimize,
            window_maximize,
            window_close,
            is_window_maximized,
            app_start_google_login,
            app_open_external_url,
            app_clear_storage_and_logout,
            media_state_update,
            download_track,
            offline_list,
            offline_delete,
            system_volume_set,
            system_volume_get,
            net_is_online,
            fetch_spotify_embed,
            get_bundle_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running D'Tunes Tauri application");
}

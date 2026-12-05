use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const DEFAULT_MANIFEST_URL: &str = "https://github.com/Dcode9/D-Tunes/releases/download/desktop-bundle-latest/manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BundleState {
    pub active_version: Option<String>,
    pub pending_version: Option<String>,
    pub last_checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteManifest {
    pub version: String,
    pub bundle_url: String,
    pub sha256: String,
    #[serde(default)]
    pub min_shell_version: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleInfo {
    pub shell_version: String,
    pub active_web_version: String,
    pub pending_web_version: Option<String>,
    pub source: String,
}

pub struct OtaManager {
    pub bundles_root: PathBuf,
    pub shell_version: String,
    pub active_dir: Option<PathBuf>,
    pub active_version: String,
    pub pending_version: Arc<RwLock<Option<String>>>,
}

impl OtaManager {
    /// Runs synchronously BEFORE the webview opens:
    /// 1. If a verified `pending_version` was downloaded in a previous session,
    ///    promotes it to `active_version`.
    /// 2. Deletes all other old version directories inside `web-bundles/`
    ///    so old versions are scrapped cleanly.
    /// 3. Falls back to the built-in bundled web assets if no newer OTA bundle is active.
    pub fn init_and_promote(app_data_dir: &Path, shell_version: &str) -> Self {
        let bundles_root = app_data_dir.join("web-bundles");
        let _ = fs::create_dir_all(&bundles_root);
        let state_path = bundles_root.join("state.json");

        let mut state: BundleState = fs::read_to_string(&state_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

        // Promote pending bundle if valid
        if let Some(pending) = state.pending_version.clone() {
            let pending_dir = version_dir(&bundles_root, &pending);
            if pending_dir.join("index.html").is_file() {
                state.active_version = Some(pending);
                state.pending_version = None;
                write_state(&state_path, &state);
            } else {
                // Incomplete or missing pending directory — discard it
                let _ = fs::remove_dir_all(&pending_dir);
                state.pending_version = None;
                write_state(&state_path, &state);
            }
        }

        // Verify active OTA version is valid and newer than (or equal to) the installed shell
        let mut active_dir: Option<PathBuf> = None;
        let mut active_version = shell_version.to_string();

        if let Some(ref active_ver) = state.active_version {
            let candidate_dir = version_dir(&bundles_root, active_ver);
            let is_newer_than_shell = is_version_newer(active_ver, shell_version);
            if is_newer_than_shell && candidate_dir.join("index.html").is_file() {
                active_dir = Some(candidate_dir);
                active_version = active_ver.clone();
            } else {
                // Installed app shell is already newer than or equal to the old OTA bundle; scrap it
                state.active_version = None;
                write_state(&state_path, &state);
            }
        }

        // Scrap all unused version folders (keeps disk usage minimal)
        cleanup_old_versions(&bundles_root, state.active_version.as_deref(), state.pending_version.as_deref());

        Self {
            bundles_root,
            shell_version: shell_version.to_string(),
            active_dir,
            active_version,
            pending_version: Arc::new(RwLock::new(state.pending_version)),
        }
    }

    pub fn info(&self) -> BundleInfo {
        let pending = self.pending_version.read().ok().and_then(|g| g.clone());
        BundleInfo {
            shell_version: self.shell_version.clone(),
            active_web_version: self.active_version.clone(),
            pending_web_version: pending,
            source: if self.active_dir.is_some() {
                "ota".to_string()
            } else {
                "bundled".to_string()
            },
        }
    }

    /// Resolves a requested web path (e.g. "/index.html" or "/src/js/main.js")
    /// from the active OTA directory if present.
    pub fn read_active_file(&self, request_path: &str) -> Option<Vec<u8>> {
        let base = self.active_dir.as_ref()?;
        let clean = sanitize_web_path(request_path)?;
        let candidate = base.join(&clean);
        if candidate.is_file() {
            return fs::read(&candidate).ok();
        }
        // Directory route fallback (e.g., /wrapped -> wrapped/index.html)
        let dir_index = base.join(&clean).join("index.html");
        if dir_index.is_file() {
            return fs::read(&dir_index).ok();
        }
        None
    }
}

/// Spawns a non-blocking background task that checks the hosted manifest,
/// downloads and verifies any newer web bundle, and stages it for the NEXT launch.
pub fn spawn_background_updater(
    app: AppHandle,
    bundles_root: PathBuf,
    shell_version: String,
    active_version: String,
    pending_slot: Arc<RwLock<Option<String>>>,
) {
    let manifest_url = std::env::var("DTUNES_BUNDLE_MANIFEST_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_MANIFEST_URL.to_string());

    tauri::async_runtime::spawn(async move {
        // Let the UI finish booting first so startup stays instant
        tokio::time::sleep(Duration::from_secs(4)).await;

        if let Err(err) = check_and_stage_update(
            &app,
            &bundles_root,
            &shell_version,
            &active_version,
            &pending_slot,
            &manifest_url,
        )
        .await
        {
            eprintln!("[OTA] Background update check skipped/failed: {err}");
        }
    });
}

async fn check_and_stage_update(
    app: &AppHandle,
    bundles_root: &Path,
    shell_version: &str,
    active_version: &str,
    pending_slot: &Arc<RwLock<Option<String>>>,
    manifest_url: &str,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent("DTunes-Desktop-Tauri/1.5.0")
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(manifest_url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("Manifest HTTP {}", resp.status()));
    }

    let manifest: RemoteManifest = resp.json().await.map_err(|e| e.to_string())?;

    // Check minimum shell version requirement
    if let Some(ref min_shell) = manifest.min_shell_version {
        if is_version_newer(min_shell, shell_version) {
            return Err(format!(
                "Remote bundle {} requires shell >= {} (installed: {})",
                manifest.version, min_shell, shell_version
            ));
        }
    }

    let current_highest = pending_slot
        .read()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(|| active_version.to_string());

    if !is_version_newer(&manifest.version, &current_highest) {
        return Ok(());
    }

    // Download new bundle zip in the background
    let zip_resp = client
        .get(&manifest.bundle_url)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !zip_resp.status().is_success() {
        return Err(format!("Bundle zip HTTP {}", zip_resp.status()));
    }

    let zip_bytes = zip_resp.bytes().await.map_err(|e| e.to_string())?;

    // Verify SHA-256 integrity before extracting
    let mut hasher = Sha256::new();
    hasher.update(&zip_bytes);
    let actual_sha = hex::encode(hasher.finalize());
    if !actual_sha.eq_ignore_ascii_case(manifest.sha256.trim()) {
        return Err(format!(
            "SHA-256 mismatch: expected {}, got {}",
            manifest.sha256, actual_sha
        ));
    }

    // Extract into a temporary staging folder, then atomically rename to v<version>
    let target_dir = version_dir(bundles_root, &manifest.version);
    let tmp_dir = bundles_root.join(format!("tmp-{}", sanitize_version_tag(&manifest.version)));
    let _ = fs::remove_dir_all(&tmp_dir);
    fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;

    extract_zip_safely(&zip_bytes, &tmp_dir)?;

    if !tmp_dir.join("index.html").is_file() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err("Extracted bundle is missing index.html".to_string());
    }

    let _ = fs::remove_dir_all(&target_dir);
    fs::rename(&tmp_dir, &target_dir).map_err(|e| e.to_string())?;

    // Persist pending_version for the next launch
    let state_path = bundles_root.join("state.json");
    let mut state: BundleState = fs::read_to_string(&state_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    state.pending_version = Some(manifest.version.clone());
    state.last_checked_at = manifest.published_at.clone();
    write_state(&state_path, &state);

    if let Ok(mut guard) = pending_slot.write() {
        *guard = Some(manifest.version.clone());
    }

    let _ = app.emit("ota-update-ready", &manifest.version);
    Ok(())
}

fn extract_zip_safely(zip_bytes: &[u8], dest_dir: &Path) -> Result<(), String> {
    let reader = io::Cursor::new(zip_bytes);
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| e.to_string())?;

    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel_path) = file.enclosed_name().map(|p| p.to_path_buf()) else {
            continue; // Skip unsafe paths (zip-slip protection)
        };
        let out_path = dest_dir.join(rel_path);
        if file.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out_file = fs::File::create(&out_path).map_err(|e| e.to_string())?;
            io::copy(&mut file, &mut out_file).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn cleanup_old_versions(
    bundles_root: &Path,
    keep_active: Option<&str>,
    keep_pending: Option<&str>,
) {
    let keep_active_name = keep_active.map(|v| format!("v{}", sanitize_version_tag(v)));
    let keep_pending_name = keep_pending.map(|v| format!("v{}", sanitize_version_tag(v)));

    let Ok(entries) = fs::read_dir(bundles_root) else {
        return;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let should_keep = keep_active_name.as_deref() == Some(name.as_str())
            || keep_pending_name.as_deref() == Some(name.as_str());
        if !should_keep {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn version_dir(bundles_root: &Path, version: &str) -> PathBuf {
    bundles_root.join(format!("v{}", sanitize_version_tag(version)))
}

fn sanitize_version_tag(version: &str) -> String {
    version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn sanitize_web_path(raw: &str) -> Option<String> {
    let trimmed = raw.split('?').next().unwrap_or(raw).trim_start_matches('/');
    let rel = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };
    let mut parts = Vec::new();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains('\\') {
            return None;
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        Some("index.html".to_string())
    } else {
        Some(parts.join("/"))
    }
}

fn is_version_newer(candidate: &str, current: &str) -> bool {
    match (parse_loose_semver(candidate), parse_loose_semver(current)) {
        (Some(a), Some(b)) => a > b,
        _ => candidate != current,
    }
}

fn parse_loose_semver(raw: &str) -> Option<Version> {
    let clean = raw.trim().trim_start_matches('v');
    Version::parse(clean).ok()
}

fn write_state(path: &Path, state: &BundleState) {
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = fs::write(path, json);
    }
}

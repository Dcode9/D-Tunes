use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use pbkdf2::pbkdf2_hmac;
use percent_encoding::percent_decode_str;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const OFFLINE_MAGIC: &[u8; 6] = b"DTUNE1";
const OFFLINE_MASTER_SALT: &[u8] = b"DTunes.Offline.MasterSecret.v1.4";
const MODERN_CHROME_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

static OFFLINE_KEY_CACHE: OnceLock<[u8; 32]> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineTrackEntry {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub album: String,
    pub img: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub art_file: Option<String>,
    pub duration: f64,
    pub file: String,
    pub size: usize,
    pub downloaded_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTrackRequest {
    pub id: Option<String>,
    pub track_id: Option<String>,
    pub name: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub img: Option<serde_json::Value>,
    pub image: Option<serde_json::Value>,
    pub duration: Option<f64>,
    pub url: Option<String>,
    pub stream_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DownloadTrackResponse {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SimpleResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn offline_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("offline_media")
}

pub fn offline_index_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("offline_index.json")
}

#[cfg(windows)]
fn read_windows_machine_guid() -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
        REG_VALUE_TYPE,
    };

    unsafe {
        let subkey: Vec<u16> = "SOFTWARE\\Microsoft\\Cryptography\0"
            .encode_utf16()
            .collect();
        let value_name: Vec<u16> = "MachineGuid\0".encode_utf16().collect();
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return None;
        }
        let mut buf = [0u16; 256];
        let mut buf_bytes = (buf.len() * 2) as u32;
        let mut reg_type = REG_VALUE_TYPE::default();
        let status = RegQueryValueExW(
            hkey,
            PCWSTR(value_name.as_ptr()),
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr() as *mut u8),
            Some(&mut buf_bytes),
        );
        let _ = RegCloseKey(hkey);
        if status.is_err() {
            return None;
        }
        let len_u16 = (buf_bytes as usize) / 2;
        let s = String::from_utf16_lossy(&buf[..len_u16])
            .trim_end_matches('\0')
            .trim()
            .to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

#[cfg(not(windows))]
fn read_windows_machine_guid() -> Option<String> {
    None
}

fn get_offline_key() -> &'static [u8; 32] {
    OFFLINE_KEY_CACHE.get_or_init(|| {
        let guid = read_windows_machine_guid().unwrap_or_default();
        let username = std::env::var("USERNAME")
            .or_else(|_| std::env::var("USER"))
            .unwrap_or_else(|_| "dtunes_user".to_string());
        let hostname = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "dtunes_host".to_string());
        let identity = format!(
            "{}:{}",
            if guid.is_empty() { &hostname } else { &guid },
            username
        );
        let mut key = [0u8; 32];
        pbkdf2_hmac::<Sha256>(identity.as_bytes(), OFFLINE_MASTER_SALT, 100_000, &mut key);
        key
    })
}

fn encrypt_buffer(plain: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(get_offline_key()).map_err(|e| e.to_string())?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let nonce = Nonce::from_slice(&iv);
    // aes_gcm appends the 16-byte tag at the end; Electron format stores:
    // [DTUNE1 (6)] [IV (12)] [TAG (16)] [CIPHERTEXT (N)]
    let mut ct_and_tag = cipher
        .encrypt(nonce, plain)
        .map_err(|_| "AES-GCM encryption failed".to_string())?;
    if ct_and_tag.len() < 16 {
        return Err("Ciphertext shorter than auth tag".to_string());
    }
    let tag_start = ct_and_tag.len() - 16;
    let tag = ct_and_tag.split_off(tag_start);

    let mut out = Vec::with_capacity(6 + 12 + 16 + ct_and_tag.len());
    out.extend_from_slice(OFFLINE_MAGIC);
    out.extend_from_slice(&iv);
    out.extend_from_slice(&tag);
    out.extend_from_slice(&ct_and_tag);
    Ok(out)
}

fn decrypt_buffer(payload: &[u8]) -> Result<Vec<u8>, String> {
    if payload.len() < 34 || &payload[0..6] != OFFLINE_MAGIC {
        return Err("Not a D-Tunes offline file".to_string());
    }
    let iv = &payload[6..18];
    let tag = &payload[18..34];
    let ct = &payload[34..];

    let mut combined = Vec::with_capacity(ct.len() + 16);
    combined.extend_from_slice(ct);
    combined.extend_from_slice(tag);

    let cipher = Aes256Gcm::new_from_slice(get_offline_key()).map_err(|e| e.to_string())?;
    cipher
        .decrypt(Nonce::from_slice(iv), combined.as_ref())
        .map_err(|_| "AES-GCM decryption failed".to_string())
}

pub fn read_offline_index(app_data_dir: &Path) -> HashMap<String, OfflineTrackEntry> {
    let path = offline_index_path(app_data_dir);
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_offline_index(
    app_data_dir: &Path,
    index: &HashMap<String, OfflineTrackEntry>,
) -> Result<(), String> {
    let path = offline_index_path(app_data_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(index).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

fn safe_id_filename(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn extract_artwork_url(req: &DownloadTrackRequest) -> Option<String> {
    for val in [req.img.as_ref(), req.image.as_ref()].into_iter().flatten() {
        if let Some(s) = val.as_str() {
            if s.starts_with("http://") || s.starts_with("https://") {
                return Some(s.to_string());
            }
        }
        if let Some(arr) = val.as_array() {
            if let Some(last) = arr.last() {
                if let Some(s) = last.as_str() {
                    if s.starts_with("http://") || s.starts_with("https://") {
                        return Some(s.to_string());
                    }
                }
                if let Some(u) = last
                    .get("url")
                    .or_else(|| last.get("link"))
                    .and_then(|v| v.as_str())
                {
                    if u.starts_with("http://") || u.starts_with("https://") {
                        return Some(u.to_string());
                    }
                }
            }
        }
    }
    None
}

pub async fn download_track(
    app_data_dir: &Path,
    req: DownloadTrackRequest,
) -> DownloadTrackResponse {
    let track_id = req
        .id
        .as_deref()
        .or(req.track_id.as_deref())
        .unwrap_or("")
        .trim()
        .to_string();
    let stream_url = req
        .url
        .as_deref()
        .or(req.stream_url.as_deref())
        .unwrap_or("")
        .trim()
        .to_string();

    if track_id.is_empty() {
        return DownloadTrackResponse {
            success: false,
            id: None,
            name: None,
            size: None,
            error: Some("Missing track id".to_string()),
        };
    }
    if stream_url.is_empty() {
        return DownloadTrackResponse {
            success: false,
            id: None,
            name: None,
            size: None,
            error: Some("Missing stream URL".to_string()),
        };
    }

    let client = match reqwest::Client::builder()
        .user_agent(MODERN_CHROME_UA)
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return DownloadTrackResponse {
                success: false,
                id: None,
                name: None,
                size: None,
                error: Some(e.to_string()),
            }
        }
    };

    let resp = match client
        .get(&stream_url)
        .header("Accept", "*/*")
        .header("Referer", "https://www.jiosaavn.com/")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return DownloadTrackResponse {
                success: false,
                id: None,
                name: None,
                size: None,
                error: Some(e.to_string()),
            }
        }
    };

    if !resp.status().is_success() {
        return DownloadTrackResponse {
            success: false,
            id: None,
            name: None,
            size: None,
            error: Some(format!("HTTP {}", resp.status())),
        };
    }

    let plain = match resp.bytes().await {
        Ok(b) if !b.is_empty() => b,
        Ok(_) => {
            return DownloadTrackResponse {
                success: false,
                id: None,
                name: None,
                size: None,
                error: Some("Empty audio data".to_string()),
            }
        }
        Err(e) => {
            return DownloadTrackResponse {
                success: false,
                id: None,
                name: None,
                size: None,
                error: Some(e.to_string()),
            }
        }
    };

    let dir = offline_dir(app_data_dir);
    if let Err(e) = fs::create_dir_all(&dir) {
        return DownloadTrackResponse {
            success: false,
            id: None,
            name: None,
            size: None,
            error: Some(e.to_string()),
        };
    }

    let encrypted = match encrypt_buffer(&plain) {
        Ok(enc) => enc,
        Err(e) => {
            return DownloadTrackResponse {
                success: false,
                id: None,
                name: None,
                size: None,
                error: Some(e),
            }
        }
    };

    let safe_base = safe_id_filename(&track_id);
    let audio_file = format!("{safe_base}.dtune");
    if let Err(e) = fs::write(dir.join(&audio_file), encrypted) {
        return DownloadTrackResponse {
            success: false,
            id: None,
            name: None,
            size: None,
            error: Some(e.to_string()),
        };
    }

    // Best-effort offline artwork caching
    let mut art_file: Option<String> = None;
    if let Some(art_url) = extract_artwork_url(&req) {
        if let Ok(art_resp) = client.get(&art_url).header("Accept", "image/*").send().await {
            if art_resp.status().is_success() {
                if let Ok(art_bytes) = art_resp.bytes().await {
                    if !art_bytes.is_empty() {
                        let af = format!("{safe_base}.art");
                        if fs::write(dir.join(&af), &art_bytes).is_ok() {
                            art_file = Some(af);
                        }
                    }
                }
            }
        }
    }

    let name = req
        .name
        .or(req.title)
        .unwrap_or_else(|| "Unknown Track".to_string());
    let img = if art_file.is_some() {
        format!("http://dtunes-media.localhost/art/{track_id}")
    } else {
        extract_artwork_url(&req).unwrap_or_default()
    };

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let entry = OfflineTrackEntry {
        id: track_id.clone(),
        name: name.clone(),
        artist: req.artist.unwrap_or_default(),
        album: req.album.unwrap_or_default(),
        img,
        art_file,
        duration: req.duration.unwrap_or(0.0),
        file: audio_file,
        size: plain.len(),
        downloaded_at: now_ms,
    };

    let mut index = read_offline_index(app_data_dir);
    index.insert(track_id.clone(), entry);
    if let Err(e) = write_offline_index(app_data_dir, &index) {
        return DownloadTrackResponse {
            success: false,
            id: None,
            name: None,
            size: None,
            error: Some(e),
        };
    }

    DownloadTrackResponse {
        success: true,
        id: Some(track_id),
        name: Some(name),
        size: Some(plain.len()),
        error: None,
    }
}

pub fn delete_offline_track(app_data_dir: &Path, id: &str) -> SimpleResult {
    let mut index = read_offline_index(app_data_dir);
    if let Some(entry) = index.remove(id) {
        let dir = offline_dir(app_data_dir);
        let _ = fs::remove_file(dir.join(&entry.file));
        if let Some(af) = entry.art_file {
            let _ = fs::remove_file(dir.join(af));
        }
        if let Err(e) = write_offline_index(app_data_dir, &index) {
            return SimpleResult {
                success: false,
                error: Some(e),
            };
        }
    }
    SimpleResult {
        success: true,
        error: None,
    }
}

fn detect_audio_mime(buf: &[u8]) -> &'static str {
    if buf.len() >= 12 && &buf[4..8] == b"ftyp" {
        return "audio/mp4";
    }
    if buf.len() >= 3 && (&buf[0..3] == b"ID3" || (buf[0] == 0xFF && (buf[1] & 0xE0) == 0xE0)) {
        return "audio/mpeg";
    }
    if buf.len() >= 4 && &buf[0..4] == b"OggS" {
        return "audio/ogg";
    }
    if buf.len() >= 4 && &buf[0..4] == b"fLaC" {
        return "audio/flac";
    }
    "audio/mp4"
}

fn detect_image_mime(buf: &[u8]) -> &'static str {
    if buf.len() >= 3 && buf[0] == 0xFF && buf[1] == 0xD8 && buf[2] == 0xFF {
        return "image/jpeg";
    }
    if buf.len() >= 4 && buf[0] == 0x89 && &buf[1..4] == b"PNG" {
        return "image/png";
    }
    if buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        return "image/webp";
    }
    "image/jpeg"
}

/// Handles `dtunes-media://` (`http://dtunes-media.localhost/track/<id>` or `/art/<id>`)
/// with full HTTP Range (206 Partial Content) support for audio seeking.
pub fn handle_media_protocol(
    app_data_dir: &Path,
    request: &http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let uri = request.uri();
    let path = uri.path();

    // Artwork route: /art/<trackId>
    if let Some(raw_id) = path.strip_prefix("/art/") {
        let track_id = percent_decode_str(raw_id.trim_start_matches('/'))
            .decode_utf8_lossy()
            .to_string();
        let index = read_offline_index(app_data_dir);
        if let Some(entry) = index.get(&track_id) {
            if let Some(ref art_file) = entry.art_file {
                let art_path = offline_dir(app_data_dir).join(art_file);
                if let Ok(bytes) = fs::read(art_path) {
                    let mime = detect_image_mime(&bytes);
                    return http::Response::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Cache-Control", "public, max-age=31536000")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes)
                        .unwrap();
                }
            }
        }
        return http::Response::builder()
            .status(404)
            .header("Access-Control-Allow-Origin", "*")
            .body(b"Not found".to_vec())
            .unwrap();
    }

    // Track route: /track/<trackId>
    let raw_id = path.strip_prefix("/track/").unwrap_or(path.trim_start_matches('/'));
    let track_id = percent_decode_str(raw_id.trim_start_matches('/'))
        .decode_utf8_lossy()
        .to_string();

    let index = read_offline_index(app_data_dir);
    let Some(entry) = index.get(&track_id) else {
        return http::Response::builder()
            .status(404)
            .header("Access-Control-Allow-Origin", "*")
            .body(b"Not found".to_vec())
            .unwrap();
    };

    let file_path = offline_dir(app_data_dir).join(&entry.file);
    let Ok(encrypted) = fs::read(&file_path) else {
        return http::Response::builder()
            .status(404)
            .header("Access-Control-Allow-Origin", "*")
            .body(b"Missing media".to_vec())
            .unwrap();
    };

    let Ok(audio) = decrypt_buffer(&encrypted) else {
        return http::Response::builder()
            .status(500)
            .header("Access-Control-Allow-Origin", "*")
            .body(b"Decryption error".to_vec())
            .unwrap();
    };

    let total = audio.len();
    let mime = detect_audio_mime(&audio);

    if let Some(range_val) = request.headers().get("range").and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            let mut parts = spec.split('-');
            let start = parts
                .next()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let mut end = parts
                .next()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .unwrap_or(total.saturating_sub(1));
            if end >= total {
                end = total.saturating_sub(1);
            }
            let (start, end) = if start > end {
                (0, total.saturating_sub(1))
            } else {
                (start, end)
            };
            let slice = audio[start..=end].to_vec();
            return http::Response::builder()
                .status(206)
                .header("Content-Type", mime)
                .header("Accept-Ranges", "bytes")
                .header("Cache-Control", "no-store")
                .header("Access-Control-Allow-Origin", "*")
                .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                .header("Content-Length", slice.len().to_string())
                .body(slice)
                .unwrap();
        }
    }

    http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Length", total.to_string())
        .body(audio)
        .unwrap()
}

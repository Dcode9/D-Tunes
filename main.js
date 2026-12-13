const { app, BrowserWindow, ipcMain, shell, globalShortcut, Menu, session, protocol, safeStorage, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const winVolume = require('./winVolume');
const { createAuthLoopbackServer, DEFAULT_AUTH_PORT } = require('./lib/authLoopback');
const { AsyncMutex } = require('./lib/offlineIndex');

const TARGET_URL = 'https://tunes.d-verse.in';
const MODERN_CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const AUTH_PORT = DEFAULT_AUTH_PORT;

let mainWindow = null;
let isQuitting = false;
let authServer = null;
let authLoopback = null;
let pendingAuthUrl = null;
let lastHandledCode = null;
let lastHandledToken = null;

// Modern Chrome User-Agent
app.userAgentFallback = MODERN_CHROME_UA;

// App name and Windows Application User Model ID for system integration & Action Center
app.setName("D'Tunes");
app.setAppUserModelId('DhairyaShah.DTunes');

// Internal scheme used to stream decrypted offline downloads. It is only known
// to this app: no OS handler exists, so files cannot be played elsewhere.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dtunes-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
      corsEnabled: true
    }
  }
]);

// Register custom protocol for deep-linking
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('dtunes', process.execPath, [path.resolve(process.argv[1])]);
  }
} else {
  if (!app.isDefaultProtocolClient('dtunes')) {
    app.setAsDefaultProtocolClient('dtunes');
  }
}

// Check if launched via deep-link argument
const initialDeepLink = process.argv && process.argv.find(arg => arg && arg.includes('dtunes://'));
if (initialDeepLink) {
  pendingAuthUrl = initialDeepLink.replace(/["']/g, '');
}

// Hardware media keys & autoplay
app.commandLine.appendSwitch('enable-features', 'MediaSessionService,HardwareMediaKeyHandling');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Single-Instance Lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    bringWindowToFront();
    // Check for deep link auth URL in commandLine
    const deepLink = commandLine && commandLine.find(arg => arg && arg.includes('dtunes://'));
    if (deepLink) {
      handleDeepLinkAuth(deepLink.replace(/["']/g, ''));
    }
  });
}

// macOS / system protocol handler
app.on('open-url', (event, urlStr) => {
  event.preventDefault();
  bringWindowToFront();
  if (urlStr && urlStr.includes('dtunes://')) {
    if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
      handleDeepLinkAuth(urlStr.replace(/["']/g, ''));
    } else {
      pendingAuthUrl = urlStr.replace(/["']/g, '');
    }
  }
});

function bringWindowToFront() {
  if (!mainWindow) return;
  try {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.setAlwaysOnTop(true);
    mainWindow.show();
    mainWindow.focus();
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setAlwaysOnTop(false);
      }
    }, 600);
  } catch (e) {
    console.warn('[Window] bringWindowToFront error:', e);
  }
}

function handleDeepLinkAuth(deepLinkUrl) {
  try {
    console.log('[DeepLink] Processing deep link URL:', deepLinkUrl);
    const raw = deepLinkUrl.replace('dtunes://', '');
    const [pathPart, queryOrHash] = raw.split(/[?#]/);
    const fallbackParams = new URLSearchParams(queryOrHash || pathPart);

    const questionIndex = raw.indexOf('?');
    const hashIndex = raw.indexOf('#');
    let queryParams = new URLSearchParams();
    let hashParams = new URLSearchParams();

    if (questionIndex !== -1) {
      const qStr = hashIndex !== -1 && hashIndex > questionIndex
        ? raw.substring(questionIndex + 1, hashIndex)
        : raw.substring(questionIndex + 1);
      queryParams = new URLSearchParams(qStr);
    }
    if (hashIndex !== -1) {
      const hStr = questionIndex !== -1 && questionIndex > hashIndex
        ? raw.substring(hashIndex + 1, questionIndex)
        : raw.substring(hashIndex + 1);
      hashParams = new URLSearchParams(hStr);
    }

    const accessToken = hashParams.get('access_token') || queryParams.get('access_token') || fallbackParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token') || queryParams.get('refresh_token') || fallbackParams.get('refresh_token');
    const code = queryParams.get('code') || hashParams.get('code') || fallbackParams.get('code');

    if (accessToken && refreshToken) {
      applySessionToWindow({ access_token: accessToken, refresh_token: refreshToken });
    } else if (code) {
      applyCodeToWindow(code);
    } else {
      bringWindowToFront();
    }
  } catch (err) {
    console.warn('[DeepLink] Failed to parse deep link:', err);
  }
}

function applyCodeToWindow(code) {
  if (!mainWindow || !mainWindow.webContents || !code) return;
  if (lastHandledCode === code) {
    console.log('[Auth] Code already handled, focusing window...');
    bringWindowToFront();
    return;
  }
  lastHandledCode = code;
  console.log('[Auth] Applying auth code to mainWindow...');
  const script = `
    (async () => {
      try {
        let attempts = 0;
        while ((!window.dverse || !window.dverse.supabase) && attempts < 50) {
          await new Promise(r => setTimeout(r, 100));
          attempts++;
        }
        if (!window.dverse || !window.dverse.supabase) {
          console.warn('[Auth] Supabase client not ready in mainWindow after waiting');
          return;
        }

        console.log('[Auth] Exchanging code for session in renderer...');
        let { data: resData, error: resError } = await window.dverse.supabase.auth.exchangeCodeForSession(${JSON.stringify(code)});
        if (resError) {
          console.error('[Auth] Code exchange error:', resError);
          const { data: curSession } = await window.dverse.supabase.auth.getSession();
          if (curSession?.session) {
            resData = curSession;
          } else {
            return;
          }
        }

        if (resData?.session) {
          console.log('[Auth] Code exchange succeeded, syncing library and profile...');
          const session = resData.session;
          try {
            localStorage.setItem('dverse_session_cache', JSON.stringify({
              access_token: session.access_token,
              refresh_token: session.refresh_token
            }));
            const user = session.user;
            if (user) {
              const meta = user.user_metadata || user.raw_user_meta_data || {};
              const avatar = meta.avatar_url || meta.picture || (user.identities && user.identities[0]?.identity_data?.avatar_url);
              if (avatar) {
                localStorage.setItem('avatarUrl', avatar);
                if (window.state) window.state.avatarUrl = avatar;
              }
              const name = meta.full_name || meta.name || user.email?.split('@')[0];
              if (name && window.state) window.state.userName = name;
            }
          } catch (e) { }

          let clAttempts = 0;
          while (!window.cloudLibrary && clAttempts < 30) {
            await new Promise(r => setTimeout(r, 100));
            clAttempts++;
          }

          if (window.cloudLibrary) {
            window.cloudLibrary.session = session;
            window.cloudLibrary.updateUI();
            await window.cloudLibrary.load();
          }

          if (window.ui && typeof window.ui.updateProfileUI === 'function') {
            window.ui.updateProfileUI();
          }

          if (window.ui && typeof window.ui.showToast === 'function') {
            window.ui.showToast('Signed in successfully! Cloud library synced.', 'success');
          }
        }
      } catch (e) {
        console.error('[Auth] Code exchange exception:', e);
      }
    })();
  `;
  mainWindow.webContents.executeJavaScript(script);
  bringWindowToFront();
}

function applySessionToWindow(sessionData) {
  if (!mainWindow || !mainWindow.webContents || !sessionData?.access_token) return;
  if (lastHandledToken === sessionData.access_token) {
    console.log('[Auth] Session token already handled, focusing window...');
    bringWindowToFront();
    return;
  }
  lastHandledToken = sessionData.access_token;
  console.log('[Auth] Applying session to mainWindow...');
  const script = `
    (async () => {
      try {
        try {
          localStorage.setItem('dverse_session_cache', JSON.stringify({
            access_token: ${JSON.stringify(sessionData.access_token)},
            refresh_token: ${JSON.stringify(sessionData.refresh_token || '')}
          }));
        } catch (e) { }

        let attempts = 0;
        while ((!window.dverse || !window.dverse.supabase) && attempts < 50) {
          await new Promise(r => setTimeout(r, 100));
          attempts++;
        }

        if (window.dverse && window.dverse.supabase) {
          const { data: resData, error: resError } = await window.dverse.supabase.auth.setSession({
            access_token: ${JSON.stringify(sessionData.access_token)},
            refresh_token: ${JSON.stringify(sessionData.refresh_token || '')}
          });
          if (resError) {
            console.error('[Auth] Set session error:', resError);
          } else {
            console.log('[Auth] Set session succeeded! Syncing library and profile...');
            const session = resData?.session;
            if (session?.user) {
              try {
                const meta = session.user.user_metadata || session.user.raw_user_meta_data || {};
                const avatar = meta.avatar_url || meta.picture || (session.user.identities && session.user.identities[0]?.identity_data?.avatar_url);
                if (avatar) {
                  localStorage.setItem('avatarUrl', avatar);
                  if (window.state) window.state.avatarUrl = avatar;
                }
                const name = meta.full_name || meta.name || session.user.email?.split('@')[0];
                if (name && window.state) window.state.userName = name;
              } catch (e) { }
            }

            let clAttempts = 0;
            while (!window.cloudLibrary && clAttempts < 30) {
              await new Promise(r => setTimeout(r, 100));
              clAttempts++;
            }

            if (window.cloudLibrary) {
              window.cloudLibrary.session = session;
              window.cloudLibrary.updateUI();
              await window.cloudLibrary.load();
            }

            if (window.ui && typeof window.ui.updateProfileUI === 'function') {
              window.ui.updateProfileUI();
            }

            if (window.ui && typeof window.ui.showToast === 'function') {
              window.ui.showToast('Signed in successfully! Cloud library synced.', 'success');
            }
            return;
          }
        }

        const handoff = ${JSON.stringify(sessionData)};
        const encoded = btoa(JSON.stringify(handoff)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
        window.location.href = window.location.origin + window.location.pathname + '#dverse_session=' + encoded;
        window.location.reload();
      } catch (e) {
        console.error('[Auth] Session injection failed:', e);
      }
    })();
  `;
  mainWindow.webContents.executeJavaScript(script);
  bringWindowToFront();
}

function startAuthLoopbackServer() {
  if (!authLoopback) {
    authLoopback = createAuthLoopbackServer({
      preferredPort: AUTH_PORT,
      onSession: applySessionToWindow,
      onCode: applyCodeToWindow
    });
  }

  return authLoopback.start()
    .then((info) => {
      authServer = info.server;
      return info;
    })
    .catch((err) => {
      console.warn('[Auth Server] Failed to start loopback server:', err ? err.message : err);
      authServer = null;
      authLoopback = null;
      return null;
    });
}

async function handleExternalGoogleAuth(customUrl) {
  const info = await startAuthLoopbackServer();
  const loopbackCallback = (info && info.callbackUrl) || `http://127.0.0.1:${AUTH_PORT}/callback`;
  let oauthUrl = customUrl;
  if (oauthUrl) {
    try {
      const u = new URL(oauthUrl);
      if (u.searchParams.has('redirect_to')) {
        u.searchParams.set('redirect_to', loopbackCallback);
      }
      if (u.searchParams.has('redirect_url')) {
        u.searchParams.set('redirect_url', loopbackCallback);
      }
      oauthUrl = u.toString();
    } catch (e) {
      console.warn('[Auth] Error adjusting redirect in customUrl:', e);
    }
  } else {
    oauthUrl = `https://gmwieijbrrztukqpfwkg.supabase.co/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(loopbackCallback)}`;
  }
  console.log('[Auth] Opening native system browser for secure Google OAuth:', oauthUrl);
  shell.openExternal(oauthUrl);
}

// ============================================================
// OFFLINE LIBRARY (AES-256-GCM, key protected by Windows DPAPI)
// ============================================================
const OFFLINE_DIR = path.join(app.getPath('userData'), 'offline_media');
const OFFLINE_INDEX = path.join(app.getPath('userData'), 'offline_index.json');
const OFFLINE_KEY_FILE = path.join(app.getPath('userData'), 'offline.key');
const OFFLINE_MAGIC = Buffer.from('DTUNE1');
const OFFLINE_MASTER_SALT = Buffer.from('DTunes.Offline.MasterSecret.v1.4', 'utf8');
const OFFLINE_TRACK_CACHE_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB
const OFFLINE_TRACK_CACHE_MAX_ITEMS = 3;

function offlineFileName(id) {
  return `${String(id).replace(/[^a-zA-Z0-9_-]/g, '_')}.dtune`;
}

function extractArtworkUrl(data) {
  if (!data) return '';
  const candidate = data.img || data.image;
  if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate;
  if (Array.isArray(candidate) && candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    const u = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
    if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u;
  }
  if (Array.isArray(data.image) && data.image.length > 0) {
    const last = data.image[data.image.length - 1];
    const u = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
    if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u;
  }
  return '';
}

function detectAudioMime(buf) {
  if (!buf || buf.length < 8) return 'audio/mp4';
  if (buf.length >= 12 && buf.subarray(4, 8).toString('binary') === 'ftyp') {
    return 'audio/mp4';
  }
  if (buf.subarray(0, 3).toString('binary') === 'ID3' || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0)) {
    return 'audio/mpeg';
  }
  if (buf.subarray(0, 4).toString('binary') === 'OggS') {
    return 'audio/ogg';
  }
  if (buf.subarray(0, 4).toString('binary') === 'fLaC') {
    return 'audio/flac';
  }
  return 'audio/mp4';
}

function detectImageMime(buf) {
  if (!buf || buf.length < 4) return 'image/jpeg';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('binary') === 'PNG') return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('binary') === 'RIFF' && buf.subarray(8, 12).toString('binary') === 'WEBP') return 'image/webp';
  return 'image/jpeg';
}

function createOfflineManager(options = {}) {
  const offlineDir = options.offlineDir || OFFLINE_DIR;
  const offlineIndexPath = options.offlineIndexPath || OFFLINE_INDEX;
  const offlineKeyFile = options.offlineKeyFile || OFFLINE_KEY_FILE;
  const maxCacheBytes = Number.isFinite(options.maxCacheBytes) ? options.maxCacheBytes : OFFLINE_TRACK_CACHE_MAX_BYTES;
  const maxCacheItems = Number.isFinite(options.maxCacheItems) ? options.maxCacheItems : OFFLINE_TRACK_CACHE_MAX_ITEMS;
  const fsMod = options.fs || fs;
  const safeStorageMod = options.safeStorage || safeStorage;
  const netMod = options.net || net;
  const platform = options.platform || process.platform;
  const execFileFn = options.execFile || require('child_process').execFile;
  const fallbackCandidates = options.fallbackCandidates || [
    path.join(__dirname, 'assets', 'icon.png'),
    path.join(__dirname, 'assets', 'DTunes_logo.png'),
    path.join(__dirname, 'DTunes.svg')
  ];

  let offlineKeyCache = null;
  let offlineKeyPromise = null;

  let offlineIndexCache = null;
  let offlineIndexLoadPromise = null;
  const offlineIndexMutex = new AsyncMutex();

  let fallbackArtCache = undefined;
  let fallbackArtLoadPromise = null;

  // Bounded LRU cache for decrypted tracks: id -> { buffer, mime, mtimeMs }
  const decryptedTrackCache = new Map();
  let decryptedTrackCacheBytes = 0;
  const inFlightTrackDecrypts = new Map();
  const trackCacheGenerations = new Map();

  function getTrackGeneration(id) {
    return trackCacheGenerations.get(id) || 0;
  }

  function bumpTrackGeneration(id) {
    trackCacheGenerations.set(id, getTrackGeneration(id) + 1);
  }

  function evictCachedTrack(id) {
    bumpTrackGeneration(id);
    const existing = decryptedTrackCache.get(id);
    if (existing) {
      decryptedTrackCache.delete(id);
      decryptedTrackCacheBytes = Math.max(0, decryptedTrackCacheBytes - existing.buffer.length);
      existing.buffer.fill(0);
    }
  }

  function clearDecryptedTrackCache() {
    for (const [id, existing] of decryptedTrackCache.entries()) {
      bumpTrackGeneration(id);
      existing.buffer.fill(0);
    }
    decryptedTrackCache.clear();
    decryptedTrackCacheBytes = 0;
  }

  function setCachedTrack(id, record) {
    const size = record.buffer.length;
    if (size > maxCacheBytes || maxCacheItems <= 0) {
      return false;
    }

    const existing = decryptedTrackCache.get(id);
    if (existing) {
      decryptedTrackCache.delete(id);
      decryptedTrackCacheBytes = Math.max(0, decryptedTrackCacheBytes - existing.buffer.length);
      existing.buffer.fill(0);
    }

    while (
      decryptedTrackCache.size > 0 &&
      (decryptedTrackCache.size >= maxCacheItems || decryptedTrackCacheBytes + size > maxCacheBytes)
    ) {
      const oldestKey = decryptedTrackCache.keys().next().value;
      const oldest = decryptedTrackCache.get(oldestKey);
      decryptedTrackCache.delete(oldestKey);
      if (oldest) {
        decryptedTrackCacheBytes = Math.max(0, decryptedTrackCacheBytes - oldest.buffer.length);
        oldest.buffer.fill(0);
      }
    }

    decryptedTrackCache.set(id, record);
    decryptedTrackCacheBytes += size;
    return true;
  }

  async function getMachineIdentity() {
    let machineGuid = '';
    if (platform === 'win32') {
      try {
        const out = await new Promise((resolve, reject) => {
          execFileFn(
            'reg',
            ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
            { encoding: 'utf8', windowsHide: true },
            (err, stdout) => (err ? reject(err) : resolve(stdout))
          );
        });
        const m = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out);
        if (m && m[1]) machineGuid = m[1].trim();
      } catch (_) {}
    }
    const username = process.env.USERNAME || process.env.USER || 'dtunes_user';
    const hostname = process.env.COMPUTERNAME || 'dtunes_host';
    return `${machineGuid || hostname}:${username}`;
  }

  function getOfflineKey() {
    if (offlineKeyCache && offlineKeyCache.length === 32) {
      return Promise.resolve(offlineKeyCache);
    }
    if (offlineKeyPromise) return offlineKeyPromise;

    offlineKeyPromise = (async () => {
      // 1. Try reading stored key with safeStorage if available
      try {
        const stored = await fsMod.promises.readFile(offlineKeyFile);
        if (safeStorageMod && safeStorageMod.isEncryptionAvailable()) {
          try {
            const hex = safeStorageMod.decryptString(stored);
            const buf = Buffer.from(hex, 'hex');
            if (buf.length === 32) {
              offlineKeyCache = buf;
              return offlineKeyCache;
            }
          } catch (_) {
            // safeStorage failed (e.g. Local State reset); fall through to persistent machine key
          }
        }
      } catch (_) {}

      // 2. Derive stable, machine-specific 256-bit AES key (bound to this PC and user account)
      const identity = await getMachineIdentity();
      const derivedKey = await new Promise((resolve, reject) => {
        crypto.pbkdf2(identity, OFFLINE_MASTER_SALT, 100000, 32, 'sha256', (err, key) => {
          if (err) reject(err);
          else resolve(key);
        });
      });

      // Attempt to persist for safeStorage if possible, but key is always recoverable from machine identity
      try {
        if (safeStorageMod && safeStorageMod.isEncryptionAvailable()) {
          const payload = safeStorageMod.encryptString(derivedKey.toString('hex'));
          await fsMod.promises.mkdir(path.dirname(offlineKeyFile), { recursive: true });
          await fsMod.promises.writeFile(offlineKeyFile, payload, { mode: 0o600 });
        }
      } catch (_) {}

      offlineKeyCache = derivedKey;
      return derivedKey;
    })().finally(() => {
      offlineKeyPromise = null;
    });

    return offlineKeyPromise;
  }

  async function encryptBuffer(plain) {
    const iv = crypto.randomBytes(12);
    const key = await getOfflineKey();
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([OFFLINE_MAGIC, iv, cipher.getAuthTag(), enc]);
  }

  async function decryptBuffer(payload) {
    if (payload.length < 33 || !payload.subarray(0, 6).equals(OFFLINE_MAGIC)) {
      throw new Error('Not a D-Tunes offline file');
    }
    const iv = payload.subarray(6, 18);
    const tag = payload.subarray(18, 34);
    const key = await getOfflineKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(payload.subarray(34)), decipher.final()]);
  }

  function readOfflineIndex() {
    if (offlineIndexCache !== null) {
      return Promise.resolve(offlineIndexCache);
    }
    if (offlineIndexLoadPromise) return offlineIndexLoadPromise;

    offlineIndexLoadPromise = (async () => {
      const parseIndexAsync = async (targetPath) => {
        const raw = await fsMod.promises.readFile(targetPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Offline index must be a JSON object');
        }
        return parsed;
      };

      try {
        offlineIndexCache = await parseIndexAsync(offlineIndexPath);
      } catch (_) {
        try {
          offlineIndexCache = await parseIndexAsync(`${offlineIndexPath}.bak`);
        } catch (__) {
          offlineIndexCache = {};
        }
      } finally {
        offlineIndexLoadPromise = null;
      }
      return offlineIndexCache;
    })();

    return offlineIndexLoadPromise;
  }

  async function persistOfflineIndex(index) {
    await fsMod.promises.mkdir(path.dirname(offlineIndexPath), { recursive: true });
    const payload = JSON.stringify(index, null, 2);
    const tmpPath = `${offlineIndexPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const backupPath = `${offlineIndexPath}.bak`;
    let fh = null;
    try {
      if (typeof fsMod.promises.open === 'function') {
        fh = await fsMod.promises.open(tmpPath, 'w');
        await fh.writeFile(payload, 'utf8');
        if (typeof fh.sync === 'function') await fh.sync();
        await fh.close();
        fh = null;
      } else {
        await fsMod.promises.writeFile(tmpPath, payload, 'utf8');
      }

      try {
        const existingRaw = await fsMod.promises.readFile(offlineIndexPath, 'utf8');
        const existingParsed = JSON.parse(existingRaw);
        if (existingParsed && typeof existingParsed === 'object' && !Array.isArray(existingParsed)) {
          await fsMod.promises.copyFile(offlineIndexPath, backupPath);
        }
      } catch (_) {
        // No existing valid primary index to back up yet
      }

      await fsMod.promises.rename(tmpPath, offlineIndexPath);
    } catch (err) {
      if (fh) {
        try { await fh.close(); } catch (_) {}
      }
      try {
        await fsMod.promises.unlink(tmpPath);
      } catch (_) {}
      throw err;
    }
  }

  function enqueueOfflineIndexWrite(mutator) {
    return offlineIndexMutex.runExclusive(async () => {
      const index = await readOfflineIndex();
      const result = await mutator(index);
      await persistOfflineIndex(index);
      return result;
    });
  }

  function writeOfflineIndex(index) {
    return offlineIndexMutex.runExclusive(async () => {
      offlineIndexCache = index || {};
      await persistOfflineIndex(offlineIndexCache);
      return offlineIndexCache;
    });
  }

  async function unlinkIfExists(filePath) {
    try {
      await fsMod.promises.unlink(filePath);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
  }

  async function getFallbackArt() {
    if (fallbackArtCache !== undefined) return fallbackArtCache;
    if (fallbackArtLoadPromise) return fallbackArtLoadPromise;

    fallbackArtLoadPromise = (async () => {
      for (const fb of fallbackCandidates) {
        try {
          const fbData = await fsMod.promises.readFile(fb);
          const fbMime = fb.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
          fallbackArtCache = { buffer: fbData, mime: fbMime };
          return fallbackArtCache;
        } catch (_) {}
      }
      fallbackArtCache = null;
      return null;
    })().finally(() => {
      fallbackArtLoadPromise = null;
    });

    return fallbackArtLoadPromise;
  }

  async function getDecryptedTrack(id, filePath, mtimeMs) {
    const cached = decryptedTrackCache.get(id);
    if (cached && cached.mtimeMs === mtimeMs) {
      // Promote to most recently used
      decryptedTrackCache.delete(id);
      decryptedTrackCache.set(id, cached);
      return cached;
    }
    if (cached && cached.mtimeMs !== mtimeMs) {
      evictCachedTrack(id);
    }

    const existingInFlight = inFlightTrackDecrypts.get(id);
    if (existingInFlight && existingInFlight.mtimeMs === mtimeMs) {
      return existingInFlight.promise;
    }

    const startGen = getTrackGeneration(id);
    const loadPromise = (async () => {
      const encrypted = await fsMod.promises.readFile(filePath);
      const buffer = await decryptBuffer(encrypted);
      const mime = detectAudioMime(buffer);
      const record = { buffer, mime, mtimeMs };
      if (getTrackGeneration(id) === startGen) {
        setCachedTrack(id, record);
      }
      return record;
    })().finally(() => {
      const current = inFlightTrackDecrypts.get(id);
      if (current && current.promise === loadPromise) {
        inFlightTrackDecrypts.delete(id);
      }
    });

    inFlightTrackDecrypts.set(id, { mtimeMs, promise: loadPromise });
    return loadPromise;
  }

  function buildTrackResponse(request, record) {
    const audio = record.buffer;
    const total = audio.length;
    const headers = {
      'Content-Type': record.mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    };

    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
      if (match) {
        let start = match[1] ? parseInt(match[1], 10) : 0;
        let end = match[2] ? parseInt(match[2], 10) : total - 1;
        if (!Number.isFinite(start)) start = 0;
        if (!Number.isFinite(end) || end >= total) end = total - 1;
        if (start > end) { start = 0; end = total - 1; }
        const slice = audio.subarray(start, end + 1);
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
        headers['Content-Length'] = String(slice.length);
        return new Response(slice, { status: 206, headers });
      }
    }

    headers['Content-Length'] = String(total);
    return new Response(audio, { status: 200, headers });
  }

  async function handleDownloadTrack(data = {}) {
    const trackId = String(data.id || data.trackId || '').trim();
    const streamUrl = data.url || data.streamUrl || '';
    if (!trackId) return { success: false, error: 'Missing track id' };
    if (!streamUrl) return { success: false, error: 'Missing stream URL' };
    try {
      const response = await netMod.fetch(streamUrl, {
        headers: {
          'User-Agent': MODERN_CHROME_UA,
          'Accept': '*/*',
          'Referer': 'https://www.jiosaavn.com/'
        }
      });
      if (!response.ok) return { success: false, error: `HTTP ${response.status}` };
      const plain = Buffer.from(await response.arrayBuffer());
      if (!plain.length) return { success: false, error: 'Empty audio data' };

      const file = offlineFileName(trackId);
      const encrypted = await encryptBuffer(plain);

      let artFile = null;
      let artBuf = null;
      const imgUrl = extractArtworkUrl(data);
      if (imgUrl) {
        try {
          const artResp = await netMod.fetch(imgUrl, {
            headers: { 'User-Agent': MODERN_CHROME_UA, 'Accept': 'image/*' }
          });
          if (artResp.ok) {
            const fetchedArt = Buffer.from(await artResp.arrayBuffer());
            if (fetchedArt.length > 0) {
              artFile = `${String(trackId).replace(/[^a-zA-Z0-9_-]/g, '_')}.art`;
              artBuf = fetchedArt;
            }
          }
        } catch (artErr) {
          console.warn('[Offline] Could not cache track artwork:', artErr.message);
        }
      }

      const trackName = data.name || data.title || 'Unknown Track';
      await enqueueOfflineIndexWrite(async (index) => {
        await fsMod.promises.mkdir(offlineDir, { recursive: true });
        await fsMod.promises.writeFile(path.join(offlineDir, file), encrypted);
        if (artFile && artBuf) {
          await fsMod.promises.writeFile(path.join(offlineDir, artFile), artBuf);
        }
        evictCachedTrack(trackId);
        index[trackId] = {
          id: trackId,
          name: trackName,
          artist: data.artist || '',
          album: data.album || '',
          img: artFile ? `dtunes-media://art/${trackId}` : (data.img || data.image || ''),
          artFile: artFile || undefined,
          duration: Number(data.duration) || 0,
          file,
          size: plain.length,
          downloadedAt: Date.now()
        };
      });

      console.log(`[Offline] Encrypted "${trackName}" (${(plain.length / 1048576).toFixed(2)} MB)`);
      return { success: true, id: trackId, name: trackName, size: plain.length };
    } catch (err) {
      console.error('[Offline] Download failed:', err);
      return { success: false, error: err.message };
    }
  }

  async function handleDeleteTrack(id) {
    try {
      evictCachedTrack(id);
      await enqueueOfflineIndexWrite(async (index) => {
        const entry = index[id];
        if (!entry) return;
        await unlinkIfExists(path.join(offlineDir, entry.file));
        if (entry.artFile) {
          await unlinkIfExists(path.join(offlineDir, entry.artFile));
        }
        delete index[id];
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async function handleProtocolRequest(request) {
    try {
      const reqUrl = new URL(request.url);
      const isArt = reqUrl.hostname === 'art' || reqUrl.pathname.startsWith('/art/');
      if (isArt) {
        const trackId = reqUrl.hostname === 'art'
          ? decodeURIComponent(reqUrl.pathname.replace(/^\/+/, ''))
          : decodeURIComponent(reqUrl.pathname.replace(/^\/art\//, ''));
        const index = await readOfflineIndex();
        const entry = index[trackId];
        if (entry && entry.artFile) {
          const artPath = path.join(offlineDir, entry.artFile);
          try {
            const artData = await fsMod.promises.readFile(artPath);
            const mime = detectImageMime(artData);
            return new Response(artData, {
              status: 200,
              headers: {
                'Content-Type': mime,
                'Cache-Control': 'public, max-age=31536000',
                'Access-Control-Allow-Origin': '*'
              }
            });
          } catch (err) {
            if (!err || err.code !== 'ENOENT') throw err;
          }
        }
        const fallback = await getFallbackArt();
        if (fallback) {
          return new Response(fallback.buffer, {
            status: 200,
            headers: { 'Content-Type': fallback.mime, 'Access-Control-Allow-Origin': '*' }
          });
        }
        return new Response('Not found', { status: 404 });
      }

      const id = reqUrl.hostname === 'track'
        ? decodeURIComponent(reqUrl.pathname.replace(/^\/+/, ''))
        : decodeURIComponent(reqUrl.pathname.replace(/^\/track\//, '')) || decodeURIComponent(reqUrl.hostname);
      const index = await readOfflineIndex();
      const entry = index[id];
      if (!entry) return new Response('Not found', { status: 404 });
      const filePath = path.join(offlineDir, entry.file);
      let stat;
      try {
        stat = await fsMod.promises.stat(filePath);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          evictCachedTrack(id);
          return new Response('Missing media', { status: 404 });
        }
        throw err;
      }

      const record = await getDecryptedTrack(id, filePath, stat.mtimeMs);
      return buildTrackResponse(request, record);
    } catch (err) {
      console.error('[Offline] Protocol error:', err);
      return new Response('Error', { status: 500 });
    }
  }

  return {
    getMachineIdentity,
    getOfflineKey,
    encryptBuffer,
    decryptBuffer,
    readOfflineIndex,
    writeOfflineIndex,
    enqueueOfflineIndexWrite,
    handleDownloadTrack,
    handleDeleteTrack,
    handleProtocolRequest,
    evictCachedTrack,
    clearDecryptedTrackCache,
    getCacheStats: () => ({
      items: decryptedTrackCache.size,
      bytes: decryptedTrackCacheBytes,
      keys: Array.from(decryptedTrackCache.keys()),
      maxBytes: maxCacheBytes,
      maxItems: maxCacheItems
    }),
    _internals: {
      decryptedTrackCache,
      inFlightTrackDecrypts
    }
  };
}

const offlineManager = createOfflineManager();

function getMachineIdentity() {
  return offlineManager.getMachineIdentity();
}

function getOfflineKey() {
  return offlineManager.getOfflineKey();
}

function encryptBuffer(plain) {
  return offlineManager.encryptBuffer(plain);
}

function decryptBuffer(payload) {
  return offlineManager.decryptBuffer(payload);
}

function readOfflineIndex() {
  return offlineManager.readOfflineIndex();
}

function writeOfflineIndex(index) {
  return offlineManager.writeOfflineIndex(index);
}

function handleDownloadTrack(data = {}) {
  return offlineManager.handleDownloadTrack(data);
}

function registerOfflineProtocol() {
  protocol.handle('dtunes-media', (request) => offlineManager.handleProtocolRequest(request));
}

function ensureWindowsAppIdentity() {
  if (process.platform !== 'win32') return;
  try {
    const lnkDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    if (!fs.existsSync(lnkDir)) return;
    const lnkPath = path.join(lnkDir, "D'Tunes.lnk");
    const exePath = process.execPath;
    const iconPath = path.join(__dirname, 'assets', 'icon.ico');
    const options = {
      target: exePath,
      cwd: path.dirname(exePath),
      icon: fs.existsSync(iconPath) ? iconPath : exePath,
      iconIndex: 0,
      description: "D'Tunes Music",
      appUserModelId: 'DhairyaShah.DTunes'
    };
    const ok = shell.writeShortcutLink(lnkPath, 'create', options);
    if (ok) {
      console.log('[AppIdentity] Windows Start Menu identity verified');
    } else {
      console.warn('[AppIdentity] shell.writeShortcutLink returned false');
    }
  } catch (err) {
    console.warn('[AppIdentity] Error ensuring identity:', err);
  }
}

// ============================================================
// WINDOWS TASKBAR (progress + thumbnail toolbar buttons)
// ============================================================
let lastMediaState = { playing: false, position: 0, duration: 0, hasTrack: false, shuffle: false, repeat: 0 };
const thumbarIconCache = new Map();

function thumbarIcon(name) {
  if (thumbarIconCache.has(name)) return thumbarIconCache.get(name);
  let image = null;
  try {
    const file = path.join(__dirname, 'assets', 'thumbar', `${name}.png`);
    if (fs.existsSync(file)) {
      image = nativeImage.createFromPath(file);
      if (image.isEmpty()) image = null;
    }
  } catch (err) {
    image = null;
  }
  thumbarIconCache.set(name, image);
  return image;
}

function updateTaskbarProgress() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { hasTrack, duration, position } = lastMediaState;
  if (!hasTrack || !duration || duration <= 0) {
    mainWindow.setProgressBar(-1);
    return;
  }
  const fraction = Math.max(0, Math.min(1, position / duration));
  // Keep mode: 'normal' (accent/green) at all times so Windows renders the task
  // as active and progressing/frozen at the current point, rather than yellow.
  mainWindow.setProgressBar(fraction, { mode: 'normal' });
}

function updateThumbarButtons() {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return;
  const playing = Boolean(lastMediaState.playing);
  const shuffleOn = Boolean(lastMediaState.shuffle);
  const repeat = lastMediaState.repeat || 0;
  const buttons = [
    { tooltip: 'Previous', icon: thumbarIcon('prev'), click: () => triggerWebMediaAction('previoustrack') },
    playing
      ? { tooltip: 'Pause', icon: thumbarIcon('pause'), click: () => triggerWebMediaAction('playpause') }
      : { tooltip: 'Play', icon: thumbarIcon('play'), click: () => triggerWebMediaAction('playpause') },
    { tooltip: 'Next', icon: thumbarIcon('next'), click: () => triggerWebMediaAction('nexttrack') },
    {
      tooltip: shuffleOn ? 'Shuffle: On' : 'Shuffle: Off',
      icon: thumbarIcon(shuffleOn ? 'shuffle-on' : 'shuffle'),
      click: () => mainWindow.webContents.executeJavaScript('window.player?.toggleShuffle?.()')
    },
    {
      tooltip: repeat === 0 ? 'Repeat: Off' : (repeat === 1 ? 'Repeat: All' : 'Repeat: One'),
      icon: thumbarIcon(repeat === 2 ? 'repeat-one' : 'repeat'),
      click: () => mainWindow.webContents.executeJavaScript('window.player?.toggleRepeat?.()')
    }
  ].filter(button => button.icon);
  try {
    mainWindow.setThumbarButtons(buttons);
  } catch (err) {
    console.warn('[Taskbar] setThumbarButtons failed:', err.message);
  }
}

function createWindow() {
  const iconIco = path.join(__dirname, 'assets', 'icon.ico');
  const iconPng = path.join(__dirname, 'assets', 'icon.png');
  const appIcon = fs.existsSync(iconIco) ? iconIco : (fs.existsSync(iconPng) ? iconPng : undefined);

  const ses = session.fromPartition('persist:dtunes_main', { cache: true });
  ses.setUserAgent(MODERN_CHROME_UA);

  // Network-level interceptor: NEVER allow accounts.google.com to load inside Electron
  ses.webRequest.onBeforeRequest({
    urls: [
      '*://accounts.google.com/*',
      '*://*.supabase.co/auth/v1/authorize*provider=google*'
    ]
  }, (details, callback) => {
    if (details.resourceType === 'main_frame' || details.resourceType === 'sub_frame') {
      console.log('[Network Guard] Intercepted Google OAuth request at network level:', details.url);
      handleExternalGoogleAuth(details.url);
      callback({ cancel: true });
      return;
    }
    callback({ cancel: false });
  });

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 920,
    minHeight: 640,
    frame: false,
    title: "D'Tunes",
    backgroundColor: '#09090b',
    icon: appIcon,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      backgroundThrottling: false
    }
  });

  Menu.setApplicationMenu(null);

  const localIndexPath = path.join(__dirname, 'index.html');
  const errorHtmlPath = path.join(__dirname, 'error.html');

  // Cold boot network check: if offline at start, immediately load local index.html
  // without waiting 30 seconds for remote loadURL to time out.
  if (!net.isOnline() && fs.existsSync(localIndexPath)) {
    console.log('[Window] Cold boot offline: loading local index.html directly');
    mainWindow.loadFile(localIndexPath);
  } else {
    mainWindow.loadURL(TARGET_URL);
  }

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingAuthUrl) {
      console.log('[Window] Applying pending deep link auth on load finish:', pendingAuthUrl);
      handleDeepLinkAuth(pendingAuthUrl);
      pendingAuthUrl = null;
    }
    updateThumbarButtons();
    updateTaskbarProgress();
  });

  mainWindow.on('show', () => updateThumbarButtons());

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // Ignore aborted navigation
    console.warn(`[Window] did-fail-load: ${errorCode} (${errorDescription}) on ${validatedURL}`);
    if (fs.existsSync(localIndexPath)) {
      console.log('[Window] Loading local index.html for offline playback');
      mainWindow.loadFile(localIndexPath);
    } else if (fs.existsSync(errorHtmlPath)) {
      mainWindow.loadFile(errorHtmlPath);
    }
  });

  mainWindow.webContents.on('console-message', (_event, level, message) => {
    console.log('[Renderer]', message);
  });

  mainWindow.on('maximize', () => {
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('window-maximized-change', true);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('window-maximized-change', false);
    }
  });

  // Handle popup windows
  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (targetUrl.includes('accounts.google.com') || targetUrl.includes('provider=google')) {
      handleExternalGoogleAuth(targetUrl);
      return { action: 'deny' };
    }

    const isInternal = targetUrl.includes('tunes.d-verse.in') || targetUrl.includes('d-verse.in');
    if (isInternal) {
      mainWindow.loadURL(targetUrl);
      return { action: 'deny' };
    }

    shell.openExternal(targetUrl);
    return { action: 'deny' };
  });

  // Intercept in-window navigation
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl.includes('accounts.google.com') || targetUrl.includes('provider=google')) {
      event.preventDefault();
      handleExternalGoogleAuth(targetUrl);
    }
  });

  // Intercept HTTP redirects (e.g. 302 from Supabase to Google)
  mainWindow.webContents.on('will-redirect', (event, targetUrl) => {
    if (targetUrl.includes('accounts.google.com') || targetUrl.includes('provider=google')) {
      event.preventDefault();
      handleExternalGoogleAuth(targetUrl);
    }
  });

  // Dedicated Music Player Right-Click Context Menu
  mainWindow.webContents.on('context-menu', (event, params) => {
    const musicMenuTemplate = [
      {
        label: 'Play / Pause',
        accelerator: 'Space',
        click: () => triggerWebMediaAction('playpause')
      },
      {
        label: 'Next Track',
        accelerator: 'CmdOrCtrl+Right',
        click: () => triggerWebMediaAction('nexttrack')
      },
      {
        label: 'Previous Track',
        accelerator: 'CmdOrCtrl+Left',
        click: () => triggerWebMediaAction('previoustrack')
      },
      { type: 'separator' },
      {
        label: 'Toggle Repeat',
        click: () => mainWindow.webContents.executeJavaScript('window.player?.toggleRepeat?.()')
      },
      {
        label: 'Toggle Shuffle',
        click: () => mainWindow.webContents.executeJavaScript('window.player?.toggleShuffle?.()')
      },
      {
        label: 'Studio Equalizer',
        click: () => mainWindow.webContents.executeJavaScript('window.ui?.toggleEqualizerModal?.(true)')
      },
      { type: 'separator' },
      {
        label: 'Reload Page',
        accelerator: 'CmdOrCtrl+R',
        click: () => mainWindow.webContents.reload()
      }
    ];

    const contextMenu = Menu.buildFromTemplate(musicMenuTemplate);
    contextMenu.popup();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  setupGlobalMediaShortcuts();
}

function triggerWebMediaAction(action) {
  if (!mainWindow || !mainWindow.webContents) return;
  mainWindow.webContents.executeJavaScript(`
    try {
      const handlers = window.__dtunesMediaHandlers || {};
      if (handlers['${action}']) {
        handlers['${action}']();
      } else {
        const audio = document.querySelector('audio');
        if (audio) {
          if ('${action}' === 'playpause') {
            if (audio.paused) audio.play(); else audio.pause();
          } else if ('${action}' === 'play') {
            audio.play();
          } else if ('${action}' === 'pause') {
            audio.pause();
          } else if ('${action}' === 'nexttrack' && window.player?.next) {
            window.player.next();
          } else if ('${action}' === 'previoustrack' && window.player?.prev) {
            window.player.prev();
          }
        }
      }
    } catch (e) { }
  `);
}

function setupGlobalMediaShortcuts() {
  // Chromium's MediaSessionService + HardwareMediaKeyHandling communicates
  // natively with Windows SystemMediaTransportControls (SMTC) to display Now Playing
  // media controls in Windows 11 Control Center / Quick Settings.
  // Registering globalShortcut for Media keys on Windows steals the key from SMTC,
  // so we let SMTC bind naturally while keeping web fallback handlers available.
}

ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('is-window-maximized', () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.handle('app-start-google-login', async (_event, customUrl) => {
  await handleExternalGoogleAuth(customUrl);
  return { ok: true };
});

ipcMain.handle('app-get-auth-callback-url', async () => {
  const info = await startAuthLoopbackServer();
  return info ? info.callbackUrl : null;
});

ipcMain.handle('app-open-external-url', async (_event, targetUrl) => {
  try {
    if (targetUrl) {
      console.log('[Shell] Opening external URL:', targetUrl);
      await shell.openExternal(targetUrl);
    }
    return { ok: true };
  } catch (err) {
    console.error('[Shell] Failed to open external URL:', err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('fetch-spotify-embed', async (_event, embedUrl) => {
  try {
    const { net } = require('electron');
    console.log('[Spotify Parser] Electron net.fetch fetching:', embedUrl);
    const response = await net.fetch(embedUrl, {
      headers: {
        'User-Agent': MODERN_CHROME_UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });
    if (!response.ok) {
      console.warn('[Spotify Parser] Fetch responded with HTTP', response.status);
      return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    }
    const html = await response.text();
    return { ok: true, html };
  } catch (err) {
    console.error('[Spotify Parser] Error fetching embed:', err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('app-clear-storage-and-logout', async () => {
  let ok = true;
  try {
    const ses = session.fromPartition('persist:dtunes_main');
    // Keep service workers + cache storage so the offline app shell survives sign-out.
    await ses.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'websql']
    });
    await ses.clearCache();
    await ses.clearAuthCache();
    console.log('[App] Cleared all local storage, cookies, and cache on sign-out.');
  } catch (err) {
    ok = false;
    console.warn('[App] Error clearing storage data:', err);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadURL(TARGET_URL);
  }
  return { ok };
});

// ----- Native desktop integrations -----
ipcMain.on('media-state-update', (_event, state = {}) => {
  const previous = lastMediaState;
  lastMediaState = { ...lastMediaState, ...state };
  updateTaskbarProgress();
  if (previous.playing !== lastMediaState.playing ||
      previous.shuffle !== lastMediaState.shuffle ||
      previous.repeat !== lastMediaState.repeat ||
      previous.hasTrack !== lastMediaState.hasTrack) {
    updateThumbarButtons();
  }
});

ipcMain.handle('download-track', (_event, data) => handleDownloadTrack(data));
ipcMain.handle('offline-list', async () => Object.values(await readOfflineIndex()));
ipcMain.handle('offline-delete', (_event, id) => offlineManager.handleDeleteTrack(id));

ipcMain.on('system-volume-set', (_event, value) => winVolume.setVolume(value));
ipcMain.handle('system-volume-get', () => winVolume.getVolume());
ipcMain.handle('net-is-online', () => net.isOnline());

// Forward system master volume changes (from hardware volume keys / taskbar)
// to the renderer to keep the in-app volume slider in exact sync.
winVolume.on('change', (vol) => {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send('system-volume-changed', vol);
  }
});

// Periodic background network reachability check to notify renderer
let lastKnownNetState = net.isOnline();
const netPollTimer = setInterval(() => {
  try {
    const cur = net.isOnline();
    if (cur !== lastKnownNetState) {
      lastKnownNetState = cur;
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
        mainWindow.webContents.send('network-status-changed', cur);
      }
    }
  } catch (_) {}
}, 2500);
if (typeof netPollTimer.unref === 'function') netPollTimer.unref();

app.whenReady().then(() => {
  ensureWindowsAppIdentity();
  startAuthLoopbackServer();
  registerOfflineProtocol();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  offlineManager.clearDecryptedTrackCache();
  globalShortcut.unregisterAll();
  if (authLoopback) {
    authLoopback.stop();
    authLoopback = null;
  } else if (authServer) {
    authServer.close();
  }
  authServer = null;
  winVolume.dispose();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  if (process.platform !== 'darwin') app.quit();
});

module.exports = {
  createOfflineManager,
  detectAudioMime,
  detectImageMime,
  extractArtworkUrl,
  offlineFileName,
  OFFLINE_MAGIC,
  OFFLINE_MASTER_SALT,
  OFFLINE_TRACK_CACHE_MAX_BYTES,
  OFFLINE_TRACK_CACHE_MAX_ITEMS
};

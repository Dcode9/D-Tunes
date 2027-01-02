const { app, BrowserWindow, ipcMain, shell, globalShortcut, Menu, session, protocol, safeStorage, nativeImage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { fileURLToPath } = require('url');
const crypto = require('crypto');
const winVolume = require('./winVolume');

const TARGET_URL = 'https://tunes.d-verse.in';
const MODERN_CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const AUTH_PORT = 49200;
const DESKTOP_AUTH_TTL_MS = 5 * 60 * 1000; // 5 minutes
const AUTH_FLOW_TIMEOUT_MS = 5 * 60 * 1000;
const TRUSTED_AUTH_ORIGINS = new Set([
  `http://127.0.0.1:${AUTH_PORT}`,
  'https://tunes.d-verse.in',
  'https://d-verse.in'
]);

function getSingleSearchParam(searchParams, key) {
  const values = searchParams.getAll(key);
  return values.length === 1 ? values[0] : '';
}

let mainWindow = null;
let isQuitting = false;
let authServer = null;
let authServerTimeout = null;
let activeAuthNonce = null;
let pendingAuthUrl = null;
let pendingDesktopAuth = null;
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

// Reject deep-link auth arguments on cold start: no desktop login flow
// could have been initiated prior to app launch.
const initialDeepLink = process.argv && process.argv.find(arg => arg && arg.includes('dtunes://'));
if (initialDeepLink) {
  console.warn('[DeepLink] Ignoring unsolicited cold-start deep link from process.argv');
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

function createPendingDesktopAuth(now = Date.now()) {
  const state = crypto.randomBytes(32).toString('hex');
  pendingDesktopAuth = {
    state,
    createdAt: now,
    expiresAt: now + DESKTOP_AUTH_TTL_MS
  };
  return state;
}

function clearPendingDesktopAuth() {
  pendingDesktopAuth = null;
}

function getPendingDesktopAuth() {
  return pendingDesktopAuth ? { ...pendingDesktopAuth } : null;
}

function verifyAndConsumeDesktopAuthState(providedState, now = Date.now()) {
  if (!pendingDesktopAuth) {
    return { ok: false, reason: 'inactive' };
  }

  if (now > pendingDesktopAuth.expiresAt) {
    pendingDesktopAuth = null;
    return { ok: false, reason: 'expired' };
  }

  if (typeof providedState !== 'string' || providedState.length === 0) {
    return { ok: false, reason: 'mismatch' };
  }

  const expectedBuf = Buffer.from(pendingDesktopAuth.state, 'utf8');
  const providedBuf = Buffer.from(providedState, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, reason: 'mismatch' };
  }

  pendingDesktopAuth = null;
  return { ok: true };
}

function notifyExpiredDesktopAuth() {
  bringWindowToFront();
  if (!mainWindow || (typeof mainWindow.isDestroyed === 'function' && mainWindow.isDestroyed()) || !mainWindow.webContents) {
    return;
  }
  try {
    mainWindow.webContents.executeJavaScript(`
      try {
        if (window.ui && typeof window.ui.showToast === 'function') {
          window.ui.showToast('Sign-in link expired. Please try signing in again.', 'warning');
        }
      } catch (_) {}
    `);
  } catch (err) {
    console.warn('[Auth] Failed to show expired login prompt:', err);
  }
}

function handleDeepLinkAuth(deepLinkUrl) {
  try {
    console.log('[DeepLink] Processing deep link URL');
    const parsed = new URL(deepLinkUrl);
    if (parsed.protocol !== 'dtunes:') {
      console.warn('[DeepLink] Rejected deep link with unexpected protocol:', parsed.protocol);
      return false;
    }

    if (parsed.hostname.toLowerCase() !== 'auth') {
      bringWindowToFront();
      return false;
    }

    const queryParams = parsed.searchParams;
    const rawHash = parsed.hash ? parsed.hash.replace(/^#\/?/, '').replace(/^\?/, '') : '';
    const hashParams = new URLSearchParams(rawHash);

    const accessToken = hashParams.get('access_token') || queryParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token') || queryParams.get('refresh_token');
    const code = queryParams.get('code') || hashParams.get('code');
    const state = queryParams.get('state') || hashParams.get('state');

    if (!(accessToken && refreshToken) && !code) {
      bringWindowToFront();
      return false;
    }

    const verification = verifyAndConsumeDesktopAuthState(state);
    if (!verification.ok) {
      console.warn('[DeepLink] Rejected auth deep link:', verification.reason);
      if (verification.reason === 'expired') {
        notifyExpiredDesktopAuth();
      }
      return false;
    }

    if (accessToken && refreshToken) {
      applySessionToWindow({ access_token: accessToken, refresh_token: refreshToken });
      return true;
    }

    if (code) {
      applyCodeToWindow(code);
      return true;
    }

    return false;
  } catch (err) {
    console.warn('[DeepLink] Failed to parse deep link:', err);
    return false;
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

function isTrustedAuthOrigin(origin) {
  return typeof origin === 'string' && TRUSTED_AUTH_ORIGINS.has(origin);
}

function isValidAuthNonce(candidate) {
  if (typeof candidate !== 'string' || typeof activeAuthNonce !== 'string') return false;
  if (!candidate || !activeAuthNonce) return false;
  const expectedBuf = Buffer.from(activeAuthNonce, 'utf8');
  const actualBuf = Buffer.from(candidate, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function stopAuthLoopbackServer() {
  if (authServerTimeout) {
    clearTimeout(authServerTimeout);
    authServerTimeout = null;
  }
  activeAuthNonce = null;
  if (authServer) {
    const serverToClose = authServer;
    authServer = null;
    try {
      serverToClose.close();
    } catch (err) {
      console.warn('[Auth Server] Error closing server:', err.message);
    }
  }
}

function startAuthLoopbackServer(timeoutMs = AUTH_FLOW_TIMEOUT_MS) {
  // Always rotate nonce so any previous login attempt is invalidated
  activeAuthNonce = crypto.randomBytes(32).toString('hex');

  // Reset inactivity timeout
  if (authServerTimeout) {
    clearTimeout(authServerTimeout);
  }
  authServerTimeout = setTimeout(() => {
    console.log('[Auth Server] Inactivity timeout reached; closing loopback server');
    stopAuthLoopbackServer();
  }, timeoutMs);
  if (typeof authServerTimeout.unref === 'function') {
    authServerTimeout.unref();
  }

  if (authServer) {
    return activeAuthNonce;
  }

  authServer = http.createServer((req, res) => {
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const hasOrigin = requestOrigin.length > 0;
    const trustedOrigin = hasOrigin && isTrustedAuthOrigin(requestOrigin);

    if (hasOrigin && !trustedOrigin) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Untrusted origin' }));
      return;
    }

    if (trustedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }

    if (req.method === 'OPTIONS') {
      if (!trustedOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Untrusted origin' }));
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (req.method === 'GET' && (parsedUrl.pathname === '/callback' || parsedUrl.pathname.startsWith('/callback/'))) {
      let pathNonce = '';
      if (parsedUrl.pathname.startsWith('/callback/')) {
        try {
          pathNonce = decodeURIComponent(parsedUrl.pathname.slice('/callback/'.length));
        } catch (_) {
          pathNonce = '';
        }
      }
      const queryNonce = getSingleSearchParam(parsedUrl.searchParams, 'nonce');
      const requestNonce = queryNonce || pathNonce;

      if (!isValidAuthNonce(requestNonce)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden: invalid or missing auth nonce');
        return;
      }

      const queryCode = getSingleSearchParam(parsedUrl.searchParams, 'code');
      const queryAccessToken = getSingleSearchParam(parsedUrl.searchParams, 'access_token');
      const queryRefreshToken = getSingleSearchParam(parsedUrl.searchParams, 'refresh_token');
      const stateValues = parsedUrl.searchParams.getAll('state');
      const hasDuplicateState = stateValues.length > 1;
      const queryState = stateValues.length === 1 ? stateValues[0] : '';
      let handledDirectly = false;

      if ((queryAccessToken && queryRefreshToken) || queryCode) {
        const verification = hasDuplicateState
          ? { ok: false, reason: 'mismatch' }
          : (queryState ? verifyAndConsumeDesktopAuthState(queryState) : { ok: true });
        if (verification.ok) {
          if (!queryState) pendingDesktopAuth = null;
          if (queryAccessToken && queryRefreshToken) {
            console.log('[Auth Server] Captured session tokens directly from /callback query');
            applySessionToWindow({ access_token: queryAccessToken, refresh_token: queryRefreshToken });
            handledDirectly = true;
          } else if (queryCode) {
            console.log('[Auth Server] Captured auth code directly from /callback query');
            applyCodeToWindow(queryCode);
            handledDirectly = true;
          }
        } else {
          console.warn('[Auth Server] Rejected /callback query auth:', verification.reason);
          if (verification.reason === 'expired') {
            notifyExpiredDesktopAuth();
          }
        }
      }

      if (handledDirectly) {
        res.on('finish', () => {
          stopAuthLoopbackServer();
        });
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>D'Tunes - Sign In Successful</title>
          <style>
            body {
              background: #09090b;
              color: #f4f4f5;
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
              display: flex;
              align-items: center;
              justify-content: center;
              height: 100vh;
              margin: 0;
              text-align: center;
            }
            .card {
              background: rgba(24, 24, 27, 0.85);
              border: 1px solid rgba(255, 255, 255, 0.12);
              padding: 2.5rem 3rem;
              border-radius: 1.5rem;
              box-shadow: 0 20px 40px rgba(0,0,0,0.5);
              max-width: 380px;
            }
            .check {
              width: 56px;
              height: 56px;
              border-radius: 50%;
              background: rgba(34, 211, 238, 0.15);
              color: #22d3ee;
              display: inline-flex;
              align-items: center;
              justify-content: center;
              font-size: 28px;
              margin-bottom: 1.25rem;
            }
            h1 { font-size: 1.45rem; margin: 0 0 0.5rem; font-weight: 700; color: #fff; }
            p { color: #a1a1aa; font-size: 0.95rem; margin: 0 0 1.5rem; line-height: 1.4; }
            .btn {
              display: inline-block;
              background: #22d3ee;
              color: #000;
              font-weight: 700;
              font-size: 0.9rem;
              padding: 0.65rem 1.4rem;
              border-radius: 9999px;
              text-decoration: none;
              box-shadow: 0 4px 14px rgba(34, 211, 238, 0.35);
              transition: transform 0.2s, background 0.2s;
            }
            .btn:hover {
              background: #67e8f9;
              transform: scale(1.04);
            }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="check">✓</div>
            <h1>Signed In Successfully</h1>
            <p id="status-msg">Redirecting you back to the D'Tunes app...</p>
            <a id="btn-open-app" href="dtunes://auth" class="btn">Open D'Tunes</a>
          </div>
          <script>
            const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
            const searchParams = new URLSearchParams(window.location.search.replace(/^\\?/, ''));
            
            const stateParam = searchParams.get('state') || hashParams.get('state');
            const payload = {
              access_token: hashParams.get('access_token') || searchParams.get('access_token'),
              refresh_token: hashParams.get('refresh_token') || searchParams.get('refresh_token'),
              expires_in: hashParams.get('expires_in') || searchParams.get('expires_in'),
              token_type: hashParams.get('token_type') || searchParams.get('token_type'),
              code: searchParams.get('code') || hashParams.get('code'),
              state: stateParam,
              nonce: ${JSON.stringify(requestNonce)}
            };

            const deepLinkParams = new URLSearchParams(searchParams);
            if (stateParam && !deepLinkParams.has('state')) {
              deepLinkParams.set('state', stateParam);
            }
            const deepLinkQuery = deepLinkParams.toString();
            const deepLinkUrl = 'dtunes://auth' + (deepLinkQuery ? '?' + deepLinkQuery : '') + (window.location.hash || '');
            const openBtn = document.getElementById('btn-open-app');
            if (openBtn) openBtn.href = deepLinkUrl;

            fetch('/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            }).then(() => {
              window.location.href = deepLinkUrl;
              const status = document.getElementById('status-msg');
              if (status) status.textContent = "You can close this tab now.";
              setTimeout(() => { window.close(); }, 1500);
            }).catch(() => {
              window.location.href = deepLinkUrl;
              setTimeout(() => { window.close(); }, 1500);
            });
          </script>
        </body>
        </html>
      `);
      return;
    }

    if (parsedUrl.pathname === '/token' && req.method === 'POST') {
      let body = '';
      let bodyTooLarge = false;
      req.on('data', chunk => {
        if (bodyTooLarge) return;
        body += chunk;
        if (body.length > 65536) {
          bodyTooLarge = true;
        }
      });
      req.on('end', async () => {
        if (bodyTooLarge) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload too large' }));
          return;
        }
        try {
          const data = JSON.parse(body || '{}');
          const bodyNonce = typeof data?.nonce === 'string' ? data.nonce : '';
          const queryNonce = getSingleSearchParam(parsedUrl.searchParams, 'nonce');
          const requestNonce = bodyNonce || queryNonce;

          if (!isValidAuthNonce(requestNonce)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid or missing auth nonce' }));
            return;
          }

          if (((data.access_token && data.refresh_token) || data.code) && data.state) {
            const verification = verifyAndConsumeDesktopAuthState(data.state);
            if (!verification.ok) {
              console.warn('[Auth Server] Rejected /token auth payload:', verification.reason);
              if (verification.reason === 'expired') {
                notifyExpiredDesktopAuth();
              }
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: verification.reason }));
              return;
            }
          } else if ((data.access_token && data.refresh_token) || data.code) {
            pendingDesktopAuth = null;
          }

          let handled = false;
          if (data.access_token && data.refresh_token) {
            applySessionToWindow(data);
            handled = true;
          } else if (data.code) {
            applyCodeToWindow(data.code);
            handled = true;
          }

          if (handled) {
            res.on('finish', () => {
              stopAuthLoopbackServer();
            });
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  authServer.listen(AUTH_PORT, '127.0.0.1', () => {
    console.log(`[Auth Server] Listening on http://127.0.0.1:${AUTH_PORT}/callback`);
  });

  authServer.on('error', (err) => {
    console.warn('[Auth Server] Error:', err.message);
  });

  return activeAuthNonce;
}

function handleExternalGoogleAuth(customUrl) {
  const authState = createPendingDesktopAuth();
  const nonce = startAuthLoopbackServer();
  const loopbackCallback = `http://127.0.0.1:${AUTH_PORT}/callback?nonce=${encodeURIComponent(nonce)}&state=${encodeURIComponent(authState)}`;
  let oauthUrl = customUrl;
  if (oauthUrl) {
    try {
      const u = new URL(oauthUrl);
      let attached = false;
      if (u.searchParams.has('redirect_to')) {
        u.searchParams.set('redirect_to', loopbackCallback);
        attached = true;
      }
      if (u.searchParams.has('redirect_url')) {
        u.searchParams.set('redirect_url', loopbackCallback);
        attached = true;
      }
      if (!attached) {
        if (!u.searchParams.has('state')) {
          u.searchParams.set('state', authState);
        }
        if (!u.searchParams.has('nonce')) {
          u.searchParams.set('nonce', nonce);
        }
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
  return authState;
}

// ============================================================
// YOUTUBE MUSIC NATIVE ELECTRON LOOPBACK OAUTH (RFC 8252 PKCE)
// Isolated from Supabase desktop login (AUTH_PORT 49200).
// ============================================================
const YTM_OAUTH_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const YTM_OAUTH_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const YTM_OAUTH_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const YTM_OAUTH_CALLBACK_PATH = '/ytm-callback';
const YTM_OAUTH_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const YTM_OAUTH_CLIENT_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}\.apps\.googleusercontent\.com$/;
const LOCAL_INDEX_FILE_PATH = path.resolve(__dirname, 'index.html');

function isTrustedYouTubeMusicAuthSender(senderUrl) {
  if (typeof senderUrl !== 'string' || !senderUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(senderUrl.trim());
  } catch (_) {
    return false;
  }

  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
    return isTrustedAuthOrigin(parsed.origin);
  }

  if (parsed.protocol === 'file:') {
    if (parsed.username || parsed.password) return false;
    try {
      const resolvedFilePath = path.resolve(fileURLToPath(parsed));
      if (process.platform === 'win32') {
        return resolvedFilePath.toLowerCase() === LOCAL_INDEX_FILE_PATH.toLowerCase();
      }
      return resolvedFilePath === LOCAL_INDEX_FILE_PATH;
    } catch (_) {
      return false;
    }
  }

  return false;
}

function isValidYouTubeOAuthClientId(clientId) {
  if (typeof clientId !== 'string') return false;
  const trimmed = clientId.trim();
  return trimmed.length > 0 && YTM_OAUTH_CLIENT_ID_REGEX.test(trimmed);
}

let activeYtmAuthSession = null;

function base64UrlEncode(buffer) {
  return Buffer.from(buffer)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function generatePkcePair() {
  // 48 random bytes -> 64 base64url chars (RFC 7636 requires 43..128 chars)
  const codeVerifier = base64UrlEncode(crypto.randomBytes(48));
  const codeChallenge = base64UrlEncode(
    crypto.createHash('sha256').update(codeVerifier).digest()
  );
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256'
  };
}

function generateYouTubeAuthState() {
  return crypto.randomBytes(32).toString('hex');
}

function verifyYouTubeAuthState(expectedState, receivedState) {
  if (typeof expectedState !== 'string' || !expectedState) return false;
  if (typeof receivedState !== 'string' || !receivedState) return false;
  const expectedBuf = Buffer.from(expectedState, 'utf8');
  const receivedBuf = Buffer.from(receivedState, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

function renderYouTubeCallbackHtml({ title, heading, message, ok }) {
  const safeTitle = String(title || "D'Tunes - YouTube Music");
  const safeHeading = String(heading || '');
  const safeMessage = String(message || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const badgeColor = ok ? '#22d3ee' : '#f87171';
  const badgeBg = ok ? 'rgba(34, 211, 238, 0.15)' : 'rgba(248, 113, 113, 0.15)';
  const badgeGlyph = ok ? '&#10003;' : '&#10005;';
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  <style>
    body {
      background: #09090b;
      color: #f4f4f5;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
      margin: 0;
      text-align: center;
    }
    .card {
      background: rgba(24, 24, 27, 0.85);
      border: 1px solid rgba(255, 255, 255, 0.12);
      padding: 2.5rem 3rem;
      border-radius: 1.5rem;
      box-shadow: 0 20px 40px rgba(0,0,0,0.5);
      max-width: 400px;
    }
    .badge {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: ${badgeBg};
      color: ${badgeColor};
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 28px;
      margin-bottom: 1.25rem;
    }
    h1 { font-size: 1.4rem; margin: 0 0 0.5rem; font-weight: 700; color: #fff; }
    p { color: #a1a1aa; font-size: 0.95rem; margin: 0; line-height: 1.45; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${badgeGlyph}</div>
    <h1>${safeHeading}</h1>
    <p>${safeMessage}</p>
  </div>
  ${ok ? '<script>setTimeout(function(){ try { window.close(); } catch (_) {} }, 1200);</script>' : ''}
</body>
</html>`;
}

function stopYouTubeMusicAuthServer(reason = 'YouTube Music authorization was cancelled.') {
  const session = activeYtmAuthSession;
  if (!session) return;
  activeYtmAuthSession = null;

  if (session.timeout) {
    clearTimeout(session.timeout);
    session.timeout = null;
  }

  if (session.server) {
    try {
      session.server.close();
      if (typeof session.server.closeIdleConnections === 'function') {
        session.server.closeIdleConnections();
      }
    } catch (_) {}
    session.server = null;
  }

  if (typeof session.settle === 'function') {
    session.settle({ ok: false, error: reason });
  }
}

function startYouTubeMusicAuth(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const clientId = typeof opts.clientId === 'string' ? opts.clientId.trim() : '';
  if (!clientId) {
    return Promise.resolve({ ok: false, error: 'YouTube OAuth client ID is not configured.' });
  }

  const scope = YTM_OAUTH_SCOPE;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? Number(opts.timeoutMs)
    : YTM_OAUTH_TIMEOUT_MS;
  const tokenEndpoint = YTM_OAUTH_TOKEN_ENDPOINT;
  const fetchFn = typeof opts.fetchImpl === 'function'
    ? opts.fetchImpl
    : (net && typeof net.fetch === 'function' ? net.fetch.bind(net) : global.fetch);

  // Clean up any previous in-flight YouTube Music OAuth session
  if (activeYtmAuthSession) {
    stopYouTubeMusicAuthServer('Superseded by a new YouTube Music authorization request.');
  }

  const { codeVerifier, codeChallenge, codeChallengeMethod } = generatePkcePair();
  const expectedState = generateYouTubeAuthState();

  return new Promise((resolve) => {
    let settled = false;
    let redirectUri = '';

    const session = {
      server: null,
      timeout: null,
      state: expectedState,
      port: null,
      settle: null
    };

    const cleanupServer = () => {
      if (session.timeout) {
        clearTimeout(session.timeout);
        session.timeout = null;
      }
      if (activeYtmAuthSession === session) {
        activeYtmAuthSession = null;
      }
      if (session.server) {
        const srv = session.server;
        session.server = null;
        try {
          srv.close();
          if (typeof srv.closeIdleConnections === 'function') {
            srv.closeIdleConnections();
          }
        } catch (_) {}
      }
    };

    const settle = (result) => {
      if (settled) return;
      settled = true;
      cleanupServer();
      resolve(result);
    };

    session.settle = settle;
    activeYtmAuthSession = session;

    const server = http.createServer(async (req, res) => {
      let parsed;
      try {
        parsed = new URL(req.url || '/', 'http://127.0.0.1');
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
        res.end('Bad Request');
        return;
      }
      if (req.method !== 'GET' || parsed.pathname !== YTM_OAUTH_CALLBACK_PATH) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
        res.end('Not Found');
        return;
      }

      const receivedState = getSingleSearchParam(parsed.searchParams, 'state');
      const oauthError = getSingleSearchParam(parsed.searchParams, 'error');
      const oauthErrorDesc = getSingleSearchParam(parsed.searchParams, 'error_description');
      const authCode = getSingleSearchParam(parsed.searchParams, 'code');

      const finishHttp = (statusCode, html, result, shouldFocus = false) => {
        res.writeHead(statusCode, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Connection': 'close'
        });
        res.on('finish', () => {
          if (shouldFocus) bringWindowToFront();
          settle(result);
        });
        res.end(html);
      };

      if (!verifyYouTubeAuthState(expectedState, receivedState)) {
        const errMsg = 'Authorization failed due to a mismatched OAuth state. Please try again.';
        finishHttp(
          400,
          renderYouTubeCallbackHtml({
            title: "D'Tunes - Authorization Failed",
            heading: 'Authorization Failed',
            message: errMsg,
            ok: false
          }),
          { ok: false, error: errMsg },
          false
        );
        return;
      }

      if (oauthError) {
        const errMsg = oauthError === 'access_denied'
          ? 'Google authorization was cancelled.'
          : (oauthErrorDesc || `Google authorization failed (${oauthError}).`);
        finishHttp(
          400,
          renderYouTubeCallbackHtml({
            title: "D'Tunes - Authorization Cancelled",
            heading: 'Authorization Cancelled',
            message: errMsg,
            ok: false
          }),
          { ok: false, error: errMsg },
          true
        );
        return;
      }

      if (!authCode) {
        const errMsg = 'Google did not return an authorization code. Please try again.';
        finishHttp(
          400,
          renderYouTubeCallbackHtml({
            title: "D'Tunes - Authorization Failed",
            heading: 'Authorization Failed',
            message: errMsg,
            ok: false
          }),
          { ok: false, error: errMsg },
          true
        );
        return;
      }

      try {
        const bodyParams = new URLSearchParams({
          code: authCode,
          client_id: clientId,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code'
        });

        const tokenRes = await fetchFn(tokenEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json'
          },
          body: bodyParams.toString()
        });

        let tokenData = {};
        try {
          tokenData = await tokenRes.json();
        } catch (_) {
          tokenData = {};
        }

        if (!tokenRes.ok || !tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
          const errMsg = tokenData?.error_description || tokenData?.error || `Failed to complete Google token exchange (HTTP ${tokenRes.status}).`;
          finishHttp(
            502,
            renderYouTubeCallbackHtml({
              title: "D'Tunes - Authorization Failed",
              heading: 'Connection Failed',
              message: errMsg,
              ok: false
            }),
            { ok: false, error: errMsg },
            true
          );
          return;
        }

        // Return ONLY the access token to renderer memory — never persist to disk or return refresh/ID tokens.
        finishHttp(
          200,
          renderYouTubeCallbackHtml({
            title: "D'Tunes - YouTube Music Connected",
            heading: 'YouTube Music Connected',
            message: "You can close this tab and return to D'Tunes.",
            ok: true
          }),
          { ok: true, accessToken: tokenData.access_token },
          true
        );
      } catch (err) {
        const errMsg = (err && err.message) ? `Token exchange error: ${err.message}` : 'Failed to exchange Google authorization code.';
        finishHttp(
          502,
          renderYouTubeCallbackHtml({
            title: "D'Tunes - Authorization Failed",
            heading: 'Connection Failed',
            message: errMsg,
            ok: false
          }),
          { ok: false, error: errMsg },
          true
        );
      }
    });

    session.server = server;

    server.on('error', (err) => {
      settle({ ok: false, error: `Could not start local OAuth listener: ${err.message}` });
    });

    server.listen(0, '127.0.0.1', () => {
      if (settled) {
        cleanupServer();
        return;
      }
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      if (!port) {
        settle({ ok: false, error: 'Could not bind ephemeral loopback port for YouTube Music OAuth.' });
        return;
      }

      session.port = port;
      redirectUri = `http://127.0.0.1:${port}${YTM_OAUTH_CALLBACK_PATH}`;

      const authUrl = new URL(YTM_OAUTH_AUTH_ENDPOINT);
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', scope);
      authUrl.searchParams.set('state', expectedState);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', codeChallengeMethod);
      authUrl.searchParams.set('prompt', 'select_account');

      session.timeout = setTimeout(() => {
        settle({ ok: false, error: 'YouTube Music authorization timed out. Please try again.' });
      }, timeoutMs);
      if (typeof session.timeout.unref === 'function') {
        session.timeout.unref();
      }

      try {
        const openResult = shell.openExternal(authUrl.toString());
        if (openResult && typeof openResult.catch === 'function') {
          openResult.catch((err) => {
            settle({ ok: false, error: `Could not open system browser: ${err?.message || err}` });
          });
        }
      } catch (err) {
        settle({ ok: false, error: `Could not open system browser: ${err?.message || err}` });
      }
    });
  });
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
const OFFLINE_MAX_TRACK_BYTES = 200 * 1024 * 1024; // 200 MiB
const OFFLINE_AUDIO_FETCH_TIMEOUT_MS = 30000;
const OFFLINE_ARTWORK_FETCH_TIMEOUT_MS = 10000;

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
  if (!buf || buf.length < 4) return null;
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
  if (buf.length >= 12 && buf.subarray(0, 4).toString('binary') === 'RIFF' && buf.subarray(8, 12).toString('binary') === 'WAVE') {
    return 'audio/wav';
  }
  if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) {
    return 'audio/webm';
  }
  return null;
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
  const maxTrackBytes = Number.isFinite(options.maxTrackBytes) && options.maxTrackBytes > 0 ? options.maxTrackBytes : OFFLINE_MAX_TRACK_BYTES;
  const audioFetchTimeoutMs = Number.isFinite(options.audioFetchTimeoutMs) && options.audioFetchTimeoutMs > 0 ? options.audioFetchTimeoutMs : OFFLINE_AUDIO_FETCH_TIMEOUT_MS;
  const artworkFetchTimeoutMs = Number.isFinite(options.artworkFetchTimeoutMs) && options.artworkFetchTimeoutMs > 0 ? options.artworkFetchTimeoutMs : OFFLINE_ARTWORK_FETCH_TIMEOUT_MS;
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
  let offlineIndexWriteQueue = Promise.resolve();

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
      try {
        const raw = await fsMod.promises.readFile(offlineIndexPath, 'utf8');
        const parsed = JSON.parse(raw);
        offlineIndexCache = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
      } catch (_) {
        offlineIndexCache = {};
      } finally {
        offlineIndexLoadPromise = null;
      }
      return offlineIndexCache;
    })();

    return offlineIndexLoadPromise;
  }

  async function persistOfflineIndex(index) {
    await fsMod.promises.mkdir(path.dirname(offlineIndexPath), { recursive: true });
    const tmpPath = `${offlineIndexPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fsMod.promises.writeFile(tmpPath, JSON.stringify(index, null, 2), 'utf8');
      await fsMod.promises.rename(tmpPath, offlineIndexPath);
    } catch (err) {
      try {
        await fsMod.promises.unlink(tmpPath);
      } catch (_) {}
      throw err;
    }
  }

  function enqueueOfflineIndexWrite(mutator) {
    const run = offlineIndexWriteQueue.then(async () => {
      const index = await readOfflineIndex();
      const result = await mutator(index);
      await persistOfflineIndex(index);
      return result;
    });
    offlineIndexWriteQueue = run.catch(() => {});
    return run;
  }

  function writeOfflineIndex(index) {
    const run = offlineIndexWriteQueue.then(async () => {
      offlineIndexCache = index || {};
      await persistOfflineIndex(offlineIndexCache);
      return offlineIndexCache;
    });
    offlineIndexWriteQueue = run.catch(() => {});
    return run;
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
      const mime = detectAudioMime(buffer) || 'audio/mp4';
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

  const activeDownloadControllers = new Map();

  function handleCancelDownload(id) {
    const trackId = String(id || '').trim();
    if (!trackId) return { success: false, cancelled: false };
    const controller = activeDownloadControllers.get(trackId);
    if (!controller) return { success: false, cancelled: false };
    try { controller.abort(); } catch (_) {}
    return { success: true, cancelled: true };
  }

  function getResponseHeader(response, name) {
    if (!response || !response.headers) return null;
    if (typeof response.headers.get === 'function') {
      return response.headers.get(name);
    }
    const lower = String(name).toLowerCase();
    for (const [k, v] of Object.entries(response.headers)) {
      if (String(k).toLowerCase() === lower) return v;
    }
    return null;
  }

  function isInvalidAudioContentType(contentType) {
    if (!contentType || typeof contentType !== 'string') return false;
    const mime = contentType.split(';')[0].trim().toLowerCase();
    if (!mime) return false;
    if (mime.startsWith('audio/') || mime === 'application/octet-stream' || mime === 'binary/octet-stream' || mime === 'video/mp4') {
      return false;
    }
    return true;
  }

  function parseContentRangeHeader(headerValue) {
    if (typeof headerValue !== 'string' || !headerValue.trim()) {
      const err = new Error('Partial response is missing Content-Range header');
      err.reason = 'invalid-content-range';
      throw err;
    }
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(headerValue.trim());
    if (!match) {
      const err = new Error('Partial response returned a malformed Content-Range header');
      err.reason = 'invalid-content-range';
      throw err;
    }
    if (match[3] === '*') {
      const err = new Error('Partial response has an unknown total track size');
      err.reason = 'invalid-content-range';
      throw err;
    }
    const start = Number.parseInt(match[1], 10);
    const end = Number.parseInt(match[2], 10);
    const total = Number.parseInt(match[3], 10);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total) || start < 0 || end < start || total <= 0 || end >= total) {
      const err = new Error('Partial response returned invalid Content-Range bounds');
      err.reason = 'invalid-content-range';
      throw err;
    }
    if (total > maxTrackBytes) {
      const err = new Error('Track exceeds maximum offline size limit');
      err.reason = 'track-too-large';
      throw err;
    }
    return { start, end, total };
  }

  async function fetchWithBoundedTimeout(url, fetchOptions, timeoutMs, externalSignal) {
    const controller = new AbortController();
    let timedOut = false;
    let externallyAborted = Boolean(externalSignal && externalSignal.aborted);
    const onExternalAbort = () => {
      externallyAborted = true;
      try { controller.abort(); } catch (_) {}
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        try { controller.abort(); } catch (_) {}
      } else if (typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch (_) {}
    }, timeoutMs);

    const makeAbortOrTimeoutError = () => {
      if (externallyAborted || (externalSignal && externalSignal.aborted)) {
        const err = new Error('Download cancelled');
        err.name = 'AbortError';
        err.cancelled = true;
        err.reason = 'cancelled';
        err.status = 0;
        return err;
      }
      const err = new Error(`Download timed out after ${timeoutMs}ms`);
      err.reason = 'timeout';
      err.status = 0;
      return err;
    };

    const detachExternal = () => {
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        try { externalSignal.removeEventListener('abort', onExternalAbort); } catch (_) {}
      }
    };

    try {
      const response = await new Promise((resolve, reject) => {
        const onAbort = () => reject(makeAbortOrTimeoutError());
        if (controller.signal.aborted) {
          onAbort();
          return;
        }
        controller.signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(netMod.fetch(url, { ...fetchOptions, signal: controller.signal }))
          .then((res) => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve(res);
          })
          .catch((err) => {
            controller.signal.removeEventListener('abort', onAbort);
            if (externallyAborted || (externalSignal && externalSignal.aborted) || timedOut || (err && err.name === 'AbortError')) {
              reject(makeAbortOrTimeoutError());
            } else {
              reject(err);
            }
          });
      });

      const readArrayBuffer = async () => {
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(makeAbortOrTimeoutError());
          if (controller.signal.aborted) {
            onAbort();
            return;
          }
          controller.signal.addEventListener('abort', onAbort, { once: true });
          Promise.resolve(response.arrayBuffer())
            .then((ab) => {
              controller.signal.removeEventListener('abort', onAbort);
              resolve(ab);
            })
            .catch((err) => {
              controller.signal.removeEventListener('abort', onAbort);
              if (externallyAborted || (externalSignal && externalSignal.aborted) || timedOut || (err && err.name === 'AbortError')) {
                reject(makeAbortOrTimeoutError());
              } else {
                reject(err);
              }
            });
        });
      };

      const cleanup = () => {
        clearTimeout(timer);
        detachExternal();
      };
      return { response, readArrayBuffer, cleanup };
    } catch (err) {
      clearTimeout(timer);
      detachExternal();
      throw err;
    }
  }

  async function writeFileAtomically(targetPath, data, encoding) {
    await fsMod.promises.mkdir(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      if (encoding) {
        await fsMod.promises.writeFile(tmpPath, data, encoding);
      } else {
        await fsMod.promises.writeFile(tmpPath, data);
      }
      await fsMod.promises.rename(tmpPath, targetPath);
    } catch (err) {
      try {
        await fsMod.promises.unlink(tmpPath);
      } catch (_) {}
      throw err;
    }
  }

  async function downloadValidatedAudioBuffer(streamUrl, externalSignal) {
    const baseHeaders = {
      'User-Agent': MODERN_CHROME_UA,
      'Accept': '*/*',
      'Referer': 'https://www.jiosaavn.com/'
    };

    const initialFetch = await fetchWithBoundedTimeout(streamUrl, { headers: baseHeaders }, audioFetchTimeoutMs, externalSignal);
    let plain;
    let finalStatus = 0;

    try {
      const response = initialFetch.response;
      finalStatus = Number(response?.status) || 0;
      if (!response || !response.ok) {
        const err = new Error(`HTTP ${finalStatus || 'network error'}`);
        err.status = finalStatus;
        err.reason = 'http-error';
        throw err;
      }

      const contentType = getResponseHeader(response, 'content-type');
      if (isInvalidAudioContentType(contentType)) {
        const err = new Error(`Unexpected Content-Type: ${contentType}`);
        err.status = finalStatus;
        err.reason = 'invalid-content-type';
        throw err;
      }

      if (finalStatus === 206) {
        const firstRange = parseContentRangeHeader(getResponseHeader(response, 'content-range'));
        if (firstRange.start !== 0) {
          const err = new Error('Initial partial response did not start at byte 0');
          err.status = finalStatus;
          err.reason = 'invalid-content-range';
          throw err;
        }
        const total = firstRange.total;
        const etag = getResponseHeader(response, 'etag');
        const firstBuf = Buffer.from(await initialFetch.readArrayBuffer());
        initialFetch.cleanup();

        const expectedFirstLen = firstRange.end - firstRange.start + 1;
        if (!firstBuf.length || firstBuf.length !== expectedFirstLen || firstBuf.length > total) {
          const err = new Error('Partial response body length did not match Content-Range');
          err.status = finalStatus;
          err.reason = 'truncated-body';
          throw err;
        }

        const segments = [firstBuf];
        let nextOffset = firstBuf.length;

        while (nextOffset < total) {
          const chunkHeaders = { ...baseHeaders, Range: `bytes=${nextOffset}-` };
          if (etag) chunkHeaders['If-Range'] = etag;
          const chunkFetch = await fetchWithBoundedTimeout(streamUrl, { headers: chunkHeaders }, audioFetchTimeoutMs, externalSignal);
          try {
            const chunkRes = chunkFetch.response;
            const chunkStatus = Number(chunkRes?.status) || 0;
            if (!chunkRes || chunkStatus !== 206) {
              const err = new Error(`Chunked download failed (HTTP ${chunkStatus || 'network error'})`);
              err.status = chunkStatus;
              err.reason = 'http-error';
              throw err;
            }
            const chunkContentType = getResponseHeader(chunkRes, 'content-type');
            if (isInvalidAudioContentType(chunkContentType)) {
              const err = new Error(`Unexpected chunk Content-Type: ${chunkContentType}`);
              err.status = chunkStatus;
              err.reason = 'invalid-content-type';
              throw err;
            }
            const chunkRange = parseContentRangeHeader(getResponseHeader(chunkRes, 'content-range'));
            if (chunkRange.start !== nextOffset || chunkRange.total !== total) {
              const err = new Error('Partial response returned mismatched byte range');
              err.status = chunkStatus;
              err.reason = 'invalid-content-range';
              throw err;
            }
            const chunkBuf = Buffer.from(await chunkFetch.readArrayBuffer());
            const expectedChunkLen = chunkRange.end - chunkRange.start + 1;
            if (!chunkBuf.length || chunkBuf.length !== expectedChunkLen) {
              const err = new Error('Partial response chunk was truncated');
              err.status = chunkStatus;
              err.reason = 'truncated-body';
              throw err;
            }
            if (nextOffset + chunkBuf.length > total || nextOffset + chunkBuf.length > maxTrackBytes) {
              const err = new Error('Partial response exceeded declared track size');
              err.status = chunkStatus;
              err.reason = 'track-too-large';
              throw err;
            }
            segments.push(chunkBuf);
            nextOffset += chunkBuf.length;
          } finally {
            chunkFetch.cleanup();
          }
        }

        plain = Buffer.concat(segments, total);
      } else {
        const declaredLenRaw = getResponseHeader(response, 'content-length');
        let declaredLen = null;
        if (declaredLenRaw !== null && declaredLenRaw !== undefined && String(declaredLenRaw).trim() !== '') {
          const parsedLen = Number.parseInt(String(declaredLenRaw).trim(), 10);
          if (!Number.isSafeInteger(parsedLen) || parsedLen < 0) {
            const err = new Error('Invalid Content-Length header');
            err.status = finalStatus;
            err.reason = 'invalid-content-length';
            throw err;
          }
          if (parsedLen > maxTrackBytes) {
            const err = new Error('Track exceeds maximum offline size limit');
            err.status = finalStatus;
            err.reason = 'track-too-large';
            throw err;
          }
          declaredLen = parsedLen;
        }

        plain = Buffer.from(await initialFetch.readArrayBuffer());
        if (!plain.length) {
          const err = new Error('Empty audio data');
          err.status = finalStatus;
          err.reason = 'empty-body';
          throw err;
        }
        if (plain.length > maxTrackBytes) {
          const err = new Error('Track exceeds maximum offline size limit');
          err.status = finalStatus;
          err.reason = 'track-too-large';
          throw err;
        }
        if (declaredLen !== null && plain.length !== declaredLen) {
          const err = new Error(`Truncated audio response (received ${plain.length} of ${declaredLen} bytes)`);
          err.status = finalStatus;
          err.reason = 'truncated-body';
          throw err;
        }
      }
    } finally {
      initialFetch.cleanup();
    }

    const detectedMime = detectAudioMime(plain);
    if (!detectedMime) {
      const err = new Error('Unrecognized audio data');
      err.status = finalStatus;
      err.reason = 'invalid-audio-data';
      throw err;
    }

    return plain;
  }

  async function handleDownloadTrack(data = {}) {
    const trackId = String(data.id || data.trackId || '').trim();
    const streamUrl = data.url || data.streamUrl || '';
    if (!trackId) return { success: false, status: 0, reason: 'invalid-input', error: 'Missing track id' };
    if (!streamUrl) return { success: false, status: 0, reason: 'invalid-input', error: 'Missing stream URL' };
    const controller = new AbortController();
    activeDownloadControllers.set(trackId, controller);
    let writtenAudioFile = null;
    let writtenArtFile = null;
    let writtenLyricsFile = null;
    const cleanupPartialFiles = async () => {
      if (writtenAudioFile) await unlinkIfExists(path.join(offlineDir, writtenAudioFile));
      if (writtenArtFile) await unlinkIfExists(path.join(offlineDir, writtenArtFile));
      if (writtenLyricsFile) await unlinkIfExists(path.join(offlineDir, writtenLyricsFile));
    };
    try {
      const plain = await downloadValidatedAudioBuffer(streamUrl, controller.signal);
      if (controller.signal.aborted) {
        await cleanupPartialFiles();
        return { success: false, cancelled: true };
      }

      await fsMod.promises.mkdir(offlineDir, { recursive: true });
      const file = offlineFileName(trackId);
      const encrypted = await encryptBuffer(plain);
      if (controller.signal.aborted) {
        await cleanupPartialFiles();
        return { success: false, cancelled: true };
      }
      await writeFileAtomically(path.join(offlineDir, file), encrypted);
      writtenAudioFile = file;
      evictCachedTrack(trackId);

      let artFile = null;
      const imgUrl = extractArtworkUrl(data);
      if (imgUrl && !controller.signal.aborted) {
        try {
          const artFetch = await fetchWithBoundedTimeout(
            imgUrl,
            { headers: { 'User-Agent': MODERN_CHROME_UA, 'Accept': 'image/*' } },
            artworkFetchTimeoutMs,
            controller.signal
          );
          try {
            if (artFetch.response && artFetch.response.ok && !controller.signal.aborted) {
              const artBuf = Buffer.from(await artFetch.readArrayBuffer());
              if (artBuf.length > 0 && !controller.signal.aborted) {
                artFile = `${String(trackId).replace(/[^a-zA-Z0-9_-]/g, '_')}.art`;
                await writeFileAtomically(path.join(offlineDir, artFile), artBuf);
                writtenArtFile = artFile;
              }
            }
          } finally {
            artFetch.cleanup();
          }
        } catch (artErr) {
          if (!controller.signal.aborted) {
            console.warn('[Offline] Could not cache track artwork:', artErr.message);
          }
        }
      }

      if (controller.signal.aborted) {
        await cleanupPartialFiles();
        return { success: false, cancelled: true };
      }

      let lyricsFile = null;
      const normalizedLyrics = sanitizeOfflineLyrics(data.lyrics);
      if (normalizedLyrics) {
        try {
          lyricsFile = offlineLyricsFileName(trackId);
          await writeFileAtomically(path.join(offlineDir, lyricsFile), JSON.stringify(normalizedLyrics), 'utf8');
          writtenLyricsFile = lyricsFile;
        } catch (lyricsErr) {
          lyricsFile = null;
          console.warn('[Offline] Could not cache track lyrics:', lyricsErr.message);
        }
      }

      if (controller.signal.aborted) {
        await cleanupPartialFiles();
        return { success: false, cancelled: true };
      }

      const trackName = data.name || data.title || 'Unknown Track';
      const normalizedAlbum = (data.album && typeof data.album === 'object')
        ? String(data.album.name || data.album.title || '')
        : String(data.album || '');
      const normalizedAlbumId = String(
        (data.album && typeof data.album === 'object' ? data.album.id : '') ||
        data.albumId || data.album_id || ''
      ).trim();
      const normalizedArtistIds = Array.isArray(data.artistIds)
        ? data.artistIds.map((v) => String(v || '').trim()).filter(Boolean)
        : (data.artistId ? [String(data.artistId).trim()].filter(Boolean) : []);
      const normalizedArtistId = String(data.artistId || normalizedArtistIds[0] || '').trim();
      const normalizedLanguage = String(data.language || '').trim();
      const normalizedYear = data.year !== undefined && data.year !== null ? String(data.year).trim() : '';
      await enqueueOfflineIndexWrite((index) => {
        index[trackId] = {
          id: trackId,
          name: trackName,
          artist: data.artist || '',
          album: normalizedAlbum,
          albumId: normalizedAlbumId,
          artistId: normalizedArtistId,
          artistIds: normalizedArtistIds,
          language: normalizedLanguage,
          year: normalizedYear,
          img: artFile ? `dtunes-media://art/${trackId}` : (data.img || data.image || ''),
          artFile: artFile || undefined,
          lyricsFile: lyricsFile || undefined,
          duration: Number(data.duration) || 0,
          file,
          size: plain.length,
          downloadedAt: Date.now()
        };
      });

      console.log(`[Offline] Encrypted "${trackName}" (${(plain.length / 1048576).toFixed(2)} MB)`);
      return { success: true, id: trackId, name: trackName, size: plain.length };
    } catch (err) {
      if (controller.signal.aborted || (err && err.name === 'AbortError')) {
        await cleanupPartialFiles();
        return { success: false, cancelled: true };
      }
      console.error('[Offline] Download failed:', err);
      return {
        success: false,
        status: Number.isFinite(err?.status) ? err.status : 0,
        reason: err?.reason || 'download-error',
        error: err?.message || 'Download failed'
      };
    } finally {
      if (activeDownloadControllers.get(trackId) === controller) {
        activeDownloadControllers.delete(trackId);
      }
    }
  }

  function offlineLyricsFileName(trackId) {
    return `${String(trackId).replace(/[^a-zA-Z0-9_-]/g, '_')}.lyrics.json`;
  }

  function sanitizeOfflineLyrics(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const syncedLyrics = typeof raw.syncedLyrics === 'string' && raw.syncedLyrics.trim() ? raw.syncedLyrics : null;
    const plainLyrics = typeof raw.plainLyrics === 'string' && raw.plainLyrics.trim() ? raw.plainLyrics : null;
    const instrumental = Boolean(raw.instrumental);
    if (!syncedLyrics && !plainLyrics && !instrumental) return null;
    const parsedLines = Array.isArray(raw.parsedLines)
      ? raw.parsedLines
        .filter((line) => line && Number.isFinite(Number(line.time)) && typeof line.text === 'string')
        .map((line) => ({ time: Number(line.time), text: line.text }))
      : null;
    return {
      track: typeof raw.track === 'string' ? raw.track : '',
      artist: typeof raw.artist === 'string' ? raw.artist : '',
      syncedLyrics,
      plainLyrics,
      instrumental,
      parsedLines
    };
  }

  async function handleGetOfflineLyrics(id) {
    try {
      const trackId = String(id || '').trim();
      if (!trackId) return null;
      const index = await readOfflineIndex();
      const entry = index[trackId];
      if (!entry || !entry.lyricsFile) return null;
      const safeName = path.basename(entry.lyricsFile);
      const raw = await fsMod.promises.readFile(path.join(offlineDir, safeName), 'utf8');
      return sanitizeOfflineLyrics(JSON.parse(raw));
    } catch (_) {
      return null;
    }
  }

  async function handleSaveOfflineLyrics(id, lyrics) {
    try {
      const trackId = String(id || '').trim();
      if (!trackId) return { success: false, error: 'Missing track id' };
      const normalized = sanitizeOfflineLyrics(lyrics);
      if (!normalized) return { success: false, error: 'Invalid lyrics payload' };
      const index = await readOfflineIndex();
      if (!index[trackId]) return { success: false, error: 'Track not downloaded' };
      await fsMod.promises.mkdir(offlineDir, { recursive: true });
      const lyricsFile = offlineLyricsFileName(trackId);
      await fsMod.promises.writeFile(path.join(offlineDir, lyricsFile), JSON.stringify(normalized), 'utf8');
      await enqueueOfflineIndexWrite((idx) => {
        if (idx[trackId]) {
          idx[trackId].lyricsFile = lyricsFile;
        }
      });
      return { success: true, lyricsFile };
    } catch (err) {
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
        if (entry.lyricsFile) {
          await unlinkIfExists(path.join(offlineDir, path.basename(entry.lyricsFile)));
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
    handleCancelDownload,
    handleDeleteTrack,
    handleGetOfflineLyrics,
    handleSaveOfflineLyrics,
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

    const script = `
$lnk = [System.IO.Path]::Combine($env:APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'D''Tunes.lnk')
$exe = '${exePath.replace(/'/g, "''")}'
$icon = '${iconPath.replace(/'/g, "''")}'
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public class AppIdentityShortcut {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    internal class ShellLink {}

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    internal interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cch, IntPtr pfd, int fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cch);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cch);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cch);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cch, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
        void Resolve(IntPtr hwnd, int fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    internal interface IPropertyStore {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PropertyKey pkey);
        void GetValue(ref PropertyKey key, out PropVariant pv);
        void SetValue(ref PropertyKey key, ref PropVariant pv);
        void Commit();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    internal struct PropertyKey {
        public Guid fmtid;
        public uint pid;
        public PropertyKey(Guid guid, uint id) { fmtid = guid; pid = id; }
    }

    [StructLayout(LayoutKind.Explicit)]
    internal struct PropVariant {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
    }

    public static void CreateOrUpdate(string lnk, string exe, string appId, string icon, string desc) {
        var link = (IShellLinkW)new ShellLink();
        link.SetPath(exe);
        link.SetWorkingDirectory(System.IO.Path.GetDirectoryName(exe));
        if (!string.IsNullOrEmpty(icon) && System.IO.File.Exists(icon)) link.SetIconLocation(icon, 0);
        if (!string.IsNullOrEmpty(desc)) link.SetDescription(desc);
        var propStore = (IPropertyStore)link;
        var pkey = new PropertyKey(new Guid("9F4C2855-9F79-48A1-6840-02C66A2B3D25"), 5);
        var pv = new PropVariant();
        pv.vt = 31;
        pv.pwszVal = Marshal.StringToCoTaskMemUni(appId);
        try {
            propStore.SetValue(ref pkey, ref pv);
            propStore.Commit();
        } finally {
            Marshal.FreeCoTaskMem(pv.pwszVal);
        }
        var file = (IPersistFile)link;
        file.Save(lnk, true);
    }
}
"@
Add-Type -TypeDefinition $code -Language CSharp
[AppIdentityShortcut]::CreateOrUpdate($lnk, $exe, "DhairyaShah.DTunes", $icon, "D''Tunes Music")
`;
    const cp = require('child_process');
    cp.exec(`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${script.replace(/\r?\n/g, ' ')}"`, (err) => {
      if (err) console.warn('[AppIdentity] Shortcut setup note:', err.message);
      else console.log('[AppIdentity] Windows Start Menu identity verified');
    });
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

ipcMain.handle('app-start-google-login', (_event, customUrl) => {
  handleExternalGoogleAuth(customUrl);
  return { ok: true };
});

ipcMain.handle('app-start-youtube-music-auth', (event, options) => {
  const senderUrl = event && event.senderFrame ? event.senderFrame.url : '';
  if (!isTrustedYouTubeMusicAuthSender(senderUrl)) {
    return Promise.resolve({
      ok: false,
      error: 'Unauthorized YouTube Music authorization request.'
    });
  }

  const opts = options && typeof options === 'object' ? options : {};
  const clientId = typeof opts.clientId === 'string' ? opts.clientId.trim() : '';
  if (!clientId) {
    return Promise.resolve({
      ok: false,
      error: 'YouTube OAuth client ID is not configured.'
    });
  }
  if (!isValidYouTubeOAuthClientId(clientId)) {
    return Promise.resolve({
      ok: false,
      error: 'Invalid YouTube OAuth client ID.'
    });
  }

  return startYouTubeMusicAuth({ clientId });
});

ipcMain.handle('app-open-external-url', async (_event, targetUrl) => {
  try {
    if (targetUrl) {
      if (
        typeof targetUrl === 'string' &&
        (
          targetUrl.includes('accounts.google.com') ||
          targetUrl.includes('provider=google') ||
          targetUrl.includes('/auth/v1/authorize')
        )
      ) {
        handleExternalGoogleAuth(targetUrl);
        return { ok: true };
      }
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

ipcMain.on('app-clear-storage-and-logout', async () => {
  try {
    const ses = session.fromPartition('persist:dtunes_main');
    // Keep service workers, cache storage, and IndexedDB (dtunes-offline) so offline downloads survive sign-out.
    await ses.clearStorageData({
      storages: ['cookies', 'localstorage', 'websql']
    });
    await ses.clearCache();
    await ses.clearAuthCache();
    console.log('[App] Cleared local storage, cookies, and cache on sign-out (preserved offline IndexedDB).');
  } catch (err) {
    console.warn('[App] Error clearing storage data:', err);
  }

  if (mainWindow) {
    mainWindow.loadURL(TARGET_URL);
  }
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
ipcMain.handle('offline-cancel', (_event, id) => offlineManager.handleCancelDownload(id));
ipcMain.handle('offline-list', async () => Object.values(await readOfflineIndex()));
ipcMain.handle('offline-delete', (_event, id) => offlineManager.handleDeleteTrack(id));
ipcMain.handle('offline-get-lyrics', (_event, id) => offlineManager.handleGetOfflineLyrics(id));
ipcMain.handle('offline-save-lyrics', (_event, id, lyrics) => offlineManager.handleSaveOfflineLyrics(id, lyrics));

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
  registerOfflineProtocol();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  clearPendingDesktopAuth();
  offlineManager.clearDecryptedTrackCache();
  globalShortcut.unregisterAll();
  stopAuthLoopbackServer();
  stopYouTubeMusicAuthServer();
  winVolume.dispose();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  if (process.platform !== 'darwin') app.quit();
});

module.exports = {
  AUTH_PORT,
  TRUSTED_AUTH_ORIGINS,
  isTrustedAuthOrigin,
  isValidAuthNonce,
  startAuthLoopbackServer,
  stopAuthLoopbackServer,
  handleExternalGoogleAuth,
  generatePkcePair,
  generateYouTubeAuthState,
  verifyYouTubeAuthState,
  isTrustedYouTubeMusicAuthSender,
  isValidYouTubeOAuthClientId,
  startYouTubeMusicAuth,
  stopYouTubeMusicAuthServer,
  _getYouTubeAuthState: () => ({
    active: Boolean(activeYtmAuthSession),
    server: activeYtmAuthSession ? activeYtmAuthSession.server : null,
    state: activeYtmAuthSession ? activeYtmAuthSession.state : null,
    port: activeYtmAuthSession ? activeYtmAuthSession.port : null,
    hasTimeout: Boolean(activeYtmAuthSession && activeYtmAuthSession.timeout)
  }),
  _getAuthServerState: () => ({
    authServer,
    activeAuthNonce,
    hasTimeout: Boolean(authServerTimeout)
  }),
  _setMainWindowForTest: (win) => {
    mainWindow = win;
    lastHandledCode = null;
    lastHandledToken = null;
  },
  createOfflineManager,
  detectAudioMime,
  detectImageMime,
  extractArtworkUrl,
  offlineFileName,
  handleDeepLinkAuth,
  handleExternalGoogleAuth,
  createPendingDesktopAuth,
  clearPendingDesktopAuth,
  getPendingDesktopAuth,
  verifyAndConsumeDesktopAuthState,
  DESKTOP_AUTH_TTL_MS,
  OFFLINE_MAGIC,
  OFFLINE_MASTER_SALT,
  OFFLINE_TRACK_CACHE_MAX_BYTES,
  OFFLINE_TRACK_CACHE_MAX_ITEMS
};

'use strict';

const http = require('http');
const url = require('url');
const crypto = require('crypto');

const DEFAULT_AUTH_PORT = 49200;
const MAX_TOKEN_BODY_BYTES = 16 * 1024;
const NONCE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_NONCES = 32;

function renderCallbackHtml(nonce) {
  return `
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
            const tokenNonce = ${JSON.stringify(nonce)};
            const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
            const searchParams = new URLSearchParams(window.location.search.replace(/^\\?/, ''));

            const payload = {
              nonce: tokenNonce,
              access_token: hashParams.get('access_token') || searchParams.get('access_token'),
              refresh_token: hashParams.get('refresh_token') || searchParams.get('refresh_token'),
              expires_in: hashParams.get('expires_in') || searchParams.get('expires_in'),
              token_type: hashParams.get('token_type') || searchParams.get('token_type'),
              code: searchParams.get('code') || hashParams.get('code')
            };

            const deepLinkUrl = 'dtunes://auth' + window.location.search + (window.location.hash || '');
            const openBtn = document.getElementById('btn-open-app');
            if (openBtn) openBtn.href = deepLinkUrl;

            fetch('/token', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-DTunes-Auth-Nonce': tokenNonce
              },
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
      `;
}

function createAuthLoopbackServer(options = {}) {
  const preferredPort = Number.isInteger(options.preferredPort) ? options.preferredPort : DEFAULT_AUTH_PORT;
  const host = options.host || '127.0.0.1';
  const maxBodyBytes = Number.isFinite(options.maxBodyBytes) ? options.maxBodyBytes : MAX_TOKEN_BODY_BYTES;
  const nonceTtlMs = Number.isFinite(options.nonceTtlMs) ? options.nonceTtlMs : NONCE_TTL_MS;
  const onSession = typeof options.onSession === 'function' ? options.onSession : () => {};
  const onCode = typeof options.onCode === 'function' ? options.onCode : () => {};
  const logger = options.logger || console;

  let server = null;
  let boundPort = null;
  let startPromise = null;
  const pendingNonces = new Map();

  function getOrigin() {
    return boundPort !== null ? `http://${host}:${boundPort}` : null;
  }

  function getCallbackUrl() {
    const origin = getOrigin();
    return origin ? `${origin}/callback` : null;
  }

  function pruneExpiredNonces(now = Date.now()) {
    for (const [token, expiresAt] of pendingNonces.entries()) {
      if (expiresAt <= now) {
        pendingNonces.delete(token);
      }
    }
    while (pendingNonces.size >= MAX_PENDING_NONCES) {
      const oldestKey = pendingNonces.keys().next().value;
      pendingNonces.delete(oldestKey);
    }
  }

  function issueNonce() {
    const now = Date.now();
    pruneExpiredNonces(now);
    const nonce = crypto.randomBytes(24).toString('hex');
    pendingNonces.set(nonce, now + nonceTtlMs);
    return nonce;
  }

  function consumeNonce(candidate) {
    if (typeof candidate !== 'string' || candidate.length === 0) return false;
    const now = Date.now();
    pruneExpiredNonces(now);
    const expiresAt = pendingNonces.get(candidate);
    if (!expiresAt || expiresAt <= now) return false;
    pendingNonces.delete(candidate);
    return true;
  }

  function sendJson(res, statusCode, payload, origin) {
    const headers = {
      'Content-Type': 'application/json',
      'Vary': 'Origin'
    };
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin;
    }
    res.writeHead(statusCode, headers);
    res.end(JSON.stringify(payload));
  }

  function handleRequest(req, res) {
    const loopbackOrigin = getOrigin();
    const requestOrigin = req.headers.origin;

    if (loopbackOrigin) {
      res.setHeader('Access-Control-Allow-Origin', loopbackOrigin);
    }
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-DTunes-Auth-Nonce');

    if (req.method === 'OPTIONS') {
      if (requestOrigin && loopbackOrigin && requestOrigin !== loopbackOrigin) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = url.parse(req.url || '/', true);

    if (parsedUrl.pathname === '/callback' && req.method === 'GET') {
      const queryCode = parsedUrl.query?.code;
      const queryAccessToken = parsedUrl.query?.access_token;
      const queryRefreshToken = parsedUrl.query?.refresh_token;

      if (queryAccessToken && queryRefreshToken) {
        logger.log('[Auth Server] Captured session tokens directly from /callback query');
        onSession({ access_token: queryAccessToken, refresh_token: queryRefreshToken });
      } else if (queryCode) {
        logger.log('[Auth Server] Captured auth code directly from /callback query');
        onCode(queryCode);
      }

      const nonce = issueNonce();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(renderCallbackHtml(nonce));
      return;
    }

    if (parsedUrl.pathname === '/token' && req.method === 'POST') {
      if (requestOrigin && loopbackOrigin && requestOrigin !== loopbackOrigin) {
        sendJson(res, 403, { error: 'Forbidden origin' }, loopbackOrigin);
        return;
      }

      const contentLength = Number(req.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
        sendJson(res, 413, { error: 'Payload too large' }, loopbackOrigin);
        req.resume();
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      let aborted = false;

      req.on('data', (chunk) => {
        if (aborted) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBodyBytes) {
          aborted = true;
          sendJson(res, 413, { error: 'Payload too large' }, loopbackOrigin);
          req.resume();
          return;
        }
        chunks.push(buf);
      });

      req.on('end', () => {
        if (aborted) return;
        try {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const data = JSON.parse(rawBody || '{}');
          const providedNonce = (typeof data.nonce === 'string' && data.nonce) || req.headers['x-dtunes-auth-nonce'];
          if (!consumeNonce(providedNonce)) {
            sendJson(res, 403, { error: 'Invalid or missing auth nonce' }, loopbackOrigin);
            return;
          }

          if (data.access_token && data.refresh_token) {
            onSession(data);
          } else if (data.code) {
            onCode(data.code);
          }

          sendJson(res, 200, { ok: true }, loopbackOrigin);
        } catch (err) {
          sendJson(res, 400, { error: err.message }, loopbackOrigin);
        }
      });
      return;
    }

    res.writeHead(404);
    res.end();
  }

  function start() {
    if (server && boundPort !== null) {
      return Promise.resolve({
        port: boundPort,
        origin: getOrigin(),
        callbackUrl: getCallbackUrl(),
        server
      });
    }
    if (startPromise) return startPromise;

    startPromise = new Promise((resolve, reject) => {
      const candidateServer = http.createServer(handleRequest);
      server = candidateServer;
      let fallbackAttempted = false;

      const onListening = () => {
        candidateServer.removeListener('error', onStartupError);
        const addr = candidateServer.address();
        boundPort = addr && typeof addr === 'object' ? addr.port : preferredPort;
        logger.log(`[Auth Server] Listening on ${getCallbackUrl()}`);

        candidateServer.on('error', (runtimeErr) => {
          logger.warn('[Auth Server] Runtime error:', runtimeErr.message);
        });

        resolve({
          port: boundPort,
          origin: getOrigin(),
          callbackUrl: getCallbackUrl(),
          server: candidateServer
        });
      };

      const onStartupError = (err) => {
        if (err && err.code === 'EADDRINUSE' && !fallbackAttempted && preferredPort !== 0) {
          fallbackAttempted = true;
          logger.warn(`[Auth Server] Port ${preferredPort} in use, falling back to ephemeral loopback port`);
          try {
            candidateServer.listen(0, host);
            return;
          } catch (retryErr) {
            err = retryErr;
          }
        }

        candidateServer.removeListener('listening', onListening);
        candidateServer.removeListener('error', onStartupError);
        logger.warn('[Auth Server] Fatal bind error:', err ? err.message : 'unknown');
        try { candidateServer.close(); } catch (_) {}
        server = null;
        boundPort = null;
        startPromise = null;
        reject(err);
      };

      candidateServer.once('listening', onListening);
      candidateServer.on('error', onStartupError);

      try {
        candidateServer.listen(preferredPort, host);
      } catch (syncErr) {
        onStartupError(syncErr);
      }
    });

    return startPromise;
  }

  function stop() {
    const active = server;
    server = null;
    boundPort = null;
    startPromise = null;
    pendingNonces.clear();
    if (!active) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        active.close(() => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  return {
    start,
    stop,
    getPort: () => boundPort,
    getOrigin,
    getCallbackUrl,
    getServer: () => server
  };
}

module.exports = {
  DEFAULT_AUTH_PORT,
  MAX_TOKEN_BODY_BYTES,
  createAuthLoopbackServer
};

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const shareService = require('../lib/shareService');

const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function startServer(extraEnv = {}) {
  return getFreePort().then((port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        SUPABASE_SERVICE_ROLE_KEY: '',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`Server startup timeout. stderr: ${stderr}`));
      }
    }, 8000);

    child.stdout.on('data', (chunk) => {
      if (!settled && String(chunk).includes('listening on')) {
        settled = true;
        clearTimeout(timeout);
        resolve({
          port,
          stop: () => new Promise((done) => {
            if (child.exitCode !== null || child.killed) return done();
            child.once('exit', () => done());
            child.kill('SIGTERM');
          }),
        });
      }
    });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`Server exited early (${code}). stderr: ${stderr}`));
      }
    });
  }));
}

function httpRequest(port, method, reqPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers,
    };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        agent: false,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('shareService generates cryptographically random URL-safe tokens and validates format', () => {
  const tokens = new Set();
  for (let i = 0; i < 50; i += 1) {
    const tok = shareService.generateShareToken();
    assert.equal(shareService.isValidShareToken(tok), true, `Token "${tok}" must match format`);
    assert.ok(tok.length >= 16, 'Token must have sufficient entropy length');
    tokens.add(tok);
  }
  assert.equal(tokens.size, 50, 'All generated tokens must be unique');

  assert.equal(shareService.isValidShareToken(''), false);
  assert.equal(shareService.isValidShareToken('short'), false);
  assert.equal(shareService.isValidShareToken('../etc/passwd'), false);
  assert.equal(shareService.isValidShareToken('bad token with spaces'), false);
});

test('shareService sanitizes shared tracks and strips private/stream fields', () => {
  const tracks = shareService.sanitizeTrackList([
    {
      id: 'jiosaavn://trk_1',
      name: 'Midnight Horizon',
      artist: 'Kavinsky',
      album: 'OutRun',
      img: 'https://c.saavncdn.com/123/art.jpg',
      url: 'https://aac.saavncdn.com/secret-stream.mp4',
      downloadUrl: 'https://aac.saavncdn.com/dl.mp4',
      user_id: 'private-user-uuid',
      email: 'private@example.com',
      duration: 222,
      year: '2024',
    },
    {
      id: 'trk_1', // duplicate should be deduplicated
      name: 'Duplicate',
      artist: 'Kavinsky',
    },
    {
      id: 'invalid id with spaces',
      name: 'Should Drop',
    },
  ]);

  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0], {
    id: 'trk_1',
    name: 'Midnight Horizon',
    artist: 'Kavinsky',
    album: 'OutRun',
    img: 'https://c.saavncdn.com/123/art.jpg',
    duration: 222,
    year: '2024',
  });
  assert.equal('url' in tracks[0], false);
  assert.equal('downloadUrl' in tracks[0], false);
  assert.equal('user_id' in tracks[0], false);
  assert.equal('email' in tracks[0], false);
});

test('HTTP share API: playlist create/reuse, public toggle, revocation, Daily Mix snapshots, and rate limiting', async () => {
  const srv = await startServer({ SHARE_RESOLVE_RATE_LIMIT_MAX: '5' });
  try {
    const sampleTracks = [
      {
        id: 'track_a1',
        name: 'Midnight Horizon',
        artist: 'Kavinsky',
        img: 'https://c.saavncdn.com/001/cover.jpg',
        duration: 222,
      },
      {
        id: 'track_a2',
        name: 'Neon Highway',
        artist: 'Timecop1983',
        img: 'https://c.saavncdn.com/002/cover.jpg',
        duration: 255,
      },
    ];

    // 1. Create playlist share
    const created = await httpRequest(srv.port, 'POST', '/api/share/playlist', {
      playlistName: 'Late Night Drive',
      style: { color: 'sky', icon: 'music' },
      tracks: sampleTracks,
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.ok, true);
    assert.ok(shareService.isValidShareToken(created.json.token));
    assert.equal(created.json.path, `/playlist/${created.json.token}`);
    assert.ok(created.json.ownerSecret, 'Guest share must return ownerSecret for revocation');

    const { token, ownerSecret } = created.json;

    // 2. Reuse token on repeated share call
    const reused = await httpRequest(srv.port, 'POST', '/api/share/playlist', {
      playlistName: 'Late Night Drive',
      token,
      ownerSecret,
      tracks: sampleTracks,
    });
    assert.equal(reused.status, 200);
    assert.equal(reused.json.token, token, 'Repeated share must reuse existing token');

    // 3. Public resolution returns tracks and no private fields
    const resolved = await httpRequest(srv.port, 'GET', `/api/share/playlist/${token}`);
    assert.equal(resolved.status, 200);
    assert.equal(resolved.json.ok, true);
    assert.equal(resolved.json.name, 'Late Night Drive');
    assert.equal(resolved.json.tracks.length, 2);
    assert.equal('ownerSecret' in resolved.json, false);
    assert.equal('ownerSecretHash' in resolved.json, false);
    assert.equal('userId' in resolved.json, false);
    assert.equal('user_id' in resolved.json, false);

    // 4. Unauthorized revoke must be rejected with 403
    const badRevoke = await httpRequest(srv.port, 'POST', '/api/share/playlist/update', {
      token,
      revoke: true,
      ownerSecret: 'wrong-secret-value-12345',
    });
    assert.equal(badRevoke.status, 403);

    // 5. Pause (disable) public link -> GET returns 404 unavailable
    const paused = await httpRequest(srv.port, 'POST', '/api/share/playlist/update', {
      token,
      enabled: false,
      ownerSecret,
    });
    assert.equal(paused.status, 200);
    assert.equal(paused.json.shareEnabled, false);

    const afterPause = await httpRequest(srv.port, 'GET', `/api/share/playlist/${token}`);
    assert.equal(afterPause.status, 404);
    assert.equal(afterPause.json.unavailable, true);

    // 6. Re-enable -> GET returns 200 again
    const resumed = await httpRequest(srv.port, 'POST', '/api/share/playlist/update', {
      token,
      enabled: true,
      ownerSecret,
    });
    assert.equal(resumed.status, 200);
    const afterResume = await httpRequest(srv.port, 'GET', `/api/share/playlist/${token}`);
    assert.equal(afterResume.status, 200);

    // 7. Revoke -> GET returns 404 unavailable permanently
    const revoked = await httpRequest(srv.port, 'POST', '/api/share/playlist/update', {
      token,
      revoke: true,
      ownerSecret,
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.json.revoked, true);

    const afterRevoke = await httpRequest(srv.port, 'GET', `/api/share/playlist/${token}`);
    assert.equal(afterRevoke.status, 404);
    assert.equal(afterRevoke.json.unavailable, true);

    // 8. Daily Mix frozen snapshot creation & resolution
    const mixCreated = await httpRequest(srv.port, 'POST', '/api/share/mix', {
      title: 'Daily Mix 1',
      subtitle: 'Synthwave & Chill',
      tracks: sampleTracks,
    });
    assert.equal(mixCreated.status, 200);
    assert.equal(mixCreated.json.ok, true);
    assert.ok(shareService.isValidShareToken(mixCreated.json.token));
    assert.equal(mixCreated.json.path, `/mix/${mixCreated.json.token}`);

    const mixResolved = await httpRequest(srv.port, 'GET', `/api/share/mix/${mixCreated.json.token}`);
    assert.equal(mixResolved.status, 200);
    assert.equal(mixResolved.json.title, 'Daily Mix 1');
    assert.equal(mixResolved.json.tracks.length, 2);

    // 9. Rate limit exceeded (we configured SHARE_RESOLVE_RATE_LIMIT_MAX=5; 5 GETs already ran)
    const limited = await httpRequest(srv.port, 'GET', `/api/share/mix/${mixCreated.json.token}`);
    assert.equal(limited.status, 429, 'Public share endpoint must enforce rate limits');
    assert.ok(limited.headers['retry-after'], '429 response must include Retry-After header');
  } finally {
    await srv.stop();
  }
});

test('Server SPA fallback serves allowlisted entity routes with 200 and keeps traversal/unknown paths blocked', async () => {
  const srv = await startServer();
  try {
    const allowedEntityPaths = [
      '/playlist/k9x4m2p8a1b2c3d4',
      '/mix/m8z1y2x3w4v5u6t7',
      '/song/track_12345',
      '/album/alb-9876',
      '/artist/art_456',
    ];

    for (const route of allowedEntityPaths) {
      const res = await httpRequest(srv.port, 'GET', route);
      assert.equal(res.status, 200, `Expected 200 for ${route}, got ${res.status}`);
      assert.match(res.headers['content-type'] || '', /text\/html/i);
      assert.equal(res.headers['cache-control'], 'no-cache');
      assert.ok(res.headers['content-security-policy'], `${route} must preserve strict CSP header`);
      assert.ok(res.text.includes('<base href="/">'), `${route} HTML must include <base href="/">`);
    }

    const blockedPaths = [
      '/playlist/..%2fserver.js',
      '/playlist/a/b/c',
      '/song/.env',
      '/album/..',
      '/artist/.git',
      '/unknown-prefix/abc12345',
      '/server.js',
    ];

    for (const route of blockedPaths) {
      const res = await httpRequest(srv.port, 'GET', route);
      assert.ok(
        res.status === 400 || res.status === 403 || res.status === 404,
        `Expected 400/403/404 for ${route}, got ${res.status}`
      );
    }
  } finally {
    await srv.stop();
  }
});

test('UI wiring: Share controls, Copy Link menu entries, Share modal, CSP handlers, and History API routing are present', () => {
  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  const cspHandlers = fs.readFileSync(path.join(REPO_ROOT, 'src/js/csp-handlers.js'), 'utf8');
  const aiHub = fs.readFileSync(path.join(REPO_ROOT, 'src/js/ai-hub.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/main.js'), 'utf8');
  const uiJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/ui.js'), 'utf8');
  const shareJs = fs.readFileSync(path.join(REPO_ROOT, 'src/js/share.js'), 'utf8');
  const vercelJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'vercel.json'), 'utf8'));

  // Detail headers & context menus
  assert.ok(indexHtml.includes('id="playlist-btn-share"'), '#view-playlist must include Share button');
  assert.ok(indexHtml.includes('id="album-share-btn"'), '#view-album must include Share button');
  assert.ok(indexHtml.includes('id="artist-share-btn"'), '#view-artist must include Share button');
  assert.ok(indexHtml.includes('id="cm-copy-link"'), 'Song context menu must include Copy Link');
  assert.ok(indexHtml.includes('id="cm-pl-copy-link"'), 'Playlist context menu must include Copy Link');
  assert.ok(indexHtml.includes('id="share-modal"'), 'Share modal must exist');
  assert.ok(indexHtml.includes('id="share-public-toggle"'), 'Share modal must include Public link toggle');
  assert.ok(indexHtml.includes('id="share-revoke-btn"'), 'Share modal must include Revoke link action');
  assert.ok(indexHtml.includes('id="playlist-unavailable-state"'), 'Playlist view must include unavailable state');
  assert.ok(indexHtml.includes('id="playlist-btn-save-shared"'), 'Playlist view must include Save to Library button');
  assert.ok(indexHtml.includes('id="view-song"'), 'Song deep-link view must exist');

  // Daily Mix share button
  assert.ok(aiHub.includes('data-action="aiHome.shareMix"'), 'Daily Mix header must include delegated Share button');

  // Delegated CSP handlers
  for (const action of [
    'shareManager.openPlaylistShareModal',
    'shareManager.copyModalLink',
    'shareManager.togglePublicLink',
    'shareManager.revokePlaylistLink',
    'shareManager.shareActiveAlbum',
    'shareManager.shareActiveArtist',
    'shareManager.shareActiveSong',
    'aiHome.shareMix',
    'ui.saveSharedCollectionToLibrary',
  ]) {
    assert.ok(cspHandlers.includes(`case '${action}':`), `csp-handlers.js must handle ${action}`);
  }

  // Native share + clipboard fallback
  assert.ok(shareJs.includes('navigator.share'), 'share.js must support navigator.share');
  assert.ok(shareJs.includes('navigator.clipboard.writeText'), 'share.js must fall back to navigator.clipboard.writeText');

  // History API deep-link routing & popstate
  assert.ok(mainJs.includes("window.addEventListener('popstate'"), 'main.js must listen for popstate');
  assert.ok(uiJs.includes('window.history.pushState'), 'ui.js must update History API state');
  assert.ok(uiJs.includes('openSharedPlaylist:'), 'ui.js must implement openSharedPlaylist');
  assert.ok(uiJs.includes('openSharedMix:'), 'ui.js must implement openSharedMix');
  assert.ok(uiJs.includes('openSharedSong:'), 'ui.js must implement openSharedSong');

  // Vercel rewrites
  const rewriteSources = new Set((vercelJson.rewrites || []).map((r) => r.source));
  for (const src of ['/playlist/:token', '/mix/:token', '/song/:id', '/album/:id', '/artist/:id']) {
    assert.ok(rewriteSources.has(src), `vercel.json must rewrite ${src} to /index.html`);
  }
});

test('shareService.authenticateOptionalUser: handles real verifySupabaseJwt string return value and backward-compatible object stubs', async () => {
  const USER_ID = '11111111-1111-1111-1111-111111111111';
  const VALID_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExIn0.sig_valid_token_12345';

  // 1. Real verifySupabaseJwt with mocked fetch returning { id }
  const verifiedId = await shareService.authenticateOptionalUser(
    { headers: { authorization: `Bearer ${VALID_JWT}` } },
    {
      supabaseUrl: 'https://mock.supabase.local',
      fetch: async (url, init) => {
        assert.equal(url, 'https://mock.supabase.local/auth/v1/user');
        assert.equal(init.headers.Authorization, `Bearer ${VALID_JWT}`);
        return { ok: true, json: async () => ({ id: USER_ID }) };
      },
    }
  );
  assert.equal(verifiedId, USER_ID);

  // 2. Rejected/expired token returns null cleanly
  const rejectedId = await shareService.authenticateOptionalUser(
    { headers: { authorization: `Bearer ${VALID_JWT}` } },
    {
      supabaseUrl: 'https://mock.supabase.local',
      fetch: async () => ({ ok: false, status: 401, json: async () => ({ message: 'Invalid JWT' }) }),
    }
  );
  assert.equal(rejectedId, null);

  // 3. Injected deps.verifyJwt returning string, { valid, userId }, anonymous, or empty
  assert.equal(
    await shareService.authenticateOptionalUser({ headers: { authorization: 'Bearer tok' } }, { verifyJwt: async () => USER_ID }),
    USER_ID
  );
  assert.equal(
    await shareService.authenticateOptionalUser({ headers: { authorization: 'Bearer tok' } }, { verifyJwt: async () => ({ valid: true, userId: USER_ID }) }),
    USER_ID
  );
  assert.equal(
    await shareService.authenticateOptionalUser({ headers: { authorization: 'Bearer tok' } }, { verifyJwt: async () => 'anonymous' }),
    null
  );
  assert.equal(
    await shareService.authenticateOptionalUser({ headers: { authorization: 'Bearer tok' } }, { verifyJwt: async () => '' }),
    null
  );
});

test('HTTP share API: authenticated Bearer JWT binds created_by on POST /api/share/playlist and allows revocation via PATCH without ownerSecret', async () => {
  const USER_ID = '11111111-1111-4111-8111-111111111111';
  const VALID_JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMTExIn0.sig_valid_token_99999';
  const storedRows = [];

  const mockSupabase = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;

    if (req.method === 'GET' && reqUrl.pathname === '/auth/v1/user') {
      if (req.headers.authorization === `Bearer ${VALID_JWT}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: USER_ID }));
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/rest/v1/dtunes_playlists') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/rest/v1/dtunes_shared_mixes') {
      storedRows.push(parsedBody);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify([parsedBody]));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/rest/v1/dtunes_shared_mixes') {
      const tokenFilter = reqUrl.searchParams.get('token') || '';
      const tokenVal = tokenFilter.replace(/^eq\./, '');
      const matches = storedRows.filter((r) => r.token === tokenVal);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(matches));
      return;
    }

    if (req.method === 'PATCH' && reqUrl.pathname === '/rest/v1/dtunes_shared_mixes') {
      const tokenFilter = reqUrl.searchParams.get('token') || '';
      const tokenVal = tokenFilter.replace(/^eq\./, '');
      const row = storedRows.find((r) => r.token === tokenVal);
      if (row && parsedBody) Object.assign(row, parsedBody);
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockSupabase.listen(0, '127.0.0.1', resolve));
  const mockPort = mockSupabase.address().port;

  const srv = await startServer({
    SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  });

  try {
    const createRes = await httpRequest(
      srv.port,
      'POST',
      '/api/share/playlist',
      {
        playlistName: 'Road Trip',
        tracks: [{ id: 'trk_1', name: 'Song One', artist: 'Artist One' }],
      },
      { Authorization: `Bearer ${VALID_JWT}` }
    );
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.ok, true);
    assert.equal(storedRows.length, 1);
    assert.equal(storedRows[0].created_by, USER_ID, 'Authenticated share must persist created_by');

    const ownedToken = createRes.json.token;

    const revokeRes = await httpRequest(
      srv.port,
      'PATCH',
      '/api/share/playlist',
      { token: ownedToken, revoke: true },
      { Authorization: `Bearer ${VALID_JWT}` }
    );
    assert.equal(revokeRes.status, 200, 'Authenticated owner must be able to revoke share via Bearer JWT without ownerSecret');
    assert.equal(revokeRes.json.revoked, true);
    assert.equal(storedRows[0].revoked, true);
  } finally {
    await srv.stop();
    await new Promise((resolve) => mockSupabase.close(resolve));
  }
});

test('HTTP share API: sanitizes style.color and drops CSS url(...) payloads on playlist and mix shares', async () => {
  const srv = await startServer();
  try {
    const probeColor = 'url(https://example.invalid/css-probe)';
    const created = await httpRequest(srv.port, 'POST', '/api/share/playlist', {
      playlistName: 'Test Style',
      style: { color: probeColor, bg: probeColor, accent: '#0EA5E9', shape: 'Star', icon: 'Headphones', gradient: 'url(https://evil.test)' },
      tracks: [{ id: 'test123', name: 'Test Track', artist: 'Test Artist' }],
    });
    assert.equal(created.status, 200);
    const fetched = await httpRequest(srv.port, 'GET', `/api/share/playlist/${created.json.token}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.style.color, undefined);
    assert.equal(fetched.json.style.bg, undefined);
    assert.equal(fetched.json.style.gradient, undefined);
    assert.equal(fetched.json.style.accent, '#0ea5e9');
    assert.equal(fetched.json.style.shape, 'Star');
    assert.equal(fetched.json.style.icon, 'Headphones');

    const mixCreated = await httpRequest(srv.port, 'POST', '/api/share/mix', {
      title: 'Probe Mix',
      style: { color: probeColor },
      tracks: [{ id: 'test123', name: 'Test Track', artist: 'Test Artist' }],
    });
    assert.equal(mixCreated.status, 200);
    const mixFetched = await httpRequest(srv.port, 'GET', `/api/share/mix/${mixCreated.json.token}`);
    assert.equal(mixFetched.status, 200);
    assert.equal(mixFetched.json.style.color, undefined);
  } finally {
    await srv.stop();
  }
});


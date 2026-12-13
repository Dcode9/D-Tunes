'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const { createAuthLoopbackServer, MAX_TOKEN_BODY_BYTES } = require('../lib/authLoopback');
const { AsyncMutex, readOfflineIndex, writeOfflineIndex } = require('../lib/offlineIndex');
const winVolume = require('../winVolume');

function httpRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function createMockChildProcess() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.written = [];
  child.stdin = {
    write: (data) => {
      child.written.push(data);
      return true;
    }
  };
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  return child;
}

test('Requirement 1 & Guardrails: preload.js and main.js sign-out IPC hardening', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');

  assert.doesNotMatch(preloadSrc, /patchAuthHooks/, 'preload.js must not define or call patchAuthHooks');
  assert.doesNotMatch(preloadSrc, /setInterval\s*\(/, 'preload.js must not register polling intervals');
  assert.doesNotMatch(preloadSrc, /window\.isDTunesDesktop\s*=/, 'preload.js must not assign isolated window.isDTunesDesktop');
  assert.match(preloadSrc, /clearStorageAndLogout:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(['"]app-clear-storage-and-logout['"]\)/);
  assert.match(preloadSrc, /getAuthCallbackUrl:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(['"]app-get-auth-callback-url['"]\)/);

  // Guardrails: contextIsolation & nodeIntegration & service-worker cache preservation
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /ipcMain\.handle\(['"]app-clear-storage-and-logout['"]/);
  assert.match(mainSrc, /storages:\s*\['cookies',\s*'localstorage',\s*'indexdb',\s*'websql'\]/);
  assert.match(mainSrc, /clearAuthCache\(\)/);
});

test('Requirement 1 & 3 (renderer): dverseClient signOut invokes clearStorageAndLogout and signInWithGoogle uses dynamic callback URL', async () => {
  const dverseSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'dverseClient.js'), 'utf8');

  let clearLogoutCalls = 0;
  let capturedRedirectTo = null;
  let openedExternalUrl = null;

  const mockSupabaseClient = {
    auth: {
      signInWithOAuth: async ({ options }) => {
        capturedRedirectTo = options.redirectTo;
        return { data: { url: `https://example.supabase.co/auth/v1/authorize?redirect_to=${encodeURIComponent(options.redirectTo)}` }, error: null };
      },
      signOut: async () => ({ error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    }
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    TextEncoder,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
      clear() { this._m.clear(); }
    },
    sessionStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
      clear() { this._m.clear(); }
    },
    document: {
      cookie: '',
      createElement: () => ({ style: {}, setAttribute() {}, addEventListener() {} }),
      head: { appendChild() {} },
      body: { appendChild() {} }
    },
    navigator: { onLine: true },
    window: {
      location: { origin: 'https://tunes.d-verse.in', pathname: '/', href: 'https://tunes.d-verse.in/', search: '', hash: '', hostname: 'tunes.d-verse.in' },
      history: { replaceState() {} },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      supabase: { createClient: () => mockSupabaseClient },
      electronAPI: {
        isDesktopApp: true,
        getAuthCallbackUrl: async () => 'http://127.0.0.1:51234/callback',
        openExternalUrl: async (u) => { openedExternalUrl = u; return { ok: true }; },
        clearStorageAndLogout: async () => { clearLogoutCalls += 1; return { ok: true }; }
      }
    }
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox.window;

  vm.runInNewContext(dverseSrc, sandbox);
  const dverse = sandbox.window.dverse;
  assert.ok(dverse, 'window.dverse must be exposed');

  await dverse.signInWithGoogle();
  assert.equal(capturedRedirectTo, 'http://127.0.0.1:51234/callback');
  assert.ok(openedExternalUrl && openedExternalUrl.includes('51234'));

  await dverse.signOut();
  assert.equal(clearLogoutCalls, 1, 'signOut must invoke window.electronAPI.clearStorageAndLogout()');
});

test('Requirement 2: ensureWindowsAppIdentity uses shell.writeShortcutLink without PowerShell', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const fnMatch = mainSrc.match(/function ensureWindowsAppIdentity\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'ensureWindowsAppIdentity function must exist');
  const fnBody = fnMatch[0];

  assert.match(fnBody, /shell\.writeShortcutLink\(/);
  assert.match(fnBody, /target:\s*exePath/);
  assert.match(fnBody, /cwd:\s*path\.dirname\(exePath\)/);
  assert.match(fnBody, /icon:/);
  assert.match(fnBody, /description:/);
  assert.match(fnBody, /appUserModelId:\s*['"]DhairyaShah\.DTunes['"]/);
  assert.doesNotMatch(fnBody, /powershell/i, 'Must not spawn PowerShell');
  assert.doesNotMatch(fnBody, /cp\.exec/, 'Must not call cp.exec');
});

test('Requirement 3: authLoopback falls back to an ephemeral port on EADDRINUSE and resets on fatal error', async () => {
  // Occupy a port on 127.0.0.1
  const blocker = http.createServer((_req, res) => res.end('busy'));
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const busyPort = blocker.address().port;

  const loopback = createAuthLoopbackServer({
    preferredPort: busyPort,
    logger: { log() {}, warn() {} }
  });

  try {
    const info = await loopback.start();
    assert.notEqual(info.port, busyPort, 'Should fall back to a different port when preferred port is busy');
    assert.ok(info.port > 0);
    assert.equal(info.callbackUrl, `http://127.0.0.1:${info.port}/callback`);
    assert.equal(loopback.getCallbackUrl(), info.callbackUrl);
  } finally {
    await loopback.stop();
    await new Promise((resolve) => blocker.close(resolve));
  }

  // Fatal bind error (invalid host) resets internal state to null
  const badLoopback = createAuthLoopbackServer({
    host: '256.256.256.256',
    preferredPort: 0,
    logger: { log() {}, warn() {} }
  });
  await assert.rejects(() => badLoopback.start());
  assert.equal(badLoopback.getServer(), null, 'Server reference must reset to null on fatal error');
  assert.equal(badLoopback.getPort(), null, 'Port must reset to null on fatal error');
});

test('Requirement 4: POST /token enforces single-use nonce, loopback Origin, 16 KB cap, and drops PNA header', async () => {
  const receivedSessions = [];
  const receivedCodes = [];

  const loopback = createAuthLoopbackServer({
    preferredPort: 0,
    onSession: (s) => receivedSessions.push(s),
    onCode: (c) => receivedCodes.push(c),
    logger: { log() {}, warn() {} }
  });

  const info = await loopback.start();
  try {
    // 1. Fetch /callback to obtain the embedded single-use nonce
    const cbRes = await httpRequest({ port: info.port, method: 'GET', path: '/callback' });
    assert.equal(cbRes.statusCode, 200);
    assert.equal(cbRes.headers['access-control-allow-private-network'], undefined);
    assert.equal(cbRes.headers['access-control-allow-origin'], info.origin);
    const nonceMatch = cbRes.body.match(/const tokenNonce = "([a-f0-9]+)"/);
    assert.ok(nonceMatch && nonceMatch[1].length >= 32, 'Callback HTML must embed cryptographic nonce');
    const validNonce = nonceMatch[1];

    // 2. Reject missing nonce with 403
    const missingNonceRes = await httpRequest({
      port: info.port,
      method: 'POST',
      path: '/token',
      headers: {
        'Content-Type': 'application/json',
        'Origin': info.origin
      },
      body: JSON.stringify({ access_token: 'atk', refresh_token: 'rtk' })
    });
    assert.equal(missingNonceRes.statusCode, 403);
    assert.equal(missingNonceRes.headers['access-control-allow-private-network'], undefined);
    assert.equal(receivedSessions.length, 0);

    // 3. Reject foreign origin with 403 even with valid nonce
    const foreignOriginRes = await httpRequest({
      port: info.port,
      method: 'POST',
      path: '/token',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'https://evil.example'
      },
      body: JSON.stringify({ nonce: validNonce, access_token: 'atk', refresh_token: 'rtk' })
    });
    assert.equal(foreignOriginRes.statusCode, 403);
    assert.equal(receivedSessions.length, 0);

    // 4. Reject oversized (>16 KB) body with 413
    const oversizedBody = JSON.stringify({
      nonce: validNonce,
      access_token: 'a'.repeat(MAX_TOKEN_BODY_BYTES + 256),
      refresh_token: 'rtk'
    });
    const oversizedRes = await httpRequest({
      port: info.port,
      method: 'POST',
      path: '/token',
      headers: {
        'Content-Type': 'application/json',
        'Origin': info.origin
      },
      body: oversizedBody
    });
    assert.equal(oversizedRes.statusCode, 413);
    assert.equal(receivedSessions.length, 0);

    // 5. Accept valid loopback request with valid single-use nonce
    const okRes = await httpRequest({
      port: info.port,
      method: 'POST',
      path: '/token',
      headers: {
        'Content-Type': 'application/json',
        'Origin': info.origin
      },
      body: JSON.stringify({ nonce: validNonce, access_token: 'atk-valid', refresh_token: 'rtk-valid' })
    });
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.headers['access-control-allow-origin'], info.origin);
    assert.equal(okRes.headers['access-control-allow-private-network'], undefined);
    assert.equal(receivedSessions.length, 1);
    assert.equal(receivedSessions[0].access_token, 'atk-valid');

    // 6. Replay of the same nonce must be rejected with 403
    const replayRes = await httpRequest({
      port: info.port,
      method: 'POST',
      path: '/token',
      headers: {
        'Content-Type': 'application/json',
        'Origin': info.origin
      },
      body: JSON.stringify({ nonce: validNonce, access_token: 'atk-replay', refresh_token: 'rtk-replay' })
    });
    assert.equal(replayRes.statusCode, 403);
    assert.equal(receivedSessions.length, 1);
  } finally {
    await loopback.stop();
  }
});

test('Requirement 5: winVolume.js request-ID protocol handles SET_ERR, timeouts, worker exit, and worker error cleanly', async () => {
  const { WinVolumeManager } = winVolume;
  assert.equal(typeof WinVolumeManager, 'function');

  // Scenario A: SET_ERR does not desynchronize pending GET, and timed-out GET is removed by ID
  const mgr = new WinVolumeManager();
  const child = createMockChildProcess();
  mgr._attachChild(child);
  child.stdout.emit('data', 'VOLREADY\n');
  assert.equal(mgr.ready, true);

  mgr.setVolume(0.5);
  const setMatch = child.written[0].match(/^SET (\d+) 0\.5\n$/);
  assert.ok(setMatch, `Expected SET <id> 0.5, got: ${child.written[0]}`);
  const setId = setMatch[1];

  const get1Promise = mgr.getVolume(60);
  const get1Match = child.written[1].match(/^GET (\d+)\n$/);
  assert.ok(get1Match);
  const get1Id = get1Match[1];

  // Simulate SET_ERR before GET_OK — must NOT resolve or shift get1!
  child.stdout.emit('data', `SET_ERR ${setId}\n`);
  assert.equal(mgr.pendingGets.has(get1Id), true, 'SET_ERR must not touch pendingGets');

  // Let get1 time out; entry must be removed from pendingGets
  const timedOutVal = await get1Promise;
  assert.equal(timedOutVal, 0.5);
  assert.equal(mgr.pendingGets.size, 0, 'Timed-out getVolume entry must be removed by ID');

  // Late response for timed-out get1 must not poison get2
  const get2Promise = mgr.getVolume(500);
  const get2Match = child.written[2].match(/^GET (\d+)\n$/);
  assert.ok(get2Match);
  const get2Id = get2Match[1];

  child.stdout.emit('data', `GET_OK ${get1Id} 0.12\n`);
  assert.equal(mgr.pendingGets.has(get2Id), true, 'Late response for old ID must not resolve new ID');
  child.stdout.emit('data', `GET_OK ${get2Id} 0.82\n`);
  assert.equal(await get2Promise, 0.82);
  assert.equal(mgr.pendingGets.size, 0);

  // Scenario B: Worker exit drains pendingGets and waiters with no stranded promises
  const pendingBeforeExit = mgr.getVolume(5000);
  assert.equal(mgr.pendingGets.size, 1);
  child.emit('exit', 1);
  assert.equal(await pendingBeforeExit, 0.82);
  assert.equal(mgr.pendingGets.size, 0);
  assert.equal(mgr.waiters.length, 0);

  // Scenario C: Worker error drains waiters and pendingGets
  const mgr2 = new WinVolumeManager();
  const child2 = createMockChildProcess();
  mgr2._attachChild(child2);
  let waiterResult = null;
  const waiterPromise = new Promise((resolve) => {
    mgr2.whenReady(5000, (ok) => {
      waiterResult = ok;
      resolve(ok);
    });
  });
  child2.emit('error', new Error('spawn ENOENT'));
  assert.equal(await waiterPromise, false);
  assert.equal(waiterResult, false);
  assert.equal(mgr2.waiters.length, 0);
});

test('Requirement 6: DTunesAudio protects endpoint under syncRoot, refreshes on device change, and desktop.js falls back to HTML audio volume', () => {
  const psScript = winVolume.PS_SCRIPT;
  assert.match(psScript, /static string endpointId = null;/);
  assert.match(psScript, /Marshal\.ReleaseComObject\(/);
  assert.match(psScript, /device\.GetId\(out curId\)/);
  assert.match(psScript, /curId == endpointId/);
  assert.match(psScript, /ResetEndpoint\(\)/);
  assert.match(psScript, /GET_OK \$reqId/);
  assert.match(psScript, /GET_ERR \$reqId/);
  assert.match(psScript, /SET_OK \$reqId/);
  assert.match(psScript, /SET_ERR \$reqId/);

  // Verify desktop.js applyVolume uses HTML audio volume when system volume is unavailable
  const desktopSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'desktop.js'), 'utf8');
  assert.match(desktopSrc, /if\s*\(isDesktop\s*&&\s*systemVolumeEnabled\s*&&\s*api\s*&&\s*api\.setSystemVolume\)/);

  const audioElem = { volume: 1 };
  const sliderElem = { value: 1, addEventListener() {} };
  let systemSetCalls = 0;

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    navigator: { onLine: true },
    location: { protocol: 'https:', hostname: 'tunes.d-verse.in' },
    document: {
      readyState: 'loading',
      getElementById: (id) => (id === 'audio-el' ? audioElem : (id === 'volume-slider' ? sliderElem : null)),
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => []
    },
    window: {
      electronAPI: {
        isDesktopApp: true,
        setSystemVolume: () => { systemSetCalls += 1; },
        getSystemVolume: async () => null
      },
      addEventListener() {},
      dispatchEvent() {}
    }
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox.window;

  vm.runInNewContext(desktopSrc, sandbox);
  // Before system volume is available (systemVolumeEnabled === false), applyVolume controls HTML audio volume
  sandbox.window.dtunesApplyVolume(0.35, false);
  assert.equal(audioElem.volume, 0.35, 'Must control HTML audio volume when system volume is unavailable');
  assert.equal(sliderElem.value, 0.35);
  assert.equal(systemSetCalls, 0);
});

test('Requirement 7: offline_index.json serializes concurrent downloads/deletes and recovers from .bak on corruption', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-offline-test-'));
  const indexPath = path.join(tmpDir, 'offline_index.json');
  const backupPath = `${indexPath}.bak`;
  const mediaDir = path.join(tmpDir, 'offline_media');
  fs.mkdirSync(mediaDir, { recursive: true });

  try {
    const mutex = new AsyncMutex();

    const simulateDownload = (id) =>
      mutex.runExclusive(async () => {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 10)));
        const file = `${id}.dtune`;
        fs.writeFileSync(path.join(mediaDir, file), Buffer.from(`audio-${id}`));
        const idx = readOfflineIndex(indexPath);
        idx[id] = { id, file, name: `Track ${id}` };
        writeOfflineIndex(idx, indexPath);
      });

    const simulateDelete = (id) =>
      mutex.runExclusive(async () => {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 10)));
        const idx = readOfflineIndex(indexPath);
        if (idx[id]) {
          const fp = path.join(mediaDir, idx[id].file);
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
          delete idx[id];
          writeOfflineIndex(idx, indexPath);
        }
      });

    // Seed initial tracks
    await Promise.all([simulateDownload('t1'), simulateDownload('t2'), simulateDownload('t3')]);
    // Run parallel downloads and deletes concurrently
    await Promise.all([
      simulateDownload('t4'),
      simulateDelete('t2'),
      simulateDownload('t5'),
      simulateDelete('t1'),
      simulateDownload('t6')
    ]);

    const finalIndex = readOfflineIndex(indexPath);
    assert.deepEqual(Object.keys(finalIndex).sort(), ['t3', 't4', 't5', 't6']);
    assert.equal(fs.existsSync(path.join(mediaDir, 't1.dtune')), false, 'Deleted t1 file must not be orphaned');
    assert.equal(fs.existsSync(path.join(mediaDir, 't2.dtune')), false, 'Deleted t2 file must not be orphaned');
    assert.equal(fs.existsSync(backupPath), true, 'Backup file must exist after updates');

    // Ensure no leftover .tmp files
    const leftoverTmp = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    assert.equal(leftoverTmp.length, 0, 'No leftover .tmp files after atomic rename');

    // Corrupt primary offline_index.json and verify recovery from .bak
    const expectedBackup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    fs.writeFileSync(indexPath, '{corrupted json truncated', 'utf8');
    const recovered = readOfflineIndex(indexPath);
    assert.deepEqual(recovered, expectedBackup, 'Corrupted primary index must recover from offline_index.json.bak');

    // When both primary and backup are missing/corrupt, return {}
    fs.writeFileSync(backupPath, 'not-json', 'utf8');
    assert.deepEqual(readOfflineIndex(indexPath), {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

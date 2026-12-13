'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const ROOT = path.join(__dirname, '..');
const serverHandler = require('../server');
const apiHandler = require('../api/index');
const {
  APP_VERSION,
  redactString,
  stripUrlSensitiveParts,
  redactSensitive,
  validateTelemetryPayload,
  installProcessErrorHandlers,
} = require('../lib/errorLogger');
const {
  startElectronCrashReporter,
  registerElectronProcessHandlers,
  attachRendererCrashHandler,
} = require('../lib/electronCrashGuard');
const { checkVersionParity } = require('../scripts/check-version-parity');

function createMockRes() {
  const headers = {};
  let statusCode = 200;
  let bodyChunks = [];
  const res = {
    headersSent: false,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    writeHead(code, statusMessageOrHeaders, maybeHeaders) {
      statusCode = code;
      const hdrs = typeof statusMessageOrHeaders === 'object' ? statusMessageOrHeaders : maybeHeaders;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[String(k).toLowerCase()] = v;
        }
      }
      res.headersSent = true;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      res.headersSent = true;
    },
    get statusCode() { return statusCode; },
    set statusCode(val) { statusCode = val; },
    get headers() { return headers; },
    get text() { return Buffer.concat(bodyChunks).toString('utf8'); },
    get json() { return JSON.parse(this.text); },
  };
  return res;
}

function createMockReq({ method = 'GET', url = '/', headers = {}, body = undefined, rawBody = undefined, ip = '127.0.0.1' } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', ...headers };
  req.socket = { remoteAddress: ip };
  req.resume = () => {};
  if (body !== undefined) {
    req.body = body;
  } else if (rawBody !== undefined) {
    setImmediate(() => {
      req.emit('data', Buffer.from(rawBody, 'utf8'));
      req.emit('end');
    });
  } else {
    setImmediate(() => {
      req.emit('end');
    });
  }
  return req;
}

function captureConsoleError(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.error = orig; })
    .then((result) => ({ result, lines }));
}

test('GET /api/health returns 200 with status, version, and timestamp on both server.js and api/index.js', async () => {
  for (const handler of [serverHandler, apiHandler]) {
    const req = createMockReq({ method: 'GET', url: '/api/health' });
    const res = createMockRes();
    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store, private');
    const data = res.json;
    assert.equal(data.status, 'ok');
    assert.equal(data.service, 'd-tunes');
    assert.equal(data.version, APP_VERSION);
    assert.ok(typeof data.timestamp === 'string' && !Number.isNaN(Date.parse(data.timestamp)));
  }
});

test('POST /api/telemetry/error accepts valid payloads, strips PII, and logs structured JSON', async () => {
  serverHandler._resetTelemetryRateLimiter();
  const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.c2lnbmF0dXJlMTIzNDU2';
  const payload = {
    type: 'error',
    name: 'TypeError',
    message: `Auth failed for alice@example.com with Bearer secret_oauth_token_123 and ${fakeJwt}`,
    stack: `Error: Boom\n  at https://tunes.d-verse.in/dist/app.min.js?access_token=tok123&dverse_session=sess456:1:1`,
    source: 'https://tunes.d-verse.in/dist/app.min.js?code=oauth_code_999#refresh_token=ref_999',
    url: 'https://tunes.d-verse.in/?dverse_session=xyz#access_token=abc',
    lineno: 42,
    colno: 7,
    context: {
      email: 'alice@example.com',
      authorization: 'Bearer topsecret',
      cookie: 'sb-proj-auth-token=supersecret',
      safeField: 'player-controls',
    },
  };

  const { lines } = await captureConsoleError(async () => {
    const req = createMockReq({
      method: 'POST',
      url: '/api/telemetry/error',
      body: payload,
      ip: '10.0.0.1',
    });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 202);
    assert.deepEqual(res.json, { ok: true });
  });

  assert.equal(lines.length, 1);
  const logged = JSON.parse(lines[0]);
  assert.equal(logged.level, 'error');
  assert.equal(logged.event, 'client_error_telemetry');
  assert.equal(logged.version, APP_VERSION);
  assert.equal(logged.telemetry.context.safeField, 'player-controls');

  // Verify zero PII or tokens leaked anywhere in the serialized log line
  const rawLog = lines[0];
  assert.ok(!rawLog.includes('alice@example.com'), 'Raw email must be stripped');
  assert.ok(!rawLog.includes('secret_oauth_token_123'), 'Bearer token must be stripped');
  assert.ok(!rawLog.includes(fakeJwt), 'JWT must be stripped');
  assert.ok(!rawLog.includes('tok123'), 'access_token query param must be stripped');
  assert.ok(!rawLog.includes('sess456'), 'dverse_session param must be stripped');
  assert.ok(!rawLog.includes('oauth_code_999'), 'OAuth code in source URL must be stripped');
  assert.ok(!rawLog.includes('ref_999'), 'refresh_token in hash must be stripped');
  assert.ok(!rawLog.includes('supersecret'), 'Cookie value must be stripped');
  assert.ok(!rawLog.includes('topsecret'), 'Authorization header must be stripped');
  assert.equal(logged.telemetry.url, 'https://tunes.d-verse.in/');
  assert.equal(logged.telemetry.source, 'https://tunes.d-verse.in/dist/app.min.js');
});

test('POST /api/telemetry/error rejects malformed JSON, missing message, prototype pollution, and oversized bodies', async () => {
  serverHandler._resetTelemetryRateLimiter();

  // 1. Malformed JSON -> 400
  {
    const req = createMockReq({ method: 'POST', url: '/api/telemetry/error', rawBody: '{invalid-json', ip: '10.0.0.2' });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 400);
  }

  // 2. Missing message -> 400
  {
    const req = createMockReq({ method: 'POST', url: '/api/telemetry/error', body: { type: 'error' }, ip: '10.0.0.2' });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 400);
  }

  // 3. Array body -> 400
  {
    const req = createMockReq({ method: 'POST', url: '/api/telemetry/error', body: ['bad'], ip: '10.0.0.2' });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 400);
  }

  // 4. Prototype pollution keys -> 400
  {
    const protoBody = JSON.parse('{"message":"hi","__proto__":{"polluted":true}}');
    const req = createMockReq({ method: 'POST', url: '/api/telemetry/error', body: protoBody, ip: '10.0.0.2' });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(({}).polluted, undefined);
  }

  // 5. Oversized Content-Length -> 413
  {
    const req = createMockReq({
      method: 'POST',
      url: '/api/telemetry/error',
      headers: { 'content-length': String(2 * 1024 * 1024) },
      body: { message: 'big' },
      ip: '10.0.0.2',
    });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 413);
  }

  // 6. Oversized streaming body -> 413
  {
    const huge = JSON.stringify({ message: 'x'.repeat(1024 * 1024 + 100) });
    const req = createMockReq({
      method: 'POST',
      url: '/api/telemetry/error',
      rawBody: huge,
      ip: '10.0.0.2',
    });
    const res = createMockRes();
    await serverHandler(req, res);
    assert.equal(res.statusCode, 413);
  }
});

test('POST /api/telemetry/error enforces per-IP rate limiting with HTTP 429', async () => {
  serverHandler._resetTelemetryRateLimiter();

  const { lines } = await captureConsoleError(async () => {
    for (let i = 0; i < 20; i++) {
      const req = createMockReq({
        method: 'POST',
        url: '/api/telemetry/error',
        body: { message: `error-${i}` },
        ip: '198.51.100.77',
      });
      const res = createMockRes();
      await serverHandler(req, res);
      assert.equal(res.statusCode, 202);
    }

    const req21 = createMockReq({
      method: 'POST',
      url: '/api/telemetry/error',
      body: { message: 'error-21' },
      ip: '198.51.100.77',
    });
    const res21 = createMockRes();
    await serverHandler(req21, res21);
    assert.equal(res21.statusCode, 429);
    assert.ok(Number(res21.headers['retry-after']) >= 1);
  });

  assert.equal(lines.length, 20);
});

test('Unhandled exceptions in server.js and api/index.js write structured JSON logs and return safe 500 response', async () => {
  // Trigger an unhandled exception inside server.js top-level catch (malformed URLs now return 400)
  const { lines: serverLines } = await captureConsoleError(async () => {
    const req = createMockReq({ method: 'GET', url: '/api/health' });
    const res = createMockRes();
    let calls = 0;
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (...args) => {
      calls += 1;
      if (calls === 1) throw new Error('Simulated server handler failure');
      return origWriteHead(...args);
    };
    await serverHandler(req, res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json, { error: 'Internal server error' });
  });

  assert.equal(serverLines.length, 1);
  const parsedServerLog = JSON.parse(serverLines[0]);
  assert.equal(parsedServerLog.level, 'error');
  assert.equal(parsedServerLog.event, 'runtime_error');
  assert.equal(parsedServerLog.context, 'server.handler');
  assert.equal(parsedServerLog.version, APP_VERSION);
  assert.equal(parsedServerLog.error.message, 'Simulated server handler failure');

  // Trigger error inside api/index.js by making res.writeHead throw during server.js handling and its catch block
  const { lines: apiLines } = await captureConsoleError(async () => {
    const req = createMockReq({ method: 'GET', url: '/api/health' });
    const res = createMockRes();
    let calls = 0;
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (...args) => {
      calls += 1;
      if (calls <= 2) throw new Error('Simulated serverless write failure');
      return origWriteHead(...args);
    };
    await apiHandler(req, res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.json, { error: 'Internal server error' });
  });

  assert.ok(apiLines.length >= 1);
  const apiEntry = apiLines.map((l) => JSON.parse(l)).find((e) => e.context === 'api.serverless');
  assert.ok(apiEntry, 'api/index.js must log structured JSON on unhandled exceptions');
  assert.equal(apiEntry.error.message, 'Simulated serverless write failure');
});

test('installProcessErrorHandlers logs structured JSON on uncaughtException and unhandledRejection', () => {
  const mockProcess = new EventEmitter();
  const captured = [];
  installProcessErrorHandlers({
    force: true,
    targetProcess: mockProcess,
    runtime: 'node',
    writer: (line) => captured.push(JSON.parse(line)),
  });

  mockProcess.emit('uncaughtException', new Error('Boom uncaught user@test.com'));
  mockProcess.emit('unhandledRejection', new Error('Boom rejection Bearer abc123'));

  assert.equal(captured.length, 2);
  assert.equal(captured[0].context, 'process.uncaughtException');
  assert.ok(!captured[0].error.message.includes('user@test.com'));
  assert.equal(captured[1].context, 'process.unhandledRejection');
  assert.ok(!captured[1].error.message.includes('abc123'));
});

test('Web client installGlobalErrorTelemetry deduplicates, throttles, scrubs PII, and stays silent offline', () => {
  const utilsSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'utils.js'), 'utf8');

  function createWebSandbox({ onLine = true, beaconSucceeds = true } = {}) {
    const beacons = [];
    const fetches = [];
    const listeners = new Map();
    let now = 1_700_000_000_000;

    const sandboxWindow = {
      location: {
        origin: 'https://tunes.d-verse.in',
        href: 'https://tunes.d-verse.in/?dverse_session=secret123#access_token=tok456',
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event) {
        for (const fn of (listeners.get(type) || [])) fn(event);
      },
    };

    const sandbox = {
      window: sandboxWindow,
      document: { addEventListener() {} },
      navigator: {
        onLine,
        sendBeacon(url, blob) {
          beacons.push({ url, body: blob && blob.text ? blob.text : String(blob) });
          return beaconSucceeds;
        },
      },
      Blob: class MockBlob {
        constructor(parts) { this.text = parts.join(''); }
      },
      fetch(url, opts) {
        fetches.push({ url, opts });
        return Promise.resolve({ ok: true });
      },
      URL,
      Map,
      Set,
      Date: class extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
      },
      Promise,
      Number,
      Math,
      JSON,
      String,
      Error,
      console: { log() {}, warn() {}, error() {} },
    };
    vm.createContext(sandbox);
    vm.runInContext(`${utilsSrc}\nwindow.__installGlobalErrorTelemetry = installGlobalErrorTelemetry;`, sandbox);
    return {
      window: sandboxWindow,
      navigator: sandbox.navigator,
      beacons,
      fetches,
      advanceTime(ms) { now += ms; },
    };
  }

  // 1. Deduplication + PII scrubbing + unhandledrejection
  const env = createWebSandbox();
  env.window.__installGlobalErrorTelemetry();
  assert.equal(typeof env.window.onerror, 'function');

  // Same error twice -> only 1 beacon sent
  env.window.onerror('Failed for bob@example.com', 'https://tunes.d-verse.in/dist/app.min.js?code=secret', 10, 5, new Error('Failed for bob@example.com'));
  env.window.onerror('Failed for bob@example.com', 'https://tunes.d-verse.in/dist/app.min.js?code=secret', 10, 5, new Error('Failed for bob@example.com'));
  assert.equal(env.beacons.length, 1);
  assert.equal(env.beacons[0].url, '/api/telemetry/error');
  const firstPayload = JSON.parse(env.beacons[0].body);
  assert.equal(firstPayload.type, 'error');
  assert.equal(firstPayload.url, 'https://tunes.d-verse.in/');
  assert.equal(firstPayload.source, 'https://tunes.d-verse.in/dist/app.min.js');
  assert.ok(!env.beacons[0].body.includes('bob@example.com'));
  assert.ok(!env.beacons[0].body.includes('secret123'));
  assert.ok(!env.beacons[0].body.includes('tok456'));

  // Unhandled promise rejection -> deduplicated to 1
  env.window.dispatch('unhandledrejection', { reason: new Error('Promise failed') });
  env.window.dispatch('unhandledrejection', { reason: new Error('Promise failed') });
  assert.equal(env.beacons.length, 2);
  assert.equal(JSON.parse(env.beacons[1].body).type, 'unhandledrejection');

  // 2. Throttling: max 5 reports per 60s window
  for (let i = 0; i < 10; i++) {
    env.window.onerror(`Distinct error ${i}`, 'https://tunes.d-verse.in/dist/app.min.js', i + 1, 1, new Error(`Distinct error ${i}`));
  }
  assert.equal(env.beacons.length, 5);

  // 3. Offline silence: 0 reports sent when navigator.onLine === false
  const offlineEnv = createWebSandbox({ onLine: false });
  offlineEnv.window.__installGlobalErrorTelemetry();
  offlineEnv.window.onerror('Offline boom', 'https://tunes.d-verse.in/dist/app.min.js', 1, 1, new Error('Offline boom'));
  offlineEnv.window.dispatch('unhandledrejection', { reason: new Error('Offline rejection') });
  assert.equal(offlineEnv.beacons.length, 0);
  assert.equal(offlineEnv.fetches.length, 0);
});

test('Electron crash guard starts crashReporter, logs crashes, and bounds renderer reloads', () => {
  const logs = [];
  const writer = (line) => logs.push(JSON.parse(line));

  // 1. crashReporter starts with uploadToServer: false
  let startedOpts = null;
  const mockCrashReporter = {
    start(opts) { startedOpts = opts; },
  };
  const mockApp = Object.assign(new EventEmitter(), {
    getPath(name) { return name === 'crashDumps' ? '/tmp/dtunes-crash-dumps' : '/tmp'; },
  });
  const startRes = startElectronCrashReporter(mockCrashReporter, mockApp, { writer });
  assert.equal(startRes.started, true);
  assert.equal(startRes.dumpPath, '/tmp/dtunes-crash-dumps');
  assert.equal(startedOpts.uploadToServer, false);

  // 2. Process & child-process-gone handlers
  const mockProc = new EventEmitter();
  registerElectronProcessHandlers({ app: mockApp, proc: mockProc, writer });
  mockProc.emit('uncaughtException', new Error('Main process failure'));
  mockProc.emit('unhandledRejection', new Error('Main rejection'));
  mockApp.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 139 });

  assert.equal(logs.length, 3);
  assert.equal(logs[0].context, 'electron.uncaughtException');
  assert.equal(logs[1].context, 'electron.unhandledRejection');
  assert.equal(logs[2].context, 'electron.child-process-gone');
  assert.equal(logs[2].processType, 'GPU');

  // 3. Renderer crash bounded reload (max 3 reloads, 4th suppressed to avoid infinite loop)
  const webContents = new EventEmitter();
  let reloadCount = 0;
  let now = 1_700_000_000_000;
  attachRendererCrashHandler(webContents, {
    maxReloads: 3,
    windowMs: 60_000,
    now: () => now,
    schedule: (fn) => fn(),
    isQuitting: () => false,
    getDumpPath: () => '/tmp/dtunes-crash-dumps',
    reloadWindow: () => { reloadCount += 1; },
    writer,
  });

  // Clean exit should not reload or log
  webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
  assert.equal(reloadCount, 0);

  // 5 rapid crashes -> exactly 3 reloads, then suppressed
  for (let i = 0; i < 5; i++) {
    now += 1000;
    webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: -1 });
  }
  assert.equal(reloadCount, 3, 'Must cap automatic reloads to prevent infinite crash loop');
  const crashLogs = logs.filter((e) => e.context === 'electron.render-process-gone');
  assert.equal(crashLogs.length, 5);
  assert.equal(crashLogs[0].crashDumpPath, '/tmp/dtunes-crash-dumps');
  assert.equal(crashLogs[0].willReload, true);
  assert.equal(crashLogs[3].willReload, false);
  assert.ok(logs.some((e) => e.context === 'electron.render-process-reload-suppressed'));
});

test('CI, release gates, version parity, and non-destructive build_exe.js contracts hold', () => {
  // Zero third-party runtime dependencies
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined, 'package.json must have zero runtime dependencies');
  assert.equal(pkg.scripts.lint, 'node scripts/lint.js');

  // Version parity across package.json, preload.js, build_exe.js
  const parityOk = checkVersionParity({ rootDir: ROOT, tag: `v${pkg.version}` });
  assert.equal(parityOk.ok, true, parityOk.errors.join('; '));
  const parityFail = checkVersionParity({ rootDir: ROOT, tag: 'v9.9.9' });
  assert.equal(parityFail.ok, false);

  // build_exe.js must not delete dist/ web assets
  const buildExeSrc = fs.readFileSync(path.join(ROOT, 'build_exe.js'), 'utf8');
  assert.ok(!buildExeSrc.includes("path.join(__dirname, 'dist')"), 'build_exe.js must not target or delete web dist/');
  assert.ok(buildExeSrc.includes("path.join(__dirname, 'dist_desktop')"));

  // Workflows exist and contain expected gates
  const ciYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.ok(ciYml.includes('npm run lint'));
  assert.ok(ciYml.includes('npm test'));
  assert.ok(ciYml.includes('npm run build:web'));
  assert.ok(ciYml.includes('git diff --exit-code -- dist/app.min.js'));

  const releaseYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.ok(releaseYml.includes("tags:\n      - 'v*'"));
  assert.ok(releaseYml.includes('windows-latest'));
  assert.ok(releaseYml.includes('check-version-parity.js'));
  assert.ok(releaseYml.includes('node build_exe.js'));

  const healthYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'post-deploy-health.yml'), 'utf8');
  assert.ok(healthYml.includes('/api/health'));
  assert.ok(
    healthYml.includes("startsWith(github.event.deployment.environment, 'Production')"),
    'post-deploy-health.yml must scope deployment_status checks to Production to avoid Vercel SSO 401s on Preview deployments'
  );
  assert.ok(
    !healthYml.includes('deployment_status.target_url'),
    'post-deploy-health.yml must not fall back to Vercel dashboard target_url'
  );

  // main.js wires crashReporter and render-process-gone
  const mainJsSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.ok(mainJsSrc.includes('crashReporter'));
  assert.ok(mainJsSrc.includes('attachRendererCrashHandler'));

  // src/js/main.js wires installGlobalErrorTelemetry in initApp()
  const webMainSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'main.js'), 'utf8');
  assert.ok(webMainSrc.includes('installGlobalErrorTelemetry'));
});

test('errorLogger utility helpers redact sensitive patterns safely', () => {
  assert.equal(stripUrlSensitiveParts('https://tunes.d-verse.in/auth?code=123#access_token=456'), 'https://tunes.d-verse.in/auth');
  assert.ok(!redactString('Contact user@example.com with Bearer abc.def.ghi').includes('user@example.com'));
  assert.ok(!redactString('Contact user@example.com with Bearer abc.def.ghi').includes('abc.def.ghi'));
  const redacted = redactSensitive({ access_token: 'xyz', nested: { refresh_token: 'abc', ok: 1 } });
  assert.equal(redacted.access_token, '[REDACTED]');
  assert.equal(redacted.nested.refresh_token, '[REDACTED]');
  assert.equal(redacted.nested.ok, 1);
  assert.equal(validateTelemetryPayload(null).ok, false);
});

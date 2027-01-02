'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function startServer(serverScriptPath, cwd) {
  return getFreePort().then((port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverScriptPath], {
      cwd,
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    let settled = false;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`Timed out waiting for server startup. stderr: ${stderr}`));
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

    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`Server exited early with code ${code}. stderr: ${stderr}`));
      }
    });
  }));
}

function rawRequest(port, method, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: rawPath,
        headers: { Host: `127.0.0.1:${port}` },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function assertBlocked(res, label) {
  assert.ok(
    res.status === 403 || res.status === 404,
    `${label}: expected 403 or 404, got ${res.status} (body: ${res.body.slice(0, 120)})`
  );
}

test('serveStatic serves allowlisted public routes and blocks repository internals', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'dist', 'asset-manifest.json'), 'utf8'));
  const appJsRoute = manifest.assets['app.min.js'];
  const srv = await startServer(path.join(REPO_ROOT, 'server.js'), REPO_ROOT);
  try {
    const allowedRoutes = [
      '/',
      '/index.html',
      '/download',
      '/downloads',
      '/wrapped',
      '/wrapped/',
      '/about',
      '/about/',
      appJsRoute,
      '/dist/asset-manifest.json',
      '/manifest.json',
      '/.well-known/assetlinks.json',
    ];

    for (const route of allowedRoutes) {
      const res = await rawRequest(srv.port, 'GET', route);
      assert.equal(res.status, 200, `expected 200 for ${route}, got ${res.status}`);
    }

    const hashedRes = await rawRequest(srv.port, 'GET', appJsRoute);
    assert.equal(hashedRes.headers['cache-control'], 'public, max-age=31536000, immutable',
      'Content-hashed /dist/ bundles must be served with 1-year immutable Cache-Control');

    const manifestRes = await rawRequest(srv.port, 'GET', '/dist/asset-manifest.json');
    assert.equal(manifestRes.headers['cache-control'], 'no-cache',
      'dist/asset-manifest.json must be served with no-cache');

    const htmlRes = await rawRequest(srv.port, 'GET', '/');
    assert.equal(htmlRes.headers['cache-control'], 'no-cache',
      'HTML entrypoints must be served with no-cache');

    const swRes = await rawRequest(srv.port, 'GET', '/sw.js');
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers['cache-control'], 'no-cache, no-store, must-revalidate',
      '/sw.js must be served with no-cache, no-store, must-revalidate');

    const blockedRoutes = [
      '/server.js',
      '/package.json',
      '/lib/jsonStore.js',
      '/tests/apiSecurity.test.js',
      '/scripts/build-web.mjs',
      '/.gitignore',
      '/.git/HEAD',
    ];

    for (const route of blockedRoutes) {
      const res = await rawRequest(srv.port, 'GET', route);
      assertBlocked(res, route);
    }
  } finally {
    await srv.stop();
  }
});

test('serveStatic blocks sibling prefix traversal, symlinks, dotfiles, user data, and malformed encodings', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-static-sec-'));
  const appRoot = path.join(tmpBase, 'app');
  const canaryDir = path.join(tmpBase, 'app-canary');

  fs.mkdirSync(appRoot, { recursive: true });
  fs.mkdirSync(canaryDir, { recursive: true });

  // Copy server.js and lib/ so the isolated server boots cleanly
  fs.copyFileSync(path.join(REPO_ROOT, 'server.js'), path.join(appRoot, 'server.js'));
  fs.cpSync(path.join(REPO_ROOT, 'lib'), path.join(appRoot, 'lib'), { recursive: true });

  // Create public assets
  fs.writeFileSync(path.join(appRoot, 'index.html'), '<!doctype html><title>ok</title>');
  fs.mkdirSync(path.join(appRoot, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(appRoot, 'dist', 'app.min.js'), 'console.log("ok");');
  fs.writeFileSync(path.join(appRoot, 'dist', 'app.deadbeef.min.js'), 'console.log("hashed");');
  fs.mkdirSync(path.join(appRoot, '.well-known'), { recursive: true });
  fs.writeFileSync(path.join(appRoot, '.well-known', 'assetlinks.json'), '[]');

  // Create sensitive files that must never be served
  fs.writeFileSync(path.join(appRoot, 'package.json'), '{"name":"secret"}');
  fs.writeFileSync(path.join(appRoot, '.env'), 'SECRET_TOKEN=do-not-leak\n');
  fs.mkdirSync(path.join(appRoot, '.git'), { recursive: true });
  fs.writeFileSync(path.join(appRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.mkdirSync(path.join(appRoot, 'data'), { recursive: true });
  fs.writeFileSync(path.join(appRoot, 'data', 'recommendations.json'), '{"user_events":["private"]}');
  fs.writeFileSync(path.join(appRoot, '.well-known', '.secret'), 'hidden-dotfile');
  fs.writeFileSync(path.join(appRoot, 'dist', '.env'), 'HIDDEN_IN_DIST=1');
  fs.writeFileSync(path.join(canaryDir, 'marker.txt'), 'CANARY_OUTSIDE_ROOT');

  // Create symlinks attempting to escape root or allowlist
  fs.symlinkSync(path.join(canaryDir, 'marker.txt'), path.join(appRoot, 'dist', 'escape-canary.txt'));
  fs.symlinkSync(path.join(appRoot, 'server.js'), path.join(appRoot, 'dist', 'escape-server.js'));

  const srv = await startServer(path.join(appRoot, 'server.js'), appRoot);
  try {
    // Legitimate assets still work and enforce scoped cache headers
    assert.equal((await rawRequest(srv.port, 'GET', '/')).status, 200);
    const unhashedDist = await rawRequest(srv.port, 'GET', '/dist/app.min.js');
    assert.equal(unhashedDist.status, 200);
    assert.equal(unhashedDist.headers['cache-control'], 'no-cache',
      'Unhashed /dist/ files must never receive immutable Cache-Control');
    const hashedDist = await rawRequest(srv.port, 'GET', '/dist/app.deadbeef.min.js');
    assert.equal(hashedDist.status, 200);
    assert.equal(hashedDist.headers['cache-control'], 'public, max-age=31536000, immutable',
      'Hashed /dist/ bundles must receive immutable Cache-Control');
    assert.equal((await rawRequest(srv.port, 'GET', '/.well-known/assetlinks.json')).status, 200);

    // Core security verification checks
    const mustBlock = [
      '/server.js',
      '/package.json',
      '/data/recommendations.json',
      '/.env',
      '/.git/HEAD',
      '/..%2fapp-canary/marker.txt',
      '/dist/..%2f..%2fapp-canary/marker.txt',
      '/dist%5c..%5cserver.js',
      '/..%5capp-canary%5cmarker.txt',
      '/dist/escape-canary.txt',
      '/dist/escape-server.js',
      '/.well-known/.secret',
      '/dist/.env',
    ];

    for (const route of mustBlock) {
      const res = await rawRequest(srv.port, 'GET', route);
      assertBlocked(res, route);
      assert.equal(res.body.includes('CANARY_OUTSIDE_ROOT'), false, `${route} leaked canary`);
      assert.equal(res.body.includes('SECRET_TOKEN'), false, `${route} leaked .env`);
    }

    // Malformed, double-encoded, and null-byte requests must return 400
    const mustBadRequest = [
      '/%252e%252e%252fserver.js',
      '/dist/%252e%252e%252fserver.js',
      '/%E0%A4%A',
      '/index.html%00.txt',
    ];

    for (const route of mustBadRequest) {
      const res = await rawRequest(srv.port, 'GET', route);
      assert.equal(res.status, 400, `${route}: expected 400, got ${res.status}`);
    }
  } finally {
    await srv.stop();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('Vercel dist-web staging enforces allowlist parity, excludes repo internals, and blocks dotfiles/escaping symlinks', () => {
  const {
    PUBLIC_STATIC_FILES,
    PUBLIC_STATIC_DIRS,
    isAllowedStaticRelPath,
    stageStaticOutput,
  } = require('../lib/staticAllowlist');

  const vercel = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'vercel.json'), 'utf8'));
  assert.equal(vercel.outputDirectory, 'dist-web', 'vercel.json must publish only dist-web');

  const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /^dist-web\/?$/m, '.gitignore must ignore dist-web/');

  // 1. Stage the real repository into a temporary directory and verify allowlist parity
  const tmpRealOut = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-dist-web-real-'));
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'dist', 'asset-manifest.json'), 'utf8'));
    const staged = stageStaticOutput(REPO_ROOT, tmpRealOut);
    assert.ok(staged.copiedFiles.length > 0, 'stageStaticOutput must copy allowlisted files');

    // Every copied file must pass isAllowedStaticRelPath
    for (const rel of staged.copiedFiles) {
      assert.equal(isAllowedStaticRelPath(rel), true, `Staged file ${rel} must be allowlisted`);
    }

    // Critical public entrypoints, .well-known, and hashed dist assets must exist
    const requiredPublic = [
      'index.html',
      'auth.html',
      'manifest.json',
      'sw.js',
      'wrapped/index.html',
      '.well-known/assetlinks.json',
      'dist/asset-manifest.json',
      manifest.assets['app.min.js'].replace(/^\/+/, ''),
      manifest.assets['app.min.css'].replace(/^\/+/, ''),
    ];
    for (const rel of requiredPublic) {
      assert.ok(fs.existsSync(path.join(tmpRealOut, rel)), `Expected staged public asset ${rel}`);
    }

    // Verify all existing top-level allowlisted files/dirs are represented
    for (const file of PUBLIC_STATIC_FILES) {
      if (fs.existsSync(path.join(REPO_ROOT, file))) {
        assert.ok(fs.existsSync(path.join(tmpRealOut, file)), `Allowlisted file ${file} must be staged`);
      }
    }
    for (const dir of PUBLIC_STATIC_DIRS) {
      if (fs.existsSync(path.join(REPO_ROOT, dir))) {
        assert.ok(fs.existsSync(path.join(tmpRealOut, dir)), `Allowlisted dir ${dir} must be staged`);
      }
    }

    // Repository internals must never appear in dist-web
    const forbiddenInternals = [
      'server.js',
      'main.js',
      'preload.js',
      'package.json',
      'package-lock.json',
      'vercel.json',
      'lib',
      'lib/jsonStore.js',
      'db',
      'db/migrations',
      'tests',
      'tests/apiSecurity.test.js',
      'scripts',
      'scripts/build-web.mjs',
      'api',
      'api/index.js',
      '.git',
      '.gitignore',
    ];
    for (const rel of forbiddenInternals) {
      assert.equal(fs.existsSync(path.join(tmpRealOut, rel)), false, `Internal path ${rel} must NOT be staged in dist-web`);
    }
  } finally {
    fs.rmSync(tmpRealOut, { recursive: true, force: true });
  }

  // 2. Stage an isolated fixture with dotfiles and escaping symlinks
  const tmpFixtureBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-dist-web-sec-'));
  const fixtureRoot = path.join(tmpFixtureBase, 'app');
  const canaryDir = path.join(tmpFixtureBase, 'app-canary');
  const fixtureOut = path.join(tmpFixtureBase, 'dist-web');
  try {
    fs.mkdirSync(path.join(fixtureRoot, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(fixtureRoot, '.well-known'), { recursive: true });
    fs.mkdirSync(path.join(fixtureRoot, 'lib'), { recursive: true });
    fs.mkdirSync(canaryDir, { recursive: true });

    fs.writeFileSync(path.join(fixtureRoot, 'index.html'), '<!doctype html>');
    fs.writeFileSync(path.join(fixtureRoot, 'dist', 'app.deadbeef.min.js'), 'console.log(1);');
    fs.writeFileSync(path.join(fixtureRoot, '.well-known', 'assetlinks.json'), '[]');

    // Sensitive files, dotfiles, and escaping symlinks
    fs.writeFileSync(path.join(fixtureRoot, 'server.js'), 'secret-server');
    fs.writeFileSync(path.join(fixtureRoot, 'package.json'), '{}');
    fs.writeFileSync(path.join(fixtureRoot, 'lib', 'jsonStore.js'), 'secret-lib');
    fs.writeFileSync(path.join(fixtureRoot, 'dist', '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(fixtureRoot, '.well-known', '.secret'), 'hidden');
    fs.writeFileSync(path.join(canaryDir, 'marker.txt'), 'CANARY');
    fs.symlinkSync(path.join(canaryDir, 'marker.txt'), path.join(fixtureRoot, 'dist', 'escape-canary.txt'));
    fs.symlinkSync(path.join(fixtureRoot, 'server.js'), path.join(fixtureRoot, 'dist', 'escape-server.js'));

    stageStaticOutput(fixtureRoot, fixtureOut);

    assert.ok(fs.existsSync(path.join(fixtureOut, 'index.html')));
    assert.ok(fs.existsSync(path.join(fixtureOut, 'dist', 'app.deadbeef.min.js')));
    assert.ok(fs.existsSync(path.join(fixtureOut, '.well-known', 'assetlinks.json')));

    for (const blocked of [
      'server.js',
      'package.json',
      'lib/jsonStore.js',
      'dist/.env',
      '.well-known/.secret',
      'dist/escape-canary.txt',
      'dist/escape-server.js',
    ]) {
      assert.equal(fs.existsSync(path.join(fixtureOut, blocked)), false, `${blocked} must be excluded from staged dist-web`);
    }
  } finally {
    fs.rmSync(tmpFixtureBase, { recursive: true, force: true });
  }
});

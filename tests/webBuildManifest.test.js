const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function sha256Prefix(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);
}

test('Web build manifest: dist/ contains only current content-hashed bundles matching asset-manifest.json', () => {
  const manifestPath = path.join(DIST, 'asset-manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'dist/asset-manifest.json must exist');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.match(manifest.buildHash || '', /^[a-f0-9]{8}$/, 'manifest.buildHash must be an 8-char hex hash');

  const expectedLogical = ['app.min.css', 'glass-ios.min.css', 'wrapped.min.css', 'app.min.js'];
  const expectedFiles = new Set(['asset-manifest.json']);

  for (const logical of expectedLogical) {
    const assetUrl = manifest.assets && manifest.assets[logical];
    assert.equal(typeof assetUrl, 'string', `manifest.assets["${logical}"] must be defined`);
    assert.match(assetUrl, /^\/dist\/[^/]+\.[a-f0-9]{8}\.min\.(?:css|js)$/, `${logical} must use content-hashed filename`);

    const filename = path.basename(assetUrl);
    expectedFiles.add(filename);
    const fullPath = path.join(DIST, filename);
    assert.ok(fs.existsSync(fullPath), `${fullPath} must exist on disk`);

    const content = fs.readFileSync(fullPath, 'utf8');
    const embeddedHash = filename.match(/\.([a-f0-9]{8})\.min\.(?:css|js)$/)[1];
    assert.equal(sha256Prefix(content), embeddedHash, `${filename} hash must match its file contents`);
  }

  const distFiles = fs.readdirSync(DIST).filter((f) => /\.(?:css|js|json)$/.test(f));
  for (const file of distFiles) {
    assert.ok(expectedFiles.has(file), `Obsolete or unhashed file found in dist/: ${file}`);
  }
});

test('Web build wiring: index.html, wrapped/index.html, and sw.js match dist/asset-manifest.json', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'asset-manifest.json'), 'utf8'));
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const wrappedHtml = fs.readFileSync(path.join(ROOT, 'wrapped', 'index.html'), 'utf8');
  const swJs = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

  const appCssRel = manifest.assets['app.min.css'].replace(/^\/+/, '');
  const glassCssRel = manifest.assets['glass-ios.min.css'].replace(/^\/+/, '');
  const wrappedCssRel = manifest.assets['wrapped.min.css'].replace(/^\/+/, '');
  const appJsRel = manifest.assets['app.min.js'].replace(/^\/+/, '');

  assert.ok(indexHtml.includes(`href="${appCssRel}"`), 'index.html must reference hashed app.min.css');
  assert.ok(indexHtml.includes(`href="${glassCssRel}"`), 'index.html must reference hashed glass-ios.min.css');
  assert.ok(indexHtml.includes(`src="${appJsRel}"`), 'index.html must reference hashed app.min.js');
  assert.ok(!/dist\/[^"']+\?v=/.test(indexHtml), 'index.html must not use manual ?v= query strings on dist/ bundles');

  assert.ok(wrappedHtml.includes(`href="../${wrappedCssRel}"`), 'wrapped/index.html must reference hashed wrapped.min.css');
  assert.ok(!/dist\/[^"']+\?v=/.test(wrappedHtml), 'wrapped/index.html must not use manual ?v= query strings on dist/ bundles');

  for (const url of Object.values(manifest.assets)) {
    assert.ok(swJs.includes(`'${url}'`), `sw.js SHELL must precache ${url}`);
  }
  assert.ok(
    swJs.includes(`-${manifest.buildHash}'`),
    `sw.js VERSION must include manifest buildHash (${manifest.buildHash})`
  );
});

test('Web build freshness: dist/ JS bundle matches src/ sources and includes dtunes_handoff_token', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'asset-manifest.json'), 'utf8'));
  const appJsPath = path.join(DIST, path.basename(manifest.assets['app.min.js']));
  const builtJs = fs.readFileSync(appJsPath, 'utf8');

  assert.ok(builtJs.includes('dtunes_handoff_token'), 'Built JS bundle must include dtunes_handoff_token from src/js/dverseClient.js');

  const esbuild = require('esbuild');
  const buildScript = fs.readFileSync(path.join(ROOT, 'scripts', 'build-web.mjs'), 'utf8');
  const orderMatch = buildScript.match(/const jsOrder = \[([\s\S]*?)\];/);
  assert.ok(orderMatch, 'Could not parse jsOrder from scripts/build-web.mjs');
  const jsOrder = [...orderMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(jsOrder.length >= 20, 'jsOrder must list all client source scripts');

  const combinedJs = jsOrder
    .map((rel) => {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      return `/* === ${rel} === */\n${content}\n;`;
    })
    .join('\n');

  const expectedJs = esbuild.transformSync(combinedJs, {
    loader: 'js',
    minify: true,
    target: 'es2020',
    legalComments: 'none',
  }).code;

  assert.equal(builtJs, expectedJs, 'dist/ hashed JS bundle is stale relative to src/ — run npm run build:web');
});

test('vercel.json configures buildCommand and scopes immutable caching strictly to hashed /dist/ bundles', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(vercel.installCommand, 'npm install --include=dev', 'vercel.json must install devDependencies for esbuild/tailwindcss');
  assert.equal(vercel.buildCommand, 'npm run build:web', 'vercel.json must run npm run build:web during deploy');
  assert.equal(vercel.outputDirectory, 'dist-web', 'vercel.json must serve the staged dist-web directory as outputDirectory');

  const headers = vercel.headers || [];
  const distBaseRule = headers.find((r) => r.source === '/dist/(.*)');
  const distHashedJsRule = headers.find((r) => r.source === '/dist/(.*\\.[a-f0-9]{8,}\\.min\\.js)');
  const distHashedCssRule = headers.find((r) => r.source === '/dist/(.*\\.[a-f0-9]{8,}\\.min\\.css)');
  const swRule = headers.find((r) => r.source === '/sw.js');
  const htmlRule = headers.find((r) => r.source === '/(.*\\.html)');

  assert.ok(distBaseRule, 'vercel.json must define /dist/(.*) rule');
  assert.equal(
    distBaseRule.headers.find((h) => h.key === 'Cache-Control')?.value,
    'no-cache',
    'Unhashed /dist/(.*) files must default to no-cache'
  );

  for (const [label, rule] of [
    ['hashed JS', distHashedJsRule],
    ['hashed CSS', distHashedCssRule],
  ]) {
    assert.ok(rule, `vercel.json must define a flat ${label} /dist/ bundle header rule`);
    assert.ok(
      !/\([^)]*\(/.test(rule.source),
      `vercel.json ${label} header source must not use nested capturing/non-capturing groups`
    );
    assert.equal(
      rule.headers.find((h) => h.key === 'Cache-Control')?.value,
      'public, max-age=31536000, immutable',
      `Hashed /dist/ ${label} bundles must be served with 1-year immutable Cache-Control`
    );
    assert.ok(
      headers.indexOf(rule) > headers.indexOf(distBaseRule),
      `Hashed /dist/ ${label} immutable rule must appear after /dist/(.*) no-cache rule`
    );
  }

  assert.ok(htmlRule, 'vercel.json must define no-cache rule for HTML files');
  assert.equal(htmlRule.headers.find((h) => h.key === 'Cache-Control')?.value, 'no-cache');

  assert.ok(swRule, 'vercel.json must define /sw.js header rule');
  assert.equal(
    swRule.headers.find((h) => h.key === 'Cache-Control')?.value,
    'no-cache, no-store, must-revalidate'
  );
});

test('dist-web staging copies only allowlisted public files and hashed dist bundles', () => {
  const os = require('node:os');
  const { stageStaticOutput, isAllowedStaticRelPath } = require('../lib/staticAllowlist');
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-manifest-stage-'));
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'asset-manifest.json'), 'utf8'));
    const staged = stageStaticOutput(ROOT, tmpOut);

    for (const rel of staged.copiedFiles) {
      assert.equal(isAllowedStaticRelPath(rel), true, `Non-allowlisted file staged: ${rel}`);
    }

    for (const url of Object.values(manifest.assets)) {
      const rel = url.replace(/^\/+/, '');
      assert.ok(fs.existsSync(path.join(tmpOut, rel)), `Staged dist-web must contain ${rel}`);
    }
    assert.ok(fs.existsSync(path.join(tmpOut, '.well-known', 'assetlinks.json')), 'Staged dist-web must contain .well-known/assetlinks.json');

    for (const internal of ['server.js', 'lib', 'db', 'tests', 'scripts', 'package.json', 'vercel.json']) {
      assert.equal(fs.existsSync(path.join(tmpOut, internal)), false, `Staged dist-web must exclude ${internal}`);
    }
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

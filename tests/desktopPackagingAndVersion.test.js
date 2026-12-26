const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const {
  DESKTOP_FILES,
  STORE_IDENTITY,
  STANDALONE_OUTPUT_DIR,
  STORE_OUTPUT_DIR,
  getStandaloneConfig,
  getStoreConfig
} = require('../scripts/electron-builder.config.js');
const { generateIcons } = require('../make_ico_pure.js');

test('Desktop Packaging Config: package.json declares main, pinned Electron devDeps, and desktop scripts', () => {
  assert.equal(pkg.main, 'main.js', 'package.json must declare "main": "main.js"');
  assert.ok(pkg.devDependencies && pkg.devDependencies.electron, 'electron must be in devDependencies');
  assert.ok(pkg.devDependencies && pkg.devDependencies['electron-builder'], 'electron-builder must be in devDependencies');
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/, 'electron version must be pinned');
  assert.match(pkg.devDependencies['electron-builder'], /^\d+\.\d+\.\d+$/, 'electron-builder version must be pinned');

  assert.ok(!pkg.dependencies || !pkg.dependencies.electron, 'electron must not be in production dependencies');
  assert.ok(!pkg.dependencies || !pkg.dependencies['electron-builder'], 'electron-builder must not be in production dependencies');
  assert.ok(!pkg.devDependencies['@electron/packager'], '@electron/packager must be retired');

  for (const scriptName of ['build:web', 'build:icons', 'build:exe', 'build:store', 'build:desktop']) {
    assert.ok(pkg.scripts && pkg.scripts[scriptName], `package.json must define "${scriptName}" script`);
  }

  const buildExeSrc = fs.readFileSync(path.join(ROOT, 'build_exe.js'), 'utf8');
  assert.ok(!buildExeSrc.includes('@electron/packager'), 'build_exe.js must not reference @electron/packager');
  assert.ok(buildExeSrc.includes('electron-builder'), 'build_exe.js must use electron-builder');
  assert.ok(buildExeSrc.includes('prepareDesktopAssets'), 'build_exe.js must prepare web bundles and icons before packaging');

  const buildStoreSrc = fs.readFileSync(path.join(ROOT, 'build_store_package.js'), 'utf8');
  assert.ok(buildStoreSrc.includes('electron-builder'), 'build_store_package.js must use electron-builder');
  assert.ok(buildStoreSrc.includes('prepareDesktopAssets'), 'build_store_package.js must prepare web bundles and icons before packaging');
});

test('Desktop Packaging Config: shared electron-builder file list, dedicated release dirs, and preserved Store identity', () => {
  const standalone = getStandaloneConfig();
  const store = getStoreConfig();

  const expectedFiles = [
    'main.js',
    'preload.js',
    'winVolume.js',
    'index.html',
    'DTunes.svg',
    'dist/**/*',
    'assets/**/*',
    'haptics.js',
    'package.json'
  ];

  assert.deepEqual(DESKTOP_FILES, expectedFiles, 'DESKTOP_FILES must contain all required runtime and offline assets');
  assert.deepEqual(standalone.files, expectedFiles, 'Standalone config must use the shared file list');
  assert.deepEqual(store.files, expectedFiles, 'Store config must use the shared file list');

  assert.ok(!standalone.files.includes('error.html'), 'Standalone config must omit nonexistent error.html');
  assert.ok(!store.files.includes('error.html'), 'Store config must omit nonexistent error.html');
  assert.equal(standalone.directories.buildResources, undefined, 'Standalone config must not reference missing build/ directory');
  assert.equal(store.directories.buildResources, undefined, 'Store config must not reference missing build/ directory');

  assert.equal(standalone.directories.output, STANDALONE_OUTPUT_DIR);
  assert.equal(store.directories.output, STORE_OUTPUT_DIR);
  assert.notEqual(standalone.directories.output, 'dist', 'Standalone output must never overwrite dist/');
  assert.notEqual(store.directories.output, 'dist', 'Store output must never overwrite dist/');
  assert.notEqual(standalone.directories.output, store.directories.output, 'Standalone and Store outputs must use separate directories');

  // Preserve Microsoft Store identity fields
  assert.equal(store.appId, STORE_IDENTITY.appId);
  assert.equal(store.appx.identityName, STORE_IDENTITY.identityName);
  assert.equal(store.appx.publisher, STORE_IDENTITY.publisher);
  assert.equal(store.appx.publisherDisplayName, STORE_IDENTITY.publisherDisplayName);
  assert.equal(store.appx.applicationId, STORE_IDENTITY.applicationId);

  // Version parity in electron-builder metadata
  assert.equal(standalone.extraMetadata.version, pkg.version);
  assert.equal(store.extraMetadata.version, pkg.version);
});

test('Desktop Packaging Assets: required compiled bundles, entry points, and icon generation exist', () => {
  const requiredPaths = [
    'main.js',
    'preload.js',
    'winVolume.js',
    'index.html',
    'DTunes.svg',
    'haptics.js',
    'package.json',
    'dist/app.min.css',
    'dist/glass-ios.min.css',
    'dist/app.min.js',
    'assets/DTunes_logo.png'
  ];

  for (const rel of requiredPaths) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Required packaged asset missing: ${rel}`);
  }

  const { icoPath, iconPngPath } = generateIcons();
  assert.ok(fs.existsSync(icoPath), 'make_ico_pure.js must generate assets/icon.ico');
  assert.ok(fs.existsSync(iconPngPath), 'make_ico_pure.js must generate assets/icon.png');

  const icoHeader = fs.readFileSync(icoPath).subarray(0, 6);
  assert.equal(icoHeader.readUInt16LE(0), 0, 'ICO reserved header must be 0');
  assert.equal(icoHeader.readUInt16LE(2), 1, 'ICO type header must be 1');
  assert.equal(icoHeader.readUInt16LE(4), 1, 'ICO image count must be 1');
});

test('Offline Fallback: main.js relies on local index.html without dead error.html branch', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.ok(!mainSrc.includes('error.html'), 'main.js must not reference nonexistent error.html');
  assert.ok(mainSrc.includes("path.join(__dirname, 'index.html')"), 'main.js must resolve local index.html');
  assert.ok(mainSrc.includes('mainWindow.loadFile(localIndexPath)'), 'main.js must load local index.html offline');
  assert.ok(mainSrc.includes('--dtunes-app-version='), 'main.js must forward app version to preload via additionalArguments');
});

test('Version Parity: package.json, preload.js, dist/app.min.js, index.html, sw.js, and ui.js stay aligned', () => {
  const version = pkg.version;

  // 1. preload.js dynamically resolves version from package.json and CLI arg
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  assert.ok(!preloadSrc.includes("'1.4.5'"), 'preload.js must not hardcode 1.4.5');

  let exposedApi = null;
  const mockElectron = {
    contextBridge: {
      exposeInMainWorld: (_name, api) => { exposedApi = api; }
    },
    ipcRenderer: {
      send: () => {},
      invoke: async () => false,
      on: () => {},
      removeListener: () => {},
      sendSync: () => version
    }
  };
  const preloadSandbox = {
    require: (id) => {
      if (id === 'electron') return mockElectron;
      if (id === './package.json') return pkg;
      throw new Error(`Unexpected require in preload test: ${id}`);
    },
    process: { argv: [] },
    window: { addEventListener: () => {} },
    document: {},
    setInterval: () => 0,
    console
  };
  vm.runInNewContext(preloadSrc, preloadSandbox, { filename: 'preload.js' });
  assert.equal(exposedApi.version, version, 'preload.js electronAPI.version must match package.json version');

  // Also test sandboxed mode via --dtunes-app-version argv
  exposedApi = null;
  const sandboxedPreload = {
    ...preloadSandbox,
    require: (id) => {
      if (id === 'electron') return mockElectron;
      throw new Error('module not found in sandbox');
    },
    process: { argv: ['electron', `--dtunes-app-version=${version}`] }
  };
  vm.runInNewContext(preloadSrc, sandboxedPreload, { filename: 'preload.js' });
  assert.equal(exposedApi.version, version, 'preload.js must resolve version from --dtunes-app-version when sandboxed');

  // 2. dist/app.min.js injects package.json version
  const bundleSrc = fs.readFileSync(path.join(ROOT, 'dist', 'app.min.js'), 'utf8');
  assert.ok(
    bundleSrc.includes(`__DTUNES_VERSION__="${version}"`) || bundleSrc.includes(`__DTUNES_VERSION__ = "${version}"`),
    `dist/app.min.js must inject globalThis.__DTUNES_VERSION__ = "${version}"`
  );

  // 3. index.html asset query strings all match package.json version
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const expectedRef of [
    `dist/app.min.css?v=${version}`,
    `dist/glass-ios.min.css?v=${version}`,
    `dist/app.min.js?v=${version}`
  ]) {
    assert.ok(indexHtml.includes(expectedRef), `index.html must reference ${expectedRef}`);
  }
  const distAssetMatches = indexHtml.match(/dist\/(?:app\.min\.css|glass-ios\.min\.css|app\.min\.js)\?v=([^"'\s>]+)/g) || [];
  assert.ok(distAssetMatches.length >= 5, 'index.html must include all expected versioned dist asset references');
  for (const match of distAssetMatches) {
    assert.ok(match.endsWith(`?v=${version}`), `Asset reference ${match} must match package.json version ${version}`);
  }

  // 4. sw.js shell cache version matches package.json version
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(
    swSrc.includes(`const VERSION = 'dtunes-shell-v${version}';`),
    `sw.js VERSION must be aligned to dtunes-shell-v${version}`
  );

  // 5. ui.js has no hardcoded 1.4.0 report versions
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');
  assert.ok(!uiSrc.includes('1.4.0-win-desktop'), 'src/js/ui.js must not hardcode 1.4.0-win-desktop');
  assert.ok(!uiSrc.includes('1.4.0-web'), 'src/js/ui.js must not hardcode 1.4.0-web');
});

test('Guardrails: .gitignore excludes desktop release artifacts and vercel.json preserves /dist/ caching', () => {
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.ok(gitignore.includes('release/'), '.gitignore must ignore release/');
  assert.ok(gitignore.includes('assets/icon.ico'), '.gitignore must ignore assets/icon.ico');
  assert.ok(gitignore.includes('assets/icon.png'), '.gitignore must ignore assets/icon.png');

  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const distHeader = (vercel.headers || []).find((h) => h.source === '/dist/(.*)');
  assert.ok(distHeader, 'vercel.json must preserve /dist/(.*) header rule');
  const cacheControl = (distHeader.headers || []).find((h) => h.key === 'Cache-Control');
  assert.ok(cacheControl && cacheControl.value.includes('immutable'), 'vercel.json /dist/ must stay immutable');
});

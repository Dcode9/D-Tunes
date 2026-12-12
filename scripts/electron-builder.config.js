const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

function getPackageMetadata() {
  return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
}

const DESKTOP_FILES = [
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

const STORE_IDENTITY = {
  appId: 'DhairyaShah.DTunes',
  identityName: 'DhairyaShah.DTunes',
  publisher: 'CN=2FF24EFD-6E5F-41DB-83A5-1FD44EC9F075',
  publisherDisplayName: 'Dhairya Shah',
  applicationId: 'DTunes'
};

const STANDALONE_OUTPUT_DIR = 'release/exe';
const STORE_OUTPUT_DIR = 'release/store';

function createBaseConfig(outputDir) {
  const pkg = getPackageMetadata();
  return {
    appId: STORE_IDENTITY.appId,
    productName: "D'Tunes",
    copyright: 'Copyright © 2026 D-Tunes',
    asar: true,
    directories: {
      output: outputDir
    },
    extraMetadata: {
      main: pkg.main || 'main.js',
      version: pkg.version
    },
    files: [...DESKTOP_FILES]
  };
}

function getStandaloneConfig({ unpackedOnly = false } = {}) {
  const base = createBaseConfig(STANDALONE_OUTPUT_DIR);
  const winTarget = unpackedOnly ? 'dir' : 'portable';
  return {
    ...base,
    win: {
      target: [
        {
          target: winTarget,
          arch: ['x64']
        }
      ],
      icon: 'assets/icon.ico',
      executableName: 'D-Tunes'
    },
    portable: {
      artifactName: 'D-Tunes-${version}.exe'
    }
  };
}

function getStoreConfig() {
  const base = createBaseConfig(STORE_OUTPUT_DIR);
  return {
    ...base,
    win: {
      target: [
        {
          target: 'appx',
          arch: ['x64']
        }
      ],
      icon: 'assets/icon.ico'
    },
    appx: {
      identityName: STORE_IDENTITY.identityName,
      publisher: STORE_IDENTITY.publisher,
      publisherDisplayName: STORE_IDENTITY.publisherDisplayName,
      applicationId: STORE_IDENTITY.applicationId,
      backgroundColor: '#09090b',
      showNameOnTiles: true,
      artifactName: 'D-Tunes-Store.appx'
    }
  };
}

function prepareDesktopAssets() {
  console.log('--- Preparing Web Bundles (dist/) ---');
  execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build-web.mjs')], {
    cwd: ROOT_DIR,
    stdio: 'inherit'
  });

  console.log('--- Generating Windows Icons (assets/icon.ico, assets/icon.png) ---');
  const { generateIcons } = require(path.join(ROOT_DIR, 'make_ico_pure.js'));
  generateIcons();
}

module.exports = {
  ROOT_DIR,
  DESKTOP_FILES,
  STORE_IDENTITY,
  STANDALONE_OUTPUT_DIR,
  STORE_OUTPUT_DIR,
  getPackageMetadata,
  getStandaloneConfig,
  getStoreConfig,
  prepareDesktopAssets
};

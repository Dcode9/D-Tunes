'use strict';

/**
 * Stages D'Tunes static web assets into:
 *  1) dist-web/                      -> Embedded inside the Tauri binary as the instant offline fallback
 *  2) desktop-bundle/web-bundle.zip  -> Hosted OTA bundle checked & downloaded in the background
 *  3) desktop-bundle/manifest.json   -> Version + SHA-256 manifest read by the Tauri background updater
 *
 * Uses only Node.js built-in modules (fs, path, crypto, zlib) so it runs identically
 * on Windows, macOS, and Linux with zero extra npm dependencies.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const DIST_WEB = path.join(ROOT, 'dist-web');
const OTA_OUT = path.join(ROOT, 'desktop-bundle');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = process.env.DTUNES_BUNDLE_VERSION || pkg.version || '1.4.5';
const MIN_SHELL_VERSION = process.env.DTUNES_MIN_SHELL_VERSION || '1.5.0';
const BUNDLE_BASE_URL = (process.env.DTUNES_BUNDLE_BASE_URL || 'https://github.com/Dcode9/D-Tunes/releases/download/desktop-bundle-latest').replace(/\/+$/, '');

// Static web files & directories to include in the local desktop bundle
const INCLUDE_FILES = [
  'index.html',
  'auth.html',
  'manifest.json',
  'DTunes.svg',
  'favicon.ico',
  'apple-touch-icon.png',
  'haptics.js',
  'sw.js'
];

const INCLUDE_DIRS = [
  'src',
  'assets',
  'wrapped',
  'about',
  'privacy_policy',
  'feedback'
];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === '.DS_Store' || entry === 'Thumbs.db') continue;
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function collectFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      collectFiles(full, base, out);
    } else {
      const rel = path.relative(base, full).split(path.sep).join('/');
      out.push({ full, rel });
    }
  }
  return out;
}

// Standard CRC-32 table for ZIP archive creation
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { full, rel } of files) {
    const nameBuf = Buffer.from(rel, 'utf8');
    const raw = fs.readFileSync(full);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4);         // version needed
    localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 flag
    localHeader.writeUInt16LE(8, 8);          // deflate
    localHeader.writeUInt16LE(0, 10);         // mod time
    localHeader.writeUInt16LE(0, 12);         // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);         // extra len

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);       // version made by
    centralHeader.writeUInt16LE(20, 6);       // version needed
    centralHeader.writeUInt16LE(0x0800, 8);   // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10);       // deflate
    centralHeader.writeUInt16LE(0, 12);       // mod time
    centralHeader.writeUInt16LE(0, 14);       // mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);       // extra len
    centralHeader.writeUInt16LE(0, 32);       // comment len
    centralHeader.writeUInt16LE(0, 34);       // disk start
    centralHeader.writeUInt16LE(0, 36);       // internal attrs
    centralHeader.writeUInt32LE(0, 38);       // external attrs
    centralHeader.writeUInt32LE(offset, 42);  // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function main() {
  if (fs.existsSync(DIST_WEB)) {
    fs.rmSync(DIST_WEB, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST_WEB, { recursive: true });

  for (const file of INCLUDE_FILES) {
    const src = path.join(ROOT, file);
    if (fs.existsSync(src)) {
      copyRecursive(src, path.join(DIST_WEB, file));
    }
  }
  for (const dir of INCLUDE_DIRS) {
    const src = path.join(ROOT, dir);
    if (fs.existsSync(src)) {
      copyRecursive(src, path.join(DIST_WEB, dir));
    }
  }

  const files = collectFiles(DIST_WEB);
  const zipBuf = createZip(files);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');

  fs.mkdirSync(OTA_OUT, { recursive: true });
  const zipPath = path.join(OTA_OUT, 'web-bundle.zip');
  fs.writeFileSync(zipPath, zipBuf);

  const manifest = {
    version: VERSION,
    bundleUrl: `${BUNDLE_BASE_URL}/web-bundle.zip`,
    sha256,
    size: zipBuf.length,
    minShellVersion: MIN_SHELL_VERSION,
    publishedAt: new Date().toISOString()
  };

  fs.writeFileSync(
    path.join(OTA_OUT, 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8'
  );

  console.log(`[build-web-bundle] Staged ${files.length} files into dist-web/`);
  console.log(`[build-web-bundle] Wrote desktop-bundle/web-bundle.zip (${(zipBuf.length / 1024).toFixed(1)} KB, sha256=${sha256.slice(0, 12)}...)`);
  console.log(`[build-web-bundle] Wrote desktop-bundle/manifest.json (version=${VERSION})`);
}

main();

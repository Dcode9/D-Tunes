#!/usr/bin/env node
/**
 * D'Tunes Web Production Build Pipeline
 * - Compiles Tailwind CSS v3 at build time (eliminates synchronous cdn.tailwindcss.com JIT compiler)
 * - Minifies & bundles CSS -> content-hashed dist/app.<hash>.min.css, glass-ios.<hash>.min.css, wrapped.<hash>.min.css
 * - Concatenates & minifies all 27 local JS scripts in exact load order -> content-hashed dist/app.<hash>.min.js
 * - Writes dist/asset-manifest.json, prunes obsolete bundle files, and rewrites index.html, wrapped/index.html, and sw.js
 * - Preserves global scope semantics for inline HTML handlers & tests
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { stageStaticOutput } = require('../lib/staticAllowlist');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST = path.join(ROOT, 'dist');
fs.mkdirSync(DIST, { recursive: true });

function contentHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);
}

const builtAssets = {};
const generatedFiles = new Set(['asset-manifest.json']);

function emitHashedAsset(logicalName, content) {
  const match = logicalName.match(/^(.+)\.min\.(css|js)$/);
  if (!match) {
    throw new Error(`Unsupported logical bundle name: ${logicalName}`);
  }
  const [, baseName, ext] = match;
  const hash = contentHash(content);
  const hashedFilename = `${baseName}.${hash}.min.${ext}`;
  fs.writeFileSync(path.join(DIST, hashedFilename), content, 'utf8');
  generatedFiles.add(hashedFilename);
  builtAssets[logicalName] = `/dist/${hashedFilename}`;
  return { hashedFilename, hash };
}

// 1. Compile Tailwind CSS v3 in exact cascade order:
//    @tailwind base -> src/css/styles.css -> @tailwind components + @tailwind utilities
//    (matches cdn.tailwindcss.com runtime injection order so utilities always win over base/custom rules)
const twBin = path.join(ROOT, 'node_modules', '.bin', 'tailwindcss');
const twBaseIn = path.join(DIST, '_tw_base.css');
const twBaseOut = path.join(DIST, '_tw_base.out.css');
const twUtilIn = path.join(DIST, '_tw_util.css');
const twUtilOut = path.join(DIST, '_tw_util.out.css');

fs.writeFileSync(twBaseIn, '@tailwind base;\n', 'utf8');
fs.writeFileSync(twUtilIn, '@tailwind components;\n@tailwind utilities;\n', 'utf8');

execFileSync(twBin, ['-c', path.join(ROOT, 'tailwind.config.js'), '-i', twBaseIn, '-o', twBaseOut, '--minify'], { cwd: ROOT, stdio: 'inherit' });
execFileSync(twBin, ['-c', path.join(ROOT, 'tailwind.config.js'), '-i', twUtilIn, '-o', twUtilOut, '--minify'], { cwd: ROOT, stdio: 'inherit' });

// 2. Combine base -> control-tokens.css -> styles.css -> components/utilities -> motion-tokens.css and minify via esbuild
const twBaseCss = fs.readFileSync(twBaseOut, 'utf8');
const controlTokensCss = fs.readFileSync(path.join(ROOT, 'src/css/control-tokens.css'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
const motionTokensCss = fs.readFileSync(path.join(ROOT, 'src/css/motion-tokens.css'), 'utf8');
const twUtilCss = fs.readFileSync(twUtilOut, 'utf8');
const appCssRes = esbuild.transformSync(`${twBaseCss}\n${controlTokensCss}\n${stylesCss}\n${twUtilCss}\n${motionTokensCss}`, {
  loader: 'css',
  minify: true,
  target: ['chrome100', 'safari15', 'firefox100'],
});
const appCss = emitHashedAsset('app.min.css', appCssRes.code);
for (const tmp of [twBaseIn, twBaseOut, twUtilIn, twUtilOut]) fs.unlinkSync(tmp);

// 3. Minify glass-ios.css and wrapped.css (bundling motion-tokens.css into wrapped.min.css)
const cssOutputs = [appCss];
for (const [srcRel, logicalName, appendMotion] of [
  ['src/css/glass-ios.css', 'glass-ios.min.css', false],
  ['src/css/wrapped.css', 'wrapped.min.css', true],
]) {
  const raw = fs.readFileSync(path.join(ROOT, srcRel), 'utf8');
  const source = appendMotion ? `${raw}\n${motionTokensCss}` : raw;
  const min = esbuild.transformSync(source, {
    loader: 'css',
    minify: true,
    target: ['chrome100', 'safari15', 'firefox100'],
  });
  cssOutputs.push(emitHashedAsset(logicalName, min.code));
}

// 4. Concatenate & minify all local JS files in exact index.html execution order
const jsOrder = [
  'src/js/preload.js',
  'src/js/dverseClient.js',
  'src/js/musicAuth.js',
  'src/js/ai.js',
  'src/js/recommendationClient.js',
  'src/js/utils.js',
  'src/js/api.js',
  'src/js/spotify.js',
  'src/js/youtubeMusic.js',
  'src/js/timer.js',
  'src/js/state.js',
  'src/js/overlay-stack.js',
  'src/js/context-menu.js',
  'src/js/offline.js',
  'src/js/offline-media.js',
  'src/js/player.js',
  'src/js/visualizer.js',
  'src/js/theme.js',
  'src/js/lyrics.js',
  'src/js/ui.js',
  'src/js/share.js',
  'src/js/search.js',
  'src/js/ai-hub.js',
  'src/js/newYear.js',
  'src/js/main.js',
  'src/js/desktop.js',
  'src/js/csp-handlers.js',
  'haptics.js',
];

const combinedJs = jsOrder
  .map((rel) => {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    return `/* === ${rel} === */\n${content}\n;`;
  })
  .join('\n');

const appJsRes = esbuild.transformSync(combinedJs, {
  loader: 'js',
  minify: true,
  target: 'es2020',
  legalComments: 'none',
});
const appJs = emitHashedAsset('app.min.js', appJsRes.code);

// 5. Prune obsolete unhashed or stale hashed bundle files in dist/
const BUNDLE_FILE_RE = /^(?:app|glass-ios|wrapped)(?:\.[a-f0-9]+)?\.min\.(?:css|js)$/;
for (const entry of fs.readdirSync(DIST)) {
  if (BUNDLE_FILE_RE.test(entry) && !generatedFiles.has(entry)) {
    fs.unlinkSync(path.join(DIST, entry));
  }
}

// 6. Write dist/asset-manifest.json
const buildHash = contentHash(
  Object.keys(builtAssets)
    .sort()
    .map((key) => `${key}:${builtAssets[key]}`)
    .join('\n')
);
const manifest = {
  buildHash,
  assets: {
    'app.min.css': builtAssets['app.min.css'],
    'glass-ios.min.css': builtAssets['glass-ios.min.css'],
    'wrapped.min.css': builtAssets['wrapped.min.css'],
    'app.min.js': builtAssets['app.min.js'],
  },
};
fs.writeFileSync(path.join(DIST, 'asset-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

// 7. Rewrite bundle references in index.html, wrapped/index.html, and sw.js
function rewriteFile(relPath, updater) {
  const fullPath = path.join(ROOT, relPath);
  const before = fs.readFileSync(fullPath, 'utf8');
  const after = updater(before);
  if (after !== before) {
    fs.writeFileSync(fullPath, after, 'utf8');
  }
}

const relAsset = (logicalName) => manifest.assets[logicalName].replace(/^\/+/, '');

rewriteFile('index.html', (html) =>
  html
    .replace(/dist\/app(?:\.[a-f0-9]{8,})?\.min\.css(?:\?[^"']*)?/g, relAsset('app.min.css'))
    .replace(/dist\/glass-ios(?:\.[a-f0-9]{8,})?\.min\.css(?:\?[^"']*)?/g, relAsset('glass-ios.min.css'))
    .replace(/dist\/app(?:\.[a-f0-9]{8,})?\.min\.js(?:\?[^"']*)?/g, relAsset('app.min.js'))
);

rewriteFile('wrapped/index.html', (html) =>
  html.replace(/\.\.\/dist\/wrapped(?:\.[a-f0-9]{8,})?\.min\.css(?:\?[^"']*)?/g, `../${relAsset('wrapped.min.css')}`)
);

rewriteFile('sw.js', (sw) =>
  sw
    .replace(
      /(const VERSION = 'dtunes-shell-v[0-9.]+(?:-[a-z0-9]+)?)(?:-[a-f0-9]{8})?(';)/,
      `$1-${buildHash}$2`
    )
    .replace(/\/dist\/app(?:\.[a-f0-9]{8,})?\.min\.css/g, manifest.assets['app.min.css'])
    .replace(/\/dist\/glass-ios(?:\.[a-f0-9]{8,})?\.min\.css/g, manifest.assets['glass-ios.min.css'])
    .replace(/\/dist\/app(?:\.[a-f0-9]{8,})?\.min\.js/g, manifest.assets['app.min.js'])
    .replace(/\/dist\/wrapped(?:\.[a-f0-9]{8,})?\.min\.css/g, manifest.assets['wrapped.min.css'])
);

// 8. Stage allowlisted public web assets into a clean dist-web/ directory for Vercel
const DIST_WEB = path.join(ROOT, 'dist-web');
const staged = stageStaticOutput(ROOT, DIST_WEB);

// Report exact build sizes (raw, gzip, brotli)
function report(name) {
  const buf = fs.readFileSync(path.join(DIST, name));
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  const br = zlib.brotliCompressSync(buf).length;
  console.log(
    `[build] ${name.padEnd(28)} raw=${(buf.length / 1024).toFixed(1)} KB  gzip=${(gz / 1024).toFixed(1)} KB  br=${(br / 1024).toFixed(1)} KB`
  );
}
for (const out of [...cssOutputs, appJs]) {
  report(out.hashedFilename);
}
console.log(`[build] manifest buildHash=${buildHash}`);
console.log(`[build] staged dist-web/ (${staged.copiedFiles.length} files, ${staged.skippedEntries.length} skipped)`);

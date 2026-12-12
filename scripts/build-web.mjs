#!/usr/bin/env node
/**
 * D'Tunes Web Production Build Pipeline
 * - Compiles Tailwind CSS v3 at build time (eliminates synchronous cdn.tailwindcss.com JIT compiler)
 * - Minifies & bundles CSS -> dist/app.min.css, dist/glass-ios.min.css, dist/wrapped.min.css
 * - Concatenates & minifies all 21 local JS scripts in exact load order -> dist/app.min.js
 * - Preserves global scope semantics for inline HTML handlers & tests
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
fs.mkdirSync(DIST, { recursive: true });

function shortHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);
}

function writeHashedBundle(baseName, ext, content) {
  const hash = shortHash(content);
  const fileName = `${baseName}.${hash}.min.${ext}`;
  fs.writeFileSync(path.join(DIST, fileName), content, 'utf8');
  return fileName;
}

function pruneOldBundles(keepFiles) {
  const keepSet = new Set(keepFiles);
  const bundlePattern = /^(app|glass-ios|wrapped)(?:\.[a-f0-9]{8})?\.min\.(css|js)$/;
  for (const entry of fs.readdirSync(DIST)) {
    if (bundlePattern.test(entry) && !keepSet.has(entry)) {
      fs.unlinkSync(path.join(DIST, entry));
    }
  }
}

function replaceRequired(source, regex, replacement, label) {
  if (!regex.test(source)) {
    throw new Error(`[build] Expected to rewrite ${label}, but no matching tag was found`);
  }
  regex.lastIndex = 0;
  return source.replace(regex, replacement);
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

// 2. Combine base -> styles.css -> components/utilities and minify via esbuild
const twBaseCss = fs.readFileSync(twBaseOut, 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
const twUtilCss = fs.readFileSync(twUtilOut, 'utf8');
const appCssRes = esbuild.transformSync(`${twBaseCss}\n${stylesCss}\n${twUtilCss}`, {
  loader: 'css',
  minify: true,
  target: ['chrome100', 'safari15', 'firefox100'],
});
const appCssFile = writeHashedBundle('app', 'css', appCssRes.code);
for (const tmp of [twBaseIn, twBaseOut, twUtilIn, twUtilOut]) fs.unlinkSync(tmp);

// 3. Minify glass-ios.css and wrapped.css
const cssOutputs = {};
for (const [srcRel, baseName] of [
  ['src/css/glass-ios.css', 'glass-ios'],
  ['src/css/wrapped.css', 'wrapped'],
]) {
  const raw = fs.readFileSync(path.join(ROOT, srcRel), 'utf8');
  const min = esbuild.transformSync(raw, {
    loader: 'css',
    minify: true,
    target: ['chrome100', 'safari15', 'firefox100'],
  });
  cssOutputs[baseName] = writeHashedBundle(baseName, 'css', min.code);
}
const glassIosCssFile = cssOutputs['glass-ios'];
const wrappedCssFile = cssOutputs['wrapped'];

// 4. Concatenate & minify all local JS files in exact index.html execution order
const jsOrder = [
  'src/js/preload.js',
  'src/js/dverseClient.js',
  'src/js/ai.js',
  'src/js/recommendationClient.js',
  'src/js/utils.js',
  'src/js/api.js',
  'src/js/spotify.js',
  'src/js/timer.js',
  'src/js/state.js',
  'src/js/context-menu.js',
  'src/js/offline.js',
  'src/js/player.js',
  'src/js/visualizer.js',
  'src/js/theme.js',
  'src/js/lyrics.js',
  'src/js/ui.js',
  'src/js/search.js',
  'src/js/ai-hub.js',
  'src/js/main.js',
  'src/js/desktop.js',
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
const appJsFile = writeHashedBundle('app', 'js', appJsRes.code);

// 5. Prune stale hashed/unhashed bundles from dist/
pruneOldBundles([appCssFile, glassIosCssFile, wrappedCssFile, appJsFile]);

// 6. Rewrite index.html and wrapped/index.html to exact content-hashed bundle paths (no ?v= query strings)
const indexHtmlPath = path.join(ROOT, 'index.html');
let indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
indexHtml = replaceRequired(
  indexHtml,
  /(href=["'])dist\/app(?:\.[a-f0-9]{8})?\.min\.css(?:\?[^"']*)?(["'])/g,
  `$1dist/${appCssFile}$2`,
  'index.html dist/app.*.min.css links'
);
indexHtml = replaceRequired(
  indexHtml,
  /(href=["'])dist\/glass-ios(?:\.[a-f0-9]{8})?\.min\.css(?:\?[^"']*)?(["'])/g,
  `$1dist/${glassIosCssFile}$2`,
  'index.html dist/glass-ios.*.min.css link'
);
indexHtml = replaceRequired(
  indexHtml,
  /((?:href|src)=["'])dist\/app(?:\.[a-f0-9]{8})?\.min\.js(?:\?[^"']*)?(["'])/g,
  `$1dist/${appJsFile}$2`,
  'index.html dist/app.*.min.js preload and script'
);
fs.writeFileSync(indexHtmlPath, indexHtml, 'utf8');

const wrappedHtmlPath = path.join(ROOT, 'wrapped', 'index.html');
let wrappedHtml = fs.readFileSync(wrappedHtmlPath, 'utf8');
wrappedHtml = replaceRequired(
  wrappedHtml,
  /(href=["']\.\.\/)dist\/wrapped(?:\.[a-f0-9]{8})?\.min\.css(?:\?[^"']*)?(["'])/g,
  `$1dist/${wrappedCssFile}$2`,
  'wrapped/index.html dist/wrapped.*.min.css link'
);
fs.writeFileSync(wrappedHtmlPath, wrappedHtml, 'utf8');

// 7. Generate deterministic service worker manifest (dist/sw-manifest.js)
const shell = [
  '/',
  '/index.html',
  '/manifest.json',
  '/DTunes.svg',
  '/favicon.ico',
  '/assets/favicon.png',
  '/assets/apple-touch-icon.png',
  '/assets/mezzotint-grain.png',
  `/dist/${appCssFile}`,
  `/dist/${glassIosCssFile}`,
  `/dist/${appJsFile}`,
  '/wrapped/index.html',
  `/dist/${wrappedCssFile}`,
  '/src/js/wrappedEngine.js',
  '/src/js/wrapped.js',
];

const revisionHasher = crypto.createHash('sha256');
for (const assetPath of shell) {
  revisionHasher.update(assetPath);
  const diskRel = assetPath === '/' ? 'index.html' : assetPath.replace(/^\/+/, '');
  const fullPath = path.join(ROOT, diskRel);
  if (fs.existsSync(fullPath)) {
    revisionHasher.update(fs.readFileSync(fullPath));
  }
}
const revision = `dtunes-shell-${revisionHasher.digest('hex').slice(0, 12)}`;

const swManifestSource = `/* Auto-generated by scripts/build-web.mjs — do not edit manually. */
self.__DTUNES_SW_MANIFEST = ${JSON.stringify(
  {
    version: revision,
    shell,
    bundles: {
      appCss: `/dist/${appCssFile}`,
      glassIosCss: `/dist/${glassIosCssFile}`,
      wrappedCss: `/dist/${wrappedCssFile}`,
      appJs: `/dist/${appJsFile}`,
    },
  },
  null,
  2
)};
`;
fs.writeFileSync(path.join(DIST, 'sw-manifest.js'), swManifestSource, 'utf8');

// Report exact build sizes (raw, gzip, brotli)
function report(name) {
  const buf = fs.readFileSync(path.join(DIST, name));
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  const br = zlib.brotliCompressSync(buf).length;
  console.log(
    `[build] ${name.padEnd(28)} raw=${(buf.length / 1024).toFixed(1)} KB  gzip=${(gz / 1024).toFixed(1)} KB  br=${(br / 1024).toFixed(1)} KB`
  );
}
report(appCssFile);
report(glassIosCssFile);
report(wrappedCssFile);
report(appJsFile);
console.log(`[build] sw-manifest.js               version=${revision}`);

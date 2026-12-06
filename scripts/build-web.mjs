#!/usr/bin/env node
/**
 * D'Tunes Web Production Build Pipeline
 * - Compiles Tailwind CSS v3 at build time (eliminates synchronous cdn.tailwindcss.com JIT compiler)
 * - Minifies & bundles CSS -> dist/app.min.css, dist/glass-ios.min.css, dist/wrapped.min.css
 * - Concatenates & minifies all 21 local JS scripts in exact load order -> dist/app.min.js
 * - Preserves global scope semantics for inline HTML handlers & tests
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST = path.join(ROOT, 'dist');
fs.mkdirSync(DIST, { recursive: true });

// 1. Compile Tailwind CSS v3 statically
const twBin = path.join(ROOT, 'node_modules', '.bin', 'tailwindcss');
const twOut = path.join(DIST, 'tailwind.generated.css');
execFileSync(twBin, [
  '-c', path.join(ROOT, 'tailwind.config.js'),
  '-i', path.join(ROOT, 'src/css/tailwind.input.css'),
  '-o', twOut,
  '--minify',
], { cwd: ROOT, stdio: 'inherit' });

// 2. Combine Tailwind + src/css/styles.css and minify via esbuild
const twCss = fs.readFileSync(twOut, 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
const appCssRes = esbuild.transformSync(`${twCss}\n${stylesCss}`, {
  loader: 'css',
  minify: true,
  target: ['chrome100', 'safari15', 'firefox100'],
});
fs.writeFileSync(path.join(DIST, 'app.min.css'), appCssRes.code, 'utf8');
fs.unlinkSync(twOut);

// 3. Minify glass-ios.css and wrapped.css
for (const [srcRel, dstName] of [
  ['src/css/glass-ios.css', 'glass-ios.min.css'],
  ['src/css/wrapped.css', 'wrapped.min.css'],
]) {
  const raw = fs.readFileSync(path.join(ROOT, srcRel), 'utf8');
  const min = esbuild.transformSync(raw, {
    loader: 'css',
    minify: true,
    target: ['chrome100', 'safari15', 'firefox100'],
  });
  fs.writeFileSync(path.join(DIST, dstName), min.code, 'utf8');
}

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
fs.writeFileSync(path.join(DIST, 'app.min.js'), appJsRes.code, 'utf8');

// Report exact build sizes (raw, gzip, brotli)
function report(name) {
  const buf = fs.readFileSync(path.join(DIST, name));
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  const br = zlib.brotliCompressSync(buf).length;
  console.log(
    `[build] ${name.padEnd(20)} raw=${(buf.length / 1024).toFixed(1)} KB  gzip=${(gz / 1024).toFixed(1)} KB  br=${(br / 1024).toFixed(1)} KB`
  );
}
report('app.min.css');
report('glass-ios.min.css');
report('wrapped.min.css');
report('app.min.js');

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

// 2. Combine base -> tokens.css -> styles.css -> components/utilities and minify via esbuild
const twBaseCss = fs.readFileSync(twBaseOut, 'utf8');
const tokensCss = fs.readFileSync(path.join(ROOT, 'src/css/tokens.css'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
const twUtilCss = fs.readFileSync(twUtilOut, 'utf8');
const appCssRes = esbuild.transformSync(`${twBaseCss}\n${tokensCss}\n${stylesCss}\n${twUtilCss}`, {
  loader: 'css',
  minify: true,
  target: ['chrome100', 'safari15', 'firefox100'],
});
fs.writeFileSync(path.join(DIST, 'app.min.css'), appCssRes.code, 'utf8');
for (const tmp of [twBaseIn, twBaseOut, twUtilIn, twUtilOut]) fs.unlinkSync(tmp);

// 3. Minify glass-ios.css and wrapped.css (inline tokens.css into wrapped.min.css)
for (const [srcRel, dstName] of [
  ['src/css/glass-ios.css', 'glass-ios.min.css'],
  ['src/css/wrapped.css', 'wrapped.min.css'],
]) {
  let raw = fs.readFileSync(path.join(ROOT, srcRel), 'utf8');
  if (srcRel === 'src/css/wrapped.css') {
    raw = `${tokensCss}\n${raw.replace(/@import\s+url\(['"]\.\/tokens\.css['"]\);\s*/g, '')}`;
  }
  const min = esbuild.transformSync(raw, {
    loader: 'css',
    minify: true,
    target: ['chrome100', 'safari15', 'firefox100'],
  });
  fs.writeFileSync(path.join(DIST, dstName), min.code, 'utf8');
}

// 4. Concatenate & minify core boot JS + 4 classic-script lazy chunks in exact execution order
const jsBundles = {
  'app-core.min.js': [
    'src/js/preload.js',
    'src/js/streamHealthClient.js',
    'src/js/utils.js',
    'src/js/a11y-state.js',
    'src/js/api.js',
    'src/js/state.js',
    'src/js/player.js',
    'src/js/theme.js',
    'src/js/ui.js',
    'src/js/search.js',
    'src/js/main.js',
  ],
  'chunk-auth.min.js': [
    'src/js/dverseClient.js',
  ],
  'chunk-ai.min.js': [
    'src/js/musicAuth.js',
    'src/js/ai.js',
    'src/js/recommendationClient.js',
    'src/js/ai-hub.js',
  ],
  'chunk-media.min.js': [
    'src/js/offline.js',
    'src/js/spotify.js',
    'src/js/timer.js',
    'src/js/context-menu.js',
    'src/js/visualizer.js',
    'src/js/lyrics.js',
  ],
  'chunk-platform.min.js': [
    'src/js/desktop.js',
    'haptics.js',
  ],
};

for (const [outName, files] of Object.entries(jsBundles)) {
  const combinedJs = files
    .map((rel) => {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      return `/* === ${rel} === */\n${content}\n;`;
    })
    .join('\n');

  const res = esbuild.transformSync(combinedJs, {
    loader: 'js',
    minify: true,
    target: 'es2020',
    legalComments: 'none',
  });
  fs.writeFileSync(path.join(DIST, outName), res.code, 'utf8');
}

// Remove legacy monolithic bundle if present
const legacyAppMin = path.join(DIST, 'app.min.js');
if (fs.existsSync(legacyAppMin)) fs.unlinkSync(legacyAppMin);

// Report exact build sizes (raw, gzip, brotli-11, brotli-5)
function report(name) {
  const buf = fs.readFileSync(path.join(DIST, name));
  const gz = zlib.gzipSync(buf, { level: 9 }).length;
  const br5 = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
  }).length;
  const br11 = zlib.brotliCompressSync(buf).length;
  console.log(
    `[build] ${name.padEnd(22)} raw=${(buf.length / 1024).toFixed(1)} KB  gzip=${(gz / 1024).toFixed(1)} KB  br5=${(br5 / 1024).toFixed(1)} KB  br11=${(br11 / 1024).toFixed(1)} KB`
  );
}
report('app.min.css');
report('glass-ios.min.css');
report('wrapped.min.css');
for (const outName of Object.keys(jsBundles)) {
  report(outName);
}

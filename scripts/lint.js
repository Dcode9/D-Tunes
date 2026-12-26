#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function listJsFiles(dirRel) {
  const dirAbs = path.join(ROOT, dirRel);
  if (!fs.existsSync(dirAbs)) return [];
  return fs
    .readdirSync(dirAbs)
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => path.join(dirRel, name));
}

const filesToCheck = [
  'server.js',
  'api/index.js',
  'main.js',
  'preload.js',
  'build_exe.js',
  ...listJsFiles('lib'),
  ...listJsFiles('src/js'),
];

let failed = 0;
for (const relPath of filesToCheck) {
  const absPath = path.join(ROOT, relPath);
  if (!fs.existsSync(absPath)) {
    console.error(`[lint] Missing expected file: ${relPath}`);
    failed += 1;
    continue;
  }
  const res = spawnSync(process.execPath, ['--check', absPath], {
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    console.error(`[lint] Syntax check failed: ${relPath}`);
    failed += 1;
  }
}

if (failed > 0) {
  console.error(`[lint] ${failed} file(s) failed syntax check.`);
  process.exit(1);
}

console.log(`[lint] Syntax OK across ${filesToCheck.length} files.`);

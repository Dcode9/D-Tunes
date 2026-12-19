#!/usr/bin/env node
/**
 * D'Tunes Full-Repository JavaScript Syntax Lint Runner
 * Runs `node --check` on all shipped runtime, serverless, desktop,
 * service worker, build, and bundled JS files without external dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const EXPLICIT_FILES = [
  'server.js',
  'api/index.js',
  'sw.js',
  'haptics.js',
  'main.js',
  'preload.js',
  'winVolume.js',
  'build_exe.js',
  'build_store_package.js',
  'dist/app.min.js',
];

const DIRECTORY_GLOBS = [
  { dir: 'scripts', ext: '.mjs' },
  { dir: 'lib', ext: '.js' },
  { dir: 'src/js', ext: '.js' },
];

function collectTargets() {
  const seen = new Set();
  const targets = [];

  for (const rel of EXPLICIT_FILES) {
    if (!seen.has(rel)) {
      seen.add(rel);
      targets.push(rel);
    }
  }

  for (const { dir, ext } of DIRECTORY_GLOBS) {
    const absDir = path.join(ROOT, dir);
    if (!fs.existsSync(absDir)) {
      throw new Error(`Expected directory not found: ${dir}`);
    }
    const entries = fs
      .readdirSync(absDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(ext))
      .map((entry) => path.posix.join(dir, entry.name))
      .sort();

    for (const rel of entries) {
      if (!seen.has(rel)) {
        seen.add(rel);
        targets.push(rel);
      }
    }
  }

  return targets;
}

const targets = collectTargets();
const failures = [];

for (const rel of targets) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) {
    failures.push({ file: rel, error: 'File not found' });
    continue;
  }
  try {
    execFileSync(process.execPath, ['--check', abs], {
      cwd: ROOT,
      stdio: 'pipe',
    });
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : err.message;
    failures.push({ file: rel, error: stderr });
  }
}

if (failures.length > 0) {
  console.error(`[lint] Failed syntax checks (${failures.length}/${targets.length}):`);
  for (const failure of failures) {
    console.error(`  - ${failure.file}:\n${failure.error}`);
  }
  process.exit(1);
}

console.log(`[lint] Syntax OK across ${targets.length} files.`);

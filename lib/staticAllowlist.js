'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_STATIC_FILES = new Set([
  'index.html',
  'auth.html',
  'new-year.html',
  'manifest.json',
  'robots.txt',
  'sitemap.xml',
  'favicon.ico',
  'apple-touch-icon.png',
  'DTunes.svg',
  'sw.js',
  'haptics.js',
  'googleb062d678bade36cb.html',
]);

const PUBLIC_STATIC_DIRS = new Set([
  'dist',
  'assets',
  'src',
  'about',
  'auth',
  'downloads',
  'feedback',
  'privacy_policy',
  'wrapped',
  '.well-known',
]);

function isWithinRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function isAllowedStaticRelPath(relPath) {
  if (!relPath || relPath === '.') return false;
  const segments = relPath.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..') return false;
    if (seg.startsWith('.') && !(i === 0 && seg === '.well-known')) {
      return false;
    }
  }
  if (segments.length === 1) {
    return PUBLIC_STATIC_FILES.has(segments[0]) || PUBLIC_STATIC_DIRS.has(segments[0]);
  }
  return PUBLIC_STATIC_DIRS.has(segments[0]);
}

function toPosixRel(rootDir, targetPath) {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

/**
 * Recreates a clean output directory and copies only allowlisted public files
 * and directories from sourceRoot, excluding hidden dotfiles (except top-level
 * .well-known) and rejecting symlinks that escape sourceRoot or the allowlist.
 */
function stageStaticOutput(sourceRoot, outputDir) {
  const resolvedSource = path.resolve(sourceRoot);
  const resolvedOutput = path.resolve(outputDir);
  if (resolvedSource === resolvedOutput) {
    throw new Error('outputDir must be distinct from sourceRoot');
  }

  const sourceRootReal = fs.realpathSync(resolvedSource);
  fs.rmSync(resolvedOutput, { recursive: true, force: true });
  fs.mkdirSync(resolvedOutput, { recursive: true });

  const copiedFiles = [];
  const skippedEntries = [];
  const visitedDirs = new Set();

  function validateRealTarget(candidatePath, relPath) {
    let realPath;
    try {
      realPath = fs.realpathSync(candidatePath);
    } catch {
      skippedEntries.push({ relPath, reason: 'broken_symlink_or_missing' });
      return null;
    }
    if (!isWithinRoot(sourceRootReal, realPath)) {
      skippedEntries.push({ relPath, reason: 'escapes_root' });
      return null;
    }
    const realRelPath = toPosixRel(sourceRootReal, realPath);
    if (!isAllowedStaticRelPath(realRelPath)) {
      skippedEntries.push({ relPath, reason: 'disallowed_target' });
      return null;
    }
    return { realPath, realRelPath };
  }

  function copyFileIfAllowed(srcPath, relPath) {
    if (!isAllowedStaticRelPath(relPath)) {
      skippedEntries.push({ relPath, reason: 'disallowed_path' });
      return;
    }
    const validated = validateRealTarget(srcPath, relPath);
    if (!validated) return;

    let stat;
    try {
      stat = fs.statSync(validated.realPath);
    } catch {
      skippedEntries.push({ relPath, reason: 'stat_failed' });
      return;
    }
    if (!stat.isFile()) return;

    const destPath = path.join(resolvedOutput, ...relPath.split('/'));
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(validated.realPath, destPath);
    copiedFiles.push(relPath);
  }

  function copyDirRecursive(srcDir, relDir) {
    if (!isAllowedStaticRelPath(relDir)) {
      skippedEntries.push({ relPath: relDir, reason: 'disallowed_dir' });
      return;
    }
    const validated = validateRealTarget(srcDir, relDir);
    if (!validated) return;
    if (visitedDirs.has(validated.realPath)) return;
    visitedDirs.add(validated.realPath);

    let entries;
    try {
      entries = fs.readdirSync(validated.realPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const childRel = `${relDir}/${entry.name}`;
      const childSrc = path.join(srcDir, entry.name);
      if (!isAllowedStaticRelPath(childRel)) {
        skippedEntries.push({ relPath: childRel, reason: 'disallowed_path' });
        continue;
      }

      let lstat;
      try {
        lstat = fs.lstatSync(childSrc);
      } catch {
        skippedEntries.push({ relPath: childRel, reason: 'lstat_failed' });
        continue;
      }

      if (lstat.isSymbolicLink()) {
        const target = validateRealTarget(childSrc, childRel);
        if (!target) continue;
        let targetStat;
        try {
          targetStat = fs.statSync(target.realPath);
        } catch {
          skippedEntries.push({ relPath: childRel, reason: 'broken_symlink' });
          continue;
        }
        if (targetStat.isDirectory()) {
          copyDirRecursive(childSrc, childRel);
        } else if (targetStat.isFile()) {
          copyFileIfAllowed(childSrc, childRel);
        }
      } else if (lstat.isDirectory()) {
        copyDirRecursive(childSrc, childRel);
      } else if (lstat.isFile()) {
        copyFileIfAllowed(childSrc, childRel);
      }
    }
  }

  for (const filename of PUBLIC_STATIC_FILES) {
    const srcPath = path.join(resolvedSource, filename);
    if (!fs.existsSync(srcPath)) continue;
    copyFileIfAllowed(srcPath, filename);
  }

  for (const dirName of PUBLIC_STATIC_DIRS) {
    const srcDir = path.join(resolvedSource, dirName);
    if (!fs.existsSync(srcDir)) continue;
    let lstat;
    try {
      lstat = fs.lstatSync(srcDir);
    } catch {
      continue;
    }
    if (lstat.isDirectory() || lstat.isSymbolicLink()) {
      copyDirRecursive(srcDir, dirName);
    }
  }

  return {
    outputDir: resolvedOutput,
    copiedFiles,
    skippedEntries,
  };
}

module.exports = {
  PUBLIC_STATIC_FILES,
  PUBLIC_STATIC_DIRS,
  isWithinRoot,
  isAllowedStaticRelPath,
  stageStaticOutput,
};

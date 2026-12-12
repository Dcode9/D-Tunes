#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function readVersions(rootDir = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const preloadSrc = fs.readFileSync(path.join(rootDir, 'preload.js'), 'utf8');
  const buildExeSrc = fs.readFileSync(path.join(rootDir, 'build_exe.js'), 'utf8');

  const preloadMatch = preloadSrc.match(/version:\s*['"]([^'"]+)['"]/);
  const buildExeMatch = buildExeSrc.match(/appVersion:\s*['"]([^'"]+)['"]/);

  return {
    packageJson: pkg.version || null,
    preloadJs: preloadMatch ? preloadMatch[1] : null,
    buildExeJs: buildExeMatch ? buildExeMatch[1] : null,
  };
}

function checkVersionParity({ rootDir = ROOT, tag = '' } = {}) {
  const versions = readVersions(rootDir);
  const errors = [];

  if (!versions.packageJson) errors.push('Missing version in package.json');
  if (!versions.preloadJs) errors.push('Missing version in preload.js');
  if (!versions.buildExeJs) errors.push('Missing appVersion in build_exe.js');

  if (versions.packageJson && versions.preloadJs && versions.packageJson !== versions.preloadJs) {
    errors.push(`Version mismatch: package.json (${versions.packageJson}) !== preload.js (${versions.preloadJs})`);
  }
  if (versions.packageJson && versions.buildExeJs && versions.packageJson !== versions.buildExeJs) {
    errors.push(`Version mismatch: package.json (${versions.packageJson}) !== build_exe.js (${versions.buildExeJs})`);
  }

  const cleanTag = String(tag || '').trim();
  if (cleanTag) {
    const normalizedTag = cleanTag.startsWith('v') ? cleanTag.slice(1) : cleanTag;
    if (versions.packageJson && normalizedTag !== versions.packageJson) {
      errors.push(`Tag mismatch: tag ${cleanTag} (${normalizedTag}) !== package.json (${versions.packageJson})`);
    }
  }

  return {
    ok: errors.length === 0,
    versions,
    errors,
  };
}

if (require.main === module) {
  const tagArgIdx = process.argv.indexOf('--tag');
  const cliTag = tagArgIdx !== -1 ? process.argv[tagArgIdx + 1] : '';
  const envTag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : '';
  const tag = cliTag || envTag || '';

  const result = checkVersionParity({ tag });
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`[version-parity] ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `[version-parity] OK: package.json=${result.versions.packageJson}, preload.js=${result.versions.preloadJs}, build_exe.js=${result.versions.buildExeJs}${tag ? `, tag=${tag}` : ''}`
  );
}

module.exports = { readVersions, checkVersionParity };

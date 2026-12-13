'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class AsyncMutex {
  constructor() {
    this._tail = Promise.resolve();
  }

  async runExclusive(fn) {
    const prev = this._tail;
    let release;
    this._tail = new Promise((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

function parseIndexFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Offline index must be a JSON object');
  }
  return parsed;
}

function readOfflineIndex(indexPath) {
  try {
    const primary = parseIndexFile(indexPath);
    if (primary !== null) return primary;
  } catch (_) {
    // Primary file missing, truncated, or corrupted — fall back to backup
  }

  const backupPath = `${indexPath}.bak`;
  try {
    const backup = parseIndexFile(backupPath);
    if (backup !== null) return backup;
  } catch (_) {
    // Backup also unavailable or invalid
  }

  return {};
}

function writeOfflineIndex(index, indexPath) {
  const dir = path.dirname(indexPath);
  fs.mkdirSync(dir, { recursive: true });

  const payload = JSON.stringify(index, null, 2);
  const tmpPath = `${indexPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const backupPath = `${indexPath}.bak`;

  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    if (fs.existsSync(indexPath)) {
      let existingValid = false;
      try {
        existingValid = parseIndexFile(indexPath) !== null;
      } catch (_) {
        existingValid = false;
      }
      if (existingValid) {
        fs.copyFileSync(indexPath, backupPath);
      }
    }

    fs.renameSync(tmpPath, indexPath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

module.exports = {
  AsyncMutex,
  readOfflineIndex,
  writeOfflineIndex
};

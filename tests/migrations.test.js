'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(ROOT, 'db', 'migrations');
const SQL_VERIFY_SCRIPT = path.join(ROOT, 'db', 'tests', '008_harden_dtunes_tracks_rls.test.sql');
const MIGRATION_PATTERN = /^(\d{3})_([a-z0-9_]+)\.sql$/;

/**
 * Validates a list of migration filenames for naming pattern, uniqueness,
 * and strict sequential numbering starting at 001.
 *
 * @param {string[]} filenames
 * @returns {{ prefix: string, version: number, filename: string }[]}
 */
function validateMigrationFilenames(filenames, options = {}) {
  assert.ok(Array.isArray(filenames) && filenames.length > 0, 'db/migrations/ must contain at least one .sql file');

  const reservedVersions = options.reservedVersions instanceof Set ? options.reservedVersions : new Set();
  const sorted = [...filenames].sort();
  const seenPrefixes = new Map();
  const parsed = [];

  for (const filename of sorted) {
    const match = MIGRATION_PATTERN.exec(filename);
    assert.ok(
      match,
      `Migration filename "${filename}" must match ${MIGRATION_PATTERN} (e.g. 001_example_migration.sql)`,
    );

    const prefix = match[1];
    const version = Number.parseInt(prefix, 10);

    if (seenPrefixes.has(prefix)) {
      assert.fail(
        `Duplicate migration numeric prefix "${prefix}": "${seenPrefixes.get(prefix)}" collides with "${filename}"`,
      );
    }
    seenPrefixes.set(prefix, filename);
    parsed.push({ prefix, version, filename });
  }

  let expectedVersion = 1;
  for (let i = 0; i < parsed.length; i += 1) {
    while (reservedVersions.has(expectedVersion) && parsed[i].version > expectedVersion) {
      expectedVersion += 1;
    }
    const expectedPrefix = String(expectedVersion).padStart(3, '0');
    assert.equal(
      parsed[i].version,
      expectedVersion,
      `Migration "${parsed[i].filename}" is out of sequence: expected prefix "${expectedPrefix}", got "${parsed[i].prefix}"`,
    );
    expectedVersion += 1;
  }

  return parsed;
}

// Version 022 is reserved for the parallel taste-snapshot RPC expansion PR.
const RESERVED_MIGRATION_VERSIONS = new Set([22]);

test('db/migrations/ files follow naming convention, have unique prefixes, and increment sequentially', () => {
  const entries = fs.readdirSync(MIGRATIONS_DIR, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name);

  const nonSqlFiles = entries
    .filter((entry) => !entry.isFile() || !entry.name.endsWith('.sql'))
    .map((entry) => entry.name);
  assert.deepEqual(nonSqlFiles, [], `Unexpected non-.sql entries in db/migrations/: ${nonSqlFiles.join(', ')}`);

  const parsed = validateMigrationFilenames(sqlFiles, { reservedVersions: RESERVED_MIGRATION_VERSIONS });

  // Verify the renumbered cloud sync and telemetry migrations are present at their canonical versions.
  const byFilename = new Map(parsed.map((item) => [item.filename, item.prefix]));
  assert.equal(byFilename.get('008_harden_dtunes_tracks_rls.sql'), '008');
  assert.equal(byFilename.get('009_cloud_sync_hardening.sql'), '009');
  assert.equal(byFilename.get('010_stream_health_telemetry.sql'), '010');
});

test('SQL verification harness includes every migration from 005 through the latest migration', () => {
  const sqlFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const parsed = validateMigrationFilenames(sqlFiles, { reservedVersions: RESERVED_MIGRATION_VERSIONS });
  const harnessSql = fs.readFileSync(SQL_VERIFY_SCRIPT, 'utf8');

  const coveredMigrations = parsed.filter((item) => item.version >= 5);
  assert.ok(coveredMigrations.length >= 6, 'Expected migrations 005 through at least 010');

  for (const item of coveredMigrations) {
    const includePattern = new RegExp(`\\\\i db/migrations/${item.filename.replace(/\./g, '\\.')}`);
    assert.match(
      harnessSql,
      includePattern,
      `SQL verification harness must include db/migrations/${item.filename}`,
    );
  }
});

test('validateMigrationFilenames rejects duplicate numeric prefixes', () => {
  assert.throws(
    () =>
      validateMigrationFilenames([
        '001_recommendations.sql',
        '002_dtunes_library.sql',
        '002_colliding_migration.sql',
      ]),
    /Duplicate migration numeric prefix "002"/,
  );
});

test('validateMigrationFilenames rejects invalid filenames and sequence gaps', () => {
  assert.throws(
    () => validateMigrationFilenames(['001_BadCase.sql']),
    /must match/,
  );
  assert.throws(
    () => validateMigrationFilenames(['01_short_prefix.sql']),
    /must match/,
  );
  assert.throws(
    () => validateMigrationFilenames(['001_first.sql', '003_skipped_second.sql']),
    /out of sequence: expected prefix "002", got "003"/,
  );
});

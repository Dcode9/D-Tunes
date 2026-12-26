'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MIGRATION_005 = path.join(ROOT, 'db', 'migrations', '005_cloud_sync_schema.sql');
const MIGRATION_008 = path.join(ROOT, 'db', 'migrations', '008_harden_dtunes_tracks_rls.sql');
const MIGRATION_009 = path.join(ROOT, 'db', 'migrations', '013_restrict_dtunes_tracks_inserts.sql');
const SQL_TEST_008 = path.join(ROOT, 'db', 'tests', '008_harden_dtunes_tracks_rls.test.sql');
const SQL_TEST_009 = path.join(ROOT, 'db', 'tests', '013_restrict_dtunes_tracks_inserts.test.sql');

const RESTRICTED_TABLES = [
  'dtunes_history',
  'dtunes_likes',
  'dtunes_library',
  'dtunes_playlist_items',
  'dtunes_search_history',
  'dtunes_listening_stats',
];

test('008_harden_dtunes_tracks_rls.sql drops FOR ALL policy, splits SELECT/INSERT, revokes UPDATE/DELETE, and enforces ON DELETE RESTRICT', () => {
  const sql = fs.readFileSync(MIGRATION_008, 'utf8');

  assert.match(sql, /drop policy if exists "Users manage own dtunes_tracks rows" on public\.dtunes_tracks;/i);
  assert.match(sql, /for select\s+to authenticated\s+using \(true\)/i);
  assert.match(sql, /for insert\s+to authenticated\s+with check \(true\)/i);
  assert.match(sql, /revoke update,\s*delete on table public\.dtunes_tracks from authenticated,\s*anon;/i);
  assert.match(sql, /on delete restrict/i);

  for (const table of RESTRICTED_TABLES) {
    assert.ok(sql.includes(`'${table}'`), `008 migration should cover ${table}`);
  }
});

test('013_restrict_dtunes_tracks_inserts.sql drops open INSERT policy and revokes INSERT from authenticated and anon', () => {
  const sql = fs.readFileSync(MIGRATION_009, 'utf8');

  assert.match(sql, /alter table public\.dtunes_tracks enable row level security;/i);
  assert.match(sql, /drop policy if exists "Authenticated users can insert dtunes_tracks" on public\.dtunes_tracks;/i);
  assert.match(sql, /for select\s+to authenticated\s+using \(true\)/i);
  assert.match(sql, /revoke insert on table public\.dtunes_tracks from authenticated,\s*anon;/i);
  assert.doesNotMatch(sql, /for insert\s+to authenticated/i);
});

test('005_cloud_sync_schema.sql matches migration 009 and does not recreate open INSERT policy or CASCADE FKs on dtunes_tracks', () => {
  const sql = fs.readFileSync(MIGRATION_005, 'utf8');

  assert.doesNotMatch(
    sql,
    /create policy "Users manage own %I rows" on public\.%I for all to authenticated using \(true\) with check \(true\)/i,
    '005 must not recreate FOR ALL policy on dtunes_tracks',
  );
  assert.doesNotMatch(
    sql,
    /on public\.dtunes_tracks for insert to authenticated with check \(true\)/i,
    '005 must not recreate open INSERT policy on dtunes_tracks',
  );
  assert.doesNotMatch(
    sql,
    /references public\.dtunes_tracks \(id\) on delete cascade/i,
    '005 must not declare ON DELETE CASCADE referencing public.dtunes_tracks (id)',
  );

  assert.match(sql, /drop policy if exists "Authenticated users can insert dtunes_tracks" on public\.dtunes_tracks;/i);
  assert.match(sql, /on public\.dtunes_tracks for select to authenticated using \(true\)/i);
  assert.match(sql, /revoke insert,\s*update,\s*delete on table public\.dtunes_tracks from authenticated,\s*anon;/i);
  assert.match(sql, /track_id text references public\.dtunes_tracks \(id\) on delete set null/i);
});

test('SQL policy verification script exists and exercises migrations 005 through 008', () => {
  const sql = fs.readFileSync(SQL_TEST_008, 'utf8');

  assert.match(sql, /\\i db\/migrations\/005_cloud_sync_schema\.sql/);
  assert.match(sql, /\\i db\/migrations\/006_api_persistence\.sql/);
  assert.match(sql, /\\i db\/migrations\/007_mix_feedback\.sql/);
  assert.match(sql, /\\i db\/migrations\/008_harden_dtunes_tracks_rls\.sql/);
  assert.match(sql, /on conflict \(id\) do nothing/i);
  assert.match(sql, /set local role authenticated/i);
  assert.match(sql, /insufficient_privilege/i);
  assert.match(sql, /foreign_key_violation/i);
});

test('SQL policy verification script 009 asserts direct authenticated INSERT fails with insufficient_privilege', () => {
  const sql = fs.readFileSync(SQL_TEST_009, 'utf8');

  assert.match(sql, /\\i db\/migrations\/005_cloud_sync_schema\.sql/);
  assert.match(sql, /\\i db\/migrations\/008_harden_dtunes_tracks_rls\.sql/);
  assert.match(sql, /\\i db\/migrations\/009_cloud_sync_hardening\.sql/);
  assert.match(sql, /\\i db\/migrations\/013_restrict_dtunes_tracks_inserts\.sql/);
  assert.match(sql, /\\i db\/migrations\/017_fix_atomic_sync_rpcs_rls\.sql/);
  assert.match(sql, /set local role service_role/i);
  assert.match(sql, /set local role authenticated/i);
  assert.match(sql, /insert into public\.dtunes_tracks \(id, title\)\s*values \('test-id', 'test'\)/i);
  assert.match(sql, /when insufficient_privilege then/i);
  assert.match(sql, /public\.save_playlist_atomic\(/i);
  assert.match(sql, /public\.upsert_playback_state_atomic\(/i);
  assert.match(sql, /when foreign_key_violation then/i);
});

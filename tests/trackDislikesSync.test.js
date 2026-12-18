'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const apiSecurity = require('../lib/apiSecurity');
const jsonStore = require('../lib/jsonStore');
const legacyDailyMixes = require('../lib/legacyDailyMixes');

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); },
    clear: () => { map.clear(); },
    key: (i) => Array.from(map.keys())[i] || null,
    get length() { return map.size; },
    _map: map,
  };
}

function makeElement(id = '') {
  const classes = new Set();
  return {
    id,
    style: {},
    innerHTML: '',
    textContent: '',
    offsetWidth: 220,
    offsetHeight: 280,
    dataset: {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        if (typeof force === 'boolean') {
          if (force) classes.add(c);
          else classes.delete(c);
          return force;
        }
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c); return true;
      },
      contains: (c) => classes.has(c),
    },
    closest: () => null,
    addEventListener: () => {},
  };
}

test('migrations 015_dtunes_dislikes.sql and 001_recommendations.sql define dtunes_dislikes RLS and dislike event_type', () => {
  const m014 = fs.readFileSync(path.join(ROOT, 'db/migrations/015_dtunes_dislikes.sql'), 'utf8');
  const m001 = fs.readFileSync(path.join(ROOT, 'db/migrations/001_recommendations.sql'), 'utf8');

  assert.match(m014, /create table if not exists public\.dtunes_dislikes/i);
  assert.match(m014, /alter table public\.dtunes_dislikes enable row level security/i);
  assert.match(m014, /Users manage own dtunes_dislikes rows/);
  assert.match(m014, /auth\.uid\(\)\s*=\s*user_id/i);
  assert.match(m014, /alter publication supabase_realtime add table public\.dtunes_dislikes/i);
  assert.match(m014, /alter table public\.dtunes_dislikes replica identity full/i);
  assert.match(m001, /'dislike'/);
});

test('apiSecurity allows event_type "dislike" and jsonStore.recordEvent stores it in user_events', () => {
  const validation = apiSecurity.validateFeedbackBody({
    userId: 'user-dislike-1',
    eventType: 'dislike',
    song: { saavn_id: 'saavn-dis-1', title: 'Hidden Song', primary_artists: 'Artist A' },
  });
  assert.equal(validation.ok, true);
  assert.equal(validation.value.eventType, 'dislike');

  const stored = jsonStore.recordEvent({
    userId: 'user-dislike-test-' + Date.now(),
    eventType: 'dislike',
    song: { saavn_id: 'saavn-dis-1', title: 'Hidden Song', primary_artists: 'Artist A' },
    context: { source: 'manual' },
  });
  assert.equal(stored.event_type, 'dislike');
  assert.equal(stored.song.saavn_id, 'saavn-dis-1');
});

test('fetchRemoteTasteEvents queries dtunes_dislikes and catches missing-table errors gracefully', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const requestedTables = [];

  const mockFetch = async (url) => {
    const parsed = new URL(url);
    const table = parsed.pathname.split('/').pop();
    requestedTables.push(table);

    if (table === 'dtunes_history') {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          track_id: 't-hist',
          played_at: '2026-12-01T10:00:00Z',
          dtunes_tracks: { id: 't-hist', title: 'Played Track', artist: 'Singer 1' },
        }],
      };
    }
    if (table === 'dtunes_dislikes') {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          track_id: 't-dis',
          created_at: '2026-12-02T10:00:00Z',
          dtunes_tracks: { id: 't-dis', title: 'Disliked Track', artist: 'Singer 2' },
        }],
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  const events = await jsonStore.fetchRemoteTasteEvents(userId, {
    fetch: mockFetch,
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'anon-key',
    accessToken: 'jwt-token',
  });

  assert.ok(requestedTables.includes('dtunes_dislikes'));
  const dislikeEvents = events.filter((e) => e.event_type === 'dislike');
  assert.equal(dislikeEvents.length, 1);
  assert.equal(dislikeEvents[0].song.saavn_id, 't-dis');
  assert.equal(dislikeEvents[0].song.title, 'Disliked Track');

  // Unmigrated environment where dtunes_dislikes returns 404/permission error
  const fallbackEvents = await jsonStore.fetchRemoteTasteEvents(userId, {
    fetch: async (url) => {
      const table = new URL(url).pathname.split('/').pop();
      if (table === 'dtunes_dislikes') {
        return { ok: false, status: 404, json: async () => ({ message: 'relation does not exist' }) };
      }
      if (table === 'dtunes_history') {
        return {
          ok: true,
          status: 200,
          json: async () => [{
            track_id: 't-hist',
            played_at: '2026-12-01T10:00:00Z',
            dtunes_tracks: { id: 't-hist', title: 'Played Track', artist: 'Singer 1' },
          }],
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    },
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'anon-key',
    accessToken: 'jwt-token',
  });

  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0].song.saavn_id, 't-hist');
});

test('tasteFromStoreData populates disliked array from dislike events', () => {
  const taste = legacyDailyMixes.tasteFromStoreData({
    recentEvents: [
      {
        event_type: 'like',
        created_at: '2026-12-01T10:00:00Z',
        song: { saavn_id: 's1', title: 'Liked One', primary_artists: 'Artist L' },
      },
      {
        event_type: 'dislike',
        created_at: '2026-12-02T10:00:00Z',
        song: { saavn_id: 's2', title: 'Hidden One', primary_artists: 'Artist H' },
      },
      {
        event_type: 'dislike',
        created_at: '2026-12-01T09:00:00Z',
        song: { saavn_id: 's2', title: 'Hidden One', primary_artists: 'Artist H' },
      },
    ],
    userSongScores: [],
  });

  assert.equal(taste.liked.length, 1);
  assert.equal(taste.disliked.length, 1);
  assert.deepEqual(taste.disliked[0], { title: 'Hidden One', artist: 'Artist H' });
});

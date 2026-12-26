'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { createTestEnvironment } = require('./testHarness');
const { buildVibeMix, buildMixes } = require('../lib/recommendationRoutes');
const vercelHandler = require('../api/index');
const serverHandler = require('../server');

const ROOT = path.join(__dirname, '..');

function makeSong(index, overrides = {}) {
  const title = overrides.title || `Song ${index}`;
  const artist = overrides.artist || `Artist ${index}`;
  return {
    saavn_id: overrides.saavn_id || overrides.id || `s${index}`,
    id: overrides.id || overrides.saavn_id || `s${index}`,
    title,
    name: title,
    primary_artists: artist,
    artist,
    album: overrides.album || `Album ${index}`,
    language: overrides.language || 'telugu',
    duration: 200 + index,
    url: overrides.url !== undefined ? overrides.url : `https://cdn.example.com/audio/${index}.mp3`,
    img: overrides.img !== undefined ? overrides.img : `https://cdn.example.com/art/${index}.jpg`,
  };
}

function createMockReqRes({ method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:3000', ...headers };
  if (body !== undefined) req.body = body;
  req.resume = () => {};

  const response = {
    statusCode: 200,
    headers: {},
    rawChunks: [],
    setHeader(key, value) {
      this.headers[String(key).toLowerCase()] = value;
    },
    writeHead(status, statusMsgOrHeaders, maybeHeaders) {
      this.statusCode = status;
      const hdrs = typeof statusMsgOrHeaders === 'object' && statusMsgOrHeaders !== null
        ? statusMsgOrHeaders
        : (maybeHeaders || {});
      for (const [k, v] of Object.entries(hdrs)) {
        this.headers[String(k).toLowerCase()] = v;
      }
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      this.bodyText = Buffer.concat(this.rawChunks).toString('utf8');
      try {
        this.json = this.bodyText ? JSON.parse(this.bodyText) : null;
      } catch {
        this.json = null;
      }
    },
  };

  return { req, res: response };
}

test('Migration 014 idempotently drops dtunes_user_preferences and dtunes_daily_mixes.language', () => {
  const sql = fs.readFileSync(
    path.join(ROOT, 'db', 'migrations', '014_remove_preferred_language.sql'),
    'utf8'
  );

  assert.match(sql, /alter publication supabase_realtime drop table public\.dtunes_user_preferences/i);
  assert.match(sql, /drop table if exists public\.dtunes_user_preferences/i);
  assert.match(sql, /alter table if exists public\.dtunes_daily_mixes drop column if exists language/i);
  assert.equal(/alter column date_key/i.test(sql), false, 'date_key schema must remain untouched');
});

test('buildVibeMix and buildMixes(your-mix) do not inject preferred-language constraints into AI prompts', async () => {
  const capturedPrompts = [];
  const fakeSaavn = {
    searchSongs: async (_q, limit = 3) => Array.from({ length: limit }, (_, i) => makeSong(i + 1, { language: 'hindi' })),
    getTrending: async (limit = 10) => Array.from({ length: limit }, (_, i) => makeSong(i + 20, { language: 'hindi' })),
    getSong: async () => makeSong(1, { language: 'hindi' }),
    getSongSuggestions: async () => [makeSong(2, { language: 'hindi' })],
    getArtistTopSongs: async () => [makeSong(3, { language: 'hindi' })],
  };
  const fakeAI = async (prompt) => {
    capturedPrompts.push(prompt);
    return {
      title: 'Late Night Drift',
      description: 'Smooth evening vibes',
      styleIndex: 1,
      songs: [{ title: 'Song 1', artist: 'Artist 1' }, { title: 'Song 2', artist: 'Artist 2' }],
      playlists: [{
        categoryTitle: 'Your Mix',
        title: 'Your Mix',
        description: 'Personalized favorites',
        styleIndex: 5,
        songs: [{ title: 'Song 1', artist: 'Artist 1' }]
      }]
    };
  };

  // Vibe Mix ignores any legacy language field and does not constrain the LLM by language
  await buildVibeMix(
    { userId: 'u1', prompt: 'late night drive', language: 'hindi', infuseTaste: false },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.equal(/Preferred Language/i.test(capturedPrompts[0]), false);
  assert.equal(/Prioritize songs in/i.test(capturedPrompts[0]), false);

  // Vibe Mix Time Capsule ignores any legacy language field
  await buildVibeMix(
    { userId: 'u1', prompt: 'time capsule', language: 'tamil', isTimeCapsule: true, infuseTaste: false },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.equal(/Preferred Language/i.test(capturedPrompts[1]), false);
  assert.equal(/Prioritize songs in/i.test(capturedPrompts[1]), false);

  // Your Mix ignores any legacy language field
  await buildMixes(
    { userId: 'u1', type: 'your-mix', language: 'hindi', limit: 15 },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.equal(/Preferred language/i.test(capturedPrompts[2]), false);
  assert.equal(/Prioritize songs in/i.test(capturedPrompts[2]), false);
});

test('GET /api/music/similar and /api/music/artist-radio work without language scoping and keep /api/music/similar CDN-safe', async () => {
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSource, /pathname === '\/api\/music\/similar'[\s\S]*?recommendationDeps\(\{ seedSongId \}(?:\s*,\s*\{[^}]*\})?\)[\s\S]*?getRecommendations\('anonymous', \{ limit, playlistType: PLAYLIST_TYPES\.SIMILAR, seedSongId \}, deps\)/);
  assert.match(serverSource, /pathname === '\/api\/music\/artist-radio'[\s\S]*?recommendationDeps\(\{ seedArtist \}(?:\s*,\s*\{[^}]*\})?\)[\s\S]*?getRecommendations\(userId, \{ limit, playlistType: PLAYLIST_TYPES\.ARTIST_RADIO, seedArtist \}, deps\)/);

  // Live invocation check via vercelHandler (api/index.js) for CDN cache-control rules
  const { req: reqSimPublic, res: resSimPublic } = createMockReqRes({
    method: 'GET',
    url: '/api/music/similar?songId=test-song&limit=15'
  });
  await vercelHandler(reqSimPublic, resSimPublic);
  assert.equal(resSimPublic.statusCode, 200);
  assert.ok(Array.isArray(resSimPublic.json?.songs));
  const expectedSimCache = resSimPublic.json.songs.length > 0
    ? 'public, s-maxage=300, stale-while-revalidate=600'
    : 'no-store, private';
  assert.equal(resSimPublic.headers['cache-control'], expectedSimCache);

  const { req: reqSimPrivate, res: resSimPrivate } = createMockReqRes({
    method: 'GET',
    url: '/api/music/similar?songId=test-song&limit=15&userId=user-42'
  });
  await vercelHandler(reqSimPrivate, resSimPrivate);
  assert.equal(resSimPrivate.statusCode, 200);
  assert.equal(resSimPrivate.headers['cache-control'], 'no-store, private');

  const { req: reqRadio, res: resRadio } = createMockReqRes({
    method: 'GET',
    url: '/api/music/artist-radio?artist=Sid+Sriram&limit=15'
  });
  await serverHandler(reqRadio, resRadio);
  assert.equal(resRadio.statusCode, 200);
  assert.ok(Array.isArray(resRadio.json?.songs));
});




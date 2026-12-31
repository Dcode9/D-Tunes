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

test('Migration 012 idempotently creates dtunes_user_preferences with RLS & realtime and adds language to dtunes_daily_mixes', () => {
  const sql = fs.readFileSync(
    path.join(ROOT, 'db', 'migrations', '012_user_preferences_and_mix_language.sql'),
    'utf8'
  );

  assert.match(sql, /create table if not exists public\.dtunes_user_preferences/i);
  assert.match(sql, /user_id uuid primary key references auth\.users \(id\) on delete cascade/i);
  assert.match(sql, /preferred_language text/i);
  assert.match(sql, /updated_at timestamptz/i);
  assert.match(sql, /alter table public\.dtunes_user_preferences enable row level security/i);
  assert.match(sql, /using \(auth\.uid\(\) = user_id\)/i);
  assert.match(sql, /with check \(auth\.uid\(\) = user_id\)/i);
  assert.match(sql, /alter publication supabase_realtime add table public\.dtunes_user_preferences/i);
  assert.match(sql, /alter table public\.dtunes_user_preferences replica identity full/i);
  assert.match(sql, /alter table public\.dtunes_daily_mixes add column if not exists language text/i);
  assert.equal(/alter column date_key/i.test(sql), false, 'date_key schema must remain untouched');
});




test('buildVibeMix and buildMixes(your-mix) inject explicit language instruction into AI prompts', async () => {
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
      title: 'Hindi Chill',
      description: 'Smooth Hindi evening vibes',
      styleIndex: 1,
      songs: [{ title: 'Song 1', artist: 'Artist 1' }, { title: 'Song 2', artist: 'Artist 2' }],
      playlists: [{
        categoryTitle: 'Your Mix',
        title: 'Your Hindi Mix',
        description: 'Hindi favorites',
        styleIndex: 5,
        songs: [{ title: 'Song 1', artist: 'Artist 1' }]
      }]
    };
  };

  // Vibe Mix with infuseTaste: false MUST still include language
  await buildVibeMix(
    { userId: 'u1', prompt: 'late night drive', language: 'hindi', infuseTaste: false },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.match(capturedPrompts[0], /Preferred Language:\s*hindi/i);
  assert.match(capturedPrompts[0], /Prioritize songs in hindi/i);

  // Vibe Mix Time Capsule MUST include language
  await buildVibeMix(
    { userId: 'u1', prompt: 'time capsule', language: 'tamil', isTimeCapsule: true, infuseTaste: false },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.match(capturedPrompts[1], /Preferred Language:\s*tamil/i);
  assert.match(capturedPrompts[1], /Prioritize songs in tamil/i);

  // Your Mix MUST include language
  await buildMixes(
    { userId: 'u1', type: 'your-mix', language: 'hindi', limit: 15 },
    { saavn: fakeSaavn, callAI: fakeAI, getRecommendations: async () => [] }
  );
  assert.match(capturedPrompts[2], /Preferred language:\s*hindi/i);
  assert.match(capturedPrompts[2], /Prioritize songs in hindi/i);
});

test('GET /api/music/similar and /api/music/artist-radio pass language and keep /api/music/similar CDN-safe', async () => {
  // Verify server.js source routes read language and pass it to recommendationDeps & getRecommendations
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverSource, /pathname === '\/api\/music\/similar'[\s\S]*?recommendationDeps\(\{ seedSongId, language \}(?:\s*,\s*\{[^}]*\})?\)[\s\S]*?getRecommendations\('anonymous', \{ limit, playlistType: PLAYLIST_TYPES\.SIMILAR, seedSongId, language \}, deps\)/);
  assert.match(serverSource, /pathname === '\/api\/music\/artist-radio'[\s\S]*?recommendationDeps\(\{ seedArtist, language \}(?:\s*,\s*\{[^}]*\})?\)[\s\S]*?getRecommendations\(userId, \{ limit, playlistType: PLAYLIST_TYPES\.ARTIST_RADIO, seedArtist, language \}, deps\)/);

  // Live invocation check via vercelHandler (api/index.js) for CDN cache-control rules
  const { req: reqSimPublic, res: resSimPublic } = createMockReqRes({
    method: 'GET',
    url: '/api/music/similar?songId=test-song&limit=15&language=telugu'
  });
  await vercelHandler(reqSimPublic, resSimPublic);
  assert.equal(resSimPublic.statusCode, 200);
  assert.ok(Array.isArray(resSimPublic.json?.songs));
  assert.equal(resSimPublic.headers['cache-control'], 'public, s-maxage=86400, stale-while-revalidate=604800');

  const { req: reqSimPrivate, res: resSimPrivate } = createMockReqRes({
    method: 'GET',
    url: '/api/music/similar?songId=test-song&limit=15&userId=user-42&language=telugu'
  });
  await vercelHandler(reqSimPrivate, resSimPrivate);
  assert.equal(resSimPrivate.statusCode, 200);
  assert.equal(resSimPrivate.headers['cache-control'], 'no-store, private');

  const { req: reqRadio, res: resRadio } = createMockReqRes({
    method: 'GET',
    url: '/api/music/artist-radio?artist=Sid+Sriram&limit=15&language=telugu'
  });
  await serverHandler(reqRadio, resRadio);
  assert.equal(resRadio.statusCode, 200);
  assert.ok(Array.isArray(resRadio.json?.songs));
});




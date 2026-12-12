const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/js/wrappedEngine.js');

const ROOT = path.resolve(__dirname, '..');

test('Wrapped engine handles empty history safely without NaN or crashes', () => {
  const res = engine.computeWrapped({ year: 2026, history: [], listeningStats: [], listeningDaily: [] });
  assert.equal(res.hasData, false);
  assert.equal(res.totalMinutes, 0);
  assert.equal(res.totalPlays, 0);
  assert.equal(res.uniqueTracks, 0);
  assert.equal(res.uniqueArtists, 0);
  assert.equal(res.topSong, null);
  assert.equal(res.topArtist, null);
  assert.equal(res.monthlyActivity.length, 12);
});

test('Wrapped engine computes top songs, split artists, peak month, streak, and persona accurately', () => {
  const history = [
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-01T23:10:00.000Z' },
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-02T23:20:00.000Z' },
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-03T23:30:00.000Z' },
    { id: 't1', title: 'Midnight Echo', artist: 'Arijit Singh, Pritam', album: 'After Hours', duration: 240, played_at: '2026-10-04T23:40:00.000Z' },
    { id: 't2', title: 'City Rain', artist: 'The Weeknd feat. Daft Punk', album: 'Starboy', duration: 210, played_at: '2026-10-05T23:50:00.000Z' },
    { id: 't2', title: 'City Rain', artist: 'The Weeknd feat. Daft Punk', album: 'Starboy', duration: 210, played_at: '2026-06-12T14:00:00.000Z' },
    // Prior year play should be ignored
    { id: 't99', title: 'Old Track 2025', artist: 'Old Artist', duration: 200, played_at: '2025-12-30T10:00:00.000Z' }
  ];

  const res = engine.computeWrapped({ year: 2026, history, userName: 'Dhairya' });
  assert.equal(res.hasData, true);
  assert.equal(res.totalPlays, 6);
  assert.equal(res.uniqueTracks, 2);
  assert.equal(res.topSong.title, 'Midnight Echo');
  assert.equal(res.topSong.playCount, 4);
  assert.equal(res.topArtist.name, 'Arijit Singh');
  assert.equal(res.topArtist.playCount, 4);
  assert.ok(res.topArtists.some((a) => a.name === 'Pritam'));
  assert.ok(res.topArtists.some((a) => a.name === 'The Weeknd'));
  assert.equal(res.peakMonth.label, 'Oct');
  assert.equal(res.longestStreakDays, 5);
  assert.equal(res.userName, 'Dhairya');
  assert.ok(res.persona && res.persona.title);
});

test('Wrapped engine merges listeningDaily and listeningStats without losing Android plays', () => {
  const res = engine.computeWrapped({
    year: 2026,
    history: [],
    listeningStats: [
      {
        track_id: 's1',
        play_count: 15,
        total_duration_ms: 3600000,
        last_played_at: '2026-11-20T12:00:00Z',
        dtunes_tracks: { id: 's1', title: 'Cloud Anthem', artist: 'Coldplay', duration_ms: 240000 }
      }
    ],
    listeningDaily: [
      { day: '2026-11-18', play_count: 5, total_duration_ms: 1200000 },
      { day: '2026-11-19', play_count: 6, total_duration_ms: 1440000 },
      { day: '2026-11-20', play_count: 4, total_duration_ms: 960000 }
    ]
  });

  assert.equal(res.hasData, true);
  assert.equal(res.totalPlays, 15);
  assert.equal(res.totalMinutes, 60);
  assert.equal(res.topSong.title, 'Cloud Anthem');
  assert.equal(res.longestStreakDays, 3);
  assert.equal(res.peakDay.date, '2026-11-19');
});

test('Wrapped engine sanitizes missing or corrupt durations safely', () => {
  const res = engine.computeWrapped({
    year: 2026,
    history: [
      { id: 'bad1', title: 'No Dur', artist: 'Artist A', duration: 'NaN', played_at: '2026-08-01T10:00:00Z' },
      { id: 'bad2', title: 'Huge Dur', artist: 'Artist A', duration_ms: 99999999999, played_at: '2026-08-02T10:00:00Z' }
    ]
  });
  assert.equal(res.hasData, true);
  assert.ok(Number.isFinite(res.totalMinutes) && res.totalMinutes > 0 && res.totalMinutes < 30);
});

test('Demo Wrapped generates complete 2026 experience with D-Tunes-only branding', () => {
  const demo = engine.buildDemoWrapped(2026);
  assert.equal(demo.isDemo, true);
  assert.equal(demo.hasData, true);
  assert.ok(demo.topSongs.length >= 5);
  assert.ok(demo.topArtists.length >= 5);
  assert.ok(demo.totalMinutes > 100);
  assert.ok(demo.peakMonth);
});

test('Wrapped routes, Home banner, service worker, and D-Tunes-only branding are wired properly', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(vercel.rewrites.some((r) => r.source === '/wrapped' && r.destination === '/wrapped/index.html'));

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("'/wrapped': '/wrapped/index.html'"));

  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const swManifestSrc = fs.readFileSync(path.join(ROOT, 'dist/sw-manifest.js'), 'utf8');
  assert.ok(swSrc.includes("'/wrapped/index.html'") && swManifestSrc.includes('"/wrapped/index.html"'));
  assert.ok(swManifestSrc.includes('"/src/js/wrappedEngine.js"'));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="wrapped-2026-banner"'));
  assert.ok(indexHtml.includes('href="/wrapped"'));

  const dverseSrc = fs.readFileSync(path.join(ROOT, 'src/js/dverseClient.js'), 'utf8');
  assert.ok(dverseSrc.includes('async function fetchWrappedData'));

  const wrappedHtml = fs.readFileSync(path.join(ROOT, 'wrapped/index.html'), 'utf8');
  const wrappedJs = fs.readFileSync(path.join(ROOT, 'src/js/wrapped.js'), 'utf8');
  assert.ok(!/jiosaavn|youtube/i.test(wrappedHtml), 'Wrapped HTML must keep third-party providers hidden');
  assert.ok(!/jiosaavn|youtube/i.test(wrappedJs), 'Wrapped JS must keep third-party providers hidden');
});

const { generateWrappedPersona } = require('../lib/wrappedPersonaService.js');

test('Wrapped LLM persona service returns sanitized custom archetype when AI succeeds', async () => {
  const res = await generateWrappedPersona(
    {
      year: 2026,
      totalMinutes: 4200,
      totalPlays: 980,
      uniqueTracks: 190,
      uniqueArtists: 45,
      repeatRatio: 5.1,
      longestStreakDays: 14,
      peakMonth: 'November',
      peakPeriod: 'night',
      topSongs: [{ title: 'Midnight Reverie', artist: 'Arijit Singh', playCount: 68 }],
      topArtists: [{ name: 'Arijit Singh', playCount: 140, sharePct: 32 }]
    },
    {
      callAI: async () => ({
        title: 'Velvet Midnight Architect',
        badge: 'late-night devotee',
        tagline: 'You turned 2 AM replays of Arijit Singh into a whole personal cinema.',
        traits: ['Velvet acoustics', 'Replay loyalist', 'After-hours flow']
      })
    }
  );
  assert.equal(res.source, 'ai');
  assert.equal(res.persona.title, 'Velvet Midnight Architect');
  assert.equal(res.persona.badge, 'LATE-NIGHT DEVOTEE');
  assert.equal(res.persona.traits.length, 3);
  assert.equal(res.persona.aiGenerated, true);
});

test('Wrapped LLM persona service falls back cleanly when AI fails or returns invalid JSON', async () => {
  const res = await generateWrappedPersona(
    { year: 2026, totalPlays: 50, peakPeriod: 'night', repeatRatio: 2.0 },
    { callAI: async () => { throw new Error('timeout'); } }
  );
  assert.equal(res.source, 'fallback');
  assert.equal(res.persona.title, 'Midnight Cruiser');
  assert.ok(Array.isArray(res.persona.traits) && res.persona.traits.length === 3);
});

test('Server exposes /api/music/wrapped-persona and wrapped.js prefetches it in background', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("'/api/music/wrapped-persona'"));
  const wrappedJs = fs.readFileSync(path.join(ROOT, 'src/js/wrapped.js'), 'utf8');
  assert.ok(wrappedJs.includes('prefetchAiPersona'));
  assert.ok(wrappedJs.includes('/api/music/wrapped-persona'));
});

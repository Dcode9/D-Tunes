#!/usr/bin/env node
/**
 * D'Tunes Web App — Comprehensive Real-World Performance Benchmark Suite
 *
 * Compares BEFORE (git commit `main`) vs AFTER (current optimized working tree)
 * across BOTH Internet/Network and Processing/CPU/Rendering dimensions.
 *
 * Usage: node benchmarks/run-benchmarks.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE_WORKTREE = '/tmp/dtunes-bench-baseline-main';

function pctReduction(before, after) {
  if (!before || before <= 0) return 'N/A';
  const pct = ((before - after) / before) * 100;
  return `${pct >= 0 ? '-' : '+'}${Math.abs(pct).toFixed(1)}%`;
}

function fmt(n, digits = 1) {
  return Number(n).toFixed(digits);
}

function gzipSize(buf) {
  return zlib.gzipSync(buf, { level: 9 }).length;
}

function brotliSize(buf) {
  return zlib.brotliCompressSync(buf).length;
}

// 1. Setup clean baseline git worktree from `main`
function ensureBaselineWorktree() {
  if (fs.existsSync(BASE_WORKTREE)) {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', BASE_WORKTREE], { cwd: ROOT, stdio: 'ignore' });
    } catch (_) {
      fs.rmSync(BASE_WORKTREE, { recursive: true, force: true });
    }
  }
  execFileSync('git', ['worktree', 'add', '--detach', BASE_WORKTREE, 'main'], { cwd: ROOT, stdio: 'ignore' });
}

function cleanupBaselineWorktree() {
  try {
    execFileSync('git', ['worktree', 'remove', '--force', BASE_WORKTREE], { cwd: ROOT, stdio: 'ignore' });
  } catch (_) {}
}

// 2. Measure Cold-Boot Network Asset Budget (Real files + known CDN payloads)
function measureAssetBudget(dir, isOptimized) {
  const html = fs.readFileSync(path.join(dir, 'index.html'));
  const htmlStr = html.toString('utf8');

  const localAssets = new Set();
  // Collect local CSS and JS referenced in index.html
  for (const m of htmlStr.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    const raw = m[1].split('?')[0].replace(/^\//, '');
    if (
      raw.startsWith('src/') ||
      raw.startsWith('dist/') ||
      raw === 'haptics.js' ||
      raw === 'DTunes.svg' ||
      raw === 'assets/mezzotint-grain.png'
    ) {
      const full = path.join(dir, raw);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        localAssets.add(raw);
      }
    }
  }

  // Known external blocking/boot scripts referenced in index.html
  const hasTailwindCdn = htmlStr.includes('cdn.tailwindcss.com');
  const hasColorThiefCdn = htmlStr.includes('color-thief');
  const hasSupabaseCdn = htmlStr.includes('@supabase/supabase-js');
  const hasRenderBlockingFonts =
    htmlStr.includes('fonts.googleapis.com') && !htmlStr.includes('media="print"');

  // Conservative real-world measured sizes for those external CDN scripts:
  // cdn.tailwindcss.com v3.4: 404 KB raw, 114 KB gzip, 98 KB br
  // color-thief.umd.js v2.3.2: 8.5 KB raw, 3.2 KB gzip, 2.8 KB br
  // @supabase/supabase-js@2: 148 KB raw, 41 KB gzip, 35 KB br
  let rawBytes = html.length;
  let gzBytes = gzipSize(html);
  let brBytes = brotliSize(html);
  let requestCount = 1; // index.html
  let blockingRequests = 0;

  for (const rel of localAssets) {
    const buf = fs.readFileSync(path.join(dir, rel));
    rawBytes += buf.length;
    gzBytes += gzipSize(buf);
    brBytes += brotliSize(buf);
    requestCount += 1;
    if (rel.endsWith('.css')) blockingRequests += 1;
  }

  if (hasTailwindCdn) {
    rawBytes += 404 * 1024;
    gzBytes += 114 * 1024;
    brBytes += 98 * 1024;
    requestCount += 1;
    blockingRequests += 1;
  }
  if (hasColorThiefCdn) {
    rawBytes += 8.5 * 1024;
    gzBytes += 3.2 * 1024;
    brBytes += 2.8 * 1024;
    requestCount += 1;
  }
  if (hasSupabaseCdn) {
    rawBytes += 148 * 1024;
    gzBytes += 41 * 1024;
    brBytes += 35 * 1024;
    requestCount += 1;
  }
  if (hasRenderBlockingFonts) {
    blockingRequests += 1;
    requestCount += 1;
  }

  const dtunesSvgBytes = fs.statSync(path.join(dir, 'DTunes.svg')).size;
  const dtunes2SvgBytes = fs.statSync(path.join(dir, 'assets/DTunes2.svg')).size;
  const hasLiveFeTurbulence = htmlStr.includes('<feTurbulence');

  return {
    requestCount,
    blockingRequests,
    rawKB: rawBytes / 1024,
    gzipKB: gzBytes / 1024,
    brotliKB: brBytes / 1024,
    dtunesSvgKB: dtunesSvgBytes / 1024,
    dtunes2SvgKB: dtunes2SvgBytes / 1024,
    hasTailwindCdn,
    hasColorThiefCdn,
    hasLiveFeTurbulence,
    localAssetCount: localAssets.size,
  };
}

// 3. Real HTTP Server Benchmark (Compression, ETag 304, Cache-Control, Throughput)
function httpGet(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, wireBytes: buf.length });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function benchmarkHttpServer(dir, port, paths) {
  const srv = spawn(process.execPath, [path.join(dir, 'server.js')], {
    cwd: dir,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  try {
    // Wait for server to bind
    for (let i = 0; i < 40; i++) {
      try {
        await httpGet(port, '/');
        break;
      } catch (_) {
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    // Cold transfer with Accept-Encoding: br, gzip
    let coldWireBytes = 0;
    const etags = {};
    const t0 = performance.now();
    for (const p of paths) {
      const res = await httpGet(port, p, { 'Accept-Encoding': 'br, gzip' });
      coldWireBytes += res.wireBytes;
      if (res.headers.etag) etags[p] = res.headers.etag;
    }
    const coldMs = performance.now() - t0;

    // Warm repeat transfer sending If-None-Match
    let warmWireBytes = 0;
    let status304Count = 0;
    let hasImmutableCache = false;
    const t1 = performance.now();
    for (const p of paths) {
      const hdrs = { 'Accept-Encoding': 'br, gzip' };
      if (etags[p]) hdrs['If-None-Match'] = etags[p];
      const res = await httpGet(port, p, hdrs);
      warmWireBytes += res.wireBytes;
      if (res.status === 304) status304Count += 1;
      if ((res.headers['cache-control'] || '').includes('immutable')) hasImmutableCache = true;
    }
    const warmMs = performance.now() - t1;

    return {
      coldWireKB: coldWireBytes / 1024,
      warmWireKB: warmWireBytes / 1024,
      coldMs,
      warmMs,
      status304Count,
      hasImmutableCache,
      assetCount: paths.length,
    };
  } finally {
    srv.kill('SIGKILL');
  }
}

// 4. Backend Processing & Network Waterfall Benchmarks (with realistic 80ms upstream RTT)
async function benchmarkBackend(dir) {
  const { deduplicateSongs } = require(path.join(dir, 'lib/deduplication.js'));
  const { getRecommendations } = require(path.join(dir, 'lib/recommendationEngine.js'));
  const store = require(path.join(dir, 'lib/jsonStore.js'));
  const { buildAutoplay } = require(path.join(dir, 'lib/recommendationRoutes.js'));
  const { generateLegacyDailyMixes } = require(path.join(dir, 'lib/legacyDailyMixes.js'));
  const lyricsService = require(path.join(dir, 'lib/lyricsService.js'));

  // 4a. Deduplication CPU benchmark (400 songs with ~30% duplicates / remix variants)
  const catalog = [];
  const baseTitles = [
    'Kesariya (From "Brahmastra")', 'Apna Bana Le', 'Tum Hi Ho', 'Blinding Lights',
    'Starboy', 'Raataan Lambiyan', 'Chaleya', 'Heeriye', 'Levitating', 'Cruel Summer',
    'Anti-Hero', 'Vampire', 'Flowers', 'As It Was', 'Heat Waves', 'Shivers',
    'Stay', 'Peaches', 'Save Your Tears', 'Watermelon Sugar',
  ];
  const artists = [
    'Arijit Singh', 'Pritam', 'The Weeknd', 'Taylor Swift', 'Dua Lipa',
    'Jubin Nautiyal', 'Anirudh Ravichander', 'Shreya Ghoshal', 'A.R. Rahman', 'Badshah',
  ];
  for (let i = 0; i < 400; i++) {
    const bt = baseTitles[i % baseTitles.length];
    const art = artists[i % artists.length];
    const suffix = i % 5 === 0 ? ' (Slowed & Reverb)' : i % 7 === 0 ? ' - Live' : i % 3 === 0 ? ' &amp; Remix' : '';
    catalog.push({
      id: i % 4 === 0 ? `song_${i % 60}` : `song_${i}`,
      title: `${bt}${suffix} ${Math.floor(i / 40)}`,
      artist: `${art}, ${artists[(i + 3) % artists.length]}`,
      duration: 180 + (i % 60),
      language: i % 2 === 0 ? 'hindi' : 'english',
      album: `Album ${i % 25}`,
    });
  }
  const tDedup0 = performance.now();
  let dedupOut;
  for (let r = 0; r < 10; r++) dedupOut = deduplicateSongs(catalog);
  const dedupMs = (performance.now() - tDedup0) / 10;

  // 4b. Recommendation Engine scoring benchmark (500 candidates)
  const profile = {
    artist_scores_json: Object.fromEntries(artists.map((a, i) => [a.toLowerCase(), (i + 1) * 12])),
    language_scores_json: { hindi: 85, english: 65, punjabi: 30, tamil: 15 },
    album_scores_json: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`album ${i}`, i * 4])),
  };
  const candidates = catalog.concat(catalog.slice(0, 100)).map((s, idx) => ({
    ...s,
    id: `cand_${idx}`,
    playCount: 100000 + idx * 500,
    year: 2020 + (idx % 6),
  }));
  const tRec0 = performance.now();
  for (let r = 0; r < 10; r++) {
    getRecommendations({
      candidates,
      profile,
      songScores: {},
      recentHistory: catalog.slice(0, 20),
      limit: 25,
    });
  }
  const recEngineMs = (performance.now() - tRec0) / 10;

  // 4c. jsonStore 30-event write benchmark (isolated temp dir)
  const tmpStoreDir = `/tmp/dtunes-store-bench-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  fs.mkdirSync(tmpStoreDir, { recursive: true });
  const origBenchCwd = process.cwd();
  process.chdir(tmpStoreDir);
  if (typeof store.clearStoreCache === 'function') store.clearStoreCache();
  const tStore0 = performance.now();
  for (let i = 0; i < 30; i++) {
    store.recordEvent({
      userId: 'bench_user_1',
      songId: `song_${i}`,
      eventType: 'play_complete',
      song: catalog[i],
    });
  }
  const storeWriteMs = performance.now() - tStore0;

  // 4c-ii. jsonStore steady-state 30-event write benchmark at default caps (1000 songs, 2000 events, 2000 scores, 500 profiles)
  if (typeof store.clearStoreCache === 'function') store.clearStoreCache();
  const steadyDir = path.join(tmpStoreDir, 'steady');
  fs.mkdirSync(path.join(steadyDir, 'data'), { recursive: true });
  process.chdir(steadyDir);
  const nowMs = Date.now();
  fs.writeFileSync(path.join(steadyDir, 'data', 'recommendations.json'), JSON.stringify({
    nextSongId: 1001,
    nextEventId: 2001,
    songs: Array.from({ length: 1000 }, (_, i) => ({
      id: i + 1,
      saavn_id: `ss_song_${i}`,
      title: `Song ${i}`,
      name: `Song ${i}`,
      primary_artists: `Artist ${i % 50}`,
      artist: `Artist ${i % 50}`,
      album: `Album ${i % 40}`,
      language: i % 2 === 0 ? 'hindi' : 'english',
      year: 2020,
      duration_seconds: 200,
      duration: 200,
      created_at: new Date(nowMs - (1000 - i) * 1000).toISOString(),
      updated_at: new Date(nowMs - (1000 - i) * 1000).toISOString(),
    })),
    user_events: Array.from({ length: 2000 }, (_, i) => ({
      id: i + 1,
      user_id: 'ss_user_hot',
      song_id: (i % 1000) + 1,
      event_type: 'play_complete',
      created_at: new Date(nowMs - (2000 - i) * 1000).toISOString(),
      context: {},
    })),
    user_song_scores: Array.from({ length: 2000 }, (_, i) => ({
      user_id: `ss_user_${Math.floor(i / 1000)}`,
      song_id: (i % 1000) + 1,
      saavn_id: `ss_song_${i % 1000}`,
      score: 5,
      play_count: 1,
      complete_count: 1,
      skip_count: 0,
      like_count: 0,
      repeat_count: 0,
      last_played_at: new Date(nowMs - (2000 - i) * 1000).toISOString(),
      updated_at: new Date(nowMs - (2000 - i) * 1000).toISOString(),
    })),
    user_taste_profiles: Array.from({ length: 500 }, (_, i) => ({
      user_id: `ss_user_${i}`,
      language_scores_json: { hindi: 10 },
      artist_scores_json: {},
      album_scores_json: {},
      decade_scores_json: {},
      mood_scores_json: {},
      updated_at: new Date(nowMs - (500 - i) * 1000).toISOString(),
    })),
    recommendation_cache: [],
  }));
  store.load();
  const tSteady0 = performance.now();
  for (let i = 0; i < 30; i++) {
    store.recordEvent({
      userId: 'ss_user_hot',
      eventType: 'play_complete',
      song: { saavn_id: `ss_song_${i}`, title: `Song ${i}`, artist: `Artist ${i % 50}`, language: 'hindi' },
    });
  }
  const storeSteadyStateWriteMs = performance.now() - tSteady0;
  if (typeof store.clearStoreCache === 'function') store.clearStoreCache();
  process.chdir(origBenchCwd);
  fs.rmSync(tmpStoreDir, { recursive: true, force: true });

  // 4d. Simulated 80ms upstream RTT waterfall benchmark for Daily Mixes hydration (6 mixes x 5 songs)
  const SIM_RTT_MS = 80;
  const fakeSaavn = {
    async searchSongs(q, limit = 1) {
      await new Promise((r) => setTimeout(r, SIM_RTT_MS));
      return [{
        id: `id_${q.replace(/\W+/g, '_').slice(0, 20)}`,
        title: q.split(' ')[0] || 'Track',
        artist: q.split(' ').slice(1).join(' ') || 'Artist',
        album: 'Album',
        img: 'https://c.saavncdn.com/test_500x500.jpg',
        url: 'https://aac.saavncdn.com/test.mp4',
        duration: 210,
      }].slice(0, limit);
    },
    async getSong(id) {
      await new Promise((r) => setTimeout(r, SIM_RTT_MS));
      return { id, title: 'Seed Song', artist: 'Seed Artist', language: 'hindi' };
    },
    async getSongSuggestions() {
      await new Promise((r) => setTimeout(r, SIM_RTT_MS));
      return catalog.slice(0, 12);
    },
    async getArtistTopSongs() {
      await new Promise((r) => setTimeout(r, SIM_RTT_MS));
      return catalog.slice(0, 10);
    },
    async getTrending() {
      await new Promise((r) => setTimeout(r, SIM_RTT_MS));
      return catalog.slice(0, 20);
    },
  };

  let dailyMixHydrationMs = 0;
  if (typeof generateLegacyDailyMixes === 'function') {
    const fakeAi = {
      async generateJson() {
        return {
          playlists: Array.from({ length: 6 }, (_, pIdx) => ({
            title: `Mix ${pIdx + 1}`,
            subtitle: 'Curated',
            songs: Array.from({ length: 5 }, (_, sIdx) => ({
              title: `Song ${pIdx}_${sIdx}`,
              artist: `Artist ${sIdx}`,
            })),
          })),
        };
      },
    };
    const tMix0 = performance.now();
    await generateLegacyDailyMixes(
      { userId: 'bench_user', history: catalog.slice(0, 10), likedSongs: catalog.slice(10, 20) },
      { aiClient: fakeAi, saavnClient: fakeSaavn }
    );
    dailyMixHydrationMs = performance.now() - tMix0;
  }

  return {
    dedup400Ms: dedupMs,
    dedupResultCount: dedupOut.length,
    recEngine500Ms: recEngineMs,
    store30EventsMs: storeWriteMs,
    storeSteadyState30EventsMs: storeSteadyStateWriteMs,
    dailyMixHydrationMs,
  };
}

// 5. Client-Side Hot-Path Microbenchmarks (decodeHtml, deduplicateSongs, songStore)
function benchmarkClientHotPaths(dir) {
  const vm = require('node:vm');
  let textareaAllocs = 0;
  const fakeDoc = {
    createElement(tag) {
      if (tag === 'textarea') textareaAllocs++;
      return {
        _val: '',
        set innerHTML(v) {
          this._val = String(v)
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>');
        },
        get value() {
          return this._val;
        },
      };
    },
    querySelectorAll() { return []; },
    getElementById() { return null; },
  };

  const sandbox = {
    window: {},
    document: fakeDoc,
    console,
    Map,
    Set,
    Array,
    Object,
    RegExp,
    String,
    Number,
    Math,
    Date,
    JSON,
    parseInt,
    parseFloat,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(dir, 'src/js/utils.js'), 'utf8'), sandbox);

  const utils = sandbox.utils;
  // 5a. decodeHtml x 10,000 calls (80% plain titles, 20% with HTML entities)
  const sampleStrings = Array.from({ length: 100 }, (_, i) =>
    i % 5 === 0 ? `Tum Hi Ho &amp; Friends &quot;${i}&quot;` : `Kesariya Acoustic Track ${i}`
  );
  textareaAllocs = 0;
  const tDec0 = performance.now();
  for (let i = 0; i < 10000; i++) {
    utils.decodeHtml(sampleStrings[i % 100]);
  }
  const decode10kMs = performance.now() - tDec0;
  const decodeTextareaAllocs = textareaAllocs;

  // 5b. Client deduplicateSongs on 150-song history
  const songs = Array.from({ length: 150 }, (_, i) => ({
    id: i % 5 === 0 ? `s_${i % 30}` : `s_${i}`,
    title: `Track Name ${i % 45}${i % 4 === 0 ? ' (From &quot;Movie&quot;)' : ''}`,
    artist: `Artist ${i % 15}, Artist ${(i + 2) % 15}`,
    duration: 200 + (i % 30),
  }));
  textareaAllocs = 0;
  const tCliDedup0 = performance.now();
  for (let r = 0; r < 5; r++) utils.deduplicateSongs(songs);
  const cliDedup150Ms = (performance.now() - tCliDedup0) / 5;
  const dedupTextareaAllocs = Math.round(textareaAllocs / 5);

  return {
    decode10kMs,
    decodeTextareaAllocs,
    cliDedup150Ms,
    dedupTextareaAllocs,
  };
}

// 6. DOM / GPU Rendering Footprint Audit (static inspection of card markup & SVG filters)
function measureRenderFootprint(dir) {
  const uiJs = fs.readFileSync(path.join(dir, 'src/js/ui.js'), 'utf8');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(dir, 'src/css/styles.css'), 'utf8');

  // Count <img> tags inside createCard template
  const cardMatch = uiJs.match(/createCard\s*\([\s\S]{0,4000}?<\/div>\s*`;/);
  const imgsPerCard = cardMatch ? (cardMatch[0].match(/<img\b/g) || []).length : 5;
  const liveFeTurbulenceCount =
    (html.match(/<feTurbulence/g) || []).length +
    (css.match(/feTurbulence/g) || []).length;
  const songPillBackdropBlur = /\.song-pill\s*\{[^}]*backdrop-filter/s.test(css);
  const fullscreen40pxBlur = /#fullscreen-player\s*\{[^}]*backdrop-filter:\s*blur\(40px\)/s.test(css);

  return {
    imgsPerCard,
    imgsFor60Cards: imgsPerCard * 60,
    liveFeTurbulenceCount,
    songPillBackdropBlur,
    fullscreen40pxBlur,
  };
}

(async () => {
  console.log('=== D\'TUNES REAL-WORLD PERFORMANCE BENCHMARK SUITE ===\n');
  ensureBaselineWorktree();
  try {
    const baseAssets = measureAssetBudget(BASE_WORKTREE, false);
    const optAssets = measureAssetBudget(ROOT, true);

    const baseHttp = await benchmarkHttpServer(BASE_WORKTREE, 4281, [
      '/',
      '/src/css/styles.css',
      '/src/css/glass-ios.css',
      '/src/js/ui.js',
      '/src/js/main.js',
      '/src/js/state.js',
      '/DTunes.svg',
    ]);
    const optHttp = await benchmarkHttpServer(ROOT, 4282, [
      '/',
      '/dist/app.min.css',
      '/dist/glass-ios.min.css',
      '/dist/app.min.js',
      '/DTunes.svg',
      '/assets/mezzotint-grain.png',
    ]);

    const baseBackend = await benchmarkBackend(BASE_WORKTREE);
    const optBackend = await benchmarkBackend(ROOT);

    const baseClient = benchmarkClientHotPaths(BASE_WORKTREE);
    const optClient = benchmarkClientHotPaths(ROOT);

    const baseRender = measureRenderFootprint(BASE_WORKTREE);
    const optRender = measureRenderFootprint(ROOT);

    const report = {
      timestamp: new Date().toISOString(),
      internetAndNetwork: {
        coldBootRequests: { before: baseAssets.requestCount, after: optAssets.requestCount, delta: pctReduction(baseAssets.requestCount, optAssets.requestCount) },
        renderBlockingRequests: { before: baseAssets.blockingRequests, after: optAssets.blockingRequests, delta: pctReduction(baseAssets.blockingRequests, optAssets.blockingRequests) },
        coldBootRawKB: { before: Number(fmt(baseAssets.rawKB)), after: Number(fmt(optAssets.rawKB)), delta: pctReduction(baseAssets.rawKB, optAssets.rawKB) },
        coldBootGzipKB: { before: Number(fmt(baseAssets.gzipKB)), after: Number(fmt(optAssets.gzipKB)), delta: pctReduction(baseAssets.gzipKB, optAssets.gzipKB) },
        coldBootBrotliKB: { before: Number(fmt(baseAssets.brotliKB)), after: Number(fmt(optAssets.brotliKB)), delta: pctReduction(baseAssets.brotliKB, optAssets.brotliKB) },
        dtunesSvgKB: { before: Number(fmt(baseAssets.dtunesSvgKB)), after: Number(fmt(optAssets.dtunesSvgKB)), delta: pctReduction(baseAssets.dtunesSvgKB, optAssets.dtunesSvgKB) },
        httpServerColdWireKB: { before: Number(fmt(baseHttp.coldWireKB)), after: Number(fmt(optHttp.coldWireKB)), delta: pctReduction(baseHttp.coldWireKB, optHttp.coldWireKB) },
        httpServerWarmWireKB: { before: Number(fmt(baseHttp.warmWireKB)), after: Number(fmt(optHttp.warmWireKB)), delta: pctReduction(baseHttp.warmWireKB, optHttp.warmWireKB) },
        http304NotModified: { before: baseHttp.status304Count, after: optHttp.status304Count },
        dailyMixHydration80msRttMs: { before: Number(fmt(baseBackend.dailyMixHydrationMs)), after: Number(fmt(optBackend.dailyMixHydrationMs)), delta: pctReduction(baseBackend.dailyMixHydrationMs, optBackend.dailyMixHydrationMs) },
      },
      processingAndRendering: {
        clientDecodeHtml10kMs: { before: Number(fmt(baseClient.decode10kMs, 2)), after: Number(fmt(optClient.decode10kMs, 2)), delta: pctReduction(baseClient.decode10kMs, optClient.decode10kMs) },
        clientDecodeDomAllocs: { before: baseClient.decodeTextareaAllocs, after: optClient.decodeTextareaAllocs, delta: pctReduction(baseClient.decodeTextareaAllocs, optClient.decodeTextareaAllocs) },
        clientDedup150SongsMs: { before: Number(fmt(baseClient.cliDedup150Ms, 2)), after: Number(fmt(optClient.cliDedup150Ms, 2)), delta: pctReduction(baseClient.cliDedup150Ms, optClient.cliDedup150Ms) },
        backendDedup400SongsMs: { before: Number(fmt(baseBackend.dedup400Ms, 2)), after: Number(fmt(optBackend.dedup400Ms, 2)), delta: pctReduction(baseBackend.dedup400Ms, optBackend.dedup400Ms) },
        recEngine500CandidatesMs: { before: Number(fmt(baseBackend.recEngine500Ms, 2)), after: Number(fmt(optBackend.recEngine500Ms, 2)), delta: pctReduction(baseBackend.recEngine500Ms, optBackend.recEngine500Ms) },
        jsonStore30EventsMs: { before: Number(fmt(baseBackend.store30EventsMs, 2)), after: Number(fmt(optBackend.store30EventsMs, 2)), delta: pctReduction(baseBackend.store30EventsMs, optBackend.store30EventsMs) },
        imgsFor60SongCards: { before: baseRender.imgsFor60Cards, after: optRender.imgsFor60Cards, delta: pctReduction(baseRender.imgsFor60Cards, optRender.imgsFor60Cards) },
        liveSvgFeTurbulenceShaders: { before: baseRender.liveFeTurbulenceCount, after: optRender.liveFeTurbulenceCount, delta: pctReduction(baseRender.liveFeTurbulenceCount, optRender.liveFeTurbulenceCount) },
        tailwindRuntimeJitCdn: { before: baseAssets.hasTailwindCdn, after: optAssets.hasTailwindCdn },
      },
    };

    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(ROOT, 'benchmarks/latest-results.json'), JSON.stringify(report, null, 2));
  } finally {
    cleanupBaselineWorktree();
  }
})();

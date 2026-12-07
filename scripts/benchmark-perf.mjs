#!/usr/bin/env node
/**
 * D'Tunes Comprehensive Real-World Performance Benchmark Suite
 * Measures BOTH Internet/Network side and Processing/CPU/GPU/Memory side
 * on any checkout of D'Tunes (enables apples-to-apples git worktree comparison).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const repoDir = path.resolve(process.argv[2] || process.cwd());
const port = Number(process.argv[3] || (3500 + Math.floor(Math.random() * 400)));

async function startServer(dir, p) {
  const proc = spawn('node', ['server.js'], {
    cwd: dir,
    env: { ...process.env, PORT: String(p) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}/manifest.json`);
      if (res.ok) return proc;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 80));
  }
  proc.kill('SIGKILL');
  throw new Error(`Server in ${dir} failed to start on port ${p}`);
}

async function fetchWire(url, extraHeaders = {}) {
  const t0 = performance.now();
  const res = await fetch(url, {
    headers: { 'Accept-Encoding': 'br, gzip', ...extraHeaders },
  });
  // Node fetch auto-decompresses body; inspect headers and measure raw compressed size via raw socket or header
  const buf = Buffer.from(await res.arrayBuffer());
  const elapsedMs = performance.now() - t0;
  const encoding = res.headers.get('content-encoding') || 'identity';
  const cacheControl = res.headers.get('cache-control') || '';
  const etag = res.headers.get('etag') || '';
  const contentLengthHeader = res.headers.get('content-length');
  let wireBytes = buf.length;
  if (contentLengthHeader && !Number.isNaN(Number(contentLengthHeader))) {
    wireBytes = Number(contentLengthHeader);
  } else if (encoding === 'br') {
    wireBytes = zlib.brotliCompressSync(buf).length;
  } else if (encoding === 'gzip') {
    wireBytes = zlib.gzipSync(buf).length;
  }
  return {
    status: res.status,
    encoding,
    cacheControl,
    etag,
    rawBytes: buf.length,
    wireBytes,
    elapsedMs,
  };
}

function parseBootAssets(dir) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  const styles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  const localPaths = ['/index.html', '/manifest.json', '/DTunes.svg'];
  const thirdParty = [];
  for (const s of [...scripts, ...styles]) {
    if (/^https?:\/\//.test(s)) thirdParty.push(s);
    else localPaths.push('/' + s.replace(/^\//, ''));
  }
  const hasTailwindCdn = scripts.some((s) => s.includes('cdn.tailwindcss.com'));
  const hasColorThiefCdn = scripts.some((s) => s.includes('color-thief'));
  const hasBlockingFonts = /<link[^>]+fonts\.googleapis\.com[^>]+rel="stylesheet"(?![^>]*media="print")/i.test(html)
    || /<link[^>]+rel="stylesheet"[^>]+fonts\.googleapis\.com(?![^>]*media="print")/i.test(html);
  const hasLiveSvgTurbulenceInHtml = /<feTurbulence/i.test(html);

  const stylesCss = fs.readFileSync(path.join(dir, 'src/css/styles.css'), 'utf8');
  const hasLiveSvgGrainInCss = /data:image\/svg\+xml[^"]+feTurbulence/i.test(stylesCss);
  const hasAnimatedMarqueeMask = /animation:\s*marquee-mask-cycle/i.test(stylesCss);
  const hasFullscreenBackdropBlur = /#fullscreen-player\s*\{[^}]*backdrop-filter:\s*blur\(40px\)/is.test(stylesCss);

  const uiJs = fs.readFileSync(path.join(dir, 'src/js/ui.js'), 'utf8');
  const cardBgImgs = uiJs.includes('sc-comp sc-l1') ? 6 : 2;

  const swJs = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
  const swShellMatches = swJs.match(/const SHELL = \[([\s\S]*?)\];/);
  const swUrls = swShellMatches ? [...swShellMatches[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
  let swPrecacheBytes = 0;
  for (const u of swUrls) {
    const rel = u === '/' ? 'index.html' : u.replace(/^\//, '');
    const fp = path.join(dir, rel);
    if (fs.existsSync(fp)) swPrecacheBytes += fs.statSync(fp).size;
  }
  if (swJs.includes('cdn.tailwindcss.com')) swPrecacheBytes += 400 * 1024;
  if (swJs.includes('color-thief')) swPrecacheBytes += 10 * 1024;

  return {
    localPaths: [...new Set(localPaths)],
    thirdParty,
    hasTailwindCdn,
    hasColorThiefCdn,
    hasBlockingFonts,
    hasLiveSvgTurbulenceInHtml,
    hasLiveSvgGrainInCss,
    hasAnimatedMarqueeMask,
    hasFullscreenBackdropBlur,
    cardBgImgs,
    swPrecacheCount: swUrls.length + (swJs.includes('cdn.tailwindcss.com') ? 1 : 0) + (swJs.includes('color-thief') ? 1 : 0),
    swPrecacheKB: Number((swPrecacheBytes / 1024).toFixed(1)),
  };
}

function buildSampleSongs() {
  const baseTitles = [
    'Kesariya &amp; Love Story', 'Tum Hi Ho (From &quot;Aashiqui 2&quot;)', 'Apna Bana Le',
    'Channa Mereya - Unplugged', 'Raataan Lambiyan (Slowed &amp; Reverb)', 'Blinding Lights',
    'Starboy (feat. Daft Punk)', 'Midnight City', 'Heeriye (feat. Arijit Singh)', 'Tere Vaaste',
    'Chaleya (From &quot;Jawan&quot;)', 'Satranga', 'Pehle Bhi Main', 'O Maahi', 'Sajni',
    'Ve Kamleya', 'Agar Tum Saath Ho', 'Shayad', 'Ghungroo', 'Makhna',
    'Pasoori', 'Excuses', 'Brown Munde', '295', 'Lover',
    'Cruel Summer', 'Anti-Hero', 'Levitating', 'As It Was', 'Heat Waves',
  ];
  const baseArtists = [
    'Arijit Singh, Pritam', 'Arijit Singh', 'Sachin-Jigar, Arijit Singh',
    'Tanishk Bagchi, Jubin Nautiyal', 'The Weeknd', 'The Weeknd, Daft Punk',
    'M83', 'Jasleen Royal, Arijit Singh', 'Vishal Mishra', 'Anirudh Ravichander',
  ];
  const songs = [];
  for (let i = 0; i < 120; i++) {
    songs.push({
      id: `song_${i % 75}`,
      name: baseTitles[i % baseTitles.length] + (i >= 60 ? ' (Official Audio)' : ''),
      title: baseTitles[i % baseTitles.length] + (i >= 60 ? ' (Official Audio)' : ''),
      artist: baseArtists[i % baseArtists.length],
      album: `Album ${i % 20}`,
      language: i % 3 === 0 ? 'hindi' : 'english',
      duration: 210 + (i % 15),
      playCount: 100000 - i * 500,
      img: 'https://c.saavncdn.com/123/test-500x500.jpg',
      image: 'https://c.saavncdn.com/123/test-500x500.jpg',
      url: 'https://aac.saavncdn.com/123/test.mp4',
    });
  }
  return songs;
}

async function benchAlgorithmsAndClientRuntime(dir) {
  const songs = buildSampleSongs();

  // 1. Backend deduplicateSongs (120 songs x 100)
  const { deduplicateSongs } = require(path.join(dir, 'lib/deduplication.js'));
  const tDedup0 = performance.now();
  let dedupLen = 0;
  for (let i = 0; i < 100; i++) dedupLen = deduplicateSongs(songs).length;
  const backendDedupMs = performance.now() - tDedup0;

  // 2. Backend RecommendationEngine (200 candidates x 200)
  const { getRecommendations } = require(path.join(dir, 'lib/recommendationEngine.js'));
  const candidates200 = Array.from({ length: 200 }, (_, i) => ({
    ...songs[i % songs.length],
    id: `cand_${i}`,
    title: `${songs[i % songs.length].title} #${i}`,
    source_type: i % 4 === 0 ? 'similar' : 'artist',
  }));
  const tasteProfile = {
    artist_scores_json: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`artist ${i}`, 10 - i * 0.2])),
    language_scores_json: { hindi: 25, english: 18, punjabi: 9 },
    album_scores_json: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`album ${i}`, 5 + (i % 4)])),
  };
  const songScores = Object.fromEntries(candidates200.slice(0, 40).map((s, i) => [s.id, { score: 8 - (i % 5), plays: 3, lastPlayedAt: Date.now() - i * 3600000 }]));
  const tRec0 = performance.now();
  for (let i = 0; i < 200; i++) {
    getRecommendations({
      candidates: candidates200,
      tasteProfile,
      songScores,
      limit: 20,
      excludeIds: new Set(['cand_0', 'cand_1']),
    });
  }
  const backendRecMs = performance.now() - tRec0;

  // 3. Backend jsonStore.recordEvent (30 events to temp file)
  const tmpStoreFile = `/tmp/dtunes-bench-store-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  process.env.DTUNES_STORE_PATH = tmpStoreFile;
  const store = require(path.join(dir, 'lib/jsonStore.js'));
  const tStore0 = performance.now();
  for (let i = 0; i < 30; i++) {
    store.recordEvent({
      userId: 'bench_user',
      song: songs[i],
      eventType: 'play',
      progress: 0.9,
    });
  }
  const jsonStore30EventsMs = performance.now() - tStore0;
  try { fs.unlinkSync(tmpStoreFile); } catch (_) {}

  // 4. Client utils.js decodeHtml + deduplicateSongs in VM
  let textareaAllocCount = 0;
  const fakeDoc = {
    createElement(tag) {
      if (tag === 'textarea') textareaAllocCount++;
      let _val = '';
      return {
        set innerHTML(v) {
          _val = String(v).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'");
        },
        get value() { return _val; },
      };
    },
    querySelectorAll() { return []; },
  };
  const utilsCtx = vm.createContext({
    document: fakeDoc,
    window: {},
    navigator: {},
    console,
    IntersectionObserver: class { observe() {} },
    FALLBACK_ART: 'DTunes.svg',
  });
  vm.runInContext(fs.readFileSync(path.join(dir, 'src/js/utils.js'), 'utf8') + '\nthis.__utils = utils;', utilsCtx);
  const clientUtils = utilsCtx.__utils;
  const tClientDedup0 = performance.now();
  for (let i = 0; i < 50; i++) clientUtils.deduplicateSongs(songs);
  const clientDedupMs = performance.now() - tClientDedup0;

  // 5. Client state.js songStore memory growth (50 re-renders of 50 songs) + persist hot-path
  const lsMap = new Map();
  let lsWriteBytes = 0;
  const stateCtx = vm.createContext({
    window: { addEventListener() {}, location: { search: '', hash: '' } },
    document: fakeDoc,
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => { lsWriteBytes += String(v).length; lsMap.set(k, String(v)); },
      removeItem: (k) => lsMap.delete(k),
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    console,
    setTimeout,
    clearTimeout,
    FALLBACK_ART: 'DTunes.svg',
    utils: clientUtils,
    audio: { currentTime: 42, duration: 210, paused: false, volume: 1 },
  });
  vm.runInContext(fs.readFileSync(path.join(dir, 'src/js/state.js'), 'utf8') + '\nthis.__state = state; this.__songStore = songStore; this.__persist = persist;', stateCtx);
  const { __state: st, __songStore: ss, __persist: pr } = stateCtx;
  for (let render = 0; render < 50; render++) {
    for (let i = 0; i < 50; i++) ss.add(songs[i]);
  }
  const songStoreEntriesAfter50Renders = ss.songs.size;

  // Benchmark 100 periodic 5-second playhead saves on a 100-song queue
  st.queue = songs.slice(0, 100);
  st.userQueue = songs.slice(0, 20);
  st.currentIndex = 5;
  st.currentTrack = songs[5];
  lsWriteBytes = 0;
  const tPersist0 = performance.now();
  for (let i = 0; i < 100; i++) {
    if (typeof pr.savePosition === 'function') pr.savePosition();
    else pr.save();
  }
  const persist100TicksMs = performance.now() - tPersist0;
  const persist100TicksKB = Number((lsWriteBytes / 1024).toFixed(1));

  // 6. Backend API parallel vs sequential hydration benchmark (simulated 60ms upstream RTT)
  const saavnMod = require(path.join(dir, 'lib/saavnClient.js'));
  const legacyAutoplay = require(path.join(dir, 'lib/legacyAutoplay.js'));
  let upstreamCalls = 0;
  const origSearch = saavnMod.searchSongs;
  const origGetSong = saavnMod.getSong;
  saavnMod.searchSongs = async (q) => {
    upstreamCalls++;
    await new Promise((r) => setTimeout(r, 60));
    return [{ id: `m_${upstreamCalls}`, title: q, artist: 'Artist', image: 'https://c.saavncdn.com/a-500x500.jpg', url: 'https://aac.saavncdn.com/a.mp4', duration: 200 }];
  };
  saavnMod.getSong = async (id) => {
    upstreamCalls++;
    await new Promise((r) => setTimeout(r, 60));
    return { id, title: 'Seed', artist: 'Seed Artist', image: 'https://c.saavncdn.com/a-500x500.jpg', url: 'https://aac.saavncdn.com/a.mp4', duration: 200 };
  };
  let hydrateMs = 0;
  if (typeof legacyAutoplay.hydrateSongs === 'function') {
    const tH0 = performance.now();
    await legacyAutoplay.hydrateSongs(
      Array.from({ length: 8 }, (_, i) => ({ title: `Track ${i}`, artist: `Artist ${i}` })),
      saavnMod, new Map()
    );
    hydrateMs = performance.now() - tH0;
  }
  saavnMod.searchSongs = origSearch;
  saavnMod.getSong = origGetSong;

  return {
    backendDedup120x100Ms: Number(backendDedupMs.toFixed(2)),
    backendDedupLen: dedupLen,
    backendRec200x200Ms: Number(backendRecMs.toFixed(2)),
    jsonStore30EventsMs: Number(jsonStore30EventsMs.toFixed(2)),
    clientDedup120x50Ms: Number(clientDedupMs.toFixed(2)),
    clientTextareaAllocs: textareaAllocCount,
    songStoreEntriesAfter50Renders,
    persist100TicksMs: Number(persist100TicksMs.toFixed(2)),
    persist100TicksKB,
    autoplayHydrate8Tracks60msRttMs: Number(hydrateMs.toFixed(1)),
  };
}

async function main() {
  const boot = parseBootAssets(repoDir);
  const serverProc = await startServer(repoDir, port);
  try {
    let coldWireBytes = 0;
    let coldRawBytes = 0;
    let compressedCount = 0;
    let immutableHeaderCount = 0;
    let warm304Count = 0;
    let warmWireBytes = 0;
    const etags = new Map();

    for (const p of boot.localPaths) {
      const r = await fetchWire(`http://127.0.0.1:${port}${p}`);
      coldWireBytes += r.wireBytes;
      coldRawBytes += r.rawBytes;
      if (r.encoding !== 'identity') compressedCount++;
      if (/immutable|max-age=31536000/i.test(r.cacheControl)) immutableHeaderCount++;
      if (r.etag) etags.set(p, r.etag);
    }

    // Warm repeat visit (simulating browser cache: immutable assets = 0 requests, ETag assets send If-None-Match)
    for (const p of boot.localPaths) {
      const headers = {};
      if (etags.has(p)) headers['If-None-Match'] = etags.get(p);
      const r = await fetchWire(`http://127.0.0.1:${port}${p}`, headers);
      if (/immutable|max-age=31536000/i.test(r.cacheControl)) {
        // Browser serves from disk cache without hitting network
        continue;
      }
      if (r.status === 304) {
        warm304Count++;
      } else {
        warmWireBytes += r.wireBytes;
      }
    }

    // Add well-known real-world CDN wire sizes for 3rd-party scripts loaded synchronously/eagerly
    let estimatedCdnWireKB = 0;
    if (boot.hasTailwindCdn) estimatedCdnWireKB += 112.0; // cdn.tailwindcss.com real gzipped size
    if (boot.hasColorThiefCdn) estimatedCdnWireKB += 3.2;  // color-thief.umd.js gzipped
    if (boot.thirdParty.some((u) => u.includes('supabase-js'))) estimatedCdnWireKB += 43.0;

    const totalColdWireKB = Number((coldWireBytes / 1024 + estimatedCdnWireKB).toFixed(1));
    const localColdWireKB = Number((coldWireBytes / 1024).toFixed(1));
    const localColdRawKB = Number((coldRawBytes / 1024).toFixed(1));

    const algos = await benchAlgorithmsAndClientRuntime(repoDir);

    const report = {
      repoDir,
      internet: {
        localBootRequests: boot.localPaths.length,
        thirdPartyBootRequests: boot.thirdParty.length,
        totalBootRequests: boot.localPaths.length + boot.thirdParty.length,
        localColdRawKB,
        localColdWireKB,
        estimatedCdnWireKB: Number(estimatedCdnWireKB.toFixed(1)),
        totalColdWireKB,
        warmRepeatLocalWireKB: Number((warmWireBytes / 1024).toFixed(1)),
        compressedLocalResponses: `${compressedCount}/${boot.localPaths.length}`,
        immutableCachedAssets: immutableHeaderCount,
        warm304Responses: warm304Count,
        swPrecacheCount: boot.swPrecacheCount,
        swPrecacheKB: boot.swPrecacheKB,
        dtunesSvgKB: Number((fs.statSync(path.join(repoDir, 'DTunes.svg')).size / 1024).toFixed(1)),
        dtunes2SvgKB: Number((fs.statSync(path.join(repoDir, 'assets/DTunes2.svg')).size / 1024).toFixed(1)),
        hasTailwindCdn: boot.hasTailwindCdn,
        hasColorThiefCdn: boot.hasColorThiefCdn,
        hasBlockingFonts: boot.hasBlockingFonts,
      },
      processing: {
        ...algos,
        songCardImgsFor60Cards: boot.cardBgImgs * 60,
        hasLiveSvgTurbulenceInHtml: boot.hasLiveSvgTurbulenceInHtml,
        hasLiveSvgGrainInCss: boot.hasLiveSvgGrainInCss,
        hasAnimatedMarqueeMask: boot.hasAnimatedMarqueeMask,
        hasFullscreenBackdropBlur: boot.hasFullscreenBackdropBlur,
      },
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    serverProc.kill('SIGKILL');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

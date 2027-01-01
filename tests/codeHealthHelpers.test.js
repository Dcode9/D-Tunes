'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const apiCachePolicy = require('../lib/apiCachePolicy');
const serverHandler = require('../server');
const vercelApiHandler = require('../api/index');
const { coalesceInflightRequest, createAbortError } = require('../lib/requestDeadline');
const {
  isPlayable,
  runBounded,
  searchTrackData,
  invokeAIWithMeta,
} = require('../lib/recommendationHelpers');
const legacyAutoplay = require('../lib/legacyAutoplay');
const recommendationRoutes = require('../lib/recommendationRoutes');
const emailHelpers = require('../lib/emailHelpers');

test('lib/apiCachePolicy exports single-source-of-truth cache rules matching server.js and api/index.js', () => {
  const {
    PUBLIC_API_CACHE_CONTROL,
    STREAM_URL_PUBLIC_CACHE_CONTROL,
    PRIVATE_API_CACHE_CONTROL,
    resolveSearchParams,
    isRefreshRequested,
    isPersonalizedRequest,
    resolveApiCacheControl,
    apiCacheControl,
  } = apiCachePolicy;

  // resolveSearchParams supports URLSearchParams in either req or url argument
  const sp = new URLSearchParams('refresh=1&userId=u123');
  assert.equal(resolveSearchParams(sp, null), sp);
  assert.equal(resolveSearchParams(null, sp), sp);
  assert.equal(isRefreshRequested(sp), true);
  assert.equal(isPersonalizedRequest(sp, null), true);
  assert.equal(isPersonalizedRequest(new URLSearchParams('userId=anonymous'), null), false);

  // Forced refresh on catalog song path forces private cache-control
  assert.equal(
    resolveApiCacheControl('GET', '/api/catalog/songs/abc', 200, null, new URLSearchParams('refresh=1')),
    PRIVATE_API_CACHE_CONTROL
  );
  assert.equal(
    resolveApiCacheControl('GET', '/api/catalog/songs/abc', 200, null, new URLSearchParams()),
    STREAM_URL_PUBLIC_CACHE_CONTROL
  );
  assert.equal(
    resolveApiCacheControl('GET', '/api/music/lyrics', 200, null, null),
    PUBLIC_API_CACHE_CONTROL
  );

  // Parity between lib/apiCachePolicy, server.js, and api/index.js
  const anonReq = { method: 'GET', url: '/api/music/similar?songId=1', headers: {} };
  const authReq = { method: 'GET', url: '/api/music/similar?songId=1', headers: { Authorization: 'Bearer tok' } };
  assert.equal(serverHandler.apiCacheControl(anonReq, '/api/music/similar', 200), STREAM_URL_PUBLIC_CACHE_CONTROL);
  assert.equal(vercelApiHandler.resolveApiCacheControl('GET', '/api/music/similar', 200, anonReq), STREAM_URL_PUBLIC_CACHE_CONTROL);
  assert.equal(serverHandler.apiCacheControl(authReq, '/api/music/similar', 200), PRIVATE_API_CACHE_CONTROL);
  assert.equal(vercelApiHandler.resolveApiCacheControl('GET', '/api/music/similar', 200, authReq), PRIVATE_API_CACHE_CONTROL);
  assert.equal(apiCacheControl(null, '/api/music/lyrics', 200), PRIVATE_API_CACHE_CONTROL);
});

test('coalesceInflightRequest handles shared settlement, partial disconnect, full disconnect abort, detachOnAbort, timeout cleanup, and pre-aborted signals', async () => {
  const inflight = new Map();

  // 1. Pre-aborted signal rejects immediately without calling fetcher
  const preAborted = new AbortController();
  preAborted.abort(createAbortError('already cancelled'));
  let fetcherCalls = 0;
  await assert.rejects(
    coalesceInflightRequest(inflight, 'pre', async () => {
      fetcherCalls += 1;
      return 'never';
    }, { signal: preAborted.signal }),
    (err) => err && err.message === 'already cancelled'
  );
  assert.equal(fetcherCalls, 0);
  assert.equal(inflight.size, 0);

  // 2. Shared settlement & partial disconnect (caller 1 aborts, caller 2 succeeds)
  let sharedSignalRef = null;
  let resolveShared;
  fetcherCalls = 0;
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = coalesceInflightRequest(inflight, 'shared', (sig) => {
    fetcherCalls += 1;
    sharedSignalRef = sig;
    return new Promise((resolve) => { resolveShared = resolve; });
  }, { signal: c1.signal });
  const p2 = coalesceInflightRequest(inflight, 'shared', () => {
    fetcherCalls += 1;
    return Promise.resolve('should-not-run');
  }, { signal: c2.signal });

  assert.equal(inflight.size, 1);
  await Promise.resolve();
  assert.equal(fetcherCalls, 1);

  c1.abort();
  await assert.rejects(p1, (err) => err && err.name === 'AbortError');
  assert.equal(sharedSignalRef.aborted, false, 'Shared signal must stay active while caller 2 remains');
  assert.equal(inflight.size, 1);

  resolveShared({ ok: true });
  assert.deepEqual(await p2, { ok: true });
  assert.equal(inflight.size, 0);

  // 3. Full disconnect aborts shared signal and removes entry when detachOnAbort is false
  let fullSignalRef = null;
  const c3 = new AbortController();
  const p3 = coalesceInflightRequest(inflight, 'full-abort', (sig) => {
    fullSignalRef = sig;
    return new Promise(() => {});
  }, {
    signal: c3.signal,
    createCallerAbortError: () => {
      const e = createAbortError('custom abort');
      e.code = 'CLIENT_ABORTED';
      return e;
    },
  });
  c3.abort();
  await assert.rejects(p3, (err) => err && err.code === 'CLIENT_ABORTED');
  assert.equal(fullSignalRef.aborted, true);
  assert.equal(inflight.size, 0);

  // 4. detachOnAbort: true rejects caller but leaves shared request running to completion
  let detachedSignalRef = null;
  let resolveDetached;
  const c4 = new AbortController();
  const p4 = coalesceInflightRequest(inflight, 'detached', (sig) => {
    detachedSignalRef = sig;
    return new Promise((resolve) => { resolveDetached = resolve; });
  }, { signal: c4.signal, detachOnAbort: true });

  c4.abort();
  await assert.rejects(p4, (err) => err && err.name === 'AbortError');
  assert.equal(detachedSignalRef.aborted, false, 'detachOnAbort must not abort shared upstream fetch');
  assert.equal(inflight.size, 1);
  resolveDetached('done');
  await new Promise((r) => setImmediate(r));
  assert.equal(inflight.size, 0);

  // 5. timeoutMs aborts shared signal and cleans up entry
  let timedOutSignal = null;
  await assert.rejects(
    coalesceInflightRequest(inflight, 'timeout-key', (sig) => {
      timedOutSignal = sig;
      return new Promise((_, reject) => {
        sig.addEventListener('abort', () => reject(sig.reason), { once: true });
      });
    }, { timeoutMs: 20 }),
    (err) => err && err.name === 'AbortError'
  );
  assert.equal(timedOutSignal.aborted, true);
  assert.equal(inflight.size, 0);
});

test('lib/recommendationHelpers exports isPlayable, runBounded, searchTrackData, and invokeAIWithMeta', async () => {
  // isPlayable (and legacyAutoplay re-export)
  assert.strictEqual(legacyAutoplay.isPlayable, isPlayable);
  assert.equal(isPlayable({ url: 'https://a.mp4', img: 'https://a.jpg' }), true);
  assert.equal(isPlayable({ url: 'https://a.mp4', img: 'https://x/DTunes.svg' }), false);
  assert.equal(isPlayable({ url: '', img: 'https://a.jpg' }), false);
  assert.equal(isPlayable(null), false);

  // runBounded: non-array/empty, default null on error, undefined on error, recommendationRoutes export
  assert.deepEqual(await runBounded(null, 3, async () => 1), []);
  assert.deepEqual(await runBounded([], 3, async () => 1), []);
  const withNullErr = await runBounded([1, 2], 2, async (x) => {
    if (x === 2) throw new Error('boom');
    return x * 10;
  });
  assert.deepEqual(withNullErr, [10, null]);

  const routeErr = await recommendationRoutes.runBounded([1, 2], 2, async (x) => {
    if (x === 2) throw new Error('boom');
    return x * 10;
  });
  assert.deepEqual(routeErr, [10, undefined]);

  // runBounded: signal abort and deadline truncation mutate meta
  const abortedCtrl = new AbortController();
  abortedCtrl.abort();
  const abortMeta = {};
  await runBounded([1, 2, 3], 2, async (x) => x, { signal: abortedCtrl.signal, meta: abortMeta });
  assert.equal(abortMeta.aborted, true);

  const deadlineMeta = {};
  await runBounded([1, 2, 3], 1, async (x) => x, { deadlineMs: Date.now() - 10, meta: deadlineMeta });
  assert.equal(deadlineMeta.truncatedByDeadline, true);

  // searchTrackData: requirePlayable true vs false, cache hit, and inflight deduplication
  let searchCalls = 0;
  const unplayableTrack = { id: 'u1', url: 'https://a.mp4', img: 'https://x/DTunes.svg' };
  const playableTrack = { id: 'p1', url: 'https://a.mp4', img: 'https://a.jpg' };
  const mockSaavn = {
    async searchSongs(query) {
      searchCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return query.includes('Unplayable') ? [unplayableTrack] : [playableTrack];
    },
  };

  const cache1 = new Map();
  const inflight1 = new Map();
  assert.equal(
    await searchTrackData({ title: 'Unplayable', artist: 'A' }, mockSaavn, cache1, inflight1, { requirePlayable: true }),
    null
  );
  const cache2 = new Map();
  assert.deepEqual(
    await searchTrackData({ title: 'Unplayable', artist: 'A' }, mockSaavn, cache2, new Map(), { requirePlayable: false }),
    unplayableTrack
  );

  const cache3 = new Map();
  const inflight3 = new Map();
  searchCalls = 0;
  const [r1, r2] = await Promise.all([
    searchTrackData({ title: 'Good', artist: 'B' }, mockSaavn, cache3, inflight3, { requirePlayable: true }),
    searchTrackData({ title: 'Good', artist: 'B' }, mockSaavn, cache3, inflight3, { requirePlayable: true }),
  ]);
  assert.equal(searchCalls, 1, 'Concurrent identical queries must deduplicate via inflight map');
  assert.deepEqual(r1, playableTrack);
  assert.deepEqual(r2, playableTrack);
  assert.equal(inflight3.size, 0);
  // Subsequent call hits cache
  const r3 = await searchTrackData({ title: 'Good', artist: 'B' }, mockSaavn, cache3, inflight3, { requirePlayable: true });
  assert.equal(searchCalls, 1);
  assert.deepEqual(r3, playableTrack);

  // invokeAIWithMeta dispatch order & error handling
  const metaRes = await invokeAIWithMeta('p', 's', {
    callAIWithMeta: async () => ({ data: { ok: 1 }, ok: true, reason: null }),
    callAI: async () => { throw new Error('should not call callAI'); },
  });
  assert.deepEqual(metaRes, { data: { ok: 1 }, ok: true, reason: null });

  const metaErr = await invokeAIWithMeta('p', 's', {
    callAIWithMeta: async () => { throw new Error('fail'); },
  });
  assert.deepEqual(metaErr, { data: null, ok: false, reason: 'ai_error' });

  const aiEmpty = await invokeAIWithMeta('p', 's', {
    callAI: async () => null,
  });
  assert.deepEqual(aiEmpty, { data: null, ok: false, reason: 'empty_response' });

  const aiThrow = await invokeAIWithMeta('p', 's', {
    callAI: async () => { throw new Error('boom'); },
  });
  assert.deepEqual(aiThrow, { data: null, ok: false, reason: 'ai_error' });
});

test('lib/emailHelpers works cleanly and requiring newYearCampaign before emailService is acyclic', async () => {
  assert.equal(emailHelpers.escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(emailHelpers.extractFirstName({ user_metadata: { full_name: '  Ada Lovelace ' } }), 'Ada');
  assert.equal(emailHelpers.getResendApiKey({ RESEND_API: ' rk_test ' }), 'rk_test');
  assert.deepEqual(
    emailHelpers.getSupabaseConfig({ DVERSE_SUPABASE_URL: 'https://x.supabase.co///', SUPABASE_SERVICE_ROLE_KEY: ' sk ' }),
    { url: 'https://x.supabase.co', serviceRoleKey: 'sk' }
  );
  assert.equal(
    emailHelpers.buildUnsubscribeUrl('tok123', { DTUNES_PUBLIC_URL: 'https://tunes.example.com/' }),
    'https://tunes.example.com/api/email/unsubscribe?token=tok123'
  );

  // Acyclic require order test: load newYearCampaign first, then emailService
  const campaignPath = require.resolve('../lib/newYearCampaign');
  const emailPath = require.resolve('../lib/emailService');
  delete require.cache[campaignPath];
  delete require.cache[emailPath];

  const campaignMod = require('../lib/newYearCampaign');
  const emailMod = require('../lib/emailService');

  assert.equal(typeof campaignMod.renderNewYear2027Email, 'function');
  assert.equal(typeof campaignMod.authorizeNewYearBroadcast, 'function');
  assert.equal(typeof campaignMod.sendNewYear2027Campaign, 'function');
  assert.equal(typeof campaignMod.renderNewYearBroadcastControlPage, 'function');
  assert.equal(typeof emailMod.sendWelcomeEmailForToken, 'function');
  assert.equal(typeof emailMod.extractFirstName, 'function');
  assert.equal(typeof emailMod.buildUnsubscribeUrl, 'function');
  assert.strictEqual(emailMod.sendNewYear2027Campaign, campaignMod.sendNewYear2027Campaign);
});

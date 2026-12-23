'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const aiClient = require('../lib/aiClient');
const { DEFAULT_WEIGHTS, scoreCandidate } = require('../lib/recommendationEngine');
const {
  MIN_HISTORY_SECONDS,
  buildDailyMixSnapshot,
  buildAutoplaySnapshot,
  startCueSession,
  wakeCueSession,
} = require('../lib/cueService');

test('aiClient defaults exclusively to Groq inference', () => {
  assert.equal(aiClient.DEFAULT_PROVIDER, 'groq');
  assert.equal(aiClient.DEFAULT_ENDPOINT, 'https://api.groq.com/openai/v1/chat/completions');
  assert.ok(aiClient.DEFAULT_MODEL.length > 0);
});

test('recommendationEngine removes single-language bias', () => {
  assert.equal(DEFAULT_WEIGHTS.ranking.languageMatch, 0);
  const ctx = {
    profile: { artist_scores_json: { 'Artist A': 10 }, language_scores_json: { hindi: 100 }, album_scores_json: {} },
    seedSong: { language: 'hindi', album: 'Other' },
    userSongScores: new Map(),
    recentSongIds: new Set(),
    excludeRecentlyPlayed: false,
  };
  const hindiTrack = scoreCandidate({ id: '1', title: 'Track One', artist: 'Artist A', language: 'hindi', year: 2024 }, ctx);
  const englishTrack = scoreCandidate({ id: '2', title: 'Track Two', artist: 'Artist A', language: 'english', year: 2024 }, ctx);
  assert.ok(Math.abs(hindiTrack.recommendationScore - englishTrack.recommendationScore) < 0.3, 'Language should not strongly bias scores');
});

test('buildDailyMixSnapshot includes library, liked, completion %, and discovery conversion', () => {
  const snap = buildDailyMixSnapshot({
    songStats: [
      { id: 's1', title: 'Fav Song', artist: 'Artist 1', inLibrary: true, isLiked: true, playCount: 12, avgCompletionPct: 92.5 },
      { id: 's2', title: 'New Rec', artist: 'Artist 2', inLibrary: false, isLiked: false, playCount: 1, avgCompletionPct: 80, timesRecommendedNew: 4, timesPlayedFromRec: 1 },
    ],
  });
  assert.equal(snap.minHistorySeconds, 7);
  assert.equal(snap.languagePolicy, 'agnostic_no_single_language_bias');
  assert.equal(snap.counts.library, 1);
  assert.equal(snap.counts.liked, 1);
  assert.equal(snap.counts.totalRecommendedNew, 4);
  assert.equal(snap.counts.totalPlayedFromRec, 1);
  assert.equal(snap.counts.overallDiscoveryConversion, 0.25);
});

test('buildAutoplaySnapshot keeps only >=7s plays from the last 24h', () => {
  const now = Date.now();
  const snap = buildAutoplaySnapshot({
    activePlaylist: 'Daily Mix 1',
    history: [
      { id: 'old', title: 'Old Song', artist: 'A', playedAt: new Date(now - 36 * 3600 * 1000).toISOString(), playDurationSeconds: 120 },
      { id: 'short', title: 'Skipped', artist: 'B', playedAt: new Date(now - 10 * 60 * 1000).toISOString(), playDurationSeconds: 4 },
      { id: 'valid', title: 'Recent Hit', artist: 'C', playedAt: new Date(now - 2 * 3600 * 1000).toISOString(), playDurationSeconds: 180 },
    ],
    sessionHistory: [{ id: 'valid', title: 'Recent Hit', artist: 'C' }],
  }, now);
  assert.equal(MIN_HISTORY_SECONDS, 7);
  assert.equal(snap.windowHours, 24);
  assert.equal(snap.activeSource, 'Daily Mix 1');
  assert.equal(snap.recentHistory.length, 1);
  assert.equal(snap.recentHistory[0].id, 'valid');
});

test('startCueSession always starts from entry_sec 0 and schedules wake_up_at_sec', async () => {
  const res = await startCueSession(
    { moodPrompt: 'late night drive', songStats: [] },
    {
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          action: 'start_session',
          next_track_query: 'The Weeknd - Blinding Lights',
          entry_sec: 45,
          exit_sec: 170,
          wake_up_at_sec: 130,
          mix_style: 'beat_first',
          overlap_bars: 8,
          dj_line: 'Starting with Blinding Lights from the top.',
        },
      }),
      resolveTrack: async (q) => ({ id: 't1', title: 'Blinding Lights', artist: 'The Weeknd', duration: 200, query: q }),
    }
  );
  assert.equal(res.dj, 'Cue');
  assert.equal(res.provider, 'groq');
  assert.equal(res.decision.entry_sec, 0);
  assert.equal(res.decision.wake_up_at_sec, 130);
  assert.equal(res.track.id, 't1');
});

test('wakeCueSession handles user anytime interrupt with lyrics', async () => {
  const res = await wakeCueSession(
    {
      moodPrompt: 'chill',
      userRequest: 'drop into a famous chorus',
      currentTrack: { title: 'Song A', artist: 'Artist A', duration: 210 },
      currentTime: 65,
    },
    {
      fetchLyrics: async () => ({ lines: [{ time: 70, text: 'Famous chorus line' }] }),
      callAIWithMeta: async () => ({
        ok: true,
        model: 'openai/gpt-oss-20b',
        data: {
          action: 'immediate_transition',
          next_track_query: 'Artist B - Famous Hook',
          exit_sec: 74,
          entry_sec: 42,
          entry_label: 'Chorus',
          mix_style: 'acapella_echo',
          overlap_bars: 4,
          wake_up_at_sec: 120,
          dj_line: 'Dropping into the chorus right now.',
        },
      }),
      resolveTrack: async () => ({ id: 't2', title: 'Famous Hook', artist: 'Artist B', duration: 195 }),
    }
  );
  assert.equal(res.trigger, 'user_interrupt');
  assert.equal(res.decision.action, 'immediate_transition');
  assert.equal(res.decision.entry_label, 'Chorus');
  assert.equal(res.decision.mix_style, 'acapella_echo');
  assert.equal(res.hasNextLyrics, true);
});

test('aiClient uses supported Groq model, strips quoted keys, and ignores legacy Mercury AI_MODEL', async () => {
  assert.equal(aiClient.DEFAULT_MODEL, 'openai/gpt-oss-20b');

  const prevAiModel = process.env.AI_MODEL;
  const prevGroqModel = process.env.GROQ_MODEL;
  const prevGroqKey = process.env.GROQ_API_KEY;
  try {
    process.env.AI_MODEL = 'mercury-3';
    delete process.env.GROQ_MODEL;
    process.env.GROQ_API_KEY = '  "gsk_test_123"  ';

    assert.equal(aiClient.resolveGroqModel(), 'openai/gpt-oss-20b');
    assert.equal(aiClient.resolveGroqApiKey(), 'gsk_test_123');

    let captured = null;
    const res = await aiClient.callAIWithMeta('{"task":"test json"}', 'Return json only.', {
      fetchImpl: async (url, init) => {
        captured = { url, headers: init.headers, body: JSON.parse(init.body) };
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(captured.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(captured.headers.authorization, 'Bearer gsk_test_123');
    assert.equal(captured.body.model, 'openai/gpt-oss-20b');
    assert.equal(captured.body.reasoning_effort, 'low');
  } finally {
    if (prevAiModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = prevAiModel;
    if (prevGroqModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = prevGroqModel;
    if (prevGroqKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prevGroqKey;
  }
});

test('aiClient fails fast on non-retryable 401/404 responses', async () => {
  let attempts = 0;
  const res = await aiClient.callAIWithMeta('{"task":"test json"}', 'Return json only.', {
    apiKey: 'gsk_invalid',
    fetchImpl: async () => {
      attempts += 1;
      return {
        ok: false,
        status: 401,
        text: async () => '{"error":{"message":"Invalid API Key"}}',
      };
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
  assert.equal(attempts, 1);
});

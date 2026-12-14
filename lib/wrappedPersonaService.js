'use strict';

const crypto = require('node:crypto');
const { callAIWithMeta } = require('./aiClient');
const { validateWrappedPersonaBody } = require('./apiSecurity');

const MAX_CACHE_ENTRIES = 500;
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_RATE_LIMIT_ENTRIES = 1000;
const DEFAULT_RATE_LIMIT_MAX = 5;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

// Bounded LRU/TTL cache: hash -> { persona, expiresAt }
const personaCache = new Map();
// Bounded per-caller rate-limit window: callerKey -> { count, resetAt }
const callerRateLimits = new Map();

function buildSummaryHash(normalized) {
  const canonical = {
    year: normalized.year,
    totalMinutes: normalized.totalMinutes,
    totalPlays: normalized.totalPlays,
    uniqueTracks: normalized.uniqueTracks,
    uniqueArtists: normalized.uniqueArtists,
    repeatRatio: normalized.repeatRatio,
    longestStreakDays: normalized.longestStreakDays,
    peakMonth: normalized.peakMonth,
    peakPeriod: normalized.peakPeriod,
    topSongs: normalized.topSongs,
    topArtists: normalized.topArtists,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function getCachedPersona(key, now) {
  const entry = personaCache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    personaCache.delete(key);
    return null;
  }
  // Refresh LRU position
  personaCache.delete(key);
  personaCache.set(key, entry);
  return {
    ...entry.persona,
    traits: Array.isArray(entry.persona.traits) ? [...entry.persona.traits] : [],
  };
}

function setCachedPersona(key, persona, now, ttlMs) {
  if (personaCache.has(key)) {
    personaCache.delete(key);
  } else if (personaCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = personaCache.keys().next().value;
    if (oldestKey !== undefined) personaCache.delete(oldestKey);
  }
  personaCache.set(key, {
    persona: {
      ...persona,
      traits: Array.isArray(persona.traits) ? [...persona.traits] : [],
    },
    expiresAt: now + ttlMs,
  });
}

function consumeRateLimit(callerKey, now, maxRequests, windowMs) {
  const key = typeof callerKey === 'string' && callerKey.trim() ? callerKey.trim().slice(0, 160) : 'anonymous';
  const existing = callerRateLimits.get(key);
  if (!existing || now >= existing.resetAt) {
    if (callerRateLimits.has(key)) {
      callerRateLimits.delete(key);
    } else if (callerRateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
      const oldestKey = callerRateLimits.keys().next().value;
      if (oldestKey !== undefined) callerRateLimits.delete(oldestKey);
    }
    callerRateLimits.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  // Refresh LRU order
  callerRateLimits.delete(key);
  callerRateLimits.set(key, existing);
  return true;
}

function resetWrappedPersonaState() {
  personaCache.clear();
  callerRateLimits.clear();
}

function cleanText(value, maxLen = 160) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function buildFallbackPersona(summary = {}) {
  const peakPeriod = String(summary.peakPeriod || 'evening').toLowerCase();
  const repeatRatio = Number(summary.repeatRatio) || 1;
  const uniqueArtists = Number(summary.uniqueArtists) || 0;
  const longestStreakDays = Number(summary.longestStreakDays) || 0;

  if (peakPeriod === 'night') {
    return {
      title: 'Midnight Cruiser',
      badge: 'AFTER-HOURS LISTENER',
      tagline: 'Your best sessions happened when the rest of the world slowed down.',
      traits: ['Late-night focus', 'Atmosphere first', 'Headphones on']
    };
  }
  if (repeatRatio >= 2.8) {
    return {
      title: 'The Deep Diver',
      badge: 'OBSESSIVE REPLAY',
      tagline: 'When a track clicks, you wear it out until every beat feels like home.',
      traits: ['High replay loyalty', 'Favorite-first queue', 'Zero skips on hits']
    };
  }
  if (uniqueArtists >= 25 && repeatRatio < 1.8) {
    return {
      title: 'Sonic Explorer',
      badge: 'GENRE HOPPER',
      tagline: 'You roamed across dozens of artists, always chasing the next fresh sound.',
      traits: ['Wide artist range', 'Discovery driven', 'Always curious']
    };
  }
  if (peakPeriod === 'morning') {
    return {
      title: 'Morning Ritualist',
      badge: 'SUNRISE SOUNDTRACK',
      tagline: 'Music was your first spark of energy before the day even got going.',
      traits: ['Early momentum', 'Steady rhythm', 'Bright opener']
    };
  }
  if (longestStreakDays >= 7) {
    return {
      title: 'Everyday Audiophile',
      badge: 'UNSTOPPABLE STREAK',
      tagline: 'Day after day, music stayed woven into every chapter of your year.',
      traits: ['Daily listener', 'Dedicated queue', 'Always tuned in']
    };
  }
  return {
    title: 'Golden Hour Dreamer',
    badge: 'VIBE CURATOR',
    tagline: 'You balanced comfort favorites with fresh discoveries all year long.',
    traits: ['Balanced taste', 'Mood-driven flow', 'Curated energy']
  };
}

function buildPrompt(summary = {}) {
  const topSongs = Array.isArray(summary.topSongs)
    ? summary.topSongs.slice(0, 5).map((s) => `${cleanText(s.title, 60)} by ${cleanText(s.artist, 60)} (${Number(s.playCount) || 1} plays)`)
    : [];
  const topArtists = Array.isArray(summary.topArtists)
    ? summary.topArtists.slice(0, 5).map((a) => `${cleanText(a.name, 50)} (${Number(a.playCount) || 1} plays, ${Number(a.sharePct) || 0}%)`)
    : [];

  return [
    `Create a bespoke, poetic, witty D'Tunes Wrapped ${Number(summary.year) || 2026} Sound Archetype for this listener.`,
    `Stats:`,
    `- Total minutes: ${Number(summary.totalMinutes) || 0}`,
    `- Total plays: ${Number(summary.totalPlays) || 0}`,
    `- Unique tracks: ${Number(summary.uniqueTracks) || 0}, Unique artists: ${Number(summary.uniqueArtists) || 0}`,
    `- Average replays per song: ${Number(summary.repeatRatio) || 1}`,
    `- Longest streak: ${Number(summary.longestStreakDays) || 0} days`,
    `- Peak month: ${cleanText(summary.peakMonth || 'Unknown', 20)}`,
    `- Peak listening window: ${cleanText(summary.peakPeriod || 'evening', 20)}`,
    `- Top songs: ${topSongs.join('; ') || 'N/A'}`,
    `- Top artists: ${topArtists.join('; ') || 'N/A'}`,
    ``,
    `Return ONLY a single JSON object with these exact keys:`,
    `{`,
    `  "title": "2 to 4 word iconic archetype title (original, stylish, no generic 'Music Lover')",`,
    `  "badge": "2 to 3 word uppercase edition badge (max 24 chars)",`,
    `  "tagline": "One crisp, warm, slightly playful 1-2 sentence personal read (max 145 chars) inspired by their actual artists, mood, and listening rhythm. Never mention third-party streaming platforms.",`,
    `  "traits": ["3 short 2-3 word vibe tags (each max 22 chars)"]`,
    `}`
  ].join('\n');
}

function sanitizePersona(raw, fallback) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const title = cleanText(raw.title, 42);
  const tagline = cleanText(raw.tagline, 160);
  if (!title || title.length < 3 || !tagline || tagline.length < 12) return null;

  const badge = cleanText(raw.badge, 28).toUpperCase() || fallback.badge;
  const rawTraits = Array.isArray(raw.traits)
    ? raw.traits.map((t) => cleanText(String(t || ''), 24)).filter(Boolean).slice(0, 3)
    : [];
  const traits = rawTraits.length >= 2 ? rawTraits : fallback.traits;

  return {
    title,
    badge,
    tagline,
    traits,
    aiGenerated: true
  };
}

async function generateWrappedPersona(summary = {}, deps = {}) {
  const { ok, value: normalized } = validateWrappedPersonaBody(summary);
  const fallback = buildFallbackPersona(normalized);
  if (!ok) {
    return { persona: fallback, source: 'fallback', degraded: true, fallbackReason: 'invalid_body' };
  }

  const hasEnoughSignal = normalized.totalPlays > 0 ||
    normalized.topSongs.length > 0 ||
    normalized.topArtists.length > 0;

  if (!hasEnoughSignal) {
    return { persona: fallback, source: 'fallback', degraded: true, fallbackReason: 'insufficient_signal' };
  }

  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const cacheTtlMs = Number.isFinite(deps.cacheTtlMs) && deps.cacheTtlMs > 0
    ? deps.cacheTtlMs
    : DEFAULT_CACHE_TTL_MS;
  const rateLimitMax = Number.isFinite(deps.rateLimitMax) && deps.rateLimitMax > 0
    ? Math.trunc(deps.rateLimitMax)
    : DEFAULT_RATE_LIMIT_MAX;
  const rateLimitWindowMs = Number.isFinite(deps.rateLimitWindowMs) && deps.rateLimitWindowMs > 0
    ? deps.rateLimitWindowMs
    : DEFAULT_RATE_LIMIT_WINDOW_MS;

  const cacheKey = buildSummaryHash(normalized);
  const cached = getCachedPersona(cacheKey, now);
  if (cached) {
    return { persona: cached, source: 'ai', degraded: false, cached: true };
  }

  const callerKey = deps.callerKey || normalized.userId || 'anonymous';
  if (!consumeRateLimit(callerKey, now, rateLimitMax, rateLimitWindowMs)) {
    return { persona: fallback, source: 'fallback', degraded: true, rateLimited: true, fallbackReason: 'rate_limited' };
  }

  let fallbackReason = 'empty_response';
  try {
    const prompt = buildPrompt(normalized);
    const systemPrompt = 'You are the creative director for D\'Tunes Wrapped. Output strictly raw valid JSON with keys title, badge, tagline, traits. Never use markdown fences or commentary.';
    let raw = null;
    if (typeof deps.callAIWithMeta === 'function') {
      const res = await deps.callAIWithMeta(prompt, systemPrompt, { caller: 'wrappedPersona' });
      raw = res && res.data ? res.data : null;
      if (res && !res.ok && res.reason) fallbackReason = res.reason;
    } else if (typeof deps.callAI === 'function') {
      raw = await deps.callAI(prompt, systemPrompt, { caller: 'wrappedPersona' });
    } else {
      const res = await callAIWithMeta(prompt, systemPrompt, { caller: 'wrappedPersona' });
      raw = res && res.data ? res.data : null;
      if (res && !res.ok && res.reason) fallbackReason = res.reason;
    }
    const sanitized = sanitizePersona(raw, fallback);
    if (sanitized) {
      setCachedPersona(cacheKey, sanitized, now, cacheTtlMs);
      return { persona: sanitized, source: 'ai', degraded: false };
    }
    if (raw) fallbackReason = 'invalid_persona';
  } catch (err) {
    fallbackReason = 'ai_error';
    console.warn('[WrappedPersona] AI generation failed, using fallback:', err?.message || err);
  }

  return { persona: fallback, source: 'fallback', degraded: true, fallbackReason };
}

module.exports = {
  generateWrappedPersona,
  buildFallbackPersona,
  sanitizePersona,
  resetWrappedPersonaState
};

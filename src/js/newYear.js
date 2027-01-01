/*
 * New Year 2027 — a seasonal layer over the home page, not a redesign.
 *
 * Seven seasonal mixes derived from what the app already knows about the
 * listener (their language taste) plus the verified session. The region is a
 * quiet input to the selection: it is never shown to the listener. Guests get
 * nothing. The layer removes itself after 2 Jan 2027 IST, and the
 * whole feature can be taken off by dropping this file from the bundle.
 */
(function () {
  'use strict';

  const LAYER_ID = 'new-year-2027-layer';
  const CUTOFF_ISO = '2027-01-02T00:00:00+05:30';
  const CACHE_KEY = 'dtunes_new_year_2027_v1';
  const CACHE_TTL_MS = 30 * 60 * 1000;
  const ICE = '#7cc0ff';

  let mounted = false;
  let inflight = null;
  let retryTimer = null;
  let countdownTimer = null;

  function isActive() {
    try {
      return Date.now() < Date.parse(CUTOFF_ISO);
    } catch (_) {
      return false;
    }
  }

  function getSession() {
    try {
      const lib = (typeof window !== 'undefined' && window.cloudLibrary) || null;
      return (lib && lib.session) || null;
    } catch (_) {
      return null;
    }
  }

  function signedInUserId() {
    const session = getSession();
    const id = session && session.user && session.user.id;
    return typeof id === 'string' && id ? id : '';
  }

  function authHeaders() {
    const headers = { 'content-type': 'application/json' };
    if (typeof window !== 'undefined' && window.musicAuth && typeof window.musicAuth.withAuth === 'function') {
      return window.musicAuth.withAuth(headers);
    }
    const session = getSession();
    const token = session && session.access_token;
    if (typeof token === 'string' && token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function songId(song) {
    return String((song && (song.saavn_id || song.id)) || '').trim();
  }

  function toPlayable(song) {
    if (!song) return null;
    const id = songId(song);
    const title = song.title || song.name || song.song || '';
    const artist = song.artist || song.primary_artists || song.primaryArtists || 'Artist';
    const img = song.img || song.image_url || song.image || '';
    const url = song.url || song.play_url || song.media_url || '';
    if (!title) return null;
    return { id, saavn_id: id, name: title, title, artist, img, image: img, url, duration: Number(song.duration || song.duration_seconds) || 0 };
  }

  function readCache(userId) {
    try {
      const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!raw || raw.userId !== userId) return null;
      if (!raw.expiresAt || Date.now() > raw.expiresAt) return null;
      return raw.payload || null;
    } catch (_) {
      return null;
    }
  }

  function writeCache(userId, payload) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ userId, payload, expiresAt: Date.now() + CACHE_TTL_MS }));
    } catch (_) {}
  }

  function clearCache() {
    try {
      localStorage.removeItem(CACHE_KEY);
    } catch (_) {}
  }

  async function loadPayload(userId) {
    const cached = readCache(userId);
    if (cached) return cached;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const res = await fetch('/api/music/new-year-2027', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({}),
        });
        if (!res || !res.ok) return null;
        const data = await res.json().catch(() => null);
        if (!data || !Array.isArray(data.mixes) || data.mixes.length === 0) return null;
        writeCache(userId, data);
        return data;
      } catch (_) {
        return null;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function ensureLayer() {
    const home = document.getElementById('ai-hub-container');
    if (!home || !home.parentElement) return null;
    let layer = document.getElementById(LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = LAYER_ID;
      layer.setAttribute('data-seasonal', 'new-year-2027');
      home.parentElement.insertBefore(layer, home);
    }
    return layer;
  }

  function paintCountdown(layer) {
    const node = layer && layer.querySelector('[data-ny-countdown]');
    if (!node) return;
    const titleNode = layer.querySelector('[data-ny-title]');
    const state = countdownState(Date.now());
    const text = countdownText(state);
    node.textContent = text;
    node.style.display = text ? '' : 'none';
    node.setAttribute('data-phase', state.phase);
    if (titleNode) {
      titleNode.textContent = state.phase === 'after'
        ? `Happy ${state.targetYear}. The first songs of the year are here.`
        : 'The last hour, then the first song of 2027';
    }
  }

  function startCountdown(layer) {
    if (countdownTimer) clearInterval(countdownTimer);
    paintCountdown(layer);
    countdownTimer = setInterval(() => {
      if (!document.getElementById(LAYER_ID)) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        return;
      }
      paintCountdown(layer);
    }, 1000);
  }

  function removeLayer() {
    const layer = document.getElementById(LAYER_ID);
    if (layer && layer.parentElement) layer.parentElement.removeChild(layer);
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    clearCache();
    mounted = false;
  }

  // The countdown runs on the listener's own clock, so someone in another
  // timezone counts to their own midnight, not a shared one. Once midnight
  // passes it stops counting to a past event and becomes a 2027 greeting.
  function localMidnight(year) {
    return new Date(year, 0, 1, 0, 0, 0, 0).getTime();
  }

  function countdownState(nowMs) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const year = new Date(now).getFullYear();
    const startOfYear = localMidnight(year);
    const nextYear = localMidnight(year + 1);
    const toMidnight = nextYear - now;
    const sinceMidnight = now - startOfYear;
    // The first 24 hours of the year are the greeting; the last day and a half
    // before it are the countdown. Any other moment has nothing to say.
    if (sinceMidnight >= 0 && sinceMidnight < 24 * 3600000) {
      return {
        phase: 'after',
        ms: sinceMidnight,
        targetYear: year,
        hours: Math.floor(sinceMidnight / 3600000),
        minutes: Math.floor((sinceMidnight % 3600000) / 60000),
        seconds: Math.floor((sinceMidnight % 60000) / 1000),
      };
    }
    if (toMidnight > 0 && toMidnight <= 36 * 3600000) {
      return {
        phase: 'before',
        ms: toMidnight,
        targetYear: year + 1,
        hours: Math.floor(toMidnight / 3600000),
        minutes: Math.floor((toMidnight % 3600000) / 60000),
        seconds: Math.floor((toMidnight % 60000) / 1000),
      };
    }
    return { phase: 'idle', ms: 0, targetYear: year + 1, hours: 0, minutes: 0, seconds: 0 };
  }

  function pad2(value) {
    return String(Math.max(0, Math.floor(value))).padStart(2, '0');
  }

  function countdownText(state) {
    if (!state) return '';
    if (state.phase === 'before') {
      return `${pad2(state.hours)}:${pad2(state.minutes)}:${pad2(state.seconds)} until ${state.targetYear}`;
    }
    if (state.phase === 'after') {
      return `Happy ${state.targetYear} · ${state.hours}h ${pad2(state.minutes)}m in`;
    }
    return '';
  }

  function cardMarkup(mix, index) {
    const songs = (mix.songs || []).map(toPlayable).filter(Boolean);
    if (songs.length === 0) return '';
    // Editorial cover when the endpoint supplies one, album art otherwise, and
    // album art again if the cover image itself fails to load.
    const albumCover = songs[0].img || '';
    const cover = mix.cover || albumCover;
    const coverFallback = albumCover && cover !== albumCover
      ? ` onerror="this.onerror=null;this.src='${escapeHtml(albumCover)}'"`
      : " onerror=\"this.style.display='none'\"";
    const label = mix.title || mix.categoryTitle || 'New Year 2027';
    // The region suffix ("· India · North") is already in the hero pill, and it
    // pushes the card headline into an ellipsis at shelf width.
    const headline = String(label).split(' · ')[0];
    // The art fills the card edge to edge, the way the album art container on a
    // song row does: no frame, no padding, the card's own radius doing the
    // clipping. Text sits below the art in its own padding.
    return `
      <button type="button" class="ny-card scroll-card glass-panel rounded-xl flex flex-col w-40 flex-shrink-0 text-left overflow-hidden" data-ny-index="${index}" aria-label="Open ${escapeHtml(label)}">
        <div class="ny-cover aspect-square relative overflow-hidden w-full">
          ${cover ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy" class="w-full h-full object-cover"${coverFallback}>` : ''}
        </div>
        <div class="px-3 pt-2 pb-3">
          <div class="text-sm font-semibold text-white leading-snug" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${escapeHtml(headline)}</div>
          <div class="text-[11px] text-zinc-400 mt-0.5 line-clamp-2">${escapeHtml(mix.description || '')}</div>
          <div class="text-[10px] mt-1.5" style="color:${ICE}">${songs.length} songs</div>
        </div>
      </button>`;
  }

  function render(layer, payload) {
    const mixes = (payload && Array.isArray(payload.mixes)) ? payload.mixes : [];
    const cards = mixes.map(cardMarkup).filter(Boolean).join('');
    if (!cards) {
      layer.innerHTML = '';
      return;
    }
    layer.innerHTML = `
      <style>
        #${LAYER_ID} .ny-hero {
          position: relative;
          margin: 8px 16px 20px;
          border-radius: 20px;
          padding: 18px 18px 16px;
          background:
            radial-gradient(120% 140% at 12% 0%, rgba(124,192,255,0.20) 0%, rgba(5,5,8,0) 62%),
            radial-gradient(90% 120% at 92% 10%, rgba(124,192,255,0.10) 0%, rgba(5,5,8,0) 70%),
            #050508;
          border: 1px solid rgba(124,192,255,0.22);
          overflow: hidden;
        }
        @media (min-width: 768px) { #${LAYER_ID} .ny-hero { margin: 10px 32px 22px; padding: 22px 26px 20px; } }
        #${LAYER_ID} .ny-eyebrow { font-size: 10px; letter-spacing: 0.16em; text-transform: uppercase; color: ${ICE}; }
        #${LAYER_ID} .ny-title { font-size: 22px; line-height: 1.15; font-weight: 800; color: #fff; margin-top: 6px; }
        @media (min-width: 768px) { #${LAYER_ID} .ny-title { font-size: 28px; } }
        #${LAYER_ID} .ny-sub { font-size: 12px; color: #a1a1aa; margin-top: 6px; max-width: 46ch; }
        #${LAYER_ID} .ny-countdown { margin-top: 10px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; color: ${ICE}; font-variant-numeric: tabular-nums; }
        #${LAYER_ID} .ny-countdown[data-phase="after"] { color: #ffffff; }
        #${LAYER_ID} .ny-shelf { display: flex; gap: 12px; overflow-x: auto; padding: 0 16px 6px; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; }
        @media (min-width: 768px) { #${LAYER_ID} .ny-shelf { padding: 0 32px 8px; } }
        #${LAYER_ID} .ny-card { scroll-snap-align: start; cursor: pointer; border: 1px solid rgba(124,192,255,0.16); }
        #${LAYER_ID} .ny-card:active { transform: scale(0.98); }
        #${LAYER_ID} .ny-cover { background: linear-gradient(160deg, rgba(124,192,255,0.22), rgba(5,5,8,0.9)); }
        #${LAYER_ID} .ny-dismiss { position: absolute; right: 10px; top: 10px; width: 26px; height: 26px; border-radius: 999px; color: #a1a1aa; background: rgba(255,255,255,0.06); display: flex; align-items: center; justify-content: center; font-size: 14px; line-height: 1; }
      </style>
      <div class="ny-hero">
        <button type="button" class="ny-dismiss" data-ny-dismiss aria-label="Dismiss New Year">×</button>
        <div class="ny-eyebrow">New Year 2027</div>
        <div class="ny-title" data-ny-title>The last hour, then the first song of 2027</div>
        <div class="ny-sub">A special set built from the music you already love.</div>
        <div class="ny-countdown" data-ny-countdown aria-live="polite"></div>
      </div>
      <div class="flex items-center justify-between px-4 md:px-8 mb-3">
        <div>
          <h2 class="text-xl md:text-2xl font-medium text-white tracking-tight">New Year Special</h2>
          <p class="text-xs text-gray-400 mt-1">Picks for the countdown.</p>
        </div>
      </div>
      <div class="ny-shelf">${cards}</div>
    `;

    startCountdown(layer);

    const dismiss = layer.querySelector('[data-ny-dismiss]');
    if (dismiss) {
      dismiss.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeLayer();
      });
    }

    layer.querySelectorAll('[data-ny-index]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.getAttribute('data-ny-index'));
        openMix(mixes[idx]);
      });
    });
  }

  // A New Year card opens the mix, the way any other playlist card does. It
  // never starts a track on its own: the first tap belongs to the listener.
  async function openMix(mix) {
    if (!mix || !Array.isArray(mix.songs)) return;
    const songs = mix.songs.map(toPlayable).filter(Boolean);
    if (songs.length === 0) return;
    const name = mix.title || mix.categoryTitle || 'New Year 2027';
    try {
      // The seasonal mixes are not saved playlists, so they are registered in
      // memory under their own name just long enough for the playlist view to
      // render them. Nothing is written to storage.
      if (typeof state !== 'undefined' && state && state.playlists) {
        state.playlists[name] = songs;
      }
      if (window.ui && typeof window.ui.openPlaylist === 'function') {
        await window.ui.openPlaylist(name);
        // The playlist view draws a two-letter placeholder for a playlist with
        // no saved cover style, which reads as an unfinished grey tile. The
        // seasonal mixes have real art, so it goes in the header instead.
        const art = document.getElementById('pl-view-art');
        const artUrl = mix.cover || (songs[0] && songs[0].img) || '';
        if (art && artUrl) {
          art.className = 'pl-hero-art';
          art.innerHTML = '<img src="' + escapeHtml(artUrl) + '" alt="" class="w-full h-full object-cover">';
        }
        return;
      }
    } catch (_) {}
    // No playlist view available (older shell): fall back to queueing the mix
    // rather than leaving the tap dead.
    try {
      if (typeof state !== 'undefined') {
        state.queue = songs.slice();
        state.userQueue = [];
        state.idx = 0;
        if (window.ui && typeof window.ui.renderQueue === 'function') window.ui.renderQueue();
      }
    } catch (_) {}
  }

  async function mount(force = false) {
    if (!isActive()) {
      removeLayer();
      return;
    }
    const userId = signedInUserId();
    if (!userId) {
      removeLayer();
      return;
    }
    const layer = ensureLayer();
    if (!layer) return;
    if (mounted && !force) return;
    mounted = true;
    const payload = await loadPayload(userId);
    if (!payload) {
      // Nothing to show yet (offline, or the endpoint has no songs for this
      // listener). Leave no empty shell behind.
      layer.innerHTML = '';
      mounted = false;
      return;
    }
    render(layer, payload);
  }

  function scheduleMount() {
    if (retryTimer) return;
    let attempts = 0;
    retryTimer = setInterval(() => {
      attempts += 1;
      if (!isActive() || attempts > 20) {
        clearInterval(retryTimer);
        retryTimer = null;
        return;
      }
      if (document.getElementById(LAYER_ID) || signedInUserId()) {
        clearInterval(retryTimer);
        retryTimer = null;
        mount();
      }
    }, 1500);
    if (typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  function init() {
    if (typeof document === 'undefined') return;
    const start = () => {
      mount();
      scheduleMount();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      start();
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') mount();
    });
    window.addEventListener('dverse:ready', () => mount(true));
    window.addEventListener('dverse-auth:set-session', () => mount(true));
    window.addEventListener('dverse:auth-change', () => mount(true));
  }

  window.dtunesNewYear = { mount, removeLayer, isActive, openMix, countdownState, countdownText };

  init();
})();

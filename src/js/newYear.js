/*
 * New Year 2027 — a seasonal layer over the home page, not a redesign.
 *
 * One region-aware special playlist pair, derived from what the app already
 * knows about the listener (their language taste) plus the verified session.
 * Guests get nothing. The layer removes itself after 2 Jan 2027 IST, and the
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

  function removeLayer() {
    const layer = document.getElementById(LAYER_ID);
    if (layer && layer.parentElement) layer.parentElement.removeChild(layer);
    clearCache();
    mounted = false;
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
    return `
      <button type="button" class="ny-card scroll-card glass-panel p-3 rounded-xl flex flex-col w-40 flex-shrink-0 text-left" data-ny-index="${index}" aria-label="Play ${escapeHtml(label)}">
        <div class="ny-cover aspect-square rounded-lg mb-3 relative overflow-hidden">
          ${cover ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy" class="w-full h-full object-cover"${coverFallback}>` : ''}
          <span class="ny-play" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
          </span>
        </div>
        <div class="text-sm font-semibold text-white leading-snug" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${escapeHtml(headline)}</div>
        <div class="text-[11px] text-zinc-400 mt-0.5 line-clamp-2">${escapeHtml(mix.description || '')}</div>
        <div class="text-[10px] mt-1.5" style="color:${ICE}">${songs.length} songs</div>
      </button>`;
  }

  function render(layer, payload) {
    const region = (payload && payload.region) || {};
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
        #${LAYER_ID} .ny-region { display: inline-flex; align-items: center; gap: 6px; margin-top: 12px; padding: 5px 11px; border-radius: 999px; font-size: 11px; color: ${ICE}; background: rgba(124,192,255,0.10); border: 1px solid rgba(124,192,255,0.28); }
        #${LAYER_ID} .ny-shelf { display: flex; gap: 12px; overflow-x: auto; padding: 0 16px 6px; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; }
        @media (min-width: 768px) { #${LAYER_ID} .ny-shelf { padding: 0 32px 8px; } }
        #${LAYER_ID} .ny-card { scroll-snap-align: start; cursor: pointer; border: 1px solid rgba(124,192,255,0.16); }
        #${LAYER_ID} .ny-card:active { transform: scale(0.98); }
        #${LAYER_ID} .ny-cover { background: linear-gradient(160deg, rgba(124,192,255,0.22), rgba(5,5,8,0.9)); }
        #${LAYER_ID} .ny-play { position: absolute; right: 8px; bottom: 8px; width: 30px; height: 30px; border-radius: 999px; display: flex; align-items: center; justify-content: center; background: ${ICE}; color: #05060a; box-shadow: 0 6px 18px rgba(0,0,0,0.45); }
        #${LAYER_ID} .ny-dismiss { position: absolute; right: 10px; top: 10px; width: 26px; height: 26px; border-radius: 999px; color: #a1a1aa; background: rgba(255,255,255,0.06); display: flex; align-items: center; justify-content: center; font-size: 14px; line-height: 1; }
      </style>
      <div class="ny-hero">
        <button type="button" class="ny-dismiss" data-ny-dismiss aria-label="Dismiss New Year">×</button>
        <div class="ny-eyebrow">New Year 2027</div>
        <div class="ny-title">The last hour, then the first song of 2027</div>
        <div class="ny-sub">A special set for where you are listening from, built from the music you already love.</div>
        <div class="ny-region">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm6.9 6h-2.5a15.6 15.6 0 0 0-1.3-3.4A8 8 0 0 1 18.9 8zM12 4.1c.6.9 1.2 2.1 1.6 3.9h-3.2c.4-1.8 1-3 1.6-3.9zM4.3 14a8 8 0 0 1 0-4h2.9a19 19 0 0 0 0 4H4.3zm.8 2h2.5c.3 1.2.7 2.4 1.3 3.4A8 8 0 0 1 5.1 16zm2.5-8H5.1a8 8 0 0 1 3.8-3.4A15.6 15.6 0 0 0 7.6 8zM12 19.9c-.6-.9-1.2-2.1-1.6-3.9h3.2c-.4 1.8-1 3-1.6 3.9zM14 14h-4a17 17 0 0 1 0-4h4a17 17 0 0 1 0 4zm1.1 5.4c.6-1 1-2.2 1.3-3.4h2.5a8 8 0 0 1-3.8 3.4zM16.8 14a19 19 0 0 0 0-4h2.9a8 8 0 0 1 0 4h-2.9z"/></svg>
          ${escapeHtml(region.label || 'Global')}
        </div>
      </div>
      <div class="flex items-center justify-between px-4 md:px-8 mb-3">
        <div>
          <h2 class="text-xl md:text-2xl font-medium text-white tracking-tight">New Year Special</h2>
          <p class="text-xs text-gray-400 mt-1">Region-aware picks for the countdown.</p>
        </div>
      </div>
      <div class="ny-shelf">${cards}</div>
    `;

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
        playMix(mixes[idx]);
      });
    });
  }

  async function playMix(mix) {
    if (!mix || !Array.isArray(mix.songs)) return;
    const songs = mix.songs.map(toPlayable).filter(Boolean);
    if (songs.length === 0) return;
    const [first, ...rest] = songs;
    try {
      let playable = first;
      if (!playable.url && first.id && window.jiosaavnAPI && typeof window.jiosaavnAPI.getSong === 'function') {
        const full = await window.jiosaavnAPI.getSong(first.id).catch(() => null);
        if (full) playable = Object.assign({}, first, toPlayable(full) || {});
      }
      if (window.player && typeof window.player.playDirect === 'function') {
        window.player.playDirect(playable);
      }
      if (typeof state !== 'undefined') {
        state.queue = rest;
        state.idx = 0;
        if (window.ui && typeof window.ui.renderQueue === 'function') window.ui.renderQueue();
      }
      if (window.ui && typeof window.ui.showToast === 'function') {
        window.ui.showToast(`Playing ${mix.title || 'New Year 2027'}`, 'success');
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

  window.dtunesNewYear = { mount, removeLayer, isActive };

  init();
})();

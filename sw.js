/*
 * D'Tunes service worker — ultra-fast offline app shell & LRU media cache.
 *
 * Pure web-app concern: precaches the lean compiled application shell generated
 * by scripts/build-web.mjs in dist/sw-manifest.js so D'Tunes boots instantaneously
 * online and offline. Downloaded songs are handled separately by src/js/offline.js.
 */
if (typeof importScripts === 'function') {
  importScripts('./dist/sw-manifest.js');
}

const MANIFEST = self.__DTUNES_SW_MANIFEST || {
  version: 'dtunes-shell-fallback',
  shell: [
    '/',
    '/index.html',
    '/manifest.json',
    '/DTunes.svg',
    '/favicon.ico',
    '/assets/favicon.png',
    '/assets/apple-touch-icon.png',
    '/assets/mezzotint-grain.png',
    '/wrapped/index.html',
    '/src/js/wrappedEngine.js',
    '/src/js/wrapped.js'
  ]
};

const VERSION = MANIFEST.version;
const SHELL = MANIFEST.shell;
const IMAGE_CACHE = 'dtunes-images-v1';
const FONT_CACHE = 'dtunes-fonts-v1';
const MAX_CACHED_IMAGES = 150;
const NETWORK_TIMEOUT_MS = 1500;

// CDN libraries the app boots with (Tailwind CDN & ColorThief eliminated).
const CDN_ASSETS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
];

// Third-party origins whose static assets are safe to cache.
const CDN_HOSTS = /(^|\.)(jsdelivr\.net|cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com)$/i;
const FONT_HOSTS = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com)$/i;
// Audio streams: never cache (they are large and handled by the offline store).
const NO_CACHE = /\.(m4a|mp3|aac|opus|webm|ogg|mp4|m4s|ts)(\?|$)/i;
// Live data / API hosts: never cache.
const NO_CACHE_HOSTS = /(saavn|jiosaavn|spotify|scdn|supabase\.co|groq|openai)/i;
// Content-hashed immutable bundles emitted by scripts/build-web.mjs.
const HASHED_DIST_ASSET = /^\/dist\/.+\.[a-f0-9]{8}\.min\.(css|js)$/;

async function precache() {
  const cache = await caches.open(VERSION);
  const entries = SHELL.concat(CDN_ASSETS);
  await Promise.all(entries.map(async (entry) => {
    try {
      const response = await fetch(new Request(entry, { cache: 'reload' }));
      if (response && (response.ok || response.type === 'opaque')) {
        await cache.put(entry, response);
      }
    } catch (err) {
      // A missing optional asset must not abort the whole install.
    }
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (data === 'SKIP_WAITING' || (data && data.type === 'SKIP_WAITING')) {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const previousShells = keys.filter((key) => key.startsWith('dtunes-shell-') && key !== VERSION);
    await Promise.all(previousShells.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isCacheableSaavnImage(url, request) {
  if (!/(saavn|jiosaavn|scdn)/i.test(url.hostname)) return false;
  if (request && request.destination === 'image') return true;
  return /\.(jpg|jpeg|png|webp|avif|gif)(\?|$)/i.test(url.pathname);
}

function shouldSkip(url, request) {
  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return true;
    if (url.pathname === '/sw.js' || url.pathname === '/dist/sw-manifest.js') return true;
  }
  if (NO_CACHE.test(url.pathname)) return true;
  if (NO_CACHE_HOSTS.test(url.hostname)) {
    return !isCacheableSaavnImage(url, request);
  }
  return false;
}

function isHashedDistAsset(url) {
  return url.origin === self.location.origin && HASHED_DIST_ASSET.test(url.pathname) && !url.search;
}

function canonicalNavigationKey(pathname) {
  const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  switch (normalized) {
    case '/':
    case '/index.html':
      return '/';
    case '/wrapped':
    case '/wrapped/index.html':
      return '/wrapped/index.html';
    case '/about':
    case '/about/index.html':
      return '/about/index.html';
    case '/auth':
    case '/auth.html':
      return '/auth.html';
    case '/download':
    case '/downloads':
    case '/downloads/index.html':
      return '/downloads/index.html';
    default:
      return pathname;
  }
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    if (typeof cache.keys !== 'function') return;
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      const toDelete = keys.slice(0, keys.length - maxEntries);
      await Promise.all(toDelete.map((k) => cache.delete(k)));
    }
  } catch (_) {}
}

async function cacheFirstBounded(request, cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const fresh = await fetch(request);
    if (fresh && (fresh.ok || fresh.type === 'opaque')) {
      cache.put(request, fresh.clone()).then(() => {
        if (maxEntries) trimCache(cacheName, maxEntries);
      }).catch(() => {});
    }
    return fresh;
  } catch (_) {
    return new Response('', { status: 504 });
  }
}

async function matchNavigationCache(cache, canonicalKey) {
  const direct = await cache.match(canonicalKey);
  if (direct) return direct;
  if (canonicalKey === '/') {
    return (await cache.match('/index.html')) || null;
  }
  return null;
}

async function networkFirst(request, canonicalKey) {
  const cache = await caches.open(VERSION);
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cached = await matchNavigationCache(cache, canonicalKey);
    if (cached) return cached;
  }
  const network = fetch(request).then((response) => {
    if (response && response.ok) cache.put(canonicalKey, response.clone());
    return response;
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('network-timeout')), NETWORK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([network, timeout]);
  } catch (err) {
    const cached = await matchNavigationCache(cache, canonicalKey);
    if (cached) {
      network.catch(() => {});
      return cached;
    }
    try {
      return await network;
    } catch (networkErr) {
      return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  } finally {
    clearTimeout(timer);
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(VERSION);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  }).catch(() => null);
  if (cached) {
    network.catch(() => {});
    return cached;
  }
  const fresh = await network;
  if (fresh) return fresh;
  return new Response('', { status: 504 });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, canonicalNavigationKey(url.pathname)));
    return;
  }

  if (shouldSkip(url, request)) return;

  // Content-hashed immutable /dist/* bundles: exact-URL cache-first
  if (isHashedDistAsset(url)) {
    event.respondWith(cacheFirstBounded(request, VERSION));
    return;
  }

  // Same-origin non-hashed static assets & shell: exact-URL stale-while-revalidate
  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // Fonts: cache-first forever
  if (FONT_HOSTS.test(url.hostname)) {
    event.respondWith(cacheFirstBounded(request, FONT_CACHE, 40));
    return;
  }

  // Album artwork: cache-first with 150-entry LRU cap
  if (isCacheableSaavnImage(url, request)) {
    event.respondWith(cacheFirstBounded(request, IMAGE_CACHE, MAX_CACHED_IMAGES));
    return;
  }

  if (CDN_HOSTS.test(url.hostname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});

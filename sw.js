/*
 * D'Tunes service worker — ultra-fast offline app shell & LRU media cache.
 *
 * Pure web-app concern: precaches the lean compiled application shell so D'Tunes
 * boots instantaneously online and offline. Downloaded songs are handled separately
 * by src/js/offline.js. Bump VERSION to publish a new shell.
 */
const VERSION = 'dtunes-shell-v1.8.1-1e74a81b-e00d3661';
const IMAGE_CACHE = 'dtunes-images-v1';
const FONT_CACHE = 'dtunes-fonts-v1';
const MAX_CACHED_IMAGES = 150;
const NETWORK_TIMEOUT_MS = 1500;

// Lean same-origin shell assets (compiled CSS/JS bundles + critical assets).
const SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/DTunes.svg',
  '/favicon.ico',
  '/assets/favicon.png',
  '/assets/apple-touch-icon.png',
  '/assets/jakarta.woff2',
  '/assets/mezzotint-grain.png',
  '/assets/mezzotint-grain.png?v=1.5.2',
  '/assets/mezzotint-grain.png?v=1.8.1',
  '/dist/app.cc95f0b5.min.css',
  '/dist/glass-ios.39d3d7b8.min.css',
  '/dist/app.3be4877e.min.js',
  '/src/js/boot.js',
  '/src/js/boot.js?v=1.5.6',
  '/wrapped/index.html',
  '/dist/wrapped.6b213d48.min.css',
  '/src/js/wrappedEngine.js',
  '/src/js/wrapped.js'
];

// CDN libraries the app boots with (Tailwind CDN & ColorThief eliminated).
const CDN_ASSETS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
];

// Third-party origins whose static assets are safe to cache.
const CDN_HOSTS = /(^|\.)(jsdelivr\.net|cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com)$/i;
const FONT_HOSTS = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com)$/i;
// Audio streams: never cache (they are large and handled by the offline store).
const NO_CACHE = /\.(m4a|mp3|aac|opus|webm|ogg|mp4|m4s|ts)(\?|$)/i;
// Live data / external API hosts: never cache (same-origin vercel.app previews still run SW caching).
const NO_CACHE_HOSTS = /(saavn|jiosaavn|spotify|scdn|supabase\.co|groq|openai|jiosaavn-api-taupe-phi\.vercel\.app)/i;

// Canonical per-route cache keys for allowed HTML navigation pages.
const NAVIGATION_ROUTE_KEYS = new Map([
  ['/', '/index.html'],
  ['/index.html', '/index.html'],
  ['/about', '/about/index.html'],
  ['/about/', '/about/index.html'],
  ['/about/index.html', '/about/index.html'],
  ['/download', '/downloads/index.html'],
  ['/downloads', '/downloads/index.html'],
  ['/downloads/', '/downloads/index.html'],
  ['/downloads/index.html', '/downloads/index.html'],
  ['/wrapped', '/wrapped/index.html'],
  ['/wrapped/', '/wrapped/index.html'],
  ['/wrapped/index.html', '/wrapped/index.html'],
]);

function isBypassPath(pathname) {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/auth' ||
    pathname === '/auth/' ||
    pathname === '/auth.html' ||
    pathname.startsWith('/auth/') ||
    pathname === '/sw.js'
  );
}

const SPA_ENTITY_NAV_PATTERNS = [
  /^\/playlist\/[A-Za-z0-9_-]{4,64}\/?$/,
  /^\/mix\/[A-Za-z0-9_-]{4,64}\/?$/,
  /^\/song\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/?$/,
  /^\/album\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/?$/,
  /^\/artist\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/?$/,
];

function resolveNavigationCacheKey(url) {
  if (!url || url.origin !== self.location.origin) return null;
  if (isBypassPath(url.pathname)) return null;
  const exact = NAVIGATION_ROUTE_KEYS.get(url.pathname);
  if (exact) return exact;
  if (!url.pathname.includes('..') && SPA_ENTITY_NAV_PATTERNS.some((re) => re.test(url.pathname))) {
    return '/index.html';
  }
  return null;
}

function isHtmlResponse(response) {
  if (!response || !response.ok) return false;
  const contentType = response.headers && typeof response.headers.get === 'function'
    ? (response.headers.get('content-type') || '')
    : '';
  return contentType.toLowerCase().includes('text/html');
}

function isCacheableResponse(response) {
  if (!response) return false;
  if (response.type === 'opaque') return true;
  if (!response.ok) return false;
  const cacheControl = response.headers && typeof response.headers.get === 'function'
    ? (response.headers.get('cache-control') || '').toLowerCase()
    : '';
  if (cacheControl.includes('no-store') || cacheControl.includes('private')) {
    return false;
  }
  return true;
}

async function precache() {
  const cache = await caches.open(VERSION);
  const entries = SHELL.concat(CDN_ASSETS);
  await Promise.all(entries.map(async (entry) => {
    try {
      const response = await fetch(new Request(entry, { cache: 'reload' }));
      if (isCacheableResponse(response)) {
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
  if (event.data && event.data.type === 'SKIP_WAITING') {
    const skipping = self.skipWaiting();
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(skipping);
    }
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
  if (NO_CACHE.test(url.pathname)) return true;
  if (request && (request.destination === 'audio' || request.destination === 'video')) return true;
  if (request && request.headers && typeof request.headers.get === 'function' && request.headers.get('range')) {
    return true;
  }
  if (url.origin === self.location.origin && isBypassPath(url.pathname)) return true;
  if (url.origin !== self.location.origin && NO_CACHE_HOSTS.test(url.hostname)) {
    return !isCacheableSaavnImage(url, request);
  }
  return false;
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
    if (isCacheableResponse(fresh)) {
      cache.put(request, fresh.clone()).then(() => {
        if (maxEntries) trimCache(cacheName, maxEntries);
      }).catch(() => {});
    }
    return fresh;
  } catch (_) {
    return new Response('', { status: 504 });
  }
}

async function matchNavigationFallback(cache, cacheKey) {
  const exact = await cache.match(cacheKey);
  if (exact) return exact;
  if (cacheKey === '/index.html') {
    return cache.match('/');
  }
  return null;
}

async function networkFirst(request, cacheKey) {
  const cache = await caches.open(VERSION);
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cached = await matchNavigationFallback(cache, cacheKey);
    if (cached) return cached;
  }
  // Navigation must not trust the browser's HTTP cache: after a deploy the
  // cached document is what pins a returning visitor to the previous shell for
  // a load. 'reload' forces a network revalidation and refreshes the entry.
  const network = fetch(request, { cache: 'reload' }).then((response) => {
    if (isHtmlResponse(response) && isCacheableResponse(response)) {
      cache.put(cacheKey, response.clone()).catch(() => {});
    }
    return response;
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('network-timeout')), NETWORK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([network, timeout]);
  } catch (err) {
    const cached = await matchNavigationFallback(cache, cacheKey);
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
    if (isCacheableResponse(response)) {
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
    const cacheKey = resolveNavigationCacheKey(url);
    if (!cacheKey) return;
    event.respondWith(networkFirst(request, cacheKey));
    return;
  }

  if (shouldSkip(url, request)) return;

  // Same-origin static assets & shell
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

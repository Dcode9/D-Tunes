/*
 * D'Tunes service worker — ultra-fast offline app shell & LRU media cache.
 *
 * Pure web-app concern: precaches the lean compiled application shell so D'Tunes
 * boots instantaneously online and offline. Downloaded songs are handled separately
 * by src/js/offline.js. Bump VERSION to publish a new shell.
 */
const VERSION = 'dtunes-shell-v1.5.4-beta5';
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
  '/assets/mezzotint-grain.png',
  '/dist/app.min.css',
  '/dist/glass-ios.min.css',
  '/dist/app.min.js',
  '/wrapped/index.html',
  '/dist/wrapped.min.css',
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
// Live data / API hosts: never cache.
const NO_CACHE_HOSTS = /(saavn|jiosaavn|spotify|scdn|supabase\.co|groq|openai|vercel\.app)/i;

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
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const previousShells = keys.filter((key) => key.startsWith('dtunes-shell-') && key !== VERSION);
    await Promise.all(previousShells.map((key) => caches.delete(key)));
    await self.clients.claim();

    if (previousShells.length > 0) {
      const clients = await self.clients.matchAll({ type: 'window' });
      await Promise.all(clients.map((client) => {
        try {
          return client.navigate(client.url).catch(() => null);
        } catch (_) {
          return null;
        }
      }));
    }
  })());
});

function isCacheableSaavnImage(url, request) {
  if (!/(saavn|jiosaavn|scdn)/i.test(url.hostname)) return false;
  if (request && request.destination === 'image') return true;
  return /\.(jpg|jpeg|png|webp|avif|gif)(\?|$)/i.test(url.pathname);
}

function hasRangeHeader(request) {
  if (!request || !request.headers) return false;
  if (typeof request.headers.has === 'function') {
    return request.headers.has('range');
  }
  if (typeof request.headers.get === 'function') {
    return Boolean(request.headers.get('range'));
  }
  if (typeof request.headers === 'object') {
    return Object.keys(request.headers).some((key) => key.toLowerCase() === 'range' && Boolean(request.headers[key]));
  }
  return false;
}

function shouldSkip(url, request) {
  if (url.origin === self.location.origin) {
    const pathname = (url.pathname || '').toLowerCase();
    if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  }
  if (request && (request.destination === 'audio' || request.destination === 'video')) return true;
  if (hasRangeHeader(request)) return true;
  if (NO_CACHE.test(url.pathname)) return true;
  if (NO_CACHE_HOSTS.test(url.hostname)) {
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

const NAVIGATION_ROUTE_KEYS = {
  '/': '/index.html',
  '/index.html': '/index.html',
  '/d-tunes': '/index.html',
  '/d-tunes/': '/index.html',
  '/d-tunes/index.html': '/index.html',
  '/wrapped': '/wrapped/index.html',
  '/wrapped/': '/wrapped/index.html',
  '/wrapped/index.html': '/wrapped/index.html',
  '/about': '/about/index.html',
  '/about/': '/about/index.html',
  '/about/index.html': '/about/index.html',
  '/download': '/downloads/index.html',
  '/download/': '/downloads/index.html',
  '/downloads': '/downloads/index.html',
  '/downloads/': '/downloads/index.html',
  '/downloads/index.html': '/downloads/index.html'
};

function resolveNavigationCacheKey(pathname) {
  if (!pathname || typeof pathname !== 'string') return null;
  const normalized = pathname.toLowerCase();
  if (
    normalized === '/auth'
    || normalized === '/auth/'
    || normalized === '/auth.html'
    || normalized === '/api'
    || normalized.startsWith('/api/')
  ) {
    return null;
  }
  return Object.prototype.hasOwnProperty.call(NAVIGATION_ROUTE_KEYS, normalized)
    ? NAVIGATION_ROUTE_KEYS[normalized]
    : null;
}

function isHtmlResponse(response) {
  if (!response || !response.ok || !response.headers) return false;
  const contentType = response.headers.get('content-type') || '';
  return contentType.toLowerCase().includes('text/html');
}

async function matchNavigationCache(cache, cacheKey) {
  if (!cacheKey) return null;
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  if (cacheKey === '/index.html') {
    return cache.match('/');
  }
  return null;
}

async function networkFirst(request, cacheKey) {
  const cache = await caches.open(VERSION);
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cached = await matchNavigationCache(cache, cacheKey);
    if (cached) return cached;
  }
  const network = fetch(request).then((response) => {
    if (cacheKey && isHtmlResponse(response)) {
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
    const cached = await matchNavigationCache(cache, cacheKey);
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

function isVersionedShellAsset(urlString) {
  try {
    const parsed = new URL(urlString, self.location.origin);
    if (parsed.origin !== self.location.origin) return false;
    const pathname = parsed.pathname.toLowerCase();
    if (pathname === '/api' || pathname.startsWith('/api/')) return false;
    return parsed.searchParams.has('v') && parsed.searchParams.get('v') !== '';
  } catch (_) {
    return false;
  }
}

function unversionedUrl(url) {
  return url.split('?')[0];
}

function isCacheableResponse(response) {
  if (!response) return false;
  if (response.type === 'opaque') return true;
  if (!response.ok || response.status === 206) return false;
  if (response.headers && typeof response.headers.get === 'function') {
    const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();
    if (/\b(no-store|private)\b/.test(cacheControl)) return false;
  }
  return true;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(VERSION);
  const versionedShellAsset = isVersionedShellAsset(request.url);
  const cached = (await cache.match(request))
    || (versionedShellAsset ? await cache.match(request, { ignoreSearch: true }) : null);
  const network = fetch(request).then((response) => {
    if (isCacheableResponse(response)) {
      const writes = [cache.put(request, response.clone())];
      if (versionedShellAsset) {
        writes.push(cache.put(unversionedUrl(request.url), response.clone()));
      }
      Promise.allSettled(writes).catch(() => {});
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
    if (url.origin !== self.location.origin) return;
    const cacheKey = resolveNavigationCacheKey(url.pathname);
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

/*
 * D'Tunes service worker — ultra-fast offline app shell & LRU media cache.
 *
 * Pure web-app concern: precaches the lean compiled application shell so D'Tunes
 * boots instantaneously online and offline. Downloaded songs are handled separately
 * by src/js/offline.js. Bump VERSION to publish a new shell.
 */
const VERSION = 'dtunes-shell-v1.6.1-uiui-wasm-3';
const UIUI_WASM_CACHE = 'dtunes-uiui-wasm-v1';
const IMAGE_CACHE = 'dtunes-images-v2';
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
    const oldUiUiCaches = keys.filter((key) => key.startsWith('dtunes-uiui-wasm-') && key !== UIUI_WASM_CACHE);
    await Promise.all(previousShells.concat(oldUiUiCaches).map((key) => caches.delete(key)));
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

function shouldSkip(url, request) {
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
  const requireCors = request.mode === 'cors';
  const cached = await cache.match(request);
  if (cached && (!requireCors || cached.type !== 'opaque')) return cached;
  try {
    const fresh = await fetch(request);
    const cacheable = fresh && (fresh.ok || (!requireCors && fresh.type === 'opaque'));
    if (cacheable) {
      cache.put(request, fresh.clone()).then(() => {
        if (maxEntries) trimCache(cacheName, maxEntries);
      }).catch(() => {});
    }
    return fresh;
  } catch (_) {
    return new Response('', { status: 504 });
  }
}

async function networkFirst(request, fallbackKey) {
  const cache = await caches.open(VERSION);
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cached = (await cache.match(fallbackKey))
      || (await cache.match('/index.html'))
      || (await cache.match('/'));
    if (cached) return cached;
  }
  const network = fetch(request).then((response) => {
    if (response && response.ok) cache.put(fallbackKey, response.clone());
    return response;
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('network-timeout')), NETWORK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([network, timeout]);
  } catch (err) {
    const cached = (await cache.match(fallbackKey))
      || (await cache.match('/index.html'))
      || (await cache.match('/'));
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

function urlHasSearch(url) {
  return url.includes('?');
}

function unversionedUrl(url) {
  return url.split('?')[0];
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(VERSION);
  const isVersionedUiUi = urlHasSearch(request.url) && request.url.includes('/src/js/ios-uiui-');
  const cached = (await cache.match(request))
    || (isVersionedUiUi ? null : (await cache.match(request, { ignoreSearch: true })));
  const network = fetch(request).then((response) => {
    if (response && (response.ok || response.type === 'opaque')) {
      const writes = [cache.put(request, response.clone())];
      if (urlHasSearch(request.url)) {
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

async function pruneUiUiCache(cache, manifest) {
  try {
    if (!manifest || typeof manifest !== 'object') return;
    if (typeof manifest.js !== 'string' || typeof manifest.wasm !== 'string') return;
    if (typeof cache.keys !== 'function' || typeof cache.delete !== 'function') return;
    const keep = new Set([
      '/dist/uiui/manifest.json',
      '/dist/uiui/' + manifest.js,
      '/dist/uiui/' + manifest.wasm,
    ]);
    if (typeof manifest.bridge === 'string' && manifest.bridge) {
      keep.add('/dist/uiui/' + manifest.bridge);
    }
    const keys = await cache.keys();
    await Promise.all(keys.map((entry) => {
      try {
        const entryUrl = new URL(typeof entry === 'string' ? entry : entry.url, self.location.origin);
        if (entryUrl.pathname.startsWith('/dist/uiui/') && !keep.has(entryUrl.pathname)) {
          return cache.delete(entry);
        }
      } catch (_) {}
      return null;
    }));
  } catch (_) {}
}

async function uiuiManifestNetworkFirst(request) {
  const cache = await caches.open(UIUI_WASM_CACHE);
  const cacheKey = '/dist/uiui/manifest.json';
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) {
      await cache.put(cacheKey, fresh.clone());
      fresh.clone().json().then((manifest) => pruneUiUiCache(cache, manifest)).catch(() => {});
      return fresh;
    }
    const cached = (await cache.match(cacheKey)) || (await cache.match(request));
    if (cached) return cached;
    return fresh;
  } catch (_) {
    const cached = (await cache.match(cacheKey)) || (await cache.match(request));
    if (cached) return cached;
    return new Response('', { status: 503 });
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, '/index.html'));
    return;
  }

  if (shouldSkip(url, request)) return;

  // Dedicated lazy cache for iOS UiUi WebAssembly assets (never precached in SHELL).
  if (url.origin === self.location.origin && url.pathname.startsWith('/dist/uiui/')) {
    if (url.pathname === '/dist/uiui/manifest.json') {
      event.respondWith(uiuiManifestNetworkFirst(request));
      return;
    }
    if (/\.(js|wasm)$/i.test(url.pathname)) {
      event.respondWith(cacheFirstBounded(request, UIUI_WASM_CACHE));
      return;
    }
  }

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

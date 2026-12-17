(function () {
  const ENDPOINT = '/api/telemetry/stream-health';
  const CLIENT_VERSION = '1.5.0';
  const MAX_QUEUE_SIZE = 100;
  const MAX_BATCH_SIZE = 20;
  const FLUSH_INTERVAL_MS = 15000;

  const ALLOWED_EVENT_TYPES = new Set([
    'media_error',
    'play_failure',
    'retry_attempt',
    'buffer_stall',
    'time_to_first_audio',
    'forced_skip',
  ]);

  let queue = [];
  let flushTimer = null;
  const beforeFlushHooks = new Set();

  function isOffline() {
    try {
      if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
        return Boolean(window.__dtunesIsOffline());
      }
      return typeof navigator !== 'undefined' && navigator.onLine === false;
    } catch (_) {
      return false;
    }
  }

  function detectPlatform() {
    try {
      if (typeof window !== 'undefined' && (window.dtunesDesktop || window.electronAPI)) {
        return 'desktop';
      }
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        if (window.matchMedia('(display-mode: standalone)').matches) {
          return 'pwa';
        }
      }
      if (typeof navigator !== 'undefined' && navigator.standalone === true) {
        return 'pwa';
      }
      if (typeof navigator !== 'undefined') {
        const ua = String(navigator.userAgent || '');
        if (/Mobi|Android|iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
          return 'mobile-web';
        }
      }
    } catch (_) {}
    return 'web';
  }

  function extractHost(urlOrHost) {
    if (typeof urlOrHost !== 'string' || !urlOrHost.trim()) return null;
    const raw = urlOrHost.trim();
    try {
      if (/^https?:\/\//i.test(raw)) {
        return new URL(raw).hostname.toLowerCase().slice(0, 128) || null;
      }
    } catch (_) {
      return null;
    }
    const host = raw.split(/[/?#]/)[0].split('@').pop().split(':')[0].toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 128);
    return host || null;
  }

  function resolveUpstreamHost(explicitHost) {
    const direct = extractHost(explicitHost);
    if (direct) return direct;
    try {
      if (typeof JIOSAAVN_API === 'string' && JIOSAAVN_API) {
        return extractHost(JIOSAAVN_API);
      }
    } catch (_) {}
    return null;
  }

  function sanitizeReason(value) {
    if (typeof value !== 'string') return null;
    const cleaned = value.trim().replace(/[\u0000-\u001f\u007f]/g, '').replace(/[^A-Za-z0-9._: -]/g, '').slice(0, 64).trim();
    return cleaned || null;
  }

  function sanitizeNonNegInt(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n);
  }

  function getAuthToken() {
    try {
      if (typeof window !== 'undefined' && window.cloudLibrary?.session?.access_token) {
        return String(window.cloudLibrary.session.access_token);
      }
    } catch (_) {}
    return null;
  }

  function ensureFlushTimer() {
    if (flushTimer !== null || typeof setInterval !== 'function') return;
    flushTimer = setInterval(() => {
      flush();
    }, FLUSH_INTERVAL_MS);
    if (flushTimer && typeof flushTimer.unref === 'function') {
      flushTimer.unref();
    }
  }

  function stopFlushTimerIfEmpty() {
    if (queue.length === 0 && flushTimer !== null && typeof clearInterval === 'function') {
      clearInterval(flushTimer);
      flushTimer = null;
    }
  }

  function runBeforeFlushHooks() {
    for (const hook of beforeFlushHooks) {
      try {
        hook();
      } catch (_) {}
    }
  }

  function trySendBeacon(payloadString) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        let beaconBody = payloadString;
        if (typeof Blob === 'function') {
          try {
            beaconBody = new Blob([payloadString], { type: 'application/json' });
          } catch (_) {
            beaconBody = payloadString;
          }
        }
        return Boolean(navigator.sendBeacon(ENDPOINT, beaconBody));
      }
    } catch (_) {}
    return false;
  }

  function tryFetchKeepalive(payloadString, token) {
    try {
      if (typeof fetch !== 'function') return false;
      const headers = { 'Content-Type': 'application/json' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      Promise.resolve(
        fetch(ENDPOINT, {
          method: 'POST',
          headers,
          body: payloadString,
          keepalive: true,
        })
      ).catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  function deliverPayload(payloadString, preferBeacon) {
    const token = getAuthToken();
    if (preferBeacon && !token) {
      if (trySendBeacon(payloadString)) return true;
      return tryFetchKeepalive(payloadString, null);
    }

    if (tryFetchKeepalive(payloadString, token)) return true;
    return trySendBeacon(payloadString);
  }

  function flush(options = {}) {
    try {
      if (options && options.runHooks) {
        runBeforeFlushHooks();
      }
      if (queue.length === 0) {
        stopFlushTimerIfEmpty();
        return false;
      }
      if (isOffline()) {
        return false;
      }
      const batch = queue.splice(0, MAX_BATCH_SIZE);
      stopFlushTimerIfEmpty();
      const payloadString = JSON.stringify({ events: batch });
      const preferBeacon = options.preferBeacon === true;
      return deliverPayload(payloadString, preferBeacon);
    } catch (_) {
      return false;
    }
  }

  function record(eventType, details = {}) {
    try {
      if (typeof eventType !== 'string' || !ALLOWED_EVENT_TYPES.has(eventType)) return null;
      const info = details && typeof details === 'object' ? details : {};
      const onlineNow = typeof info.isOnline === 'boolean' ? info.isOnline : !isOffline();
      const event = {
        eventType,
        trackId: typeof info.trackId === 'string' && info.trackId.trim() ? info.trackId.trim().slice(0, 128) : null,
        errorCode: sanitizeNonNegInt(info.errorCode),
        errorReason: sanitizeReason(info.errorReason),
        retryCount: sanitizeNonNegInt(info.retryCount) ?? 0,
        stallDurationMs: sanitizeNonNegInt(info.stallDurationMs),
        timeToFirstAudioMs: sanitizeNonNegInt(info.timeToFirstAudioMs),
        upstreamHost: resolveUpstreamHost(info.upstreamHost || info.streamUrl),
        isOnline: onlineNow,
        isOfflineTrack: typeof info.isOfflineTrack === 'boolean' ? info.isOfflineTrack : null,
        platform: detectPlatform(),
        clientVersion: CLIENT_VERSION,
        timestamp: new Date().toISOString(),
      };

      if (queue.length >= MAX_QUEUE_SIZE) {
        queue.splice(0, queue.length - MAX_QUEUE_SIZE + 1);
      }
      queue.push(event);

      if (queue.length >= MAX_BATCH_SIZE) {
        flush();
      } else {
        ensureFlushTimer();
      }
      return event;
    } catch (_) {
      return null;
    }
  }

  function registerBeforeFlush(fn) {
    if (typeof fn === 'function') {
      beforeFlushHooks.add(fn);
    }
    return () => beforeFlushHooks.delete(fn);
  }

  function flushOnUnload() {
    flush({ preferBeacon: true, runHooks: true });
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushOnUnload();
      }
    });
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', flushOnUnload);
    window.addEventListener('beforeunload', flushOnUnload);
    window.addEventListener('online', () => flush());
    window.addEventListener('dtunes:network-restored', () => flush());
  }

  const api = {
    ENDPOINT,
    MAX_QUEUE_SIZE,
    MAX_BATCH_SIZE,
    FLUSH_INTERVAL_MS,
    record,
    flush,
    registerBeforeFlush,
    extractHost,
    detectPlatform,
    getQueueLength: () => queue.length,
    getQueueSnapshot: () => queue.slice(),
    clearQueue: () => {
      queue = [];
      stopFlushTimerIfEmpty();
    },
  };

  if (typeof window !== 'undefined') {
    window.streamHealthTelemetry = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.streamHealthTelemetry = api;
  }
})();

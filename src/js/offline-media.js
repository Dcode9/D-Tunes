        // ============================================
        // UNIFIED OFFLINE MEDIA FACADE
        // ============================================
        // Routes all offline availability checks, URL resolution, listing, usage,
        // downloads, removals, and change notifications across Electron native
        // (.dtune) and Web/iOS IndexedDB (offlineStore) providers.
        const offlineMedia = (() => {
            const providers = new Map();
            const listeners = new Set();
            const progressListeners = new Set();
            let suppressNotifyDepth = 0;

            const normalizeId = (trackOrId) => {
                if (trackOrId === null || trackOrId === undefined || trackOrId === '') return null;
                if (typeof trackOrId === 'string' || typeof trackOrId === 'number') {
                    const str = String(trackOrId).trim();
                    return str ? str : null;
                }
                const raw = trackOrId.saavn_id || trackOrId.id || trackOrId.songid || null;
                return raw === null || raw === undefined || raw === '' ? null : String(raw);
            };

            const sortedProviders = () => Array.from(providers.values())
                .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));

            const notifyChange = () => {
                if (suppressNotifyDepth > 0) return;
                listeners.forEach((listener) => {
                    try { listener(offlineMedia); } catch (_) {}
                });
            };

            const notifyProgress = (detail = null) => {
                const event = {
                    type: 'progress',
                    trackId: detail && detail.trackId !== undefined ? detail.trackId : null,
                    progress: detail && detail.progress !== undefined ? detail.progress : null
                };
                progressListeners.forEach((listener) => {
                    try { listener(offlineMedia, event); } catch (_) {}
                });
            };

            const formatBytes = (value) => {
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.formatBytes === 'function') {
                    return offlineStore.formatBytes(value);
                }
                const bytes = Number(value) || 0;
                if (bytes < 1024) return `${bytes} B`;
                const units = ['KB', 'MB', 'GB'];
                let size = bytes / 1024;
                let unit = 0;
                while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
                return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
            };

            const isDesktopPlatform = () => Boolean(
                typeof window !== 'undefined' && (
                    (window.electronAPI && window.electronAPI.isDesktopApp)
                    || window.isDTunesDesktop
                    || window.dtunesDesktop?.isDesktop
                    || (typeof window.isWindowsApp === 'function' && window.isWindowsApp())
                )
            );

            const isIOSPlatform = () => {
                if (typeof navigator === 'undefined') return false;
                const ua = navigator.userAgent || '';
                const platform = navigator.platform || '';
                const maxTouch = navigator.maxTouchPoints || 0;
                return /iPad|iPhone|iPod/i.test(ua)
                    || (platform === 'MacIntel' && maxTouch > 1)
                    || (typeof document !== 'undefined' && document.documentElement?.getAttribute?.('data-os') === 'ios');
            };

            const isStandaloneIOS = () => {
                if (!isIOSPlatform()) return false;
                if (typeof navigator !== 'undefined' && navigator.standalone === true) return true;
                if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
                    try {
                        if (window.matchMedia('(display-mode: standalone)').matches) return true;
                    } catch (_) {}
                }
                return false;
            };

            let persistPromise = null;
            const requestPersistentStorage = () => {
                if (persistPromise) return persistPromise;
                if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.persist !== 'function') {
                    return Promise.resolve(false);
                }
                persistPromise = Promise.resolve()
                    .then(() => navigator.storage.persist())
                    .then((granted) => Boolean(granted))
                    .catch(() => false);
                return persistPromise;
            };

            const isPlatformSupported = () => {
                if (typeof window !== 'undefined' && typeof window.__dtunesSupportsOffline === 'boolean') {
                    return window.__dtunesSupportsOffline;
                }
                if (typeof window !== 'undefined' && typeof window.__dtunesSupportsOffline === 'function') {
                    return Boolean(window.__dtunesSupportsOffline());
                }
                return isDesktopPlatform() || isIOSPlatform();
            };

            const registerProvider = (name, provider) => {
                if (!name || !provider) return;
                providers.set(String(name), {
                    name: String(name),
                    priority: Number(provider.priority) || 0,
                    ...provider
                });
            };

            const unregisterProvider = (name) => {
                providers.delete(String(name));
            };

            // Default IndexedDB provider backed by offlineStore (iOS & fallback)
            if (typeof offlineStore !== 'undefined' && offlineStore) {
                registerProvider('indexeddb', {
                    priority: 10,
                    isAvailable: (id) => Boolean(
                        typeof offlineStore.isIndexedDbDownloaded === 'function'
                            ? offlineStore.isIndexedDbDownloaded(id)
                            : offlineStore.isDownloaded(id)
                    ),
                    resolvePlayUrl: (id) => offlineStore.getPlayUrl(id),
                    resolvePlayUrlSync: (id) => (typeof offlineStore.getPlayUrlSync === 'function' ? offlineStore.getPlayUrlSync(id) : null),
                    listTracks: () => (typeof offlineStore.listIndexedDb === 'function' ? offlineStore.listIndexedDb() : offlineStore.list()),
                    getUsageItems: () => {
                        const items = [];
                        if (typeof offlineStore.usageIndexedDb === 'function') {
                            return null;
                        }
                        return items;
                    },
                    getUsage: () => (typeof offlineStore.usageIndexedDb === 'function' ? offlineStore.usageIndexedDb() : offlineStore.usage()),
                    download: (track) => offlineStore.download(track),
                    cancel: (id) => (typeof offlineStore.cancel === 'function' ? offlineStore.cancel(id) : false),
                    remove: (id) => offlineStore.remove(id, { skipNative: true, silent: true }),
                    getProgress: (id) => (typeof offlineStore.getProgress === 'function' ? offlineStore.getProgress(id) : null),
                    formatProgress: (st) => (typeof offlineStore.formatProgress === 'function' ? offlineStore.formatProgress(st) : ''),
                    supported: () => Boolean(typeof offlineStore.supported === 'function' && offlineStore.supported())
                });

                if (typeof offlineStore.onChange === 'function') {
                    offlineStore.onChange((_store, event) => {
                        if (event && event.type === 'progress') {
                            notifyProgress(event);
                            return;
                        }
                        notifyChange();
                    });
                }
            }

            const hasFallbackNativeTrack = (id) => Boolean(
                id
                && !providers.has('electron-native')
                && typeof window !== 'undefined'
                && typeof window.dtunesIsOfflineTrack === 'function'
                && window.dtunesIsOfflineTrack(id)
            );

            const isAvailable = (trackOrId) => {
                const id = normalizeId(trackOrId);
                if (!id) return false;
                for (const provider of sortedProviders()) {
                    try {
                        if (typeof provider.isAvailable === 'function' && provider.isAvailable(id)) {
                            return true;
                        }
                    } catch (_) {}
                }
                return hasFallbackNativeTrack(id);
            };

            const resolvePlayUrlSync = (trackOrId) => {
                const id = normalizeId(trackOrId);
                if (!id) return null;
                for (const provider of sortedProviders()) {
                    try {
                        if (typeof provider.isAvailable === 'function' && !provider.isAvailable(id)) continue;
                        if (typeof provider.resolvePlayUrlSync === 'function') {
                            const url = provider.resolvePlayUrlSync(id);
                            if (url) return url;
                        }
                    } catch (_) {}
                }
                if (hasFallbackNativeTrack(id) && typeof window.dtunesOfflineUrl === 'function') {
                    return window.dtunesOfflineUrl(id);
                }
                return null;
            };

            const resolvePlayUrl = async (trackOrId, fallbackUrl = null) => {
                const id = normalizeId(trackOrId);
                if (id) {
                    for (const provider of sortedProviders()) {
                        try {
                            if (typeof provider.isAvailable === 'function' && !provider.isAvailable(id)) continue;
                            if (typeof provider.resolvePlayUrl === 'function') {
                                const url = await provider.resolvePlayUrl(id);
                                if (url) return url;
                            }
                        } catch (_) {}
                    }
                    if (hasFallbackNativeTrack(id) && typeof window.dtunesOfflineUrl === 'function') {
                        return window.dtunesOfflineUrl(id);
                    }
                }
                return fallbackUrl || (trackOrId && typeof trackOrId === 'object' ? trackOrId.url : null) || null;
            };

            const listTracks = async () => {
                const byId = new Map();
                // Process lowest priority first so higher priority (Electron native on Windows) wins on duplicate IDs
                const ordered = sortedProviders().reverse();
                for (const provider of ordered) {
                    if (typeof provider.listTracks !== 'function') continue;
                    let list = [];
                    try {
                        list = (await provider.listTracks()) || [];
                    } catch (_) {
                        list = [];
                    }
                    if (!Array.isArray(list)) continue;
                    list.forEach((item) => {
                        const id = normalizeId(item);
                        if (!id) return;
                        const prev = byId.get(id);
                        byId.set(id, prev
                            ? {
                                ...prev,
                                ...item,
                                id,
                                size: Number(item.size || item.bytes) || Number(prev.size || prev.bytes) || 0,
                                savedAt: item.savedAt || item.saved_at || prev.savedAt || prev.saved_at || ''
                            }
                            : {
                                ...item,
                                id,
                                size: Number(item.size || item.bytes) || 0,
                                savedAt: item.savedAt || item.saved_at || ''
                            });
                    });
                }

                // Fallback for native globals if desktop provider was not explicitly registered
                if (!providers.has('electron-native') && typeof window !== 'undefined' && typeof window.dtunesOfflineList === 'function') {
                    try {
                        const nativeList = window.dtunesOfflineList() || [];
                        nativeList.forEach((item) => {
                            const id = normalizeId(item);
                            if (!id) return;
                            const prev = byId.get(id);
                            byId.set(id, {
                                ...(prev || {}),
                                ...item,
                                id,
                                name: item.name || item.title || prev?.name || 'Unknown',
                                artist: item.artist || prev?.artist || 'Unknown Artist',
                                img: item.img || prev?.img || '',
                                duration: Number(item.duration) || prev?.duration || 0,
                                size: Number(item.size || item.bytes) || prev?.size || 0,
                                url: typeof window.dtunesOfflineUrl === 'function' ? window.dtunesOfflineUrl(id) : (item.url || ''),
                                isOffline: true
                            });
                        });
                    } catch (_) {}
                }

                return Array.from(byId.values())
                    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
            };

            const getUsage = () => {
                // If offlineStore is present and exposes unified deduplicated usage, use it when no extra custom providers exist
                const ordered = sortedProviders();
                const hasCustomSyncEntries = ordered.some((p) => typeof p.getEntriesSync === 'function');
                if (hasCustomSyncEntries) {
                    const sizeById = new Map();
                    // Lowest priority first so higher priority size wins
                    for (const provider of ordered.slice().reverse()) {
                        if (typeof provider.getEntriesSync === 'function') {
                            try {
                                const entries = provider.getEntriesSync() || [];
                                entries.forEach((entry) => {
                                    const id = normalizeId(entry);
                                    if (!id) return;
                                    const sz = Number(entry.size || entry.bytes) || 0;
                                    const prev = sizeById.get(id) || 0;
                                    sizeById.set(id, sz > 0 ? sz : prev);
                                });
                            } catch (_) {}
                        }
                    }
                    if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.usageIndexedDb === 'function') {
                        // Also include IndexedDB-only tracks not in native entries
                        const idbUsage = offlineStore.usageIndexedDb();
                        const nativeIds = new Set(sizeById.keys());
                        if (idbUsage.count > 0 && typeof offlineStore.usage === 'function' && providers.size <= 2 && providers.has('indexeddb') && providers.has('electron-native')) {
                            // offlineStore.usage() already deduplicates IDB + native
                            return offlineStore.usage();
                        }
                        if (nativeIds.size === 0) return idbUsage;
                    }
                    let bytes = 0;
                    sizeById.forEach((sz) => { bytes += Number(sz) || 0; });
                    return { count: sizeById.size, bytes };
                }

                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.usage === 'function') {
                    return offlineStore.usage();
                }

                let count = 0;
                let bytes = 0;
                const seenById = new Map();
                let sawTrackLists = false;
                for (const provider of ordered.slice().reverse()) {
                    if (typeof provider.getUsage === 'function') {
                        try {
                            const u = provider.getUsage();
                            if (u && Array.isArray(u.tracks)) {
                                sawTrackLists = true;
                                u.tracks.forEach((entry) => {
                                    const id = normalizeId(entry);
                                    if (!id) return;
                                    const sz = Number(entry.size || entry.bytes) || 0;
                                    const prev = seenById.get(id) || 0;
                                    seenById.set(id, sz > 0 ? sz : prev);
                                });
                            } else if (u) {
                                count += Number(u.count) || 0;
                                bytes += Number(u.bytes) || 0;
                            }
                        } catch (_) {}
                    }
                }
                if (sawTrackLists) {
                    seenById.forEach((sz) => { bytes += Number(sz) || 0; });
                    count += seenById.size;
                }
                return { count, bytes };
            };

            const download = async (track, options = {}) => {
                if (!track) throw new Error('Track is required for offline download.');
                if (!isPlatformSupported()) {
                    throw new Error('Offline downloads are supported on Windows desktop and iOS only.');
                }
                if (isIOSPlatform()) {
                    requestPersistentStorage().catch(() => {});
                }
                const ordered = sortedProviders();
                let lastErr = null;
                for (const provider of ordered) {
                    if (typeof provider.download !== 'function') continue;
                    if (typeof provider.canDownload === 'function' && !provider.canDownload()) continue;
                    try {
                        suppressNotifyDepth += 1;
                        let result;
                        try {
                            result = await provider.download(track, options);
                        } finally {
                            suppressNotifyDepth = Math.max(0, suppressNotifyDepth - 1);
                        }
                        if (result !== false) {
                            if (!options || !options._fromCollection) {
                                const id = normalizeId(track);
                                if (id && typeof markExplicitTrack === 'function') markExplicitTrack(id);
                            }
                            notifyChange();
                            return result;
                        }
                    } catch (err) {
                        lastErr = err;
                        if (err && (err.name === 'AbortError' || err.cancelled === true)) {
                            throw err;
                        }
                        if (provider.allowFallback !== true) {
                            throw err;
                        }
                    }
                }
                if (lastErr) throw lastErr;
                throw new Error('Offline downloads are not supported in this environment.');
            };

            const cancelTrack = (trackOrId) => {
                const id = normalizeId(trackOrId);
                if (!id) return false;
                let cancelledAny = false;
                for (const provider of sortedProviders()) {
                    if (typeof provider.cancel !== 'function') continue;
                    try {
                        if (provider.cancel(id)) cancelledAny = true;
                    } catch (_) {}
                }
                return cancelledAny;
            };

            const remove = async (trackOrId, options = {}) => {
                const id = normalizeId(trackOrId);
                if (!id) return false;
                if (!options || !options._fromCollection) {
                    if (typeof unmarkExplicitTrack === 'function') unmarkExplicitTrack(id);
                }
                suppressNotifyDepth += 1;
                let removedAny = false;
                try {
                    for (const provider of sortedProviders()) {
                        try {
                            const holds = typeof provider.isAvailable === 'function' ? provider.isAvailable(id) : true;
                            if (!holds) continue;
                            if (typeof provider.remove === 'function') {
                                await provider.remove(id, options);
                                removedAny = true;
                            }
                        } catch (_) {}
                    }
                    if (!providers.has('electron-native') && typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(id)) {
                        if (window.electronAPI && typeof window.electronAPI.deleteOfflineTrack === 'function') {
                            await window.electronAPI.deleteOfflineTrack(id);
                            if (!options.skipRefresh && typeof window.dtunesRefreshOfflineList === 'function') {
                                await window.dtunesRefreshOfflineList();
                            }
                            removedAny = true;
                        }
                    }
                } finally {
                    suppressNotifyDepth = Math.max(0, suppressNotifyDepth - 1);
                }
                notifyChange();
                return removedAny;
            };

            const getProgress = (trackOrId) => {
                const id = normalizeId(trackOrId);
                if (!id) return null;
                for (const provider of sortedProviders()) {
                    if (typeof provider.getProgress === 'function') {
                        const p = provider.getProgress(id);
                        if (p) return p;
                    }
                }
                return null;
            };

            const formatProgress = (progressState) => {
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.formatProgress === 'function') {
                    return offlineStore.formatProgress(progressState);
                }
                return '';
            };

            const supported = () => {
                if (!isPlatformSupported()) return false;
                for (const provider of sortedProviders()) {
                    try {
                        if (typeof provider.supported === 'function' && provider.supported()) return true;
                    } catch (_) {}
                }
                return false;
            };

            const onChange = (listener) => {
                if (typeof listener !== 'function') return () => {};
                listeners.add(listener);
                return () => listeners.delete(listener);
            };

            const onProgress = (listener) => {
                if (typeof listener !== 'function') return () => {};
                progressListeners.add(listener);
                return () => progressListeners.delete(listener);
            };

            // ============================================
            // COLLECTION OFFLINE REGISTRY & BATCH QUEUE
            // ============================================
            const COLLECTION_STORAGE_KEY = 'dtunes_offline_collections_v1';
            const collectionListeners = new Set();
            const activeJobs = new Map();
            const collectionSongsCache = new Map();
            let nextRunId = 1;

            const readRegistry = () => {
                const empty = { pins: {}, explicitTracks: {} };
                try {
                    if (typeof localStorage === 'undefined' || !localStorage) return empty;
                    const raw = localStorage.getItem(COLLECTION_STORAGE_KEY);
                    if (!raw) return empty;
                    const parsed = JSON.parse(raw);
                    return {
                        pins: (parsed && parsed.pins && typeof parsed.pins === 'object') ? parsed.pins : {},
                        explicitTracks: (parsed && parsed.explicitTracks && typeof parsed.explicitTracks === 'object') ? parsed.explicitTracks : {}
                    };
                } catch (_) {
                    return empty;
                }
            };

            let registry = readRegistry();

            const saveRegistry = () => {
                try {
                    if (typeof localStorage !== 'undefined' && localStorage) {
                        localStorage.setItem(COLLECTION_STORAGE_KEY, JSON.stringify(registry));
                    }
                } catch (_) {}
            };

            const notifyCollectionChange = (key = null) => {
                collectionListeners.forEach((fn) => {
                    try { fn(key, collectionOffline); } catch (_) {}
                });
            };

            const markExplicitTrack = (id) => {
                const norm = normalizeId(id);
                if (!norm) return;
                registry.explicitTracks[norm] = true;
                saveRegistry();
            };

            const unmarkExplicitTrack = (id) => {
                const norm = normalizeId(id);
                if (!norm) return;
                if (registry.explicitTracks[norm]) {
                    delete registry.explicitTracks[norm];
                    saveRegistry();
                }
            };

            const buildTrackRefCountMap = (excludeKey = null) => {
                const counts = new Map();
                Object.keys(registry.explicitTracks).forEach((id) => {
                    if (registry.explicitTracks[id]) {
                        counts.set(id, (counts.get(id) || 0) + 1);
                    }
                });
                Object.keys(registry.pins).forEach((k) => {
                    if (excludeKey && k === excludeKey) return;
                    const pin = registry.pins[k];
                    if (pin && Array.isArray(pin.trackIds)) {
                        const seenInPin = new Set();
                        for (let i = 0; i < pin.trackIds.length; i++) {
                            const id = pin.trackIds[i];
                            if (!id || seenInPin.has(id)) continue;
                            seenInPin.add(id);
                            counts.set(id, (counts.get(id) || 0) + 1);
                        }
                    }
                });
                return counts;
            };

            const isNativeTrackAvailable = (id) => {
                const nativeProvider = providers.get('electron-native');
                if (nativeProvider && typeof nativeProvider.isAvailable === 'function') {
                    try { return Boolean(nativeProvider.isAvailable(id)); } catch (_) {}
                }
                return Boolean(
                    typeof window !== 'undefined'
                    && typeof window.dtunesIsOfflineTrack === 'function'
                    && window.dtunesIsOfflineTrack(id)
                );
            };

            const getTrackRefCount = (trackOrId, excludeKey = null) => {
                const id = normalizeId(trackOrId);
                if (!id) return 0;
                let count = registry.explicitTracks[id] ? 1 : 0;
                Object.keys(registry.pins).forEach((k) => {
                    if (excludeKey && k === excludeKey) return;
                    const pin = registry.pins[k];
                    if (pin && Array.isArray(pin.trackIds) && pin.trackIds.includes(id)) {
                        count += 1;
                    }
                });
                return count;
            };

            const isTrackReferenced = (trackOrId, excludeKey = null) => getTrackRefCount(trackOrId, excludeKey) > 0;

            const dedupeSongs = (songs) => {
                const seen = new Set();
                const out = [];
                (Array.isArray(songs) ? songs : []).forEach((song) => {
                    const id = normalizeId(song);
                    if (!id || seen.has(id)) return;
                    seen.add(id);
                    out.push(song);
                });
                return out;
            };

            const getBatchConcurrency = () => {
                if (isIOSPlatform()) return 1;
                if (isDesktopPlatform()) return 2;
                return 1;
            };

            const isOnlineNow = () => {
                if (typeof window !== 'undefined' && typeof window.__dtunesIsOnline === 'function') {
                    try { return Boolean(window.__dtunesIsOnline()); } catch (_) {}
                }
                if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
                    return navigator.onLine;
                }
                return true;
            };

            const DEFAULT_BATCH_TRACK_TIMEOUT_MS = 90000;

            const withTrackTimeout = (promise, timeoutMs) => {
                if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
                let timer = null;
                return new Promise((resolve, reject) => {
                    timer = setTimeout(() => {
                        const err = new Error(`Track download timed out after ${timeoutMs}ms`);
                        err.code = 'DOWNLOAD_TIMEOUT';
                        reject(err);
                    }, timeoutMs);
                    Promise.resolve(promise).then(
                        (val) => {
                            clearTimeout(timer);
                            resolve(val);
                        },
                        (err) => {
                            clearTimeout(timer);
                            reject(err);
                        }
                    );
                });
            };

            const runBatchJob = async (key, { type = 'playlist', name = '', songs = [], trackTimeoutMs = DEFAULT_BATCH_TRACK_TIMEOUT_MS } = {}) => {
                const uniqueSongs = dedupeSongs(songs);
                collectionSongsCache.set(key, uniqueSongs);

                if (isIOSPlatform()) {
                    await requestPersistentStorage().catch(() => false);
                }

                const pending = [];
                let alreadyDone = 0;
                uniqueSongs.forEach((song) => {
                    if (isAvailable(song)) alreadyDone += 1;
                    else pending.push(song);
                });

                const runId = nextRunId++;
                const job = {
                    key,
                    type,
                    name,
                    runId,
                    total: uniqueSongs.length,
                    completed: alreadyDone,
                    failed: 0,
                    failedTracks: [],
                    status: pending.length > 0 ? 'downloading' : 'downloaded',
                    cancelled: false,
                    inFlightIds: new Set(),
                    donePromise: null
                };
                activeJobs.set(key, job);
                notifyCollectionChange(key);

                if (pending.length === 0) {
                    return {
                        key,
                        status: job.status,
                        total: job.total,
                        completed: job.completed,
                        failed: 0,
                        cancelled: false
                    };
                }

                const concurrency = Math.max(1, getBatchConcurrency());
                let cursor = 0;

                const worker = async () => {
                    while (cursor < pending.length) {
                        if (job.cancelled || activeJobs.get(key) !== job) return;
                        const song = pending[cursor++];
                        if (!song) continue;
                        const trackId = normalizeId(song);
                        if (isAvailable(song)) {
                            job.completed += 1;
                            notifyCollectionChange(key);
                            continue;
                        }
                        if (trackId) job.inFlightIds.add(trackId);
                        try {
                            await withTrackTimeout(download(song, { _fromCollection: true }), trackTimeoutMs);
                            if (!registry.pins[key]) {
                                if (trackId && getTrackRefCount(trackId) === 0) {
                                    try { await remove(trackId, { _fromCollection: true }); } catch (_) {}
                                }
                                continue;
                            }
                            if (activeJobs.get(key) === job) {
                                job.completed += 1;
                                notifyCollectionChange(key);
                            }
                        } catch (err) {
                            const wasAborted = job.cancelled || Boolean(err && (err.name === 'AbortError' || err.cancelled === true));
                            if (!wasAborted && activeJobs.get(key) === job) {
                                job.failed += 1;
                                job.failedTracks.push(song);
                                notifyCollectionChange(key);
                            }
                        } finally {
                            if (trackId) job.inFlightIds.delete(trackId);
                        }
                    }
                };

                const workers = [];
                const workerCount = Math.min(concurrency, pending.length);
                for (let i = 0; i < workerCount; i += 1) {
                    workers.push(worker());
                }
                job.donePromise = Promise.all(workers).catch(() => {});
                await job.donePromise;

                if (activeJobs.get(key) === job) {
                    if (job.cancelled) {
                        job.status = 'cancelled';
                    } else if (job.failed > 0) {
                        job.status = 'partial';
                    } else {
                        job.status = 'downloaded';
                    }
                    notifyCollectionChange(key);
                }

                return {
                    key,
                    status: job.status,
                    total: job.total,
                    completed: job.completed,
                    failed: job.failed,
                    cancelled: job.cancelled
                };
            };

            const pinAndDownload = async (key, { type = 'playlist', name = '', songs = [], trackTimeoutMs = DEFAULT_BATCH_TRACK_TIMEOUT_MS } = {}) => {
                const safeKey = String(key || '').trim();
                if (!safeKey) return { error: 'Invalid collection key' };
                if (!isPlatformSupported()) {
                    return { unsupported: true, key: safeKey };
                }
                const uniqueSongs = dedupeSongs(songs);
                const trackIds = uniqueSongs.map((s) => normalizeId(s)).filter(Boolean);

                // Preserve tracks already downloaded individually before this pin
                trackIds.forEach((id) => {
                    if (isAvailable(id) && getTrackRefCount(id, safeKey) === 0) {
                        registry.explicitTracks[id] = true;
                    }
                });

                registry.pins[safeKey] = {
                    key: safeKey,
                    type,
                    name: String(name || safeKey),
                    trackIds,
                    pinnedAt: Date.now()
                };
                saveRegistry();
                notifyCollectionChange(safeKey);

                return runBatchJob(safeKey, { type, name: String(name || safeKey), songs: uniqueSongs, trackTimeoutMs });
            };

            const cancel = (key) => {
                const safeKey = String(key || '').trim();
                const job = activeJobs.get(safeKey);
                if (!job || job.status !== 'downloading') return false;
                job.cancelled = true;
                job.status = 'cancelled';
                if (job.inFlightIds && job.inFlightIds.size > 0) {
                    Array.from(job.inFlightIds).forEach((trackId) => {
                        cancelTrack(trackId);
                    });
                }
                notifyCollectionChange(safeKey);
                return true;
            };

            const retryFailed = async (key, fallbackSongs = null) => {
                const safeKey = String(key || '').trim();
                if (!safeKey || !isPlatformSupported()) return { unsupported: true, key: safeKey };
                const pin = registry.pins[safeKey];
                const prevJob = activeJobs.get(safeKey);
                const fullSongs = Array.isArray(fallbackSongs) && fallbackSongs.length > 0
                    ? fallbackSongs
                    : (collectionSongsCache.get(safeKey) || (prevJob && prevJob.failedTracks) || []);
                if (!fullSongs.length) return { key: safeKey, status: 'idle', total: 0, completed: 0, failed: 0 };
                return runBatchJob(safeKey, {
                    type: pin?.type || prevJob?.type || 'playlist',
                    name: pin?.name || prevJob?.name || safeKey,
                    songs: fullSongs
                });
            };

            const unpin = async (key, { removeUnreferenced = true } = {}) => {
                const safeKey = String(key || '').trim();
                if (!safeKey) return { removedCount: 0, preservedCount: 0 };
                const existingJob = activeJobs.get(safeKey);
                const existing = registry.pins[safeKey];
                const trackIds = existing && Array.isArray(existing.trackIds) ? [...existing.trackIds] : [];
                delete registry.pins[safeKey];
                saveRegistry();

                cancel(safeKey);
                if (existingJob && existingJob.donePromise) {
                    await existingJob.donePromise.catch(() => {});
                }
                activeJobs.delete(safeKey);
                collectionSongsCache.delete(safeKey);

                let removedCount = 0;
                let preservedCount = 0;
                if (removeUnreferenced && trackIds.length > 0) {
                    const refCounts = buildTrackRefCountMap();
                    let removedNative = false;
                    suppressNotifyDepth += 1;
                    try {
                        for (const id of trackIds) {
                            if ((refCounts.get(id) || 0) === 0) {
                                const wasNative = isNativeTrackAvailable(id);
                                try {
                                    const removed = await remove(id, { _fromCollection: true, skipRefresh: true });
                                    if (removed) {
                                        removedCount += 1;
                                        if (wasNative) removedNative = true;
                                    }
                                } catch (_) {}
                            } else {
                                preservedCount += 1;
                            }
                        }
                        if (removedNative && typeof window !== 'undefined' && typeof window.dtunesRefreshOfflineList === 'function') {
                            try { await window.dtunesRefreshOfflineList(); } catch (_) {}
                        }
                    } finally {
                        suppressNotifyDepth = Math.max(0, suppressNotifyDepth - 1);
                    }
                    if (removedCount > 0) {
                        notifyChange();
                    }
                }
                notifyCollectionChange(safeKey);
                return { removedCount, preservedCount };
            };

            const syncPinnedPlaylist = async (playlistName, songs = []) => {
                const safeName = String(playlistName || '').trim();
                if (!safeName) return { synced: false, pinned: false };
                const key = `playlist:${safeName}`;
                const pin = registry.pins[key];
                if (!pin) return { synced: false, pinned: false };

                const uniqueSongs = dedupeSongs(songs);
                const downloadableSongs = uniqueSongs.filter((s) => s && typeof s === 'object' && !s._unresolved);
                const newIds = uniqueSongs.map((s) => normalizeId(s)).filter(Boolean);
                const oldIds = Array.isArray(pin.trackIds) ? [...pin.trackIds] : [];
                const newIdSet = new Set(newIds);

                pin.trackIds = newIds;
                collectionSongsCache.set(key, downloadableSongs);
                saveRegistry();

                // Clean up orphaned tracks removed from this pinned playlist
                let removedOrphans = 0;
                const orphanCandidates = oldIds.filter((oldId) => !newIdSet.has(oldId));
                if (orphanCandidates.length > 0) {
                    const refCounts = buildTrackRefCountMap();
                    let removedNative = false;
                    suppressNotifyDepth += 1;
                    try {
                        for (const oldId of orphanCandidates) {
                            if ((refCounts.get(oldId) || 0) === 0) {
                                const wasNative = isNativeTrackAvailable(oldId);
                                try {
                                    const removed = await remove(oldId, { _fromCollection: true, skipRefresh: true });
                                    if (removed) {
                                        removedOrphans += 1;
                                        if (wasNative) removedNative = true;
                                    }
                                } catch (_) {}
                            }
                        }
                        if (removedNative && typeof window !== 'undefined' && typeof window.dtunesRefreshOfflineList === 'function') {
                            try { await window.dtunesRefreshOfflineList(); } catch (_) {}
                        }
                    } finally {
                        suppressNotifyDepth = Math.max(0, suppressNotifyDepth - 1);
                    }
                    if (removedOrphans > 0) {
                        notifyChange();
                    }
                }

                // Auto-download newly added missing tracks while online
                let queuedNew = 0;
                if (isPlatformSupported() && isOnlineNow()) {
                    const missing = downloadableSongs.filter((s) => !isAvailable(s));
                    queuedNew = missing.length;
                    if (missing.length > 0) {
                        await runBatchJob(key, { type: 'playlist', name: safeName, songs: downloadableSongs });
                    }
                }

                notifyCollectionChange(key);
                return { synced: true, pinned: true, removedOrphans, queuedNew };
            };

            const syncPinnedAlbum = async (albumId, songs = []) => {
                const safeId = String(albumId || '').trim();
                if (!safeId) return { synced: false, pinned: false };
                const key = `album:${safeId}`;
                const pin = registry.pins[key];
                if (!pin) return { synced: false, pinned: false };

                const uniqueSongs = dedupeSongs(songs);
                const downloadableSongs = uniqueSongs.filter((s) => s && typeof s === 'object' && !s._unresolved);
                if (downloadableSongs.length === 0) {
                    return { synced: false, pinned: true, queuedNew: 0 };
                }

                const existingJob = activeJobs.get(key);
                if (existingJob && existingJob.status === 'downloading') {
                    return { synced: false, pinned: true, skippedActive: true, queuedNew: 0 };
                }

                const mergedIds = Array.from(new Set([
                    ...(Array.isArray(pin.trackIds) ? pin.trackIds : []),
                    ...uniqueSongs.map((s) => normalizeId(s)).filter(Boolean)
                ]));
                pin.trackIds = mergedIds;
                collectionSongsCache.set(key, downloadableSongs);
                saveRegistry();

                let queuedNew = 0;
                if (isPlatformSupported() && isOnlineNow()) {
                    const missing = downloadableSongs.filter((s) => !isAvailable(s));
                    queuedNew = missing.length;
                    if (missing.length > 0) {
                        await runBatchJob(key, { type: 'album', name: pin.name || safeId, songs: downloadableSongs });
                    }
                }

                notifyCollectionChange(key);
                return { synced: true, pinned: true, queuedNew };
            };

            const renamePinnedPlaylist = (oldName, newName) => {
                const oldKey = `playlist:${String(oldName || '').trim()}`;
                const newKey = `playlist:${String(newName || '').trim()}`;
                if (!oldName || !newName || oldKey === newKey) return false;
                const pin = registry.pins[oldKey];
                if (!pin) return false;

                registry.pins[newKey] = {
                    ...pin,
                    key: newKey,
                    name: String(newName).trim()
                };
                delete registry.pins[oldKey];
                saveRegistry();

                if (activeJobs.has(oldKey)) {
                    const job = activeJobs.get(oldKey);
                    job.key = newKey;
                    job.name = String(newName).trim();
                    activeJobs.set(newKey, job);
                    activeJobs.delete(oldKey);
                }
                if (collectionSongsCache.has(oldKey)) {
                    collectionSongsCache.set(newKey, collectionSongsCache.get(oldKey));
                    collectionSongsCache.delete(oldKey);
                }
                notifyCollectionChange(oldKey);
                notifyCollectionChange(newKey);
                return true;
            };

            const handlePlaylistDeleted = async (playlistName) => {
                const safeName = String(playlistName || '').trim();
                if (!safeName) return { removedCount: 0, preservedCount: 0 };
                const key = `playlist:${safeName}`;
                if (!registry.pins[key]) return { removedCount: 0, preservedCount: 0 };
                return unpin(key, { removeUnreferenced: true });
            };

            const isPinned = (key) => Boolean(registry.pins[String(key || '').trim()]);

            const getPinnedKeys = () => Object.keys(registry.pins);

            const getPin = (key) => {
                const safeKey = String(key || '').trim();
                const pin = safeKey ? registry.pins[safeKey] : null;
                if (!pin) return null;
                return {
                    key: pin.key || safeKey,
                    type: pin.type || (safeKey.includes(':') ? safeKey.split(':')[0] : 'playlist'),
                    name: pin.name || safeKey,
                    trackIds: Array.isArray(pin.trackIds) ? [...pin.trackIds] : [],
                    pinnedAt: pin.pinnedAt || 0
                };
            };

            const getPinsByType = (type) => {
                const safeType = String(type || '').trim().toLowerCase();
                if (!safeType) return [];
                const prefix = `${safeType}:`;
                return Object.keys(registry.pins)
                    .filter((k) => {
                        const pin = registry.pins[k];
                        return (pin && String(pin.type || '').toLowerCase() === safeType) || k.startsWith(prefix);
                    })
                    .map((k) => getPin(k))
                    .filter(Boolean);
            };

            const pruneMixPins = async (activeMixKeys = [], { prefix = 'mix:' } = {}) => {
                const safePrefix = String(prefix || 'mix:');
                const activeSet = new Set(
                    (Array.isArray(activeMixKeys) ? activeMixKeys : [])
                        .map((k) => String(k || '').trim())
                        .filter(Boolean)
                );
                const staleKeys = getPinnedKeys().filter((k) => k.startsWith(safePrefix) && !activeSet.has(k));
                let prunedPins = 0;
                let removedTracks = 0;
                let preservedTracks = 0;
                for (const key of staleKeys) {
                    const res = await unpin(key, { removeUnreferenced: true });
                    prunedPins += 1;
                    removedTracks += Number(res?.removedCount) || 0;
                    preservedTracks += Number(res?.preservedCount) || 0;
                }
                return { prunedPins, removedTracks, preservedTracks, prunedKeys: staleKeys };
            };

            let syncAllPinnedPromise = null;
            const syncAllPinned = (resolveSongs) => {
                if (!isPlatformSupported()) {
                    return Promise.resolve({ syncedCount: 0, skippedActive: 0, unsupported: true });
                }
                if (!isOnlineNow()) {
                    return Promise.resolve({ syncedCount: 0, skippedActive: 0, offline: true });
                }
                if (syncAllPinnedPromise) {
                    return syncAllPinnedPromise;
                }

                syncAllPinnedPromise = (async () => {
                    const collectionKeys = getPinnedKeys().filter((k) => k.startsWith('playlist:') || k.startsWith('album:'));
                    let syncedCount = 0;
                    let skippedActive = 0;

                    for (const key of collectionKeys) {
                        const existingJob = activeJobs.get(key);
                        if (existingJob && existingJob.status === 'downloading') {
                            skippedActive += 1;
                            continue;
                        }
                        const isAlbum = key.startsWith('album:');
                        const identifier = isAlbum ? key.slice('album:'.length) : key.slice('playlist:'.length);
                        let songs = null;
                        if (typeof resolveSongs === 'function') {
                            try {
                                songs = await resolveSongs(identifier, key);
                            } catch (_) {
                                songs = null;
                            }
                        }
                        if (!Array.isArray(songs)) continue;
                        try {
                            const res = isAlbum
                                ? await syncPinnedAlbum(identifier, songs)
                                : await syncPinnedPlaylist(identifier, songs);
                            if (res && res.synced) syncedCount += 1;
                        } catch (_) {}
                    }

                    return { syncedCount, skippedActive };
                })().finally(() => {
                    syncAllPinnedPromise = null;
                });

                return syncAllPinnedPromise;
            };

            const getState = (key, songs = null) => {
                const safeKey = String(key || '').trim();
                const pin = registry.pins[safeKey] || null;
                const job = activeJobs.get(safeKey) || null;
                const pinned = Boolean(pin);

                if (job && job.status === 'downloading') {
                    return {
                        key: safeKey,
                        pinned,
                        status: 'downloading',
                        total: job.total,
                        completed: job.completed,
                        failed: job.failed,
                        failedTracks: [...job.failedTracks],
                        canRetry: false
                    };
                }

                const trackIds = Array.isArray(songs)
                    ? dedupeSongs(songs).map((s) => normalizeId(s)).filter(Boolean)
                    : (pin && Array.isArray(pin.trackIds) ? pin.trackIds : []);
                const total = trackIds.length;
                let completed = 0;
                trackIds.forEach((id) => {
                    if (isAvailable(id)) completed += 1;
                });

                const failed = job ? job.failed : 0;
                const failedTracks = job ? [...job.failedTracks] : [];

                let status = 'idle';
                if (job && job.status === 'cancelled' && pinned) {
                    status = completed >= total && total > 0 ? 'downloaded' : 'cancelled';
                } else if (pinned) {
                    if (total === 0 || completed >= total) status = 'downloaded';
                    else status = 'partial';
                }

                return {
                    key: safeKey,
                    pinned,
                    status,
                    total,
                    completed,
                    failed,
                    failedTracks,
                    canRetry: pinned && (failed > 0 || (status !== 'downloaded' && completed < total))
                };
            };

            const onCollectionChange = (listener) => {
                if (typeof listener !== 'function') return () => {};
                collectionListeners.add(listener);
                return () => collectionListeners.delete(listener);
            };

            const collectionOffline = {
                pinAndDownload,
                unpin,
                cancel,
                retryFailed,
                syncPinnedPlaylist,
                syncPinnedAlbum,
                syncAllPinned,
                renamePinnedPlaylist,
                handlePlaylistDeleted,
                isPinned,
                getPinnedKeys,
                getPin,
                getPinsByType,
                pruneMixPins,
                getState,
                getTrackRefCount,
                isTrackReferenced,
                markExplicitTrack,
                unmarkExplicitTrack,
                onChange: onCollectionChange
            };

            // ============================================
            // SHARED OFFLINE ENTITY RESOLVER
            // ============================================
            const normalizeTextKey = (value) => String(value || '')
                .trim()
                .toLowerCase()
                .replace(/\s+/g, ' ');

            const extractArtistNames = (rawArtist) => String(rawArtist || '')
                .split(/,|&|\bfeat\.?\b|\bft\.?\b/i)
                .map((part) => normalizeTextKey(part))
                .filter(Boolean);

            const extractTrackArtistIds = (track) => {
                const ids = [];
                const push = (v) => {
                    const clean = String(v || '').trim();
                    if (clean && !ids.includes(clean)) ids.push(clean);
                };
                if (Array.isArray(track?.artistIds)) track.artistIds.forEach(push);
                if (Array.isArray(track?.artists?.primary)) track.artists.primary.forEach((a) => push(a?.id || a?.artist_id));
                const rawPrimary = track?.primaryArtistsId || track?.primary_artists_id || '';
                if (typeof rawPrimary === 'string' && rawPrimary.trim()) {
                    rawPrimary.split(',').forEach(push);
                }
                push(track?.artistId || track?.artist_id);
                return ids;
            };

            const toResolvedOfflineTrack = (track) => {
                if (!track) return null;
                const id = normalizeId(track);
                if (!id) return null;
                const syncUrl = resolvePlayUrlSync(id);
                const albumObj = track.album && typeof track.album === 'object' ? track.album : null;
                const album = albumObj ? String(albumObj.name || albumObj.title || '') : String(track.album || '');
                const albumId = String(albumObj?.id || track.albumId || track.album_id || '').trim();
                const artistIds = extractTrackArtistIds(track);
                return {
                    ...track,
                    id,
                    name: track.name || track.title || 'Unknown Track',
                    title: track.title || track.name || 'Unknown Track',
                    artist: track.artist || 'Unknown Artist',
                    album,
                    albumId,
                    artistId: artistIds[0] || '',
                    artistIds,
                    year: track.year ? String(track.year) : '',
                    img: track.img || track.image || '',
                    duration: Number(track.duration) || 0,
                    url: syncUrl || track.url || '',
                    isOffline: true
                };
            };

            const resolveSong = async (songId, options = {}) => {
                const cleanId = normalizeId(songId);
                if (!cleanId) return null;
                const tracks = await listTracks();
                const match = tracks.find((t) => normalizeId(t) === cleanId);
                if (match) return toResolvedOfflineTrack(match);

                const store = options.songStore || (typeof window !== 'undefined' ? window.songStore : null);
                if (store && isAvailable(cleanId)) {
                    let stored = null;
                    if (typeof store.get === 'function') {
                        stored = store.get(cleanId) || store.get(`song:${cleanId}`) || null;
                    }
                    if (!stored && store.songs && typeof store.songs.values === 'function') {
                        for (const candidate of store.songs.values()) {
                            if (normalizeId(candidate) === cleanId) {
                                stored = candidate;
                                break;
                            }
                        }
                    }
                    if (stored) return toResolvedOfflineTrack(stored);
                }
                return null;
            };

            const resolveAlbum = async (albumId, options = {}) => {
                const cleanId = String(albumId || '').trim();
                const fallbackName = String(options.fallbackName || '').trim();
                if (!cleanId && !fallbackName) return null;

                const savedAlbums = Array.isArray(options.savedAlbums)
                    ? options.savedAlbums
                    : (typeof window !== 'undefined' && Array.isArray(window.state?.savedAlbums) ? window.state.savedAlbums : []);
                const savedAlbum = savedAlbums.find((a) => {
                    const aid = String(a?.id || a?.album_id || a?.albumId || '').trim();
                    return cleanId && aid === cleanId;
                }) || null;

                const pin = cleanId ? getPin(`album:${cleanId}`) : null;
                const allTracks = await listTracks();
                const byId = new Map();
                allTracks.forEach((t) => {
                    const tid = normalizeId(t);
                    if (tid) byId.set(tid, toResolvedOfflineTrack(t));
                });

                const songs = [];
                const addedIds = new Set();
                const pushTrack = (t) => {
                    if (!t || !t.id || addedIds.has(t.id)) return;
                    addedIds.add(t.id);
                    songs.push(t);
                };

                // 1. Preserve pinned album track ordering first
                if (pin && Array.isArray(pin.trackIds)) {
                    pin.trackIds.forEach((tid) => {
                        const track = byId.get(String(tid));
                        if (track) pushTrack(track);
                    });
                }

                // 2. Match any downloaded tracks by relational albumId
                if (cleanId) {
                    byId.forEach((track) => {
                        if (track.albumId && track.albumId === cleanId) {
                            pushTrack(track);
                        }
                    });
                }

                // 3. Legacy fallback: match by normalized album name when albumId is empty
                const targetNames = [
                    savedAlbum?.title,
                    savedAlbum?.name,
                    pin?.name,
                    fallbackName
                ].map(normalizeTextKey).filter(Boolean);
                if (targetNames.length > 0) {
                    const targetSet = new Set(targetNames);
                    byId.forEach((track) => {
                        if (track.albumId && cleanId && track.albumId !== cleanId) return;
                        const trackAlbumKey = normalizeTextKey(track.album);
                        if (trackAlbumKey && targetSet.has(trackAlbumKey)) {
                            pushTrack(track);
                        }
                    });
                }

                if (songs.length === 0 && !pin && !savedAlbum) return null;

                const firstTrack = songs[0] || null;
                const title = String(
                    savedAlbum?.title || savedAlbum?.name || pin?.name || firstTrack?.album || fallbackName || 'Album'
                ).trim();
                const artist = String(
                    savedAlbum?.artist || firstTrack?.artist || 'Artist'
                ).trim();
                const artistId = String(savedAlbum?.artistId || firstTrack?.artistId || '').trim();
                const img = String(savedAlbum?.img || savedAlbum?.artwork_url || firstTrack?.img || '').trim();
                const year = String(savedAlbum?.year || firstTrack?.year || '').trim();

                return {
                    id: cleanId || firstTrack?.albumId || '',
                    title,
                    name: title,
                    artist,
                    artistId,
                    img,
                    year,
                    songs,
                    isPinned: Boolean(pin),
                    isOfflineResolved: true
                };
            };

            const resolveArtist = async (artistId, fallbackName = '', options = {}) => {
                const cleanId = String(artistId || '').trim();
                const cleanFallback = String(fallbackName || '').trim();
                const likedArtists = Array.isArray(options.likedArtists)
                    ? options.likedArtists
                    : (typeof window !== 'undefined' && Array.isArray(window.state?.likedArtists) ? window.state.likedArtists : []);
                const savedAlbums = Array.isArray(options.savedAlbums)
                    ? options.savedAlbums
                    : (typeof window !== 'undefined' && Array.isArray(window.state?.savedAlbums) ? window.state.savedAlbums : []);

                const followedMatch = likedArtists.find((a) => {
                    if (!a) return false;
                    const aid = String(a.id || a.artist_id || '').trim();
                    const aname = normalizeTextKey(a.name);
                    if (cleanId && aid === cleanId) return true;
                    if (cleanFallback && aname && aname === normalizeTextKey(cleanFallback)) return true;
                    return false;
                }) || null;

                const resolvedName = String(
                    cleanFallback || followedMatch?.name || ''
                ).trim();
                const targetNameKey = normalizeTextKey(resolvedName);
                const canonicalId = cleanId || String(followedMatch?.id || followedMatch?.artist_id || '').trim();

                const allTracks = (await listTracks()).map(toResolvedOfflineTrack).filter(Boolean);
                const matchedSongs = allTracks.filter((track) => {
                    if (canonicalId && (track.artistId === canonicalId || track.artistIds.includes(canonicalId))) {
                        return true;
                    }
                    if (targetNameKey) {
                        const names = extractArtistNames(track.artist);
                        if (names.includes(targetNameKey) || normalizeTextKey(track.artist) === targetNameKey) {
                            return true;
                        }
                    }
                    return false;
                });

                const displayName = resolvedName
                    || (matchedSongs[0]?.artist ? String(matchedSongs[0].artist).split(',')[0].trim() : '')
                    || 'Artist';
                const displayNameKey = normalizeTextKey(displayName);

                // Collect matching saved or pinned albums for this artist
                const albumsByKey = new Map();
                const addAlbum = (alb) => {
                    if (!alb) return;
                    const aid = String(alb.id || alb.album_id || alb.albumId || '').trim();
                    const title = String(alb.title || alb.name || '').trim();
                    if (!aid && !title) return;
                    const mapKey = aid || `name:${normalizeTextKey(title)}`;
                    if (!albumsByKey.has(mapKey)) {
                        albumsByKey.set(mapKey, {
                            id: aid,
                            title: title || 'Album',
                            name: title || 'Album',
                            artist: alb.artist || displayName,
                            img: alb.img || alb.artwork_url || '',
                            year: alb.year ? String(alb.year) : '',
                            type: 'album'
                        });
                    }
                };

                savedAlbums.forEach((alb) => {
                    const albArtistId = String(alb?.artistId || alb?.artist_id || '').trim();
                    const albArtistNames = extractArtistNames(alb?.artist);
                    const matchesId = Boolean(canonicalId && albArtistId && albArtistId === canonicalId);
                    const matchesName = Boolean(displayNameKey && (albArtistNames.includes(displayNameKey) || normalizeTextKey(alb?.artist) === displayNameKey));
                    if (matchesId || matchesName) {
                        addAlbum(alb);
                    }
                });

                const albumPins = getPinsByType('album');
                const matchedSongIdSet = new Set(matchedSongs.map((s) => s.id));
                albumPins.forEach((pin) => {
                    const hasMatchedTrack = pin.trackIds.some((tid) => matchedSongIdSet.has(String(tid)));
                    if (hasMatchedTrack) {
                        const albId = pin.key.startsWith('album:') ? pin.key.slice('album:'.length) : pin.key;
                        const firstMatched = matchedSongs.find((s) => pin.trackIds.includes(s.id));
                        addAlbum({
                            id: albId,
                            title: pin.name || firstMatched?.album || 'Album',
                            artist: firstMatched?.artist || displayName,
                            img: firstMatched?.img || '',
                            year: firstMatched?.year || ''
                        });
                    }
                });

                // Also include albums derived directly from matched downloaded tracks that have an albumId
                matchedSongs.forEach((song) => {
                    if (song.albumId) {
                        addAlbum({
                            id: song.albumId,
                            title: song.album || 'Album',
                            artist: song.artist || displayName,
                            img: song.img || '',
                            year: song.year || ''
                        });
                    }
                });

                const img = String(
                    followedMatch?.img || followedMatch?.artwork_url || matchedSongs[0]?.img || ''
                ).trim();

                return {
                    id: canonicalId || displayName,
                    name: displayName,
                    img,
                    songs: matchedSongs,
                    albums: Array.from(albumsByKey.values()),
                    isOfflineResolved: true
                };
            };

            return {
                normalizeId,
                registerProvider,
                unregisterProvider,
                isAvailable,
                resolvePlayUrl,
                resolvePlayUrlSync,
                listTracks,
                getUsage,
                download,
                cancel: cancelTrack,
                remove,
                getProgress,
                formatProgress,
                formatBytes,
                supported,
                isDesktopPlatform,
                isIOSPlatform,
                isStandaloneIOS,
                requestPersistentStorage,
                isPlatformSupported,
                onChange,
                onProgress,
                notifyChange,
                notifyProgress,
                resolveAlbum,
                resolveArtist,
                resolveSong,
                collectionOffline
            };
        })();

        if (typeof window !== 'undefined') {
            window.offlineMedia = offlineMedia;
            window.collectionOffline = offlineMedia.collectionOffline;
        }

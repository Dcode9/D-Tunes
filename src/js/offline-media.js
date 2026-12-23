        // ============================================
        // UNIFIED OFFLINE MEDIA FACADE
        // ============================================
        // Routes all offline availability checks, URL resolution, listing, usage,
        // downloads, removals, and change notifications across Electron native
        // (.dtune) and Web/iOS IndexedDB (offlineStore) providers.
        const offlineMedia = (() => {
            const providers = new Map();
            const listeners = new Set();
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
                    remove: (id) => offlineStore.remove(id, { skipNative: true, silent: true }),
                    getProgress: (id) => (typeof offlineStore.getProgress === 'function' ? offlineStore.getProgress(id) : null),
                    formatProgress: (st) => (typeof offlineStore.formatProgress === 'function' ? offlineStore.formatProgress(st) : ''),
                    supported: () => Boolean(typeof offlineStore.supported === 'function' && offlineStore.supported())
                });

                if (typeof offlineStore.onChange === 'function') {
                    offlineStore.onChange(() => notifyChange());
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

            const download = async (track) => {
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
                        const result = await provider.download(track);
                        if (result !== false) {
                            notifyChange();
                            return result;
                        }
                    } catch (err) {
                        lastErr = err;
                        if (provider.allowFallback !== true) {
                            throw err;
                        }
                    }
                }
                if (lastErr) throw lastErr;
                throw new Error('Offline downloads are not supported in this environment.');
            };

            const remove = async (trackOrId) => {
                const id = normalizeId(trackOrId);
                if (!id) return false;
                suppressNotifyDepth += 1;
                let removedAny = false;
                try {
                    for (const provider of sortedProviders()) {
                        try {
                            const holds = typeof provider.isAvailable === 'function' ? provider.isAvailable(id) : true;
                            if (!holds) continue;
                            if (typeof provider.remove === 'function') {
                                await provider.remove(id);
                                removedAny = true;
                            }
                        } catch (_) {}
                    }
                    if (!providers.has('electron-native') && typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(id)) {
                        if (window.electronAPI && typeof window.electronAPI.deleteOfflineTrack === 'function') {
                            await window.electronAPI.deleteOfflineTrack(id);
                            if (typeof window.dtunesRefreshOfflineList === 'function') {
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
                notifyChange
            };
        })();

        if (typeof window !== 'undefined') {
            window.offlineMedia = offlineMedia;
        }

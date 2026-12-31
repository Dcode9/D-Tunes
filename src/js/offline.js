        // ============================================
        // OFFLINE DOWNLOADS (IndexedDB + WebCrypto)
        // ============================================
        // Saved tracks are encrypted with AES-GCM before they touch disk. The key is
        // generated as a NON-EXTRACTABLE CryptoKey, so the raw bytes sitting in
        // IndexedDB are useless outside of this origin — only D'Tunes can play them.
        const offlineStore = (() => {
            const DB_NAME = 'dtunes-offline';
            const DB_VERSION = 1;
            const TRACK_STORE = 'tracks';
            const META_STORE = 'meta';
            const MASTER_KEY_ID = 'master-key';
            const META_PREFIX = 'meta:';
            const AUDIO_MIME = 'audio/mp4';
            const IV_BYTES = 12;
            const MAX_TRACK_BYTES = 200 * 1024 * 1024;
            const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

            const memoryTracks = new Map();
            const memoryMeta = new Map();
            const blobUrls = new Map();
            const inFlight = new Map();
            const progress = new Map();
            const listeners = new Set();
            const downloadedIds = new Set();
            const downloadedSizes = new Map();

            let dbPromise = null;
            let keyPromise = null;
            let memoryOnly = false;

            const hasIndexedDB = () => typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function';

            const getCrypto = () => {
                if (typeof crypto !== 'undefined' && crypto && crypto.subtle) return crypto;
                if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) return window.crypto;
                return null;
            };

            const abortError = () => (typeof DOMException === 'function'
                ? new DOMException('Download cancelled', 'AbortError')
                : Object.assign(new Error('Download cancelled'), { name: 'AbortError' }));

            const songId = (song) => {
                if (!song) return null;
                const raw = song.saavn_id || song.id || song.songid || null;
                return raw === null || raw === undefined || raw === '' ? null : String(raw);
            };

            const metaKey = (id) => `${META_PREFIX}${id}`;

            const requestToPromise = (request) => new Promise((resolve, reject) => {
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
            });

            const txDone = (tx) => new Promise((resolve, reject) => {
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
                tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
            });

            const openDb = () => {
                if (!hasIndexedDB()) {
                    memoryOnly = true;
                    return Promise.resolve(null);
                }
                if (dbPromise) return dbPromise;
                dbPromise = new Promise((resolve) => {
                    let request;
                    try {
                        request = indexedDB.open(DB_NAME, DB_VERSION);
                    } catch (err) {
                        memoryOnly = true;
                        resolve(null);
                        return;
                    }
                    request.onupgradeneeded = () => {
                        const db = request.result;
                        if (!db.objectStoreNames.contains(TRACK_STORE)) db.createObjectStore(TRACK_STORE, { keyPath: 'id' });
                        if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
                    };
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => { memoryOnly = true; resolve(null); };
                    request.onblocked = () => { memoryOnly = true; resolve(null); };
                });
                return dbPromise;
            };

            const readTrack = async (id) => {
                const db = await openDb();
                if (!db) return memoryTracks.get(id) || null;
                const tx = db.transaction(TRACK_STORE, 'readonly');
                return requestToPromise(tx.objectStore(TRACK_STORE).get(id));
            };

            const writeTrack = async (record) => {
                const db = await openDb();
                if (!db) { memoryTracks.set(record.id, record); return; }
                const tx = db.transaction(TRACK_STORE, 'readwrite');
                tx.objectStore(TRACK_STORE).put(record);
                await txDone(tx);
            };

            const deleteTrackRecord = async (id) => {
                const db = await openDb();
                if (!db) { memoryTracks.delete(id); return; }
                const tx = db.transaction(TRACK_STORE, 'readwrite');
                tx.objectStore(TRACK_STORE).delete(id);
                await txDone(tx);
            };

            const readMeta = async (key) => {
                const db = await openDb();
                if (!db) return memoryMeta.has(key) ? memoryMeta.get(key) : undefined;
                const tx = db.transaction(META_STORE, 'readonly');
                return requestToPromise(tx.objectStore(META_STORE).get(key));
            };

            const writeMeta = async (key, value) => {
                const db = await openDb();
                if (!db) { memoryMeta.set(key, value); return; }
                const tx = db.transaction(META_STORE, 'readwrite');
                tx.objectStore(META_STORE).put(value, key);
                await txDone(tx);
            };

            const deleteMeta = async (key) => {
                const db = await openDb();
                if (!db) { memoryMeta.delete(key); return; }
                const tx = db.transaction(META_STORE, 'readwrite');
                tx.objectStore(META_STORE).delete(key);
                await txDone(tx);
            };

            const readAllMeta = async () => {
                const db = await openDb();
                if (!db) {
                    return Array.from(memoryMeta.entries())
                        .filter(([key]) => String(key).startsWith(META_PREFIX))
                        .map(([, value]) => value);
                }
                const tx = db.transaction(META_STORE, 'readonly');
                const store = tx.objectStore(META_STORE);
                // Both requests must be issued before awaiting: an IndexedDB transaction
                // auto-commits as soon as control returns to the event loop with no
                // pending requests, which would make the second request invalid.
                const valuesRequest = requestToPromise(store.getAll());
                const keysRequest = requestToPromise(store.getAllKeys());
                const values = await valuesRequest;
                const keys = await keysRequest;
                return keys
                    .map((key, index) => (String(key).startsWith(META_PREFIX) ? values[index] : null))
                    .filter(Boolean);
            };

            const clearRecords = async () => {
                const db = await openDb();
                if (!db) { memoryTracks.clear(); memoryMeta.clear(); return; }
                const tx = db.transaction([TRACK_STORE, META_STORE], 'readwrite');
                tx.objectStore(TRACK_STORE).clear();
                tx.objectStore(META_STORE).clear();
                await txDone(tx);
            };

            const getKey = () => {
                if (keyPromise) return keyPromise;
                keyPromise = (async () => {
                    const cryptoObj = getCrypto();
                    if (!cryptoObj) throw new Error('Offline downloads need WebCrypto, which this browser does not provide.');
                    const existing = await readMeta(MASTER_KEY_ID);
                    if (existing && existing.type === 'secret' && existing.algorithm) return existing;
                    const generated = await cryptoObj.subtle.generateKey(
                        { name: 'AES-GCM', length: 256 },
                        false,
                        ['encrypt', 'decrypt']
                    );
                    await writeMeta(MASTER_KEY_ID, generated);
                    return generated;
                })().catch((err) => {
                    keyPromise = null;
                    throw err;
                });
                return keyPromise;
            };

            const encryptBytes = async (buffer) => {
                const cryptoObj = getCrypto();
                const key = await getKey();
                const iv = cryptoObj.getRandomValues(new Uint8Array(IV_BYTES));
                const bytes = await cryptoObj.subtle.encrypt({ name: 'AES-GCM', iv }, key, buffer);
                return { iv, bytes };
            };

            const decryptBytes = async (iv, bytes) => {
                const cryptoObj = getCrypto();
                const key = await getKey();
                return cryptoObj.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes);
            };

            const formatBytes = (value) => {
                const bytes = Number(value) || 0;
                if (bytes < 1024) return `${bytes} B`;
                const units = ['KB', 'MB', 'GB'];
                let size = bytes / 1024;
                let unit = 0;
                while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
                return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
            };

            const setProgress = (id, patch) => {
                const current = progress.get(id) || { received: 0, total: 0, status: 'idle' };
                progress.set(id, { ...current, ...patch });
            };

            const notify = () => {
                listeners.forEach((listener) => {
                    try { listener(offlineStore); } catch (_) {}
                });
            };

            const metaFromSong = (song, size, savedAt) => ({
                id: songId(song),
                name: song.name || song.title || 'Unknown',
                artist: song.artist || 'Unknown Artist',
                img: song.img || song.image || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : ''),
                duration: Number(song.duration) || 0,
                quality: song.quality || (typeof state !== 'undefined' && state ? state.quality : 'high') || 'high',
                size: Number(size) || 0,
                mime: AUDIO_MIME,
                savedAt,
                source: 'offline'
            });

            const blobUrlFor = (id, bytes, mime) => {
                if (blobUrls.has(id)) return blobUrls.get(id);
                if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
                const url = URL.createObjectURL(new Blob([bytes], { type: mime || AUDIO_MIME }));
                blobUrls.set(id, url);
                return url;
            };

            const releaseUrl = (id) => {
                const url = blobUrls.get(id);
                if (!url) return;
                if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                    try { URL.revokeObjectURL(url); } catch (_) {}
                }
                blobUrls.delete(id);
            };

            const readBody = async (response, id, controller) => {
                const declared = Number(response && response.headers && typeof response.headers.get === 'function'
                    ? response.headers.get('content-length')
                    : 0) || 0;
                const stream = response && response.body && typeof response.body.getReader === 'function' ? response.body : null;
                if (!stream) {
                    const buffer = await response.arrayBuffer();
                    if (Number(buffer.byteLength) > MAX_TRACK_BYTES) throw new Error('This track is too large to store offline.');
                    setProgress(id, { received: buffer.byteLength, total: buffer.byteLength || declared, status: 'encrypting' });
                    notify();
                    return buffer;
                }
                const reader = stream.getReader();
                const chunks = [];
                let received = 0;
                let lastNotifyAt = 0;
                const NOTIFY_THROTTLE_MS = 120;
                const abortCheck = () => {
                    if (controller.signal.aborted) {
                        try { reader.cancel().catch(() => {}); } catch (_) {}
                        throw abortError();
                    }
                };
                while (true) {
                    abortCheck();
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value) continue;
                    chunks.push(value);
                    received += value.byteLength;
                    if (received > MAX_TRACK_BYTES) {
                        try { await reader.cancel(); } catch (_) {}
                        throw new Error('This track is too large to store offline.');
                    }
                    setProgress(id, { received, total: declared, status: 'downloading' });
                    const now = Date.now();
                    if (now - lastNotifyAt >= NOTIFY_THROTTLE_MS || (declared > 0 && received >= declared)) {
                        lastNotifyAt = now;
                        notify();
                    }
                }
                abortCheck();
                const merged = new Uint8Array(received);
                let offset = 0;
                for (const chunk of chunks) {
                    merged.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                setProgress(id, { received, total: declared || received, status: 'encrypting' });
                notify();
                return merged.buffer;
            };

            const getMeta = async (id) => (await readMeta(metaKey(id))) || null;

            const download = (song) => {
                const id = songId(song);
                if (!id) return Promise.reject(new Error('This track is missing an id, so it cannot be saved offline.'));
                if (downloadedIds.has(id)) return Promise.resolve(getMeta(id));
                if (inFlight.has(id)) return inFlight.get(id).promise;

                const sourceUrl = song.url || song.streamUrl || (Array.isArray(song.downloadUrl) ? song.downloadUrl[song.downloadUrl.length - 1]?.url : null);
                if (!sourceUrl || !/^https?:/i.test(String(sourceUrl))) {
                    return Promise.reject(new Error('This track has no downloadable audio source.'));
                }
                if (!offlineStore.supported()) {
                    return Promise.reject(new Error('Offline downloads are not supported in this browser.'));
                }
                if (offlineStore.usage().bytes >= MAX_TOTAL_BYTES) {
                    return Promise.reject(new Error('Offline storage is full. Remove a few downloads and try again.'));
                }

                const controller = typeof AbortController === 'function'
                    ? new AbortController()
                    : { signal: { aborted: false }, abort() { this.signal.aborted = true; } };

                setProgress(id, { received: 0, total: 0, status: 'downloading' });
                notify();

                const promise = (async () => {
                    try {
                        const response = await fetch(sourceUrl, { mode: 'cors', credentials: 'omit', signal: controller.signal });
                        if (!response || !response.ok) {
                            throw new Error(`Download failed (HTTP ${response && response.status ? response.status : 'network error'}).`);
                        }
                        const plain = await readBody(response, id, controller);
                        if (controller.signal.aborted) throw abortError();
                        const sealed = await encryptBytes(plain);
                        const savedAt = new Date().toISOString();
                        await writeTrack({ id, iv: sealed.iv, bytes: sealed.bytes, mime: AUDIO_MIME, savedAt });
                        const meta = metaFromSong(song, sealed.bytes.byteLength, savedAt);
                        await writeMeta(metaKey(id), meta);
                        downloadedIds.add(id);
                        downloadedSizes.set(id, meta.size);
                        setProgress(id, { received: meta.size, total: meta.size, status: 'done' });
                        notify();
                        return meta;
                    } catch (err) {
                        setProgress(id, {
                            received: 0,
                            total: 0,
                            status: controller.signal.aborted ? 'cancelled' : 'error',
                            error: err && err.message ? err.message : 'Download failed'
                        });
                        notify();
                        throw err;
                    } finally {
                        inFlight.delete(id);
                        setTimeout(() => {
                            const last = progress.get(id);
                            if (last && last.status !== 'downloading' && last.status !== 'encrypting') {
                                progress.delete(id);
                                notify();
                            }
                        }, 3000);
                    }
                })();

                inFlight.set(id, { controller, promise });
                return promise;
            };

            const remove = async (id) => {
                const key = songId({ id });
                if (!key) return;
                if (inFlight.has(key)) {
                    try { inFlight.get(key).controller.abort(); } catch (_) {}
                }
                await deleteTrackRecord(key);
                await deleteMeta(metaKey(key));
                downloadedIds.delete(key);
                downloadedSizes.delete(key);
                progress.delete(key);
                releaseUrl(key);
                notify();
            };

            const getPlayUrl = async (id) => {
                const key = songId({ id });
                if (!key) return null;
                if (blobUrls.has(key)) return blobUrls.get(key);
                const record = await readTrack(key);
                if (!record || !record.bytes || !record.iv) return null;
                try {
                    const plain = await decryptBytes(record.iv, record.bytes);
                    return blobUrlFor(key, plain, record.mime);
                } catch (_) {
                    return null;
                }
            };

            const offlineStore = {
                init: async () => {
                    await openDb();
                    const metas = await readAllMeta().catch(() => []);
                    downloadedIds.clear();
                    downloadedSizes.clear();
                    metas.forEach((meta) => {
                        if (meta && meta.id) {
                            downloadedIds.add(String(meta.id));
                            downloadedSizes.set(String(meta.id), Number(meta.size) || 0);
                        }
                    });
                    notify();
                    return offlineStore;
                },
                download,
                remove,
                cancel: (id) => {
                    const key = songId({ id });
                    if (!key || !inFlight.has(key)) return false;
                    try { inFlight.get(key).controller.abort(); } catch (_) {}
                    return true;
                },
                getPlayUrl,
                getPlayUrlSync: (id) => {
                    const key = songId({ id });
                    return key && blobUrls.has(key) ? blobUrls.get(key) : null;
                },
                resolvePlayUrl: async (track, fallbackUrl = null) => {
                    const key = songId(track);
                    if (key && downloadedIds.has(key)) {
                        const url = await getPlayUrl(key).catch(() => null);
                        if (url) return url;
                    }
                    return fallbackUrl || (track && track.url) || null;
                },
                isDownloaded: (id) => {
                    const key = songId({ id });
                    return Boolean(key) && downloadedIds.has(key);
                },
                getMeta,
                list: async () => (await readAllMeta().catch(() => []))
                    .filter(Boolean)
                    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''))),
                usage: () => ({
                    count: downloadedIds.size,
                    bytes: Array.from(downloadedSizes.values()).reduce((total, size) => total + (Number(size) || 0), 0)
                }),
                getProgress: (id) => {
                    const key = songId({ id });
                    return key ? progress.get(key) || null : null;
                },
                formatProgress: (state) => {
                    if (!state) return '';
                    if (state.status === 'encrypting') return 'Securing…';
                    if (state.status === 'done') return 'Saved';
                    if (state.status === 'cancelled') return 'Cancelled';
                    if (state.status === 'error') return 'Failed';
                    if (state.total > 0) return `${Math.min(100, Math.round((state.received / state.total) * 100))}%`;
                    return formatBytes(state.received);
                },
                formatBytes,
                storageEstimate: async () => {
                    try {
                        if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
                            return await navigator.storage.estimate();
                        }
                    } catch (_) {}
                    return null;
                },
                clear: async () => {
                    inFlight.forEach((entry) => { try { entry.controller.abort(); } catch (_) {} });
                    inFlight.clear();
                    await clearRecords();
                    downloadedIds.clear();
                    downloadedSizes.clear();
                    progress.clear();
                    Array.from(blobUrls.keys()).forEach(releaseUrl);
                    notify();
                },
                onChange: (listener) => {
                    if (typeof listener !== 'function') return () => {};
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
                supported: () => Boolean(getCrypto() && getCrypto().subtle && typeof getCrypto().subtle.encrypt === 'function'),
                isMemoryOnly: () => memoryOnly || !hasIndexedDB(),
                releaseUrl,
                _internals: { encryptBytes, decryptBytes, getKey, readTrack, readAllMeta, writeMeta, metaKey, dbName: DB_NAME }
            };

            return offlineStore;
        })();

        window.offlineStore = offlineStore;

        // ============================================
        // UNIFIED PLATFORM-GATED OFFLINE ADAPTER
        // Strictly enabled on Windows Desktop (Electron) and iOS (WebCrypto).
        // Delegates to Electron IPC on Windows Desktop and offlineStore on iOS.
        // ============================================
        const offlineAdapter = (() => {
            const listeners = new Set();
            const collectionJobs = new Map();
            let emittingWindowEvent = false;

            const isDesktop = () => {
                if (typeof window === 'undefined') return false;
                return Boolean(
                    (window.electronAPI && window.electronAPI.isDesktopApp) ||
                    window.isDTunesDesktop ||
                    (window.dtunesDesktop && window.dtunesDesktop.isDesktop)
                );
            };

            const isIOS = () => {
                if (typeof navigator === 'undefined') return false;
                const ua = String(navigator.userAgent || '');
                const platform = String(navigator.platform || '');
                const touchPoints = Number(navigator.maxTouchPoints) || 0;
                return /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && touchPoints > 1);
            };

            const isSupported = () => {
                if (isDesktop()) return true;
                return Boolean(isIOS() && offlineStore && typeof offlineStore.supported === 'function' && offlineStore.supported());
            };

            const getPlatform = () => {
                if (isDesktop()) return 'desktop';
                if (isIOS() && offlineStore && typeof offlineStore.supported === 'function' && offlineStore.supported()) return 'ios';
                return 'unsupported';
            };

            const normalizeId = (songOrId) => {
                if (songOrId === null || songOrId === undefined) return '';
                if (typeof songOrId === 'string' || typeof songOrId === 'number') return String(songOrId).trim();
                if (typeof songOrId === 'object') {
                    const raw = songOrId.id ?? songOrId.saavn_id ?? songOrId.songid;
                    if (raw !== null && raw !== undefined) return String(raw).trim();
                }
                return '';
            };

            const normalizeDesktopTrack = (entry) => {
                if (!entry || !entry.id) return null;
                const id = String(entry.id);
                const playUrl = (typeof window !== 'undefined' && typeof window.dtunesOfflineUrl === 'function')
                    ? window.dtunesOfflineUrl(id)
                    : ('dtunes-media://track/' + encodeURIComponent(id));
                return {
                    id,
                    saavn_id: id,
                    name: entry.name || entry.title || 'Unknown Track',
                    title: entry.name || entry.title || 'Unknown Track',
                    artist: entry.artist || 'Unknown Artist',
                    album: entry.album || '',
                    albumId: entry.albumId ? String(entry.albumId) : '',
                    artistId: entry.artistId ? String(entry.artistId) : '',
                    artistIds: Array.isArray(entry.artistIds)
                        ? entry.artistIds.map(String).filter(Boolean)
                        : (entry.artistId ? [String(entry.artistId)] : []),
                    img: entry.img || '',
                    duration: Number(entry.duration) || 0,
                    size: Number(entry.size) || 0,
                    savedAt: entry.savedAt || '',
                    url: playUrl,
                    isOffline: true,
                    source: 'desktop'
                };
            };

            const emitChange = (detail = {}) => {
                const payload = Object.assign({ platform: getPlatform() }, detail);
                listeners.forEach((fn) => {
                    try { fn(offlineAdapter, payload); } catch (_) {}
                });
                if (!emittingWindowEvent && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                    emittingWindowEvent = true;
                    try {
                        window.dispatchEvent(new CustomEvent('dtunes:offline-changed', { detail: payload }));
                    } catch (_) {
                    } finally {
                        emittingWindowEvent = false;
                    }
                }
            };

            // Bridge offlineStore mutations (iOS / fallback) into the unified change stream
            if (offlineStore && typeof offlineStore.onChange === 'function') {
                offlineStore.onChange(() => {
                    emitChange({ source: 'offlineStore' });
                });
            }

            // Bridge Electron native mutations into the unified change stream
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                window.addEventListener('dtunes:offline-changed', (evt) => {
                    if (emittingWindowEvent) return;
                    const detail = (evt && evt.detail && typeof evt.detail === 'object') ? evt.detail : {};
                    listeners.forEach((fn) => {
                        try { fn(offlineAdapter, Object.assign({ platform: getPlatform(), source: 'desktop' }, detail)); } catch (_) {}
                    });
                });
            }

            const isDesktopTrack = (id) => {
                const key = normalizeId(id);
                if (!key || typeof window === 'undefined') return false;
                return typeof window.dtunesIsOfflineTrack === 'function' && Boolean(window.dtunesIsOfflineTrack(key));
            };

            const isDownloaded = (songOrId) => {
                const key = normalizeId(songOrId);
                if (!key) return false;
                if (isDesktop() && isDesktopTrack(key)) return true;
                if (isDesktopTrack(key)) return true;
                return Boolean(offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(key));
            };

            const listSync = () => {
                const byId = new Map();
                if (isDesktop() && typeof window !== 'undefined' && typeof window.dtunesOfflineList === 'function') {
                    try {
                        const nativeList = window.dtunesOfflineList() || [];
                        nativeList.forEach((entry) => {
                            const normalized = normalizeDesktopTrack(entry);
                            if (normalized && !byId.has(normalized.id)) {
                                byId.set(normalized.id, normalized);
                            }
                        });
                    } catch (_) {}
                }
                if (offlineStore && typeof offlineStore.listSync === 'function') {
                    try {
                        (offlineStore.listSync() || []).forEach((entry) => {
                            if (!entry || !entry.id) return;
                            const id = String(entry.id);
                            if (!byId.has(id)) {
                                byId.set(id, Object.assign({}, entry, { id, saavn_id: id, isOffline: true }));
                            }
                        });
                    } catch (_) {}
                }
                return Array.from(byId.values())
                    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
            };

            const list = async () => {
                const byId = new Map();
                if (isDesktop() && typeof window !== 'undefined') {
                    try {
                        if (window.electronAPI && typeof window.electronAPI.listOfflineTracks === 'function') {
                            const nativeList = (await window.electronAPI.listOfflineTracks()) || [];
                            nativeList.forEach((entry) => {
                                const normalized = normalizeDesktopTrack(entry);
                                if (normalized && !byId.has(normalized.id)) {
                                    byId.set(normalized.id, normalized);
                                }
                            });
                        } else if (typeof window.dtunesOfflineList === 'function') {
                            (window.dtunesOfflineList() || []).forEach((entry) => {
                                const normalized = normalizeDesktopTrack(entry);
                                if (normalized && !byId.has(normalized.id)) {
                                    byId.set(normalized.id, normalized);
                                }
                            });
                        }
                    } catch (_) {}
                }
                if (offlineStore && typeof offlineStore.list === 'function') {
                    try {
                        const webList = (await offlineStore.list()) || [];
                        webList.forEach((entry) => {
                            if (!entry || !entry.id) return;
                            const id = String(entry.id);
                            if (!byId.has(id)) {
                                byId.set(id, Object.assign({}, entry, { id, saavn_id: id, isOffline: true }));
                            }
                        });
                    } catch (_) {}
                }
                return Array.from(byId.values())
                    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
            };

            const usage = () => {
                const items = listSync();
                let count = items.length;
                let bytes = items.reduce((total, item) => total + (Number(item && item.size) || 0), 0);
                if (
                    offlineStore &&
                    typeof offlineStore.listSync !== 'function' &&
                    typeof offlineStore.usage === 'function'
                ) {
                    const storeUsage = offlineStore.usage() || { count: 0, bytes: 0 };
                    const storeCount = Number(storeUsage.count) || 0;
                    const storeBytes = Number(storeUsage.bytes) || 0;
                    if (count === 0) {
                        count = storeCount;
                        bytes = storeBytes;
                    } else if (!isDesktop()) {
                        count = Math.max(count, storeCount);
                        bytes = Math.max(bytes, storeBytes);
                    }
                }
                return {
                    count,
                    bytes
                };
            };

            const resolveSongForIosDownload = async (song) => {
                if (!song) return null;
                const candidate = song.url || song.streamUrl || (Array.isArray(song.downloadUrl) ? song.downloadUrl[song.downloadUrl.length - 1]?.url : null);
                if (candidate && (/^https?:\/\//i.test(String(candidate)) || String(candidate).startsWith('/api/catalog/stream-proxy'))) {
                    return Object.assign({}, song, { url: String(candidate) });
                }
                const id = normalizeId(song);
                const api = typeof jiosaavnAPI !== 'undefined'
                    ? jiosaavnAPI
                    : (typeof window !== 'undefined' ? window.jiosaavnAPI : null);
                if (id && api && typeof api.getSong === 'function') {
                    try {
                        const fresh = await api.getSong(id);
                        if (fresh && fresh.url) {
                            return Object.assign({}, song, fresh, { id });
                        }
                    } catch (_) {}
                }
                return song;
            };

            const download = async (song, options = {}) => {
                if (!isSupported()) {
                    throw new Error('Offline downloads are only supported on Windows Desktop and iOS.');
                }
                const id = normalizeId(song);
                if (!id) {
                    throw new Error('This track cannot be saved offline.');
                }
                if (isDownloaded(id)) {
                    return { success: true, id, alreadyDownloaded: true };
                }
                if (isDesktop()) {
                    if (typeof window !== 'undefined' && typeof window.dtunesDownloadTrack === 'function') {
                        const res = await window.dtunesDownloadTrack(song, options);
                        if (res === false || (res && res.success === false)) {
                            throw new Error((res && res.error) || 'Download failed');
                        }
                        return res || { success: true, id };
                    }
                    throw new Error('Desktop download handler is unavailable.');
                }
                const resolved = await resolveSongForIosDownload(song);
                const meta = await offlineStore.download(resolved);
                return { success: true, id, meta };
            };

            const remove = async (songOrId, options = {}) => {
                const id = normalizeId(songOrId);
                if (!id) return { success: false };
                let removed = false;
                if (isDesktop() && isDesktopTrack(id) && typeof window !== 'undefined' && typeof window.dtunesDeleteOffline === 'function') {
                    const res = await window.dtunesDeleteOffline(id, options);
                    removed = Boolean(res === undefined || res === true || (res && res.success));
                }
                if (offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(id)) {
                    await offlineStore.remove(id);
                    removed = true;
                }
                return { success: removed, id };
            };

            const getPlayUrl = async (songOrId) => {
                const id = normalizeId(songOrId);
                if (!id) return null;
                if (isDesktop() && isDesktopTrack(id)) {
                    return (typeof window !== 'undefined' && typeof window.dtunesOfflineUrl === 'function')
                        ? window.dtunesOfflineUrl(id)
                        : ('dtunes-media://track/' + encodeURIComponent(id));
                }
                if (offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(id)) {
                    return await offlineStore.getPlayUrl(id);
                }
                if (isDesktopTrack(id)) {
                    return (typeof window !== 'undefined' && typeof window.dtunesOfflineUrl === 'function')
                        ? window.dtunesOfflineUrl(id)
                        : ('dtunes-media://track/' + encodeURIComponent(id));
                }
                return null;
            };

            const deduplicateTracks = (songs) => {
                const seen = new Set();
                const out = [];
                (Array.isArray(songs) ? songs : []).forEach((s) => {
                    const id = normalizeId(s);
                    if (!id || seen.has(id)) return;
                    seen.add(id);
                    out.push(s);
                });
                return out;
            };

            const getCollectionState = (collectionKey, songs = []) => {
                const unique = deduplicateTracks(songs);
                const total = unique.length;
                let downloaded = 0;
                unique.forEach((s) => {
                    if (isDownloaded(s)) downloaded += 1;
                });
                const job = collectionKey ? (collectionJobs.get(String(collectionKey)) || null) : null;
                return {
                    total,
                    downloaded,
                    missing: Math.max(0, total - downloaded),
                    allDownloaded: total > 0 && downloaded === total,
                    activeJob: job ? Object.assign({}, job) : null
                };
            };

            const cancelCollection = (collectionKey) => {
                const key = String(collectionKey || '');
                const job = collectionJobs.get(key);
                if (!job) return false;
                job.cancelled = true;
                if (job.currentTrackId && offlineStore && typeof offlineStore.cancel === 'function') {
                    try { offlineStore.cancel(job.currentTrackId); } catch (_) {}
                }
                emitChange({ collectionKey: key, job: Object.assign({}, job) });
                return true;
            };

            const downloadCollection = async (collectionKey, songs = [], options = {}) => {
                if (!isSupported()) {
                    throw new Error('Offline downloads are only supported on Windows Desktop and iOS.');
                }
                const key = String(collectionKey || 'collection');
                const unique = deduplicateTracks(songs);
                const total = unique.length;
                if (total === 0) {
                    return { completed: 0, total: 0, failed: 0, cancelled: false };
                }
                if (collectionJobs.has(key)) {
                    return collectionJobs.get(key).promise;
                }

                const alreadySaved = unique.filter((s) => isDownloaded(s)).length;
                const missing = unique.filter((s) => !isDownloaded(s));
                if (missing.length === 0) {
                    return { completed: total, total, failed: 0, cancelled: false };
                }

                const job = {
                    key,
                    status: 'downloading',
                    completed: alreadySaved,
                    total,
                    failed: 0,
                    cancelled: false,
                    currentTrackId: null,
                    promise: null
                };

                const report = () => {
                    const snapshot = {
                        key: job.key,
                        status: job.status,
                        completed: job.completed,
                        total: job.total,
                        failed: job.failed,
                        cancelled: job.cancelled
                    };
                    if (typeof options.onProgress === 'function') {
                        try { options.onProgress(snapshot); } catch (_) {}
                    }
                    emitChange({ collectionKey: key, job: snapshot });
                };

                job.promise = (async () => {
                    report();
                    try {
                        // Process tracks strictly sequentially to avoid Safari WebKit memory pressure and IndexedDB quota failures on iOS
                        for (let i = 0; i < missing.length; i += 1) {
                            if (job.cancelled) break;
                            const track = missing[i];
                            job.currentTrackId = normalizeId(track);
                            try {
                                await download(track, { silent: true });
                                if (!job.cancelled) {
                                    job.completed += 1;
                                }
                            } catch (_) {
                                if (!job.cancelled) {
                                    job.failed += 1;
                                }
                            } finally {
                                job.currentTrackId = null;
                            }
                            report();
                        }
                        job.status = job.cancelled ? 'cancelled' : 'done';
                        return {
                            completed: job.completed,
                            total: job.total,
                            failed: job.failed,
                            cancelled: job.cancelled
                        };
                    } finally {
                        collectionJobs.delete(key);
                        emitChange({ collectionKey: key, job: null });
                    }
                })();

                collectionJobs.set(key, job);
                return job.promise;
            };

            const removeCollection = async (collectionKey, songs = [], options = {}) => {
                const key = String(collectionKey || 'collection');
                const unique = deduplicateTracks(songs);
                const targets = unique.filter((s) => isDownloaded(s));
                let removed = 0;
                for (let i = 0; i < targets.length; i += 1) {
                    try {
                        await remove(targets[i], { silent: true });
                        removed += 1;
                        if (typeof options.onProgress === 'function') {
                            try { options.onProgress({ completed: removed, total: targets.length }); } catch (_) {}
                        }
                    } catch (_) {}
                }
                emitChange({ collectionKey: key, removed });
                return { removed, total: targets.length };
            };

            const playAll = async (shuffle = false) => {
                if (!isSupported()) return false;
                const tracks = await list();
                if (!tracks || tracks.length === 0) {
                    if (typeof window !== 'undefined' && window.ui && typeof window.ui.showToast === 'function') {
                        window.ui.showToast('No downloaded tracks found', 'warning');
                    }
                    return false;
                }
                const store = typeof songStore !== 'undefined' ? songStore : (typeof window !== 'undefined' ? window.songStore : null);
                const appState = typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null);
                const appPlayer = typeof player !== 'undefined' ? player : (typeof window !== 'undefined' ? window.player : null);
                const appUi = typeof ui !== 'undefined' ? ui : (typeof window !== 'undefined' ? window.ui : null);

                tracks.forEach((s) => {
                    if (store && typeof store.set === 'function') {
                        store.set(String(s.id), s);
                    }
                });

                if (appPlayer && typeof appPlayer.playFromList === 'function') {
                    appPlayer.playFromList(tracks, 0, { shuffle: Boolean(shuffle) });
                } else if (appState && appPlayer && typeof appPlayer.playDirect === 'function') {
                    appState.queue = [...tracks];
                    appState.userQueue = [];
                    appState.idx = 0;
                    if (shuffle) {
                        appState.shuffle = true;
                        try { localStorage.setItem('playShuffle', 'true'); } catch (_) {}
                        if (appUi && typeof appUi.updateShuffleBtn === 'function') appUi.updateShuffleBtn();
                        if (typeof appPlayer.generateShuffledQueue === 'function') appPlayer.generateShuffledQueue();
                    }
                    if (appUi && typeof appUi.renderQueue === 'function') appUi.renderQueue();
                    appPlayer.playDirect(appState.queue[appState.idx] || tracks[0]);
                }
                if (typeof window !== 'undefined' && window.deviceMode && typeof window.deviceMode.isMobileUI === 'function' && window.deviceMode.isMobileUI() && appUi && typeof appUi.toggleMobilePlayer === 'function') {
                    appUi.toggleMobilePlayer(true);
                }
                return true;
            };

            const onChange = (listener) => {
                if (typeof listener !== 'function') return () => {};
                listeners.add(listener);
                return () => listeners.delete(listener);
            };

            return {
                isDesktop,
                isIOS,
                isSupported,
                getPlatform,
                isDownloaded,
                listSync,
                list,
                usage,
                formatBytes: (bytes) => offlineStore.formatBytes(bytes),
                download,
                remove,
                getPlayUrl,
                getProgress: (id) => offlineStore.getProgress(id),
                formatProgress: (st) => offlineStore.formatProgress(st),
                getCollectionState,
                downloadCollection,
                cancelCollection,
                removeCollection,
                playAll,
                onChange,
                emitChange
            };
        })();

        window.offlineAdapter = offlineAdapter;


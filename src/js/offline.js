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
        // UNIFIED BATCH DOWNLOAD QUEUE MANAGER
        // ============================================
        // Coordinates collection & single-track offline downloads across Web,
        // Mobile (IndexedDB + AES-GCM via offlineStore), and Windows Desktop
        // (native encrypted storage via window.electronAPI.downloadTrack).
        // Processes at most MAX_CONCURRENCY (2) tracks simultaneously.
        const batchDownloadManager = (() => {
            const MAX_CONCURRENCY = 2;
            const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
            const COLLECTIONS_STORAGE_KEY = 'dtunes_downloaded_collections_v1';

            const activeBatches = new Map();     // collectionId -> batch state
            const lastBatches = new Map();       // collectionId -> last finished/failed summary
            const trackStates = new Map();       // trackId -> { status: 'queued'|'downloading'|'done'|'error'|'cancelled', collectionId }
            const listeners = new Set();

            const getTrackId = (songOrId) => {
                if (!songOrId) return null;
                if (typeof songOrId === 'string' || typeof songOrId === 'number') return String(songOrId);
                const raw = songOrId.saavn_id || songOrId.id || songOrId.songid || null;
                return raw === null || raw === undefined || raw === '' ? null : String(raw);
            };

            const isDesktopEnv = () => Boolean(
                typeof window !== 'undefined' &&
                ((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop || (window.dtunesDesktop && window.dtunesDesktop.isDesktop))
            );

            const isDownloaded = (songOrId) => {
                const id = getTrackId(songOrId);
                if (!id) return false;
                if (offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(id)) return true;
                if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(id)) return true;
                return false;
            };

            const isSupported = () => {
                if (isDesktopEnv() && typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.downloadTrack === 'function') {
                    return true;
                }
                return Boolean(offlineStore && typeof offlineStore.supported === 'function' && offlineStore.supported());
            };

            const readCollectionMap = () => {
                try {
                    if (typeof localStorage === 'undefined') return {};
                    const raw = localStorage.getItem(COLLECTIONS_STORAGE_KEY);
                    if (!raw) return {};
                    const parsed = JSON.parse(raw);
                    return parsed && typeof parsed === 'object' ? parsed : {};
                } catch (_) {
                    return {};
                }
            };

            const writeCollectionMap = (map) => {
                try {
                    if (typeof localStorage === 'undefined') return;
                    localStorage.setItem(COLLECTIONS_STORAGE_KEY, JSON.stringify(map || {}));
                } catch (_) {}
            };

            const recordCollectionTrack = (collectionId, trackId) => {
                if (!collectionId || !trackId) return;
                const map = readCollectionMap();
                const list = Array.isArray(map[collectionId]) ? map[collectionId] : [];
                if (!list.includes(trackId)) {
                    list.push(trackId);
                    map[collectionId] = list;
                    writeCollectionMap(map);
                }
            };

            const removeCollectionMembership = (collectionId) => {
                if (!collectionId) return;
                const map = readCollectionMap();
                if (Object.prototype.hasOwnProperty.call(map, collectionId)) {
                    delete map[collectionId];
                    writeCollectionMap(map);
                }
            };

            const getSharedTrackIds = (collectionId, candidateIds) => {
                const map = readCollectionMap();
                const otherTrackIds = new Set();
                Object.keys(map).forEach((cid) => {
                    if (cid === collectionId) return;
                    const ids = Array.isArray(map[cid]) ? map[cid] : [];
                    ids.forEach((tid) => {
                        if (isDownloaded(tid)) otherTrackIds.add(String(tid));
                    });
                });
                return candidateIds.filter((tid) => otherTrackIds.has(String(tid)));
            };

            const emitChange = (collectionId = null) => {
                const detail = {
                    collectionId,
                    batch: collectionId ? (activeBatches.get(collectionId) || lastBatches.get(collectionId) || null) : null
                };
                listeners.forEach((fn) => {
                    try { fn(detail, batchDownloadManager); } catch (_) {}
                });
                if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                    try {
                        window.dispatchEvent(new CustomEvent('dtunes:batch-download-changed', { detail }));
                    } catch (_) {}
                }
            };

            const resolveArtUrl = (song) => {
                if (typeof window !== 'undefined' && typeof window.dtunesResolveArtUrl === 'function') {
                    return window.dtunesResolveArtUrl(song);
                }
                if (!song) return '';
                if (typeof song.img === 'string' && /^https?:\/\//i.test(song.img)) return song.img;
                if (typeof song.image === 'string' && /^https?:\/\//i.test(song.image)) return song.image;
                if (Array.isArray(song.image) && song.image.length > 0) {
                    const last = song.image[song.image.length - 1];
                    const u = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
                    if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u;
                }
                return (typeof song.img === 'string' ? song.img : '') || (typeof song.image === 'string' ? song.image : '');
            };

            const resolveStreamUrl = async (song) => {
                if (!song) return null;
                if (typeof window !== 'undefined' && typeof window.dtunesResolveStreamUrl === 'function') {
                    const resolved = await window.dtunesResolveStreamUrl(song);
                    if (resolved) return resolved;
                }
                if (typeof song.url === 'string' && /^https?:/i.test(song.url)) return song.url;
                if (typeof song.streamUrl === 'string' && /^https?:/i.test(song.streamUrl)) return song.streamUrl;
                if (Array.isArray(song.downloadUrl) && song.downloadUrl.length) {
                    const last = song.downloadUrl[song.downloadUrl.length - 1];
                    const candidate = (last && (last.url || last.link)) || last;
                    if (typeof candidate === 'string' && /^https?:/i.test(candidate)) return candidate;
                }
                if (song.download_url) {
                    try {
                        const parsed = typeof song.download_url === 'string' ? JSON.parse(song.download_url) : song.download_url;
                        if (Array.isArray(parsed) && parsed.length) {
                            const candidate = parsed[parsed.length - 1]?.url || parsed[parsed.length - 1]?.link;
                            if (candidate && /^https?:/i.test(String(candidate))) return String(candidate);
                        }
                    } catch (_) {}
                }
                const id = getTrackId(song);
                if (id && typeof window !== 'undefined' && window.jiosaavnAPI && typeof window.jiosaavnAPI.getSong === 'function') {
                    try {
                        const fresh = await window.jiosaavnAPI.getSong(id);
                        if (fresh && typeof fresh.url === 'string' && /^https?:/i.test(fresh.url)) return fresh.url;
                    } catch (_) {}
                }
                return null;
            };

            const isStorageFullError = (err) => {
                if (!err) return false;
                const name = String(err.name || '');
                const msg = String(err.message || '');
                return name === 'QuotaExceededError' || /storage is full|quota|exceeded/i.test(msg);
            };

            const isAbortError = (err) => {
                if (!err) return false;
                const name = String(err.name || '');
                const msg = String(err.message || '');
                return name === 'AbortError' || /cancel|abort/i.test(msg);
            };

            const downloadTrackViaAdapter = async (song, { signal = null } = {}) => {
                const id = getTrackId(song);
                if (!id) throw new Error('This track is missing an id, so it cannot be saved offline.');
                if (isDownloaded(id)) return { id, skipped: true };
                if (signal && signal.aborted) {
                    throw Object.assign(new Error('Download cancelled'), { name: 'AbortError' });
                }

                const useDesktop = isDesktopEnv() && typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.downloadTrack === 'function';

                if (!useDesktop) {
                    if (!offlineStore || !offlineStore.supported || !offlineStore.supported()) {
                        throw new Error('Offline downloads are not supported in this browser.');
                    }
                    if (offlineStore.usage && offlineStore.usage().bytes >= MAX_TOTAL_BYTES) {
                        const err = new Error('Offline storage is full. Remove a few downloads and try again.');
                        err.code = 'STORAGE_FULL';
                        throw err;
                    }
                }

                const streamUrl = await resolveStreamUrl(song);
                if (signal && signal.aborted) {
                    throw Object.assign(new Error('Download cancelled'), { name: 'AbortError' });
                }
                if (!streamUrl) {
                    throw new Error('Could not resolve audio for download');
                }

                if (useDesktop) {
                    const res = await window.electronAPI.downloadTrack({
                        id,
                        name: song.name || song.title || 'Unknown',
                        artist: song.artist || song.primary_artists || '',
                        album: song.album || '',
                        img: resolveArtUrl(song),
                        duration: song.duration || 0,
                        url: streamUrl
                    });
                    if (res && res.success) {
                        if (typeof window.dtunesRefreshOfflineList === 'function') {
                            await window.dtunesRefreshOfflineList();
                        }
                        return res;
                    }
                    throw new Error((res && res.error) || 'Desktop download failed');
                }

                return offlineStore.download({ ...song, id, url: streamUrl });
            };

            const removeTrackViaAdapter = async (id) => {
                const key = getTrackId(id);
                if (!key) return;
                if (isDesktopEnv() && typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.deleteOfflineTrack === 'function') {
                    try {
                        await window.electronAPI.deleteOfflineTrack(key);
                        if (typeof window.dtunesRefreshOfflineList === 'function') {
                            await window.dtunesRefreshOfflineList();
                        }
                    } catch (_) {}
                }
                if (offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(key)) {
                    await offlineStore.remove(key);
                }
            };

            const showToast = (msg, type = 'info', duration = 3500, options = undefined) => {
                if (typeof window !== 'undefined' && window.ui && typeof window.ui.showToast === 'function') {
                    window.ui.showToast(msg, type, duration, options);
                }
            };

            const getBatchSnapshot = (batch) => {
                if (!batch) return null;
                return {
                    collectionId: batch.collectionId,
                    label: batch.label,
                    status: batch.status,
                    total: batch.total,
                    completed: batch.completed,
                    skipped: batch.skipped,
                    failed: batch.failed.slice(),
                    failedCount: batch.failed.length,
                    inFlight: batch.inFlightIds.size,
                    pending: batch.queue.length,
                    storageFull: batch.storageFull,
                    cancelled: batch.cancelled
                };
            };

            const startCollection = (collectionId, tracks, options = {}) => {
                const cid = String(collectionId || 'collection');
                if (activeBatches.has(cid)) {
                    return activeBatches.get(cid).promise;
                }

                const label = options.label || 'Collection';
                const uniqueTracks = [];
                const seenIds = new Set();
                (Array.isArray(tracks) ? tracks : []).forEach((t) => {
                    const tid = getTrackId(t);
                    if (!tid || seenIds.has(tid)) return;
                    seenIds.add(tid);
                    uniqueTracks.push({ ...t, id: tid });
                });

                if (uniqueTracks.length === 0) {
                    showToast('No tracks to download', 'warning');
                    return Promise.resolve({ collectionId: cid, status: 'empty', total: 0, completed: 0, failed: [] });
                }

                if (!isSupported()) {
                    showToast('Offline downloads are not supported in this browser.', 'error');
                    return Promise.resolve({ collectionId: cid, status: 'unsupported', total: uniqueTracks.length, completed: 0, failed: [] });
                }

                const pending = [];
                let alreadyDownloaded = 0;
                uniqueTracks.forEach((track) => {
                    if (isDownloaded(track.id)) {
                        alreadyDownloaded += 1;
                        recordCollectionTrack(cid, track.id);
                    } else {
                        pending.push(track);
                    }
                });

                if (pending.length === 0) {
                    showToast(`"${label}" is already downloaded for offline`, 'info');
                    emitChange(cid);
                    return Promise.resolve({
                        collectionId: cid,
                        label,
                        status: 'done',
                        total: uniqueTracks.length,
                        completed: uniqueTracks.length,
                        skipped: alreadyDownloaded,
                        failed: [],
                        failedCount: 0
                    });
                }

                const controller = typeof AbortController === 'function'
                    ? new AbortController()
                    : { signal: { aborted: false }, abort() { this.signal.aborted = true; } };

                const batch = {
                    collectionId: cid,
                    label,
                    status: 'downloading',
                    total: uniqueTracks.length,
                    completed: alreadyDownloaded,
                    skipped: alreadyDownloaded,
                    failed: [],
                    queue: pending.slice(),
                    inFlightIds: new Set(),
                    controller,
                    cancelled: false,
                    storageFull: false,
                    promise: null
                };

                pending.forEach((t) => {
                    trackStates.set(t.id, { status: 'queued', collectionId: cid });
                });

                activeBatches.set(cid, batch);
                emitChange(cid);

                const worker = async () => {
                    while (batch.queue.length > 0) {
                        if (batch.cancelled || batch.storageFull || controller.signal.aborted) {
                            break;
                        }
                        const track = batch.queue.shift();
                        if (!track) break;

                        if (isDownloaded(track.id)) {
                            batch.completed += 1;
                            batch.skipped += 1;
                            recordCollectionTrack(cid, track.id);
                            trackStates.delete(track.id);
                            emitChange(cid);
                            continue;
                        }

                        batch.inFlightIds.add(track.id);
                        trackStates.set(track.id, { status: 'downloading', collectionId: cid });
                        emitChange(cid);

                        try {
                            await downloadTrackViaAdapter(track, { signal: controller.signal });
                            batch.completed += 1;
                            recordCollectionTrack(cid, track.id);
                            trackStates.delete(track.id);
                        } catch (err) {
                            trackStates.delete(track.id);
                            if (batch.cancelled || controller.signal.aborted || isAbortError(err)) {
                                // Cancelled cleanly — do not count as failure
                            } else if (isStorageFullError(err)) {
                                batch.storageFull = true;
                                batch.queue.length = 0;
                                controller.abort();
                                batch.inFlightIds.forEach((id) => {
                                    if (id !== track.id && offlineStore && offlineStore.cancel) {
                                        try { offlineStore.cancel(id); } catch (_) {}
                                    }
                                });
                            } else {
                                batch.failed.push({
                                    track,
                                    error: (err && err.message) ? err.message : 'Download failed'
                                });
                            }
                        } finally {
                            batch.inFlightIds.delete(track.id);
                            emitChange(cid);
                        }
                    }
                };

                const workerCount = Math.min(MAX_CONCURRENCY, pending.length);
                batch.promise = Promise.all(Array.from({ length: workerCount }, () => worker())).then(() => {
                    // Clean up any leftover queued track states
                    pending.forEach((t) => {
                        const st = trackStates.get(t.id);
                        if (st && st.collectionId === cid) trackStates.delete(t.id);
                    });

                    if (batch.storageFull) {
                        batch.status = 'storage_full';
                    } else if (batch.cancelled) {
                        batch.status = 'cancelled';
                    } else if (batch.failed.length > 0) {
                        batch.status = 'partial';
                    } else {
                        batch.status = 'done';
                    }

                    const summary = getBatchSnapshot(batch);
                    activeBatches.delete(cid);
                    lastBatches.set(cid, summary);
                    emitChange(cid);

                    if (!options.silent) {
                        if (batch.storageFull) {
                            showToast(`Offline storage is full (2 GB limit) — ${batch.completed} of ${batch.total} saved`, 'warning', 6000);
                        } else if (batch.cancelled) {
                            showToast(`Download cancelled — ${batch.completed} of ${batch.total} tracks saved`, 'info', 4000);
                        } else if (batch.failed.length > 0) {
                            showToast(
                                `Downloaded ${batch.completed} of ${batch.total} tracks (${batch.failed.length} failed)`,
                                batch.completed > 0 ? 'warning' : 'error',
                                7000,
                                {
                                    actionLabel: 'Retry Failed',
                                    onAction: () => retryFailed(cid)
                                }
                            );
                        } else {
                            showToast(`Downloaded "${label}" (${batch.total} tracks) for offline`, 'success', 4000);
                        }
                    }

                    return summary;
                });

                return batch.promise;
            };

            const cancelCollection = (collectionId) => {
                const cid = String(collectionId || '');
                const batch = activeBatches.get(cid);
                if (!batch) return false;
                batch.cancelled = true;
                // Clear pending queue immediately
                batch.queue.forEach((t) => {
                    const st = trackStates.get(t.id);
                    if (st && st.collectionId === cid) trackStates.delete(t.id);
                });
                batch.queue.length = 0;
                // Abort controller + cancel any active offlineStore downloads
                try { batch.controller.abort(); } catch (_) {}
                batch.inFlightIds.forEach((id) => {
                    if (offlineStore && typeof offlineStore.cancel === 'function') {
                        try { offlineStore.cancel(id); } catch (_) {}
                    }
                    trackStates.delete(id);
                });
                emitChange(cid);
                return true;
            };

            const retryFailed = (collectionId) => {
                const cid = String(collectionId || '');
                const prev = lastBatches.get(cid);
                if (!prev || !Array.isArray(prev.failed) || prev.failed.length === 0) return Promise.resolve(null);
                const failedTracks = prev.failed.map((f) => f.track).filter(Boolean);
                return startCollection(cid, failedTracks, { label: prev.label });
            };

            const removeCollection = async (collectionId, tracks, options = {}) => {
                const cid = String(collectionId || '');
                if (activeBatches.has(cid)) {
                    cancelCollection(cid);
                }
                const trackIds = Array.from(new Set(
                    (Array.isArray(tracks) ? tracks : [])
                        .map(getTrackId)
                        .filter((tid) => tid && isDownloaded(tid))
                ));

                if (trackIds.length === 0) {
                    removeCollectionMembership(cid);
                    emitChange(cid);
                    return { removed: 0, keptShared: 0 };
                }

                const sharedIds = getSharedTrackIds(cid, trackIds);
                const sharedSet = new Set(sharedIds);
                const exclusiveIds = trackIds.filter((tid) => !sharedSet.has(tid));

                let removeShared = false;
                if (sharedIds.length > 0) {
                    if (typeof options.confirmShared === 'function') {
                        removeShared = Boolean(await options.confirmShared(sharedIds));
                    } else if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
                        removeShared = window.confirm(
                            `${sharedIds.length} track${sharedIds.length === 1 ? '' : 's'} also belong to another downloaded collection. Remove ${sharedIds.length === 1 ? 'it' : 'them'} from offline storage too?`
                        );
                    }
                }

                const toDelete = removeShared ? trackIds : exclusiveIds;
                for (const tid of toDelete) {
                    await removeTrackViaAdapter(tid);
                }

                removeCollectionMembership(cid);
                lastBatches.delete(cid);
                emitChange(cid);

                if (!options.silent) {
                    const kept = trackIds.length - toDelete.length;
                    if (kept > 0) {
                        showToast(`Removed ${toDelete.length} offline track${toDelete.length === 1 ? '' : 's'} (kept ${kept} shared with other collections)`, 'info', 4000);
                    } else {
                        showToast(`Removed ${toDelete.length} offline track${toDelete.length === 1 ? '' : 's'}`, 'info', 3000);
                    }
                }

                return { removed: toDelete.length, keptShared: trackIds.length - toDelete.length };
            };

            const downloadSingleTrack = async (song) => {
                const id = getTrackId(song);
                if (!id) {
                    showToast('This track cannot be saved offline.', 'error');
                    return null;
                }
                if (isDownloaded(id)) {
                    showToast('Already available offline');
                    return { id, skipped: true };
                }
                if (!isSupported()) {
                    showToast('Offline downloads are not supported in this browser.', 'error');
                    return null;
                }
                trackStates.set(id, { status: 'downloading', collectionId: null });
                emitChange(null);
                showToast(`Downloading "${song.name || song.title || 'track'}"...`);
                try {
                    const res = await downloadTrackViaAdapter(song);
                    trackStates.delete(id);
                    emitChange(null);
                    showToast(`Saved "${song.name || song.title || 'track'}" for offline`, 'success');
                    return res;
                } catch (err) {
                    trackStates.delete(id);
                    emitChange(null);
                    const msg = err && err.message ? err.message : 'Download failed';
                    if (!isAbortError(err)) showToast(msg, 'error');
                    return null;
                }
            };

            const removeSingleTrack = async (songOrId) => {
                const id = getTrackId(songOrId);
                if (!id) return;
                await removeTrackViaAdapter(id);
                emitChange(null);
                showToast('Removed offline download');
            };

            const getCollectionStatus = (collectionId, tracks = []) => {
                const cid = String(collectionId || '');
                const active = activeBatches.get(cid);
                if (active) {
                    return getBatchSnapshot(active);
                }
                const ids = Array.from(new Set((Array.isArray(tracks) ? tracks : []).map(getTrackId).filter(Boolean)));
                const downloadedCount = ids.filter((id) => isDownloaded(id)).length;
                const total = ids.length;
                const last = lastBatches.get(cid);
                return {
                    collectionId: cid,
                    status: total > 0 && downloadedCount === total ? 'downloaded' : 'idle',
                    total,
                    completed: downloadedCount,
                    failedCount: last && last.status === 'partial' ? last.failedCount : 0,
                    inFlight: 0,
                    pending: 0
                };
            };

            const getTrackStatus = (songOrId) => {
                const id = getTrackId(songOrId);
                if (!id) return 'idle';
                if (isDownloaded(id)) return 'downloaded';
                const st = trackStates.get(id);
                if (st && (st.status === 'downloading' || st.status === 'queued')) return st.status;
                if (offlineStore && typeof offlineStore.getProgress === 'function') {
                    const prog = offlineStore.getProgress(id);
                    if (prog && (prog.status === 'downloading' || prog.status === 'encrypting')) return 'downloading';
                }
                return 'idle';
            };

            const manager = {
                MAX_CONCURRENCY,
                startCollection,
                cancelCollection,
                retryFailed,
                removeCollection,
                downloadSingleTrack,
                removeSingleTrack,
                isDownloaded,
                isSupported,
                getCollectionStatus,
                getTrackStatus,
                isActive: (collectionId) => activeBatches.has(String(collectionId || '')),
                resolveStreamUrl,
                onChange: (listener) => {
                    if (typeof listener !== 'function') return () => {};
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                }
            };

            return manager;
        })();

        offlineStore.batch = batchDownloadManager;
        window.batchDownloadManager = batchDownloadManager;


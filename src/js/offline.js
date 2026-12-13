        // ============================================
        // OFFLINE DOWNLOADS (IndexedDB + WebCrypto)
        // ============================================
        // Saved tracks are encrypted with AES-GCM before they touch disk. The key is
        // generated as a NON-EXTRACTABLE CryptoKey, so the raw bytes sitting in
        // IndexedDB are useless outside of this origin — only D'Tunes can play them.
        const offlineStore = (() => {
            const DB_NAME = 'dtunes-offline';
            const DB_VERSION = 2;
            const TRACK_STORE = 'tracks';
            const META_STORE = 'meta';
            const OUTBOX_STORE = 'outbox';
            const MASTER_KEY_ID = 'master-key';
            const META_PREFIX = 'meta:';
            const OUTBOX_LS_KEY = 'dtunes_offline_outbox_v1';
            const OUTBOX_MAX_ITEMS = 500;
            const OUTBOX_BASE_BACKOFF_MS = 2000;
            const OUTBOX_MAX_BACKOFF_MS = 5 * 60 * 1000;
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
                        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
                            const outbox = db.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
                            outbox.createIndex('createdAt', 'createdAt', { unique: false });
                            outbox.createIndex('coalesceKey', 'coalesceKey', { unique: false });
                            outbox.createIndex('userId', 'userId', { unique: false });
                        }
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

            const extractAlbumName = (song) => {
                if (!song) return '';
                if (typeof song.album === 'object' && song.album) return song.album.name || song.album.title || '';
                return song.album || song.album_name || '';
            };

            const metaFromSong = (song, size, savedAt) => {
                const artist = song.artist || song.primary_artists || song.primaryArtists || 'Unknown Artist';
                const name = song.name || song.title || 'Unknown';
                return {
                    id: songId(song),
                    name,
                    title: song.title || name,
                    artist,
                    primary_artists: song.primary_artists || song.primaryArtists || artist,
                    featured_artists: song.featured_artists || song.featuredArtists || '',
                    album: extractAlbumName(song),
                    language: song.language || '',
                    year: song.year ?? song.releaseYear ?? null,
                    img: song.img || song.image || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : ''),
                    duration: Number(song.duration) || 0,
                    quality: song.quality || (typeof state !== 'undefined' && state ? state.quality : 'high') || 'high',
                    size: Number(size) || 0,
                    mime: AUDIO_MIME,
                    savedAt,
                    source: 'offline'
                };
            };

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
                _internals: { encryptBytes, decryptBytes, getKey, readTrack, readAllMeta, writeMeta, metaKey, dbName: DB_NAME, dbVersion: DB_VERSION, openDb, outboxStoreName: OUTBOX_STORE }
            };

            // ============================================
            // PERSISTENT OFFLINE MUTATION OUTBOX
            // ============================================
            // Shares the dtunes-offline IndexedDB database (v2 `outbox` store) and
            // falls back to bounded localStorage when IndexedDB is unavailable.
            const offlineOutbox = (() => {
                let memoryOutbox = [];
                let seqCounter = 0;
                let activeFlush = null;
                let pendingFlushAfterActive = false;
                let retryTimer = null;
                let writeChain = Promise.resolve();
                const outboxListeners = new Set();

                const runSerialized = (fn) => {
                    const next = writeChain.then(fn, fn);
                    writeChain = next.catch(() => {});
                    return next;
                };

                const isOfflineNow = () => {
                    try {
                        if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline()) return true;
                        if (typeof window !== 'undefined' && window.dtunesNetwork && typeof window.dtunesNetwork.isOffline === 'function' && window.dtunesNetwork.isOffline()) return true;
                        return typeof navigator !== 'undefined' && navigator.onLine === false;
                    } catch (_) {
                        return false;
                    }
                };

                const nextId = (prefix = 'mut') => {
                    try {
                        const c = getCrypto();
                        if (c && typeof c.randomUUID === 'function') return c.randomUUID();
                    } catch (_) {}
                    seqCounter += 1;
                    return `${prefix}_${Date.now()}_${seqCounter}_${Math.random().toString(16).slice(2, 10)}`;
                };

                const sortFifo = (items) => items.slice().sort((a, b) => {
                    const dt = (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
                    if (dt !== 0) return dt;
                    return (Number(a.seq) || 0) - (Number(b.seq) || 0);
                });

                const readFallbackItems = () => {
                    try {
                        if (typeof localStorage !== 'undefined' && localStorage) {
                            const raw = localStorage.getItem(OUTBOX_LS_KEY);
                            if (raw) {
                                const parsed = JSON.parse(raw);
                                if (Array.isArray(parsed)) {
                                    memoryOutbox = parsed;
                                    return parsed;
                                }
                            }
                        }
                    } catch (_) {}
                    return memoryOutbox.slice();
                };

                const writeFallbackItems = (items) => {
                    const bounded = sortFifo(items).slice(-OUTBOX_MAX_ITEMS);
                    memoryOutbox = bounded;
                    try {
                        if (typeof localStorage !== 'undefined' && localStorage) {
                            localStorage.setItem(OUTBOX_LS_KEY, JSON.stringify(bounded));
                        }
                    } catch (_) {}
                    return bounded;
                };

                const readAllEntries = async () => {
                    await writeChain;
                    const db = await openDb();
                    if (!db || !db.objectStoreNames || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        return sortFifo(readFallbackItems());
                    }
                    const tx = db.transaction(OUTBOX_STORE, 'readonly');
                    const rows = await requestToPromise(tx.objectStore(OUTBOX_STORE).getAll());
                    return sortFifo(Array.isArray(rows) ? rows : []);
                };

                const putEntry = (entry, coalesceKey = null) => runSerialized(async () => {
                    const db = await openDb();
                    if (!db || !db.objectStoreNames || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        const current = readFallbackItems().filter((item) => {
                            if (item.id === entry.id) return false;
                            if (coalesceKey && item.coalesceKey === coalesceKey) return false;
                            return true;
                        });
                        current.push(entry);
                        writeFallbackItems(current);
                        return entry;
                    }
                    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
                    const store = tx.objectStore(OUTBOX_STORE);
                    if (coalesceKey) {
                        const all = await requestToPromise(store.getAll());
                        for (const existing of (Array.isArray(all) ? all : [])) {
                            if (existing && existing.coalesceKey === coalesceKey && existing.id !== entry.id) {
                                store.delete(existing.id);
                            }
                        }
                    }
                    store.put(entry);
                    await txDone(tx);
                    return entry;
                });

                const deleteEntry = (id) => runSerialized(async () => {
                    const db = await openDb();
                    if (!db || !db.objectStoreNames || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        const current = readFallbackItems().filter((item) => item.id !== id);
                        writeFallbackItems(current);
                        return;
                    }
                    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
                    tx.objectStore(OUTBOX_STORE).delete(id);
                    await txDone(tx);
                });

                const clearEntries = (predicate = null) => runSerialized(async () => {
                    const db = await openDb();
                    if (!db || !db.objectStoreNames || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        if (!predicate) {
                            memoryOutbox = [];
                            try {
                                if (typeof localStorage !== 'undefined' && localStorage) {
                                    localStorage.removeItem(OUTBOX_LS_KEY);
                                }
                            } catch (_) {}
                            return;
                        }
                        const kept = readFallbackItems().filter((item) => !predicate(item));
                        writeFallbackItems(kept);
                        return;
                    }
                    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
                    const store = tx.objectStore(OUTBOX_STORE);
                    if (!predicate) {
                        store.clear();
                    } else {
                        const all = await requestToPromise(store.getAll());
                        for (const item of (Array.isArray(all) ? all : [])) {
                            if (predicate(item)) store.delete(item.id);
                        }
                    }
                    await txDone(tx);
                });

                const notifyOutbox = (event) => {
                    outboxListeners.forEach((fn) => {
                        try { fn(event); } catch (_) {}
                    });
                };

                const clearRetryTimer = () => {
                    if (retryTimer) {
                        clearTimeout(retryTimer);
                        retryTimer = null;
                    }
                };

                const computeBackoffMs = (attempts) => {
                    const n = Math.max(1, Number(attempts) || 1);
                    return Math.min(OUTBOX_MAX_BACKOFF_MS, OUTBOX_BASE_BACKOFF_MS * Math.pow(2, n - 1));
                };

                const matchesUser = (item, userId) => {
                    if (!userId) return true;
                    if (!item || !item.userId) return true;
                    if (item.type === 'recommendationEvent' && String(item.userId).startsWith('anon_')) return true;
                    return String(item.userId) === String(userId);
                };

                const defaultHandlers = {
                    recordPlay: async (payload) => {
                        if (!window.dverse?.dtunes?.recordPlay) throw new Error('D\'Verse client unavailable');
                        await window.dverse.dtunes.recordPlay(payload.song, payload.context || {});
                    },
                    setLiked: async (payload) => {
                        if (!window.dverse?.dtunes?.setLiked) throw new Error('D\'Verse client unavailable');
                        await window.dverse.dtunes.setLiked(payload.song, Boolean(payload.liked));
                    },
                    setLibrary: async (payload) => {
                        if (!window.dverse?.dtunes?.setLibrary) throw new Error('D\'Verse client unavailable');
                        await window.dverse.dtunes.setLibrary(payload.song, Boolean(payload.inLibrary));
                    },
                    savePlaylist: async (payload) => {
                        if (!window.dverse?.dtunes?.savePlaylist) throw new Error('D\'Verse client unavailable');
                        await window.dverse.dtunes.savePlaylist(payload.name, payload.songs || [], payload.style || null);
                    },
                    deletePlaylist: async (payload) => {
                        if (!window.dverse?.dtunes?.deletePlaylist) throw new Error('D\'Verse client unavailable');
                        await window.dverse.dtunes.deletePlaylist(payload.name);
                    },
                    recommendationEvent: async (payload) => {
                        if (typeof window !== 'undefined' && window.recommendationClient && typeof window.recommendationClient.sendEvent === 'function') {
                            await window.recommendationClient.sendEvent(payload);
                            return;
                        }
                        const response = await fetch('/api/music/event', {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify(payload)
                        });
                        if (!response || !response.ok) {
                            throw new Error(`HTTP ${response && response.status ? response.status : 'network error'}`);
                        }
                    }
                };

                const enqueue = async (input) => {
                    if (!input || !input.type) return null;
                    const now = Date.now();
                    seqCounter += 1;
                    const coalesceKey = input.coalesceKey ? String(input.coalesceKey) : null;
                    const entry = {
                        id: input.id ? String(input.id) : nextId(input.type),
                        type: String(input.type),
                        userId: input.userId ? String(input.userId) : null,
                        coalesceKey,
                        payload: input.payload || {},
                        createdAt: Number(input.createdAt) || now,
                        updatedAt: now,
                        seq: seqCounter,
                        attempts: 0,
                        nextRetryAt: 0,
                        lastError: null
                    };
                    await putEntry(entry, coalesceKey);
                    notifyOutbox({ action: 'enqueue', entry });
                    if (activeFlush) pendingFlushAfterActive = true;
                    return entry;
                };

                const list = async (userId = null) => {
                    const all = await readAllEntries();
                    return userId ? all.filter((item) => matchesUser(item, userId)) : all;
                };

                const count = async (userId = null) => (await list(userId)).length;

                const hasPending = async (userId = null) => (await count(userId)) > 0;

                const remove = async (id) => {
                    if (!id) return;
                    await deleteEntry(String(id));
                    notifyOutbox({ action: 'remove', id: String(id) });
                };

                const clearUser = async (userId = null) => {
                    clearRetryTimer();
                    if (!userId) {
                        await clearEntries(null);
                    } else {
                        await clearEntries((item) => !item || !item.userId || String(item.userId) === String(userId) || String(item.userId).startsWith('anon_'));
                    }
                    notifyOutbox({ action: 'clear', userId: userId || null });
                };

                const clearAll = async () => {
                    clearRetryTimer();
                    await clearEntries(null);
                    notifyOutbox({ action: 'clear', userId: null });
                };

                const scheduleRetry = (delayMs, options) => {
                    clearRetryTimer();
                    const clamped = Math.max(500, Math.min(OUTBOX_MAX_BACKOFF_MS, Number(delayMs) || OUTBOX_BASE_BACKOFF_MS));
                    retryTimer = setTimeout(() => {
                        retryTimer = null;
                        if (!isOfflineNow()) {
                            flush({ ...options, force: false }).catch(() => {});
                        }
                    }, clamped);
                };

                const runFlush = async (options = {}) => {
                    const force = Boolean(options.force);
                    const handlers = { ...defaultHandlers, ...(options.handlers || {}) };
                    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
                    const currentUserId = options.userId || (typeof window !== 'undefined' ? window.cloudLibrary?.session?.user?.id : null) || null;
                    const hasSession = Boolean(options.ignoreSessionCheck || (typeof window !== 'undefined' && window.cloudLibrary?.session?.user?.id));

                    if (isOfflineNow() && !options.allowWhenOffline) {
                        return { replayed: 0, failed: 0, remaining: await count(currentUserId), replayedTypes: [] };
                    }

                    const all = await readAllEntries();
                    const now = Date.now();
                    const eligible = all.filter((item) => {
                        if (!item || !item.type) return false;
                        if (item.type !== 'recommendationEvent') {
                            if (!hasSession) return false;
                            if (currentUserId && item.userId && String(item.userId) !== String(currentUserId)) return false;
                        }
                        if (!force && item.nextRetryAt && item.nextRetryAt > now) return false;
                        return true;
                    });

                    if (eligible.length === 0) {
                        return { replayed: 0, failed: 0, remaining: all.length, replayedTypes: [] };
                    }

                    clearRetryTimer();
                    let replayed = 0;
                    let failed = 0;
                    let earliestRetryAt = Infinity;
                    const replayedTypes = [];

                    const emitStatus = (msg) => {
                        if (onProgress) {
                            try { onProgress({ message: msg, replayed, failed, total: eligible.length }); } catch (_) {}
                        } else if (typeof window !== 'undefined' && window.cloudLibrary && typeof window.cloudLibrary.setStatus === 'function') {
                            window.cloudLibrary.setStatus(msg);
                        }
                    };

                    emitStatus(`Syncing ${eligible.length} offline ${eligible.length === 1 ? 'change' : 'changes'}...`);

                    for (const item of eligible) {
                        if (isOfflineNow() && !options.allowWhenOffline) {
                            break;
                        }
                        const handler = handlers[item.type];
                        if (typeof handler !== 'function') {
                            failed += 1;
                            continue;
                        }
                        try {
                            await handler(item.payload, item);
                            await deleteEntry(item.id);
                            replayed += 1;
                            replayedTypes.push(item.type);
                            if (eligible.length > 1) {
                                emitStatus(`Syncing offline activity (${replayed}/${eligible.length})...`);
                            }
                        } catch (err) {
                            failed += 1;
                            const nextAttempts = (Number(item.attempts) || 0) + 1;
                            const backoffMs = computeBackoffMs(nextAttempts);
                            const nextRetryAt = Date.now() + backoffMs;
                            if (nextRetryAt < earliestRetryAt) earliestRetryAt = nextRetryAt;
                            const updated = {
                                ...item,
                                attempts: nextAttempts,
                                nextRetryAt,
                                updatedAt: Date.now(),
                                lastError: err && err.message ? String(err.message) : String(err || 'Replay failed')
                            };
                            await putEntry(updated, null).catch(() => {});
                        }
                    }

                    const remainingList = await readAllEntries();
                    const remaining = currentUserId
                        ? remainingList.filter((item) => matchesUser(item, currentUserId)).length
                        : remainingList.length;

                    if (failed > 0) {
                        emitStatus(
                            replayed > 0
                                ? `Synced ${replayed} offline ${replayed === 1 ? 'change' : 'changes'}; ${remaining} pending retry.`
                                : `${remaining} offline ${remaining === 1 ? 'change' : 'changes'} pending retry.`
                        );
                        if (!options.disableRetryTimer && !isOfflineNow() && Number.isFinite(earliestRetryAt)) {
                            scheduleRetry(Math.max(500, earliestRetryAt - Date.now()), options);
                        }
                    } else if (replayed > 0) {
                        emitStatus(`Synced ${replayed} offline ${replayed === 1 ? 'change' : 'changes'} to D'Verse Cloud.`);
                    }

                    const result = { replayed, failed, remaining, replayedTypes };
                    notifyOutbox({ action: 'flush', result });
                    return result;
                };

                const flush = (options = {}) => {
                    if (activeFlush) {
                        pendingFlushAfterActive = true;
                        return activeFlush;
                    }
                    activeFlush = (async () => {
                        let aggregate = { replayed: 0, failed: 0, remaining: 0, replayedTypes: [] };
                        try {
                            let res = await runFlush(options);
                            aggregate = { ...res };
                            if (pendingFlushAfterActive && !isOfflineNow()) {
                                pendingFlushAfterActive = false;
                                const followUp = await runFlush(options);
                                aggregate = {
                                    replayed: aggregate.replayed + followUp.replayed,
                                    failed: aggregate.failed + followUp.failed,
                                    remaining: followUp.remaining,
                                    replayedTypes: [...aggregate.replayedTypes, ...followUp.replayedTypes]
                                };
                            }
                            return aggregate;
                        } finally {
                            activeFlush = null;
                            pendingFlushAfterActive = false;
                        }
                    })();
                    return activeFlush;
                };

                return {
                    enqueue,
                    list,
                    count,
                    hasPending,
                    remove,
                    clearUser,
                    clearAll,
                    flush,
                    computeBackoffMs,
                    onChange: (listener) => {
                        if (typeof listener !== 'function') return () => {};
                        outboxListeners.add(listener);
                        return () => outboxListeners.delete(listener);
                    },
                    _storageKey: OUTBOX_LS_KEY
                };
            })();

            offlineStore.outbox = offlineOutbox;
            return offlineStore;
        })();

        window.offlineStore = offlineStore;
        window.offlineOutbox = offlineStore.outbox;

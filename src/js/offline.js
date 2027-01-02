        // ============================================
        // OFFLINE DOWNLOADS (IndexedDB + WebCrypto)
        // ============================================
        // Saved tracks are encrypted with AES-GCM before they touch disk. The key is
        // generated as a NON-EXTRACTABLE CryptoKey, so the raw bytes sitting in
        // IndexedDB are useless outside of this origin — only D'Tunes can play them.
        const offlineStore = (() => {
            const DB_NAME = 'dtunes-offline';
            const DB_VERSION = 3;
            const TRACK_STORE = 'tracks';
            const META_STORE = 'meta';
            const ARTWORK_STORE = 'artwork';
            const LYRICS_STORE = 'lyrics';
            const OUTBOX_STORE = 'outbox';
            const OUTBOX_FALLBACK_KEY = 'dtunes_cloud_outbox_v1';
            const OUTBOX_MAX_ENTRIES = 500;
            const MASTER_KEY_ID = 'master-key';
            const META_PREFIX = 'meta:';
            const AUDIO_MIME = 'audio/mp4';
            const IV_BYTES = 12;
            const MAX_TRACK_BYTES = 200 * 1024 * 1024;
            const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
            const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
            const MAX_AUDIO_BLOB_URLS = 3;
            const MAX_ARTWORK_BLOB_URLS = 30;
            const QUOTA_HEADROOM_BYTES = 50 * 1024 * 1024;

            const memoryTracks = new Map();
            const memoryMeta = new Map();
            const memoryArtwork = new Map();
            const memoryLyrics = new Map();
            const blobUrls = new Map();
            const artworkBlobUrls = new Map();
            const pinnedAudioIds = new Set();
            const pinnedArtworkIds = new Set();
            const inFlight = new Map();
            const progress = new Map();
            const listeners = new Set();
            const progressListeners = new Set();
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
                if (song === null || song === undefined || song === '') return null;
                if (typeof song === 'string' || typeof song === 'number') {
                    const str = String(song).trim();
                    return str ? str : null;
                }
                const raw = song.saavn_id || song.id || song.songid || null;
                return raw === null || raw === undefined || raw === '' ? null : String(raw);
            };

            const isNativeDownloaded = (key) => Boolean(
                key
                && typeof window !== 'undefined'
                && typeof window.dtunesIsOfflineTrack === 'function'
                && window.dtunesIsOfflineTrack(key)
            );

            const getNativePlayUrl = (key) => {
                if (!isNativeDownloaded(key)) return null;
                if (typeof window !== 'undefined' && typeof window.dtunesOfflineUrl === 'function') {
                    return window.dtunesOfflineUrl(key);
                }
                return `dtunes-media://track/${encodeURIComponent(String(key))}`;
            };

            const listNativeMeta = () => {
                if (typeof window === 'undefined' || typeof window.dtunesOfflineList !== 'function') return [];
                try {
                    const rawList = window.dtunesOfflineList() || [];
                    if (!Array.isArray(rawList)) return [];
                    return rawList
                        .map((item) => {
                            const id = songId(item);
                            if (!id) return null;
                            return {
                                ...item,
                                id,
                                name: item.name || item.title || 'Unknown',
                                title: item.title || item.name || 'Unknown',
                                artist: item.artist || 'Unknown Artist',
                                img: item.img || item.image || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : ''),
                                duration: Number(item.duration) || 0,
                                size: Number(item.size || item.bytes) || 0,
                                savedAt: item.savedAt || item.saved_at || '',
                                url: (typeof window.dtunesOfflineUrl === 'function')
                                    ? window.dtunesOfflineUrl(id)
                                    : `dtunes-media://track/${encodeURIComponent(id)}`,
                                isOffline: true,
                                source: item.source || 'desktop-offline'
                            };
                        })
                        .filter(Boolean);
                } catch (_) {
                    return [];
                }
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
                        if (!db.objectStoreNames.contains(ARTWORK_STORE)) db.createObjectStore(ARTWORK_STORE, { keyPath: 'id' });
                        if (!db.objectStoreNames.contains(LYRICS_STORE)) db.createObjectStore(LYRICS_STORE, { keyPath: 'id' });
                        if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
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

            const readArtwork = async (id) => {
                const db = await openDb();
                if (!db) return memoryArtwork.get(id) || null;
                if (!db.objectStoreNames.contains(ARTWORK_STORE)) return memoryArtwork.get(id) || null;
                const tx = db.transaction(ARTWORK_STORE, 'readonly');
                return requestToPromise(tx.objectStore(ARTWORK_STORE).get(id));
            };

            const writeArtwork = async (record) => {
                const db = await openDb();
                if (!db || !db.objectStoreNames.contains(ARTWORK_STORE)) { memoryArtwork.set(record.id, record); return; }
                const tx = db.transaction(ARTWORK_STORE, 'readwrite');
                tx.objectStore(ARTWORK_STORE).put(record);
                await txDone(tx);
            };

            const deleteArtworkRecord = async (id) => {
                const db = await openDb();
                if (!db || !db.objectStoreNames.contains(ARTWORK_STORE)) { memoryArtwork.delete(id); return; }
                const tx = db.transaction(ARTWORK_STORE, 'readwrite');
                tx.objectStore(ARTWORK_STORE).delete(id);
                await txDone(tx);
            };

            const readLyrics = async (id) => {
                const db = await openDb();
                if (!db || !db.objectStoreNames.contains(LYRICS_STORE)) return memoryLyrics.get(id) || null;
                const tx = db.transaction(LYRICS_STORE, 'readonly');
                return requestToPromise(tx.objectStore(LYRICS_STORE).get(id));
            };

            const writeLyrics = async (record) => {
                const db = await openDb();
                if (!db || !db.objectStoreNames.contains(LYRICS_STORE)) { memoryLyrics.set(record.id, record); return; }
                const tx = db.transaction(LYRICS_STORE, 'readwrite');
                tx.objectStore(LYRICS_STORE).put(record);
                await txDone(tx);
            };

            const deleteLyricsRecord = async (id) => {
                const db = await openDb();
                if (!db || !db.objectStoreNames.contains(LYRICS_STORE)) { memoryLyrics.delete(id); return; }
                const tx = db.transaction(LYRICS_STORE, 'readwrite');
                tx.objectStore(LYRICS_STORE).delete(id);
                await txDone(tx);
            };

            const deleteTrackBundle = async (id) => {
                const db = await openDb();
                if (!db) {
                    memoryTracks.delete(id);
                    memoryMeta.delete(metaKey(id));
                    memoryArtwork.delete(id);
                    memoryLyrics.delete(id);
                    return;
                }
                const storeNames = [TRACK_STORE, META_STORE];
                if (db.objectStoreNames.contains(ARTWORK_STORE)) storeNames.push(ARTWORK_STORE);
                if (db.objectStoreNames.contains(LYRICS_STORE)) storeNames.push(LYRICS_STORE);
                const tx = db.transaction(storeNames, 'readwrite');
                tx.objectStore(TRACK_STORE).delete(id);
                tx.objectStore(META_STORE).delete(metaKey(id));
                if (storeNames.includes(ARTWORK_STORE)) tx.objectStore(ARTWORK_STORE).delete(id);
                if (storeNames.includes(LYRICS_STORE)) tx.objectStore(LYRICS_STORE).delete(id);
                await txDone(tx);
            };

            const clearRecords = async () => {
                const db = await openDb();
                if (!db) {
                    memoryTracks.clear();
                    memoryMeta.clear();
                    memoryArtwork.clear();
                    memoryLyrics.clear();
                    return;
                }
                const storeNames = [TRACK_STORE, META_STORE];
                if (db.objectStoreNames.contains(ARTWORK_STORE)) storeNames.push(ARTWORK_STORE);
                if (db.objectStoreNames.contains(LYRICS_STORE)) storeNames.push(LYRICS_STORE);
                const tx = db.transaction(storeNames, 'readwrite');
                storeNames.forEach((name) => tx.objectStore(name).clear());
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

            const notify = (detail = null) => {
                const event = {
                    type: (detail && detail.type) || 'inventory',
                    trackId: detail && detail.trackId !== undefined ? detail.trackId : null,
                    progress: detail && detail.progress !== undefined ? detail.progress : null
                };
                listeners.forEach((listener) => {
                    try { listener(offlineStore, event); } catch (_) {}
                });
                if (event.type === 'progress') {
                    progressListeners.forEach((listener) => {
                        try { listener(offlineStore, event); } catch (_) {}
                    });
                }
            };

            const detectAudioMime = (data) => {
                if (!data) return AUDIO_MIME;
                const bytes = data instanceof Uint8Array
                    ? data
                    : (data instanceof ArrayBuffer
                        ? new Uint8Array(data)
                        : (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null));
                if (!bytes || bytes.length < 8) return AUDIO_MIME;
                const ascii = (start, end) => {
                    let out = '';
                    for (let i = start; i < end; i += 1) out += String.fromCharCode(bytes[i]);
                    return out;
                };
                if (bytes.length >= 12 && ascii(4, 8) === 'ftyp') {
                    return 'audio/mp4';
                }
                if (ascii(0, 3) === 'ID3' || (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0)) {
                    return 'audio/mpeg';
                }
                if (ascii(0, 4) === 'OggS') {
                    return 'audio/ogg';
                }
                if (ascii(0, 4) === 'fLaC') {
                    return 'audio/flac';
                }
                return AUDIO_MIME;
            };

            const isQuotaExceededError = (err) => {
                if (!err) return false;
                if (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
                if (err.code === 22 || err.code === 1014) return true;
                return /quota/i.test(String(err.message || ''));
            };

            const COALESCE_GROUPS = {
                setLiked: 'like',
                setLibrary: 'library',
                setSavedAlbum: 'savedAlbum',
                setFollowedArtist: 'followedArtist',
                savePlaylist: 'playlist',
                deletePlaylist: 'playlist'
            };

            let outboxSeq = Date.now();
            const nextOutboxSeq = () => {
                const now = Date.now();
                outboxSeq = now > outboxSeq ? now : outboxSeq + 1;
                return outboxSeq;
            };

            const readFallbackOutbox = () => {
                try {
                    if (typeof localStorage === 'undefined') return [];
                    const raw = localStorage.getItem(OUTBOX_FALLBACK_KEY);
                    if (!raw) return [];
                    const parsed = JSON.parse(raw);
                    return Array.isArray(parsed) ? parsed : [];
                } catch (_) {
                    return [];
                }
            };

            const writeFallbackOutbox = (items) => {
                try {
                    if (typeof localStorage === 'undefined') return;
                    const bounded = Array.isArray(items) ? items.slice(-OUTBOX_MAX_ENTRIES) : [];
                    localStorage.setItem(OUTBOX_FALLBACK_KEY, JSON.stringify(bounded));
                } catch (_) {}
            };

            const readAllOutboxRecords = async () => {
                const db = await openDb();
                if (!db || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                    return readFallbackOutbox();
                }
                const tx = db.transaction(OUTBOX_STORE, 'readonly');
                const rows = await requestToPromise(tx.objectStore(OUTBOX_STORE).getAll());
                return Array.isArray(rows) ? rows : [];
            };

            const outbox = {
                enqueue: async (entry = {}) => {
                    const userId = String(entry.userId || '').trim();
                    const type = String(entry.type || '').trim();
                    if (!userId || !type) return null;
                    const coalesceGroup = COALESCE_GROUPS[type] || null;
                    const entityKey = entry.entityKey !== undefined && entry.entityKey !== null
                        ? String(entry.entityKey).trim()
                        : null;
                    const seq = nextOutboxSeq();
                    const id = entry.id || `${seq}_${Math.random().toString(16).slice(2, 10)}`;
                    const record = {
                        id,
                        seq,
                        userId,
                        type,
                        coalesceGroup,
                        entityKey,
                        payload: entry.payload || {},
                        createdAt: entry.createdAt || new Date().toISOString()
                    };

                    const db = await openDb();
                    if (!db || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        let list = readFallbackOutbox();
                        if (coalesceGroup && entityKey) {
                            list = list.filter((item) => !(
                                item && item.userId === userId && item.coalesceGroup === coalesceGroup && item.entityKey === entityKey
                            ));
                        }
                        list.push(record);
                        writeFallbackOutbox(list);
                        return record;
                    }

                    const existing = await readAllOutboxRecords();
                    const idsToDelete = [];
                    if (coalesceGroup && entityKey) {
                        for (const item of existing) {
                            if (item && item.userId === userId && item.coalesceGroup === coalesceGroup && item.entityKey === entityKey) {
                                idsToDelete.push(item.id);
                            }
                        }
                    }
                    const remainingCount = existing.length - idsToDelete.length;
                    if (remainingCount >= OUTBOX_MAX_ENTRIES) {
                        const overflow = existing
                            .filter((item) => item && !idsToDelete.includes(item.id))
                            .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
                            .slice(0, (remainingCount - OUTBOX_MAX_ENTRIES) + 1);
                        for (const old of overflow) idsToDelete.push(old.id);
                    }

                    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
                    const store = tx.objectStore(OUTBOX_STORE);
                    for (const delId of idsToDelete) store.delete(delId);
                    store.put(record);
                    await txDone(tx);
                    return record;
                },
                list: async (userId) => {
                    const uid = String(userId || '').trim();
                    if (!uid) return [];
                    const all = await readAllOutboxRecords();
                    return all
                        .filter((item) => item && item.userId === uid)
                        .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
                },
                remove: async (id) => {
                    if (!id) return;
                    const db = await openDb();
                    if (!db || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        const list = readFallbackOutbox().filter((item) => item && item.id !== id);
                        writeFallbackOutbox(list);
                        return;
                    }
                    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
                    tx.objectStore(OUTBOX_STORE).delete(id);
                    await txDone(tx);
                },
                clearUser: async (userId) => {
                    const uid = String(userId || '').trim();
                    if (!uid) return;
                    const db = await openDb();
                    if (!db || !db.objectStoreNames.contains(OUTBOX_STORE)) {
                        const list = readFallbackOutbox().filter((item) => item && item.userId !== uid);
                        writeFallbackOutbox(list);
                        return;
                    }
                    const all = await readAllOutboxRecords();
                    const toRemove = all.filter((item) => item && item.userId === uid);
                    if (!toRemove.length) return;
                    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
                    const store = tx.objectStore(OUTBOX_STORE);
                    for (const item of toRemove) store.delete(item.id);
                    await txDone(tx);
                },
                count: async (userId) => {
                    const items = await outbox.list(userId);
                    return items.length;
                }
            };

            const metaFromSong = (song, size, savedAt, mime = AUDIO_MIME) => {
                const albumObj = song && song.album && typeof song.album === 'object' ? song.album : null;
                const albumName = albumObj ? String(albumObj.name || albumObj.title || '').trim() : String(song?.album || '').trim();
                const albumId = String(albumObj?.id || song?.albumId || song?.album_id || '').trim();
                const artistIds = [];
                const pushArtistId = (val) => {
                    const clean = String(val || '').trim();
                    if (clean && !artistIds.includes(clean)) artistIds.push(clean);
                };
                if (Array.isArray(song?.artistIds)) song.artistIds.forEach(pushArtistId);
                if (Array.isArray(song?.artists?.primary)) song.artists.primary.forEach((a) => pushArtistId(a?.id || a?.artist_id));
                const rawPrimaryIds = song?.primaryArtistsId || song?.primary_artists_id || '';
                if (typeof rawPrimaryIds === 'string' && rawPrimaryIds.trim()) {
                    rawPrimaryIds.split(',').forEach(pushArtistId);
                }
                pushArtistId(song?.artistId || song?.artist_id);
                const artistId = artistIds[0] || '';
                const rawYear = song?.year !== undefined && song?.year !== null ? String(song.year).trim() : '';
                const rawLang = typeof song?.language === 'string' ? song.language.trim() : '';
                return {
                    id: songId(song),
                    name: song.name || song.title || 'Unknown',
                    artist: song.artist || song.primary_artists || 'Unknown Artist',
                    album: albumName,
                    albumId,
                    artistId,
                    artistIds,
                    language: rawLang,
                    year: rawYear,
                    img: song.img || song.image || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : ''),
                    duration: Number(song.duration) || 0,
                    quality: song.quality || (typeof state !== 'undefined' && state ? state.quality : 'high') || 'high',
                    size: Number(size) || 0,
                    mime: mime || AUDIO_MIME,
                    savedAt,
                    source: 'offline'
                };
            };

            const touchLruEntry = (map, key, value) => {
                map.delete(key);
                map.set(key, value);
            };

            const evictLruEntries = (map, maxEntries, pinnedSet, releaseFn, protectedKey = null) => {
                if (map.size < maxEntries) return;
                for (const candidateKey of Array.from(map.keys())) {
                    if (map.size < maxEntries) break;
                    if (candidateKey === protectedKey || pinnedSet.has(candidateKey)) continue;
                    releaseFn(candidateKey);
                }
            };

            const blobUrlFor = (id, bytes, mime) => {
                if (blobUrls.has(id)) {
                    const existing = blobUrls.get(id);
                    touchLruEntry(blobUrls, id, existing);
                    return existing;
                }
                if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
                evictLruEntries(blobUrls, MAX_AUDIO_BLOB_URLS, pinnedAudioIds, releaseUrl, id);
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

            const releaseArtworkUrl = (id) => {
                const key = songId(id);
                if (!key) return;
                const url = artworkBlobUrls.get(key);
                if (!url) return;
                if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                    try { URL.revokeObjectURL(url); } catch (_) {}
                }
                artworkBlobUrls.delete(key);
            };

            const setPinnedAudioIds = (ids = []) => {
                pinnedAudioIds.clear();
                (Array.isArray(ids) ? ids : [ids]).forEach((item) => {
                    const key = songId(item);
                    if (key) pinnedAudioIds.add(key);
                });
                if (blobUrls.size > MAX_AUDIO_BLOB_URLS) {
                    evictLruEntries(blobUrls, MAX_AUDIO_BLOB_URLS + 1, pinnedAudioIds, releaseUrl);
                }
            };

            const setPinnedArtworkIds = (ids = []) => {
                pinnedArtworkIds.clear();
                (Array.isArray(ids) ? ids : [ids]).forEach((item) => {
                    const key = songId(item);
                    if (key) pinnedArtworkIds.add(key);
                });
                if (artworkBlobUrls.size > MAX_ARTWORK_BLOB_URLS) {
                    evictLruEntries(artworkBlobUrls, MAX_ARTWORK_BLOB_URLS + 1, pinnedArtworkIds, releaseArtworkUrl);
                }
            };

            const setPinnedTracks = ({ activeId = null, preloadedId = null } = {}) => {
                setPinnedAudioIds([activeId, preloadedId].filter(Boolean));
                setPinnedArtworkIds([activeId].filter(Boolean));
            };

            const extractRemoteArtworkUrl = (song) => {
                if (!song || typeof song !== 'object') return null;
                const candidates = [song.img, song.image];
                for (const c of candidates) {
                    if (typeof c === 'string' && /^https?:\/\//i.test(c.trim())) {
                        return c.trim().replace(/^http:\/\//i, 'https://');
                    }
                    if (Array.isArray(c) && c.length > 0) {
                        const last = c[c.length - 1];
                        const u = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
                        if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) {
                            return u.trim().replace(/^http:\/\//i, 'https://');
                        }
                    }
                }
                return null;
            };

            const fetchArtworkBestEffort = async (song, controller) => {
                try {
                    const artUrl = extractRemoteArtworkUrl(song);
                    if (!artUrl || typeof fetch !== 'function') return null;
                    const res = await fetch(artUrl, { mode: 'cors', credentials: 'omit', signal: controller?.signal });
                    if (!res || !res.ok) return null;
                    const contentType = res.headers && typeof res.headers.get === 'function'
                        ? String(res.headers.get('content-type') || '').trim().toLowerCase()
                        : '';
                    if (!contentType.startsWith('image/')) return null;
                    const declaredLen = res.headers && typeof res.headers.get === 'function'
                        ? Number(res.headers.get('content-length') || 0)
                        : 0;
                    if (declaredLen > MAX_ARTWORK_BYTES) return null;
                    const buf = await res.arrayBuffer();
                    if (!buf || buf.byteLength <= 0 || buf.byteLength > MAX_ARTWORK_BYTES) return null;
                    return { bytes: buf, mime: contentType.split(';')[0] || 'image/jpeg' };
                } catch (_) {
                    return null;
                }
            };

            const normalizeLyricsRecord = (lyrics) => {
                if (!lyrics || typeof lyrics !== 'object') return null;
                const syncedLyrics = typeof lyrics.syncedLyrics === 'string' && lyrics.syncedLyrics.trim() ? lyrics.syncedLyrics : null;
                const plainLyrics = typeof lyrics.plainLyrics === 'string' && lyrics.plainLyrics.trim() ? lyrics.plainLyrics : null;
                const instrumental = Boolean(lyrics.instrumental);
                if (!syncedLyrics && !plainLyrics && !instrumental) return null;
                const parsedLines = Array.isArray(lyrics.parsedLines) ? lyrics.parsedLines : null;
                return {
                    track: typeof lyrics.track === 'string' ? lyrics.track : '',
                    artist: typeof lyrics.artist === 'string' ? lyrics.artist : '',
                    syncedLyrics,
                    plainLyrics,
                    instrumental,
                    parsedLines
                };
            };

            const fetchLyricsBestEffort = async (song) => {
                try {
                    if (song && song.lyrics) {
                        const normalized = normalizeLyricsRecord(song.lyrics);
                        if (normalized) return normalized;
                    }
                    const lm = (typeof lyricsManager !== 'undefined' && lyricsManager)
                        || (typeof window !== 'undefined' && window.lyricsManager)
                        || null;
                    if (!lm) return null;
                    if (typeof lm.getCachedLyrics === 'function') {
                        const cached = normalizeLyricsRecord(lm.getCachedLyrics(song));
                        if (cached) return cached;
                    }
                    if (typeof lm.fetchLyricsData === 'function') {
                        return normalizeLyricsRecord(await lm.fetchLyricsData(song));
                    }
                    return null;
                } catch (_) {
                    return null;
                }
            };

            const getArtworkUrl = async (id) => {
                const key = songId(id);
                if (!key) return null;
                if (artworkBlobUrls.has(key)) {
                    const existing = artworkBlobUrls.get(key);
                    touchLruEntry(artworkBlobUrls, key, existing);
                    return existing;
                }
                const record = await readArtwork(key).catch(() => null);
                if (!record || !record.bytes) return null;
                if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
                evictLruEntries(artworkBlobUrls, MAX_ARTWORK_BLOB_URLS, pinnedArtworkIds, releaseArtworkUrl, key);
                const url = URL.createObjectURL(new Blob([record.bytes], { type: record.mime || 'image/jpeg' }));
                artworkBlobUrls.set(key, url);
                return url;
            };

            const getLyrics = async (id) => {
                const key = songId(id);
                if (!key) return null;
                const record = await readLyrics(key).catch(() => null);
                return record && record.lyrics ? record.lyrics : null;
            };

            const saveLyrics = async (id, lyrics) => {
                const key = songId(id);
                const normalized = normalizeLyricsRecord(lyrics);
                if (!key || !normalized) return false;
                await writeLyrics({ id: key, lyrics: normalized, savedAt: new Date().toISOString() });
                return true;
            };

            const STREAM_PROXY_PREFIX = '/api/catalog/stream-proxy';

            const isProxyUrl = (candidate) => {
                const str = String(candidate || '').trim();
                return str.startsWith(`${STREAM_PROXY_PREFIX}?`) || str === STREAM_PROXY_PREFIX || str.startsWith(`${STREAM_PROXY_PREFIX}/`);
            };

            const isValidDownloadUrl = (candidate) => {
                const str = String(candidate || '').trim();
                if (!str) return false;
                return /^https?:/i.test(str) || isProxyUrl(str);
            };

            const buildProxyUrl = (url) => `${STREAM_PROXY_PREFIX}?url=${encodeURIComponent(String(url))}`;

            const parseContentRange = (headerValue) => {
                if (typeof headerValue !== 'string' || !headerValue.trim()) {
                    throw new Error('Partial response is missing Content-Range header.');
                }
                const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(headerValue.trim());
                if (!match) {
                    throw new Error('Partial response returned a malformed Content-Range header.');
                }
                if (match[3] === '*') {
                    throw new Error('Partial response has an unknown total track size.');
                }
                const start = Number.parseInt(match[1], 10);
                const end = Number.parseInt(match[2], 10);
                const total = Number.parseInt(match[3], 10);
                if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total) || start < 0 || end < start || total <= 0 || end >= total) {
                    throw new Error('Partial response returned an invalid Content-Range bounds.');
                }
                if (total > MAX_TRACK_BYTES) {
                    throw new Error('This track is too large to store offline.');
                }
                return { start, end, total };
            };

            const fetchWithProxyFallback = async (sourceUrl, controller) => {
                if (isProxyUrl(sourceUrl)) {
                    const res = await fetch(sourceUrl, { credentials: 'same-origin', signal: controller.signal });
                    if (!res || !res.ok) {
                        throw new Error(`Download failed (HTTP ${res && res.status ? res.status : 'network error'}).`);
                    }
                    return { response: res, activeUrl: sourceUrl, usingProxy: true };
                }

                let directErr = null;
                let directStatus = null;
                try {
                    const directRes = await fetch(sourceUrl, { mode: 'cors', credentials: 'omit', signal: controller.signal });
                    if (directRes && directRes.ok) {
                        return { response: directRes, activeUrl: sourceUrl, usingProxy: false };
                    }
                    directStatus = directRes && directRes.status ? directRes.status : null;
                } catch (err) {
                    if (controller.signal.aborted || (err && err.name === 'AbortError')) throw abortError();
                    directErr = err;
                }

                if (controller.signal.aborted) throw abortError();

                const proxyUrl = buildProxyUrl(sourceUrl);
                let proxyRes = null;
                try {
                    proxyRes = await fetch(proxyUrl, { credentials: 'same-origin', signal: controller.signal });
                } catch (proxyErr) {
                    if (controller.signal.aborted || (proxyErr && proxyErr.name === 'AbortError')) throw abortError();
                    if (directStatus) {
                        throw new Error(`Download failed (HTTP ${directStatus}).`);
                    }
                    throw proxyErr || directErr || new Error('Download failed (network error).');
                }

                if (!proxyRes || !proxyRes.ok) {
                    const status = (proxyRes && proxyRes.status) || directStatus || 'network error';
                    throw new Error(`Download failed (HTTP ${status}).`);
                }
                return { response: proxyRes, activeUrl: proxyUrl, usingProxy: true };
            };

            const readBody = async (response, id, controller, options = {}) => {
                const baseOffset = Number(options.baseOffset) || 0;
                const totalBytes = Number(options.totalBytes) || 0;
                const finalizeStatus = options.finalizeStatus !== false;
                const declared = Number(response && response.headers && typeof response.headers.get === 'function'
                    ? response.headers.get('content-length')
                    : 0) || 0;
                const progressTotal = totalBytes || (baseOffset + declared);
                const stream = response && response.body && typeof response.body.getReader === 'function' ? response.body : null;
                if (!stream) {
                    if (controller.signal.aborted) throw abortError();
                    const buffer = await response.arrayBuffer();
                    if (controller.signal.aborted) throw abortError();
                    const totalReceived = baseOffset + Number(buffer.byteLength);
                    if (totalReceived > MAX_TRACK_BYTES) throw new Error('This track is too large to store offline.');
                    setProgress(id, {
                        received: totalReceived,
                        total: progressTotal || totalReceived,
                        status: finalizeStatus ? 'encrypting' : 'downloading'
                    });
                    notify({ type: 'progress', trackId: id, progress: progress.get(id) || null });
                    return new Uint8Array(buffer);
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
                    const view = value instanceof Uint8Array
                        ? value
                        : new Uint8Array(value.buffer, value.byteOffset || 0, value.byteLength);
                    chunks.push(view);
                    received += view.byteLength;
                    const totalReceived = baseOffset + received;
                    if (totalReceived > MAX_TRACK_BYTES) {
                        try { await reader.cancel(); } catch (_) {}
                        throw new Error('This track is too large to store offline.');
                    }
                    setProgress(id, { received: totalReceived, total: progressTotal, status: 'downloading' });
                    const now = Date.now();
                    if (now - lastNotifyAt >= NOTIFY_THROTTLE_MS || (progressTotal > 0 && totalReceived >= progressTotal)) {
                        lastNotifyAt = now;
                        notify({ type: 'progress', trackId: id, progress: progress.get(id) || null });
                    }
                }
                abortCheck();
                const merged = new Uint8Array(received);
                let offset = 0;
                for (const chunk of chunks) {
                    merged.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                const totalReceived = baseOffset + received;
                setProgress(id, {
                    received: totalReceived,
                    total: progressTotal || totalReceived,
                    status: finalizeStatus ? 'encrypting' : 'downloading'
                });
                notify({ type: 'progress', trackId: id, progress: progress.get(id) || null });
                return merged;
            };

            const downloadFullAudio = async (sourceUrl, id, controller) => {
                const { response, activeUrl, usingProxy } = await fetchWithProxyFallback(sourceUrl, controller);

                if (response.status !== 206) {
                    const bytes = await readBody(response, id, controller, {
                        baseOffset: 0,
                        totalBytes: 0,
                        finalizeStatus: true
                    });
                    return bytes.buffer;
                }

                const contentRangeHeader = response.headers && typeof response.headers.get === 'function'
                    ? response.headers.get('content-range')
                    : null;
                const firstRange = parseContentRange(contentRangeHeader);
                if (firstRange.start !== 0) {
                    throw new Error('Initial partial response did not start at byte 0.');
                }
                const total = firstRange.total;
                const etag = response.headers && typeof response.headers.get === 'function'
                    ? response.headers.get('etag')
                    : null;

                const segments = [];
                const firstChunk = await readBody(response, id, controller, {
                    baseOffset: 0,
                    totalBytes: total,
                    finalizeStatus: false
                });
                if (firstChunk.byteLength <= 0) {
                    throw new Error('Partial response returned an empty chunk.');
                }
                segments.push(firstChunk);
                let nextOffset = firstChunk.byteLength;

                while (nextOffset < total) {
                    if (controller.signal.aborted) throw abortError();
                    const headers = { Range: `bytes=${nextOffset}-` };
                    if (etag) headers['If-Range'] = etag;
                    const fetchOpts = usingProxy
                        ? { credentials: 'same-origin', headers, signal: controller.signal }
                        : { mode: 'cors', credentials: 'omit', headers, signal: controller.signal };

                    let chunkRes;
                    try {
                        chunkRes = await fetch(activeUrl, fetchOpts);
                    } catch (err) {
                        if (controller.signal.aborted || (err && err.name === 'AbortError')) throw abortError();
                        throw err;
                    }

                    if (!chunkRes || chunkRes.status !== 206) {
                        throw new Error(`Chunked download failed (HTTP ${chunkRes && chunkRes.status ? chunkRes.status : 'network error'}).`);
                    }

                    const chunkRangeHeader = chunkRes.headers && typeof chunkRes.headers.get === 'function'
                        ? chunkRes.headers.get('content-range')
                        : null;
                    const chunkRange = parseContentRange(chunkRangeHeader);
                    if (chunkRange.start !== nextOffset || chunkRange.total !== total) {
                        throw new Error('Partial response returned mismatched byte range.');
                    }

                    const chunkBytes = await readBody(chunkRes, id, controller, {
                        baseOffset: nextOffset,
                        totalBytes: total,
                        finalizeStatus: false
                    });
                    if (chunkBytes.byteLength <= 0) {
                        throw new Error('Partial response returned zero new bytes.');
                    }
                    if (nextOffset + chunkBytes.byteLength > total || nextOffset + chunkBytes.byteLength > MAX_TRACK_BYTES) {
                        throw new Error('Partial response exceeded declared track size.');
                    }
                    segments.push(chunkBytes);
                    nextOffset += chunkBytes.byteLength;
                }

                if (controller.signal.aborted) throw abortError();
                const merged = new Uint8Array(nextOffset);
                let offset = 0;
                for (const segment of segments) {
                    merged.set(segment, offset);
                    offset += segment.byteLength;
                }
                setProgress(id, { received: nextOffset, total, status: 'encrypting' });
                notify({ type: 'progress', trackId: id, progress: progress.get(id) || null });
                return merged.buffer;
            };

            const getMeta = async (id) => (await readMeta(metaKey(id))) || null;

            const download = (song) => {
                const id = songId(song);
                if (!id) return Promise.reject(new Error('This track is missing an id, so it cannot be saved offline.'));
                if (downloadedIds.has(id)) return Promise.resolve(getMeta(id));
                if (inFlight.has(id)) return inFlight.get(id).promise;

                const sourceUrl = song.url || song.streamUrl || (Array.isArray(song.downloadUrl) ? song.downloadUrl[song.downloadUrl.length - 1]?.url : null);
                if (!sourceUrl || !isValidDownloadUrl(sourceUrl)) {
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
                notify({ type: 'progress', trackId: id, progress: progress.get(id) || null });

                const checkStorageHeadroom = async (incomingBytes = 0) => {
                    const currentOfflineBytes = offlineStore.usage().bytes;
                    if (currentOfflineBytes + incomingBytes > MAX_TOTAL_BYTES) {
                        throw new Error('Offline storage is full. Remove a few downloads and try again.');
                    }
                    const estimate = await offlineStore.storageEstimate();
                    if (estimate && Number.isFinite(estimate.quota) && estimate.quota > 0) {
                        const browserUsage = Number.isFinite(estimate.usage) && estimate.usage >= 0 ? estimate.usage : 0;
                        const headroom = Math.min(QUOTA_HEADROOM_BYTES, Math.floor(estimate.quota * 0.1));
                        const effectiveLimit = Math.min(MAX_TOTAL_BYTES, Math.max(0, estimate.quota - headroom));
                        if (browserUsage >= effectiveLimit || (browserUsage + incomingBytes) > effectiveLimit) {
                            throw new Error('Not enough storage space to save this track offline. Remove some downloads and try again.');
                        }
                    }
                };

                const promise = (async () => {
                    try {
                        await checkStorageHeadroom(0);
                        const plain = await downloadFullAudio(sourceUrl, id, controller);
                        if (controller.signal.aborted) throw abortError();
                        await checkStorageHeadroom(plain.byteLength);
                        const detectedMime = detectAudioMime(plain);
                        const sealed = await encryptBytes(plain);
                        const savedAt = new Date().toISOString();
                        const meta = metaFromSong(song, sealed.bytes.byteLength, savedAt, detectedMime);
                        try {
                            await writeTrack({ id, iv: sealed.iv, bytes: sealed.bytes, mime: detectedMime, savedAt });
                            await writeMeta(metaKey(id), meta);
                        } catch (writeErr) {
                            if (isQuotaExceededError(writeErr)) {
                                await deleteTrackRecord(id).catch(() => {});
                                await deleteMeta(metaKey(id)).catch(() => {});
                                await deleteArtworkRecord(id).catch(() => {});
                                await deleteLyricsRecord(id).catch(() => {});
                                downloadedIds.delete(id);
                                downloadedSizes.delete(id);
                                throw new Error('Device storage is full. Remove some offline downloads and try again.');
                            }
                            throw writeErr;
                        }
                        // Best-effort artwork and lyrics persistence; never fail audio downloads
                        try {
                            const [artResult, lyricsResult] = await Promise.allSettled([
                                fetchArtworkBestEffort(song, controller),
                                fetchLyricsBestEffort(song)
                            ]);
                            if (artResult.status === 'fulfilled' && artResult.value && artResult.value.bytes) {
                                releaseArtworkUrl(id);
                                await writeArtwork({ id, bytes: artResult.value.bytes, mime: artResult.value.mime, savedAt });
                            }
                            if (lyricsResult.status === 'fulfilled' && lyricsResult.value) {
                                await saveLyrics(id, lyricsResult.value);
                            }
                        } catch (_) {}
                        downloadedIds.add(id);
                        downloadedSizes.set(id, meta.size);
                        setProgress(id, { received: meta.size, total: meta.size, status: 'done' });
                        notify({ type: 'inventory', trackId: id, progress: progress.get(id) || null });
                        return meta;
                    } catch (err) {
                        setProgress(id, {
                            received: 0,
                            total: 0,
                            status: controller.signal.aborted ? 'cancelled' : 'error',
                            error: err && err.message ? err.message : 'Download failed'
                        });
                        notify({ type: 'progress', trackId: id, progress: progress.get(id) || null });
                        throw err;
                    } finally {
                        inFlight.delete(id);
                        setTimeout(() => {
                            const last = progress.get(id);
                            if (last && last.status !== 'downloading' && last.status !== 'encrypting') {
                                progress.delete(id);
                                notify({ type: 'progress', trackId: id, progress: null });
                            }
                        }, 3000);
                    }
                })();

                inFlight.set(id, { controller, promise });
                return promise;
            };

            const remove = async (id, options = {}) => {
                const key = songId(id);
                if (!key) return;
                if (inFlight.has(key)) {
                    try { inFlight.get(key).controller.abort(); } catch (_) {}
                }
                await deleteTrackBundle(key);
                downloadedIds.delete(key);
                downloadedSizes.delete(key);
                progress.delete(key);
                releaseUrl(key);
                releaseArtworkUrl(key);
                if (!options.skipNative && isNativeDownloaded(key)) {
                    try {
                        if (typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.deleteOfflineTrack === 'function') {
                            await window.electronAPI.deleteOfflineTrack(key);
                            if (!options.skipRefresh && typeof window.dtunesRefreshOfflineList === 'function') {
                                await window.dtunesRefreshOfflineList();
                            }
                        }
                    } catch (_) {}
                }
                if (!options.silent) notify({ type: 'inventory', trackId: key });
            };

            const getPlayUrl = async (id) => {
                const key = songId(id);
                if (!key) return null;
                const nativeUrl = getNativePlayUrl(key);
                if (nativeUrl) return nativeUrl;
                if (blobUrls.has(key)) {
                    const existing = blobUrls.get(key);
                    touchLruEntry(blobUrls, key, existing);
                    return existing;
                }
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
                    notify({ type: 'inventory', trackId: null });
                    return offlineStore;
                },
                download,
                remove,
                cancel: (id) => {
                    const key = songId(id);
                    if (!key || !inFlight.has(key)) return false;
                    try { inFlight.get(key).controller.abort(); } catch (_) {}
                    return true;
                },
                getPlayUrl,
                getArtworkUrl,
                getLyrics,
                saveLyrics,
                releaseArtworkUrl,
                getPlayUrlSync: (id) => {
                    const key = songId(id);
                    if (!key) return null;
                    const nativeUrl = getNativePlayUrl(key);
                    if (nativeUrl) return nativeUrl;
                    return blobUrls.has(key) ? blobUrls.get(key) : null;
                },
                resolvePlayUrl: async (track, fallbackUrl = null) => {
                    const key = songId(track);
                    if (key) {
                        const nativeUrl = getNativePlayUrl(key);
                        if (nativeUrl) return nativeUrl;
                        if (downloadedIds.has(key)) {
                            const url = await getPlayUrl(key).catch(() => null);
                            if (url) return url;
                        }
                    }
                    return fallbackUrl || (track && typeof track === 'object' ? track.url : null) || null;
                },
                isDownloaded: (id) => {
                    const key = songId(id);
                    return Boolean(key) && (downloadedIds.has(key) || isNativeDownloaded(key));
                },
                isIndexedDbDownloaded: (id) => {
                    const key = songId(id);
                    return Boolean(key) && downloadedIds.has(key);
                },
                getMeta,
                list: async () => {
                    const byId = new Map();
                    const idbItems = (await readAllMeta().catch(() => [])).filter(Boolean);
                    idbItems.forEach((item) => {
                        const key = songId(item);
                        if (key) byId.set(key, item);
                    });
                    // Prefer native metadata and dtunes-media:// URLs when present in both stores
                    listNativeMeta().forEach((nativeItem) => {
                        const key = songId(nativeItem);
                        if (!key) return;
                        const existing = byId.get(key);
                        byId.set(key, existing
                            ? {
                                ...existing,
                                ...nativeItem,
                                size: nativeItem.size || existing.size || 0,
                                savedAt: nativeItem.savedAt || existing.savedAt || ''
                            }
                            : nativeItem);
                    });
                    return Array.from(byId.values())
                        .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
                },
                listIndexedDb: async () => (await readAllMeta().catch(() => []))
                    .filter(Boolean)
                    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''))),
                usage: () => {
                    const sizeById = new Map();
                    downloadedIds.forEach((id) => {
                        sizeById.set(String(id), Number(downloadedSizes.get(id)) || 0);
                    });
                    listNativeMeta().forEach((item) => {
                        const key = songId(item);
                        if (!key) return;
                        const nativeSize = Number(item.size) || 0;
                        const prevSize = sizeById.get(key) || 0;
                        sizeById.set(key, nativeSize > 0 ? nativeSize : prevSize);
                    });
                    let bytes = 0;
                    sizeById.forEach((size) => { bytes += Number(size) || 0; });
                    return { count: sizeById.size, bytes };
                },
                usageIndexedDb: () => ({
                    count: downloadedIds.size,
                    bytes: Array.from(downloadedSizes.values()).reduce((total, size) => total + (Number(size) || 0), 0)
                }),
                getProgress: (id) => {
                    const key = songId(id);
                    return key ? progress.get(key) || null : null;
                },
                notifyExternalChange: () => {
                    notify({ type: 'inventory', trackId: null });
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
                    Array.from(artworkBlobUrls.keys()).forEach(releaseArtworkUrl);
                    notify({ type: 'inventory', trackId: null });
                },
                onChange: (listener) => {
                    if (typeof listener !== 'function') return () => {};
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
                onProgress: (listener) => {
                    if (typeof listener !== 'function') return () => {};
                    progressListeners.add(listener);
                    return () => progressListeners.delete(listener);
                },
                supported: () => Boolean(getCrypto() && getCrypto().subtle && typeof getCrypto().subtle.encrypt === 'function'),
                isMemoryOnly: () => memoryOnly || !hasIndexedDB(),
                releaseUrl,
                setPinnedTracks,
                setPinnedAudioIds,
                setPinnedArtworkIds,
                detectAudioMime,
                outbox,
                _internals: { encryptBytes, decryptBytes, getKey, readTrack, readAllMeta, writeMeta, deleteTrackBundle, metaKey, dbName: DB_NAME, dbVersion: DB_VERSION, blobUrls, artworkBlobUrls, detectAudioMime, MAX_AUDIO_BLOB_URLS, MAX_ARTWORK_BLOB_URLS, MAX_TOTAL_BYTES, QUOTA_HEADROOM_BYTES }
            };

            return offlineStore;
        })();

        window.offlineStore = offlineStore;
        window.cloudOutbox = offlineStore.outbox;

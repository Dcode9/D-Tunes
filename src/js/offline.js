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
            const ARTWORK_STORE = 'artwork';
            const LYRICS_STORE = 'lyrics';
            const MASTER_KEY_ID = 'master-key';
            const META_PREFIX = 'meta:';
            const AUDIO_MIME = 'audio/mp4';
            const ARTWORK_MIME = 'image/jpeg';
            const IV_BYTES = 12;
            const MAX_TRACK_BYTES = 200 * 1024 * 1024;
            const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
            const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

            const memoryTracks = new Map();
            const memoryMeta = new Map();
            const memoryArtwork = new Map();
            const memoryLyrics = new Map();
            const blobUrls = new Map();
            const artBlobUrls = new Map();
            const inFlight = new Map();
            const progress = new Map();
            const listeners = new Set();
            const downloadedIds = new Set();
            const downloadedSizes = new Map();
            const downloadedMeta = new Map();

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
                        if (!db.objectStoreNames.contains(ARTWORK_STORE)) db.createObjectStore(ARTWORK_STORE, { keyPath: 'id' });
                        if (!db.objectStoreNames.contains(LYRICS_STORE)) db.createObjectStore(LYRICS_STORE, { keyPath: 'id' });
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
                if (!db.objectStoreNames.contains(ARTWORK_STORE)) return null;
                const tx = db.transaction(ARTWORK_STORE, 'readonly');
                return (await requestToPromise(tx.objectStore(ARTWORK_STORE).get(id))) || null;
            };

            const writeArtwork = async (record) => {
                const db = await openDb();
                if (!db) { memoryArtwork.set(record.id, record); return; }
                if (!db.objectStoreNames.contains(ARTWORK_STORE)) return;
                const tx = db.transaction(ARTWORK_STORE, 'readwrite');
                tx.objectStore(ARTWORK_STORE).put(record);
                await txDone(tx);
            };

            const deleteArtworkRecord = async (id) => {
                const db = await openDb();
                if (!db) { memoryArtwork.delete(id); return; }
                if (!db.objectStoreNames.contains(ARTWORK_STORE)) return;
                const tx = db.transaction(ARTWORK_STORE, 'readwrite');
                tx.objectStore(ARTWORK_STORE).delete(id);
                await txDone(tx);
            };

            const readLyrics = async (id) => {
                const db = await openDb();
                if (!db) return memoryLyrics.get(id) || null;
                if (!db.objectStoreNames.contains(LYRICS_STORE)) return null;
                const tx = db.transaction(LYRICS_STORE, 'readonly');
                return (await requestToPromise(tx.objectStore(LYRICS_STORE).get(id))) || null;
            };

            const writeLyrics = async (record) => {
                const db = await openDb();
                if (!db) { memoryLyrics.set(record.id, record); return; }
                if (!db.objectStoreNames.contains(LYRICS_STORE)) return;
                const tx = db.transaction(LYRICS_STORE, 'readwrite');
                tx.objectStore(LYRICS_STORE).put(record);
                await txDone(tx);
            };

            const deleteLyricsRecord = async (id) => {
                const db = await openDb();
                if (!db) { memoryLyrics.delete(id); return; }
                if (!db.objectStoreNames.contains(LYRICS_STORE)) return;
                const tx = db.transaction(LYRICS_STORE, 'readwrite');
                tx.objectStore(LYRICS_STORE).delete(id);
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
                const stores = [TRACK_STORE, META_STORE, ARTWORK_STORE, LYRICS_STORE].filter((name) => db.objectStoreNames.contains(name));
                if (stores.length === 0) return;
                const tx = db.transaction(stores, 'readwrite');
                stores.forEach((name) => tx.objectStore(name).clear());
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

            const extractCollectionMeta = (song) => {
                const album = (song && song.album && typeof song.album === 'object')
                    ? String(song.album.name || song.album.title || '')
                    : String((song && (song.album || song.albumName)) || '');
                const rawAlbumId = (song && song.album && typeof song.album === 'object' ? song.album.id : null)
                    || (song && (song.albumId || song.album_id)) || '';
                const albumId = rawAlbumId ? String(rawAlbumId) : '';

                const artistIdSet = new Set();
                const pushId = (val) => {
                    if (val === null || val === undefined) return;
                    const s = String(val).trim();
                    if (s) artistIdSet.add(s);
                };
                if (song && Array.isArray(song.artistIds)) song.artistIds.forEach(pushId);
                if (song && Array.isArray(song.artists?.primary)) song.artists.primary.forEach(a => pushId(a && a.id));
                if (song && Array.isArray(song.artists?.featured)) song.artists.featured.forEach(a => pushId(a && a.id));
                if (song && song.artistId) pushId(song.artistId);
                const rawPrimaryIds = song && (song.primaryArtistsId || song.primary_artists_id);
                if (typeof rawPrimaryIds === 'string' && rawPrimaryIds.trim()) {
                    rawPrimaryIds.split(',').forEach(pushId);
                }
                const artistIds = Array.from(artistIdSet);
                const artistId = (song && song.artistId ? String(song.artistId).trim() : '') || artistIds[0] || '';
                if (artistId && !artistIdSet.has(artistId)) artistIds.unshift(artistId);
                return { album, albumId, artistId, artistIds };
            };

            const metaFromSong = (song, size, savedAt) => {
                const collection = extractCollectionMeta(song);
                return {
                    id: songId(song),
                    name: song.name || song.title || 'Unknown',
                    artist: song.artist || 'Unknown Artist',
                    album: collection.album,
                    albumId: collection.albumId,
                    artistId: collection.artistId,
                    artistIds: collection.artistIds,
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

            const artBlobUrlFor = (id, bytes, mime) => {
                if (artBlobUrls.has(id)) return artBlobUrls.get(id);
                if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
                const url = URL.createObjectURL(new Blob([bytes], { type: mime || ARTWORK_MIME }));
                artBlobUrls.set(id, url);
                return url;
            };

            const releaseArtUrl = (id) => {
                const url = artBlobUrls.get(id);
                if (!url) return;
                if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                    try { URL.revokeObjectURL(url); } catch (_) {}
                }
                artBlobUrls.delete(id);
            };

            const extractArtworkUrl = (song) => {
                if (!song) return '';
                const candidates = [song.img, song.image];
                for (const candidate of candidates) {
                    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate;
                    if (Array.isArray(candidate) && candidate.length > 0) {
                        const last = candidate[candidate.length - 1];
                        const url = (last && (last.url || last.link)) || (typeof last === 'string' ? last : '');
                        if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url;
                    }
                }
                return '';
            };

            const fetchAndStoreArtwork = async (id, song, controller) => {
                const artUrl = extractArtworkUrl(song);
                if (!artUrl || (controller && controller.signal && controller.signal.aborted)) return null;
                try {
                    const res = await fetch(artUrl, { mode: 'cors', credentials: 'omit', signal: controller ? controller.signal : undefined });
                    if (!res || !res.ok) return null;
                    const declared = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : 0) || 0;
                    if (declared > MAX_ARTWORK_BYTES) return null;
                    const rawType = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : '';
                    const cleanType = rawType ? String(rawType).split(';')[0].trim().toLowerCase() : '';
                    if (cleanType && !cleanType.startsWith('image/') && cleanType !== 'application/octet-stream') return null;
                    const bytes = await res.arrayBuffer();
                    if (!bytes || !bytes.byteLength || bytes.byteLength > MAX_ARTWORK_BYTES) return null;
                    if (controller && controller.signal && controller.signal.aborted) return null;
                    const mime = cleanType && cleanType.startsWith('image/') ? cleanType : ARTWORK_MIME;
                    const record = { id, bytes, mime };
                    await writeArtwork(record);
                    releaseArtUrl(id);
                    return record;
                } catch (_) {
                    return null;
                }
            };

            const fetchAndStoreLyrics = async (id, song, controller) => {
                if (!song || (controller && controller.signal && controller.signal.aborted)) return null;
                try {
                    let lyrics = song.lyrics && typeof song.lyrics === 'object'
                        && (song.lyrics.syncedLyrics || song.lyrics.plainLyrics || song.lyrics.instrumental)
                        ? song.lyrics
                        : null;
                    if (!lyrics) {
                        const lm = (typeof lyricsManager !== 'undefined' && lyricsManager)
                            || (typeof window !== 'undefined' && window.lyricsManager)
                            || null;
                        if (lm && typeof lm.fetchLyricsData === 'function') {
                            lyrics = await lm.fetchLyricsData(song).catch(() => null);
                        }
                    }
                    if (!lyrics || (controller && controller.signal && controller.signal.aborted)) return null;
                    if (!lyrics.syncedLyrics && !lyrics.plainLyrics && !lyrics.instrumental) return null;
                    await writeLyrics({ id, lyrics });
                    return lyrics;
                } catch (_) {
                    return null;
                }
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

            const STREAM_PROXY_PREFIX = '/api/catalog/stream-proxy';

            const isStreamProxyUrl = (url) => typeof url === 'string' && url.startsWith(STREAM_PROXY_PREFIX);

            const isDownloadableUrl = (url) => {
                if (!url) return false;
                const value = String(url);
                return /^https?:/i.test(value) || isStreamProxyUrl(value);
            };

            const getStreamProxyUrl = (targetUrl) => {
                if (typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI && typeof jiosaavnAPI.getStreamProxyUrl === 'function') {
                    return jiosaavnAPI.getStreamProxyUrl(targetUrl);
                }
                if (typeof window !== 'undefined' && window.jiosaavnAPI && typeof window.jiosaavnAPI.getStreamProxyUrl === 'function') {
                    return window.jiosaavnAPI.getStreamProxyUrl(targetUrl);
                }
                return `${STREAM_PROXY_PREFIX}?url=${encodeURIComponent(targetUrl)}`;
            };

            const fetchAudioResponse = async (sourceUrl, controller) => {
                const alreadyProxied = isStreamProxyUrl(sourceUrl);
                const requestOptions = alreadyProxied
                    ? { credentials: 'omit', signal: controller.signal }
                    : { mode: 'cors', credentials: 'omit', signal: controller.signal };

                let directError = null;
                try {
                    const response = await fetch(sourceUrl, requestOptions);
                    if (response && response.ok) return response;
                    if (controller.signal.aborted) throw abortError();
                    directError = new Error(`Download failed (HTTP ${response && response.status ? response.status : 'network error'}).`);
                } catch (err) {
                    if (controller.signal.aborted || (err && err.name === 'AbortError')) throw err;
                    directError = err;
                }

                if (alreadyProxied || !/^https:\/\//i.test(sourceUrl)) {
                    throw directError;
                }
                if (controller.signal.aborted) throw abortError();

                const proxyUrl = getStreamProxyUrl(sourceUrl);
                if (!proxyUrl || proxyUrl === sourceUrl) {
                    throw directError;
                }

                const proxyResponse = await fetch(proxyUrl, { credentials: 'omit', signal: controller.signal });
                if (!proxyResponse || !proxyResponse.ok) {
                    if (controller.signal.aborted) throw abortError();
                    throw new Error(`Download failed (HTTP ${proxyResponse && proxyResponse.status ? proxyResponse.status : 'network error'}).`);
                }
                return proxyResponse;
            };

            const getMeta = async (id) => (await readMeta(metaKey(id))) || null;

            const download = (song) => {
                const id = songId(song);
                if (!id) return Promise.reject(new Error('This track is missing an id, so it cannot be saved offline.'));
                if (downloadedIds.has(id)) return Promise.resolve(getMeta(id));
                if (inFlight.has(id)) return inFlight.get(id).promise;

                const rawSourceUrl = song.url || song.streamUrl || (Array.isArray(song.downloadUrl) ? song.downloadUrl[song.downloadUrl.length - 1]?.url : null);
                const sourceUrl = rawSourceUrl ? String(rawSourceUrl) : '';
                if (!isDownloadableUrl(sourceUrl)) {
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
                        const response = await fetchAudioResponse(sourceUrl, controller);
                        const plain = await readBody(response, id, controller);
                        if (controller.signal.aborted) throw abortError();
                        const sealed = await encryptBytes(plain);
                        const savedAt = new Date().toISOString();
                        await writeTrack({ id, iv: sealed.iv, bytes: sealed.bytes, mime: AUDIO_MIME, savedAt });
                        const meta = metaFromSong(song, sealed.bytes.byteLength, savedAt);
                        await writeMeta(metaKey(id), meta);
                        await Promise.allSettled([
                            fetchAndStoreArtwork(id, song, controller),
                            fetchAndStoreLyrics(id, song, controller)
                        ]);
                        if (controller.signal.aborted) throw abortError();
                        downloadedIds.add(id);
                        downloadedSizes.set(id, meta.size);
                        downloadedMeta.set(id, meta);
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
                await deleteArtworkRecord(key);
                await deleteLyricsRecord(key);
                downloadedIds.delete(key);
                downloadedSizes.delete(key);
                downloadedMeta.delete(key);
                progress.delete(key);
                releaseUrl(key);
                releaseArtUrl(key);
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

            const getArtworkUrl = async (id) => {
                const key = songId({ id });
                if (!key) return null;
                if (artBlobUrls.has(key)) return artBlobUrls.get(key);
                const record = await readArtwork(key).catch(() => null);
                if (!record || !record.bytes) return null;
                return artBlobUrlFor(key, record.bytes, record.mime);
            };

            const getLyrics = async (id) => {
                const key = songId({ id });
                if (!key) return null;
                const record = await readLyrics(key).catch(() => null);
                return record && record.lyrics ? record.lyrics : null;
            };

            const saveLyrics = async (id, lyrics) => {
                const key = songId({ id });
                if (!key || !lyrics || typeof lyrics !== 'object') return false;
                await writeLyrics({ id: key, lyrics });
                return true;
            };

            const offlineStore = {
                init: async () => {
                    await openDb();
                    const metas = await readAllMeta().catch(() => []);
                    downloadedIds.clear();
                    downloadedSizes.clear();
                    downloadedMeta.clear();
                    metas.forEach((meta) => {
                        if (meta && meta.id) {
                            const key = String(meta.id);
                            downloadedIds.add(key);
                            downloadedSizes.set(key, Number(meta.size) || 0);
                            downloadedMeta.set(key, meta);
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
                getArtworkUrl,
                getLyrics,
                saveLyrics,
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
                getMetaSync: (id) => {
                    const key = songId({ id });
                    return key ? (downloadedMeta.get(key) || null) : null;
                },
                listSync: () => Array.from(downloadedMeta.values())
                    .filter(Boolean)
                    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''))),
                list: async () => {
                    const metas = (await readAllMeta().catch(() => []))
                        .filter(Boolean)
                        .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
                    metas.forEach((meta) => {
                        if (meta && meta.id) {
                            const key = String(meta.id);
                            downloadedIds.add(key);
                            downloadedSizes.set(key, Number(meta.size) || 0);
                            downloadedMeta.set(key, meta);
                        }
                    });
                    return Promise.all(metas.map(async (item) => {
                        const localArt = item && item.id ? await getArtworkUrl(item.id).catch(() => null) : null;
                        return localArt ? { ...item, img: localArt } : item;
                    }));
                },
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
                    downloadedMeta.clear();
                    progress.clear();
                    Array.from(blobUrls.keys()).forEach(releaseUrl);
                    Array.from(artBlobUrls.keys()).forEach(releaseArtUrl);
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
                releaseArtUrl,
                _internals: { encryptBytes, decryptBytes, getKey, readTrack, readAllMeta, writeMeta, readArtwork, readLyrics, metaKey, dbName: DB_NAME, dbVersion: DB_VERSION }
            };

            return offlineStore;
        })();

        window.offlineStore = offlineStore;

        // ============================================
        // UNIFIED LOCAL-FIRST TRACK RESOLVER
        // ============================================
        const localTrackResolver = (() => {
            const normalizeText = (value) => String(value || '')
                .toLowerCase()
                .replace(/&amp;/g, '&')
                .replace(/[^\p{L}\p{N}]+/gu, ' ')
                .trim();

            const splitArtistNames = (artistStr) => {
                const raw = String(artistStr || '');
                if (!raw.trim()) return [];
                const parts = raw
                    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bx\b)\s*/i)
                    .map(normalizeText)
                    .filter(Boolean);
                const whole = normalizeText(raw);
                if (whole && !parts.includes(whole)) parts.push(whole);
                return parts;
            };

            const isOffline = () => {
                if (typeof isNetworkOffline === 'function') return isNetworkOffline();
                if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                    return window.__dtunesIsOffline();
                }
                return typeof navigator !== 'undefined' && navigator.onLine === false;
            };

            const idOf = (item) => {
                if (!item) return '';
                if (typeof item === 'string' || typeof item === 'number') return String(item).trim();
                if (typeof item === 'object') {
                    const raw = item.id ?? item.saavn_id ?? item.songid;
                    if (typeof raw === 'string' || typeof raw === 'number') return String(raw).trim();
                }
                return '';
            };

            const isTrackObject = (item) => Boolean(item && typeof item === 'object' && idOf(item) && (item.name || item.title));

            const extractArtistIds = (track) => {
                const set = new Set();
                const push = (v) => {
                    if (v === null || v === undefined) return;
                    const s = String(v).trim();
                    if (s) set.add(s);
                };
                if (!track || typeof track !== 'object') return [];
                if (Array.isArray(track.artistIds)) track.artistIds.forEach(push);
                if (Array.isArray(track.artists?.primary)) track.artists.primary.forEach(a => push(a && a.id));
                if (Array.isArray(track.artists?.featured)) track.artists.featured.forEach(a => push(a && a.id));
                if (track.artistId) push(track.artistId);
                if (typeof track.primaryArtistsId === 'string') track.primaryArtistsId.split(',').forEach(push);
                if (typeof track.primary_artists_id === 'string') track.primary_artists_id.split(',').forEach(push);
                return Array.from(set);
            };

            const normalizeOfflineTrack = (meta) => {
                if (!meta || typeof meta !== 'object') return null;
                const id = idOf(meta);
                if (!id) return null;
                const album = (meta.album && typeof meta.album === 'object')
                    ? String(meta.album.name || meta.album.title || '')
                    : String(meta.album || meta.albumName || '');
                const albumId = String(
                    (meta.album && typeof meta.album === 'object' ? meta.album.id : '') ||
                    meta.albumId || meta.album_id || ''
                ).trim();
                const artistIds = extractArtistIds(meta);
                const artistId = String(meta.artistId || artistIds[0] || '').trim();
                const isDesktopTrack = typeof window !== 'undefined' &&
                    typeof window.dtunesIsOfflineTrack === 'function' &&
                    window.dtunesIsOfflineTrack(id);
                const url = meta.url || (isDesktopTrack && typeof window.dtunesOfflineUrl === 'function' ? window.dtunesOfflineUrl(id) : null);
                return {
                    ...meta,
                    id,
                    name: meta.name || meta.title || 'Unknown',
                    artist: meta.artist || meta.primaryArtists || meta.primary_artists || 'Unknown Artist',
                    album,
                    albumId,
                    artistId,
                    artistIds,
                    img: meta.img || meta.image || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : ''),
                    duration: Number(meta.duration) || 0,
                    url,
                    source: meta.source || 'offline',
                    isOffline: true
                };
            };

            const mergeTrackMeta = (existing, incoming) => {
                if (!existing) return incoming;
                if (!incoming) return existing;
                return {
                    ...existing,
                    album: existing.album || incoming.album || '',
                    albumId: existing.albumId || incoming.albumId || '',
                    artistId: existing.artistId || incoming.artistId || '',
                    artistIds: (Array.isArray(existing.artistIds) && existing.artistIds.length)
                        ? existing.artistIds
                        : (Array.isArray(incoming.artistIds) ? incoming.artistIds : []),
                    img: existing.img || incoming.img || '',
                    duration: Number(existing.duration) || Number(incoming.duration) || 0,
                    url: existing.url || incoming.url || null,
                    isOffline: Boolean(existing.isOffline || incoming.isOffline)
                };
            };

            const collectDesktopOfflineTracks = () => {
                if (typeof window === 'undefined' || typeof window.dtunesOfflineList !== 'function') return [];
                try {
                    const list = window.dtunesOfflineList();
                    return Array.isArray(list) ? list.map(normalizeOfflineTrack).filter(Boolean) : [];
                } catch (_) {
                    return [];
                }
            };

            const getOfflineTracksSync = () => {
                const map = new Map();
                const addTrack = (t) => {
                    const normalized = normalizeOfflineTrack(t);
                    if (!normalized) return;
                    map.set(normalized.id, mergeTrackMeta(map.get(normalized.id), normalized));
                };
                collectDesktopOfflineTracks().forEach(addTrack);
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.listSync === 'function') {
                    try {
                        offlineStore.listSync().forEach(addTrack);
                    } catch (_) {}
                }
                return Array.from(map.values());
            };

            const getOfflineTracks = async () => {
                const map = new Map();
                const addTrack = (t) => {
                    const normalized = normalizeOfflineTrack(t);
                    if (!normalized) return;
                    map.set(normalized.id, mergeTrackMeta(map.get(normalized.id), normalized));
                };
                collectDesktopOfflineTracks().forEach(addTrack);
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.list === 'function') {
                    try {
                        const webList = await offlineStore.list();
                        if (Array.isArray(webList)) webList.forEach(addTrack);
                    } catch (_) {}
                }
                return Array.from(map.values());
            };

            const indexInMemorySources = (index) => {
                const put = (song) => {
                    if (!isTrackObject(song)) return;
                    const key = idOf(song);
                    if (!key) return;
                    if (!index.has(key)) index.set(key, song);
                    else index.set(key, mergeTrackMeta(index.get(key), song));
                };
                if (typeof songStore !== 'undefined' && songStore && songStore.songs && typeof songStore.songs.values === 'function') {
                    for (const s of songStore.songs.values()) put(s);
                }
                if (typeof state !== 'undefined' && state) {
                    put(state.currentTrack);
                    const lists = [state.queue, state.userQueue, state.playHistory, state.libraryIds, state.likedIds];
                    for (const list of lists) {
                        if (!Array.isArray(list)) continue;
                        for (const item of list) put(item);
                    }
                }
            };

            const buildLocalTrackIndexSync = () => {
                const index = new Map();
                indexInMemorySources(index);
                getOfflineTracksSync().forEach((track) => {
                    index.set(track.id, mergeTrackMeta(index.get(track.id), track));
                });
                return index;
            };

            const buildLocalTrackIndex = async () => {
                const index = new Map();
                indexInMemorySources(index);
                const offlineTracks = await getOfflineTracks();
                offlineTracks.forEach((track) => {
                    index.set(track.id, mergeTrackMeta(index.get(track.id), track));
                });
                return index;
            };

            const resolveTrackByIdSync = (id) => {
                const key = idOf(id);
                if (!key) return null;
                if (typeof songStore !== 'undefined' && songStore && typeof songStore.getByTrackId === 'function') {
                    const stored = songStore.getByTrackId(key);
                    if (isTrackObject(stored)) return stored;
                }
                return buildLocalTrackIndexSync().get(key) || null;
            };

            const resolveTrackById = async (id, options = {}) => {
                const { allowNetwork = false } = options;
                const key = idOf(id);
                if (!key) return null;
                const localIndex = await buildLocalTrackIndex();
                const local = localIndex.get(key);
                if (local) return local;
                if (allowNetwork && !isOffline() && typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI && typeof jiosaavnAPI.getSong === 'function') {
                    try {
                        const fetched = await jiosaavnAPI.getSong(key);
                        if (isTrackObject(fetched)) return fetched;
                    } catch (_) {}
                }
                return null;
            };

            const resolveTrackList = async (entries, options = {}) => {
                const { allowNetwork = false, concurrency = 6 } = options;
                if (!Array.isArray(entries) || entries.length === 0) {
                    return { tracks: [], resolvedByIndex: [], unresolvedIds: [] };
                }
                const localIndex = await buildLocalTrackIndex();
                const resolvedByIndex = new Array(entries.length).fill(null);
                const pending = [];

                for (let i = 0; i < entries.length; i++) {
                    const entry = entries[i];
                    if (isTrackObject(entry)) {
                        const key = idOf(entry);
                        const enriched = localIndex.has(key) ? mergeTrackMeta(entry, localIndex.get(key)) : entry;
                        resolvedByIndex[i] = enriched;
                    } else if (typeof entry === 'string' || typeof entry === 'number') {
                        const key = idOf(entry);
                        if (!key) continue;
                        const cached = localIndex.get(key);
                        if (cached) {
                            resolvedByIndex[i] = cached;
                        } else {
                            pending.push({ index: i, id: key });
                        }
                    }
                }

                const unresolvedIds = [];
                if (pending.length > 0 && allowNetwork && !isOffline() && typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI && typeof jiosaavnAPI.getSong === 'function') {
                    const workerCount = Math.min(concurrency, pending.length);
                    let cursor = 0;
                    const runWorker = async () => {
                        while (cursor < pending.length) {
                            const { index, id } = pending[cursor++];
                            try {
                                const fetched = await jiosaavnAPI.getSong(id);
                                if (isTrackObject(fetched)) {
                                    resolvedByIndex[index] = fetched;
                                } else {
                                    unresolvedIds.push(id);
                                }
                            } catch (_) {
                                unresolvedIds.push(id);
                            }
                        }
                    };
                    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
                } else {
                    pending.forEach((p) => unresolvedIds.push(p.id));
                }

                return {
                    tracks: resolvedByIndex.filter(Boolean),
                    resolvedByIndex,
                    unresolvedIds
                };
            };

            const findOfflineAlbumTracks = async ({ albumId = '', albumName = '' } = {}) => {
                const targetId = String(albumId || '').trim();
                let resolvedAlbumName = String(albumName || '').trim();
                const offlineTracks = await getOfflineTracks();

                // Infer album name from in-memory metadata if only albumId was supplied
                if (!resolvedAlbumName && targetId) {
                    const localIndex = new Map();
                    indexInMemorySources(localIndex);
                    for (const track of localIndex.values()) {
                        if (track && String(track.albumId || '') === targetId && track.album) {
                            resolvedAlbumName = String(track.album);
                            break;
                        }
                    }
                    if (!resolvedAlbumName && typeof songStore !== 'undefined' && songStore && songStore.songs) {
                        for (const item of songStore.songs.values()) {
                            if (item && item.type === 'album' && String(item.id || '') === targetId && item.name) {
                                resolvedAlbumName = String(item.name);
                                break;
                            }
                        }
                    }
                }

                let matches = [];
                if (targetId) {
                    matches = offlineTracks.filter((t) => String(t.albumId || '') === targetId);
                }

                if (matches.length === 0) {
                    const targetNorm = normalizeText(resolvedAlbumName || targetId);
                    if (targetNorm) {
                        matches = offlineTracks.filter((t) => normalizeText(t.album) === targetNorm);
                    }
                }

                const first = matches[0] || null;
                return {
                    tracks: matches,
                    albumName: resolvedAlbumName || (first && first.album) || '',
                    artistName: (first && first.artist) || '',
                    artistId: (first && first.artistId) || '',
                    img: (first && first.img) || ''
                };
            };

            const findOfflineArtistTracks = async ({ artistId = '', artistName = '' } = {}) => {
                const targetId = String(artistId || '').trim();
                let resolvedName = String(artistName || '').trim();
                let artistImg = '';

                // Check state.likedArtists for header metadata and canonical name
                if (typeof state !== 'undefined' && state && Array.isArray(state.likedArtists)) {
                    const liked = state.likedArtists.find((a) => {
                        if (!a) return false;
                        if (targetId && String(a.id || '') === targetId) return true;
                        if (resolvedName && normalizeText(a.name) === normalizeText(resolvedName)) return true;
                        if (targetId && normalizeText(a.name) === normalizeText(targetId)) return true;
                        return false;
                    });
                    if (liked) {
                        if (!resolvedName && liked.name) resolvedName = String(liked.name);
                        if (liked.img) artistImg = String(liked.img);
                    }
                }

                const offlineTracks = await getOfflineTracks();

                let matches = [];
                if (targetId) {
                    matches = offlineTracks.filter((t) => {
                        if (String(t.artistId || '') === targetId) return true;
                        return Array.isArray(t.artistIds) && t.artistIds.some((aid) => String(aid) === targetId);
                    });
                }

                if (matches.length === 0) {
                    const candidateNames = [resolvedName, targetId].map(normalizeText).filter(Boolean);
                    if (candidateNames.length > 0) {
                        matches = offlineTracks.filter((t) => {
                            const tokens = splitArtistNames(t.artist);
                            return candidateNames.some((cand) => tokens.includes(cand));
                        });
                    }
                }

                const first = matches[0] || null;
                return {
                    tracks: matches,
                    artistMeta: {
                        id: targetId || resolvedName,
                        name: resolvedName || (first && first.artist) || targetId || 'Artist',
                        img: artistImg || (first && first.img) || ''
                    }
                };
            };

            return {
                normalizeOfflineTrack,
                getOfflineTracksSync,
                getOfflineTracks,
                buildLocalTrackIndexSync,
                buildLocalTrackIndex,
                resolveTrackByIdSync,
                resolveTrackById,
                resolveTrackList,
                findOfflineAlbumTracks,
                findOfflineArtistTracks
            };
        })();

        window.localTrackResolver = localTrackResolver;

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
            const RANGE_CHUNK_BYTES = 2 * 1024 * 1024;
            const MAX_RANGE_CHUNKS = Math.ceil(MAX_TRACK_BYTES / RANGE_CHUNK_BYTES);

            const memoryTracks = new Map();
            const memoryMeta = new Map();
            const blobUrls = new Map();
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

            const getHeader = (response, name) => (response && response.headers && typeof response.headers.get === 'function'
                ? response.headers.get(name)
                : null);

            const parseContentLength = (rawValue) => {
                if (typeof rawValue !== 'string') return null;
                const trimmed = rawValue.trim();
                if (!/^\d+$/.test(trimmed)) return null;
                const parsed = Number(trimmed);
                return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
            };

            const parseContentRange = (rawValue) => {
                if (typeof rawValue !== 'string') return null;
                const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(rawValue);
                if (!match || match[3] === '*') return null;
                const start = Number(match[1]);
                const end = Number(match[2]);
                const total = Number(match[3]);
                if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !Number.isSafeInteger(total)) return null;
                if (total <= 0 || start < 0 || end < start || end >= total) return null;
                return { start, end, total, length: end - start + 1 };
            };

            const cancelResponseBody = (response) => {
                if (response && response.body && typeof response.body.cancel === 'function') {
                    try {
                        const result = response.body.cancel();
                        if (result && typeof result.catch === 'function') result.catch(() => {});
                    } catch (_) {}
                }
            };

            const readChunkInto = async (response, expectedLength, baseOffset, totalBytes, id, controller, target, notifyState) => {
                const stream = response && response.body && typeof response.body.getReader === 'function' ? response.body : null;
                if (!stream) {
                    const buffer = await response.arrayBuffer();
                    if (controller.signal.aborted) throw abortError();
                    if (buffer.byteLength !== expectedLength) {
                        throw new Error(`Download incomplete (chunk received ${buffer.byteLength} of ${expectedLength} bytes).`);
                    }
                    target.set(new Uint8Array(buffer), baseOffset);
                    const totalReceived = baseOffset + buffer.byteLength;
                    setProgress(id, { received: totalReceived, total: totalBytes, status: 'downloading' });
                    notifyState.lastNotifyAt = Date.now();
                    notify();
                    return;
                }
                const reader = stream.getReader();
                let chunkReceived = 0;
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
                    if (!value || value.byteLength === 0) continue;
                    const view = value instanceof Uint8Array
                        ? value
                        : new Uint8Array(value.buffer || value, value.byteOffset || 0, value.byteLength);
                    if (chunkReceived + view.byteLength > expectedLength) {
                        try { await reader.cancel(); } catch (_) {}
                        throw new Error('Download failed (HTTP 206 chunk exceeded declared Content-Range).');
                    }
                    target.set(view, baseOffset + chunkReceived);
                    chunkReceived += view.byteLength;
                    const totalReceived = baseOffset + chunkReceived;
                    setProgress(id, { received: totalReceived, total: totalBytes, status: 'downloading' });
                    const now = Date.now();
                    if (now - notifyState.lastNotifyAt >= NOTIFY_THROTTLE_MS || chunkReceived >= expectedLength) {
                        notifyState.lastNotifyAt = now;
                        notify();
                    }
                }
                abortCheck();
                if (chunkReceived !== expectedLength) {
                    throw new Error(`Download incomplete (chunk received ${chunkReceived} of ${expectedLength} bytes).`);
                }
            };

            const readRangeBody = async (initialFetch, id, controller) => {
                const { response: initialResponse, url: fetchUrl, requestOptions } = initialFetch;
                const initialRange = parseContentRange(getHeader(initialResponse, 'content-range'));
                if (!initialRange || initialRange.start !== 0) {
                    cancelResponseBody(initialResponse);
                    throw new Error('Download failed (invalid HTTP 206 Content-Range header).');
                }

                const totalBytes = initialRange.total;
                if (totalBytes > MAX_TRACK_BYTES) {
                    cancelResponseBody(initialResponse);
                    throw new Error('This track is too large to store offline.');
                }
                const remainingQuota = Math.max(0, MAX_TOTAL_BYTES - offlineStore.usage().bytes);
                if (totalBytes > remainingQuota) {
                    cancelResponseBody(initialResponse);
                    throw new Error('Offline storage is full. Remove a few downloads and try again.');
                }

                const initialDeclared = parseContentLength(getHeader(initialResponse, 'content-length'));
                if (initialDeclared !== null && initialDeclared !== initialRange.length) {
                    cancelResponseBody(initialResponse);
                    throw new Error('Download failed (HTTP 206 Content-Length mismatch).');
                }

                const etag = String(getHeader(initialResponse, 'etag') || '').trim();
                const assembled = new Uint8Array(totalBytes);
                const notifyState = { lastNotifyAt: 0 };

                await readChunkInto(initialResponse, initialRange.length, 0, totalBytes, id, controller, assembled, notifyState);
                let offset = initialRange.length;
                let chunkCount = 1;

                while (offset < totalBytes) {
                    if (controller.signal.aborted) throw abortError();
                    chunkCount += 1;
                    if (chunkCount > MAX_RANGE_CHUNKS) {
                        throw new Error('Download failed (exceeded maximum range chunk limit).');
                    }

                    const nextStart = offset;
                    const nextEnd = Math.min(totalBytes - 1, nextStart + RANGE_CHUNK_BYTES - 1);
                    const headers = { Range: `bytes=${nextStart}-${nextEnd}` };
                    if (etag) headers['If-Range'] = etag;

                    const chunkResponse = await fetch(fetchUrl, {
                        ...requestOptions,
                        headers,
                        signal: controller.signal
                    });
                    if (controller.signal.aborted) {
                        cancelResponseBody(chunkResponse);
                        throw abortError();
                    }
                    if (!chunkResponse || chunkResponse.status !== 206) {
                        cancelResponseBody(chunkResponse);
                        throw new Error(`Download failed (HTTP ${chunkResponse && chunkResponse.status ? chunkResponse.status : 'network error'}).`);
                    }

                    const range = parseContentRange(getHeader(chunkResponse, 'content-range'));
                    if (!range || range.start !== nextStart || range.total !== totalBytes) {
                        cancelResponseBody(chunkResponse);
                        throw new Error('Download failed (inconsistent HTTP 206 Content-Range header).');
                    }

                    const chunkEtag = String(getHeader(chunkResponse, 'etag') || '').trim();
                    if (etag && chunkEtag && chunkEtag !== etag) {
                        cancelResponseBody(chunkResponse);
                        throw new Error('Download failed (upstream audio changed during download).');
                    }

                    const declaredChunkLength = parseContentLength(getHeader(chunkResponse, 'content-length'));
                    if (declaredChunkLength !== null && declaredChunkLength !== range.length) {
                        cancelResponseBody(chunkResponse);
                        throw new Error('Download failed (HTTP 206 Content-Length mismatch).');
                    }

                    await readChunkInto(chunkResponse, range.length, offset, totalBytes, id, controller, assembled, notifyState);
                    offset += range.length;
                }

                if (controller.signal.aborted) throw abortError();
                setProgress(id, { received: totalBytes, total: totalBytes, status: 'encrypting' });
                notify();
                return assembled.buffer;
            };

            const readFullBody = async (response, id, controller) => {
                const declared = parseContentLength(getHeader(response, 'content-length'));
                const remainingQuota = Math.max(0, MAX_TOTAL_BYTES - offlineStore.usage().bytes);
                if (declared !== null) {
                    if (declared > MAX_TRACK_BYTES) {
                        cancelResponseBody(response);
                        throw new Error('This track is too large to store offline.');
                    }
                    if (declared > remainingQuota) {
                        cancelResponseBody(response);
                        throw new Error('Offline storage is full. Remove a few downloads and try again.');
                    }
                }
                const stream = response && response.body && typeof response.body.getReader === 'function' ? response.body : null;
                if (!stream) {
                    const buffer = await response.arrayBuffer();
                    if (controller.signal.aborted) throw abortError();
                    if (Number(buffer.byteLength) > MAX_TRACK_BYTES) throw new Error('This track is too large to store offline.');
                    if (Number(buffer.byteLength) > remainingQuota) throw new Error('Offline storage is full. Remove a few downloads and try again.');
                    if (declared !== null && buffer.byteLength < declared) {
                        throw new Error(`Download incomplete (received ${buffer.byteLength} of ${declared} bytes).`);
                    }
                    setProgress(id, { received: buffer.byteLength, total: buffer.byteLength || declared || 0, status: 'encrypting' });
                    notify();
                    return buffer;
                }
                const reader = stream.getReader();
                const chunks = [];
                let received = 0;
                let lastNotifyAt = 0;
                const NOTIFY_THROTTLE_MS = 120;
                const declaredTotal = declared || 0;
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
                    if (received > remainingQuota) {
                        try { await reader.cancel(); } catch (_) {}
                        throw new Error('Offline storage is full. Remove a few downloads and try again.');
                    }
                    setProgress(id, { received, total: declaredTotal, status: 'downloading' });
                    const now = Date.now();
                    if (now - lastNotifyAt >= NOTIFY_THROTTLE_MS || (declaredTotal > 0 && received >= declaredTotal)) {
                        lastNotifyAt = now;
                        notify();
                    }
                }
                abortCheck();
                if (declared !== null && received < declared) {
                    throw new Error(`Download incomplete (received ${received} of ${declared} bytes).`);
                }
                const merged = new Uint8Array(received);
                let offset = 0;
                for (const chunk of chunks) {
                    merged.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                setProgress(id, { received, total: declaredTotal || received, status: 'encrypting' });
                notify();
                return merged.buffer;
            };

            const readBody = async (initialFetch, id, controller) => {
                const response = initialFetch && initialFetch.response ? initialFetch.response : initialFetch;
                if (response && response.status === 206) {
                    return readRangeBody(initialFetch, id, controller);
                }
                return readFullBody(response, id, controller);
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
                const baseRequestOptions = alreadyProxied
                    ? { credentials: 'omit' }
                    : { mode: 'cors', credentials: 'omit' };

                let directError = null;
                try {
                    const response = await fetch(sourceUrl, { ...baseRequestOptions, signal: controller.signal });
                    if (response && response.ok) {
                        return { response, url: sourceUrl, requestOptions: baseRequestOptions };
                    }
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

                const proxyRequestOptions = { credentials: 'omit' };
                const proxyResponse = await fetch(proxyUrl, { ...proxyRequestOptions, signal: controller.signal });
                if (!proxyResponse || !proxyResponse.ok) {
                    if (controller.signal.aborted) throw abortError();
                    throw new Error(`Download failed (HTTP ${proxyResponse && proxyResponse.status ? proxyResponse.status : 'network error'}).`);
                }
                return { response: proxyResponse, url: proxyUrl, requestOptions: proxyRequestOptions };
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
                        const initialFetch = await fetchAudioResponse(sourceUrl, controller);
                        const plain = await readBody(initialFetch, id, controller);
                        if (controller.signal.aborted) throw abortError();
                        const sealed = await encryptBytes(plain);
                        const savedAt = new Date().toISOString();
                        await writeTrack({ id, iv: sealed.iv, bytes: sealed.bytes, mime: AUDIO_MIME, savedAt });
                        const meta = metaFromSong(song, sealed.bytes.byteLength, savedAt);
                        await writeMeta(metaKey(id), meta);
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
                downloadedIds.delete(key);
                downloadedSizes.delete(key);
                downloadedMeta.delete(key);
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
                    return metas;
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
                const bytes = items.reduce((total, item) => total + (Number(item && item.size) || 0), 0);
                return {
                    count: items.length,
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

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

                const sourceUrl = song.url || song.streamUrl || (Array.isArray(song.downloadUrl) ? song.downloadUrl[song.downloadUrl.length - 1]?.url : null);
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

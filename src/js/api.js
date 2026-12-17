        // ============================================
        // JIOSAAVN CATALOG PROXY CLIENT (SAME-ORIGIN)
        // ============================================
        const CATALOG_API_BASE = '/api/catalog';
        const JIOSAAVN_API = CATALOG_API_BASE;

        const API_CACHE_MAX_ENTRIES = 250;
        const API_TTL_DEFAULT_MS = 10 * 60 * 1000;
        const API_TTL_LONG_MS = 15 * 60 * 1000;

        const clientSearchCache = new Map();
        const apiInFlightRequests = new Map();

        const apiCache = {
            get: (key) => {
                const entry = clientSearchCache.get(key);
                if (!entry) return undefined;
                if (Date.now() > entry.expiresAt) {
                    clientSearchCache.delete(key);
                    return undefined;
                }
                // Refresh LRU order
                clientSearchCache.delete(key);
                clientSearchCache.set(key, entry);
                return entry.value;
            },
            set: (key, value, ttlMs = API_TTL_DEFAULT_MS) => {
                if (clientSearchCache.has(key)) clientSearchCache.delete(key);
                clientSearchCache.set(key, { value, expiresAt: Date.now() + ttlMs });
                while (clientSearchCache.size > API_CACHE_MAX_ENTRIES) {
                    const oldest = clientSearchCache.keys().next().value;
                    if (oldest === undefined) break;
                    clientSearchCache.delete(oldest);
                }
            }
        };

        const API_FETCH_TIMEOUT_MS = 8000;
        const API_FETCH_MAX_ATTEMPTS = 2;

        const runCachedCoalesced = (cacheKey, fetcher, options = {}) => {
            const {
                ttlMs = API_TTL_DEFAULT_MS,
                shouldCache = (v) => Boolean(v),
                bypassCache = false,
                inflightKey = bypassCache ? `${cacheKey}:refresh` : cacheKey,
            } = options;
            if (!bypassCache) {
                const cached = apiCache.get(cacheKey);
                if (cached !== undefined) return Promise.resolve(cached);
            }
            if (apiInFlightRequests.has(inflightKey)) return apiInFlightRequests.get(inflightKey);

            const promise = (async () => {
                try {
                    const result = await fetcher();
                    if (shouldCache(result)) {
                        apiCache.set(cacheKey, result, ttlMs);
                    }
                    return result;
                } finally {
                    if (apiInFlightRequests.get(inflightKey) === promise) {
                        apiInFlightRequests.delete(inflightKey);
                    }
                }
            })();

            apiInFlightRequests.set(inflightKey, promise);
            return promise;
        };

        const isNetworkOffline = () => {
            if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                return window.__dtunesIsOffline();
            }
            return typeof navigator !== 'undefined' && !navigator.onLine;
        };

        const QUALITY_BITRATES = { low: 96, medium: 160, high: 320 };

        const createAbortError = () => (typeof DOMException === 'function'
            ? new DOMException('Download cancelled', 'AbortError')
            : Object.assign(new Error('Download cancelled'), { name: 'AbortError' }));

        const parseBitrate = (value) => {
            if (value === null || value === undefined) return null;
            if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
            const str = String(value).trim().toLowerCase();
            if (!str) return null;
            if (str === 'low') return QUALITY_BITRATES.low;
            if (str === 'medium') return QUALITY_BITRATES.medium;
            if (str === 'high') return QUALITY_BITRATES.high;
            const match = str.match(/(\d{2,3})\s*(?:kbps|k)?/i);
            if (!match) return null;
            const num = parseInt(match[1], 10);
            return Number.isFinite(num) && num > 0 ? num : null;
        };

        const parseBitrateFromUrl = (url) => {
            if (typeof url !== 'string' || !url) return null;
            const suffixMatch = url.match(/[_\-.](320|160|96|48|12)(?:kbps|k)?(?=\.[a-z0-9]{2,5}(?:[?#]|$)|[?#]|$)/i);
            if (suffixMatch) return parseInt(suffixMatch[1], 10);
            const queryMatch = url.match(/[?&](?:quality|bitrate|br)=(320|160|96|48|12)(?:kbps|k)?(?:&|$)/i);
            if (queryMatch) return parseInt(queryMatch[1], 10);
            const tokenMatch = url.match(/\b(320|160|96|48|12)\s*kbps\b/i);
            if (tokenMatch) return parseInt(tokenMatch[1], 10);
            return null;
        };

        const bitrateToQualityTier = (kbps) => {
            const num = Number(kbps);
            if (!Number.isFinite(num) || num <= 0) return null;
            if (num <= 128) return 'low';
            if (num <= 224) return 'medium';
            return 'high';
        };

        const normalizeQualityTier = (value) => {
            const str = String(value || '').toLowerCase().trim();
            if (str === 'low' || str === 'medium' || str === 'high') return str;
            const kbps = parseBitrate(str);
            if (kbps !== null) return bitrateToQualityTier(kbps) || 'high';
            return 'high';
        };

        const getQualityKey = () => normalizeQualityTier((typeof state !== 'undefined' && state && state.quality) ? state.quality : 'high');

        const detectUrlQuality = (url, declaredQuality = null) => {
            const urlBitrate = parseBitrateFromUrl(url);
            if (urlBitrate !== null) {
                return { bitrate: urlBitrate, quality: bitrateToQualityTier(urlBitrate) };
            }
            if (declaredQuality !== null && declaredQuality !== undefined && declaredQuality !== '') {
                const str = String(declaredQuality).toLowerCase().trim();
                if (str === 'low' || str === 'medium' || str === 'high') {
                    return { bitrate: QUALITY_BITRATES[str], quality: str };
                }
                const parsed = parseBitrate(declaredQuality);
                if (parsed !== null) {
                    return { bitrate: parsed, quality: bitrateToQualityTier(parsed) };
                }
            }
            return { bitrate: null, quality: null };
        };

        const extractDownloadUrlCandidates = (rawList) => {
            let list = rawList;
            if (typeof list === 'string') {
                try { list = JSON.parse(list); } catch (_) { list = []; }
            }
            if (!Array.isArray(list)) return [];
            const candidates = [];
            for (let index = 0; index < list.length; index++) {
                const item = list[index];
                const url = typeof item === 'string' ? item : (item && (item.url || item.link)) || '';
                if (!url || !/^https?:\/\//i.test(url)) continue;
                const rawQuality = item && typeof item === 'object' ? (item.bitrate ?? item.quality ?? null) : null;
                const detectedFromField = rawQuality !== null && rawQuality !== undefined ? parseBitrate(rawQuality) : null;
                const detectedFromUrl = parseBitrateFromUrl(url);
                const bitrate = detectedFromField !== null ? detectedFromField : detectedFromUrl;
                const quality = bitrate !== null
                    ? bitrateToQualityTier(bitrate)
                    : (rawQuality === 'low' || rawQuality === 'medium' || rawQuality === 'high' ? rawQuality : null);
                candidates.push({ url, bitrate, quality, index });
            }
            return candidates;
        };

        const selectStreamFromDownloadUrls = (rawList, requestedQuality = getQualityKey()) => {
            const targetQuality = normalizeQualityTier(requestedQuality);
            const targetBitrate = QUALITY_BITRATES[targetQuality];
            const candidates = extractDownloadUrlCandidates(rawList);
            if (candidates.length === 0) return null;

            const withBitrate = candidates.filter((c) => c.bitrate !== null || c.quality !== null);
            if (withBitrate.length > 0) {
                let best = withBitrate[0];
                let bestDiff = Infinity;
                for (const candidate of withBitrate) {
                    const effectiveBitrate = candidate.bitrate !== null ? candidate.bitrate : QUALITY_BITRATES[candidate.quality];
                    const diff = Math.abs(effectiveBitrate - targetBitrate);
                    if (diff < bestDiff) {
                        best = candidate;
                        bestDiff = diff;
                    } else if (diff === bestDiff) {
                        const bestMatches = best.quality === targetQuality;
                        const candMatches = candidate.quality === targetQuality;
                        if (candMatches && !bestMatches) {
                            best = candidate;
                        } else if (candMatches === bestMatches) {
                            const bestRate = best.bitrate !== null ? best.bitrate : QUALITY_BITRATES[best.quality];
                            if (targetQuality === 'low' ? effectiveBitrate < bestRate : effectiveBitrate > bestRate) {
                                best = candidate;
                            }
                        }
                    }
                }
                const resolvedBitrate = best.bitrate !== null ? best.bitrate : QUALITY_BITRATES[best.quality];
                const resolvedQuality = best.quality || bitrateToQualityTier(resolvedBitrate) || targetQuality;
                return { url: best.url, quality: resolvedQuality, bitrate: resolvedBitrate };
            }

            let chosenIndex = candidates.length - 1;
            let resolvedQuality = targetQuality;
            if (candidates.length === 1) {
                chosenIndex = 0;
            } else if (targetQuality === 'low') {
                chosenIndex = 0;
            } else if (targetQuality === 'medium') {
                chosenIndex = Math.floor(candidates.length / 2);
            } else {
                chosenIndex = candidates.length - 1;
            }
            return {
                url: candidates[chosenIndex].url,
                quality: resolvedQuality,
                bitrate: QUALITY_BITRATES[resolvedQuality]
            };
        };

        const raceWithAbort = (promise, signal) => {
            if (!signal) return promise;
            if (signal.aborted) return Promise.reject(createAbortError());
            return new Promise((resolve, reject) => {
                const onAbort = () => reject(createAbortError());
                if (typeof signal.addEventListener === 'function') {
                    signal.addEventListener('abort', onAbort, { once: true });
                }
                Promise.resolve(promise).then(
                    (val) => {
                        if (typeof signal.removeEventListener === 'function') {
                            signal.removeEventListener('abort', onAbort);
                        }
                        if (signal.aborted) reject(createAbortError());
                        else resolve(val);
                    },
                    (err) => {
                        if (typeof signal.removeEventListener === 'function') {
                            signal.removeEventListener('abort', onAbort);
                        }
                        reject(err);
                    }
                );
            });
        };

        const jiosaavnAPI = {
            fetchWithRetry: async (url, retries = API_FETCH_MAX_ATTEMPTS) => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) {
                    throw new Error('Offline');
                }
                if (isNetworkOffline()) {
                    throw new Error('Offline');
                }
                for (let i = 0; i < retries; i++) {
                    if (isNetworkOffline()) {
                        throw new Error('Offline');
                    }
                    let timeoutId = null;
                    try {
                        let fetchSignal;
                        if (typeof AbortController !== 'undefined') {
                            const controller = new AbortController();
                            timeoutId = setTimeout(() => controller.abort(), API_FETCH_TIMEOUT_MS);
                            fetchSignal = controller.signal;
                        }
                        const response = await fetch(url, fetchSignal ? { signal: fetchSignal } : undefined);
                        if (timeoutId) clearTimeout(timeoutId);
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const data = await response.json();
                        if (data.success === false) throw new Error(data.message || data.error || 'Catalog request failed');
                        return data;
                    } catch (error) {
                        if (timeoutId) clearTimeout(timeoutId);
                        if (isNetworkOffline()) {
                            throw error;
                        }
                        if (i === retries - 1) throw error;
                        await new Promise(r => setTimeout(r, 500));
                    }
                }
            },
            searchSongs: async (query, limit = 20) => {
                if (isNetworkOffline()) return [];
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return [];
                const cacheKey = `searchSongs:${normalizedQ}:${limit}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const fetchCount = Math.min(Math.max(limit * 2, 10), 30);
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`);
                        const songs = (data.data?.results || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                        return utils.deduplicateSongs(songs).slice(0, limit);
                    } catch (e) { return []; }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Array.isArray(res) && res.length > 0
                });
            },
            searchAlbums: async (query) => {
                if (isNetworkOffline()) return [];
                try {
                    const res = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/albums?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.music || 'Album'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[2]?.link || a.image?.[1]?.url || a.image?.[1]?.link || a.image?.[0]?.url || a.image?.[0]?.link || FALLBACK_ART), type: 'album'
                    }));
                } catch(e) { return []; }
            },
            searchArtists: async (query) => {
                if (isNetworkOffline()) return [];
                try {
                    const res = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/artists?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.role || 'Artist'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[2]?.link || a.image?.[1]?.url || a.image?.[1]?.link || a.image?.[0]?.url || a.image?.[0]?.link || FALLBACK_ART), type: 'artist'
                    }));
                } catch(e) { return []; }
            },
            searchAll: async (query) => {
                if (isNetworkOffline()) return { top: null, songs: [], albums: [], artists: [] };
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return { top: null, songs: [], albums: [], artists: [] };
                const cacheKey = `searchAll:${normalizedQ}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const [songs, albums, artists] = await Promise.all([
                            jiosaavnAPI.searchSongs(query, 20),
                            jiosaavnAPI.searchAlbums(query),
                            jiosaavnAPI.searchArtists(query)
                        ]);

                        const dedupedSongs = utils.deduplicateSongs(songs || []);
                        if (dedupedSongs.length === 0) return { top: null, songs: [], albums: albums || [], artists: artists || [] };
                        const top = dedupedSongs[0];
                        const remainingSongs = dedupedSongs.slice(1).filter(s => !utils.areDuplicateTracks(s, top)).slice(0, 10);
                        return { top, songs: remainingSongs, albums: albums || [], artists: artists || [] };
                    } catch(e) {
                        console.warn('[JioSaavn SearchAll] Failed:', e);
                        return { top: null, songs: [], albums: [], artists: [] };
                    }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Boolean(res && (res.top || res.albums?.length || res.artists?.length))
                });
            },
            getTrending: async (limit = 25) => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) return [];
                if (isNetworkOffline()) return [];
                const cacheKey = `trending:${limit}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    const primaryPlaylists = ['47599074', '1297282877'];
                    const allSongs = [];
                    const results = await Promise.allSettled(
                        primaryPlaylists.map((plId) => jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/playlists?id=${plId}`))
                    );
                    for (const res of results) {
                        if (res.status === 'fulfilled' && res.value?.data?.songs) {
                            const songs = res.value.data.songs.map(jiosaavnAPI.normalizeSong).filter(Boolean);
                            allSongs.push(...songs);
                        }
                    }
                    if (allSongs.length < limit) {
                        try {
                            const fallback = await jiosaavnAPI.searchSongs('Top Bollywood Hits 2026', limit);
                            allSongs.push(...fallback);
                        } catch (e) {}
                    }
                    return utils.deduplicateSongs(allSongs, { deprioritizeCompilations: true }).slice(0, limit);
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Array.isArray(res) && res.length > 0
                });
            },
            getSongSuggestions: async (id, limit = 20) => {
                if (isNetworkOffline()) return [];
                if (!id) return [];
                const cacheKey = `suggestions:${id}:${limit}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/songs/${encodeURIComponent(id)}/suggestions`);
                        const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
                        const songs = list.map(jiosaavnAPI.normalizeSong).filter(s => s && String(s.id) !== String(id));
                        return utils.deduplicateSongs(songs, { deprioritizeCompilations: true }).slice(0, limit);
                    } catch (e) { return []; }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Array.isArray(res) && res.length > 0
                });
            },
            getSong: async (id, options = {}) => {
                if (isNetworkOffline()) return null;
                if (!id) return null;
                const requestedQuality = normalizeQualityTier((options && options.quality) || getQualityKey());
                const refresh = Boolean(options && options.refresh);
                const cacheKey = `song:${id}:${requestedQuality}`;

                const fetchSong = async () => {
                    try {
                        const refreshQuery = refresh ? '?refresh=1' : '';
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/songs/${encodeURIComponent(id)}${refreshQuery}`);
                        const raw = Array.isArray(data.data) ? data.data[0] : data.data;
                        if (raw) return jiosaavnAPI.normalizeSong(raw, requestedQuality);
                        return null;
                    } catch (e) { return null; }
                };

                return runCachedCoalesced(cacheKey, fetchSong, {
                    ttlMs: API_TTL_LONG_MS,
                    shouldCache: (res) => Boolean(res && res.id),
                    bypassCache: refresh,
                    inflightKey: refresh ? `${cacheKey}:refresh` : cacheKey,
                });
            },
            getAlbum: async (id) => {
                if (isNetworkOffline()) return null;
                if (!id) return null;
                const cacheKey = `album:${id}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/albums?id=${encodeURIComponent(id)}`);
                        if (data.data) {
                            return {
                                id: data.data.id, name: utils.decodeHtml(data.data.name || data.data.title),
                                img: sanitizeImageUrl(data.data.image?.[2]?.url || data.data.image?.[2]?.link || data.data.image?.[1]?.url || data.data.image?.[1]?.link || data.data.image?.[0]?.url || data.data.image?.[0]?.link || FALLBACK_ART),
                                songs: (data.data.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean)
                            };
                        }
                        return null;
                    } catch(e) { return null; }
                }, {
                    ttlMs: API_TTL_LONG_MS,
                    shouldCache: (res) => Boolean(res && res.id)
                });
            },
            getStreamProxyUrl: (targetUrl) => `${CATALOG_API_BASE}/stream-proxy?url=${encodeURIComponent(targetUrl)}`,
            normalizeSong: (song, qualityOverride = null) => {
                if (!song) return null;
                const readUrl = (item) => (item && typeof item === 'object' ? (item.url || item.link || null) : null);
                const targetQuality = normalizeQualityTier(qualityOverride || getQualityKey());
                const dUrls = song.downloadUrl || song.download_url || [];
                const selected = selectStreamFromDownloadUrls(dUrls, targetQuality);
                let bestUrl = selected ? selected.url : null;
                if (!bestUrl && jiosaavnAPI.isStreamingUrl(song.play_url)) {
                    bestUrl = song.play_url;
                }
                const normalizedDownloadUrls = extractDownloadUrlCandidates(dUrls).map((c) => ({
                    quality: c.bitrate ? `${c.bitrate}kbps` : (c.quality || ''),
                    url: c.url
                }));
                const rawName = song.name || song.title || 'Unknown';
                const rawArtist = song.artists?.primary?.map(a => a.name).join(', ') || song.primaryArtists || song.primary_artists || song.artist || 'Unknown Artist';
                const albumObj = (song.album && typeof song.album === 'object') ? song.album : null;
                const rawAlbum = (albumObj ? (albumObj.name || albumObj.title || '') : (typeof song.album === 'string' ? song.album : ''))
                    || song.albumName
                    || song.album_name
                    || song.albumTitle
                    || '';
                const rawAlbumId = albumObj?.id || song.albumId || song.album_id || '';
                const year = Number(song.year || 0) || null;

                const artistIdSet = new Set();
                const pushArtistId = (val) => {
                    if (val === null || val === undefined) return;
                    const str = String(val).trim();
                    if (str) artistIdSet.add(str);
                };
                if (Array.isArray(song.artists?.primary)) {
                    song.artists.primary.forEach(a => pushArtistId(a && a.id));
                }
                if (Array.isArray(song.artists?.featured)) {
                    song.artists.featured.forEach(a => pushArtistId(a && a.id));
                }
                if (Array.isArray(song.artistIds)) {
                    song.artistIds.forEach(pushArtistId);
                }
                if (song.artistId) pushArtistId(song.artistId);
                if (song.artist_id) pushArtistId(song.artist_id);
                const rawPrimaryIds = song.primaryArtistsId || song.primary_artists_id || '';
                if (typeof rawPrimaryIds === 'string' && rawPrimaryIds.trim()) {
                    rawPrimaryIds.split(',').forEach(pushArtistId);
                }
                const artistIds = Array.from(artistIdSet);
                const artistId = artistIds[0] || '';
                const rawImage = readUrl(song.image?.[2]) || readUrl(song.image?.[1]) || readUrl(song.image?.[0]) || FALLBACK_ART;

                const normalized = {
                    id: song.id, name: utils.decodeHtml(rawName), artist: utils.decodeHtml(rawArtist),
                    album: rawAlbum ? utils.decodeHtml(rawAlbum) : '',
                    albumId: rawAlbumId ? String(rawAlbumId).trim() : '',
                    artistId,
                    artistIds,
                    year,
                    img: sanitizeImageUrl(rawImage),
                    url: jiosaavnAPI.isStreamingUrl(bestUrl) ? bestUrl : null,
                    ...(selected ? { quality: selected.quality } : {}),
                    ...(normalizedDownloadUrls.length > 0 ? { downloadUrl: normalizedDownloadUrls } : {}),
                    duration: Number(song.duration || 0) || 0,
                    source: 'jiosaavn'
                };
                return typeof utils.applyCanonicalArtwork === 'function'
                    ? utils.applyCanonicalArtwork(normalized)
                    : normalized;
            },
            selectStreamFromDownloadUrls,
            detectUrlQuality,
            resolveStreamUrl: async (song, options = {}) => {
                const signal = options && options.signal ? options.signal : null;
                if (signal && signal.aborted) throw createAbortError();
                if (!song || typeof song !== 'object') {
                    throw new Error('This track has no downloadable audio source.');
                }

                const requestedQuality = normalizeQualityTier((options && options.quality) || getQualityKey());
                const rawCandidates = extractDownloadUrlCandidates(song.downloadUrl || song.download_url);

                // 1. If the song already carries multi-bitrate options (or an exact tier match), pick locally.
                if (rawCandidates.length > 0) {
                    const selected = selectStreamFromDownloadUrls(rawCandidates, requestedQuality);
                    if (selected && (selected.quality === requestedQuality || rawCandidates.length >= 2)) {
                        return {
                            url: selected.url,
                            quality: selected.quality,
                            bitrate: selected.bitrate,
                            song
                        };
                    }
                }

                // 2. Check cached direct URL (only reuse if its bitrate/tier matches the requested quality).
                const directCandidate = jiosaavnAPI.isStreamingUrl(song.url)
                    ? song.url
                    : (jiosaavnAPI.isStreamingUrl(song.streamUrl) ? song.streamUrl : null);
                const directInfo = directCandidate ? detectUrlQuality(directCandidate, song.quality) : { bitrate: null, quality: null };

                if (directCandidate && directInfo.quality === requestedQuality) {
                    return {
                        url: directCandidate,
                        quality: directInfo.quality,
                        bitrate: directInfo.bitrate || QUALITY_BITRATES[directInfo.quality],
                        song
                    };
                }

                // 3. Otherwise fetch fresh track data from the catalog API for the requested quality.
                const trackId = song.saavn_id || song.id || song.songid || null;
                if (trackId && typeof jiosaavnAPI.getSong === 'function') {
                    if (isNetworkOffline()) {
                        throw new Error('You are offline. Connect to the internet to download this track.');
                    }
                    if (signal && signal.aborted) throw createAbortError();

                    const fresh = await raceWithAbort(
                        jiosaavnAPI.getSong(String(trackId), { quality: requestedQuality }),
                        signal
                    );
                    if (signal && signal.aborted) throw createAbortError();

                    if (fresh) {
                        const freshCandidates = extractDownloadUrlCandidates(fresh.downloadUrl || fresh.download_url);
                        if (freshCandidates.length > 0) {
                            const selected = selectStreamFromDownloadUrls(freshCandidates, requestedQuality);
                            if (selected && jiosaavnAPI.isStreamingUrl(selected.url)) {
                                return {
                                    url: selected.url,
                                    quality: selected.quality,
                                    bitrate: selected.bitrate,
                                    song: fresh
                                };
                            }
                        }
                        if (jiosaavnAPI.isStreamingUrl(fresh.url)) {
                            const freshInfo = detectUrlQuality(fresh.url, fresh.quality);
                            const resolvedQuality = freshInfo.quality || normalizeQualityTier(fresh.quality || requestedQuality);
                            return {
                                url: fresh.url,
                                quality: resolvedQuality,
                                bitrate: freshInfo.bitrate || QUALITY_BITRATES[resolvedQuality],
                                song: fresh
                            };
                        }
                    }
                } else if (!directCandidate && isNetworkOffline()) {
                    throw new Error('You are offline. Connect to the internet to download this track.');
                }

                // 4. Fall back to a single-tier downloadUrl or directUrl if present, recording its actual quality.
                if (rawCandidates.length > 0) {
                    const fallback = selectStreamFromDownloadUrls(rawCandidates, requestedQuality);
                    if (fallback && jiosaavnAPI.isStreamingUrl(fallback.url)) {
                        return {
                            url: fallback.url,
                            quality: fallback.quality,
                            bitrate: fallback.bitrate,
                            song
                        };
                    }
                }
                if (directCandidate) {
                    const fallbackQuality = directInfo.quality || requestedQuality;
                    return {
                        url: directCandidate,
                        quality: fallbackQuality,
                        bitrate: directInfo.bitrate || QUALITY_BITRATES[fallbackQuality],
                        song
                    };
                }

                throw new Error('This track has no downloadable audio source.');
            },
            isStreamingUrl: (url) => {
                if (typeof url !== 'string') return false;
                const trimmed = url.trim();
                if (!trimmed) return false;
                const ALLOWED_STREAM_HOSTS = ['saavncdn.com', 'cdnsrv.jio.com', 'jiocdn.com'];
                const isAllowedHost = (host) => {
                    if (!host || host.endsWith('.')) return false;
                    const lower = host.toLowerCase();
                    return ALLOWED_STREAM_HOSTS.some(
                        (suffix) => lower === suffix || lower.endsWith(`.${suffix}`)
                    );
                };
                const isAllowedHttpsAudioUrl = (candidate) => {
                    if (typeof candidate !== 'string' || !candidate) return false;
                    if (typeof URL === 'function') {
                        try {
                            const parsed = new URL(candidate);
                            if (parsed.protocol !== 'https:') return false;
                            if (parsed.username || parsed.password) return false;
                            if (parsed.port && parsed.port !== '443') return false;
                            return isAllowedHost(parsed.hostname);
                        } catch (_) {
                            return false;
                        }
                    }
                    const match = /^https:\/\/([^/?#@:]+)(?::(\d+))?(?:[/?#]|$)/i.exec(candidate);
                    if (!match) return false;
                    if (match[2] && match[2] !== '443') return false;
                    return isAllowedHost(match[1]);
                };

                const extractProxyTarget = (proxyUrl) => {
                    const qIndex = proxyUrl.indexOf('?');
                    if (qIndex === -1) return null;
                    const query = proxyUrl.slice(qIndex + 1).split('#')[0];
                    for (const part of query.split('&')) {
                        const eqIndex = part.indexOf('=');
                        if (eqIndex === -1) continue;
                        if (part.slice(0, eqIndex) === 'url') {
                            try {
                                return decodeURIComponent(part.slice(eqIndex + 1).replace(/\+/g, ' '));
                            } catch (_) {
                                return null;
                            }
                        }
                    }
                    return null;
                };

                if (trimmed.startsWith('/api/catalog/stream-proxy?')) {
                    return isAllowedHttpsAudioUrl(extractProxyTarget(trimmed));
                }

                if (typeof window !== 'undefined' && window.location && window.location.origin && trimmed.startsWith(`${window.location.origin}/api/catalog/stream-proxy?`)) {
                    return isAllowedHttpsAudioUrl(extractProxyTarget(trimmed));
                }

                return isAllowedHttpsAudioUrl(trimmed);
            }
        };


window.jiosaavnAPI = jiosaavnAPI;

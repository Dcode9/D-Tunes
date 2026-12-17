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

        const getQualityKey = () => (typeof state !== 'undefined' && state && state.quality) ? state.quality : 'high';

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
            searchSongs: async (query, limit = 20, options = {}) => {
                const throwOnError = Boolean(options && options.throwOnError);
                if (isNetworkOffline()) {
                    if (throwOnError) throw new Error('Offline');
                    return [];
                }
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return [];
                const cacheKey = `searchSongs:${normalizedQ}:${limit}:${getQualityKey()}`;

                try {
                    return await runCachedCoalesced(cacheKey, async () => {
                        const fetchCount = Math.min(Math.max(limit * 2, 10), 30);
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`);
                        const songs = (data.data?.results || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                        return utils.deduplicateSongs(songs).slice(0, limit);
                    }, {
                        ttlMs: API_TTL_DEFAULT_MS,
                        shouldCache: (res) => Array.isArray(res) && res.length > 0
                    });
                } catch (e) {
                    if (throwOnError) throw e;
                    return [];
                }
            },
            searchAlbums: async (query, options = {}) => {
                const throwOnError = Boolean(options && options.throwOnError);
                if (isNetworkOffline()) {
                    if (throwOnError) throw new Error('Offline');
                    return [];
                }
                try {
                    const res = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/albums?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.music || 'Album'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[2]?.link || a.image?.[1]?.url || a.image?.[1]?.link || a.image?.[0]?.url || a.image?.[0]?.link || FALLBACK_ART), type: 'album'
                    }));
                } catch (e) {
                    if (throwOnError) throw e;
                    return [];
                }
            },
            searchArtists: async (query, options = {}) => {
                const throwOnError = Boolean(options && options.throwOnError);
                if (isNetworkOffline()) {
                    if (throwOnError) throw new Error('Offline');
                    return [];
                }
                try {
                    const res = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/artists?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.role || 'Artist'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[2]?.link || a.image?.[1]?.url || a.image?.[1]?.link || a.image?.[0]?.url || a.image?.[0]?.link || FALLBACK_ART), type: 'artist'
                    }));
                } catch (e) {
                    if (throwOnError) throw e;
                    return [];
                }
            },
            searchPlaylists: async (query, options = {}) => {
                const throwOnError = Boolean(options && options.throwOnError);
                if (isNetworkOffline()) {
                    if (throwOnError) throw new Error('Offline');
                    return [];
                }
                try {
                    const res = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/playlists?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(p => ({
                        id: p.id,
                        name: utils.decodeHtml(p.title || p.name || 'Unknown'),
                        artist: utils.decodeHtml(p.subtitle || p.description || (p.songCount ? `${p.songCount} songs` : 'Playlist')),
                        img: sanitizeImageUrl(p.image?.[2]?.url || p.image?.[1]?.url || p.image?.[0]?.url || FALLBACK_ART),
                        type: 'playlist'
                    }));
                } catch (e) {
                    if (throwOnError) throw e;
                    return [];
                }
            },
            searchAll: async (query) => {
                if (isNetworkOffline()) return { top: null, songs: [], albums: [], artists: [], playlists: [], error: 'offline' };
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return { top: null, songs: [], albums: [], artists: [], playlists: [], error: null };
                const cacheKey = `searchAll:${normalizedQ}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const results = await Promise.allSettled([
                            jiosaavnAPI.searchSongs(query, 20, { throwOnError: true }),
                            jiosaavnAPI.searchAlbums(query, { throwOnError: true }),
                            jiosaavnAPI.searchArtists(query, { throwOnError: true }),
                            jiosaavnAPI.searchPlaylists(query, { throwOnError: true })
                        ]);

                        const allRejected = results.every(r => r.status === 'rejected');
                        if (allRejected) {
                            const offlineErr = isNetworkOffline() || results.some(r => r.reason && r.reason.message === 'Offline');
                            return { top: null, songs: [], albums: [], artists: [], playlists: [], error: offlineErr ? 'offline' : 'network' };
                        }

                        const songs = results[0].status === 'fulfilled' && Array.isArray(results[0].value) ? results[0].value : [];
                        const albums = results[1].status === 'fulfilled' && Array.isArray(results[1].value) ? results[1].value : [];
                        const artists = results[2].status === 'fulfilled' && Array.isArray(results[2].value) ? results[2].value : [];
                        const playlists = results[3].status === 'fulfilled' && Array.isArray(results[3].value) ? results[3].value : [];

                        const dedupedSongs = utils.deduplicateSongs(songs || []);
                        if (dedupedSongs.length === 0) {
                            return { top: null, songs: [], albums, artists, playlists, error: null };
                        }
                        const top = dedupedSongs[0];
                        const remainingSongs = dedupedSongs.slice(1).filter(s => !utils.areDuplicateTracks(s, top)).slice(0, 10);
                        return { top, songs: remainingSongs, albums, artists, playlists, error: null };
                    } catch (e) {
                        console.warn('[JioSaavn SearchAll] Failed:', e);
                        const offlineErr = isNetworkOffline() || (e && e.message === 'Offline');
                        return { top: null, songs: [], albums: [], artists: [], playlists: [], error: offlineErr ? 'offline' : 'network' };
                    }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Boolean(res && !res.error && (res.top || res.songs?.length || res.albums?.length || res.artists?.length || res.playlists?.length))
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
                const refresh = Boolean(options && options.refresh);
                const cacheKey = `song:${id}:${getQualityKey()}`;

                const fetchSong = async () => {
                    try {
                        const refreshQuery = refresh ? '?refresh=1' : '';
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/songs/${encodeURIComponent(id)}${refreshQuery}`);
                        const raw = Array.isArray(data.data) ? data.data[0] : data.data;
                        if (raw) return jiosaavnAPI.normalizeSong(raw);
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
            normalizeSong: (song) => {
                if (!song) return null;
                const dUrls = Array.isArray(song.downloadUrl) ? song.downloadUrl : [];
                const readUrl = (item) => (item && typeof item === 'object' ? (item.url || item.link || null) : null);
                let bestUrl = null;

                if (dUrls.length > 0) {
                    let preferredIdx = dUrls.length - 1;
                    if (state.quality === 'low') preferredIdx = 0;
                    else if (state.quality === 'medium') preferredIdx = Math.floor(dUrls.length / 2);

                    const preferredCandidate = readUrl(dUrls[preferredIdx]);
                    if (jiosaavnAPI.isStreamingUrl(preferredCandidate)) {
                        bestUrl = preferredCandidate;
                    } else {
                        for (let i = dUrls.length - 1; i >= 0; i -= 1) {
                            const fallbackCandidate = readUrl(dUrls[i]);
                            if (jiosaavnAPI.isStreamingUrl(fallbackCandidate)) {
                                bestUrl = fallbackCandidate;
                                break;
                            }
                        }
                    }
                } else if (jiosaavnAPI.isStreamingUrl(song.play_url)) {
                    bestUrl = song.play_url;
                }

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
                    duration: Number(song.duration || 0) || 0,
                    source: 'jiosaavn'
                };
                return typeof utils.applyCanonicalArtwork === 'function'
                    ? utils.applyCanonicalArtwork(normalized)
                    : normalized;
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

        // ============================================
        // JIOSAAVN API CORE
        // ============================================
        const JIOSAAVN_API_ENDPOINTS = ['https://jiosaavn-api-taupe-phi.vercel.app/api'];
        let currentApiIndex = 0; let JIOSAAVN_API = JIOSAAVN_API_ENDPOINTS[currentApiIndex];
        function switchToNextApi() { currentApiIndex = (currentApiIndex + 1) % JIOSAAVN_API_ENDPOINTS.length; JIOSAAVN_API = JIOSAAVN_API_ENDPOINTS[currentApiIndex]; return currentApiIndex !== 0; }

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

        const runCachedCoalesced = (cacheKey, fetcher, options = {}) => {
            const { ttlMs = API_TTL_DEFAULT_MS, shouldCache = (v) => Boolean(v) } = options;
            const cached = apiCache.get(cacheKey);
            if (cached !== undefined) return Promise.resolve(cached);
            if (apiInFlightRequests.has(cacheKey)) return apiInFlightRequests.get(cacheKey);

            const promise = (async () => {
                try {
                    const result = await fetcher();
                    if (shouldCache(result)) {
                        apiCache.set(cacheKey, result, ttlMs);
                    }
                    return result;
                } finally {
                    apiInFlightRequests.delete(cacheKey);
                }
            })();

            apiInFlightRequests.set(cacheKey, promise);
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
            fetchWithRetry: async (url, retries = 3) => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) {
                    throw new Error('Offline');
                }
                if (isNetworkOffline()) {
                    throw new Error('Offline');
                }
                let apiSwitchAttempts = JIOSAAVN_API_ENDPOINTS.length;
                while (apiSwitchAttempts > 0) {
                    for (let i = 0; i < retries; i++) {
                        if (isNetworkOffline()) {
                            throw new Error('Offline');
                        }
                        let timeoutId = null;
                        try {
                            const currentUrl = url.replace(/https:\/\/[^\/]+\/api/, JIOSAAVN_API);
                            let fetchSignal;
                            if (typeof AbortController !== 'undefined') {
                                const controller = new AbortController();
                                timeoutId = setTimeout(() => controller.abort(), 4000);
                                fetchSignal = controller.signal;
                            }
                            const response = await fetch(currentUrl, fetchSignal ? { signal: fetchSignal } : undefined);
                            if (timeoutId) clearTimeout(timeoutId);
                            if (!response.ok) throw new Error(`HTTP ${response.status}`);
                            const data = await response.json();
                            if (data.success === false) throw new Error(data.message);
                            return data;
                        } catch (error) {
                            if (timeoutId) clearTimeout(timeoutId);
                            if (isNetworkOffline()) {
                                throw error;
                            }
                            if (i === retries - 1) { if (switchToNextApi()) { apiSwitchAttempts--; break; } }
                            if (i === retries - 1) throw error; await new Promise(r => setTimeout(r, 600));
                        }
                    }
                    if (apiSwitchAttempts > 0 && apiSwitchAttempts < JIOSAAVN_API_ENDPOINTS.length) continue; break;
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
                        const fetchCount = limit <= 3 ? 5 : Math.min(limit * 2, 24);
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
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[1]?.url || a.image?.[0]?.url || FALLBACK_ART), type: 'album'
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
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[1]?.url || a.image?.[0]?.url || FALLBACK_ART), type: 'artist'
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
                    // Tier 1: Server-side daily LLM-curated trending endpoint (cached once/day in IST)
                    try {
                        const res = await fetch(`/api/catalog/trending?limit=${encodeURIComponent(limit)}`);
                        if (res && res.ok) {
                            const payload = await res.json();
                            const list = payload?.data?.songs || payload?.songs || [];
                            if (Array.isArray(list) && list.length > 0) {
                                const normalized = list.map((s) => {
                                    if (!s) return null;
                                    const base = s.raw_metadata_json ? jiosaavnAPI.normalizeSong(s.raw_metadata_json) : null;
                                    if (base && base.id) return base;
                                    return {
                                        id: s.id || s.saavn_id,
                                        name: utils.decodeHtml(s.name || s.title || 'Unknown'),
                                        artist: utils.decodeHtml(s.artist || s.primaryArtists || 'Unknown Artist'),
                                        img: sanitizeImageUrl(s.img || s.image_url || FALLBACK_ART),
                                        url: jiosaavnAPI.isStreamingUrl(s.url || s.play_url) ? (s.url || s.play_url) : null,
                                        duration: s.duration || s.duration_seconds || 0,
                                        source: 'jiosaavn'
                                    };
                                }).filter((s) => s && s.id);
                                if (normalized.length > 0) {
                                    return utils.deduplicateSongs(normalized).slice(0, limit);
                                }
                            }
                        }
                    } catch (_) {}

                    // Tier 2: Direct live JioSaavn editorial charts fallback
                    const primaryPlaylists = ['1134548194', '47599074', '1261305331'];
                    const allSongs = [];
                    const results = await Promise.allSettled(
                        primaryPlaylists.map((plId) => jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/playlists?id=${plId}&limit=30`))
                    );
                    for (const res of results) {
                        if (res.status === 'fulfilled' && res.value?.data?.songs) {
                            const songs = res.value.data.songs.map(jiosaavnAPI.normalizeSong).filter(Boolean);
                            allSongs.push(...songs);
                        }
                    }
                    if (allSongs.length < limit) {
                        try {
                            const fallback = await jiosaavnAPI.searchSongs('Latest Hindi Hits 2026', limit);
                            allSongs.push(...fallback);
                        } catch (e) {}
                    }
                    return utils.deduplicateSongs(allSongs).slice(0, limit);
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
                        return utils.deduplicateSongs(songs).slice(0, limit);
                    } catch (e) { return []; }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Array.isArray(res) && res.length > 0
                });
            },
            getSong: async (id) => {
                if (isNetworkOffline()) return null;
                if (!id) return null;
                const cacheKey = `song:${id}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/songs/${id}`);
                        if (data.data && data.data.length > 0) return jiosaavnAPI.normalizeSong(data.data[0]);
                        return null;
                    } catch (e) { return null; }
                }, {
                    ttlMs: API_TTL_LONG_MS,
                    shouldCache: (res) => Boolean(res && res.id)
                });
            },
            getAlbum: async (id) => {
                if (isNetworkOffline()) return null;
                if (!id) return null;
                const cacheKey = `album:${id}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const data = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/albums?id=${id}`);
                        if (data.data) {
                            return {
                                id: data.data.id, name: utils.decodeHtml(data.data.name || data.data.title),
                                img: sanitizeImageUrl(data.data.image?.[2]?.url || data.data.image?.[1]?.url || FALLBACK_ART),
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
            normalizeSong: (song) => {
                if (!song) return null; let bestUrl = null; const dUrls = song.downloadUrl || [];
                
                if(dUrls.length > 0) {
                    if (state.quality === 'low') bestUrl = dUrls[0].url; 
                    else if (state.quality === 'medium') bestUrl = dUrls[Math.floor(dUrls.length/2)].url; 
                    else bestUrl = dUrls[dUrls.length - 1].url; 
                }
                
                const rawName = song.name || song.title || 'Unknown';
                const rawArtist = song.artists?.primary?.map(a => a.name).join(', ') || song.primaryArtists || 'Unknown Artist';
                return {
                    id: song.id, name: utils.decodeHtml(rawName), artist: utils.decodeHtml(rawArtist),
                    img: sanitizeImageUrl(song.image?.[2]?.url || song.image?.[1]?.url || song.image?.[0]?.url || FALLBACK_ART),
                    url: jiosaavnAPI.isStreamingUrl(bestUrl) ? bestUrl : null,
                    duration: song.duration || 0,
                    source: 'jiosaavn'
                };
            },
            isStreamingUrl: (url) => !!(url && (url.startsWith('http://') || url.startsWith('https://')))
        };


window.jiosaavnAPI = jiosaavnAPI;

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
            searchSongs: async (query, limit = 20) => {
                if (isNetworkOffline()) return [];
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return [];
                const cacheKey = `searchSongs:${normalizedQ}:${limit}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const fetchCount = limit <= 3 ? 5 : Math.min(limit * 2, 24);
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
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[1]?.url || a.image?.[0]?.url || FALLBACK_ART), type: 'album'
                    }));
                } catch(e) { return []; }
            },
            searchArtists: async (query) => {
                if (isNetworkOffline()) return [];
                try {
                    const res = await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/artists?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.role || 'Artist'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[1]?.url || a.image?.[0]?.url || FALLBACK_ART), type: 'artist'
                    }));
                } catch(e) { return []; }
            },
            searchTopQuery: async (query) => {
                if (isNetworkOffline()) return null;
                const normalizedQ = (query || '').trim();
                if (!normalizedQ) return null;
                try {
                    const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/search/top-query?query=${encodeURIComponent(normalizedQ)}`);
                    const list = data?.data?.results || data?.results || [];
                    const first = Array.isArray(list) ? list[0] : null;
                    if (!first || !first.id) return null;
                    const rawType = String(first.type || 'song').toLowerCase();
                    const type = ['song', 'artist', 'album', 'playlist'].includes(rawType) ? rawType : 'song';
                    const img = sanitizeImageUrl(
                        (Array.isArray(first.image) ? (first.image[first.image.length - 1]?.url || first.image[0]?.url) : first.image) || FALLBACK_ART
                    );
                    return {
                        id: String(first.id),
                        name: utils.decodeHtml(first.title || first.name || ''),
                        artist: utils.decodeHtml(first.primaryArtists || first.singers || first.description || (type.charAt(0).toUpperCase() + type.slice(1))),
                        description: utils.decodeHtml(first.description || ''),
                        img,
                        type,
                        fromTopQuery: true,
                    };
                } catch (_) {
                    return null;
                }
            },
            searchAll: async (query) => {
                if (isNetworkOffline()) return { top: null, songs: [], albums: [], artists: [] };
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return { top: null, songs: [], albums: [], artists: [] };
                const cacheKey = `searchAll:${normalizedQ}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const [topMatch, songs, albums, artists] = await Promise.all([
                            jiosaavnAPI.searchTopQuery(query),
                            jiosaavnAPI.searchSongs(query, 20),
                            jiosaavnAPI.searchAlbums(query),
                            jiosaavnAPI.searchArtists(query)
                        ]);

                        const dedupedSongs = utils.deduplicateSongs(songs || []);
                        let top = null;
                        let remainingSongs = dedupedSongs.slice(0, 10);

                        if (topMatch && topMatch.id && topMatch.name) {
                            if (topMatch.type === 'song') {
                                const hydrated = dedupedSongs.find((s) => String(s.id) === String(topMatch.id))
                                    || dedupedSongs.find((s) => (s.name || '').toLowerCase() === topMatch.name.toLowerCase());
                                if (hydrated) {
                                    top = hydrated;
                                    remainingSongs = dedupedSongs.filter((s) => String(s.id) !== String(top.id) && !utils.areDuplicateTracks(s, top)).slice(0, 10);
                                }
                            } else {
                                top = topMatch;
                                remainingSongs = dedupedSongs.slice(0, 10);
                            }
                        }

                        if (!top && dedupedSongs.length > 0) {
                            top = dedupedSongs[0];
                            remainingSongs = dedupedSongs.slice(1).filter(s => !utils.areDuplicateTracks(s, top)).slice(0, 10);
                        }

                        if (!top && (albums?.length || artists?.length)) {
                            top = (artists && artists[0]) || (albums && albums[0]) || null;
                        }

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
            getCapabilities: async () => {
                if (isNetworkOffline()) return { apiVersion: 1, supportsExtended: false, features: {} };
                return runCachedCoalesced('api2:capabilities', async () => {
                    try {
                        const res = await fetch('/api/catalog/capabilities');
                        if (!res || !res.ok) return { apiVersion: 1, supportsExtended: false, features: {} };
                        const json = await res.json();
                        return json && typeof json === 'object' ? json : { apiVersion: 1, supportsExtended: false, features: {} };
                    } catch (_) {
                        return { apiVersion: 1, supportsExtended: false, features: {} };
                    }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Boolean(v) });
            },
            getCharts: async () => {
                if (isNetworkOffline()) return [];
                return runCachedCoalesced('api2:charts', async () => {
                    try {
                        const res = await fetch('/api/catalog/charts');
                        if (!res || !res.ok) return [];
                        const json = await res.json();
                        const raw = Array.isArray(json?.data) ? json.data : (json?.data?.results || json?.data?.charts || []);
                        return Array.isArray(raw) ? raw : [];
                    } catch (_) { return []; }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            getMoods: async () => {
                if (isNetworkOffline()) return [];
                return runCachedCoalesced('api2:moods', async () => {
                    try {
                        const res = await fetch('/api/catalog/moods');
                        if (!res || !res.ok) return [];
                        const json = await res.json();
                        const raw = Array.isArray(json?.data) ? json.data : (json?.data?.results || json?.data?.moods || []);
                        return Array.isArray(raw) ? raw : [];
                    } catch (_) { return []; }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            getGenres: async () => {
                if (isNetworkOffline()) return [];
                return runCachedCoalesced('api2:genres', async () => {
                    try {
                        const res = await fetch('/api/catalog/genres');
                        if (!res || !res.ok) return [];
                        const json = await res.json();
                        const raw = Array.isArray(json?.data) ? json.data : (json?.data?.results || json?.data?.genres || []);
                        return Array.isArray(raw) ? raw : [];
                    } catch (_) { return []; }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            getDiscover: async () => {
                if (isNetworkOffline()) return [];
                return runCachedCoalesced('api2:discover', async () => {
                    try {
                        const res = await fetch('/api/catalog/discover');
                        if (!res || !res.ok) return [];
                        const json = await res.json();
                        const raw = Array.isArray(json?.data) ? json.data : (json?.data?.results || json?.data?.discover || []);
                        return Array.isArray(raw) ? raw : [];
                    } catch (_) { return []; }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            getRadio: async () => {
                if (isNetworkOffline()) return [];
                return runCachedCoalesced('api2:radio', async () => {
                    try {
                        const res = await fetch('/api/catalog/radio');
                        if (!res || !res.ok) return [];
                        const json = await res.json();
                        const raw = Array.isArray(json?.data) ? json.data : (json?.data?.results || []);
                        return Array.isArray(raw) ? raw : [];
                    } catch (_) { return []; }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            getSongStation: async (id, limit = 20) => {
                if (isNetworkOffline() || !id) return [];
                const cacheKey = `api2:station:${id}:${limit}:${getQualityKey()}`;
                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const res = await fetch(`/api/catalog/songs/${encodeURIComponent(id)}/station?limit=${encodeURIComponent(limit)}`);
                        if (res && res.ok) {
                            const json = await res.json();
                            const list = Array.isArray(json?.data) ? json.data : (json?.data?.results || json?.data?.songs || []);
                            const songs = list.map(jiosaavnAPI.normalizeSong).filter((s) => s && String(s.id) !== String(id));
                            if (songs.length > 0) return utils.deduplicateSongs(songs).slice(0, limit);
                        }
                    } catch (_) {}
                    return jiosaavnAPI.getSongSuggestions(id, limit);
                }, { ttlMs: API_TTL_DEFAULT_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            getRelatedArtists: async (artistId) => {
                if (isNetworkOffline() || !artistId) return [];
                return runCachedCoalesced(`api2:artist-related:${artistId}`, async () => {
                    try {
                        const res = await fetch(`/api/catalog/artists/${encodeURIComponent(artistId)}/related`);
                        if (!res || !res.ok) return [];
                        const json = await res.json();
                        const raw = Array.isArray(json?.data) ? json.data : (json?.data?.results || json?.data?.artists || []);
                        return Array.isArray(raw) ? raw : [];
                    } catch (_) { return []; }
                }, { ttlMs: API_TTL_LONG_MS, shouldCache: (v) => Array.isArray(v) && v.length > 0 });
            },
            isStreamingUrl: (url) => !!(url && (url.startsWith('http://') || url.startsWith('https://')))
        };


window.jiosaavnAPI = jiosaavnAPI;

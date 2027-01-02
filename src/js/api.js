        // ============================================
        // JIOSAAVN API CORE
        // ============================================
        const JIOSAAVN_API_ENDPOINTS = ['https://jiosaavn-api-taupe-phi.vercel.app/api'];
        let currentApiIndex = 0; let JIOSAAVN_API = JIOSAAVN_API_ENDPOINTS[currentApiIndex];
        function switchToNextApi() { currentApiIndex = (currentApiIndex + 1) % JIOSAAVN_API_ENDPOINTS.length; JIOSAAVN_API = JIOSAAVN_API_ENDPOINTS[currentApiIndex]; return currentApiIndex !== 0; }

        const DEFAULT_CATALOG_PROXY_ORIGIN = 'https://tunes.d-verse.in';
        const ALLOWED_STREAM_PROXY_CDN_SUFFIXES = ['saavncdn.com', 'cdnsrv.jio.com', 'jiocdn.com'];

        const getCatalogOrigin = () => {
            try {
                if (typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
                    return window.location.origin;
                }
            } catch (_) {}
            return DEFAULT_CATALOG_PROXY_ORIGIN;
        };

        const getCatalogProxyBase = () => `${getCatalogOrigin()}/api/catalog`;

        const isAllowedStreamProxyHost = (hostname) => {
            const host = String(hostname || '').toLowerCase();
            if (!host) return false;
            return ALLOWED_STREAM_PROXY_CDN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
        };

        const isProxyEligibleStreamUrl = (rawUrl) => {
            if (typeof rawUrl !== 'string') return false;
            const trimmed = rawUrl.trim();
            if (!trimmed) return false;
            if (/^(?:blob:|data:|dtunes-media:)/i.test(trimmed)) return false;
            if (trimmed.includes('/api/catalog/stream-proxy')) return false;
            try {
                const parsed = new URL(trimmed);
                if (parsed.protocol !== 'https:') return false;
                return isAllowedStreamProxyHost(parsed.hostname);
            } catch (_) {
                return false;
            }
        };

        const extractCatalogSubpath = (url) => {
            if (typeof url !== 'string' || !url) return null;
            const proxyMatch = url.match(/^(?:https?:\/\/[^/]+)?\/api\/catalog(\/.*)$/);
            if (proxyMatch) return proxyMatch[1];
            const directMatch = url.match(/^https?:\/\/[^/]+\/api(\/.*)$/);
            if (directMatch) return directMatch[1];
            if (url.startsWith('/')) return url;
            return null;
        };

        const stripRefreshParam = (subpath) => {
            if (typeof subpath !== 'string' || !subpath.includes('refresh=')) return subpath;
            try {
                const parsed = new URL(subpath, 'https://placeholder.local');
                parsed.searchParams.delete('refresh');
                const qs = parsed.searchParams.toString();
                return `${parsed.pathname}${qs ? `?${qs}` : ''}`;
            } catch (_) {
                return subpath.replace(/([?&])refresh=[^&]*&?/g, '$1').replace(/[?&]$/, '');
            }
        };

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

        const fetchJsonWithTimeout = async (targetUrl, timeoutMs = 4500) => {
            let timeoutId = null;
            try {
                let fetchSignal;
                if (typeof AbortController !== 'undefined') {
                    const controller = new AbortController();
                    timeoutId = setTimeout(() => controller.abort(), timeoutMs);
                    fetchSignal = controller.signal;
                }
                const response = await fetch(targetUrl, fetchSignal ? { signal: fetchSignal } : undefined);
                if (timeoutId) clearTimeout(timeoutId);
                if (!response.ok) {
                    const err = new Error(`HTTP ${response.status}`);
                    err.status = response.status;
                    throw err;
                }
                const data = await response.json();
                if (data && data.success === false) {
                    const err = new Error(data.message || data.error || 'Catalog request failed');
                    err.status = response.status;
                    throw err;
                }
                return data;
            } catch (error) {
                if (timeoutId) clearTimeout(timeoutId);
                throw error;
            }
        };

        const jiosaavnAPI = {
            getCatalogProxyBase,
            isProxyEligibleStreamUrl,
            getStreamProxyUrl: (url) => {
                if (!isProxyEligibleStreamUrl(url)) return null;
                return `${getCatalogProxyBase()}/stream-proxy?url=${encodeURIComponent(url.trim())}`;
            },
            fetchCatalog: async (subpath, retries = 2) => {
                const cleanPath = String(subpath || '').startsWith('/') ? subpath : `/${subpath}`;
                return jiosaavnAPI.fetchWithRetry(`${getCatalogProxyBase()}${cleanPath}`, retries);
            },
            fetchWithRetry: async (url, retries = 3) => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) {
                    throw new Error('Offline');
                }
                if (isNetworkOffline()) {
                    throw new Error('Offline');
                }

                const subpath = extractCatalogSubpath(url);
                const candidates = [];
                if (subpath) {
                    const proxyBase = getCatalogProxyBase();
                    const isTrendingPath = /^\/trending(?:[/?]|$)/.test(subpath);
                    candidates.push({ url: `${proxyBase}${subpath}`, isProxy: true, timeoutMs: isTrendingPath ? 10500 : 4500 });
                    const isProxyOnlyPath = /^\/(?:trending|health|stream-proxy)(?:[/?]|$)/.test(subpath);
                    if (!isProxyOnlyPath) {
                        const directSubpath = stripRefreshParam(subpath);
                        for (const endpoint of JIOSAAVN_API_ENDPOINTS) {
                            candidates.push({ url: `${endpoint}${directSubpath}`, isProxy: false, timeoutMs: 4000 });
                        }
                    }
                } else {
                    candidates.push({ url, isProxy: false, timeoutMs: 4000 });
                }

                let lastError = null;
                for (let c = 0; c < candidates.length; c++) {
                    const candidate = candidates[c];
                    const attempts = candidate.isProxy ? 1 : Math.max(1, Math.min(retries, 2));
                    for (let i = 0; i < attempts; i++) {
                        if (isNetworkOffline()) {
                            throw new Error('Offline');
                        }
                        try {
                            return await fetchJsonWithTimeout(candidate.url, candidate.timeoutMs);
                        } catch (error) {
                            lastError = error;
                            if (isNetworkOffline()) {
                                throw error;
                            }
                            if (candidate.isProxy) {
                                // On proxy failure (network error, timeout, 5xx, or 429), fall back to direct mirror
                                break;
                            }
                            if (i < attempts - 1) {
                                await new Promise((r) => setTimeout(r, 400));
                            }
                        }
                    }
                }
                throw lastError || new Error('Catalog request failed');
            },
            _attachApiError: (target, meta) => {
                if (target && (typeof target === 'object' || Array.isArray(target))) {
                    try {
                        Object.defineProperty(target, '_apiError', {
                            value: meta || { offline: false, message: 'Catalog request failed' },
                            enumerable: false,
                            configurable: true,
                        });
                    } catch (_) {}
                }
                return target;
            },
            searchSongs: async (query, limit = 20) => {
                if (isNetworkOffline()) return jiosaavnAPI._attachApiError([], { offline: true, message: 'You appear to be offline.' });
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return [];
                const cacheKey = `searchSongs:${normalizedQ}:${limit}:${getQualityKey()}`;

                return runCachedCoalesced(cacheKey, async () => {
                    try {
                        const fetchCount = limit <= 3 ? 5 : Math.min(limit * 2, 24);
                        const data = await jiosaavnAPI.fetchCatalog(`/search/songs?query=${encodeURIComponent(query)}&limit=${fetchCount}`);
                        const songs = (data.data?.results || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                        return utils.deduplicateSongs(songs).slice(0, limit);
                    } catch (e) {
                        return jiosaavnAPI._attachApiError([], { offline: isNetworkOffline(), message: 'Unable to reach the music catalog right now.' });
                    }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Array.isArray(res) && res.length > 0 && !res._apiError
                });
            },
            searchAlbums: async (query) => {
                if (isNetworkOffline()) return jiosaavnAPI._attachApiError([], { offline: true, message: 'You appear to be offline.' });
                try {
                    const res = await jiosaavnAPI.fetchCatalog(`/search/albums?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.music || 'Album'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[1]?.url || a.image?.[0]?.url || FALLBACK_ART),
                        year: a.year ? String(a.year) : '',
                        type: 'album'
                    }));
                } catch(e) {
                    return jiosaavnAPI._attachApiError([], { offline: isNetworkOffline(), message: 'Unable to reach the music catalog right now.' });
                }
            },
            searchArtists: async (query) => {
                if (isNetworkOffline()) return jiosaavnAPI._attachApiError([], { offline: true, message: 'You appear to be offline.' });
                try {
                    const res = await jiosaavnAPI.fetchCatalog(`/search/artists?query=${encodeURIComponent(query)}&limit=8`);
                    return (res.data?.results || []).map(a => ({
                        id: a.id, name: utils.decodeHtml(a.title || a.name || 'Unknown'), artist: utils.decodeHtml(a.description || a.role || 'Artist'),
                        img: sanitizeImageUrl(a.image?.[2]?.url || a.image?.[1]?.url || a.image?.[0]?.url || FALLBACK_ART), type: 'artist'
                    }));
                } catch(e) {
                    return jiosaavnAPI._attachApiError([], { offline: isNetworkOffline(), message: 'Unable to reach the music catalog right now.' });
                }
            },
            searchAll: async (query) => {
                if (isNetworkOffline()) {
                    return jiosaavnAPI._attachApiError({ top: null, songs: [], albums: [], artists: [] }, { offline: true, message: 'You appear to be offline.' });
                }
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
                        const anyResults = dedupedSongs.length > 0 || (albums && albums.length > 0) || (artists && artists.length > 0);
                        const firstError = songs?._apiError || albums?._apiError || artists?._apiError || null;
                        if (dedupedSongs.length === 0) {
                            const emptyRes = { top: null, songs: [], albums: albums || [], artists: artists || [] };
                            if (!anyResults && firstError) {
                                return jiosaavnAPI._attachApiError(emptyRes, firstError);
                            }
                            return emptyRes;
                        }
                        const top = dedupedSongs[0];
                        const remainingSongs = dedupedSongs.slice(1).filter(s => !utils.areDuplicateTracks(s, top)).slice(0, 10);
                        return { top, songs: remainingSongs, albums: albums || [], artists: artists || [] };
                    } catch(e) {
                        console.warn('[JioSaavn SearchAll] Failed:', e);
                        return jiosaavnAPI._attachApiError(
                            { top: null, songs: [], albums: [], artists: [] },
                            { offline: isNetworkOffline(), message: 'Unable to reach the music catalog right now.' }
                        );
                    }
                }, {
                    ttlMs: API_TTL_DEFAULT_MS,
                    shouldCache: (res) => Boolean(res && !res._apiError && (res.top || res.albums?.length || res.artists?.length))
                });
            },
            getTrending: async (limit = 25) => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) return [];
                if (isNetworkOffline()) return [];
                const cacheKey = `trending:${limit}:${getQualityKey()}`;
                const attachTrendingMeta = (songs, meta) => {
                    if (Array.isArray(songs)) {
                        try {
                            Object.defineProperty(songs, '_trendingMeta', {
                                value: meta,
                                enumerable: false,
                                configurable: true,
                            });
                        } catch (_) {}
                    }
                    return songs;
                };

                return runCachedCoalesced(cacheKey, async () => {
                    // Tier 1: Server-side daily LLM-curated trending endpoint (cached once/day in IST)
                    try {
                        const proxyTrending = await jiosaavnAPI.fetchWithRetry(
                            `${getCatalogOrigin()}/api/catalog/trending?limit=${encodeURIComponent(String(limit))}`,
                            1
                        );
                        const list = proxyTrending?.data?.songs || proxyTrending?.songs || [];
                        if (Array.isArray(list) && list.length > 0) {
                            const normalized = list.map((s) => {
                                if (!s) return null;
                                if (s.raw_metadata_json) {
                                    const fromRaw = jiosaavnAPI.normalizeSong(s.raw_metadata_json);
                                    if (fromRaw && fromRaw.id) return fromRaw;
                                }
                                return jiosaavnAPI.normalizeSong(s);
                            }).filter(Boolean);
                            if (normalized.length > 0) {
                                const serverMeta = proxyTrending?.data?.meta || proxyTrending?.meta || {};
                                const deduped = utils.deduplicateSongs(normalized).slice(0, limit);
                                return attachTrendingMeta(deduped, {
                                    source: serverMeta.curated === false ? 'fallback' : 'curated',
                                    curated: serverMeta.curated !== false,
                                    curatedBy: serverMeta.curatedBy || 'charts',
                                    dateKey: serverMeta.dateKey || null,
                                    stale: Boolean(serverMeta.stale),
                                });
                            }
                        }
                    } catch (_) {}

                    // Tier 2: Live JioSaavn editorial charts fallback (proxy-first with direct fallback)
                    const primaryPlaylists = ['1134548194', '47599074', '1261305331'];
                    const allSongs = [];
                    const results = await Promise.allSettled(
                        primaryPlaylists.map((plId) => jiosaavnAPI.fetchCatalog(`/playlists?id=${encodeURIComponent(plId)}&limit=30`))
                    );
                    for (const res of results) {
                        if (res.status === 'fulfilled' && res.value?.data?.songs) {
                            const songs = res.value.data.songs.map(jiosaavnAPI.normalizeSong).filter(Boolean);
                            allSongs.push(...songs);
                        }
                    }
                    if (allSongs.length < limit) {
                        try {
                            const fallback = await jiosaavnAPI.searchSongs('Top Global Hits', limit);
                            allSongs.push(...fallback);
                        } catch (e) {}
                    }
                    const fallbackDeduped = utils.deduplicateSongs(allSongs).slice(0, limit);
                    return attachTrendingMeta(fallbackDeduped, {
                        source: 'fallback',
                        curated: false,
                        curatedBy: 'client-fallback',
                        dateKey: null,
                        stale: false,
                    });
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
                        const data = await jiosaavnAPI.fetchCatalog(`/songs/${encodeURIComponent(id)}/suggestions`);
                        const list = Array.isArray(data.data) ? data.data : (data.data?.results || []);
                        const songs = list.map(jiosaavnAPI.normalizeSong).filter(s => s && String(s.id) !== String(id));
                        return utils.deduplicateSongs(songs).slice(0, limit);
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
                        const suffix = refresh ? '?refresh=1' : '';
                        const data = await jiosaavnAPI.fetchCatalog(`/songs/${encodeURIComponent(id)}${suffix}`);
                        const rawSong = Array.isArray(data.data) ? data.data[0] : data.data;
                        if (rawSong) return jiosaavnAPI.normalizeSong(rawSong);
                        return null;
                    } catch (e) { return null; }
                };

                if (refresh) {
                    const fresh = await fetchSong();
                    if (fresh && fresh.id) {
                        apiCache.set(cacheKey, fresh, API_TTL_LONG_MS);
                    }
                    return fresh;
                }

                return runCachedCoalesced(cacheKey, fetchSong, {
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
                        const data = await jiosaavnAPI.fetchCatalog(`/albums?id=${encodeURIComponent(id)}`);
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
                if (!song) return null;
                const songId = song.id || song.saavn_id;
                if (!songId) return null;

                let bestUrl = null;
                let selectedEntry = null;
                const requestedQuality = getQualityKey();
                const dUrls = Array.isArray(song.downloadUrl) ? song.downloadUrl : [];
                if (dUrls.length > 0) {
                    const preferredIdx = requestedQuality === 'low'
                        ? 0
                        : (requestedQuality === 'medium' ? Math.floor(dUrls.length / 2) : dUrls.length - 1);
                    const preferredEntry = dUrls[preferredIdx];
                    const preferredCandidate = preferredEntry?.url || preferredEntry?.link || (typeof preferredEntry === 'string' ? preferredEntry : null);
                    if (jiosaavnAPI.isStreamingUrl(preferredCandidate)) {
                        bestUrl = preferredCandidate;
                        selectedEntry = preferredEntry;
                    } else {
                        for (let i = dUrls.length - 1; i >= 0; i--) {
                            if (i === preferredIdx) continue;
                            const entry = dUrls[i];
                            const candidate = entry?.url || entry?.link || (typeof entry === 'string' ? entry : null);
                            if (jiosaavnAPI.isStreamingUrl(candidate)) {
                                bestUrl = candidate;
                                selectedEntry = entry;
                                break;
                            }
                        }
                    }
                }
                if (!bestUrl) {
                    const directCandidate = song.url || song.play_url || null;
                    if (jiosaavnAPI.isStreamingUrl(directCandidate)) {
                        bestUrl = directCandidate;
                    }
                }
                if (!bestUrl) return null;

                const rawQualityStr = String(selectedEntry?.quality || song.bitrate || song.quality || '').trim();
                const parsedBitrateMatch = rawQualityStr.match(/(\d{2,4})/);
                const fallbackBitrate = requestedQuality === 'low' ? 96 : (requestedQuality === 'medium' ? 160 : 320);
                const resolvedBitrate = parsedBitrateMatch ? parseInt(parsedBitrateMatch[1], 10) : fallbackBitrate;
                const resolvedQuality = resolvedBitrate <= 112 ? 'low' : (resolvedBitrate <= 192 ? 'medium' : 'high');

                const rawName = song.name || song.title || 'Unknown';
                const rawArtist = song.artists?.primary?.map(a => a.name).join(', ') || song.primaryArtists || song.primary_artists || song.artist || 'Unknown Artist';
                const artistIdList = [];
                const pushArtistId = (val) => {
                    const clean = String(val || '').trim();
                    if (clean && !artistIdList.includes(clean)) artistIdList.push(clean);
                };
                if (Array.isArray(song.artists?.primary)) {
                    song.artists.primary.forEach((a) => pushArtistId(a?.id || a?.artist_id));
                }
                if (Array.isArray(song.artists?.featured)) {
                    song.artists.featured.forEach((a) => pushArtistId(a?.id || a?.artist_id));
                }
                if (Array.isArray(song.artistIds)) {
                    song.artistIds.forEach(pushArtistId);
                }
                const rawPrimaryArtistIds = song.primaryArtistsId || song.primary_artists_id || '';
                if (typeof rawPrimaryArtistIds === 'string' && rawPrimaryArtistIds.trim()) {
                    rawPrimaryArtistIds.split(',').forEach(pushArtistId);
                } else if (Array.isArray(rawPrimaryArtistIds)) {
                    rawPrimaryArtistIds.forEach(pushArtistId);
                }
                pushArtistId(song.artistId || song.artist_id);
                const artistId = artistIdList[0] || '';
                const albumObj = song.album && typeof song.album === 'object' ? song.album : null;
                const rawAlbumName = albumObj ? (albumObj.name || albumObj.title || '') : (typeof song.album === 'string' ? song.album : '');
                const rawAlbumId = albumObj?.id || song.albumId || song.album_id || '';
                const imgCandidate = Array.isArray(song.image)
                    ? (song.image[2]?.url || song.image[2]?.link || song.image[1]?.url || song.image[1]?.link || song.image[0]?.url || song.image[0]?.link)
                    : (typeof song.image === 'string' ? song.image : (song.img || song.image_url));
                return {
                    id: String(songId), name: utils.decodeHtml(rawName), artist: utils.decodeHtml(rawArtist),
                    artistId,
                    artistIds: artistIdList,
                    album: rawAlbumName ? utils.decodeHtml(rawAlbumName) : '',
                    albumId: rawAlbumId ? String(rawAlbumId) : '',
                    year: song.year ? String(song.year) : '',
                    img: sanitizeImageUrl(imgCandidate || FALLBACK_ART),
                    url: bestUrl,
                    bitrate: resolvedBitrate,
                    quality: resolvedQuality,
                    duration: song.duration || song.duration_seconds || 0,
                    source: 'jiosaavn'
                };
            },
            isStreamingUrl: (url) => {
                if (typeof url !== 'string') return false;
                const trimmed = url.trim();
                if (!trimmed) return false;
                if (trimmed.startsWith('/api/catalog/stream-proxy?url=')) return true;
                if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return false;
                try {
                    const parsed = new URL(trimmed);
                    const host = (parsed.hostname || '').toLowerCase();
                    if (/(?:^|\.)(?:www\.)?(?:jiosaavn|saavn)\.com$/i.test(host)) return false;
                    if (/\/(?:song|album|artist|featured|s\/playlist)\//i.test(parsed.pathname || '')) return false;
                    return true;
                } catch (_) {
                    return false;
                }
            }
        };


window.jiosaavnAPI = jiosaavnAPI;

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

        const decodeSearchText = (value) => {
            const str = String(value || '');
            if (typeof utils !== 'undefined' && utils && typeof utils.decodeHtml === 'function') {
                return utils.decodeHtml(str);
            }
            return str;
        };

        const normalizeOfflineTrack = (raw, isDesktopEntry = false) => {
            if (!raw || typeof raw !== 'object') return null;
            const rawId = raw.saavn_id || raw.id || raw.songid || '';
            const id = String(rawId).trim();
            if (!id) return null;
            const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
            const rawImg = raw.img || raw.image || fallbackArt;
            const safeImg = typeof sanitizeImageUrl === 'function'
                ? sanitizeImageUrl(rawImg)
                : (typeof utils !== 'undefined' && utils && typeof utils.sanitizeImageUrl === 'function'
                    ? utils.sanitizeImageUrl(rawImg)
                    : rawImg);
            const name = decodeSearchText(raw.name || raw.title || 'Unknown Track');
            const artist = decodeSearchText(raw.artist || raw.primary_artists || raw.primaryArtists || 'Unknown Artist');
            const album = decodeSearchText(raw.album || '');
            const desktopUrl = isDesktopEntry && typeof window !== 'undefined' && typeof window.dtunesOfflineUrl === 'function'
                ? window.dtunesOfflineUrl(id)
                : null;
            return {
                id,
                name,
                title: name,
                artist,
                album,
                img: safeImg || fallbackArt,
                duration: Number(raw.duration) || 0,
                url: raw.url || desktopUrl || null,
                type: 'song',
                source: raw.source || 'offline',
                isOffline: true,
                savedAt: raw.savedAt || ''
            };
        };

        const getOfflineDownloadedTracks = async () => {
            const merged = new Map();
            const upsert = (entry, isDesktopEntry = false) => {
                const normalized = normalizeOfflineTrack(entry, isDesktopEntry);
                if (!normalized) return;
                const existing = merged.get(normalized.id);
                if (!existing) {
                    merged.set(normalized.id, normalized);
                    return;
                }
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                merged.set(normalized.id, {
                    ...existing,
                    name: existing.name && existing.name !== 'Unknown Track' ? existing.name : normalized.name,
                    title: existing.title && existing.title !== 'Unknown Track' ? existing.title : normalized.title,
                    artist: existing.artist && existing.artist !== 'Unknown Artist' ? existing.artist : normalized.artist,
                    album: existing.album || normalized.album,
                    img: (existing.img && existing.img !== fallbackArt) ? existing.img : normalized.img,
                    duration: existing.duration || normalized.duration,
                    url: existing.url || normalized.url,
                    savedAt: existing.savedAt || normalized.savedAt,
                    isOffline: true
                });
            };

            const webStore = (typeof window !== 'undefined' && window.offlineStore)
                ? window.offlineStore
                : (typeof offlineStore !== 'undefined' ? offlineStore : null);
            if (webStore && typeof webStore.list === 'function') {
                try {
                    const webList = await webStore.list();
                    if (Array.isArray(webList)) {
                        webList.forEach((item) => upsert(item, false));
                    }
                } catch (_) {}
            }

            if (typeof window !== 'undefined' && typeof window.dtunesOfflineList === 'function') {
                try {
                    const desktopList = await window.dtunesOfflineList();
                    if (Array.isArray(desktopList)) {
                        desktopList.forEach((item) => upsert(item, true));
                    }
                } catch (_) {}
            }

            return Array.from(merged.values());
        };

        const scoreOfflineField = (fieldText, query, exactScore, prefixScore, containsScore) => {
            if (!fieldText) return { score: 0, index: Infinity };
            if (fieldText === query) return { score: exactScore, index: 0 };
            if (fieldText.startsWith(query)) return { score: prefixScore, index: 0 };
            const idx = fieldText.indexOf(query);
            if (idx === -1) return { score: 0, index: Infinity };
            const atWordBoundary = idx > 0 && /[\s\-_([{/"']/.test(fieldText[idx - 1]);
            return { score: containsScore + (atWordBoundary ? 5 : 0), index: idx };
        };

        const searchOfflineDownloads = async (query, limit = 20) => {
            const normalizedQ = String(query || '').toLowerCase().trim();
            if (!normalizedQ) return [];
            const tracks = await getOfflineDownloadedTracks();
            if (!tracks.length) return [];

            const ranked = [];
            for (const track of tracks) {
                const title = String(track.name || track.title || '').toLowerCase();
                const artist = String(track.artist || '').toLowerCase();
                const album = String(track.album || '').toLowerCase();

                const titleMatch = scoreOfflineField(title, normalizedQ, 100, 80, 60);
                const artistMatch = scoreOfflineField(artist, normalizedQ, 50, 40, 30);
                const albumMatch = scoreOfflineField(album, normalizedQ, 25, 20, 15);

                const bestScore = Math.max(titleMatch.score, artistMatch.score, albumMatch.score);
                if (bestScore <= 0) continue;

                const bonus = (titleMatch.score > 0 ? 1 : 0) + (artistMatch.score > 0 ? 1 : 0) + (albumMatch.score > 0 ? 1 : 0);
                const bestIndex = Math.min(titleMatch.index, artistMatch.index, albumMatch.index);
                ranked.push({
                    track,
                    score: bestScore + (bonus > 1 ? bonus : 0),
                    bestIndex
                });
            }

            ranked.sort((a, b) => {
                if (b.score !== a.score) return b.score - a.score;
                if (a.bestIndex !== b.bestIndex) return a.bestIndex - b.bestIndex;
                const savedCmp = String(b.track.savedAt || '').localeCompare(String(a.track.savedAt || ''));
                if (savedCmp !== 0) return savedCmp;
                return String(a.track.name || '').localeCompare(String(b.track.name || ''));
            });

            return ranked.slice(0, limit).map((entry) => entry.track);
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
            searchOfflineDownloads,
            searchSongs: async (query, limit = 20) => {
                if (isNetworkOffline()) return searchOfflineDownloads(query, limit);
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
                if (isNetworkOffline()) {
                    const matches = await searchOfflineDownloads(query, 20);
                    if (matches.length === 0) {
                        return { top: null, songs: [], albums: [], artists: [], offline: true };
                    }
                    return {
                        top: matches[0],
                        songs: matches.slice(1, 11),
                        albums: [],
                        artists: [],
                        offline: true
                    };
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

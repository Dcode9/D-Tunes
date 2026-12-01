        // ============================================
        // D'TUNES MEDIA API (v2 / YouTube yt-dlp)
        // ============================================
        const API_V2_BASE = '/api-v2';
        const clientSearchCache = new Map();
        const _prewarmedTracks = new Map();
        const LEGACY_MIGRATION_STORAGE_KEY = 'dtunes_yt_migration_map_v1';
        const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

        const _normalizeStreamBase = (raw) => {
            let base = String(raw || '').trim().replace(/\/+$/, '');
            if (!base) return '';
            base = base.replace(/\/api-v2$|\/api\/v2$|\/api$/, '');
            return base;
        };

        let _streamBaseOrigin = (() => {
            try {
                if (typeof window !== 'undefined' && window.DTUNES_STREAM_BASE) {
                    return _normalizeStreamBase(window.DTUNES_STREAM_BASE);
                }
                if (typeof document !== 'undefined') {
                    const meta = document.querySelector('meta[name="dtunes-stream-base"]');
                    if (meta && meta.content) return _normalizeStreamBase(meta.content);
                }
            } catch (_) {}
            return '';
        })();
        let _streamConfigPromise = null;
        let _streamConfigResolved = Boolean(_streamBaseOrigin);
        let _streamReady = _streamBaseOrigin ? true : null;
        let _streamConfigHint = '';
        let _streamConfigError = null;

        const _discoverStreamBase = async (options = {}) => {
            const force = Boolean(options && options.force);
            if (_streamBaseOrigin && !force) {
                _streamReady = true;
                _streamConfigResolved = true;
                return _streamBaseOrigin;
            }
            if (_streamConfigResolved && !force) {
                return _streamBaseOrigin;
            }
            if (isNetworkOffline() || typeof fetch !== 'function') return _streamBaseOrigin;
            if (!_streamConfigPromise) {
                _streamConfigPromise = (async () => {
                    let timer = null;
                    try {
                        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                        if (ctrl) timer = setTimeout(() => ctrl.abort(), 5000);
                        const res = await fetch(`${API_V2_BASE}/config`, {
                            cache: 'no-store',
                            signal: ctrl ? ctrl.signal : undefined,
                        });
                        if (res && res.ok) {
                            const data = await res.json().catch(() => null);
                            if (data && typeof data === 'object') {
                                _streamConfigResolved = true;
                                _streamConfigError = null;
                                _streamBaseOrigin = data.stream_base_url ? _normalizeStreamBase(data.stream_base_url) : '';
                                _streamConfigHint = typeof data.hint === 'string' ? data.hint : '';
                                if (typeof data.stream_ready === 'boolean') {
                                    _streamReady = Boolean(_streamBaseOrigin) || data.stream_ready;
                                } else if (_streamBaseOrigin) {
                                    _streamReady = true;
                                }
                            }
                        } else if (res) {
                            _streamConfigError = `HTTP ${res.status}`;
                        }
                    } catch (err) {
                        _streamConfigError = (err && err.message) ? err.message : 'config fetch failed';
                    } finally {
                        if (timer) clearTimeout(timer);
                        // Clear in-flight promise so transient cold-start timeouts/failures can retry later.
                        _streamConfigPromise = null;
                    }
                    return _streamBaseOrigin;
                })();
            }
            return _streamConfigPromise;
        };

        const _awaitStreamBase = async (maxWaitMs = 2500) => {
            if (_streamBaseOrigin || _streamConfigResolved) return _streamBaseOrigin;
            const discovery = _discoverStreamBase().catch(() => _streamBaseOrigin);
            if (!maxWaitMs || maxWaitMs <= 0) return await discovery;
            let timer = null;
            try {
                return await Promise.race([
                    discovery,
                    new Promise((resolve) => {
                        timer = setTimeout(() => resolve(_streamBaseOrigin), maxWaitMs);
                    })
                ]);
            } finally {
                if (timer) clearTimeout(timer);
            }
        };

        const _loadMigrationMap = () => {
            try {
                const raw = localStorage.getItem(LEGACY_MIGRATION_STORAGE_KEY);
                const parsed = raw ? JSON.parse(raw) : {};
                return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
            } catch (_) {
                return {};
            }
        };

        const _saveMigrationEntry = (legacyId, resolvedTrack) => {
            if (!legacyId || !resolvedTrack || !resolvedTrack.id) return;
            try {
                const map = _loadMigrationMap();
                map[String(legacyId)] = {
                    id: resolvedTrack.id,
                    title: resolvedTrack.title || resolvedTrack.name || 'Unknown',
                    artist: resolvedTrack.artist || 'Unknown Artist',
                    album: resolvedTrack.album || '',
                    artwork: resolvedTrack.artwork || resolvedTrack.img || '',
                    duration: Number(resolvedTrack.duration) || 0,
                    source: 'youtube',
                    legacy_id: String(legacyId),
                    saavn_id: String(legacyId),
                };
                const keys = Object.keys(map);
                if (keys.length > 1000) {
                    keys.slice(0, keys.length - 1000).forEach(k => delete map[k]);
                }
                localStorage.setItem(LEGACY_MIGRATION_STORAGE_KEY, JSON.stringify(map));
            } catch (_) {}
        };

        const isNetworkOffline = () => {
            if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                return window.__dtunesIsOffline();
            }
            return typeof navigator !== 'undefined' && !navigator.onLine;
        };

        const _refreshTrackStreamUrl = (track) => {
            if (!track || typeof track !== 'object' || track.isOffline) return track;
            if (!track.id || !mediaAPI.isYouTubeVideoId(track.id) || mediaAPI.isLegacyJioSaavnTrack(track)) {
                return track;
            }
            const expected = mediaAPI.getStreamUrl(track.id);
            if (track.url === expected && track.play_url === expected) return track;
            // Upgrade relative /api-v2/stream/... or stale stream-host URLs once config is known.
            if (!track.url || String(track.url).includes('/api-v2/stream/')) {
                return { ...track, url: expected, play_url: expected, source: track.source || 'youtube' };
            }
            return track;
        };

        const mediaAPI = {
            fetchWithRetry: async (url, retries = 2, customSignal = null, options = {}) => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) {
                    throw new Error('Offline');
                }
                if (isNetworkOffline()) {
                    throw new Error('Offline');
                }
                const timeoutMs = (options && Number(options.timeoutMs) > 0) ? Number(options.timeoutMs) : 10000;
                for (let i = 0; i < retries; i++) {
                    if (isNetworkOffline()) {
                        throw new Error('Offline');
                    }
                    let timeoutId = null;
                    try {
                        const controller = new AbortController();
                        timeoutId = setTimeout(() => controller.abort(), timeoutMs);
                        
                        // Combine customSignal with timeout controller if provided
                        let fetchSignal = controller.signal;
                        if (customSignal) {
                            if (customSignal.aborted) {
                                throw (typeof DOMException === 'function'
                                    ? new DOMException('Aborted', 'AbortError')
                                    : Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                            }
                            customSignal.addEventListener('abort', () => controller.abort(), { once: true });
                        }

                        const response = await fetch(url, { signal: fetchSignal });
                        if (timeoutId) clearTimeout(timeoutId);
                        if (!response.ok) {
                            const err = new Error(`HTTP ${response.status}`);
                            err.status = response.status;
                            try {
                                const body = await response.json();
                                const detail = (body && typeof body.detail === 'object') ? body.detail : body;
                                if (detail && typeof detail.code === 'string') err.code = detail.code;
                                if (detail && typeof detail.error === 'string') err.detailError = detail.error;
                            } catch (_) {}
                            if (response.status >= 400 && response.status < 500) {
                                err.noRetry = true;
                            }
                            throw err;
                        }
                        return await response.json();
                    } catch (error) {
                        if (timeoutId) clearTimeout(timeoutId);
                        if (error && (error.name === 'AbortError' || error.noRetry)) throw error;
                        if (isNetworkOffline()) throw error;
                        if (i === retries - 1) throw error;
                        await new Promise(r => setTimeout(r, 400));
                    }
                }
            },

            searchSongs: async (query, limit = 20, options = {}) => {
                if (isNetworkOffline()) return [];
                const normalizedQ = (query || '').toLowerCase().trim();
                if (!normalizedQ) return [];
                const cacheKey = `${normalizedQ}:${limit}`;
                if (clientSearchCache.has(cacheKey)) {
                    const cached = clientSearchCache.get(cacheKey).map(_refreshTrackStreamUrl);
                    clientSearchCache.set(cacheKey, cached);
                    mediaAPI.prewarmTracks(cached.slice(0, 2).map(s => s && s.id));
                    return cached;
                }

                const signal = options && options.signal ? options.signal : null;

                try {
                    const [data] = await Promise.all([
                        mediaAPI.fetchWithRetry(`${API_V2_BASE}/search?q=${encodeURIComponent(query)}&limit=${limit}`, 2, signal),
                        _awaitStreamBase(2500)
                    ]);
                    const results = (data.results || []).map(r => mediaAPI.normalizeTrack(r)).filter(Boolean);
                    const deduped = (typeof utils !== 'undefined' && utils.deduplicateSongs) ? utils.deduplicateSongs(results) : results;
                    clientSearchCache.set(cacheKey, deduped);
                    if (clientSearchCache.size > 120) {
                        const oldest = clientSearchCache.keys().next().value;
                        if (oldest) clientSearchCache.delete(oldest);
                    }
                    mediaAPI.prewarmTracks(deduped.slice(0, 2).map(s => s && s.id));
                    return deduped;
                } catch (e) {
                    if (e && e.name === 'AbortError') return [];
                    console.warn('[API-v2 Search] Error:', e);
                    return [];
                }
            },

            searchAll: async (query) => {
                if (isNetworkOffline()) return { top: null, songs: [], albums: [], artists: [] };
                try {
                    const [songs, albums, artists] = await Promise.all([
                        mediaAPI.searchSongs(query, 15),
                        mediaAPI.searchAlbums(query, 8),
                        mediaAPI.searchArtists(query, 8),
                    ]);
                    if (!songs || songs.length === 0) {
                        return { top: null, songs: [], albums: albums || [], artists: artists || [] };
                    }
                    const top = songs[0];
                    const remainingSongs = songs.slice(1);
                    return { top, songs: remainingSongs, albums: albums || [], artists: artists || [] };
                } catch (e) {
                    console.warn('[API-v2 SearchAll] Error:', e);
                    return { top: null, songs: [], albums: [], artists: [] };
                }
            },

            searchAlbums: async (query, limit = 8) => {
                if (!query || isNetworkOffline()) return [];
                try {
                    const data = await mediaAPI.fetchWithRetry(`${API_V2_BASE}/search/albums?q=${encodeURIComponent(query)}&limit=${limit}`);
                    const fallbackImg = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : '';
                    return (data.results || []).map(a => ({
                        id: a.id,
                        name: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(a.name || a.title || 'Unknown') : (a.name || a.title || 'Unknown'),
                        artist: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(a.artist || 'Album') : (a.artist || 'Album'),
                        year: a.year || '',
                        img: (typeof sanitizeImageUrl === 'function') ? sanitizeImageUrl(a.img || a.artwork || fallbackImg) : (a.img || a.artwork || fallbackImg),
                        type: 'album'
                    })).filter(a => a.id);
                } catch (e) {
                    return [];
                }
            },

            searchArtists: async (query, limit = 8) => {
                if (!query || isNetworkOffline()) return [];
                try {
                    const data = await mediaAPI.fetchWithRetry(`${API_V2_BASE}/search/artists?q=${encodeURIComponent(query)}&limit=${limit}`);
                    const fallbackImg = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : '';
                    return (data.results || []).map(a => ({
                        id: a.id,
                        name: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(a.name || a.title || 'Unknown') : (a.name || a.title || 'Unknown'),
                        artist: a.artist || 'Artist',
                        img: (typeof sanitizeImageUrl === 'function') ? sanitizeImageUrl(a.img || a.artwork || fallbackImg) : (a.img || a.artwork || fallbackImg),
                        type: 'artist'
                    })).filter(a => a.id);
                } catch (e) {
                    return [];
                }
            },

            getTrending: async (limit = 25, country = 'IN') => {
                if (typeof navigator !== 'undefined' && !navigator.onLine) return [];
                if (isNetworkOffline()) return [];
                try {
                    const [data] = await Promise.all([
                        mediaAPI.fetchWithRetry(`${API_V2_BASE}/trending?country=${encodeURIComponent(country)}&limit=${limit}`),
                        _awaitStreamBase(2500)
                    ]);
                    const results = (data.results || []).map(r => mediaAPI.normalizeTrack(r)).filter(Boolean);
                    if (results.length > 0) {
                        const deduped = (typeof utils !== 'undefined' && utils.deduplicateSongs) ? utils.deduplicateSongs(results).slice(0, limit) : results.slice(0, limit);
                        mediaAPI.prewarmTracks(deduped.slice(0, 2).map(s => s && s.id));
                        return deduped;
                    }
                } catch (_) {}
                return await mediaAPI.searchSongs('Bollywood and global pop hits', limit);
            },

            getSongSuggestions: async (id, limit = 20) => {
                if (!id || isNetworkOffline()) return [];
                try {
                    const [data] = await Promise.all([
                        mediaAPI.fetchWithRetry(`${API_V2_BASE}/related/${encodeURIComponent(id)}?limit=${limit}`),
                        _awaitStreamBase(2500)
                    ]);
                    if (Array.isArray(data)) {
                        const mapped = data.map(r => mediaAPI.normalizeTrack(r)).filter(Boolean);
                        mediaAPI.prewarmTracks(mapped.slice(0, 1).map(s => s && s.id));
                        return mapped;
                    }
                    return [];
                } catch (e) {
                    return [];
                }
            },

            getLyrics: async (id) => {
                if (!id || isNetworkOffline()) return null;
                try {
                    const data = await mediaAPI.fetchWithRetry(`${API_V2_BASE}/lyrics/${encodeURIComponent(id)}`);
                    return data?.lyrics || null;
                } catch (e) {
                    return null;
                }
            },

            isYouTubeVideoId: (id) => {
                return YT_VIDEO_ID_RE.test(String(id || '').trim());
            },

            isLegacyJioSaavnTrack: (track) => {
                if (!track) return false;
                if (typeof track === 'string') return !mediaAPI.isYouTubeVideoId(track);
                const id = String(track.id || '').trim();
                const url = String(track.url || track.play_url || '');
                const src = String(track.source || '').toLowerCase();
                if (url.includes('saavncdn.com') || url.includes('jiosaavn')) return true;
                if (src === 'jiosaavn') return true;
                if (id && !mediaAPI.isYouTubeVideoId(id)) return true;
                return false;
            },

            getCachedMigration: (legacyId) => {
                if (!legacyId) return null;
                const map = _loadMigrationMap();
                const entry = map[String(legacyId)];
                if (!entry || !mediaAPI.isYouTubeVideoId(entry.id)) return null;
                const normalized = mediaAPI.normalizeTrack(entry);
                if (normalized) {
                    normalized.legacy_id = String(legacyId);
                    normalized.saavn_id = String(legacyId);
                }
                return normalized;
            },

            resolveLegacyTrack: async (track) => {
                if (!track) return null;
                if (typeof track === 'string') {
                    return await mediaAPI.getSong(track);
                }
                if (!mediaAPI.isLegacyJioSaavnTrack(track)) {
                    await _awaitStreamBase(2500);
                    return _refreshTrackStreamUrl(track);
                }
                const legacyId = String(track.saavn_id || track.legacy_id || track.id || '').trim();
                if (legacyId) {
                    const cached = mediaAPI.getCachedMigration(legacyId);
                    if (cached) {
                        await _awaitStreamBase(2500);
                        const refreshed = _refreshTrackStreamUrl(cached);
                        return {
                            ...track,
                            ...refreshed,
                            id: refreshed.id,
                            url: refreshed.url,
                            play_url: refreshed.url,
                            source: 'youtube',
                            legacy_id: legacyId,
                            saavn_id: legacyId,
                            img: refreshed.img || track.img,
                            artwork: refreshed.artwork || track.artwork || track.img,
                        };
                    }
                }

                // Match on YouTube Music using cleaned title + artist + closest duration
                const rawTitle = String(track.title || track.name || '').trim();
                const rawArtist = String(track.artist || track.primaryArtists || '').trim();
                const cleanTitle = (typeof lyricsManager !== 'undefined' && lyricsManager.cleanTitle)
                    ? lyricsManager.cleanTitle(rawTitle)
                    : rawTitle;
                const query = `${cleanTitle || rawTitle} ${rawArtist}`.trim();

                let matched = null;
                if (query) {
                    const candidates = await mediaAPI.searchSongs(query, 5);
                    if (candidates && candidates.length > 0) {
                        const targetDur = Number(track.duration || track.duration_seconds || 0);
                        if (targetDur > 0) {
                            matched = candidates.reduce((best, cand) => {
                                const bestDiff = best.duration ? Math.abs(best.duration - targetDur) : 9999;
                                const candDiff = cand.duration ? Math.abs(cand.duration - targetDur) : 9999;
                                return candDiff < bestDiff ? cand : best;
                            }, candidates[0]);
                        } else {
                            matched = candidates[0];
                        }
                    }
                }

                // Last resort for bare legacy IDs with no title/artist: ask backend migration bridge
                if (!matched && legacyId && !mediaAPI.isYouTubeVideoId(legacyId)) {
                    try {
                        const [data] = await Promise.all([
                            mediaAPI.fetchWithRetry(`${API_V2_BASE}/migrate/saavn/${encodeURIComponent(legacyId)}`),
                            _awaitStreamBase(2500)
                        ]);
                        if (data && data.id) matched = mediaAPI.normalizeTrack(data);
                    } catch (_) {}
                }

                if (!matched) return null;
                const refreshedMatch = _refreshTrackStreamUrl(matched);
                const migrated = {
                    ...track,
                    ...refreshedMatch,
                    id: refreshedMatch.id,
                    url: refreshedMatch.url,
                    play_url: refreshedMatch.url,
                    source: 'youtube',
                    legacy_id: legacyId || undefined,
                    saavn_id: legacyId || undefined,
                    img: refreshedMatch.img || track.img,
                    artwork: refreshedMatch.artwork || track.artwork || track.img,
                };
                if (legacyId) _saveMigrationEntry(legacyId, migrated);
                return migrated;
            },

            getStreamBaseUrl: () => {
                return _streamBaseOrigin ? `${_streamBaseOrigin}${API_V2_BASE}` : API_V2_BASE;
            },

            getStreamUrl: (id, options = {}) => {
                const encodedId = encodeURIComponent(String(id || '').trim());
                const base = mediaAPI.getStreamBaseUrl();
                const params = [];
                if (options && options.refresh) params.push('refresh=1');
                if (options && options.cacheBust) params.push(`r=${encodeURIComponent(String(options.cacheBust))}`);
                const qs = params.length ? `?${params.join('&')}` : '';
                return `${base}/stream/${encodedId}${qs}`;
            },

            getResolveUrl: (id, options = {}) => {
                const encodedId = encodeURIComponent(String(id || '').trim());
                const base = mediaAPI.getStreamBaseUrl();
                const qs = options && options.refresh ? '?refresh=1' : '';
                return `${base}/resolve/${encodedId}${qs}`;
            },

            discoverStreamHost: _discoverStreamBase,

            getStreamConfig: () => ({
                streamBaseOrigin: _streamBaseOrigin,
                streamReady: mediaAPI.isStreamReady(),
                configResolved: _streamConfigResolved,
                hint: _streamConfigHint,
                error: _streamConfigError,
            }),

            refreshTrackStreamUrl: _refreshTrackStreamUrl,

            isStreamReady: () => {
                if (_streamBaseOrigin) return true;
                return _streamReady !== false;
            },

            markStreamUnavailable: () => {
                if (!_streamBaseOrigin) _streamReady = false;
            },

            prewarmTracks: (ids) => {
                if (typeof fetch !== 'function' || isNetworkOffline()) return;
                if (!mediaAPI.isStreamReady()) return;
                const list = Array.isArray(ids) ? ids : [ids];
                const now = Date.now();
                const fresh = [];
                for (let i = 0; i < list.length; i++) {
                    const vid = String(list[i] || '').trim();
                    if (!mediaAPI.isYouTubeVideoId(vid) || fresh.includes(vid)) continue;
                    const lastAt = _prewarmedTracks.get(vid) || 0;
                    if (now - lastAt < 45 * 60 * 1000) continue;
                    _prewarmedTracks.set(vid, now);
                    fresh.push(vid);
                    if (fresh.length >= 2) break;
                }
                if (_prewarmedTracks.size > 300) {
                    const cutoff = now - 45 * 60 * 1000;
                    for (const [k, ts] of _prewarmedTracks.entries()) {
                        if (ts < cutoff) _prewarmedTracks.delete(k);
                    }
                }
                if (fresh.length === 0) return;
                const base = mediaAPI.getStreamBaseUrl();
                const url = `${base}/prewarm?ids=${encodeURIComponent(fresh.join(','))}`;
                try {
                    fetch(url, { cache: 'no-store', keepalive: false }).catch(() => {});
                } catch (_) {}
            },

            prewarmTrack: (id) => {
                mediaAPI.prewarmTracks([id]);
            },

            probeStreamStatus: async (id, options = {}) => {
                const strId = String(id || '').trim();
                if (!strId) return { ok: false, code: 'invalid_id', error: 'Missing video ID' };
                if (isNetworkOffline()) return { ok: false, code: 'offline', error: 'Device is offline' };

                await _discoverStreamBase({ force: Boolean(options.forceConfig || (!_streamBaseOrigin && !_streamConfigResolved)) });
                if (!mediaAPI.isStreamReady()) {
                    return {
                        ok: false,
                        code: 'stream_not_configured',
                        error: _streamConfigHint || 'No streaming server is connected to this site yet.',
                    };
                }

                const resolveUrl = mediaAPI.getResolveUrl(strId, { refresh: Boolean(options.refresh) });
                const timeoutMs = (options && Number(options.timeoutMs) > 0) ? Number(options.timeoutMs) : 28000;
                let timer = null;
                try {
                    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                    if (ctrl) timer = setTimeout(() => ctrl.abort(), timeoutMs);
                    const res = await fetch(resolveUrl, {
                        cache: 'no-store',
                        signal: ctrl ? ctrl.signal : undefined,
                    });
                    let body = null;
                    try { body = await res.json(); } catch (_) {}

                    if (res.ok && body && (body.stream_url || body.id)) {
                        return {
                            ok: true,
                            status: res.status,
                            cached: Boolean(body.cached),
                            ext: body.ext || 'm4a',
                            track: mediaAPI.normalizeTrack(body),
                            raw: body,
                        };
                    }

                    const detail = (body && typeof body.detail === 'object') ? body.detail : body;
                    const topError = (body && typeof body.error === 'string') ? body.error : '';
                    let code = (detail && typeof detail.code === 'string' && detail.code) ? detail.code : '';
                    if (!code) {
                        if ((res.status === 502 || res.status === 503 || res.status === 504) && (!detail || topError.includes('Failed to connect to yt-dlp backend'))) {
                            code = 'stream_host_unreachable';
                        } else if (res.status >= 500) {
                            code = 'resolve_error';
                        } else {
                            code = 'invalid_request';
                        }
                    }
                    const error = (detail && typeof detail.error === 'string' && detail.error)
                        ? detail.error
                        : (topError || `HTTP ${res.status}`);
                    return { ok: false, status: res.status, code, error, detail };
                } catch (err) {
                    if (err && err.name === 'AbortError') {
                        return { ok: false, code: 'resolve_timeout', error: 'Stream resolution timed out' };
                    }
                    if (_streamBaseOrigin) {
                        return {
                            ok: false,
                            code: 'stream_host_unreachable',
                            error: (err && err.message) ? err.message : 'Streaming server unreachable',
                        };
                    }
                    return {
                        ok: false,
                        code: 'network_error',
                        error: (err && err.message) ? err.message : 'Network request failed',
                    };
                } finally {
                    if (timer) clearTimeout(timer);
                }
            },

            getSong: async (id) => {
                if (!id) return null;
                const strId = String(id).trim();
                if (!mediaAPI.isYouTubeVideoId(strId)) {
                    const cached = mediaAPI.getCachedMigration(strId);
                    if (cached) {
                        await _awaitStreamBase(2500);
                        return _refreshTrackStreamUrl(cached);
                    }
                    try {
                        const [data] = await Promise.all([
                            mediaAPI.fetchWithRetry(`${API_V2_BASE}/migrate/saavn/${encodeURIComponent(strId)}`),
                            _awaitStreamBase(2500)
                        ]);
                        const normalized = mediaAPI.normalizeTrack(data);
                        if (normalized) {
                            normalized.legacy_id = strId;
                            normalized.saavn_id = strId;
                            _saveMigrationEntry(strId, normalized);
                        }
                        return normalized;
                    } catch (_) {
                        return null;
                    }
                }
                try {
                    await _discoverStreamBase();
                    const data = await mediaAPI.fetchWithRetry(mediaAPI.getResolveUrl(strId), 1, null, { timeoutMs: 28000 });
                    return mediaAPI.normalizeTrack(data);
                } catch (e) {
                    return null;
                }
            },

            getSongDetails: async (track) => {
                if (!track) return null;
                if (track.url && mediaAPI.isStreamingUrl(track.url)) {
                    await _awaitStreamBase(1500);
                    return _refreshTrackStreamUrl(track);
                }
                return await mediaAPI.getSong(track.id);
            },

            getAlbum: async (id) => {
                if (!id || isNetworkOffline()) return null;
                try {
                    const [data] = await Promise.all([
                        mediaAPI.fetchWithRetry(`${API_V2_BASE}/album/${encodeURIComponent(id)}`),
                        _awaitStreamBase(2500)
                    ]);
                    if (!data) return null;
                    const fallbackImg = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : '';
                    const rawImg = data.artwork || data.img || fallbackImg;
                    const songs = (data.songs || []).map(s => mediaAPI.normalizeTrack(s)).filter(Boolean);
                    mediaAPI.prewarmTracks(songs.slice(0, 2).map(s => s && s.id));
                    return {
                        id: data.id || id,
                        name: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(data.name || data.title || 'Album') : (data.name || data.title || 'Album'),
                        title: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(data.title || data.name || 'Album') : (data.title || data.name || 'Album'),
                        artist: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(data.artist || 'Artist') : (data.artist || 'Artist'),
                        artistId: data.artistId || '',
                        year: data.year || '',
                        img: (typeof sanitizeImageUrl === 'function') ? sanitizeImageUrl(rawImg) : rawImg,
                        songs
                    };
                } catch (e) {
                    return null;
                }
            },

            getArtist: async (id) => {
                if (!id || isNetworkOffline()) return null;
                try {
                    const [data] = await Promise.all([
                        mediaAPI.fetchWithRetry(`${API_V2_BASE}/artist/${encodeURIComponent(id)}`),
                        _awaitStreamBase(2500)
                    ]);
                    if (!data) return null;
                    const fallbackImg = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : '';
                    const rawImg = data.artwork || data.img || fallbackImg;
                    const topSongs = (data.topSongs || []).map(s => mediaAPI.normalizeTrack(s)).filter(Boolean);
                    mediaAPI.prewarmTracks(topSongs.slice(0, 2).map(s => s && s.id));
                    return {
                        id: data.id || id,
                        name: (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(data.name || 'Artist') : (data.name || 'Artist'),
                        img: (typeof sanitizeImageUrl === 'function') ? sanitizeImageUrl(rawImg) : rawImg,
                        subscribers: data.subscribers || '',
                        topSongs,
                        topAlbums: (data.topAlbums || []).map(a => ({
                            id: a.id,
                            name: a.name || a.title || 'Album',
                            year: a.year || '',
                            img: (typeof sanitizeImageUrl === 'function') ? sanitizeImageUrl(a.img || a.artwork || fallbackImg) : (a.img || a.artwork || fallbackImg),
                            type: 'album'
                        })).filter(a => a.id)
                    };
                } catch (e) {
                    return null;
                }
            },

            normalizeTrack: (item) => {
                if (!item || !item.id) return null;
                const id = String(item.id).trim();
                if (!id) return null;
                const title = (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(item.title || item.name || 'Unknown') : (item.title || item.name || 'Unknown');
                const artist = (typeof utils !== 'undefined' && utils.decodeHtml) ? utils.decodeHtml(item.artist || item.uploader || 'Unknown Artist') : (item.artist || item.uploader || 'Unknown Artist');
                const fallbackImg = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : '';
                const rawArtwork = item.artwork || item.img || fallbackImg;
                const artwork = (typeof sanitizeImageUrl === 'function') ? sanitizeImageUrl(rawArtwork) : rawArtwork;
                const duration = Number(item.duration) || 0;
                const playUrl = mediaAPI.getStreamUrl(id);

                return {
                    id: id,
                    name: title,
                    title: title,
                    artist: artist,
                    primaryArtists: artist,
                    album: item.album || '',
                    img: artwork,
                    artwork: artwork,
                    url: playUrl,
                    play_url: playUrl,
                    duration: duration,
                    duration_seconds: duration,
                    source: 'youtube',
                    type: 'song'
                };
            },

            normalizeSong: (song) => {
                return mediaAPI.normalizeTrack(song);
            },

            isStreamingUrl: (url) => {
                if (!url) return false;
                const str = String(url);
                return str.startsWith('http://') || str.startsWith('https://') || str.startsWith('/') || str.startsWith('blob:');
            }
        };

        window.mediaAPI = mediaAPI;
        window.jiosaavnAPI = mediaAPI;
        if (typeof window !== 'undefined' && typeof document !== 'undefined') {
            _discoverStreamBase();
        }

(function () {
    const COVER_STYLES = [
        { bg: "from-purple-900 to-black", blend: "mix-blend-overlay", textPos: "justify-end items-start" },
        { bg: "from-emerald-800 to-gray-900", blend: "mix-blend-luminosity", textPos: "justify-center items-center text-center" },
        { bg: "from-orange-600 to-red-900", blend: "mix-blend-multiply", textPos: "justify-start items-start" },
        { bg: "from-blue-700 to-cyan-900", blend: "mix-blend-color-burn", textPos: "justify-end items-end text-right" },
        { bg: "from-pink-600 to-purple-900", blend: "mix-blend-hard-light", textPos: "justify-start items-center" },
        { bg: "from-gray-800 to-black", blend: "mix-blend-exclusion", textPos: "justify-end items-center" },
        { bg: "from-rose-800 to-indigo-900", blend: "mix-blend-color-dodge", textPos: "justify-center items-end text-center" }
    ];

    const searchCache = new Map();

    let _lastRenderedUserId = null;
    let _lastRenderedDateKey = null;
    let _lastRenderedLanguage = null;
    let _isRenderingAIHome = false;
    let _cachedDailyPlaylists = null;
    let _cachedDailyPlaylistsDegraded = false;
    let _cachedDailyPlaylistsExpiresAt = 0;
    var state = (typeof window !== "undefined" && window.state) ? window.state : ((typeof globalThis !== "undefined" && globalThis.state) ? globalThis.state : {});
    var jiosaavnAPI = (typeof window !== "undefined" && window.jiosaavnAPI) ? window.jiosaavnAPI : ((typeof globalThis !== "undefined" && globalThis.jiosaavnAPI) ? globalThis.jiosaavnAPI : {});
    var songStore = (typeof window !== "undefined" && window.songStore) ? window.songStore : ((typeof globalThis !== "undefined" && globalThis.songStore) ? globalThis.songStore : {});
    var ui = (typeof window !== "undefined" && window.ui) ? window.ui : ((typeof globalThis !== "undefined" && globalThis.ui) ? globalThis.ui : {});

    const DAILY_MIXES_CACHE_KEY = 'dtunes_daily_mixes_cache_v1';
    const LOCAL_MADE_FOR_YOU_CACHE_KEY = 'dtunes_made_for_you_cache';
    let activeExpiryTs = null;
    function formatDailyExpiry(ts) { return formatCacheExpiry(ts); }
    function readLocalDailyCache(uid) { return readDailyMixCache(); }
    function writeLocalDailyCache(uid, pl) { const r = writeDailyMixCache(uid, pl); if (r) { try { localStorage.setItem(LOCAL_MADE_FOR_YOU_CACHE_KEY, JSON.stringify(r)); } catch (_) {} } return r; }

    const DAILY_MIXES_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
    const DEGRADED_DAILY_MIXES_CACHE_TTL_MS = 15 * 60 * 1000;
    const TRENDING_CACHE_KEY = 'dtunes_trending_cache_v1';
    const TRENDING_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

    const MIX_FEEDBACK_CACHE_KEY = 'dtunes_mix_feedback_v1';
    const ANON_USER_KEY = 'dtunesAnonymousUserId';
    let mixFeedbackState = null;

    const LIKE_ACTIVE_CLASSES = 'text-emerald-300 bg-emerald-500/20 border border-emerald-400/30';
    const DISLIKE_ACTIVE_CLASSES = 'text-rose-300 bg-rose-500/20 border border-rose-400/30';
    const FEEDBACK_IDLE_CLASSES = 'text-gray-300 bg-white/10 hover:bg-white/20 hover:text-white border border-transparent';

    function ratingButtonClass(kind, active) {
        if (!active) return FEEDBACK_IDLE_CLASSES;
        return kind === 'like' ? LIKE_ACTIVE_CLASSES : DISLIKE_ACTIVE_CLASSES;
    }

    function getMixKey(playlist) {
        if (!playlist) return '';
        const raw = playlist.mixKey || playlist.categoryTitle || playlist.title || 'mix';
        return String(raw).trim() || 'mix';
    }

    function readMixFeedbackState() {
        if (mixFeedbackState) return mixFeedbackState;
        try {
            const parsed = JSON.parse(localStorage.getItem(MIX_FEEDBACK_CACHE_KEY) || '{}');
            mixFeedbackState = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (_) {
            mixFeedbackState = {};
        }
        return mixFeedbackState;
    }

    function persistMixFeedback(mixKey, entry) {
        const stateMap = readMixFeedbackState();
        stateMap[mixKey] = entry;
        try {
            localStorage.setItem(MIX_FEEDBACK_CACHE_KEY, JSON.stringify(stateMap));
        } catch (_) {}
        return entry;
    }

    function resolveFeedbackUserId() {
        try {
            if (window.recommendationClient && typeof window.recommendationClient.getUserId === 'function') {
                const id = window.recommendationClient.getUserId();
                if (id) return id;
            }
        } catch (_) {}
        try {
            if (_lastRenderedUserId) return _lastRenderedUserId;
            const session = (window.cloudLibrary && window.cloudLibrary.session) || null;
            if (session && session.user && session.user.id) return session.user.id;
        } catch (_) {}
        try {
            let id = localStorage.getItem(ANON_USER_KEY);
            if (!id) {
                const random = (typeof crypto !== 'undefined' && crypto.randomUUID)
                    ? crypto.randomUUID()
                    : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
                id = `anon_${random}`;
                localStorage.setItem(ANON_USER_KEY, id);
            }
            return id;
        } catch (_) {
            return 'anonymous';
        }
    }

    function updateMixRatingButtons(playlistId, rating) {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        const buttons = document.querySelectorAll('[data-mix-feedback-btn][data-playlist-id="' + playlistId + '"]');
        if (!buttons || !buttons.forEach) return;
        buttons.forEach((btn) => {
            const kind = btn.getAttribute('data-mix-feedback-btn');
            const active = kind === 'like' ? rating && rating.isLiked === true : rating && rating.isLiked === false;
            btn.className = 'p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ' + ratingButtonClass(kind, Boolean(active));
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            if (btn.querySelector) {
                const svg = btn.querySelector('svg');
                if (svg && svg.setAttribute) svg.setAttribute('fill', active ? 'currentColor' : 'none');
            }
        });
    }

    async function submitMixFeedback(playlistId, options = {}) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item) return false;

        const isLiked = Boolean(options.isLiked);
        const reason = options.reason || null;
        const customFeedback = options.customFeedback || '';
        const mixKey = getMixKey(item);
        const mixTitle = item.title || item.categoryTitle || 'Mix';
        const payload = {
            userId: resolveFeedbackUserId(),
            mixKey,
            mixTitle,
            isLiked,
            reason,
            customFeedback
        };

        persistMixFeedback(mixKey, {
            isLiked,
            reason,
            customFeedback,
            updatedAt: new Date().toISOString()
        });
        updateMixRatingButtons(playlistId, { isLiked });

        try {
            const fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function')
                ? window.fetch.bind(window)
                : (typeof fetch === 'function' ? fetch : null);
            const musicAuth = (typeof window !== 'undefined' && window.musicAuth) ? window.musicAuth : null;
            const reqInit = {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload)
            };
            if (musicAuth && typeof musicAuth.fetchWithAuth === 'function') {
                await musicAuth.fetchWithAuth('/api/music/feedback', reqInit, { fetch: fetchFn });
            } else if (fetchFn) {
                const token = (typeof window !== 'undefined' && window.cloudLibrary?.session?.access_token) || null;
                if (typeof token === 'string' && token.trim()) {
                    reqInit.headers.Authorization = `Bearer ${token.trim()}`;
                }
                await fetchFn('/api/music/feedback', reqInit);
            }
        } catch (_) {}

        if (window.ui && typeof ui.showToast === 'function') {
            ui.showToast(isLiked ? 'Thanks for liking this mix' : "Thanks — we'll tune your future mixes", 'success');
        }
        return true;
    }

    function rateMix(playlistId) {
        return submitMixFeedback(playlistId, { isLiked: true, reason: null, customFeedback: '' });
    }

    function openMixFeedback(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item) return;
        const mixTitle = item.title || item.categoryTitle || 'Mix';
        if (window.mixFeedbackManager && typeof window.mixFeedbackManager.openFeedbackModal === 'function') {
            window.mixFeedbackManager.openFeedbackModal({
                mixTitle,
                initial: readMixFeedbackState()[getMixKey(item)] || null,
                onSubmit: async ({ reason, customFeedback }) => {
                    await submitMixFeedback(playlistId, { isLiked: false, reason, customFeedback });
                }
            });
        } else if (window.ui && typeof ui.showToast === 'function') {
            ui.showToast('Feedback is unavailable right now. Please try again.', 'info');
        }
    }

    function getMixRating(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        return item ? (readMixFeedbackState()[getMixKey(item)] || null) : null;
    }

    const isDesktopApp = () => {
        if (typeof window === "undefined") return false;
        return Boolean(
            window.isDTunesDesktop ||
            (window.electronAPI && window.electronAPI.isDesktopApp) ||
            window.dtunesDesktop?.isDesktop ||
            (window.process && window.process.type === "renderer") ||
            (typeof window.isWindowsApp === "function" && window.isWindowsApp())
        );
    };

    const isOfflineMode = () => {
        try {
            if (typeof window !== "undefined" && typeof window.__dtunesIsOffline === "function") {
                return window.__dtunesIsOffline();
            }
            // Strict constraint: offline features are ONLY for Windows desktop version, never web
            const isDesktop = isDesktopApp();
            if (isDesktop) {
                // desktop offline mode active
            } else {
                return false;
            }
            return typeof navigator !== "undefined" && navigator.onLine === false;
        } catch (_) {
            return false;
        }
    };

    if (typeof window !== "undefined") {
        window.isDesktopApp = isDesktopApp;
        window.isDTunesOfflineMode = isOfflineMode;
    }

    function localDateKey(date = new Date()) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }

    function readDailyMixCache() {
        try {
            const raw = localStorage.getItem(DAILY_MIXES_CACHE_KEY);
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.playlists) || data.playlists.length === 0) return null;
            const expiresAt = Date.parse(data.expiresAt);
            const isCacheValid = Number.isFinite(expiresAt) && expiresAt > Date.now();
            if (!isCacheValid) return null;
            activeExpiryTs = expiresAt;
            return data;
        } catch (_) {
            return null;
        }
    }

    function writeDailyMixCache(userId, playlists, languageOrOptions = {}) {
        try {
            if (!Array.isArray(playlists) || playlists.length === 0) return null;
            const opts = typeof languageOrOptions === 'string'
                ? { language: languageOrOptions }
                : (languageOrOptions && typeof languageOrOptions === 'object' ? languageOrOptions : {});
            const language = opts.language !== undefined ? opts.language : getPreferredLanguage();
            const now = new Date();
            const isDegraded = Boolean(opts.degraded || playlists.degraded || playlists.source === 'fallback');
            const ttlMs = isDegraded ? DEGRADED_DAILY_MIXES_CACHE_TTL_MS : DAILY_MIXES_CACHE_TTL_MS;
            const payload = {
                userId: userId || null,
                dateKey: localDateKey(now),
                language: normalizeLanguage(language),
                generatedAt: now.toISOString(),
                expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
                playlists
            };
            if (isDegraded) {
                payload.degraded = true;
                payload.source = opts.source || playlists.source || 'fallback';
            }
            localStorage.setItem(DAILY_MIXES_CACHE_KEY, JSON.stringify(payload));
            return payload;
        } catch (e) {
            console.warn('[Daily Mixes] Could not save offline cache:', e);
            return null;
        }
    }

    function clearDailyMixCache() {
        try { localStorage.removeItem(DAILY_MIXES_CACHE_KEY); } catch (_) {}
    }

    function formatCacheExpiry(expiresAt) {
        const date = new Date(expiresAt);
        if (!Number.isFinite(date.getTime())) return '';
        try {
            return date.toLocaleString(undefined, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit'
            });
        } catch (_) {
            return date.toLocaleString();
        }
    }

    function readTrendingCache() {
        try {
            const raw = localStorage.getItem(TRENDING_CACHE_KEY);
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.songs) || data.songs.length === 0) return null;
            const expiresAt = Date.parse(data.expiresAt);
            const isCacheValid = Number.isFinite(expiresAt) && expiresAt > Date.now();
            if (!isCacheValid) return null;
            activeExpiryTs = expiresAt;
            return data;
        } catch (_) {
            return null;
        }
    }

    function writeTrendingCache(songs) {
        try {
            if (!Array.isArray(songs) || songs.length === 0) return;
            localStorage.setItem(TRENDING_CACHE_KEY, JSON.stringify({
                songs,
                savedAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + TRENDING_CACHE_TTL_MS).toISOString()
            }));
        } catch (_) {}
    }

    /**
     * Searches for a track and strictly validates both the playable audio track
     * and album artwork. If either is missing, invalid, or fallback art, returns null
     * so that the track is NOT displayed.
     */
    async function searchTrackData(title, artist) {
        const query = `${title} ${artist}`.trim();
        if (!query) return null;
        if (searchCache.has(query)) return searchCache.get(query);

        try {
            // 1. JioSaavn API query
            if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                const results = await jiosaavnAPI.searchSongs(query, 1);
                if (results && results.length > 0 && results[0]) {
                    const song = results[0];
                    const hasValidUrl = song.url && typeof song.url === 'string' && song.url.startsWith('http');
                    const hasValidArt = song.img && typeof song.img === 'string' &&
                                        song.img.startsWith('http') &&
                                        !song.img.includes('DTunes.svg') &&
                                        song.img !== FALLBACK_ART;
                    if (hasValidUrl && hasValidArt) {
                        searchCache.set(query, song);
                        if (window.songStore && window.songStore.add) window.songStore.add(song);
                        return song;
                    }
                }
            }
        } catch (e) {
            console.warn(`[Track Search] Search failed for "${query}":`, e);
        }

        // Return null if playable track or artwork failed to load
        searchCache.set(query, null);
        return null;
    }

    function isPlayableApiSong(song) {
        return Boolean(song && song.url && typeof song.url === 'string' && song.url.startsWith('http') &&
            song.img && typeof song.img === 'string' && song.img.startsWith('http') &&
            !song.img.includes('DTunes.svg') && song.img !== FALLBACK_ART);
    }

    async function hydrateApiSongs(songs) {
        const list = Array.isArray(songs) ? songs : [];
        if (list.length === 0) return [];
        const results = new Array(list.length).fill(null);
        const CONCURRENCY = 6;
        let nextIndex = 0;

        const worker = async () => {
            while (nextIndex < list.length) {
                const idx = nextIndex++;
                const raw = list[idx];
                if (!raw) continue;
                let track = isPlayableApiSong(raw) ? raw : null;
                if (!track) {
                    track = await searchTrackData(raw.title || raw.name, raw.artist || raw.primary_artists || '');
                }
                if (isPlayableApiSong(track)) results[idx] = track;
            }
        };

        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, () => worker()));
        const valid = results.filter(Boolean);
        return (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
            ? utils.deduplicateSongs(valid, { deprioritizeCompilations: true })
            : valid;
    }

    function resolveTasteSong(item) {
        if (item && typeof item === 'object') return item;
        return (window.songStore && typeof window.songStore.get === 'function' ? window.songStore.get(item) : null) ||
            (state.playHistory || []).find(h => h.id === item) || null;
    }

    async function buildDailyMixTastePayload() {
        try {
            const toPair = (item) => {
                const song = resolveTasteSong(item);
                if (!song) return null;
                const title = song.name || song.title || '';
                if (!title) return null;
                return { title, artist: song.artist || song.primary_artists || 'Artist' };
            };

            const playlists = Object.entries(state.playlists || {})
                .filter(([, songs]) => Array.isArray(songs) && songs.length > 0)
                .slice(0, 10)
                .map(([name, songs]) => ({
                    name,
                    count: songs.length,
                    songs: songs.slice(0, 10).map(s => ({
                        title: s.name || s.title || '',
                        artist: s.artist || s.primary_artists || 'Artist',
                        duration: Number(s.duration) || 0
                    })).filter(s => s.title)
                }));

            const history = (state.playHistory || []).slice(0, 25).map(h => ({
                title: h.name || h.title || '',
                artist: h.artist || h.primary_artists || 'Artist',
                duration: Number(h.duration) || 0,
                playedAt: h.playedAt || ''
            })).filter(h => h.title);

            const artists = Object.entries(state.artistPlayCounts || {})
                .sort((a, b) => b[1] - a[1])
                .slice(0, 8)
                .map(([name, count]) => ({ name, count: Number(count) || 0 }));

            let stats = [];
            try {
                if (window.dverse && window.dverse.dtunes && window.dverse.dtunes.fetchListeningStats) {
                    const rows = await window.dverse.dtunes.fetchListeningStats(15);
                    stats = (Array.isArray(rows) ? rows : []).map(row => {
                        const track = row.dtunes_tracks || {};
                        return {
                            title: track.title || '',
                            artist: track.artist || 'Artist',
                            playCount: Number(row.play_count) || 0,
                            durationMs: Number(row.total_duration_ms) || 0
                        };
                    }).filter(s => s.title);
                }
            } catch (_) {}

            return {
                playlists,
                stats,
                history,
                artists,
                liked: (state.likedIds || []).map(toPair).filter(Boolean).slice(0, 200),
                library: (state.libraryIds || []).map(toPair).filter(Boolean).slice(0, 200),
                disliked: (state.dislikedSongs || []).map(toPair).filter(Boolean).slice(0, 200)
            };
        } catch (_) {
            return null;
        }
    }

    function normalizeLanguage(val) {
        return typeof val === 'string' ? val.trim().toLowerCase() : '';
    }

    function getPreferredLanguage() {
        try {
            const el = typeof document !== 'undefined' ? document.getElementById('preferred-language-select') : null;
            const fromDom = el && typeof el.value === 'string' ? normalizeLanguage(el.value) : '';
            if (fromDom) return fromDom;
        } catch (_) {}
        try {
            const fromStorage = typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '';
            return normalizeLanguage(fromStorage);
        } catch (_) {
            return '';
        }
    }

    function buildMixExclusionSignals() {
        const disliked = Array.isArray(state.dislikedSongs) ? state.dislikedSongs : [];
        return {
            sessionHistory: (Array.isArray(state.playHistory) ? state.playHistory : []).slice(0, 10),
            dislikedSongIds: disliked.map(d => (d && typeof d === 'object') ? (d.id || d.saavn_id || d.saavnId) : d).filter(Boolean),
            negativeTitles: disliked.map(d => (d && typeof d === 'object') ? (d.name || d.title) : '').filter(Boolean)
        };
    }

    async function fetchDailyMixesFromApi(userId) {
        if (!window.ai || typeof window.ai.fetchServerMixes !== 'function') return null;
        const taste = await buildDailyMixTastePayload();
        const language = getPreferredLanguage();
        const exclusions = buildMixExclusionSignals();
        const requestOptions = {
            userId,
            limit: 20,
            currentQueueIds: state.queue || [],
            ...exclusions,
            taste: taste || undefined
        };
        if (language) requestOptions.language = language;
        const mixes = await window.ai.fetchServerMixes(requestOptions);
        if (!mixes || mixes.length === 0) return null;
        const playlists = [];
        for (let i = 0; i < mixes.length; i++) {
            const mix = mixes[i];
            const songs = await hydrateApiSongs(mix.songs);
            if (songs.length < 2) continue;
            playlists.push({
                key: mix.key || `daily-mix-${i + 1}`,
                categoryTitle: mix.categoryTitle || mix.title || 'Mix',
                title: mix.title || mix.categoryTitle || 'Mix',
                description: mix.description || '',
                styleIndex: Number.isFinite(mix.styleIndex) ? mix.styleIndex : i,
                songs,
                ...(mix.degraded || mixes.degraded ? { degraded: true, degradationReason: mix.degradationReason || mixes.degradationReason || null } : {})
            });
        }
        if (playlists.length === 0) return null;
        const degraded = Boolean(mixes.degraded || mixes.source === 'fallback');
        playlists.source = typeof mixes.source === 'string' && mixes.source
            ? mixes.source
            : (degraded ? 'fallback' : 'ai');
        playlists.degraded = degraded;
        if (degraded) {
            if (mixes.fallbackReason) playlists.fallbackReason = mixes.fallbackReason;
            if (mixes.degradationReason !== undefined) playlists.degradationReason = mixes.degradationReason || null;
        }
        return playlists;
    }

    async function loadYourMix(userId) {
        try {
            let mix = null;
            let isFallback = false;
            let degraded = false;
            let degradationReason = null;
            if (window.ai && typeof window.ai.fetchServerMixes === 'function') {
                const taste = await buildDailyMixTastePayload();
                const language = getPreferredLanguage();
                const exclusions = buildMixExclusionSignals();
                const requestOptions = {
                    userId,
                    type: 'your-mix',
                    limit: 20,
                    currentQueueIds: state.queue || [],
                    ...exclusions,
                    taste: taste || undefined
                };
                if (language) requestOptions.language = language;
                const serverMixes = await window.ai.fetchServerMixes(requestOptions);
                if (serverMixes && serverMixes.length > 0) {
                    mix = serverMixes[0];
                    degraded = Boolean(mix.degraded || serverMixes.degraded);
                    degradationReason = mix.degradationReason || serverMixes.degradationReason || null;
                }
            }
            if (!mix && window.ai && typeof window.ai.getLocalYourMix === 'function') {
                mix = window.ai.getLocalYourMix();
                isFallback = true;
            }
            if (!mix) return null;
            const songs = await hydrateApiSongs(mix.songs);
            if (songs.length < 2) return null;
            return {
                key: mix.key || 'your-mix',
                mixKey: mix.key || 'your-mix',
                categoryTitle: 'Your Mix',
                title: mix.title || 'Your Mix',
                description: mix.description || '',
                styleIndex: Number.isFinite(mix.styleIndex) ? mix.styleIndex : 6,
                songs,
                isFallback: Boolean(mix.isFallback || isFallback),
                ...(degraded ? { degraded: true, degradationReason } : {})
            };
        } catch (e) {
            return null;
        }
    }

    async function renderDailyPlaylists(container, playlists, options = {}) {
        const basePlaylists = Array.isArray(playlists) ? playlists : [];
        const alreadyHasYourMix = basePlaylists.some((p) => p && (p.key === 'your-mix' || p.mixKey === 'your-mix') && !p.isFallback);

        // Paint immediately without blocking on Your Mix network fetch
        renderPlaylistView(container, basePlaylists, options);

        if (!options.offline && options.userId && !alreadyHasYourMix) {
            const expectedUserId = options.userId;
            const expectedDateKey = options.todayKey || localDateKey();
            const expectedLanguage = normalizeLanguage(options.language !== undefined ? options.language : getPreferredLanguage());
            loadYourMix(expectedUserId).then((yourMix) => {
                if (!yourMix) return;
                if (_lastRenderedUserId !== expectedUserId || _lastRenderedDateKey !== expectedDateKey || _lastRenderedLanguage !== expectedLanguage) return;
                const baseWithoutFallbackYourMix = basePlaylists.filter(
                    (p) => !(p && (p.key === 'your-mix' || p.mixKey === 'your-mix') && p.isFallback)
                );
                const combined = [...baseWithoutFallbackYourMix, yourMix];
                if (!yourMix.isFallback && !yourMix.degraded && !playlists?.degraded) {
                    writeDailyMixCache(expectedUserId, combined, {
                        language: expectedLanguage,
                        degraded: Boolean(options.degraded),
                        source: options.source
                    });
                }
                renderPlaylistView(container, combined, { ...options, language: expectedLanguage });
            }).catch(() => {});
        }
    }

    let _lastLocalMixWriteAt = 0;
    function markLocalMixWrite() {
        _lastLocalMixWriteAt = Date.now();
    }
    function invalidateDailyMixCache() {
        clearDailyMixCache();
        try { localStorage.removeItem(LOCAL_MADE_FOR_YOU_CACHE_KEY); } catch (_) {}
        _lastRenderedUserId = null;
        _lastRenderedDateKey = null;
        _lastRenderedLanguage = null;
        _cachedDailyPlaylists = null;
        _cachedDailyPlaylistsDegraded = false;
        _cachedDailyPlaylistsExpiresAt = 0;
    }

    function removeTrackFromRenderedMixes(targetSong) {
        if (!targetSong) return false;
        const targetId = String(typeof targetSong === 'object' ? (targetSong.id || targetSong.saavn_id || '') : targetSong).trim();
        const targetName = String(typeof targetSong === 'object' ? (targetSong.name || targetSong.title || '') : '').trim().toLowerCase();
        const targetArtist = String(typeof targetSong === 'object' ? (targetSong.artist || targetSong.primary_artists || '') : '').trim().toLowerCase();
        const matches = (song) => {
            if (!song) return false;
            const sId = String(song.id || song.saavn_id || '').trim();
            if (targetId && sId && sId === targetId) return true;
            const sName = String(song.name || song.title || '').trim().toLowerCase();
            const sArtist = String(song.artist || song.primary_artists || '').trim().toLowerCase();
            if (targetName && sName && sName === targetName && (!targetArtist || !sArtist || sArtist === targetArtist)) return true;
            if (typeof targetSong === 'object' && typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                return Boolean(utils.areDuplicateTracks(song, targetSong));
            }
            return false;
        };

        let removed = false;
        const nextPlaylists = [];
        for (const [, playlist] of aiPlaylistsStore.entries()) {
            const songs = Array.isArray(playlist?.songs) ? playlist.songs : [];
            const filtered = songs.filter((s) => {
                const hit = matches(s);
                if (hit) removed = true;
                return !hit;
            });
            if (filtered.length > 0) {
                nextPlaylists.push({ ...playlist, songs: filtered });
            }
        }

        if (Array.isArray(_cachedDailyPlaylists)) {
            _cachedDailyPlaylists = _cachedDailyPlaylists
                .map((playlist) => {
                    const songs = Array.isArray(playlist?.songs) ? playlist.songs : [];
                    const filtered = songs.filter((s) => !matches(s));
                    if (filtered.length !== songs.length) removed = true;
                    return { ...playlist, songs: filtered };
                })
                .filter((playlist) => playlist.songs.length > 0);
        }

        if (removed) {
            const container = document.getElementById('ai-hub-container');
            if (container && nextPlaylists.length > 0) {
                renderPlaylistView(container, nextPlaylists, { offline: isOfflineMode() });
            }
        }
        return removed;
    }

    async function refreshDailyMixesFromCloud() {
        if (Date.now() - _lastLocalMixWriteAt < 10000) return;
        invalidateDailyMixCache();
        await renderAIHome(false);
    }

    const aiPlaylistsStore = new Map();

    function escapeJsAttr(str) {
        if (typeof utils !== 'undefined' && typeof utils.escapeJs === 'function') {
            return utils.escapeJs(str);
        }
        return String(str ?? '')
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/"/g, '&quot;')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n');
    }

    function sanitizeArtUrl(rawArt) {
        const fallback = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
        if (!rawArt || typeof rawArt !== 'string') return fallback;
        const sized = (typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function')
            ? utils.getThumbArtUrl(rawArt)
            : rawArt;
        if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') {
            return utils.sanitizeImageUrl(sized) || fallback;
        }
        if (typeof sanitizeImageUrl === 'function') {
            return sanitizeImageUrl(sized) || fallback;
        }
        return sized || fallback;
    }

    function buildCollageArts(songs) {
        const arts = [];
        for (let c = 0; c < 4; c++) {
            const rawArt = songs[c % songs.length]?.img;
            arts.push(utils.escapeHtml(sanitizeArtUrl(rawArt)));
        }
        return arts;
    }

    function extractMixArtistsSummary(songs, fallbackText = '') {
        const seen = new Set();
        const names = [];
        for (let i = 0; i < (songs || []).length && names.length < 3; i++) {
            const raw = String(songs[i]?.artist || songs[i]?.primary_artists || '').trim();
            if (!raw) continue;
            const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
            for (const part of parts) {
                const key = part.toLowerCase();
                if (!key || key === 'artist' || key === 'unknown' || key === 'unknown artist' || seen.has(key)) continue;
                seen.add(key);
                names.push(part);
                if (names.length >= 3) break;
            }
        }
        if (names.length > 0) return names.join(', ');
        return String(fallbackText || '').trim() || `${(songs || []).length} Tracks`;
    }

    function isPlaceholderArtistName(name) {
        const normalized = String(name || '').trim().toLowerCase();
        return !normalized || normalized === 'artist' || normalized === 'unknown' || normalized === 'unknown artist' || normalized === 'various artists';
    }

    function buildTopArtistsForHome(playlists = []) {
        let countsMap = {};
        try {
            if (state && state.artistPlayCounts && typeof state.artistPlayCounts === 'object') {
                countsMap = state.artistPlayCounts;
            }
        } catch (_) {
            countsMap = {};
        }
        const ranked = Object.entries(countsMap)
            .map(([name, count]) => ({ name: String(name || '').trim(), count: Number(count) || 0 }))
            .filter((entry) => entry.count > 0 && !isPlaceholderArtistName(entry.name))
            .sort((a, b) => b.count - a.count);

        // Guardrail: hide the circular artist shelf cleanly when fewer than 3 tracked artists exist
        if (ranked.length < 3) return [];

        const likedArtists = Array.isArray(state?.likedArtists) ? state.likedArtists : [];
        const history = Array.isArray(state?.playHistory) ? state.playHistory : [];
        const playlistSongs = [];
        for (const pl of (Array.isArray(playlists) ? playlists : [])) {
            if (pl && Array.isArray(pl.songs)) {
                for (const s of pl.songs) playlistSongs.push(s);
            }
        }
        const candidateSongs = [...history, ...playlistSongs];
        const fallback = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';

        const isGenuineImg = (img) => Boolean(
            img && typeof img === 'string' && img.startsWith('http') &&
            !img.includes('DTunes.svg') && img !== fallback
        );

        return ranked.slice(0, 12).map(({ name, count }) => {
            const targetLower = name.toLowerCase();
            let artistId = '';
            let img = '';

            const likedMatch = likedArtists.find((a) => a && String(a.name || '').trim().toLowerCase() === targetLower);
            if (likedMatch) {
                if (likedMatch.id && String(likedMatch.id).trim().toLowerCase() !== targetLower) {
                    artistId = String(likedMatch.id).trim();
                }
                if (isGenuineImg(likedMatch.img)) img = likedMatch.img;
            }

            if (!img || !artistId) {
                let partialMatch = null;
                for (const song of candidateSongs) {
                    if (!song) continue;
                    const rawArtist = String(song.artist || song.primary_artists || '').trim();
                    if (!rawArtist) continue;
                    const parts = rawArtist.split(',').map((p) => p.trim().toLowerCase());
                    const isPrimaryExact = parts[0] === targetLower;
                    const isIncluded = parts.includes(targetLower);
                    if (isPrimaryExact) {
                        if (!artistId && song.artistId) artistId = String(song.artistId).trim();
                        if (!img && isGenuineImg(song.img)) img = song.img;
                        if (artistId && img) break;
                    } else if (isIncluded && !partialMatch) {
                        partialMatch = song;
                    }
                }
                if (partialMatch) {
                    if (!artistId && partialMatch.artistId) artistId = String(partialMatch.artistId).trim();
                    if (!img && isGenuineImg(partialMatch.img)) img = partialMatch.img;
                }
            }

            return {
                id: artistId,
                name,
                count,
                img: img ? sanitizeArtUrl(img) : '',
                hasImage: Boolean(img)
            };
        });
    }

    const SHELF_GRID_IDS = {
        trending: 'trending-grid',
        recent: 'recent-grid',
        'daily-mixes': 'ai-daily-mixes-grid',
        artists: 'ai-artists-grid'
    };

    function toggleShelfExpand(shelfKey, triggerBtn) {
        if (typeof document === 'undefined') return false;
        const gridId = SHELF_GRID_IDS[shelfKey];
        if (!gridId) return false;
        const gridEl = document.getElementById(gridId);
        if (!gridEl || !gridEl.classList) return false;

        const nextExpanded = !gridEl.classList.contains('home-shelf-expanded');
        gridEl.classList.toggle('home-shelf-expanded', nextExpanded);

        const wrapper = typeof gridEl.closest === 'function' ? gridEl.closest('.relative') : gridEl.parentNode;
        if (wrapper && wrapper.classList) {
            wrapper.classList.toggle('is-shelf-expanded', nextExpanded);
        }

        const btn = triggerBtn || (document.querySelector ? document.querySelector(`[data-shelf-toggle="${shelfKey}"]`) : null);
        if (btn) {
            if (typeof btn.setAttribute === 'function') {
                btn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
            }
            btn.textContent = nextExpanded ? 'Show less' : 'Show all';
        }

        if (typeof window !== 'undefined') {
            if (window.setupShelfNavButtons) window.setupShelfNavButtons();
            if (window.updateMarquees) window.updateMarquees();
        }
        return nextExpanded;
    }

    // Render skeleton layout mirroring Spotlight Hero, Compact Daily Mixes, and Circular Artists
    function renderSkeletons(container) {
        const spotlightSkeleton = `
            <div class="px-4 md:px-8 mb-10 animate-fade-in" data-skeleton="spotlight">
                <div class="home-spotlight-card glass-panel mezzotint-surface rounded-2xl p-5 md:p-6 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-6 animate-pulse">
                    <div class="flex flex-col sm:flex-row items-start sm:items-center gap-6 flex-1 min-w-0">
                        <div class="w-36 h-36 sm:w-44 sm:h-44 rounded-xl bg-white/10 shrink-0"></div>
                        <div class="flex-1 min-w-0 space-y-3 w-full">
                            <div class="h-3 w-24 bg-white/10 rounded"></div>
                            <div class="h-7 w-44 bg-white/15 rounded-md"></div>
                            <div class="h-3.5 w-64 max-w-full bg-white/10 rounded"></div>
                            <div class="flex items-center gap-2.5 pt-2">
                                <div class="h-9 w-24 bg-white/15 rounded-full"></div>
                                <div class="h-9 w-24 bg-white/10 rounded-full"></div>
                                <div class="h-9 w-20 bg-white/10 rounded-full"></div>
                            </div>
                        </div>
                    </div>
                    <div class="w-full lg:w-80 xl:w-96 shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 pt-4 lg:pt-0 lg:pl-6 space-y-2.5">
                        ${Array(3).fill(`
                            <div class="flex items-center gap-3 p-1.5">
                                <div class="w-10 h-10 rounded-md bg-white/10 shrink-0"></div>
                                <div class="flex-1 min-w-0 space-y-1.5">
                                    <div class="h-3.5 w-3/4 bg-white/10 rounded"></div>
                                    <div class="h-2.5 w-1/2 bg-white/5 rounded"></div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>
        `;

        const compactMixSkeleton = `
            <div class="mb-10 animate-fade-in" data-skeleton="daily-mixes">
                <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                    <div class="h-6 w-36 bg-white/10 rounded-md animate-pulse"></div>
                    <div class="h-4 w-16 bg-white/10 rounded animate-pulse"></div>
                </div>
                <div class="horizontal-scroll px-4 md:px-8 gap-4">
                    ${Array(5).fill(`
                        <div class="home-mix-card glass-panel p-3 rounded-2xl flex flex-col flex-shrink-0 animate-pulse">
                            <div class="aspect-square rounded-xl bg-white/10 mb-3"></div>
                            <div class="h-3.5 w-3/4 bg-white/10 rounded mb-2"></div>
                            <div class="h-2.5 w-2/3 bg-white/5 rounded"></div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;

        const circularArtistSkeleton = `
            <div class="mb-10 animate-fade-in" data-skeleton="artists">
                <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                    <div class="h-6 w-48 bg-white/10 rounded-md animate-pulse"></div>
                    <div class="h-4 w-16 bg-white/10 rounded animate-pulse"></div>
                </div>
                <div class="horizontal-scroll px-4 md:px-8 gap-4">
                    ${Array(6).fill(`
                        <div class="home-artist-card glass-panel p-4 rounded-2xl flex flex-col items-center flex-shrink-0 animate-pulse">
                            <div class="w-28 h-28 rounded-full bg-white/10 mb-3"></div>
                            <div class="h-3.5 w-24 bg-white/10 rounded mb-2"></div>
                            <div class="h-2.5 w-12 bg-white/5 rounded"></div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;

        container.innerHTML = `
            <div class="pt-2 animate-fade-in">
                <div class="flex items-center justify-between px-4 md:px-8 mb-5">
                    <div>
                        <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                        <p class="text-xs md:text-sm text-neutral-400 mt-1">Playlists personalized to your taste and favorites, updated daily.</p>
                    </div>
                </div>
                ${spotlightSkeleton}
                ${compactMixSkeleton}
                ${circularArtistSkeleton}
            </div>
        `;
    }

    function syncHomeSectionOrder(isSignedIn) {
        const homeEl = document.getElementById('view-home');
        const aiSection = document.getElementById('section-ai-hub');
        const trendingSection = document.getElementById('section-trending');
        if (!homeEl || !aiSection || !trendingSection) return;
        if (typeof homeEl.insertBefore !== 'function') return;
        if (aiSection.parentNode !== homeEl || trendingSection.parentNode !== homeEl) return;
        if (isSignedIn) {
            if (aiSection.nextElementSibling !== trendingSection) {
                homeEl.insertBefore(aiSection, trendingSection);
            }
        } else {
            if (trendingSection.nextElementSibling !== aiSection) {
                homeEl.insertBefore(trendingSection, aiSection);
            }
        }
    }

    // Render compact single-row Daily Mixes sign-in strip when user is not signed in
    function renderSignedOutState(container) {
        syncHomeSectionOrder(false);
        renderPlaylistView(container, [], {
            prependHtml: `
                <div class="animate-fade-in px-4 md:px-8">
                    <div data-daily-mixes-signin-strip="true" class="flex flex-col items-start justify-between gap-3.5 rounded-2xl bg-[#121214] px-5 py-3.5 sm:flex-row sm:items-center sm:gap-4 md:px-6 md:py-4">
                        <div class="flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0">
                            <span class="rounded-full bg-[#1c1c20] px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-neutral-300 shrink-0">
                                DAILY MIXES
                            </span>
                            <p class="text-xs sm:text-sm text-neutral-300 leading-snug">
                                <span class="font-semibold text-white">Your Music, Tailored For You</span>
                                <span class="mx-1.5 text-neutral-500">&mdash;</span>
                                <span class="text-neutral-400">Sign in to unlock personalized daily mixes and cloud sync.</span>
                            </p>
                        </div>
                        <button type="button" onclick="if(window.dverse && dverse.signInWithGoogle) dverse.signInWithGoogle();" class="inline-flex w-full sm:w-auto shrink-0 items-center justify-center gap-2 rounded-full bg-white px-5 py-2 text-xs font-semibold text-black transition-transform hover:scale-[1.02] hover:bg-neutral-200 active:scale-[0.98] cursor-pointer">
                            <span>Sign In to D'Tunes</span>
                            <svg aria-hidden="true" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" viewBox="0 0 24 24">
                                <line x1="5" x2="19" y1="12" y2="12"></line>
                                <polyline points="12 5 19 12 12 19"></polyline>
                            </svg>
                        </button>
                    </div>
                </div>
            `,
            description: "Sign in to unlock your full personal daily mixes."
        });
    }

    function renderSpotlightCardHtml(entry, feedbackState) {
        const { playlist, playlistId, validSongs, mixShelfId } = entry;
        const collageArts = buildCollageArts(validSongs);
        const mixRating = feedbackState[getMixKey(playlist)] || {};
        const mixLiked = mixRating.isLiked === true;
        const mixDisliked = mixRating.isLiked === false;
        const savedPlaylistName = findSavedPlaylistNameForMix({ ...playlist, songs: validSongs });
        const isSaved = Boolean(savedPlaylistName);
        const titleText = playlist.categoryTitle || playlist.title || 'Your Mix';
        const subtitleDesc = String(playlist.description || '').trim() || 'Based on your recent listens and favorites';
        const previewTracks = validSongs.slice(0, 3);

        const previewRowsHtml = previewTracks.map((song, idx) => {
            const storeId = (window.songStore && typeof window.songStore.add === 'function')
                ? window.songStore.add(song)
                : (song.id || '');
            const thumbArt = utils.escapeHtml(sanitizeArtUrl(song.img));
            const safeTitle = utils.escapeHtml(song.name || song.title || 'Track');
            const safeArtist = utils.escapeHtml(song.artist || song.primary_artists || 'Artist');
            const clickJs = storeId
                ? `playSongById('${escapeJsAttr(storeId)}', '${escapeJsAttr(mixShelfId)}', ${idx})`
                : `window.aiHome.playEntirePlaylist('${playlistId}')`;
            return `
                <button type="button" onclick="${clickJs}" class="home-spotlight-track-row w-full text-left flex items-center gap-3 p-1.5 rounded-xl hover:bg-white/[0.07] transition cursor-pointer group/trackrow" aria-label="Play ${safeTitle} by ${safeArtist}">
                    <img src="${thumbArt}" alt="" loading="lazy" decoding="async" class="w-10 h-10 rounded-lg object-cover shrink-0 bg-black/50" />
                    <div class="min-w-0 flex-1">
                        <p class="text-sm font-medium text-white truncate group-hover/trackrow:text-white">${safeTitle}</p>
                        <p class="text-xs text-zinc-400 truncate">${safeArtist}</p>
                    </div>
                    <span class="w-7 h-7 rounded-full bg-white/10 text-white flex items-center justify-center opacity-0 group-hover/trackrow:opacity-100 group-focus-visible/trackrow:opacity-100 transition shrink-0" aria-hidden="true">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                    </span>
                </button>
            `;
        }).join('');

        return `
            <div class="px-4 md:px-8 mb-10 animate-fade-in" data-ai-mix="true" data-spotlight-mix="true" data-playlist-id="${playlistId}" data-daily-mix-id="${playlistId}">
                <div class="home-spotlight-card glass-panel mezzotint-surface rounded-2xl p-5 md:p-6 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-6 relative overflow-hidden">
                    <div class="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-indigo-600/15 blur-3xl"></div>
                    <div class="pointer-events-none absolute -bottom-24 left-1/3 w-72 h-72 rounded-full bg-rose-500/10 blur-3xl"></div>

                    <!-- Left & Middle: 2x2 Collage + Details & Action Pills -->
                    <div class="flex flex-col sm:flex-row items-start sm:items-center gap-5 sm:gap-6 relative z-10 flex-1 min-w-0">
                        <button type="button" onclick="window.aiHome.openDailyMixPreview('${playlistId}')" class="relative w-36 h-36 sm:w-44 sm:h-44 rounded-xl overflow-hidden shrink-0 shadow-2xl cursor-pointer group/spotart text-left" aria-label="Open ${utils.escapeHtml(titleText)}">
                            <div class="grid grid-cols-2 grid-rows-2 w-full h-full">
                                <img src="${collageArts[0]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                <img src="${collageArts[1]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                <img src="${collageArts[2]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                <img src="${collageArts[3]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                            </div>
                            <div class="absolute inset-0 bg-gradient-to-tr from-indigo-900/35 via-transparent to-rose-700/25 pointer-events-none group-hover/spotart:opacity-75 transition-opacity"></div>
                        </button>

                        <div class="space-y-3 min-w-0 flex-1">
                            <div class="min-w-0">
                                <span class="inline-block text-[11px] font-semibold tracking-widest uppercase text-indigo-300 mb-1">FEATURED MIX</span>
                                <h3 class="text-2xl sm:text-3xl font-bold tracking-tight text-white truncate">
                                    <button type="button" onclick="window.aiHome.openDailyMixPreview('${playlistId}')" class="text-left hover:underline decoration-white/40 underline-offset-4 cursor-pointer max-w-full truncate">${utils.escapeHtml(titleText)}</button>
                                </h3>
                                <p class="text-sm text-zinc-400 mt-1 line-clamp-2">${utils.escapeHtml(subtitleDesc)} &middot; ${validSongs.length} Tracks</p>
                            </div>

                            <div class="flex flex-wrap items-center gap-2.5 pt-1">
                                <button type="button" onclick="window.aiHome.playEntirePlaylist('${playlistId}')" class="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-white text-black text-sm font-semibold hover:bg-zinc-200 active:scale-95 transition shadow-md cursor-pointer" title="Play ${utils.escapeHtml(titleText)}">
                                    <svg class="w-4 h-4 fill-current" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"></path></svg>
                                    <span>Play</span>
                                </button>
                                <button type="button" onclick="window.aiHome.addPlaylistToQueue('${playlistId}')" class="home-glass-pill inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm font-medium text-white active:scale-95 transition cursor-pointer" title="Add all songs to queue" aria-label="Add ${utils.escapeHtml(titleText)} to Queue">
                                    <svg class="w-4 h-4 text-zinc-300" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h7" stroke-linecap="round" stroke-linejoin="round"></path></svg>
                                    <span>Queue</span>
                                </button>
                                <button type="button" data-daily-mix-save="${playlistId}" data-save-variant="spotlight" data-saved="${isSaved ? 'true' : 'false'}" onclick="window.aiHome.savePlaylistToLibrary('${playlistId}')" class="home-glass-pill inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm font-medium active:scale-95 transition cursor-pointer ${isSaved ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35' : 'text-white'}" title="${isSaved ? 'Saved to your Library' : 'Save mix to your Library'}" aria-label="${isSaved ? 'Saved to Library' : 'Save to Library'}">
                                    ${isSaved
                                        ? '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg><span>Saved</span>'
                                        : '<svg class="w-4 h-4 text-zinc-300" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg><span>Save</span>'}
                                </button>
                                <div class="flex items-center gap-1 ml-0.5">
                                    <button type="button" data-mix-feedback-btn="like" data-playlist-id="${playlistId}" aria-pressed="${mixLiked ? 'true' : 'false'}" onclick="window.aiHome.rateMix('${playlistId}')" class="p-2 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('like', mixLiked)}" title="Like ${utils.escapeHtml(titleText)}" aria-label="Like ${utils.escapeHtml(titleText)}">
                                        <svg width="15" height="15" fill="${mixLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3"/></svg>
                                    </button>
                                    <button type="button" data-mix-feedback-btn="dislike" data-playlist-id="${playlistId}" aria-pressed="${mixDisliked ? 'true' : 'false'}" onclick="window.aiHome.openMixFeedback('${playlistId}')" class="p-2 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('dislike', mixDisliked)}" title="Dislike ${utils.escapeHtml(titleText)}" aria-label="Dislike ${utils.escapeHtml(titleText)}">
                                        <svg width="15" height="15" fill="${mixDisliked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M10 15V19a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l-1.38 9a2 2 0 002 2.3zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3"/></svg>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Right: Compact Vertical Preview List of 3 Tracks -->
                    <div class="w-full lg:w-80 xl:w-96 shrink-0 border-t lg:border-t-0 lg:border-l border-white/10 pt-4 lg:pt-0 lg:pl-6 space-y-1.5 relative z-10" data-spotlight-preview-tracks="true">
                        ${previewRowsHtml}
                    </div>
                </div>
            </div>
        `;
    }

    function renderCompactDailyMixesHtml(entries) {
        if (!entries || entries.length === 0) return '';
        const cardsHtml = entries.map((entry) => {
            const { playlist, playlistId, validSongs, style } = entry;
            const collageArts = buildCollageArts(validSongs);
            const titleText = playlist.categoryTitle || playlist.title || 'Daily Mix';
            const artistsSummary = extractMixArtistsSummary(validSongs, playlist.description);
            const savedPlaylistName = findSavedPlaylistNameForMix({ ...playlist, songs: validSongs });
            const isSaved = Boolean(savedPlaylistName);

            return `
                <article class="scroll-card sc-card sc-mix-card home-mix-card transition hover-pause group relative flex flex-col flex-shrink-0 cursor-pointer" onclick="window.aiHome.openDailyMixPreview('${playlistId}')" data-ai-mix="true" data-daily-mix-card="true" data-playlist-id="${playlistId}" data-daily-mix-id="${playlistId}" tabindex="0" role="button" aria-label="Open ${utils.escapeHtml(titleText)} preview" onkeydown="if((event.key==='Enter'||event.key===' ')&&event.target===this){event.preventDefault();window.aiHome.openDailyMixPreview('${playlistId}');}">
                    <button type="button" class="scroll-card-menu-btn daily-mix-menu-btn absolute" onclick="event.stopPropagation(); ctxMenu.showDailyMix(event, '${playlistId}')" title="More Options" aria-label="More options for ${utils.escapeHtml(titleText)}">
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
                    </button>
                    <div class="relative aspect-square rounded-xl overflow-hidden mb-3 bg-black/60 shadow-md">
                        <div class="absolute inset-0 grid grid-cols-2 grid-rows-2">
                            <img src="${collageArts[0]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                            <img src="${collageArts[1]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                            <img src="${collageArts[2]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                            <img src="${collageArts[3]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                        </div>
                        <div class="absolute inset-0 bg-gradient-to-br ${style.bg} ${style.blend} opacity-55 group-hover:opacity-45 transition-opacity pointer-events-none"></div>
                        <div class="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-transparent pointer-events-none"></div>

                        <!-- Quick Hover/Focus Queue & Save Controls -->
                        <div class="home-mix-quick-actions absolute top-2 right-2 z-10 flex items-center gap-1">
                            <button type="button" onclick="event.stopPropagation(); window.aiHome.addPlaylistToQueue('${playlistId}')" class="w-7 h-7 rounded-full bg-black/70 hover:bg-black/90 text-white flex items-center justify-center shadow-md cursor-pointer transition" title="Add ${utils.escapeHtml(titleText)} to queue" aria-label="Add ${utils.escapeHtml(titleText)} to queue">
                                <svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h7"/></svg>
                            </button>
                            <button type="button" data-daily-mix-save="${playlistId}" data-save-variant="compact-icon" data-saved="${isSaved ? 'true' : 'false'}" onclick="event.stopPropagation(); window.aiHome.savePlaylistToLibrary('${playlistId}')" class="w-7 h-7 rounded-full flex items-center justify-center shadow-md cursor-pointer transition ${isSaved ? 'bg-emerald-500/85 text-black' : 'bg-black/70 hover:bg-black/90 text-white'}" title="${isSaved ? 'Saved to your Library' : 'Save mix to your Library'}" aria-label="${isSaved ? 'Saved to Library' : 'Save ' + utils.escapeHtml(titleText) + ' to Library'}">
                                ${isSaved
                                    ? '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'
                                    : '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg>'}
                            </button>
                        </div>

                        <!-- Circular Play Button on Hover/Focus -->
                        <button type="button" onclick="event.stopPropagation(); window.aiHome.playEntirePlaylist('${playlistId}')" class="home-mix-play-btn" title="Play ${utils.escapeHtml(titleText)}" aria-label="Play ${utils.escapeHtml(titleText)}">
                            <svg class="w-4 h-4 fill-current translate-x-[1px]" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"></path></svg>
                        </button>
                    </div>
                    <h4 class="text-sm font-semibold text-white truncate">${utils.escapeHtml(titleText)}</h4>
                    <p class="text-xs text-zinc-400 truncate mt-0.5">${utils.escapeHtml(artistsSummary)}</p>
                </article>
            `;
        }).join('');

        return `
            <div class="mb-10 animate-fade-in" data-daily-mixes-carousel="true">
                <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-4">
                    <h3 class="text-xl font-bold text-white tracking-tight">Daily Mixes</h3>
                    <button type="button" data-shelf-toggle="daily-mixes" aria-controls="ai-daily-mixes-grid" aria-expanded="false" onclick="window.aiHome.toggleShelfExpand('daily-mixes', this)" class="home-shelf-toggle-btn shrink-0 text-xs font-semibold text-zinc-300 hover:text-white transition cursor-pointer">Show all</button>
                </div>
                <div class="relative group/track">
                    <div class="row-blur-left"></div>
                    <div id="ai-daily-mixes-grid" class="horizontal-scroll px-4 md:px-8 gap-4">
                        ${cardsHtml}
                    </div>
                    <div class="row-blur-right"></div>
                </div>
            </div>
        `;
    }

    function renderArtistsShelfHtml(artists) {
        if (!Array.isArray(artists) || artists.length < 3) return '';
        const cardsHtml = artists.map((artist) => {
            const safeName = utils.escapeHtml(artist.name);
            const jsName = escapeJsAttr(artist.name);
            const jsId = escapeJsAttr(artist.id || '');
            const initial = utils.escapeHtml(artist.name.charAt(0).toUpperCase() || 'A');
            const avatarInner = artist.hasImage
                ? `<img src="${utils.escapeHtml(artist.img)}" alt="${safeName}" loading="lazy" decoding="async" class="w-full h-full object-cover group-hover:scale-105 transition duration-300" />`
                : `<div class="w-full h-full bg-gradient-to-br from-indigo-900/80 via-zinc-800 to-rose-900/70 flex items-center justify-center text-2xl font-bold text-white/90">${initial}</div>`;

            return `
                <article class="home-artist-card scroll-card glass-panel p-4 rounded-2xl text-center transition hover-pause group relative flex flex-col items-center flex-shrink-0 cursor-pointer" data-artist-shelf-card="true" onclick="ui.openArtist('${jsId}', '${jsName}')">
                    <div class="home-artist-avatar relative w-28 h-28 mx-auto rounded-full overflow-hidden mb-3 shadow-lg">
                        ${avatarInner}
                        <button type="button" class="artist-card-play-btn" onclick="event.stopPropagation(); playContext('artist', '${jsId}', '${jsName}')" title="Play ${safeName}" aria-label="Play ${safeName}">
                            <svg class="w-4 h-4 translate-x-[1px]" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                        </button>
                    </div>
                    <h4 class="text-sm font-semibold text-white truncate w-full">${safeName}</h4>
                    <p class="text-xs text-zinc-400 mt-0.5">Artist</p>
                </article>
            `;
        }).join('');

        return `
            <div id="ai-artists-section" class="mb-10 animate-fade-in" data-artists-shelf="true">
                <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-4">
                    <h3 class="text-xl font-bold text-white tracking-tight">Artists You Listen To</h3>
                    <button type="button" data-shelf-toggle="artists" aria-controls="ai-artists-grid" aria-expanded="false" onclick="window.aiHome.toggleShelfExpand('artists', this)" class="home-shelf-toggle-btn shrink-0 text-xs font-semibold text-zinc-300 hover:text-white transition cursor-pointer">Show all</button>
                </div>
                <div class="relative group/track">
                    <div class="row-blur-left"></div>
                    <div id="ai-artists-grid" class="horizontal-scroll home-artists-grid px-4 md:px-8 gap-4">
                        ${cardsHtml}
                    </div>
                    <div class="row-blur-right"></div>
                </div>
            </div>
        `;
    }

    function renderPlaylistView(container, playlists, options = {}) {
        const {
            userId = null,
            todayKey = localDateKey(),
            expiresAt = null,
            offline = false,
            prependHtml = '',
            appendHtml = '',
            emptyMessage = '',
            description = 'Playlists tailored to your taste and favorites, updated daily.'
        } = options;

        aiPlaylistsStore.clear();
        const validEntries = [];

        for (let pIdx = 0; pIdx < playlists.length; pIdx++) {
            const playlist = playlists[pIdx];
            const playlistId = 'pl_daily_' + pIdx;
            const style = COVER_STYLES[(playlist.styleIndex || pIdx) % COVER_STYLES.length];

            // Ensure every song is stored in songStore
            const validSongs = (playlist.songs || []).filter(s =>
                s && s.url && typeof s.url === 'string' && s.url.startsWith('http') &&
                s.img && typeof s.img === 'string' && s.img.startsWith('http') &&
                !s.img.includes('DTunes.svg') && s.img !== FALLBACK_ART
            );

            validSongs.forEach(s => {
                if (s && window.songStore && window.songStore.add) window.songStore.add(s);
            });

            if (validSongs.length === 0) continue;

            aiPlaylistsStore.set(playlistId, {
                ...playlist,
                songs: validSongs
            });

            const mixShelfId = `ai-mix:${playlistId}`;
            if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
                shelfStore.set(mixShelfId, validSongs);
            }

            validEntries.push({ playlist, playlistId, validSongs, style, mixShelfId });
        }

        let sectionsHtml = '';
        const feedbackState = readMixFeedbackState();

        if (offline) {
            // Preserve offline mode shelves intact
            for (const entry of validEntries) {
                const { playlist, playlistId, validSongs, style, mixShelfId } = entry;
                const collageArts = buildCollageArts(validSongs);
                const songCardsHtml = validSongs.map((song, index) => ui.createCard(song, { shelfId: mixShelfId, index })).join('');
                sectionsHtml += `
                    <div class="mb-10 animate-fade-in" data-ai-mix="true">
                        <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-4">
                            <div class="min-w-0">
                                <h3 class="text-xl font-bold text-white tracking-tight flex items-center gap-2 truncate">
                                    <span class="truncate">${utils.escapeHtml(playlist.categoryTitle || playlist.title)}</span>
                                </h3>
                            </div>
                        </div>
                        <div class="relative group/track">
                            <div class="row-blur-left"></div>
                            <div class="horizontal-scroll px-4 md:px-8 gap-4">
                                <div class="scroll-card sc-card sc-mix-card hover-pause group/cover relative flex flex-col flex-shrink-0 cursor-pointer overflow-hidden" onclick="window.aiHome.openDailyMixPreview('${playlistId}')">
                                    <div class="relative aspect-square rounded-xl overflow-hidden mb-2.5 bg-black/60 shadow-md">
                                        <div class="absolute inset-0 grid grid-cols-2 grid-rows-2">
                                            <img src="${collageArts[0]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                            <img src="${collageArts[1]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                            <img src="${collageArts[2]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                            <img src="${collageArts[3]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                        </div>
                                        <div class="absolute inset-0 bg-gradient-to-br ${style.bg} ${style.blend} opacity-70"></div>
                                        <div class="absolute inset-0 bg-black/25 backdrop-blur-[1px]"></div>
                                        <div class="absolute inset-0 p-2.5 flex flex-col ${style.textPos} z-10">
                                            <h4 class="text-white font-bold text-xs sm:text-sm uppercase leading-tight drop-shadow-md mt-auto">${utils.escapeHtml(playlist.title || 'Mix')}</h4>
                                        </div>
                                    </div>
                                    <p class="text-[11px] text-zinc-400 font-medium truncate">${validSongs.length} Tracks</p>
                                </div>
                                ${songCardsHtml}
                            </div>
                            <div class="row-blur-right"></div>
                        </div>
                    </div>
                `;
            }
        } else if (validEntries.length > 0) {
            // Requirement 1: Promote Your Mix into the featured spotlight card, falling back to first Daily Mix
            const yourMixIdx = validEntries.findIndex((e) => e.playlist && (e.playlist.key === 'your-mix' || e.playlist.mixKey === 'your-mix'));
            const spotlightIdx = yourMixIdx !== -1 ? yourMixIdx : 0;
            const spotlightEntry = validEntries[spotlightIdx];
            const remainingEntries = validEntries.filter((_, idx) => idx !== spotlightIdx);

            sectionsHtml += renderSpotlightCardHtml(spotlightEntry, feedbackState);
            sectionsHtml += renderCompactDailyMixesHtml(remainingEntries);

            // Requirement 4: Circular Artists You Listen To shelf (hidden cleanly when < 3 tracked artists)
            const topArtists = buildTopArtistsForHome(playlists);
            sectionsHtml += renderArtistsShelfHtml(topArtists);
        }

        const emptyHtml = !sectionsHtml && emptyMessage
            ? `<div class="px-4 md:px-8 mb-10">
                    <div class="glass-panel rounded-xl px-5 py-6 text-sm text-neutral-400 leading-relaxed">${utils.escapeHtml(emptyMessage)}</div>
               </div>`
            : '';

        container.innerHTML = `
            ${prependHtml}
            ${(playlists && playlists.length > 0) ? `
            <div class="pt-2 animate-fade-in">
                <!-- Clean Made For You header with inline top-right Refresh button -->
                <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-5">
                    <div class="min-w-0">
                        <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                        <p class="text-xs md:text-sm text-neutral-400 mt-1">${utils.escapeHtml(description)}</p>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                        ${offline ? '' : `<button type="button" onclick="window.aiHome.renderAIHome(true)" title="Refresh Daily Mixes" aria-label="Refresh Daily Mixes" class="p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition hover:rotate-180 duration-500 shadow-md cursor-pointer">
                            <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                        </button>`}
                    </div>
                </div>

                ${sectionsHtml}
                ${emptyHtml}
            </div>` : (emptyHtml ? `<div class="pt-2">${emptyHtml}</div>` : "")}
            ${appendHtml || ""}
        `;

        // Reveal any images that are already complete from cache
        setTimeout(() => {
            container.querySelectorAll('.reveal-blur-img').forEach(img => {
                if (img.complete) {
                    img.classList.add('revealed');
                    const card = img.closest('.scroll-card');
                    if (card) card.querySelectorAll('.reveal-text').forEach(el => el.classList.add('revealed'));
                }
            });
        }, 60);

        _cachedDailyPlaylists = playlists;
        _lastRenderedUserId = userId;
        _lastRenderedDateKey = todayKey;
        _lastRenderedLanguage = normalizeLanguage(options.language !== undefined ? options.language : getPreferredLanguage());

        if (window.updateMarquees) updateMarquees();
        if (window.setupShelfNavButtons) setupShelfNavButtons();
    }

    function buildOfflineBanner(downloads) {
        const count = downloads.length;
        return `
            <div class="px-4 md:px-8 mb-6 animate-fade-in">
                <div class="rounded-2xl border border-amber-400/20 bg-amber-500/10 px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
                    <div class="w-10 h-10 rounded-full bg-amber-400/15 border border-amber-400/25 flex items-center justify-center flex-shrink-0">
                        <svg class="w-5 h-5 text-amber-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 5.636a9 9 0 010 12.728M5.636 18.364a9 9 0 010-12.728M8.464 8.464a5 5 0 000 7.072m7.072 0a5 5 0 000-7.072M12 12h.01"/></svg>
                    </div>
                    <div class="min-w-0 flex-1">
                        <h2 class="text-sm font-bold text-white tracking-tight">Offline mode</h2>
                        <p class="text-xs text-amber-100/70 mt-0.5">You're connected to this device only. ${count ? `${count} downloaded ${count === 1 ? 'song' : 'songs'} play without internet — cached content is shown below.` : 'Download songs while online to play them here without internet.'}</p>
                    </div>
                    <button onclick="ui.switchView('library')" class="px-4 py-2 rounded-full bg-amber-400/20 hover:bg-amber-400/30 text-amber-100 text-xs font-bold transition flex-shrink-0">Open Library</button>
                </div>
            </div>
        `;
    }

    function buildDownloadsShelf(downloads) {
        const shelfId = 'home:downloads';
        if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
            shelfStore.set(shelfId, downloads);
        }
        const cards = downloads.map((song, index) => ui.createCard(song, { shelfId, index })).join('');
        const content = downloads.length
            ? `<div class="relative group/track">
                    <div class="row-blur-left"></div>
                    <div class="horizontal-scroll px-4 md:px-8 gap-4">${cards}</div>
                    <div class="row-blur-right"></div>
               </div>`
            : `<div class="px-4 md:px-8">
                    <div class="glass-panel rounded-xl px-5 py-6 text-sm text-neutral-400">No downloaded songs yet. Tap the download icon on any song while online and it will appear here.</div>
               </div>`;

        return `
            <div class="mb-10 animate-fade-in">
                <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                    <div>
                        <h3 class="text-xl font-bold text-white tracking-tight">Downloaded Songs</h3>
                        <p class="text-xs text-gray-400 mt-0.5">${downloads.length ? `${downloads.length} ${downloads.length === 1 ? 'song' : 'songs'} saved on this device — plays without a connection.` : 'Your offline collection lives here.'}</p>
                    </div>
                </div>
                ${content}
            </div>
        `;
    }

    function buildLibraryShelf() {
        const librarySongs = [];
        const seen = new Set();
        const pushSong = (song) => {
            if (!song) return;
            const key = song.id || song.saavn_id || song.url || song.name;
            if (!key || seen.has(key)) return;
            seen.add(key);
            librarySongs.push(song);
        };

        (state.libraryIds || []).forEach(item => {
            if (typeof item === 'object') pushSong(item);
            else pushSong((state.playHistory || []).find(song => song.id === item));
        });
        (state.likedIds || []).forEach(item => {
            if (typeof item === 'object') pushSong(item);
            else pushSong((state.playHistory || []).find(song => song.id === item));
        });

        if (librarySongs.length === 0) return '';

        const shelfSongs = librarySongs.slice(0, 16);
        const shelfId = 'home:library';
        if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
            shelfStore.set(shelfId, shelfSongs);
        }
        const cards = shelfSongs.map((song, index) => ui.createCard(song, { shelfId, index })).join('');
        return `
            <div class="mb-10 animate-fade-in">
                <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                    <div>
                        <h3 class="text-xl font-bold text-white tracking-tight">Your Library</h3>
                        <p class="text-xs text-gray-400 mt-0.5">Songs and favorites saved on this device.</p>
                    </div>
                </div>
                <div class="relative group/track">
                    <div class="row-blur-left"></div>
                    <div class="horizontal-scroll px-4 md:px-8 gap-4">${cards}</div>
                    <div class="row-blur-right"></div>
                </div>
            </div>
        `;
    }

    function buildRecentlyPlayedShelf() {
        const history = Array.isArray(state.playHistory) ? state.playHistory : [];
        if (history.length === 0) return '';
        const deduped = utils.deduplicateSongs(history).slice(0, 16);
        if (deduped.length === 0) return '';
        const shelfId = 'home:offline-recent';
        if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
            shelfStore.set(shelfId, deduped);
        }
        const cards = deduped.map((song, index) => ui.createCard(song, { shelfId, index })).join('');
        return `
            <div class="mb-10 animate-fade-in">
                <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                    <div>
                        <h3 class="text-xl font-bold text-white tracking-tight">Recently Played</h3>
                        <p class="text-xs text-gray-400 mt-0.5">Downloaded songs play offline; everything else is greyed out.</p>
                    </div>
                </div>
                <div class="relative group/track">
                    <div class="row-blur-left"></div>
                    <div class="horizontal-scroll px-4 md:px-8 gap-4">${cards}</div>
                    <div class="row-blur-right"></div>
                </div>
            </div>
        `;
    }

        function buildCachedTrendingShelf() {
        const cached = readTrendingCache();
        if (!cached || !Array.isArray(cached.songs) || cached.songs.length === 0) return "";
        const shelfSongs = cached.songs.slice(0, 16);
        const shelfId = 'home:cached-trending';
        if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
            shelfStore.set(shelfId, shelfSongs);
        }
        const cards = shelfSongs.map((song, index) => ui.createCard(song, { shelfId, index })).join("");
        return `
            <div class="mb-10 animate-fade-in">
                <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                    <div>
                        <h3 class="text-xl font-bold text-white tracking-tight">Trending Hits (Cached)</h3>
                        <p class="text-xs text-gray-400 mt-0.5">Popular tracks cached from your recent sessions.</p>
                    </div>
                </div>
                <div class="relative group/track">
                    <div class="row-blur-left"></div>
                    <div class="horizontal-scroll px-4 md:px-8 gap-4">${cards}</div>
                    <div class="row-blur-right"></div>
                </div>
            </div>
        `;
    }

async function renderOfflineHome(container) {
        let downloads = [];
        if (window.offlineStore && typeof window.offlineStore.list === "function") {
            try {
                downloads = await window.offlineStore.list();
            } catch (e) {
                console.warn("[Offline] Could not read downloads:", e);
            }
        }
        if (window.dtunesOfflineList) {
            try {
                const nativeList = window.dtunesOfflineList() || [];
                const seen = new Set(downloads.map(d => String(d.id)));
                nativeList.forEach(item => {
                    if (!seen.has(String(item.id))) {
                        seen.add(String(item.id));
                        downloads.push({
                            id: String(item.id),
                            name: item.name || "Unknown",
                            artist: item.artist || "Unknown Artist",
                            img: item.img || "",
                            duration: item.duration || 0,
                            url: window.dtunesOfflineUrl ? window.dtunesOfflineUrl(item.id) : "",
                            isOffline: true
                        });
                    }
                });
            } catch (_) {}
        }

        downloads.forEach(song => {
            if (window.songStore && songStore.set) songStore.set(String(song.id), song);
        });

        document.getElementById("section-trending")?.classList.add("hidden");
        document.getElementById("section-recent")?.classList.add("hidden");
        document.getElementById("section-quick-picks")?.classList.add("hidden");
        document.getElementById("section-for-you")?.classList.add("hidden");
        document.getElementById("section-downloaded-songs")?.classList.add("hidden");

        const cached = readDailyMixCache();
        if (!cached) container.innerHTML = '';
        const playlistSource = cached?.playlists || [];

        renderPlaylistView(container, playlistSource, {
            userId: cached?.userId || null,
            todayKey: cached?.dateKey || localDateKey(),
            expiresAt: cached?.expiresAt || null,
            offline: true,
            prependHtml: buildOfflineBanner(downloads) + buildDownloadsShelf(downloads) + buildRecentlyPlayedShelf() + buildLibraryShelf() + buildCachedTrendingShelf(),
            description: cached
                ? "Your daily mixes, ready for offline listening."
                : "Daily mixes appear here automatically after you open D-Tunes online.",
            emptyMessage: "Made For You is not saved on this device yet. Open D-Tunes with a connection once and today's mixes will be cached here automatically."
        });

        _lastRenderedDateKey = cached?.dateKey || localDateKey();
    }

    /**
     * Renders daily mixes:
     * - Only works if signed in.
     * - Checks Supabase table dtunes_daily_mixes for today's generated mixes.
     * - If present, loads without generating.
     * - If not present (or forced refresh), generates, hydrates, strictly excludes invalid songs,
     *   and updates the user's row in Supabase.
     */
    async function renderAIHome(forceRefresh = false) {
        const container = document.getElementById('ai-hub-container');
        if (!container) return;

        // Offline boot: render purely from local downloads/library/cache. Never
        // touch Supabase or the AI endpoint while the device has no connection.
        if (isOfflineMode()) {
            await renderOfflineHome(container);
            return;
        }

        // 1. Session check: only work if signed in
        const session = (window.cloudLibrary && window.cloudLibrary.session) ||
                        (window.dverse && window.dverse.getSession ? await window.dverse.getSession() : null);

        if (!session || !session.user || !session.user.id) {
            _lastRenderedUserId = null;
            _lastRenderedDateKey = null;
            _lastRenderedLanguage = null;
            _cachedDailyPlaylists = null;
            renderSignedOutState(container);
            return;
        }

        syncHomeSectionOrder(true);
        const userId = session.user.id;
        const todayKey = localDateKey();
        const activeLanguage = getPreferredLanguage();

        // If recommendations are already rendered for today, same user, and same language, and forceRefresh is false, do NOT reload!
        const hasFallbackMix = Array.isArray(_cachedDailyPlaylists) && _cachedDailyPlaylists.some((p) => p && p.isFallback);
        const hasExistingCards = Boolean(container.querySelector('.scroll-card, .daily-mix-shelf, h2'));
        const inMemoryFresh = !_cachedDailyPlaylistsDegraded || Date.now() < _cachedDailyPlaylistsExpiresAt;
        if (!forceRefresh && _lastRenderedUserId === userId && _lastRenderedDateKey === todayKey && _lastRenderedLanguage === activeLanguage && inMemoryFresh && _cachedDailyPlaylists && _cachedDailyPlaylists.length > 0 && hasExistingCards && !hasFallbackMix) {
            return;
        }

        // Cached mixes generated today for the active language: paint them immediately and skip both the
        // Supabase read and the AI generation. A cache from a previous day or different language is
        // ignored online (so mixes still refresh daily or on language switch) but kept for offline use.
        const localCache = readDailyMixCache();
        const cacheIsFromToday = localCache?.dateKey === todayKey;
        const cacheMatchesLanguage = normalizeLanguage(localCache?.language) === activeLanguage;
        if (!forceRefresh && cacheIsFromToday && cacheMatchesLanguage && localCache.playlists?.length && (!localCache.userId || localCache.userId === userId)) {
            _cachedDailyPlaylistsDegraded = Boolean(localCache.degraded);
            _cachedDailyPlaylistsExpiresAt = Date.parse(localCache.expiresAt) || 0;
            await renderDailyPlaylists(container, localCache.playlists, {
                userId,
                todayKey: localCache.dateKey || todayKey,
                language: activeLanguage,
                expiresAt: localCache.expiresAt,
                degraded: Boolean(localCache.degraded),
                source: localCache.source
            });
            return;
        }

        if (_isRenderingAIHome) return;
        _isRenderingAIHome = true;

        // 2. Render skeletons while loading
        renderSkeletons(container);

        try {
            let playlists = null;
            let isDegraded = false;
            let mixSource = 'ai';
            const supabase = window.dverse?.supabase;

            // 3. First check Supabase for today's saved mixes matching active language
            if (!forceRefresh && supabase) {
                try {
                    const { data, error } = await supabase
                        .from('dtunes_daily_mixes')
                        .select('date_key, playlists, language')
                        .eq('user_id', userId)
                        .maybeSingle();

                    const rowLanguage = normalizeLanguage(data?.language);
                    if (!error && data && data.date_key === todayKey && rowLanguage === activeLanguage && Array.isArray(data.playlists) && data.playlists.length > 0) {
                        playlists = data.playlists;
                    }
                } catch (e) {
                    console.warn('[Daily Mixes] Supabase read failed:', e);
                }
            }

            // 4. If not generated for today, generate and hydrate
            if (!playlists || playlists.length === 0) {
                playlists = await fetchDailyMixesFromApi(userId);
                if (playlists && playlists.length > 0) {
                    isDegraded = Boolean(playlists.degraded || playlists.source === 'fallback');
                    mixSource = playlists.source || (isDegraded ? 'fallback' : 'ai');
                }

                if (!playlists || playlists.length === 0) {
                    const history = state.playHistory || [];
                    const liked = state.likedIds || [];
                    const lib = state.libraryIds || [];
                    const disliked = state.dislikedSongs || [];

                    const generated = await window.ai.generateCustomPlaylists(history, liked, lib, disliked, forceRefresh);
                    if (!generated || generated.length === 0) {
                        renderDailyMixErrorState(container, "We couldn't generate your Daily Mixes right now. Tap Retry to try again.");
                        return;
                    }

                    isDegraded = Boolean(generated.degraded || generated.source === 'fallback');
                    mixSource = generated.source || (isDegraded ? 'fallback' : 'ai');

                    const hydratedPlaylists = [];
                    for (let i = 0; i < generated.length; i++) {
                        const pl = generated[i];
                        const songs = await hydrateApiSongs(pl.songs || []);
                        if (songs.length < 2) continue;
                        hydratedPlaylists.push({
                            key: pl.key || pl.mixKey || `daily-mix-${i + 1}`,
                            categoryTitle: pl.categoryTitle || pl.title || 'Mix',
                            title: pl.title || pl.categoryTitle || 'Mix',
                            description: pl.description || '',
                            styleIndex: pl.styleIndex !== undefined ? pl.styleIndex : i,
                            songs
                        });
                    }

                    playlists = hydratedPlaylists;
                }

                if (!playlists || playlists.length === 0) {
                    renderDailyMixErrorState(container, "No Daily Mixes were returned right now. Tap Retry to refresh.");
                    return;
                }

                // 5. Update user's single row in Supabase for today (never persist degraded fallback mixes)
                if (supabase && playlists.length > 0 && !isDegraded) {
                    try {
                        await supabase.from('dtunes_daily_mixes').upsert({
                            user_id: userId,
                            date_key: todayKey,
                            language: activeLanguage || null,
                            playlists: playlists.map(({ key, mixKey, ...rest }) => rest),
                            updated_at: new Date().toISOString()
                        }, { onConflict: 'user_id' });
                        markLocalMixWrite();
                    } catch (e) {
                        console.warn('[Daily Mixes] Failed to store daily mixes in Supabase:', e);
                    }
                }
            }

            if (!playlists || playlists.length === 0) {
                renderDailyMixErrorState(container, "No Daily Mixes were returned right now. Tap Retry to refresh.");
                return;
            }

            // 6. Save today's mixes locally before painting so an offline reload can
            // show them without Supabase or the AI endpoint. Degraded mixes use a short 15-minute TTL.
            const cachePayload = writeDailyMixCache(userId, playlists, {
                language: activeLanguage,
                degraded: isDegraded,
                source: mixSource
            });
            _cachedDailyPlaylistsDegraded = isDegraded;
            _cachedDailyPlaylistsExpiresAt = cachePayload?.expiresAt ? (Date.parse(cachePayload.expiresAt) || 0) : 0;
            await renderDailyPlaylists(container, playlists, {
                userId,
                todayKey,
                language: activeLanguage,
                expiresAt: cachePayload?.expiresAt || null,
                degraded: isDegraded,
                source: mixSource
            });

            // Cache diagnostics are developer-only; regular listeners never see them.
            const isDev = typeof window.isAuthorizedDev === 'function' && window.isAuthorizedDev();
            if (cachePayload && isDev && window.ui?.showToast) {
                ui.showToast(`Made For You saved offline until ${formatCacheExpiry(cachePayload.expiresAt)}`);
            }
        } catch (err) {
            console.warn("[Daily Mixes] Render error:", err);
            renderDailyMixErrorState(container, "Couldn't load your Daily Mixes. Check your connection and try again.");
        } finally {
            _isRenderingAIHome = false;
        }
    }

    function renderDailyMixErrorState(container, message) {
        if (!container) return;
        const text = message || "Couldn't load your Daily Mixes right now. Tap Retry to try again.";
        container.innerHTML = `
            <div class="pt-2 animate-fade-in">
                <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-6 pb-2">
                    <div class="min-w-0">
                        <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                        <p class="text-xs md:text-sm text-neutral-400 mt-1">Playlists tailored to your taste and favorites, updated daily.</p>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                        <button type="button" onclick="window.aiHome.renderAIHome(true)" title="Refresh Daily Mixes" aria-label="Refresh Daily Mixes" class="p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition hover:rotate-180 duration-500 shadow-md cursor-pointer">
                            <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                        </button>
                    </div>
                </div>
                <div class="px-4 md:px-8 mb-10">
                    <div data-daily-mix-error="true" class="glass-panel rounded-2xl bg-[#121214] px-5 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div class="min-w-0">
                            <p class="text-sm font-semibold text-white">Daily Mixes unavailable</p>
                            <p class="text-xs text-zinc-400 mt-1 leading-relaxed">${utils.escapeHtml(text)}</p>
                        </div>
                        <button type="button" data-daily-mix-retry="true" onclick="window.aiHome.renderAIHome(true)" class="px-5 py-2.5 rounded-full bg-white text-black text-xs font-bold hover:bg-zinc-200 active:scale-95 transition shadow-md flex items-center justify-center gap-2 shrink-0 cursor-pointer">
                            <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                            <span>Retry</span>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    function getMixTrackSignature(songs) {
        if (!Array.isArray(songs) || songs.length === 0) return '';
        return songs.map(s => String(s?.id || s?.saavn_id || s?.url || s?.name || s?.title || '').trim()).join('|');
    }

    function findSavedPlaylistNameForMix(item) {
        const playlistsMap = state && state.playlists && typeof state.playlists === 'object' ? state.playlists : {};
        if (!item) return null;
        if (item._savedPlaylistName && Array.isArray(playlistsMap[item._savedPlaylistName])) {
            return item._savedPlaylistName;
        }
        const sig = getMixTrackSignature(item.songs);
        if (!sig) return null;
        const baseName = String(item.title || item.categoryTitle || 'Saved Mix').trim() || 'Saved Mix';
        if (Array.isArray(playlistsMap[baseName]) && getMixTrackSignature(playlistsMap[baseName]) === sig) {
            return baseName;
        }
        for (const [plName, plSongs] of Object.entries(playlistsMap)) {
            if (!Array.isArray(plSongs) || plSongs.length !== (item.songs || []).length) continue;
            if (plName === baseName || plName.startsWith(`${baseName} (`)) {
                if (getMixTrackSignature(plSongs) === sig) return plName;
            }
        }
        return null;
    }

    function resolveUniquePlaylistName(baseTitle) {
        const playlistsMap = state && state.playlists && typeof state.playlists === 'object' ? state.playlists : {};
        const cleanBase = String(baseTitle || 'Saved Mix').trim() || 'Saved Mix';
        if (!playlistsMap[cleanBase]) return cleanBase;
        const dateSuffix = localDateKey();
        const datedName = `${cleanBase} (${dateSuffix})`;
        if (!playlistsMap[datedName]) return datedName;
        let counter = 2;
        while (playlistsMap[`${datedName} ${counter}`]) {
            counter++;
        }
        return `${datedName} ${counter}`;
    }

    function updateSavedMixButtons(playlistId, isSaved) {
        if (typeof document === 'undefined') return;
        const buttons = document.querySelectorAll
            ? document.querySelectorAll(`[data-daily-mix-save="${playlistId}"]`)
            : (document.querySelector ? [document.querySelector(`[data-daily-mix-save="${playlistId}"]`)].filter(Boolean) : []);
        if (buttons && buttons.forEach) {
            buttons.forEach((cardBtn) => {
                if (!cardBtn) return;
                const variant = typeof cardBtn.getAttribute === 'function' ? cardBtn.getAttribute('data-save-variant') : '';
                if (typeof cardBtn.setAttribute === 'function') {
                    cardBtn.setAttribute('data-saved', isSaved ? 'true' : 'false');
                    cardBtn.setAttribute('aria-label', isSaved ? 'Saved to Library' : 'Save to Library');
                }
                cardBtn.title = isSaved ? 'Saved to your Library' : 'Save mix to your Library';
                if (variant === 'spotlight') {
                    cardBtn.className = 'home-glass-pill inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm font-medium active:scale-95 transition cursor-pointer ' + (isSaved ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35' : 'text-white');
                    cardBtn.innerHTML = isSaved
                        ? '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg><span>Saved</span>'
                        : '<svg class="w-4 h-4 text-zinc-300" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg><span>Save</span>';
                } else if (variant === 'compact-icon') {
                    cardBtn.className = 'w-7 h-7 rounded-full flex items-center justify-center shadow-md cursor-pointer transition ' + (isSaved ? 'bg-emerald-500/85 text-black' : 'bg-black/70 hover:bg-black/90 text-white');
                    cardBtn.innerHTML = isSaved
                        ? '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'
                        : '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg>';
                } else {
                    cardBtn.className = isSaved
                        ? 'w-full py-1.5 px-2.5 rounded-full text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1.5 cursor-pointer bg-emerald-500/20 text-emerald-300 border border-emerald-400/35'
                        : 'w-full py-1.5 px-2.5 rounded-full text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1.5 cursor-pointer bg-white/5 hover:bg-white/15 text-zinc-200 border border-white/15';
                    cardBtn.innerHTML = isSaved
                        ? '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg><span>Saved</span>'
                        : '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg><span>Save</span>';
                }
            });
        }
        const previewSaveBtn = document.getElementById('playlist-save-library');
        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (previewSaveBtn && previewSaveBtn.getAttribute('data-playlist-id') === playlistId) {
            if (activeUi && typeof activeUi.setPlaylistSaveButtonState === 'function') {
                activeUi.setPlaylistSaveButtonState(isSaved);
            } else {
                previewSaveBtn.setAttribute('data-saved', isSaved ? 'true' : 'false');
            }
        }
    }

    function openDailyMixPreview(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        const collageArts = [];
        for (let c = 0; c < 4; c++) {
            const rawArt = item.songs[c % item.songs.length].img;
            collageArts.push((typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function') ? utils.getThumbArtUrl(rawArt) : rawArt);
        }

        const isSaved = Boolean(findSavedPlaylistNameForMix(item));
        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (activeUi && typeof activeUi.openPlaylist === 'function') {
            activeUi.openPlaylist({
                isDailyMix: true,
                isTransient: true,
                playlistId,
                title: item.title || item.categoryTitle || 'Daily Mix',
                categoryTitle: item.categoryTitle || item.title || 'Daily Mix',
                coverLabel: item.title || item.categoryTitle || 'Daily Mix',
                description: item.description || '',
                songs: [...item.songs],
                collageArts,
                sourceView: 'home',
                isSaved,
                onPlayAll: () => playEntirePlaylist(playlistId),
                onShuffle: () => shufflePlayPlaylist(playlistId),
                onAddQueue: () => addPlaylistToQueue(playlistId),
                onSave: () => savePlaylistToLibrary(playlistId)
            }, { backView: 'home' });
        }
    }

    function playEntirePlaylist(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        state.queue = [...item.songs];
        state.userQueue = [];
        state.idx = 0;
        state.shuffledOrder = [];
        state.shufflePointer = 0;

        player.playDirect(item.songs[0]);

        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (activeUi && activeUi.renderQueue) activeUi.renderQueue();
        if (activeUi?.showToast) activeUi.showToast(`Playing ${item.title}`);
    }

    function shufflePlayPlaylist(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        const songs = [...item.songs];
        const order = songs.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = order[i];
            order[i] = order[j];
            order[j] = tmp;
        }

        state.queue = songs;
        state.userQueue = [];
        state.shuffle = true;
        try { localStorage.setItem('playShuffle', true); } catch (_) {}
        state.shuffledOrder = order;
        state.shufflePointer = 0;
        state.idx = order[0];

        player.playDirect(state.queue[state.idx]);

        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (activeUi && activeUi.updateShuffleBtn) activeUi.updateShuffleBtn();
        if (activeUi && activeUi.renderQueue) activeUi.renderQueue();
        if (typeof persist !== 'undefined' && persist.save) persist.save();
        if (activeUi?.showToast) activeUi.showToast(`Shuffling ${item.title}`);
    }

    function playPlaylistNext(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        if (!Array.isArray(state.userQueue)) state.userQueue = [];
        state.userQueue.unshift(...item.songs);
        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (activeUi && activeUi.renderQueue) activeUi.renderQueue();
        if (typeof persist !== 'undefined' && persist.save) persist.save();
        if (activeUi?.showToast) activeUi.showToast(`Added ${item.songs.length} songs to play next`);
    }

    function addPlaylistToQueue(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        if (!Array.isArray(state.queue)) state.queue = [];
        state.queue.push(...item.songs);
        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (activeUi && activeUi.renderQueue) activeUi.renderQueue();
        if (activeUi?.showToast) activeUi.showToast(`Added ${item.songs.length} songs to Queue`);
    }

    function isMixSaved(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item) return false;
        return Boolean(findSavedPlaylistNameForMix(item));
    }

    function savePlaylistToLibrary(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return null;

        if (!state.playlists || typeof state.playlists !== 'object') state.playlists = {};
        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;

        const existingSavedName = findSavedPlaylistNameForMix(item);
        if (existingSavedName) {
            item._savedPlaylistName = existingSavedName;
            updateSavedMixButtons(playlistId, true);
            if (activeUi?.showToast) activeUi.showToast(`Already saved as "${existingSavedName}" in your Library`);
            return existingSavedName;
        }

        const baseName = String(item.title || item.categoryTitle || 'Saved Mix').trim() || 'Saved Mix';
        const finalName = resolveUniquePlaylistName(baseName);

        // Deep-clone track snapshots so saved playlists are immune to the 24-hour Daily Mix cache expiry
        state.playlists[finalName] = item.songs.map(song => ({ ...song }));
        item._savedPlaylistName = finalName;

        localStorage.setItem('playlists', JSON.stringify(state.playlists));

        const cloudLib = (typeof window !== 'undefined' && window.cloudLibrary)
            ? window.cloudLibrary
            : (typeof cloudLibrary !== 'undefined' ? cloudLibrary : null);
        if (cloudLib && typeof cloudLib.savePlaylist === 'function') {
            cloudLib.savePlaylist(finalName);
        }

        if (activeUi && activeUi.renderPlaylists) activeUi.renderPlaylists();
        updateSavedMixButtons(playlistId, true);
        if (activeUi?.showToast) activeUi.showToast(`Saved "${finalName}" to your Library!`, 'success');
        return finalName;
    }

    // Load Trending Hits
    async function loadTrendingHits() {
        const grid = document.getElementById('trending-grid');
        const section = document.getElementById('section-trending');
        if (!grid) return;

        const paint = (songs) => {
            const shelfId = 'home:trending';
            if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
                shelfStore.set(shelfId, songs);
            }
            grid.innerHTML = songs.map((s, index) => ui.createCard(s, { shelfId, index })).join('');
            if (section) section.classList.remove('hidden');
            if (window.updateMarquees) updateMarquees();
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        // Offline: the home view is built around downloaded songs, so the
        // network-only Trending shelf is hidden rather than shown greyed out.
        if (isOfflineMode()) {
            grid.innerHTML = '';
            if (section) section.classList.add('hidden');
            return;
        }

        const renderTrendingError = () => {
            if (typeof ui !== 'undefined' && ui.renderInlineError) {
                ui.renderInlineError(grid, {
                    title: "Couldn't load Trending right now.",
                    message: 'Check your connection and try again.',
                    onRetry: () => loadTrendingHits()
                });
            } else {
                grid.innerHTML = '<p class="text-neutral-500 pl-8 text-xs">Trending hits temporarily unavailable.</p>';
            }
            if (section) section.classList.remove('hidden');
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        const cached = readTrendingCache();
        if (cached?.songs?.length) {
            const cachedSongs = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
                ? utils.deduplicateSongs(cached.songs, { deprioritizeCompilations: true })
                : cached.songs;
            paint(cachedSongs);
            return;
        }
        grid.innerHTML = Array(12).fill('<div class="scroll-card h-[220px] rounded-xl glass-panel animate-pulse w-40 flex-shrink-0"></div>').join('');

        try {
            let songs = [];
            if (window.jiosaavnAPI && jiosaavnAPI.getTrending) {
                songs = await jiosaavnAPI.getTrending(20);
            }
            if (!songs || songs.length === 0) {
                if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                    songs = await jiosaavnAPI.searchSongs('Top Bollywood Hits 2026', 16);
                }
            }
            if (songs && songs.length > 0) {
                if (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs, { deprioritizeCompilations: true });
                }
                writeTrendingCache(songs);
                paint(songs);
            } else if (!cached?.songs?.length) {
                renderTrendingError();
            }
        } catch (e) {
            console.warn("[Trending] Error loading trending hits:", e);
            if (isOfflineMode()) return;
            let recovered = false;
            if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                try {
                    const fallback = await jiosaavnAPI.searchSongs('Top Hits', 16);
                    if (fallback && fallback.length) {
                        writeTrendingCache(fallback);
                        paint(fallback);
                        recovered = true;
                    }
                } catch (err) {}
            }
            if (!recovered && !cached?.songs?.length) {
                renderTrendingError();
            }
        }
    }

    // Load Recently Played
    function loadRecentlyPlayed() {
        const section = document.getElementById('section-recent');
        const grid = document.getElementById('recent-grid');
        if (!section || !grid) return;

        // Offline home renders its own Recently Played shelf inside the hub.
        if (isOfflineMode()) {
            grid.innerHTML = '';
            section.classList.add('hidden');
            return;
        }

        if (!state.playHistory || state.playHistory.length === 0) {
            section.classList.add('hidden');
            return;
        }

        section.classList.remove('hidden');
        const deduped = utils.deduplicateSongs(state.playHistory);
        const shelfSongs = deduped.slice(0, 16);
        const shelfId = 'home:recent';
        if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
            shelfStore.set(shelfId, shelfSongs);
        }
        grid.innerHTML = shelfSongs.map((s, index) => ui.createCard(s, { shelfId, index })).join('');
        if (window.updateMarquees) updateMarquees();
        if (window.setupShelfNavButtons) setupShelfNavButtons();
    }

    window.aiHome = {
        renderAIHome,
        writeTrendingCache,
        readTrendingCache,
        renderOfflineHome,
        openDailyMixPreview,
        playEntirePlaylist,
        shufflePlayPlaylist,
        playPlaylistNext,
        addPlaylistToQueue,
        savePlaylistToLibrary,
        isMixSaved,
        loadTrendingHits,
        loadRecentlyPlayed,
        searchTrackData,
        rateMix,
        openMixFeedback,
        submitMixFeedback,
        getMixRating,
        refreshDailyMixesFromCloud,
        invalidateDailyMixCache,
        removeTrackFromRenderedMixes,
        syncHomeSectionOrder,
        toggleShelfExpand,
        buildTopArtistsForHome
    };

    // Override homeView cleanly
    if (typeof homeView !== 'undefined') {
        homeView.init = async () => {
            if (typeof stripTouchHoverClasses === 'function') stripTouchHoverClasses();
            if (ui.updateProfileUI) ui.updateProfileUI();

            const preferredLanguageSelect = document.getElementById('preferred-language-select');
            if (preferredLanguageSelect) preferredLanguageSelect.value = localStorage.getItem('preferredLanguage') || '';
            const audioQualitySelect = document.getElementById('setting-audio-quality');
            if (audioQualitySelect) audioQualitySelect.value = state.quality || 'high';
            if (ui.syncReduceMotionToggle) ui.syncReduceMotionToggle();
            if (ui.syncAutoplayToggle) ui.syncAutoplayToggle();

            if (ui.renderEqualizerSettings) ui.renderEqualizerSettings();
            if (ui.renderHiddenTracks) ui.renderHiddenTracks();
            if (ui.renderPlaylists) ui.renderPlaylists();
            if (ui.renderLibraryLists) ui.renderLibraryLists();

            // 1. Render Daily Mixes
            renderAIHome();

            // 2. Render Trending Songs
            loadTrendingHits();

            // 3. Render Recently Played
            loadRecentlyPlayed();

            if (window.updateMarquees) updateMarquees();
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        // Continuous Autoplay (unified handler: Daily Mixes cache + /api/music/autoplay -> state.autoplayQueue)
        homeView.autoplayNextIntelligentTracks = async (options = {}) => {
            if (state.autoplayEnabled === false) return false;

            const currentTrack = state.currentTrack || (state.playHistory && state.playHistory[0]);
            if (!currentTrack) return false;

            const trackTitle = currentTrack.name || currentTrack.title || '';
            const trackArtist = currentTrack.artist || currentTrack.primary_artists || '';
            if (!trackTitle) return false;

            const activePlayer = (typeof player !== 'undefined' && player) || (typeof window !== 'undefined' && window.player) || null;
            const expectedRequestId = (options && typeof options.requestId === 'number')
                ? options.requestId
                : ((activePlayer && typeof activePlayer.getPlayRequestId === 'function')
                    ? activePlayer.getPlayRequestId()
                    : null);
            const isStale = () => state.autoplayEnabled === false || (
                expectedRequestId !== null
                && activePlayer
                && typeof activePlayer.getPlayRequestId === 'function'
                && activePlayer.getPlayRequestId() !== expectedRequestId
            );
            const silent = Boolean(options && (options.silent || options.prefetch));
            const targetQueueMode = options && options.target === 'queue';

            if (!silent && window.ui?.showToast) ui.showToast("Autoplay: Finding next tracks...");

            try {
                const disliked = state.dislikedSongs || [];
                const preferredLanguage = (typeof document !== 'undefined' ? document.getElementById('preferred-language-select')?.value : '')
                    || (typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '')
                    || '';
                const offlineNow = (typeof isOfflineMode === 'function' && isOfflineMode())
                    || (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline())
                    || (typeof navigator !== 'undefined' && navigator.onLine === false);

                const cleanSongId = (val) => String(val || '').replace(/^jiosaavn:\/\//, '').trim();
                const normTitle = (val) => String(val || '').trim().toLowerCase();

                // 1. Read valid cached Daily Mixes from dtunes_daily_mixes_cache_v1 first
                const dailyMixCandidates = [];
                try {
                    const cachedDaily = typeof readDailyMixCache === 'function' ? readDailyMixCache() : null;
                    if (cachedDaily && Array.isArray(cachedDaily.playlists) && cachedDaily.playlists.length > 0) {
                        const normPrefLang = String(preferredLanguage || '').trim().toLowerCase();
                        const sortedMixes = [...cachedDaily.playlists].sort((a, b) => {
                            const aLang = String(a?.language || cachedDaily.language || '').trim().toLowerCase();
                            const bLang = String(b?.language || cachedDaily.language || '').trim().toLowerCase();
                            const aMatch = normPrefLang && aLang === normPrefLang ? 1 : 0;
                            const bMatch = normPrefLang && bLang === normPrefLang ? 1 : 0;
                            return bMatch - aMatch;
                        });
                        const mixTrackLists = sortedMixes
                            .map((mix) => Array.isArray(mix?.songs) ? mix.songs : (Array.isArray(mix?.tracks) ? mix.tracks : []))
                            .filter((list) => list.length > 0);
                        const maxLen = mixTrackLists.reduce((max, list) => Math.max(max, list.length), 0);
                        for (let i = 0; i < maxLen && dailyMixCandidates.length < 16; i++) {
                            for (const list of mixTrackLists) {
                                const track = list[i];
                                if (!track || typeof track !== 'object') continue;
                                const tid = cleanSongId(track.id || track.saavn_id);
                                if (offlineNow) {
                                    const isDownloaded = Boolean(
                                        tid &&
                                        typeof offlineStore !== 'undefined' &&
                                        offlineStore &&
                                        typeof offlineStore.isDownloaded === 'function' &&
                                        offlineStore.isDownloaded(tid)
                                    );
                                    if (!isDownloaded) continue;
                                }
                                dailyMixCandidates.push(track);
                                if (dailyMixCandidates.length >= 16) break;
                            }
                        }
                    }
                } catch (_) {}

                // Build string-only currentQueueIds so lib/apiSecurity.js sanitizeStringList keeps every ID
                const rawQueueEntries = [
                    ...(state.queue || []),
                    ...(state.userQueue || []),
                    ...(state.autoplayQueue || [])
                ];
                const currentQueueIdSet = new Set();
                for (const entry of rawQueueEntries) {
                    const rawId = typeof entry === 'string'
                        ? entry
                        : (entry && typeof entry === 'object' ? (entry.saavn_id || entry.id) : '');
                    const cleaned = cleanSongId(rawId);
                    if (cleaned) currentQueueIdSet.add(cleaned);
                }
                const currentQueueIds = Array.from(currentQueueIdSet);

                const excludedSongIds = disliked
                    .map(d => cleanSongId(typeof d === 'object' ? (d.id || d.saavn_id) : d))
                    .filter(Boolean);
                const negativeTitles = disliked
                    .map(d => String(typeof d === 'object' ? (d.name || d.title || '') : (d || '')).trim())
                    .filter(Boolean);

                const sessionHistory = (state.playHistory || []).slice(0, 10).map(h => ({
                    id: h.id || h.saavn_id,
                    saavn_id: h.saavn_id || h.id,
                    title: h.name || h.title || '',
                    artist: h.artist || h.primary_artists || ''
                })).filter(h => h.id || h.title);

                // 2. Blend with /api/music/autoplay when online; skip network calls when offline
                let serverTracks = [];
                let serverTimedOut = false;
                let serverRespondedWithTracks = false;
                if (!offlineNow && window.ai && window.ai.fetchServerAutoplay) {
                    const serverSongs = await window.ai.fetchServerAutoplay({
                        seedSongId: cleanSongId(currentTrack.saavn_id || currentTrack.id) || undefined,
                        seedTitle: trackTitle,
                        seedArtist: trackArtist,
                        language: preferredLanguage || undefined,
                        limit: 8,
                        currentQueueIds,
                        excludedSongIds,
                        negativeTitles,
                        sessionHistory
                    });
                    if (isStale()) return false;
                    if (Array.isArray(serverSongs) && serverSongs.length > 0) {
                        serverTracks = serverSongs;
                        serverRespondedWithTracks = true;
                    }
                    if (serverTracks.length === 0 && typeof window.ai.didServerRequestTimeout === 'function') {
                        serverTimedOut = Boolean(window.ai.didServerRequestTimeout('/api/music/autoplay'));
                    }
                }

                // Interleave cached Daily Mix tracks and server tracks for balanced personalized continuation
                let songList = [];
                const maxBlend = Math.max(dailyMixCandidates.length, serverTracks.length);
                for (let i = 0; i < maxBlend; i++) {
                    if (i < dailyMixCandidates.length) songList.push(dailyMixCandidates[i]);
                    if (i < serverTracks.length) songList.push(serverTracks[i]);
                }

                if (!offlineNow && !serverRespondedWithTracks && songList.length === 0 && window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                    songList = await jiosaavnAPI.searchSongs(`${trackArtist} hits`, 8);
                    if (isStale()) return false;
                }

                if (!offlineNow && !serverTimedOut && !serverRespondedWithTracks && songList.length === 0 && window.ai && window.ai.generateQueueAutoplay) {
                    songList = await window.ai.generateQueueAutoplay(trackTitle, trackArtist, 8, disliked);
                    if (isStale()) return false;
                }

                if (songList.length === 0) return false;

                const hydratedSongs = (typeof hydrateApiSongs === 'function')
                    ? await hydrateApiSongs(songList)
                    : songList;
                if (isStale()) return false;

                const excludedIds = new Set();
                const excludedTitles = new Set();
                const addExcludedEntry = (entry) => {
                    if (!entry) return;
                    if (typeof entry === 'string') {
                        const id = cleanSongId(entry);
                        if (id) excludedIds.add(id);
                        const title = normTitle(entry);
                        if (title) excludedTitles.add(title);
                        return;
                    }
                    if (typeof entry === 'object') {
                        const id = cleanSongId(entry.id || entry.saavn_id);
                        if (id) excludedIds.add(id);
                        const title = normTitle(entry.name || entry.title);
                        if (title) excludedTitles.add(title);
                    }
                };
                const excludedTracks = [
                    ...(currentTrack ? [currentTrack] : []),
                    ...(disliked || []),
                    ...(state.playHistory || []),
                    ...(state.queue || []),
                    ...(state.userQueue || []),
                    ...(state.autoplayQueue || [])
                ].filter(item => item && typeof item === 'object');
                addExcludedEntry(currentTrack);
                for (const item of disliked) addExcludedEntry(item);
                for (const item of (state.playHistory || [])) addExcludedEntry(item);
                for (const item of (state.queue || [])) addExcludedEntry(item);
                for (const item of (state.userQueue || [])) addExcludedEntry(item);
                for (const item of (state.autoplayQueue || [])) addExcludedEntry(item);

                let hydrated = [];
                const seenIds = new Set();
                const seenTitles = new Set();
                for (const track of (hydratedSongs || [])) {
                    const rawAppTrack = window.recommendationClient ? window.recommendationClient.toAppSong(track) : track;
                    const appTrack = (rawAppTrack && typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                        ? utils.applyCanonicalArtwork(rawAppTrack)
                        : rawAppTrack;
                    const trackId = cleanSongId(appTrack?.id || appTrack?.saavn_id);
                    const normalizedTitle = normTitle(appTrack?.name || appTrack?.title);
                    if (trackId && (excludedIds.has(trackId) || seenIds.has(trackId))) continue;
                    if (normalizedTitle && (excludedTitles.has(normalizedTitle) || seenTitles.has(normalizedTitle))) continue;
                    if (appTrack && typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        if (excludedTracks.some(existing => utils.areDuplicateTracks(appTrack, existing))) continue;
                        if (hydrated.some(existing => utils.areDuplicateTracks(appTrack, existing))) continue;
                    }
                    if (trackId) seenIds.add(trackId);
                    if (normalizedTitle) seenTitles.add(normalizedTitle);
                    hydrated.push(appTrack);
                }

                if (hydrated.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    hydrated = utils.deduplicateSongs(hydrated, { deprioritizeCompilations: true });
                }

                if (hydrated.length > 0) {
                    let addedCount = 0;
                    if (targetQueueMode) {
                        if (activePlayer && typeof activePlayer.appendAutoplayTracks === 'function') {
                            addedCount = activePlayer.appendAutoplayTracks(hydrated, { expectedRequestId });
                        } else if (!isStale()) {
                            if (!Array.isArray(state.queue)) state.queue = [];
                            state.queue.push(...hydrated);
                            if (window.ui && ui.renderQueue) ui.renderQueue();
                            addedCount = hydrated.length;
                        }
                    } else if (activePlayer && typeof activePlayer.setAutoplayQueue === 'function') {
                        addedCount = activePlayer.setAutoplayQueue(hydrated, {
                            expectedRequestId,
                            append: Boolean(options && options.append)
                        });
                    } else if (!isStale()) {
                        if (!Array.isArray(state.autoplayQueue)) state.autoplayQueue = [];
                        if (options && options.append) {
                            state.autoplayQueue.push(...hydrated);
                        } else {
                            state.autoplayQueue = [...hydrated];
                        }
                        if (window.ui && ui.renderQueue) ui.renderQueue();
                        addedCount = hydrated.length;
                    }
                    if (addedCount > 0) {
                        if (!silent && window.ui?.showToast) ui.showToast(`Autoplay: Queued ${addedCount} upcoming tracks`);
                        return true;
                    }
                }
            } catch (e) {
                console.warn("[Autoplay] Error:", e);
            }

            return false;
        };
    }

    // React to connectivity transitions without a page reload: offline shows the
    // local-only home, coming back online refreshes trending and daily mixes.
    let _lastConnectivityOffline = isOfflineMode();
    const handleConnectivityChange = () => {
        const offline = isOfflineMode();
        if (offline === _lastConnectivityOffline) return;
        _lastConnectivityOffline = offline;
        if (!document.getElementById('ai-hub-container')) return;
        const refreshHome = async () => {
            if (!offline && window.cloudLibrary?.init) {
                try { await window.cloudLibrary.init(); } catch (_) {}
            }
            await renderAIHome();
            loadTrendingHits();
            loadRecentlyPlayed();
        };
        refreshHome().catch((e) => console.warn('[Offline] Home transition failed:', e));
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('offline', handleConnectivityChange);
        window.addEventListener('online', handleConnectivityChange);
    }

    // Re-render only when auth identity actually changes (ignore tab focus/token refresh)
    if (window.dverse && window.dverse.onAuthStateChange) {
        window.dverse.onAuthStateChange((event, session) => {
            const currentUid = session?.user?.id || null;
            if (event === 'SIGNED_OUT' || !currentUid) {
                _lastRenderedUserId = null;
                _lastRenderedDateKey = null;
                _lastRenderedLanguage = null;
                _cachedDailyPlaylists = null;
                clearDailyMixCache();
                const container = document.getElementById('ai-hub-container');
                if (container) renderSignedOutState(container);
                return;
            }
            // Ignore focus-triggered token refresh or identical user events!
            if (event === 'TOKEN_REFRESHED' || currentUid === _lastRenderedUserId) {
                return;
            }
            // User identity actually changed
            renderAIHome(false);
        });
    }
})();

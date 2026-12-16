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
    const HOME_FILTER_STORAGE_KEY = 'dtunes_home_filter';
    const HOME_FILTER_KEYS = ['all', 'hindi', 'english', 'punjabi', 'tamil', 'telugu', 'chill', 'workout', 'party'];
    const HOME_FILTER_SUBTITLES = {
        all: "Today's most played global and regional hits.",
        hindi: 'Top Hindi hits trending right now.',
        english: 'Global English pop and chart toppers.',
        punjabi: 'Trending Punjabi bangers and chart hits.',
        tamil: 'Most played Tamil hits right now.',
        telugu: 'Trending Telugu chartbusters today.',
        chill: 'Laid-back lo-fi, acoustic, and chill tracks.',
        workout: 'High-energy beats to power your workout.',
        party: 'Dance-floor anthems and party starters.'
    };
    const HOME_FILTER_FALLBACK_QUERIES = {
        all: 'Top Bollywood Hits 2026',
        hindi: 'Trending Today Hindi',
        english: 'Top English Hits 2026',
        punjabi: 'Top Punjabi Hits 2026',
        tamil: 'Top Tamil Hits 2026',
        telugu: 'Top Telugu Hits 2026',
        chill: 'Chill Lofi Acoustic Hits',
        workout: 'Workout Gym Energy Hits',
        party: 'Party Dance Bollywood Hits'
    };
    let _trendingRequestSeq = 0;
    let _lastTrendingSongs = [];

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

    function normalizeHomeFilter(filterKey) {
        const normalized = String(filterKey || 'all').trim().toLowerCase();
        return HOME_FILTER_KEYS.includes(normalized) ? normalized : 'all';
    }

    function getActiveHomeFilter() {
        try {
            return normalizeHomeFilter(localStorage.getItem(HOME_FILTER_STORAGE_KEY));
        } catch (_) {
            return 'all';
        }
    }

    function getTrendingCacheKey(filterKey = 'all') {
        const normalized = normalizeHomeFilter(filterKey);
        return normalized === 'all' ? TRENDING_CACHE_KEY : `${TRENDING_CACHE_KEY}_${normalized}`;
    }

    function readTrendingCache(filterKey = 'all') {
        try {
            const raw = localStorage.getItem(getTrendingCacheKey(filterKey));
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

    function writeTrendingCache(songs, filterKey = 'all') {
        try {
            if (!Array.isArray(songs) || songs.length === 0) return;
            localStorage.setItem(getTrendingCacheKey(filterKey), JSON.stringify({
                songs,
                filter: normalizeHomeFilter(filterKey),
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
                const language = getPreferredLanguage();
                const exclusions = buildMixExclusionSignals();
                const requestOptions = {
                    userId,
                    type: 'your-mix',
                    limit: 20,
                    currentQueueIds: state.queue || [],
                    ...exclusions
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

    async function refreshDailyMixesFromCloud() {
        if (Date.now() - _lastLocalMixWriteAt < 10000) return;
        invalidateDailyMixCache();
        await renderAIHome(false);
    }

    const aiPlaylistsStore = new Map();

    // Render skeleton layout with shimmering placeholders
    function renderSkeletons(container) {
        let skeletonShelves = '';
        for (let i = 0; i < 3; i++) {
            skeletonShelves += `
                <div class="mb-10 animate-fade-in">
                    <div class="flex items-center justify-between px-4 md:px-8 mb-4">
                        <div>
                            <div class="h-6 w-48 bg-white/10 rounded-md animate-pulse mb-2"></div>
                            <div class="h-3 w-64 bg-white/5 rounded animate-pulse"></div>
                        </div>
                        <div class="flex items-center gap-2">
                            <div class="h-7 w-16 bg-white/10 rounded-full animate-pulse"></div>
                            <div class="h-7 w-24 bg-white/5 rounded-full animate-pulse"></div>
                        </div>
                    </div>
                    <div class="relative group/track">
                        <div class="row-blur-left"></div>
                        <div class="horizontal-scroll px-4 md:px-8 gap-4">
                            <!-- 1 Cover skeleton + 4 song skeletons -->
                            <div class="scroll-card glass-panel p-3 rounded-xl flex flex-col w-40 flex-shrink-0 animate-pulse">
                                <div class="aspect-square rounded-lg bg-white/10 mb-3"></div>
                                <div class="h-3.5 w-3/4 bg-white/10 rounded mb-2"></div>
                                <div class="h-2.5 w-1/2 bg-white/5 rounded"></div>
                            </div>
                            ${Array(4).fill(`
                                <div class="scroll-card glass-panel p-3 rounded-xl flex flex-col w-40 flex-shrink-0 animate-pulse">
                                    <div class="aspect-square rounded-lg bg-white/10 mb-3"></div>
                                    <div class="h-3.5 w-3/4 bg-white/10 rounded mb-2"></div>
                                    <div class="h-2.5 w-1/2 bg-white/5 rounded"></div>
                                </div>
                            `).join('')}
                        </div>
                        <div class="row-blur-right"></div>
                    </div>
                </div>
            `;
        }

        container.innerHTML = `
            <div class="pt-2 animate-fade-in">
                <div class="flex items-center justify-between px-4 md:px-8 mb-6 pb-2 border-b border-white/10">
                    <div>
                        <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                        <p class="text-xs md:text-sm text-neutral-400 mt-1">Playlists personalized to your taste and favorites, updated daily.</p>
                    </div>
                </div>
                ${skeletonShelves}
            </div>
        `;
    }

    const QUICK_ACCESS_DEFAULT_PICKS = [
        { title: 'After Hours', query: 'After Hours The Weeknd', img: 'https://c.saavncdn.com/077/After-Hours-English-2020-20260804045014-150x150.jpg' },
        { title: 'Kesariya', query: 'Kesariya Arijit Singh', img: 'https://c.saavncdn.com/871/Brahmastra-Original-Motion-Picture-Soundtrack-Hindi-2022-20221006155213-150x150.jpg' },
        { title: 'Midnights', query: 'Anti-Hero Taylor Swift', img: 'https://c.saavncdn.com/739/Midnights-3am-Edition-English-2022-20221021123048-150x150.jpg' }
    ];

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
                <div class="mx-4 md:mx-8 animate-fade-in">
                    <div data-daily-mixes-signin-strip="true" class="px-3.5 sm:px-4 py-2 rounded-xl bg-[#121212]/90 border border-white/10 mezzotint-surface flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <span class="px-2.5 py-0.5 rounded-full bg-white/10 border border-white/10 text-zinc-200 text-[11px] font-bold tracking-wide shrink-0">Daily Mixes</span>
                            <span class="hidden sm:inline text-xs sm:text-sm text-neutral-300 font-medium truncate">Sign in to unlock personalized daily mixes tuned to your taste.</span>
                        </div>
                        <button type="button" onclick="if(window.dverse && dverse.signInWithGoogle) dverse.signInWithGoogle();" class="px-3.5 py-1.5 rounded-full bg-white text-black font-semibold text-xs hover:bg-neutral-200 active:scale-95 transition shrink-0 cursor-pointer">
                            Sign In for Daily Mixes
                        </button>
                    </div>
                </div>
            `,
            description: "Sign in to unlock your full personal daily mixes."
        });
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
        let sectionsHtml = '';

        for (let pIdx = 0; pIdx < playlists.length; pIdx++) {
            const playlist = playlists[pIdx];
            const playlistId = 'pl_daily_' + pIdx;
            const style = COVER_STYLES[(playlist.styleIndex || pIdx) % COVER_STYLES.length];
            const mixRating = readMixFeedbackState()[getMixKey(playlist)] || {};
            const mixLiked = mixRating.isLiked === true;
            const mixDisliked = mixRating.isLiked === false;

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

            // Extract 4 genuine cover art images for the 2x2 collage (no fallback art)
            const collageArts = [];
            for (let c = 0; c < 4; c++) {
                const rawArt = validSongs[c % validSongs.length].img;
                const sizedArt = (typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function') ? utils.getThumbArtUrl(rawArt) : rawArt;
                const sanitizedArt = (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function')
                    ? utils.sanitizeImageUrl(sizedArt)
                    : (typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(sizedArt) : FALLBACK_ART);
                collageArts.push(utils.escapeHtml(sanitizedArt));
            }

            // Render native D-Tunes song cards with progressive unblur & fade-in animation
            const mixShelfId = `ai-mix:${playlistId}`;
            if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
                shelfStore.set(mixShelfId, validSongs);
            }
            const songCardsHtml = validSongs.map((song, index) => {
                let cardHtml = ui.createCard(song, { shelfId: mixShelfId, index });
                cardHtml = cardHtml.replace(
                    'class="w-full h-full object-cover sc-art-img"',
                    'class="w-full h-full object-cover sc-art-img reveal-blur-img" onload="this.classList.add(\'revealed\'); const p=this.closest(\'.scroll-card\'); if(p) p.querySelectorAll(\'.reveal-text\').forEach(el=>el.classList.add(\'revealed\'));"'
                );
                cardHtml = cardHtml.replace(
                    /<div class="marquee-container w-full">/g,
                    '<div class="marquee-container w-full reveal-text">'
                );
                return cardHtml;
            }).join('');

            const savedPlaylistName = findSavedPlaylistNameForMix({ ...playlist, songs: validSongs });
            const isSaved = Boolean(savedPlaylistName);

            sectionsHtml += `
                <div class="mb-10 animate-fade-in" data-ai-mix="true">
                    <!-- Playlist Row Header: Title + Mix Feedback -->
                    <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-4">
                        <div class="min-w-0">
                            <h3 class="text-xl font-bold text-white tracking-tight flex items-center gap-2 truncate">
                                <span class="truncate">${utils.escapeHtml(playlist.categoryTitle || playlist.title)}</span>
                            </h3>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            <button data-mix-feedback-btn="like" data-playlist-id="${playlistId}" aria-pressed="${mixLiked ? 'true' : 'false'}" onclick="window.aiHome.rateMix('${playlistId}')" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('like', mixLiked)}" title="Like this mix" aria-label="Like this mix">
                                <svg width="14" height="14" fill="${mixLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3"/></svg>
                            </button>
                            <button data-mix-feedback-btn="dislike" data-playlist-id="${playlistId}" aria-pressed="${mixDisliked ? 'true' : 'false'}" onclick="window.aiHome.openMixFeedback('${playlistId}')" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('dislike', mixDisliked)}" title="Dislike this mix" aria-label="Dislike this mix">
                                <svg width="14" height="14" fill="${mixDisliked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M10 15V19a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l-1.38 9a2 2 0 002 2.3zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3"/></svg>
                            </button>
                        </div>
                    </div>

                    <div class="relative group/track">
                        <div class="row-blur-left"></div>
                        <div class="horizontal-scroll px-4 md:px-8 gap-4">
                            <!-- 2x2 Collage Playlist Cover: click opens preview in #view-playlist -->
                            <div class="scroll-card glass-panel p-3 rounded-2xl transition hover-pause group/cover relative flex flex-col w-44 flex-shrink-0 cursor-pointer border border-white/10 hover:border-white/20 shadow-xl overflow-hidden" onclick="window.aiHome.openDailyMixPreview('${playlistId}')">
                                <div class="relative aspect-square rounded-xl overflow-hidden mb-2.5 bg-black/60 shadow-md">
                                    <div class="absolute inset-0 grid grid-cols-2 grid-rows-2">
                                        <img src="${collageArts[0]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                        <img src="${collageArts[1]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                        <img src="${collageArts[2]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                        <img src="${collageArts[3]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                    </div>
                                    <div class="absolute inset-0 bg-gradient-to-br ${style.bg} ${style.blend} opacity-70 group-hover/cover:opacity-60 transition-opacity"></div>
                                    <div class="absolute inset-0 bg-black/25 backdrop-blur-[1px]"></div>
                                    <div class="absolute inset-0 p-2.5 flex flex-col ${style.textPos} z-10">
                                        <h4 class="text-white font-bold text-xs sm:text-sm uppercase leading-tight drop-shadow-md mt-auto">${utils.escapeHtml(playlist.title || 'Mix')}</h4>
                                    </div>
                                </div>
                                <div class="w-full min-w-0 flex-1 flex flex-col justify-between gap-2">
                                    <p class="text-[11px] text-zinc-400 font-medium truncate">${validSongs.length} Tracks</p>
                                    ${offline ? '' : `<div class="flex flex-col gap-1.5">
                                        <div class="flex items-center gap-1.5">
                                            <button type="button" onclick="event.stopPropagation(); window.aiHome.playEntirePlaylist('${playlistId}')" class="flex-1 py-1.5 px-2.5 rounded-full bg-[var(--accent-color)] text-black text-[11px] font-bold hover:brightness-110 active:scale-[0.97] transition flex items-center justify-center gap-1 cursor-pointer" title="Play Playlist">
                                                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                                                <span>Play</span>
                                            </button>
                                            <button type="button" onclick="event.stopPropagation(); window.aiHome.addPlaylistToQueue('${playlistId}')" class="py-1.5 px-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1 cursor-pointer" title="Add all songs to queue" aria-label="Add to Queue">
                                                <svg width="11" height="11" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 4v16m8-8H4"/></svg>
                                                <span>Queue</span>
                                            </button>
                                        </div>
                                        <button type="button" data-daily-mix-save="${playlistId}" data-saved="${isSaved ? 'true' : 'false'}" onclick="event.stopPropagation(); window.aiHome.savePlaylistToLibrary('${playlistId}')" class="w-full py-1.5 px-2.5 rounded-full text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1.5 cursor-pointer ${isSaved ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35' : 'bg-white/5 hover:bg-white/15 text-zinc-200 border border-white/15'}" title="${isSaved ? 'Saved to your Library' : 'Save mix to your Library'}" aria-label="${isSaved ? 'Saved to Library' : 'Save to Library'}">
                                            ${isSaved
                                                ? '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg><span>Saved</span>'
                                                : '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg><span>Save</span>'}
                                        </button>
                                    </div>`}
                                </div>
                            </div>

                            <!-- Native Verified Song Cards -->
                            ${songCardsHtml}
                        </div>
                        <div class="row-blur-right"></div>
                    </div>
                </div>
            `;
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
                <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-6 pb-2 border-b border-white/10">
                    <div class="min-w-0">
                        <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                        <p class="text-xs md:text-sm text-neutral-400 mt-1">${utils.escapeHtml(description)}</p>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                        ${offline ? '' : `<button onclick="window.aiHome.renderAIHome(true)" title="Refresh Daily Mixes" aria-label="Refresh Daily Mixes" class="p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition hover:rotate-180 duration-500 shadow-md cursor-pointer">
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

        document.getElementById("section-home-filters")?.classList.add("hidden");
        document.getElementById("section-quick-access")?.classList.add("hidden");
        document.getElementById("section-trending")?.classList.add("hidden");
        document.getElementById("section-recent")?.classList.add("hidden");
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
                <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-6 pb-2 border-b border-white/10">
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
                    <div data-daily-mix-error="true" class="glass-panel rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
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
        const cardBtn = document.querySelector(`[data-daily-mix-save="${playlistId}"]`);
        if (cardBtn) {
            cardBtn.setAttribute('data-saved', isSaved ? 'true' : 'false');
            cardBtn.title = isSaved ? 'Saved to your Library' : 'Save mix to your Library';
            cardBtn.setAttribute('aria-label', isSaved ? 'Saved to Library' : 'Save to Library');
            if (isSaved) {
                cardBtn.className = 'w-full py-1.5 px-2.5 rounded-full text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1.5 cursor-pointer bg-emerald-500/20 text-emerald-300 border border-emerald-400/35';
                cardBtn.innerHTML = '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg><span>Saved</span>';
            } else {
                cardBtn.className = 'w-full py-1.5 px-2.5 rounded-full text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1.5 cursor-pointer bg-white/5 hover:bg-white/15 text-zinc-200 border border-white/15';
                cardBtn.innerHTML = '<svg width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg><span>Save</span>';
            }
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

    function addPlaylistToQueue(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        if (!Array.isArray(state.queue)) state.queue = [];
        state.queue.push(...item.songs);
        const activeUi = (typeof window !== 'undefined' && window.ui) ? window.ui : ui;
        if (activeUi && activeUi.renderQueue) activeUi.renderQueue();
        if (activeUi?.showToast) activeUi.showToast(`Added ${item.songs.length} songs to Queue`);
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

    function syncHomeFilterPills(activeFilter) {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        const normalized = normalizeHomeFilter(activeFilter);
        const pills = document.querySelectorAll('.home-filter-pill');
        if (!pills || !pills.forEach) return;
        pills.forEach((pill) => {
            const isSelected = pill.getAttribute('data-filter') === normalized;
            pill.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
            pill.className = isSelected
                ? 'home-filter-pill px-4 py-1.5 text-xs font-semibold rounded-full bg-white text-black transition-colors shrink-0 cursor-pointer'
                : 'home-filter-pill px-4 py-1.5 text-xs font-medium rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors shrink-0 cursor-pointer';
        });
        const subtitle = document.getElementById('trending-subtitle');
        if (subtitle) {
            subtitle.textContent = HOME_FILTER_SUBTITLES[normalized] || HOME_FILTER_SUBTITLES.all;
        }
    }

    function selectHomeFilter(filterKey) {
        const normalized = normalizeHomeFilter(filterKey);
        try {
            localStorage.setItem(HOME_FILTER_STORAGE_KEY, normalized);
        } catch (_) {}
        syncHomeFilterPills(normalized);
        return loadTrendingHits(normalized);
    }

    function playQuickAccessTrack(storeId) {
        if (!storeId) return;
        const song = (window.songStore && typeof window.songStore.get === 'function')
            ? window.songStore.get(storeId)
            : null;
        if (song && typeof player !== 'undefined' && player && typeof player.playDirect === 'function') {
            player.playDirect(song);
        }
    }

    async function playQuickAccessQuery(query) {
        if (!query) return;
        try {
            if (window.jiosaavnAPI && typeof window.jiosaavnAPI.searchSongs === 'function') {
                const results = await window.jiosaavnAPI.searchSongs(query, 1);
                if (results && results.length > 0 && typeof player !== 'undefined' && player && typeof player.playDirect === 'function') {
                    player.playDirect(results[0]);
                }
            }
        } catch (_) {}
    }

    function escapeJsAttr(str) {
        if (typeof utils !== 'undefined' && typeof utils.escapeJs === 'function') {
            return utils.escapeJs(str);
        }
        return String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
    }

    function renderQuickAccessGrid() {
        const section = document.getElementById('section-quick-access');
        const grid = document.getElementById('home-quick-access-grid');
        if (!grid) return;

        if (isOfflineMode()) {
            if (section) section.classList.add('hidden');
            return;
        }
        if (section) section.classList.remove('hidden');

        const fallbackArt = (typeof FALLBACK_ART !== 'undefined' && FALLBACK_ART) ? FALLBACK_ART : 'DTunes.svg';
        const sanitizeQuickArt = (value) => {
            if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') {
                return utils.sanitizeImageUrl(value);
            }
            if (typeof sanitizeImageUrl === 'function') {
                return sanitizeImageUrl(value);
            }
            return value || fallbackArt;
        };

        const fixedTilesHtml = `
            <button type="button" onclick="ui.openPlaylist('Liked Songs')" class="home-quick-tile group flex items-center gap-2.5 sm:gap-3.5 h-12 sm:h-14 pr-3 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full">
                <div class="w-12 h-12 sm:w-14 sm:h-14 shrink-0 bg-gradient-to-br from-indigo-600 to-purple-500 flex items-center justify-center">
                    <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-white" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                </div>
                <span class="text-xs sm:text-sm font-bold text-white truncate">Liked Songs</span>
            </button>
            <button type="button" onclick="ui.toggleVibeMixModal(true)" class="home-quick-tile group flex items-center justify-between gap-2 sm:gap-3 h-12 sm:h-14 pr-2.5 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full">
                <div class="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
                    <div class="w-12 h-12 sm:w-14 sm:h-14 shrink-0 bg-gradient-to-br from-lime-400 to-emerald-500 flex items-center justify-center">
                        <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-black" fill="currentColor" viewBox="0 0 24 24"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
                    </div>
                    <span class="text-xs sm:text-sm font-bold text-white truncate">Vibe Mix Curator</span>
                </div>
                <span class="px-1.5 py-0.5 text-[10px] font-bold tracking-wider uppercase rounded bg-[#d4ff00]/15 text-[#d4ff00] border border-[#d4ff00]/30 shrink-0">AI</span>
            </button>
            <button type="button" onclick="ui.switchView('library'); ui.switchLibraryTab('downloads');" class="home-quick-tile group flex items-center gap-2.5 sm:gap-3.5 h-12 sm:h-14 pr-3 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full">
                <div class="w-12 h-12 sm:w-14 sm:h-14 shrink-0 bg-gradient-to-br from-sky-500 to-blue-700 flex items-center justify-center">
                    <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-white" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </div>
                <span class="text-xs sm:text-sm font-bold text-white truncate">Offline Downloads</span>
            </button>
        `;

        const dynamicTiles = [];
        const usedTitles = new Set();

        // 1. User playlists (excluding Liked Songs)
        const playlistNames = (state && state.playlists && typeof state.playlists === 'object')
            ? Object.keys(state.playlists).filter((name) => name && name !== 'Liked Songs')
            : [];
        for (let i = 0; i < playlistNames.length && dynamicTiles.length < 3; i++) {
            const name = playlistNames[i];
            const tracks = Array.isArray(state.playlists[name]) ? state.playlists[name] : [];
            const firstArtRaw = tracks.find((t) => t && t.img)?.img || '';
            const firstArt = firstArtRaw ? sanitizeQuickArt(firstArtRaw) : '';
            const safeTitle = utils.escapeHtml(name);
            const escapedName = escapeJsAttr(name);
            const thumbHtml = firstArt
                ? `<img src="${utils.escapeHtml(firstArt)}" alt="${safeTitle}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackArt}'" class="w-12 h-12 sm:w-14 sm:h-14 object-cover shrink-0 bg-white/5" />`
                : `<div class="w-12 h-12 sm:w-14 sm:h-14 shrink-0 bg-gradient-to-br from-zinc-700 to-zinc-900 flex items-center justify-center text-white font-bold text-base">${utils.escapeHtml(name.charAt(0).toUpperCase())}</div>`;
            dynamicTiles.push(`
                <button type="button" onclick="ui.openPlaylist('${escapedName}')" class="home-quick-tile group flex items-center gap-2.5 sm:gap-3.5 h-12 sm:h-14 pr-3 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full" data-quick-tile="playlist">
                    ${thumbHtml}
                    <span class="text-xs sm:text-sm font-bold text-white truncate">${safeTitle}</span>
                </button>
            `);
            usedTitles.add(name.toLowerCase());
        }

        // 2. Deduplicated recent tracks
        const rawHistory = (state && Array.isArray(state.playHistory)) ? state.playHistory : [];
        const dedupedHistory = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
            ? utils.deduplicateSongs(rawHistory)
            : rawHistory;
        for (let i = 0; i < dedupedHistory.length && dynamicTiles.length < 3; i++) {
            const song = dedupedHistory[i];
            if (!song) continue;
            const title = song.name || song.title || 'Unknown Track';
            if (usedTitles.has(title.toLowerCase())) continue;
            const storeId = (window.songStore && typeof window.songStore.add === 'function')
                ? window.songStore.add(song)
                : null;
            const art = sanitizeQuickArt(song.img || song.image_url || fallbackArt);
            const safeTitle = utils.escapeHtml(title);
            const clickHandler = storeId
                ? `window.aiHome && window.aiHome.playQuickAccessTrack('${escapeJsAttr(storeId)}')`
                : `window.aiHome && window.aiHome.playQuickAccessQuery('${escapeJsAttr(title)}')`;
            dynamicTiles.push(`
                <button type="button" onclick="${clickHandler}" class="home-quick-tile group flex items-center gap-2.5 sm:gap-3.5 h-12 sm:h-14 pr-3 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full" data-quick-tile="recent">
                    <img src="${utils.escapeHtml(art)}" alt="${safeTitle}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackArt}'" class="w-12 h-12 sm:w-14 sm:h-14 object-cover shrink-0 bg-white/5" />
                    <span class="text-xs sm:text-sm font-bold text-white truncate">${safeTitle}</span>
                </button>
            `);
            usedTitles.add(title.toLowerCase());
        }

        // 3. Backfill remaining slots for first-time guests from trending or curated picks so the 3x2 grid stays complete
        const trendingPool = Array.isArray(_lastTrendingSongs) ? _lastTrendingSongs : [];
        for (let i = 0; i < trendingPool.length && dynamicTiles.length < 3; i++) {
            const song = trendingPool[i];
            if (!song) continue;
            const title = song.name || song.title || '';
            if (!title || usedTitles.has(title.toLowerCase())) continue;
            const storeId = (window.songStore && typeof window.songStore.add === 'function')
                ? window.songStore.add(song)
                : null;
            if (!storeId) continue;
            const art = sanitizeQuickArt(song.img || song.image_url || fallbackArt);
            const safeTitle = utils.escapeHtml(title);
            dynamicTiles.push(`
                <button type="button" onclick="window.aiHome && window.aiHome.playQuickAccessTrack('${escapeJsAttr(storeId)}')" class="home-quick-tile group flex items-center gap-2.5 sm:gap-3.5 h-12 sm:h-14 pr-3 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full" data-quick-tile="featured">
                    <img src="${utils.escapeHtml(art)}" alt="${safeTitle}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackArt}'" class="w-12 h-12 sm:w-14 sm:h-14 object-cover shrink-0 bg-white/5" />
                    <span class="text-xs sm:text-sm font-bold text-white truncate">${safeTitle}</span>
                </button>
            `);
            usedTitles.add(title.toLowerCase());
        }

        for (let i = 0; i < QUICK_ACCESS_DEFAULT_PICKS.length && dynamicTiles.length < 3; i++) {
            const pick = QUICK_ACCESS_DEFAULT_PICKS[i];
            if (usedTitles.has(pick.title.toLowerCase())) continue;
            const safeTitle = utils.escapeHtml(pick.title);
            dynamicTiles.push(`
                <button type="button" onclick="window.aiHome && window.aiHome.playQuickAccessQuery('${escapeJsAttr(pick.query)}')" class="home-quick-tile group flex items-center gap-2.5 sm:gap-3.5 h-12 sm:h-14 pr-3 sm:pr-4 rounded-lg bg-[#161616] hover:bg-[#202020] border border-white/5 overflow-hidden transition-colors cursor-pointer text-left w-full" data-quick-tile="featured">
                    <img src="${utils.escapeHtml(pick.img)}" alt="${safeTitle}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackArt}'" class="w-12 h-12 sm:w-14 sm:h-14 object-cover shrink-0 bg-white/5" />
                    <span class="text-xs sm:text-sm font-bold text-white truncate">${safeTitle}</span>
                </button>
            `);
            usedTitles.add(pick.title.toLowerCase());
        }

        grid.innerHTML = fixedTilesHtml + dynamicTiles.join('');
    }

    // Load Trending Hits
    async function loadTrendingHits(filterKey) {
        const grid = document.getElementById('trending-grid');
        const section = document.getElementById('section-trending');
        const filtersSection = document.getElementById('section-home-filters');
        if (!grid) return;

        const activeFilter = normalizeHomeFilter(filterKey !== undefined ? filterKey : getActiveHomeFilter());
        const reqSeq = ++_trendingRequestSeq;

        const paint = (songs) => {
            if (reqSeq !== _trendingRequestSeq) return;
            _lastTrendingSongs = songs;
            const shelfId = 'home:trending';
            if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
                shelfStore.set(shelfId, songs);
            }
            grid.innerHTML = songs.map((s, index) => ui.createCard(s, { shelfId, index })).join('');
            if (section) section.classList.remove('hidden');
            if (filtersSection) filtersSection.classList.remove('hidden');
            renderQuickAccessGrid();
            if (window.updateMarquees) updateMarquees();
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        // Offline: the home view is built around downloaded songs, so the
        // network-only Trending shelf is hidden rather than shown greyed out.
        if (isOfflineMode()) {
            grid.innerHTML = '';
            if (section) section.classList.add('hidden');
            if (filtersSection) filtersSection.classList.add('hidden');
            return;
        }

        syncHomeFilterPills(activeFilter);

        const renderTrendingError = () => {
            if (typeof ui !== 'undefined' && ui.renderInlineError) {
                ui.renderInlineError(grid, {
                    title: "Couldn't load Trending right now.",
                    message: 'Check your connection and try again.',
                    onRetry: () => loadTrendingHits(activeFilter)
                });
            } else {
                grid.innerHTML = '<p class="text-neutral-500 pl-8 text-xs">Trending hits temporarily unavailable.</p>';
            }
            if (section) section.classList.remove('hidden');
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        const cached = readTrendingCache(activeFilter);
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
                songs = await jiosaavnAPI.getTrending(20, activeFilter);
            }
            if (!songs || songs.length === 0) {
                if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                    const fallbackQuery = HOME_FILTER_FALLBACK_QUERIES[activeFilter] || HOME_FILTER_FALLBACK_QUERIES.all;
                    songs = await jiosaavnAPI.searchSongs(fallbackQuery, 16);
                }
            }
            if (reqSeq !== _trendingRequestSeq) return;
            if (songs && songs.length > 0) {
                if (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs, { deprioritizeCompilations: true });
                }
                writeTrendingCache(songs, activeFilter);
                paint(songs);
            } else if (!cached?.songs?.length) {
                renderTrendingError();
            }
        } catch (e) {
            console.warn("[Trending] Error loading trending hits:", e);
            if (isOfflineMode() || reqSeq !== _trendingRequestSeq) return;
            let recovered = false;
            if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                try {
                    const fallbackQuery = HOME_FILTER_FALLBACK_QUERIES[activeFilter] || 'Top Hits';
                    const fallback = await jiosaavnAPI.searchSongs(fallbackQuery, 16);
                    if (reqSeq !== _trendingRequestSeq) return;
                    if (fallback && fallback.length) {
                        writeTrendingCache(fallback, activeFilter);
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
        addPlaylistToQueue,
        savePlaylistToLibrary,
        loadTrendingHits,
        loadRecentlyPlayed,
        selectHomeFilter,
        getActiveHomeFilter,
        syncHomeFilterPills,
        renderQuickAccessGrid,
        playQuickAccessTrack,
        playQuickAccessQuery,
        searchTrackData,
        rateMix,
        openMixFeedback,
        submitMixFeedback,
        getMixRating,
        refreshDailyMixesFromCloud,
        invalidateDailyMixCache,
        syncHomeSectionOrder
    };

    // Override homeView cleanly
    const targetHomeView = (typeof homeView !== 'undefined') ? homeView : (typeof window !== 'undefined' ? window.homeView : null);
    if (targetHomeView) {
        targetHomeView.renderRecentlyPlayed = () => {
            loadRecentlyPlayed();
            renderQuickAccessGrid();
        };

        targetHomeView.init = async () => {
            if (typeof stripTouchHoverClasses === 'function') stripTouchHoverClasses();
            if (ui.updateProfileUI) ui.updateProfileUI();

            const preferredLanguageSelect = document.getElementById('preferred-language-select');
            if (preferredLanguageSelect) preferredLanguageSelect.value = localStorage.getItem('preferredLanguage') || '';
            const audioQualitySelect = document.getElementById('setting-audio-quality');
            if (audioQualitySelect) audioQualitySelect.value = state.quality || 'high';
            if (ui.syncReduceMotionToggle) ui.syncReduceMotionToggle();

            if (ui.renderEqualizerSettings) ui.renderEqualizerSettings();
            if (ui.renderPlaylists) ui.renderPlaylists();
            if (ui.renderLibraryLists) ui.renderLibraryLists();

            const activeFilter = getActiveHomeFilter();
            syncHomeFilterPills(activeFilter);
            renderQuickAccessGrid();

            // 1. Render Daily Mixes
            renderAIHome();

            // 2. Render Trending Songs with restored filter
            loadTrendingHits(activeFilter);

            // 3. Render Recently Played
            loadRecentlyPlayed();

            if (window.updateMarquees) updateMarquees();
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        // Continuous Autoplay
        homeView.autoplayNextIntelligentTracks = async () => {
            const currentTrack = state.currentTrack || (state.playHistory && state.playHistory[0]);
            if (!currentTrack) return false;

            const trackTitle = currentTrack.name || currentTrack.title || '';
            const trackArtist = currentTrack.artist || currentTrack.primary_artists || '';
            if (!trackTitle) return false;

            const activePlayer = (typeof player !== 'undefined' && player) || (typeof window !== 'undefined' && window.player) || null;
            const expectedRequestId = (activePlayer && typeof activePlayer.getPlayRequestId === 'function')
                ? activePlayer.getPlayRequestId()
                : null;
            const isStale = () => expectedRequestId !== null
                && activePlayer
                && typeof activePlayer.getPlayRequestId === 'function'
                && activePlayer.getPlayRequestId() !== expectedRequestId;

            if (window.ui?.showToast) ui.showToast("Autoplay: Queuing next tracks...");
            
            try {
                const disliked = state.dislikedSongs || [];
                const preferredLanguage = (typeof document !== 'undefined' ? document.getElementById('preferred-language-select')?.value : '')
                    || (typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '')
                    || '';
                const sessionHistory = (state.playHistory || []).slice(0, 10).map(h => ({
                    id: h.id || h.saavn_id,
                    saavn_id: h.saavn_id || h.id,
                    title: h.name || h.title || '',
                    artist: h.artist || h.primary_artists || ''
                })).filter(h => h.id || h.title);

                let songList = [];
                let serverTimedOut = false;
                let serverRespondedWithTracks = false;
                if (window.ai && window.ai.fetchServerAutoplay) {
                    const serverSongs = await window.ai.fetchServerAutoplay({
                        seedSongId: currentTrack.saavn_id || currentTrack.id,
                        seedTitle: trackTitle,
                        seedArtist: trackArtist,
                        language: preferredLanguage || undefined,
                        limit: 8,
                        currentQueueIds: state.queue || [],
                        excludedSongIds: disliked.map(d => typeof d === 'object' ? (d.id || d.saavn_id) : d).filter(Boolean),
                        negativeTitles: disliked.map(d => typeof d === 'object' ? (d.name || d.title) : d).filter(Boolean),
                        sessionHistory
                    });
                    if (isStale()) return false;
                    if (Array.isArray(serverSongs) && serverSongs.length > 0) {
                        songList = serverSongs;
                        serverRespondedWithTracks = true;
                    }
                    if (songList.length === 0 && typeof window.ai.didServerRequestTimeout === 'function') {
                        serverTimedOut = Boolean(window.ai.didServerRequestTimeout('/api/music/autoplay'));
                    }
                }

                if (!serverRespondedWithTracks && songList.length === 0 && window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                    songList = await jiosaavnAPI.searchSongs(`${trackArtist} hits`, 8);
                    if (isStale()) return false;
                }

                if (!serverTimedOut && !serverRespondedWithTracks && songList.length === 0 && window.ai && window.ai.generateQueueAutoplay) {
                    songList = await window.ai.generateQueueAutoplay(trackTitle, trackArtist, 8, disliked);
                    if (isStale()) return false;
                }

                const hydratedSongs = await hydrateApiSongs(songList);
                if (isStale()) return false;

                const cleanSongId = (val) => String(val || '').replace(/^jiosaavn:\/\//, '').trim();
                const normTitle = (val) => String(val || '').trim().toLowerCase();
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
                    ...(disliked || []),
                    ...(state.playHistory || []),
                    ...(state.queue || []),
                    ...(state.userQueue || [])
                ].filter(item => item && typeof item === 'object');
                for (const item of disliked) addExcludedEntry(item);
                for (const item of (state.playHistory || [])) addExcludedEntry(item);
                for (const item of (state.queue || [])) addExcludedEntry(item);
                for (const item of (state.userQueue || [])) addExcludedEntry(item);

                let hydrated = [];
                const seenIds = new Set();
                const seenTitles = new Set();
                for (const track of hydratedSongs) {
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
                    if (activePlayer && typeof activePlayer.appendAutoplayTracks === 'function') {
                        addedCount = activePlayer.appendAutoplayTracks(hydrated, { expectedRequestId });
                    } else if (!isStale()) {
                        state.queue.push(...hydrated);
                        if (window.ui && ui.renderQueue) ui.renderQueue();
                        addedCount = hydrated.length;
                    }
                    if (addedCount > 0) {
                        if (window.ui?.showToast) ui.showToast(`Autoplay: Added ${addedCount} tracks to queue`);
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

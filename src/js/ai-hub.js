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
    let _isRenderingAIHome = false;
    let _cachedDailyPlaylists = null;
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
    const TRENDING_CACHE_KEY = 'dtunes_trending_cache_v2';
    const LEGACY_TRENDING_CACHE_KEY = 'dtunes_trending_cache_v1';
    const TRENDING_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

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
            const session = (window.cloudLibrary && cloudLibrary.session) || null;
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
            if (fetchFn) {
                const musicAuthHeaders = (typeof window !== 'undefined' && window.musicAuth && typeof window.musicAuth.withAuth === 'function')
                    ? window.musicAuth.withAuth({ 'content-type': 'application/json' })
                    : { 'content-type': 'application/json' };
                await fetchFn('/api/music/feedback', {
                    method: 'POST',
                    headers: musicAuthHeaders,
                    body: JSON.stringify(payload)
                });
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

    function writeDailyMixCache(userId, playlists) {
        try {
            if (!Array.isArray(playlists) || playlists.length === 0) return null;
            const now = new Date();
            const payload = {
                userId: userId || null,
                dateKey: localDateKey(now),
                generatedAt: now.toISOString(),
                expiresAt: new Date(now.getTime() + DAILY_MIXES_CACHE_TTL_MS).toISOString(),
                playlists
            };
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

    function getTrendingDateKey(nowMs = Date.now()) {
        try {
            const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).formatToParts(new Date(nowMs));
            const y = parts.find((p) => p.type === 'year')?.value;
            const m = parts.find((p) => p.type === 'month')?.value;
            const d = parts.find((p) => p.type === 'day')?.value;
            if (y && m && d) return `${y}-${m}-${d}`;
        } catch (_) {}
        return new Date(nowMs).toISOString().slice(0, 10);
    }

    function getNextMidnightIstMs(nowMs = Date.now()) {
        const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
        const shifted = nowMs + IST_OFFSET_MS;
        const nextDayShifted = (Math.floor(shifted / (24 * 60 * 60 * 1000)) + 1) * 24 * 60 * 60 * 1000;
        return Math.max(nowMs + 60 * 1000, nextDayShifted - IST_OFFSET_MS);
    }

    function readTrendingCache() {
        try {
            try { localStorage.removeItem(LEGACY_TRENDING_CACHE_KEY); } catch (_) {}
            const raw = localStorage.getItem(TRENDING_CACHE_KEY);
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.songs) || data.songs.length === 0) return null;
            const todayKey = getTrendingDateKey();
            if (data.dateKey !== todayKey) return null;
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
            try { localStorage.removeItem(LEGACY_TRENDING_CACHE_KEY); } catch (_) {}
            const nowMs = Date.now();
            localStorage.setItem(TRENDING_CACHE_KEY, JSON.stringify({
                songs,
                dateKey: getTrendingDateKey(nowMs),
                savedAt: new Date(nowMs).toISOString(),
                expiresAt: new Date(getNextMidnightIstMs(nowMs)).toISOString()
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
        return results.filter(Boolean);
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

    async function fetchDailyMixesFromApi(userId) {
        if (!window.ai || typeof window.ai.fetchServerMixes !== 'function') return null;
        const disliked = state.dislikedSongs || [];
        const taste = await buildDailyMixTastePayload();
        const mixes = await window.ai.fetchServerMixes({
            userId,
            limit: 20,
            currentQueueIds: state.queue || [],
            sessionHistory: (state.playHistory || []).slice(0, 10),
            dislikedSongIds: disliked.map(d => typeof d === 'object' ? (d.id || d.saavn_id) : d).filter(Boolean),
            negativeTitles: disliked.map(d => typeof d === 'object' ? (d.name || d.title) : '').filter(Boolean),
            taste: taste || undefined
        });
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
                songs
            });
        }
        return playlists.length > 0 ? playlists : null;
    }

    async function loadYourMix(userId) {
        try {
            let mix = null;
            if (window.ai && typeof window.ai.fetchServerMixes === 'function') {
                const serverMixes = await window.ai.fetchServerMixes({
                    userId,
                    type: 'your-mix',
                    limit: 20,
                    currentQueueIds: state.queue || []
                });
                if (serverMixes && serverMixes.length > 0) mix = serverMixes[0];
            }
            if (!mix && window.ai && typeof window.ai.getLocalYourMix === 'function') {
                mix = window.ai.getLocalYourMix();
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
                songs
            };
        } catch (e) {
            return null;
        }
    }

    async function renderDailyPlaylists(container, playlists, options = {}) {
        const basePlaylists = Array.isArray(playlists) ? playlists : [];
        const alreadyHasYourMix = basePlaylists.some((p) => p && (p.key === 'your-mix' || p.mixKey === 'your-mix'));

        // Paint immediately without blocking on Your Mix network fetch
        renderPlaylistView(container, basePlaylists, options);

        if (!options.offline && options.userId && !alreadyHasYourMix) {
            const expectedUserId = options.userId;
            const expectedDateKey = options.todayKey || localDateKey();
            loadYourMix(expectedUserId).then((yourMix) => {
                if (!yourMix) return;
                if (_lastRenderedUserId !== expectedUserId || _lastRenderedDateKey !== expectedDateKey) return;
                const combined = [...basePlaylists, yourMix];
                writeDailyMixCache(expectedUserId, combined);
                renderPlaylistView(container, combined, options);
            }).catch(() => {});
        }
    }

    let _lastLocalMixWriteAt = 0;
    function markLocalMixWrite() {
        _lastLocalMixWriteAt = Date.now();
    }
    async function refreshDailyMixesFromCloud() {
        if (Date.now() - _lastLocalMixWriteAt < 10000) return;
        clearDailyMixCache();
        _lastRenderedUserId = null;
        _lastRenderedDateKey = null;
        _cachedDailyPlaylists = null;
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
        const countsMap = state && state.artistPlayCounts && typeof state.artistPlayCounts === 'object'
            ? state.artistPlayCounts
            : {};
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

    const SIGNIN_MARQUEE_COVERS = [
        { src: 'https://c.saavncdn.com/077/After-Hours-English-2020-20260804045014-150x150.jpg', alt: 'After Hours' },
        { src: 'https://c.saavncdn.com/087/Random-Access-Memories-English-2013-20221004051235-150x150.jpg', alt: 'Random Access Memories' },
        { src: 'https://c.saavncdn.com/871/Brahmastra-Original-Motion-Picture-Soundtrack-Hindi-2022-20221006155213-150x150.jpg', alt: 'Kesariya' },
        { src: 'https://c.saavncdn.com/795/AM-English-2013-20240402165515-150x150.jpg', alt: 'AM' },
        { src: 'https://c.saavncdn.com/739/Midnights-3am-Edition-English-2022-20221021123048-150x150.jpg', alt: 'Midnights' },
        { src: 'https://c.saavncdn.com/430/Aashiqui-2-Hindi-2013-150x150.jpg', alt: 'Tum Hi Ho' },
        { src: 'https://c.saavncdn.com/254/Parachutes-English-2000-20240529104717-150x150.jpg', alt: 'Parachutes' },
        { src: 'https://c.saavncdn.com/396/The-Highlights-English-2021-20240207045714-150x150.jpg', alt: 'Blinding Lights' }
    ];

    // Render clean prompt when user is not signed in
    function renderSignedOutState(container) {
        const fallbackArt = (typeof FALLBACK_ART !== 'undefined' && FALLBACK_ART) ? FALLBACK_ART : 'DTunes.svg';
        const marqueeTilesHtml = [...SIGNIN_MARQUEE_COVERS, ...SIGNIN_MARQUEE_COVERS].map((cover, idx) => `
            <div class="signin-art-tile w-14 h-14 md:w-16 md:h-16 rounded-xl overflow-hidden flex-shrink-0 border border-white/10 shadow-md bg-white/5" ${idx >= SIGNIN_MARQUEE_COVERS.length ? 'aria-hidden="true"' : ''}>
                <img src="${cover.src}" alt="${utils.escapeHtml(cover.alt)}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackArt}'" class="w-full h-full object-cover" />
            </div>
        `).join('');

        renderPlaylistView(container, [], {
            prependHtml: `
                <div class="pt-2 animate-fade-in mx-3.5 md:mx-8 mb-6">
                    <div class="mezzotint-surface glass-panel relative overflow-hidden p-5 md:p-7 rounded-[1.5rem] md:rounded-[1.75rem] border border-white/15 bg-[#0a0a0e]/90 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.85)] flex flex-col gap-5">
                        <div class="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4 md:gap-6">
                            <div class="max-w-xl min-w-0">
                                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 border border-white/10 text-zinc-200 text-[10px] font-bold uppercase tracking-[0.14em] mb-2.5">
                                    <span>Daily Mixes</span>
                                </span>
                                <h2 class="text-xl sm:text-2xl md:text-3xl font-bold font-display text-white tracking-tight leading-snug">Your Music, Tailored For You</h2>
                                <p class="text-xs sm:text-sm text-zinc-400 mt-1.5 leading-relaxed">Sign in to unlock personalized daily mixes tuned to your listening history, liked tracks, and custom playlists.</p>
                            </div>
                            <button type="button" onclick="if(window.dverse && dverse.signInWithGoogle) dverse.signInWithGoogle();" class="w-full md:w-auto justify-center px-5 py-3 rounded-full bg-white text-black font-bold text-xs sm:text-sm hover:bg-zinc-100 active:scale-[0.97] transition shadow-lg shadow-black/40 flex-shrink-0 cursor-pointer inline-flex items-center gap-2">
                                <span>Sign In to D'Tunes</span>
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14m-6-6l6 6-6 6"/></svg>
                            </button>
                        </div>
                        <div class="signin-art-marquee relative z-10 w-full overflow-hidden rounded-2xl" aria-label="Featured album artwork">
                            <div class="signin-art-track flex items-center gap-3 w-max">
                                ${marqueeTilesHtml}
                            </div>
                        </div>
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
            <div class="px-4 md:px-8 mb-10 animate-fade-in" data-ai-mix="true" data-spotlight-mix="true" data-playlist-id="${playlistId}">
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
                <article class="home-mix-card scroll-card glass-panel p-3 rounded-2xl transition hover-pause group relative flex flex-col flex-shrink-0 cursor-pointer" data-ai-mix="true" data-daily-mix-card="true" data-playlist-id="${playlistId}" onclick="window.aiHome.openDailyMixPreview('${playlistId}')">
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
                                <div class="scroll-card glass-panel p-3 rounded-2xl transition hover-pause group/cover relative flex flex-col w-44 flex-shrink-0 cursor-pointer border border-white/10 hover:border-white/20 shadow-xl overflow-hidden" onclick="window.aiHome.openDailyMixPreview('${playlistId}')">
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
        const cards = downloads.map(song => ui.createCard(song)).join('');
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

        const cards = librarySongs.slice(0, 16).map(song => ui.createCard(song)).join('');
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
        const cards = deduped.map(song => ui.createCard(song)).join('');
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
        const cards = cached.songs.slice(0, 16).map(song => ui.createCard(song)).join("");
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
        const session = (window.cloudLibrary && cloudLibrary.session) ||
                        (window.dverse && window.dverse.getSession ? await window.dverse.getSession() : null);

        if (!session || !session.user || !session.user.id) {
            _lastRenderedUserId = null;
            _cachedDailyPlaylists = null;
            renderSignedOutState(container);
            return;
        }

        const userId = session.user.id;
        const todayKey = localDateKey();

        // If recommendations are already rendered for today and same user, and forceRefresh is false, do NOT reload!
        const hasExistingCards = Boolean(container.querySelector('.scroll-card, .daily-mix-shelf, h2'));
        if (!forceRefresh && _lastRenderedUserId === userId && _lastRenderedDateKey === todayKey && _cachedDailyPlaylists && _cachedDailyPlaylists.length > 0 && hasExistingCards) {
            return;
        }

        // Cached mixes generated today: paint them immediately and skip both the
        // Supabase read and the AI generation. A cache from a previous day is
        // ignored online (so mixes still refresh daily) but kept for offline use.
        const localCache = readDailyMixCache();
        const cacheIsFromToday = localCache?.dateKey === todayKey;
        if (!forceRefresh && cacheIsFromToday && localCache.playlists?.length && (!localCache.userId || localCache.userId === userId)) {
            await renderDailyPlaylists(container, localCache.playlists, {
                userId,
                todayKey: localCache.dateKey || todayKey,
                expiresAt: localCache.expiresAt
            });
            return;
        }

        if (_isRenderingAIHome) return;
        _isRenderingAIHome = true;

        // 2. Render skeletons while loading
        renderSkeletons(container);

        try {
            let playlists = null;
            const supabase = window.dverse?.supabase;

            // 3. First check Supabase for today's saved mixes
            if (!forceRefresh && supabase) {
                try {
                    const { data, error } = await supabase
                        .from('dtunes_daily_mixes')
                        .select('date_key, playlists')
                        .eq('user_id', userId)
                        .maybeSingle();

                    if (!error && data && data.date_key === todayKey && Array.isArray(data.playlists) && data.playlists.length > 0) {
                        playlists = data.playlists;
                    }
                } catch (e) {
                    console.warn('[Daily Mixes] Supabase read failed:', e);
                }
            }

            // 4. If not generated for today, generate and hydrate
            if (!playlists || playlists.length === 0) {
                playlists = await fetchDailyMixesFromApi(userId);

                if (!playlists || playlists.length === 0) {
                    const history = state.playHistory || [];
                    const liked = state.likedIds || [];
                    const lib = state.libraryIds || [];
                    const disliked = state.dislikedSongs || [];

                    const generated = await window.ai.generateCustomPlaylists(history, liked, lib, disliked, forceRefresh);
                    if (!generated || generated.length === 0) {
                        container.innerHTML = '';
                        return;
                    }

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
                    container.innerHTML = '';
                    return;
                }

                // 5. Update user's single row in Supabase for today
                if (supabase && playlists.length > 0) {
                    try {
                        await supabase.from('dtunes_daily_mixes').upsert({
                            user_id: userId,
                            date_key: todayKey,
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
                container.innerHTML = '';
                return;
            }

            // 6. Save today's mixes locally before painting so an offline reload can
            // show them without Supabase or the AI endpoint.
            const cachePayload = writeDailyMixCache(userId, playlists);
            await renderDailyPlaylists(container, playlists, {
                userId,
                todayKey,
                expiresAt: cachePayload?.expiresAt || null
            });

            // Cache diagnostics are developer-only; regular listeners never see them.
            const isDev = typeof window.isAuthorizedDev === 'function' && window.isAuthorizedDev();
            if (cachePayload && isDev && window.ui?.showToast) {
                ui.showToast(`Made For You saved offline until ${formatCacheExpiry(cachePayload.expiresAt)}`);
            }
        } catch (err) {
            console.warn("[Daily Mixes] Render error:", err);
            container.innerHTML = '';
        } finally {
            _isRenderingAIHome = false;
        }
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
                onAddQueue: () => addPlaylistToQueue(playlistId),
                onSave: () => savePlaylistToLibrary(playlistId)
            }, { backView: 'home' });
        }
    }
    function playEntirePlaylist(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        const firstSong = item.songs[0];
        const remaining = item.songs.slice(1);

        player.playDirect(firstSong);

        state.queue = [...remaining];
        state.idx = 0;
        state.shuffledOrder = [];
        state.shufflePointer = 0;

        if (window.ui && ui.renderQueue) ui.renderQueue();
        if (window.ui?.showToast) ui.showToast(`Playing ${item.title}`);
    }

    function addPlaylistToQueue(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        state.queue.push(...item.songs);
        if (window.ui && ui.renderQueue) ui.renderQueue();
        if (window.ui?.showToast) ui.showToast(`Added ${item.songs.length} songs to Queue`);
    }

    function savePlaylistToLibrary(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        const name = item.title || 'Saved Mix';
        if (!state.playlists) state.playlists = {};
        state.playlists[name] = [...item.songs];

        localStorage.setItem('playlists', JSON.stringify(state.playlists));
        updateSavedMixButtons(playlistId, true);
        if (window.ui && ui.renderPlaylists) ui.renderPlaylists();
        if (window.ui?.showToast) ui.showToast(`Saved "${name}" to your Library Playlists!`);
    }

    // Load Trending Hits
    async function loadTrendingHits() {
        const grid = document.getElementById('trending-grid');
        const section = document.getElementById('section-trending');
        if (!grid) return;

        const paint = (songs) => {
            grid.innerHTML = songs.map(s => ui.createCard(s)).join('');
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

        const cached = readTrendingCache();
        if (cached?.songs?.length) {
            paint(cached.songs);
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
                writeTrendingCache(songs);
                paint(songs);
            } else if (!cached?.songs?.length) {
                grid.innerHTML = '<p class="text-neutral-500 pl-8 text-xs">Trending hits temporarily unavailable.</p>';
            }
        } catch (e) {
            console.warn("[Trending] Error loading trending hits:", e);
            if (isOfflineMode()) return;
            if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                try {
                    const fallback = await jiosaavnAPI.searchSongs('Top Hits', 16);
                    if (fallback && fallback.length) {
                        writeTrendingCache(fallback);
                        paint(fallback);
                    }
                } catch (err) {}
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
        grid.innerHTML = deduped.slice(0, 16).map(s => ui.createCard(s)).join('');
        if (window.updateMarquees) updateMarquees();
        if (window.setupShelfNavButtons) setupShelfNavButtons();
    }

    window.aiHome = {
        renderAIHome,
        writeTrendingCache,
        readTrendingCache,
        renderOfflineHome,
        playEntirePlaylist,
        addPlaylistToQueue,
        savePlaylistToLibrary,
        loadTrendingHits,
        loadRecentlyPlayed,
        searchTrackData,
        rateMix,
        openMixFeedback,
        submitMixFeedback,
        getMixRating,
        refreshDailyMixesFromCloud,
        openDailyMixPreview,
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

            if (ui.renderEqualizerSettings) ui.renderEqualizerSettings();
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

        // Continuous Autoplay
        homeView.autoplayNextIntelligentTracks = async () => {
            const currentTrack = state.currentTrack || (state.playHistory && state.playHistory[0]);
            if (!currentTrack) return false;

            const trackTitle = currentTrack.name || currentTrack.title || '';
            const trackArtist = currentTrack.artist || currentTrack.primary_artists || '';
            if (!trackTitle) return false;

            if (window.ui?.showToast) ui.showToast("Autoplay: Queuing next tracks...");
            
            try {
                const disliked = state.dislikedSongs || [];
                let songList = [];
                if (window.ai && window.ai.fetchServerAutoplay) {
                    songList = await window.ai.fetchServerAutoplay({
                        seedSongId: currentTrack.saavn_id || currentTrack.id,
                        seedTitle: trackTitle,
                        seedArtist: trackArtist,
                        limit: 8,
                        currentQueueIds: state.queue || [],
                        excludedSongIds: disliked.map(d => typeof d === 'object' ? (d.id || d.saavn_id) : d).filter(Boolean),
                        negativeTitles: disliked.map(d => typeof d === 'object' ? (d.name || d.title) : d).filter(Boolean)
                    }) || [];
                }

                if (songList.length === 0 && window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                    songList = await jiosaavnAPI.searchSongs(`${trackArtist} hits`, 8);
                }

                if (songList.length === 0 && window.ai && window.ai.generateQueueAutoplay) {
                    songList = await window.ai.generateQueueAutoplay(trackTitle, trackArtist, 8, disliked);
                }

                const hydrated = [];
                for (const track of await hydrateApiSongs(songList)) {
                    const appTrack = window.recommendationClient ? window.recommendationClient.toAppSong(track) : track;
                    if (!state.queue.some(q => q.id === appTrack.id)) {
                        hydrated.push(appTrack);
                    }
                }

                if (hydrated.length > 0) {
                    state.queue.push(...hydrated);
                    if (window.ui && ui.renderQueue) ui.renderQueue();
                    if (window.ui?.showToast) ui.showToast(`Autoplay: Added ${hydrated.length} tracks to queue`);
                    return true;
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

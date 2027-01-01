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

    function getOfflineMixKey(playlist, fallbackIndex = 0) {
        const base = getMixKey(playlist) || `daily-${fallbackIndex + 1}`;
        const slug = String(base)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || `daily-${fallbackIndex + 1}`;
        return `mix:daily:${slug}`;
    }

    function isSongAvailableOffline(song) {
        if (!song) return false;
        const id = song.saavn_id || song.id;
        if (!id) return false;
        if (window.offlineMedia && typeof window.offlineMedia.isAvailable === 'function') {
            return Boolean(window.offlineMedia.isAvailable(song));
        }
        if (window.offlineStore && typeof window.offlineStore.isDownloaded === 'function') {
            return Boolean(window.offlineStore.isDownloaded(id));
        }
        if (typeof window.dtunesIsOfflineTrack === 'function') {
            return Boolean(window.dtunesIsOfflineTrack(id));
        }
        return false;
    }

    function getCollectionOfflineFacade() {
        if (window.offlineMedia && window.offlineMedia.collectionOffline) return window.offlineMedia.collectionOffline;
        if (window.collectionOffline) return window.collectionOffline;
        return null;
    }

    function pruneStaleDailyMixPins(activePlaylists = []) {
        const col = getCollectionOfflineFacade();
        if (!col || typeof col.pruneMixPins !== 'function') return;
        const activeKeys = (Array.isArray(activePlaylists) ? activePlaylists : [])
            .map((pl, idx) => getOfflineMixKey(pl, idx));
        col.pruneMixPins(activeKeys, { prefix: 'mix:daily:' }).catch(() => {});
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
            const init = {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload)
            };
            if (typeof window !== 'undefined' && window.musicAuth && typeof window.musicAuth.fetchWithAuth === 'function') {
                await window.musicAuth.fetchWithAuth('/api/music/feedback', init);
            } else {
                const fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function')
                    ? window.fetch.bind(window)
                    : (typeof fetch === 'function' ? fetch : null);
                if (fetchFn) {
                    await fetchFn('/api/music/feedback', init);
                }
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

    const isOfflineSupported = () => {
        if (isDesktopApp()) return true;
        if (typeof window !== "undefined" && window.offlineMedia && typeof window.offlineMedia.isPlatformSupported === "function") {
            return Boolean(window.offlineMedia.isPlatformSupported());
        }
        return false;
    };

    const isOfflineMode = () => {
        try {
            const isDesktop = isDesktopApp();
            const hasCapabilityGate = typeof window !== "undefined" && window.offlineMedia && typeof window.offlineMedia.isPlatformSupported === "function";
            const isSupported = isDesktop || isOfflineSupported();
            if (hasCapabilityGate && !isSupported) {
                return false;
            }
            if (typeof window !== "undefined" && typeof window.__dtunesIsOffline === "function") {
                return window.__dtunesIsOffline();
            }
            // Shared offline capability gate: Windows Electron desktop and iOS ONLY
            if (isDesktop) {
                // desktop offline mode active
            } else if (!isSupported) {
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
            if (!isCacheValid) {
                pruneStaleDailyMixPins([]);
                return null;
            }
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
            pruneStaleDailyMixPins(playlists);
            return payload;
        } catch (e) {
            console.warn('[Daily Mixes] Could not save offline cache:', e);
            return null;
        }
    }

    let _pendingPostImportRefresh = false;
    let _dailyMixInvalidateTimer = null;
    const DAILY_MIX_INVALIDATE_DEBOUNCE_MS = 1500;

    function clearDailyMixCache() {
        try { localStorage.removeItem(DAILY_MIXES_CACHE_KEY); } catch (_) {}
    }

    function deleteTodayCloudDailyMixes() {
        _dailyMixInvalidateTimer = null;
        try {
            const uid = window.cloudLibrary?.session?.user?.id;
            const supabase = window.dverse?.supabase;
            if (!uid || !supabase || typeof supabase.from !== 'function') return;
            markLocalMixWrite();
            const req = supabase
                .from('dtunes_daily_mixes')
                .delete()
                .eq('user_id', uid)
                .eq('date_key', localDateKey());
            if (req && typeof req.then === 'function') {
                req.then(() => {}, () => {});
            }
        } catch (_) {}
    }

    function invalidateDailyMixesForTasteChange(options = {}) {
        clearDailyMixCache();
        _lastRenderedUserId = null;
        _lastRenderedDateKey = null;
        _cachedDailyPlaylists = null;
        _pendingPostImportRefresh = true;

        if (_dailyMixInvalidateTimer) {
            clearTimeout(_dailyMixInvalidateTimer);
            _dailyMixInvalidateTimer = null;
        }
        if (options && options.immediate) {
            deleteTodayCloudDailyMixes();
            return;
        }
        const timer = setTimeout(deleteTodayCloudDailyMixes, DAILY_MIX_INVALIDATE_DEBOUNCE_MS);
        if (timer && typeof timer.unref === 'function') timer.unref();
        _dailyMixInvalidateTimer = timer;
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

    const TRENDING_FALLBACK_CACHE_TTL_MS = 12 * 60 * 1000;

    function writeTrendingCache(songs, options = {}) {
        try {
            if (!Array.isArray(songs) || songs.length === 0) return;
            try { localStorage.removeItem(LEGACY_TRENDING_CACHE_KEY); } catch (_) {}
            const nowMs = Date.now();
            const meta = songs._trendingMeta || null;
            const isFallback = options.source === 'fallback'
                || options.curated === false
                || (meta && (meta.source === 'fallback' || meta.curated === false));
            const midnightIstMs = getNextMidnightIstMs(nowMs);
            const expiresAtMs = isFallback
                ? Math.min(midnightIstMs, nowMs + TRENDING_FALLBACK_CACHE_TTL_MS)
                : midnightIstMs;
            localStorage.setItem(TRENDING_CACHE_KEY, JSON.stringify({
                songs,
                dateKey: getTrendingDateKey(nowMs),
                source: isFallback ? 'fallback' : 'curated',
                savedAt: new Date(nowMs).toISOString(),
                expiresAt: new Date(expiresAtMs).toISOString()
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

    async function fetchDailyMixesFromApi(userId, options = {}) {
        if (!window.ai || typeof window.ai.fetchServerMixes !== 'function') return null;
        const disliked = state.dislikedSongs || [];
        const taste = await buildDailyMixTastePayload();
        const shouldRefresh = Boolean(options.forceRefresh || _pendingPostImportRefresh);
        const mixes = await window.ai.fetchServerMixes({
            userId,
            limit: 20,
            currentQueueIds: state.queue || [],
            sessionHistory: (state.playHistory || []).slice(0, 10),
            dislikedSongIds: disliked.map(d => typeof d === 'object' ? (d.id || d.saavn_id) : d).filter(Boolean),
            negativeTitles: disliked.map(d => typeof d === 'object' ? (d.name || d.title) : '').filter(Boolean),
            taste: taste || undefined,
            forceRefresh: shouldRefresh || undefined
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

    async function loadYourMix(userId, options = {}) {
        try {
            let mix = null;
            const shouldRefresh = Boolean(options.forceRefresh || _pendingPostImportRefresh);
            if (window.ai && typeof window.ai.fetchServerMixes === 'function') {
                const serverMixes = await window.ai.fetchServerMixes({
                    userId,
                    type: 'your-mix',
                    limit: 20,
                    currentQueueIds: state.queue || [],
                    forceRefresh: shouldRefresh || undefined
                });
                if (serverMixes && serverMixes.length > 0) mix = serverMixes[0];
            }
            if (!mix && window.ai && typeof window.ai.getLocalYourMix === 'function') {
                mix = window.ai.getLocalYourMix();
            }
            if (!mix) return null;
            const songs = await hydrateApiSongs(mix.songs);
            if (songs.length < 2) return null;
            if (shouldRefresh) _pendingPostImportRefresh = false;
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

    const HOME_FILTER_STORAGE_KEY = 'dtunes_home_filter_v1';
    const HOME_IMPORT_DISMISSED_KEY = 'dtunes_home_import_dismissed_v1';
    const VALID_HOME_FILTERS = new Set(['all', 'music', 'mixes', 'playlists']);
    const quickAccessTrackMap = new Map();

    function getCustomPlaylistNames() {
        const playlistMap = (state && state.playlists && typeof state.playlists === 'object') ? state.playlists : {};
        return Object.keys(playlistMap).filter((name) => Boolean(name && name !== 'Liked Songs'));
    }

    function renderEqIconHtml() {
        return '<span class="playing-eq-icon qa-eq shrink-0" aria-hidden="true"><span class="playing-eq-bar"></span><span class="playing-eq-bar"></span><span class="playing-eq-bar"></span></span>';
    }

    function renderTilePlayBtnHtml({ action, extraAttrs = '', title = '' }) {
        const escapeHtml = (s) => (typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function') ? utils.escapeHtml(s) : String(s ?? '');
        const safeTitle = escapeHtml(title || 'collection');
        return `
            <button type="button" data-action="${action}" data-stop="1" ${extraAttrs} data-qa-title="${safeTitle}" aria-label="Play ${safeTitle}" class="qa-play-btn w-9 h-9 rounded-full bg-white text-black flex items-center justify-center shadow-lg hover:scale-105 active:scale-95 shrink-0 cursor-pointer">
                <svg aria-hidden="true" class="w-4 h-4 translate-x-0.5 qa-play-icon" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                <svg aria-hidden="true" class="w-4 h-4 qa-pause-icon hidden" fill="currentColor" viewBox="0 0 24 24"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>
            </button>
        `;
    }

    function isTileCurrentlyActive(kind, value) {
        if (!state || !state.currentTrack) return false;
        const ctxName = String(state.queueContextName || '').trim();
        if (kind === 'liked') return ctxName === 'Liked Songs';
        if (kind === 'playlist') return Boolean(value && ctxName === value);
        if (kind === 'trending') return ctxName === 'Trending Right Now';
        if (kind === 'track') {
            const curId = String(state.currentTrack.id || state.currentTrack.saavn_id || '');
            return Boolean(curId && value && curId === String(value));
        }
        return false;
    }

    function syncQuickAccessPlayState() {
        if (typeof document === 'undefined') return;
        const containers = [
            document.getElementById('home-quick-access-grid'),
            document.getElementById('home-playlists-grid')
        ].filter((el) => el && typeof el.querySelectorAll === 'function');

        const isPlayingGlobal = Boolean(state && state.playing);
        containers.forEach((container) => {
            container.querySelectorAll('.qa-tile[data-qa-kind]').forEach((tile) => {
                const kind = tile.getAttribute?.('data-qa-kind') || '';
                const value = tile.getAttribute?.('data-qa-value') || '';
                const isCur = isTileCurrentlyActive(kind, value);
                const isPlaying = isCur && isPlayingGlobal;
                if (tile.classList) {
                    tile.classList.toggle('is-current', isCur);
                    tile.classList.toggle('is-playing', isPlaying);
                }
                const eq = typeof tile.querySelector === 'function' ? tile.querySelector('.qa-eq') : null;
                if (eq && eq.classList) {
                    eq.classList.toggle('paused', !isPlaying);
                }
                const playBtn = typeof tile.querySelector === 'function' ? tile.querySelector('.qa-play-btn') : null;
                if (playBtn) {
                    const title = playBtn.getAttribute?.('data-qa-title') || 'collection';
                    if (typeof playBtn.setAttribute === 'function') {
                        playBtn.setAttribute('aria-label', `${isPlaying ? 'Pause' : 'Play'} ${title}`);
                    }
                    const playIcon = typeof playBtn.querySelector === 'function' ? playBtn.querySelector('.qa-play-icon') : null;
                    const pauseIcon = typeof playBtn.querySelector === 'function' ? playBtn.querySelector('.qa-pause-icon') : null;
                    if (playIcon && playIcon.classList) playIcon.classList.toggle('hidden', isPlaying);
                    if (pauseIcon && pauseIcon.classList) pauseIcon.classList.toggle('hidden', !isPlaying);
                }
            });
        });
    }

    function updateHomeImportStrip(activeFilter = getHomeFilter()) {
        const strip = document.getElementById('home-import-strip');
        if (!strip || !strip.classList) return;
        if (isOfflineMode()) {
            strip.classList.add('hidden');
            return;
        }
        let dismissed = false;
        try {
            dismissed = localStorage.getItem(HOME_IMPORT_DISMISSED_KEY) === '1';
        } catch (_) {}
        const hasHistory = Boolean(state && Array.isArray(state.playHistory) && state.playHistory.length > 0);
        const hasCustomPlaylists = getCustomPlaylistNames().length > 0;
        const filterAllows = activeFilter === 'all' || activeFilter === 'music';
        const shouldShow = filterAllows && !dismissed && !hasHistory && !hasCustomPlaylists;
        strip.classList.toggle('hidden', !shouldShow);
    }

    function dismissHomeImportStrip() {
        try {
            localStorage.setItem(HOME_IMPORT_DISMISSED_KEY, '1');
        } catch (_) {}
        const strip = document.getElementById('home-import-strip');
        strip?.classList?.add('hidden');
    }

    function supportsOfflineDownloads() {
        if (typeof window !== 'undefined' && typeof window.__dtunesSupportsOffline === 'boolean') {
            return window.__dtunesSupportsOffline;
        }
        if (typeof window !== 'undefined' && typeof window.__dtunesSupportsOffline === 'function') {
            return Boolean(window.__dtunesSupportsOffline());
        }
        if (isDesktopApp()) return true;
        const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
        const platform = (typeof navigator !== 'undefined' && navigator.platform) ? navigator.platform : '';
        const maxTouch = (typeof navigator !== 'undefined' && navigator.maxTouchPoints) ? navigator.maxTouchPoints : 0;
        const isIOS = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1) ||
            (typeof document !== 'undefined' && document.documentElement?.getAttribute?.('data-os') === 'ios');
        return Boolean(isIOS);
    }

    function safeThumbArt(rawUrl, fallbackArt) {
        const sanitized = (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function')
            ? utils.sanitizeImageUrl(rawUrl)
            : (rawUrl && String(rawUrl).startsWith('http') ? rawUrl : fallbackArt);
        const resolved = sanitized || fallbackArt;
        return (typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function')
            ? utils.getThumbArtUrl(resolved)
            : resolved;
    }

    function getHomeFilter() {
        try {
            const stored = localStorage.getItem(HOME_FILTER_STORAGE_KEY);
            if (stored && VALID_HOME_FILTERS.has(stored)) return stored;
        } catch (_) {}
        return 'all';
    }

    function renderHomePlaylistsShelf() {
        const grid = document.getElementById('home-playlists-grid');
        if (!grid) return;
        const escapeHtml = (s) => (typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function') ? utils.escapeHtml(s) : String(s ?? '');
        const fallbackArt = (typeof FALLBACK_ART !== 'undefined' && FALLBACK_ART) ? FALLBACK_ART : 'DTunes.svg';
        const cards = [];

        const likedCount = Array.isArray(state?.likedIds) ? state.likedIds.length : 0;
        cards.push(`
            <div class="qa-tile group relative flex items-center justify-between h-16 pr-3 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full" data-qa-kind="liked" data-qa-value="Liked Songs">
                <button type="button" data-action="qa-liked" class="flex items-center gap-3.5 h-full flex-1 min-w-0 pr-2 text-left cursor-pointer">
                    <div class="w-16 h-16 shrink-0 bg-gradient-to-br from-indigo-600 via-purple-500 to-teal-300 flex items-center justify-center">
                        <svg aria-hidden="true" class="w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                    </div>
                    <div class="min-w-0">
                        <div class="flex items-center gap-2 min-w-0">
                            <p class="text-sm font-bold text-white truncate">Liked Songs</p>
                            ${renderEqIconHtml()}
                        </div>
                        <p class="text-[11px] font-medium text-zinc-400 truncate">${likedCount} ${likedCount === 1 ? 'track' : 'tracks'}</p>
                    </div>
                </button>
                ${renderTilePlayBtnHtml({ action: 'qa-play-liked', title: 'Liked Songs' })}
            </div>
        `);

        const playlistMap = (state && state.playlists && typeof state.playlists === 'object') ? state.playlists : {};
        Object.keys(playlistMap).forEach((name) => {
            if (!name || name === 'Liked Songs') return;
            const songs = Array.isArray(playlistMap[name]) ? playlistMap[name] : [];
            const thumb = safeThumbArt(songs[0]?.img, fallbackArt);
            const escapedName = escapeHtml(name);
            cards.push(`
                <div class="qa-tile group relative flex items-center justify-between h-16 pr-3 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full" data-qa-kind="playlist" data-qa-value="${escapedName}">
                    <button type="button" data-action="qa-playlist" data-playlist-name="${escapedName}" class="flex items-center gap-3.5 h-full flex-1 min-w-0 pr-2 text-left cursor-pointer">
                        <img src="${escapeHtml(thumb)}" alt="${escapedName}" loading="lazy" decoding="async" data-fallback-src="${escapeHtml(fallbackArt)}" class="w-16 h-16 shrink-0 object-cover bg-[#18181b]" />
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 min-w-0">
                                <p class="text-sm font-bold text-white truncate">${escapedName}</p>
                                ${renderEqIconHtml()}
                            </div>
                            <p class="text-[11px] font-medium text-zinc-400 truncate">${songs.length} ${songs.length === 1 ? 'track' : 'tracks'}</p>
                        </div>
                    </button>
                    ${renderTilePlayBtnHtml({ action: 'qa-play-playlist', extraAttrs: `data-playlist-name="${escapedName}"`, title: name })}
                </div>
            `);
        });

        cards.push(`
            <div class="qa-tile group relative flex items-center justify-between h-16 pr-4 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full">
                <button type="button" data-action="qa-vibe-mix" class="flex items-center gap-3.5 h-full flex-1 min-w-0 text-left cursor-pointer">
                    <div class="w-16 h-16 shrink-0 bg-gradient-to-br from-amber-500/30 to-lime-400/20 flex items-center justify-center">
                        <svg aria-hidden="true" class="w-6 h-6 text-lime-300" fill="currentColor" viewBox="0 0 24 24"><path d="M13 2L3 14h8l-1 8 10-12h-8l1-8z"/></svg>
                    </div>
                    <div class="min-w-0">
                        <p class="text-sm font-bold text-white truncate">Vibe Mix Curator</p>
                        <p class="text-[11px] font-medium text-zinc-400 truncate">Create an AI playlist</p>
                    </div>
                </button>
            </div>
        `);

        grid.innerHTML = cards.join('');
        syncQuickAccessPlayState();
    }

    function applyHomeFilter(filter = getHomeFilter()) {
        const active = VALID_HOME_FILTERS.has(filter) ? filter : 'all';
        const filterBar = document.getElementById('home-filter-bar');
        const quickAccessSection = document.getElementById('section-quick-access');
        const importStrip = document.getElementById('home-import-strip');
        const trendingSection = document.getElementById('section-trending');
        const aiHubSection = document.getElementById('section-ai-hub');
        const recentSection = document.getElementById('section-recent');
        const playlistsSection = document.getElementById('section-home-playlists');

        if (filterBar && typeof filterBar.querySelectorAll === 'function') {
            filterBar.querySelectorAll('[data-action="home-filter"]').forEach((btn) => {
                const isSelected = btn.getAttribute?.('data-filter') === active;
                if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
                if (btn.classList) {
                    btn.classList.toggle('is-active', isSelected);
                    btn.classList.toggle('bg-white', isSelected);
                    btn.classList.toggle('text-black', isSelected);
                    btn.classList.toggle('font-semibold', isSelected);
                    btn.classList.toggle('bg-[#18181b]', !isSelected);
                    btn.classList.toggle('text-zinc-200', !isSelected);
                    btn.classList.toggle('hover:bg-[#27272a]', !isSelected);
                    btn.classList.toggle('font-medium', !isSelected);
                }
            });
        }

        if (isOfflineMode()) {
            filterBar?.classList?.add('hidden');
            quickAccessSection?.classList?.add('hidden');
            importStrip?.classList?.add('hidden');
            trendingSection?.classList?.add('hidden');
            recentSection?.classList?.add('hidden');
            playlistsSection?.classList?.add('hidden');
            aiHubSection?.classList?.remove('hidden');
            return active;
        }

        filterBar?.classList?.remove('hidden');
        const hasHistory = Boolean(state && Array.isArray(state.playHistory) && state.playHistory.length > 0);

        const showQuickAccess = active === 'all' || active === 'music';
        const showTrending = active === 'all' || active === 'music';
        const showAiHub = active === 'all' || active === 'mixes';
        const showRecent = (active === 'all' || active === 'music') && hasHistory;
        const showPlaylists = active === 'playlists';

        quickAccessSection?.classList?.toggle('hidden', !showQuickAccess);
        trendingSection?.classList?.toggle('hidden', !showTrending);
        aiHubSection?.classList?.toggle('hidden', !showAiHub);
        recentSection?.classList?.toggle('hidden', !showRecent);
        playlistsSection?.classList?.toggle('hidden', !showPlaylists);
        updateHomeImportStrip(active);

        if (showPlaylists) {
            renderHomePlaylistsShelf();
        }
        return active;
    }

    function setHomeFilter(filter) {
        const normalized = VALID_HOME_FILTERS.has(filter) ? filter : 'all';
        try {
            localStorage.setItem(HOME_FILTER_STORAGE_KEY, normalized);
        } catch (_) {}
        return applyHomeFilter(normalized);
    }

    function renderQuickAccessGrid() {
        const grid = document.getElementById('home-quick-access-grid');
        if (!grid) return;

        quickAccessTrackMap.clear();
        const escapeHtml = (s) => (typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function') ? utils.escapeHtml(s) : String(s ?? '');
        const fallbackArt = (typeof FALLBACK_ART !== 'undefined' && FALLBACK_ART) ? FALLBACK_ART : 'DTunes.svg';
        const tiles = [];

        // Tile 1: Liked Songs (playable)
        tiles.push(`
            <div class="qa-tile group relative flex items-center justify-between h-14 sm:h-16 pr-2.5 sm:pr-3 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full" data-qa-kind="liked" data-qa-value="Liked Songs">
                <button type="button" data-action="qa-liked" class="flex items-center gap-2.5 sm:gap-3.5 h-full flex-1 min-w-0 pr-2 text-left cursor-pointer">
                    <div class="w-14 h-14 sm:w-16 sm:h-16 shrink-0 bg-gradient-to-br from-indigo-600 via-purple-500 to-teal-300 flex items-center justify-center">
                        <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-white" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                    </div>
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="text-xs sm:text-sm font-bold text-white truncate">Liked Songs</span>
                        ${renderEqIconHtml()}
                    </div>
                </button>
                ${renderTilePlayBtnHtml({ action: 'qa-play-liked', title: 'Liked Songs' })}
            </div>
        `);

        // Tile 2: Vibe Mix Curator (navigation only)
        tiles.push(`
            <div class="qa-tile group relative flex items-center justify-between h-14 sm:h-16 pr-3 sm:pr-4 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full">
                <button type="button" data-action="qa-vibe-mix" class="flex items-center gap-2.5 sm:gap-3.5 h-full flex-1 min-w-0 text-left cursor-pointer">
                    <div class="w-14 h-14 sm:w-16 sm:h-16 shrink-0 bg-gradient-to-br from-amber-500/30 to-lime-400/20 flex items-center justify-center">
                        <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-lime-300" fill="currentColor" viewBox="0 0 24 24"><path d="M13 2L3 14h8l-1 8 10-12h-8l1-8z"/></svg>
                    </div>
                    <div class="min-w-0">
                        <p class="text-xs sm:text-sm font-bold text-white truncate">Vibe Mix Curator</p>
                        <p class="text-[10px] sm:text-[11px] font-medium text-zinc-400 truncate">AI Studio</p>
                    </div>
                </button>
            </div>
        `);

        const recentHistory = Array.isArray(state?.playHistory)
            ? (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function'
                ? utils.deduplicateSongs(state.playHistory)
                : state.playHistory)
            : [];
        const customPlaylistNames = getCustomPlaylistNames();

        // Tile 3: Offline Downloads (Windows native wrapper + iOS only), OR Trending Hits on first-run desktop web
        if (supportsOfflineDownloads()) {
            tiles.push(`
                <div class="qa-tile group relative flex items-center justify-between h-14 sm:h-16 pr-3 sm:pr-4 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full">
                    <button type="button" data-action="qa-downloads" class="flex items-center gap-2.5 sm:gap-3.5 h-full flex-1 min-w-0 text-left cursor-pointer">
                        <div class="w-14 h-14 sm:w-16 sm:h-16 shrink-0 bg-[#1e293b] flex items-center justify-center">
                            <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-sky-400" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" viewBox="0 0 24 24"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>
                        </div>
                        <span class="text-xs sm:text-sm font-bold text-white truncate">Offline Downloads</span>
                    </button>
                </div>
            `);
        } else if (recentHistory.length === 0 && customPlaylistNames.length === 0) {
            tiles.push(`
                <div class="qa-tile group relative flex items-center justify-between h-14 sm:h-16 pr-2.5 sm:pr-3 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full" data-qa-kind="trending" data-qa-value="Trending Right Now">
                    <button type="button" data-action="qa-trending" class="flex items-center gap-2.5 sm:gap-3.5 h-full flex-1 min-w-0 pr-2 text-left cursor-pointer">
                        <div class="w-14 h-14 sm:w-16 sm:h-16 shrink-0 bg-gradient-to-br from-rose-500 via-orange-500 to-amber-500 flex items-center justify-center">
                            <svg aria-hidden="true" class="w-5 h-5 sm:w-6 sm:h-6 text-white" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8m0 0h-5m5 0v5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                        </div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 min-w-0">
                                <p class="text-xs sm:text-sm font-bold text-white truncate">Trending Hits</p>
                                ${renderEqIconHtml()}
                            </div>
                            <p class="text-[10px] sm:text-[11px] font-medium text-zinc-400 truncate">Top India Charts</p>
                        </div>
                    </button>
                    ${renderTilePlayBtnHtml({ action: 'qa-play-trending', title: 'Trending Hits' })}
                </div>
            `);
        }

        const remainingSlots = Math.max(0, 6 - tiles.length);

        // Fill remaining slots (up to 6 tiles total) with recent tracks first, then user playlists
        let added = 0;
        for (const song of recentHistory) {
            if (added >= remainingSlots) break;
            if (!song || (!song.id && !song.saavn_id && !song.name)) continue;
            const songKey = String(song.id || song.saavn_id || `recent_${added}`);
            quickAccessTrackMap.set(songKey, song);
            if (window.songStore && typeof window.songStore.add === 'function') {
                window.songStore.add(song);
            }
            const thumb = safeThumbArt(song.img, fallbackArt);
            const title = song.name || song.title || 'Recent Track';
            const escapedKey = escapeHtml(songKey);
            const escapedTitle = escapeHtml(title);
            tiles.push(`
                <div class="qa-tile group relative flex items-center justify-between h-14 sm:h-16 pr-2.5 sm:pr-3 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full" data-qa-kind="track" data-qa-value="${escapedKey}">
                    <button type="button" data-action="qa-track" data-song-id="${escapedKey}" class="flex items-center gap-2.5 sm:gap-3.5 h-full flex-1 min-w-0 pr-2 text-left cursor-pointer">
                        <img src="${escapeHtml(thumb)}" alt="${escapedTitle}" loading="lazy" decoding="async" data-fallback-src="${escapeHtml(fallbackArt)}" class="w-14 h-14 sm:w-16 sm:h-16 shrink-0 object-cover bg-[#18181b]" />
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="text-xs sm:text-sm font-bold text-white truncate">${escapedTitle}</span>
                            ${renderEqIconHtml()}
                        </div>
                    </button>
                    ${renderTilePlayBtnHtml({ action: 'qa-play-track', extraAttrs: `data-song-id="${escapedKey}"`, title })}
                </div>
            `);
            added++;
        }

        if (added < remainingSlots && customPlaylistNames.length > 0) {
            for (const name of customPlaylistNames) {
                if (added >= remainingSlots) break;
                const songs = Array.isArray(state.playlists[name]) ? state.playlists[name] : [];
                const thumb = safeThumbArt(songs[0]?.img, fallbackArt);
                const escapedName = escapeHtml(name);
                tiles.push(`
                    <div class="qa-tile group relative flex items-center justify-between h-14 sm:h-16 pr-2.5 sm:pr-3 rounded-lg bg-[#141416] hover:bg-[#1f1f23] transition-colors overflow-hidden w-full" data-qa-kind="playlist" data-qa-value="${escapedName}">
                        <button type="button" data-action="qa-playlist" data-playlist-name="${escapedName}" class="flex items-center gap-2.5 sm:gap-3.5 h-full flex-1 min-w-0 pr-2 text-left cursor-pointer">
                            <img src="${escapeHtml(thumb)}" alt="${escapedName}" loading="lazy" decoding="async" data-fallback-src="${escapeHtml(fallbackArt)}" class="w-14 h-14 sm:w-16 sm:h-16 shrink-0 object-cover bg-[#18181b]" />
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="text-xs sm:text-sm font-bold text-white truncate">${escapedName}</span>
                                ${renderEqIconHtml()}
                            </div>
                        </button>
                        ${renderTilePlayBtnHtml({ action: 'qa-play-playlist', extraAttrs: `data-playlist-name="${escapedName}"`, title: name })}
                    </div>
                `);
                added++;
            }
        }

        grid.innerHTML = tiles.join('');
        syncQuickAccessPlayState();
        updateHomeImportStrip();
    }

    function syncHomeLayoutForAuth(isSignedIn) {
        const banner = document.getElementById('wrapped-2026-banner');
        if (banner) {
            let forceShow = false;
            let dismissed = false;
            try {
                const search = (typeof window !== 'undefined' && window.location && window.location.search) ? window.location.search : '';
                const params = typeof URLSearchParams !== 'undefined' ? new URLSearchParams(search) : null;
                forceShow = Boolean((params && params.get('wrapped') === '1') || localStorage.getItem('dtunes_force_wrapped') === 'true');
                dismissed = localStorage.getItem('dtunes_wrapped_2026_dismissed') === 'true';
            } catch (_) {}
            const now = new Date();
            const inSeason = now >= new Date('2026-12-01T00:00:00+05:30') && now < new Date('2027-01-16T00:00:00+05:30');
            if (isOfflineMode() || (!isSignedIn && !forceShow)) {
                banner.classList.add('hidden');
            } else if ((isSignedIn && inSeason && !dismissed) || forceShow) {
                banner.classList.remove('hidden');
            } else {
                banner.classList.add('hidden');
            }
        }

        if (isOfflineMode()) return;

        const trendingSection = document.getElementById('section-trending');
        const aiSection = document.getElementById('section-ai-hub');
        const parent = trendingSection?.parentElement || aiSection?.parentElement || document.getElementById('view-home');
        if (parent && trendingSection && aiSection && typeof parent.insertBefore === 'function') {
            if (!isSignedIn) {
                parent.insertBefore(trendingSection, aiSection);
            } else {
                parent.insertBefore(aiSection, trendingSection);
            }
        }
    }

    async function resolveTrendingSongs() {
        const registered = window.ui && typeof window.ui.getCollectionContext === 'function'
            ? window.ui.getCollectionContext('home:trending')
            : null;
        if (registered && Array.isArray(registered.songs) && registered.songs.length > 0) {
            return registered.songs;
        }
        const cached = readTrendingCache();
        if (cached && Array.isArray(cached.songs) && cached.songs.length > 0) {
            return cached.songs;
        }
        if (window.jiosaavnAPI && typeof window.jiosaavnAPI.getTrending === 'function') {
            try {
                const fetched = await window.jiosaavnAPI.getTrending(20);
                if (Array.isArray(fetched) && fetched.length > 0) {
                    writeTrendingCache(fetched);
                    if (window.ui && typeof window.ui.registerCollectionContext === 'function') {
                        window.ui.registerCollectionContext('home:trending', fetched, 'Trending Right Now');
                    }
                    return fetched;
                }
            } catch (_) {}
        }
        return [];
    }

    function resolveRecentSongs() {
        const registered = window.ui && typeof window.ui.getCollectionContext === 'function'
            ? window.ui.getCollectionContext('home:recent')
            : null;
        if (registered && Array.isArray(registered.songs) && registered.songs.length > 0) {
            return registered.songs;
        }
        const raw = Array.isArray(state?.playHistory) ? state.playHistory : [];
        const deduped = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
            ? utils.deduplicateSongs(raw)
            : raw;
        return deduped.slice(0, 16);
    }

    async function playHomeShelfAll(shelf) {
        if (shelf === 'trending') {
            const registered = window.ui && typeof window.ui.getCollectionContext === 'function'
                ? window.ui.getCollectionContext('home:trending')
                : null;
            if (registered && Array.isArray(registered.songs) && registered.songs.length > 0 && window.player && typeof window.player.playFromCollection === 'function') {
                window.player.playFromCollection('home:trending', 0);
                syncQuickAccessPlayState();
                return;
            }
            const songs = await resolveTrendingSongs();
            if (songs.length > 0 && window.player && typeof window.player.playCollection === 'function') {
                window.player.playCollection(songs, 0, 'Trending Right Now', { clearUserQueue: true });
                syncQuickAccessPlayState();
            }
            return;
        }
        if (shelf === 'recent') {
            const registered = window.ui && typeof window.ui.getCollectionContext === 'function'
                ? window.ui.getCollectionContext('home:recent')
                : null;
            if (registered && Array.isArray(registered.songs) && registered.songs.length > 0 && window.player && typeof window.player.playFromCollection === 'function') {
                window.player.playFromCollection('home:recent', 0);
                syncQuickAccessPlayState();
                return;
            }
            const songs = resolveRecentSongs();
            if (songs.length > 0 && window.player && typeof window.player.playCollection === 'function') {
                window.player.playCollection(songs, 0, 'Recently Played', { clearUserQueue: true });
                syncQuickAccessPlayState();
            }
        }
    }

    async function openHomeShelfAll(shelf) {
        if (!window.ui || typeof window.ui.openGeneratedPlaylist !== 'function') return;
        if (shelf === 'trending') {
            const songs = await resolveTrendingSongs();
            if (!songs.length) return;
            const coverHtml = '<div class="w-full h-full bg-gradient-to-br from-rose-500 via-orange-500 to-amber-500 flex items-center justify-center"><svg class="w-20 h-20 text-white" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8m0 0h-5m5 0v5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>';
            window.ui.openGeneratedPlaylist('Trending Right Now', songs, coverHtml, { isAi: false });
            return;
        }
        if (shelf === 'recent') {
            const songs = resolveRecentSongs();
            if (!songs.length) return;
            const coverHtml = '<div class="w-full h-full bg-gradient-to-br from-sky-600 via-indigo-600 to-zinc-900 flex items-center justify-center"><svg class="w-20 h-20 text-white" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg></div>';
            window.ui.openGeneratedPlaylist('Recently Played', songs, coverHtml, { isAi: false });
        }
    }

    function bindHomeDelegatedEvents() {
        const viewHome = document.getElementById('view-home');
        if (!viewHome || typeof viewHome.addEventListener !== 'function') return;
        if (viewHome.dataset && viewHome.dataset.homeDelegated === '1') return;
        if (viewHome.dataset) viewHome.dataset.homeDelegated = '1';

        viewHome.addEventListener('click', (event) => {
            const target = event?.target;
            const actionEl = typeof target?.closest === 'function' ? target.closest('[data-action]') : null;
            if (!actionEl) return;
            const action = actionEl.getAttribute?.('data-action');
            if (!action) return;

            if (action === 'home-filter') {
                setHomeFilter(actionEl.getAttribute('data-filter'));
            } else if (action === 'home-signin') {
                if (window.dverse && typeof window.dverse.signInWithGoogle === 'function') {
                    window.dverse.signInWithGoogle();
                }
            } else if (action === 'home-dismiss-import') {
                dismissHomeImportStrip();
            } else if (action === 'home-shelf-play-all') {
                playHomeShelfAll(actionEl.getAttribute('data-shelf'));
            } else if (action === 'home-shelf-show-all') {
                openHomeShelfAll(actionEl.getAttribute('data-shelf'));
            } else if (action === 'qa-liked') {
                if (window.ui && typeof window.ui.openPlaylist === 'function') {
                    window.ui.openPlaylist('Liked Songs');
                }
            } else if (action === 'qa-play-liked') {
                if (isTileCurrentlyActive('liked', 'Liked Songs') && window.player && typeof window.player.togglePlay === 'function') {
                    window.player.togglePlay();
                } else if (window.ui && typeof window.ui.playPlaylist === 'function') {
                    if (Array.isArray(state?.likedIds) && state.likedIds.length > 0) {
                        window.ui.playPlaylist('Liked Songs');
                    } else if (typeof window.ui.openPlaylist === 'function') {
                        window.ui.openPlaylist('Liked Songs');
                    }
                }
                syncQuickAccessPlayState();
            } else if (action === 'qa-vibe-mix') {
                if (window.ui && typeof window.ui.toggleVibeMixModal === 'function') {
                    window.ui.toggleVibeMixModal(true);
                }
            } else if (action === 'qa-downloads') {
                if (window.ui && typeof window.ui.switchView === 'function') {
                    window.ui.switchView('library');
                }
                if (window.ui && typeof window.ui.switchLibraryTab === 'function') {
                    window.ui.switchLibraryTab('downloads');
                }
            } else if (action === 'qa-trending') {
                openHomeShelfAll('trending');
            } else if (action === 'qa-play-trending') {
                if (isTileCurrentlyActive('trending', 'Trending Right Now') && window.player && typeof window.player.togglePlay === 'function') {
                    window.player.togglePlay();
                    syncQuickAccessPlayState();
                } else {
                    playHomeShelfAll('trending');
                }
            } else if (action === 'qa-track') {
                const songId = actionEl.getAttribute('data-song-id');
                const song = quickAccessTrackMap.get(songId);
                if (song && window.player && typeof window.player.playDirect === 'function') {
                    window.player.playDirect(song);
                }
            } else if (action === 'qa-play-track') {
                const songId = actionEl.getAttribute('data-song-id');
                if (isTileCurrentlyActive('track', songId) && window.player && typeof window.player.togglePlay === 'function') {
                    window.player.togglePlay();
                } else {
                    const song = quickAccessTrackMap.get(songId);
                    if (song && window.player && typeof window.player.playDirect === 'function') {
                        window.player.playDirect(song);
                    }
                }
                syncQuickAccessPlayState();
            } else if (action === 'qa-playlist') {
                const playlistName = actionEl.getAttribute('data-playlist-name');
                if (playlistName && window.ui && typeof window.ui.openPlaylist === 'function') {
                    window.ui.openPlaylist(playlistName);
                }
            } else if (action === 'qa-play-playlist') {
                const playlistName = actionEl.getAttribute('data-playlist-name');
                if (!playlistName) return;
                if (isTileCurrentlyActive('playlist', playlistName) && window.player && typeof window.player.togglePlay === 'function') {
                    window.player.togglePlay();
                } else if (window.ui && typeof window.ui.playPlaylist === 'function') {
                    window.ui.playPlaylist(playlistName);
                }
                syncQuickAccessPlayState();
            }
        });
    }

    // Render compact borderless tonal Daily Mixes sign-in strip when user is not signed in
    function renderSignedOutState(container) {
        syncHomeLayoutForAuth(false);
        bindHomeDelegatedEvents();

        renderPlaylistView(container, [], {
            prependHtml: `
                <div class="mx-4 md:mx-8 animate-fade-in">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 px-5 py-3.5 rounded-xl bg-[#121214]">
                        <div class="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3 min-w-0">
                            <h2 class="text-sm font-bold text-white shrink-0">Daily Mixes</h2>
                            <p class="text-xs text-zinc-400">Sign in to unlock personalized daily mixes.</p>
                        </div>
                        <button type="button" data-action="home-signin" class="self-start sm:self-auto px-4 py-1.5 text-xs font-semibold text-black bg-white rounded-full hover:bg-zinc-200 active:scale-95 transition-colors shrink-0 cursor-pointer">
                            Sign In to D'Tunes
                        </button>
                    </div>
                </div>
            `,
            description: "Sign in to unlock your full personal daily mixes."
        });
    }

    function buildMixOfflineControlsMarkup(playlistId, mixCollectionKey, songs) {
        if (!supportsOfflineDownloads()) return '';
        const col = getCollectionOfflineFacade();
        const st = (col && typeof col.getState === 'function')
            ? col.getState(mixCollectionKey, songs)
            : { pinned: false, status: 'idle', total: songs.length, completed: songs.filter(isSongAvailableOffline).length, failed: 0, canRetry: false };

        const isDownloading = st.status === 'downloading';
        const isDownloaded = st.pinned && st.status === 'downloaded';

        let btnClass = 'bg-white/10 hover:bg-white/20 text-zinc-100 border border-white/10';
        let iconSvg = '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v12m0 0l-5-5m5 5l5-5M5 20h14"/></svg>';
        let label = 'Download';

        if (isDownloading) {
            btnClass = 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
            iconSvg = '<svg width="13" height="13" class="animate-spin text-emerald-400" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"/><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"/></svg>';
            label = `${st.completed}/${st.total}`;
        } else if (isDownloaded) {
            btnClass = 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30';
            iconSvg = '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>';
            label = 'Downloaded';
        } else if (st.pinned && st.status === 'cancelled') {
            label = `Paused ${st.completed}/${st.total}`;
        } else if (st.pinned && st.status === 'partial') {
            label = `${st.completed}/${st.total} saved`;
        }

        const cancelHtml = isDownloading
            ? `<button type="button" data-action="aiHome.cancelMixDownload" data-arg="${playlistId}" class="px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 text-zinc-200 text-[11px] font-semibold transition cursor-pointer" aria-label="Cancel mix download">Cancel</button>`
            : '';
        const retryHtml = (!isDownloading && st.canRetry)
            ? `<button type="button" data-action="aiHome.retryMixDownload" data-arg="${playlistId}" class="px-2.5 py-1 rounded-full bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[11px] font-semibold transition cursor-pointer" aria-label="Retry failed mix downloads">Retry</button>`
            : '';

        return `
            <button type="button" data-action="aiHome.toggleMixDownload" data-arg="${playlistId}" class="px-3 py-1 rounded-full active:scale-95 transition text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${btnClass}" aria-label="${isDownloaded ? 'Remove offline mix download' : 'Download mix for offline'}">
                ${iconSvg}
                <span>${label}</span>
            </button>
            ${cancelHtml}
            ${retryHtml}
        `;
    }

    function buildMixOfflineBadgeMarkup(songs, { forceShow = false } = {}) {
        const total = Array.isArray(songs) ? songs.length : 0;
        if (total === 0) return '';
        const offlineCount = songs.filter(isSongAvailableOffline).length;
        if (!forceShow && offlineCount === 0) return '';
        const allReady = offlineCount === total;
        const badgeClass = allReady
            ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300'
            : 'bg-white/10 border border-white/10 text-zinc-400';
        return `<span class="text-[11px] px-2.5 py-0.5 rounded-full font-semibold shrink-0 ${badgeClass}">${offlineCount}/${total} offline</span>`;
    }

    function updateMixOfflineControls(targetKey = null) {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('[data-mix-offline-controls]').forEach((wrap) => {
            const key = wrap.getAttribute('data-mix-offline-controls');
            if (targetKey && key && key !== targetKey) return;
            const playlistId = wrap.getAttribute('data-playlist-id');
            const item = aiPlaylistsStore.get(playlistId);
            if (!item) return;
            wrap.innerHTML = buildMixOfflineControlsMarkup(playlistId, key, item.songs || []);
        });
        document.querySelectorAll('[data-mix-offline-badge]').forEach((badgeWrap) => {
            const key = badgeWrap.getAttribute('data-mix-offline-badge');
            if (targetKey && key && key !== targetKey) return;
            const playlistId = badgeWrap.getAttribute('data-playlist-id');
            const item = aiPlaylistsStore.get(playlistId);
            if (!item) return;
            const isOffline = badgeWrap.getAttribute('data-offline-mode') === 'true';
            const col = getCollectionOfflineFacade();
            const st = col && typeof col.getState === 'function' ? col.getState(key, item.songs || []) : null;
            badgeWrap.innerHTML = buildMixOfflineBadgeMarkup(item.songs || [], {
                forceShow: isOffline || Boolean(st && (st.pinned || st.status === 'downloading'))
            });
        });
    }

    async function toggleMixDownload(playlistId) {
        if (!supportsOfflineDownloads()) return;
        const item = aiPlaylistsStore.get(playlistId);
        const col = getCollectionOfflineFacade();
        if (!item || !col) return;
        const key = item.offlineCollectionKey || getOfflineMixKey(item);
        const title = item.categoryTitle || item.title || 'Daily Mix';
        const songs = Array.isArray(item.songs) ? item.songs : [];
        const st = col.getState(key, songs);

        if (st.status === 'downloading') {
            col.cancel(key);
            if (window.ui?.showToast) ui.showToast(`Cancelled download for "${title}"`);
            updateMixOfflineControls(key);
            return;
        }
        if (st.pinned) {
            if (typeof ui !== 'undefined' && typeof ui.confirmAction === 'function') {
                const ok = await ui.confirmAction({
                    title: 'Remove Offline Download?',
                    message: `Remove offline download for "${title}"? Tracks used by other downloaded collections will be kept.`,
                    confirmLabel: 'Remove Download',
                    cancelLabel: 'Cancel',
                    destructive: true
                });
                if (!ok) return;
            }
            const res = await col.unpin(key, { removeUnreferenced: true });
            if (window.ui?.showToast) ui.showToast(`Removed offline download for "${title}" (${res.removedCount} track${res.removedCount === 1 ? '' : 's'} freed)`);
            updateMixOfflineControls(key);
            return;
        }
        if (!songs.length) return;
        if (window.ui?.showToast) ui.showToast(`Downloading "${title}" (0/${songs.length})...`);
        const res = await col.pinAndDownload(key, { type: 'mix', name: title, songs });
        if (res.cancelled) {
            if (window.ui?.showToast) ui.showToast(`Cancelled "${title}" (${res.completed}/${res.total} saved)`);
        } else if (res.failed > 0) {
            if (window.ui?.showToast) ui.showToast(`Downloaded ${res.completed}/${res.total} in "${title}" (${res.failed} failed)`, 'error');
        } else {
            if (window.ui?.showToast) ui.showToast(`Saved "${title}" for offline (${res.completed}/${res.total})`, 'success');
        }
        updateMixOfflineControls(key);
    }

    function cancelMixDownload(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        const col = getCollectionOfflineFacade();
        if (!item || !col) return;
        const key = item.offlineCollectionKey || getOfflineMixKey(item);
        const title = item.categoryTitle || item.title || 'Daily Mix';
        if (col.cancel(key)) {
            if (window.ui?.showToast) ui.showToast(`Cancelled download for "${title}"`);
            updateMixOfflineControls(key);
        }
    }

    async function retryMixDownload(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        const col = getCollectionOfflineFacade();
        if (!item || !col) return;
        const key = item.offlineCollectionKey || getOfflineMixKey(item);
        const title = item.categoryTitle || item.title || 'Daily Mix';
        const songs = Array.isArray(item.songs) ? item.songs : [];
        if (window.ui?.showToast) ui.showToast(`Retrying failed downloads for "${title}"...`);
        const res = await col.retryFailed(key, songs);
        if (res.failed > 0) {
            if (window.ui?.showToast) ui.showToast(`Downloaded ${res.completed}/${res.total} in "${title}" (${res.failed} failed)`, 'error');
        } else if (!res.cancelled) {
            if (window.ui?.showToast) ui.showToast(`Saved "${title}" for offline (${res.completed}/${res.total})`, 'success');
        }
        updateMixOfflineControls(key);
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

            const mixCollectionKey = getOfflineMixKey(playlist, pIdx);
            const offlineCount = validSongs.filter(isSongAvailableOffline).length;
            const colFacade = getCollectionOfflineFacade();
            const mixColState = colFacade && typeof colFacade.getState === 'function'
                ? colFacade.getState(mixCollectionKey, validSongs)
                : null;
            const offlineRowDimClass = (offline && offlineCount === 0) ? 'opacity-75' : '';
            const mixOfflineControlsHtml = supportsOfflineDownloads()
                ? `<span data-mix-offline-controls="${utils.escapeHtml(mixCollectionKey)}" data-playlist-id="${playlistId}" class="inline-flex items-center gap-1.5">${buildMixOfflineControlsMarkup(playlistId, mixCollectionKey, validSongs)}</span>`
                : '';
            const mixOfflineBadgeHtml = buildMixOfflineBadgeMarkup(validSongs, {
                forceShow: offline || Boolean(mixColState && (mixColState.pinned || mixColState.status === 'downloading'))
            });

            aiPlaylistsStore.set(playlistId, {
                ...playlist,
                songs: validSongs,
                offlineCollectionKey: mixCollectionKey
            });

            // Extract 4 genuine cover art images for the 2x2 collage (no fallback art)
            const collageArts = [];
            for (let c = 0; c < 4; c++) {
                const rawArt = validSongs[c % validSongs.length].img;
                collageArts.push((typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function') ? utils.getThumbArtUrl(rawArt) : rawArt);
            }

            // Render native D-Tunes song cards with progressive unblur & fade-in animation
            const songCardsHtml = validSongs.map(song => {
                let cardHtml = ui.createCard(song);
                cardHtml = cardHtml.replace(
                    'class="w-full h-full object-cover sc-art-img"',
                    'class="w-full h-full object-cover sc-art-img reveal-blur-img" data-reveal-card="1"'
                );
                cardHtml = cardHtml.replace(
                    /<div class="marquee-container w-full">/g,
                    '<div class="marquee-container w-full reveal-text">'
                );
                return cardHtml;
            }).join('');

            sectionsHtml += `
                <div class="mb-10 animate-fade-in" data-ai-mix="true">
                    <!-- Playlist Row Header: Title + Offline Status + Mix Controls -->
                    <div class="flex flex-wrap items-center justify-between gap-3 px-4 md:px-8 mb-4">
                        <div class="min-w-0 flex items-center gap-2.5 flex-wrap">
                            <h3 class="text-xl font-bold text-white tracking-tight flex items-center gap-2 truncate">
                                <span class="truncate">${utils.escapeHtml(playlist.categoryTitle || playlist.title)}</span>
                            </h3>
                            <span data-mix-offline-badge="${utils.escapeHtml(mixCollectionKey)}" data-playlist-id="${playlistId}" data-offline-mode="${offline ? 'true' : 'false'}">${mixOfflineBadgeHtml}</span>
                        </div>
                        <div class="flex items-center gap-2 shrink-0 flex-wrap">
                            ${mixOfflineControlsHtml}
                            <button type="button" data-action="aiHome.shareMix" data-arg="${playlistId}" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer bg-white/10 hover:bg-white/20 text-zinc-200 hover:text-white" title="Share this mix" aria-label="Share this mix">
                                <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
                            </button>
                            <button type="button" data-mix-feedback-btn="like" data-playlist-id="${playlistId}" aria-pressed="${mixLiked ? 'true' : 'false'}" data-action="aiHome.rateMix" data-arg="${playlistId}" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('like', mixLiked)}" title="Like this mix" aria-label="Like this mix">
                                <svg width="14" height="14" fill="${mixLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3"/></svg>
                            </button>
                            <button type="button" data-mix-feedback-btn="dislike" data-playlist-id="${playlistId}" aria-pressed="${mixDisliked ? 'true' : 'false'}" data-action="aiHome.openMixFeedback" data-arg="${playlistId}" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('dislike', mixDisliked)}" title="Dislike this mix" aria-label="Dislike this mix">
                                <svg width="14" height="14" fill="${mixDisliked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M10 15V19a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l-1.38 9a2 2 0 002 2.3zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3"/></svg>
                            </button>
                        </div>
                    </div>

                    <div class="relative group/track ${offlineRowDimClass}">
                        <div class="row-blur-left"></div>
                        <div class="horizontal-scroll px-4 md:px-8 gap-4">
                            <!-- 2x2 Collage Playlist Cover with Play & Add to Queue -->
                            <div class="scroll-card glass-panel p-3 rounded-2xl transition hover-pause group/cover relative flex flex-col w-40 flex-shrink-0 border border-white/10 hover:border-white/20 shadow-xl overflow-hidden">
                                <button type="button" class="dt-card-stretched-btn" data-action="aiHome.playEntirePlaylist" data-arg="${playlistId}" aria-label="Play ${utils.escapeHtml(playlist.title || 'Mix')}"></button>
                                <div class="relative aspect-square rounded-xl overflow-hidden mb-2.5 bg-black/60 shadow-md pointer-events-none">
                                    <div class="absolute inset-0 grid grid-cols-2 grid-rows-2">
                                        <img src="${collageArts[0]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" alt="" />
                                        <img src="${collageArts[1]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" alt="" />
                                        <img src="${collageArts[2]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" alt="" />
                                        <img src="${collageArts[3]}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" alt="" />
                                    </div>
                                    <div class="absolute inset-0 bg-gradient-to-br ${style.bg} ${style.blend} opacity-70 group-hover/cover:opacity-60 transition-opacity"></div>
                                    <div class="absolute inset-0 bg-black/25 backdrop-blur-[1px]"></div>
                                    <div class="absolute inset-0 p-2.5 flex flex-col ${style.textPos} z-10">
                                        <h4 class="text-white font-bold text-xs sm:text-sm uppercase leading-tight drop-shadow-md mt-auto">${utils.escapeHtml(playlist.title || 'Mix')}</h4>
                                    </div>
                                </div>
                                <div class="w-full min-w-0 flex-1 flex flex-col justify-between gap-2">
                                    <p class="text-[11px] text-zinc-400 font-medium truncate pointer-events-none">${offline && offlineCount === 0 ? 'Requires internet' : `${validSongs.length} Tracks`}</p>
                                    ${offline ? '' : `<div class="relative z-20 flex items-center gap-1.5">
                                        <button type="button" data-action="aiHome.playEntirePlaylist" data-arg="${playlistId}" data-stop="1" class="flex-1 py-1.5 px-2.5 rounded-full bg-[var(--accent-color)] text-black text-[11px] font-bold hover:brightness-110 active:scale-[0.97] transition flex items-center justify-center gap-1 cursor-pointer" title="Play Playlist">
                                            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                                            <span>Play</span>
                                        </button>
                                        <button type="button" data-action="aiHome.addPlaylistToQueue" data-arg="${playlistId}" data-stop="1" class="py-1.5 px-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold active:scale-95 transition flex items-center justify-center gap-1 cursor-pointer" title="Add all songs to queue" aria-label="Add to Queue">
                                            <svg width="11" height="11" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 4v16m8-8H4"/></svg>
                                            <span>Queue</span>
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
                        ${offline ? '' : `<button data-action="aiHome.renderAIHome" data-arg="true" title="Refresh Daily Mixes" aria-label="Refresh Daily Mixes" class="p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white transition hover:rotate-180 duration-500 shadow-md cursor-pointer">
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
        if (window.offlineMedia && typeof window.offlineMedia.listTracks === "function") {
            try {
                downloads = await window.offlineMedia.listTracks();
            } catch (e) {
                console.warn("[Offline] Could not read unified downloads:", e);
            }
        } else {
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
        }

        downloads.forEach(song => {
            if (window.songStore && songStore.set) songStore.set(String(song.id), song);
        });

        document.getElementById("section-trending")?.classList.add("hidden");
        document.getElementById("section-recent")?.classList.add("hidden");
        document.getElementById("home-filter-bar")?.classList.add("hidden");
        document.getElementById("section-quick-access")?.classList.add("hidden");
        document.getElementById("section-home-playlists")?.classList.add("hidden");
        document.getElementById("wrapped-2026-banner")?.classList.add("hidden");

        // Keep #offline-mode-banner and #section-downloaded-songs as the single
        // owner of offline Home banner + Downloaded Songs shelf (managed by desktop.js).
        if (typeof window.dtunesRenderDownloadedSongs === "function") {
            try { window.dtunesRenderDownloadedSongs(); } catch (_) {}
        }

        const cached = readDailyMixCache();
        const playlistSource = cached?.playlists || [];

        renderPlaylistView(container, playlistSource, {
            userId: cached?.userId || null,
            todayKey: cached?.dateKey || localDateKey(),
            expiresAt: cached?.expiresAt || null,
            offline: true,
            prependHtml: buildRecentlyPlayedShelf() + buildLibraryShelf() + buildCachedTrendingShelf(),
            description: cached
                ? "Downloaded mixes play offline. Other cached mixes require a connection."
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

        syncHomeLayoutForAuth(true);
        bindHomeDelegatedEvents();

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

        const renderMixesRetry = () => {
            if (typeof ui !== 'undefined' && typeof ui.renderInlineRetryState === 'function') {
                ui.renderInlineRetryState(container, {
                    title: 'Daily Mixes unavailable',
                    message: "We couldn't load your personalized Daily Mixes right now.",
                    buttonLabel: 'Retry Mixes',
                    onRetry: () => renderAIHome(true)
                });
            } else {
                container.innerHTML = '';
            }
        };

        try {
            let playlists = null;
            const supabase = window.dverse?.supabase;

            // 3. First check Supabase for today's saved mixes
            const effectiveForceRefresh = Boolean(forceRefresh || _pendingPostImportRefresh);
            if (!effectiveForceRefresh && supabase) {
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
                playlists = await fetchDailyMixesFromApi(userId, { forceRefresh: effectiveForceRefresh });

                if (!playlists || playlists.length === 0) {
                    const history = state.playHistory || [];
                    const liked = state.likedIds || [];
                    const lib = state.libraryIds || [];
                    const disliked = state.dislikedSongs || [];

                    const generated = await window.ai.generateCustomPlaylists(history, liked, lib, disliked, forceRefresh);
                    if (!generated || generated.length === 0) {
                        renderMixesRetry();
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
                    renderMixesRetry();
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
                renderMixesRetry();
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
            renderMixesRetry();
        } finally {
            _isRenderingAIHome = false;
        }
    }

    function playEntirePlaylist(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;

        if (player.playCollection) {
            player.playCollection(item.songs, 0, item.title || 'AI Mix', { clearUserQueue: true });
        } else {
            const firstSong = item.songs[0];
            const remaining = item.songs.slice(1);
            player.playDirect(firstSong);
            state.queue = [...remaining];
            state.idx = 0;
            state.shuffledOrder = [];
            state.shufflePointer = 0;
            if (window.ui && ui.renderQueue) ui.renderQueue();
        }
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
        if (window.ui && ui.renderPlaylists) ui.renderPlaylists();
        if (window.ui?.showToast) ui.showToast(`Saved "${name}" to your Library Playlists!`);
    }

    function getMixById(playlistId) {
        return aiPlaylistsStore.get(playlistId) || null;
    }

    function shareMix(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;
        if (window.shareManager && typeof window.shareManager.shareDailyMix === 'function') {
            window.shareManager.shareDailyMix(item);
        }
    }

    // Load Trending Hits
    async function loadTrendingHits() {
        const grid = document.getElementById('trending-grid');
        const section = document.getElementById('section-trending');
        if (!grid) return;

        const paint = (songs) => {
            const list = Array.isArray(songs) ? songs : [];
            const collectionKey = (typeof ui !== 'undefined' && typeof ui.registerCollectionContext === 'function')
                ? ui.registerCollectionContext('home:trending', list, 'Trending Right Now')
                : 'home:trending';
            grid.innerHTML = list.map((s, index) => ui.createCard(s, { key: collectionKey, index })).join('');
            const activeFilter = getHomeFilter();
            if (section && (activeFilter === 'all' || activeFilter === 'music')) {
                section.classList.remove('hidden');
            }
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

        const renderTrendingRetry = () => {
            if (typeof ui !== 'undefined' && typeof ui.renderInlineRetryState === 'function') {
                ui.renderInlineRetryState(grid, {
                    title: 'Trending Right Now unavailable',
                    message: "We couldn't load trending songs right now. Check your connection and try again.",
                    buttonLabel: 'Retry',
                    onRetry: () => loadTrendingHits()
                });
            } else {
                grid.innerHTML = '<p class="text-neutral-500 pl-8 text-xs">Trending hits temporarily unavailable.</p>';
            }
        };

        try {
            let songs = [];
            let isFallback = false;
            if (window.jiosaavnAPI && jiosaavnAPI.getTrending) {
                songs = await jiosaavnAPI.getTrending(20);
                if (songs && songs._trendingMeta && (songs._trendingMeta.source === 'fallback' || songs._trendingMeta.curated === false)) {
                    isFallback = true;
                }
            }
            if (!songs || songs.length === 0) {
                if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                    songs = await jiosaavnAPI.searchSongs('Top Global Hits', 16);
                    isFallback = true;
                }
            }
            if (songs && songs.length > 0) {
                writeTrendingCache(songs, { source: isFallback ? 'fallback' : 'curated' });
                paint(songs);
            } else if (!cached?.songs?.length) {
                renderTrendingRetry();
            }
        } catch (e) {
            console.warn("[Trending] Error loading trending hits:", e);
            if (isOfflineMode()) {
                grid.innerHTML = '';
                return;
            }
            let recovered = false;
            if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                try {
                    const fallback = await jiosaavnAPI.searchSongs('Top Hits', 16);
                    if (fallback && fallback.length) {
                        writeTrendingCache(fallback, { source: 'fallback' });
                        paint(fallback);
                        recovered = true;
                    }
                } catch (err) {}
            }
            if (!recovered && !cached?.songs?.length) {
                renderTrendingRetry();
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
            grid.innerHTML = '';
            renderQuickAccessGrid();
            return;
        }

        const deduped = utils.deduplicateSongs(state.playHistory).slice(0, 16);
        const collectionKey = (typeof ui !== 'undefined' && typeof ui.registerCollectionContext === 'function')
            ? ui.registerCollectionContext('home:recent', deduped, 'Recently Played')
            : 'home:recent';
        grid.innerHTML = deduped.map((s, index) => ui.createCard(s, { key: collectionKey, index })).join('');
        const activeFilter = getHomeFilter();
        if (activeFilter === 'all' || activeFilter === 'music') {
            section.classList.remove('hidden');
        } else {
            section.classList.add('hidden');
        }
        renderQuickAccessGrid();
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
        getMixById,
        shareMix,
        loadTrendingHits,
        loadRecentlyPlayed,
        renderQuickAccessGrid,
        syncQuickAccessPlayState,
        updateHomeImportStrip,
        dismissHomeImportStrip,
        playHomeShelfAll,
        openHomeShelfAll,
        setHomeFilter,
        getHomeFilter,
        applyHomeFilter,
        syncHomeLayoutForAuth,
        supportsOfflineDownloads,
        bindHomeDelegatedEvents,
        searchTrackData,
        rateMix,
        openMixFeedback,
        submitMixFeedback,
        getMixRating,
        refreshDailyMixesFromCloud,
        clearDailyMixCache,
        invalidateDailyMixesForTasteChange,
        loadYourMix,
        toggleMixDownload,
        cancelMixDownload,
        retryMixDownload,
        updateMixOfflineControls,
        getOfflineMixKey
    };

    const colFacadeForEvents = getCollectionOfflineFacade();
    if (colFacadeForEvents && typeof colFacadeForEvents.onChange === 'function') {
        colFacadeForEvents.onChange((changedKey) => {
            if (!changedKey || String(changedKey).startsWith('mix:')) {
                updateMixOfflineControls(changedKey || null);
            }
        });
    }
    if (window.offlineMedia && typeof window.offlineMedia.onChange === 'function') {
        window.offlineMedia.onChange(() => {
            updateMixOfflineControls();
        });
    }

    // Override homeView cleanly
    if (typeof homeView !== 'undefined') {
        homeView.renderRecentlyPlayed = () => {
            loadRecentlyPlayed();
        };

        homeView.init = async () => {
            if (typeof stripTouchHoverClasses === 'function') stripTouchHoverClasses();
            if (ui.updateProfileUI) ui.updateProfileUI();

            const audioQualitySelect = document.getElementById('setting-audio-quality');
            if (audioQualitySelect) audioQualitySelect.value = state.quality || 'high';
            if (ui.syncAutoplayToggles) ui.syncAutoplayToggles();
            if (ui.syncReducedMotionToggles) ui.syncReducedMotionToggles();
            if (ui.syncKeyboardShortcutsToggles) ui.syncKeyboardShortcutsToggles();

            if (ui.renderEqualizerSettings) ui.renderEqualizerSettings();
            if (ui.renderPlaylists) ui.renderPlaylists();
            if (ui.renderLibraryLists) ui.renderLibraryLists();

            bindHomeDelegatedEvents();
            renderQuickAccessGrid();
            applyHomeFilter();

            // 1. Render Daily Mixes
            renderAIHome();

            // 2. Render Trending Songs
            loadTrendingHits();

            // 3. Render Recently Played
            loadRecentlyPlayed();

            if (window.updateMarquees) updateMarquees();
            if (window.setupShelfNavButtons) setupShelfNavButtons();
        };

        const toAutoplayAppTrack = (track) => {
            if (!track || typeof track !== 'object') return null;
            const converted = (window.recommendationClient && typeof window.recommendationClient.toAppSong === 'function')
                ? window.recommendationClient.toAppSong(track)
                : track;
            if (!converted || !(converted.id || converted.saavn_id)) return null;
            return {
                ...converted,
                id: String(converted.id || converted.saavn_id),
                saavn_id: String(converted.saavn_id || converted.id),
                name: converted.name || converted.title || track.name || track.title || 'Unknown',
                title: converted.title || converted.name || track.title || track.name || 'Unknown',
                artist: converted.artist || converted.primary_artists || track.artist || track.primary_artists || 'Unknown',
                primary_artists: converted.primary_artists || converted.artist || track.primary_artists || track.artist || 'Unknown',
                url: converted.url || track.url || '',
                img: converted.img || converted.artwork_url || track.img || track.artwork_url || ''
            };
        };

        const normalizeCandidateTitle = (val) => String(val || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

        const getTrackId = (t) => {
            if (!t) return '';
            if (typeof t === 'string') return t;
            return String(t.id || t.saavn_id || t.saavnId || '');
        };

        const tracksMatch = (a, b) => {
            if (!a || !b) return false;
            const idA = getTrackId(a);
            const idB = getTrackId(b);
            if (idA && idB && idA === idB) return true;
            if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                return utils.areDuplicateTracks(a, b);
            }
            const titleA = normalizeCandidateTitle(a.name || a.title);
            const titleB = normalizeCandidateTitle(b.name || b.title);
            return Boolean(titleA && titleB && titleA === titleB);
        };

        const collectCachedDailyMixTracks = () => {
            const cached = readDailyMixCache();
            if (!cached || !Array.isArray(cached.playlists) || cached.playlists.length === 0) return [];
            const buckets = cached.playlists
                .map((pl) => (Array.isArray(pl?.songs) ? pl.songs : []))
                .filter((songs) => songs.length > 0);
            if (buckets.length === 0) return [];
            const interleaved = [];
            const maxLen = Math.max(...buckets.map((b) => b.length));
            for (let i = 0; i < maxLen; i++) {
                for (let b = 0; b < buckets.length; b++) {
                    if (buckets[b][i]) interleaved.push(buckets[b][i]);
                }
            }
            return interleaved;
        };

        const deduplicateCandidates = (list) => {
            const cleaned = (Array.isArray(list) ? list : []).filter(Boolean);
            if (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                return utils.deduplicateSongs(cleaned);
            }
            const seenIds = new Set();
            const out = [];
            for (const item of cleaned) {
                const id = getTrackId(item);
                if (id && seenIds.has(id)) continue;
                if (out.some((existing) => tracksMatch(existing, item))) continue;
                if (id) seenIds.add(id);
                out.push(item);
            }
            return out;
        };

        // Unified Autoplay candidate fetcher: blends cached Daily Mixes with /api/music/autoplay,
        // without artist-hits fallback or Preferred Language filtering.
        homeView.fetchAutoplayCandidates = async (options = {}) => {
            const offline = isOfflineMode() || (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline());
            if (offline) return [];

            const seedTrack = options.seedTrack || state.currentTrack || (state.playHistory && state.playHistory[0]);
            if (!seedTrack) return [];

            const trackTitle = seedTrack.name || seedTrack.title || '';
            const trackArtist = seedTrack.artist || seedTrack.primary_artists || '';
            if (!trackTitle) return [];

            const limit = Math.max(1, Math.min(20, Number(options.limit) || 8));
            const disliked = Array.isArray(state.dislikedSongs) ? state.dislikedSongs : [];
            const recentHistory = Array.isArray(state.playHistory) ? state.playHistory.slice(0, 50) : [];
            const existingQueue = Array.isArray(state.queue) ? state.queue : [];
            const existingUserQueue = Array.isArray(state.userQueue) ? state.userQueue : [];
            const existingAutoplayQueue = Array.isArray(state.autoplayQueue) ? state.autoplayQueue : [];

            const dislikedIds = new Set(disliked.map(getTrackId).filter(Boolean));
            const dislikedTitles = new Set(
                disliked
                    .map((d) => normalizeCandidateTitle(typeof d === 'object' ? (d.name || d.title) : d))
                    .filter(Boolean)
            );
            const dislikedObjects = disliked.filter((d) => d && typeof d === 'object');
            const exclusionPool = [
                seedTrack,
                ...existingQueue,
                ...existingUserQueue,
                ...existingAutoplayQueue,
                ...recentHistory
            ].filter(Boolean);

            const hasTrackMatchIndex = typeof utils !== 'undefined' && typeof utils.createTrackMatchIndex === 'function';
            const exclusionIndex = hasTrackMatchIndex
                ? utils.createTrackMatchIndex([...dislikedObjects, ...exclusionPool])
                : null;
            const fallbackExclusionIds = hasTrackMatchIndex
                ? null
                : new Set(exclusionPool.map(getTrackId).filter(Boolean));
            const fallbackExclusionTitles = hasTrackMatchIndex
                ? null
                : new Set(
                    [...dislikedObjects, ...exclusionPool]
                        .map((t) => normalizeCandidateTitle(t.name || t.title))
                        .filter(Boolean)
                );

            const isExcluded = (candidate) => {
                if (!candidate) return true;
                const cid = getTrackId(candidate);
                if (!cid) return true;
                if (dislikedIds.has(cid)) return true;
                const cTitle = normalizeCandidateTitle(candidate.name || candidate.title);
                if (cTitle && dislikedTitles.has(cTitle)) return true;
                if (exclusionIndex) {
                    return exclusionIndex.hasMatch(candidate);
                }
                if (fallbackExclusionIds.has(cid)) return true;
                if (cTitle && fallbackExclusionTitles.has(cTitle)) return true;
                return false;
            };

            const dailyMixRaw = collectCachedDailyMixTracks()
                .map(toAutoplayAppTrack)
                .filter((track) => track && !isExcluded(track));

            let serverRaw = [];
            try {
                if (window.ai && typeof window.ai.fetchServerAutoplay === 'function') {
                    const serverFetched = await window.ai.fetchServerAutoplay({
                        seedSongId: seedTrack.saavn_id || seedTrack.id,
                        seedTitle: trackTitle,
                        seedArtist: trackArtist,
                        limit,
                        currentQueueIds: [...existingQueue, ...existingUserQueue, ...existingAutoplayQueue],
                        excludedSongIds: [
                            ...disliked.map(getTrackId),
                            ...recentHistory.map(getTrackId)
                        ].filter(Boolean),
                        negativeTitles: disliked.map((d) => (typeof d === 'object' ? (d.name || d.title) : d)).filter(Boolean),
                        sessionHistory: recentHistory.slice(0, 20)
                    }) || [];
                    if (Array.isArray(serverFetched) && serverFetched.length > 0) {
                        const hydratedServer = await hydrateApiSongs(serverFetched);
                        serverRaw = hydratedServer
                            .map(toAutoplayAppTrack)
                            .filter((track) => track && !isExcluded(track));
                    }
                }
            } catch (e) {
                console.warn("[Autoplay] Server fetch failed:", e);
            }

            // Blend cached Daily Mix tracks and server recommendations (interleaved for variety)
            const blended = [];
            const maxBlendLen = Math.max(serverRaw.length, dailyMixRaw.length);
            for (let i = 0; i < maxBlendLen; i++) {
                if (serverRaw[i]) blended.push(serverRaw[i]);
                if (dailyMixRaw[i]) blended.push(dailyMixRaw[i]);
            }

            let candidates = deduplicateCandidates(blended);

            // Fallback to generateQueueAutoplay ONLY when both Daily Mixes and /api/music/autoplay return no candidates
            if (candidates.length === 0 && window.ai && typeof window.ai.generateQueueAutoplay === 'function') {
                try {
                    const fallbackRaw = await window.ai.generateQueueAutoplay(trackTitle, trackArtist, limit, disliked) || [];
                    if (Array.isArray(fallbackRaw) && fallbackRaw.length > 0) {
                        const hydratedFallback = await hydrateApiSongs(fallbackRaw);
                        candidates = deduplicateCandidates(
                            hydratedFallback.map(toAutoplayAppTrack).filter((track) => track && !isExcluded(track))
                        );
                    }
                } catch (e) {
                    console.warn("[Autoplay] Fallback generation failed:", e);
                }
            }

            return candidates.slice(0, limit);
        };

        // Continuous Autoplay (populates isolated state.autoplayQueue buffer)
        homeView.autoplayNextIntelligentTracks = async (options = {}) => {
            if (state.autoplayEnabled === false) return false;
            const offline = isOfflineMode() || (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline());
            if (offline) return false;

            const silent = Boolean(options.silent);
            if (!silent && window.ui?.showToast) ui.showToast("Autoplay: Finding next tracks...");

            try {
                const candidates = await homeView.fetchAutoplayCandidates(options);
                if (state.autoplayEnabled === false) return false;
                if (candidates.length > 0) {
                    if (!Array.isArray(state.autoplayQueue)) state.autoplayQueue = [];
                    const fresh = candidates.filter((track) =>
                        !state.autoplayQueue.some((existing) => tracksMatch(existing, track))
                    );
                    if (fresh.length > 0) {
                        state.autoplayQueue.push(...fresh);
                        if (window.ui && ui.renderQueue) ui.renderQueue();
                        if (!silent && window.ui?.showToast) ui.showToast(`Autoplay: Queued ${fresh.length} upcoming tracks`);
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
            if (!offline) {
                if (window.cloudLibrary && typeof window.cloudLibrary.handleReconnect === 'function') {
                    try { await window.cloudLibrary.handleReconnect(); } catch (_) {}
                } else if (window.cloudLibrary?.init) {
                    try { await window.cloudLibrary.init(); } catch (_) {}
                }
            }
            await renderAIHome();
            renderQuickAccessGrid();
            applyHomeFilter();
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

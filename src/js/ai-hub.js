(function () {
    const COVER_STYLES = [
        { bg: "from-purple-900 to-black", blend: "mix-blend-overlay", textPos: "justify-end items-start", accent: "#a855f7", tag: "DAILY MIX" },
        { bg: "from-emerald-800 to-gray-900", blend: "mix-blend-luminosity", textPos: "justify-end items-start", accent: "#34d399", tag: "MIX" },
        { bg: "from-orange-600 to-red-900", blend: "mix-blend-multiply", textPos: "justify-end items-start", accent: "#fb923c", tag: "DISCOVER" },
        { bg: "from-blue-700 to-cyan-900", blend: "mix-blend-color-burn", textPos: "justify-end items-start", accent: "#38bdf8", tag: "CHILL" },
        { bg: "from-pink-600 to-purple-900", blend: "mix-blend-hard-light", textPos: "justify-end items-start", accent: "#f472b6", tag: "MOOD" },
        { bg: "from-zinc-700 to-black", blend: "mix-blend-exclusion", textPos: "justify-end items-start", accent: "#d4ff00", tag: "YOUR MIX" },
        { bg: "from-rose-800 to-indigo-900", blend: "mix-blend-color-dodge", textPos: "justify-end items-start", accent: "#fb7185", tag: "FEATURED" }
    ];

    function safeEscapeHtml(value) {
        if (typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function') {
            return utils.escapeHtml(value);
        }
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function safeEscapeJs(value) {
        if (typeof utils !== 'undefined' && typeof utils.escapeJs === 'function') {
            return utils.escapeJs(value);
        }
        return String(value ?? '')
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/"/g, '\\"')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n');
    }

    function safeSanitizeImg(rawArt, useThumb = false) {
        const fallback = (typeof FALLBACK_ART !== 'undefined' && FALLBACK_ART) ? FALLBACK_ART : 'DTunes.svg';
        if (!rawArt || typeof rawArt !== 'string') return fallback;
        const sized = (useThumb && typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function')
            ? utils.getThumbArtUrl(rawArt)
            : rawArt;
        if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') {
            return utils.sanitizeImageUrl(sized);
        }
        if (typeof sanitizeImageUrl === 'function') {
            return sanitizeImageUrl(sized);
        }
        return /^https?:\/\//i.test(sized) ? sized : fallback;
    }

    function getGreetingText() {
        const hour = new Date().getHours();
        let base = 'Good evening';
        if (hour < 12) base = 'Good morning';
        else if (hour < 17) base = 'Good afternoon';
        try {
            const meta = window.cloudLibrary?.session?.user?.user_metadata || {};
            const fullName = meta.full_name || meta.name || '';
            const firstName = String(fullName).trim().split(/\s+/)[0];
            if (firstName && firstName.length <= 20) {
                return `${base}, ${firstName}`;
            }
        } catch (_) {}
        return base;
    }

    function extractArtistPreview(songs, maxCount = 3) {
        const names = [];
        const seen = new Set();
        for (const s of (songs || [])) {
            const raw = String(s?.artist || s?.primary_artists || '').split(',')[0].trim();
            if (!raw || /^unknown/i.test(raw)) continue;
            const key = raw.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            names.push(raw);
            if (names.length >= maxCount) break;
        }
        if (names.length === 0) return '';
        return names.length >= maxCount ? `${names.join(', ')} and more` : names.join(', ');
    }

    function extractUniqueArtists(hydratedMixes, maxCount = 10) {
        const artists = [];
        const seen = new Set();
        const pushArtist = (name, img, id = '', subtitle = 'Artist') => {
            const cleanName = String(name || '').trim();
            if (!cleanName || /^unknown/i.test(cleanName)) return;
            const key = cleanName.toLowerCase();
            if (seen.has(key)) return;
            const validImg = img && typeof img === 'string' && img.startsWith('http') && !img.includes('DTunes.svg');
            if (!validImg) return;
            seen.add(key);
            artists.push({
                id: id ? String(id) : '',
                name: cleanName,
                img: safeSanitizeImg(img, true),
                subtitle
            });
        };

        // 1. Liked artists first
        if (Array.isArray(state.likedArtists)) {
            for (const a of state.likedArtists) {
                if (artists.length >= maxCount) break;
                if (a && a.name) pushArtist(a.name, a.img, a.id || '', 'Following');
            }
        }

        // 2. Top played artists matched with artwork from history or mixes
        const artByArtist = new Map();
        const allPoolSongs = [
            ...(Array.isArray(state.playHistory) ? state.playHistory : []),
            ...hydratedMixes.flatMap(m => m.validSongs || [])
        ];
        for (const s of allPoolSongs) {
            const primary = String(s?.artist || s?.primary_artists || '').split(',')[0].trim();
            if (primary && !artByArtist.has(primary.toLowerCase()) && s?.img && String(s.img).startsWith('http')) {
                artByArtist.set(primary.toLowerCase(), s.img);
            }
        }

        if (state.artistPlayCounts && typeof state.artistPlayCounts === 'object') {
            const sorted = Object.entries(state.artistPlayCounts)
                .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0));
            for (const [name] of sorted) {
                if (artists.length >= maxCount) break;
                const primary = String(name).split(',')[0].trim();
                const img = artByArtist.get(primary.toLowerCase());
                if (img) pushArtist(primary, img, '', 'In your rotation');
            }
        }

        // 3. Fill from hydrated mixes so every signed-in listener gets a rich artist shelf
        for (const mix of hydratedMixes) {
            for (const song of (mix.validSongs || [])) {
                if (artists.length >= maxCount) break;
                const primary = String(song.artist || song.primary_artists || '').split(',')[0].trim();
                pushArtist(primary, song.img, song.artistId || '', 'Artist');
            }
            if (artists.length >= maxCount) break;
        }

        return artists;
    }

    function extractReleaseItems(hydratedMixes, maxCount = 10) {
        const items = [];
        const seenAlbum = new Set();
        const seenImg = new Set();
        const pool = [
            ...hydratedMixes.slice(1).flatMap(m => m.validSongs || []),
            ...(hydratedMixes[0]?.validSongs || []),
            ...(Array.isArray(state.playHistory) ? state.playHistory.slice(0, 12) : [])
        ];

        for (const song of pool) {
            if (items.length >= maxCount) break;
            if (!song || !song.img || !String(song.img).startsWith('http') || String(song.img).includes('DTunes.svg')) continue;
            const rawAlbum = typeof song.album === 'object' ? (song.album?.name || '') : (song.album || '');
            const title = String(rawAlbum || song.name || song.title || '').trim();
            if (!title) continue;
            const albumKey = title.toLowerCase();
            const imgKey = String(song.img).trim();
            if (seenAlbum.has(albumKey) || seenImg.has(imgKey)) continue;
            seenAlbum.add(albumKey);
            seenImg.add(imgKey);

            const storeId = (window.songStore && typeof window.songStore.add === 'function')
                ? window.songStore.add(song)
                : '';
            const albumId = song.albumId || (typeof song.album === 'object' ? song.album?.id : '') || '';
            items.push({
                storeId: storeId || '',
                albumId: albumId ? String(albumId) : '',
                title,
                artist: String(song.artist || song.primary_artists || 'Artist').split(',')[0].trim(),
                img: safeSanitizeImg(song.img, false),
                badge: rawAlbum && rawAlbum.toLowerCase() !== String(song.name || '').toLowerCase() ? 'Album' : 'Single',
                year: song.year ? String(song.year) : ''
            });
        }

        return items;
    }

    function buildCollageMarkup(arts, sizeClass = 'w-full h-full') {
        return `
            <div class="${sizeClass} grid grid-cols-2 grid-rows-2">
                <img src="${arts[0]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                <img src="${arts[1]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                <img src="${arts[2]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                <img src="${arts[3]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
            </div>
        `;
    }

    const searchCache = new Map();

    let _lastRenderedUserId = null;
    let _lastRenderedDateKey = null;
    let _lastRenderedLanguage = null;
    let _isRenderingAIHome = false;
    let _guestRenderPromise = null;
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

    const isIOSDevice = () => {
        if (typeof window !== "undefined" && typeof window.__dtunesIsIOS === "function") {
            return Boolean(window.__dtunesIsIOS());
        }
        if (typeof navigator === "undefined" || !navigator) return false;
        const ua = navigator.userAgent || "";
        const platform = navigator.platform || "";
        const maxTouch = Number(navigator.maxTouchPoints) || 0;
        return (/iPad|iPhone|iPod/i.test(ua) && !(typeof window !== "undefined" && window.MSStream)) ||
            (platform === "MacIntel" && maxTouch > 1);
    };

    const isOfflineMode = () => {
        try {
            // Offline mode is active ONLY on Windows native wrapper and iOS (or explicit test hooks)
            const isDesktop = isDesktopApp();
            const isIOS = isIOSDevice();
            if (isDesktop) {
                // desktop offline mode active
            } else if (isIOS) {
                // iOS offline mode active
            } else if (typeof window !== "undefined" && typeof window.__dtunesSupportsOffline === "function" && !window.__dtunesSupportsOffline()) {
                return false;
            } else if (typeof window === "undefined" || typeof window.__dtunesIsOffline !== "function") {
                return false;
            }
            if (typeof window !== "undefined" && typeof window.__dtunesIsOffline === "function") {
                return window.__dtunesIsOffline();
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

    function isPlayableStreamUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const trimmed = url.trim();
        return trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/api/catalog/stream-proxy?');
    }

    function isPlayableApiSong(song) {
        return Boolean(song && isPlayableStreamUrl(song.url) &&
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

    // Render skeleton layout mirroring the varied Home feed (shortcuts + mix cards + track shelf)
    function renderSkeletons(container) {
        const shortcutSkeletons = Array(6).fill(`
            <div class="home-shortcut-tile h-14 md:h-16 rounded-xl bg-white/[0.04] border border-white/10 flex items-center gap-3 overflow-hidden animate-pulse">
                <div class="w-14 h-14 md:w-16 md:h-16 bg-white/10 flex-shrink-0"></div>
                <div class="flex-1 pr-3">
                    <div class="h-3.5 w-3/4 bg-white/10 rounded mb-1.5"></div>
                    <div class="h-2.5 w-1/3 bg-white/5 rounded"></div>
                </div>
            </div>
        `).join('');

        const mixCardSkeletons = Array(5).fill(`
            <div class="home-mix-card flex-shrink-0 rounded-2xl bg-white/[0.04] border border-white/10 p-3 animate-pulse">
                <div class="aspect-square rounded-xl bg-white/10 mb-3"></div>
                <div class="h-3.5 w-4/5 bg-white/10 rounded mb-2"></div>
                <div class="h-2.5 w-3/5 bg-white/5 rounded"></div>
            </div>
        `).join('');

        const trackSkeletons = Array(6).fill(`
            <div class="scroll-card glass-panel p-3 rounded-xl flex flex-col w-40 flex-shrink-0 animate-pulse">
                <div class="aspect-square rounded-lg bg-white/10 mb-3"></div>
                <div class="h-3.5 w-3/4 bg-white/10 rounded mb-2"></div>
                <div class="h-2.5 w-1/2 bg-white/5 rounded"></div>
            </div>
        `).join('');

        container.innerHTML = `
            <div class="pt-1 animate-fade-in">
                <div class="px-4 md:px-8 mb-8">
                    <div class="h-7 w-52 bg-white/10 rounded-lg animate-pulse mb-4"></div>
                    <div class="home-shortcuts-grid">
                        ${shortcutSkeletons}
                    </div>
                </div>

                <div class="mb-10">
                    <div class="px-4 md:px-8 mb-4">
                        <div class="h-2.5 w-24 bg-white/10 rounded animate-pulse mb-2"></div>
                        <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                        <p class="text-xs md:text-sm text-neutral-400 mt-1">Playlists personalized to your taste and favorites, updated daily.</p>
                    </div>
                    <div class="horizontal-scroll px-4 md:px-8 gap-4">
                        ${mixCardSkeletons}
                    </div>
                </div>

                <div class="mb-10">
                    <div class="px-4 md:px-8 mb-4">
                        <div class="h-5 w-44 bg-white/10 rounded animate-pulse mb-2"></div>
                        <div class="h-3 w-64 bg-white/5 rounded animate-pulse"></div>
                    </div>
                    <div class="horizontal-scroll px-4 md:px-8 gap-4">
                        ${trackSkeletons}
                    </div>
                </div>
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

    function buildGuestSignInStripHtml() {
        return `
            <div class="animate-fade-in px-4 md:px-8 mb-8">
                <div data-daily-mixes-signin-strip="true" class="flex flex-col items-start justify-between gap-3.5 rounded-2xl border border-white/10 bg-[#121212]/90 backdrop-blur-md px-5 py-3.5 sm:flex-row sm:items-center sm:gap-4 md:px-6 md:py-4">
                    <div class="flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0">
                        <span class="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-neutral-300 shrink-0">
                            DAILY MIXES
                        </span>
                        <p class="text-xs sm:text-sm text-neutral-300 leading-snug">
                            <span class="font-semibold text-white">Your Music, Tailored For You</span>
                            <span class="mx-1.5 text-neutral-500">&mdash;</span>
                            <span class="text-neutral-400">Sign in to personalize daily mixes to your taste and sync your library across devices.</span>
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
        `;
    }

    function dedupePlayableGuestSongs(list) {
        const valid = (Array.isArray(list) ? list : []).filter(isPlayableApiSong);
        if (valid.length === 0) return [];
        const preDeduped = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
            ? utils.deduplicateSongs(valid, { deprioritizeCompilations: true })
            : valid;
        const out = [];
        const seen = new Set();
        for (const song of preDeduped) {
            const idKey = String(song.id || song.saavn_id || '').trim();
            const titleKey = `${String(song.name || song.title || '').trim().toLowerCase()}::${String(song.artist || song.primary_artists || '').split(',')[0].trim().toLowerCase()}`;
            if ((idKey && seen.has(`id:${idKey}`)) || (titleKey !== '::' && seen.has(`t:${titleKey}`))) continue;
            if (idKey) seen.add(`id:${idKey}`);
            if (titleKey !== '::') seen.add(`t:${titleKey}`);
            out.push(song);
        }
        return out;
    }

    function collectLocalGuestTasteSongs() {
        const raw = [];
        const pushItem = (item) => {
            const song = resolveTasteSong(item);
            if (isPlayableApiSong(song)) raw.push(song);
        };
        (Array.isArray(state.likedIds) ? state.likedIds : []).forEach(pushItem);
        (Array.isArray(state.playHistory) ? state.playHistory : []).forEach(pushItem);
        (Array.isArray(state.libraryIds) ? state.libraryIds : []).forEach(pushItem);
        if (state.playlists && typeof state.playlists === 'object') {
            Object.values(state.playlists).forEach((plSongs) => {
                if (Array.isArray(plSongs)) plSongs.forEach(pushItem);
            });
        }
        return dedupePlayableGuestSongs(raw);
    }

    async function buildGuestMixes(activeLanguage = '') {
        const tasteSongs = collectLocalGuestTasteSongs();
        const cachedTrending = readTrendingCache();
        let catalogSongs = dedupePlayableGuestSongs(cachedTrending?.songs || []);

        const api = (typeof window !== 'undefined' && window.jiosaavnAPI) ? window.jiosaavnAPI : jiosaavnAPI;
        if (catalogSongs.length < 16 && api && typeof api.getTrending === 'function') {
            try {
                const fetched = await api.getTrending(30);
                const cleanFetched = dedupePlayableGuestSongs(fetched);
                if (cleanFetched.length > 0) {
                    writeTrendingCache(cleanFetched);
                    catalogSongs = dedupePlayableGuestSongs([...catalogSongs, ...cleanFetched]);
                }
            } catch (_) {}
        }

        if ((activeLanguage || catalogSongs.length < 12) && api && typeof api.searchSongs === 'function') {
            const searchQuery = activeLanguage ? `${activeLanguage} top hits` : 'Top Hits 2026';
            try {
                const searched = await api.searchSongs(searchQuery, 16);
                const cleanSearched = dedupePlayableGuestSongs(searched);
                if (cleanSearched.length > 0) {
                    catalogSongs = dedupePlayableGuestSongs([...catalogSongs, ...cleanSearched]);
                }
            } catch (_) {}
        }

        if (catalogSongs.length < 8 && api && typeof api.searchSongs === 'function') {
            try {
                const chillSearched = await api.searchSongs('Chill Acoustic Pop Hits', 12);
                const cleanChill = dedupePlayableGuestSongs(chillSearched);
                if (cleanChill.length > 0) {
                    catalogSongs = dedupePlayableGuestSongs([...catalogSongs, ...cleanChill]);
                }
            } catch (_) {}
        }

        const allSongs = dedupePlayableGuestSongs([...tasteSongs, ...catalogSongs]);
        if (allSongs.length < 2) return [];

        const mixes = [];
        if (tasteSongs.length >= 2) {
            const guestTastePool = dedupePlayableGuestSongs([...tasteSongs, ...catalogSongs]).slice(0, 8);
            mixes.push({
                key: 'guest-mix',
                categoryTitle: 'Picked From Your Plays',
                title: 'Picked From Your Plays',
                description: 'Built from your recent plays and favorites on this device.',
                styleIndex: 5,
                songs: guestTastePool,
                isGuestMix: true
            });
        }

        const pool = catalogSongs.length >= 2 ? catalogSongs : allSongs;
        const langLabel = activeLanguage
            ? `${activeLanguage.charAt(0).toUpperCase()}${activeLanguage.slice(1)} `
            : '';
        const templates = [
            {
                key: 'daily-mix-1',
                categoryTitle: `${langLabel}Top Hits Radar`,
                title: `${langLabel}Top Hits Radar`,
                description: "Today's biggest chart-toppers and crowd favorites.",
                styleIndex: 0
            },
            {
                key: 'discover-weekly',
                categoryTitle: 'Fresh Finds',
                title: 'Fresh Finds',
                description: 'Standout tracks and rising favorites worth your queue.',
                styleIndex: 2
            },
            {
                key: 'chill-vibes',
                categoryTitle: 'Velvet & Chill',
                title: 'Velvet & Chill',
                description: 'Smooth melodies and laid-back rhythms for any hour.',
                styleIndex: 3
            },
            {
                key: 'upbeat-pulse',
                categoryTitle: 'High Energy Rotation',
                title: 'High Energy Rotation',
                description: 'Feel-good anthems and driving beats to keep you moving.',
                styleIndex: 1
            }
        ];

        if (pool.length >= 8) {
            const mixCount = Math.min(templates.length, Math.floor(pool.length / 2));
            const buckets = Array.from({ length: mixCount }, () => []);
            pool.slice(0, mixCount * 8).forEach((song, idx) => {
                buckets[idx % mixCount].push(song);
            });
            for (let i = 0; i < mixCount; i++) {
                if (buckets[i].length >= 2) {
                    mixes.push({
                        ...templates[i],
                        songs: buckets[i],
                        isGuestMix: true
                    });
                }
            }
        } else {
            const primarySongs = pool.slice(0, Math.min(6, pool.length));
            mixes.push({
                ...templates[0],
                songs: primarySongs,
                isGuestMix: true
            });
            if (pool.length >= 4) {
                const secondarySongs = [...pool.slice(Math.floor(pool.length / 2)), ...pool.slice(0, Math.floor(pool.length / 2))].slice(0, 6);
                mixes.push({
                    ...templates[1],
                    songs: secondarySongs,
                    isGuestMix: true
                });
            }
        }

        return mixes;
    }

    function buildGuestEmptyFallbackHtml() {
        return `
            <section class="px-4 md:px-8 mb-10 animate-fade-in" data-home-section="guest-fallback">
                <div class="flex items-end justify-between gap-3 mb-4">
                    <div class="min-w-0">
                        <span class="home-section-eyebrow">CURATED DAILY</span>
                        <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight">${safeEscapeHtml(getGreetingText())}</h2>
                    </div>
                    <button type="button" onclick="window.aiHome.renderAIHome(true)" title="Refresh Home Recommendations" aria-label="Refresh Home Recommendations" class="p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white/[0.08] hover:bg-white/[0.16] border border-white/10 text-white transition hover:rotate-180 duration-500 shadow-md cursor-pointer flex-shrink-0">
                        <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                    </button>
                </div>
                <div class="mezzotint-surface rounded-2xl border border-white/10 bg-[#121212]/90 px-5 py-6 sm:px-6 sm:py-7 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div class="min-w-0">
                        <h3 class="text-sm sm:text-base font-bold text-white tracking-tight">Recommendations are temporarily unavailable</h3>
                        <p class="text-xs sm:text-sm text-zinc-400 mt-1 leading-relaxed">We couldn't load today's curated mixes from the catalog right now. Try refreshing or search for any song, artist, or album above.</p>
                    </div>
                    <button type="button" data-guest-mix-retry="true" onclick="window.aiHome.renderAIHome(true)" class="px-5 py-2.5 rounded-full bg-white text-black text-xs font-bold hover:bg-neutral-200 active:scale-95 transition shadow-md flex items-center justify-center gap-2 shrink-0 cursor-pointer">
                        <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                        <span>Try Again</span>
                    </button>
                </div>
            </section>
        `;
    }

    // Render redesigned Home recommendations for signed-out guests with a subtle, non-blocking sign-in CTA
    async function renderSignedOutState(container, options = {}) {
        const forceRefresh = Boolean(options.forceRefresh);
        const todayKey = localDateKey();
        const activeLanguage = getPreferredLanguage();
        syncHomeSectionOrder(false);

        const hasExistingCards = Boolean(container.querySelector('.home-mix-card, .home-shortcuts-grid, [data-home-section="mixes"]'));
        if (!forceRefresh && _lastRenderedUserId === 'guest' && _lastRenderedDateKey === todayKey && _lastRenderedLanguage === activeLanguage && Array.isArray(_cachedDailyPlaylists) && _cachedDailyPlaylists.length > 0 && hasExistingCards) {
            return;
        }

        if (_guestRenderPromise && !forceRefresh) {
            return _guestRenderPromise;
        }

        const run = (async () => {
            const hasImmediateCatalog = (readTrendingCache()?.songs?.length || 0) >= 2 || collectLocalGuestTasteSongs().length >= 2;
            if (!hasImmediateCatalog && !hasExistingCards) {
                renderSkeletons(container);
            }

            let guestMixes = [];
            try {
                guestMixes = await buildGuestMixes(activeLanguage);
            } catch (err) {
                console.warn('[Daily Mixes] Guest mix generation warning:', err);
            }

            renderPlaylistView(container, guestMixes, {
                userId: 'guest',
                todayKey,
                language: activeLanguage,
                prependHtml: buildGuestSignInStripHtml(),
                appendHtml: guestMixes.length === 0 ? buildGuestEmptyFallbackHtml() : '',
                description: guestMixes.length > 0
                    ? "Curated mixes from today's charts and catalog. Sign in to personalize."
                    : "Sign in to unlock your full personal daily mixes."
            });
        })();

        _guestRenderPromise = run;
        try {
            await run;
        } finally {
            if (_guestRenderPromise === run) {
                _guestRenderPromise = null;
            }
        }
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
        const hydratedMixes = [];

        for (let pIdx = 0; pIdx < (playlists || []).length; pIdx++) {
            const playlist = playlists[pIdx];
            const playlistId = 'pl_daily_' + pIdx;
            const style = COVER_STYLES[(playlist.styleIndex ?? pIdx) % COVER_STYLES.length];
            const mixRating = readMixFeedbackState()[getMixKey(playlist)] || {};
            const mixLiked = mixRating.isLiked === true;
            const mixDisliked = mixRating.isLiked === false;

            const validSongs = (playlist.songs || []).filter(isPlayableApiSong);

            validSongs.forEach(s => {
                if (s && window.songStore && window.songStore.add) window.songStore.add(s);
            });

            if (validSongs.length === 0) continue;

            aiPlaylistsStore.set(playlistId, {
                ...playlist,
                songs: validSongs
            });

            const collageArts = [];
            for (let c = 0; c < 4; c++) {
                const rawArt = validSongs[c % validSongs.length].img;
                collageArts.push(safeEscapeHtml(safeSanitizeImg(rawArt, true)));
            }

            const mixShelfId = `ai-mix:${playlistId}`;
            if (typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.set === 'function') {
                shelfStore.set(mixShelfId, validSongs);
            }
            const savedPlaylistName = findSavedPlaylistNameForMix({ ...playlist, songs: validSongs });
            const isSaved = Boolean(savedPlaylistName);

            hydratedMixes.push({
                playlist,
                playlistId,
                mixShelfId,
                isSaved,
                style,
                mixLiked,
                mixDisliked,
                validSongs,
                collageArts,
                heroArt: safeEscapeHtml(safeSanitizeImg(validSongs[0].img, false)),
                artistPreview: extractArtistPreview(validSongs, 3)
            });
        }

        const renderRevealSongCard = (song, index = 0, shelfId = null) => {
            let cardHtml = ui.createCard(song, shelfId ? { shelfId, index } : undefined);
            cardHtml = cardHtml.replace(
                'class="w-full h-full object-cover sc-art-img"',
                'class="w-full h-full object-cover sc-art-img reveal-blur-img" onload="this.classList.add(\'revealed\'); const p=this.closest(\'.scroll-card\'); if(p) p.querySelectorAll(\'.reveal-text\').forEach(el=>el.classList.add(\'revealed\'));"'
            );
            cardHtml = cardHtml.replace(
                /<div class="marquee-container w-full">/g,
                '<div class="marquee-container w-full reveal-text">'
            );
            return cardHtml;
        };

        let feedBodyHtml = '';

        if (offline) {
            // Preserve compact offline Made For You shelves for local-only desktop mode
            let offlineShelvesHtml = '';
            for (const mix of hydratedMixes) {
                const songCardsHtml = mix.validSongs.map((song, index) => renderRevealSongCard(song, index, mix.mixShelfId)).join('');
                offlineShelvesHtml += `
                    <div class="mb-10 animate-fade-in" data-ai-mix="true">
                        <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-4">
                            <div class="min-w-0">
                                <h3 class="text-xl font-bold text-white tracking-tight flex items-center gap-2 truncate">
                                    <span class="truncate">${safeEscapeHtml(mix.playlist.categoryTitle || mix.playlist.title)}</span>
                                </h3>
                            </div>
                        </div>
                        <div class="relative group/track">
                            <div class="row-blur-left"></div>
                            <div class="horizontal-scroll px-4 md:px-8 gap-4">
                                <div class="scroll-card glass-panel p-3 rounded-2xl transition hover-pause group/cover relative flex flex-col w-40 flex-shrink-0 cursor-pointer border border-white/10 hover:border-white/20 shadow-xl overflow-hidden" onclick="window.aiHome.playEntirePlaylist('${mix.playlistId}')">
                                    <div class="relative aspect-square rounded-xl overflow-hidden mb-2.5 bg-black/60 shadow-md">
                                        ${buildCollageMarkup(mix.collageArts, 'absolute inset-0')}
                                        <div class="absolute inset-0 bg-gradient-to-br ${mix.style.bg} ${mix.style.blend} opacity-70"></div>
                                        <div class="absolute inset-0 bg-black/25 backdrop-blur-[1px]"></div>
                                        <div class="absolute inset-0 p-2.5 flex flex-col ${mix.style.textPos} z-10">
                                            <h4 class="text-white font-bold text-xs sm:text-sm uppercase leading-tight drop-shadow-md mt-auto">${safeEscapeHtml(mix.playlist.title || 'Mix')}</h4>
                                        </div>
                                    </div>
                                    <p class="text-[11px] text-zinc-400 font-medium truncate">${mix.validSongs.length} Tracks</p>
                                </div>
                                ${songCardsHtml}
                            </div>
                            <div class="row-blur-right"></div>
                        </div>
                    </div>
                `;
            }

            const emptyHtml = !offlineShelvesHtml && emptyMessage
                ? `<div class="px-4 md:px-8 mb-10"><div class="glass-panel rounded-xl px-5 py-6 text-sm text-neutral-400 leading-relaxed">${safeEscapeHtml(emptyMessage)}</div></div>`
                : '';

            feedBodyHtml = (hydratedMixes.length > 0)
                ? `<div class="pt-2 animate-fade-in">
                        <div class="flex items-center justify-between gap-3 px-4 md:px-8 mb-6 pb-2 border-b border-white/10">
                            <div class="min-w-0">
                                <h2 class="text-2xl md:text-3xl font-bold font-display text-white tracking-tight">Made For You</h2>
                                <p class="text-xs md:text-sm text-neutral-400 mt-1">${safeEscapeHtml(description)}</p>
                            </div>
                        </div>
                        ${offlineShelvesHtml}
                        ${emptyHtml}
                   </div>`
                : (emptyHtml ? `<div class="pt-2">${emptyHtml}</div>` : '');
        } else if (hydratedMixes.length > 0) {
            // =====================================================================
            // ONLINE SIGNED-IN HOME FEED: Varied Spotify-Parity Mezzotint Sections
            // =====================================================================

            // 1. TOP QUICK-PICKS / SHORTCUTS GRID
            const shortcutItems = [];
            if (Array.isArray(state.likedIds) && state.likedIds.length > 0) {
                shortcutItems.push({
                    title: 'Liked Songs',
                    subtitle: `${state.likedIds.length} ${state.likedIds.length === 1 ? 'track' : 'tracks'}`,
                    type: 'liked',
                    openAction: "ui.openPlaylist('Liked Songs')",
                    playAction: "ui.playPlaylist('Liked Songs')",
                    artHtml: `<div class="w-full h-full bg-gradient-to-br from-rose-500/80 via-fuchsia-600/70 to-indigo-900 flex items-center justify-center text-white"><svg class="w-6 h-6" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`,
                    ambientImg: ''
                });
            }

            if (state.playlists && typeof state.playlists === 'object') {
                const customNames = Object.keys(state.playlists)
                    .filter(name => Array.isArray(state.playlists[name]) && state.playlists[name].length > 0)
                    .slice(0, 2);
                for (const plName of customNames) {
                    const plSongs = state.playlists[plName];
                    const firstArt = plSongs.find(s => s && s.img && String(s.img).startsWith('http'))?.img || '';
                    const safeName = safeEscapeJs(plName);
                    const safeArt = firstArt ? safeEscapeHtml(safeSanitizeImg(firstArt, true)) : '';
                    shortcutItems.push({
                        title: plName,
                        subtitle: 'Playlist',
                        type: 'playlist',
                        openAction: `ui.openPlaylist('${safeName}')`,
                        playAction: `ui.playPlaylist('${safeName}')`,
                        artHtml: safeArt
                            ? `<img src="${safeArt}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />`
                            : `<div class="w-full h-full bg-gradient-to-br from-zinc-700 to-zinc-900 flex items-center justify-center text-zinc-300"><svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 19V6l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`,
                        ambientImg: safeArt
                    });
                }
            }

            for (const mix of hydratedMixes) {
                if (shortcutItems.length >= 8) break;
                shortcutItems.push({
                    title: mix.playlist.categoryTitle || mix.playlist.title || 'Mix',
                    subtitle: `${mix.validSongs.length} tracks`,
                    type: 'mix',
                    openAction: `window.aiHome.openMixPlaylist('${mix.playlistId}')`,
                    playAction: `window.aiHome.playEntirePlaylist('${mix.playlistId}')`,
                    artHtml: buildCollageMarkup(mix.collageArts),
                    ambientImg: mix.collageArts[0]
                });
            }

            const shortcutsGridHtml = shortcutItems.length > 0 ? `
                <section class="px-4 md:px-8 mb-9 animate-fade-in" data-home-section="shortcuts">
                    <div class="flex items-end justify-between gap-3 mb-4">
                        <div class="min-w-0">
                            <span class="home-section-eyebrow">QUICK ACCESS</span>
                            <h1 class="text-2xl sm:text-3xl font-bold font-display text-white tracking-tight truncate">${safeEscapeHtml(getGreetingText())}</h1>
                        </div>
                        <button type="button" onclick="window.aiHome.renderAIHome(true)" title="Refresh Daily Mixes" aria-label="Refresh Daily Mixes" class="p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full bg-white/[0.08] hover:bg-white/[0.16] border border-white/10 text-white transition hover:rotate-180 duration-500 shadow-md cursor-pointer flex-shrink-0">
                            <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                        </button>
                    </div>
                    <div class="home-shortcuts-grid">
                        ${shortcutItems.slice(0, 8).map(tile => `
                            <div class="home-shortcut-tile mezzotint-surface group" onclick="${tile.openAction}" role="button" tabindex="0">
                                ${tile.ambientImg ? `<img src="${tile.ambientImg}" alt="" aria-hidden="true" class="absolute home-shortcut-ambient" loading="lazy" decoding="async" />` : ''}
                                <div class="home-shortcut-art">
                                    ${tile.artHtml}
                                </div>
                                <div class="home-shortcut-meta">
                                    <span class="home-shortcut-title">${safeEscapeHtml(tile.title)}</span>
                                    <span class="home-shortcut-sub">${safeEscapeHtml(tile.subtitle)}</span>
                                </div>
                                <button type="button" class="home-shortcut-play" onclick="event.stopPropagation(); ${tile.playAction}" title="Play ${safeEscapeHtml(tile.title)}" aria-label="Play ${safeEscapeHtml(tile.title)}">
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                                </button>
                            </div>
                        `).join('')}
                    </div>
                </section>
            ` : '';

            // 2. MADE FOR YOU — EDITORIAL MIX CARDS SHELF
            const mixCardsHtml = hydratedMixes.map((mix, idx) => {
                const mixTitle = mix.playlist.categoryTitle || mix.playlist.title || 'Mix';
                const mixDesc = mix.playlist.description || (mix.artistPreview ? `Featuring ${mix.artistPreview}` : `${mix.validSongs.length} curated tracks`);
                const badgeLabel = mix.playlist.key === 'your-mix' ? 'YOUR MIX' : (mix.style.tag || `MIX 0${idx + 1}`);
                return `
                    <article class="home-mix-card mezzotint-surface group" data-ai-mix="true" onclick="window.aiHome.openDailyMixPreview('${mix.playlistId}')">
                        <div class="home-mix-cover">
                            ${buildCollageMarkup(mix.collageArts, 'absolute inset-0 home-mix-collage')}
                            <div class="absolute inset-0 bg-gradient-to-br ${mix.style.bg} ${mix.style.blend} opacity-65 group-hover:opacity-55 transition-opacity"></div>
                            <div class="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent"></div>
                            <div class="home-mix-accent-bar" style="background: ${mix.style.accent};"></div>
                            <div class="home-mix-cover-content">
                                <span class="home-mix-tag" style="color: ${mix.style.accent};">${safeEscapeHtml(badgeLabel)}</span>
                                <h3 class="home-mix-cover-title">${safeEscapeHtml(mixTitle)}</h3>
                            </div>
                            <button type="button" class="home-card-play-fab" onclick="event.stopPropagation(); window.aiHome.playEntirePlaylist('${mix.playlistId}')" title="Play ${safeEscapeHtml(mixTitle)}" aria-label="Play ${safeEscapeHtml(mixTitle)}">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                            </button>
                        </div>
                        <div class="home-mix-body">
                            <p class="home-mix-desc">${safeEscapeHtml(mixDesc)}</p>
                            <div class="home-mix-footer">
                                <span class="home-mix-count">${mix.validSongs.length} tracks</span>
                                <div class="flex items-center gap-1.5" onclick="event.stopPropagation()">
                                    <button type="button" data-daily-mix-save="${mix.playlistId}" data-saved="${mix.isSaved ? 'true' : 'false'}" onclick="window.aiHome.savePlaylistToLibrary('${mix.playlistId}')" class="p-1.5 rounded-full active:scale-95 transition cursor-pointer ${mix.isSaved ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/35' : 'text-zinc-300 bg-white/10 hover:bg-white/20 hover:text-white'}" title="${mix.isSaved ? 'Saved to your Library' : 'Save mix to your Library'}" aria-label="${mix.isSaved ? 'Saved to Library' : 'Save to Library'}">
                                        ${mix.isSaved
                                            ? '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>'
                                            : '<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg>'}
                                    </button>
                                    <button type="button" onclick="window.aiHome.addPlaylistToQueue('${mix.playlistId}')" class="p-1.5 rounded-full text-zinc-300 bg-white/10 hover:bg-white/20 hover:text-white active:scale-95 transition cursor-pointer" title="Add mix to queue" aria-label="Add mix to queue">
                                        <svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg>
                                    </button>
                                    <button type="button" data-mix-feedback-btn="like" data-playlist-id="${mix.playlistId}" aria-pressed="${mix.mixLiked ? 'true' : 'false'}" onclick="window.aiHome.rateMix('${mix.playlistId}')" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('like', mix.mixLiked)}" title="Like this mix" aria-label="Like this mix">
                                        <svg width="13" height="13" fill="${mix.mixLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3"/></svg>
                                    </button>
                                    <button type="button" data-mix-feedback-btn="dislike" data-playlist-id="${mix.playlistId}" aria-pressed="${mix.mixDisliked ? 'true' : 'false'}" onclick="window.aiHome.openMixFeedback('${mix.playlistId}')" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('dislike', mix.mixDisliked)}" title="Dislike this mix" aria-label="Dislike this mix">
                                        <svg width="13" height="13" fill="${mix.mixDisliked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M10 15V19a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l1.38 9a2 2 0 002 2.3zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3"/></svg>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </article>
                `;
            }).join('');

            const mixesShelfHtml = `
                <section class="mb-10 animate-fade-in" data-home-section="mixes">
                    <div class="home-section-header px-4 md:px-8 mb-4">
                        <div class="min-w-0">
                            <span class="home-section-eyebrow">CURATED DAILY</span>
                            <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight">Made For You</h2>
                            <p class="text-xs text-zinc-400 mt-0.5">${safeEscapeHtml(description)}</p>
                        </div>
                    </div>
                    <div class="relative group/track">
                        <div class="row-blur-left"></div>
                        <div class="horizontal-scroll px-4 md:px-8 gap-4">
                            ${mixCardsHtml}
                        </div>
                        <div class="row-blur-right"></div>
                    </div>
                </section>
            `;

            // 3. FEATURED MIX SPOTLIGHT HERO (Breaks horizontal-shelf repetition)
            const spotlightMix = hydratedMixes.find(m => m.playlist.key === 'your-mix' || m.playlist.mixKey === 'your-mix') || hydratedMixes[0];
            const spotlightTitle = spotlightMix.playlist.categoryTitle || spotlightMix.playlist.title || 'Featured Mix';
            const spotlightDesc = spotlightMix.playlist.description || (spotlightMix.artistPreview ? `Built around ${spotlightMix.artistPreview} and fresh discoveries tuned to your taste.` : 'A handpicked rotation tailored to your recent listening.');
            const spotlightTracks = spotlightMix.validSongs.slice(0, 3);
            const spotlightPreviewRows = spotlightTracks.map((song, sIdx) => {
                const sid = (window.songStore && typeof window.songStore.add === 'function') ? window.songStore.add(song) : '';
                const thumb = safeEscapeHtml(safeSanitizeImg(song.img, true));
                const clickPlay = sid ? `playSongById('${safeEscapeJs(sid)}')` : `window.aiHome.playEntirePlaylist('${spotlightMix.playlistId}')`;
                return `
                    <button type="button" class="home-spotlight-track" onclick="event.stopPropagation(); ${clickPlay}">
                        <span class="home-spotlight-track-num">${sIdx + 1}</span>
                        <img src="${thumb}" alt="" loading="lazy" decoding="async" class="w-9 h-9 rounded-lg object-cover flex-shrink-0 border border-white/10" />
                        <span class="min-w-0 flex-1 text-left">
                            <span class="block text-xs font-semibold text-white truncate">${safeEscapeHtml(song.name || song.title || 'Track')}</span>
                            <span class="block text-[11px] text-zinc-400 truncate">${safeEscapeHtml(song.artist || song.primary_artists || 'Artist')}</span>
                        </span>
                        <span class="home-spotlight-track-play" aria-hidden="true">
                            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                        </span>
                    </button>
                `;
            }).join('');

            const spotlightHtml = `
                <section class="px-4 md:px-8 mb-10 animate-fade-in" data-home-section="spotlight">
                    <div class="home-section-header mb-4">
                        <div class="min-w-0">
                            <span class="home-section-eyebrow">PICKED FOR YOU</span>
                            <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight">Today's Spotlight</h2>
                        </div>
                    </div>
                    <div class="home-spotlight-card mezzotint-surface group" data-ai-mix="true" onclick="window.aiHome.openMixPlaylist('${spotlightMix.playlistId}')">
                        <img src="${spotlightMix.heroArt}" alt="" aria-hidden="true" class="absolute home-spotlight-ambient" loading="lazy" decoding="async" />
                        <div class="home-spotlight-inner">
                            <div class="home-spotlight-cover">
                                ${buildCollageMarkup(spotlightMix.collageArts, 'absolute inset-0')}
                                <div class="absolute inset-0 bg-gradient-to-br ${spotlightMix.style.bg} ${spotlightMix.style.blend} opacity-55"></div>
                                <div class="home-mix-accent-bar" style="background: ${spotlightMix.style.accent};"></div>
                            </div>
                            <div class="home-spotlight-copy">
                                <span class="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.16em] mb-1.5" style="color: ${spotlightMix.style.accent};">
                                    <span>${safeEscapeHtml(spotlightMix.playlist.key === 'your-mix' ? 'PERSONAL BLEND' : 'FEATURED MIX')}</span>
                                    <span class="text-white/30">•</span>
                                    <span class="text-zinc-300">${spotlightMix.validSongs.length} TRACKS</span>
                                </span>
                                <h3 class="text-xl sm:text-2xl md:text-[1.65rem] font-extrabold font-display text-white tracking-tight leading-tight">${safeEscapeHtml(spotlightTitle)}</h3>
                                <p class="text-xs sm:text-sm text-zinc-300/90 mt-1.5 line-clamp-2 max-w-xl leading-relaxed">${safeEscapeHtml(spotlightDesc)}</p>
                                <div class="flex flex-wrap items-center gap-2 mt-4" onclick="event.stopPropagation()">
                                    <button type="button" onclick="window.aiHome.playEntirePlaylist('${spotlightMix.playlistId}')" class="px-4 py-2 rounded-full bg-white text-black text-xs font-extrabold hover:scale-[1.03] active:scale-95 transition inline-flex items-center gap-1.5 shadow-lg cursor-pointer">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                                        <span>Play Mix</span>
                                    </button>
                                    <button type="button" onclick="window.aiHome.openMixPlaylist('${spotlightMix.playlistId}')" class="px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white text-xs font-semibold active:scale-95 transition cursor-pointer">
                                        Open Tracklist
                                    </button>
                                    <button type="button" onclick="window.aiHome.addPlaylistToQueue('${spotlightMix.playlistId}')" class="px-3 py-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/10 text-zinc-200 text-xs font-semibold active:scale-95 transition inline-flex items-center gap-1 cursor-pointer" title="Add all songs to queue">
                                        <svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4"/></svg>
                                        <span>Queue</span>
                                    </button>
                                </div>
                            </div>
                            <div class="home-spotlight-tracks" onclick="event.stopPropagation()">
                                <span class="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-400 px-2 mb-1 block">Up First</span>
                                ${spotlightPreviewRows}
                            </div>
                        </div>
                    </div>
                </section>
            `;

            // 4. COMPACT STACKED TRACK COLUMNS ("Quick Picks" — 3 rows per scrollable column)
            const quickPickSongs = [];
            const seenQuickIds = new Set();
            const quickSourceMixes = hydratedMixes.length > 1
                ? [hydratedMixes[0], hydratedMixes[1], ...hydratedMixes.slice(2)]
                : hydratedMixes;
            for (const mix of quickSourceMixes) {
                for (const s of mix.validSongs) {
                    const key = String(s.id || s.saavn_id || s.name || '');
                    if (!key || seenQuickIds.has(key)) continue;
                    seenQuickIds.add(key);
                    quickPickSongs.push(s);
                    if (quickPickSongs.length >= 15) break;
                }
                if (quickPickSongs.length >= 15) break;
            }

            let compactShelfHtml = '';
            if (quickPickSongs.length >= 3) {
                const columnsHtml = [];
                for (let i = 0; i < quickPickSongs.length; i += 3) {
                    const chunk = quickPickSongs.slice(i, i + 3);
                    const rowsHtml = chunk.map(song => {
                        const sid = (window.songStore && typeof window.songStore.add === 'function') ? window.songStore.add(song) : '';
                        const safeSid = safeEscapeJs(sid);
                        const thumb = safeEscapeHtml(safeSanitizeImg(song.img, true));
                        return `
                            <div class="home-compact-track group" onclick="${sid ? `playSongById('${safeSid}')` : ''}" role="button" tabindex="0">
                                <div class="home-compact-art">
                                    <img src="${thumb}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                    <span class="home-compact-play" aria-hidden="true">
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                                    </span>
                                </div>
                                <div class="min-w-0 flex-1">
                                    <div class="text-xs sm:text-[13px] font-semibold text-white truncate leading-snug">${safeEscapeHtml(song.name || song.title || 'Unknown')}</div>
                                    <div class="text-[11px] text-zinc-400 truncate mt-0.5">${safeEscapeHtml(song.artist || song.primary_artists || 'Artist')}</div>
                                </div>
                                ${sid ? `<button type="button" class="home-compact-menu" onclick="event.stopPropagation(); ctxMenu.showSong(event, '${safeSid}')" title="More Options" aria-label="More Options">
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                                </button>` : ''}
                            </div>
                        `;
                    }).join('');
                    columnsHtml.push(`<div class="home-compact-col">${rowsHtml}</div>`);
                }

                compactShelfHtml = `
                    <section class="mb-10 animate-fade-in" data-home-section="quick-picks">
                        <div class="home-section-header px-4 md:px-8 mb-4">
                            <div class="min-w-0">
                                <span class="home-section-eyebrow">START RADIO FROM A SONG</span>
                                <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight">Quick Picks</h2>
                            </div>
                        </div>
                        <div class="relative group/track">
                            <div class="row-blur-left"></div>
                            <div class="horizontal-scroll home-compact-shelf px-4 md:px-8 gap-3.5">
                                ${columnsHtml.join('')}
                            </div>
                            <div class="row-blur-right"></div>
                        </div>
                    </section>
                `;
            }

            // 5. CIRCULAR ARTIST CARDS SHELF
            const uniqueArtists = extractUniqueArtists(hydratedMixes, 10);
            const hasUserHistory = (Array.isArray(state.likedArtists) && state.likedArtists.length > 0) ||
                (state.artistPlayCounts && Object.keys(state.artistPlayCounts).length > 0);
            const artistsShelfHtml = uniqueArtists.length >= 2 ? `
                <section class="mb-10 animate-fade-in" data-home-section="artists">
                    <div class="home-section-header px-4 md:px-8 mb-4">
                        <div class="min-w-0">
                            <span class="home-section-eyebrow">YOUR ROTATION</span>
                            <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight">${hasUserHistory ? 'Your Favorite Artists' : 'Artists In Your Mixes'}</h2>
                        </div>
                    </div>
                    <div class="relative group/track">
                        <div class="row-blur-left"></div>
                        <div class="horizontal-scroll px-4 md:px-8 gap-4">
                            ${uniqueArtists.map(artist => `
                                <div class="home-artist-card group" onclick="ui.openArtist('${safeEscapeJs(artist.id)}', '${safeEscapeJs(artist.name)}')" role="button" tabindex="0">
                                    <div class="home-artist-avatar-wrap">
                                        <img src="${safeEscapeHtml(artist.img)}" alt="${safeEscapeHtml(artist.name)}" loading="lazy" decoding="async" class="home-artist-avatar reveal-blur-img" onload="this.classList.add('revealed')" />
                                        <span class="home-artist-play" aria-hidden="true">
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                                        </span>
                                    </div>
                                    <h3 class="home-artist-name">${safeEscapeHtml(artist.name)}</h3>
                                    <p class="home-artist-sub">${safeEscapeHtml(artist.subtitle)}</p>
                                </div>
                            `).join('')}
                        </div>
                        <div class="row-blur-right"></div>
                    </div>
                </section>
            ` : '';

            // 6. CLASSIC MEZZOTINT TRACK SHELVES (1-2 featured mixes using signature bezel-less .sc-card)
            const shelfMixCandidates = hydratedMixes.filter(m => m.playlistId !== spotlightMix.playlistId);
            const featuredTrackMixes = shelfMixCandidates.length > 0 ? shelfMixCandidates.slice(0, 2) : [spotlightMix];
            const trackShelvesHtml = featuredTrackMixes.map((mix, idx) => {
                const eyebrow = idx === 0 ? 'FRESH ROTATION' : 'MORE FOR YOUR VIBE';
                const mixTitle = mix.playlist.categoryTitle || mix.playlist.title || 'Recommended Tracks';
                const songCardsHtml = mix.validSongs.map((song, index) => renderRevealSongCard(song, index, mix.mixShelfId)).join('');
                return `
                    <section class="mb-10 animate-fade-in" data-ai-mix="true" data-home-section="featured-tracks">
                        <div class="flex items-end justify-between gap-3 px-4 md:px-8 mb-4">
                            <div class="min-w-0">
                                <span class="home-section-eyebrow">${eyebrow}</span>
                                <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight truncate">${safeEscapeHtml(mixTitle)}</h2>
                                ${mix.playlist.description ? `<p class="text-xs text-zinc-400 mt-0.5 truncate">${safeEscapeHtml(mix.playlist.description)}</p>` : ''}
                            </div>
                            <div class="flex items-center gap-2 shrink-0">
                                <button type="button" onclick="window.aiHome.playEntirePlaylist('${mix.playlistId}')" class="px-3.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/10 text-white text-xs font-semibold active:scale-95 transition cursor-pointer">
                                    Play all
                                </button>
                                <button type="button" data-mix-feedback-btn="like" data-playlist-id="${mix.playlistId}" aria-pressed="${mix.mixLiked ? 'true' : 'false'}" onclick="window.aiHome.rateMix('${mix.playlistId}')" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('like', mix.mixLiked)}" title="Like this mix" aria-label="Like this mix">
                                    <svg width="14" height="14" fill="${mix.mixLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3"/></svg>
                                </button>
                                <button type="button" data-mix-feedback-btn="dislike" data-playlist-id="${mix.playlistId}" aria-pressed="${mix.mixDisliked ? 'true' : 'false'}" onclick="window.aiHome.openMixFeedback('${mix.playlistId}')" class="p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ${ratingButtonClass('dislike', mix.mixDisliked)}" title="Dislike this mix" aria-label="Dislike this mix">
                                    <svg width="14" height="14" fill="${mix.mixDisliked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M10 15V19a3 3 0 003 3l4-9V2H5.72a2 2 0 00-2 1.7l-1.38 9a2 2 0 002 2.3zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="relative group/track">
                            <div class="row-blur-left"></div>
                            <div class="horizontal-scroll px-4 md:px-8 gap-4">
                                ${songCardsHtml}
                            </div>
                            <div class="row-blur-right"></div>
                        </div>
                    </section>
                `;
            }).join('');

            // 7. ALBUMS & RELEASES SHELF (Distinct sleeve-framed release cards)
            const releaseItems = extractReleaseItems(hydratedMixes, 10);
            const releasesShelfHtml = releaseItems.length >= 2 ? `
                <section class="mb-10 animate-fade-in" data-home-section="releases">
                    <div class="home-section-header px-4 md:px-8 mb-4">
                        <div class="min-w-0">
                            <span class="home-section-eyebrow">ALBUMS &amp; SINGLES</span>
                            <h2 class="text-xl md:text-2xl font-bold font-display text-white tracking-tight">Releases For You</h2>
                        </div>
                    </div>
                    <div class="relative group/track">
                        <div class="row-blur-left"></div>
                        <div class="horizontal-scroll px-4 md:px-8 gap-4">
                            ${releaseItems.map(item => {
                                const openAction = item.albumId
                                    ? `ui.openAlbum('${safeEscapeJs(item.albumId)}')`
                                    : (item.storeId ? `playSongById('${safeEscapeJs(item.storeId)}')` : '');
                                const playAction = item.storeId ? `playSongById('${safeEscapeJs(item.storeId)}')` : openAction;
                                return `
                                    <article class="home-album-card mezzotint-surface group" onclick="${openAction}" role="button" tabindex="0">
                                        <div class="home-album-sleeve" aria-hidden="true"></div>
                                        <div class="home-album-cover">
                                            <img src="${safeEscapeHtml(item.img)}" alt="${safeEscapeHtml(item.title)}" loading="lazy" decoding="async" class="w-full h-full object-cover reveal-blur-img" onload="this.classList.add('revealed')" />
                                            <span class="home-album-badge">${safeEscapeHtml(item.year ? `${item.badge} • ${item.year}` : item.badge)}</span>
                                            <button type="button" class="home-card-play-fab" onclick="event.stopPropagation(); ${playAction}" title="Play ${safeEscapeHtml(item.title)}" aria-label="Play ${safeEscapeHtml(item.title)}">
                                                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
                                            </button>
                                        </div>
                                        <div class="home-album-meta">
                                            <h3 class="home-album-title">${safeEscapeHtml(item.title)}</h3>
                                            <p class="home-album-artist">${safeEscapeHtml(item.artist)}</p>
                                        </div>
                                    </article>
                                `;
                            }).join('')}
                        </div>
                        <div class="row-blur-right"></div>
                    </div>
                </section>
            ` : '';

            feedBodyHtml = `
                <div class="pt-1">
                    ${shortcutsGridHtml}
                    ${mixesShelfHtml}
                    ${spotlightHtml}
                    ${compactShelfHtml}
                    ${artistsShelfHtml}
                    ${trackShelvesHtml}
                    ${releasesShelfHtml}
                </div>
            `;
        } else if (emptyMessage) {
            feedBodyHtml = `<div class="pt-2 px-4 md:px-8 mb-10"><div class="glass-panel rounded-xl px-5 py-6 text-sm text-neutral-400 leading-relaxed">${safeEscapeHtml(emptyMessage)}</div></div>`;
        }

        container.innerHTML = `
            ${prependHtml}
            ${feedBodyHtml}
            ${appendHtml || ''}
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

        // 1. Session check: render guest redesigned Home feed when signed out, personalized when signed in
        let session = (window.cloudLibrary && window.cloudLibrary.session) || null;
        if (!session && window.dverse && typeof window.dverse.getSession === 'function') {
            try {
                let sessionTimeoutId = null;
                session = await Promise.race([
                    Promise.resolve(window.dverse.getSession()).catch(() => null),
                    new Promise((resolve) => {
                        sessionTimeoutId = setTimeout(() => resolve(null), 2500);
                    })
                ]);
                if (sessionTimeoutId) clearTimeout(sessionTimeoutId);
            } catch (_) {
                session = null;
            }
        }

        if (!session || !session.user || !session.user.id) {
            if (_lastRenderedUserId && _lastRenderedUserId !== 'guest') {
                _lastRenderedUserId = null;
                _lastRenderedDateKey = null;
                _lastRenderedLanguage = null;
                _cachedDailyPlaylists = null;
            }
            await renderSignedOutState(container, { forceRefresh });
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

    function openMixPlaylist(playlistId) {
        const item = aiPlaylistsStore.get(playlistId);
        if (!item || !item.songs || item.songs.length === 0) return;
        if (window.ui && typeof ui.openGeneratedPlaylist === 'function') {
            const arts = [];
            for (let c = 0; c < 4; c++) {
                arts.push(safeEscapeHtml(safeSanitizeImg(item.songs[c % item.songs.length].img, false)));
            }
            const style = COVER_STYLES[(item.styleIndex || 0) % COVER_STYLES.length];
            const coverHtml = `
                <div class="relative w-full h-full overflow-hidden">
                    ${buildCollageMarkup(arts, 'absolute inset-0')}
                    <div class="absolute inset-0 bg-gradient-to-br ${style.bg} ${style.blend} opacity-55"></div>
                </div>
            `;
            ui.openGeneratedPlaylist(item.categoryTitle || item.title || 'Mix', item.songs, coverHtml);
            return;
        }
        playEntirePlaylist(playlistId);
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
        openMixPlaylist,
        openDailyMixPreview,
        playEntirePlaylist,
        shufflePlayPlaylist,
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
        invalidateDailyMixCache,
        syncHomeSectionOrder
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
                const wasSignedIn = Boolean(_lastRenderedUserId && _lastRenderedUserId !== 'guest');
                if (wasSignedIn || event === 'SIGNED_OUT') {
                    _lastRenderedUserId = null;
                    _lastRenderedDateKey = null;
                    _lastRenderedLanguage = null;
                    _cachedDailyPlaylists = null;
                    clearDailyMixCache();
                }
                const container = document.getElementById('ai-hub-container');
                if (container) {
                    renderSignedOutState(container, { forceRefresh: wasSignedIn || event === 'SIGNED_OUT' });
                }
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

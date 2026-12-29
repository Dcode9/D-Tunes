(function () {
    const DEFAULT_ENDPOINT = "https://ai.d-verse.in/api/chat";
    const DEFAULT_MODEL = "mercury-2.5";
    const CACHE_KEY = "dtunes_ai_playlists_cache_v2";

    // The server-side API (/api/music/autoplay, /api/music/mixes) is preferred;
    // this direct AI path is now a last-resort client fallback only.

    // Curated seed taste profile when user is brand new with 0 history
    const SEED_PROFILE = [
        { title: "Starboy", artist: "The Weeknd" },
        { title: "Blinding Lights", artist: "The Weeknd" },
        { title: "Levitating", artist: "Dua Lipa" },
        { title: "Kesariya", artist: "Arijit Singh" },
        { title: "Get Lucky", artist: "Daft Punk" },
        { title: "Cruel Summer", artist: "Taylor Swift" }
    ];

    async function fetchWithRetry(url, options, retries = 2, delay = 800) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('Offline');
        }
        for (let i = 0; i <= retries; i++) {
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                throw new Error('Offline');
            }
            let timeoutId = null;
            try {
                let fetchSignal;
                if (typeof AbortController !== 'undefined') {
                    const controller = new AbortController();
                    timeoutId = setTimeout(() => controller.abort(), 6000);
                    fetchSignal = controller.signal;
                }
                const res = await fetch(url, { ...options, signal: fetchSignal });
                if (timeoutId) clearTimeout(timeoutId);
                if (!res.ok) {
                    const errorText = await res.text().catch(() => '');
                    throw new Error(`HTTP ${res.status}: ${errorText || res.statusText}`);
                }
                return res;
            } catch (e) {
                if (timeoutId) clearTimeout(timeoutId);
                if (typeof navigator !== 'undefined' && !navigator.onLine) throw e;
                if (i === retries) throw e;
                await new Promise(res => setTimeout(res, delay * (i + 1)));
            }
        }
    }

    async function callLLM(prompt, systemPrompt = "You are an elite music curation director that outputs strictly raw JSON without markdown formatting.") {
        const payload = {
            model: DEFAULT_MODEL,
            provider: "inception",
            stream: false,
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: prompt }
            ]
        };

        const res = await fetchWithRetry(DEFAULT_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await res.json();
        let content = '';
        if (data.choices && data.choices[0] && data.choices[0].message) {
            content = data.choices[0].message.content || '';
        } else if (data.content) {
            content = data.content;
        } else if (typeof data === 'string') {
            content = data;
        } else {
            throw new Error("Unexpected LLM response");
        }

        // Clean any markdown backticks
        let clean = content.trim();
        if (clean.startsWith('```json')) {
            clean = clean.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
        } else if (clean.startsWith('```')) {
            clean = clean.replace(/^```\s*/, '').replace(/\s*```$/, '');
        }

        return JSON.parse(clean);
    }

    async function generateCustomPlaylists(history = [], likedSongs = [], librarySongs = [], dislikedSongs = [], force = false) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            return [];
        }
        let effectiveHistory = history && history.length ? history : (state.playHistory || []);
        let effectiveLiked = likedSongs && likedSongs.length ? likedSongs : (state.likedIds || []);
        let effectiveLib = librarySongs && librarySongs.length ? librarySongs : (state.libraryIds || []);
        let effectiveDisliked = dislikedSongs && dislikedSongs.length ? dislikedSongs : (state.dislikedSongs || []);

        // 1. Playlists data (Custom playlists, song titles, and durations)
        const playlistsData = Object.entries(state.playlists || {})
            .filter(([_, songs]) => Array.isArray(songs) && songs.length > 0)
            .map(([name, songs]) => {
                const songList = songs.slice(0, 10).map(s => {
                    const title = s.name || s.title || 'Track';
                    const artist = s.artist || s.primary_artists || 'Artist';
                    const dur = s.duration ? ` [${Math.floor(s.duration / 60)}:${String(s.duration % 60).padStart(2, '0')}]` : '';
                    return `"${title}" by ${artist}${dur}`;
                }).join(', ');
                return `Playlist "${name}" (${songs.length} tracks): [${songList}]`;
            });

        // 2. Play history with track durations and listen timestamps
        const historyList = (effectiveHistory || []).slice(0, 25).map(h => {
            const title = h.name || h.title || 'Track';
            const artist = h.artist || h.primary_artists || 'Artist';
            const dur = h.duration ? ` (length: ${Math.floor(h.duration / 60)}:${String(h.duration % 60).padStart(2, '0')})` : '';
            const playedAt = h.playedAt ? ` at ${h.playedAt.slice(0, 16).replace('T', ' ')}` : '';
            return `"${title}" by ${artist}${dur}${playedAt}`;
        });

        // 3. Listening stats & total play durations (from cloud if signed in)
        let statsList = [];
        try {
            if (window.dverse && window.dverse.dtunes && window.dverse.dtunes.fetchListeningStats) {
                const stats = await window.dverse.dtunes.fetchListeningStats(15);
                if (Array.isArray(stats) && stats.length > 0) {
                    statsList = stats.map(s => {
                        const tr = s.dtunes_tracks || {};
                        const mins = Math.round((s.total_duration_ms || 0) / 60000);
                        return `"${tr.title || 'Track'}" by ${tr.artist || 'Artist'} (${s.play_count} plays, ~${mins} min listened)`;
                    });
                }
            }
        } catch (e) {}

        // 4. Artist play counts
        const artistCounts = Object.entries(state.artistPlayCounts || {})
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([artist, count]) => `${artist} (${count} plays)`);

        // 5. Liked & Library songs
        const likedList = (effectiveLiked || []).map(l => {
            const song = typeof l === 'object' ? l : (window.songStore?.get(l) || state.playHistory?.find(h => h.id === l));
            return song ? `"${song.name || song.title}" by ${song.artist || 'Artist'}` : null;
        }).filter(Boolean);

        const libList = (effectiveLib || []).map(l => {
            const song = typeof l === 'object' ? l : (window.songStore?.get(l) || state.playHistory?.find(h => h.id === l));
            return song ? `"${song.name || song.title}" by ${song.artist || 'Artist'}` : null;
        }).filter(Boolean);

        // 6. Strict Dislikes / Exclusions
        const dislikedList = (effectiveDisliked || []).map(d => {
            if (typeof d === 'object') return `"${d.name || d.title}" by ${d.artist || 'Artist'}`;
            const s = window.songStore?.get(d);
            return s ? `"${s.name || s.title}" by ${s.artist || 'Artist'}` : String(d);
        });

        const totalPositive = historyList.length + likedList.length + libList.length + playlistsData.length + statsList.length;
        if (totalPositive === 0) {
            effectiveLiked = SEED_PROFILE;
        }

        const systemPrompt = "You are an elite music curation director acclaimed for deep musicology, harmonic continuity, acoustic texture matching, and human-like discovery. You output strictly raw JSON without markdown backticks.";

        const prompt = `Analyze this listener's complete music taste profile and listening habits:

1. USER'S PERSONAL PLAYLISTS (Hand-curated collections with song titles and track lengths):
${playlistsData.length > 0 ? playlistsData.join('\n') : 'No custom playlists yet'}

2. TOTAL LISTENING DURATION & FREQUENTLY PLAYED TRACKS:
${statsList.length > 0 ? statsList.join('\n') : 'No aggregated play records yet'}

3. RECENT STREAMS WITH PLAY TIMESTAMPS & LENGTHS:
${historyList.length > 0 ? historyList.join(' | ') : 'None yet'}

4. TOP PLAYED ARTISTS:
${artistCounts.length > 0 ? artistCounts.join(', ') : 'None yet'}

5. FAVORITE LIKED TRACKS:
${likedList.length > 0 ? likedList.join(', ') : 'None yet'}

6. SAVED TO LIBRARY:
${libList.length > 0 ? libList.join(', ') : 'None yet'}

7. STRICT EXCLUSIONS / DISLIKED SONGS (NEVER recommend these tracks or artists, and avoid their signature characteristics):
${dislikedList.length > 0 ? dislikedList.join(', ') : 'None'}

CURATION INSTRUCTIONS:
- Generate 6 distinct, immersive personalized playlist categories matching different moods, genres, and facets of their taste.
- Ensure diversity across all 6 mixes: do NOT repeat the same artist across multiple mixes.
- Each mix must contain EXACTLY 5 real, popular, widely known songs that exist on streaming platforms.
- Curate evocative, human playlist titles and descriptions that feel like Spotify/Apple Music editorial mixes (e.g. "Midnight Resonance", "Velvet Acoustic", "Sun-Drenched Drive", "Deep Focus & Flow", "High Voltage Anthem", "Nostalgia & Reprises").
- Strictly obey all negative exclusions.

Format strictly as JSON without markdown.
Schema:
{
  "playlists": [
    {
      "categoryTitle": "String (e.g. Late Night Resonance)",
      "title": "String (e.g. After Hours Vibe)",
      "description": "String (Short evocative mood description)",
      "styleIndex": Number (0 to 6),
      "songs": [
        { "title": "String", "artist": "String" }
      ]
    }
  ]
}`;

        try {
            const parsed = await callLLM(prompt, systemPrompt);
            const playlists = parsed.playlists || [];
            if (playlists.length > 0) {
                return playlists;
            }
        } catch (e) {
            console.warn("[Recommendations] Playlists generation error, using fallback:", e);
        }

        return getFallbackPlaylists();
    }

    async function generateQueueAutoplay(seedTitle, seedArtist, count = 8, dislikedSongs = []) {
        const dislikedList = (dislikedSongs || []).map(d => typeof d === 'object' ? `"${d.name || d.title}" by ${d.artist || 'Artist'}` : String(d));
        
        const prompt = `The listener is currently enjoying "${seedTitle}" by "${seedArtist}".
Strict exclusions (never recommend): [${dislikedList.length > 0 ? dislikedList.join(', ') : 'None'}]

Recommend ${count} real, popular, and stylistically similar songs that maintain seamless harmonic, tempo, and emotional continuity with this track for an uninterrupted continuous listening session.
Ensure artist variety (do not repeat the same artist more than once).
Return ONLY raw JSON with schema:
{
  "songs": [
    { "title": "Song Name", "artist": "Artist Name" }
  ]
}`;

        try {
            const parsed = await callLLM(prompt, "You output strictly raw JSON with schema {\"songs\": [{\"title\": \"string\", \"artist\": \"string\"}]}. No markdown.");
            return parsed.songs || [];
        } catch (e) {
            console.warn("[AI] Queue autoplay generation error:", e);
            return [];
        }
    }

    async function generateNextSimilar(currentTrackTitle, currentTrackArtist, dislikedSongs = []) {
        const dislikedList = (dislikedSongs || []).map(d => typeof d === 'object' ? `"${d.name || d.title}" by ${d.artist || 'Artist'}` : String(d));
        const prompt = `The user is listening to "${currentTrackTitle}" by "${currentTrackArtist}".
Strict exclusions: [${dislikedList.length > 0 ? dislikedList.join(', ') : 'None'}]
Recommend EXACTLY ONE highly similar track that provides a seamless, pleasing transition.
Return ONLY raw JSON: {"title": "Song Name", "artist": "Artist Name"}`;

        try {
            const parsed = await callLLM(prompt, "You output strictly raw JSON with keys title and artist. No markdown.");
            return parsed;
        } catch (e) {
            return null;
        }
    }

    function getFallbackPlaylists() {
        return [
            {
                categoryTitle: "After Hours Resonance",
                title: "Midnight Velvet",
                description: "Deep nocturnal rhythms and atmospheric melodies",
                styleIndex: 0,
                songs: [
                    { title: "Blinding Lights", artist: "The Weeknd" },
                    { title: "Levitating", artist: "Dua Lipa" },
                    { title: "Midnight City", artist: "M83" },
                    { title: "Get Lucky", artist: "Daft Punk" },
                    { title: "Starboy", artist: "The Weeknd" }
                ]
            },
            {
                categoryTitle: "Golden Hour Glow",
                title: "Sun-Drenched Waves",
                description: "Warm guitars and indie-pop sunset melodies",
                styleIndex: 1,
                songs: [
                    { title: "Heat Waves", artist: "Glass Animals" },
                    { title: "As It Was", artist: "Harry Styles" },
                    { title: "Sunflower", artist: "Post Malone & Swae Lee" },
                    { title: "Stay", artist: "The Kid LAROI & Justin Bieber" },
                    { title: "Lovely", artist: "Billie Eilish & Khalid" }
                ]
            },
            {
                categoryTitle: "Acoustic & Soulful",
                title: "Raw & Unplugged",
                description: "Intimate vocals, warm acoustic guitar, and piano warmth",
                styleIndex: 2,
                songs: [
                    { title: "Kesariya", artist: "Arijit Singh" },
                    { title: "Shallow", artist: "Lady Gaga & Bradley Cooper" },
                    { title: "Someone Like You", artist: "Adele" },
                    { title: "All of Me", artist: "John Legend" },
                    { title: "Riptide", artist: "Vance Joy" }
                ]
            },
            {
                categoryTitle: "Peak Energy & Flow",
                title: "Electric Momentum",
                description: "High-octane electronic beats to fuel your focus and pace",
                styleIndex: 3,
                songs: [
                    { title: "One More Time", artist: "Daft Punk" },
                    { title: "Titanium", artist: "David Guetta & Sia" },
                    { title: "Wake Me Up", artist: "Avicii" },
                    { title: "Closer", artist: "The Chainsmokers" },
                    { title: "Don't Start Now", artist: "Dua Lipa" }
                ]
            }
        ];
    }

    function buildVibeTastePayload(isTimeCapsule = false) {
        try {
            const toPair = (item) => {
                if (!item) return null;
                if (typeof item === 'object') {
                    const title = String(item.name || item.title || '').trim();
                    const artist = String(item.artist || item.primary_artists || item.primaryArtists || 'Artist').trim();
                    if (!title) return null;
                    const pair = { title, artist };
                    if (Number.isFinite(Number(item.duration))) pair.duration = Number(item.duration);
                    if (item.playedAt || item.played_at) pair.playedAt = String(item.playedAt || item.played_at);
                    return pair;
                }
                const s = window.songStore?.get(item) || (state.playHistory || []).find((h) => h && h.id === item);
                if (!s) return null;
                const title = String(s.name || s.title || '').trim();
                if (!title) return null;
                return { title, artist: String(s.artist || s.primary_artists || 'Artist').trim() };
            };

            const rawHistory = Array.isArray(state.playHistory) ? state.playHistory : [];
            const historySlice = isTimeCapsule
                ? [...rawHistory.slice(10, 45), ...rawHistory.slice(0, 15)]
                : rawHistory.slice(0, 40);
            const history = historySlice.map(toPair).filter(Boolean).slice(0, 50);

            const artists = Object.entries(state.artistPlayCounts || {})
                .sort((a, b) => Number(b[1]) - Number(a[1]))
                .slice(0, 12)
                .map(([name, count]) => ({ name, count: Number(count) || 0 }));

            const playlists = Object.entries(state.playlists || {})
                .slice(0, 10)
                .map(([name, tracks]) => {
                    const list = Array.isArray(tracks) ? tracks : [];
                    return {
                        name,
                        count: list.length,
                        songs: list.slice(0, 10).map(toPair).filter(Boolean)
                    };
                })
                .filter((pl) => pl.name && pl.songs.length > 0);

            return {
                playlists,
                history,
                artists,
                liked: (state.likedIds || []).map(toPair).filter(Boolean).slice(0, 50),
                library: (state.libraryIds || []).map(toPair).filter(Boolean).slice(0, 50),
                disliked: (state.dislikedSongs || []).map(toPair).filter(Boolean).slice(0, 50)
            };
        } catch (_) {
            return null;
        }
    }

    async function fetchServerVibeMix(vibePrompt, options = {}) {
        if (isOfflineNow()) {
            const err = new Error('Offline: Vibe Mix requires an internet connection.');
            err.code = 'OFFLINE';
            throw err;
        }
        const isTimeCapsule = options.isTimeCapsule === true;
        const infuseTaste = options.infuseTaste !== false;
        const rawDisliked = Array.isArray(options.dislikedSongs)
            ? options.dislikedSongs
            : (Array.isArray(state.dislikedSongs) ? state.dislikedSongs : []);

        const dislikedSongIds = Array.isArray(options.dislikedSongIds)
            ? toIdList(options.dislikedSongIds)
            : toIdList(rawDisliked);

        const negativeTitles = Array.isArray(options.negativeTitles)
            ? options.negativeTitles.filter(Boolean).map(String)
            : rawDisliked.map((d) => {
                if (d && typeof d === 'object') return d.name || d.title || '';
                const s = window.songStore?.get(d);
                return s ? (s.name || s.title || '') : '';
            }).filter(Boolean).map(String);

        const currentQueueIds = Array.isArray(options.currentQueueIds)
            ? toIdList(options.currentQueueIds)
            : toIdList(state.queue || []);

        const excludedSongIds = Array.isArray(options.excludedSongIds)
            ? toIdList(options.excludedSongIds)
            : dislikedSongIds;

        const sessionHistory = Array.isArray(options.sessionHistory)
            ? options.sessionHistory
            : (Array.isArray(state.playHistory) ? state.playHistory.slice(0, 15) : []).map((h) => ({
                id: h?.id || h?.saavn_id || undefined,
                title: h?.name || h?.title || '',
                artist: h?.artist || h?.primary_artists || ''
            })).filter((h) => h.title || h.id);

        const payload = {
            userId: options.userId || resolveApiUserId(),
            prompt: String(vibePrompt || (isTimeCapsule ? 'Time Capsule' : 'Feel Good Vibes')).trim(),
            isTimeCapsule,
            infuseTaste,
            limit: Number.isFinite(Number(options.limit)) ? Number(options.limit) : 10,
            dislikedSongIds,
            excludedSongIds,
            currentQueueIds,
            negativeTitles,
            sessionHistory
        };

        if (infuseTaste) {
            const taste = (options.taste && typeof options.taste === 'object')
                ? options.taste
                : buildVibeTastePayload(isTimeCapsule);
            if (taste) payload.taste = taste;
        }

        const data = await postMusicApi('/api/music/vibe-mix', payload, {
            timeoutMs: VIBE_MIX_TIMEOUT_MS,
            throwOnError: true
        });
        const songs = (Array.isArray(data?.songs) ? data.songs : [])
            .map(normalizeApiSong)
            .filter(Boolean);

        if (songs.length === 0) {
            throw new Error('Could not find playable tracks for this vibe. Try a different prompt.');
        }

        return {
            title: data.title || (isTimeCapsule ? 'Time Capsule' : (payload.prompt || 'Vibe Mix')),
            description: data.description || 'Curated for your moment.',
            styleIndex: Number.isFinite(Number(data.styleIndex)) ? Number(data.styleIndex) : Math.floor(Math.random() * 7),
            songs,
            source: data.source || 'server',
            degraded: Boolean(data.degraded)
        };
    }

    async function generateVibeMix(vibePrompt, options = {}) {
        return fetchServerVibeMix(vibePrompt, options);
    }

    function clearCache() {
        localStorage.removeItem(CACHE_KEY);
    }

    const API_TIMEOUT_MS = 12000;
    const VIBE_MIX_TIMEOUT_MS = 18000;
    const ANON_USER_KEY = 'dtunesAnonymousUserId';

    function resolveApiUserId() {
        try {
            if (window.recommendationClient && typeof window.recommendationClient.getUserId === 'function') {
                const id = window.recommendationClient.getUserId();
                if (id) return id;
            }
        } catch (_) {}
        try {
            if (window.cloudLibrary && cloudLibrary.session && cloudLibrary.session.user && cloudLibrary.session.user.id) {
                return cloudLibrary.session.user.id;
            }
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

    function isOfflineNow() {
        try {
            if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                return window.__dtunesIsOffline();
            }
        } catch (_) {}
        return typeof navigator !== 'undefined' && navigator.onLine === false;
    }

    function normalizeApiSong(song) {
        if (!song) return null;
        try {
            if (window.recommendationClient && typeof window.recommendationClient.toAppSong === 'function') {
                return window.recommendationClient.toAppSong(song);
            }
        } catch (_) {}
        return {
            ...song,
            id: song.saavn_id || song.saavnId || song.id || null,
            name: song.name || song.title || '',
            artist: song.artist || song.primary_artists || song.primaryArtists || 'Unknown Artist',
            img: song.img || song.image_url || song.artwork_url || 'DTunes.svg',
            url: song.url || song.play_url || null,
            duration: song.duration || song.duration_seconds || 0,
            source: song.source || 'recommendation'
        };
    }

    function toIdList(value) {
        if (!Array.isArray(value)) return [];
        return value
            .map(item => (item && typeof item === 'object' ? (item.saavn_id || item.saavnId || item.id) : item))
            .filter(Boolean)
            .map(String);
    }

    async function postMusicApi(path, payload, options = {}) {
        const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
            ? Number(options.timeoutMs)
            : API_TIMEOUT_MS;
        const throwOnError = options.throwOnError === true;
        if (isOfflineNow()) {
            if (throwOnError) {
                const err = new Error('Offline: Please reconnect to curate mixes.');
                err.code = 'OFFLINE';
                throw err;
            }
            return null;
        }
        const init = {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload)
        };
        const timers = [];
        const createSignal = () => {
            if (typeof AbortController === 'undefined') return undefined;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            timers.push(timer);
            return controller.signal;
        };
        try {
            const res = (typeof window !== 'undefined' && window.musicAuth && typeof window.musicAuth.fetchWithAuth === 'function')
                ? await window.musicAuth.fetchWithAuth(path, init, { createSignal })
                : await fetch(path, { ...init, signal: createSignal() });
            if (!res.ok) {
                const err = new Error(
                    res.status === 401
                        ? 'Please sign in to curate a Vibe Mix.'
                        : (res.status === 429
                            ? 'Too many curation requests. Please wait a moment and try again.'
                            : `Curation request failed (HTTP ${res.status}). Please try again.`)
                );
                err.status = res.status;
                throw err;
            }
            return await res.json();
        } catch (e) {
            if (throwOnError) {
                if (e && e.name === 'AbortError') {
                    const timeoutErr = new Error('Vibe Mix curation timed out. Please try again.');
                    timeoutErr.code = 'TIMEOUT';
                    throw timeoutErr;
                }
                throw e;
            }
            return null;
        } finally {
            for (const timer of timers) clearTimeout(timer);
        }
    }

    async function fetchServerMixes(options = {}) {
        const payload = {
            userId: options.userId || resolveApiUserId(),
            limit: options.limit || 20,
            currentQueueIds: toIdList(options.currentQueueIds),
            sessionHistory: Array.isArray(options.sessionHistory) ? options.sessionHistory : [],
            dislikedSongIds: toIdList(options.dislikedSongIds || options.disliked),
            negativeTitles: toIdList(options.negativeTitles)
        };
        if (options.type) payload.type = options.type;
        if (options.taste && typeof options.taste === 'object') payload.taste = options.taste;
        if (options.forceRefresh || options.refresh) payload.forceRefresh = true;
        const data = await postMusicApi('/api/music/mixes', payload);
        if (!data || !Array.isArray(data.mixes) || data.mixes.length === 0) return null;
        return data.mixes.map((mix, i) => ({
            key: mix.key || `daily-mix-${i + 1}`,
            categoryTitle: mix.categoryTitle || mix.title || 'Mix',
            title: mix.title || mix.categoryTitle || 'Mix',
            description: mix.description || '',
            styleIndex: Number.isFinite(Number(mix.styleIndex)) ? Number(mix.styleIndex) : i,
            songs: (Array.isArray(mix.songs) ? mix.songs : []).map(normalizeApiSong).filter(Boolean)
        })).filter(mix => mix.songs.length > 0);
    }

    async function fetchServerAutoplay(options = {}) {
        const disliked = Array.isArray(options.disliked) ? options.disliked : [];
        const negativeTitles = Array.isArray(options.negativeTitles)
            ? options.negativeTitles
            : disliked.map(d => typeof d === 'object' ? (d.name || d.title) : d).filter(Boolean);
        const payload = {
            userId: options.userId || resolveApiUserId(),
            seedSongId: options.seedSongId || options.songId || undefined,
            limit: options.limit || options.count || 8,
            currentQueueIds: toIdList(options.currentQueueIds),
            excludedSongIds: toIdList(options.excludedSongIds || options.dislikedSongIds || options.disliked)
        };
        if (options.seedTitle) payload.seedTitle = options.seedTitle;
        if (options.seedArtist) payload.seedArtist = options.seedArtist;
        if (negativeTitles.length) payload.negativeTitles = negativeTitles;
        if (Array.isArray(options.sessionHistory) && options.sessionHistory.length) {
            payload.sessionHistory = options.sessionHistory;
        }
        const data = await postMusicApi('/api/music/autoplay', payload);
        if (!data || !Array.isArray(data.songs) || data.songs.length === 0) return null;
        return data.songs.map(normalizeApiSong).filter(Boolean);
    }

    function getLocalYourMix() {
        const mix = getFallbackPlaylists()[0] || {};
        return {
            key: 'your-mix',
            categoryTitle: 'Your Mix',
            title: mix.title || 'Your Mix',
            description: mix.description || '',
            styleIndex: Number.isFinite(mix.styleIndex) ? mix.styleIndex : 0,
            songs: mix.songs || []
        };
    }

    window.ai = {
        generateCustomPlaylists,
        generateQueueAutoplay,
        generateNextSimilar,
        generateVibeMix,
        fetchServerVibeMix,
        clearCache,
        fetchServerMixes,
        fetchServerAutoplay,
        getLocalYourMix
    };
})();

(function () {
    const DEFAULT_ENDPOINT = "https://ai.d-verse.in/api/chat";
    const DEFAULT_MODEL = "mercury-3";
    const CACHE_KEY = "dtunes_ai_playlists_cache_v2";

    function attachProvenance(list, { source, degraded, fallbackReason } = {}) {
        if (!Array.isArray(list)) return list;
        const isDegraded = Boolean(degraded || source === 'fallback');
        const resolvedSource = typeof source === 'string' && source
            ? source
            : (isDegraded ? 'fallback' : 'ai');
        list.source = resolvedSource;
        list.degraded = isDegraded;
        if (isDegraded && fallbackReason) {
            list.fallbackReason = fallbackReason;
        }
        return list;
    }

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

    function getPreferredLanguage() {
        try {
            const el = typeof document !== 'undefined' ? document.getElementById('preferred-language-select') : null;
            const fromDom = el && typeof el.value === 'string' ? el.value.trim().toLowerCase() : '';
            if (fromDom) return fromDom;
        } catch (_) {}
        try {
            const fromStorage = typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '';
            return typeof fromStorage === 'string' ? fromStorage.trim().toLowerCase() : '';
        } catch (_) {
            return '';
        }
    }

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

    async function generateCustomPlaylists(history = [], likedSongs = [], librarySongs = [], dislikedSongs = [], force = false, options = {}) {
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

        // 3. Listening stats & total play durations (reuse pre-fetched rows when provided)
        let statsList = [];
        try {
            const prefetchedStats = Array.isArray(options)
                ? options
                : (options && Array.isArray(options.listeningStats) ? options.listeningStats : null);
            let stats = prefetchedStats;
            if (stats === null && window.dverse && window.dverse.dtunes && window.dverse.dtunes.fetchListeningStats) {
                stats = await window.dverse.dtunes.fetchListeningStats(15);
            }
            if (Array.isArray(stats) && stats.length > 0) {
                statsList = stats.map(s => {
                    const tr = s.dtunes_tracks || {};
                    const title = tr.title || s.title || 'Track';
                    const artist = tr.artist || s.artist || 'Artist';
                    const playCount = s.play_count ?? s.playCount ?? 0;
                    const durationMs = s.total_duration_ms ?? s.durationMs ?? 0;
                    const mins = Math.round((durationMs || 0) / 60000);
                    return `"${title}" by ${artist} (${playCount} plays, ~${mins} min listened)`;
                });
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

        const preferredLanguage = getPreferredLanguage();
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
${dislikedList.length > 0 ? dislikedList.join(', ') : 'None'}${preferredLanguage ? `\n\n8. PREFERRED LANGUAGE:\n${preferredLanguage}` : ''}

CURATION INSTRUCTIONS:
- Generate 6 distinct, immersive personalized playlist categories matching different moods, genres, and facets of their taste.
- Ensure diversity across all 6 mixes: do NOT repeat the same artist across multiple mixes.
- Each mix must contain EXACTLY 5 real, popular, widely known songs that exist on streaming platforms.
- Curate evocative, human playlist titles and descriptions that feel like Spotify/Apple Music editorial mixes (e.g. "Midnight Resonance", "Velvet Acoustic", "Sun-Drenched Drive", "Deep Focus & Flow", "High Voltage Anthem", "Nostalgia & Reprises").${preferredLanguage ? `\n- Prioritize songs in ${preferredLanguage} to match the listener's preferred language.` : ''}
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

        let fallbackReason = 'empty_response';
        try {
            const parsed = await callLLM(prompt, systemPrompt);
            const playlists = parsed.playlists || [];
            if (playlists.length > 0) {
                return attachProvenance(playlists, { source: 'ai', degraded: false });
            }
        } catch (e) {
            fallbackReason = 'client_llm_error';
            console.warn("[Recommendations] Playlists generation error, using fallback:", e);
        }

        return attachProvenance(getFallbackPlaylists(), {
            source: 'fallback',
            degraded: true,
            fallbackReason
        });
    }

    async function generateQueueAutoplay(seedTitle, seedArtist, count = 8, dislikedSongs = [], language = '') {
        const dislikedList = (dislikedSongs || []).map(d => typeof d === 'object' ? `"${d.name || d.title}" by ${d.artist || 'Artist'}` : String(d));
        const preferredLanguage = (typeof language === 'string' && language.trim()) ? language.trim().toLowerCase() : getPreferredLanguage();
        
        const prompt = `The listener is currently enjoying "${seedTitle}" by "${seedArtist}".${preferredLanguage ? `\nPreferred language: ${preferredLanguage}. Prioritize songs in ${preferredLanguage} to match the listener's preferred language.` : ''}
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

    async function generateNextSimilar(currentTrackTitle, currentTrackArtist, dislikedSongs = [], language = '') {
        const dislikedList = (dislikedSongs || []).map(d => typeof d === 'object' ? `"${d.name || d.title}" by ${d.artist || 'Artist'}` : String(d));
        const preferredLanguage = (typeof language === 'string' && language.trim()) ? language.trim().toLowerCase() : getPreferredLanguage();
        const prompt = `The user is listening to "${currentTrackTitle}" by "${currentTrackArtist}".${preferredLanguage ? `\nPreferred language: ${preferredLanguage}. Prioritize a song in ${preferredLanguage}.` : ''}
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

    function normalizeLocalTitle(value) {
        return String(value || '')
            .toLowerCase()
            .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
            .replace(/\s*-\s*.*$/, ' ')
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function collectDislikedSignals(explicitDisliked) {
        const raw = Array.isArray(explicitDisliked)
            ? explicitDisliked
            : (typeof state !== 'undefined' && Array.isArray(state.dislikedSongs) ? state.dislikedSongs : []);
        const ids = new Set();
        const titles = new Set();
        const negativeTitles = [];
        const labels = [];
        for (const item of raw) {
            if (!item) continue;
            if (typeof item === 'object') {
                const id = item.saavn_id || item.saavnId || item.id;
                if (id) ids.add(String(id).replace(/^jiosaavn:\/\//, ''));
                const title = item.name || item.title || '';
                const artist = item.artist || item.primary_artists || 'Artist';
                if (title) {
                    titles.add(normalizeLocalTitle(title));
                    negativeTitles.push(title);
                    labels.push(`"${title}" by ${artist}`);
                }
            } else {
                const cleanedId = String(item).replace(/^jiosaavn:\/\//, '');
                if (cleanedId) ids.add(cleanedId);
                const stored = typeof window !== 'undefined' ? window.songStore?.get(item) : null;
                if (stored && (stored.name || stored.title)) {
                    const title = stored.name || stored.title;
                    titles.add(normalizeLocalTitle(title));
                    negativeTitles.push(title);
                    labels.push(`"${title}" by ${stored.artist || 'Artist'}`);
                } else {
                    titles.add(normalizeLocalTitle(item));
                    labels.push(String(item));
                }
            }
        }
        return {
            ids,
            titles,
            dislikedSongIds: [...ids],
            negativeTitles: [...new Set(negativeTitles)],
            labels,
        };
    }

    function filterLocalVibeSongs(songs, dislikedSignals) {
        if (!Array.isArray(songs)) return [];
        const seen = new Set();
        const result = [];
        for (const song of songs) {
            if (!song || typeof song !== 'object') continue;
            const id = song.saavn_id || song.saavnId || song.id;
            const cleanedId = id ? String(id).replace(/^jiosaavn:\/\//, '') : '';
            if (cleanedId && dislikedSignals.ids.has(cleanedId)) continue;
            const title = song.name || song.title || '';
            const normTitle = normalizeLocalTitle(title);
            if (normTitle && dislikedSignals.titles.has(normTitle)) continue;
            const key = cleanedId || `${normTitle}::${normalizeLocalTitle(song.artist || song.primary_artists || '')}`;
            if (!key || seen.has(key)) continue;
            seen.add(key);
            result.push(song);
        }
        return result;
    }

    async function generateVibeMix(vibePrompt, options = {}) {
        if (isOfflineNow()) {
            throw new Error('Offline: Vibe Mix requires an internet connection');
        }
        const { isTimeCapsule = false, infuseTaste = true } = options;

        // Primary path: curated, hydrated, filtered, and deduplicated on the backend
        const serverStatus = { timedOut: false };
        const serverMix = await fetchServerVibeMix(vibePrompt, options, serverStatus);
        if (serverMix && Array.isArray(serverMix.songs) && serverMix.songs.length > 0) {
            return serverMix;
        }

        const dislikedSignals = collectDislikedSignals(options.disliked || options.dislikedSongIds);
        const disliked = dislikedSignals.labels;

        // Gather taste context for local fallback when backend is unreachable
        let tasteContext = '';
        if (infuseTaste && typeof state !== 'undefined') {
            const topArtists = Object.entries(state.artistPlayCounts || {})
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(([artist]) => artist);

            const likedTitles = (state.likedIds || []).slice(0, 10).map(l => {
                const s = typeof l === 'object' ? l : (window.songStore?.get(l) || state.playHistory?.find(h => h.id === l));
                return s ? `"${s.name || s.title}" by ${s.artist || 'Artist'}` : null;
            }).filter(Boolean);

            const recentTitles = (state.playHistory || []).slice(0, 15).map(h => {
                return `"${h.name || h.title}" by ${h.artist || 'Artist'}`;
            });

            // Older history for Time Capsule
            const olderHistory = (state.playHistory || []).slice(10, 40).map(h => {
                return `"${h.name || h.title}" by ${h.artist || 'Artist'}`;
            });

            tasteContext = `
Listener's Taste Profile:
- Top Artists: [${topArtists.join(', ') || 'Various'}]
- Favorite Liked Tracks: [${likedTitles.join(', ') || 'Various'}]
- Recent Plays: [${recentTitles.join(', ') || 'Various'}]
${isTimeCapsule ? `- Older Played Tracks (for rediscovery & time capsule nostalgia): [${olderHistory.join(', ') || likedTitles.join(', ')}]` : ''}
`;
        }

        const preferredLanguage = typeof options.language === 'string'
            ? options.language.trim().toLowerCase()
            : getPreferredLanguage();
        const languageBlock = preferredLanguage ? `\nPreferred Language: ${preferredLanguage}` : '';
        const languageRequirement = preferredLanguage
            ? `\n- Prioritize songs in ${preferredLanguage} to match the listener's preferred language.`
            : '';

        let systemInstruction = "You are an expert music curator and playlist architect. Return ONLY valid raw JSON with schema: {\"title\": \"string\", \"description\": \"string\", \"styleIndex\": number (0-6), \"songs\": [{\"title\": \"string\", \"artist\": \"string\"}]}. No markdown formatting.";

        let userPrompt = '';
        if (isTimeCapsule) {
            userPrompt = `Curate a "Musical Time Capsule" playlist for this listener to rediscover forgotten favorites, signature anthems, and deep cuts from their past listening habits.${languageBlock}
${tasteContext}
Strict Exclusions (NEVER recommend): [${disliked.length > 0 ? disliked.join(', ') : 'None'}]

Requirements:
- Curate an evocative, nostalgic title (e.g., "Rewind & Resonance", "Nostalgia Capsule", "Forgotten Echoes").
- Write an engaging 1-sentence description capturing their personal music journey.
- Include 8 to 10 real, popular songs that match their past listening era and favorite artists, blending beloved tracks with related nostalgic discoveries.${languageRequirement}
- Ensure artist diversity (max 2 tracks per artist).
- Strictly obey negative exclusions.`;
        } else {
            userPrompt = `Curate a "Vibe Mix" playlist tailored to this mood / request: "${vibePrompt || 'Feel Good Vibes'}".${languageBlock}
${tasteContext}
Strict Exclusions (NEVER recommend): [${disliked.length > 0 ? disliked.join(', ') : 'None'}]

Requirements:
- Curate a human, aesthetic playlist title fitting the vibe (e.g. "Velvet Midnight", "Golden Hour Drift", "Sunday Morning Brew").
- Write an evocative 1-sentence description.
- Pick a styleIndex between 0 and 6.
- Curate 8 to 10 real, popular songs available on major streaming platforms matching this exact mood and acoustic feel ${infuseTaste ? 'while aligning seamlessly with the listener\'s music taste' : ''}.${languageRequirement}
- Ensure artist variety (no duplicate artists).
- Strictly obey negative exclusions.`;
        }

        if (!serverStatus.timedOut) {
            try {
                const parsed = await callLLM(userPrompt, systemInstruction);
                const filtered = filterLocalVibeSongs(parsed?.songs, dislikedSignals);
                if (parsed && filtered.length > 0) {
                    return {
                        title: parsed.title || (isTimeCapsule ? "Time Capsule" : "Vibe Mix"),
                        description: parsed.description || "Curated for your moment.",
                        styleIndex: typeof parsed.styleIndex === 'number' ? parsed.styleIndex : Math.floor(Math.random() * 7),
                        songs: filtered
                    };
                }
            } catch (e) {
                console.warn("[VibeMix] Local AI fallback failed:", e);
            }
        }

        // Filtered local fallback when both backend and local LLM are unreachable
        const localPool = [];
        if (typeof state !== 'undefined') {
            const historySource = isTimeCapsule
                ? [...(state.playHistory || []).slice(10, 40), ...(state.playHistory || []).slice(0, 10)]
                : (state.playHistory || []);
            for (const h of historySource) {
                if (h && (h.name || h.title)) localPool.push(h);
            }
            for (const l of (state.likedIds || [])) {
                const s = typeof l === 'object' ? l : window.songStore?.get(l);
                if (s && (s.name || s.title)) localPool.push(s);
            }
        }
        const filteredLocal = filterLocalVibeSongs(localPool, dislikedSignals).slice(0, 10);
        if (filteredLocal.length > 0) {
            return {
                title: isTimeCapsule ? "Time Capsule Rewind" : (vibePrompt || "Vibe Mix"),
                description: "Built from your local listening history while the server was unreachable.",
                styleIndex: 1,
                songs: filteredLocal
            };
        }

        const emergencyFallback = filterLocalVibeSongs([
            { title: "Blinding Lights", artist: "The Weeknd" },
            { title: "Levitating", artist: "Dua Lipa" },
            { title: "Get Lucky", artist: "Daft Punk" },
            { title: "Cruel Summer", artist: "Taylor Swift" },
            { title: "Midnight City", artist: "M83" },
            { title: "Heat Waves", artist: "Glass Animals" },
            { title: "As It Was", artist: "Harry Styles" },
            { title: "Riptide", artist: "Vance Joy" }
        ], dislikedSignals);

        return {
            title: isTimeCapsule ? "Time Capsule Rewind" : (vibePrompt || "Vibe Mix"),
            description: "Handcrafted collection curated for your mood.",
            styleIndex: 1,
            songs: emergencyFallback
        };
    }

    function clearCache() {
        localStorage.removeItem(CACHE_KEY);
    }

    const API_TIMEOUT_MS = 18000;
    const ANON_USER_KEY = 'dtunesAnonymousUserId';
    const lastApiTimeoutByPath = Object.create(null);

    function didServerRequestTimeout(path) {
        return Boolean(path && lastApiTimeoutByPath[path]);
    }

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

    async function postMusicApi(path, payload, status = null) {
        lastApiTimeoutByPath[path] = false;
        if (status && typeof status === 'object') status.timedOut = false;
        if (isOfflineNow()) return null;
        let controller = null;
        let timer = null;
        let timedOut = false;
        try {
            if (typeof AbortController !== 'undefined') {
                controller = new AbortController();
                timer = setTimeout(() => {
                    timedOut = true;
                    controller.abort();
                }, API_TIMEOUT_MS);
            }
            const reqInit = {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
                signal: controller ? controller.signal : undefined
            };
            const musicAuth = (typeof window !== 'undefined' && window.musicAuth) ? window.musicAuth : null;
            let res;
            if (musicAuth && typeof musicAuth.fetchWithAuth === 'function') {
                res = await musicAuth.fetchWithAuth(path, reqInit);
            } else {
                const token = (typeof window !== 'undefined' && window.cloudLibrary?.session?.access_token) || null;
                if (typeof token === 'string' && token.trim()) {
                    reqInit.headers.Authorization = `Bearer ${token.trim()}`;
                }
                res = await fetch(path, reqInit);
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
        } catch (e) {
            const abortedOnTimeout = timedOut || (e && (e.name === 'AbortError' || e.name === 'TimeoutError'));
            lastApiTimeoutByPath[path] = Boolean(abortedOnTimeout);
            if (status && typeof status === 'object') status.timedOut = Boolean(abortedOnTimeout);
            return null;
        } finally {
            if (timer) clearTimeout(timer);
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
        if (options.language) payload.language = options.language;
        if (options.type) payload.type = options.type;
        if (options.taste && typeof options.taste === 'object') payload.taste = options.taste;
        const data = await postMusicApi('/api/music/mixes', payload);
        if (!data || !Array.isArray(data.mixes) || data.mixes.length === 0) return null;
        const degraded = Boolean(data.degraded);
        const degradationReason = data.degradationReason || null;
        const mixes = data.mixes.map((mix, i) => ({
            key: mix.key || `daily-mix-${i + 1}`,
            categoryTitle: mix.categoryTitle || mix.title || 'Mix',
            title: mix.title || mix.categoryTitle || 'Mix',
            description: mix.description || '',
            styleIndex: Number.isFinite(Number(mix.styleIndex)) ? Number(mix.styleIndex) : i,
            songs: (Array.isArray(mix.songs) ? mix.songs : []).map(normalizeApiSong).filter(Boolean),
            ...(degraded ? { degraded: true, degradationReason } : {})
        })).filter(mix => mix.songs.length > 0);
        if (mixes.length === 0) return null;
        if (degraded) {
            mixes.degraded = true;
            mixes.degradationReason = degradationReason;
        }
        return attachProvenance(mixes, {
            source: data.source,
            degraded: data.degraded,
            fallbackReason: data.fallbackReason
        });
    }

    async function fetchServerAutoplay(options = {}, status = null) {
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
        if (options.language) payload.language = options.language;
        if (negativeTitles.length) payload.negativeTitles = negativeTitles;
        if (Array.isArray(options.sessionHistory) && options.sessionHistory.length) {
            payload.sessionHistory = options.sessionHistory;
        }
        const data = await postMusicApi('/api/music/autoplay', payload, status);
        if (!data || !Array.isArray(data.songs) || data.songs.length === 0) return null;
        const songs = data.songs.map(normalizeApiSong).filter(Boolean);
        if (songs.length === 0) return null;
        if (data.degraded) {
            songs.degraded = true;
            songs.degradationReason = data.degradationReason || null;
        }
        return songs;
    }

    function buildClientVibeTaste(infuseTaste) {
        if (!infuseTaste || typeof state === 'undefined') return null;
        const artists = Object.entries(state.artistPlayCounts || {})
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10)
            .map(([name, count]) => ({ name, count: Number(count) || 0 }));
        const liked = (state.likedIds || []).slice(0, 20).map(item => {
            const s = typeof item === 'object' ? item : (window.songStore?.get(item) || state.playHistory?.find(h => h.id === item));
            return s ? { title: s.name || s.title || '', artist: s.artist || s.primary_artists || '' } : null;
        }).filter(s => s && s.title);
        const history = (state.playHistory || []).slice(0, 45).map(h => ({
            title: h.name || h.title || '',
            artist: h.artist || h.primary_artists || '',
            duration: Number(h.duration) || 0,
            playedAt: h.playedAt || h.played_at || ''
        })).filter(s => s.title);
        if (!artists.length && !liked.length && !history.length) return null;
        return { artists, liked, history };
    }

    async function fetchServerVibeMix(vibePrompt, options = {}, status = null) {
        const isTimeCapsule = Boolean(options.isTimeCapsule);
        const infuseTaste = options.infuseTaste !== false;
        const dislikedSignals = collectDislikedSignals(options.disliked || options.dislikedSongIds);
        const extraNegatives = Array.isArray(options.negativeTitles) ? options.negativeTitles : [];
        const negativeTitles = [...new Set([...dislikedSignals.negativeTitles, ...extraNegatives])].filter(Boolean);

        const payload = {
            userId: options.userId || resolveApiUserId(),
            prompt: typeof vibePrompt === 'string' ? vibePrompt.trim() : '',
            isTimeCapsule,
            infuseTaste,
            limit: options.limit || 10,
            currentQueueIds: toIdList(options.currentQueueIds || (typeof state !== 'undefined' ? state.queue : [])),
            dislikedSongIds: toIdList(options.dislikedSongIds || options.disliked || dislikedSignals.dislikedSongIds),
            excludedSongIds: toIdList(options.excludedSongIds),
            negativeTitles
        };
        const resolvedLanguage = typeof options.language === 'string'
            ? options.language.trim().toLowerCase()
            : getPreferredLanguage();
        if (resolvedLanguage) payload.language = resolvedLanguage;
        if (Array.isArray(options.sessionHistory) && options.sessionHistory.length) {
            payload.sessionHistory = options.sessionHistory;
        }
        const taste = options.taste && typeof options.taste === 'object'
            ? options.taste
            : buildClientVibeTaste(infuseTaste);
        if (taste) payload.taste = taste;

        const data = await postMusicApi('/api/music/vibe-mix', payload, status);
        if (!data || !Array.isArray(data.songs) || data.songs.length === 0) return null;

        const songs = data.songs
            .map(normalizeApiSong)
            .filter(s => s && typeof s.url === 'string' && s.url.trim() && typeof s.img === 'string' && s.img.trim() && !s.img.includes('DTunes.svg'));

        if (songs.length === 0) return null;

        return {
            title: data.title || (isTimeCapsule ? 'Time Capsule' : (payload.prompt || 'Vibe Mix')),
            description: data.description || 'Personalized tracks curated for your vibe.',
            styleIndex: Number.isFinite(Number(data.styleIndex)) ? Number(data.styleIndex) : (isTimeCapsule ? 2 : 0),
            songs,
            hydrated: true,
            ...(data.degraded ? { degraded: true, degradationReason: data.degradationReason || null } : {})
        };
    }

    function getLocalYourMix(explicitDisliked) {
        const fallbackPlaylists = getFallbackPlaylists();
        const mix = fallbackPlaylists[0] || {};
        const dislikedSignals = collectDislikedSignals(explicitDisliked);
        const targetSize = Array.isArray(mix.songs) && mix.songs.length > 0 ? mix.songs.length : 5;
        let songs = filterLocalVibeSongs(mix.songs || [], dislikedSignals);
        if (songs.length < 2) {
            const extraPool = fallbackPlaylists.slice(1).flatMap(pl => (pl && Array.isArray(pl.songs)) ? pl.songs : []);
            songs = filterLocalVibeSongs([...songs, ...extraPool], dislikedSignals).slice(0, targetSize);
        }
        return {
            key: 'your-mix',
            categoryTitle: 'Your Mix',
            title: mix.title || 'Your Mix',
            description: mix.description || '',
            styleIndex: Number.isFinite(mix.styleIndex) ? mix.styleIndex : 0,
            songs,
            isFallback: true
        };
    }

    window.ai = {
        API_TIMEOUT_MS,
        generateCustomPlaylists,
        generateQueueAutoplay,
        generateNextSimilar,
        generateVibeMix,
        clearCache,
        fetchServerMixes,
        fetchServerAutoplay,
        fetchServerVibeMix,
        didServerRequestTimeout,
        getLocalYourMix
    };
})();

        // ============================================
        // STATE & PERSISTENCE
        // ============================================
        const EQ_BANDS = [
            { key: 'eq32', label: '32Hz', subLabel: 'Sub-Bass', frequency: 32, type: 'lowshelf', q: 0.707 },
            { key: 'eq64', label: '64Hz', subLabel: 'Punch', frequency: 64, type: 'peaking', q: 1.414 },
            { key: 'eq125', label: '125Hz', subLabel: 'Warmth', frequency: 125, type: 'peaking', q: 1.414 },
            { key: 'eq250', label: '250Hz', subLabel: 'Body', frequency: 250, type: 'peaking', q: 1.414 },
            { key: 'eq500', label: '500Hz', subLabel: 'Mid', frequency: 500, type: 'peaking', q: 1.414 },
            { key: 'eq1k', label: '1kHz', subLabel: 'Vocal', frequency: 1000, type: 'peaking', q: 1.414 },
            { key: 'eq2k', label: '2kHz', subLabel: 'Presence', frequency: 2000, type: 'peaking', q: 1.414 },
            { key: 'eq4k', label: '4kHz', subLabel: 'Detail', frequency: 4000, type: 'peaking', q: 1.414 },
            { key: 'eq8k', label: '8kHz', subLabel: 'Brilliance', frequency: 8000, type: 'peaking', q: 1.414 },
            { key: 'eq16k', label: '16kHz', subLabel: 'Air', frequency: 16000, type: 'highshelf', q: 0.707 }
        ];
        const EQ_PRESETS = {
            flat: {
                id: 'flat',
                name: 'Flat',
                icon: '⚖️',
                desc: 'True studio master reproduction',
                values: { eq32: 0, eq64: 0, eq125: 0, eq250: 0, eq500: 0, eq1k: 0, eq2k: 0, eq4k: 0, eq8k: 0, eq16k: 0 }
            },
            bass_boost: {
                id: 'bass_boost',
                name: 'Bass Boost',
                icon: '🔊',
                desc: 'Deep sub-bass & punchy kick with zero crackle',
                values: { eq32: 6, eq64: 5, eq125: 3, eq250: 1, eq500: 0, eq1k: 0, eq2k: 1, eq4k: 2, eq8k: 2, eq16k: 1 }
            },
            sub_heavy: {
                id: 'sub_heavy',
                name: 'Sub-Bass Max',
                icon: '💥',
                desc: 'Massive low-end rumble for heavy 808s and EDM',
                values: { eq32: 8, eq64: 7, eq125: 4, eq250: 1, eq500: -1, eq1k: 0, eq2k: 1, eq4k: 2, eq8k: 3, eq16k: 2 }
            },
            vocal: {
                id: 'vocal',
                name: 'Vocal Clarity',
                icon: '🎙️',
                desc: 'Crisp upfront voices and reduced low-end muddiness',
                values: { eq32: -3, eq64: -2, eq125: 0, eq250: 2, eq500: 4, eq1k: 5, eq2k: 4, eq4k: 3, eq8k: 2, eq16k: 1 }
            },
            hiphop: {
                id: 'hiphop',
                name: 'Hip-Hop / R&B',
                icon: '🎧',
                desc: 'Deep 808 weight with snappy punch and crisp hi-hats',
                values: { eq32: 7, eq64: 6, eq125: 3, eq250: 0, eq500: -1, eq1k: 1, eq2k: 2, eq4k: 3, eq8k: 4, eq16k: 3 }
            },
            electronic: {
                id: 'electronic',
                name: 'Electronic / EDM',
                icon: '⚡',
                desc: 'Driving bass foundation with wide, energized synth presence',
                values: { eq32: 6, eq64: 5, eq125: 2, eq250: -1, eq500: 0, eq1k: 1, eq2k: 3, eq4k: 4, eq8k: 5, eq16k: 4 }
            },
            rock: {
                id: 'rock',
                name: 'Rock & Metal',
                icon: '🎸',
                desc: 'Punchy kick, scooped boxiness, and roaring guitars',
                values: { eq32: 5, eq64: 4, eq125: 2, eq250: -1, eq500: -2, eq1k: 1, eq2k: 3, eq4k: 5, eq8k: 5, eq16k: 4 }
            },
            pop: {
                id: 'pop',
                name: 'Pop / Modern',
                icon: '✨',
                desc: 'Radio-ready balance with tight bass and shimmering highs',
                values: { eq32: 4, eq64: 3, eq125: 2, eq250: 0, eq500: 1, eq1k: 2, eq2k: 3, eq4k: 4, eq8k: 4, eq16k: 3 }
            },
            late_night: {
                id: 'late_night',
                name: 'Late Night',
                icon: '🌙',
                desc: 'Warm, fatigue-free audio for smooth evening listening',
                values: { eq32: 3, eq64: 3, eq125: 2, eq250: 1, eq500: 0, eq1k: -1, eq2k: -2, eq4k: -3, eq8k: -4, eq16k: -5 }
            },
            treble: {
                id: 'treble',
                name: 'Treble & Air',
                icon: '🪶',
                desc: 'Enhanced brilliance, acoustic strings, and sparkle',
                values: { eq32: -2, eq64: -1, eq125: 0, eq250: 0, eq500: 1, eq1k: 2, eq2k: 4, eq4k: 6, eq8k: 7, eq16k: 8 }
            }
        };
        const FLAT_EQUALIZER = Object.fromEntries(EQ_BANDS.map((band) => [band.key, 0]));
        const getCurrentPresetId = (eqMap = state.equalizer) => {
            for (const [key, preset] of Object.entries(EQ_PRESETS)) {
                const matches = EQ_BANDS.every(band => Number(eqMap[band.key] || 0) === Number(preset.values[band.key] || 0));
                if (matches) return key;
            }
            return 'custom';
        };
        const normalizeEqualizerSettings = (stored = {}) => {
            const normalized = { ...FLAT_EQUALIZER };
            EQ_BANDS.forEach((band) => {
                if (Number.isFinite(Number(stored[band.key]))) normalized[band.key] = Number(stored[band.key]);
            });
            if (Number.isFinite(Number(stored.bass))) {
                normalized.eq32 = normalized.eq64 = normalized.eq125 = Number(stored.bass);
            }
            if (Number.isFinite(Number(stored.mid))) {
                normalized.eq500 = normalized.eq1k = normalized.eq2k = Number(stored.mid);
            }
            if (Number.isFinite(Number(stored.treble))) {
                normalized.eq4k = normalized.eq8k = normalized.eq16k = Number(stored.treble);
            }
            return normalized;
        };

        const safeStorage = {
            get: (key, fallback = null) => {
                try {
                    const v = localStorage.getItem(key);
                    return v !== null && v !== undefined ? v : fallback;
                } catch (_) {
                    return fallback;
                }
            },
            getJSON: (key, fallback = null) => {
                try {
                    const v = localStorage.getItem(key);
                    return v ? JSON.parse(v) : fallback;
                } catch (_) {
                    return fallback;
                }
            },
            set: (key, val) => {
                try { localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val)); } catch (_) {}
            },
            remove: (key) => {
                try { localStorage.removeItem(key); } catch (_) {}
            }
        };

        const parseStoredVolume = (key, fallback, { allowZero = true } = {}) => {
            const raw = safeStorage.get(key, null);
            if (raw === null || raw === undefined || String(raw).trim() === '') return fallback;
            const parsed = Number(raw);
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return fallback;
            if (!allowZero && parsed <= 0) return fallback;
            return parsed;
        };

        const state = { 
            queue: safeStorage.getJSON('savedQueue', safeStorage.getJSON('playbackState', {}).q || []),
            userQueue: safeStorage.getJSON('savedUserQueue', safeStorage.getJSON('playbackState', {}).uq || []),
            idx: -1, playing: false, loading: false, loaded: false,
            shuffle: safeStorage.get('playShuffle') === 'true',
            repeat: parseInt(safeStorage.get('playRepeat', '0'), 10) || 0,
            showRemainingTime: safeStorage.get('dtunes_show_remaining_time', '0') === '1',
            volume: parseStoredVolume('audioVolume', 1),
            lastNonZeroVolume: parseStoredVolume('lastNonZeroVolume', 0.8, { allowZero: false }),
            shuffledOrder: [], shufflePointer: 0, _audioRetryCount: 0,
            pendingResumeTime: null,
            currentTrack: null,
            likedIds: safeStorage.getJSON('likedIds', []),
            dislikedSongs: safeStorage.getJSON('dislikedSongs', []),
            libraryIds: safeStorage.getJSON('libraryIds', []),
            likedArtists: safeStorage.getJSON('likedArtists', []),
            playHistory: safeStorage.getJSON('playHistory', []),
            searchHistory: safeStorage.getJSON('searchHistory', safeStorage.getJSON('recentSearches', [])),
            artistPlayCounts: safeStorage.getJSON('artistPlayCounts', {}),
            playlists: safeStorage.getJSON('playlists', {}),
            playlistStyles: safeStorage.getJSON('playlistStyles', {}),
            username: safeStorage.get('dtunes_guest_username', '') || safeStorage.get('username', 'Guest User'),
            avatarUrl: safeStorage.get('avatarUrl', ''),
            quality: safeStorage.get('audioQuality', 'high'),
            reduceMotion: safeStorage.get('reduceMotion', 'false') === 'true',
            equalizer: normalizeEqualizerSettings(safeStorage.getJSON('equalizerSettings', {})),
            forYouSongs: [],
            quickPicks: [],
            discoverMixes: {},
            searchDebounce: null, hoverProgress: -1, lastHoverProgress: 0.5, isDragging: false, 
            upNextTriggered: false, queueExpanded: false, songDetailsExpanded: false, queueMode: null, sidebarMode: 'queue', fullscreenMode: false, fullscreenTab: 'split', activeQueueTab: 'upnext', mobileSearchOriginView: null, mobileQueueAutoOpened: false, nextTrackPreloadId: null,
            wasPlayingBeforeHidden: false, userPaused: false, historyDirty: false
        };
        window.state = state;

        const deviceMode = {
            detectMobileBrowser: () => {
                if (typeof window.__dtunesDetectMobileBrowser === 'function') {
                    return window.__dtunesDetectMobileBrowser();
                }
                const ua = navigator.userAgent || '';
                const hasTouch = (navigator.maxTouchPoints || 0) > 0;
                const desktopRequestUA = (
                    /(Windows NT|X11; Linux x86_64|CrOS)/i.test(ua) ||
                    (/(Macintosh)/i.test(ua) && !hasTouch)
                ) && !/(Android|iPhone|iPad|iPod)/i.test(ua);
                const uaDataMobile = !!(navigator.userAgentData && navigator.userAgentData.mobile);
                const hasMobileToken = /(android|iphone|ipod|ipad|iemobile|opera mini|mobile|blackberry|windows phone)/i.test(ua);
                const coarsePointer = !!(window.matchMedia && (window.matchMedia('(any-pointer: coarse)').matches || window.matchMedia('(pointer: coarse)').matches));
                const noHover = !!(window.matchMedia && window.matchMedia('(any-hover: none)').matches);
                const shortestViewport = Math.min(window.innerWidth || 0, window.innerHeight || 0);
                const shortestScreen = Math.min(window.screen?.width || shortestViewport, window.screen?.height || shortestViewport);
                const likelyHandheld = hasTouch && (coarsePointer || noHover) && (shortestViewport <= 1024 || shortestScreen <= 1366);
                if (uaDataMobile) return true;
                if (desktopRequestUA) return false;
                if (hasMobileToken) return true;
                if (likelyHandheld) return true;
                return false;
            },

            resolveMode: () => {
                return deviceMode.detectMobileBrowser() ? 'mobile' : 'desktop';
            },

            isMobileUI: () => document.documentElement.getAttribute('data-ui-mode') === 'mobile',

            apply: () => {
                const resolvedMode = deviceMode.resolveMode();

                document.documentElement.setAttribute('data-ui-mode', resolvedMode);
                document.documentElement.setAttribute('data-ui-preference', 'browser');
                document.documentElement.setAttribute('data-ui-detected-mobile', deviceMode.detectMobileBrowser() ? '1' : '0');

                if (resolvedMode !== 'mobile') {
                    document.body.classList.remove('mobile-player-open');
                    document.body.classList.remove('mobile-search-open');
                    document.documentElement.style.setProperty('--mobile-keyboard-offset', '0px');
                }

                if (typeof ui !== 'undefined' && typeof ui.setMobileNavActive === 'function') {
                    ui.setMobileNavActive(typeof ui.getCurrentView === 'function' ? ui.getCurrentView() : 'home');
                }
                if (typeof ui !== 'undefined' && typeof ui.updateMobileSearchPosition === 'function') {
                    ui.updateMobileSearchPosition();
                }
            }
        };


        const stripTouchHoverClasses = () => {
            if (!deviceMode.isMobileUI()) return;
            document.querySelectorAll('[class*="hover:"], [class*="group-hover:"]').forEach((el) => {
                const kept = String(el.className)
                    .split(/\s+/)
                    .filter(Boolean)
                    .filter(cls => !cls.includes('hover:') && !cls.includes('group-hover:'));
                el.className = kept.join(' ');
            });
        };

        window.__stripTouchHoverClasses = stripTouchHoverClasses;

        const haptics = {
            presets: {
                success: [{ duration: 30, intensity: 0.5 }, { delay: 60, duration: 40, intensity: 1 }],
                warning: [{ duration: 40, intensity: 0.8 }, { delay: 100, duration: 40, intensity: 0.6 }],
                error: [{ duration: 40, intensity: 0.7 }, { delay: 40, duration: 40, intensity: 0.7 }, { delay: 40, duration: 40, intensity: 0.9 }, { delay: 40, duration: 50, intensity: 0.6 }],
                light: [{ duration: 15, intensity: 0.4 }],
                medium: [{ duration: 25, intensity: 0.7 }],
                heavy: [{ duration: 35, intensity: 1 }],
                soft: [{ duration: 40, intensity: 0.5 }],
                rigid: [{ duration: 10, intensity: 1 }],
                selection: [{ duration: 8, intensity: 0.3 }],
                nudge: [{ duration: 80, intensity: 0.8 }, { delay: 80, duration: 50, intensity: 0.3 }],
                buzz: [{ duration: 1000, intensity: 1 }]
            },
            lastPulseAt: 0,
            minPulseGapMs: 30,

            canVibrate: () => {
                if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
                if (document.visibilityState !== 'visible') return false;
                if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
                return true;
            },

            resolvePattern: (presetOrPattern) => {
                if (Array.isArray(presetOrPattern)) return presetOrPattern;
                return haptics.presets[presetOrPattern] || haptics.presets.selection;
            },

            toVibrationSequence: (pattern, intensity = 1) => {
                const safeIntensity = Math.max(0.2, Math.min(1, intensity));
                const sequence = [];
                pattern.forEach((step) => {
                    const delay = Number.isFinite(step.delay) ? Math.max(0, Math.round(step.delay)) : 0;
                    const rawDuration = Number.isFinite(step.duration) ? Math.max(1, Math.min(1000, step.duration)) : 0;
                    const stepIntensity = Number.isFinite(step.intensity) ? Math.max(0.1, Math.min(1, step.intensity)) : 1;
                    const duration = Math.max(1, Math.round(rawDuration * stepIntensity * safeIntensity));
                    if (delay > 0) sequence.push(delay);
                    if (duration > 0) sequence.push(duration);
                });
                return sequence.length > 0 ? sequence : [8];
            },

            trigger: (preset = 'selection', options = {}) => {
                if (!haptics.canVibrate()) {
                    if (typeof window.haptic === 'function' && document.visibilityState === 'visible') {
                        const map = { warning: 'warn', light: 'tap', medium: 'select', heavy: 'success', rigid: 'tap', soft: 'tap', selection: 'select', nudge: 'warn', buzz: 'error' };
                        window.haptic(map[preset] || preset);
                    }
                    return;
                }

                const now = Date.now();
                if (now - haptics.lastPulseAt < haptics.minPulseGapMs) return;
                haptics.lastPulseAt = now;

                const pattern = haptics.resolvePattern(preset);
                const sequence = haptics.toVibrationSequence(pattern, Number.isFinite(options.intensity) ? options.intensity : 1);

                try { navigator.vibrate(sequence); } catch (e) {}
            },

            pulse: (pattern = 'tap') => {
                const legacyMap = {
                    tap: 'selection',
                    soft: 'light',
                    medium: 'medium',
                    strong: 'heavy'
                };
                haptics.trigger(legacyMap[pattern] || pattern);
            }
        };

        const SONG_STORE_MAX_ENTRIES = 1200;
        const songStore = {
            songs: new Map(),
            counter: 0,
            add: (song) => {
                if (!song) return '';
                const canonicalSong = (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(song)
                    : song;
                const rawId = canonicalSong.id ?? canonicalSong.saavn_id;
                const key = (rawId !== undefined && rawId !== null && String(rawId) !== '')
                    ? String(rawId)
                    : `tmp_${songStore.counter++}`;
                if (songStore.songs.has(key)) {
                    songStore.songs.delete(key);
                }
                songStore.songs.set(key, canonicalSong);
                while (songStore.songs.size > SONG_STORE_MAX_ENTRIES) {
                    const oldestKey = songStore.songs.keys().next().value;
                    if (oldestKey === undefined) break;
                    songStore.songs.delete(oldestKey);
                }
                return key;
            },
            get: (id) => {
                if (id === undefined || id === null) return undefined;
                return songStore.songs.get(String(id));
            },
            getByTrackId: (id) => {
                if (id === undefined || id === null) return undefined;
                return songStore.songs.get(String(id));
            },
            clear: () => {
                songStore.songs.clear();
                songStore.counter = 0;
            }
        };
        if (typeof window !== 'undefined') window.songStore = songStore;

        const SHELF_STORE_MAX_ENTRIES = 60;
        const shelfStore = {
            shelves: new Map(),
            set: (shelfId, songs) => {
                if (!shelfId || !Array.isArray(songs)) return '';
                const key = String(shelfId);
                if (shelfStore.shelves.has(key)) {
                    shelfStore.shelves.delete(key);
                }
                shelfStore.shelves.set(key, songs.filter(Boolean));
                while (shelfStore.shelves.size > SHELF_STORE_MAX_ENTRIES) {
                    const oldestKey = shelfStore.shelves.keys().next().value;
                    if (oldestKey === undefined) break;
                    shelfStore.shelves.delete(oldestKey);
                }
                return key;
            },
            get: (shelfId) => {
                if (shelfId === undefined || shelfId === null) return undefined;
                return shelfStore.shelves.get(String(shelfId));
            },
            delete: (shelfId) => {
                if (shelfId === undefined || shelfId === null) return false;
                return shelfStore.shelves.delete(String(shelfId));
            },
            clear: () => {
                shelfStore.shelves.clear();
            }
        };
        if (typeof window !== 'undefined') window.shelfStore = shelfStore;

        // Cross-client song shape. The web player and the Android app share the
        // `dtunes_playback_state` / `dtunes_history` rows but name their fields
        // differently (`name` vs `title`, `img` vs `artwork_url`, `duration` in
        // seconds vs `duration_ms`). Normalize to the web player's shape on the way
        // in, and write both spellings on the way out so either client can resume
        // what the other saved.
        const normalizeSongShape = (song) => {
            if (!song || typeof song !== 'object') return song;
            const id = String(song.id ?? song.track_id ?? song.trackId ?? '');
            const title = song.title || song.name || song.track_name || 'Unknown Track';
            const artist = song.artist || song.artists || song.artist_name || '';
            const artistId = String(
                song.artistId
                ?? song.artist_id
                ?? song.artists?.primary?.[0]?.id
                ?? (typeof song.primaryArtistsId === 'string' ? song.primaryArtistsId.split(',')[0].trim() : '')
                ?? ''
            ).trim();
            const albumObj = (song.album && typeof song.album === 'object') ? song.album : null;
            const album = (albumObj ? (albumObj.name || albumObj.title || '') : (typeof song.album === 'string' ? song.album : ''))
                || song.album_name
                || song.albumTitle
                || '';
            const albumId = String(song.albumId ?? song.album_id ?? albumObj?.id ?? '').trim();
            const artwork = song.img || song.artwork_url || song.artworkUrl || song.image || song.cover || 'DTunes.svg';
            const durationMsRaw = Number(song.duration_ms ?? song.durationMs);
            const durationRaw = Number(song.duration ?? song.durationSec);
            const durationSec = Number.isFinite(durationMsRaw) && durationMsRaw > 0
                ? Math.round(durationMsRaw / 1000)
                : (Number.isFinite(durationRaw) && durationRaw > 0
                    ? (durationRaw > 100000 ? Math.round(durationRaw / 1000) : durationRaw)
                    : undefined);
            const url = typeof song.url === 'string' && song.url.startsWith('http') ? song.url : undefined;
            const normalized = {
                ...song,
                id,
                name: title,
                title,
                artist,
                ...(artistId ? { artistId } : {}),
                album,
                ...(albumId ? { albumId } : {}),
                img: artwork,
                artwork_url: artwork,
                ...(durationSec ? { duration: durationSec, duration_ms: Math.round(durationSec * 1000) } : {}),
                ...(url ? { url } : {}),
                source: song.source || 'jiosaavn'
            };
            return (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                ? utils.applyCanonicalArtwork(normalized)
                : normalized;
        };

        const firstArray = (...candidates) => candidates.find((value) => Array.isArray(value)) || null;

        // Playback position in seconds. `time` is seconds, `positionMs` is
        // milliseconds and bare `position` is disambiguated by magnitude.
        const playbackTimeSeconds = (data) => {
            const explicitMs = Number(data?.positionMs ?? data?.position_ms ?? data?.position_millis ?? data?.positionMillis);
            if (Number.isFinite(explicitMs)) return explicitMs / 1000;
            const explicitSec = Number(data?.time ?? data?.positionSec ?? data?.position_sec ?? data?.seconds);
            if (Number.isFinite(explicitSec)) return explicitSec;
            const ambiguous = Number(data?.position ?? data?.current_position);
            if (Number.isFinite(ambiguous)) return ambiguous >= 1000 ? ambiguous / 1000 : ambiguous;
            return 0;
        };

        const persist = {
            snapshot: () => {
                const rawAudioTime = Number.isFinite(audio?.currentTime) ? audio.currentTime : 0;
                const timeSec = rawAudioTime > 0
                    ? rawAudioTime
                    : (Number.isFinite(state.pendingResumeTime) && state.pendingResumeTime > 0 ? state.pendingResumeTime : 0);
                const durationSec = Number.isFinite(audio?.duration) ? audio.duration : null;
                const index = Number.isFinite(state.idx) ? state.idx : 0;
                const updatedAt = new Date().toISOString();
                const queue = (state.queue || []).map(normalizeSongShape);
                const shuffledOrder = Array.isArray(state.shuffledOrder) ? [...state.shuffledOrder] : [];
                const shufflePointer = Number.isFinite(state.shufflePointer) ? state.shufflePointer : 0;
                return {
                    schema: 2,
                    track: state.currentTrack ? normalizeSongShape(state.currentTrack) : null,
                    // Legacy keys kept for older clients, plus the aliases the Android
                    // app reads and writes (`queue`/`index`/`positionMs`/`isPlaying`).
                    q: queue,
                    queue,
                    uq: (state.userQueue || []).map(normalizeSongShape),
                    userQueue: (state.userQueue || []).map(normalizeSongShape),
                    idx: index,
                    index,
                    time: timeSec,
                    positionMs: Math.round(timeSec * 1000),
                    duration: durationSec,
                    durationMs: durationSec ? Math.round(durationSec * 1000) : null,
                    playing: Boolean(state.playing),
                    isPlaying: Boolean(state.playing),
                    repeatMode: Number.isFinite(state.repeat) ? state.repeat : 0,
                    repeat_mode: Number.isFinite(state.repeat) ? state.repeat : 0,
                    shuffle: Boolean(state.shuffle),
                    shuffleEnabled: Boolean(state.shuffle),
                    shuffledOrder,
                    shufflePointer,
                    updated_at: updatedAt,
                    updatedAt,
                    savedAt: updatedAt,
                    saved_at: updatedAt,
                    origin: 'dtunes-web'
                };
            },
            _hydrateToken: 0,
            _onMetaLoad: null,
            cancelHydration: () => {
                persist._hydrateToken = (persist._hydrateToken || 0) + 1;
                if (persist._onMetaLoad && typeof audio !== 'undefined' && audio) {
                    audio.removeEventListener('loadedmetadata', persist._onMetaLoad);
                    persist._onMetaLoad = null;
                }
            },
            apply: (data) => {
                if(!data) return false;
                const queue = firstArray(data.q, data.queue, data.items, data.queue_items, data.up_next, data.upNext);
                const userQueue = firstArray(data.uq, data.userQueue);
                const rawTrack = data.track || data.current || data.song || data.nowPlaying || data.now_playing || data.trackData || null;
                const timeSec = playbackTimeSeconds(data);
                const updatedAt = data.updated_at || data.updatedAt || data.savedAt || data.saved_at;
                if (updatedAt && !data.updated_at) data.updated_at = updatedAt;
                if (queue) state.queue = queue.map(normalizeSongShape);
                if (userQueue) state.userQueue = userQueue.map(normalizeSongShape);
                const idx = Number(data.idx ?? data.index ?? data.currentIndex ?? data.current_index ?? data.currentMediaIndex);
                if (Number.isFinite(idx)) state.idx = idx;
                const repeatMode = data.repeatMode ?? data.repeat_mode ?? data.repeat;
                if (Number.isFinite(Number(repeatMode))) {
                    state.repeat = Math.max(0, Math.min(2, Number(repeatMode)));
                    try { localStorage.setItem('playRepeat', String(state.repeat)); } catch (_) {}
                }
                const shuffleRaw = data.shuffle ?? data.shuffleEnabled ?? data.shuffle_enabled ?? data.shuffled;
                if (typeof shuffleRaw === 'boolean') {
                    state.shuffle = shuffleRaw;
                    try { localStorage.setItem('playShuffle', String(state.shuffle)); } catch (_) {}
                }

                // Restore validated shuffle order or reset so legacy/Android snapshots regenerate cleanly
                const rawOrder = data.shuffledOrder ?? data.shuffled_order;
                const queueLen = Array.isArray(state.queue) ? state.queue.length : 0;
                if (Array.isArray(rawOrder) && queueLen > 0 && rawOrder.length === queueLen) {
                    const parsedOrder = rawOrder.map(Number);
                    const seen = new Set();
                    let validOrder = true;
                    for (let i = 0; i < parsedOrder.length; i++) {
                        const val = parsedOrder[i];
                        if (!Number.isInteger(val) || val < 0 || val >= queueLen || seen.has(val)) {
                            validOrder = false;
                            break;
                        }
                        seen.add(val);
                    }
                    if (validOrder) {
                        state.shuffledOrder = parsedOrder;
                        const rawPtr = Number(data.shufflePointer ?? data.shuffle_pointer);
                        state.shufflePointer = (Number.isInteger(rawPtr) && rawPtr >= 0 && rawPtr < parsedOrder.length)
                            ? rawPtr
                            : Math.max(0, parsedOrder.indexOf(state.idx));
                    } else {
                        state.shuffledOrder = [];
                        state.shufflePointer = 0;
                    }
                } else {
                    state.shuffledOrder = [];
                    state.shufflePointer = 0;
                }

                const fmtHydratedTime = (sec) => {
                    if (typeof utils !== 'undefined' && typeof utils.formatTime === 'function') {
                        return utils.formatTime(sec);
                    }
                    const s = Math.max(0, Math.floor(Number(sec) || 0));
                    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
                };

                const applyHydratedSeekbar = (targetTime, fallbackDuration, preferAudioDuration = false) => {
                    const audioDur = (typeof audio !== 'undefined' && audio && Number.isFinite(audio.duration) && audio.duration > 0)
                        ? audio.duration
                        : 0;
                    const trackDur = Number.isFinite(Number(fallbackDuration)) && Number(fallbackDuration) > 0
                        ? Number(fallbackDuration)
                        : 0;
                    const duration = preferAudioDuration ? (audioDur || trackDur) : (trackDur || audioDur);
                    const safeTarget = Number.isFinite(targetTime) && targetTime > 0 ? targetTime : 0;
                    const clampedTime = duration > 0 ? Math.max(0, Math.min(safeTarget, duration)) : safeTarget;
                    const sb = document.getElementById('seek-bar');
                    if (sb) {
                        if (duration > 0) {
                            sb.max = duration;
                        } else if (clampedTime > (Number(sb.max) || 0)) {
                            sb.max = clampedTime;
                        }
                        sb.value = clampedTime;
                    }
                    const progress = duration > 0 ? clampedTime / duration : 0;
                    if (typeof currentProgress !== 'undefined') {
                        currentProgress = progress;
                    }
                    if (typeof paintPlayhead === 'function') {
                        paintPlayhead(progress);
                    }
                    const currTimeEl = document.getElementById('seek-current-time');
                    const durTimeEl = document.getElementById('seek-duration-time');
                    const fsCurrEl = document.getElementById('fs-curr-time');
                    const fsDurEl = document.getElementById('fs-dur-time');
                    const formattedCurr = fmtHydratedTime(clampedTime);
                    if (currTimeEl) currTimeEl.textContent = formattedCurr;
                    if (fsCurrEl) fsCurrEl.textContent = formattedCurr;
                    if (duration > 0) {
                        const formattedDur = fmtHydratedTime(duration);
                        if (durTimeEl) durTimeEl.textContent = formattedDur;
                        if (fsDurEl) fsDurEl.textContent = formattedDur;
                    }
                    return clampedTime;
                };

                const attachHydratedAudio = (url, expectedTrackId, fallbackDuration) => {
                    if (typeof audio === 'undefined' || !audio) return;
                    if (persist._onMetaLoad) {
                        audio.removeEventListener('loadedmetadata', persist._onMetaLoad);
                        persist._onMetaLoad = null;
                    }
                    audio.src = url;
                    const onMetaLoad = () => {
                        audio.removeEventListener('loadedmetadata', onMetaLoad);
                        if (persist._onMetaLoad === onMetaLoad) persist._onMetaLoad = null;
                        if (String(state.currentTrack?.id || '') !== String(expectedTrackId)) return;
                        const resumeTarget = Number.isFinite(state.pendingResumeTime)
                            ? state.pendingResumeTime
                            : timeSec;
                        const clamped = applyHydratedSeekbar(resumeTarget, fallbackDuration, true);
                        try { audio.currentTime = clamped; } catch (_) {}
                        state.pendingResumeTime = clamped > 0 ? clamped : null;
                    };
                    persist._onMetaLoad = onMetaLoad;
                    audio.addEventListener('loadedmetadata', onMetaLoad);
                };

                const hydrateToken = ++persist._hydrateToken;
                if (rawTrack && (rawTrack.id || rawTrack.track_id)) {
                    const track = normalizeSongShape(rawTrack);
                    state.currentTrack = track;
                    state.loaded = true;
                    document.getElementById('player-footer')?.classList.remove('translate-y-[150%]', 'opacity-0');
                    ui.enableControls();
                    ui.updateMetadata(state.currentTrack);

                    const savedDuration = Number(track.duration)
                        || Number(data.duration)
                        || (Number(data.durationMs) ? Number(data.durationMs) / 1000 : 0)
                        || 0;
                    const clampedInitial = applyHydratedSeekbar(timeSec, savedDuration, false);
                    state.pendingResumeTime = clampedInitial > 0 ? clampedInitial : null;

                    const expectedTrackId = String(track.id);
                    const streamUrl = (track.url && track.url.startsWith('http')) ? track.url : null;
                    if (streamUrl) {
                        attachHydratedAudio(streamUrl, expectedTrackId, savedDuration);
                    } else if (track.id && typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.getSong === 'function') {
                        const rawId = expectedTrackId.replace(/^jiosaavn:\/\//, '');
                        jiosaavnAPI.getSong(rawId).then(details => {
                            if (hydrateToken !== persist._hydrateToken) return;
                            if (String(state.currentTrack?.id || '') !== expectedTrackId) return;
                            if (typeof audio !== 'undefined' && audio && !audio.paused && !audio.ended) return;
                            if (typeof audio !== 'undefined' && audio && audio.src && (audio.src.startsWith('http') || audio.src.startsWith('blob:'))) return;
                            const dl = details?.url || details?.downloadUrl?.[details.downloadUrl.length - 1]?.url;
                            if (dl) {
                                const mergedDuration = Number(details?.duration) || savedDuration;
                                state.currentTrack = { ...state.currentTrack, ...details, url: dl };
                                const updatedClamped = applyHydratedSeekbar(
                                    Number.isFinite(state.pendingResumeTime) ? state.pendingResumeTime : clampedInitial,
                                    mergedDuration,
                                    false
                                );
                                state.pendingResumeTime = updatedClamped > 0 ? updatedClamped : null;
                                attachHydratedAudio(dl, expectedTrackId, mergedDuration);
                            }
                        }).catch(() => {});
                    }
                } else {
                    state.pendingResumeTime = null;
                }

                // Always derive state.playing from actual audio playback so paused audio never shows as playing
                state.playing = Boolean(typeof audio !== 'undefined' && audio && !audio.paused && !audio.ended);

                ui.renderQueue();
                ui.renderHistory();
                ui?.updatePlayBtn?.();
                ui?.updateRepeatBtn?.();
                ui?.updateShuffleBtn?.();
                return true;
            },
            _lastQueueSig: null,
            _lastUserQueueSig: null,
            _lastPlaybackSig: null,
            _lastSavedData: null,
            _queueSignature: (list) => {
                if (!Array.isArray(list) || list.length === 0) return '0';
                let sig = `${list.length}:`;
                for (let i = 0; i < list.length; i++) {
                    const s = list[i];
                    sig += (s ? (s.id || s.saavn_id || '') : '') + ',';
                }
                return sig;
            },
            _posFlushTimer: null,
            _pendingPosData: null,
            _flushPosition: () => {
                if (persist._posFlushTimer) {
                    clearTimeout(persist._posFlushTimer);
                    persist._posFlushTimer = null;
                }
                if (window.cloudLibrary?._isSigningOut) {
                    persist._pendingPosData = null;
                    return;
                }
                const payload = persist._pendingPosData;
                persist._pendingPosData = null;
                if (!payload) return;
                try {
                    localStorage.setItem('playbackPosition', JSON.stringify(payload));
                } catch (_) {}
            },
            savePosition: () => {
                if (window.cloudLibrary?._isSigningOut) return null;
                if (!state.currentTrack) return null;
                const timeSec = Number.isFinite(audio?.currentTime) ? audio.currentTime : 0;
                const durationSec = Number.isFinite(audio?.duration) ? audio.duration : null;
                const updatedAt = new Date().toISOString();
                const posData = {
                    trackId: String(state.currentTrack.id || ''),
                    time: timeSec,
                    positionMs: Math.round(timeSec * 1000),
                    duration: durationSec,
                    updatedAt
                };
                persist._pendingPosData = posData;
                if (!persist._posFlushTimer) {
                    const runFlush = () => {
                        persist._posFlushTimer = null;
                        persist._flushPosition();
                    };
                    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
                        persist._posFlushTimer = setTimeout(() => {
                            window.requestIdleCallback(runFlush, { timeout: 1000 });
                        }, 1000);
                    } else {
                        persist._posFlushTimer = setTimeout(runFlush, 1000);
                    }
                }
                window.cloudLibrary?.schedulePlaybackSave?.();
                return posData;
            },
            save: () => {
                if (window.cloudLibrary?._isSigningOut) return null;
                if (!state.currentTrack && (!state.queue || state.queue.length === 0) && (!state.userQueue || state.userQueue.length === 0)) {
                    return null;
                }
                const queueSig = persist._queueSignature(state.queue);
                const userQueueSig = persist._queueSignature(state.userQueue);
                const shuffleOrderSig = Array.isArray(state.shuffledOrder) ? state.shuffledOrder.join(',') : '';
                const shufflePtr = Number.isFinite(state.shufflePointer) ? state.shufflePointer : 0;
                const timeSec = Number.isFinite(audio?.currentTime) ? Math.floor(audio.currentTime) : 0;
                const playbackSig = `${state.currentTrack?.id || ''}|${state.idx}|${state.playing ? 1 : 0}|${state.repeat}|${state.shuffle ? 1 : 0}|${shufflePtr}|${shuffleOrderSig}|${timeSec}|${queueSig}|${userQueueSig}`;

                if (playbackSig === persist._lastPlaybackSig && persist._lastSavedData) {
                    return persist._lastSavedData;
                }

                const data = persist.snapshot();
                persist._lastPlaybackSig = playbackSig;
                persist._lastSavedData = data;
                try {
                    localStorage.setItem('playbackState', JSON.stringify(data));
                    if (queueSig !== persist._lastQueueSig) {
                        localStorage.setItem('savedQueue', JSON.stringify(state.queue || []));
                        persist._lastQueueSig = queueSig;
                    }
                    if (userQueueSig !== persist._lastUserQueueSig) {
                        localStorage.setItem('savedUserQueue', JSON.stringify(state.userQueue || []));
                        persist._lastUserQueueSig = userQueueSig;
                    }
                } catch (_) {}
                window.cloudLibrary?.schedulePlaybackSave?.();
                return data;
            },
            load: () => {
                try {
                    const data = JSON.parse(localStorage.getItem('playbackState'));
                    if (data) {
                        try {
                            const pos = JSON.parse(localStorage.getItem('playbackPosition'));
                            const trackId = String(data.track?.id || data.track?.track_id || '');
                            if (pos && pos.trackId && pos.trackId === trackId) {
                                const posTs = Date.parse(pos.updatedAt || '') || 0;
                                const dataTs = Date.parse(data.updated_at || data.updatedAt || '') || 0;
                                if (posTs >= dataTs && Number.isFinite(pos.time)) {
                                    data.time = pos.time;
                                    data.positionMs = pos.positionMs ?? Math.round(pos.time * 1000);
                                    data.updated_at = pos.updatedAt;
                                    data.updatedAt = pos.updatedAt;
                                }
                            }
                        } catch (_) {}
                    }
                    persist.apply(data);
                } catch(e) {}
            }
        };

        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('pagehide', () => persist._flushPosition());
        }

        const AUTHORIZED_DEV_EMAIL = '9dhairy@gmail.com';

        function isAuthorizedDev() {
            try {
                const sessionEmail = cloudLibrary?.session?.user?.email;
                if (sessionEmail && sessionEmail.trim().toLowerCase() === AUTHORIZED_DEV_EMAIL) return true;

                if (typeof window !== 'undefined') {
                    if (window.dverse?.auth?.readPersistedTokens) {
                        const tokens = window.dverse.auth.readPersistedTokens();
                        if (tokens?.email && tokens.email.trim().toLowerCase() === AUTHORIZED_DEV_EMAIL) return true;
                    }

                    const rawTokens = localStorage.getItem('dverse_auth_tokens') || localStorage.getItem('dverse_session_cache');
                    if (rawTokens) {
                        const parsed = JSON.parse(rawTokens);
                        if (parsed?.email && parsed.email.trim().toLowerCase() === AUTHORIZED_DEV_EMAIL) return true;
                    }

                    const rawSb = localStorage.getItem('dverse_supabase_auth_token');
                    if (rawSb) {
                        const parsed = JSON.parse(rawSb);
                        const user = parsed?.currentSession?.user || parsed?.user;
                        if (user?.email && user.email.trim().toLowerCase() === AUTHORIZED_DEV_EMAIL) return true;
                    }
                }
            } catch (_) {}
            return false;
        }

        if (typeof window !== 'undefined') {
            window.isAuthorizedDev = isAuthorizedDev;
        }

        const cloudLibrary = {
            session: null,
            profile: null,
            syncing: false,
            playbackSaveTimer: null,
            applyingRemote: false,
            remoteDirty: new Set(),
            remoteRefreshTimer: null,
            cloudChannel: null,
            cloudChannelUserId: null,
            ready: () => Boolean(window.dverse?.isConfigured && window.dverse?.dtunes),
            songId: (song) => String(typeof song === 'object' ? song?.id : song || ''),
            persistSearchHistory: (list) => {
                state.searchHistory = list || [];
                try {
                    localStorage.setItem('searchHistory', JSON.stringify(state.searchHistory));
                    localStorage.setItem('recentSearches', JSON.stringify(state.searchHistory));
                } catch (_) {}
            },
            mapCloudSearchEntries: (entries) => (entries || []).map((entry) => {
                const song = entry.song || null;
                return {
                    ...(song || {}),
                    id: (song && song.id) || entry.track_id || entry.query || '',
                    name: (song && (song.name || song.title)) || entry.query || 'Unknown Track',
                    title: (song && (song.title || song.name)) || entry.query || 'Unknown Track',
                    artist: (song && song.artist) || '',
                    img: (song && (song.img || song.artwork_url)) || FALLBACK_ART,
                    duration: (song && song.duration) || 0,
                    query: entry.query || '',
                    cloudId: entry.id ?? entry.cloudId ?? null,
                    trackId: entry.track_id || null,
                    searchedAt: entry.searchedAt || (entry.searched_at ? Date.parse(entry.searched_at) : Date.now())
                };
            }).filter((item) => item.id || item.query),
            historyCursorKey: () => cloudLibrary.session?.user?.id ? `dtunesHistoryCursor:${cloudLibrary.session.user.id}` : null,
            getHistoryCursor: () => {
                const key = cloudLibrary.historyCursorKey();
                if (!key) return null;
                try { return localStorage.getItem(key) || null; } catch (_) { return null; }
            },
            setHistoryCursor: (value) => {
                const key = cloudLibrary.historyCursorKey();
                if (!key || !value) return;
                try { localStorage.setItem(key, value); } catch (_) {}
            },
            connectRealtime: (userId) => {
                if (!userId || typeof window.dverse?.subscribeToCloud !== 'function') return;
                if (cloudLibrary.cloudChannelUserId === userId && cloudLibrary.cloudChannel) return;
                try { if (cloudLibrary.cloudChannel?.unsubscribe) cloudLibrary.cloudChannel.unsubscribe(); } catch (_) {}
                cloudLibrary.cloudChannelUserId = userId;
                cloudLibrary.cloudChannel = window.dverse.subscribeToCloud((table) => cloudLibrary.scheduleRemoteRefresh(table));
            },
            disconnectRealtime: () => {
                try { if (cloudLibrary.cloudChannel?.unsubscribe) cloudLibrary.cloudChannel.unsubscribe(); } catch (_) {}
                cloudLibrary.cloudChannel = null;
                cloudLibrary.cloudChannelUserId = null;
                cloudLibrary.remoteDirty.clear();
                if (cloudLibrary.remoteRefreshTimer) clearTimeout(cloudLibrary.remoteRefreshTimer);
                cloudLibrary.remoteRefreshTimer = null;
                cloudLibrary.applyingRemote = false;
            },
            applyPreferredLanguage: (rawLang, { refreshMixes = false } = {}) => {
                const normalized = typeof rawLang === 'string' ? rawLang.trim().toLowerCase() : '';
                let current = '';
                try { current = (localStorage.getItem('preferredLanguage') || '').trim().toLowerCase(); } catch (_) {}
                try {
                    if (normalized) localStorage.setItem('preferredLanguage', normalized);
                    else localStorage.removeItem('preferredLanguage');
                } catch (_) {}
                try {
                    const selectEl = document.getElementById('preferred-language-select');
                    if (selectEl) selectEl.value = normalized;
                } catch (_) {}
                if (normalized !== current) {
                    state.discoverMixes = {};
                    state.forYouSongs = [];
                    try { localStorage.removeItem('dtunes_daily_mixes_cache_v1'); } catch (_) {}
                    try { localStorage.removeItem('dtunes_made_for_you_cache'); } catch (_) {}
                    if (window.aiHome && typeof window.aiHome.invalidateDailyMixCache === 'function') {
                        try { window.aiHome.invalidateDailyMixCache(); } catch (_) {}
                    }
                    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
                    if (refreshMixes && isOnline && window.aiHome && typeof window.aiHome.renderAIHome === 'function') {
                        try { Promise.resolve(window.aiHome.renderAIHome(false)).catch(() => {}); } catch (_) {}
                    }
                }
            },
            scheduleRemoteRefresh: (table) => {
                if (!table || cloudLibrary.applyingRemote || !cloudLibrary.session) return;
                cloudLibrary.remoteDirty.add(table);
                if (cloudLibrary.remoteRefreshTimer) clearTimeout(cloudLibrary.remoteRefreshTimer);
                cloudLibrary.remoteRefreshTimer = setTimeout(() => {
                    cloudLibrary.remoteRefreshTimer = null;
                    if (cloudLibrary.applyingRemote || !cloudLibrary.session) return;
                    const slices = new Set(cloudLibrary.remoteDirty);
                    cloudLibrary.remoteDirty.clear();
                    cloudLibrary.refreshRemoteSlices(slices).catch((error) => console.warn('[DVerse] Realtime refresh failed:', error));
                }, 2000);
            },
            refreshRemoteSlices: async (slices = new Set()) => {
                if (!slices.size || !cloudLibrary.session) return;
                cloudLibrary.applyingRemote = true;
                try {
                    if (slices.has('dtunes_search_history') && typeof window.dverse?.listRecentSearches === 'function') {
                        const entries = await window.dverse.listRecentSearches(25);
                        cloudLibrary.persistSearchHistory(cloudLibrary.mapCloudSearchEntries(entries));
                        if (window.ui?.getCurrentView?.() === 'search') window.searchManager?.renderSearchHistory?.();
                    }
                    if (slices.has('dtunes_playback_state')) {
                        const remote = await window.dverse.dtunes.getPlaybackState();
                        const preferred = cloudLibrary.choosePlaybackState(cloudLibrary.captureLocalSnapshot().playbackState, remote);
                        if (preferred?.track?.id) {
                            persist.apply(preferred);
                            try { localStorage.setItem('playbackState', JSON.stringify(preferred)); } catch (_) {}
                        }
                    }
                    if (slices.has('dtunes_library')) {
                        const songs = await window.dverse.dtunes.listLibrary();
                        if (songs && songs.length) {
                            state.libraryIds = cloudLibrary.compactSongs([...songs, ...state.libraryIds]);
                            try { localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds)); } catch (_) {}
                            window.ui?.renderLibraryLists?.();
                        }
                    }
                    if (slices.has('dtunes_likes')) {
                        const songs = await window.dverse.dtunes.listLikes();
                        if (songs && songs.length) {
                            state.likedIds = cloudLibrary.compactSongs([...songs, ...state.likedIds]);
                            try { localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); } catch (_) {}
                            window.ui?.renderLibraryLists?.();
                            window.ui?.syncLikeButtons?.();
                        }
                    }
                    if (slices.has('dtunes_history')) {
                        const since = cloudLibrary.getHistoryCursor();
                        const songs = await window.dverse.dtunes.listHistory(100, since);
                        if (songs && songs.length) {
                            state.playHistory = cloudLibrary.mergeHistorySongs(songs, state.playHistory).slice(0, 100);
                            const latest = songs.reduce((max, song) => {
                                const ts = song?.played_at || song?.playedAt || '';
                                return ts && (!max || ts > max) ? ts : max;
                            }, since);
                            cloudLibrary.setHistoryCursor(latest);
                            try { localStorage.setItem('playHistory', JSON.stringify(state.playHistory)); } catch (_) {}
                            window.ui?.renderHistory?.();
                            window.homeView?.renderRecentlyPlayed?.();
                        }
                    }
                    if (slices.has('dtunes_playlists') || slices.has('dtunes_playlist_items')) {
                        const playlists = await window.dverse.dtunes.listPlaylists();
                        const mergedPlaylists = { ...state.playlists };
                        const mergedStyles = { ...state.playlistStyles };
                        (playlists || []).forEach((playlist) => {
                            const localSongs = mergedPlaylists[playlist.name] || [];
                            mergedPlaylists[playlist.name] = cloudLibrary.compactSongs([...(playlist.songs || []), ...localSongs]);
                            if (playlist.style && typeof playlist.style === 'object') {
                                mergedStyles[playlist.name] = { ...(mergedStyles[playlist.name] || {}), ...playlist.style };
                            }
                        });
                        state.playlists = mergedPlaylists;
                        state.playlistStyles = mergedStyles;
                        try {
                            localStorage.setItem('playlists', JSON.stringify(state.playlists));
                            localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                        } catch (_) {}
                        window.ui?.renderPlaylists?.();
                    }
                    if (slices.has('dtunes_user_preferences') && typeof window.dverse?.dtunes?.getUserPreferences === 'function') {
                        const prefs = await window.dverse.dtunes.getUserPreferences();
                        if (prefs && prefs.preferred_language !== undefined) {
                            cloudLibrary.applyPreferredLanguage(prefs.preferred_language || '', { refreshMixes: true });
                        }
                    }
                } finally {
                    cloudLibrary.applyingRemote = false;
                }
            },
            parseHistoryTimeMs: (song) => {
                if (!song || typeof song !== 'object') return 0;
                if (Number.isFinite(Number(song.playedAtMs)) && Number(song.playedAtMs) > 0) return Number(song.playedAtMs);
                const raw = song.playedAt || song.played_at;
                if (!raw) return 0;
                if (typeof raw === 'number') return raw > 1e11 ? raw : raw * 1000;
                let str = String(raw).trim();
                if (/^\d+(?:\.\d+)?$/.test(str)) {
                    const n = Number(str);
                    return n > 1e11 ? n : n * 1000;
                }
                if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)) str = str.replace(' ', 'T');
                if (/[+-]\d{2}$/.test(str)) str += ':00';
                const ms = Date.parse(str);
                return Number.isFinite(ms) ? ms : 0;
            },
            normalizeHistorySong: (song) => {
                if (!song || typeof song !== 'object') return song;
                const ms = cloudLibrary.parseHistoryTimeMs(song);
                if (ms > 0) {
                    const iso = new Date(ms).toISOString();
                    return { ...song, playedAt: iso, played_at: iso, playedAtMs: ms };
                }
                return song;
            },
            mergeHistorySongs: (primary = [], secondary = []) => {
                const combined = [...(primary || []), ...(secondary || [])]
                    .filter(Boolean)
                    .map((s) => cloudLibrary.normalizeHistorySong(s));
                combined.sort((a, b) => cloudLibrary.parseHistoryTimeMs(b) - cloudLibrary.parseHistoryTimeMs(a));
                return cloudLibrary.compactSongs(combined);
            },
            compactSongs: (songs) => {
                const list = Array.isArray(songs) ? songs.filter(Boolean) : [];
                if (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    return utils.deduplicateSongs(list).filter((song) => Boolean(cloudLibrary.songId(song)));
                }
                const seen = new Set();
                return list.filter((song) => {
                    const id = cloudLibrary.songId(song);
                    if (!id || seen.has(id)) return false;
                    seen.add(id);
                    return true;
                });
            },
            resolveSong: (item) => {
                if (!item) return null;
                if (typeof item === 'object') return item;
                const id = String(item);
                return state.currentTrack?.id === id ? state.currentTrack
                    : state.playHistory.find(song => song.id === id)
                    || state.queue.find(song => song.id === id)
                    || state.userQueue.find(song => song.id === id)
                    || null;
            },
            importKey: () => cloudLibrary.session?.user?.id ? `dtunesCloudImport:${cloudLibrary.session.user.id}` : null,
            importedHistoryKey: () => cloudLibrary.session?.user?.id ? `dtunesImportedHistory:${cloudLibrary.session.user.id}` : null,
            historyImportKey: (song) => {
                const id = cloudLibrary.songId(song);
                if (!id) return '';
                const playedAt = typeof song === 'object' ? (song?.played_at || song?.playedAt || '') : '';
                return playedAt ? `${id}|${playedAt}` : id;
            },
            getImportedHistorySet: () => {
                const key = cloudLibrary.importedHistoryKey();
                if (!key) return new Set();
                try {
                    const raw = localStorage.getItem(key);
                    if (!raw) return new Set();
                    const parsed = JSON.parse(raw);
                    return new Set(Array.isArray(parsed) ? parsed.filter(Boolean) : []);
                } catch (_) {
                    return new Set();
                }
            },
            markHistoryImported: (songs = []) => {
                const key = cloudLibrary.importedHistoryKey();
                if (!key || !Array.isArray(songs) || !songs.length) return;
                const set = cloudLibrary.getImportedHistorySet();
                let changed = false;
                for (const song of songs) {
                    const entryKey = cloudLibrary.historyImportKey(song);
                    if (entryKey && !set.has(entryKey)) {
                        set.add(entryKey);
                        changed = true;
                    }
                    const idOnly = cloudLibrary.songId(song);
                    if (idOnly && !set.has(idOnly)) {
                        set.add(idOnly);
                        changed = true;
                    }
                }
                if (!changed) return;
                try {
                    const bounded = Array.from(set).slice(-500);
                    localStorage.setItem(key, JSON.stringify(bounded));
                } catch (_) {}
            },
            deterministicHistoryEventId: (userId, song) => {
                const seed = `dtunes:local-import:${userId || ''}:${cloudLibrary.historyImportKey(song)}`;
                if (typeof window.dverse?.dtunes?.deterministicUuid === 'function') {
                    return window.dverse.dtunes.deterministicUuid(seed);
                }
                const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
                const bytes = new Uint8Array(16);
                for (let s = 0; s < 4; s++) {
                    let h = seeds[s] >>> 0;
                    for (let i = 0; i < seed.length; i++) {
                        h ^= seed.charCodeAt(i);
                        h = Math.imul(h, 0x01000193) >>> 0;
                    }
                    h ^= h >>> 16;
                    h = Math.imul(h, 0x7feb352d) >>> 0;
                    h ^= h >>> 15;
                    h = Math.imul(h, 0x846ca68b) >>> 0;
                    h ^= h >>> 16;
                    bytes[s * 4] = (h >>> 24) & 0xff;
                    bytes[s * 4 + 1] = (h >>> 16) & 0xff;
                    bytes[s * 4 + 2] = (h >>> 8) & 0xff;
                    bytes[s * 4 + 3] = h & 0xff;
                }
                bytes[6] = (bytes[6] & 0x0f) | 0x50;
                bytes[8] = (bytes[8] & 0x3f) | 0x80;
                const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
                return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
            },
            normalizePlaylistStyle: (style) => {
                if (!style || typeof style !== 'object') return null;
                const keys = Object.keys(style).filter((k) => style[k] !== undefined).sort();
                if (!keys.length) return null;
                const out = {};
                keys.forEach((k) => { out[k] = style[k]; });
                return out;
            },
            captureLocalSnapshot: () => ({
                playHistory: [...(state.playHistory || [])],
                likedIds: [...(state.likedIds || [])],
                libraryIds: [...(state.libraryIds || [])],
                playlists: Object.fromEntries(Object.entries(state.playlists || {}).map(([name, songs]) => [name, [...(songs || [])]])),
                playlistStyles: Object.fromEntries(Object.entries(state.playlistStyles || {}).map(([name, style]) => [
                    name,
                    style && typeof style === 'object' ? { ...style } : style
                ])),
                playbackState: (() => {
                    try { return JSON.parse(localStorage.getItem('playbackState') || 'null'); } catch (e) { return null; }
                })()
            }),
            snapshotHasContent: (snapshot) => Boolean(
                snapshot?.playHistory?.length ||
                snapshot?.likedIds?.length ||
                snapshot?.libraryIds?.length ||
                Object.keys(snapshot?.playlists || {}).length ||
                snapshot?.playbackState?.track?.id
            ),
            snapshotFingerprint: (snapshot) => {
                if (!snapshot) return '';
                const songId = (song) => cloudLibrary.songId(song);
                const playlists = Object.fromEntries(Object.entries(snapshot.playlists || {}).map(([name, songs]) => [
                    name,
                    (songs || []).map(songId).filter(Boolean)
                ]));
                const playlistStyles = {};
                Object.entries(snapshot.playlistStyles || {}).forEach(([name, style]) => {
                    const normalized = cloudLibrary.normalizePlaylistStyle(style);
                    if (normalized) playlistStyles[name] = normalized;
                });
                const payload = {
                    history: (snapshot.playHistory || []).map(songId).filter(Boolean),
                    likes: (snapshot.likedIds || []).map(songId).filter(Boolean),
                    library: (snapshot.libraryIds || []).map(songId).filter(Boolean),
                    playlists,
                    playback: snapshot.playbackState?.track?.id
                        ? { id: String(snapshot.playbackState.track.id) }
                        : null
                };
                if (Object.keys(playlistStyles).length) {
                    payload.playlistStyles = playlistStyles;
                }
                return JSON.stringify(payload);
            },
            shouldPushLocalSnapshot: (snapshot) => {
                const key = cloudLibrary.importKey();
                if (!key || !cloudLibrary.snapshotHasContent(snapshot)) return false;
                return localStorage.getItem(key) !== cloudLibrary.snapshotFingerprint(snapshot);
            },
            markLocalSnapshotSynced: (snapshot) => {
                const key = cloudLibrary.importKey();
                if (!key) return;
                localStorage.setItem(key, cloudLibrary.snapshotFingerprint(snapshot));
            },
            resolveSnapshotSong: (item, snapshot) => {
                if (!item) return null;
                if (typeof item === 'object') return item;
                const id = String(item);
                return (snapshot.playHistory || []).find(song => song?.id === id)
                    || Object.values(snapshot.playlists || {}).flat().find(song => song?.id === id)
                    || (snapshot.playbackState?.track?.id === id ? snapshot.playbackState.track : null);
            },
            playbackTimestamp: (value) => {
                // `updated_at`/`savedAt` may be ISO-8601 (both clients) or epoch
                // seconds/milliseconds (older Android payloads).
                if (!value) return 0;
                const numeric = Number(value);
                if (Number.isFinite(numeric)) return numeric > 1e11 ? numeric : numeric * 1000;
                const parsed = Date.parse(value);
                return Number.isFinite(parsed) ? parsed : 0;
            },
            choosePlaybackState: (localPlayback, cloudPlayback) => {
                const localTrack = localPlayback?.track?.id || localPlayback?.track?.track_id;
                const cloudTrack = cloudPlayback?.track?.id || cloudPlayback?.track?.track_id;
                if (!localTrack) return cloudTrack ? cloudPlayback : null;
                if (!cloudTrack) return localPlayback;
                const localTime = cloudLibrary.playbackTimestamp(localPlayback.updated_at || localPlayback.updatedAt || localPlayback.savedAt || localPlayback.saved_at);
                const cloudTime = cloudLibrary.playbackTimestamp(cloudPlayback.updated_at || cloudPlayback.updatedAt || cloudPlayback.savedAt || cloudPlayback.saved_at);
                return cloudTime > localTime ? cloudPlayback : localPlayback;
            },
            isLocalPlaybackNewer: (localPlayback, cloudPlayback) => {
                const localTrack = localPlayback?.track?.id || localPlayback?.track?.track_id;
                if (!localTrack) return false;
                const cloudTrack = cloudPlayback?.track?.id || cloudPlayback?.track?.track_id;
                if (!cloudTrack) return true;
                const chosen = cloudLibrary.choosePlaybackState(localPlayback, cloudPlayback);
                if (chosen !== localPlayback) return false;
                const localTime = cloudLibrary.playbackTimestamp(localPlayback.updated_at || localPlayback.updatedAt || localPlayback.savedAt || localPlayback.saved_at);
                const cloudTime = cloudLibrary.playbackTimestamp(cloudPlayback.updated_at || cloudPlayback.updatedAt || cloudPlayback.savedAt || cloudPlayback.saved_at);
                return localTime > cloudTime;
            },
            setStatus: (message) => {
                const profile = document.getElementById('dverse-account-status');
                const settings = document.getElementById('dverse-settings-status');
                if (profile) profile.textContent = message;
                if (settings) settings.textContent = message;
            },
            updateUI: () => {
                const signedIn = Boolean(cloudLibrary.session);
                const user = cloudLibrary.session?.user;
                const email = user?.email || '';
                const meta = user?.user_metadata || user?.raw_user_meta_data || {};
                const identityMeta = user?.identities?.[0]?.identity_data || {};
                const profile = cloudLibrary.profile || {};
                const savedGuestName = (safeStorage.get('dtunes_guest_username', '') || '').trim();
                const nonGuestLocalName = (state.username && state.username !== 'Guest User' && state.username !== savedGuestName) ? state.username : '';
                const displayName = profile.display_name || meta.full_name || meta.name || identityMeta.full_name || identityMeta.name || (email ? email.split('@')[0] : '') || nonGuestLocalName || "D'Verse User";
                const avatarUrl = profile.avatar_url || meta.avatar_url || meta.picture || identityMeta.avatar_url || identityMeta.picture || meta.avatar || identityMeta.avatar || state.avatarUrl || '';

                const label = document.getElementById('dverse-account-label');
                const authButton = document.getElementById('dverse-auth-button');
                const headerAuthButton = document.getElementById('dverse-header-auth-button');
                const settingsButton = document.getElementById('dverse-settings-auth-button');
                const signOutButton = document.getElementById('dd-signout-button');
                const signOutDivider = document.getElementById('dd-signout-divider');

                if (label) label.textContent = signedIn ? (email || displayName) : "D'Verse Cloud";
                
                // When signed in, completely hide / remove the header Sign In button
                if (headerAuthButton) {
                    headerAuthButton.classList.toggle('hidden', signedIn);
                    headerAuthButton.style.display = signedIn ? 'none' : '';
                }
                // Only show destructive Switch / Sign Out action when signed in
                if (signOutButton) {
                    signOutButton.classList.toggle('hidden', !signedIn);
                }
                if (signOutDivider) {
                    signOutDivider.classList.toggle('hidden', !signedIn);
                }
                // In the profile dropdown, provide a clear Sign Out action when signed in
                if (authButton) {
                    authButton.textContent = signedIn ? 'Sign out' : 'Sign in';
                    if (signedIn) {
                        authButton.classList.remove('bg-[var(--accent-color)]', 'text-black');
                        authButton.classList.add('bg-red-500/20', 'text-red-400', 'hover:bg-red-500/30', 'border', 'border-red-500/30');
                    } else {
                        authButton.classList.add('bg-[var(--accent-color)]', 'text-black');
                        authButton.classList.remove('bg-red-500/20', 'text-red-400', 'hover:bg-red-500/30', 'border', 'border-red-500/30');
                    }
                }
                if (settingsButton) {
                    settingsButton.textContent = signedIn ? 'Sign out' : 'Sign in';
                }

                // Developer Reviews Access: strictly restricted to 9dhairy@gmail.com
                const isDev = isAuthorizedDev();
                const devReviewsBtn = document.getElementById('profile-dropdown-reviews');
                if (devReviewsBtn) {
                    devReviewsBtn.classList.toggle('hidden', !isDev);
                }
                const vReviews = document.getElementById('view-reviews');
                if (!isDev && vReviews && !vReviews.classList.contains('hidden')) {
                    ui.switchView('home');
                }

                if (signedIn) {
                    state.username = displayName;
                    if (avatarUrl) state.avatarUrl = avatarUrl;
                    try {
                        localStorage.setItem('username', displayName);
                        if (avatarUrl) localStorage.setItem('avatarUrl', avatarUrl);
                    } catch (_) {}

                    const username = document.getElementById('dd-username');
                    if (username) username.textContent = displayName;

                    const headerAvatar = document.getElementById('header-avatar');
                    const mobileAvatar = document.getElementById('mobile-nav-avatar');
                    const effectiveAvatar = avatarUrl || (ui.avatarFallback ? ui.avatarFallback() : `https://placehold.co/100x100/111/fff?text=${encodeURIComponent(displayName.charAt(0).toUpperCase())}`);
                    if (headerAvatar) {
                        headerAvatar.referrerPolicy = 'no-referrer';
                        headerAvatar.src = effectiveAvatar;
                    }
                    if (mobileAvatar) {
                        mobileAvatar.referrerPolicy = 'no-referrer';
                        mobileAvatar.src = effectiveAvatar;
                    }

                    cloudLibrary.setStatus(`Signed in as ${email || displayName}. Syncing library...`);
                    ui.updateProfileUI();

                    // If profile avatar or name is missing, asynchronously fetch profile from Supabase
                    if ((!avatarUrl || !profile.display_name) && !cloudLibrary._fetchingUserMeta) {
                        cloudLibrary._fetchingUserMeta = true;
                        (async () => {
                            try {
                                if (window.dverse?.dtunes?.fetchProfile && cloudLibrary.session?.user?.id) {
                                    const fetchedProfile = await window.dverse.dtunes.fetchProfile(cloudLibrary.session.user.id);
                                    if (fetchedProfile) {
                                        cloudLibrary.profile = { ...(cloudLibrary.profile || {}), ...fetchedProfile };
                                        let updated = false;
                                        if (fetchedProfile.display_name && fetchedProfile.display_name !== state.username) {
                                            state.username = fetchedProfile.display_name;
                                            try { localStorage.setItem('username', fetchedProfile.display_name); } catch (_) {}
                                            updated = true;
                                        }
                                        if (fetchedProfile.avatar_url && fetchedProfile.avatar_url !== state.avatarUrl) {
                                            state.avatarUrl = fetchedProfile.avatar_url;
                                            try { localStorage.setItem('avatarUrl', fetchedProfile.avatar_url); } catch (_) {}
                                            updated = true;
                                        }
                                        if (updated) {
                                            ui.updateProfileUI();
                                            cloudLibrary.updateUI();
                                            return;
                                        }
                                    }
                                }
                                if (window.dverse?.supabase?.auth) {
                                    const { data } = await window.dverse.supabase.auth.getUser();
                                    const u = data?.user;
                                    const m = u?.user_metadata || u?.raw_user_meta_data || {};
                                    const im = u?.identities?.[0]?.identity_data || {};
                                    const fetchedAvatar = m.avatar_url || m.picture || im.avatar_url || im.picture || '';
                                    const fetchedName = m.full_name || m.name || im.full_name || im.name || '';
                                    let metaUpdated = false;
                                    if (fetchedAvatar && fetchedAvatar !== state.avatarUrl) {
                                        state.avatarUrl = fetchedAvatar;
                                        try { localStorage.setItem('avatarUrl', fetchedAvatar); } catch (_) {}
                                        if (cloudLibrary.session && cloudLibrary.session.user) {
                                            cloudLibrary.session.user.user_metadata = { ...m, avatar_url: fetchedAvatar };
                                        }
                                        metaUpdated = true;
                                    }
                                    if (fetchedName && (state.username === 'Guest User' || state.username === savedGuestName || !state.username)) {
                                        state.username = fetchedName;
                                        try { localStorage.setItem('username', fetchedName); } catch (_) {}
                                        metaUpdated = true;
                                    }
                                    if (metaUpdated) {
                                        ui.updateProfileUI();
                                        cloudLibrary.updateUI();
                                    }
                                }
                            } catch (_) {}
                            finally {
                                cloudLibrary._fetchingUserMeta = false;
                            }
                        })();
                    }
                } else {
                    state.avatarUrl = '';
                    state.username = savedGuestName || 'Guest User';
                    try { localStorage.removeItem('avatarUrl'); } catch (_) {}
                    if (savedGuestName) {
                        try { localStorage.setItem('username', savedGuestName); } catch (_) {}
                    } else {
                        try { localStorage.removeItem('username'); } catch (_) {}
                    }
                    ui.updateProfileUI();
                    cloudLibrary.setStatus('Sign in to sync history, library, likes, and playlists.');
                }
                if (window.aiHome && typeof window.aiHome.syncHomeSectionOrder === 'function') {
                    window.aiHome.syncHomeSectionOrder(signedIn);
                }
                cloudLibrary.updateWrappedBannerVisibility();
            },
            updateWrappedBannerVisibility: (nowOverride = null) => {
                try {
                    const banner = document.getElementById('wrapped-2026-banner');
                    if (!banner) return false;

                    const dismissBtn = document.getElementById('wrapped-2026-dismiss');
                    if (dismissBtn && (!dismissBtn.dataset || dismissBtn.dataset.wrappedBound !== '1')) {
                        if (dismissBtn.dataset) dismissBtn.dataset.wrappedBound = '1';
                        dismissBtn.addEventListener('click', () => {
                            banner.classList.add('hidden');
                            safeStorage.set('dtunes_wrapped_2026_dismissed', 'true');
                        });
                    }

                    const now = nowOverride instanceof Date ? nowOverride : new Date();
                    const searchStr = (typeof window !== 'undefined' && window.location && window.location.search) ? window.location.search : '';
                    const params = typeof URLSearchParams !== 'undefined' ? new URLSearchParams(searchStr) : null;
                    const forceShow = Boolean(
                        (params && params.get('wrapped') === '1') ||
                        safeStorage.get('dtunes_force_wrapped', '') === 'true'
                    );
                    const dismissed = safeStorage.get('dtunes_wrapped_2026_dismissed', '') === 'true';
                    const inSeason = now >= new Date('2026-12-01T00:00:00+05:30') && now < new Date('2027-01-16T00:00:00+05:30');
                    const isSignedIn = Boolean(cloudLibrary.session && cloudLibrary.session.user);
                    const hasEligibleHistory = Array.isArray(state.playHistory) && state.playHistory.some((item) => {
                        if (!item) return false;
                        const ts = item.played_at || item.playedAt || item.timestamp;
                        if (!ts) return true;
                        const d = new Date(ts);
                        return Number.isNaN(d.getTime()) ? true : d.getFullYear() === 2026;
                    });

                    const shouldShow = forceShow || (inSeason && !dismissed && isSignedIn && hasEligibleHistory);
                    banner.classList.toggle('hidden', !shouldShow);
                    return shouldShow;
                } catch (_) {
                    return false;
                }
            },
            toggleAuth: async () => {
                try {
                    if (!cloudLibrary.ready()) throw new Error('D\'Verse Supabase client is not available.');
                    if (cloudLibrary.session) await cloudLibrary.signOutAndPurgeAll();
                    else await window.dverse.signInWithGoogle();
                } catch (error) {
                    cloudLibrary.setStatus(error?.message || 'D\'Verse sign-in failed.');
                }
            },
            signOutAndPurgeAll: async (options = {}) => {
                const skipConfirm = Boolean(options && options.skipConfirm);
                if (!skipConfirm && typeof window !== 'undefined' && typeof window.confirm === 'function') {
                    const confirmed = window.confirm("Sign out and clear all local D'Tunes data from this device? This will stop playback and cannot be undone.");
                    if (!confirmed) return false;
                }

                cloudLibrary._isSigningOut = true;
                const signingOutUserId = cloudLibrary.session?.user?.id || cloudLibrary.getActiveUserId();
                cloudLibrary.disconnectRealtime();

                // Cancel all pending timers
                if (cloudLibrary.playbackSaveTimer) {
                    clearTimeout(cloudLibrary.playbackSaveTimer);
                    cloudLibrary.playbackSaveTimer = null;
                }
                if (typeof sleepTimer !== 'undefined' && sleepTimer?.cancel) {
                    sleepTimer.cancel();
                }

                // Halt playback and detach audio source without triggering persistence
                if (typeof audio !== 'undefined' && audio) {
                    try {
                        audio.pause();
                        audio.removeAttribute('src');
                        audio.load();
                    } catch (_) {}
                }

                // Clear memory state completely
                state.queue = [];
                state.userQueue = [];
                state.savedQueue = [];
                state.idx = -1;
                state.playing = false;
                state.loading = false;
                state.loaded = false;
                state.currentTrack = null;
                state.likedIds = [];
                state.libraryIds = [];
                state.likedArtists = [];
                state.dislikedSongs = [];
                state.playHistory = [];
                state.searchHistory = [];
                state.artistPlayCounts = {};
                state.playlists = {};
                state.playlistStyles = {};
                state.username = 'Guest User';
                state.avatarUrl = '';
                state.forYouSongs = [];
                state.quickPicks = [];
                state.discoverMixes = {};
                state.queueExpanded = false;
                state.songDetailsExpanded = false;
                state.queueMode = null;
                const sWrap = document.getElementById('queue-wrapper');
                if (sWrap) {
                    sWrap.classList.remove('queue-expanded', 'has-song-details', 'preview-expanded', 'track-swap-out');
                    sWrap.style.height = '';
                }
                const sExpand = document.getElementById('queue-expandable-area');
                if (sExpand) sExpand.style.maxHeight = '0px';
                document.getElementById('info-island')?.classList.remove('details-expanded');
                document.body.classList.remove('queue-sidebar-active');

                if (typeof songStore !== 'undefined' && songStore.clear) songStore.clear();

                // Clear Universal Storage & Cookie memory
                if (window.dverse?.universalStorage?.clear) {
                    try { window.dverse.universalStorage.clear(); } catch (_) {}
                }

                // Completely purge all local storage keys
                const targetKeys = [
                    'likedIds', 'libraryIds', 'likedArtists', 'playlists', 'playlistStyles',
                    'playHistory', 'artistPlayCounts', 'recentSearches', 'searchHistory', 'username', 'avatarUrl',
                    'songStore', 'dtunes_tester_streak', 'savedQueue', 'savedUserQueue', 'lastActiveTrack', 'lastTrackIndex',
                    'playbackState', 'equalizerSettings', 'audioQuality', 'reduceMotion', 'preferredLanguage',
                    'dverse_session_cache', 'dverse_tokens_cookie', 'dverse_auth_tokens',
                    'dverse_supabase_auth_token', 'sb-supabase-auth-token', 'dislikedSongs',
                    'dtunes_ai_playlists_cache_v2', 'dverse_auth_return_to', 'dverse.auth.returnTo',
                    'sb-qvvnhvowffvbbhfgwypw-auth-token', 'dverse_desktop_auth',
                    'dtunesHistoryCursor:' + (cloudLibrary.session?.user?.id || '')
                ];
                targetKeys.forEach(k => {
                    try { localStorage.removeItem(k); } catch (_) {}
                    try { sessionStorage.removeItem(k); } catch (_) {}
                });
                try {
                    Object.keys(localStorage).forEach(k => {
                        if (k.startsWith('sb-') || k.startsWith('dverse') || k.startsWith('dtunes') || k.startsWith('recommendation')) {
                            localStorage.removeItem(k);
                        }
                    });
                    sessionStorage.clear();
                } catch (_) {}
                state.reduceMotion = false;
                try { document.documentElement.removeAttribute('data-reduced-motion'); } catch (_) {}

                // Clear user-scoped offline outbox entries to prevent cross-account leakage
                try {
                    if (window.offlineOutbox && typeof window.offlineOutbox.clearUser === 'function') {
                        await window.offlineOutbox.clearUser(signingOutUserId);
                    }
                } catch (e) {
                    console.warn('[DVerse] Outbox sign-out clear warning:', e);
                }

                // Explicit D'Verse client sign out
                try {
                    if (window.dverse && typeof window.dverse.signOut === 'function') {
                        await window.dverse.signOut();
                    }
                } catch (e) {
                    console.warn('[DVerse] Sign-out error:', e);
                }

                cloudLibrary.session = null;
                cloudLibrary.user = null;
                cloudLibrary.profile = null;
                cloudLibrary._loadedUserId = null;

                // Reset UI elements
                document.getElementById('queue-wrapper')?.classList.remove('queue-expanded', 'preview-expanded', 'track-swap-out');
                document.getElementById('player-footer')?.classList.add('translate-y-[150%]', 'opacity-0');
                document.body.classList.remove('mobile-player-open');
                const title = document.getElementById('p-title');
                const artist = document.getElementById('p-artist');
                const art = document.getElementById('curr-art-img');
                if (title) title.textContent = 'Not Playing';
                if (artist) artist.textContent = 'Select song';
                if (art) art.src = FALLBACK_ART;

                ui.setPlayerLoading(false);
                ui.updateProfileUI();
                ui.renderPlaylists();
                ui.renderLibraryLists();
                ui.renderQueue();
                ui.renderHistory();
                ui.updatePlayBtn();
                cloudLibrary.updateUI();
                ui.switchView('home');

                // Immediately purge and hide personalized shelves on the homepage
                document.getElementById('section-for-you')?.classList.add('hidden');
                document.getElementById('for-you-actions')?.classList.add('hidden');
                const forYouGrid = document.getElementById('for-you-grid');
                if (forYouGrid) forYouGrid.innerHTML = '';

                document.getElementById('section-quick-picks')?.classList.add('hidden');
                const quickPicksGrid = document.getElementById('quick-picks-grid');
                if (quickPicksGrid) quickPicksGrid.innerHTML = '';

                document.getElementById('section-recent')?.classList.add('hidden');
                const recentGrid = document.getElementById('recent-grid');
                if (recentGrid) recentGrid.innerHTML = '';

                if (window.aiHome && typeof window.aiHome.renderAIHome === 'function') {
                    window.aiHome.renderAIHome();
                } else {
                    const aiContainer = document.getElementById('ai-hub-container');
                    if (aiContainer) {
                        aiContainer.innerHTML = `
                            <div class="animate-fade-in px-4 md:px-8">
                                <div data-daily-mixes-signin-strip="true" class="flex flex-col items-start justify-between gap-3.5 rounded-2xl border border-white/10 bg-[#121212]/95 px-5 py-3.5 sm:flex-row sm:items-center sm:gap-4 md:px-6 md:py-4">
                                    <div class="flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0">
                                        <span class="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-neutral-300 shrink-0">DAILY MIXES</span>
                                        <p class="text-xs sm:text-sm text-neutral-300 leading-snug">
                                            <span class="font-semibold text-white">Your Music, Tailored For You</span>
                                            <span class="mx-1.5 text-neutral-500">&mdash;</span>
                                            <span class="text-neutral-400">Sign in to unlock personalized daily mixes and cloud sync.</span>
                                        </p>
                                    </div>
                                    <button type="button" onclick="if(window.dverse && dverse.signInWithGoogle) dverse.signInWithGoogle();" class="inline-flex w-full sm:w-auto shrink-0 items-center justify-center gap-2 rounded-full bg-white px-5 py-2 text-xs font-semibold text-black transition-transform hover:scale-[1.02] hover:bg-neutral-200 active:scale-[0.98] cursor-pointer">
                                        <span>Sign In to D'Tunes</span>
                                        <svg aria-hidden="true" class="h-3.5 w-3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" viewBox="0 0 24 24"><line x1="5" x2="19" y1="12" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>
                                    </button>
                                </div>
                            </div>
                        `;
                    }
                }

                state.discoverMixes = {};
                if (window.homeView?.renderDiscoverSection) {
                    homeView.renderDiscoverSection(true);
                }

                cloudLibrary._isSigningOut = false;
                if (ui.showToast) ui.showToast('Account data cleared and signed out', 'info');
            },
            isOfflineNow: () => {
                try {
                    if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline()) return true;
                    if (typeof window !== 'undefined' && window.dtunesNetwork && typeof window.dtunesNetwork.isOffline === 'function' && window.dtunesNetwork.isOffline()) return true;
                    return typeof navigator !== 'undefined' && navigator.onLine === false;
                } catch (_) {
                    return false;
                }
            },
            getActiveUserId: () => {
                if (cloudLibrary.session?.user?.id) return cloudLibrary.session.user.id;
                try {
                    return localStorage.getItem('dtunes_last_user_id') || null;
                } catch (_) {
                    return null;
                }
            },
            rememberUserId: (uid) => {
                if (!uid) return;
                try { localStorage.setItem('dtunes_last_user_id', String(uid)); } catch (_) {}
            },
            enqueueOutbox: (entry) => {
                if (!window.offlineOutbox || typeof window.offlineOutbox.enqueue !== 'function') {
                    return Promise.resolve(null);
                }
                return window.offlineOutbox.enqueue(entry).catch((err) => {
                    console.warn('[DVerse] Outbox enqueue warning:', err);
                    return null;
                });
            },
            flushOutbox: async (options = {}) => {
                if (!window.offlineOutbox || typeof window.offlineOutbox.flush !== 'function') {
                    return { replayed: 0, failed: 0, remaining: 0, replayedTypes: [] };
                }
                const uid = options.userId || cloudLibrary.session?.user?.id || cloudLibrary.getActiveUserId();
                return window.offlineOutbox.flush({
                    force: true,
                    userId: uid,
                    ...options
                });
            },
            syncOnReconnect: () => {
                if (cloudLibrary._reconnectPromise) return cloudLibrary._reconnectPromise;
                cloudLibrary._reconnectPromise = (async () => {
                    if (cloudLibrary.isOfflineNow()) {
                        return { replayed: 0, failed: 0, remaining: 0, replayedTypes: [] };
                    }
                    let result = { replayed: 0, failed: 0, remaining: 0, replayedTypes: [] };
                    try {
                        if (!cloudLibrary.session && cloudLibrary.ready() && window.dverse?.getSession) {
                            try {
                                cloudLibrary.session = await window.dverse.getSession();
                                if (cloudLibrary.session?.user?.id) {
                                    cloudLibrary.rememberUserId(cloudLibrary.session.user.id);
                                }
                                cloudLibrary.updateUI();
                            } catch (_) {}
                        }
                        if (cloudLibrary.session?.user?.id) {
                            result = await cloudLibrary.flushOutbox({ force: true, userId: cloudLibrary.session.user.id });
                            cloudLibrary._lastReconnectOutboxResult = result;
                            cloudLibrary._loadedUserId = cloudLibrary.session.user.id;
                            await cloudLibrary.load({ skipOutboxFlush: true, outboxResult: result });
                        } else {
                            result = await cloudLibrary.flushOutbox({ force: true });
                            if (result.replayed > 0 && window.recommendationClient?.clearCache) {
                                window.recommendationClient.clearCache();
                            }
                        }
                    } catch (err) {
                        console.warn('[DVerse] Reconnect sync warning:', err);
                    } finally {
                        cloudLibrary._reconnectPromise = null;
                    }
                    return result;
                })();
                return cloudLibrary._reconnectPromise;
            },
            bindReconnectListeners: () => {
                if (cloudLibrary._reconnectListenersBound) return;
                if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
                cloudLibrary._reconnectListenersBound = true;
                const onReconnect = () => {
                    cloudLibrary.syncOnReconnect().catch(() => {});
                };
                window.addEventListener('online', onReconnect);
                window.addEventListener('dtunes:network-restored', onReconnect);
            },
            init: async () => {
                cloudLibrary.bindReconnectListeners();
                const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                if (isDesktop && typeof navigator !== 'undefined' && !navigator.onLine) {
                    cloudLibrary.updateUI();
                    cloudLibrary.setStatus('Offline mode (Windows)');
                    return;
                }
                if (!cloudLibrary.ready()) {
                    cloudLibrary.updateUI();
                    cloudLibrary.setStatus('D\'Verse sync is not configured.');
                    return;
                }
                const triggerLoadOnce = async (source, userSession) => {
                    const uid = userSession?.user?.id;
                    if (!uid) return;
                    cloudLibrary.rememberUserId(uid);
                    cloudLibrary.connectRealtime(uid);
                    const hasPendingOutbox = Boolean(
                        window.offlineOutbox && typeof window.offlineOutbox.hasPending === 'function'
                            ? await window.offlineOutbox.hasPending(uid).catch(() => false)
                            : false
                    );
                    if (cloudLibrary._loadedUserId === uid && source !== 'MANUAL_FORCE' && !hasPendingOutbox) return;
                    cloudLibrary._loadedUserId = uid;
                    await cloudLibrary.load();
                };

                if (!cloudLibrary._authListenerBound) {
                    cloudLibrary._authListenerBound = true;
                    window.dverse.onAuthStateChange(async (_event, session) => {
                        if (cloudLibrary._isSigningOut) return;
                        cloudLibrary.session = session;
                        if (session?.user?.id) cloudLibrary.rememberUserId(session.user.id);
                        cloudLibrary.updateUI();
                        if (session) await triggerLoadOnce(_event, session);
                        else {
                            cloudLibrary._loadedUserId = null;
                            cloudLibrary.disconnectRealtime();
                        }
                    });
                }
                try {
                    const session = await window.dverse.getSession();
                    cloudLibrary.session = session;
                    if (session?.user?.id) cloudLibrary.rememberUserId(session.user.id);
                    cloudLibrary.updateUI();
                    if (session) await triggerLoadOnce('SESSION', session);
                } catch (error) {
                    console.warn('[DVerse] Initial session check warning:', error);
                    cloudLibrary.setStatus(error?.message || 'Could not check D\'Verse session.');
                }
            },
            load: async (options = {}) => {
                const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                if (isDesktop && typeof navigator !== 'undefined' && !navigator.onLine) {
                    cloudLibrary.setStatus('Offline mode (Windows)');
                    cloudLibrary.updateUI();
                    return;
                }
                if (!cloudLibrary.session) {
                    cloudLibrary.session = await window.dverse.getSession();
                }
                if (!cloudLibrary.session) {
                    cloudLibrary.updateUI();
                    return;
                }
                if (cloudLibrary.session?.user?.id) {
                    cloudLibrary.rememberUserId(cloudLibrary.session.user.id);
                }
                if (cloudLibrary.syncing) {
                    cloudLibrary.pendingSync = true;
                    return;
                }
                cloudLibrary.syncing = true;
                cloudLibrary.setStatus('Syncing your D\'Tunes library...');
                let outboxResult = options.outboxResult || { replayed: 0, failed: 0, remaining: 0, replayedTypes: [] };
                try {
                    if (!options.skipOutboxFlush && !cloudLibrary.isOfflineNow()) {
                        outboxResult = await cloudLibrary.flushOutbox({
                            force: true,
                            userId: cloudLibrary.session?.user?.id
                        });
                    }
                    const localSnapshot = cloudLibrary.captureLocalSnapshot();
                    const shouldImportLocal = cloudLibrary.shouldPushLocalSnapshot(localSnapshot);
                    const historySince = cloudLibrary.getHistoryCursor();
                    const [historyRes, likesRes, libraryRes, playlistsRes, playbackRes, profileRes, searchesRes, preferencesRes] = await Promise.allSettled([
                        window.dverse.dtunes.listHistory(100, historySince),
                        window.dverse.dtunes.listLikes(),
                        window.dverse.dtunes.listLibrary(),
                        window.dverse.dtunes.listPlaylists(),
                        window.dverse.dtunes.getPlaybackState(),
                        window.dverse.dtunes.fetchProfile ? window.dverse.dtunes.fetchProfile(cloudLibrary.session?.user?.id) : Promise.resolve(null),
                        typeof window.dverse.listRecentSearches === 'function' ? window.dverse.listRecentSearches(25) : Promise.resolve([]),
                        typeof window.dverse.dtunes.getUserPreferences === 'function' ? window.dverse.dtunes.getUserPreferences(cloudLibrary.session?.user?.id) : Promise.resolve(null)
                    ]);

                    const history = historyRes.status === 'fulfilled' ? historyRes.value : [];
                    const likes = likesRes.status === 'fulfilled' ? likesRes.value : [];
                    const library = libraryRes.status === 'fulfilled' ? libraryRes.value : [];
                    const playlists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];
                    const playbackState = playbackRes.status === 'fulfilled' ? playbackRes.value : null;
                    const profile = profileRes.status === 'fulfilled' ? profileRes.value : null;
                    const recentSearches = searchesRes.status === 'fulfilled' ? (searchesRes.value || []) : [];
                    const userPreferences = preferencesRes.status === 'fulfilled' ? preferencesRes.value : null;

                    if (userPreferences && userPreferences.preferred_language !== undefined) {
                        cloudLibrary.applyPreferredLanguage(userPreferences.preferred_language || '', { refreshMixes: true });
                    }

                    const user = cloudLibrary.session?.user;
                    const meta = user?.user_metadata || user?.raw_user_meta_data || {};
                    const identityMeta = user?.identities?.[0]?.identity_data || {};
                    const email = user?.email || '';

                    const savedGuestName = (safeStorage.get('dtunes_guest_username', '') || '').trim();
                    const nonGuestLocalName = (state.username && state.username !== 'Guest User' && state.username !== savedGuestName) ? state.username : '';
                    const effectiveName = profile?.display_name 
                        || meta.full_name 
                        || meta.name 
                        || identityMeta.full_name 
                        || identityMeta.name 
                        || (email ? email.split('@')[0] : '') 
                        || nonGuestLocalName 
                        || "D'Verse User";

                    const effectiveAvatar = profile?.avatar_url 
                        || meta.avatar_url 
                        || meta.picture 
                        || identityMeta.avatar_url 
                        || identityMeta.picture 
                        || meta.avatar 
                        || identityMeta.avatar 
                        || state.avatarUrl 
                        || '';

                    cloudLibrary.profile = profile || {
                        id: user?.id,
                        display_name: effectiveName,
                        avatar_url: effectiveAvatar
                    };
                    if (cloudLibrary.profile && !cloudLibrary.profile.display_name) {
                        cloudLibrary.profile.display_name = effectiveName;
                    }
                    if (cloudLibrary.profile && !cloudLibrary.profile.avatar_url && effectiveAvatar) {
                        cloudLibrary.profile.avatar_url = effectiveAvatar;
                    }

                    if (effectiveName) {
                        state.username = effectiveName;
                        try { localStorage.setItem('username', effectiveName); } catch (_) {}
                    }
                    if (effectiveAvatar) {
                        state.avatarUrl = effectiveAvatar;
                        try { localStorage.setItem('avatarUrl', effectiveAvatar); } catch (_) {}
                    }

                    // Auto-sync profile to Supabase if missing from public.profiles
                    if ((!profile || !profile.display_name || !profile.avatar_url) && window.dverse?.dtunes?.updateProfile) {
                        window.dverse.dtunes.updateProfile({
                            display_name: effectiveName,
                            avatar_url: effectiveAvatar
                        }).catch(e => console.warn('[DVerse] Auto-upsert profile warning:', e));
                    }

                    if (history && history.length > 0) {
                        cloudLibrary.markHistoryImported(history);
                        state.playHistory = cloudLibrary.mergeHistorySongs(history, state.playHistory).slice(0, 100);
                        document.getElementById('section-recent')?.classList.remove('hidden');
                        document.getElementById('section-quick-picks')?.classList.remove('hidden');
                        document.getElementById('section-for-you')?.classList.remove('hidden');
                    } else if (state.playHistory.length > 0) {
                        state.playHistory = state.playHistory.map((s) => cloudLibrary.normalizeHistorySong(s));
                    }
                    const latestPlayedAt = (history || []).reduce((max, song) => {
                        const ts = song?.played_at || song?.playedAt || '';
                        return ts && (!max || ts > max) ? ts : max;
                    }, historySince);
                    if (latestPlayedAt) cloudLibrary.setHistoryCursor(latestPlayedAt);
                    else if (!historySince) cloudLibrary.setHistoryCursor(new Date().toISOString());
                    if (searchesRes.status === 'fulfilled') {
                        if (recentSearches.length) {
                            cloudLibrary.persistSearchHistory(cloudLibrary.mapCloudSearchEntries(recentSearches));
                            if (window.ui?.getCurrentView?.() === 'search') window.searchManager?.renderSearchHistory?.();
                        } else if (!shouldImportLocal) {
                            cloudLibrary.persistSearchHistory([]);
                            if (window.ui?.getCurrentView?.() === 'search') window.searchManager?.renderSearchHistory?.();
                        }
                    }
                    if (likes && likes.length > 0) {
                        state.likedIds = cloudLibrary.compactSongs([...(likes || []), ...state.likedIds]);
                    }
                    if (library && library.length > 0) {
                        state.libraryIds = cloudLibrary.compactSongs([...(library || []), ...state.libraryIds]);
                    }

                    const mergedPlaylists = { ...state.playlists };
                    const mergedStyles = { ...state.playlistStyles };
                    (playlists || []).forEach((playlist) => {
                        const localSongs = mergedPlaylists[playlist.name] || [];
                        mergedPlaylists[playlist.name] = cloudLibrary.compactSongs([...(playlist.songs || []), ...localSongs]);
                        if (playlist.style && typeof playlist.style === 'object') {
                            mergedStyles[playlist.name] = {
                                ...(mergedStyles[playlist.name] || {}),
                                ...playlist.style
                            };
                        }
                    });
                    state.playlists = mergedPlaylists;
                    state.playlistStyles = mergedStyles;

                    localStorage.setItem('playHistory', JSON.stringify(state.playHistory));
                    localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                    localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));

                    const preferredPlayback = cloudLibrary.choosePlaybackState(localSnapshot.playbackState, playbackState);
                    if (preferredPlayback?.track?.id) {
                        persist.apply(preferredPlayback);
                        localStorage.setItem('playbackState', JSON.stringify(preferredPlayback));
                    }

                    ui.renderPlaylists();
                    ui.renderLibraryLists();
                    ui.renderHistory();
                    if (typeof ui.syncLikeButtons === 'function') ui.syncLikeButtons();
                    if (state.playHistory.length > 0) {
                        document.getElementById('section-recent')?.classList.remove('hidden');
                        document.getElementById('section-quick-picks')?.classList.remove('hidden');
                        document.getElementById('section-for-you')?.classList.remove('hidden');
                        homeView.renderRecentlyPlayed();
                        if (homeView.generateQuickPicks) homeView.generateQuickPicks();
                        if (homeView.loadGeneratedPlaylist) homeView.loadGeneratedPlaylist('for-you');
                    } else {
                        homeView.renderRecentlyPlayed();
                    }
                    if (homeView.renderDiscoverSection) {
                        homeView.renderDiscoverSection(true);
                    }
                    if (typeof statsView !== 'undefined' && statsView.render && document.getElementById('view-stats') && !document.getElementById('view-stats').classList.contains('hidden')) {
                        statsView.render();
                    }
                    if (shouldImportLocal) {
                        await cloudLibrary.pushLocalSnapshot(localSnapshot, { history, likes, library, playlists, playbackState, recentSearches });
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus('Local library imported to D\'Verse Cloud.');
                    } else if (outboxResult && outboxResult.failed > 0) {
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus(`Synced with D'Verse Cloud (${outboxResult.remaining} offline ${outboxResult.remaining === 1 ? 'change' : 'changes'} pending retry).`);
                    } else if (outboxResult && outboxResult.replayed > 0) {
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus(`Synced ${outboxResult.replayed} offline ${outboxResult.replayed === 1 ? 'change' : 'changes'} with D'Verse Cloud.`);
                    } else {
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus('Synced with D\'Verse Cloud.');
                    }
                    if (outboxResult && outboxResult.replayed > 0) {
                        if (window.recommendationClient && typeof window.recommendationClient.clearCache === 'function') {
                            window.recommendationClient.clearCache();
                        }
                        if (window.aiHome && typeof window.aiHome.renderAIHome === 'function' && document.getElementById('ai-hub-container')) {
                            window.aiHome.renderAIHome(true).catch(() => {});
                        }
                    }
                    ui.updateProfileUI();
                    cloudLibrary.updateUI();
                } catch (error) {
                    console.error('[DVerse] DTunes sync failed:', error);
                    cloudLibrary.setStatus(error?.message || 'Could not sync D\'Tunes library.');
                } finally {
                    cloudLibrary.syncing = false;
                    if (cloudLibrary.pendingSync) {
                        cloudLibrary.pendingSync = false;
                        setTimeout(() => {
                            if (!cloudLibrary.syncing && cloudLibrary.session) {
                                cloudLibrary.load().catch(() => {});
                            }
                        }, 1200);
                    }
                }
            },
            pushLocalSnapshot: async (snapshot = cloudLibrary.captureLocalSnapshot(), remote = {}) => {
                if (!cloudLibrary.session || !window.dverse?.dtunes) return;
                const dtunes = window.dverse.dtunes;
                const userId = cloudLibrary.session?.user?.id || '';

                const remoteLikeIds = new Set((remote.likes || []).map((song) => cloudLibrary.songId(song)).filter(Boolean));
                const likedSongs = cloudLibrary.compactSongs(
                    (snapshot.likedIds || [])
                        .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                        .filter(Boolean)
                ).filter((song) => !remoteLikeIds.has(cloudLibrary.songId(song)));

                const remoteLibraryIds = new Set((remote.library || []).map((song) => cloudLibrary.songId(song)).filter(Boolean));
                const librarySongs = cloudLibrary.compactSongs(
                    (snapshot.libraryIds || [])
                        .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                        .filter(Boolean)
                ).filter((song) => !remoteLibraryIds.has(cloudLibrary.songId(song)));

                const remoteHistoryIds = new Set((remote.history || []).map((song) => cloudLibrary.songId(song)).filter(Boolean));
                const importedHistory = cloudLibrary.getImportedHistorySet();
                const historySongs = (snapshot.playHistory || [])
                    .slice()
                    .reverse()
                    .slice(-50)
                    .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                    .filter((song) => {
                        const id = cloudLibrary.songId(song);
                        if (!id) return false;
                        if (remoteHistoryIds.has(id)) return false;
                        const entryKey = cloudLibrary.historyImportKey(song);
                        if (importedHistory.has(entryKey) || importedHistory.has(id)) return false;
                        return true;
                    });

                const remotePlaylistsByName = new Map();
                (remote.playlists || []).forEach((pl) => {
                    if (pl?.name) remotePlaylistsByName.set(pl.name, pl);
                });
                const playlistsToSync = [];
                for (const [name, songs] of Object.entries(snapshot.playlists || {})) {
                    if (!name) continue;
                    const resolvedSongs = cloudLibrary.compactSongs(
                        (songs || [])
                            .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                            .filter(Boolean)
                    );
                    const remotePl = remotePlaylistsByName.get(name) || null;
                    const localIds = resolvedSongs.map((s) => cloudLibrary.songId(s));
                    const remoteIds = (remotePl?.songs || []).map((s) => cloudLibrary.songId(s)).filter(Boolean);
                    const sameTracks = Boolean(remotePl)
                        && localIds.length === remoteIds.length
                        && localIds.every((id, idx) => id === remoteIds[idx]);
                    const localStyle = cloudLibrary.normalizePlaylistStyle(
                        snapshot.playlistStyles?.[name] ?? state.playlistStyles?.[name] ?? null
                    );
                    const remoteStyle = cloudLibrary.normalizePlaylistStyle(remotePl?.style);
                    const sameStyle = !localStyle || JSON.stringify(localStyle) === JSON.stringify(remoteStyle);
                    if (remotePl && sameTracks && sameStyle) continue;
                    playlistsToSync.push({
                        name,
                        songs: resolvedSongs,
                        style: localStyle,
                        existing: remotePl
                    });
                }

                const shouldPushPlayback = cloudLibrary.isLocalPlaybackNewer(snapshot.playbackState, remote.playbackState);

                if (
                    !likedSongs.length &&
                    !librarySongs.length &&
                    !historySongs.length &&
                    !playlistsToSync.length &&
                    !shouldPushPlayback
                ) {
                    return;
                }

                const allTracks = cloudLibrary.compactSongs([
                    ...likedSongs,
                    ...librarySongs,
                    ...historySongs,
                    ...playlistsToSync.flatMap((pl) => pl.songs),
                    ...(shouldPushPlayback && snapshot.playbackState?.track ? [snapshot.playbackState.track] : [])
                ]);

                const hasBatchTrackUpsert = typeof dtunes.upsertTracksBatch === 'function';
                if (hasBatchTrackUpsert && allTracks.length) {
                    await dtunes.upsertTracksBatch(allTracks);
                }

                const tasks = [];

                if (likedSongs.length) {
                    if (typeof dtunes.setLikedBatch === 'function') {
                        tasks.push(dtunes.setLikedBatch(likedSongs, { skipTrackUpsert: hasBatchTrackUpsert }));
                    } else {
                        tasks.push((async () => {
                            for (const song of likedSongs) {
                                await dtunes.setLiked(song, true);
                            }
                        })());
                    }
                }

                if (librarySongs.length) {
                    if (typeof dtunes.setLibraryBatch === 'function') {
                        tasks.push(dtunes.setLibraryBatch(librarySongs, { skipTrackUpsert: hasBatchTrackUpsert }));
                    } else {
                        tasks.push((async () => {
                            for (const song of librarySongs) {
                                await dtunes.setLibrary(song, true);
                            }
                        })());
                    }
                }

                if (historySongs.length) {
                    const historyEntries = historySongs.map((song) => {
                        const playedTs = song.played_at || song.playedAt || null;
                        return {
                            song,
                            context: {
                                source: 'local-import',
                                ...(playedTs ? { played_at: playedTs } : {}),
                                client_event_id: cloudLibrary.deterministicHistoryEventId(userId, song)
                            }
                        };
                    });
                    tasks.push((async () => {
                        if (typeof dtunes.recordPlaysBatch === 'function') {
                            await dtunes.recordPlaysBatch(historyEntries, { skipTrackUpsert: hasBatchTrackUpsert });
                        } else {
                            for (const entry of historyEntries) {
                                await dtunes.recordPlay(entry.song, entry.context);
                            }
                        }
                        cloudLibrary.markHistoryImported(historySongs);
                    })());
                }

                if (playlistsToSync.length) {
                    if (typeof dtunes.savePlaylistsBatch === 'function') {
                        tasks.push(dtunes.savePlaylistsBatch(playlistsToSync, { skipTrackUpsert: hasBatchTrackUpsert }));
                    } else {
                        tasks.push((async () => {
                            for (const pl of playlistsToSync) {
                                await dtunes.savePlaylist(pl.name, pl.songs, pl.style, {
                                    existing: pl.existing,
                                    skipTrackUpsert: hasBatchTrackUpsert
                                });
                            }
                        })());
                    }
                }

                if (shouldPushPlayback) {
                    tasks.push(dtunes.savePlaybackState(snapshot.playbackState, { skipTrackUpsert: hasBatchTrackUpsert }));
                }

                const remoteSearchTrackIds = new Set(
                    (remote.recentSearches || [])
                        .map((entry) => String(entry?.track_id || entry?.song?.id || '').trim().toLowerCase())
                        .filter(Boolean)
                );
                const localSearchSongs = (state.searchHistory || [])
                    .filter((item) => item && typeof item === 'object' && item.id)
                    .filter((item) => !remoteSearchTrackIds.has(String(item.id).trim().toLowerCase()))
                    .slice(0, 20)
                    .reverse();
                if (localSearchSongs.length && typeof window.dverse?.recordSearch === 'function') {
                    tasks.push((async () => {
                        for (const song of localSearchSongs) {
                            await window.dverse.recordSearch({
                                ...song,
                                query: song.query || `${song.name || song.title || ''} ${song.artist || ''}`.trim(),
                                searchedAt: song.searchedAt || undefined
                            });
                        }
                    })());
                }

                await Promise.all(tasks);
            },
            schedulePlaybackSave: () => {
                if (!cloudLibrary.session || !state.currentTrack) return;
                clearTimeout(cloudLibrary.playbackSaveTimer);
                cloudLibrary.playbackSaveTimer = setTimeout(() => {
                    cloudLibrary.flushPlaybackState(false);
                }, 4500);
            },
            flushPlaybackState: (fast = false) => {
                if (!cloudLibrary.session || !state.currentTrack) return;
                const playbackState = persist.snapshot();
                if (!playbackState) return;
                if (fast && window.dverse.dtunes.savePlaybackStateFast?.(playbackState)) return;
                window.dverse.dtunes.savePlaybackState(playbackState).catch((error) => {
                    console.error('[DVerse] Failed to sync playback state:', error);
                });
            },
            setLibrary: (song, inLibrary) => {
                if (!song?.id) return;
                const uid = cloudLibrary.getActiveUserId();
                if (!uid) return;
                const enqueue = () => cloudLibrary.enqueueOutbox({
                    type: 'setLibrary',
                    userId: uid,
                    coalesceKey: `library:${uid}:${String(song.id)}`,
                    payload: { song, inLibrary: Boolean(inLibrary) }
                });
                if (!cloudLibrary.session || cloudLibrary.isOfflineNow() || !window.dverse?.dtunes?.setLibrary) {
                    enqueue();
                    cloudLibrary.setStatus('Saved offline — will sync when online.');
                    return;
                }
                window.dverse.dtunes.setLibrary(song, inLibrary).catch((error) => {
                    console.error('[DVerse] Failed to sync library:', error);
                    enqueue();
                    cloudLibrary.setStatus('Library change queued for retry.');
                });
            },
            recordPlay: (song, context = {}) => {
                if (!song?.id) return;
                const uid = cloudLibrary.getActiveUserId();
                if (!uid) return;
                const eventId = context.client_event_id || (
                    (typeof crypto !== 'undefined' && crypto.randomUUID)
                        ? crypto.randomUUID()
                        : `play_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`
                );
                const playContext = { source: 'dtunes-web', ...context, client_event_id: eventId };
                const enqueue = () => cloudLibrary.enqueueOutbox({
                    id: eventId,
                    type: 'recordPlay',
                    userId: uid,
                    coalesceKey: `play:${eventId}`,
                    payload: { song, context: playContext }
                });
                if (!cloudLibrary.session || cloudLibrary.isOfflineNow() || !window.dverse?.dtunes?.recordPlay) {
                    enqueue();
                    return;
                }
                window.dverse.dtunes.recordPlay(song, playContext)
                    .then(() => {
                        if (typeof cloudLibrary.markHistoryImported === 'function') {
                            cloudLibrary.markHistoryImported([song]);
                        }
                    })
                    .catch((error) => {
                        console.error('[DVerse] Failed to record play:', error);
                        enqueue();
                        cloudLibrary.setStatus('Play history queued for retry.');
                    });
            },
            setLiked: (song, liked) => {
                if (!song?.id) return;
                const uid = cloudLibrary.getActiveUserId();
                if (!uid) return;
                const enqueue = () => cloudLibrary.enqueueOutbox({
                    type: 'setLiked',
                    userId: uid,
                    coalesceKey: `like:${uid}:${String(song.id)}`,
                    payload: { song, liked: Boolean(liked) }
                });
                if (!cloudLibrary.session || cloudLibrary.isOfflineNow() || !window.dverse?.dtunes?.setLiked) {
                    enqueue();
                    cloudLibrary.setStatus('Saved offline — will sync when online.');
                    return;
                }
                window.dverse.dtunes.setLiked(song, liked).catch((error) => {
                    console.error('[DVerse] Failed to sync like:', error);
                    enqueue();
                    cloudLibrary.setStatus('Like change queued for retry.');
                });
            },
            _playlistSaveSeq: {},
            playlistSaveRetryDelaysMs: [400, 1200],
            _isTransientSyncError: (error) => {
                if (!error) return false;
                const status = Number(error.status ?? error.statusCode ?? 0);
                if (status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
                const code = String(error.code || '');
                if (code === '42501' || code === '22P02' || code === '22023' || code === '23503' || code === '23505') return false;
                return true;
            },
            savePlaylist: (name) => {
                if (!name || !state.playlists[name]) return Promise.resolve(null);
                const uid = cloudLibrary.getActiveUserId();
                if (!uid) return Promise.resolve(null);
                const enqueue = () => {
                    const songs = Array.isArray(state.playlists[name]) ? state.playlists[name].slice() : [];
                    const style = state.playlistStyles[name] ? { ...state.playlistStyles[name] } : null;
                    return cloudLibrary.enqueueOutbox({
                        type: 'savePlaylist',
                        userId: uid,
                        coalesceKey: `playlist:${uid}:${String(name)}`,
                        payload: { name, songs, style }
                    });
                };
                const seq = (cloudLibrary._playlistSaveSeq[name] || 0) + 1;
                cloudLibrary._playlistSaveSeq[name] = seq;

                if (!cloudLibrary.session || cloudLibrary.isOfflineNow() || !window.dverse?.dtunes?.savePlaylist) {
                    enqueue();
                    cloudLibrary.setStatus('Playlist saved offline — will sync when online.');
                    return Promise.resolve(null);
                }

                const delays = Array.isArray(cloudLibrary.playlistSaveRetryDelaysMs)
                    ? cloudLibrary.playlistSaveRetryDelaysMs
                    : [400, 1200];

                const attemptSave = async (attempt) => {
                    if (!state.playlists[name]) return null;
                    if (cloudLibrary._playlistSaveSeq[name] !== seq) return null;
                    if (!cloudLibrary.session || cloudLibrary.isOfflineNow() || !window.dverse?.dtunes?.savePlaylist) {
                        enqueue();
                        cloudLibrary.setStatus('Playlist saved offline — will sync when online.');
                        return null;
                    }
                    try {
                        return await window.dverse.dtunes.savePlaylist(
                            name,
                            state.playlists[name],
                            state.playlistStyles[name] || null
                        );
                    } catch (error) {
                        if (cloudLibrary._playlistSaveSeq[name] !== seq) return null;
                        const isTransient = cloudLibrary._isTransientSyncError(error);
                        if (attempt < delays.length && isTransient) {
                            const waitMs = Math.max(0, Number(delays[attempt]) || 0);
                            await new Promise((resolve) => setTimeout(resolve, waitMs));
                            return attemptSave(attempt + 1);
                        }
                        console.error('[DVerse] Failed to sync playlist:', error);
                        if (isTransient) {
                            enqueue();
                            cloudLibrary.setStatus('Playlist changes queued for retry.');
                        } else {
                            cloudLibrary.setStatus('Could not sync playlist changes.');
                        }
                        return null;
                    }
                };

                return attemptSave(0);
            },
            deletePlaylist: (name) => {
                if (!name) return;
                const uid = cloudLibrary.getActiveUserId();
                if (!uid) return;
                const enqueue = () => cloudLibrary.enqueueOutbox({
                    type: 'deletePlaylist',
                    userId: uid,
                    coalesceKey: `playlist:${uid}:${String(name)}`,
                    payload: { name }
                });
                if (!cloudLibrary.session || cloudLibrary.isOfflineNow() || !window.dverse?.dtunes?.deletePlaylist) {
                    enqueue();
                    cloudLibrary.setStatus('Playlist deletion saved offline — will sync when online.');
                    return;
                }
                window.dverse.dtunes.deletePlaylist(name).catch((error) => {
                    console.error('[DVerse] Failed to delete cloud playlist:', error);
                    enqueue();
                    cloudLibrary.setStatus('Playlist deletion queued for retry.');
                });
            }
        };
        window.cloudLibrary = cloudLibrary;
        cloudLibrary.bindReconnectListeners();

        const listeningSession = {
            songId: null,
            track: null,
            startedAt: 0,
            accumulatedMs: 0,
            lastUpdate: 0,
            isPlaying: false,
            eventId: null,

            start: (track) => {
                listeningSession.finalize();
                if (!track) return;
                listeningSession.songId = track.id;
                listeningSession.track = track;
                listeningSession.startedAt = Date.now();
                listeningSession.accumulatedMs = 0;
                listeningSession.lastUpdate = Date.now();
                listeningSession.isPlaying = !audio.paused;
                try {
                    listeningSession.eventId = (typeof crypto !== 'undefined' && crypto.randomUUID)
                        ? crypto.randomUUID()
                        : `play_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
                } catch (_) {
                    listeningSession.eventId = `play_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
                }
            },
            
            update: () => {
                if (!listeningSession.songId || !listeningSession.isPlaying) return;
                const now = Date.now();
                listeningSession.accumulatedMs += (now - listeningSession.lastUpdate);
                listeningSession.lastUpdate = now;
            },
            
            setPlaying: (playing) => {
                listeningSession.update();
                listeningSession.isPlaying = playing;
                listeningSession.lastUpdate = Date.now();
            },
            
            finalize: () => {
                listeningSession.update();
                const song = listeningSession.track;
                const ms = listeningSession.accumulatedMs;
                if (song && ms >= 5000) { // minimum 5 seconds
                    const nowMs = Date.now();
                    const endedAt = new Date(nowMs).toISOString();
                    const startedAt = new Date(nowMs - ms).toISOString();
                    const eventId = listeningSession.eventId || (
                        (typeof crypto !== 'undefined' && crypto.randomUUID)
                            ? crypto.randomUUID()
                            : `play_${nowMs}_${Math.random().toString(16).slice(2, 10)}`
                    );
                    const enrichedSong = (typeof songStore !== 'undefined' && songStore && typeof songStore.get === 'function' && song.id)
                        ? { ...(songStore.get(String(song.id)) || {}), ...song }
                        : song;
                    const playContext = {
                        duration_ms: ms,
                        started_at: startedAt,
                        ended_at: endedAt,
                        source: 'dtunes-web',
                        client_event_id: eventId
                    };
                    const uid = cloudLibrary.getActiveUserId();
                    if (cloudLibrary.session && !cloudLibrary.isOfflineNow() && window.dverse?.dtunes?.recordPlay) {
                        window.dverse.dtunes.recordPlay(enrichedSong, playContext).catch((e) => {
                            console.warn('[DVerse] recordPlay failed, queueing offline:', e);
                            cloudLibrary.enqueueOutbox({
                                id: eventId,
                                type: 'recordPlay',
                                userId: uid,
                                coalesceKey: `play:${eventId}`,
                                payload: { song: enrichedSong, context: playContext }
                            });
                        });
                    } else if (uid) {
                        cloudLibrary.enqueueOutbox({
                            id: eventId,
                            type: 'recordPlay',
                            userId: uid,
                            coalesceKey: `play:${eventId}`,
                            payload: { song: enrichedSong, context: playContext }
                        });
                    }
                }
                listeningSession.songId = null;
                listeningSession.track = null;
                listeningSession.accumulatedMs = 0;
                listeningSession.eventId = null;
            }
        };
        window.listeningSession = listeningSession;


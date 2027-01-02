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

        const state = { 
            queue: safeStorage.getJSON('savedQueue', safeStorage.getJSON('playbackState', {}).q || []),
            userQueue: safeStorage.getJSON('savedUserQueue', safeStorage.getJSON('playbackState', {}).uq || []),
            autoplayQueue: [],
            queueContextName: safeStorage.get('queueContextName', safeStorage.getJSON('playbackState', {}).queueContextName || '') || '',
            queueVisibleLimit: 50,
            idx: -1, playing: false, loading: false, loaded: false,
            shuffle: safeStorage.get('playShuffle') === 'true',
            repeat: parseInt(safeStorage.get('playRepeat', '0'), 10) || 0,
            autoplayEnabled: safeStorage.get('autoplayEnabled', 'true') !== 'false',
            reducedMotionPreference: (() => {
                const raw = safeStorage.get('dtunesReducedMotion', 'system');
                return (raw === 'reduce' || raw === 'no-preference' || raw === 'system') ? raw : 'system';
            })(),
            keyboardShortcutsEnabled: safeStorage.get('keyboardShortcutsEnabled', 'true') !== 'false',
            shuffledOrder: [], shufflePointer: 0, _audioRetryCount: 0,
            currentTrack: null,
            likedIds: safeStorage.getJSON('likedIds', []),
            dislikedSongs: safeStorage.getJSON('dislikedSongs', []),
            libraryIds: safeStorage.getJSON('libraryIds', []),
            savedAlbums: safeStorage.getJSON('savedAlbums', []),
            likedArtists: safeStorage.getJSON('likedArtists', []),
            playHistory: safeStorage.getJSON('playHistory', []),
            searchHistory: safeStorage.getJSON('searchHistory', safeStorage.getJSON('recentSearches', [])),
            artistPlayCounts: safeStorage.getJSON('artistPlayCounts', {}),
            playlists: safeStorage.getJSON('playlists', {}),
            playlistStyles: safeStorage.getJSON('playlistStyles', {}),
            username: safeStorage.get('username', 'Guest User'),
            avatarUrl: safeStorage.get('avatarUrl', ''),
            quality: safeStorage.get('audioQuality', 'high'),
            equalizer: normalizeEqualizerSettings(safeStorage.getJSON('equalizerSettings', {})),
            forYouSongs: [],
            quickPicks: [],
            discoverMixes: {},
            searchDebounce: null, hoverProgress: -1, lastHoverProgress: 0.5, isDragging: false, 
            upNextTriggered: false, queueExpanded: false, songDetailsExpanded: false, queueMode: null, sidebarMode: 'queue', fullscreenMode: false, fullscreenTab: 'split', activeQueueTab: 'upnext', mobileSearchOriginView: null, mobileQueueAutoOpened: false, nextTrackPreloadId: null,
            wasPlayingBeforeHidden: false, userPaused: false, historyDirty: false, pendingResumeTime: null
        };
        function rebuildLikedIdSet(targetState = state) {
            if (!targetState) return new Set();
            const arr = Array.isArray(targetState.likedIds) ? targetState.likedIds : [];
            const set = new Set();
            for (let i = 0; i < arr.length; i++) {
                const item = arr[i];
                if (item === null || item === undefined || item === '') continue;
                const raw = (typeof item === 'object') ? item.id : item;
                if (raw !== null && raw !== undefined && raw !== '') {
                    set.add(String(raw));
                }
            }
            targetState._likedIdSet = set;
            targetState._likedIdsRef = arr;
            targetState._likedIdsLen = arr.length;
            return set;
        }
        function getLikedIdSet(targetState = state) {
            if (!targetState) return new Set();
            const arr = Array.isArray(targetState.likedIds) ? targetState.likedIds : [];
            if (
                !(targetState._likedIdSet instanceof Set) ||
                targetState._likedIdsRef !== arr ||
                targetState._likedIdsLen !== arr.length
            ) {
                return rebuildLikedIdSet(targetState);
            }
            return targetState._likedIdSet;
        }
        function isLikedId(songId, targetState = state) {
            if (songId === null || songId === undefined || songId === '') return false;
            return getLikedIdSet(targetState).has(String(songId));
        }
        state.syncLikedIdsIndex = () => rebuildLikedIdSet(state);
        state.isLikedId = (songId) => isLikedId(songId, state);
        rebuildLikedIdSet(state);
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

            isNarrowViewport: () => {
                if (typeof window.__dtunesIsNarrowViewport === 'function') {
                    return window.__dtunesIsNarrowViewport();
                }
                try {
                    if (typeof window.matchMedia === 'function') {
                        return Boolean(window.matchMedia('(max-width: 767px)').matches);
                    }
                } catch (_) {}
                return typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth <= 767;
            },

            isTouchDevice: () => {
                if (typeof window.__dtunesIsTouchDevice === 'function') {
                    return window.__dtunesIsTouchDevice();
                }
                if (deviceMode.detectMobileBrowser()) return true;
                const hasTouch = (navigator.maxTouchPoints || 0) > 0;
                const coarsePointer = !!(window.matchMedia && (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(any-pointer: coarse)').matches));
                const noHover = !!(window.matchMedia && window.matchMedia('(hover: none)').matches);
                return Boolean(hasTouch && (coarsePointer || noHover));
            },

            resolveMode: () => {
                return (deviceMode.detectMobileBrowser() || deviceMode.isNarrowViewport()) ? 'mobile' : 'desktop';
            },

            isMobileUI: () => document.documentElement.getAttribute('data-ui-mode') === 'mobile',

            apply: () => {
                const prevMode = document.documentElement.getAttribute('data-ui-mode');
                const resolvedMode = deviceMode.resolveMode();
                const inputMode = deviceMode.isTouchDevice() ? 'touch' : 'pointer';

                document.documentElement.setAttribute('data-ui-mode', resolvedMode);
                document.documentElement.setAttribute('data-input-mode', inputMode);
                document.documentElement.setAttribute('data-ui-preference', 'browser');
                document.documentElement.setAttribute('data-ui-detected-mobile', deviceMode.detectMobileBrowser() ? '1' : '0');

                if (resolvedMode !== 'mobile' || (prevMode && prevMode !== resolvedMode)) {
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
                if (typeof ui !== 'undefined' && typeof ui.syncDesktopPlayerDock === 'function') {
                    ui.syncDesktopPlayerDock();
                }
            }
        };


        const stripTouchHoverClasses = () => {
            if (!deviceMode.isTouchDevice()) return;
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
                const rawId = song.id ?? song.saavn_id;
                const key = (rawId !== undefined && rawId !== null && String(rawId) !== '')
                    ? String(rawId)
                    : `tmp_${songStore.counter++}`;
                if (songStore.songs.has(key)) {
                    songStore.songs.delete(key);
                }
                songStore.songs.set(key, song);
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
            const album = song.album || song.album_name || song.albumTitle || '';
            const artwork = song.img || song.artwork_url || song.artworkUrl || song.image || song.cover || 'DTunes.svg';
            const durationMsRaw = Number(song.duration_ms ?? song.durationMs);
            const durationRaw = Number(song.duration ?? song.durationSec);
            const durationSec = Number.isFinite(durationMsRaw) && durationMsRaw > 0
                ? Math.round(durationMsRaw / 1000)
                : (Number.isFinite(durationRaw) && durationRaw > 0
                    ? (durationRaw > 100000 ? Math.round(durationRaw / 1000) : durationRaw)
                    : undefined);
            const rawUrl = typeof song.url === 'string' ? song.url : '';
            const url = (rawUrl.startsWith('http://') || rawUrl.startsWith('https://') || rawUrl.startsWith('dtunes-media://'))
                ? rawUrl
                : undefined;
            const { url: _ignoredUrl, ...rest } = song;
            return {
                ...rest,
                id,
                name: title,
                title,
                artist,
                album,
                img: artwork,
                artwork_url: artwork,
                ...(durationSec ? { duration: durationSec, duration_ms: Math.round(durationSec * 1000) } : {}),
                ...(url ? { url } : {}),
                source: song.source || 'jiosaavn'
            };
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
                const timeSec = Number.isFinite(audio?.currentTime) ? audio.currentTime : 0;
                const durationSec = Number.isFinite(audio?.duration) ? audio.duration : null;
                const index = Number.isFinite(state.idx) ? state.idx : 0;
                const updatedAt = new Date().toISOString();
                const queue = (state.queue || []).map(normalizeSongShape);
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
                    queueContextName: typeof state.queueContextName === 'string' ? state.queueContextName : '',
                    updated_at: updatedAt,
                    updatedAt,
                    savedAt: updatedAt,
                    saved_at: updatedAt,
                    origin: 'dtunes-web'
                };
            },
            _hydrateToken: 0,
            _hydrateCleanups: [],
            cancelHydration: () => {
                persist._hydrateToken = (persist._hydrateToken || 0) + 1;
                if (Array.isArray(persist._hydrateCleanups)) {
                    persist._hydrateCleanups.forEach((fn) => { try { fn(); } catch (_) {} });
                    persist._hydrateCleanups = [];
                }
                state.pendingResumeTime = 0;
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
                const playing = data.playing ?? data.isPlaying ?? data.is_playing ?? data.playWhenReady ?? data.play_when_ready;
                if (typeof playing === 'boolean') state.playing = playing;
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
                if (typeof data.queueContextName === 'string') {
                    state.queueContextName = data.queueContextName;
                    try { localStorage.setItem('queueContextName', state.queueContextName); } catch (_) {}
                }

                if (rawTrack && (rawTrack.id || rawTrack.track_id)) {
                    persist.cancelHydration();
                    const hydrateToken = ++persist._hydrateToken;
                    const track = normalizeSongShape(rawTrack);
                    state.currentTrack = track;
                    state.loaded = true;
                    state.pendingResumeTime = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : 0;
                    document.getElementById('player-footer')?.classList.remove('translate-y-[150%]', 'opacity-0');
                    ui.enableControls();
                    ui.updateMetadata(state.currentTrack);

                    const safeResumeTime = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : 0;
                    state.pendingResumeTime = safeResumeTime > 0 ? safeResumeTime : null;
                    if (safeResumeTime > 0) {
                        const seekBarEl = document.getElementById('seek-bar');
                        if (seekBarEl) {
                            if (track.duration && Number.isFinite(Number(track.duration))) {
                                seekBarEl.max = Number(track.duration);
                            }
                            seekBarEl.value = safeResumeTime;
                        }
                        const currTimeEl = document.getElementById('seek-current-time');
                        if (currTimeEl && typeof utils !== 'undefined' && typeof utils.formatTime === 'function') {
                            currTimeEl.textContent = utils.formatTime(safeResumeTime);
                        }
                        if (track.duration && Number(track.duration) > 0 && typeof currentProgress !== 'undefined') {
                            currentProgress = Math.max(0, Math.min(1, safeResumeTime / Number(track.duration)));
                        }
                    }

                    const trackId = String(track.saavn_id || track.id || '');
                    const isStale = () => (
                        persist._hydrateToken !== hydrateToken
                        || !state.currentTrack
                        || String(state.currentTrack.saavn_id || state.currentTrack.id || '') !== trackId
                    );
                    const isCurrentlyOffline = () => {
                        if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                            return Boolean(window.__dtunesIsOffline());
                        }
                        if (typeof window !== 'undefined' && typeof window.isDTunesOfflineMode === 'function') {
                            return Boolean(window.isDTunesOfflineMode());
                        }
                        return typeof navigator !== 'undefined' && navigator.onLine === false;
                    };
                    const applyResolvedSource = (resolvedUrl, isLocalOffline = false) => {
                        if (!resolvedUrl || isStale()) return false;
                        if (state.currentTrack) {
                            state.currentTrack.url = resolvedUrl;
                            if (isLocalOffline) state.currentTrack.isOffline = true;
                        }
                        if (typeof audio !== 'undefined' && audio) {
                            audio.src = resolvedUrl;
                            const resumeAt = state.pendingResumeTime || safeResumeTime;
                            if (resumeAt > 0 && typeof audio.addEventListener === 'function') {
                                const onMetaLoad = () => {
                                    if (typeof audio.removeEventListener === 'function') {
                                        audio.removeEventListener('loadedmetadata', onMetaLoad);
                                    }
                                    if (!isStale()) {
                                        const targetTime = Number.isFinite(audio.duration) && audio.duration > 0
                                            ? Math.min(resumeAt, audio.duration)
                                            : resumeAt;
                                        try { audio.currentTime = targetTime; } catch (_) {}
                                        if (typeof currentProgress !== 'undefined') {
                                            currentProgress = audio.duration ? audio.currentTime / audio.duration : 0;
                                        }
                                        const sb = document.getElementById('seek-bar');
                                        if (sb) sb.value = targetTime;
                                        state.pendingResumeTime = null;
                                    }
                                };
                                audio.addEventListener('loadedmetadata', onMetaLoad);
                            }
                        }
                        persist._hydrateCleanups.forEach((fn) => { try { fn(); } catch (_) {} });
                        persist._hydrateCleanups = [];
                        return true;
                    };

                    const resolveLocalUrl = async () => {
                        if (!trackId) return null;
                        if (typeof offlineMedia !== 'undefined' && offlineMedia && typeof offlineMedia.isAvailable === 'function' && offlineMedia.isAvailable(track)) {
                            return await offlineMedia.resolvePlayUrl(track, null).catch(() => null);
                        }
                        if (typeof window !== 'undefined' && window.offlineMedia && typeof window.offlineMedia.isAvailable === 'function' && window.offlineMedia.isAvailable(track)) {
                            return await window.offlineMedia.resolvePlayUrl(track, null).catch(() => null);
                        }
                        if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(trackId)) {
                            return typeof window.dtunesOfflineUrl === 'function'
                                ? window.dtunesOfflineUrl(trackId)
                                : `dtunes-media://track/${encodeURIComponent(trackId)}`;
                        }
                        if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(trackId)) {
                            return await offlineStore.getPlayUrl(trackId).catch(() => null);
                        }
                        return null;
                    };

                    const localStaticUrl = (track.url && track.url.startsWith('dtunes-media://')) ? track.url : null;
                    const httpStreamUrl = (track.url && (track.url.startsWith('http://') || track.url.startsWith('https://'))) ? track.url : null;

                    if (localStaticUrl) {
                        applyResolvedSource(localStaticUrl, true);
                    } else {
                        const tryHydrate = async () => {
                            if (isStale()) return false;
                            const localUrl = await resolveLocalUrl();
                            if (localUrl) {
                                return applyResolvedSource(localUrl, true);
                            }
                            if (isCurrentlyOffline()) {
                                return false;
                            }
                            if (httpStreamUrl) {
                                return applyResolvedSource(httpStreamUrl, false);
                            }
                            const apiRef = (typeof window !== 'undefined' && window.jiosaavnAPI) || (typeof jiosaavnAPI !== 'undefined' ? jiosaavnAPI : null);
                            if (trackId && apiRef && typeof apiRef.getSong === 'function') {
                                const rawId = trackId.replace('jiosaavn://', '');
                                try {
                                    const details = await apiRef.getSong(rawId);
                                    const dl = details?.url || details?.downloadUrl?.[details.downloadUrl.length - 1]?.url;
                                    if (dl) {
                                        return applyResolvedSource(dl, false);
                                    }
                                } catch (_) {}
                            }
                            return false;
                        };

                        Promise.resolve().then(async () => {
                            const hydrated = await tryHydrate();
                            if (hydrated || isStale()) return;
                            // Cold-boot race: local offline indexes (offlineStore.init / refreshOfflineList)
                            // may still be loading. Retry once they emit a change event.
                            const onIndexReady = () => {
                                if (isStale()) {
                                    persist._hydrateCleanups.forEach((fn) => { try { fn(); } catch (_) {} });
                                    persist._hydrateCleanups = [];
                                    return;
                                }
                                resolveLocalUrl().then((url) => {
                                    if (url) applyResolvedSource(url, true);
                                }).catch(() => {});
                            };
                            const mediaApi = (typeof offlineMedia !== 'undefined' && offlineMedia)
                                || (typeof window !== 'undefined' && window.offlineMedia)
                                || null;
                            if (mediaApi && typeof mediaApi.onChange === 'function') {
                                persist._hydrateCleanups.push(mediaApi.onChange(onIndexReady));
                            } else if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.onChange === 'function') {
                                persist._hydrateCleanups.push(offlineStore.onChange(onIndexReady));
                            }
                            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                                window.addEventListener('dtunes:offline-changed', onIndexReady);
                                persist._hydrateCleanups.push(() => {
                                    if (typeof window.removeEventListener === 'function') {
                                        window.removeEventListener('dtunes:offline-changed', onIndexReady);
                                    }
                                });
                            }
                        }).catch(() => {});
                    }
                }
                ui.renderQueue();
                ui.renderHistory();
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
                const timeSec = Number.isFinite(audio?.currentTime) ? Math.floor(audio.currentTime) : 0;
                const playbackSig = `${state.currentTrack?.id || ''}|${state.idx}|${state.playing ? 1 : 0}|${state.repeat}|${state.shuffle ? 1 : 0}|${state.queueContextName || ''}|${timeSec}|${queueSig}|${userQueueSig}`;

                if (playbackSig === persist._lastPlaybackSig && persist._lastSavedData) {
                    return persist._lastSavedData;
                }

                const data = persist.snapshot();
                persist._lastPlaybackSig = playbackSig;
                persist._lastSavedData = data;
                try {
                    localStorage.setItem('playbackState', JSON.stringify(data));
                    localStorage.setItem('queueContextName', state.queueContextName || '');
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
            remoteEvents: new Map(),
            playlistIdToName: new Map(),
            MAX_INCREMENTAL_EVENTS: 10,
            BOUNDED_SLICE_LIMIT: 500,
            BOUNDED_PLAYLIST_LIMIT: 200,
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
                cloudLibrary.cloudChannel = window.dverse.subscribeToCloud((table, payload) => cloudLibrary.scheduleRemoteRefresh(table, payload));
            },
            disconnectRealtime: () => {
                try { if (cloudLibrary.cloudChannel?.unsubscribe) cloudLibrary.cloudChannel.unsubscribe(); } catch (_) {}
                cloudLibrary.cloudChannel = null;
                cloudLibrary.cloudChannelUserId = null;
                cloudLibrary.remoteDirty.clear();
                cloudLibrary.remoteEvents.clear();
                if (cloudLibrary.remoteRefreshTimer) clearTimeout(cloudLibrary.remoteRefreshTimer);
                cloudLibrary.remoteRefreshTimer = null;
                cloudLibrary.applyingRemote = false;
                if (cloudLibrary._healedAttemptedIds) cloudLibrary._healedAttemptedIds.clear();
            },
            scheduleRemoteRefresh: (table, payload = null) => {
                if (!table || cloudLibrary.applyingRemote || !cloudLibrary.session) return;
                cloudLibrary.remoteDirty.add(table);
                if (!payload || typeof payload !== 'object') {
                    cloudLibrary.remoteEvents.set(table, null);
                } else if (cloudLibrary.remoteEvents.get(table) !== null) {
                    const list = cloudLibrary.remoteEvents.get(table) || [];
                    list.push(payload);
                    if (list.length > cloudLibrary.MAX_INCREMENTAL_EVENTS) {
                        cloudLibrary.remoteEvents.set(table, null);
                    } else {
                        cloudLibrary.remoteEvents.set(table, list);
                    }
                }
                if (cloudLibrary.remoteRefreshTimer) clearTimeout(cloudLibrary.remoteRefreshTimer);
                cloudLibrary.remoteRefreshTimer = setTimeout(() => {
                    cloudLibrary.remoteRefreshTimer = null;
                    if (cloudLibrary.applyingRemote || !cloudLibrary.session) return;
                    const slices = new Set(cloudLibrary.remoteDirty);
                    const eventMap = new Map(cloudLibrary.remoteEvents);
                    cloudLibrary.remoteDirty.clear();
                    cloudLibrary.remoteEvents.clear();
                    cloudLibrary.refreshRemoteSlices(slices, eventMap).catch((error) => console.warn('[DVerse] Realtime refresh failed:', error));
                }, 2000);
            },
            _applyIncrementalTrackEvents: async (events, currentList, fetchByIds) => {
                if (!Array.isArray(events) || events.length === 0) return { handled: false };
                const upsertIds = new Set();
                const deleteIds = new Set();
                for (const ev of events) {
                    const eventType = String(ev?.eventType || ev?.type || '').toUpperCase();
                    const newRow = ev?.new && typeof ev.new === 'object' && Object.keys(ev.new).length > 0 ? ev.new : null;
                    const oldRow = ev?.old && typeof ev.old === 'object' && Object.keys(ev.old).length > 0 ? ev.old : null;
                    const rawTrackId = newRow?.track_id ?? oldRow?.track_id ?? '';
                    const trackId = String(rawTrackId || '').trim();
                    if (!trackId || (eventType !== 'INSERT' && eventType !== 'UPDATE' && eventType !== 'DELETE')) {
                        return { handled: false };
                    }
                    if (eventType === 'DELETE') {
                        upsertIds.delete(trackId);
                        deleteIds.add(trackId);
                    } else {
                        deleteIds.delete(trackId);
                        upsertIds.add(trackId);
                    }
                }
                let nextList = Array.isArray(currentList) ? currentList.slice() : [];
                if (deleteIds.size > 0) {
                    nextList = nextList.filter((item) => !deleteIds.has(cloudLibrary.songId(item)));
                }
                if (upsertIds.size > 0 && typeof fetchByIds === 'function') {
                    const fetched = await fetchByIds({ trackIds: Array.from(upsertIds) });
                    if (Array.isArray(fetched) && fetched.length > 0) {
                        nextList = cloudLibrary.compactSongs([...fetched, ...nextList]);
                    }
                }
                return { handled: true, nextList };
            },
            _applyRealtimeLikes: async (eventMap) => {
                const inc = await cloudLibrary._applyIncrementalTrackEvents(
                    typeof eventMap?.get === 'function' ? eventMap.get('dtunes_likes') : null,
                    state.likedIds,
                    (opts) => window.dverse.dtunes.listLikes(opts)
                );
                if (inc.handled) {
                    state.likedIds = inc.nextList;
                    state.syncLikedIdsIndex?.();
                    try { localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); } catch (_) {}
                    return true;
                }
                const songs = await window.dverse.dtunes.listLikes({ limit: cloudLibrary.BOUNDED_SLICE_LIMIT });
                if (songs && songs.length) {
                    state.likedIds = cloudLibrary.compactSongs([...songs, ...state.likedIds]);
                    state.syncLikedIdsIndex?.();
                    try { localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); } catch (_) {}
                    return true;
                }
                return false;
            },
            refreshRemoteSlices: async (slices = new Set(), eventMap = null) => {
                if (!slices.size || !cloudLibrary.session) return;
                cloudLibrary.applyingRemote = true;
                let needsLibraryRender = false;
                let needsPlaylistsRender = false;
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
                        const libEvents = typeof eventMap?.get === 'function' ? eventMap.get('dtunes_library') : null;
                        const inc = await cloudLibrary._applyIncrementalTrackEvents(
                            libEvents,
                            state.libraryIds,
                            (opts) => window.dverse.dtunes.listLibrary(opts)
                        );
                        if (inc.handled) {
                            state.libraryIds = inc.nextList;
                            try { localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds)); } catch (_) {}
                            needsLibraryRender = true;
                        } else {
                            const songs = await window.dverse.dtunes.listLibrary({ limit: cloudLibrary.BOUNDED_SLICE_LIMIT });
                            if (songs && songs.length) {
                                state.libraryIds = cloudLibrary.compactSongs([...songs, ...state.libraryIds]);
                                try { localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds)); } catch (_) {}
                                needsLibraryRender = true;
                            }
                        }
                    }
                    if (slices.has('dtunes_likes')) {
                        if (await cloudLibrary._applyRealtimeLikes(eventMap)) {
                            needsLibraryRender = true;
                            if (typeof window !== 'undefined' && window.collectionOffline && typeof window.collectionOffline.syncPinnedPlaylist === 'function') {
                                hydrateLikedSongsForOffline()
                                    .then((likedSongs) => window.collectionOffline.syncPinnedPlaylist('Liked Songs', likedSongs))
                                    .catch(() => {});
                            }
                        }
                    }
                    if (slices.has('dtunes_saved_albums') && typeof window.dverse?.dtunes?.listSavedAlbums === 'function') {
                        try {
                            const albums = await window.dverse.dtunes.listSavedAlbums({ throwOnError: true });
                            if (Array.isArray(albums)) {
                                state.savedAlbums = cloudLibrary.mergeSavedAlbums(albums, []);
                                try { localStorage.setItem('savedAlbums', JSON.stringify(state.savedAlbums)); } catch (_) {}
                                needsLibraryRender = true;
                                window.ui?.syncActiveAlbumSaveButton?.();
                            }
                        } catch (err) {
                            console.warn('[DVerse] Realtime saved albums refresh warning:', err);
                        }
                    }
                    if (slices.has('dtunes_followed_artists') && typeof window.dverse?.dtunes?.listFollowedArtists === 'function') {
                        try {
                            const artists = await window.dverse.dtunes.listFollowedArtists({ throwOnError: true });
                            if (Array.isArray(artists)) {
                                state.likedArtists = cloudLibrary.mergeFollowedArtists(artists, []);
                                try { localStorage.setItem('likedArtists', JSON.stringify(state.likedArtists)); } catch (_) {}
                                needsLibraryRender = true;
                                window.ui?.syncActiveArtistFollowButton?.();
                            }
                        } catch (err) {
                            console.warn('[DVerse] Realtime followed artists refresh warning:', err);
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
                        const plEvents = slices.has('dtunes_playlists')
                            ? (typeof eventMap?.get === 'function' ? eventMap.get('dtunes_playlists') : null)
                            : [];
                        const itemEvents = slices.has('dtunes_playlist_items')
                            ? (typeof eventMap?.get === 'function' ? eventMap.get('dtunes_playlist_items') : null)
                            : [];
                        let canIncremental = Array.isArray(plEvents) && Array.isArray(itemEvents)
                            && (plEvents.length + itemEvents.length) > 0
                            && (plEvents.length + itemEvents.length) <= cloudLibrary.MAX_INCREMENTAL_EVENTS;
                        const affectedPlaylistIds = new Set();
                        const deletedPlaylistNames = new Set();
                        if (canIncremental) {
                            for (const ev of plEvents) {
                                const eventType = String(ev?.eventType || ev?.type || '').toUpperCase();
                                const pid = String(ev?.new?.id || ev?.old?.id || '').trim();
                                if (!pid || (eventType !== 'INSERT' && eventType !== 'UPDATE' && eventType !== 'DELETE')) {
                                    canIncremental = false;
                                    break;
                                }
                                if (eventType === 'DELETE') {
                                    const name = String(ev?.old?.name || cloudLibrary.playlistIdToName.get(pid) || '').trim();
                                    if (!name) {
                                        canIncremental = false;
                                        break;
                                    }
                                    deletedPlaylistNames.add(name);
                                    affectedPlaylistIds.delete(pid);
                                    cloudLibrary.playlistIdToName.delete(pid);
                                } else {
                                    affectedPlaylistIds.add(pid);
                                }
                            }
                        }
                        if (canIncremental) {
                            for (const ev of itemEvents) {
                                const pid = String(ev?.new?.playlist_id || ev?.old?.playlist_id || '').trim();
                                if (!pid) {
                                    canIncremental = false;
                                    break;
                                }
                                affectedPlaylistIds.add(pid);
                            }
                        }

                        const mergedPlaylists = { ...state.playlists };
                        const mergedStyles = { ...state.playlistStyles };
                        if (canIncremental) {
                            deletedPlaylistNames.forEach((name) => {
                                delete mergedPlaylists[name];
                                delete mergedStyles[name];
                            });
                            if (affectedPlaylistIds.size > 0) {
                                const playlists = await window.dverse.dtunes.listPlaylists({ playlistIds: Array.from(affectedPlaylistIds) });
                                (playlists || []).forEach((playlist) => {
                                    if (playlist?.id && playlist?.name) {
                                        cloudLibrary.playlistIdToName.set(String(playlist.id), playlist.name);
                                    }
                                    mergedPlaylists[playlist.name] = cloudLibrary.compactSongs([...(playlist.songs || [])]);
                                    if (playlist.style && typeof playlist.style === 'object') {
                                        mergedStyles[playlist.name] = { ...(mergedStyles[playlist.name] || {}), ...playlist.style };
                                    }
                                });
                            }
                        } else {
                            const playlists = await window.dverse.dtunes.listPlaylists({ limit: cloudLibrary.BOUNDED_PLAYLIST_LIMIT });
                            (playlists || []).forEach((playlist) => {
                                if (playlist?.id && playlist?.name) {
                                    cloudLibrary.playlistIdToName.set(String(playlist.id), playlist.name);
                                }
                                const localSongs = mergedPlaylists[playlist.name] || [];
                                mergedPlaylists[playlist.name] = cloudLibrary.compactSongs([...(playlist.songs || []), ...localSongs]);
                                if (playlist.style && typeof playlist.style === 'object') {
                                    mergedStyles[playlist.name] = { ...(mergedStyles[playlist.name] || {}), ...playlist.style };
                                }
                            });
                        }
                        state.playlists = mergedPlaylists;
                        state.playlistStyles = mergedStyles;
                        try {
                            localStorage.setItem('playlists', JSON.stringify(state.playlists));
                            localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                        } catch (_) {}
                        needsPlaylistsRender = true;
                    }
                    if (needsPlaylistsRender || needsLibraryRender) {
                        if (typeof window.ui?.scheduleLibraryRender === 'function') {
                            window.ui.scheduleLibraryRender({ playlists: needsPlaylistsRender, libraryLists: needsLibraryRender });
                        } else {
                            if (needsPlaylistsRender) window.ui?.renderPlaylists?.();
                            if (needsLibraryRender) window.ui?.renderLibraryLists?.();
                        }
                    }
                    cloudLibrary.healUnknownTracks().catch(() => {});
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
            _healingInFlight: false,
            _healedAttemptedIds: new Set(),
            _isPlaceholderText: (val, id = '') => {
                if (val === null || val === undefined) return true;
                const s = String(val).trim();
                if (!s) return true;
                const lower = s.toLowerCase();
                if (lower === 'unknown' || lower === 'unknown track' || lower === 'unknown song'
                    || lower === 'unknown artist' || lower === 'unknown album' || lower === 'untitled'
                    || lower === 'n/a' || lower === 'null' || lower === 'undefined') return true;
                if (id && lower === ('track ' + String(id).trim().toLowerCase())) return true;
                return false;
            },
            _isPlaceholderArt: (url) => {
                if (typeof url !== 'string') return true;
                const s = url.trim();
                if (!s) return true;
                if (/^(?:\.?\/)?dtunes\.svg(?:[?#].*)?$/i.test(s)) return true;
                if (s.startsWith('data:image/svg+xml')) return true;
                return false;
            },
            _isValidCatalogId: (rawId) => {
                const id = String(rawId || '').trim().replace(/^jiosaavn:\/\//i, '');
                if (!id || !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) return false;
                if (/^(local_|offline_|spotify:|file:|content:)/i.test(id)) return false;
                return true;
            },
            isTrackIncomplete: (song) => {
                if (!song) return true;
                if (typeof song !== 'object') return true;
                const id = cloudLibrary.songId(song);
                if (!id) return false;
                const hasTitle = !cloudLibrary._isPlaceholderText(song.title, id) || !cloudLibrary._isPlaceholderText(song.name, id);
                const hasArtist = !cloudLibrary._isPlaceholderText(song.artist, id) || !cloudLibrary._isPlaceholderText(song.artists, id);
                const hasArt = !cloudLibrary._isPlaceholderArt(song.img) || !cloudLibrary._isPlaceholderArt(song.artwork_url);
                return !hasTitle || !hasArtist || !hasArt;
            },
            mergeTrackRecords: (primary, secondary) => {
                if (!primary || typeof primary !== 'object') return secondary;
                if (!secondary || typeof secondary !== 'object') return primary;
                const id = cloudLibrary.songId(primary) || cloudLibrary.songId(secondary);
                const pickText = (...vals) => {
                    for (const v of vals) {
                        if (!cloudLibrary._isPlaceholderText(v, id)) return String(v).trim();
                    }
                    return '';
                };
                const pickArt = (...vals) => {
                    for (const v of vals) {
                        if (typeof v === 'string' && !cloudLibrary._isPlaceholderArt(v)) return v.trim();
                    }
                    return '';
                };
                const title = pickText(primary.name, primary.title, secondary.name, secondary.title) || primary.name || primary.title || secondary.name || secondary.title || 'Unknown Track';
                const artist = pickText(primary.artist, primary.artists, secondary.artist, secondary.artists);
                const album = pickText(primary.album, secondary.album);
                const art = pickArt(primary.img, primary.artwork_url, secondary.img, secondary.artwork_url) || 'DTunes.svg';
                const duration = (Number(primary.duration) > 0 ? primary.duration : (Number(secondary.duration) > 0 ? secondary.duration : undefined));
                const durationMs = (Number(primary.duration_ms) > 0 ? primary.duration_ms : (Number(secondary.duration_ms) > 0 ? secondary.duration_ms : (duration ? duration * 1000 : undefined)));
                return {
                    ...secondary,
                    ...primary,
                    id,
                    name: title,
                    title,
                    artist,
                    album,
                    img: art,
                    artwork_url: art,
                    ...(duration ? { duration } : {}),
                    ...(durationMs ? { duration_ms: durationMs } : {}),
                    ...(primary.playedAt ? { playedAt: primary.playedAt } : (secondary.playedAt ? { playedAt: secondary.playedAt } : {})),
                    ...(primary.played_at ? { played_at: primary.played_at } : (secondary.played_at ? { played_at: secondary.played_at } : {})),
                    ...(primary.playedAtMs ? { playedAtMs: primary.playedAtMs } : (secondary.playedAtMs ? { playedAtMs: secondary.playedAtMs } : {})),
                    ...(primary.listenedDurationMs !== undefined ? { listenedDurationMs: primary.listenedDurationMs } : {})
                };
            },
            compactSongs: (songs) => {
                const indexById = new Map();
                const out = [];
                for (const song of (songs || [])) {
                    const id = cloudLibrary.songId(song);
                    if (!id) continue;
                    if (!indexById.has(id)) {
                        indexById.set(id, out.length);
                        out.push(song);
                    } else {
                        const idx = indexById.get(id);
                        const existing = out[idx];
                        if (typeof existing !== 'object' && song && typeof song === 'object') {
                            out[idx] = song;
                        } else if (existing && typeof existing === 'object' && song && typeof song === 'object') {
                            out[idx] = cloudLibrary.mergeTrackRecords(existing, song);
                        }
                    }
                }
                return out;
            },
            healUnknownTracks: async (options = {}) => {
                if (cloudLibrary._healingInFlight) return 0;
                const force = Boolean(options && options.force);
                const missingIds = new Set();

                const collectFromList = (list) => {
                    for (const item of (list || [])) {
                        if (!item) continue;
                        const id = cloudLibrary.songId(item).replace(/^jiosaavn:\/\//i, '');
                        if (!cloudLibrary._isValidCatalogId(id)) continue;
                        if (!force && cloudLibrary._healedAttemptedIds.has(id)) continue;
                        if (typeof item === 'string' || cloudLibrary.isTrackIncomplete(item)) {
                            missingIds.add(id);
                        }
                    }
                };

                collectFromList(state.playHistory);
                collectFromList(state.likedIds);
                collectFromList(state.libraryIds);
                collectFromList(state.queue);
                collectFromList(state.userQueue);
                collectFromList(state.searchHistory);
                if (state.currentTrack) collectFromList([state.currentTrack]);
                Object.values(state.playlists || {}).forEach((songs) => collectFromList(songs));

                if (missingIds.size === 0) return 0;

                const idsToHeal = Array.from(missingIds);
                idsToHeal.forEach((id) => cloudLibrary._healedAttemptedIds.add(id));

                cloudLibrary._healingInFlight = true;
                try {
                    const resolvedById = new Map();

                    // 1. Heal via server-verified /api/catalog/tracks/register (fixes Supabase dtunes_tracks for ALL clients!)
                    if (typeof window.dverse?.dtunes?.registerCatalogTracks === 'function') {
                        const res = await window.dverse.dtunes.registerCatalogTracks(idsToHeal, { force: true });
                        for (const song of (res?.tracks || [])) {
                            if (song && song.id && !cloudLibrary.isTrackIncomplete(song)) {
                                resolvedById.set(String(song.id), song);
                            }
                        }
                    }

                    // 2. Fallback to direct catalog song lookup for any still-unresolved IDs (e.g. if register endpoint unavailable)
                    const remaining = idsToHeal.filter((id) => !resolvedById.has(id)).slice(0, 25);
                    if (remaining.length > 0 && typeof api !== 'undefined' && typeof api.getSongById === 'function') {
                        let cursor = 0;
                        const worker = async () => {
                            while (cursor < remaining.length) {
                                const id = remaining[cursor++];
                                try {
                                    const fetched = await api.getSongById(id);
                                    if (fetched && fetched.id && !cloudLibrary.isTrackIncomplete(fetched)) {
                                        resolvedById.set(String(fetched.id), fetched);
                                    }
                                } catch (_) {}
                            }
                        };
                        await Promise.all(Array.from({ length: Math.min(4, remaining.length) }, () => worker()));
                    }

                    if (resolvedById.size === 0) return 0;

                    let changedCount = 0;
                    const patchItem = (item) => {
                        if (!item) return item;
                        const id = cloudLibrary.songId(item).replace(/^jiosaavn:\/\//i, '');
                        const healed = resolvedById.get(id);
                        if (!healed) return item;
                        changedCount += 1;
                        if (typeof item !== 'object') {
                            return { ...healed };
                        }
                        return cloudLibrary.mergeTrackRecords(healed, item);
                    };

                    let historyChanged = false;
                    let likesChanged = false;
                    let libraryChanged = false;
                    let playlistsChanged = false;
                    let queueChanged = false;
                    let currentChanged = false;
                    let searchChanged = false;

                    const patchList = (list) => {
                        let mutated = false;
                        const next = (list || []).map((item) => {
                            const id = cloudLibrary.songId(item).replace(/^jiosaavn:\/\//i, '');
                            if (!resolvedById.has(id)) return item;
                            if (typeof item === 'string' || cloudLibrary.isTrackIncomplete(item)) {
                                mutated = true;
                                return patchItem(item);
                            }
                            return item;
                        });
                        return { next, mutated };
                    };

                    const hRes = patchList(state.playHistory);
                    if (hRes.mutated) { state.playHistory = hRes.next; historyChanged = true; }

                    const lRes = patchList(state.likedIds);
                    if (lRes.mutated) {
                        state.likedIds = lRes.next;
                        if (typeof state.syncLikedIdsIndex === 'function') state.syncLikedIdsIndex();
                        likesChanged = true;
                    }

                    const libRes = patchList(state.libraryIds);
                    if (libRes.mutated) { state.libraryIds = libRes.next; libraryChanged = true; }

                    const qRes = patchList(state.queue);
                    if (qRes.mutated) { state.queue = qRes.next; queueChanged = true; }

                    const uqRes = patchList(state.userQueue);
                    if (uqRes.mutated) { state.userQueue = uqRes.next; queueChanged = true; }

                    const sRes = patchList(state.searchHistory);
                    if (sRes.mutated) { state.searchHistory = sRes.next; searchChanged = true; }

                    if (state.currentTrack && cloudLibrary.isTrackIncomplete(state.currentTrack)) {
                        const cid = cloudLibrary.songId(state.currentTrack).replace(/^jiosaavn:\/\//i, '');
                        if (resolvedById.has(cid)) {
                            state.currentTrack = patchItem(state.currentTrack);
                            currentChanged = true;
                        }
                    }

                    for (const [plName, plSongs] of Object.entries(state.playlists || {})) {
                        const plRes = patchList(plSongs);
                        if (plRes.mutated) {
                            state.playlists[plName] = plRes.next;
                            playlistsChanged = true;
                        }
                    }

                    try {
                        if (historyChanged) localStorage.setItem('playHistory', JSON.stringify(state.playHistory));
                        if (likesChanged) localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                        if (libraryChanged) localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                        if (playlistsChanged) localStorage.setItem('playlists', JSON.stringify(state.playlists));
                        if (searchChanged) cloudLibrary.persistSearchHistory(state.searchHistory);
                        if (currentChanged || queueChanged) {
                            if (typeof persist !== 'undefined' && typeof persist.save === 'function') {
                                persist.save();
                            }
                        }
                    } catch (_) {}

                    if (playlistsChanged) window.ui?.renderPlaylists?.();
                    if (likesChanged || libraryChanged || historyChanged) window.ui?.renderLibraryLists?.();
                    if (historyChanged) {
                        window.ui?.renderHistory?.();
                        window.homeView?.renderRecentlyPlayed?.();
                    }
                    if (queueChanged) window.ui?.renderQueue?.();
                    if (currentChanged && state.currentTrack) {
                        window.ui?.updatePlayerMeta?.(state.currentTrack);
                    }
                    if (searchChanged && window.ui?.getCurrentView?.() === 'search') {
                        window.searchManager?.renderSearchHistory?.();
                    }
                    return changedCount;
                } finally {
                    cloudLibrary._healingInFlight = false;
                }
            },
            normalizeSavedAlbum: (album) => {
                if (!album) return null;
                const id = String(typeof album === 'string' ? album : (album.id || album.album_id || album.albumId || '')).trim();
                if (!id) return null;
                const title = String(typeof album === 'object' ? (album.title || album.name || 'Unknown Album') : 'Unknown Album').trim() || 'Unknown Album';
                const artist = typeof album === 'object' ? String(album.artist || '').trim() : '';
                const img = typeof album === 'object' ? String(album.img || album.artwork_url || album.image || '').trim() : '';
                const year = typeof album === 'object' && album.year != null ? String(album.year).trim() : '';
                const rawCount = typeof album === 'object' ? (album.trackCount ?? album.track_count) : null;
                const parsedCount = rawCount !== null && rawCount !== undefined && rawCount !== '' ? Number(rawCount) : NaN;
                const trackCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.round(parsedCount) : null;
                return {
                    id,
                    title,
                    name: title,
                    artist,
                    img,
                    artwork_url: img,
                    year,
                    trackCount,
                    track_count: trackCount,
                    created_at: (typeof album === 'object' && (album.created_at || album.savedAt)) || null,
                    type: 'album'
                };
            },
            mergeSavedAlbums: (primary = [], secondary = []) => {
                const byId = new Map();
                const ingest = (list) => {
                    (list || []).forEach((raw) => {
                        const norm = cloudLibrary.normalizeSavedAlbum(raw);
                        if (!norm) return;
                        const existing = byId.get(norm.id);
                        if (!existing) {
                            byId.set(norm.id, norm);
                        } else {
                            byId.set(norm.id, {
                                ...existing,
                                title: existing.title && existing.title !== 'Unknown Album' ? existing.title : norm.title,
                                name: existing.name && existing.name !== 'Unknown Album' ? existing.name : norm.name,
                                artist: existing.artist || norm.artist,
                                img: existing.img || norm.img,
                                artwork_url: existing.artwork_url || norm.artwork_url,
                                year: existing.year || norm.year,
                                trackCount: existing.trackCount ?? norm.trackCount,
                                track_count: existing.track_count ?? norm.track_count,
                                created_at: existing.created_at || norm.created_at
                            });
                        }
                    });
                };
                ingest(primary);
                ingest(secondary);
                return Array.from(byId.values());
            },
            normalizeFollowedArtist: (artist) => {
                if (!artist) return null;
                const id = String(typeof artist === 'string' ? artist : (artist.id || artist.artist_id || artist.name || '')).trim();
                if (!id) return null;
                const name = String(typeof artist === 'object' ? (artist.name || id) : artist).trim() || id;
                const img = typeof artist === 'object' ? String(artist.img || artist.artwork_url || artist.image || '').trim() : '';
                return {
                    id,
                    name,
                    artist: 'Artist',
                    img,
                    artwork_url: img,
                    created_at: (typeof artist === 'object' && artist.created_at) || null,
                    type: 'artist'
                };
            },
            mergeFollowedArtists: (primary = [], secondary = []) => {
                const combined = [...(primary || []), ...(secondary || [])]
                    .map((a) => cloudLibrary.normalizeFollowedArtist(a))
                    .filter(Boolean);
                const canonicalByName = new Map();
                combined.forEach((a) => {
                    const nameKey = a.name.toLowerCase();
                    const isLegacyNameOnly = a.id.toLowerCase() === nameKey;
                    if (!isLegacyNameOnly && !canonicalByName.has(nameKey)) {
                        canonicalByName.set(nameKey, a);
                    }
                });
                const byId = new Map();
                combined.forEach((a) => {
                    const nameKey = a.name.toLowerCase();
                    const isLegacyNameOnly = a.id.toLowerCase() === nameKey;
                    if (isLegacyNameOnly && canonicalByName.has(nameKey)) {
                        const canon = canonicalByName.get(nameKey);
                        if (!canon.img && a.img) {
                            canon.img = a.img;
                            canon.artwork_url = a.img;
                        }
                        return;
                    }
                    const existing = byId.get(a.id);
                    if (!existing) {
                        byId.set(a.id, a);
                    } else {
                        byId.set(a.id, {
                            ...existing,
                            name: existing.name || a.name,
                            img: existing.img || a.img,
                            artwork_url: existing.artwork_url || a.artwork_url,
                            created_at: existing.created_at || a.created_at
                        });
                    }
                });
                return Array.from(byId.values());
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
            localOwnerKey: 'dtunes_local_library_owner',
            getLocalLibraryOwner: () => {
                try {
                    return String(localStorage.getItem(cloudLibrary.localOwnerKey) || '').trim();
                } catch (_) {
                    return '';
                }
            },
            setLocalLibraryOwner: (ownerId) => {
                try {
                    const normalized = ownerId ? String(ownerId).trim() : 'guest';
                    localStorage.setItem(cloudLibrary.localOwnerKey, normalized || 'guest');
                } catch (_) {}
            },
            isLocalSnapshotOwnedByCurrentUser: () => {
                const currentUserId = cloudLibrary.session?.user?.id;
                if (!currentUserId) return false;
                const owner = cloudLibrary.getLocalLibraryOwner();
                if (owner) {
                    return owner === 'guest' || owner === currentUserId;
                }
                // Fallback for pre-tag storage: if another user's import marker exists, do not claim ownership.
                try {
                    if (typeof localStorage.key === 'function' && typeof localStorage.length === 'number') {
                        for (let i = 0; i < localStorage.length; i++) {
                            const k = localStorage.key(i);
                            if (k && k.startsWith('dtunesCloudImport:') && k !== `dtunesCloudImport:${currentUserId}`) {
                                return false;
                            }
                        }
                    } else {
                        for (const k of Object.keys(localStorage)) {
                            if (k && k.startsWith('dtunesCloudImport:') && k !== `dtunesCloudImport:${currentUserId}`) {
                                return false;
                            }
                        }
                    }
                } catch (_) {}
                return true;
            },
            captureLocalSnapshot: () => ({
                playHistory: [...(state.playHistory || [])],
                likedIds: [...(state.likedIds || [])],
                libraryIds: [...(state.libraryIds || [])],
                savedAlbums: [...(state.savedAlbums || [])],
                likedArtists: [...(state.likedArtists || [])],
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
                snapshot?.savedAlbums?.length ||
                snapshot?.likedArtists?.length ||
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
                return JSON.stringify({
                    history: (snapshot.playHistory || []).map(songId).filter(Boolean),
                    likes: (snapshot.likedIds || []).map(songId).filter(Boolean),
                    library: (snapshot.libraryIds || []).map(songId).filter(Boolean),
                    savedAlbums: (snapshot.savedAlbums || []).map((a) => String(a?.id || a?.album_id || a || '').trim()).filter(Boolean),
                    likedArtists: (snapshot.likedArtists || []).map((a) => String(a?.id || a?.artist_id || a?.name || a || '').trim()).filter(Boolean),
                    playlists,
                    playback: snapshot.playbackState?.track?.id
                        ? { id: snapshot.playbackState.track.id }
                        : null
                });
            },
            shouldPushLocalSnapshot: (snapshot) => {
                const key = cloudLibrary.importKey();
                if (!key || !cloudLibrary.snapshotHasContent(snapshot)) return false;
                if (!cloudLibrary.isLocalSnapshotOwnedByCurrentUser()) return false;
                return localStorage.getItem(key) !== cloudLibrary.snapshotFingerprint(snapshot);
            },
            markLocalSnapshotSynced: (snapshot) => {
                const key = cloudLibrary.importKey();
                if (!key) return;
                localStorage.setItem(key, cloudLibrary.snapshotFingerprint(snapshot));
                if (cloudLibrary.session?.user?.id) {
                    cloudLibrary.setLocalLibraryOwner(cloudLibrary.session.user.id);
                }
            },
            resolveSnapshotSong: (item, snapshot) => {
                if (!item) return null;
                if (typeof item === 'object') return item;
                const id = String(item);
                return (snapshot.playHistory || []).find(song => song?.id === id)
                    || Object.values(snapshot.playlists || {}).flat().find(song => song?.id === id)
                    || (snapshot.playbackState?.track?.id === id ? snapshot.playbackState.track : null);
            },
            choosePlaybackState: (localPlayback, cloudPlayback) => {
                // `updated_at`/`savedAt` may be ISO-8601 (both clients) or epoch
                // seconds/milliseconds (older Android payloads).
                const timestamp = (value) => {
                    if (!value) return 0;
                    const numeric = Number(value);
                    if (Number.isFinite(numeric)) return numeric > 1e11 ? numeric : numeric * 1000;
                    const parsed = Date.parse(value);
                    return Number.isFinite(parsed) ? parsed : 0;
                };
                const localTrack = localPlayback?.track?.id || localPlayback?.track?.track_id;
                const cloudTrack = cloudPlayback?.track?.id || cloudPlayback?.track?.track_id;
                if (!localTrack) return cloudTrack ? cloudPlayback : null;
                if (!cloudTrack) return localPlayback;
                const localTime = timestamp(localPlayback.updated_at || localPlayback.updatedAt || localPlayback.savedAt || localPlayback.saved_at);
                const cloudTime = timestamp(cloudPlayback.updated_at || cloudPlayback.updatedAt || cloudPlayback.savedAt || cloudPlayback.saved_at);
                return cloudTime > localTime ? cloudPlayback : localPlayback;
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
                const displayName = profile.display_name || meta.full_name || meta.name || identityMeta.full_name || identityMeta.name || (email ? email.split('@')[0] : '') || state.username || "D'Verse User";
                const avatarUrl = profile.avatar_url || meta.avatar_url || meta.picture || identityMeta.avatar_url || identityMeta.picture || meta.avatar || identityMeta.avatar || state.avatarUrl || '';

                const label = document.getElementById('dverse-account-label');
                const authButton = document.getElementById('dverse-auth-button');
                const headerAuthButton = document.getElementById('dverse-header-auth-button');
                const settingsButton = document.getElementById('dverse-settings-auth-button');

                if (label) label.textContent = signedIn ? (email || displayName) : "D'Verse Cloud";
                
                // When signed in, completely hide / remove the header Sign In button
                if (headerAuthButton) {
                    headerAuthButton.classList.toggle('hidden', signedIn);
                    headerAuthButton.style.display = signedIn ? 'none' : '';
                }
                // In the profile dropdown, provide a clear Sign In (white) / Sign Out (red) action
                if (authButton) {
                    authButton.textContent = signedIn ? 'Sign out' : 'Sign in';
                    if (signedIn) {
                        authButton.classList.remove('bg-[var(--accent-color)]', 'bg-white', 'text-black', 'hover:bg-white/90');
                        authButton.classList.add('bg-red-500/20', 'text-red-400', 'hover:bg-red-500/30', 'border', 'border-red-500/30');
                    } else {
                        authButton.classList.add('bg-white', 'text-black', 'hover:bg-white/90');
                        authButton.classList.remove('bg-[var(--accent-color)]', 'bg-red-500/20', 'text-red-400', 'hover:bg-red-500/30', 'border', 'border-red-500/30');
                    }
                }
                const ddCloudDot = document.getElementById('dd-cloud-dot');
                if (ddCloudDot) {
                    ddCloudDot.classList.toggle('bg-emerald-400', signedIn);
                    ddCloudDot.classList.toggle('bg-white/30', !signedIn);
                }
                const setCloudDot = document.getElementById('set-cloud-dot');
                if (setCloudDot) {
                    setCloudDot.classList.toggle('bg-emerald-400', signedIn);
                    setCloudDot.classList.toggle('bg-white/30', !signedIn);
                }
                if (settingsButton) {
                    settingsButton.textContent = signedIn ? 'Sign out' : 'Sign in';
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
                    const ddAvatarLetter = document.getElementById('dd-avatar-letter');
                    if (ddAvatarLetter) ddAvatarLetter.textContent = (displayName || 'U').charAt(0).toUpperCase();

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
                                    if (fetchedName && (state.username === 'Guest User' || !state.username)) {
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
                    state.username = 'Guest User';
                    try { localStorage.removeItem('avatarUrl'); } catch (_) {}
                    try { localStorage.removeItem('username'); } catch (_) {}
                    ui.updateProfileUI();
                    cloudLibrary.setStatus('Sign in to sync history, library, likes, and playlists.');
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
                if (!options?.skipConfirm && typeof ui !== 'undefined' && typeof ui.confirmAction === 'function') {
                    const confirmed = await ui.confirmAction({
                        title: 'Sign Out & Clear Local Data?',
                        message: 'Signing out will clear your local queue, listening history, cached playlists, and any unsynced offline changes from this browser.',
                        confirmLabel: 'Sign Out',
                        cancelLabel: 'Cancel',
                        destructive: true
                    });
                    if (!confirmed) return false;
                }
                const signingOutUid = cloudLibrary.session?.user?.id
                    || cloudLibrary._loadedUserId
                    || (typeof cloudLibrary._getOutboxUserId === 'function' ? cloudLibrary._getOutboxUserId() : null);
                cloudLibrary._isSigningOut = true;
                cloudLibrary.disconnectRealtime();
                try {
                    const outbox = cloudLibrary._getOutbox ? cloudLibrary._getOutbox() : null;
                    if (outbox && typeof outbox.clearUser === 'function' && signingOutUid) {
                        await outbox.clearUser(signingOutUid);
                    }
                    try { localStorage.removeItem('dtunes_last_outbox_uid'); } catch (_) {}
                } catch (_) {}

                // Cancel all pending timers
                if (cloudLibrary.playbackSaveTimer) {
                    clearTimeout(cloudLibrary.playbackSaveTimer);
                    cloudLibrary.playbackSaveTimer = null;
                }
                if (typeof sleepTimer !== 'undefined' && sleepTimer?.cancel) {
                    sleepTimer.cancel();
                }
                if (typeof ui !== 'undefined' && typeof ui.cancelPendingPlaylistDeletions === 'function') {
                    ui.cancelPendingPlaylistDeletions();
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
                if (typeof state.syncLikedIdsIndex === 'function') state.syncLikedIdsIndex();
                state.libraryIds = [];
                state.savedAlbums = [];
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
                    'likedIds', 'libraryIds', 'savedAlbums', 'likedArtists', 'playlists', 'playlistStyles',
                    'playHistory', 'artistPlayCounts', 'recentSearches', 'searchHistory', 'username', 'avatarUrl',
                    'songStore', 'dtunes_tester_streak', 'savedQueue', 'savedUserQueue', 'lastActiveTrack', 'lastTrackIndex',
                    'playbackState', 'equalizerSettings', 'audioQuality',
                    'dverse_session_cache', 'dverse_tokens_cookie', 'dverse_auth_tokens',
                    'dverse_supabase_auth_token', 'sb-supabase-auth-token', 'dislikedSongs',
                    'dtunes_ai_playlists_cache_v2', 'dverse_auth_return_to', 'dverse.auth.returnTo',
                    'sb-qvvnhvowffvbbhfgwypw-auth-token', 'dverse_desktop_auth',
                    'dtunes_local_library_owner',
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
                // The auth listener bails out during sign-out, so drop the
                // namespace here: the next account must not inherit this one.
                if (window.userScope) window.userScope.setActiveUser(null, { signedIn: false });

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
                document.getElementById('section-recent')?.classList.add('hidden');
                const recentGrid = document.getElementById('recent-grid');
                if (recentGrid) recentGrid.innerHTML = '';

                if (window.aiHome && typeof window.aiHome.renderAIHome === 'function') {
                    window.aiHome.renderAIHome();
                }
                if (window.aiHome && typeof window.aiHome.renderQuickAccessGrid === 'function') {
                    window.aiHome.renderQuickAccessGrid();
                }

                state.discoverMixes = {};
                if (window.homeView?.renderDiscoverSection) {
                    homeView.renderDiscoverSection(true);
                }

                cloudLibrary._isSigningOut = false;
                if (ui.showToast) ui.showToast('Account data cleared and signed out', 'info');
            },
            init: async () => {
                const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                const supportsOffline = isDesktop || Boolean(
                    window.offlineMedia &&
                    typeof window.offlineMedia.isPlatformSupported === 'function' &&
                    window.offlineMedia.isPlatformSupported()
                );
                if (supportsOffline && typeof navigator !== 'undefined' && !navigator.onLine) {
                    cloudLibrary.updateUI();
                    cloudLibrary.setStatus(isDesktop ? 'Offline mode (Windows)' : 'Offline mode (iOS)');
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
                    try { localStorage.setItem('dtunes_last_outbox_uid', uid); } catch (_) {}
                    cloudLibrary.connectRealtime(uid);
                    const flushResult = await cloudLibrary.flushOutbox(uid).catch(() => ({ flushed: 0, remaining: 0 }));
                    const shouldBypassLoadedGuard = source === 'MANUAL_FORCE'
                        || source === 'RECONNECT'
                        || (flushResult && flushResult.flushed > 0);
                    if (cloudLibrary._loadedUserId === uid && !shouldBypassLoadedGuard) return;
                    cloudLibrary._loadedUserId = uid;
                    await cloudLibrary.load();
                };
                cloudLibrary._triggerLoadOnce = triggerLoadOnce;

                if (!cloudLibrary._outboxListenersBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                    cloudLibrary._outboxListenersBound = true;
                    const onReconnectEvent = () => {
                        if (cloudLibrary._isOfflineNow()) return;
                        cloudLibrary.handleReconnect().catch(() => {});
                    };
                    window.addEventListener('online', onReconnectEvent);
                    window.addEventListener('dtunes:network-restored', onReconnectEvent);
                    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                        document.addEventListener('visibilitychange', () => {
                            if (document.visibilityState === 'visible' && !cloudLibrary._isOfflineNow()) {
                                cloudLibrary.flushOutbox().catch(() => {});
                            }
                        });
                    }
                }

                window.dverse.onAuthStateChange(async (_event, session) => {
                    if (cloudLibrary._isSigningOut) return;
                    // Per-identity client state: the namespace follows the session.
                    if (window.userScope) window.userScope.setActiveUser(session?.user?.id ?? null, { signedIn: Boolean(session) });
                    cloudLibrary.session = session;
                    cloudLibrary.updateUI();
                    if (session) await triggerLoadOnce(_event, session);
                    else {
                        cloudLibrary._loadedUserId = null;
                        cloudLibrary.disconnectRealtime();
                    }
                });
                try {
                    const session = await window.dverse.getSession();
                    if (window.userScope) window.userScope.setActiveUser(session?.user?.id ?? null, { signedIn: Boolean(session) });
                    cloudLibrary.session = session;
                    cloudLibrary.updateUI();
                    if (session) await triggerLoadOnce('SESSION', session);
                } catch (error) {
                    console.warn('[DVerse] Initial session check warning:', error);
                    cloudLibrary.setStatus(error?.message || 'Could not check D\'Verse session.');
                }
            },
            load: async () => {
                const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                const supportsOffline = isDesktop || Boolean(
                    window.offlineMedia &&
                    typeof window.offlineMedia.isPlatformSupported === 'function' &&
                    window.offlineMedia.isPlatformSupported()
                );
                if (supportsOffline && typeof navigator !== 'undefined' && !navigator.onLine) {
                    cloudLibrary.setStatus(isDesktop ? 'Offline mode (Windows)' : 'Offline mode (iOS)');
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
                if (cloudLibrary.syncing) {
                    cloudLibrary.pendingSync = true;
                    return;
                }
                cloudLibrary.syncing = true;
                cloudLibrary.setStatus('Syncing your D\'Tunes library...');
                try {
                    const localSnapshot = cloudLibrary.captureLocalSnapshot();
                    const localOwnedByCurrentUser = cloudLibrary.isLocalSnapshotOwnedByCurrentUser();
                    const shouldImportLocal = localOwnedByCurrentUser && cloudLibrary.shouldPushLocalSnapshot(localSnapshot);
                    const historySince = cloudLibrary.getHistoryCursor();
                    const [historyRes, likesRes, libraryRes, playlistsRes, playbackRes, profileRes, searchesRes, savedAlbumsRes, followedArtistsRes] = await Promise.allSettled([
                        window.dverse.dtunes.listHistory(100, historySince),
                        window.dverse.dtunes.listLikes(),
                        window.dverse.dtunes.listLibrary(),
                        window.dverse.dtunes.listPlaylists(),
                        window.dverse.dtunes.getPlaybackState(),
                        window.dverse.dtunes.fetchProfile ? window.dverse.dtunes.fetchProfile(cloudLibrary.session?.user?.id) : Promise.resolve(null),
                        typeof window.dverse.listRecentSearches === 'function' ? window.dverse.listRecentSearches(25) : Promise.resolve([]),
                        typeof window.dverse.dtunes.listSavedAlbums === 'function' ? window.dverse.dtunes.listSavedAlbums() : Promise.resolve([]),
                        typeof window.dverse.dtunes.listFollowedArtists === 'function' ? window.dverse.dtunes.listFollowedArtists() : Promise.resolve([])
                    ]);

                    const history = historyRes.status === 'fulfilled' ? historyRes.value : [];
                    const likes = likesRes.status === 'fulfilled' ? likesRes.value : [];
                    const library = libraryRes.status === 'fulfilled' ? libraryRes.value : [];
                    const playlists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];
                    const playbackState = playbackRes.status === 'fulfilled' ? playbackRes.value : null;
                    const profile = profileRes.status === 'fulfilled' ? profileRes.value : null;
                    const recentSearches = searchesRes.status === 'fulfilled' ? (searchesRes.value || []) : [];
                    const savedAlbums = savedAlbumsRes.status === 'fulfilled' ? (savedAlbumsRes.value || []) : [];
                    const followedArtists = followedArtistsRes.status === 'fulfilled' ? (followedArtistsRes.value || []) : [];

                    const user = cloudLibrary.session?.user;
                    const meta = user?.user_metadata || user?.raw_user_meta_data || {};
                    const identityMeta = user?.identities?.[0]?.identity_data || {};
                    const email = user?.email || '';

                    const effectiveName = profile?.display_name 
                        || meta.full_name 
                        || meta.name 
                        || identityMeta.full_name 
                        || identityMeta.name 
                        || (email ? email.split('@')[0] : '') 
                        || state.username 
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

                    const basePlayHistory = localOwnedByCurrentUser ? state.playHistory : [];
                    const baseLikedIds = localOwnedByCurrentUser ? state.likedIds : [];
                    const baseLibraryIds = localOwnedByCurrentUser ? state.libraryIds : [];
                    const baseSavedAlbums = localOwnedByCurrentUser ? state.savedAlbums : [];
                    const baseLikedArtists = localOwnedByCurrentUser ? state.likedArtists : [];
                    const basePlaylists = localOwnedByCurrentUser ? state.playlists : {};
                    const basePlaylistStyles = localOwnedByCurrentUser ? state.playlistStyles : {};

                    if (history && history.length > 0) {
                        state.playHistory = cloudLibrary.mergeHistorySongs(history, basePlayHistory).slice(0, 100);
                        document.getElementById('section-recent')?.classList.remove('hidden');
                    } else if (basePlayHistory.length > 0) {
                        state.playHistory = basePlayHistory.map((s) => cloudLibrary.normalizeHistorySong(s));
                    } else {
                        state.playHistory = [];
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
                        state.likedIds = cloudLibrary.compactSongs([...(likes || []), ...baseLikedIds]);
                    } else if (!localOwnedByCurrentUser) {
                        state.likedIds = [];
                    }
                    if (typeof state.syncLikedIdsIndex === 'function') state.syncLikedIdsIndex();
                    if (library && library.length > 0) {
                        state.libraryIds = cloudLibrary.compactSongs([...(library || []), ...baseLibraryIds]);
                    } else if (!localOwnedByCurrentUser) {
                        state.libraryIds = [];
                    }
                    if (savedAlbums.length > 0 || (baseSavedAlbums && baseSavedAlbums.length > 0)) {
                        state.savedAlbums = cloudLibrary.mergeSavedAlbums(savedAlbums, baseSavedAlbums);
                    } else if (!localOwnedByCurrentUser) {
                        state.savedAlbums = [];
                    }
                    if (followedArtists.length > 0 || (baseLikedArtists && baseLikedArtists.length > 0)) {
                        state.likedArtists = cloudLibrary.mergeFollowedArtists(followedArtists, baseLikedArtists);
                    } else if (!localOwnedByCurrentUser) {
                        state.likedArtists = [];
                    }

                    const mergedPlaylists = { ...basePlaylists };
                    const mergedStyles = { ...basePlaylistStyles };
                    (playlists || []).forEach((playlist) => {
                        if (playlist?.id && playlist?.name) {
                            cloudLibrary.playlistIdToName.set(String(playlist.id), playlist.name);
                        }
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
                    localStorage.setItem('savedAlbums', JSON.stringify(state.savedAlbums));
                    localStorage.setItem('likedArtists', JSON.stringify(state.likedArtists));
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                    if (user?.id) {
                        cloudLibrary.setLocalLibraryOwner(user.id);
                    }
                    if (typeof window !== 'undefined' && window.collectionOffline && typeof window.collectionOffline.syncAllPinned === 'function') {
                        window.collectionOffline.syncAllPinned(async (identifier, key) => {
                            if (key && key.startsWith('album:')) {
                                if (typeof ui !== 'undefined' && ui && String(ui._activeAlbumId || '') === String(identifier) && Array.isArray(ui._activeAlbumSongs) && ui._activeAlbumSongs.length > 0) {
                                    return ui._activeAlbumSongs;
                                }
                                if (typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI && typeof jiosaavnAPI.getAlbum === 'function') {
                                    const album = await jiosaavnAPI.getAlbum(identifier).catch(() => null);
                                    return Array.isArray(album?.songs) && album.songs.length > 0 ? album.songs : null;
                                }
                                return null;
                            }
                            if (identifier === 'Liked Songs') {
                                return hydrateLikedSongsForOffline();
                            }
                            return Array.isArray(state.playlists?.[identifier]) ? state.playlists[identifier] : null;
                        }).catch(() => {});
                    }

                    const preferredPlayback = cloudLibrary.choosePlaybackState(
                        localOwnedByCurrentUser ? localSnapshot.playbackState : null,
                        playbackState
                    );
                    if (preferredPlayback?.track?.id) {
                        persist.apply(preferredPlayback);
                        localStorage.setItem('playbackState', JSON.stringify(preferredPlayback));
                    }

                    ui.renderPlaylists();
                    ui.renderLibraryLists();
                    ui.renderHistory();
                    if (state.playHistory.length > 0) {
                        document.getElementById('section-recent')?.classList.remove('hidden');
                        homeView.renderRecentlyPlayed();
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
                        await cloudLibrary.pushLocalSnapshot(localSnapshot, {
                            history,
                            likes,
                            library,
                            savedAlbums,
                            followedArtists,
                            playlists,
                            recentSearches,
                            playbackState,
                            historySince
                        });
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus('Local library imported to D\'Verse Cloud.');
                    } else {
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus('Synced with D\'Verse Cloud.');
                    }
                    ui.updateProfileUI();
                    cloudLibrary.updateUI();
                    cloudLibrary.healUnknownTracks().catch(() => {});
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
                if (!cloudLibrary.session) return;
                const songId = (song) => cloudLibrary.songId(song);
                const parseTsMs = (val) => {
                    if (!val) return 0;
                    const numeric = Number(val);
                    if (Number.isFinite(numeric) && numeric > 0) return numeric > 1e11 ? numeric : numeric * 1000;
                    const parsed = Date.parse(val);
                    return Number.isFinite(parsed) ? parsed : 0;
                };
                const stableStyleKey = (style) => {
                    if (!style || typeof style !== 'object') return '{}';
                    const entries = Object.entries(style)
                        .filter(([, v]) => v !== undefined && v !== null && v !== '')
                        .sort(([a], [b]) => a.localeCompare(b));
                    return JSON.stringify(Object.fromEntries(entries));
                };
                const runBounded = async (items, limit, worker) => {
                    if (!items.length) return;
                    let idx = 0;
                    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
                        while (idx < items.length) {
                            const current = idx++;
                            await worker(items[current]);
                        }
                    });
                    await Promise.all(workers);
                };

                const remoteLikedIds = new Set((remote.likes || []).map(songId).filter(Boolean));
                const likedSongs = (snapshot.likedIds || [])
                    .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                    .filter((song) => {
                        const id = songId(song);
                        return Boolean(id && !remoteLikedIds.has(id));
                    });

                const remoteLibraryIds = new Set((remote.library || []).map(songId).filter(Boolean));
                const librarySongs = (snapshot.libraryIds || [])
                    .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                    .filter((song) => {
                        const id = songId(song);
                        return Boolean(id && !remoteLibraryIds.has(id));
                    });

                const remoteAlbumIds = new Set(
                    (remote.savedAlbums || [])
                        .map((a) => String(a?.id || a?.album_id || '').trim())
                        .filter(Boolean)
                );
                const newLocalAlbums = cloudLibrary.mergeSavedAlbums(snapshot.savedAlbums || [], [])
                    .filter((a) => a?.id && !remoteAlbumIds.has(a.id));

                const remoteArtistIds = new Set(
                    (remote.followedArtists || [])
                        .map((a) => String(a?.id || a?.artist_id || '').trim())
                        .filter(Boolean)
                );
                const remoteArtistNames = new Set(
                    (remote.followedArtists || [])
                        .map((a) => String(a?.name || '').trim().toLowerCase())
                        .filter(Boolean)
                );
                const newLocalArtists = cloudLibrary.mergeFollowedArtists(snapshot.likedArtists || [], [])
                    .filter((a) => {
                        if (!a?.id) return false;
                        if (remoteArtistIds.has(a.id)) return false;
                        const isLegacy = a.id.toLowerCase() === String(a.name || '').toLowerCase();
                        if (isLegacy && remoteArtistNames.has(a.name.toLowerCase())) return false;
                        return true;
                    });

                const remoteHistoryIds = new Set((remote.history || []).map(songId).filter(Boolean));
                const historySinceRaw = remote.historySince !== undefined
                    ? remote.historySince
                    : cloudLibrary.getHistoryCursor();
                const historySinceMs = parseTsMs(historySinceRaw);
                const historyToUpload = (snapshot.playHistory || [])
                    .slice()
                    .reverse()
                    .slice(-50)
                    .filter((song) => {
                        const id = songId(song);
                        if (!id || remoteHistoryIds.has(id)) return false;
                        if (historySinceMs > 0) {
                            const playedMs = parseTsMs(song.played_at || song.playedAt || song.playedAtMs);
                            if (!playedMs || playedMs <= historySinceMs) return false;
                        }
                        return true;
                    });

                const remotePlaylistsByName = new Map();
                for (const pl of (remote.playlists || [])) {
                    if (pl && pl.name) remotePlaylistsByName.set(pl.name, pl);
                }
                const localPlaylistStyles = snapshot.playlistStyles || state.playlistStyles || {};
                const playlistsToSave = [];
                for (const [name, songs] of Object.entries(snapshot.playlists || {})) {
                    const localIds = (songs || []).map(songId).filter(Boolean);
                    const localStyle = localPlaylistStyles[name] || null;
                    const remotePl = remotePlaylistsByName.get(name);
                    if (remotePl) {
                        const remoteIds = (remotePl.songs || []).map(songId).filter(Boolean);
                        const sameOrder = localIds.length === remoteIds.length
                            && localIds.every((id, idx) => id === remoteIds[idx]);
                        const sameStyle = stableStyleKey(localStyle) === stableStyleKey(remotePl.style);
                        if (sameOrder && sameStyle) continue;
                    }
                    playlistsToSave.push({ name, songs, style: localStyle });
                }

                const localPlayback = snapshot.playbackState;
                const remotePlayback = remote.playbackState || null;
                const localPlaybackTrackId = localPlayback?.track?.id || localPlayback?.track?.track_id || '';
                const remotePlaybackTrackId = remotePlayback?.track?.id || remotePlayback?.track?.track_id || remotePlayback?.track_id || '';
                let shouldPushPlayback = false;
                if (localPlaybackTrackId) {
                    if (!remotePlaybackTrackId) {
                        shouldPushPlayback = true;
                    } else if (cloudLibrary.choosePlaybackState(localPlayback, remotePlayback) === localPlayback) {
                        const localPbMs = parseTsMs(localPlayback.updated_at || localPlayback.updatedAt || localPlayback.savedAt || localPlayback.saved_at);
                        const remotePbMs = parseTsMs(remotePlayback.updated_at || remotePlayback.updatedAt || remotePlayback.savedAt || remotePlayback.saved_at);
                        shouldPushPlayback = String(localPlaybackTrackId) !== String(remotePlaybackTrackId) || localPbMs > remotePbMs;
                    }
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

                // Pre-register all missing delta track IDs in a single batched call (chunked at 100/request)
                const deltaTrackIds = new Set();
                const collectTrackId = (item) => {
                    const id = songId(item);
                    if (id) deltaTrackIds.add(id);
                };
                likedSongs.forEach(collectTrackId);
                librarySongs.forEach(collectTrackId);
                historyToUpload.forEach(collectTrackId);
                playlistsToSave.forEach((pl) => (pl.songs || []).forEach(collectTrackId));
                if (shouldPushPlayback) deltaTrackIds.add(String(localPlaybackTrackId));
                localSearchSongs.forEach(collectTrackId);

                if (deltaTrackIds.size > 0 && typeof window.dverse?.dtunes?.registerCatalogTracks === 'function') {
                    await window.dverse.dtunes.registerCatalogTracks(Array.from(deltaTrackIds), { throwOnError: true });
                }

                if (likedSongs.length) {
                    if (typeof window.dverse?.dtunes?.setLikedBatch === 'function') {
                        await window.dverse.dtunes.setLikedBatch(likedSongs);
                    } else {
                        for (const song of likedSongs) {
                            await window.dverse.dtunes.setLiked(song, true);
                        }
                    }
                }

                if (librarySongs.length) {
                    if (typeof window.dverse?.dtunes?.setLibraryBatch === 'function') {
                        await window.dverse.dtunes.setLibraryBatch(librarySongs);
                    } else {
                        for (const song of librarySongs) {
                            await window.dverse.dtunes.setLibrary(song, true);
                        }
                    }
                }

                if (newLocalAlbums.length) {
                    if (typeof window.dverse?.dtunes?.setSavedAlbumsBatch === 'function') {
                        await window.dverse.dtunes.setSavedAlbumsBatch(newLocalAlbums);
                    } else if (typeof window.dverse?.dtunes?.setSavedAlbum === 'function') {
                        for (const album of newLocalAlbums) {
                            await window.dverse.dtunes.setSavedAlbum(album, true);
                        }
                    }
                }

                if (newLocalArtists.length) {
                    if (typeof window.dverse?.dtunes?.setFollowedArtistsBatch === 'function') {
                        await window.dverse.dtunes.setFollowedArtistsBatch(newLocalArtists);
                    } else if (typeof window.dverse?.dtunes?.setFollowedArtist === 'function') {
                        for (const artist of newLocalArtists) {
                            await window.dverse.dtunes.setFollowedArtist(artist, true);
                        }
                    }
                }

                if (historyToUpload.length) {
                    const historyEntries = historyToUpload.map((song) => {
                        const playedTs = song.played_at || song.playedAt || null;
                        return {
                            song,
                            context: {
                                source: 'local-import',
                                ...(playedTs ? { played_at: playedTs } : {}),
                                ...(song.client_event_id ? { client_event_id: song.client_event_id } : {})
                            }
                        };
                    });
                    if (typeof window.dverse?.dtunes?.recordPlaysBatch === 'function') {
                        await window.dverse.dtunes.recordPlaysBatch(historyEntries);
                    } else {
                        for (const entry of historyEntries) {
                            await window.dverse.dtunes.recordPlay(entry.song, entry.context);
                        }
                    }
                }

                if (playlistsToSave.length) {
                    await runBounded(playlistsToSave, 4, async ({ name, songs, style }) => {
                        await window.dverse.dtunes.savePlaylist(name, songs, style);
                    });
                }

                if (shouldPushPlayback) {
                    await window.dverse.dtunes.savePlaybackState(localPlayback);
                }

                if (localSearchSongs.length && typeof window.dverse?.recordSearch === 'function') {
                    await runBounded(localSearchSongs, 4, async (song) => {
                        await window.dverse.recordSearch({
                            ...song,
                            query: song.query || `${song.name || song.title || ''} ${song.artist || ''}`.trim(),
                            searchedAt: song.searchedAt || undefined
                        });
                    });
                }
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
            _markSyncedIfSucceeded: (result) => {
                if (result === false || result?.ok === false || result?.error) return;
                cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
            },
            _outboxFlushPromise: null,
            _outboxListenersBound: false,
            _getOutbox: () => (typeof window !== 'undefined' ? (window.cloudOutbox || window.offlineStore?.outbox || null) : null),
            _isOfflineNow: () => {
                try {
                    if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                        if (window.__dtunesIsOffline()) return true;
                    }
                } catch (_) {}
                return typeof navigator !== 'undefined' && navigator.onLine === false;
            },
            _getOutboxUserId: () => {
                const sessionUid = cloudLibrary.session?.user?.id || cloudLibrary._loadedUserId;
                if (sessionUid) return sessionUid;
                try {
                    if (typeof localStorage !== 'undefined') {
                        return localStorage.getItem('dtunes_last_outbox_uid') || null;
                    }
                } catch (_) {}
                return null;
            },
            _isMutationSuccess: (result) => !(result === false || result?.ok === false || result?.error),
            _enqueueMutation: async (type, entityKey, payload) => {
                const uid = cloudLibrary._getOutboxUserId();
                const outbox = cloudLibrary._getOutbox();
                if (!uid || !outbox || typeof outbox.enqueue !== 'function') return null;
                try {
                    return await outbox.enqueue({ userId: uid, type, entityKey, payload });
                } catch (err) {
                    console.warn('[DVerse] Outbox enqueue failed:', err);
                    return null;
                }
            },
            _dispatchOutboxRecord: async (record) => {
                const dtunes = window.dverse?.dtunes;
                if (!dtunes || !record || !record.type) return false;
                const p = record.payload || {};
                switch (record.type) {
                    case 'setLibrary':
                        return dtunes.setLibrary(p.song, Boolean(p.inLibrary));
                    case 'recordPlay':
                        return dtunes.recordPlay(p.song, p.options || { source: 'dtunes-web' });
                    case 'setLiked':
                        return dtunes.setLiked(p.song, Boolean(p.liked));
                    case 'setSavedAlbum':
                        if (typeof dtunes.setSavedAlbum !== 'function') return false;
                        return dtunes.setSavedAlbum(p.album, Boolean(p.saved));
                    case 'setFollowedArtist':
                        if (typeof dtunes.setFollowedArtist !== 'function') return false;
                        return dtunes.setFollowedArtist(p.artist, Boolean(p.followed));
                    case 'savePlaylist':
                        return dtunes.savePlaylist(p.name, Array.isArray(p.tracks) ? p.tracks : [], p.style || null);
                    case 'deletePlaylist':
                        return dtunes.deletePlaylist(p.name);
                    default:
                        return true;
                }
            },
            flushOutbox: async (explicitUid = null) => {
                if (cloudLibrary._outboxFlushPromise) return cloudLibrary._outboxFlushPromise;
                const run = async () => {
                    if (cloudLibrary._isSigningOut || cloudLibrary._isOfflineNow()) {
                        return { flushed: 0, remaining: 0 };
                    }
                    const uid = explicitUid || cloudLibrary.session?.user?.id || cloudLibrary._loadedUserId;
                    const outbox = cloudLibrary._getOutbox();
                    if (!uid || !outbox || typeof outbox.list !== 'function' || !window.dverse?.dtunes) {
                        return { flushed: 0, remaining: 0 };
                    }
                    const items = await outbox.list(uid);
                    if (!Array.isArray(items) || items.length === 0) {
                        return { flushed: 0, remaining: 0 };
                    }
                    let flushed = 0;
                    for (const item of items) {
                        if (cloudLibrary._isSigningOut || cloudLibrary._isOfflineNow()) break;
                        try {
                            const res = await cloudLibrary._dispatchOutboxRecord(item);
                            if (!cloudLibrary._isMutationSuccess(res)) break;
                            await outbox.remove(item.id);
                            flushed += 1;
                        } catch (err) {
                            console.warn('[DVerse] Outbox replay deferred:', item.type, err);
                            break;
                        }
                    }
                    if (flushed > 0) {
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                    }
                    const remaining = Math.max(0, items.length - flushed);
                    return { flushed, remaining };
                };
                cloudLibrary._outboxFlushPromise = run().finally(() => {
                    cloudLibrary._outboxFlushPromise = null;
                });
                return cloudLibrary._outboxFlushPromise;
            },
            handleReconnect: async () => {
                if (cloudLibrary._isSigningOut || cloudLibrary._isOfflineNow()) return;
                if (!cloudLibrary.ready()) return;
                try {
                    if (!cloudLibrary.session && window.dverse?.getSession) {
                        cloudLibrary.session = await window.dverse.getSession();
                        cloudLibrary.updateUI();
                    }
                } catch (_) {}
                const session = cloudLibrary.session;
                const uid = session?.user?.id;
                if (!uid) return;
                if (typeof cloudLibrary._triggerLoadOnce === 'function') {
                    await cloudLibrary._triggerLoadOnce('RECONNECT', session);
                } else {
                    await cloudLibrary.flushOutbox(uid);
                    cloudLibrary._loadedUserId = uid;
                    await cloudLibrary.load();
                }
            },
            _runOrEnqueue: (type, entityKey, payload, executor, errorMessage) => {
                const uid = cloudLibrary._getOutboxUserId();
                if (!uid) return;
                if (cloudLibrary._isOfflineNow() || !cloudLibrary.session || !window.dverse?.dtunes) {
                    cloudLibrary._enqueueMutation(type, entityKey, payload);
                    return;
                }
                Promise.resolve()
                    .then(() => executor())
                    .then((res) => {
                        if (!cloudLibrary._isMutationSuccess(res)) {
                            cloudLibrary._enqueueMutation(type, entityKey, payload);
                            return;
                        }
                        cloudLibrary._markSyncedIfSucceeded(res);
                    })
                    .catch((error) => {
                        console.error(`[DVerse] Failed to sync ${type}:`, error);
                        cloudLibrary._enqueueMutation(type, entityKey, payload);
                        if (errorMessage) cloudLibrary.setStatus(errorMessage);
                    });
            },
            _invalidateDailyMixesDebounced: () => {
                try {
                    if (typeof window !== 'undefined' && window.aiHome && typeof window.aiHome.invalidateDailyMixesForTasteChange === 'function') {
                        window.aiHome.invalidateDailyMixesForTasteChange();
                    }
                } catch (_) {}
            },
            setLibrary: (song, inLibrary) => {
                if (!song?.id) return;
                cloudLibrary._runOrEnqueue(
                    'setLibrary',
                    String(song.id),
                    { song, inLibrary: Boolean(inLibrary) },
                    () => window.dverse.dtunes.setLibrary(song, inLibrary),
                    'Could not sync library songs.'
                );
            },
            recordPlay: (song, options = null) => {
                if (!song?.id) return;
                const playOptions = options && typeof options === 'object'
                    ? { source: 'dtunes-web', ...options }
                    : { source: 'dtunes-web' };
                cloudLibrary._runOrEnqueue(
                    'recordPlay',
                    null,
                    { song, options: playOptions },
                    () => window.dverse.dtunes.recordPlay(song, playOptions),
                    'Could not save latest play.'
                );
            },
            setLiked: (song, liked) => {
                if (!song?.id) return;
                cloudLibrary._runOrEnqueue(
                    'setLiked',
                    String(song.id),
                    { song, liked: Boolean(liked) },
                    () => window.dverse.dtunes.setLiked(song, liked),
                    'Could not sync liked songs.'
                );
            },
            setSavedAlbum: (album, saved) => {
                if (!album) return;
                const id = String(typeof album === 'string' ? album : (album.id || album.album_id || '')).trim();
                if (!id) return;
                cloudLibrary._invalidateDailyMixesDebounced();
                cloudLibrary._runOrEnqueue(
                    'setSavedAlbum',
                    id,
                    { album, saved: Boolean(saved) },
                    () => {
                        if (typeof window.dverse?.dtunes?.setSavedAlbum !== 'function') return false;
                        return window.dverse.dtunes.setSavedAlbum(album, saved);
                    },
                    'Could not sync saved albums.'
                );
            },
            setFollowedArtist: (artist, followed) => {
                if (!artist) return;
                const id = String(typeof artist === 'string' ? artist : (artist.id || artist.artist_id || artist.name || '')).trim();
                if (!id) return;
                cloudLibrary._invalidateDailyMixesDebounced();
                cloudLibrary._runOrEnqueue(
                    'setFollowedArtist',
                    id,
                    { artist, followed: Boolean(followed) },
                    () => {
                        if (typeof window.dverse?.dtunes?.setFollowedArtist !== 'function') return false;
                        return window.dverse.dtunes.setFollowedArtist(artist, followed);
                    },
                    'Could not sync followed artists.'
                );
            },
            savePlaylist: (name) => {
                if (!name || !state.playlists[name]) return;
                const tracks = Array.isArray(state.playlists[name]) ? [...state.playlists[name]] : [];
                const style = state.playlistStyles[name] ? { ...state.playlistStyles[name] } : null;
                cloudLibrary._invalidateDailyMixesDebounced();
                cloudLibrary._runOrEnqueue(
                    'savePlaylist',
                    String(name),
                    { name: String(name), tracks, style },
                    () => window.dverse.dtunes.savePlaylist(name, tracks, style),
                    'Could not sync playlist changes.'
                );
            },
            deletePlaylist: (name) => {
                if (!name) return;
                cloudLibrary._invalidateDailyMixesDebounced();
                cloudLibrary._runOrEnqueue(
                    'deletePlaylist',
                    String(name),
                    { name: String(name) },
                    () => window.dverse.dtunes.deletePlaylist(name),
                    'Could not delete cloud playlist.'
                );
            }
        };
        window.cloudLibrary = cloudLibrary;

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
                    const endedAt = new Date().toISOString();
                    const startedAt = new Date(Date.now() - ms).toISOString();
                    const clientEventId = listeningSession.eventId
                        || ((typeof crypto !== 'undefined' && crypto.randomUUID)
                            ? crypto.randomUUID()
                            : `play_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`);
                    const playOptions = {
                        duration_ms: ms,
                        started_at: startedAt,
                        ended_at: endedAt,
                        source: 'dtunes-web',
                        client_event_id: clientEventId
                    };
                    if (cloudLibrary._getOutboxUserId()) {
                        cloudLibrary.recordPlay(song, playOptions);
                    }
                }
                listeningSession.songId = null;
                listeningSession.track = null;
                listeningSession.accumulatedMs = 0;
                listeningSession.eventId = null;
            }
        };
        window.listeningSession = listeningSession;

        async function hydrateLikedSongsForOffline(options = {}) {
            const includeUnresolved = options.includeUnresolved !== false;
            if (!Array.isArray(state.likedIds) || state.likedIds.length === 0) return [];

            const findInMemorySong = (targetId) => {
                const norm = String(targetId || '').trim();
                if (!norm) return null;
                if (state.currentTrack && typeof state.currentTrack === 'object' && String(state.currentTrack.id || state.currentTrack.saavn_id || '') === norm) {
                    return state.currentTrack;
                }
                if (typeof songStore !== 'undefined' && songStore && songStore.songs) {
                    if (typeof songStore.songs.get === 'function') {
                        const direct = songStore.songs.get(norm);
                        if (direct && typeof direct === 'object') return direct;
                    }
                    if (typeof songStore.songs.values === 'function') {
                        for (const s of songStore.songs.values()) {
                            if (s && typeof s === 'object' && String(s.id || s.saavn_id || '') === norm) return s;
                        }
                    }
                }
                const pools = [state.libraryIds, state.playHistory, state.queue, state.userQueue];
                for (const pool of pools) {
                    if (!Array.isArray(pool)) continue;
                    const found = pool.find((item) => item && typeof item === 'object' && String(item.id || item.saavn_id || '') === norm);
                    if (found) return found;
                }
                if (state.playlists && typeof state.playlists === 'object') {
                    for (const list of Object.values(state.playlists)) {
                        if (!Array.isArray(list)) continue;
                        const found = list.find((item) => item && typeof item === 'object' && String(item.id || item.saavn_id || '') === norm);
                        if (found) return found;
                    }
                }
                return null;
            };

            const isOffline = Boolean(
                (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline())
                || (typeof navigator !== 'undefined' && navigator.onLine === false)
            );

            const hydrated = [];
            let mutated = false;
            for (let i = 0; i < state.likedIds.length; i += 1) {
                const entry = state.likedIds[i];
                if (entry && typeof entry === 'object' && (entry.id || entry.saavn_id)) {
                    hydrated.push(entry);
                    continue;
                }
                if (typeof entry === 'string' && entry.trim()) {
                    const rawId = entry.trim();
                    let resolved = findInMemorySong(rawId);
                    if (!resolved && !isOffline && typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI && typeof jiosaavnAPI.getSong === 'function') {
                        resolved = await jiosaavnAPI.getSong(rawId).catch(() => null);
                    }
                    if (resolved && typeof resolved === 'object' && (resolved.id || resolved.saavn_id)) {
                        state.likedIds[i] = resolved;
                        mutated = true;
                        hydrated.push(resolved);
                    } else if (includeUnresolved) {
                        hydrated.push(rawId);
                    }
                }
            }

            if (mutated) {
                try { localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); } catch (_) {}
            }
            return hydrated;
        }
        if (typeof window !== 'undefined') {
            window.hydrateLikedSongsForOffline = hydrateLikedSongsForOffline;
        }


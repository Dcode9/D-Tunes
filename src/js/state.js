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
            volume: parseStoredVolume('audioVolume', 1),
            lastNonZeroVolume: parseStoredVolume('lastNonZeroVolume', 0.8, { allowZero: false }),
            shuffledOrder: [], shufflePointer: 0, _audioRetryCount: 0,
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
            username: safeStorage.get('username', 'Guest User'),
            avatarUrl: safeStorage.get('avatarUrl', ''),
            quality: safeStorage.get('audioQuality', 'high'),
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
                if (!haptics.canVibrate()) return;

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
            const url = typeof song.url === 'string' && song.url.startsWith('http') ? song.url : undefined;
            return {
                ...song,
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
                    updated_at: updatedAt,
                    updatedAt,
                    savedAt: updatedAt,
                    saved_at: updatedAt,
                    origin: 'dtunes-web'
                };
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

                if (rawTrack && (rawTrack.id || rawTrack.track_id)) {
                    const track = normalizeSongShape(rawTrack);
                    state.currentTrack = track;
                    state.loaded = true;
                    document.getElementById('player-footer')?.classList.remove('translate-y-[150%]', 'opacity-0');
                    ui.enableControls();
                    ui.updateMetadata(state.currentTrack);

                    const streamUrl = (track.url && track.url.startsWith('http')) ? track.url : null;
                    if (streamUrl) {
                        audio.src = streamUrl;
                        audio.addEventListener('loadedmetadata', function onMetaLoad() {
                            audio.currentTime = timeSec;
                            currentProgress = audio.duration ? audio.currentTime / audio.duration : 0;
                            document.getElementById('seek-bar').value = timeSec;
                            audio.removeEventListener('loadedmetadata', onMetaLoad);
                        });
                    } else if (track.id) {
                        const rawId = String(track.id).replace('jiosaavn://', '');
                        if (window.saavnClient?.getSongDetails) {
                            window.saavnClient.getSongDetails(rawId).then(details => {
                                const dl = details?.downloadUrl?.[details.downloadUrl.length - 1]?.url || details?.url;
                                if (dl) {
                                    state.currentTrack.url = dl;
                                    audio.src = dl;
                                    audio.addEventListener('loadedmetadata', function onMetaLoad() {
                                        audio.currentTime = timeSec;
                                        currentProgress = audio.duration ? audio.currentTime / audio.duration : 0;
                                        document.getElementById('seek-bar').value = timeSec;
                                        audio.removeEventListener('loadedmetadata', onMetaLoad);
                                    });
                                }
                            }).catch(() => {});
                        }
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
                const playbackSig = `${state.currentTrack?.id || ''}|${state.idx}|${state.playing ? 1 : 0}|${state.repeat}|${state.shuffle ? 1 : 0}|${timeSec}|${queueSig}|${userQueueSig}`;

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
            _authSubscription: null,
            _networkListenersBound: false,
            _flushPromise: null,
            _reconnectSyncPromise: null,
            MAX_OUTBOX_ENTRIES: 250,
            MAX_OUTBOX_BYTES: 256 * 1024,
            ready: () => Boolean(window.dverse?.isConfigured && window.dverse?.dtunes),
            isOffline: () => Boolean(
                (typeof navigator !== 'undefined' && navigator.onLine === false) ||
                (typeof window !== 'undefined' && window.dtunesNetwork && window.dtunesNetwork.online === false)
            ),
            generateEventId: () => {
                try {
                    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
                        return crypto.randomUUID();
                    }
                    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
                        const bytes = new Uint8Array(16);
                        crypto.getRandomValues(bytes);
                        bytes[6] = (bytes[6] & 0x0f) | 0x40;
                        bytes[8] = (bytes[8] & 0x3f) | 0x80;
                        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
                        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
                    }
                } catch (_) {}
                return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
                    const r = (Math.random() * 16) | 0;
                    const v = c === 'x' ? r : ((r & 0x3) | 0x8);
                    return v.toString(16);
                });
            },
            outboxKey: (uid = cloudLibrary.session?.user?.id) => (uid ? `dtunesSyncOutbox:${uid}` : null),
            compactOutboxSong: (song, includeQuery = false) => {
                if (!song) return null;
                if (typeof song !== 'object') {
                    const id = String(song);
                    return id ? { id } : null;
                }
                const id = String(song.id ?? song.track_id ?? song.trackId ?? '');
                const compact = {
                    id,
                    name: song.name || song.title || 'Unknown Track',
                    title: song.title || song.name || 'Unknown Track',
                    artist: song.artist || song.artists || '',
                    album: song.album || '',
                    duration: song.duration || 0,
                    duration_ms: song.duration_ms || undefined,
                    img: song.img || song.artwork_url || FALLBACK_ART,
                    source: song.source || 'jiosaavn',
                    url: song.url || undefined
                };
                if (includeQuery && song.query) compact.query = song.query;
                return compact;
            },
            readOutbox: (uid = cloudLibrary.session?.user?.id) => {
                const key = cloudLibrary.outboxKey(uid);
                if (!key) return [];
                try {
                    const raw = localStorage.getItem(key);
                    if (!raw) return [];
                    const parsed = JSON.parse(raw);
                    return Array.isArray(parsed) ? parsed : [];
                } catch (_) {
                    return [];
                }
            },
            writeOutbox: (entries, uid = cloudLibrary.session?.user?.id) => {
                const key = cloudLibrary.outboxKey(uid);
                if (!key) return [];
                let list = Array.isArray(entries) ? entries.slice() : [];
                if (list.length > cloudLibrary.MAX_OUTBOX_ENTRIES) {
                    list = list.slice(list.length - cloudLibrary.MAX_OUTBOX_ENTRIES);
                }
                if (!list.length) {
                    try { localStorage.removeItem(key); } catch (_) {}
                    return [];
                }
                let serialized = JSON.stringify(list);
                while (serialized.length > cloudLibrary.MAX_OUTBOX_BYTES && list.length > 1) {
                    list.shift();
                    serialized = JSON.stringify(list);
                }
                while (list.length > 0) {
                    try {
                        localStorage.setItem(key, serialized);
                        return list;
                    } catch (_) {
                        if (list.length === 1) break;
                        list.shift();
                        serialized = JSON.stringify(list);
                    }
                }
                return list;
            },
            clearOutbox: (uid = cloudLibrary.session?.user?.id) => {
                const key = cloudLibrary.outboxKey(uid);
                if (!key) return;
                try { localStorage.removeItem(key); } catch (_) {}
            },
            updatePendingStatus: (fallbackMessage = null) => {
                const count = cloudLibrary.readOutbox().length;
                if (count > 0) {
                    cloudLibrary.setStatus(`Offline changes queued (${count} pending). Will sync when online.`);
                } else if (fallbackMessage) {
                    cloudLibrary.setStatus(fallbackMessage);
                }
            },
            enqueueMutation: (mutation, uid = cloudLibrary.session?.user?.id) => {
                const key = cloudLibrary.outboxKey(uid);
                if (!key || !mutation || !mutation.type) return [];
                const current = cloudLibrary.readOutbox(uid);
                const now = Date.now();
                const entry = {
                    id: mutation.id || `${mutation.entity || mutation.type}:${mutation.key || now}`,
                    type: mutation.type,
                    entity: mutation.entity || mutation.type,
                    key: String(mutation.key || ''),
                    payload: mutation.payload || {},
                    ts: mutation.ts || now
                };

                let next;
                if (entry.entity === 'play') {
                    // Append-only for play sessions, deduplicated strictly by client_event_id
                    const existingIdx = current.findIndex((item) => item.entity === 'play' && item.key === entry.key);
                    if (existingIdx !== -1) {
                        next = current.slice();
                        next[existingIdx] = entry;
                    } else {
                        next = [...current, entry];
                    }
                } else if (entry.entity === 'search' && entry.type === 'clearRecentSearches') {
                    next = current.filter((item) => item.entity !== 'search');
                    next.push(entry);
                } else if (entry.entity === 'search') {
                    next = current.filter((item) => !(
                        item.entity === 'search' &&
                        item.type !== 'clearRecentSearches' &&
                        item.key === entry.key
                    ));
                    next.push(entry);
                } else {
                    // Coalesce entity mutations (like, library, playlist) by entity + key
                    next = current.filter((item) => !(item.entity === entry.entity && item.key === entry.key));
                    next.push(entry);
                }

                return cloudLibrary.writeOutbox(next, uid);
            },
            getPendingOutboxState: (uid = cloudLibrary.session?.user?.id) => {
                const queue = cloudLibrary.readOutbox(uid);
                const unlikedIds = new Set();
                const removedLibraryIds = new Set();
                const deletedPlaylists = new Set();
                const savedPlaylists = new Map();
                const deletedSearchKeys = new Set();
                const pendingSearches = [];
                let hasSearchClear = false;

                const addSearchKey = (val) => {
                    const normalized = String(val || '').trim().toLowerCase();
                    if (normalized) deletedSearchKeys.add(normalized);
                };

                for (const entry of queue) {
                    if (!entry) continue;
                    if (entry.type === 'setLiked') {
                        const id = String(entry.key || cloudLibrary.songId(entry.payload?.song));
                        if (!id) continue;
                        if (entry.payload?.liked === false) unlikedIds.add(id);
                        else unlikedIds.delete(id);
                    } else if (entry.type === 'setLibrary') {
                        const id = String(entry.key || cloudLibrary.songId(entry.payload?.song));
                        if (!id) continue;
                        if (entry.payload?.inLibrary === false) removedLibraryIds.add(id);
                        else removedLibraryIds.delete(id);
                    } else if (entry.type === 'deletePlaylist') {
                        const name = String(entry.payload?.name || entry.key || '');
                        if (!name) continue;
                        deletedPlaylists.add(name);
                        savedPlaylists.delete(name);
                    } else if (entry.type === 'savePlaylist') {
                        const name = String(entry.payload?.name || entry.key || '');
                        if (!name) continue;
                        deletedPlaylists.delete(name);
                        savedPlaylists.set(name, {
                            songs: Array.isArray(entry.payload?.songs) ? entry.payload.songs : [],
                            style: entry.payload?.style || null
                        });
                    } else if (entry.type === 'clearRecentSearches') {
                        hasSearchClear = true;
                        deletedSearchKeys.clear();
                        pendingSearches.length = 0;
                    } else if (entry.type === 'deleteRecentSearch') {
                        addSearchKey(entry.key);
                        addSearchKey(entry.payload?.cloudId);
                        addSearchKey(entry.payload?.trackId);
                        addSearchKey(entry.payload?.query);
                    } else if (entry.type === 'recordSearch') {
                        const item = entry.payload?.item || (typeof entry.payload?.songOrQuery === 'object' ? entry.payload.songOrQuery : null);
                        if (item) {
                            pendingSearches.unshift(item);
                        }
                    }
                }

                return {
                    unlikedIds,
                    removedLibraryIds,
                    deletedPlaylists,
                    savedPlaylists,
                    hasSearchClear,
                    deletedSearchKeys,
                    pendingSearches
                };
            },
            reconcileSearchHistory: (remoteEntries = []) => {
                const pending = cloudLibrary.getPendingOutboxState();
                const mappedRemote = cloudLibrary.mapCloudSearchEntries(remoteEntries);
                const filteredRemote = pending.hasSearchClear
                    ? []
                    : mappedRemote.filter((item) => {
                        if (!item) return false;
                        const candidates = [
                            item.cloudId,
                            item.id,
                            item.trackId,
                            item.query,
                            item.name,
                            item.title
                        ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
                        return !candidates.some((k) => pending.deletedSearchKeys.has(k));
                    });

                const combined = [...pending.pendingSearches, ...filteredRemote];
                let merged;
                if (typeof window !== 'undefined' && window.searchManager && typeof window.searchManager.dedupeSearchHistory === 'function') {
                    merged = window.searchManager.dedupeSearchHistory(combined, 20);
                } else {
                    const seen = new Set();
                    merged = combined.filter((item) => {
                        if (!item) return false;
                        const key = String(item.id || item.trackId || item.query || '').trim().toLowerCase();
                        if (!key || seen.has(key)) return false;
                        seen.add(key);
                        return true;
                    }).slice(0, 20);
                }
                cloudLibrary.persistSearchHistory(merged);
                return merged;
            },
            executeOutboxMutation: async (entry) => {
                if (!entry || !entry.type) return;
                const payload = entry.payload || {};
                switch (entry.type) {
                    case 'setLiked':
                        await window.dverse.dtunes.setLiked(payload.song, Boolean(payload.liked));
                        break;
                    case 'setLibrary':
                        await window.dverse.dtunes.setLibrary(payload.song, Boolean(payload.inLibrary));
                        break;
                    case 'savePlaylist':
                        await window.dverse.dtunes.savePlaylist(payload.name, payload.songs || [], payload.style || null);
                        break;
                    case 'deletePlaylist':
                        await window.dverse.dtunes.deletePlaylist(payload.name);
                        break;
                    case 'recordPlay':
                        await window.dverse.dtunes.recordPlay(payload.song, payload.context || { source: 'dtunes-web' });
                        cloudLibrary.markHistoryImported([payload.song]);
                        break;
                    case 'recordSearch':
                        if (typeof window.dverse?.recordSearch === 'function') {
                            await window.dverse.recordSearch(payload.songOrQuery);
                        } else if (typeof window.dverse?.dtunes?.recordSearch === 'function') {
                            await window.dverse.dtunes.recordSearch(payload.songOrQuery);
                        }
                        break;
                    case 'deleteRecentSearch': {
                        const targetId = payload.cloudId || payload.trackId || entry.key;
                        if (typeof window.dverse?.deleteRecentSearch === 'function') {
                            await window.dverse.deleteRecentSearch(targetId);
                        } else if (typeof window.dverse?.dtunes?.deleteRecentSearch === 'function') {
                            await window.dverse.dtunes.deleteRecentSearch(targetId);
                        }
                        break;
                    }
                    case 'clearRecentSearches':
                        if (typeof window.dverse?.clearRecentSearches === 'function') {
                            await window.dverse.clearRecentSearches();
                        } else if (typeof window.dverse?.dtunes?.clearRecentSearches === 'function') {
                            await window.dverse.dtunes.clearRecentSearches();
                        }
                        break;
                    default:
                        break;
                }
            },
            flushOutbox: async () => {
                if (cloudLibrary._flushPromise) return cloudLibrary._flushPromise;
                const uid = cloudLibrary.session?.user?.id;
                if (!uid || !cloudLibrary.ready() || cloudLibrary.isOffline()) {
                    return { flushed: 0, remaining: cloudLibrary.readOutbox(uid).length };
                }
                const initial = cloudLibrary.readOutbox(uid);
                if (!initial.length) {
                    return { flushed: 0, remaining: 0 };
                }

                cloudLibrary._flushPromise = (async () => {
                    let flushed = 0;
                    while (true) {
                        if (cloudLibrary.isOffline() || !cloudLibrary.session?.user?.id) {
                            const remaining = cloudLibrary.readOutbox(uid).length;
                            cloudLibrary.updatePendingStatus();
                            return { flushed, remaining };
                        }
                        const queue = cloudLibrary.readOutbox(uid);
                        if (!queue.length) {
                            return { flushed, remaining: 0 };
                        }
                        const entry = queue[0];
                        try {
                            await cloudLibrary.executeOutboxMutation(entry);
                            flushed += 1;
                            const latestQueue = cloudLibrary.readOutbox(uid);
                            const remainingQueue = latestQueue.filter((item) => !(item.id === entry.id && item.ts === entry.ts));
                            cloudLibrary.writeOutbox(remainingQueue, uid);
                        } catch (error) {
                            console.warn(`[DVerse] Outbox flush paused at ${entry.type}:`, error);
                            const remaining = cloudLibrary.readOutbox(uid).length;
                            cloudLibrary.updatePendingStatus();
                            return { flushed, remaining, error };
                        }
                    }
                })();

                try {
                    return await cloudLibrary._flushPromise;
                } finally {
                    cloudLibrary._flushPromise = null;
                }
            },
            dispatchMutation: (mutation, remoteCall, errorLabel) => {
                if (!cloudLibrary.session?.user?.id) return;
                const hasQueued = cloudLibrary.readOutbox().length > 0;
                if (cloudLibrary.isOffline() || !cloudLibrary.ready() || hasQueued) {
                    cloudLibrary.enqueueMutation(mutation);
                    cloudLibrary.updatePendingStatus();
                    if (!cloudLibrary.isOffline() && cloudLibrary.ready()) {
                        cloudLibrary.flushOutbox().catch(() => {});
                    }
                    return;
                }
                Promise.resolve()
                    .then(() => remoteCall())
                    .catch((error) => {
                        console.error(`[DVerse] ${errorLabel}:`, error);
                        cloudLibrary.enqueueMutation(mutation);
                        cloudLibrary.updatePendingStatus();
                    });
            },
            bindNetworkListeners: () => {
                if (cloudLibrary._networkListenersBound) return;
                if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
                cloudLibrary._networkListenersBound = true;
                const onReconnect = () => {
                    cloudLibrary.syncOnReconnect().catch((error) => {
                        console.warn('[DVerse] Reconnect sync failed:', error);
                    });
                };
                window.addEventListener('online', onReconnect);
                window.addEventListener('dtunes:network-restored', onReconnect);
            },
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
                    await cloudLibrary.flushOutbox();
                    const pending = cloudLibrary.getPendingOutboxState();
                    if (slices.has('dtunes_search_history') && typeof window.dverse?.listRecentSearches === 'function') {
                        const entries = await window.dverse.listRecentSearches(25);
                        cloudLibrary.reconcileSearchHistory(entries);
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
                        const filteredRemote = (songs || []).filter((song) => !pending.removedLibraryIds.has(cloudLibrary.songId(song)));
                        const filteredLocal = (state.libraryIds || []).filter((song) => !pending.removedLibraryIds.has(cloudLibrary.songId(song)));
                        if (filteredRemote.length || filteredLocal.length !== (state.libraryIds || []).length) {
                            state.libraryIds = cloudLibrary.compactSongs([...filteredRemote, ...filteredLocal]);
                            try { localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds)); } catch (_) {}
                            window.ui?.renderLibraryLists?.();
                        }
                    }
                    if (slices.has('dtunes_likes')) {
                        const songs = await window.dverse.dtunes.listLikes();
                        const filteredRemote = (songs || []).filter((song) => !pending.unlikedIds.has(cloudLibrary.songId(song)));
                        const filteredLocal = (state.likedIds || []).filter((song) => !pending.unlikedIds.has(cloudLibrary.songId(song)));
                        if (filteredRemote.length || filteredLocal.length !== (state.likedIds || []).length) {
                            state.likedIds = cloudLibrary.compactSongs([...filteredRemote, ...filteredLocal]);
                            try { localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); } catch (_) {}
                            window.ui?.renderLibraryLists?.();
                        }
                    }
                    if (slices.has('dtunes_history')) {
                        const since = cloudLibrary.getHistoryCursor();
                        const songs = await window.dverse.dtunes.listHistory(100, since);
                        if (songs && songs.length) {
                            state.playHistory = cloudLibrary.compactSongs([...songs, ...state.playHistory]).slice(0, 100);
                            const latest = songs.reduce((max, song) => (song.played_at && (!max || song.played_at > max) ? song.played_at : max), since);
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
                        pending.deletedPlaylists.forEach((name) => {
                            delete mergedPlaylists[name];
                            delete mergedStyles[name];
                        });
                        (playlists || []).forEach((playlist) => {
                            if (!playlist?.name || pending.deletedPlaylists.has(playlist.name)) return;
                            if (pending.savedPlaylists.has(playlist.name)) {
                                const pendingSave = pending.savedPlaylists.get(playlist.name);
                                mergedPlaylists[playlist.name] = cloudLibrary.compactSongs(
                                    mergedPlaylists[playlist.name] || pendingSave.songs || []
                                );
                                if (pendingSave.style && typeof pendingSave.style === 'object') {
                                    mergedStyles[playlist.name] = { ...(mergedStyles[playlist.name] || {}), ...pendingSave.style };
                                }
                                return;
                            }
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
                } finally {
                    cloudLibrary.applyingRemote = false;
                }
            },
            compactSongs: (songs) => {
                const seen = new Set();
                return (songs || []).filter((song) => {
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
            signOutAndPurgeAll: async () => {
                cloudLibrary._isSigningOut = true;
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
                    'playbackState', 'equalizerSettings', 'audioQuality', 'preferredLanguage',
                    'dverse_session_cache', 'dverse_tokens_cookie', 'dverse_auth_tokens',
                    'dverse_supabase_auth_token', 'sb-supabase-auth-token', 'dislikedSongs',
                    'dtunes_ai_playlists_cache_v2', 'dverse_auth_return_to', 'dverse.auth.returnTo',
                    'sb-qvvnhvowffvbbhfgwypw-auth-token', 'dverse_desktop_auth',
                    'dtunesHistoryCursor:' + (cloudLibrary.session?.user?.id || ''),
                    'dtunesSyncOutbox:' + (cloudLibrary.session?.user?.id || '')
                ];
                cloudLibrary.clearOutbox();
                cloudLibrary._flushPromise = null;
                cloudLibrary._reconnectSyncPromise = null;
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

                const aiContainer = document.getElementById('ai-hub-container');
                if (aiContainer) {
                    aiContainer.innerHTML = `
                        <div class="pt-2 animate-fade-in px-4 md:px-8">
                            <div class="p-6 md:p-8 rounded-2xl glass-panel border border-white/10 flex flex-col md:flex-row items-center justify-between gap-6 bg-gradient-to-r from-purple-900/30 via-black/40 to-emerald-900/30">
                                <div class="max-w-xl">
                                    <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 text-white text-xs font-semibold mb-3">
                                        <span>Daily Mixes</span>
                                    </div>
                                    <h2 class="text-2xl md:text-3xl font-black text-white tracking-tight">Your Music, Tailored For You</h2>
                                    <p class="text-sm text-neutral-300 mt-2 leading-relaxed">Sign in to unlock personalized daily mixes based on your listening history, favorite tracks, and custom playlists.</p>
                                </div>
                                <button onclick="if(window.dverse && dverse.signInWithGoogle) dverse.signInWithGoogle();" class="px-6 py-3 rounded-full bg-[var(--accent-color)] text-black font-bold text-sm hover:scale-105 active:scale-95 transition shadow-lg flex-shrink-0 cursor-pointer flex items-center gap-2">
                                    <span>Sign In to D-Tunes</span>
                                    <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>
                                </button>
                            </div>
                        </div>
                    `;
                }

                state.discoverMixes = {};
                if (window.homeView?.renderDiscoverSection) {
                    homeView.renderDiscoverSection(true);
                }

                cloudLibrary._isSigningOut = false;
                if (ui.showToast) ui.showToast('Account data cleared and signed out', 'info');
            },
            init: async () => {
                cloudLibrary.bindNetworkListeners();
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
                    cloudLibrary.connectRealtime(uid);
                    if (cloudLibrary._loadedUserId === uid && source !== 'MANUAL_FORCE') return;
                    cloudLibrary._loadedUserId = uid;
                    await cloudLibrary.load();
                };

                if (!cloudLibrary._authSubscription && typeof window.dverse.onAuthStateChange === 'function') {
                    cloudLibrary._authSubscription = window.dverse.onAuthStateChange(async (_event, session) => {
                        if (cloudLibrary._isSigningOut) return;
                        cloudLibrary.session = session;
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
                    cloudLibrary.updateUI();
                    if (session) await triggerLoadOnce('SESSION', session);
                } catch (error) {
                    console.warn('[DVerse] Initial session check warning:', error);
                    cloudLibrary.setStatus(error?.message || 'Could not check D\'Verse session.');
                }
            },
            syncOnReconnect: async () => {
                if (cloudLibrary._reconnectSyncPromise) return cloudLibrary._reconnectSyncPromise;
                if (cloudLibrary.isOffline() || !cloudLibrary.ready()) {
                    return { flushed: 0, remaining: cloudLibrary.readOutbox().length, skipped: true };
                }
                cloudLibrary._reconnectSyncPromise = (async () => {
                    try {
                        if (!cloudLibrary.session) {
                            cloudLibrary.session = await window.dverse.getSession();
                        }
                        const uid = cloudLibrary.session?.user?.id;
                        if (!uid) {
                            return { flushed: 0, remaining: 0, skipped: true };
                        }
                        cloudLibrary.connectRealtime(uid);
                        const flushResult = await cloudLibrary.flushOutbox();
                        cloudLibrary._loadedUserId = uid;
                        await cloudLibrary.load({ flushedCount: flushResult.flushed });
                        return flushResult;
                    } catch (error) {
                        console.warn('[DVerse] syncOnReconnect warning:', error);
                        cloudLibrary.updatePendingStatus();
                        return { flushed: 0, remaining: cloudLibrary.readOutbox().length, error };
                    }
                })();
                try {
                    return await cloudLibrary._reconnectSyncPromise;
                } finally {
                    cloudLibrary._reconnectSyncPromise = null;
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
                if (cloudLibrary.syncing) {
                    cloudLibrary.pendingSync = true;
                    return;
                }
                cloudLibrary.syncing = true;
                cloudLibrary.setStatus('Syncing your D\'Tunes library...');
                try {
                    const flushResult = await cloudLibrary.flushOutbox();
                    const totalFlushed = (options?.flushedCount || 0) + (flushResult?.flushed || 0);
                    const pending = cloudLibrary.getPendingOutboxState();
                    const localSnapshot = cloudLibrary.captureLocalSnapshot();
                    const importKey = cloudLibrary.importKey();
                    const alreadyImportedOnce = Boolean(importKey && localStorage.getItem(importKey));
                    const hasPendingOutbox = cloudLibrary.readOutbox().length > 0;
                    const shouldImportLocal = !hasPendingOutbox
                        && !(alreadyImportedOnce && totalFlushed > 0)
                        && cloudLibrary.shouldPushLocalSnapshot(localSnapshot);
                    const historySince = cloudLibrary.getHistoryCursor();
                    const [historyRes, likesRes, libraryRes, playlistsRes, playbackRes, profileRes, searchesRes] = await Promise.allSettled([
                        window.dverse.dtunes.listHistory(100, historySince),
                        window.dverse.dtunes.listLikes(),
                        window.dverse.dtunes.listLibrary(),
                        window.dverse.dtunes.listPlaylists(),
                        window.dverse.dtunes.getPlaybackState(),
                        window.dverse.dtunes.fetchProfile ? window.dverse.dtunes.fetchProfile(cloudLibrary.session?.user?.id) : Promise.resolve(null),
                        typeof window.dverse.listRecentSearches === 'function' ? window.dverse.listRecentSearches(25) : Promise.resolve([])
                    ]);

                    const history = historyRes.status === 'fulfilled' ? historyRes.value : [];
                    const likes = likesRes.status === 'fulfilled' ? likesRes.value : [];
                    const library = libraryRes.status === 'fulfilled' ? libraryRes.value : [];
                    const playlists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];
                    const playbackState = playbackRes.status === 'fulfilled' ? playbackRes.value : null;
                    const profile = profileRes.status === 'fulfilled' ? profileRes.value : null;
                    const recentSearches = searchesRes.status === 'fulfilled' ? (searchesRes.value || []) : [];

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

                    if (history && history.length > 0) {
                        cloudLibrary.markHistoryImported(history);
                        state.playHistory = cloudLibrary.compactSongs([...(history || []), ...state.playHistory]).slice(0, 100);
                        document.getElementById('section-recent')?.classList.remove('hidden');
                        document.getElementById('section-quick-picks')?.classList.remove('hidden');
                        document.getElementById('section-for-you')?.classList.remove('hidden');
                    }
                    const latestPlayedAt = (history || []).reduce((max, song) => (
                        song.played_at && (!max || song.played_at > max) ? song.played_at : max
                    ), historySince);
                    if (latestPlayedAt) cloudLibrary.setHistoryCursor(latestPlayedAt);
                    else if (!historySince) cloudLibrary.setHistoryCursor(new Date().toISOString());
                    if (searchesRes.status === 'fulfilled' && (
                        recentSearches.length ||
                        pending.pendingSearches.length ||
                        pending.hasSearchClear ||
                        pending.deletedSearchKeys.size > 0
                    )) {
                        cloudLibrary.reconcileSearchHistory(recentSearches);
                        if (window.ui?.getCurrentView?.() === 'search') window.searchManager?.renderSearchHistory?.();
                    }
                    const filteredRemoteLikes = (likes || []).filter((song) => !pending.unlikedIds.has(cloudLibrary.songId(song)));
                    const filteredLocalLikes = (state.likedIds || []).filter((song) => !pending.unlikedIds.has(cloudLibrary.songId(song)));
                    if (filteredRemoteLikes.length > 0 || filteredLocalLikes.length !== (state.likedIds || []).length) {
                        state.likedIds = cloudLibrary.compactSongs([...filteredRemoteLikes, ...filteredLocalLikes]);
                    }
                    const filteredRemoteLibrary = (library || []).filter((song) => !pending.removedLibraryIds.has(cloudLibrary.songId(song)));
                    const filteredLocalLibrary = (state.libraryIds || []).filter((song) => !pending.removedLibraryIds.has(cloudLibrary.songId(song)));
                    if (filteredRemoteLibrary.length > 0 || filteredLocalLibrary.length !== (state.libraryIds || []).length) {
                        state.libraryIds = cloudLibrary.compactSongs([...filteredRemoteLibrary, ...filteredLocalLibrary]);
                    }

                    const mergedPlaylists = { ...state.playlists };
                    const mergedStyles = { ...state.playlistStyles };
                    pending.deletedPlaylists.forEach((name) => {
                        delete mergedPlaylists[name];
                        delete mergedStyles[name];
                    });
                    (playlists || []).forEach((playlist) => {
                        if (!playlist?.name || pending.deletedPlaylists.has(playlist.name)) return;
                        if (pending.savedPlaylists.has(playlist.name)) {
                            const pendingSave = pending.savedPlaylists.get(playlist.name);
                            mergedPlaylists[playlist.name] = cloudLibrary.compactSongs(
                                mergedPlaylists[playlist.name] || pendingSave.songs || []
                            );
                            if (pendingSave.style && typeof pendingSave.style === 'object') {
                                mergedStyles[playlist.name] = {
                                    ...(mergedStyles[playlist.name] || {}),
                                    ...pendingSave.style
                                };
                            }
                            return;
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
                        await cloudLibrary.pushLocalSnapshot(localSnapshot, { history, likes, library, playlists, playbackState });
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus('Local library imported to D\'Verse Cloud.');
                    } else {
                        cloudLibrary.markLocalSnapshotSynced(cloudLibrary.captureLocalSnapshot());
                        cloudLibrary.setStatus('Synced with D\'Verse Cloud.');
                    }
                    ui.updateProfileUI();
                    cloudLibrary.updateUI();
                    if (cloudLibrary.readOutbox().length > 0) {
                        cloudLibrary.updatePendingStatus();
                    } else {
                        cloudLibrary.setStatus(shouldImportLocal ? 'Local library imported to D\'Verse Cloud.' : 'Synced with D\'Verse Cloud.');
                    }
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

                const remoteHistoryKeys = new Set((remote.history || []).map((song) => cloudLibrary.historyImportKey(song)).filter(Boolean));
                const importedHistory = cloudLibrary.getImportedHistorySet();
                const historySongs = (snapshot.playHistory || [])
                    .slice()
                    .reverse()
                    .slice(-50)
                    .map((item) => cloudLibrary.resolveSnapshotSong(item, snapshot))
                    .filter((song) => {
                        const id = cloudLibrary.songId(song);
                        if (!id) return false;
                        const entryKey = cloudLibrary.historyImportKey(song);
                        if (remoteHistoryKeys.has(entryKey)) return false;
                        const hasPlayedAt = typeof song === 'object' && Boolean(song?.played_at || song?.playedAt);
                        if (hasPlayedAt ? importedHistory.has(entryKey) : (importedHistory.has(entryKey) || importedHistory.has(id))) return false;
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
                    const historyEntries = historySongs.map((song) => ({
                        song,
                        context: {
                            source: 'local-import',
                            ...(song.played_at ? { played_at: song.played_at } : {}),
                            client_event_id: cloudLibrary.deterministicHistoryEventId(userId, song)
                        }
                    }));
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
                if (!cloudLibrary.session || !song?.id) return;
                const compactSong = cloudLibrary.compactOutboxSong(song);
                const key = String(song.id);
                cloudLibrary.dispatchMutation(
                    {
                        id: `library:${key}`,
                        type: 'setLibrary',
                        entity: 'library',
                        key,
                        payload: { song: compactSong, inLibrary: Boolean(inLibrary) }
                    },
                    () => window.dverse.dtunes.setLibrary(song, inLibrary),
                    'Failed to sync library'
                );
            },
            recordPlay: (song, context = {}) => {
                if (!cloudLibrary.session || !song?.id) return;
                const eventId = context?.client_event_id || cloudLibrary.generateEventId();
                const mergedContext = {
                    source: 'dtunes-web',
                    ...(context || {}),
                    client_event_id: eventId
                };
                const compactSong = cloudLibrary.compactOutboxSong(song);
                cloudLibrary.dispatchMutation(
                    {
                        id: `play:${eventId}`,
                        type: 'recordPlay',
                        entity: 'play',
                        key: eventId,
                        payload: { song: compactSong, context: mergedContext }
                    },
                    () => window.dverse.dtunes.recordPlay(song, mergedContext).then((res) => {
                        cloudLibrary.markHistoryImported([song]);
                        return res;
                    }),
                    'Failed to record play'
                );
            },
            setLiked: (song, liked) => {
                if (!cloudLibrary.session || !song?.id) return;
                const compactSong = cloudLibrary.compactOutboxSong(song);
                const key = String(song.id);
                cloudLibrary.dispatchMutation(
                    {
                        id: `like:${key}`,
                        type: 'setLiked',
                        entity: 'like',
                        key,
                        payload: { song: compactSong, liked: Boolean(liked) }
                    },
                    () => window.dverse.dtunes.setLiked(song, liked),
                    'Failed to sync like'
                );
            },
            savePlaylist: (name) => {
                if (!cloudLibrary.session || !name || !state.playlists[name]) return;
                const songs = (state.playlists[name] || []).map((s) => cloudLibrary.compactOutboxSong(s)).filter(Boolean);
                const style = state.playlistStyles[name] || null;
                cloudLibrary.dispatchMutation(
                    {
                        id: `playlist:${name}`,
                        type: 'savePlaylist',
                        entity: 'playlist',
                        key: String(name),
                        payload: { name, songs, style }
                    },
                    () => window.dverse.dtunes.savePlaylist(name, state.playlists[name], style),
                    'Failed to sync playlist'
                );
            },
            deletePlaylist: (name) => {
                if (!cloudLibrary.session || !name) return;
                cloudLibrary.dispatchMutation(
                    {
                        id: `playlist:${name}`,
                        type: 'deletePlaylist',
                        entity: 'playlist',
                        key: String(name),
                        payload: { name }
                    },
                    () => window.dverse.dtunes.deletePlaylist(name),
                    'Failed to delete cloud playlist'
                );
            },
            recordSearch: (songOrQuery, localItem = null) => {
                if (!cloudLibrary.session || !songOrQuery) return;
                const isObj = typeof songOrQuery === 'object';
                const payloadSongOrQuery = isObj ? cloudLibrary.compactOutboxSong(songOrQuery, true) : String(songOrQuery);
                const key = String(
                    (isObj ? (songOrQuery.id || songOrQuery.track_id || songOrQuery.query || songOrQuery.name || songOrQuery.title) : songOrQuery) || ''
                ).trim().toLowerCase();
                if (!key) return;
                const item = localItem ? { ...localItem } : (isObj ? {
                    ...payloadSongOrQuery,
                    query: songOrQuery.query || payloadSongOrQuery.name || '',
                    searchedAt: Date.now()
                } : {
                    id: String(songOrQuery),
                    name: String(songOrQuery),
                    title: String(songOrQuery),
                    query: String(songOrQuery),
                    searchedAt: Date.now()
                });
                cloudLibrary.dispatchMutation(
                    {
                        id: `search:${key}`,
                        type: 'recordSearch',
                        entity: 'search',
                        key,
                        payload: { songOrQuery: payloadSongOrQuery, item }
                    },
                    () => window.dverse.recordSearch(songOrQuery),
                    'Failed to sync recent search'
                );
            },
            deleteRecentSearch: (target) => {
                if (!cloudLibrary.session || !target) return;
                const isObj = typeof target === 'object';
                const cloudId = isObj ? (target.cloudId || target.trackId || target.id || '') : String(target);
                const trackId = isObj ? (target.trackId || target.id || '') : String(target);
                const query = isObj ? (target.query || '') : '';
                const key = String(trackId || cloudId || query).trim().toLowerCase();
                if (!key) return;
                cloudLibrary.dispatchMutation(
                    {
                        id: `search:${key}`,
                        type: 'deleteRecentSearch',
                        entity: 'search',
                        key,
                        payload: { cloudId, trackId, query }
                    },
                    () => window.dverse.deleteRecentSearch(cloudId || trackId),
                    'Failed to delete recent search'
                );
            },
            clearRecentSearches: () => {
                if (!cloudLibrary.session) return;
                cloudLibrary.dispatchMutation(
                    {
                        id: 'search:__all__',
                        type: 'clearRecentSearches',
                        entity: 'search',
                        key: '__all__',
                        payload: {}
                    },
                    () => window.dverse.clearRecentSearches(),
                    'Failed to clear recent searches'
                );
            }
        };
        window.cloudLibrary = cloudLibrary;
        cloudLibrary.bindNetworkListeners();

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
                    listeningSession.eventId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : null;
                } catch (_) {
                    listeningSession.eventId = null;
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
                    if (cloudLibrary.session) {
                        cloudLibrary.recordPlay(song, {
                            duration_ms: ms,
                            started_at: startedAt,
                            ended_at: endedAt,
                            source: 'dtunes-web',
                            client_event_id: listeningSession.eventId || cloudLibrary.generateEventId()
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


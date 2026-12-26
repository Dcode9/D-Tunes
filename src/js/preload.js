(function() {
            window.__dtunesDetectMobileBrowser = function() {
                const ua = navigator.userAgent || '';
                const hasTouch = (navigator.maxTouchPoints || 0) > 0;
                const uaDataMobile = !!(navigator.userAgentData && navigator.userAgentData.mobile);
                const desktopRequestUA = (
                    /(Windows NT|X11; Linux x86_64|CrOS)/i.test(ua) ||
                    (/(Macintosh)/i.test(ua) && !hasTouch)
                ) && !/(Android|iPhone|iPad|iPod)/i.test(ua);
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
            };

            window.__dtunesResolveUiMode = function() {
                const detectedMobile = window.__dtunesDetectMobileBrowser();
                return {
                    mode: detectedMobile ? 'mobile' : 'desktop',
                    preference: 'browser',
                    detectedMobile
                };
            };

            // Single source of truth for "are we offline right now?". Network-backed
            // features ask this before attempting a request so an offline boot never
            // sits on a request until the browser's timeout fires.
            window.__dtunesIsOffline = function() {
                try {
                    if (typeof navigator !== 'undefined' && navigator && typeof navigator.onLine === 'boolean') {
                        return navigator.onLine === false;
                    }
                } catch (_) {}
                return false;
            };

            window.__dtunesIsOnline = function() {
                return !window.__dtunesIsOffline();
            };

            const initialUiMode = window.__dtunesResolveUiMode();
            document.documentElement.setAttribute('data-ui-mode', initialUiMode.mode);
            document.documentElement.setAttribute('data-ui-preference', initialUiMode.preference);
            document.documentElement.setAttribute('data-ui-detected-mobile', initialUiMode.detectedMobile ? '1' : '0');
            // Shared idempotent classic-script chunk loader for on-demand feature bundles.
            const CHUNK_VERSION = '1.5.7';
            const CHUNK_URLS = {
                auth: `dist/chunk-auth.min.js?v=${CHUNK_VERSION}`,
                ai: `dist/chunk-ai.min.js?v=${CHUNK_VERSION}`,
                media: `dist/chunk-media.min.js?v=${CHUNK_VERSION}`,
                platform: `dist/chunk-platform.min.js?v=${CHUNK_VERSION}`,
                supabase: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'
            };
            const inFlightScripts = new Map();
            const loadedScripts = new Set();
            const inFlightChunks = new Map();
            const loadedChunks = new Set();

            function loadClassicScript(url) {
                if (loadedScripts.has(url)) return Promise.resolve();
                if (inFlightScripts.has(url)) return inFlightScripts.get(url);
                if (typeof document === 'undefined' || !document.createElement) {
                    return Promise.resolve();
                }
                const promise = new Promise((resolve, reject) => {
                    const existing = document.querySelector && document.querySelector(`script[src="${url}"]`);
                    if (existing && existing.dataset && existing.dataset.dtunesLoaded === '1') {
                        loadedScripts.add(url);
                        resolve();
                        return;
                    }
                    const script = document.createElement('script');
                    script.src = url;
                    script.async = true;
                    script.onload = () => {
                        script.dataset.dtunesLoaded = '1';
                        loadedScripts.add(url);
                        inFlightScripts.delete(url);
                        resolve();
                    };
                    script.onerror = (err) => {
                        inFlightScripts.delete(url);
                        reject(err || new Error(`Failed to load script: ${url}`));
                    };
                    (document.head || document.documentElement || document.body).appendChild(script);
                });
                inFlightScripts.set(url, promise);
                return promise;
            }

            function loadChunk(name) {
                if (loadedChunks.has(name)) return Promise.resolve();
                if (inFlightChunks.has(name)) return inFlightChunks.get(name);
                const url = CHUNK_URLS[name];
                if (!url) return Promise.reject(new Error(`Unknown chunk: ${name}`));

                const promise = (async () => {
                    if (name === 'auth' && !window.supabase) {
                        await loadClassicScript(CHUNK_URLS.supabase);
                    }
                    await loadClassicScript(url);
                    loadedChunks.add(name);
                    if (name === 'media' && window.ctxMenu && !window.ctxMenu.__isLazyStub && !window.ctxMenu._inited && typeof window.ctxMenu.init === 'function') {
                        try { window.ctxMenu.init(); } catch (_) {}
                    }
                })().finally(() => {
                    inFlightChunks.delete(name);
                });

                inFlightChunks.set(name, promise);
                return promise;
            }

            function hasPersistedAuthOrCallback() {
                try {
                    const search = String((window.location && window.location.search) || '');
                    const hash = String((window.location && window.location.hash) || '');
                    if (/[?&]code=/.test(search) || /#.*dverse_session=/.test(hash) || /#.*access_token=/.test(hash) || /#.*dtunes_handoff_token=/.test(hash)) {
                        return true;
                    }
                } catch (_) {}
                try {
                    if (typeof localStorage !== 'undefined' && localStorage) {
                        if (
                            localStorage.getItem('dverse_auth_tokens') ||
                            localStorage.getItem('dverse_session_cache') ||
                            localStorage.getItem('dverse_supabase_auth_token')
                        ) {
                            return true;
                        }
                        for (let i = 0; i < localStorage.length; i++) {
                            const k = localStorage.key(i);
                            if (k && (k.startsWith('sb-') || k.includes('supabase-auth-token'))) return true;
                        }
                    }
                } catch (_) {}
                try {
                    if (typeof document !== 'undefined' && document.cookie) {
                        if (/(?:^|;\s*)(?:dverse_auth_tokens|sb-[^=]+)=/.test(document.cookie)) {
                            return true;
                        }
                    }
                } catch (_) {}
                return false;
            }

            window.__dtunesChunks = {
                urls: CHUNK_URLS,
                load: loadChunk,
                loadScript: loadClassicScript,
                isLoaded: (name) => loadedChunks.has(name),
                hasPersistedAuthOrCallback
            };

            function createLazyProxy(chunkName, globalName, syncFallbacks) {
                const fallbacks = syncFallbacks || {};
                const base = Object.assign({ __isLazyStub: true, __chunk: chunkName }, fallbacks);
                if (typeof Proxy !== 'function') return base;
                return new Proxy(base, {
                    get(target, prop) {
                        if (prop in target) return target[prop];
                        if (typeof prop === 'symbol' || prop === 'then') return undefined;
                        return function (...args) {
                            return loadChunk(chunkName).then(() => {
                                const real = window[globalName];
                                if (real && !real.__isLazyStub && typeof real[prop] === 'function') {
                                    return real[prop](...args);
                                }
                                return undefined;
                            });
                        };
                    }
                });
            }

            // Default visualizer/WebAudio state so cold boot playhead works without chunk-media
            if (typeof window.isAudioContextInitialized === 'undefined') window.isAudioContextInitialized = false;
            if (typeof window.audioContext === 'undefined') window.audioContext = null;
            if (typeof window.currentProgress === 'undefined') window.currentProgress = 0;
            if (typeof window.lastClipProgress === 'undefined') window.lastClipProgress = -1;
            if (typeof window.vizCanvas === 'undefined') window.vizCanvas = null;
            if (typeof window.vizSeekTrack === 'undefined') window.vizSeekTrack = null;
            if (typeof window.visualizerCtx === 'undefined') window.visualizerCtx = null;
            if (typeof window.resizeCanvas !== 'function') window.resizeCanvas = () => {};

            if (typeof window.setupAudioContext !== 'function') {
                const lazySetupAudio = function (...args) {
                    return loadChunk('media').then(() => {
                        if (typeof window.setupAudioContext === 'function' && !window.setupAudioContext.__isLazyStub) {
                            return window.setupAudioContext(...args);
                        }
                    });
                };
                lazySetupAudio.__isLazyStub = true;
                window.setupAudioContext = lazySetupAudio;
            }
            if (typeof window.applyEqualizer !== 'function') {
                const lazyApplyEq = function () {};
                lazyApplyEq.__isLazyStub = true;
                window.applyEqualizer = lazyApplyEq;
            }

            // Lightweight global proxy stubs for deferred feature modules
            if (!window.lyricsManager) {
                window.lyricsManager = createLazyProxy('media', 'lyricsManager', {
                    currentLyrics: null,
                    isLoading: false,
                    activeLineIndex: -1,
                    syncTime: () => {},
                    clear: () => {},
                    hideLyrics: () => {}
                });
            }
            if (!window.viz) {
                window.viz = createLazyProxy('media', 'viz', {
                    stop: () => {},
                    drawStatic: () => {},
                    start: () => {}
                });
            }
            if (!window.visualizer) {
                window.visualizer = createLazyProxy('media', 'visualizer', {
                    stop: () => {},
                    drawStatic: () => {},
                    start: () => {}
                });
            }
            if (!window.sleepTimer) {
                window.sleepTimer = createLazyProxy('media', 'sleepTimer', {
                    mode: 'off',
                    cancel: () => {}
                });
            }
            if (!window.ctxMenu) {
                window.ctxMenu = createLazyProxy('media', 'ctxMenu', {
                    activeStoreId: null,
                    activePlaylistName: null,
                    close: () => {}
                });
            }
            if (!window.spotifyManager) {
                window.spotifyManager = createLazyProxy('media', 'spotifyManager', {
                    token: null
                });
            }
            if (!window.spotifyImporterWeb) {
                window.spotifyImporterWeb = createLazyProxy('media', 'spotifyImporterWeb', {
                    matchedSongs: []
                });
            }
            if (!window.ytMusicImporter) {
                window.ytMusicImporter = createLazyProxy('media', 'ytMusicImporter', {
                    token: null,
                    isImporting: false
                });
            }
            if (!window.offlineStore) {
                window.offlineStore = {
                    __isLazyStub: true,
                    init: async () => {
                        let shouldHydrate = false;
                        try {
                            const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                            const isOffline = typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline();
                            const hasSaved = typeof localStorage !== 'undefined' && localStorage.getItem('dtunes_has_offline_tracks') === '1';
                            shouldHydrate = isDesktop || isOffline || hasSaved;
                        } catch (_) {}
                        if (!shouldHydrate) return false;
                        await loadChunk('media');
                        if (window.offlineStore && !window.offlineStore.__isLazyStub && typeof window.offlineStore.init === 'function') {
                            return window.offlineStore.init();
                        }
                        return false;
                    },
                    isDownloaded: () => false,
                    isDownloading: () => false,
                    getProgress: () => null,
                    list: () => [],
                    getTotalBytes: () => 0,
                    onChange: () => () => {},
                    getPlayUrl: async () => null,
                    download: async (...args) => {
                        await loadChunk('media');
                        if (window.offlineStore && !window.offlineStore.__isLazyStub) {
                            await window.offlineStore.init();
                            return window.offlineStore.download(...args);
                        }
                    },
                    remove: async (...args) => {
                        await loadChunk('media');
                        if (window.offlineStore && !window.offlineStore.__isLazyStub) {
                            await window.offlineStore.init();
                            return window.offlineStore.remove(...args);
                        }
                    },
                    clearAll: async (...args) => {
                        await loadChunk('media');
                        if (window.offlineStore && !window.offlineStore.__isLazyStub) {
                            await window.offlineStore.init();
                            return window.offlineStore.clearAll(...args);
                        }
                    }
                };
            }
            if (!window.ai) {
                window.ai = createLazyProxy('ai', 'ai');
            }
            if (!window.aiHome) {
                window.aiHome = createLazyProxy('ai', 'aiHome');
            }
            if (!window.aiHub) {
                window.aiHub = createLazyProxy('ai', 'aiHub');
            }
            if (!window.recommendationClient) {
                window.recommendationClient = createLazyProxy('ai', 'recommendationClient', {
                    recordEvent: () => {},
                    toAppSong: (s) => s
                });
            }
            if (!window.dverse) {
                window.dverse = createLazyProxy('auth', 'dverse', {
                    isConfigured: false,
                    supabase: null,
                    dtunes: null
                });
            }

            // Load platform chunk immediately only on Electron desktop or mobile touch platforms
            const isElectron = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.electronAPI || window.isDTunesDesktop);
            const isMobileTouch = Boolean(initialUiMode.detectedMobile);
            if (isElectron || isMobileTouch) {
                loadChunk('platform').catch(() => {});
            }
        })();

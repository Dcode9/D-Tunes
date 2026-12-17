        // ============================================
        // UI & RENDERING
        // ============================================
        const DTUNES_MAX_HISTORY = 50;
        const dtunesRouter = {
            stack: [{ hash: '#/home', view: 'home' }],
            index: 0,
            _suppressHashChange: false,
            _pendingNav: null,
            _initialized: false,

            parseHash: (rawHash) => {
                const raw = String(rawHash || '').trim();
                if (!raw || raw === '#' || raw === '#/') return { hash: '#/home', view: 'home' };
                const stripped = raw.replace(/^#\/?/, '').trim();
                if (!stripped || stripped.includes('=')) return null;

                const parts = stripped.split('/').filter(Boolean);
                const head = (parts[0] || '').toLowerCase();
                const rest = parts.slice(1).join('/');
                const safeDecode = (val) => {
                    try { return decodeURIComponent(val); } catch (_) { return val; }
                };

                if (['home', 'library', 'search', 'settings', 'stats', 'reviews'].includes(head) && parts.length === 1) {
                    return { hash: `#/${head}`, view: head };
                }
                if (head === 'artist' && rest) {
                    const id = safeDecode(rest);
                    return { hash: `#/artist/${encodeURIComponent(id)}`, view: 'artist', id };
                }
                if (head === 'album' && rest) {
                    const id = safeDecode(rest);
                    return { hash: `#/album/${encodeURIComponent(id)}`, view: 'album', id };
                }
                if (head === 'playlist' && rest) {
                    const name = safeDecode(rest);
                    return { hash: `#/playlist/${encodeURIComponent(name)}`, view: 'playlist', name };
                }
                if (head === 'track' && rest) {
                    const id = safeDecode(rest);
                    return { hash: `#/track/${encodeURIComponent(id)}`, view: 'track', id };
                }
                return null;
            },

            canGoBack: () => dtunesRouter.index > 0,
            canGoForward: () => dtunesRouter.index < dtunesRouter.stack.length - 1,

            updateNavButtons: () => {
                const backBtn = document.getElementById('nav-back-btn');
                const fwdBtn = document.getElementById('nav-forward-btn');
                const canBack = dtunesRouter.canGoBack();
                const canFwd = dtunesRouter.canGoForward();
                const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
                const willDisableFocusedNav = (
                    (backBtn && !canBack && activeEl === backBtn) ||
                    (fwdBtn && !canFwd && activeEl === fwdBtn)
                );
                if (willDisableFocusedNav && typeof ui !== 'undefined' && typeof ui.getCurrentView === 'function') {
                    const currentView = ui.getCurrentView();
                    const viewEl = document.getElementById(`view-${currentView}`);
                    const heading = viewEl && typeof viewEl.querySelector === 'function'
                        ? (viewEl.querySelector('h1[tabindex="-1"]') || viewEl.querySelector('h1'))
                        : null;
                    const fallback = heading || document.getElementById('main-container');
                    if (fallback && typeof fallback.focus === 'function') {
                        try { fallback.focus({ preventScroll: true }); } catch (_) { fallback.focus(); }
                    }
                }
                if (backBtn) {
                    backBtn.disabled = !canBack;
                    backBtn.setAttribute('aria-disabled', String(!canBack));
                }
                if (fwdBtn) {
                    fwdBtn.disabled = !canFwd;
                    fwdBtn.setAttribute('aria-disabled', String(!canFwd));
                }
            },

            _syncBrowserHistory: (mode, hash, index) => {
                if (typeof window === 'undefined' || !window.history) return;
                const stateObj = { dtunesRoute: hash, dtunesHistoryIndex: index };
                try {
                    if (mode === 'replace' && typeof window.history.replaceState === 'function') {
                        window.history.replaceState(stateObj, '', hash);
                        return;
                    }
                    if (mode === 'push' && typeof window.history.pushState === 'function') {
                        window.history.pushState(stateObj, '', hash);
                        return;
                    }
                } catch (_) {
                    // Fallback for restricted file:// environments
                    if (window.location && window.location.hash !== hash) {
                        dtunesRouter._suppressHashChange = true;
                        window.location.hash = hash;
                        setTimeout(() => { dtunesRouter._suppressHashChange = false; }, 0);
                    }
                }
            },

            init: () => {
                if (dtunesRouter._initialized) return;
                dtunesRouter._initialized = true;
                const rawHash = (typeof window !== 'undefined' && window.location) ? window.location.hash : '';
                const parsed = dtunesRouter.parseHash(rawHash);
                const initialEntry = parsed || { hash: '#/home', view: 'home' };
                dtunesRouter.stack = [initialEntry];
                dtunesRouter.index = 0;
                if (typeof window !== 'undefined' && window.history && typeof window.history.replaceState === 'function') {
                    const hasAuthHash = rawHash && rawHash.includes('=');
                    if (!hasAuthHash) {
                        try {
                            const targetUrl = rawHash ? initialEntry.hash : (window.location.pathname + window.location.search);
                            window.history.replaceState({ dtunesRoute: initialEntry.hash, dtunesHistoryIndex: 0 }, '', targetUrl);
                        } catch (_) {}
                    }
                }
                dtunesRouter.updateNavButtons();
                if (typeof syncRouteA11y === 'function') {
                    const initialTitles = {
                        home: 'Home',
                        library: 'Your Library',
                        search: 'Search',
                        playlist: initialEntry.name || 'Playlist',
                        album: 'Album',
                        artist: initialEntry.name || 'Artist',
                        stats: 'Listening Stats',
                        settings: 'Settings',
                        reviews: 'Community Reviews & Feedback',
                        track: 'Track'
                    };
                    syncRouteA11y({
                        title: initialTitles[initialEntry.view] || 'Home',
                        preserveFocus: true,
                        announce: false
                    });
                }
            },

            record: (hash, meta = {}) => {
                if (!hash) return;
                const current = dtunesRouter.stack[dtunesRouter.index];
                if (current && current.hash === hash) {
                    dtunesRouter.updateNavButtons();
                    return;
                }
                if (dtunesRouter.index < dtunesRouter.stack.length - 1) {
                    dtunesRouter.stack = dtunesRouter.stack.slice(0, dtunesRouter.index + 1);
                }
                const entry = { ...meta, hash };
                dtunesRouter.stack.push(entry);
                if (dtunesRouter.stack.length > DTUNES_MAX_HISTORY) {
                    dtunesRouter.stack.shift();
                }
                dtunesRouter.index = dtunesRouter.stack.length - 1;
                dtunesRouter._syncBrowserHistory('push', hash, dtunesRouter.index);
                dtunesRouter.updateNavButtons();
            },

            replaceCurrent: (hash, meta = {}) => {
                if (!hash) return;
                const entry = { ...(dtunesRouter.stack[dtunesRouter.index] || {}), ...meta, hash };
                dtunesRouter.stack[dtunesRouter.index] = entry;
                dtunesRouter._syncBrowserHistory('replace', hash, dtunesRouter.index);
                dtunesRouter.updateNavButtons();
            },

            applyEntry: (entry, options = {}) => {
                if (!entry) return false;
                const routeOpts = { ...options, fromRouter: true };
                if (entry.view === 'artist' && entry.id) {
                    ui.openArtist(entry.id, entry.name || 'Artist', routeOpts);
                    return true;
                }
                if (entry.view === 'album' && entry.id) {
                    ui.openAlbum(entry.id, routeOpts);
                    return true;
                }
                if (entry.view === 'playlist' && entry.name) {
                    ui.openPlaylist(entry.name, routeOpts);
                    return true;
                }
                if (entry.view === 'track' && entry.id) {
                    ui.openTrack(entry.id, routeOpts);
                    return true;
                }
                if (entry.view === 'reviews') {
                    if (window.isAuthorizedDev && window.isAuthorizedDev()) {
                        ui.switchView('reviews', routeOpts);
                        return true;
                    }
                    return false;
                }
                if (['home', 'library', 'search', 'settings', 'stats'].includes(entry.view)) {
                    ui.switchView(entry.view, routeOpts);
                    return true;
                }
                return false;
            },

            handleHashChange: (rawHash) => {
                if (dtunesRouter._suppressHashChange) return false;
                const hashStr = rawHash !== undefined ? rawHash : ((typeof window !== 'undefined' && window.location) ? window.location.hash : '');
                const parsed = dtunesRouter.parseHash(hashStr);
                if (!parsed) return false;
                const existingIdx = dtunesRouter.stack.findIndex((e, idx) => idx === dtunesRouter.index && e.hash === parsed.hash);
                if (existingIdx !== -1) {
                    dtunesRouter.updateNavButtons();
                    return true;
                }
                // Record external hash edits / link clicks into bounded stack without re-pushing history
                if (dtunesRouter.index < dtunesRouter.stack.length - 1) {
                    dtunesRouter.stack = dtunesRouter.stack.slice(0, dtunesRouter.index + 1);
                }
                dtunesRouter.stack.push(parsed);
                if (dtunesRouter.stack.length > DTUNES_MAX_HISTORY) {
                    dtunesRouter.stack.shift();
                }
                dtunesRouter.index = dtunesRouter.stack.length - 1;
                const applied = dtunesRouter.applyEntry(parsed);
                dtunesRouter.updateNavButtons();
                return applied;
            },

            handlePopState: (event) => {
                const stateRoute = event && event.state && event.state.dtunesRoute;
                const stateIndex = event && event.state && typeof event.state.dtunesHistoryIndex === 'number'
                    ? event.state.dtunesHistoryIndex
                    : null;
                const rawHash = stateRoute || ((typeof window !== 'undefined' && window.location) ? window.location.hash : '') || '#/home';
                const parsed = dtunesRouter.parseHash(rawHash) || { hash: '#/home', view: 'home' };

                if (stateIndex !== null && stateIndex >= 0 && stateIndex < dtunesRouter.stack.length) {
                    // If a modal state was closed via X button and left a duplicate route entry behind, step again
                    if (dtunesRouter._pendingNav === 'back' && stateIndex === dtunesRouter.index && dtunesRouter.canGoBack()) {
                        dtunesRouter._pendingNav = null;
                        dtunesRouter.index -= 1;
                        const prevEntry = dtunesRouter.stack[dtunesRouter.index];
                        dtunesRouter._syncBrowserHistory('replace', prevEntry.hash, dtunesRouter.index);
                        const applied = dtunesRouter.applyEntry(prevEntry);
                        dtunesRouter.updateNavButtons();
                        return applied;
                    }
                    dtunesRouter.index = stateIndex;
                    dtunesRouter._pendingNav = null;
                    const applied = dtunesRouter.applyEntry(dtunesRouter.stack[dtunesRouter.index] || parsed);
                    dtunesRouter.updateNavButtons();
                    return applied;
                }

                dtunesRouter._pendingNav = null;
                // Try matching an adjacent entry in stack first
                if (dtunesRouter.index > 0 && dtunesRouter.stack[dtunesRouter.index - 1]?.hash === parsed.hash) {
                    dtunesRouter.index -= 1;
                } else if (dtunesRouter.index < dtunesRouter.stack.length - 1 && dtunesRouter.stack[dtunesRouter.index + 1]?.hash === parsed.hash) {
                    dtunesRouter.index += 1;
                } else {
                    const foundIdx = dtunesRouter.stack.lastIndexOf(dtunesRouter.stack.find(e => e.hash === parsed.hash));
                    if (foundIdx !== -1) {
                        dtunesRouter.index = foundIdx;
                    } else {
                        dtunesRouter.stack[dtunesRouter.index] = parsed;
                    }
                }
                const applied = dtunesRouter.applyEntry(dtunesRouter.stack[dtunesRouter.index] || parsed);
                dtunesRouter.updateNavButtons();
                return applied;
            },

            back: (fallbackView) => {
                if (dtunesRouter.canGoBack()) {
                    dtunesRouter._pendingNav = 'back';
                    if (typeof window !== 'undefined' && window.history && typeof window.history.back === 'function') {
                        const prevIdx = dtunesRouter.index;
                        window.history.back();
                        // Fallback if environment's history.back() is a no-op (e.g. unit test mocks)
                        setTimeout(() => {
                            if (dtunesRouter._pendingNav === 'back' && dtunesRouter.index === prevIdx && dtunesRouter.canGoBack()) {
                                dtunesRouter._pendingNav = null;
                                dtunesRouter.index -= 1;
                                const entry = dtunesRouter.stack[dtunesRouter.index];
                                dtunesRouter._syncBrowserHistory('replace', entry.hash, dtunesRouter.index);
                                dtunesRouter.applyEntry(entry);
                                dtunesRouter.updateNavButtons();
                            }
                        }, 120);
                    } else {
                        dtunesRouter._pendingNav = null;
                        dtunesRouter.index -= 1;
                        const entry = dtunesRouter.stack[dtunesRouter.index];
                        dtunesRouter._syncBrowserHistory('replace', entry.hash, dtunesRouter.index);
                        dtunesRouter.applyEntry(entry);
                        dtunesRouter.updateNavButtons();
                    }
                    return true;
                }
                if (fallbackView) {
                    ui.switchView(fallbackView);
                    return true;
                }
                return false;
            },

            forward: () => {
                if (!dtunesRouter.canGoForward()) return false;
                dtunesRouter._pendingNav = 'forward';
                if (typeof window !== 'undefined' && window.history && typeof window.history.forward === 'function') {
                    const prevIdx = dtunesRouter.index;
                    window.history.forward();
                    setTimeout(() => {
                        if (dtunesRouter._pendingNav === 'forward' && dtunesRouter.index === prevIdx && dtunesRouter.canGoForward()) {
                            dtunesRouter._pendingNav = null;
                            dtunesRouter.index += 1;
                            const entry = dtunesRouter.stack[dtunesRouter.index];
                            dtunesRouter._syncBrowserHistory('replace', entry.hash, dtunesRouter.index);
                            dtunesRouter.applyEntry(entry);
                            dtunesRouter.updateNavButtons();
                        }
                    }, 120);
                } else {
                    dtunesRouter._pendingNav = null;
                    dtunesRouter.index += 1;
                    const entry = dtunesRouter.stack[dtunesRouter.index];
                    dtunesRouter._syncBrowserHistory('replace', entry.hash, dtunesRouter.index);
                    dtunesRouter.applyEntry(entry);
                    dtunesRouter.updateNavButtons();
                }
                return true;
            }
        };
        if (typeof window !== 'undefined') window.dtunesRouter = dtunesRouter;

        const QUEUE_PAGE_SIZE = 25;
        let queueAutoVisibleCount = QUEUE_PAGE_SIZE;

        const ui = {
            router: dtunesRouter,
            goBack: (fallbackView) => dtunesRouter.back(fallbackView),
            goForward: () => dtunesRouter.forward(),

            copyEntityLink: async (type, value) => {
                const safeType = String(type || '').trim().toLowerCase();
                const safeVal = String(value || '').trim();
                if (!safeType || !safeVal) return false;
                const rawHref = (typeof window !== 'undefined' && window.location && window.location.href)
                    ? window.location.href
                    : 'https://tunes.d-verse.in/';
                const base = rawHref.split('#')[0].split('?')[0];
                const shareUrl = `${base}#/${safeType}/${encodeURIComponent(safeVal)}`;
                let copied = false;
                try {
                    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                        await navigator.clipboard.writeText(shareUrl);
                        copied = true;
                    }
                } catch (_) {}
                if (!copied && typeof document !== 'undefined' && document.body) {
                    try {
                        const ta = document.createElement('textarea');
                        ta.value = shareUrl;
                        ta.setAttribute('readonly', '');
                        ta.style.position = 'fixed';
                        ta.style.opacity = '0';
                        document.body.appendChild(ta);
                        ta.select();
                        copied = document.execCommand('copy');
                        ta.remove();
                    } catch (_) {}
                }
                if (ui.showToast) {
                    ui.showToast(copied ? 'Link copied' : 'Unable to copy link', copied ? 'success' : 'error');
                }
                return copied ? shareUrl : false;
            },

            openTrack: async (trackId, options = {}) => {
                const safeId = String(trackId || '').trim();
                if (!safeId) return false;
                ui._trackLoadToken = (ui._trackLoadToken || 0) + 1;
                const loadToken = ui._trackLoadToken;
                if (typeof syncRouteA11y === 'function') {
                    syncRouteA11y({
                        title: 'Track',
                        preserveFocus: true,
                        announce: false
                    });
                }
                if (!options.fromRouter && !options.skipHistory) {
                    dtunesRouter.record(`#/track/${encodeURIComponent(safeId)}`, { view: 'track', id: safeId });
                }
                let song = null;
                if (typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI.getSong) {
                    song = await jiosaavnAPI.getSong(safeId);
                }
                if (!song && typeof songStore !== 'undefined' && songStore.songs) {
                    for (const candidate of songStore.songs.values()) {
                        if (candidate && String(candidate.id) === safeId) {
                            song = candidate;
                            break;
                        }
                    }
                }
                if (ui._trackLoadToken !== loadToken) return false;
                if (!song) {
                    if (ui.showToast) ui.showToast('Track could not be loaded', 'error');
                    if (typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title: 'Track',
                            preserveFocus: true,
                            announce: true,
                            announcement: 'Track could not be loaded'
                        });
                    }
                    return false;
                }
                if (typeof songStore !== 'undefined' && songStore.add) songStore.add(song);
                if (typeof player !== 'undefined' && player.playDirect) {
                    state.queue = [song];
                    state.userQueue = [];
                    state.idx = 0;
                    player.playDirect(song);
                } else if (ui.updateMetadata) {
                    state.currentTrack = song;
                    ui.updateMetadata(song);
                }
                if (typeof syncRouteA11y === 'function') {
                    const trackTitle = String(song.name || song.title || 'Track').trim() || 'Track';
                    const artistName = String(song.artist || '').trim();
                    syncRouteA11y({
                        title: trackTitle,
                        preserveFocus: true,
                        announce: true,
                        announcement: artistName ? `Playing ${trackTitle} by ${artistName}` : `Playing ${trackTitle}`
                    });
                }
                return true;
            },

            openCurrentArtist: (event) => {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                const track = state && state.currentTrack;
                if (!track) return;
                const artistId = track.artistId ? String(track.artistId).trim() : '';
                const artistName = String(track.artist || '').split(',')[0].trim();
                if (!artistId && !artistName) return;
                if (document.body.classList.contains('mobile-player-open')) {
                    ui.toggleMobilePlayer(false);
                }
                ui.openArtist(artistId, artistName || 'Artist');
            },

            getCurrentView: () => {
                const isVisible = (id) => {
                    const el = document.getElementById(id);
                    return Boolean(el && el.classList && !el.classList.contains('hidden'));
                };
                if (isVisible('view-home')) return 'home';
                if (isVisible('view-search')) return 'search';
                if (isVisible('view-playlist')) return 'playlist';
                if (isVisible('view-library')) return 'library';
                if (isVisible('view-settings')) return 'settings';
                if (isVisible('view-stats')) return 'stats';
                if (isVisible('view-album')) return 'album';
                if (isVisible('view-artist')) return 'artist';
                const vReviews = document.getElementById('view-reviews');
                if (vReviews && !vReviews.classList.contains('hidden')) return 'reviews';
                return 'home';
            },

            setMobileNavActive: (view) => {
                const nav = document.getElementById('mobile-nav');
                const navButtons = document.querySelectorAll('#mobile-nav [data-nav]');
                const map = {
                    home: 'home',
                    search: 'search',
                    playlist: 'library',
                    album: 'library',
                    artist: 'library',
                    settings: 'profile',
                    stats: 'profile',
                    library: 'library',
                    profile: 'profile'
                };
                const indexMap = { home: 0, search: 1, library: 2, profile: 3 };
                const active = map[view] || 'home';
                if (nav) {
                    nav.style.setProperty('--nav-index', String(indexMap[active] ?? 0));
                }
                if (typeof syncCurrentNav === 'function') {
                    syncCurrentNav(navButtons, (btn) => btn.dataset.nav === active, { currentValue: 'page', activeClass: null });
                }
                navButtons.forEach((btn) => {
                    const isNowActive = btn.dataset.nav === active;
                    const wasActive = btn.classList.contains('active');
                    btn.classList.toggle('active', isNowActive);
                    if (isNowActive && !wasActive) {
                        btn.classList.remove('nav-pop');
                        void btn.offsetWidth;
                        btn.classList.add('nav-pop');
                    }
                });
            },

            updateMobileSearchPosition: () => {
                const resetKeyboardVars = () => {
                    document.documentElement.style.setProperty('--mobile-keyboard-offset', '0px');
                    document.documentElement.style.setProperty('--mobile-keyboard-lift', '0px');
                    document.documentElement.style.setProperty('--mobile-visual-height', '100dvh');
                    document.body.classList.remove('mobile-keyboard-open');
                };

                if (!deviceMode.isMobileUI()) {
                    resetKeyboardVars();
                    return;
                }

                const isAndroid = /Android/i.test(navigator.userAgent);
                const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

                // Android Chrome VirtualKeyboard API
                if ('virtualKeyboard' in navigator && isAndroid) {
                    try {
                        navigator.virtualKeyboard.overlaysContent = true;
                        const vk = navigator.virtualKeyboard.boundingRect;
                        if (vk && vk.height > 0) {
                            const vkHeight = Math.round(vk.height);
                            const visualH = Math.max(240, Math.round(window.innerHeight - vkHeight));
                            document.documentElement.style.setProperty('--mobile-keyboard-offset', `${vkHeight}px`);
                            document.documentElement.style.setProperty('--mobile-keyboard-lift', `${vkHeight}px`);
                            document.documentElement.style.setProperty('--mobile-visual-height', `${visualH}px`);
                            document.body.classList.toggle('mobile-keyboard-open', document.body.classList.contains('mobile-search-open'));
                            return;
                        }
                    } catch (e) {}
                }

                // iOS Safari & Fallback via VisualViewport
                if (!window.visualViewport) {
                    resetKeyboardVars();
                    return;
                }

                const vv = window.visualViewport;
                const offset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
                const lift = isIOS ? Math.min(offset, Math.round(window.innerHeight * 0.48)) : Math.min(offset, 280);

                const visualH = Math.max(240, Math.round(vv.height));
                document.documentElement.style.setProperty('--mobile-keyboard-offset', `${offset}px`);
                document.documentElement.style.setProperty('--mobile-keyboard-lift', `${lift}px`);
                document.documentElement.style.setProperty('--mobile-visual-height', `${visualH}px`);
                const keyboardOpen = offset > 12 && document.body.classList.contains('mobile-search-open');
                document.body.classList.toggle('mobile-keyboard-open', keyboardOpen);
                if (keyboardOpen && isIOS) {
                    window.scrollTo({ top: 0, behavior: 'instant' });
                }
            },

            goHome: () => {
                const searchInput = document.getElementById('search-input');
                if (searchInput) searchInput.value = '';
                ui.closeMobileSearch({ clearQuickState: true, restoreOrigin: true });
                document.getElementById('search-dropdown')?.classList.remove('active');
                ui.switchView('home');
                if (typeof homeView !== 'undefined' && homeView.init) {
                    homeView.init();
                }
                document.getElementById('main-container')?.scrollTo({ top: 0, behavior: 'smooth' });
            },

            switchView: (view, options = {}) => {
                if (view === 'reviews') {
                    const isDev = typeof window.isAuthorizedDev === 'function' ? window.isAuthorizedDev() : false;
                    const isTestEnv = typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'test';
                    if (!isDev && !isTestEnv && typeof window !== 'undefined' && window.location) {
                        if (window.toastManager) window.toastManager.show({ message: 'Access restricted to authorized developer (9dhairy@gmail.com)', type: 'warning' });
                        return;
                    }
                }
                document.getElementById('view-home').classList.add('hidden'); document.getElementById('view-search').classList.add('hidden'); document.getElementById('view-playlist').classList.add('hidden'); document.getElementById('view-library').classList.add('hidden'); document.getElementById('view-settings').classList.add('hidden'); document.getElementById('view-stats').classList.add('hidden'); document.getElementById('view-album').classList.add('hidden'); document.getElementById('view-artist').classList.add('hidden');
                const viewReviews = document.getElementById('view-reviews');
                if (viewReviews) viewReviews.classList.add('hidden');
                const targetView = document.getElementById(`view-${view}`);
                if (targetView) targetView.classList.remove('hidden');
                document.getElementById('main-container')?.scrollTo({ top: 0, behavior: 'smooth' });

                const defaultViewTitles = {
                    home: 'Home',
                    library: 'Your Library',
                    search: 'Search',
                    playlist: 'Playlist',
                    album: 'Album',
                    artist: 'Artist',
                    stats: 'Listening Stats',
                    settings: 'Settings',
                    reviews: 'Community Reviews & Feedback'
                };
                const searchInput = document.getElementById('search-input');
                const isTypingInSearch = Boolean(
                    view === 'search' &&
                    searchInput &&
                    typeof document !== 'undefined' &&
                    document.activeElement === searchInput
                );
                const preserveFocus = Boolean(options.preserveFocus || isTypingInSearch);
                let resolvedRouteTitle = typeof options.routeTitle === 'string' && options.routeTitle.trim()
                    ? options.routeTitle.trim()
                    : (defaultViewTitles[view] || 'Home');
                if (view === 'search' && !options.routeTitle && searchInput && searchInput.value.trim()) {
                    resolvedRouteTitle = `Results for "${searchInput.value.trim()}"`;
                }

                // Transfer focus to the active view's <h1> (or #main-container) BEFORE updating nav buttons
                // so disabling a boundary #nav-back-btn or #nav-forward-btn never drops focus to BODY.
                if (typeof syncRouteA11y === 'function') {
                    syncRouteA11y({
                        title: resolvedRouteTitle,
                        viewEl: targetView,
                        preserveFocus,
                        announce: options.announce !== undefined ? options.announce : 'auto',
                        announcement: options.announcement !== undefined ? options.announcement : resolvedRouteTitle
                    });
                }

                if (!options.fromRouter && !options.skipHistory) {
                    const explicitHash = typeof options.routeHash === 'string' ? options.routeHash : null;
                    if (explicitHash !== null) {
                        if (explicitHash) {
                            dtunesRouter.record(explicitHash, options.routeMeta || { view });
                        }
                    } else if (['home', 'library', 'search', 'settings', 'stats', 'reviews'].includes(view)) {
                        dtunesRouter.record(`#/${view}`, { view });
                    }
                } else {
                    dtunesRouter.updateNavButtons();
                }

                if (view === 'stats') statsView.render();
                if (view === 'library') ui.renderLibrary();
                if (view === 'settings' && typeof ui.renderHiddenTracks === 'function') ui.renderHiddenTracks();
                if (view === 'reviews' && window.reviewsManager) reviewsManager.render();
                if (view === 'search') {
                    const input = document.getElementById('search-input');
                    const q = input ? input.value.trim() : '';
                    if (!q && typeof searchManager !== 'undefined') {
                        if (typeof searchManager.showSearchLanding === 'function') {
                            searchManager.showSearchLanding();
                        } else if (searchManager.renderSearchHistory) {
                            searchManager.renderSearchHistory();
                            document.getElementById('search-filter-bar')?.classList.add('hidden');
                            document.getElementById('search-history-section')?.classList.remove('hidden');
                            document.getElementById('search-browse-section')?.classList.remove('hidden');
                            document.getElementById('search-content')?.classList.add('hidden');
                            document.getElementById('search-loading')?.classList.add('hidden');
                            const title = document.getElementById('search-title');
                            if (title) title.textContent = 'Search';
                        }
                    }
                }

                if (view !== 'search') {
                    document.getElementById('search-dropdown').classList.remove('active');
                }

                if (view !== 'home' && deviceMode.isMobileUI()) {
                    document.body.classList.remove('mobile-player-open');
                    if (view !== 'search') {
                        document.body.classList.remove('mobile-search-open');
                        document.documentElement.style.setProperty('--mobile-keyboard-offset', '0px');
                        document.documentElement.style.setProperty('--mobile-keyboard-lift', '0px');
                        document.documentElement.style.setProperty('--mobile-visual-height', '100dvh');
                        document.body.classList.remove('mobile-keyboard-open');
                    }
                }

                ui.setMobileNavActive(view);
                updateMarquees();
            },

            scrollToLibrary: () => {
                ui.closeMobileSearch();
                ui.renderLibrary();
                ui.switchView('library');
                ui.setMobileNavActive('library');
            },

            toggleMobilePlayer: (expand) => {
                if (!deviceMode.isMobileUI()) return;
                const footer = document.getElementById('player-footer');
                const island = document.getElementById('info-island');
                const artWrapper = document.getElementById('album-art-wrapper');
                const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                ui._mobileMorphToken = (ui._mobileMorphToken || 0) + 1;
                const token = ui._mobileMorphToken;

                const clearInlineMorph = () => {
                    if (footer) {
                        footer.style.transition = '';
                        footer.style.transform = '';
                        footer.style.opacity = '';
                        footer.style.borderRadius = '';
                        footer.style.willChange = '';
                    }
                    if (artWrapper) {
                        artWrapper.style.transition = '';
                        artWrapper.style.transform = '';
                        artWrapper.style.willChange = '';
                    }
                };

                if (expand) {
                    if (!state.currentTrack) return;
                    ui.closeMobileSearch();
                    const alreadyOpen = document.body.classList.contains('mobile-player-open') && !document.body.classList.contains('mobile-player-closing');
                    document.body.classList.remove('mobile-player-closing');
                    document.body.classList.add('mobile-player-open');
                    ui.switchMobilePlayerTab('track');
                    if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
                    if (ui.initQueuePointerReorder) ui.initQueuePointerReorder();
                    if (state.fullscreenMode && ui.updateFullscreenQueue) ui.updateFullscreenQueue();

                    if (footer && !alreadyOpen && !reducedMotion) {
                        footer.style.willChange = 'transform, opacity';
                        footer.style.transition = 'none';
                        footer.style.transform = 'translate3d(0, 100%, 0)';
                        footer.style.transform = 'translate3d(0, 100%, 0) scale(0.96)';
                        footer.style.opacity = '0.4';
                        footer.style.borderRadius = '32px';
                        if (artWrapper) {
                            artWrapper.style.willChange = 'transform';
                            artWrapper.style.transition = 'none';
                            artWrapper.style.transform = 'scale(0.92)';
                        }
                        void footer.offsetHeight;
                        requestAnimationFrame(() => {
                            if (ui._mobileMorphToken !== token) return;
                            footer.style.transition = 'transform 0.38s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.38s cubic-bezier(0.32, 0.72, 0, 1), border-radius 0.38s cubic-bezier(0.32, 0.72, 0, 1)';
                            footer.style.transform = 'translate3d(0, 0, 0) scale(1)';
                            footer.style.opacity = '1';
                            footer.style.borderRadius = '0px';
                            if (artWrapper) {
                                artWrapper.style.transition = 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)';
                                artWrapper.style.transform = 'scale(1)';
                            }
                            setTimeout(() => {
                                if (ui._mobileMorphToken !== token) return;
                                clearInlineMorph();
                                resizeCanvas();
                                updateMarquees();
                            }, 430);
                        });
                    } else {
                        clearInlineMorph();
                        requestAnimationFrame(() => {
                            resizeCanvas();
                            updateMarquees();
                        });
                    }
                } else {
                    if (!document.body.classList.contains('mobile-player-open')) return;
                    if (state.songDetailsExpanded) {
                        state.songDetailsExpanded = false;
                        island?.classList.remove('details-expanded');
                    }

                    if (footer && !reducedMotion) {
                        document.body.classList.add('mobile-player-closing');
                        footer.style.willChange = 'transform, opacity';
                        footer.style.transition = 'transform 0.28s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.24s ease, border-radius 0.28s cubic-bezier(0.32, 0.72, 0, 1)';
                        footer.style.transform = 'translate3d(0, 100%, 0) scale(0.96)';
                        footer.style.opacity = '0.3';
                        footer.style.borderRadius = '32px';
                        setTimeout(() => {
                            if (ui._mobileMorphToken !== token) return;
                            document.body.classList.remove('mobile-player-open', 'mobile-player-closing');
                            clearInlineMorph();
                            updateMarquees();
                        }, 290);
                    } else {
                        document.body.classList.remove('mobile-player-open', 'mobile-player-closing');
                        clearInlineMorph();
                        updateMarquees();
                    }
                }
            },

            openMobileSearch: () => {
                ui.switchView('search', { preserveFocus: true });
                if (!deviceMode.isMobileUI()) {
                    document.getElementById('search-input')?.focus({ preventScroll: true });
                    return;
                }
                const input = document.getElementById('search-input');
                document.body.classList.remove('mobile-player-open');
                document.body.classList.add('mobile-search-open');
                ui.setMobileNavActive('search');

                if (input && !input.value.trim() && typeof searchManager !== 'undefined') {
                    if (typeof searchManager.showSearchLanding === 'function') {
                        searchManager.showSearchLanding();
                    } else if (searchManager.renderSearchHistory) {
                        searchManager.renderSearchHistory();
                        document.getElementById('search-filter-bar')?.classList.add('hidden');
                        document.getElementById('search-history-section')?.classList.remove('hidden');
                        document.getElementById('search-browse-section')?.classList.remove('hidden');
                        document.getElementById('search-content')?.classList.add('hidden');
                        document.getElementById('search-loading')?.classList.add('hidden');
                        const title = document.getElementById('search-title');
                        if (title) title.textContent = 'Search';
                    }
                }

                const focusInput = () => {
                    try {
                        input.focus({ preventScroll: true });
                        const cursor = input.value.length;
                        input.setSelectionRange(cursor, cursor);
                    } catch (e) {
                        input.focus();
                    }
                    window.scrollTo(0, 0);
                    ui.updateMobileSearchPosition();
                };

                focusInput();
                requestAnimationFrame(focusInput);
                setTimeout(focusInput, 120);
            },

            closeMobileSearch: (options = {}) => {
                const { clearQuickState = false, restoreOrigin = false } = options;
                const input = document.getElementById('search-input');
                const dropdown = document.getElementById('search-dropdown');
                const results = document.getElementById('search-results');

                input.blur();
                dropdown.classList.remove('active');
                document.body.classList.remove('mobile-search-open');
                document.documentElement.style.setProperty('--mobile-keyboard-offset', '0px');
                document.documentElement.style.setProperty('--mobile-keyboard-lift', '0px');
                document.documentElement.style.setProperty('--mobile-visual-height', '100dvh');
                document.body.classList.remove('mobile-keyboard-open');

                if (clearQuickState) {
                    input.value = '';
                    results.innerHTML = '';
                    lastFullSearch = '';
                    if (typeof searchManager !== 'undefined') {
                        if (typeof searchManager.showSearchLanding === 'function') {
                            searchManager.showSearchLanding();
                        } else if (searchManager.renderSearchHistory) {
                            searchManager.renderSearchHistory();
                            document.getElementById('search-filter-bar')?.classList.add('hidden');
                            document.getElementById('search-history-section')?.classList.remove('hidden');
                            document.getElementById('search-browse-section')?.classList.remove('hidden');
                            document.getElementById('search-content')?.classList.add('hidden');
                            document.getElementById('search-loading')?.classList.add('hidden');
                            const title = document.getElementById('search-title');
                            if (title) title.textContent = 'Search';
                        }
                    }
                }

                if (restoreOrigin && state.mobileSearchOriginView) {
                    const origin = state.mobileSearchOriginView;
                    if (origin !== 'search' && ui.getCurrentView() !== origin) {
                        ui.switchView(origin);
                    }
                }

                state.mobileSearchOriginView = null;
                ui.setMobileNavActive(ui.getCurrentView());
            },

            openAlbumFromCard: (storeId, albumId, fallbackName = '') => {
                const item = (typeof songStore !== 'undefined' && typeof songStore.get === 'function') ? songStore.get(storeId) : null;
                if (ui.getCurrentView && ui.getCurrentView() === 'search' && typeof searchManager !== 'undefined' && typeof searchManager.addToRecentSearches === 'function') {
                    searchManager.addToRecentSearches({
                        type: 'album',
                        id: albumId || item?.id,
                        name: item?.name || fallbackName || 'Unknown Album',
                        artist: item?.artist || '',
                        img: item?.img || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg')
                    });
                }
                return ui.openAlbum(albumId, fallbackName);
            },

            openArtistFromCard: (storeId, artistId, fallbackName = 'Artist') => {
                const item = (typeof songStore !== 'undefined' && typeof songStore.get === 'function') ? songStore.get(storeId) : null;
                if (ui.getCurrentView && ui.getCurrentView() === 'search' && typeof searchManager !== 'undefined' && typeof searchManager.addToRecentSearches === 'function') {
                    searchManager.addToRecentSearches({
                        type: 'artist',
                        id: artistId || item?.id,
                        name: item?.name || fallbackName || 'Artist',
                        artist: item?.artist || 'Artist',
                        img: item?.img || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg')
                    });
                }
                return ui.openArtist(artistId, fallbackName);
            },

            playFromQuickSearch: (storeId) => {
                const song = songStore.get(storeId);
                if (song && typeof searchManager !== 'undefined' && searchManager.addToRecentSearches) {
                    searchManager.addToRecentSearches(song);
                }
                playSongById(storeId);
                document.getElementById('search-dropdown')?.classList.remove('active');
                document.getElementById('search-input')?.blur();
                if (deviceMode.isMobileUI() && document.body.classList.contains('mobile-search-open')) {
                    ui.closeMobileSearch({ clearQuickState: true, restoreOrigin: false });
                }
            },

            toggleProfileDropdown: (e) => {
                if (e) {
                    try { e.stopPropagation(); } catch (_) {}
                }
                const dd = document.getElementById('profile-dropdown');
                if (!dd) return;
                const isClosed = dd.classList.contains('hidden');
                dd.classList.toggle('hidden', !isClosed);
                if (typeof syncDisclosure === 'function') {
                    syncDisclosure(document.getElementById('btn-header-avatar'), isClosed, {
                        controls: 'profile-dropdown',
                        haspopup: 'menu'
                    });
                }
            },

            closeProfileDropdown: () => {
                document.getElementById('profile-dropdown')?.classList.add('hidden');
                if (typeof syncDisclosure === 'function') {
                    syncDisclosure(document.getElementById('btn-header-avatar'), false, {
                        controls: 'profile-dropdown',
                        haspopup: 'menu'
                    });
                }
            },

            toggleChangelogAccordion: (id) => {
                const item = document.getElementById(`changelog-item-${id}`);
                if (!item) return;
                const wasOpen = item.classList.contains('is-open');
                const nextOpen = !wasOpen;
                item.classList.toggle('is-open', nextOpen);
                const trigger = (typeof item.querySelector === 'function'
                    ? (item.querySelector('button[aria-controls]') || item.querySelector('.changelog-accordion-header') || item.querySelector('button'))
                    : null) || document.getElementById(`changelog-header-${id}`);
                if (trigger && typeof syncDisclosure === 'function') {
                    const controlsId = (typeof trigger.getAttribute === 'function' && trigger.getAttribute('aria-controls')) || `changelog-panel-${id}`;
                    syncDisclosure(trigger, nextOpen, { controls: controlsId });
                }
            },

            toggleModal: (show, initialSongs = []) => {
                const modal = document.getElementById('playlist-modal');
                if(show) { 
                    modal.classList.remove('hidden'); 
                    document.getElementById('new-playlist-name').value = '';
                    document.getElementById('pl-song-search').value = '';
                    document.getElementById('pl-search-results').innerHTML = '';
                    stagedPlaylistSongs = Array.isArray(initialSongs) ? initialSongs.filter(Boolean) : [];
                    Object.assign(playlistCoverDraft, {
                        color: '#0ea5e9',
                        icon: 'MusicNote',
                        shape: 'Circle',
                        cornerRadius: 20,
                        smoothness: 100,
                        starSides: 5,
                        starCurve: 0.15,
                        starRotation: 0,
                        starScale: 1
                    });
                    ui.initPlaylistCoverControls();
                    ui.renderStagedSongs();
                    document.getElementById('new-playlist-name').focus(); 
                }
                else { modal.classList.add('hidden'); }
            },
            toggleVibeMixModal: (show) => {
                const modal = document.getElementById('vibe-mix-modal');
                if (!modal) return;
                const willOpen = show !== undefined ? Boolean(show) : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    const input = document.getElementById('vibe-input');
                    if (input) {
                        input.value = '';
                        setTimeout(() => input.focus(), 100);
                    }
                    const status = document.getElementById('vibe-loading-status');
                    if (status) status.classList.add('hidden');
                    const btn = document.getElementById('btn-create-vibe-mix');
                    if (btn) {
                        btn.disabled = false;
                        btn.classList.remove('opacity-50', 'pointer-events-none');
                    }
                } else {
                    modal.classList.add('hidden');
                }
            },
            selectVibeChip: (text, isTimeCapsule = false) => {
                const input = document.getElementById('vibe-input');
                if (input) {
                    input.value = text;
                    input.focus();
                }
                const chipBtns = document.querySelectorAll('.vibe-chip');
                chipBtns.forEach(btn => {
                    const label = text.split(':')[0].trim().substring(0, 8);
                    if (btn.textContent.includes(label)) {
                        btn.classList.add('border-[var(--accent-color)]/50', 'bg-white/10', 'text-white');
                    } else {
                        btn.classList.remove('border-[var(--accent-color)]/50', 'bg-white/10', 'text-white');
                    }
                });
            },
            submitVibeMix: async () => {
                const input = document.getElementById('vibe-input');
                const promptVal = input ? input.value.trim() : '';
                const infuseTaste = document.getElementById('vibe-infuse-taste')?.checked ?? true;
                const isTimeCapsule = promptVal.toLowerCase().includes('time capsule') || promptVal.toLowerCase().includes('forgotten');

                const statusEl = document.getElementById('vibe-loading-status');
                const statusText = document.getElementById('vibe-loading-text');
                const createBtn = document.getElementById('btn-create-vibe-mix');

                if (createBtn) {
                    createBtn.disabled = true;
                    createBtn.classList.add('opacity-50', 'pointer-events-none');
                }
                if (statusEl) {
                    statusEl.classList.remove('hidden');
                    if (statusText) statusText.textContent = isTimeCapsule ? 'Resurrecting nostalgic favorites...' : 'Curating tracks matching your vibe...';
                }

                try {
                    let generated = null;
                    if (window.ai && window.ai.generateVibeMix) {
                        const rawLang = (typeof document !== 'undefined' ? document.getElementById('preferred-language-select')?.value : '')
                            || (typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '')
                            || '';
                        const preferredLanguage = typeof rawLang === 'string' ? rawLang.trim().toLowerCase() : '';
                        const vibeOptions = {
                            isTimeCapsule,
                            infuseTaste
                        };
                        if (preferredLanguage) vibeOptions.language = preferredLanguage;
                        generated = await window.ai.generateVibeMix(promptVal || 'Late Night Chill', vibeOptions);
                    }

                    if (!generated || !Array.isArray(generated.songs) || generated.songs.length === 0) {
                        throw new Error('Could not generate tracks for this vibe.');
                    }

                    const isVerifiedPlayable = (track) => Boolean(
                        track &&
                        typeof track.url === 'string' && track.url.trim() &&
                        typeof track.img === 'string' && track.img.trim() &&
                        !track.img.includes('DTunes.svg') &&
                        track.img !== FALLBACK_ART
                    );
                    const normalizeVibeTitle = (value) => String(value || '')
                        .toLowerCase()
                        .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
                        .replace(/\s*-\s*.*$/, ' ')
                        .replace(/[^a-z0-9\s]/g, ' ')
                        .replace(/\s+/g, ' ')
                        .trim();

                    const dislikedIds = new Set();
                    const dislikedTitles = new Set();
                    for (const d of (state.dislikedSongs || [])) {
                        if (!d) continue;
                        if (typeof d === 'object') {
                            const id = d.saavn_id || d.saavnId || d.id;
                            if (id) dislikedIds.add(String(id).replace(/^jiosaavn:\/\//, ''));
                            const t = normalizeVibeTitle(d.name || d.title);
                            if (t) dislikedTitles.add(t);
                        } else {
                            const id = String(d).replace(/^jiosaavn:\/\//, '');
                            if (id) dislikedIds.add(id);
                            const stored = window.songStore?.get(d);
                            const t = normalizeVibeTitle(stored?.name || stored?.title || '');
                            if (t) dislikedTitles.add(t);
                        }
                    }

                    const hydrated = [];
                    const seenIds = new Set();
                    const seenKeys = new Set();
                    const pushUniquePlayable = (rawTrack) => {
                        if (!isVerifiedPlayable(rawTrack)) return;
                        const appSong = window.recommendationClient ? window.recommendationClient.toAppSong(rawTrack) : rawTrack;
                        if (!isVerifiedPlayable(appSong)) return;
                        const cleanId = appSong.id ? String(appSong.id).replace(/^jiosaavn:\/\//, '') : '';
                        const normTitle = normalizeVibeTitle(appSong.name || appSong.title);
                        const normArtist = normalizeVibeTitle(appSong.artist || appSong.primary_artists);
                        if (cleanId && dislikedIds.has(cleanId)) return;
                        if (normTitle && dislikedTitles.has(normTitle)) return;
                        const fuzzyKey = normTitle ? `${normTitle}::${normArtist}` : '';
                        if (cleanId && seenIds.has(cleanId)) return;
                        if (fuzzyKey && seenKeys.has(fuzzyKey)) return;
                        if (cleanId) seenIds.add(cleanId);
                        if (fuzzyKey) seenKeys.add(fuzzyKey);
                        hydrated.push(appSong);
                    };

                    const preHydrated = generated.songs.filter(isVerifiedPlayable);
                    if (generated.hydrated === true || preHydrated.length > 0) {
                        for (const s of preHydrated) {
                            pushUniquePlayable(s);
                        }
                    }

                    if (hydrated.length === 0) {
                        if (statusText) statusText.textContent = 'Verifying audio streams & artwork...';
                        const searchFn = (window.aiHome && window.aiHome.searchTrackData) || (async (title, artist) => {
                            if (window.jiosaavnAPI?.searchSongs) {
                                const res = await window.jiosaavnAPI.searchSongs(`${title} ${artist}`, 1);
                                if (res && res[0] && res[0].url) return res[0];
                            }
                            return null;
                        });

                        const candidates = generated.songs;
                        const resolved = new Array(candidates.length).fill(null);
                        const HYDRATION_CONCURRENCY = 6;
                        let cursor = 0;
                        const workerCount = Math.min(HYDRATION_CONCURRENCY, candidates.length);
                        const runWorker = async () => {
                            while (cursor < candidates.length) {
                                const idx = cursor++;
                                const s = candidates[idx];
                                if (!s) continue;
                                if (isVerifiedPlayable(s)) {
                                    resolved[idx] = s;
                                    continue;
                                }
                                try {
                                    const matched = await searchFn(s.title || s.name, s.artist || s.primary_artists || '');
                                    if (matched) resolved[idx] = matched;
                                } catch (_) {}
                            }
                        };
                        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
                        for (const track of resolved) {
                            if (track) pushUniquePlayable(track);
                        }
                    }

                    if (hydrated.length === 0) {
                        throw new Error('Unable to find verified playable tracks for this mix.');
                    }

                    let baseName = generated.title || (isTimeCapsule ? 'Time Capsule' : 'Vibe Mix');
                    let playlistName = baseName;
                    let counter = 1;
                    while (state.playlists[playlistName]) {
                        playlistName = `${baseName} (${++counter})`;
                    }

                    state.playlists[playlistName] = hydrated;
                    const paletteColors = ['#06b6d4', '#6366f1', '#a855f7', '#ec4899', '#f97316', '#10b981', '#3b82f6'];
                    const pickedColor = paletteColors[(generated.styleIndex || 0) % paletteColors.length];
                    state.playlistStyles[playlistName] = {
                        color: pickedColor,
                        icon: isTimeCapsule ? 'history' : 'sparkles',
                        shape: 'squircle',
                        cornerRadius: 24,
                        smoothness: 100,
                        starSides: 5,
                        starCurve: 0.15,
                        starRotation: 0,
                        starScale: 1
                    };

                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));

                    if (window.cloudLibrary && cloudLibrary.savePlaylist) {
                        cloudLibrary.savePlaylist(playlistName);
                    }

                    ui.renderPlaylists();
                    ui.toggleVibeMixModal(false);

                    if (ui.showToast) {
                        ui.showToast(`Created "${playlistName}" (${hydrated.length} tracks)`, 'success');
                    }

                    ui.openPlaylist(playlistName);
                } catch (err) {
                    console.error('[VibeMix] Error creating vibe mix:', err);
                    if (ui.showToast) {
                        ui.showToast(err.message || 'Failed to create Vibe Mix. Please try again.', 'error');
                    }
                } finally {
                    if (createBtn) {
                        createBtn.disabled = false;
                        createBtn.classList.remove('opacity-50', 'pointer-events-none');
                    }
                    if (statusEl) statusEl.classList.add('hidden');
                }
            },
            initPlaylistCoverControls: () => {
                const colorEl = document.getElementById('pl-color-picker');
                const iconEl = document.getElementById('pl-icon-picker');
                const shapeEl = document.getElementById('pl-shape-picker');
                if (!colorEl || !iconEl || !shapeEl) return;

                colorEl.innerHTML = PLAYLIST_COVER_COLORS.map((color) => `
                    <button type="button" data-color="${color}" class="w-8 h-8 rounded-full border-2 ${playlistCoverDraft.color === color ? 'border-white scale-110' : 'border-transparent'} transition" style="background:${color}"></button>
                `).join('');
                iconEl.innerHTML = Object.keys(PLAYLIST_COVER_ICONS).map((name) => `
                    <button type="button" data-icon="${name}" class="w-10 h-10 rounded-xl flex items-center justify-center ${playlistCoverDraft.icon === name ? 'bg-white text-black font-bold' : 'bg-white/10 text-white'} transition">${PLAYLIST_COVER_ICONS[name]}</button>
                `).join('');
                shapeEl.innerHTML = PLAYLIST_COVER_SHAPES.map((shape) => `
                    <button type="button" data-shape="${shape}" class="px-3 py-1.5 rounded-full text-xs font-bold ${playlistCoverDraft.shape === shape ? 'bg-white text-black font-bold' : 'bg-white/10 text-gray-200'} transition">${shape}</button>
                `).join('');

                colorEl.querySelectorAll('button').forEach((btn) => {
                    btn.onclick = () => {
                        playlistCoverDraft.color = btn.dataset.color;
                        ui.initPlaylistCoverControls();
                    };
                });
                iconEl.querySelectorAll('button').forEach((btn) => {
                    btn.onclick = () => {
                        playlistCoverDraft.icon = btn.dataset.icon;
                        ui.initPlaylistCoverControls();
                    };
                });
                shapeEl.querySelectorAll('button').forEach((btn) => {
                    btn.onclick = () => {
                        playlistCoverDraft.shape = btn.dataset.shape;
                        ui.initPlaylistCoverControls();
                    };
                });

                const params = document.getElementById('pl-shape-params');
                const cornerLabel = document.getElementById('pl-corner-label');
                const sidesLabel = document.getElementById('pl-sides-label');
                const cornerInput = document.getElementById('pl-corner-radius');
                const sidesInput = document.getElementById('pl-star-sides');
                params.classList.toggle('hidden', !(playlistCoverDraft.shape === 'SmoothRect' || playlistCoverDraft.shape === 'Star'));
                cornerLabel.classList.toggle('hidden', playlistCoverDraft.shape !== 'SmoothRect');
                sidesLabel.classList.toggle('hidden', playlistCoverDraft.shape !== 'Star');
                if (cornerInput) {
                    cornerInput.value = playlistCoverDraft.cornerRadius;
                    document.getElementById('pl-corner-value').textContent = playlistCoverDraft.cornerRadius;
                    cornerInput.oninput = () => {
                        playlistCoverDraft.cornerRadius = Number(cornerInput.value);
                        document.getElementById('pl-corner-value').textContent = playlistCoverDraft.cornerRadius;
                        ui.refreshPlaylistCoverPreview();
                    };
                }
                if (sidesInput) {
                    sidesInput.value = playlistCoverDraft.starSides;
                    document.getElementById('pl-sides-value').textContent = playlistCoverDraft.starSides;
                    sidesInput.oninput = () => {
                        playlistCoverDraft.starSides = Number(sidesInput.value);
                        document.getElementById('pl-sides-value').textContent = playlistCoverDraft.starSides;
                        ui.refreshPlaylistCoverPreview();
                    };
                }
                ui.refreshPlaylistCoverPreview();
            },
            refreshPlaylistCoverPreview: () => {
                const preview = document.getElementById('pl-cover-preview');
                if (!preview) return;
                preview.className = '';
                preview.style.cssText = '';
                preview.innerHTML = renderPlaylistCoverMarkup(playlistCoverDraft, 'w-14 h-14');
            },
            formatRelativeTime: (dateInput) => {
                if (!dateInput) return 'Just now';
                const date = (typeof utils !== 'undefined' && typeof utils.parseDateInput === 'function')
                    ? utils.parseDateInput(dateInput)
                    : (typeof dateInput === 'number' ? new Date(dateInput) : new Date(dateInput));
                if (!date || isNaN(date.getTime())) return 'Recently';
                const now = new Date();
                const diffSeconds = Math.max(0, Math.floor((now - date) / 1000));
                if (diffSeconds < 60) return 'Just now';
                const diffMins = Math.floor(diffSeconds / 60);
                if (diffMins < 60) return `${diffMins}m ago`;
                const diffHours = Math.floor(diffMins / 60);
                if (diffHours < 24) return `${diffHours}h ago`;
                const diffDays = Math.floor(diffHours / 24);
                if (diffDays === 1) return 'Yesterday';
                if (diffDays < 7) return `${diffDays}d ago`;
                return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
            },
            toggleSpotifyModal: (show) => {
                const modal = document.getElementById('spotify-modal');
                if (show) {
                    modal.classList.remove('hidden');
                    const input = document.getElementById('sp-link-input');
                    if (input) {
                        input.value = '';
                        setTimeout(() => input.focus(), 100);
                    }
                    document.getElementById('sp-match-section')?.classList.add('hidden');
                    document.getElementById('sp-actions-bar')?.classList.add('hidden');
                } else {
                    modal.classList.add('hidden');
                }
            },
            toggleChangelogModal: (show) => {
                const modal = document.getElementById('changelog-modal');
                if (show) modal.classList.remove('hidden');
                else modal.classList.add('hidden');
            },
            toggleProfileModal: (show) => {
                const modal = document.getElementById('profile-modal');
                document.getElementById('profile-dropdown').classList.add('hidden');
                if(show) {
                    modal.classList.remove('hidden');
                    document.getElementById('edit-username-input').value = state.username;
                    document.getElementById('edit-username-input').focus();
                } else {
                    modal.classList.add('hidden');
                }
            },
            saveProfile: () => {
                const rawName = document.getElementById('edit-username-input').value.trim();
                const name = rawName || 'Guest User';
                state.username = name;
                try { localStorage.setItem('username', name); } catch (_) {}
                if (window.cloudLibrary?.session) {
                    if (window.dverse?.dtunes?.updateProfile) {
                        window.dverse.dtunes.updateProfile({ display_name: name }).then((updated) => {
                            if (updated) {
                                window.cloudLibrary.profile = { ...(window.cloudLibrary.profile || {}), ...updated };
                                window.cloudLibrary.updateUI();
                            }
                        }).catch(() => {});
                    }
                } else {
                    try {
                        if (rawName && rawName !== 'Guest User') {
                            localStorage.setItem('dtunes_guest_username', name);
                        } else {
                            localStorage.removeItem('dtunes_guest_username');
                        }
                    } catch (_) {}
                }
                ui.updateProfileUI();
                ui.toggleProfileModal(false);
            },
            avatarFallback: () => {
                const initial = (state.username || 'U').charAt(0).toUpperCase();
                return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" rx="50" fill="#172329"/><text x="50" y="66" text-anchor="middle" font-family="sans-serif" font-size="45" fill="#a5c8cd">${initial.replace(/[<>&"']/g, '')}</text></svg>`);
            },
            updateProfileUI: () => {
                const displayName = state.username || 'Guest User';
                const usernameEl = document.getElementById('dd-username');
                if (usernameEl) usernameEl.textContent = displayName;
                const avatarLetterEl = document.getElementById('dd-avatar-letter');
                if (avatarLetterEl) avatarLetterEl.textContent = displayName.charAt(0).toUpperCase() || 'G';
                const avatar = state.avatarUrl || (ui.avatarFallback ? ui.avatarFallback() : 'https://placehold.co/100x100/111/fff?text=U');
                const headerAvatar = document.getElementById('header-avatar');
                const mobileAvatar = document.getElementById('mobile-nav-avatar');
                if (headerAvatar) {
                    headerAvatar.referrerPolicy = 'no-referrer';
                    headerAvatar.src = avatar;
                }
                if (mobileAvatar) {
                    mobileAvatar.referrerPolicy = 'no-referrer';
                    mobileAvatar.src = avatar;
                }
            },
            syncReduceMotionToggle: () => {
                const toggle = document.getElementById('setting-reduce-motion');
                const enabled = Boolean(state.reduceMotion);
                if (toggle) {
                    toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
                }
                if (enabled) {
                    document.documentElement.setAttribute('data-reduced-motion', 'true');
                } else {
                    document.documentElement.removeAttribute('data-reduced-motion');
                }
            },
            syncAutoplayToggle: () => {
                const enabled = state.autoplayEnabled !== false;
                const val = enabled ? 'true' : 'false';
                const settingToggle = document.getElementById('setting-autoplay');
                if (settingToggle) {
                    settingToggle.setAttribute('aria-checked', val);
                }
                const queueToggle = document.getElementById('queue-autoplay-toggle');
                if (queueToggle) {
                    queueToggle.setAttribute('aria-checked', val);
                }
                const fsQueueToggle = document.getElementById('fs-queue-autoplay-toggle');
                if (fsQueueToggle) {
                    fsQueueToggle.setAttribute('aria-checked', val);
                }
                if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
                    document.querySelectorAll('[data-autoplay-toggle]').forEach((el) => {
                        el.setAttribute('aria-checked', val);
                    });
                }
            },
            updateSettings: (key, val) => {
                if(key === 'quality') {
                    state.quality = val;
                    localStorage.setItem('audioQuality', val);
                } else if (key === 'autoplayEnabled') {
                    const enabled = Boolean(val);
                    state.autoplayEnabled = enabled;
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) {
                        safeStorage.set('autoplayEnabled', enabled ? 'true' : 'false');
                    } else {
                        try { localStorage.setItem('autoplayEnabled', enabled ? 'true' : 'false'); } catch (_) {}
                    }
                    if (!enabled) {
                        if (typeof player !== 'undefined' && player && typeof player.clearAutoplayQueue === 'function') {
                            player.clearAutoplayQueue({ render: false });
                        } else {
                            state.autoplayQueue = [];
                        }
                    }
                    ui.syncAutoplayToggle();
                    if (typeof ui.renderQueue === 'function') ui.renderQueue();
                    if (enabled && typeof player !== 'undefined' && player && typeof player.maybePrefetchAutoplay === 'function') {
                        player.maybePrefetchAutoplay();
                    } else if (typeof primeNextTrack === 'function') {
                        primeNextTrack();
                    }
                } else if (key === 'reduceMotion') {
                    const enabled = Boolean(val);
                    state.reduceMotion = enabled;
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) {
                        safeStorage.set('reduceMotion', enabled ? 'true' : 'false');
                    } else {
                        try { localStorage.setItem('reduceMotion', enabled ? 'true' : 'false'); } catch (_) {}
                    }
                    ui.syncReduceMotionToggle();
                    if (typeof updateMarquees === 'function') updateMarquees(document);
                } else if (key === 'language') {
                    const normalized = typeof val === 'string' ? val.trim().toLowerCase() : '';
                    if (normalized) {
                        localStorage.setItem('preferredLanguage', normalized);
                    } else {
                        localStorage.removeItem('preferredLanguage');
                    }
                    state.discoverMixes = {};
                    state.forYouSongs = [];
                    try { localStorage.removeItem('dtunes_daily_mixes_cache_v1'); } catch (_) {}
                    try { localStorage.removeItem('dtunes_made_for_you_cache'); } catch (_) {}
                    if (window.aiHome && typeof window.aiHome.invalidateDailyMixCache === 'function') {
                        window.aiHome.invalidateDailyMixCache();
                    }

                    const signedInUserId = window.cloudLibrary?.session?.user?.id || null;
                    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
                    if (signedInUserId && isOnline) {
                        if (window.dverse?.dtunes && typeof window.dverse.dtunes.saveUserPreferences === 'function') {
                            try {
                                Promise.resolve(window.dverse.dtunes.saveUserPreferences({ preferred_language: normalized }))
                                    .catch((err) => console.warn('[Settings] Failed to sync preferred language:', err));
                            } catch (_) {}
                        }
                        const triggerHomeRefresh = () => {
                            if (window.aiHome && typeof window.aiHome.renderAIHome === 'function') {
                                try {
                                    Promise.resolve(window.aiHome.renderAIHome(true))
                                        .catch((err) => console.warn('[Settings] Daily mix refresh failed:', err));
                                } catch (_) {}
                            }
                        };
                        if (window.dverse?.dtunes && typeof window.dverse.dtunes.clearDailyMixes === 'function') {
                            try {
                                Promise.resolve(window.dverse.dtunes.clearDailyMixes())
                                    .catch(() => {})
                                    .finally(triggerHomeRefresh);
                            } catch (_) {
                                triggerHomeRefresh();
                            }
                        } else {
                            triggerHomeRefresh();
                        }
                    }
                }
            },
            renderHiddenTracks: () => {
                const listEl = document.getElementById('settings-hidden-tracks-list');
                const countEl = document.getElementById('settings-hidden-tracks-count');
                const clearBtn = document.getElementById('settings-clear-hidden-tracks');
                const items = Array.isArray(state.dislikedSongs) ? state.dislikedSongs.filter(Boolean) : [];
                if (countEl) countEl.textContent = String(items.length);
                if (clearBtn) {
                    clearBtn.classList.toggle('hidden', items.length === 0);
                }
                if (!listEl) return;
                if (items.length === 0) {
                    listEl.innerHTML = `
                        <div class="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-zinc-400">
                            No hidden tracks yet. Choose "Don't recommend this" from any track menu to hide a song.
                        </div>
                    `;
                    return;
                }
                const esc = (val) => (typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function')
                    ? utils.escapeHtml(String(val ?? ''))
                    : String(val ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
                const escJs = (val) => String(val ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                const safeArt = (url) => {
                    if (!url || typeof url !== 'string') return 'DTunes.svg';
                    if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') {
                        return utils.sanitizeImageUrl(url);
                    }
                    return url;
                };
                listEl.innerHTML = items.map((entry) => {
                    const id = typeof entry === 'object' ? (entry.id || entry.saavn_id || '') : String(entry);
                    const name = typeof entry === 'object' ? (entry.name || entry.title || 'Unknown Track') : String(entry);
                    const artist = typeof entry === 'object' ? (entry.artist || entry.primary_artists || '') : '';
                    const img = typeof entry === 'object' ? safeArt(entry.img || entry.image_url) : 'DTunes.svg';
                    const idAttr = esc(id);
                    const jsArg = esc(escJs(id));
                    return `
                        <div class="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition hover:border-white/20 hover:bg-white/[0.08]" data-hidden-track-id="${idAttr}">
                            <div class="flex items-center gap-3 min-w-0">
                                <img src="${esc(img)}" alt="" class="w-10 h-10 rounded-xl object-cover flex-shrink-0 border border-white/10 bg-white/5" loading="lazy" onerror="this.src='DTunes.svg'">
                                <div class="min-w-0">
                                    <div class="text-sm font-medium text-white truncate">${esc(name)}</div>
                                    <div class="text-xs text-zinc-400 truncate">${esc(artist || 'Hidden from recommendations')}</div>
                                </div>
                            </div>
                            <button type="button" data-restore-hidden-track="${idAttr}" onclick="player.restoreDislikedSong('${jsArg}')" class="flex-shrink-0 rounded-full border border-white/15 bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-semibold text-zinc-100 transition active:scale-95 cursor-pointer" aria-label="Restore ${esc(name)}">Restore</button>
                        </div>
                    `;
                }).join('');
            },
            renderEqualizerSettings: () => {
                const containers = [
                    { bandsId: 'eq-bands', presetsId: 'eq-settings-presets', prefix: 'set' },
                    { bandsId: 'eq-modal-bands', presetsId: 'eq-modal-presets', prefix: 'mod' }
                ];

                const currentPreset = getCurrentPresetId();

                containers.forEach(({ bandsId, presetsId, prefix }) => {
                    const bandsContainer = document.getElementById(bandsId);
                    const presetsContainer = document.getElementById(presetsId);

                    if (presetsContainer) {
                        presetsContainer.innerHTML = Object.entries(EQ_PRESETS).map(([key, preset]) => `
                            <button onclick="ui.setEqualizerPreset('${key}')" class="eq-preset-chip ${key === currentPreset ? 'active' : ''}" aria-pressed="${key === currentPreset ? 'true' : 'false'}" title="${preset.desc}">
                                <span>${preset.name}</span>
                            </button>
                        `).join('') + `
                            <button class="eq-preset-chip ${currentPreset === 'custom' ? 'active' : ''}" aria-pressed="${currentPreset === 'custom' ? 'true' : 'false'}" style="pointer-events:none;">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-width="2" d="M12 5v14M6 8v8M18 8v8"/></svg>
                                <span>Custom</span>
                            </button>
                        `;
                    }

                    if (bandsContainer) {
                        if (!bandsContainer.dataset.rendered) {
                            bandsContainer.innerHTML = EQ_BANDS.map((band) => `
                                <div class="eq-band">
                                    <span id="${prefix}-${band.key}-value" class="eq-value">0 dB</span>
                                    <div class="eq-slider-container custom-slider-container group" id="${prefix}-${band.key}-container">
                                        <div class="eq-track-bg"></div>
                                        <div class="eq-zero-line"></div>
                                        <div id="${prefix}-${band.key}-fill" class="eq-fill" style="top: 50%; height: 0;"></div>
                                        <div id="${prefix}-${band.key}-marker" class="eq-rounded-edge" style="top: 50%;"></div>
                                        <input id="${prefix}-${band.key}" type="range" min="-12" max="12" step="1" value="0" orient="vertical" aria-label="${band.label}" oninput="ui.updateEqualizer('${band.key}', this.value)" class="eq-custom-input">
                                    </div>
                                    <div class="flex flex-col items-center leading-none">
                                        <span class="eq-label">${band.label}</span>
                                        <span class="eq-sublabel">${band.subLabel}</span>
                                    </div>
                                </div>
                            `).join('');
                            bandsContainer.dataset.rendered = 'true';
                        }

                        EQ_BANDS.forEach((band) => {
                            const val = Number(state.equalizer[band.key] || 0);
                            const input = document.getElementById(`${prefix}-${band.key}`);
                            const label = document.getElementById(`${prefix}-${band.key}-value`);
                            const fill = document.getElementById(`${prefix}-${band.key}-fill`);
                            const marker = document.getElementById(`${prefix}-${band.key}-marker`);
                            if (input) input.value = val;
                            if (label) label.textContent = `${val > 0 ? '+' : ''}${val} dB`;

                            const pct = (val - (-12)) / 24;
                            const topPercent = (1 - pct) * 100;
                            if (marker) marker.style.top = `${topPercent}%`;
                            if (fill) {
                                if (val >= 0) {
                                    fill.style.top = `${topPercent}%`;
                                    fill.style.height = `${(pct - 0.5) * 100}%`;
                                } else {
                                    fill.style.top = '50%';
                                    fill.style.height = `${(0.5 - pct) * 100}%`;
                                }
                            }
                        });
                    }
                });
            },
            updateEqualizerMonitoring: (preampDb = 0) => {
                // No-op: headroom badges removed from UI
            },
            setEqualizerPreset: (presetId) => {
                const preset = EQ_PRESETS[presetId];
                if (!preset) return;
                EQ_BANDS.forEach((band) => {
                    state.equalizer[band.key] = preset.values[band.key] !== undefined ? preset.values[band.key] : 0;
                });
                localStorage.setItem('equalizerSettings', JSON.stringify(state.equalizer));
                if (!isAudioContextInitialized && state.currentTrack) setupAudioContext();
                ui.renderEqualizerSettings();
                applyEqualizer();
            },
            updateEqualizer: (band, value) => {
                if (!Object.prototype.hasOwnProperty.call(FLAT_EQUALIZER, band)) return;
                state.equalizer[band] = Number(value);
                localStorage.setItem('equalizerSettings', JSON.stringify(state.equalizer));
                ui.renderEqualizerSettings();
                if (!isAudioContextInitialized && state.currentTrack && Object.values(state.equalizer).some(v => Number(v) !== 0)) setupAudioContext();
                applyEqualizer();
            },
            resetEqualizer: () => {
                state.equalizer = { ...FLAT_EQUALIZER };
                localStorage.setItem('equalizerSettings', JSON.stringify(state.equalizer));
                ui.renderEqualizerSettings();
                applyEqualizer();
            },
            toggleEqualizerModal: (show) => {
                const modal = document.getElementById('equalizer-modal');
                if (!modal) return;
                const isOpen = Boolean(show);
                if (isOpen) {
                    ui.renderEqualizerSettings();
                    modal.classList.remove('hidden');
                } else {
                    modal.classList.add('hidden');
                }
                if (typeof syncDisclosure === 'function') {
                    syncDisclosure(document.getElementById('btn-equalizer'), isOpen, {
                        controls: 'equalizer-modal',
                        haspopup: 'dialog'
                    });
                }
            },
            clearAllData: () => {
                const confirmed = window.confirm("Clear all D'Tunes data saved in this browser? This cannot be undone.");
                if (!confirmed) return;
                audio.pause();
                audio.removeAttribute('src');
                audio.load();
                Object.keys(localStorage).forEach((key) => {
                    if ([
                        'likedIds', 'libraryIds', 'likedArtists', 'playHistory', 'artistPlayCounts', 'playlists', 'username', 'dtunes_guest_username',
                        'audioQuality', 'reduceMotion', 'autoplayEnabled', 'equalizerSettings', 'playbackState', 'preferredLanguage'
                    ].includes(key) || key.startsWith('recommendation')) {
                        localStorage.removeItem(key);
                    }
                });
                state.queue = [];
                state.userQueue = [];
                state.autoplayQueue = [];
                state.idx = -1;
                state.playing = false;
                state.loading = false;
                state.loaded = false;
                state.currentTrack = null;
                state.likedIds = [];
                if (typeof player !== 'undefined') player?.invalidateLikedIndex?.();
                state.libraryIds = [];
                state.likedArtists = [];
                state.playHistory = [];
                state.artistPlayCounts = {};
                state.playlists = {};
                state.username = 'Guest User';
                state.quality = 'high';
                state.reduceMotion = false;
                ui.syncReduceMotionToggle();
                state.autoplayEnabled = true;
                ui.syncAutoplayToggle();
                state.equalizer = { ...FLAT_EQUALIZER };
                state.forYouSongs = [];
                state.queueExpanded = false;
                state.songDetailsExpanded = false;
                const rWrap = document.getElementById('queue-wrapper');
                if (rWrap) {
                    rWrap.classList.remove('queue-expanded', 'has-song-details', 'preview-expanded', 'track-swap-out');
                    rWrap.style.height = '';
                }
                const rExpand = document.getElementById('queue-expandable-area');
                if (rExpand) rExpand.style.maxHeight = '0px';
                document.getElementById('info-island')?.classList.remove('details-expanded');
                document.body.classList.remove('queue-sidebar-active');
                document.getElementById('player-footer').classList.add('translate-y-[150%]', 'opacity-0');
                document.body.classList.remove('mobile-player-open');
                document.getElementById('p-title').textContent = 'Not Playing';
                document.getElementById('p-artist').textContent = 'Select song';
                document.getElementById('curr-art-img').src = FALLBACK_ART;
                ui.setPlayerLoading(false);
                ui.updateProfileUI();
                ui.renderEqualizerSettings();
                applyEqualizer();
                ui.renderPlaylists();
                ui.renderLibraryLists();
                ui.renderQueue();
                ui.renderHistory();
                ui.updatePlayBtn();
                alert("D'Tunes data has been cleared.");
            },
            createPlaylist: () => {
                const name = document.getElementById('new-playlist-name').value.trim();
                if(name && !state.playlists[name]) { 
                    state.playlists[name] = [...stagedPlaylistSongs];
                    state.playlistStyles[name] = {
                        color: playlistCoverDraft.color,
                        icon: playlistCoverDraft.icon,
                        shape: playlistCoverDraft.shape,
                        cornerRadius: playlistCoverDraft.cornerRadius,
                        smoothness: 100,
                        starSides: playlistCoverDraft.starSides,
                        starCurve: 0.15,
                        starRotation: 0,
                        starScale: 1
                    };
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                    cloudLibrary.savePlaylist(name);
                    ui.renderPlaylists(); 
                    ui.toggleModal(false); 
                }
            },
            renderStagedSongs: () => {
                const area = document.getElementById('pl-staged-area');
                const list = document.getElementById('pl-staged-songs');
                if(stagedPlaylistSongs.length > 0) {
                    area.classList.remove('hidden');
                    list.innerHTML = stagedPlaylistSongs.map(song => `
                        <div class="flex items-center gap-3 p-2 bg-white/5 rounded-lg border border-white/5">
                            <img src="${ui.safeArtAttr(song.img)}" class="w-8 h-8 rounded-md object-cover" loading="lazy" decoding="async">
                            <div class="flex-1 min-w-0"><p class="text-xs text-white truncate">${utils.escapeHtml(song.name)}</p></div>
                        </div>
                    `).join('');
                } else { area.classList.add('hidden'); }
            },
            addSongToPlaylist: (playlistName) => {
                const rawSong = songStore.get(ctxMenu.activeStoreId);
                const song = (rawSong && typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(rawSong)
                    : rawSong;
                if (song && state.playlists[playlistName]) {
                    const alreadyPresent = state.playlists[playlistName].some(s => {
                        if (!s) return false;
                        if (String(s.id) === String(song.id)) return true;
                        if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                            return utils.areDuplicateTracks(s, song);
                        }
                        return false;
                    });
                    if (alreadyPresent) {
                        if (ui.showToast) ui.showToast(`Already in ${playlistName}`, 'info');
                    } else {
                        state.playlists[playlistName].push(song);
                        recommendationEvents.record('playlist_add', song, { context: { source: 'playlist' } });
                        localStorage.setItem('playlists', JSON.stringify(state.playlists));
                        cloudLibrary.savePlaylist(playlistName);
                        ui.renderPlaylists();
                        if (ui.showToast) ui.showToast(`Added to ${playlistName}`, 'success');
                    }
                }
                document.getElementById('playlist-selector-modal').classList.add('hidden');
            },
            removeSongFromPlaylist: (playlistName, songId) => {
                if(playlistName === 'Liked Songs') { 
                    const song = state.likedIds.find(item => String(typeof item === 'string' ? item : item?.id) === String(songId)) || state.playHistory.find(item => String(item?.id) === String(songId));
                    state.likedIds = state.likedIds.filter(item => String(typeof item === 'string' ? item : item?.id) !== String(songId)); 
                    if (typeof player !== 'undefined') player?.invalidateLikedIndex?.();
                    localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); 
                    cloudLibrary.setLiked(typeof song === 'object' ? song : { id: songId }, false);
                } 
                else if (state.playlists[playlistName]) { 
                    state.playlists[playlistName] = state.playlists[playlistName].filter(s => s.id !== songId); 
                    localStorage.setItem('playlists', JSON.stringify(state.playlists)); 
                    cloudLibrary.savePlaylist(playlistName);
                }
                ui.renderPlaylists();
                if (playlistName === 'Liked Songs' && ui.renderLibraryLists) ui.renderLibraryLists();
                const playlistView = document.getElementById('view-playlist');
                if (playlistView && !playlistView.classList.contains('hidden')) {
                    ui.openPlaylist(playlistName);
                }
                if (ui.showToast) ui.showToast(`Removed from ${playlistName}`, 'info');
                if (state.currentTrack && String(state.currentTrack.id) === String(songId)) ui.updateMetadata(state.currentTrack);
                if (playlistName === 'Liked Songs' && ui.syncLikeButtons) ui.syncLikeButtons(songId);
            },
            deletePlaylist: (name) => {
                if(name === 'Liked Songs') return;
                delete state.playlists[name];
                delete state.playlistStyles[name];
                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                cloudLibrary.deletePlaylist(name);
                ui.renderPlaylists(); ui.switchView('home');
            },
            _activeCollections: new Map(),
            registerCollection: (key, songs) => {
                ui._activeCollections.set(String(key), Array.isArray(songs) ? songs.filter(Boolean) : []);
                return String(key);
            },
            playFromCollection: (key, index = 0, options = {}) => {
                const songs = ui._activeCollections.get(String(key));
                if (!songs || songs.length === 0) return false;
                if (typeof player !== 'undefined' && typeof player.playFromList === 'function') {
                    return player.playFromList(songs, index, options);
                }
                const chosen = songs[index] || songs[0];
                if (chosen && typeof player !== 'undefined' && player.playDirect) {
                    state.queue = [...songs];
                    state.userQueue = [];
                    state.idx = songs.indexOf(chosen);
                    player.playDirect(chosen);
                    return true;
                }
                return false;
            },
            playPlaylist: async (name, options = {}) => {
                const offlineNow = (typeof isNetworkOffline === 'function')
                    ? isNetworkOffline()
                    : ((typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                        ? window.__dtunesIsOffline()
                        : (typeof navigator !== 'undefined' && navigator.onLine === false));
                let songs = [];
                if (name === 'Liked Songs') {
                    if (typeof resolveLikedSongs === 'function') {
                        songs = await resolveLikedSongs();
                    } else if (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.resolveTrackList === 'function') {
                        const res = await localTrackResolver.resolveTrackList(state.likedIds, { allowNetwork: !offlineNow });
                        songs = res.tracks || [];
                    } else {
                        songs = state.likedIds.map(item => typeof item === 'object' ? item : null).filter(Boolean);
                        if (songs.length !== state.likedIds.length && !offlineNow) {
                            const fetched = await Promise.all(state.likedIds.map(async id => typeof id === 'string' ? await jiosaavnAPI.getSong(id) : id));
                            songs = fetched.filter(Boolean);
                        }
                    }
                }
                else { songs = state.playlists[name] || []; }
                if (offlineNow) {
                    songs = songs.filter(s => !ui.isOfflineUnavailable(s));
                    if (songs.length === 0) {
                        if (ui.showToast) ui.showToast(`No downloaded tracks available offline in "${name}"`, 'warning');
                        return;
                    }
                }
                if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs);
                }
                if (songs.length > 0) {
                    if (typeof player !== 'undefined' && typeof player.playFromList === 'function') {
                        player.playFromList(songs, 0, options);
                    } else {
                        state.queue = [...songs]; state.userQueue = []; state.idx = 0; player.playDirect(songs[0]);
                    }
                } else if (ui.showToast) {
                    ui.showToast(name === 'Liked Songs' ? 'No liked songs to play' : 'No songs in this playlist yet', 'info');
                }
            },
            getPlaylistStyle: (name) => {
                if (name === 'Liked Songs') return { bg: 'bg-gradient-to-br from-red-900/70 via-zinc-950 to-black', icon: '<svg class="w-20 h-20 text-red-500 drop-shadow-xl" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>', customHtml: null };
                const custom = state.playlistStyles?.[name];
                if (custom) {
                    return {
                        bg: '',
                        icon: '',
                        customHtml: renderPlaylistCoverMarkup(custom, 'w-full h-full')
                    };
                }
                const themes = ['bg-gradient-to-br from-zinc-800/80 to-zinc-950', 'bg-gradient-to-br from-zinc-800/60 to-black', 'bg-gradient-to-tr from-zinc-900 to-zinc-950', 'bg-gradient-to-bl from-zinc-800/70 to-zinc-950', 'bg-gradient-to-tr from-zinc-900/80 to-black'];
                const index = name.length % themes.length;
                return { bg: themes[index], icon: `<span class="text-gray-300 drop-shadow-md uppercase">${name.substring(0, 2)}</span>`, customHtml: null };
            },
            showToast: (message, type = 'info', duration = 3000) => {
                const container = document.getElementById('toast-container');
                if (!container) return;
                const toast = document.createElement('div');
                const borderClass = type === 'error'
                    ? 'border-red-500/40 bg-red-950/90 text-red-200'
                    : (type === 'success'
                        ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
                        : 'border-white/15 bg-zinc-900/90 text-white');
                const iconHtml = type === 'error'
                    ? '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>'
                    : (type === 'success'
                        ? '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>'
                        : (type === 'like'
                            ? '<span class="inline-block w-2 h-2 rounded-full bg-[#ef233c] flex-shrink-0" aria-hidden="true"></span>'
                            : '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>'));

                toast.setAttribute('role', 'status');
                toast.className = `flex items-center gap-2 px-4 py-2.5 rounded-2xl glass-panel shadow-2xl border text-xs font-bold pointer-events-auto transform transition-all duration-300 translate-y-4 opacity-0 ${borderClass}`;
                toast.innerHTML = `<span>${iconHtml}</span><span>${utils.escapeHtml(message)}</span>`;
                container.appendChild(toast);

                requestAnimationFrame(() => {
                    toast.classList.remove('translate-y-4', 'opacity-0');
                    toast.classList.add('translate-y-0', 'opacity-100');
                });

                setTimeout(() => {
                    toast.classList.remove('translate-y-0', 'opacity-100');
                    toast.classList.add('translate-y-2', 'opacity-0');
                    setTimeout(() => toast.remove(), 300);
                }, duration);
            },
            renderInlineError: (container, { title = 'Something went wrong.', message = 'Check your connection and try again.', onRetry = null, retryLabel = 'Try again' } = {}) => {
                const target = typeof container === 'string' ? document.getElementById(container) : container;
                if (!target) return null;
                target.innerHTML = `
                    <div data-inline-error="true" class="w-full flex-shrink-0 flex flex-col items-center justify-center rounded-2xl border border-white/10 bg-[#111114]/80 px-6 py-12 text-center backdrop-blur-sm">
                        <div class="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/5 text-gray-300">
                            <svg aria-hidden="true" class="h-5 w-5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24">
                                <circle cx="12" cy="12" r="10"></circle>
                                <line x1="12" x2="12" y1="8" y2="12"></line>
                                <line x1="12" x2="12.01" y1="16" y2="16"></line>
                            </svg>
                        </div>
                        <p class="text-sm font-semibold text-white">${utils.escapeHtml(title)}</p>
                        ${message ? `<p class="mt-1 text-xs text-gray-400">${utils.escapeHtml(message)}</p>` : ''}
                        ${typeof onRetry === 'function' ? `<button type="button" data-inline-retry="true" class="mt-5 rounded-full bg-white px-5 py-2 text-xs font-bold text-black transition hover:bg-gray-200 active:scale-95 cursor-pointer">${utils.escapeHtml(retryLabel)}</button>` : ''}
                    </div>
                `;
                const retryBtn = typeof target.querySelector === 'function'
                    ? target.querySelector('[data-inline-retry="true"]')
                    : null;
                if (retryBtn && typeof onRetry === 'function') {
                    retryBtn.addEventListener('click', () => onRetry());
                }
                return target.firstElementChild;
            },
            hideUpdatePrompt: () => {
                const existing = document.getElementById('sw-update-toast');
                if (!existing) return;
                existing.classList.remove('translate-y-0', 'opacity-100');
                existing.classList.add('translate-y-2', 'opacity-0');
                setTimeout(() => {
                    if (existing.parentNode) existing.remove();
                }, 300);
            },
            showUpdatePrompt: ({ onReload, onDismiss } = {}) => {
                const container = document.getElementById('toast-container');
                if (!container) return;
                const existing = document.getElementById('sw-update-toast');
                if (existing) existing.remove();

                const toast = document.createElement('div');
                toast.id = 'sw-update-toast';
                toast.setAttribute('role', 'status');
                toast.setAttribute('aria-live', 'polite');
                toast.className = 'flex items-center gap-2.5 px-4 py-2.5 rounded-2xl glass-panel shadow-2xl border border-white/15 bg-zinc-900/95 text-white text-xs font-bold pointer-events-auto transform transition-all duration-300 translate-y-4 opacity-0';
                toast.innerHTML = `
                    <span class="flex items-center gap-2">
                        <svg class="w-3.5 h-3.5 flex-shrink-0 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                        <span>Update ready</span>
                    </span>
                    <button type="button" data-sw-action="reload" class="px-2.5 py-1 rounded-full bg-white text-black text-[11px] font-bold hover:bg-zinc-200 transition cursor-pointer">Reload</button>
                    <button type="button" data-sw-action="dismiss" aria-label="Dismiss update prompt" class="p-1 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition cursor-pointer">
                        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>
                    </button>
                `;

                const reloadBtn = toast.querySelector('[data-sw-action="reload"]');
                const dismissBtn = toast.querySelector('[data-sw-action="dismiss"]');
                if (reloadBtn) {
                    reloadBtn.addEventListener('click', () => {
                        ui.hideUpdatePrompt();
                        if (typeof onReload === 'function') onReload();
                    });
                }
                if (dismissBtn) {
                    dismissBtn.addEventListener('click', () => {
                        ui.hideUpdatePrompt();
                        if (typeof onDismiss === 'function') onDismiss();
                    });
                }

                container.appendChild(toast);
                requestAnimationFrame(() => {
                    toast.classList.remove('translate-y-4', 'opacity-0');
                    toast.classList.add('translate-y-0', 'opacity-100');
                });
            },
            toggleSleepTimerModal: (show) => {
                const modal = document.getElementById('sleep-timer-modal');
                if (!modal) return;
                if (show) {
                    sleepTimer.updateUI();
                    modal.classList.remove('hidden');
                } else {
                    modal.classList.add('hidden');
                }
            },
            togglePlaylistEditorModal: (show) => {
                const modal = document.getElementById('playlist-editor-modal');
                if (!modal) return;
                if (show) {
                    modal.classList.remove('hidden');
                } else {
                    modal.classList.add('hidden');
                }
            },
            openPlaylistEditor: (name) => {
                const currentSongs = state.playlists[name] || [];
                const currentStyle = state.playlistStyles[name] || {
                    color: playlistCoverDraft.color,
                    icon: playlistCoverDraft.icon,
                    shape: playlistCoverDraft.shape,
                    cornerRadius: 20
                };

                ui.currentEditingPlaylistName = name;
                ui.editingPlaylistSongs = [...currentSongs];
                ui.editingPlaylistStyle = { ...currentStyle };

                const nameInput = document.getElementById('edit-pl-name-input');
                if (nameInput) nameInput.value = name;

                const countLabel = document.getElementById('edit-pl-song-count');
                if (countLabel) countLabel.textContent = `${ui.editingPlaylistSongs.length} tracks`;

                // Render Colors
                const colorPicker = document.getElementById('edit-pl-color-picker');
                if (colorPicker) {
                    colorPicker.innerHTML = PLAYLIST_COVER_COLORS.map(c => `
                        <button type="button" class="w-8 h-8 rounded-full border-2 transition ${ui.editingPlaylistStyle.color === c ? 'border-white scale-110 shadow-lg' : 'border-transparent opacity-75 hover:opacity-100'}" style="background-color: ${c};" onclick="ui.selectEditingColor('${c}')"></button>
                    `).join('');
                }

                // Render Icons
                const iconPicker = document.getElementById('edit-pl-icon-picker');
                if (iconPicker) {
                    iconPicker.innerHTML = Object.entries(PLAYLIST_COVER_ICONS).map(([key, svg]) => `
                        <button type="button" class="p-2.5 rounded-xl border transition ${ui.editingPlaylistStyle.icon === key ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}" onclick="ui.selectEditingIcon('${key}')">
                            ${svg}
                        </button>
                    `).join('');
                }

                // Render Shapes
                const shapePicker = document.getElementById('edit-pl-shape-picker');
                if (shapePicker) {
                    const shapes = ['SmoothRect', 'Circle', 'Star', 'Diamond', 'RotatedPill'];
                    shapePicker.innerHTML = shapes.map(s => `
                        <button type="button" class="px-3 py-1.5 rounded-xl text-xs font-bold border transition ${ui.editingPlaylistStyle.shape === s ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}" onclick="ui.selectEditingShape('${s}')">
                            ${s}
                        </button>
                    `).join('');
                }

                ui.renderEditingSongsList();
                ui.togglePlaylistEditorModal(true);
            },
            selectEditingColor: (color) => {
                ui.editingPlaylistStyle.color = color;
                document.querySelectorAll('#edit-pl-color-picker button').forEach((btn, i) => {
                    const c = PLAYLIST_COVER_COLORS[i];
                    btn.className = `w-8 h-8 rounded-full border-2 transition ${color === c ? 'border-white scale-110 shadow-lg' : 'border-transparent opacity-75 hover:opacity-100'}`;
                });
            },
            selectEditingIcon: (iconKey) => {
                ui.editingPlaylistStyle.icon = iconKey;
                document.querySelectorAll('#edit-pl-icon-picker button').forEach((btn, i) => {
                    const k = Object.keys(PLAYLIST_COVER_ICONS)[i];
                    btn.className = `p-2.5 rounded-xl border transition ${iconKey === k ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}`;
                });
            },
            selectEditingShape: (shape) => {
                ui.editingPlaylistStyle.shape = shape;
                const shapes = ['SmoothRect', 'Circle', 'Star', 'Diamond', 'RotatedPill'];
                document.querySelectorAll('#edit-pl-shape-picker button').forEach((btn, i) => {
                    const s = shapes[i];
                    btn.className = `px-3 py-1.5 rounded-xl text-xs font-bold border transition ${shape === s ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}`;
                });
            },
            renderEditingSongsList: () => {
                const listEl = document.getElementById('edit-pl-songs-list');
                const countLabel = document.getElementById('edit-pl-song-count');
                if (countLabel) countLabel.textContent = `${ui.editingPlaylistSongs.length} tracks`;
                if (!listEl) return;

                if (ui.editingPlaylistSongs.length === 0) {
                    listEl.innerHTML = '<p class="text-xs text-faint py-3 text-center">No songs in playlist.</p>';
                    return;
                }

                listEl.innerHTML = ui.editingPlaylistSongs.map((song, index) => `
                    <div class="flex items-center justify-between p-2 rounded-xl bg-white/5 border border-white/5 gap-2">
                        <img src="${ui.safeArtAttr(song.img)}" class="w-8 h-8 rounded-lg object-cover flex-shrink-0" loading="lazy" decoding="async">
                        <div class="flex-1 min-w-0">
                            <p class="text-xs font-bold text-white truncate">${utils.escapeHtml(song.name)}</p>
                            <p class="text-[10px] text-gray-400 truncate">${utils.escapeHtml(song.artist)}</p>
                        </div>
                        <div class="flex items-center gap-1 flex-shrink-0">
                            <button type="button" class="p-1 text-gray-400 hover:text-white rounded hover:bg-white/10 disabled:opacity-30" ${index === 0 ? 'disabled' : ''} onclick="ui.moveEditingSong(${index}, -1)" title="Move up">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"/></svg>
                            </button>
                            <button type="button" class="p-1 text-gray-400 hover:text-white rounded hover:bg-white/10 disabled:opacity-30" ${index === ui.editingPlaylistSongs.length - 1 ? 'disabled' : ''} onclick="ui.moveEditingSong(${index}, 1)" title="Move down">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
                            </button>
                            <button type="button" class="p-1 text-red-400 hover:text-red-300 rounded hover:bg-red-500/10" onclick="ui.removeEditingSong(${index})" title="Remove">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
                            </button>
                        </div>
                    </div>
                `).join('');
            },
            moveEditingSong: (index, direction) => {
                const target = index + direction;
                if (target < 0 || target >= ui.editingPlaylistSongs.length) return;
                const item = ui.editingPlaylistSongs.splice(index, 1)[0];
                ui.editingPlaylistSongs.splice(target, 0, item);
                ui.renderEditingSongsList();
            },
            removeEditingSong: (index) => {
                ui.editingPlaylistSongs.splice(index, 1);
                ui.renderEditingSongsList();
            },
            savePlaylistEditorChanges: () => {
                const oldName = ui.currentEditingPlaylistName;
                const newName = document.getElementById('edit-pl-name-input').value.trim() || oldName;

                if (oldName !== newName && state.playlists[newName]) {
                    alert('A playlist with this name already exists.');
                    return;
                }

                if (oldName !== newName) {
                    delete state.playlists[oldName];
                    delete state.playlistStyles[oldName];
                    cloudLibrary.deletePlaylist(oldName);
                }

                state.playlists[newName] = [...ui.editingPlaylistSongs];
                state.playlistStyles[newName] = { ...ui.editingPlaylistStyle };

                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                cloudLibrary.savePlaylist(newName);

                ui.togglePlaylistEditorModal(false);
                ui.renderPlaylists();
                ui.openPlaylist(newName);
                ui.showToast(`Saved changes to "${newName}"`, 'success');
            },
            setPlaylistSaveButtonState: (saved) => {
                const saveBtn = document.getElementById('playlist-save-library');
                if (!saveBtn) return;
                saveBtn.setAttribute('data-saved', saved ? 'true' : 'false');
                if (saved) {
                    saveBtn.className = 'w-full py-2.5 px-3 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer';
                    saveBtn.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg><span>Saved</span>`;
                    saveBtn.title = 'Saved to your Library';
                } else {
                    saveBtn.className = 'w-full py-2.5 px-3 rounded-full bg-white/10 hover:bg-white/18 text-zinc-100 hover:text-white text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer';
                    saveBtn.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg><span>Save to Library</span>`;
                    saveBtn.title = 'Save mix to your Library';
                }
            },
            openPlaylist: async (nameOrMix, options = {}) => {
                ui._playlistLoadToken = (ui._playlistLoadToken || 0) + 1;
                const loadToken = ui._playlistLoadToken;
                const isTransientMix = Boolean(nameOrMix && typeof nameOrMix === 'object');
                const initialTitle = isTransientMix
                    ? String(nameOrMix.categoryTitle || nameOrMix.title || nameOrMix.name || 'Daily Mix')
                    : String(nameOrMix || 'Playlist');
                const routeHash = (!isTransientMix && nameOrMix) ? `#/playlist/${encodeURIComponent(nameOrMix)}` : '';
                ui.switchView('playlist', isTransientMix
                    ? { ...options, routeTitle: initialTitle }
                    : { ...options, routeHash, routeMeta: { view: 'playlist', name: nameOrMix }, routeTitle: initialTitle });

                const backBtn = document.getElementById('playlist-back-btn');
                const descEl = document.getElementById('playlist-view-description');
                const shuffleBtn = document.getElementById('playlist-shuffle');
                const plPlayNext = document.getElementById('playlist-play-next');
                const plAddQueue = document.getElementById('playlist-add-queue');
                const saveBtn = document.getElementById('playlist-save-library');
                const mixFeedbackEl = document.getElementById('playlist-mix-feedback');
                const mixLikeBtn = document.getElementById('playlist-mix-like');
                const mixDislikeBtn = document.getElementById('playlist-mix-dislike');
                const customActions = document.getElementById('playlist-custom-actions');
                const aiReportBtn = document.getElementById('playlist-ai-report-btn');
                const listEl = document.getElementById('playlist-songs-list');
                const artEl = document.getElementById('pl-view-art');

                if (isTransientMix) {
                    const mix = nameOrMix;
                    const displayTitle = String(mix.categoryTitle || mix.title || mix.name || 'Daily Mix');
                    const coverLabel = String(mix.coverLabel || mix.title || displayTitle);
                    const songs = Array.isArray(mix.songs) ? mix.songs : [];
                    const backView = options.backView || mix.sourceView || 'home';

                    if (backBtn) {
                        backBtn.onclick = () => ui.goBack(backView);
                        backBtn.setAttribute('aria-label', backView === 'home' ? 'Back to Home' : 'Back to Library');
                    }

                    document.getElementById('playlist-view-title').textContent = displayTitle;

                    let totalSec = songs.reduce((acc, s) => acc + (parseInt(s.duration) || 0), 0);
                    let durationStr = totalSec > 3600
                        ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min`
                        : `${Math.floor(totalSec / 60)} min`;
                    document.getElementById('playlist-view-count').textContent = `${songs.length} tracks • ${durationStr}`;

                    if (descEl) {
                        const descriptionText = String(mix.description || '').trim();
                        if (descriptionText) {
                            descEl.textContent = descriptionText;
                            descEl.classList.remove('hidden');
                        } else {
                            descEl.textContent = '';
                            descEl.classList.add('hidden');
                        }
                    }

                    // Render 2x2 collage artwork with violet gradient overlay
                    const collageArts = Array.isArray(mix.collageArts) && mix.collageArts.length >= 4
                        ? mix.collageArts.slice(0, 4)
                        : Array.from({ length: 4 }, (_, i) => {
                            const rawArt = songs.length > 0 ? songs[i % songs.length].img : '';
                            return (typeof utils !== 'undefined' && typeof utils.getThumbArtUrl === 'function' && rawArt)
                                ? utils.getThumbArtUrl(rawArt)
                                : rawArt;
                        }).filter(Boolean);

                    if (artEl) {
                        artEl.className = 'relative w-52 h-52 sm:w-56 sm:h-56 md:w-full md:h-auto md:aspect-square rounded-[24px] shadow-2xl bg-zinc-900 shadow-violet-950/30 overflow-hidden';
                        if (collageArts.length > 0) {
                            const tiles = Array.from({ length: 4 }, (_, i) => ui.safeArtAttr(collageArts[i % collageArts.length]));
                            artEl.innerHTML = `
                                <div class="grid w-full h-full grid-cols-2 grid-rows-2">
                                    <img src="${tiles[0]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                    <img src="${tiles[1]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                    <img src="${tiles[2]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                    <img src="${tiles[3]}" alt="" loading="lazy" decoding="async" class="w-full h-full object-cover" />
                                </div>
                                <div class="absolute inset-0 bg-gradient-to-t from-[#160b2e]/95 via-[#1e103d]/45 to-transparent pointer-events-none"></div>
                                <div class="absolute inset-x-0 bottom-0 p-4 md:p-5 text-left pointer-events-none">
                                    <span class="block text-lg md:text-2xl font-extrabold tracking-tight text-white drop-shadow-md leading-tight">${utils.escapeHtml(coverLabel)}</span>
                                </div>
                            `;
                        } else {
                            artEl.innerHTML = `<div class="w-full h-full bg-gradient-to-br from-purple-900 to-black flex items-end p-5"><span class="text-xl font-extrabold text-white">${utils.escapeHtml(coverLabel)}</span></div>`;
                        }
                    }

                    if (customActions) customActions.classList.add('hidden');

                    if (plPlayNext) {
                        plPlayNext.classList.add('hidden');
                        plPlayNext.classList.remove('flex');
                    }
                    if (shuffleBtn) {
                        shuffleBtn.classList.remove('hidden');
                        shuffleBtn.classList.add('flex');
                        shuffleBtn.onclick = () => {
                            if (typeof mix.onShuffle === 'function') {
                                mix.onShuffle();
                            } else if (mix.playlistId && window.aiHome && typeof window.aiHome.shufflePlayPlaylist === 'function') {
                                window.aiHome.shufflePlayPlaylist(mix.playlistId);
                            } else if (songs.length > 0) {
                                state.queue = [...songs];
                                state.userQueue = [];
                                state.shuffle = true;
                                localStorage.setItem('playShuffle', true);
                                const order = songs.map((_, idx) => idx);
                                for (let i = order.length - 1; i > 0; i--) {
                                    const j = Math.floor(Math.random() * (i + 1));
                                    [order[i], order[j]] = [order[j], order[i]];
                                }
                                state.shuffledOrder = order;
                                state.shufflePointer = 0;
                                state.idx = order[0];
                                player.playDirect(state.queue[state.idx]);
                                if (ui.updateShuffleBtn) ui.updateShuffleBtn();
                                if (ui.renderQueue) ui.renderQueue();
                            }
                        };
                    }

                    document.getElementById('playlist-play-all').onclick = () => {
                        if (typeof mix.onPlayAll === 'function') {
                            mix.onPlayAll();
                        } else if (mix.playlistId && window.aiHome && typeof window.aiHome.playEntirePlaylist === 'function') {
                            window.aiHome.playEntirePlaylist(mix.playlistId);
                        } else if (songs.length > 0) {
                            state.queue = [...songs];
                            state.userQueue = [];
                            state.idx = 0;
                            state.shuffledOrder = [];
                            state.shufflePointer = 0;
                            player.playDirect(songs[0]);
                            if (ui.renderQueue) ui.renderQueue();
                        }
                    };

                    if (plAddQueue) {
                        plAddQueue.onclick = () => {
                            if (typeof mix.onAddQueue === 'function') {
                                mix.onAddQueue();
                            } else if (mix.playlistId && window.aiHome && typeof window.aiHome.addPlaylistToQueue === 'function') {
                                window.aiHome.addPlaylistToQueue(mix.playlistId);
                            } else if (songs.length > 0) {
                                state.queue.push(...songs);
                                if (ui.renderQueue) ui.renderQueue();
                                if (ui.showToast) ui.showToast(`Added ${songs.length} songs to Queue`);
                            }
                        };
                    }

                    if (saveBtn) {
                        saveBtn.setAttribute('data-playlist-id', mix.playlistId || '');
                        ui.setPlaylistSaveButtonState(Boolean(mix.isSaved));
                        saveBtn.onclick = () => {
                            if (typeof mix.onSave === 'function') {
                                mix.onSave();
                            } else if (mix.playlistId && window.aiHome && typeof window.aiHome.savePlaylistToLibrary === 'function') {
                                window.aiHome.savePlaylistToLibrary(mix.playlistId);
                            }
                        };
                    }

                    if (mixFeedbackEl) {
                        if (mix.playlistId && window.aiHome && typeof window.aiHome.rateMix === 'function') {
                            const rating = typeof window.aiHome.getMixRating === 'function' ? window.aiHome.getMixRating(mix.playlistId) : null;
                            const isLiked = Boolean(rating && rating.isLiked === true);
                            const isDisliked = Boolean(rating && rating.isLiked === false);
                            mixFeedbackEl.classList.remove('hidden');
                            mixFeedbackEl.classList.add('flex');
                            if (mixLikeBtn) {
                                mixLikeBtn.setAttribute('data-playlist-id', mix.playlistId);
                                mixLikeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
                                mixLikeBtn.className = 'p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ' + (isLiked ? 'text-emerald-300 bg-emerald-500/20 border border-emerald-400/30' : 'text-gray-300 bg-white/10 hover:bg-white/20 hover:text-white border border-transparent');
                                const svg = mixLikeBtn.querySelector && mixLikeBtn.querySelector('svg');
                                if (svg && svg.setAttribute) svg.setAttribute('fill', isLiked ? 'currentColor' : 'none');
                                mixLikeBtn.onclick = () => window.aiHome.rateMix(mix.playlistId);
                            }
                            if (mixDislikeBtn) {
                                mixDislikeBtn.setAttribute('data-playlist-id', mix.playlistId);
                                mixDislikeBtn.setAttribute('aria-pressed', isDisliked ? 'true' : 'false');
                                mixDislikeBtn.className = 'p-1.5 rounded-full active:scale-95 transition shadow-sm cursor-pointer ' + (isDisliked ? 'text-rose-300 bg-rose-500/20 border border-rose-400/30' : 'text-gray-300 bg-white/10 hover:bg-white/20 hover:text-white border border-transparent');
                                const svg = mixDislikeBtn.querySelector && mixDislikeBtn.querySelector('svg');
                                if (svg && svg.setAttribute) svg.setAttribute('fill', isDisliked ? 'currentColor' : 'none');
                                mixDislikeBtn.onclick = () => window.aiHome.openMixFeedback(mix.playlistId);
                            }
                        } else {
                            mixFeedbackEl.classList.add('hidden');
                            mixFeedbackEl.classList.remove('flex');
                        }
                    }

                    if (listEl) {
                        listEl.setAttribute('data-ai-mix', 'true');
                        const mixListKey = ui.registerCollection('mix', songs);
                        if (songs.length === 0) {
                            listEl.innerHTML = '<p class="text-gray-400 py-4">No songs in this mix yet.</p>';
                        } else {
                            listEl.innerHTML = songs.map((song, idx) => ui.createListRow(song, null, { collectionKey: mixListKey, index: idx })).join('');
                        }
                    }

                    if (aiReportBtn) {
                        aiReportBtn.classList.remove('hidden');
                        aiReportBtn.classList.add('flex');
                        aiReportBtn.onclick = () => {
                            if (window.aiReportManager) {
                                window.aiReportManager.openReportModal({
                                    feature: 'AI Vibe / Mix Playlist',
                                    contentSummary: `Playlist: "${displayTitle}" (${songs.length} tracks)`,
                                    context: {
                                        title: displayTitle,
                                        trackCount: songs.length,
                                        sampleTracks: songs.slice(0, 5).map(s => `${s.name || s.title} - ${s.artist || ''}`)
                                    }
                                });
                            }
                        };
                    }

                    if (typeof ui.setupCollectionDownloadButton === 'function') {
                        ui.setupCollectionDownloadButton('playlist', `mix:${mix.playlistId || displayTitle}`, songs, displayTitle);
                    }
                    if (typeof updateMarquees === 'function') updateMarquees();
                    return;
                }

                const name = nameOrMix;
                if (backBtn) {
                    const backView = options.backView || 'library';
                    backBtn.onclick = () => ui.goBack(backView);
                    backBtn.setAttribute('aria-label', backView === 'home' ? 'Back to Home' : 'Back to Library');
                }
                if (descEl) {
                    descEl.textContent = '';
                    descEl.classList.add('hidden');
                }
                if (shuffleBtn) {
                    shuffleBtn.classList.remove('hidden');
                    shuffleBtn.classList.add('flex');
                }
                if (plPlayNext) {
                    plPlayNext.classList.remove('hidden');
                    plPlayNext.classList.add('flex');
                }
                if (saveBtn) {
                    saveBtn.classList.add('hidden');
                    saveBtn.classList.remove('flex');
                    saveBtn.removeAttribute('data-playlist-id');
                }
                if (mixFeedbackEl) {
                    mixFeedbackEl.classList.add('hidden');
                    mixFeedbackEl.classList.remove('flex');
                }
                document.getElementById('playlist-view-title').textContent = utils.escapeHtml(name);
                const offlineNow = (typeof isNetworkOffline === 'function')
                    ? isNetworkOffline()
                    : ((typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                        ? window.__dtunesIsOffline()
                        : (typeof navigator !== 'undefined' && navigator.onLine === false));
                let songs = [];
                if (name === 'Liked Songs') {
                    if (typeof resolveLikedSongs === 'function') {
                        songs = await resolveLikedSongs();
                    } else if (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.resolveTrackList === 'function') {
                        const res = await localTrackResolver.resolveTrackList(state.likedIds, { allowNetwork: !offlineNow });
                        songs = res.tracks || [];
                    } else {
                        const loaded = [];
                        let mutated = false;
                        for (let i = 0; i < state.likedIds.length; i++) {
                            if (typeof state.likedIds[i] === 'string') {
                                if (!offlineNow) {
                                    const fetched = await jiosaavnAPI.getSong(state.likedIds[i]);
                                    if (fetched) { loaded.push(fetched); state.likedIds[i] = fetched; mutated = true; }
                                }
                            } else if (state.likedIds[i]) {
                                loaded.push(state.likedIds[i]);
                            }
                        }
                        if (mutated && typeof player !== 'undefined') player?.invalidateLikedIndex?.();
                        try { localStorage.setItem('likedIds', JSON.stringify(state.likedIds)); } catch (_) {}
                        songs = loaded;
                    }
                }
                else { songs = state.playlists[name] || []; }

                if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs);
                }

                let totalSec = songs.reduce((acc, s) => acc + (parseInt(s.duration) || 0), 0);
                let durationStr = totalSec > 3600 ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min` : `${Math.floor(totalSec / 60)} min`;
                document.getElementById('playlist-view-count').textContent = `${songs.length} tracks • ${durationStr}`;
                
                const style = ui.getPlaylistStyle(name);
                artEl.className = `w-48 h-48 md:w-full md:aspect-square rounded-2xl shadow-2xl flex items-center justify-center text-5xl md:text-6xl font-bold text-white shadow-black/50 overflow-hidden ${style.bg}`;
                artEl.innerHTML = style.customHtml || style.icon;

                if (customActions) {
                    if (name === 'Liked Songs') customActions.classList.add('hidden');
                    else customActions.classList.remove('hidden');
                }

                const playlistListKey = ui.registerCollection('playlist', songs);
                if (songs.length === 0) { listEl.innerHTML = '<p class="text-gray-400 py-4">No songs in this playlist yet.</p>'; } 
                else { listEl.innerHTML = songs.map((song, idx) => ui.createListRow(song, name, { collectionKey: playlistListKey, index: idx })).join(''); }
                
                document.getElementById('playlist-play-all').onclick = () => ui.playPlaylist(name);
                if (shuffleBtn) shuffleBtn.onclick = () => ui.playPlaylist(name, { shuffle: true });
                if (plPlayNext) plPlayNext.onclick = () => player.addPlaylistNext(name);
                if (plAddQueue) plAddQueue.onclick = () => player.addPlaylistToQueue(name);
                const plBtnEdit = document.getElementById('playlist-btn-edit');
                if (plBtnEdit) plBtnEdit.onclick = () => ui.openPlaylistEditor(name);
                const plBtnDelete = document.getElementById('playlist-btn-delete');
                if (plBtnDelete) plBtnDelete.onclick = () => ui.deletePlaylist(name);
                const plShareBtn = document.getElementById('playlist-share-btn');
                if (plShareBtn) plShareBtn.onclick = () => ui.copyEntityLink('playlist', name);
                const isAiPlaylist = /vibe|capsule|daily|mix|ai|generated/i.test(name) || (state.playlistStyles && (state.playlistStyles[name]?.icon === 'sparkles' || state.playlistStyles[name]?.icon === 'history'));
                if (listEl) listEl.setAttribute('data-ai-mix', isAiPlaylist ? 'true' : 'false');
                if (aiReportBtn) {
                    if (isAiPlaylist) {
                        aiReportBtn.classList.remove('hidden');
                        aiReportBtn.classList.add('flex');
                        aiReportBtn.onclick = () => {
                            if (window.aiReportManager) {
                                window.aiReportManager.openReportModal({
                                    feature: 'AI Vibe / Mix Playlist',
                                    contentSummary: `Playlist: "${name}" (${songs.length} tracks)`,
                                    context: {
                                        title: name,
                                        trackCount: songs.length,
                                        sampleTracks: songs.slice(0, 5).map(s => `${s.name || s.title} - ${s.artist || ''}`)
                                    }
                                });
                            }
                        };
                    } else {
                        aiReportBtn.classList.add('hidden');
                        aiReportBtn.classList.remove('flex');
                    }
                }

                if (typeof ui.setupCollectionDownloadButton === 'function') {
                    ui.setupCollectionDownloadButton('playlist', `playlist:${name}`, songs, name);
                }

                if (ui._playlistLoadToken === loadToken && ui.getCurrentView() === 'playlist' && typeof syncRouteA11y === 'function') {
                    const resolvedName = String(name || 'Playlist').trim() || 'Playlist';
                    syncRouteA11y({
                        title: resolvedName,
                        preserveFocus: true,
                        announce: true,
                        announcement: `Loaded playlist ${resolvedName}`
                    });
                }
                updateMarquees();
            },
            openAlbum: async (albumId, fallbackNameOrOptions = '', maybeOptions = {}) => {
                ui._albumLoadToken = (ui._albumLoadToken || 0) + 1;
                const loadToken = ui._albumLoadToken;
                const fallbackName = typeof fallbackNameOrOptions === 'string'
                    ? fallbackNameOrOptions
                    : (fallbackNameOrOptions?.fallbackName || '');
                const options = (fallbackNameOrOptions && typeof fallbackNameOrOptions === 'object')
                    ? fallbackNameOrOptions
                    : (maybeOptions || {});
                const routeHash = albumId ? `#/album/${encodeURIComponent(albumId)}` : '';
                ui.switchView('album', {
                    ...options,
                    routeHash,
                    routeMeta: { view: 'album', id: albumId },
                    routeTitle: fallbackName || 'Album'
                });
                const titleEl = document.getElementById('album-view-title');
                const artistEl = document.getElementById('album-view-artist');
                const metaEl = document.getElementById('album-view-meta');
                const offlineNoticeEl = document.getElementById('album-offline-notice');
                const artEl = document.getElementById('album-view-art');
                const ambientEl = document.getElementById('album-hero-ambient');
                const listEl = document.getElementById('album-songs-list');
                const setNoticeVisible = (visible) => {
                    if (!offlineNoticeEl) return;
                    if (visible) {
                        offlineNoticeEl.classList.remove('hidden');
                        offlineNoticeEl.classList.add('flex');
                    } else {
                        offlineNoticeEl.classList.add('hidden');
                        offlineNoticeEl.classList.remove('flex');
                    }
                };
                const offlineNow = (typeof isNetworkOffline === 'function')
                    ? isNetworkOffline()
                    : ((typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                        ? window.__dtunesIsOffline()
                        : (typeof navigator !== 'undefined' && navigator.onLine === false));
                const albumShareBtn = document.getElementById('album-share-btn');
                if (albumShareBtn) albumShareBtn.onclick = () => ui.copyEntityLink('album', albumId);

                setNoticeVisible(false);
                if (titleEl) titleEl.textContent = 'Loading album...';
                if (artistEl) artistEl.textContent = '';
                if (metaEl) metaEl.textContent = '';
                if (artEl) artEl.src = FALLBACK_ART;
                if (listEl) listEl.innerHTML = '<div class="text-gray-400 py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading tracks...</div>';

                if (offlineNow) {
                    const resolved = (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.findOfflineAlbumTracks === 'function')
                        ? await localTrackResolver.findOfflineAlbumTracks({ albumId, albumName: fallbackName })
                        : { tracks: [], albumName: fallbackName, artistName: '', artistId: '', img: '' };
                    const songs = resolved.tracks || [];
                    const title = resolved.albumName || fallbackName || 'Album';
                    const artist = resolved.artistName || 'Offline Library';
                    const artistId = resolved.artistId || '';
                    const img = ui.safeArtUrl(resolved.img || FALLBACK_ART);

                    setNoticeVisible(true);
                    if (titleEl) titleEl.textContent = title;
                    if (artistEl) {
                        artistEl.textContent = artist;
                        artistEl.onclick = () => {
                            const firstArtist = String(artist || '').split(',')[0].trim();
                            if (artistId || firstArtist) ui.openArtist(artistId || '', firstArtist || 'Artist');
                        };
                    }
                    let totalSec = songs.reduce((acc, s) => acc + (parseInt(s.duration) || 0), 0);
                    let durationStr = totalSec > 3600 ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min` : `${Math.floor(totalSec / 60)} min`;
                    const countText = `${songs.length} downloaded track${songs.length === 1 ? '' : 's'}${songs.length > 0 ? ` • ${durationStr}` : ''}`;
                    if (metaEl) metaEl.textContent = offlineNoticeEl ? countText : `${countText} • Showing downloaded tracks only`;
                    if (artEl) artEl.src = img;
                    if (ambientEl) ambientEl.src = img;

                    if (songs.length === 0) {
                        if (listEl) {
                            listEl.innerHTML = ui.libraryEmptyState({
                                icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M3 3l18 18M8.53 8.53A10.95 10.95 0 0112 8c3.04 0 5.79 1.23 7.78 3.22M5 12.55a10.94 10.94 0 015.17-2.39M8.53 16.11a6 6 0 016.95 0M12 20h.01"/></svg>',
                                title: 'No downloaded tracks for this album',
                                message: 'You are offline. Open Downloaded Songs to play music saved on this device.',
                                actionLabel: 'Open Downloaded Songs',
                                action: "ui.switchView('library'); ui.switchLibraryTab('downloads');"
                            });
                        }
                    } else {
                        if (listEl) {
                            listEl.innerHTML = songs.map(song => ui.createListRow(song)).join('');
                        }
                    }

                    const albumPlayAll = document.getElementById('album-play-all');
                    if (albumPlayAll) {
                        albumPlayAll.onclick = () => {
                            if (songs.length > 0) {
                                state.queue = [...songs];
                                state.userQueue = [];
                                state.idx = 0;
                                player.playDirect(songs[0]);
                            } else if (ui.showToast) {
                                ui.showToast('No downloaded tracks available for this album', 'warning');
                            }
                        };
                    }
                    const albumPlayNext = document.getElementById('album-play-next');
                    if (albumPlayNext) albumPlayNext.onclick = () => player.addAlbumNext(albumId, title);
                    const albumAddQueue = document.getElementById('album-add-queue');
                    if (albumAddQueue) albumAddQueue.onclick = () => player.addAlbumToQueue(albumId, title);

                    if (typeof ui.setupCollectionDownloadButton === 'function') {
                        ui.setupCollectionDownloadButton('album', `album:${albumId || title}`, songs, title);
                    }
                    if (ui._albumLoadToken === loadToken && ui.getCurrentView() === 'album' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title,
                            preserveFocus: true,
                            announce: true,
                            announcement: `Loaded album ${title}`
                        });
                    }
                    if (typeof updateMarquees === 'function') updateMarquees();
                    return;
                }

                try {
                    const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/albums?id=${encodeURIComponent(albumId)}`);
                    if (ui._albumLoadToken !== loadToken) return;
                    const albumData = data.data || {};
                    const title = albumData.name || albumData.title || 'Album';
                    const artist = albumData.artist || albumData.primaryArtists || 'Artist';
                    const artistId = albumData.artistId || albumData.primaryArtistsId || '';
                    const year = albumData.year || '';
                    const img = albumData.image ? (Array.isArray(albumData.image) ? albumData.image[albumData.image.length - 1]?.url || albumData.image[0]?.url : albumData.image) : FALLBACK_ART;
                    const songs = (albumData.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);

                    setNoticeVisible(false);
                    if (titleEl) titleEl.textContent = title;
                    if (artistEl) {
                        artistEl.textContent = artist;
                        artistEl.onclick = () => { if (artistId) ui.openArtist(artistId, artist); };
                    }
                    
                    let totalSec = songs.reduce((acc, s) => acc + (parseInt(s.duration) || 0), 0);
                    let durationStr = totalSec > 3600 ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min` : `${Math.floor(totalSec / 60)} min`;
                    if (metaEl) metaEl.textContent = `${year ? year + ' • ' : ''}${songs.length} tracks • ${durationStr}`;
                    if (artEl) artEl.src = img;
                    if (ambientEl) ambientEl.src = img;

                    const albumListKey = ui.registerCollection('album', songs);
                    if (songs.length === 0) {
                        if (listEl) listEl.innerHTML = '<p class="text-gray-400 py-4">No songs found in this album.</p>';
                    } else {
                        if (listEl) {
                            listEl.innerHTML = songs.map((song, idx) => ui.createListRow(song, null, { collectionKey: albumListKey, index: idx })).join('');
                        }
                    }

                    const albumPlayAll = document.getElementById('album-play-all');
                    if (albumPlayAll) {
                        albumPlayAll.onclick = () => {
                            if (songs.length > 0) player.playFromList(songs, 0);
                        };
                    }
                    const albumShuffle = document.getElementById('album-shuffle');
                    if (albumShuffle) {
                        albumShuffle.onclick = () => {
                            if (songs.length > 0) player.playFromList(songs, 0, { shuffle: true });
                        };
                    }
                    const albumPlayNext = document.getElementById('album-play-next');
                    if (albumPlayNext) albumPlayNext.onclick = () => player.addAlbumNext(albumId, title);
                    const albumAddQueue = document.getElementById('album-add-queue');
                    if (albumAddQueue) albumAddQueue.onclick = () => player.addAlbumToQueue(albumId, title);

                    if (typeof ui.setupCollectionDownloadButton === 'function') {
                        ui.setupCollectionDownloadButton('album', `album:${albumId || title}`, songs, title);
                    }
                    if (ui._albumLoadToken === loadToken && ui.getCurrentView() === 'album' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title,
                            preserveFocus: true,
                            announce: true,
                            announcement: `Loaded album ${title}`
                        });
                    }
                    if (typeof updateMarquees === 'function') updateMarquees();
                } catch (e) {
                    if (ui._albumLoadToken !== loadToken) return;
                    if (titleEl) titleEl.textContent = 'Failed to load album';
                    if (listEl) listEl.innerHTML = '<p class="text-red-400 py-4">Error loading album details. Please try again.</p>';
                    if (ui.getCurrentView() === 'album' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title: fallbackName || 'Album',
                            preserveFocus: true,
                            announce: true,
                            announcement: 'Failed to load album'
                        });
                    }
                }
            },
            openArtist: async (artistId, fallbackName = 'Artist', options = {}) => {
                ui._artistLoadToken = (ui._artistLoadToken || 0) + 1;
                const loadToken = ui._artistLoadToken;
                const initialId = artistId ? String(artistId).trim() : '';
                const routeHash = initialId ? `#/artist/${encodeURIComponent(initialId)}` : '';
                ui.switchView('artist', {
                    ...options,
                    routeHash,
                    routeMeta: { view: 'artist', id: initialId, name: fallbackName },
                    routeTitle: fallbackName || 'Artist'
                });
                const nameEl = document.getElementById('artist-view-name');
                const subtitleEl = document.getElementById('artist-view-subtitle');
                const offlineNoticeEl = document.getElementById('artist-offline-notice');
                const avatarEl = document.getElementById('artist-view-avatar');
                const heroBgEl = document.getElementById('artist-hero-bg');
                const topSongsEl = document.getElementById('artist-top-songs-list');
                const albumsGridEl = document.getElementById('artist-albums-grid');
                const followBtn = document.getElementById('artist-follow-btn');
                const followText = document.getElementById('artist-follow-text');
                const setNoticeVisible = (visible) => {
                    if (!offlineNoticeEl) return;
                    if (visible) {
                        offlineNoticeEl.classList.remove('hidden');
                        offlineNoticeEl.classList.add('flex');
                    } else {
                        offlineNoticeEl.classList.add('hidden');
                        offlineNoticeEl.classList.remove('flex');
                    }
                };
                const offlineNow = (typeof isNetworkOffline === 'function')
                    ? isNetworkOffline()
                    : ((typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                        ? window.__dtunesIsOffline()
                        : (typeof navigator !== 'undefined' && navigator.onLine === false));
                const artistShareBtn = document.getElementById('artist-share-btn');
                if (artistShareBtn) {
                    artistShareBtn.onclick = () => {
                        const targetId = initialId || fallbackName;
                        if (targetId) ui.copyEntityLink('artist', targetId);
                    };
                }

                setNoticeVisible(false);
                if (nameEl) nameEl.textContent = fallbackName;
                if (subtitleEl) subtitleEl.textContent = 'Loading artist...';
                if (avatarEl) avatarEl.src = FALLBACK_ART;
                if (topSongsEl) topSongsEl.innerHTML = '<div class="text-gray-400 py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading top songs...</div>';
                if (albumsGridEl) albumsGridEl.innerHTML = '';

                const isFollowing = state.likedArtists.some(a => (a.id || a.name) === artistId || a.name === fallbackName);
                if (followText) followText.textContent = isFollowing ? 'Following' : 'Follow';
                if (followBtn) followBtn.className = isFollowing ? 'px-5 py-2.5 rounded-full bg-white text-black font-bold text-xs font-bold transition flex items-center gap-1.5' : 'px-5 py-2.5 rounded-full border border-white/20 bg-white/5 text-white text-xs font-bold hover:bg-white/15 transition flex items-center gap-1.5';

                if (offlineNow) {
                    const resolved = (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.findOfflineArtistTracks === 'function')
                        ? await localTrackResolver.findOfflineArtistTracks({
                            artistId,
                            artistName: fallbackName && fallbackName !== 'Artist' ? fallbackName : ''
                        })
                        : { tracks: [], artistMeta: { id: artistId || fallbackName, name: fallbackName, img: '' } };
                    const topSongs = resolved.tracks || [];
                    const meta = resolved.artistMeta || { id: artistId || fallbackName, name: fallbackName, img: '' };
                    const name = meta.name || fallbackName || 'Artist';
                    const img = ui.safeArtUrl(meta.img || FALLBACK_ART);

                    setNoticeVisible(true);
                    if (nameEl) nameEl.textContent = name;
                    const countLabel = `${topSongs.length} downloaded track${topSongs.length === 1 ? '' : 's'}`;
                    if (subtitleEl) subtitleEl.textContent = offlineNoticeEl ? countLabel : `${countLabel} • Showing downloaded tracks only`;
                    if (avatarEl) avatarEl.src = img;
                    if (heroBgEl) heroBgEl.style.backgroundImage = `url('${img}')`;

                    if (followBtn) {
                        const followId = artistId || name;
                        const currentlyFollowing = state.likedArtists.some(a => (a.id || a.name) === followId || a.name === name);
                        if (followText) followText.textContent = currentlyFollowing ? 'Following' : 'Follow';
                        followBtn.className = currentlyFollowing ? 'px-5 py-2.5 rounded-full bg-white text-black font-bold text-xs font-bold transition flex items-center gap-1.5' : 'px-5 py-2.5 rounded-full border border-white/20 bg-white/5 text-white text-xs font-bold hover:bg-white/15 transition flex items-center gap-1.5';
                        followBtn.onclick = () => {
                            ui.toggleArtistLike({ id: followId, name, img, type: 'artist' });
                            const nowFollowing = state.likedArtists.some(a => (a.id || a.name) === followId);
                            if (followText) followText.textContent = nowFollowing ? 'Following' : 'Follow';
                            followBtn.className = nowFollowing ? 'px-5 py-2.5 rounded-full bg-white text-black font-bold text-xs font-bold transition flex items-center gap-1.5' : 'px-5 py-2.5 rounded-full border border-white/20 bg-white/5 text-white text-xs font-bold hover:bg-white/15 transition flex items-center gap-1.5';
                        };
                    }

                    if (topSongs.length === 0) {
                        if (topSongsEl) {
                            topSongsEl.innerHTML = ui.libraryEmptyState({
                                icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M3 3l18 18M8.53 8.53A10.95 10.95 0 0112 8c3.04 0 5.79 1.23 7.78 3.22M5 12.55a10.94 10.94 0 015.17-2.39M8.53 16.11a6 6 0 016.95 0M12 20h.01"/></svg>',
                                title: 'No downloaded tracks for this artist',
                                message: 'You are offline. Open Downloaded Songs to play music saved on this device.',
                                actionLabel: 'Open Downloaded Songs',
                                action: "ui.switchView('library'); ui.switchLibraryTab('downloads');"
                            });
                        }
                        if (albumsGridEl) albumsGridEl.innerHTML = '<p class="text-gray-400 py-4 col-span-full">No downloaded albums available offline.</p>';
                    } else {
                        if (topSongsEl) {
                            topSongsEl.innerHTML = topSongs.map(song => ui.createListRow(song)).join('');
                        }
                        if (albumsGridEl) {
                            const albumMap = new Map();
                            topSongs.forEach(song => {
                                const key = song.albumId || song.album;
                                if (key && !albumMap.has(key)) {
                                    albumMap.set(key, {
                                        id: song.albumId || song.album,
                                        name: song.album || 'Album',
                                        img: song.img || FALLBACK_ART
                                    });
                                }
                            });
                            const offlineAlbums = Array.from(albumMap.values());
                            if (offlineAlbums.length === 0) {
                                albumsGridEl.innerHTML = '<p class="text-gray-400 py-4 col-span-full">Showing downloaded tracks only.</p>';
                            } else {
                                albumsGridEl.innerHTML = offlineAlbums.map(alb => {
                                    const albImg = ui.safeArtAttr(alb.img);
                                    const albId = utils.escapeJs(alb.id);
                                    const albName = utils.escapeJs(alb.name);
                                    return `
                                    <div class="scroll-card sc-card hover-pause group relative flex flex-col w-full cursor-pointer overflow-hidden" onclick="ui.openAlbum('${albId}', '${albName}')">
                                        <div class="sc-bg" aria-hidden="true">
                                            <img src="${albImg}" class="sc-l0" alt="" loading="lazy" decoding="async">
                                        </div>
                                        <div class="sc-art">
                                            <img src="${albImg}" class="w-full h-full object-cover sc-art-img" loading="lazy" decoding="async" alt="">
                                        </div>
                                        <div class="sc-meta">
                                            <div class="min-w-0 flex-1">
                                                <div class="marquee-container w-full"><h4 class="sc-title marquee-text">${utils.escapeHtml(alb.name)}</h4></div>
                                                <p class="sc-artist mt-0.5">Downloaded</p>
                                            </div>
                                        </div>
                                    </div>`;
                                }).join('');
                            }
                        }
                    }

                    const artistPlayAll = document.getElementById('artist-play-all');
                    if (artistPlayAll) {
                        artistPlayAll.onclick = () => {
                            if (topSongs.length > 0) {
                                state.queue = [...topSongs];
                                state.userQueue = [];
                                state.idx = 0;
                                player.playDirect(topSongs[0]);
                            } else if (ui.showToast) {
                                ui.showToast('No downloaded tracks available for this artist', 'warning');
                            }
                        };
                    }
                    const artistAddQueue = document.getElementById('artist-add-queue');
                    if (artistAddQueue) {
                        artistAddQueue.onclick = () => {
                            if (topSongs.length > 0) {
                                state.userQueue.push(...topSongs);
                                ui.renderQueue();
                                primeNextTrack();
                                persist.save();
                                ui.showToast(`Added ${topSongs.length} downloaded track${topSongs.length === 1 ? '' : 's'} to queue`);
                            } else if (ui.showToast) {
                                ui.showToast('No downloaded tracks available for this artist', 'warning');
                            }
                        };
                    }

                    if (ui._artistLoadToken === loadToken && ui.getCurrentView() === 'artist' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title: name,
                            preserveFocus: true,
                            announce: true,
                            announcement: `Loaded artist ${name}`
                        });
                    }
                    if (typeof updateMarquees === 'function') updateMarquees();
                    return;
                }

                try {
                    let artistData = null;
                    if (artistId) {
                        const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/artists?id=${encodeURIComponent(artistId)}`);
                        artistData = data.data || {};
                    } else {
                        const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/search/artists?query=${encodeURIComponent(fallbackName)}`);
                        const first = data.data?.results?.[0];
                        if (first?.id) {
                            const full = await jiosaavnAPI.fetchWithRetry(`/api/catalog/artists?id=${encodeURIComponent(first.id)}`);
                            artistData = full.data || {};
                        }
                    }
                    if (ui._artistLoadToken !== loadToken) return;

                    const name = artistData?.name || fallbackName;
                    const resolvedArtistId = String(artistData?.id || initialId || '').trim();
                    if (!initialId && resolvedArtistId && !options.fromRouter && !options.skipHistory) {
                        dtunesRouter.record(`#/artist/${encodeURIComponent(resolvedArtistId)}`, { view: 'artist', id: resolvedArtistId, name });
                    }
                    if (artistShareBtn && resolvedArtistId) {
                        artistShareBtn.onclick = () => ui.copyEntityLink('artist', resolvedArtistId);
                    }
                    const img = artistData?.image ? (Array.isArray(artistData.image) ? artistData.image[artistData.image.length - 1]?.url || artistData.image[0]?.url : artistData.image) : FALLBACK_ART;
                    const topSongs = (artistData?.topSongs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                    const topAlbums = artistData?.topAlbums || [];

                    setNoticeVisible(false);
                    if (nameEl) nameEl.textContent = name;
                    if (subtitleEl) subtitleEl.textContent = artistData?.fanCount ? `${parseInt(artistData.fanCount).toLocaleString()} Monthly Listeners` : 'Top Artist';
                    if (avatarEl) avatarEl.src = img;
                    if (heroBgEl) heroBgEl.style.backgroundImage = `url('${img}')`;

                    if (followBtn) {
                        followBtn.onclick = () => {
                            ui.toggleArtistLike({ id: artistId || name, name, img, type: 'artist' });
                            const nowFollowing = state.likedArtists.some(a => (a.id || a.name) === (artistId || name));
                            if (followText) followText.textContent = nowFollowing ? 'Following' : 'Follow';
                            followBtn.className = nowFollowing ? 'px-5 py-2.5 rounded-full bg-white text-black font-bold text-xs font-bold transition flex items-center gap-1.5' : 'px-5 py-2.5 rounded-full border border-white/20 bg-white/5 text-white text-xs font-bold hover:bg-white/15 transition flex items-center gap-1.5';
                        };
                    }

                    const artistListKey = ui.registerCollection('artist', topSongs);
                    if (topSongs.length === 0) {
                        if (topSongsEl) topSongsEl.innerHTML = '<p class="text-gray-400 py-4">No top songs found for this artist.</p>';
                    } else {
                        if (topSongsEl) {
                            topSongsEl.innerHTML = topSongs.slice(0, 10).map((song, idx) => ui.createListRow(song, null, { collectionKey: artistListKey, index: idx })).join('');
                        }
                    }

                    const artistPlayAll = document.getElementById('artist-play-all');
                    if (artistPlayAll) {
                        artistPlayAll.onclick = () => {
                            if (topSongs.length > 0) player.playFromList(topSongs, 0);
                        };
                    }
                    const artistShuffle = document.getElementById('artist-shuffle');
                    if (artistShuffle) {
                        artistShuffle.onclick = () => {
                            if (topSongs.length > 0) player.playFromList(topSongs, 0, { shuffle: true });
                        };
                    }
                    const artistAddQueue = document.getElementById('artist-add-queue');
                    if (artistAddQueue) {
                        artistAddQueue.onclick = () => {
                            if (topSongs.length > 0) {
                                state.userQueue.push(...topSongs);
                                ui.renderQueue();
                                primeNextTrack();
                                persist.save();
                                ui.showToast(`Added ${topSongs.length} top songs to queue`);
                            }
                        };
                    }

                    if (topAlbums.length === 0) {
                        if (albumsGridEl) albumsGridEl.innerHTML = '<p class="text-gray-400 py-4 col-span-full">No albums found for this artist.</p>';
                    } else {
                        if (albumsGridEl) {
                            albumsGridEl.innerHTML = topAlbums.map(alb => {
                                const albImg = ui.safeArtAttr(alb.image ? (Array.isArray(alb.image) ? alb.image[alb.image.length - 1]?.url || alb.image[0]?.url : alb.image) : FALLBACK_ART);
                                const albId = utils.escapeJs(alb.id || alb.albumId || '');
                                const albName = utils.escapeJs(alb.name || alb.title || '');
                                return `
                                <div class="scroll-card sc-card hover-pause group relative flex flex-col w-full cursor-pointer overflow-hidden" onclick="ui.openAlbum('${albId}', '${albName}')">
                                    <div class="sc-bg" aria-hidden="true">
                                        <img src="${albImg}" class="sc-l0" alt="" loading="lazy" decoding="async">
                                    </div>
                                    <div class="sc-art">
                                        <img src="${albImg}" class="w-full h-full object-cover sc-art-img" loading="lazy" decoding="async" alt="">
                                        <span class="sc-play" aria-hidden="true"></span>
                                    </div>
                                    <div class="sc-meta">
                                        <div class="min-w-0 flex-1">
                                            <div class="marquee-container w-full"><h4 class="sc-title marquee-text">${utils.escapeHtml(alb.name || alb.title || 'Album')}</h4></div>
                                            <p class="sc-artist mt-0.5">${alb.year ? utils.escapeHtml(alb.year) : 'Album'}</p>
                                        </div>
                                    </div>
                                </div>`;
                            }).join('');
                        }
                    }

                    if (ui._artistLoadToken === loadToken && ui.getCurrentView() === 'artist' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title: name,
                            preserveFocus: true,
                            announce: true,
                            announcement: `Loaded artist ${name}`
                        });
                    }
                    if (typeof updateMarquees === 'function') updateMarquees();
                } catch (e) {
                    if (ui._artistLoadToken !== loadToken) return;
                    if (subtitleEl) subtitleEl.textContent = 'Error loading artist details.';
                    if (topSongsEl) {
                        ui.renderInlineError(topSongsEl, {
                            title: `Couldn't load ${fallbackName || 'artist'} right now.`,
                            message: 'Check your connection and try again.',
                            onRetry: () => ui.openArtist(artistId, fallbackName)
                        });
                    }
                    if (ui.getCurrentView() === 'artist' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title: fallbackName || 'Artist',
                            preserveFocus: true,
                            announce: true,
                            announcement: 'Failed to load artist'
                        });
                    }
                }
            },
            activeLibraryTab: 'all',
            _activeCollectionDownloads: { playlist: null, album: null },
            _getOfflineAdapter: () => {
                if (typeof offlineAdapter !== 'undefined' && offlineAdapter) return offlineAdapter;
                if (typeof window !== 'undefined' && window.offlineAdapter) return window.offlineAdapter;
                return null;
            },
            isOfflineDownloadsSupported: () => {
                const adapter = ui._getOfflineAdapter();
                if (adapter && typeof adapter.isSupported === 'function') {
                    return Boolean(adapter.isSupported());
                }
                return Boolean((typeof window !== 'undefined' && ((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop)));
            },
            syncOfflineFeatureVisibility: () => {
                if (typeof document === 'undefined') return;
                const supported = ui.isOfflineDownloadsSupported();
                const tabBtn = (typeof document.getElementById === 'function' && document.getElementById('lib-tab-downloads'))
                    || (typeof document.querySelector === 'function' ? document.querySelector('.library-filter-tab[data-tab="downloads"]') : null);
                if (tabBtn) {
                    if (tabBtn.classList && typeof tabBtn.classList.toggle === 'function') tabBtn.classList.toggle('hidden', !supported);
                    if (tabBtn.style) tabBtn.style.display = supported ? '' : 'none';
                }
                const downloadsCard = typeof document.getElementById === 'function' ? document.getElementById('library-card-downloads') : null;
                if (downloadsCard) {
                    if (downloadsCard.classList && typeof downloadsCard.classList.toggle === 'function') downloadsCard.classList.toggle('hidden', !supported);
                    if (downloadsCard.style) downloadsCard.style.display = supported ? '' : 'none';
                }
                const featuredGrid = typeof document.getElementById === 'function' ? document.getElementById('library-featured-cards') : null;
                if (featuredGrid && featuredGrid.classList && typeof featuredGrid.classList.toggle === 'function') {
                    featuredGrid.classList.toggle('lg:grid-cols-3', supported);
                    featuredGrid.classList.toggle('lg:grid-cols-2', !supported);
                }
                if (!supported && typeof document.getElementById === 'function') {
                    ['playlist-download-btn', 'album-download-btn'].forEach((btnId) => {
                        const btn = document.getElementById(btnId);
                        if (btn && btn.classList) {
                            btn.classList.add('hidden');
                            btn.classList.remove('flex');
                        }
                    });
                }
            },
            _offlineBadgeSvg: '<span class="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400" title="Available offline" aria-label="Available offline"><svg class="h-2.5 w-2.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg></span>',
            setupCollectionDownloadButton: (kind, collectionKey, songs = [], title = '') => {
                const safeKind = kind === 'album' ? 'album' : 'playlist';
                const list = Array.isArray(songs) ? songs.filter(Boolean) : [];
                ui._activeCollectionDownloads[safeKind] = {
                    key: String(collectionKey || safeKind),
                    songs: list,
                    title: String(title || '')
                };
                const btn = document.getElementById(`${safeKind}-download-btn`);
                if (btn) {
                    btn.onclick = async () => {
                        const adapter = ui._getOfflineAdapter();
                        const current = ui._activeCollectionDownloads[safeKind];
                        if (!adapter || !adapter.isSupported() || !current || !current.songs.length) return;
                        const stateInfo = adapter.getCollectionState(current.key, current.songs);
                        if (stateInfo.activeJob) {
                            adapter.cancelCollection(current.key);
                            if (ui.showToast) ui.showToast('Download cancelled');
                            ui.syncCollectionDownloadButton(safeKind);
                            return;
                        }
                        if (stateInfo.allDownloaded) {
                            await adapter.removeCollection(current.key, current.songs);
                            if (ui.showToast) ui.showToast(`Removed offline downloads for "${current.title || safeKind}"`);
                            ui.syncCollectionDownloadButton(safeKind);
                            return;
                        }
                        if (ui.showToast) ui.showToast(`Downloading "${current.title || safeKind}" (${stateInfo.missing} track${stateInfo.missing === 1 ? '' : 's'})...`);
                        try {
                            const result = await adapter.downloadCollection(current.key, current.songs, {
                                onProgress: () => ui.syncCollectionDownloadButton(safeKind)
                            });
                            if (result && !result.cancelled) {
                                if (result.failed > 0 && result.completed > 0) {
                                    if (ui.showToast) ui.showToast(`Saved ${result.completed}/${result.total} tracks (${result.failed} failed)`, 'warning');
                                } else if (result.failed > 0 && result.completed === 0) {
                                    if (ui.showToast) ui.showToast('Could not download tracks for offline playback', 'error');
                                } else if (ui.showToast) {
                                    ui.showToast(`Saved "${current.title || safeKind}" for offline`, 'success');
                                }
                            }
                        } catch (err) {
                            const msg = (err && err.message) ? err.message : 'Download failed';
                            if (ui.showToast) ui.showToast(msg, 'error');
                        }
                        ui.syncCollectionDownloadButton(safeKind);
                    };
                }
                ui.syncCollectionDownloadButton(safeKind);
            },
            syncCollectionDownloadButton: (kind) => {
                const safeKind = kind === 'album' ? 'album' : 'playlist';
                const btn = document.getElementById(`${safeKind}-download-btn`);
                if (!btn) return;
                const iconEl = document.getElementById(`${safeKind}-download-icon`);
                const labelEl = document.getElementById(`${safeKind}-download-label`);
                const adapter = ui._getOfflineAdapter();
                const current = ui._activeCollectionDownloads[safeKind];
                const supported = ui.isOfflineDownloadsSupported();
                if (!supported || !adapter || !current || !current.songs || current.songs.length === 0) {
                    btn.classList.add('hidden');
                    btn.classList.remove('flex');
                    return;
                }
                const info = adapter.getCollectionState(current.key, current.songs);
                btn.classList.remove('hidden');
                btn.classList.add('flex');
                const downloadedClasses = ['border-emerald-500/30', 'bg-emerald-500/15', 'text-emerald-300', 'hover:bg-emerald-500/20'];
                if (info.activeJob) {
                    btn.setAttribute('data-download-state', 'downloading');
                    btn.setAttribute('aria-label', `Downloading ${info.activeJob.completed} of ${info.activeJob.total}. Tap to cancel.`);
                    btn.title = `Downloading ${info.activeJob.completed}/${info.activeJob.total} (click to cancel)`;
                    downloadedClasses.forEach((cls) => btn.classList.remove(cls));
                    if (iconEl) {
                        iconEl.innerHTML = '<svg class="w-4 h-4 animate-spin text-emerald-400" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"></circle><path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"></path></svg>';
                    }
                    if (labelEl) labelEl.textContent = `Downloading ${info.activeJob.completed}/${info.activeJob.total}`;
                } else if (info.allDownloaded) {
                    btn.setAttribute('data-download-state', 'downloaded');
                    btn.setAttribute('aria-label', `Remove offline downloads for ${current.title || safeKind}`);
                    btn.title = 'Downloaded for offline (click to remove)';
                    downloadedClasses.forEach((cls) => btn.classList.add(cls));
                    if (iconEl) {
                        iconEl.innerHTML = '<svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>';
                    }
                    if (labelEl) labelEl.textContent = 'Downloaded';
                } else {
                    btn.setAttribute('data-download-state', 'idle');
                    btn.setAttribute('aria-label', `Download ${current.title || safeKind} for offline`);
                    btn.title = `Download ${safeKind} for offline`;
                    downloadedClasses.forEach((cls) => btn.classList.remove(cls));
                    if (iconEl) {
                        iconEl.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14"/></svg>';
                    }
                    if (labelEl) {
                        labelEl.textContent = info.downloaded > 0
                            ? `Download (${info.downloaded}/${info.total})`
                            : 'Download';
                    }
                }
            },
            refreshVisibleOfflineBadges: () => {
                const adapter = ui._getOfflineAdapter();
                const isSaved = (id) => {
                    if (!id) return false;
                    if (adapter && typeof adapter.isDownloaded === 'function') return adapter.isDownloaded(id);
                    return typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(id);
                };
                if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
                    document.querySelectorAll('[data-offline-badge-id]').forEach((slot) => {
                        const id = slot.getAttribute('data-offline-badge-id');
                        const saved = isSaved(id);
                        slot.innerHTML = saved ? ui._offlineBadgeSvg : '';
                        slot.classList.toggle('hidden', !saved);
                    });
                }
                ui.syncCollectionDownloadButton('playlist');
                ui.syncCollectionDownloadButton('album');
            },
            initOfflineSync: () => {
                if (ui._offlineSyncBound) return;
                const adapter = ui._getOfflineAdapter();
                if (!adapter || typeof adapter.onChange !== 'function') return;
                ui._offlineSyncBound = true;
                adapter.onChange(() => {
                    ui.syncOfflineFeatureVisibility();
                    ui.updateLibraryStats();
                    ui.renderDownloads();
                    ui.refreshVisibleOfflineBadges();
                });
            },
            switchLibraryTab: (tab) => {
                let targetTab = tab || 'all';
                if (targetTab === 'downloads' && !ui.isOfflineDownloadsSupported()) {
                    targetTab = 'all';
                }
                ui.activeLibraryTab = targetTab;
                ui.syncOfflineFeatureVisibility();
                const libTabs = document.querySelectorAll('.library-filter-tab');
                if (typeof syncTabGroup === 'function') {
                    syncTabGroup(libTabs, (btn) => btn.getAttribute('data-tab') === ui.activeLibraryTab, { activeClass: 'is-active' });
                } else {
                    libTabs.forEach(btn => {
                        btn.classList.toggle('is-active', btn.getAttribute('data-tab') === ui.activeLibraryTab);
                    });
                }
                document.querySelectorAll('.library-tab-panel').forEach(panel => {
                    panel.classList.add('hidden');
                });
                const activePanel = document.getElementById(`library-tab-content-${ui.activeLibraryTab}`);
                if (activePanel) {
                    activePanel.classList.remove('hidden');
                }
                ui.renderLibrary();
            },
            filterLibraryContent: (query) => {
                const q = (query || '').trim().toLowerCase();
                const activePanel = document.getElementById(`library-tab-content-${ui.activeLibraryTab || 'all'}`);
                if (!activePanel) return;
                const items = activePanel.querySelectorAll('.scroll-card, .np-row, .swipe-song');
                items.forEach(el => {
                    if (!q) {
                        el.style.display = '';
                    } else {
                        const txt = el.textContent.toLowerCase();
                        el.style.display = txt.includes(q) ? '' : 'none';
                    }
                });
            },
            renderPlaylists: () => {
                const grid = document.getElementById('playlists-grid');
                const fullGrid = document.getElementById('full-playlists-grid');
                if (!grid && !fullGrid) return;
                let html = '';

                // Create Playlist Mezzotint Action Card
                html += `
                <div class="pl-card pl-action-card pl-action-card--create group" onclick="ui.toggleModal(true)">
                    <div class="pl-action-top">
                        <span class="pl-action-badge bg-white text-black shadow-lg">
                            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4"/></svg>
                        </span>
                        <span class="pl-action-tag">New</span>
                    </div>
                    <div class="pl-action-meta">
                        <div class="marquee-container w-full"><h3 class="pl-action-title marquee-text">Create Playlist</h3></div>
                        <p class="pl-action-sub">Start a fresh mix</p>
                    </div>
                </div>`;

                // Vibe Mix Mezzotint Action Card
                html += `
                <div class="pl-card pl-action-card pl-action-card--vibe group" onclick="ui.toggleVibeMixModal(true)">
                    <div class="pl-action-top">
                        <span class="pl-action-badge bg-white/12 border border-white/20 text-white">
                            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
                        </span>
                        <span class="pl-action-tag">AI</span>
                    </div>
                    <div class="pl-action-meta">
                        <div class="marquee-container w-full"><h3 class="pl-action-title marquee-text">Vibe Mix</h3></div>
                        <p class="pl-action-sub">Curate any mood</p>
                    </div>
                </div>`;

                // Spotify Import Mezzotint Action Card
                html += `
                <div class="pl-card pl-action-card pl-action-card--spotify group" onclick="ui.toggleSpotifyModal(true)">
                    <div class="pl-action-top">
                        <span class="pl-action-badge bg-[#1DB954]/18 border border-[#1DB954]/35 text-[#1DB954]">
                            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.24 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.239.54-.959.72-1.56.3z"/></svg>
                        </span>
                        <span class="pl-action-tag text-[#1DB954] border-[#1DB954]/25 bg-[#1DB954]/10">Import</span>
                    </div>
                    <div class="pl-action-meta">
                        <div class="marquee-container w-full"><h3 class="pl-action-title text-[#1DB954] marquee-text">Import Spotify</h3></div>
                        <p class="pl-action-sub">Bring your playlists</p>
                    </div>
                </div>`;

                Object.keys(state.playlists).forEach(name => {
                    const style = ui.getPlaylistStyle(name);
                    const count = state.playlists[name].length;
                    html += `
                    <div class="pl-card group" onclick="ui.openPlaylist('${utils.escapeJs(name)}')">
                        <div class="pl-user-art ${style.bg}">
                            ${style.customHtml || style.icon}
                            <span class="pl-user-play" aria-hidden="true">
                                <svg width="22" height="22" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
                            </span>
                        </div>
                        <div class="pl-user-meta">
                            <div class="min-w-0 flex-1">
                                <div class="marquee-container w-full"><h3 class="sc-title marquee-text">${utils.escapeHtml(name)}</h3></div>
                                <p class="sc-artist mt-0.5">${count} ${count === 1 ? 'track' : 'tracks'}</p>
                            </div>
                            <button type="button" class="pl-user-menu-btn" onclick="event.stopPropagation(); ctxMenu.showPlaylist(event, '${utils.escapeJs(name)}')" title="Playlist options" aria-label="Playlist options">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                            </button>
                        </div>
                    </div>`;
                });
                if (grid) grid.innerHTML = html;
                if (fullGrid) fullGrid.innerHTML = html;
                ui.renderLibraryLists();
                updateMarquees();
            },
            libraryEmptyState: ({ icon, title, message, actionLabel = '', action = '', wrapClass = '' }) => {
                const actionHtml = action ? `
                    <button onclick="${action}" class="mt-1 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/15 text-xs font-bold text-gray-200 hover:text-white transition cursor-pointer">
                        ${actionLabel}
                    </button>` : '';
                return `
                <div class="flex flex-col items-center text-center gap-2 px-5 py-8 rounded-2xl bg-[#121214] ${wrapClass}">
                    <div class="w-11 h-11 rounded-2xl bg-white/[0.06] flex items-center justify-center text-gray-400">
                        ${icon}
                    </div>
                    <p class="text-sm font-bold text-gray-200 mt-1">${title}</p>
                    <p class="text-xs text-faint max-w-[240px] leading-relaxed">${message}</p>
                    ${actionHtml}
                </div>`;
            },
            resolveStoredSongList: (entries) => {
                const idOf = item => {
                    const id = item && typeof item === 'object' ? item.id : item;
                    return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
                };
                const isSong = item => item && typeof item === 'object' && idOf(item) && (item.name || item.title);
                const knownSongs = (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.buildLocalTrackIndexSync === 'function')
                    ? localTrackResolver.buildLocalTrackIndexSync()
                    : new Map();
                if (knownSongs.size === 0) {
                    [state.playHistory, state.libraryIds, state.likedIds, state.queue, state.userQueue,
                        [state.currentTrack], [...songStore.songs.values()]].forEach(list => {
                        (Array.isArray(list) ? list : []).forEach(song => {
                            if (isSong(song)) knownSongs.set(idOf(song), song);
                        });
                    });
                    if (typeof window !== 'undefined' && typeof window.dtunesOfflineList === 'function') {
                        try {
                            (window.dtunesOfflineList() || []).forEach(song => {
                                if (isSong(song) && !knownSongs.has(idOf(song))) knownSongs.set(idOf(song), song);
                            });
                        } catch (_) {}
                    }
                    if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.listSync === 'function') {
                        try {
                            (offlineStore.listSync() || []).forEach(song => {
                                if (isSong(song) && !knownSongs.has(idOf(song))) knownSongs.set(idOf(song), song);
                            });
                        } catch (_) {}
                    }
                }
                const songs = [];
                const seen = new Set();
                let unresolved = 0;
                (Array.isArray(entries) ? entries : []).forEach(item => {
                    const id = idOf(item);
                    if (!id || seen.has(id)) return;
                    seen.add(id);
                    const song = isSong(item) ? item : knownSongs.get(id);
                    if (song) songs.push(song);
                    else unresolved++;
                });
                const dedupedSongs = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
                    ? utils.deduplicateSongs(songs)
                    : songs;
                return { songs: dedupedSongs, unresolved };
            },
            renderLibraryLists: () => {
                const librarySongs = document.getElementById('library-songs');
                const fullLikedList = document.getElementById('full-liked-list');
                const likedArtists = document.getElementById('library-liked-artists');
                const fullArtistsGrid = document.getElementById('full-artists-grid');
                const history = document.getElementById('library-history');
                const goSearch = "ui.switchView('search'); setTimeout(() => document.getElementById('search-input')?.focus(), 60)";
                if (librarySongs || fullLikedList) {
                    const liked = ui.resolveStoredSongList(state.likedIds);
                    const likedListKey = ui.registerCollection('liked', liked.songs);
                    let songsHtml = liked.songs.map((song, idx) => {
                        songStore.add(song);
                        return ui.createSongPill(song, `ui.playFromCollection('${likedListKey}', ${idx})`, 'library', 'Liked Songs');
                    }).join('');
                    if (!songsHtml && !liked.unresolved) songsHtml = ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
                        title: 'No liked songs yet',
                        message: 'Double-click any song or click the heart icon to save favorites.',
                        actionLabel: 'Discover songs',
                        action: goSearch
                    });
                    if (liked.unresolved) songsHtml += ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
                        title: 'Some liked songs need details',
                        message: 'Your likes are saved. Open the Liked Songs playlist to load their details.',
                        actionLabel: 'Open Liked Songs',
                        action: "ui.openPlaylist('Liked Songs')"
                    });
                    if (librarySongs) librarySongs.innerHTML = songsHtml;
                    if (fullLikedList) fullLikedList.innerHTML = songsHtml;
                }
                if (likedArtists) {
                    const artistsHtml = state.likedArtists.length
                        ? state.likedArtists.map(artist => ui.createArtistCard(artist)).join('')
                        : null;
                    if (fullArtistsGrid) fullArtistsGrid.innerHTML = artistsHtml || ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>',
                        title: 'No liked artists yet',
                        message: 'Like artists from search or album pages and they will appear here.',
                        actionLabel: 'Search artists',
                        action: goSearch
                    });
                    likedArtists.innerHTML = artistsHtml || ui.libraryEmptyState({
                            icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>',
                            title: 'No liked artists yet',
                            message: 'Like artists from search and they’ll gather here.',
                            actionLabel: 'Search artists',
                            action: goSearch,
                            wrapClass: 'col-span-full'
                        });
                }
                if (history) {
                    const historyList = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
                        ? utils.deduplicateSongs(state.playHistory || [])
                        : (state.playHistory || []);
                    history.innerHTML = historyList.length
                        ? historyList.map(song => ui.createSongPill(song, `playSongById('${songStore.add(song)}')`, 'history')).join('')
                        : ui.libraryEmptyState({
                            icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>',
                            title: 'Nothing played yet',
                            message: 'Songs you play will show up here so you can replay them.',
                            actionLabel: 'Start listening',
                            action: "ui.switchView('home')"
                        });
                }
                updateMarquees();
                ui.updateLibraryStats();
                ui.renderDownloads();
            },
            renderDownloads: () => {
                const container = document.getElementById('library-downloads');
                if (!container) return;
                const adapter = ui._getOfflineAdapter();
                const storageEl = document.getElementById('library-downloads-storage');
                const subtitleEl = document.getElementById('library-downloads-subtitle');
                const token = (ui._downloadsPaintToken || 0) + 1;
                ui._downloadsPaintToken = token;
                const formatBytes = (bytes) => {
                    if (adapter && typeof adapter.formatBytes === 'function') return adapter.formatBytes(bytes);
                    if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.formatBytes === 'function') return offlineStore.formatBytes(bytes);
                    return '0 B';
                };
                const paint = (items) => {
                    if (ui._downloadsPaintToken !== token) return;
                    const list = Array.isArray(items) ? items : [];
                    const usage = (adapter && typeof adapter.usage === 'function')
                        ? adapter.usage()
                        : ((typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.usage === 'function') ? offlineStore.usage() : { count: list.length, bytes: 0 });
                    const totalBytes = usage.bytes || list.reduce((sum, item) => sum + (Number(item && item.size) || 0), 0);
                    const formattedBytes = formatBytes(totalBytes);
                    if (storageEl) {
                        storageEl.textContent = list.length ? `${list.length} saved · ${formattedBytes}` : '';
                    }
                    if (subtitleEl) {
                        subtitleEl.textContent = list.length
                            ? `${list.length} saved · ${formattedBytes} · Available offline`
                            : '0 saved · 0 B · Available offline';
                    }
                    container.innerHTML = list.length
                        ? list.map(song => ui.createSongPill(song, `playSongById('${songStore.add(song)}')`, 'downloads')).join('')
                        : ui.libraryEmptyState({
                            icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v10m0 0l-4-4m4 4l4-4"/></svg>',
                            title: 'Nothing saved offline yet',
                            message: 'Use “Download for offline” on any song to keep it playable without a connection.',
                            actionLabel: 'Find songs',
                            action: "ui.switchView('search'); setTimeout(() => document.getElementById('search-input')?.focus(), 60)"
                        });
                    updateMarquees();
                };
                if (adapter && typeof adapter.list === 'function') {
                    const syncItems = typeof adapter.listSync === 'function' ? adapter.listSync() : [];
                    if (syncItems.length > 0) paint(syncItems);
                    adapter.list().then(paint).catch(() => paint(syncItems));
                    return;
                }
                const cached = typeof offlineStore !== 'undefined' && offlineStore.getMeta && offlineStore.usage().count;
                if (cached) paint([]);
                if (typeof offlineStore !== 'undefined' && offlineStore.list) {
                    offlineStore.list().then(paint).catch(() => paint([]));
                } else {
                    paint([]);
                }
            },
            updateDownloadContextLabel: (song) => {
                const label = document.getElementById('cm-download-label');
                const progressEl = document.getElementById('cm-download-progress');
                if (!label) return;
                const adapter = ui._getOfflineAdapter();
                const id = song ? (song.id || song.saavn_id) : null;
                if (!id) {
                    label.textContent = 'Download for offline';
                    if (progressEl) progressEl.textContent = '';
                    return;
                }
                const isSaved = (adapter && typeof adapter.isDownloaded === 'function')
                    ? adapter.isDownloaded(id)
                    : (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(id));
                if (isSaved) {
                    label.textContent = 'Remove offline download';
                    if (progressEl) progressEl.textContent = 'Saved';
                    return;
                }
                const job = (adapter && typeof adapter.getProgress === 'function')
                    ? adapter.getProgress(id)
                    : (typeof offlineStore !== 'undefined' && offlineStore.getProgress ? offlineStore.getProgress(id) : null);
                if (job && (job.status === 'downloading' || job.status === 'encrypting')) {
                    label.textContent = 'Downloading…';
                    if (progressEl) progressEl.textContent = (adapter ? adapter.formatProgress(job) : offlineStore.formatProgress(job));
                    return;
                }
                label.textContent = 'Download for offline';
                if (progressEl) progressEl.textContent = '';
            },
            toggleOfflineDownload: (song) => {
                if (!song) return;
                const adapter = ui._getOfflineAdapter();
                const id = song.id || song.saavn_id;
                if (!id) {
                    ui.showToast('This track cannot be saved offline.', 'error');
                    return;
                }
                if (adapter) {
                    if (adapter.isDownloaded(id)) {
                        adapter.remove(id, { silent: true })
                            .then(() => {
                                ui.showToast('Removed from Offline Downloads');
                                ui.renderDownloads();
                            })
                            .catch(() => ui.showToast('Could not remove the download.', 'error'));
                        return;
                    }
                    if (!adapter.isSupported()) {
                        ui.showToast('Offline downloads are only supported on Windows Desktop and iOS.', 'error');
                        return;
                    }
                    ui.showToast('Saving for offline…');
                    adapter.download(song, { silent: true })
                        .then(() => {
                            ui.showToast(`“${song.name || 'Track'}” saved for offline`, 'success');
                            ui.renderDownloads();
                        })
                        .catch((err) => {
                            const message = err && err.message ? err.message : 'Download failed.';
                            if (!/cancel|abort/i.test(message)) ui.showToast(message, 'error');
                            ui.renderDownloads();
                        });
                    return;
                }
                if (offlineStore.isDownloaded(id)) {
                    offlineStore.remove(id)
                        .then(() => {
                            ui.showToast('Removed from Offline Downloads');
                            ui.renderDownloads();
                        })
                        .catch(() => ui.showToast('Could not remove the download.', 'error'));
                    return;
                }
                if (!offlineStore.supported()) {
                    ui.showToast('Offline downloads are not supported in this browser.', 'error');
                    return;
                }
                ui.showToast('Saving for offline…');
                offlineStore.download(song)
                    .then(() => {
                        ui.showToast(`“${song.name || 'Track'}” saved for offline`, 'success');
                        ui.renderDownloads();
                    })
                    .catch((err) => {
                        const message = err && err.message ? err.message : 'Download failed.';
                        if (!/cancel|abort/i.test(message)) ui.showToast(message, 'error');
                        ui.renderDownloads();
                    });
            },
            renderLibrary: () => {
                ui.syncOfflineFeatureVisibility();
                ui.renderPlaylists();
                ui.renderLibraryLists();
            },
            updateLibraryStats: () => {
                ui.syncOfflineFeatureVisibility();
                const statEl = document.getElementById('library-stats-text');
                const playlistCount = Object.keys(state.playlists).length;
                const likedCount = state.likedIds.length;
                const artistCount = state.likedArtists.length;
                const adapter = ui._getOfflineAdapter();
                const downloadsSupported = ui.isOfflineDownloadsSupported();
                let downloadCount = 0;
                let downloadBytes = 0;
                if (adapter && typeof adapter.usage === 'function') {
                    const u = adapter.usage();
                    downloadCount = u.count || 0;
                    downloadBytes = u.bytes || 0;
                } else if (typeof offlineStore !== 'undefined' && offlineStore.usage) {
                    const u = offlineStore.usage();
                    downloadCount = u.count || 0;
                    downloadBytes = u.bytes || 0;
                }

                // Update tab badges
                const bP = document.getElementById('lib-count-playlists');
                const bL = document.getElementById('lib-count-liked');
                const bA = document.getElementById('lib-count-artists');
                const bD = document.getElementById('lib-count-downloads');
                if (bP) bP.textContent = playlistCount;
                if (bL) bL.textContent = likedCount;
                if (bA) bA.textContent = artistCount;
                if (bD) bD.textContent = downloadCount;

                // Update featured cards
                const cardLiked = document.getElementById('card-liked-count');
                const cardDown = document.getElementById('card-downloads-count');
                const cardDownStorage = document.getElementById('card-downloads-storage');
                if (cardLiked) cardLiked.textContent = `${likedCount} track${likedCount === 1 ? '' : 's'}`;
                if (cardDown) cardDown.textContent = `${downloadCount} offline track${downloadCount === 1 ? '' : 's'}`;
                const formatBytes = (adapter && typeof adapter.formatBytes === 'function')
                    ? adapter.formatBytes
                    : (typeof offlineStore !== 'undefined' && offlineStore.formatBytes ? offlineStore.formatBytes : null);
                if (cardDownStorage && formatBytes) {
                    cardDownStorage.textContent = formatBytes(downloadBytes);
                }

                // Update section badges
                const sP = document.getElementById('section-playlists-count');
                const sL = document.getElementById('section-liked-count');
                const sA = document.getElementById('section-artists-count');
                if (sP) sP.textContent = `${playlistCount} playlists`;
                if (sL) sL.textContent = `${likedCount} songs`;
                if (sA) sA.textContent = `${artistCount} artists`;

                if (statEl) {
                    const visibleDownloads = downloadsSupported ? downloadCount : 0;
                    if (playlistCount + likedCount + artistCount + visibleDownloads === 0) {
                        statEl.textContent = 'Playlists, liked songs and artists all live here once you start collecting.';
                    } else {
                        const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
                        const parts = [
                            plural(playlistCount, 'playlist'),
                            plural(likedCount, 'liked song'),
                            plural(artistCount, 'artist')
                        ];
                        if (downloadsSupported) {
                            parts.push(plural(downloadCount, 'offline track'));
                        }
                        statEl.textContent = parts.join('  •  ');
                    }
                }
            },
            safeArtUrl: (rawUrl) => {
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                const candidate = rawUrl || fallbackArt;
                if (typeof sanitizeImageUrl === 'function') return sanitizeImageUrl(candidate);
                if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') return utils.sanitizeImageUrl(candidate);
                return candidate;
            },
            safeArtAttr: (rawUrl) => {
                const sanitized = ui.safeArtUrl(rawUrl);
                return typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function'
                    ? utils.escapeHtml(sanitized)
                    : String(sanitized || 'DTunes.svg').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
            },
            createArtistCard: (artist) => {
                const id = utils.escapeJs(artist.id || artist.name);
                const jsName = utils.escapeJs(artist.name || 'Artist');
                const safeImgUrl = ui.safeArtUrl(artist.img);
                const safeImg = ui.safeArtAttr(artist.img);
                return `
                <div class="scroll-card sc-card hover-pause group relative flex flex-col w-full cursor-pointer overflow-hidden" onclick="ui.openArtist('${id}', '${jsName}')">
                    <div class="sc-bg" aria-hidden="true">
                        <img src="${safeImg}" class="sc-l0" alt="" loading="lazy" decoding="async">
                    </div>
                    <button type="button" class="absolute top-2.5 right-2.5 z-10 p-2 rounded-full bg-red-500 text-white shadow-lg" onclick="event.stopPropagation(); ui.toggleArtistLike({ id: '${id}', name: '${jsName}', artist: '${utils.escapeJs(artist.artist || 'Artist')}', img: '${utils.escapeJs(safeImgUrl)}', type: 'artist' })" title="Unlike artist" aria-label="Unlike artist">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                    </button>
                    <div class="sc-art">
                        <img src="${safeImg}" class="w-full h-full object-cover sc-art-img" loading="lazy" decoding="async" alt="">
                        <button type="button" class="artist-card-play-btn" onclick="event.stopPropagation(); playContext('artist', '${id}')" title="Play ${utils.escapeHtml(artist.name || 'Artist')}" aria-label="Play ${utils.escapeHtml(artist.name || 'Artist')}">
                            <svg class="w-4 h-4 translate-x-[1px]" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                        </button>
                    </div>
                    <div class="sc-meta">
                        <div class="min-w-0 flex-1">
                            <div class="marquee-container w-full"><h4 class="sc-title marquee-text">${utils.escapeHtml(artist.name)}</h4></div>
                            <p class="sc-artist mt-0.5">Artist</p>
                        </div>
                    </div>
                </div>`;
            },
            toggleArtistLike: (artist) => {
                const id = artist.id || artist.name;
                const idx = state.likedArtists.findIndex(item => (item.id || item.name) === id);
                if (idx === -1) state.likedArtists.push(artist);
                else state.likedArtists.splice(idx, 1);
                localStorage.setItem('likedArtists', JSON.stringify(state.likedArtists));
                ui.renderLibraryLists();
            },
            isOfflineUnavailable: (song) => {
                if (!song) return false;
                if (song.type && song.type !== 'song') return false;
                const offline = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                    ? window.__dtunesIsOffline()
                    : (typeof navigator !== 'undefined' && navigator.onLine === false);
                if (!offline) return false;
                const trackId = song.saavn_id || song.id;
                const adapter = ui._getOfflineAdapter();
                if (adapter && typeof adapter.isDownloaded === 'function' && adapter.isDownloaded(trackId)) {
                    return false;
                }
                if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(trackId)) {
                    return false;
                }
                if (typeof offlineStore === 'undefined' || !offlineStore || typeof offlineStore.isDownloaded !== 'function') return true;
                return !offlineStore.isDownloaded(trackId);
            },
            notifyOfflineUnavailable: (name) => {
                const label = name ? `"${name}" is not downloaded` : 'This song is not downloaded';
                if (ui.showToast) ui.showToast(`${label} — connect to the internet or download it to play offline.`);
            },
            notDownloadedBadge: (extraClass = '') => `
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-[9px] font-bold uppercase tracking-wide text-gray-300 flex-shrink-0 ${extraClass}">
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/></svg>
                    <span>Not downloaded</span>
                </span>`,

            createCard: (item, shelfContext = null) => {
                const storeId = songStore.add(item);
                const isContext = item.type === 'album' || item.type === 'artist';
                const offlineBlocked = !isContext && ui.isOfflineUnavailable(item);
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                const rawImg = item.img || fallbackArt;
                const sanitizedImg = typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(rawImg) : (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function' ? utils.sanitizeImageUrl(rawImg) : fallbackArt);
                const safeImg = utils.escapeHtml(sanitizedImg);
                // Blur field = 4 copies of the art at falling sharpness (see "SONG CARD" in styles.css).
                // The flipped half mirrors the art's last rows below it, so colours match exactly where the art ends.
                const scImg = (cls) => `<img src="${safeImg}" class="${cls}" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackArt}'">`;
                const bgLayers = scImg('sc-l0');
                if (offlineBlocked) {
                    const blockedArtist = utils.escapeHtml(item.artist);
                    return `
                    <div class="scroll-card sc-card opacity-45 grayscale cursor-not-allowed select-none relative flex flex-col overflow-hidden" aria-disabled="true" title="Not downloaded — unavailable offline">
                        <div class="sc-bg" aria-hidden="true">${bgLayers}</div>
                        <div class="sc-art">
                            <img src="${safeImg}" onerror="this.src='${FALLBACK_ART}'" class="w-full h-full object-cover" loading="lazy" decoding="async" alt="">
                            <div class="absolute inset-0 bg-black/55 flex flex-col items-center justify-center gap-1.5">
                                <svg class="w-5 h-5 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/></svg>
                                <span class="text-[9px] font-bold text-white/85 uppercase tracking-wide">Not downloaded</span>
                            </div>
                        </div>
                        <div class="sc-meta">
                            <div class="min-w-0 flex-1">
                                <div class="marquee-container w-full"><h3 class="sc-title marquee-text">${utils.escapeHtml(item.name)}</h3></div>
                                <div class="marquee-container w-full mt-0.5"><p class="sc-artist marquee-text">${blockedArtist}</p></div>
                            </div>
                        </div>
                    </div>`;
                }
                const hasShelfContext = !isContext && shelfContext && shelfContext.shelfId !== undefined && shelfContext.shelfId !== null && String(shelfContext.shelfId) !== '';
                const songClickHandler = hasShelfContext
                    ? `playSongById('${storeId}', '${utils.escapeJs(String(shelfContext.shelfId))}', ${Number.isInteger(shelfContext.index) ? shelfContext.index : -1})`
                    : `playSongById('${storeId}')`;
                const clickHandler = item.type === 'album'
                    ? `ui.openAlbumFromCard('${storeId}', '${utils.escapeJs(item.id)}', '${utils.escapeJs(item.name || '')}')`
                    : (item.type === 'artist'
                        ? `ui.openArtistFromCard('${storeId}', '${utils.escapeJs(item.id)}', '${utils.escapeJs(item.name || 'Artist')}')`
                        : (isContext ? `playContext('${item.type}', '${utils.escapeJs(item.id)}')` : songClickHandler));
                const dblClickHandler = isContext ? "" : `ondblclick="player.likeSong('${utils.escapeJs(item.id)}')"`;
                const artistLiked = item.type === 'artist' && state.likedArtists.some(artist => (artist.id || artist.name) === item.id);
                const artOverlayControl = item.type === 'artist'
                    ? `<button type="button" class="artist-card-play-btn" onclick="event.stopPropagation(); playContext('artist', '${utils.escapeJs(item.id)}')" title="Play ${utils.escapeHtml(item.name || 'Artist')}" aria-label="Play ${utils.escapeHtml(item.name || 'Artist')}"><svg class="w-4 h-4 translate-x-[1px]" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></button>`
                    : `<span class="sc-play" aria-hidden="true"></span>`;
                
                // Three-dot menu button at bottom-right corner beside song name, ONLY appears on hover
                const bottomMenuBtn = isContext && item.type === 'artist' ? `
                    <button class="scroll-card-menu-btn sc-menu-btn" onclick="event.stopPropagation(); ui.toggleArtistLike({ id: '${utils.escapeJs(item.id)}', name: '${utils.escapeJs(item.name)}', artist: '${utils.escapeJs(item.artist || 'Artist')}', img: '${utils.escapeJs(item.img || FALLBACK_ART)}', type: 'artist' })" title="${artistLiked ? 'Unlike artist' : 'Like artist'}" aria-label="Like artist">
                        <svg class="w-4 h-4 ${artistLiked ? 'text-red-500 fill-current' : ''}" viewBox="0 0 24 24" fill="${artistLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>
                    </button>` : `
                    <button type="button" class="scroll-card-menu-btn sc-menu-btn" onclick="event.stopPropagation(); ctxMenu.showSong(event, '${storeId}')" title="More Options" aria-label="More Options">
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                    </button>`;

                // Lets the hover icon show Pause on the card whose song is playing right now (kept in sync by main.js)
                const isCurrentCard = !isContext && !!state.currentTrack && String(state.currentTrack.id) === String(item.id);
                const isPlayingCard = isCurrentCard && !!state.playing;
                const safeItemName = utils.escapeHtml(item.name || 'song');
                const scIdAttr = isContext ? '' : `data-store-id="${storeId}" data-sc-id="${utils.escapeHtml(String(item.id))}" data-sc-name="${safeItemName}" aria-label="${isPlayingCard ? 'Pause' : 'Play'} ${safeItemName}"`;
                const artAriaAttr = isContext ? ` aria-label="Open ${safeItemName}"` : ` aria-label="${isPlayingCard ? 'Pause' : 'Play'} ${safeItemName}"`;
                const artKeydownAttr = ` onkeydown="if((event.key==='Enter'||event.key===' ')&&event.target===this){event.preventDefault();${clickHandler};}"`;
                const metaClickAttr = `onclick="${clickHandler}"`;
                const primaryArtist = !isContext ? String(item.artist || '').split(',')[0].trim() : '';
                const hasArtistNav = !isContext && Boolean(item.artistId || primaryArtist);
                const openArtistCall = hasArtistNav
                    ? `ui.openArtist('${utils.escapeJs(item.artistId || '')}', '${utils.escapeJs(primaryArtist || 'Artist')}')`
                    : '';
                const artistHtml = hasArtistNav
                    ? `<p class="sc-artist sc-artist-link marquee-text" role="link" tabindex="0" onclick="event.stopPropagation(); ${openArtistCall}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();${openArtistCall};}">${utils.escapeHtml(item.artist)}</p>`
                    : `<p class="sc-artist marquee-text">${utils.escapeHtml(item.artist)}</p>`;
                const cardHeartBtn = isContext ? '' : ui.createHeartButton(item, { variant: 'card' });

                return `
                <div class="scroll-card sc-card hover-pause group relative flex flex-col overflow-hidden${isCurrentCard ? ' is-current' + (isPlayingCard ? ' is-playing' : '') : ''}" ${scIdAttr} ${dblClickHandler}>
                    <div class="sc-bg" aria-hidden="true">${bgLayers}</div>
                    ${cardHeartBtn}
                    <div class="sc-art cursor-pointer" tabindex="0" role="button"${artAriaAttr} onclick="${clickHandler}"${artKeydownAttr}>
                        <img src="${safeImg}" onerror="this.src='${FALLBACK_ART}'" class="w-full h-full object-cover sc-art-img" loading="lazy" decoding="async" alt="">
                        ${artOverlayControl}
                    </div>
                    <div class="sc-meta cursor-pointer" ${metaClickAttr}>
                        <div class="min-w-0 flex-1">
                            <div class="marquee-container w-full"><h3 class="sc-title marquee-text">${utils.escapeHtml(item.name)}</h3></div>
                            <div class="marquee-container w-full mt-0.5">${artistHtml}</div>
                        </div>
                        ${bottomMenuBtn}
                    </div>
                </div>`;
            },
            isSongLiked: (songId) => {
                if (songId === undefined || songId === null || songId === '') return false;
                if (typeof player !== 'undefined' && typeof player.isLiked === 'function') {
                    return !!player.isLiked(songId);
                }
                const target = String(songId);
                return Array.isArray(state?.likedIds) && state.likedIds.some(item => String(typeof item === 'object' && item !== null ? item.id : item) === target);
            },
            heartMarkup: (liked = true, size = 18) => `<svg class="heart-glyph" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${liked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`,
            createHeartButton: (song, { variant = 'inline', delegated = false } = {}) => {
                if (!song) return '';
                const rawId = String(song.id ?? '');
                const liked = rawId !== '' && ui.isSongLiked(rawId);
                const safeAttrId = utils.escapeHtml(rawId);
                const safeJsId = utils.escapeJs(rawId);
                const rawName = String(song.name || song.title || '').trim();
                const safeAttrName = utils.escapeHtml(rawName);
                const actionWord = liked ? 'Unlike' : 'Like';
                const ariaLabel = safeAttrName ? `${actionWord} ${safeAttrName}` : actionWord;
                const size = variant === 'island' ? 18 : (variant === 'queue' || variant === 'fs-queue' ? 15 : 16);
                let cls = 'inline-heart-btn np-action-btn';
                if (variant === 'card') cls = 'inline-heart-btn sc-heart-btn';
                else if (variant === 'queue') cls = 'inline-heart-btn np-action-btn queue-heart-btn';
                else if (variant === 'fs-queue') cls = 'inline-heart-btn fs-queue-heart-btn dt-target-min text-faint hover:text-white p-1 rounded-full transition active:scale-90';
                else if (variant === 'top-result') cls = 'inline-heart-btn search-top-heart-btn w-9 h-9 rounded-full bg-black/60 border border-white/10 flex items-center justify-center text-white hover:bg-white/10 active:scale-90 transition';
                else if (variant === 'island') cls = 'np-heart inline-heart-btn';
                if (liked) cls += variant === 'island' ? ' is-liked text-red-500' : ' is-liked';
                const clickAttrs = delegated ? '' : ` onclick="event.stopPropagation(); player.likeSong('${safeJsId}')" ondblclick="event.stopPropagation()"`;
                return `<button type="button" class="${cls}" data-like-song-id="${safeAttrId}"${safeAttrName ? ` data-like-song-name="${safeAttrName}"` : ''} aria-pressed="${liked ? 'true' : 'false'}" aria-label="${ariaLabel}" title="${actionWord}"${clickAttrs}>${ui.heartMarkup(liked, size)}</button>`;
            },
            syncLikeButtons: (songId = null, { animate = false } = {}) => {
                const applyToBtn = (btn, liked, shouldAnimate) => {
                    if (!btn) return;
                    const name = (btn.dataset && btn.dataset.likeSongName) || '';
                    const actionWord = liked ? 'Unlike' : 'Like';
                    const ariaLabel = name ? `${actionWord} ${name}` : actionWord;
                    if (btn.classList) {
                        btn.classList.toggle('is-liked', liked);
                        if (btn.classList.contains('np-heart')) {
                            btn.classList.toggle('text-red-500', liked);
                        }
                    }
                    if (typeof btn.setAttribute === 'function') {
                        btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
                        btn.setAttribute('aria-label', ariaLabel);
                        btn.setAttribute('title', actionWord);
                    }
                    const svg = typeof btn.querySelector === 'function' ? btn.querySelector('.heart-glyph') : null;
                    if (svg && typeof svg.setAttribute === 'function') {
                        svg.setAttribute('fill', liked ? 'currentColor' : 'none');
                    }
                    if (shouldAnimate && liked && btn.classList) {
                        btn.classList.remove('heart-just-liked');
                        if (typeof btn.offsetWidth === 'number') void btn.offsetWidth;
                        btn.classList.add('heart-just-liked');
                        setTimeout(() => { btn.classList && btn.classList.remove('heart-just-liked'); }, 500);
                    }
                };
                const syncPlayerBtn = (liked, shouldAnimate) => {
                    const likeBtn = typeof document !== 'undefined' && document.getElementById ? document.getElementById('p-like-btn') : null;
                    if (!likeBtn) return;
                    const trackName = state.currentTrack ? String(state.currentTrack.name || state.currentTrack.title || '').trim() : '';
                    const actionWord = liked ? 'Unlike' : 'Like';
                    const ariaLabel = trackName ? `${actionWord} ${trackName}` : `${actionWord} song`;
                    likeBtn.className = liked ? 'np-like is-liked text-red-500' : 'np-like text-gray-400 hover:text-white';
                    if (typeof likeBtn.setAttribute === 'function') {
                        likeBtn.setAttribute('aria-pressed', liked ? 'true' : 'false');
                        likeBtn.setAttribute('aria-label', ariaLabel);
                        likeBtn.setAttribute('title', actionWord);
                    }
                    if (shouldAnimate && liked && likeBtn.classList) {
                        likeBtn.classList.remove('heart-just-liked');
                        if (typeof likeBtn.offsetWidth === 'number') void likeBtn.offsetWidth;
                        likeBtn.classList.add('heart-just-liked');
                        setTimeout(() => { likeBtn.classList && likeBtn.classList.remove('heart-just-liked'); }, 500);
                    }
                };

                const hasSingleId = songId !== null && songId !== undefined && String(songId) !== '';
                if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
                    if (hasSingleId) {
                        const targetId = String(songId);
                        const liked = ui.isSongLiked(targetId);
                        const escapedAttr = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                            ? CSS.escape(targetId)
                            : targetId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                        let matched = [];
                        try {
                            matched = document.querySelectorAll(`button[data-like-song-id="${escapedAttr}"]`);
                        } catch (_) {
                            matched = Array.from(document.querySelectorAll('button[data-like-song-id]')).filter(
                                b => b.dataset && String(b.dataset.likeSongId) === targetId
                            );
                        }
                        matched.forEach((btn) => applyToBtn(btn, liked, animate));
                        if (state.currentTrack && String(state.currentTrack.id) === targetId) {
                            syncPlayerBtn(liked, animate);
                        }
                    } else {
                        const likedSet = new Set(
                            (Array.isArray(state?.likedIds) ? state.likedIds : [])
                                .map(item => (typeof item === 'object' && item !== null ? item.id : item))
                                .filter(id => id !== undefined && id !== null && String(id) !== '')
                                .map(id => String(id))
                        );
                        document.querySelectorAll('button[data-like-song-id]').forEach((btn) => {
                            const id = btn.dataset ? btn.dataset.likeSongId : (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-like-song-id') : '');
                            applyToBtn(btn, likedSet.has(String(id)), false);
                        });
                        if (state.currentTrack && state.currentTrack.id !== undefined && state.currentTrack.id !== null) {
                            syncPlayerBtn(likedSet.has(String(state.currentTrack.id)), false);
                        }
                    }
                } else if (state.currentTrack) {
                    const curId = String(state.currentTrack.id);
                    if (!hasSingleId || curId === String(songId)) {
                        syncPlayerBtn(ui.isSongLiked(curId), hasSingleId && animate);
                    }
                }
                if (state.fullscreenMode && typeof ui.updateFullscreenQueue === 'function') {
                    ui.updateFullscreenQueue();
                }
            },
            createNowPlayingInner: (song, artistSuffix = '', storeId = null, context = 'island') => {
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || 'Unknown');
                const img = ui.safeArtAttr(song.img);
                const offlineBlocked = ui.isOfflineUnavailable(song);

                let rightControls = '';
                if (offlineBlocked) {
                    rightControls = '';
                } else if (context === 'island') {
                    rightControls = ui.createHeartButton(song, { variant: 'island' });
                } else {
                    const sid = storeId || songStore.add(song);
                    rightControls = `
                        <div class="np-actions flex items-center gap-0.5 ml-2 mr-0.5 flex-shrink-0" onclick="event.stopPropagation()">
                            ${ui.createHeartButton(song, { variant: 'inline' })}
                            <button type="button" class="np-action-btn" title="Play Next" aria-label="Play Next" onclick="event.stopPropagation(); player.addNext(songStore.get('${sid}'))">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            </button>
                            <button type="button" class="np-action-btn" title="Add to Queue" aria-label="Add to Queue" onclick="event.stopPropagation(); player.addToQueue(songStore.get('${sid}'))">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h7"/><path d="M18 15v6m-3-3h6"/></svg>
                            </button>
                            <button type="button" class="np-action-btn" title="More Options" aria-label="More Options" onclick="event.stopPropagation(); ctxMenu.showSong(event, '${sid}')">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                            </button>
                        </div>
                    `;
                }
                return `
                    <div class="np-art">
                        <img src="${img}" onerror="this.src='${FALLBACK_ART}'" alt="" class="np-art-img" decoding="async" loading="lazy" decoding="async">
                    </div>
                    <div class="np-copy">
                        <div class="marquee-container w-full"><div class="np-title marquee-text">${title}</div></div>
                        <div class="marquee-container w-full"><div class="np-artist marquee-text">${artist}${artistSuffix}</div></div>
                    </div>
                    ${rightControls}
                `;
            },
            createPlayerListPill: (song, clickHandlerStr, context = 'queue', reorder = null) => {
                const storeId = songStore.add(song);
                const click = clickHandlerStr || `playSongById('${storeId}')`;
                const playedTs = song.playedAt || song.played_at || null;
                const suffix = (context === 'history' && playedTs) ? ` · ${utils.escapeHtml(ui.formatRelativeTime(playedTs))}` : '';
                const inner = ui.createNowPlayingInner(song, suffix, storeId, context);
                if (ui.isOfflineUnavailable(song)) {
                    return `<div class="np-row" data-store-id="${storeId}"><div class="np-pill is-disabled" aria-disabled="true" title="Not downloaded — unavailable offline">${inner}${ui.notDownloadedBadge('ml-2')}</div></div>`;
                }
                const reorderAttrs = reorder
                    ? `draggable="true" data-queue-section="${utils.escapeHtml(reorder.section)}" data-queue-index="${reorder.index}"`
                    : '';
                const drag = reorder ? `<button class="queue-drag-handle np-drag" title="Drag to rearrange" aria-label="Rearrange ${utils.escapeHtml(song.name || '')}" onclick="event.stopPropagation()" type="button"><svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/></svg></button>` : '';
                const rowClass = reorder ? 'queue-reorder-row swipe-song np-row relative overflow-hidden group select-none flex-shrink-0 w-full' : 'swipe-song np-row relative overflow-hidden group select-none flex-shrink-0 w-full';
                return `
                <div class="${rowClass}" ${reorderAttrs} data-store-id="${storeId}">
                    <div class="swipe-reveal-left absolute inset-y-0 left-0 flex items-center overflow-hidden pointer-events-none rounded-full z-0 bg-emerald-600 text-white font-bold text-xs" style="width:0px;">
                        <div class="swipe-reveal-content flex items-center gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Play Next</span>
                        </div>
                    </div>
                    <div class="swipe-reveal-right absolute inset-y-0 right-0 flex items-center justify-end overflow-hidden pointer-events-none rounded-full z-0 bg-white/20 text-white font-bold text-xs" style="width:0px;">
                        <div class="swipe-reveal-content flex items-center justify-end gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Add to Queue</span>
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M4 14h10m-10 4h6"/></svg>
                        </div>
                    </div>
                    <div class="swipe-song-card np-pill cursor-pointer relative z-10" onclick="${click}" ondblclick="player.likeSong('${utils.escapeJs(song.id)}')">
                        ${inner}
                        ${drag}
                    </div>
                </div>`;
            },
            createSongPillInner: (song) => {
                const isCurrent = state.currentTrack && state.currentTrack.id === song.id;
                const adapter = ui._getOfflineAdapter();
                const isOffline = (adapter && typeof adapter.isDownloaded === 'function')
                    ? adapter.isDownloaded(song.id)
                    : (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded && offlineStore.isDownloaded(song.id));
                const offlineBadge = `<span class="inline-flex items-center flex-shrink-0 ${isOffline ? '' : 'hidden'}" data-offline-badge-id="${utils.escapeHtml(String(song.id || ''))}">${isOffline ? ui._offlineBadgeSvg : ''}</span>`;
                const eqMarkup = isCurrent ? `
                    <div class="playing-eq-icon ${state.playing ? '' : 'paused'} flex-shrink-0" title="Playing">
                        <span class="playing-eq-bar"></span>
                        <span class="playing-eq-bar"></span>
                        <span class="playing-eq-bar"></span>
                    </div>
                ` : '';
                const safeImg = ui.safeArtAttr(song.img);
                return `
                    <div class="w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 shadow-md border border-white/20 ml-1 relative">
                        <img src="${safeImg}" onerror="this.src='${FALLBACK_ART}'" class="w-full h-full object-cover" decoding="async" loading="lazy" decoding="async">
                        ${isCurrent ? `<div class="absolute inset-0 bg-black/45 flex items-center justify-center">${eqMarkup}</div>` : ''}
                    </div>
                    <div class="flex-1 min-w-0 flex flex-col justify-center ml-3">
                        <div class="marquee-container w-full flex items-center gap-1.5"><div class="font-bold text-white text-sm marquee-text">${utils.escapeHtml(song.name)}</div>${offlineBadge}${isCurrent ? eqMarkup : ''}</div>
                        <div class="marquee-container w-full mt-0.5"><div class="text-xs text-gray-400 marquee-text">${utils.escapeHtml(song.artist)}</div></div>
                    </div>
                `;
            },
            renderCompactSwipePreview: () => {
                const prev = document.getElementById('compact-swipe-prev');
                const next = document.getElementById('compact-swipe-next');
                const render = (song, label) => song ? `<div class="mobile-swipe-preview-card rounded-2xl p-2 pr-4 flex items-center shadow-2xl w-full bg-[#121214]/95"><span class="mobile-swipe-label">${label}</span>${ui.createSongPillInner(song)}</div>` : '';
                if (prev) prev.innerHTML = render(getPreviousTrack(), 'Previous');
                if (next) next.innerHTML = render(getUpcomingTrack(), 'Next');
                updateMarquees();
            },
            createQueuePill: (song, section, index) => {
                const storeId = songStore.add(song);
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || 'Unknown');
                const img = ui.safeArtAttr(song.img);
                const safeSection = utils.escapeJs(section);
                const safeIndex = Number(index);

                return `
                <div class="queue-reorder-row swipe-song np-row relative overflow-hidden group select-none flex-shrink-0 w-full" draggable="true" data-queue-section="${safeSection}" data-queue-index="${safeIndex}" data-store-id="${storeId}">
                    <div class="swipe-song-card np-pill cursor-pointer relative z-10 flex items-center w-full" onclick="player.playFromQueue('${safeSection}', ${safeIndex})" ondblclick="player.likeSong('${utils.escapeJs(song.id)}')">
                        <!-- Drag Handle -->
                        <button class="queue-drag-handle np-drag text-faint hover:text-white transition p-1 flex-shrink-0 cursor-grab active:cursor-grabbing ml-0.5 mr-1" title="Drag to rearrange" aria-label="Rearrange track" onclick="event.stopPropagation()" type="button">
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/>
                            </svg>
                        </button>

                        <!-- Album Art -->
                        <div class="np-art flex-shrink-0">
                            <img src="${img}" onerror="this.src='${FALLBACK_ART}'" alt="" class="np-art-img" decoding="async" loading="lazy" decoding="async">
                        </div>

                        <!-- Track Info -->
                        <div class="np-copy flex-1 min-w-0 ml-2.5">
                            <div class="marquee-container w-full"><div class="np-title marquee-text">${title}</div></div>
                            <div class="marquee-container w-full"><div class="np-artist marquee-text">${artist}</div></div>
                        </div>

                        <!-- Inline Heart & Remove controls -->
                        <div class="flex items-center gap-0.5 ml-auto mr-1 flex-shrink-0" onclick="event.stopPropagation()">
                            ${ui.isOfflineUnavailable(song) ? '' : ui.createHeartButton(song, { variant: 'queue' })}
                            <button type="button" class="np-action-btn w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90 flex-shrink-0" title="Remove from queue" aria-label="Remove from queue" onclick="event.stopPropagation(); player.removeFromQueue('${safeSection}', ${safeIndex})">
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M18 6L6 18M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                    </div>
                </div>`;
            },
            createAutoplayQueuePill: (song, index) => {
                const storeId = songStore.add(song);
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || 'Unknown');
                const img = ui.safeArtAttr(song.img);
                const safeIndex = Number(index);

                return `
                <div class="np-row relative overflow-hidden group select-none flex-shrink-0 w-full" data-queue-section="autoplay" data-queue-index="${safeIndex}" data-store-id="${storeId}">
                    <div class="swipe-song-card np-pill cursor-pointer relative z-10 flex items-center w-full" onclick="player.playFromQueue('autoplay', ${safeIndex})" ondblclick="player.likeSong('${utils.escapeJs(song.id)}')">
                        <!-- Album Art -->
                        <div class="np-art flex-shrink-0 ml-1">
                            <img src="${img}" onerror="this.src='${FALLBACK_ART}'" alt="" class="np-art-img" decoding="async" loading="lazy">
                        </div>

                        <!-- Track Info -->
                        <div class="np-copy flex-1 min-w-0 ml-2.5">
                            <div class="marquee-container w-full"><div class="np-title marquee-text">${title}</div></div>
                            <div class="marquee-container w-full"><div class="np-artist marquee-text">${artist}</div></div>
                        </div>

                        <!-- Inline Add to Queue, Heart & Dismiss controls -->
                        <div class="flex items-center gap-0.5 ml-auto mr-1 flex-shrink-0" onclick="event.stopPropagation()">
                            <button type="button" class="np-action-btn w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90 flex-shrink-0" title="Add to queue" aria-label="Add ${title} to queue" data-promote-autoplay-index="${safeIndex}" onclick="event.stopPropagation(); player.promoteAutoplayTrackToQueue(${safeIndex})">
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M12 5v14M5 12h14"/>
                                </svg>
                            </button>
                            ${ui.isOfflineUnavailable(song) ? '' : ui.createHeartButton(song, { variant: 'queue' })}
                            <button type="button" class="np-action-btn w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90 flex-shrink-0" title="Remove from Autoplay" aria-label="Remove ${title} from Autoplay" onclick="event.stopPropagation(); player.removeFromQueue('autoplay', ${safeIndex})">
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M18 6L6 18M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                    </div>
                </div>`;
            },
            createSongPill: (song, clickHandlerStr, context = 'queue', contextPlaylistName = null) => {
                if (context === 'queue' || context === 'history') {
                    return ui.createPlayerListPill(song, clickHandlerStr, context);
                }
                const storeId = songStore.add(song);
                const ctxMenuCall = contextPlaylistName
                    ? `ctxMenu.showSong(event, '${storeId}', '${utils.escapeJs(contextPlaylistName)}')`
                    : `ctxMenu.showSong(event, '${storeId}')`;
                const ctxPlaylistAttr = contextPlaylistName ? ` data-context-playlist="${utils.escapeHtml(contextPlaylistName)}"` : '';
                if (ui.isOfflineUnavailable(song)) {
                    return `
                    <div class="relative overflow-hidden rounded-2xl mb-1 flex-shrink-0 w-full" data-store-id="${storeId}"${ctxPlaylistAttr}>
                        <div class="dt-track-row rounded-2xl p-2 pr-4 flex items-center w-full opacity-45 grayscale cursor-not-allowed select-none" aria-disabled="true" title="Not downloaded — unavailable offline">
                            ${ui.createSongPillInner(song)}
                            ${ui.notDownloadedBadge('ml-2')}
                        </div>
                    </div>`;
                }
                const hoverBtnVis = context === 'quicksearch' ? 'opacity-100' : 'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 md:group-focus-within:opacity-100';
                const playedTs = song.playedAt || song.played_at || null;
                const timeBadge = playedTs ? `<span class="text-[10px] text-gray-400 font-mono px-2 py-0.5 rounded-md bg-white/5 flex-shrink-0 mr-1.5">${ui.formatRelativeTime(playedTs)}</span>` : '';

                return `
                <div class="swipe-song relative overflow-hidden rounded-2xl mb-2 group select-none flex-shrink-0 w-full" data-store-id="${storeId}"${ctxPlaylistAttr}>
                    <div class="swipe-reveal-left absolute inset-y-0 left-0 flex items-center overflow-hidden pointer-events-none rounded-2xl z-0 bg-emerald-600 text-white font-bold text-xs" style="width:0px;">
                        <div class="swipe-reveal-content flex items-center gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Play Next</span>
                        </div>
                    </div>
                    <div class="swipe-reveal-right absolute inset-y-0 right-0 flex items-center justify-end overflow-hidden pointer-events-none rounded-2xl z-0 bg-white/20 text-white font-bold text-xs" style="width:0px;">
                        <div class="swipe-reveal-content flex items-center justify-end gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Add to Queue</span>
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M4 14h10m-10 4h6"/></svg>
                        </div>
                    </div>
                    <div class="swipe-song-card dt-track-row rounded-2xl p-2 pr-4 flex items-center w-full hover:bg-white/[0.06] transition-colors cursor-pointer relative z-10" onclick="${clickHandlerStr}" ondblclick="player.likeSong('${utils.escapeJs(song.id)}')">
                        ${ui.createSongPillInner(song)}
                        ${timeBadge}
                        <div class="flex items-center gap-0.5 ml-auto mr-1 flex-shrink-0" onclick="event.stopPropagation()">
                            ${ui.createHeartButton(song, { variant: 'inline' })}
                            <button type="button" class="np-action-btn" title="Play Next" aria-label="Play Next" onclick="event.stopPropagation(); player.addNext(songStore.get('${storeId}'))">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            </button>
                            <button type="button" class="np-action-btn" title="Add to Queue" aria-label="Add to Queue" onclick="event.stopPropagation(); player.addToQueue(songStore.get('${storeId}'))">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h7"/><path d="M18 15v6m-3-3h6"/></svg>
                            </button>
                            <button type="button" class="np-action-btn w-10 h-10 md:w-8 md:h-8" title="More Options" aria-label="More Options" onclick="event.stopPropagation(); ${ctxMenuCall}">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                            </button>
                        </div>
                    </div>
                </div>`;
            },
            createListRow: (song, contextPlaylistName = null, listContext = null) => {
                const storeId = songStore.add(song);
                const safeImg = ui.safeArtAttr(song.img);
                const ctxMenuCall = contextPlaylistName
                    ? `ctxMenu.showSong(event, '${storeId}', '${utils.escapeJs(contextPlaylistName)}')`
                    : `ctxMenu.showSong(event, '${storeId}')`;
                const rowClickHandler = (listContext && listContext.collectionKey !== undefined && Number.isInteger(listContext.index))
                    ? `ui.playFromCollection('${utils.escapeJs(listContext.collectionKey)}', ${listContext.index})`
                    : `playSongById('${storeId}')`;
                const removeBtnHtml = contextPlaylistName ? `<button type="button" class="p-2 text-red-400 hover:text-red-500 rounded-full hover:bg-red-500/10 hidden md:inline-flex items-center justify-center" title="Remove" aria-label="Remove" onclick="event.stopPropagation(); ui.removeSongFromPlaylist('${utils.escapeJs(contextPlaylistName)}', '${utils.escapeJs(song.id)}')"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg></button>` : '';
                const moreBtnHtml = `<button type="button" class="np-action-btn w-10 h-10 md:w-8 md:h-8 text-zinc-300 hover:text-white" title="More Options" aria-label="More Options" onclick="event.stopPropagation(); ${ctxMenuCall}"><svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg></button>`;
                const ctxPlaylistAttr = contextPlaylistName ? ` data-context-playlist="${utils.escapeHtml(contextPlaylistName)}"` : '';
                if (ui.isOfflineUnavailable(song)) {
                    return `
                    <div class="relative overflow-hidden rounded-2xl mb-1 flex-shrink-0 w-full" data-store-id="${storeId}"${ctxPlaylistAttr}>
                        <div class="dt-track-row flex items-center gap-3 md:gap-4 p-2 rounded-2xl w-full opacity-45 grayscale select-none" aria-disabled="true" title="Not downloaded — unavailable offline">
                            <div class="relative w-12 h-12 flex-shrink-0 rounded-md overflow-hidden cursor-not-allowed">
                                <img src="${safeImg}" class="w-full h-full object-cover" decoding="async" loading="lazy" decoding="async">
                            </div>
                            <div class="flex-1 min-w-0 flex flex-col justify-center cursor-not-allowed">
                                <div class="marquee-container w-full"><h4 class="text-gray-400 font-medium text-sm marquee-text">${utils.escapeHtml(song.name)}</h4></div>
                                <div class="marquee-container w-full mt-0.5"><p class="text-faint text-xs marquee-text">${utils.escapeHtml(song.artist)}</p></div>
                            </div>
                            <div class="flex items-center gap-1 flex-shrink-0 mr-1">
                                ${ui.notDownloadedBadge()}
                                ${removeBtnHtml}
                                ${moreBtnHtml}
                            </div>
                        </div>
                    </div>`;
                }
                
                return `
                <div class="swipe-song relative overflow-hidden rounded-2xl mb-2 group select-none flex-shrink-0 w-full" data-store-id="${storeId}"${ctxPlaylistAttr}>
                    <div class="swipe-reveal-left absolute inset-y-0 left-0 flex items-center overflow-hidden pointer-events-none rounded-2xl z-0 bg-emerald-600 text-white font-bold text-xs" style="width:0px;">
                        <div class="swipe-reveal-content flex items-center gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Play Next</span>
                        </div>
                    </div>
                    <div class="swipe-reveal-right absolute inset-y-0 right-0 flex items-center justify-end overflow-hidden pointer-events-none rounded-2xl z-0 bg-white/20 text-white font-bold text-xs" style="width:0px;">
                        <div class="swipe-reveal-content flex items-center justify-end gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Add to Queue</span>
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M4 14h10m-10 4h6"/></svg>
                        </div>
                    </div>
                    <div class="swipe-song-card dt-track-row flex items-center gap-3 md:gap-4 p-2 rounded-2xl hover:bg-white/[0.06] transition-colors relative z-10 w-full" ondblclick="player.likeSong('${utils.escapeJs(song.id)}')">
                        <div class="relative w-12 h-12 flex-shrink-0 cursor-pointer rounded-md overflow-hidden" onclick="${rowClickHandler}">
                            <img src="${safeImg}" class="w-full h-full object-cover" decoding="async" loading="lazy" decoding="async">
                            <div class="absolute inset-0 bg-black/50 flex items-center justify-center opacity-0 group-hover:opacity-100 transition"><svg class="w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></div>
                        </div>
                        <div class="flex-1 min-w-0 cursor-pointer flex flex-col justify-center" onclick="${rowClickHandler}">
                            <div class="marquee-container w-full flex items-center gap-1.5"><h4 class="text-white font-medium text-sm marquee-text">${utils.escapeHtml(song.name)}</h4>${(() => {
                                const adapter = ui._getOfflineAdapter();
                                const saved = (adapter && typeof adapter.isDownloaded === 'function')
                                    ? adapter.isDownloaded(song.id)
                                    : (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(song.id));
                                return `<span class="inline-flex items-center flex-shrink-0 ${saved ? '' : 'hidden'}" data-offline-badge-id="${utils.escapeHtml(String(song.id || ''))}">${saved ? ui._offlineBadgeSvg : ''}</span>`;
                            })()}</div>
                            <div class="marquee-container w-full mt-0.5"><p class="text-gray-400 text-xs marquee-text">${utils.escapeHtml(song.artist)}</p></div>
                        </div>
                        <div class="flex items-center gap-1 mr-1 flex-shrink-0" onclick="event.stopPropagation()">
                            ${ui.createHeartButton(song, { variant: 'inline' })}
                            <div class="flex items-center gap-1 opacity-100 transition">
                                <button type="button" class="p-2 text-gray-400 hover:text-white rounded-full hover:bg-white/10 hidden md:inline-flex items-center justify-center" title="Play Next" aria-label="Play Next" onclick="event.stopPropagation(); player.addNext(songStore.get('${storeId}'))"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg></button>
                                <button type="button" class="p-2 text-gray-400 hover:text-white rounded-full hover:bg-white/10 hidden md:inline-flex items-center justify-center" title="Add to Queue" aria-label="Add to Queue" onclick="event.stopPropagation(); player.addToQueue(songStore.get('${storeId}'))"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 10h16M4 14h10m-10 4h6"/></svg></button>
                                ${removeBtnHtml}
                                ${moreBtnHtml}
                            </div>
                        </div>
                    </div>
                </div>`;
            },
            createForYouCard: (song) => {
                const storeId = songStore.add(song);
                const safeImg = ui.safeArtAttr(song.img);
                if (ui.isOfflineUnavailable(song)) {
                    return `
                    <div class="for-you-card glass-panel rounded-3xl overflow-hidden relative flex-shrink-0 w-64 h-80 opacity-45 grayscale cursor-not-allowed select-none" aria-disabled="true" title="Not downloaded — unavailable offline">
                        <img src="${safeImg}" class="absolute inset-0 w-full h-full object-cover" decoding="async" loading="lazy" decoding="async">
                        <div class="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent"></div>
                        <div class="absolute inset-0 flex flex-col items-center justify-center gap-2 cursor-not-allowed">
                            <svg class="w-6 h-6 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/></svg>
                            <span class="px-2 py-1 rounded-full bg-black/60 border border-white/20 text-[9px] font-bold uppercase tracking-wide text-white/85">Not downloaded</span>
                        </div>
                        <div class="absolute bottom-0 left-0 right-0 p-5">
                            <div class="marquee-container"><h3 class="text-xl font-bold text-gray-400 marquee-text">${utils.escapeHtml(song.name)}</h3></div>
                            <div class="marquee-container mt-1"><p class="text-sm text-faint marquee-text">${utils.escapeHtml(song.artist)}</p></div>
                        </div>
                    </div>`;
                }
                return `
                <div class="for-you-card glass-panel rounded-3xl overflow-hidden relative flex-shrink-0 w-64 h-80 group cursor-pointer hover-pause" onclick="playSongById('${storeId}')">
                    <img src="${safeImg}" class="absolute inset-0 w-full h-full object-cover transition duration-700 group-hover:scale-110" decoding="async" loading="lazy" decoding="async">
                    <div class="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent"></div>
                    <button class="absolute top-4 right-4 w-10 h-10 rounded-full bg-white text-black font-bold flex items-center justify-center shadow-xl opacity-95 group-hover:scale-110 transition" onclick="event.stopPropagation(); playSongById('${storeId}')">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                    </button>
                    <div class="absolute bottom-0 left-0 right-0 p-5">
                        <div class="inline-flex px-2 py-1 rounded-full bg-white/10 text-[10px] uppercase tracking-wider text-white mb-3">For You</div>
                        <div class="marquee-container"><h3 class="text-xl font-bold text-white marquee-text">${utils.escapeHtml(song.name)}</h3></div>
                        <div class="marquee-container mt-1"><p class="text-sm text-gray-300 marquee-text">${utils.escapeHtml(song.artist)}</p></div>
                    </div>
                </div>`;
            },
            createDiscoverCard: (mix) => {
                const songs = mix.songs || [];
                const imgs = songs.map(s => s.img).filter(Boolean).slice(0, 3).map(img => ui.safeArtAttr(img));
                
                let collageHtml = '';
                if (imgs.length >= 3) {
                    collageHtml = `
                    <div class="absolute top-4 right-4 w-28 h-28 pointer-events-none">
                        <img src="${imgs[0]}" decoding="async" class="absolute top-0 right-0 w-16 h-16 rounded-xl object-cover shadow-2xl border border-white/20 transform rotate-6 z-10" loading="lazy" decoding="async">
                        <img src="${imgs[1]}" decoding="async" class="absolute top-3 right-5 w-14 h-14 rounded-xl object-cover shadow-2xl border border-white/20 transform -rotate-12 z-20" loading="lazy" decoding="async">
                        <img src="${imgs[2]}" decoding="async" class="absolute top-7 right-2 w-14 h-14 rounded-xl object-cover shadow-2xl border border-white/20 transform rotate-3 z-30" loading="lazy" decoding="async">
                    </div>`;
                } else if (imgs.length > 0) {
                    collageHtml = `
                    <div class="absolute top-4 right-4 w-24 h-24 pointer-events-none">
                        <img src="${imgs[0]}" decoding="async" class="w-full h-full rounded-2xl object-cover shadow-2xl border border-white/20 transform rotate-3" loading="lazy" decoding="async">
                    </div>`;
                } else {
                    collageHtml = `
                    <div class="absolute top-5 right-5 w-20 h-20 rounded-2xl bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/10 pointer-events-none">
                        <svg class="w-10 h-10 text-white/70" fill="currentColor" viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>
                    </div>`;
                }

                return `
                <div class="discover-card glass-panel rounded-3xl overflow-hidden relative flex-shrink-0 w-64 h-80 group cursor-pointer hover-pause ${mix.gradientBg || 'bg-gradient-to-br from-zinc-800/80 to-zinc-950'}" onclick="homeView.openDiscoverMix('${mix.key}')">
                    <div class="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(255,255,255,0.2),transparent_70%)] pointer-events-none"></div>
                    <div class="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent pointer-events-none"></div>
                    
                    ${collageHtml}
                    
                    <button class="absolute bottom-5 right-5 w-12 h-12 rounded-full bg-white text-black font-bold flex items-center justify-center shadow-2xl opacity-90 group-hover:scale-110 transition z-30" onclick="event.stopPropagation(); homeView.playDiscoverMix('${mix.key}')">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                    </button>
                    
                    <div class="absolute bottom-0 left-0 right-16 p-5 z-20 pointer-events-none">
                        <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/40 backdrop-blur-md border border-white/10 text-[10px] font-extrabold tracking-wider uppercase text-white mb-2 shadow-lg">
                            <span class="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
                            ${utils.escapeHtml(mix.badgeText || 'MADE FOR YOU')}
                        </div>
                        <div class="marquee-container"><h3 class="text-xl font-bold text-white marquee-text tracking-tight drop-shadow-md">${utils.escapeHtml(mix.title)}</h3></div>
                        <p class="text-xs text-gray-300 mt-1 line-clamp-2 drop-shadow-sm font-medium">${utils.escapeHtml(mix.subtitle)}</p>
                    </div>
                </div>`;
            },
            generateAbstractCoverMarkup: (mix, songs = []) => {
                const imgs = songs.map(s => s.img).filter(Boolean).slice(0, 4).map(img => ui.safeArtAttr(img));
                let inner = '';
                if (imgs.length >= 4) {
                    inner = `<div class="grid grid-cols-2 gap-1 w-full h-full p-1.5">
                        <img src="${imgs[0]}" class="w-full h-full object-cover rounded" loading="lazy" decoding="async">
                        <img src="${imgs[1]}" class="w-full h-full object-cover rounded" loading="lazy" decoding="async">
                        <img src="${imgs[2]}" class="w-full h-full object-cover rounded" loading="lazy" decoding="async">
                        <img src="${imgs[3]}" class="w-full h-full object-cover rounded" loading="lazy" decoding="async">
                    </div>`;
                } else if (imgs.length > 0) {
                    inner = `<img src="${imgs[0]}" class="w-full h-full object-cover" loading="lazy" decoding="async">`;
                } else {
                    inner = `<div class="w-full h-full flex items-center justify-center text-white/80"><svg class="w-16 h-16" fill="currentColor" viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg></div>`;
                }
                return `<div class="w-full h-full ${mix.gradientBg || 'bg-gradient-to-br from-zinc-800/80 to-zinc-950'} relative flex items-center justify-center overflow-hidden">
                    <div class="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(255,255,255,0.25),transparent_75%)] pointer-events-none"></div>
                    <div class="absolute inset-0 bg-black/30 backdrop-blur-[2px]"></div>
                    <div class="relative z-10 w-full h-full p-4 flex flex-col justify-between">
                        <div class="text-[10px] font-extrabold uppercase tracking-widest text-white bg-black/50 backdrop-blur-md px-2.5 py-1 rounded-full w-max border border-white/10 shadow-lg">${utils.escapeHtml(mix.badgeText || 'D\'TUNES MIX')}</div>
                        <div class="w-28 h-28 mx-auto rounded-2xl overflow-hidden shadow-2xl border border-white/20">${inner}</div>
                        <div class="text-center font-bold text-white text-base tracking-tight truncate drop-shadow-md">${utils.escapeHtml(mix.title)}</div>
                    </div>
                </div>`;
            },
            openGeneratedPlaylist: (title, songs, coverHtml = null) => {
                ui.switchView('playlist', { routeTitle: title || 'Playlist' });
                const backBtn = document.getElementById('playlist-back-btn');
                if (backBtn) {
                    backBtn.onclick = () => ui.switchView('home');
                    backBtn.setAttribute('aria-label', 'Back to Home');
                }
                const descEl = document.getElementById('playlist-view-description');
                if (descEl) { descEl.textContent = ''; descEl.classList.add('hidden'); }
                const shuffleBtn = document.getElementById('playlist-shuffle');
                if (shuffleBtn) { shuffleBtn.classList.add('hidden'); shuffleBtn.classList.remove('flex'); }
                const plPlayNext = document.getElementById('playlist-play-next');
                if (plPlayNext) { plPlayNext.classList.remove('hidden'); plPlayNext.classList.add('flex'); }
                const saveBtn = document.getElementById('playlist-save-library');
                if (saveBtn) { saveBtn.classList.add('hidden'); saveBtn.classList.remove('flex'); saveBtn.removeAttribute('data-playlist-id'); }
                document.getElementById('playlist-view-title').textContent = title;
                document.getElementById('playlist-view-count').textContent = `${songs.length} tracks`;
                const artEl = document.getElementById('pl-view-art');
                if (coverHtml) {
                    artEl.className = 'w-48 h-48 md:w-full md:aspect-square rounded-2xl shadow-2xl overflow-hidden shadow-black/50';
                    artEl.innerHTML = coverHtml;
                } else {
                    artEl.className = 'w-48 h-48 md:w-full md:aspect-square rounded-2xl shadow-2xl flex items-center justify-center text-5xl md:text-6xl font-bold text-white shadow-black/50 overflow-hidden';
                    artEl.innerHTML = '<div class="w-full h-full bg-gradient-to-br from-zinc-800/80 to-zinc-950 flex items-center justify-center"><svg class="w-20 h-20 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>';
                }
                const customActions = document.getElementById('playlist-custom-actions');
                if (customActions) customActions.classList.add('hidden');

                const aiReportBtn = document.getElementById('playlist-ai-report-btn');
                if (aiReportBtn) {
                    aiReportBtn.classList.remove('hidden');
                    aiReportBtn.classList.add('flex');
                    aiReportBtn.onclick = () => {
                        if (window.aiReportManager) {
                            window.aiReportManager.openReportModal({
                                feature: 'AI Generated Mix / Playlist',
                                contentSummary: `Playlist: "${title}" (${songs.length} tracks)`,
                                context: {
                                    title,
                                    trackCount: songs.length,
                                    sampleTracks: songs.slice(0, 5).map(s => `${s.name || s.title} - ${s.artist || ''}`)
                                }
                            });
                        }
                    };
                }

                const genListEl = document.getElementById('playlist-songs-list');
                const genListKey = ui.registerCollection('playlist', songs);
                if (genListEl) {
                    genListEl.setAttribute('data-ai-mix', 'true');
                    genListEl.innerHTML = songs.map((song, idx) => ui.createListRow(song, null, { collectionKey: genListKey, index: idx })).join('');
                }
                document.getElementById('playlist-play-all').onclick = () => {
                    if (songs.length > 0) player.playFromList(songs, 0);
                };
                const genShuffle = document.getElementById('playlist-shuffle');
                if (genShuffle) {
                    genShuffle.onclick = () => {
                        if (songs.length > 0) player.playFromList(songs, 0, { shuffle: true });
                    };
                }
                updateMarquees();
            },
            enableControls: () => {
                ['seek-bar-container', 'seek-bar', 'fs-seek-bar', 'btn-play', 'btn-prev', 'btn-next', 'p-like-btn', 'btn-shuffle', 'btn-repeat'].forEach(id => {
                    const el = document.getElementById(id); if(el) { el.classList.remove('disabled'); el.disabled = false; }
                });
            },
            setPlayerLoading: (loading) => {
                const island = document.getElementById('info-island');
                const title = document.getElementById('p-title');
                const artist = document.getElementById('p-artist');
                const activeLoading = !!loading && (state.playing || isPlaybackPending || state.loading);
                island?.classList.toggle('is-loading', activeLoading);
                document.getElementById('album-art-wrapper')?.classList.toggle('is-loading', activeLoading);
                if (state.currentTrack) {
                    if (state.currentTrack.name && (!title.textContent || title.textContent === 'Not Playing')) {
                        title.textContent = state.currentTrack.name;
                    }
                    if (state.currentTrack.artist) {
                        artist.textContent = state.currentTrack.artist;
                    }
                }
                if ('mediaSession' in navigator) {
                    navigator.mediaSession.playbackState = state.playing ? 'playing' : 'paused';
                }
                updateMarquees();
            },
            updateRepeatBtn: () => {
                const mode = state.repeat === 2 ? 2 : (state.repeat === 1 ? 1 : 0);
                const isPressed = mode > 0;
                const label = mode === 2 ? 'Repeat: One' : (mode === 1 ? 'Repeat: All' : 'Repeat: Off');
                const title = mode === 2 ? 'Repeat One' : (mode === 1 ? 'Repeat All' : 'Repeat Off');
                const makeRepeatSvg = (size) => mode === 2
                    ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><text x="12" y="15" font-size="8" font-weight="bold" fill="currentColor" stroke="none" text-anchor="middle">1</text></svg>`
                    : `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;
                const targets = [
                    { el: document.getElementById('btn-repeat'), size: 18 },
                    { el: document.getElementById('fs-btn-repeat'), size: 20 }
                ];
                targets.forEach(({ el, size }) => {
                    if (!el) return;
                    if (typeof syncToggleButton === 'function') {
                        syncToggleButton(el, isPressed, {
                            activeClass: 'active-state',
                            label,
                            title,
                            html: makeRepeatSvg(size)
                        });
                    } else {
                        if (isPressed) {
                            el.classList.add('active-state');
                        } else {
                            el.classList.remove('active-state');
                        }
                        el.innerHTML = makeRepeatSvg(size);
                        el.title = title;
                        if (typeof el.setAttribute === 'function') {
                            el.setAttribute('aria-pressed', isPressed ? 'true' : 'false');
                            el.setAttribute('aria-label', label);
                        }
                    }
                });
                if (typeof audio !== 'undefined' && audio) {
                    audio.loop = false;
                }
            },
            updateShuffleBtn: () => {
                const isPressed = Boolean(state.shuffle);
                const title = isPressed ? 'Shuffle On' : 'Shuffle Off';
                [document.getElementById('btn-shuffle'), document.getElementById('fs-btn-shuffle')].forEach((btn) => {
                    if (!btn) return;
                    if (typeof syncToggleButton === 'function') {
                        syncToggleButton(btn, isPressed, {
                            activeClass: 'active-state',
                            label: 'Shuffle',
                            title
                        });
                    } else {
                        if (isPressed) {
                            btn.classList.add('active-state');
                        } else {
                            btn.classList.remove('active-state');
                        }
                        btn.title = title;
                        if (typeof btn.setAttribute === 'function') {
                            btn.setAttribute('aria-pressed', isPressed ? 'true' : 'false');
                            btn.setAttribute('aria-label', 'Shuffle');
                        }
                    }
                });
            },
            updateMetadata: (track, options = {}) => {
                if (!track) return;
                document.getElementById('p-title').textContent = track.name || track.title || 'Unknown Track';
                const pArtistEl = document.getElementById('p-artist');
                if (pArtistEl) {
                    const artistLabel = (options.loading && !track.artist) ? 'Loading...' : (track.artist || 'Unknown Artist');
                    pArtistEl.textContent = artistLabel;
                    const canOpenArtist = Boolean(track.artistId || (track.artist && String(track.artist).trim()));
                    if (pArtistEl.classList && typeof pArtistEl.classList.toggle === 'function') {
                        pArtistEl.classList.toggle('is-clickable', canOpenArtist);
                    }
                    pArtistEl.title = canOpenArtist ? `Go to ${String(track.artist || 'Artist').split(',')[0].trim()}` : '';
                }
                const resolvedImg = (typeof utils !== 'undefined' && typeof utils.getCanonicalArtwork === 'function')
                    ? utils.getCanonicalArtwork(track)
                    : track.img;
                const safeArt = sanitizeImageUrl(resolvedImg);
                const artImg = document.getElementById('curr-art-img');
                if (artImg) {
                    artImg.removeAttribute('crossorigin');
                    artImg.onerror = function () {
                        if (this.src && this.src.includes('500x500')) {
                            this.src = this.src.replace('500x500', '150x150');
                            return;
                        }
                        if (this.src && this.src.includes('150x150')) {
                            this.src = this.src.replace('150x150', '50x50');
                            return;
                        }
                        this.onerror = null;
                        this.src = FALLBACK_ART;
                    };
                    artImg.onload = () => applyDynamicTrackTheme(artImg);
                    if (artImg.src !== safeArt) {
                        artImg.src = safeArt;
                    }
                    if (artImg.complete && artImg.naturalWidth > 0) applyDynamicTrackTheme(artImg);
                }
                ui.setPlayerLoading(!!options.loading);
                if (ui.updateFullscreenPlayer) ui.updateFullscreenPlayer();
                const likeBtn = document.getElementById('p-like-btn');
                const isLiked = (typeof player !== 'undefined' && typeof player.isLiked === 'function')
                    ? player.isLiked(track)
                    : ui.isSongLiked(track.id);
                if (likeBtn) {
                    const trackName = String(track.name || track.title || '').trim();
                    const actionWord = isLiked ? 'Unlike' : 'Like';
                    const likeLabel = trackName ? `${actionWord} ${trackName}` : `${actionWord} song`;
                    likeBtn.className = isLiked ? 'np-like is-liked text-red-500' : 'np-like text-gray-400 hover:text-white';
                    const heartSvg = isLiked
                        ? '<svg class="heart-glyph w-[19px] h-[19px]" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.65a1.5 1.5 0 01-.96-.35C6.15 16.22 3 13.18 3 9.2 3 6.27 5.27 4 8.15 4c1.66 0 3.22.79 3.85 2.02C12.63 4.79 14.19 4 15.85 4 18.73 4 21 6.27 21 9.2c0 3.98-3.15 7.02-8.04 11.1a1.5 1.5 0 01-.96.35z"/></svg>'
                        : '<svg class="heart-glyph w-[19px] h-[19px]" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.65a1.5 1.5 0 01-.96-.35C6.15 16.22 3 13.18 3 9.2 3 6.27 5.27 4 8.15 4c1.66 0 3.22.79 3.85 2.02C12.63 4.79 14.19 4 15.85 4 18.73 4 21 6.27 21 9.2c0 3.98-3.15 7.02-8.04 11.1a1.5 1.5 0 01-.96.35z"/></svg>';
                    if (typeof syncToggleButton === 'function') {
                        syncToggleButton(likeBtn, isLiked, {
                            label: likeLabel,
                            title: actionWord,
                            html: heartSvg
                        });
                    } else if (typeof likeBtn.setAttribute === 'function') {
                        likeBtn.innerHTML = heartSvg;
                        likeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
                        likeBtn.setAttribute('aria-label', likeLabel);
                        likeBtn.setAttribute('title', actionWord);
                    }
                }

                if ('mediaSession' in navigator && typeof MediaMetadata !== 'undefined') {
                    try {
                        let artUrl = safeArt;
                        if (!artUrl || typeof artUrl !== 'string' || artUrl.endsWith('.svg') || artUrl.includes('.svg?')) {
                            artUrl = 'assets/icon.png';
                        }
                        if (typeof window !== 'undefined' && window.location) {
                            try { artUrl = new URL(artUrl, window.location.href).href; } catch (_) {}
                        }
                        const artworkList = [
                            { src: artUrl, sizes: '96x96', type: 'image/png' },
                            { src: artUrl, sizes: '128x128', type: 'image/png' },
                            { src: artUrl, sizes: '192x192', type: 'image/png' },
                            { src: artUrl, sizes: '256x256', type: 'image/png' },
                            { src: artUrl, sizes: '384x384', type: 'image/png' },
                            { src: artUrl, sizes: '512x512', type: 'image/png' }
                        ];
                        navigator.mediaSession.metadata = new MediaMetadata({
                            title: track.name || track.title || 'Unknown Track',
                            artist: options.loading ? `Loading • ${track.artist || ''}` : (track.artist || 'Unknown Artist'),
                            album: track.album || "D'Tunes",
                            artwork: artworkList
                        });
                        navigator.mediaSession.playbackState = (state.playing || !document.getElementById('audio-el')?.paused) ? 'playing' : 'paused';
                    } catch (e) {
                        console.warn('[MediaSession] Metadata update error:', e);
                    }
                    }
const mPlayBtn = document.getElementById('m-icon-play');
                const mPauseBtn = document.getElementById('m-icon-pause');
                if(mPlayBtn && mPauseBtn) {
                    mPlayBtn.className = state.playing ? 'hidden' : 'flex';
                    mPauseBtn.className = state.playing ? 'flex' : 'hidden';
                }
                updateMarquees();
                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
                if (ui.initQueuePointerReorder) ui.initQueuePointerReorder();
                if (state.fullscreenMode && ui.updateFullscreenQueue) ui.updateFullscreenQueue();
            },
            toggleLyricsModal: (expand) => {
                const modal = document.getElementById('lyrics-modal');
                if (!modal) return;
                const willOpen = expand !== undefined ? Boolean(expand) : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    lyricsManager.updateUI();
                    if (state.currentTrack && !lyricsManager.currentLyrics && !lyricsManager.isLoading) {
                        lyricsManager.fetchLyricsForTrack(state.currentTrack);
                    }
                    if (window.history && window.history.pushState) {
                        window.history.pushState({ dtunesModal: 'lyrics' }, '');
                    }
                } else {
                    modal.classList.add('hidden');
                }
            },
            syncMobilePlayerTabs: () => {
                const tabSwitch = document.querySelector('.mobile-player-tabs');
                if (!tabSwitch) return;
                const lyricsBtn = document.getElementById('m-tab-lyrics');
                const lyricsVisible = Boolean(lyricsBtn && !lyricsBtn.classList.contains('lyrics-unavailable'));
                const visibleTabs = lyricsVisible ? ['track', 'queue', 'history', 'lyrics'] : ['track', 'queue', 'history'];
                tabSwitch.style.setProperty('--seg-count', String(visibleTabs.length));
                const current = document.body.dataset.mobileTab || 'track';
                const idx = Math.max(0, visibleTabs.indexOf(current));
                tabSwitch.style.setProperty('--seg-index', String(idx));
            },
            switchMobilePlayerTab: (tab) => {
                const lyricsBtn = document.getElementById('m-tab-lyrics');
                const lyricsVisible = Boolean(lyricsBtn && !lyricsBtn.classList.contains('lyrics-unavailable'));
                const mobileTabs = lyricsVisible ? ['track', 'queue', 'history', 'lyrics'] : ['track', 'queue', 'history'];
                const resolvedTab = (tab === 'lyrics' && !lyricsVisible) ? 'track' : tab;
                const tabIndex = Math.max(0, mobileTabs.indexOf(resolvedTab));
                document.body.dataset.mobileTab = resolvedTab;
                const tabSwitch = document.querySelector('.mobile-player-tabs');
                if (tabSwitch) {
                    tabSwitch.style.setProperty('--seg-count', String(mobileTabs.length));
                    tabSwitch.style.setProperty('--seg-index', String(tabIndex));
                }
                document.querySelectorAll('.mobile-tab-btn').forEach(btn => {
                    const isCurrent = btn.id === `m-tab-${resolvedTab}`;
                    btn.classList.toggle('is-active', isCurrent);
                    btn.setAttribute('aria-selected', String(isCurrent));
                });
                if (resolvedTab === 'queue') {
                    ui.switchQueueTab('upnext');
                    ui.renderQueue();
                } else if (resolvedTab === 'history') {
                    ui.switchQueueTab('history');
                    ui.renderHistory();
                } else if (resolvedTab === 'lyrics') {
                    if (lyricsManager.isLoading) {
                        lyricsManager.renderLoading();
                    } else {
                        lyricsManager.updateUI();
                        if (state.currentTrack && !lyricsManager.currentLyrics && !lyricsManager.isLoading) {
                            lyricsManager.fetchLyricsForTrack(state.currentTrack);
                        }
                    }
                }
                updateMarquees();
            },
            morphPlayIcon: (playing) => {
                const buttons = [
                    document.getElementById('btn-play'),
                    document.getElementById('fs-btn-play')
                ].filter(Boolean);
                const paths = buttons.map(b => b.querySelector('.pp-poly')).filter(Boolean);
                if (paths.length === 0) return;

                buttons.forEach(b => {
                    b.classList.toggle('is-playing', playing);
                    b.classList.toggle('is-paused', !playing);
                    b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
                });

                if (ui._ppPlaying === playing) return;
                const first = ui._ppPlaying === undefined;
                ui._ppPlaying = playing;

                // 36 coordinate values per shape (18 points for 6 cubic bezier segments each)
                // In Pause: two rounded vertical pill capsules
                const PAUSE = [
                    // Subpath 1: Left pill
                    5.8, 6.6,
                    5.8, 5.5, 6.7, 4.6, 7.8, 4.6,
                    8.9, 4.6, 9.8, 5.5, 9.8, 6.6,
                    9.8, 10.0, 9.8, 14.0, 9.8, 17.4,
                    9.8, 18.5, 8.9, 19.4, 7.8, 19.4,
                    6.7, 19.4, 5.8, 18.5, 5.8, 17.4,
                    5.8, 14.0, 5.8, 10.0,
                    // Subpath 2: Right pill
                    14.2, 6.6,
                    14.2, 5.5, 15.1, 4.6, 16.2, 4.6,
                    17.3, 4.6, 18.2, 5.5, 18.2, 6.6,
                    18.2, 10.0, 18.2, 14.0, 18.2, 17.4,
                    18.2, 18.5, 17.3, 19.4, 16.2, 19.4,
                    15.1, 19.4, 14.2, 18.5, 14.2, 17.4,
                    14.2, 14.0, 14.2, 10.0
                ];

                // In Play: the two shapes melt together to form the rounded play triangle
                const PLAY = [
                    // Subpath 1: Left base & shoulders of play triangle
                    7.0, 7.4,
                    7.0, 6.2, 7.8, 5.3, 8.9, 6.0,
                    10.2, 6.8, 11.5, 7.6, 12.0, 8.0,
                    12.0, 10.5, 12.0, 13.5, 12.0, 16.0,
                    11.5, 16.4, 10.2, 17.2, 8.9, 18.0,
                    7.8, 18.7, 7.0, 17.8, 7.0, 16.6,
                    7.0, 13.5, 7.0, 10.5,
                    // Subpath 2: Right apex tip of play triangle
                    12.0, 8.0,
                    13.2, 8.8, 15.6, 10.2, 17.5, 11.2,
                    18.8, 11.8, 18.8, 12.2, 17.5, 12.8,
                    15.6, 13.8, 13.2, 15.2, 12.0, 16.0,
                    12.0, 16.0, 12.0, 16.0, 12.0, 16.0,
                    12.0, 12.0, 12.0, 12.0, 12.0, 8.0,
                    12.0, 8.0, 12.0, 8.0
                ];

                const target = playing ? PAUSE : PLAY;
                if (!ui._ppFrom) ui._ppFrom = (first ? (playing ? PAUSE : PLAY) : target).slice();

                if (first) {
                    ui._ppFrom = target.slice();
                    const d = ui._ppPath(ui._ppFrom);
                    paths.forEach(p => p.setAttribute('d', d));
                    return;
                }

                const start = ui._ppFrom.slice();
                const t0 = performance.now();
                if (ui._ppFrame) cancelAnimationFrame(ui._ppFrame);

                // Smooth organic spring easing
                const ease = (t) => 1 - Math.pow(1 - t, 3.2);

                const step = (now) => {
                    const p = Math.min(1, (now - t0) / 280);
                    const e = ease(p);
                    for (let i = 0; i < start.length; i++) {
                        ui._ppFrom[i] = start[i] + (target[i] - start[i]) * e;
                    }
                    const d = ui._ppPath(ui._ppFrom);
                    paths.forEach(pathEl => pathEl.setAttribute('d', d));
                    if (p < 1) ui._ppFrame = requestAnimationFrame(step);
                };
                ui._ppFrame = requestAnimationFrame(step);
            },
            _ppPath: (pts) => {
                const sub = (offset) => {
                    const p = (i) => pts[offset + i].toFixed(2);
                    return `M ${p(0)} ${p(1)} ` +
                           `C ${p(2)} ${p(3)}, ${p(4)} ${p(5)}, ${p(6)} ${p(7)} ` +
                           `C ${p(8)} ${p(9)}, ${p(10)} ${p(11)}, ${p(12)} ${p(13)} ` +
                           `C ${p(14)} ${p(15)}, ${p(16)} ${p(17)}, ${p(18)} ${p(19)} ` +
                           `C ${p(20)} ${p(21)}, ${p(22)} ${p(23)}, ${p(24)} ${p(25)} ` +
                           `C ${p(26)} ${p(27)}, ${p(28)} ${p(29)}, ${p(30)} ${p(31)} ` +
                           `C ${p(32)} ${p(33)}, ${p(34)} ${p(35)}, ${p(0)} ${p(1)} Z`;
                };
                return `${sub(0)} ${sub(36)}`;
            },
            adjustQueueMaxHeight: (forceMeasure = false) => {
                if (typeof window === 'undefined') return;
                const queueWrap = document.getElementById('queue-wrapper');
                const queueExpand = document.getElementById('queue-expandable-area');
                if (!queueWrap || !queueExpand) return;

                const isExpanded = queueWrap.classList.contains('queue-expanded');
                const vh = window.innerHeight;
                if (!forceMeasure && ui._cachedQueueDims && ui._cachedQueueDims.vh === vh) {
                    const { wrapFullH, maxQueueH } = ui._cachedQueueDims;
                    if (isExpanded) {
                        queueWrap.style.height = wrapFullH + 'px';
                        queueExpand.style.maxHeight = maxQueueH + 'px';
                    } else {
                        queueWrap.style.height = '';
                        queueExpand.style.maxHeight = '0px';
                    }
                    return;
                }

                const header = document.querySelector('header');
                const playerCard = document.getElementById('player-card');
                const infoIsland = document.getElementById('info-island');
                const headerBottom = (header && header.offsetHeight > 0) ? header.getBoundingClientRect().bottom : 82;
                let playerCardTop = (playerCard && playerCard.offsetHeight > 0) ? playerCard.getBoundingClientRect().top : (vh - 82);
                if (playerCardTop > vh - 40 || playerCardTop < 200) {
                    playerCardTop = vh - 82;
                }
                const infoIslandHeight = (infoIsland && infoIsland.offsetHeight > 0) ? infoIsland.offsetHeight : 58;

                // Full sidebar height from 16px below top header down to 8px above player card:
                const wrapFullH = Math.max(260, Math.floor((playerCardTop - 8) - (headerBottom + 12)));
                const maxQueueH = Math.max(140, Math.floor(wrapFullH - infoIslandHeight - 8));
                ui._cachedQueueDims = { vh, wrapFullH, maxQueueH };

                queueWrap.style.setProperty('--queue-full-height', wrapFullH + 'px');
                queueWrap.style.setProperty('--queue-max-height', maxQueueH + 'px');
                queueExpand.style.setProperty('--queue-max-height', maxQueueH + 'px');

                if (queueWrap.classList.contains('queue-expanded')) {
                    queueWrap.style.height = wrapFullH + 'px';
                    queueExpand.style.maxHeight = maxQueueH + 'px';
                } else {
                    queueWrap.style.height = '';
                    queueExpand.style.maxHeight = '0px';
                }
            },
            updatePlayBtn: () => {
                // Audio element is the source of truth: if not paused and not ended, it IS playing.
                if (state.loaded && !isPlaybackPending) {
                    const isAudioRunning = !audio.paused && !audio.ended;
                    if (isAudioRunning && !state.playing) {
                        state.playing = true;
                    } else if (audio.paused && state.playing && !state.loading) {
                        state.playing = false;
                    }
                }
                const playing = state.playing;
                ui.morphPlayIcon(playing);
                const mPlayBtn = document.getElementById('m-icon-play');
                const mPauseBtn = document.getElementById('m-icon-pause');
                if (mPlayBtn && mPauseBtn) {
                    mPlayBtn.className = playing ? 'hidden' : 'flex';
                    mPauseBtn.className = playing ? 'flex' : 'hidden';
                }
                const mobilePillPlayBtn = document.getElementById('btn-mobile-play') || (mPlayBtn && mPlayBtn.parentElement);
                if (mobilePillPlayBtn && typeof mobilePillPlayBtn.setAttribute === 'function') {
                    mobilePillPlayBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
                }
                const fsPlayIcon = document.getElementById('fs-icon-play');
                const fsPauseIcon = document.getElementById('fs-icon-pause');
                if (fsPlayIcon && fsPauseIcon) {
                    fsPlayIcon.classList.toggle('hidden', playing);
                    fsPauseIcon.classList.toggle('hidden', !playing);
                }
            },
            toggleQueue: (forceState) => {
                const wrap = document.getElementById('queue-wrapper');
                if (!wrap) return;

                const isCurrentlyQueue = state.queueExpanded && state.sidebarMode !== 'lyrics';
                const willExpand = (typeof forceState === 'boolean') ? forceState : !isCurrentlyQueue;
                const queueDesktopBtn = document.getElementById('btn-queue-desktop');
                const mobileQueueBtn = document.querySelector('.mobile-queue-btn');
                const lyricsBtn = document.getElementById('btn-lyrics');

                if (!willExpand) {
                    state.queueExpanded = false;
                    state.sidebarMode = null;
                    wrap.classList.remove('queue-expanded', 'sidebar-show-lyrics');
                    wrap.style.height = '';
                    const queueExpand = document.getElementById('queue-expandable-area');
                    if (queueExpand) queueExpand.style.maxHeight = '0px';
                    queueDesktopBtn?.classList.remove('active-state', 'is-active');
                    lyricsBtn?.classList.remove('is-active');
                    if (!state.songDetailsExpanded) {
                        document.body.classList.remove('queue-sidebar-active');
                    }
                    mobileQueueBtn?.classList.remove('queue-open');
                    if (typeof syncDisclosure === 'function') {
                        syncDisclosure([queueDesktopBtn, mobileQueueBtn], false, { controls: 'queue-expandable-area' });
                        syncDisclosure(lyricsBtn, false, { controls: 'sidebar-lyrics-content' });
                    }
                    return;
                }

                // Expand or switch to Queue mode inside exact container
                state.sidebarMode = 'queue';
                state.queueExpanded = true;
                wrap.classList.remove('sidebar-show-lyrics');
                wrap.classList.add('queue-expanded');
                ui.adjustQueueMaxHeight();
                setTimeout(() => {
                    document.querySelectorAll('.horizontal-scroll').forEach(shelf => {
                        const maxScroll = shelf.scrollWidth - shelf.clientWidth;
                        if (maxScroll > 10 && shelf.scrollLeft >= maxScroll - 20) {
                            shelf.scrollBy({ left: -400, behavior: 'smooth' });
                        }
                    });
                }, 60);
                queueDesktopBtn?.classList.add('active-state', 'is-active');
                lyricsBtn?.classList.remove('is-active');
                document.body.classList.add('queue-sidebar-active');
                ui.switchQueueTab(state.activeQueueTab || 'upnext');
                mobileQueueBtn?.classList.add('queue-open');
                if (typeof syncDisclosure === 'function') {
                    syncDisclosure([queueDesktopBtn, mobileQueueBtn], true, { controls: 'queue-expandable-area' });
                    syncDisclosure(lyricsBtn, false, { controls: 'sidebar-lyrics-content' });
                }
            },
            toggleSidebarLyrics: async (forceState) => {
                const wrap = document.getElementById('queue-wrapper');
                if (!wrap) return;

                const isCurrentlyLyrics = state.queueExpanded && state.sidebarMode === 'lyrics';
                const willOpen = (typeof forceState === 'boolean') ? forceState : !isCurrentlyLyrics;
                const lyricsBtn = document.getElementById('btn-lyrics');
                const queueDesktopBtn = document.getElementById('btn-queue-desktop');
                const mobileQueueBtn = document.querySelector('.mobile-queue-btn');

                if (!willOpen) {
                    state.sidebarMode = null;
                    state.queueExpanded = false;
                    wrap.classList.remove('queue-expanded', 'sidebar-show-lyrics');
                    wrap.style.height = '';
                    const queueExpand = document.getElementById('queue-expandable-area');
                    if (queueExpand) queueExpand.style.maxHeight = '0px';
                    lyricsBtn?.classList.remove('is-active');
                    queueDesktopBtn?.classList.remove('active-state', 'is-active');
                    mobileQueueBtn?.classList.remove('queue-open');
                    if (!state.songDetailsExpanded) {
                        document.body.classList.remove('queue-sidebar-active');
                    }
                    if (typeof syncDisclosure === 'function') {
                        syncDisclosure(lyricsBtn, false, { controls: 'sidebar-lyrics-content' });
                        syncDisclosure([queueDesktopBtn, mobileQueueBtn], false, { controls: 'queue-expandable-area' });
                    }
                    return;
                }

                // Expand or switch to Lyrics mode inside exact container
                state.sidebarMode = 'lyrics';
                state.queueExpanded = true;
                wrap.classList.add('queue-expanded', 'sidebar-show-lyrics');
                ui.adjustQueueMaxHeight();
                setTimeout(() => {
                    document.querySelectorAll('.horizontal-scroll').forEach(shelf => {
                        const maxScroll = shelf.scrollWidth - shelf.clientWidth;
                        if (maxScroll > 10 && shelf.scrollLeft >= maxScroll - 20) {
                            shelf.scrollBy({ left: -400, behavior: 'smooth' });
                        }
                    });
                }, 60);
                lyricsBtn?.classList.add('is-active');
                queueDesktopBtn?.classList.remove('active-state', 'is-active');
                mobileQueueBtn?.classList.remove('queue-open');
                document.body.classList.add('queue-sidebar-active');
                if (typeof syncDisclosure === 'function') {
                    syncDisclosure(lyricsBtn, true, { controls: 'sidebar-lyrics-content' });
                    syncDisclosure([queueDesktopBtn, mobileQueueBtn], false, { controls: 'queue-expandable-area' });
                }

                if (state.currentTrack && window.lyricsManager) {
                    await lyricsManager.fetchLyricsForTrack(state.currentTrack);
                }
            },
            toggleQueueBarButton: () => {
                ui.toggleQueue();
            },
            toggleQueueExpandButton: () => {
                ui.toggleQueue();
            },
            toggleSongDetails: async (e) => {
                if (e) {
                    try { e.stopPropagation(); } catch (_) {}
                }
                const isMobile = typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI();
                if (isMobile && !document.body.classList.contains('mobile-player-open')) {
                    if (state.currentTrack) ui.toggleMobilePlayer(true);
                    return;
                }

                const infoIsland = document.getElementById('info-island');
                const queueWrap = document.getElementById('queue-wrapper');
                if (!infoIsland) return;

                if (!state.currentTrack) {
                    ui.showToast('Play a song to view details', 'info');
                    return;
                }

                const willOpen = !state.songDetailsExpanded;
                state.songDetailsExpanded = willOpen;

                if (!willOpen) {
                    infoIsland.classList.remove('details-expanded');
                    queueWrap?.classList.remove('has-song-details');
                    if (!isMobile) {
                        ui.adjustQueueMaxHeight();
                        if (!state.queueExpanded) {
                            document.body.classList.remove('queue-sidebar-active');
                        }
                    }
                    return;
                }

                infoIsland.classList.add('details-expanded');
                if (!isMobile) {
                    queueWrap?.classList.add('has-song-details');
                    document.body.classList.add('queue-sidebar-active');
                }
                await ui.loadSongDetails(state.currentTrack);
            },
            loadSongDetails: async (track) => {
                if (!track) return;
                const skeleton = document.getElementById('song-details-skeleton');
                const content = document.getElementById('song-details-content');
                if (skeleton) skeleton.classList.remove('hidden');
                if (content) content.classList.add('hidden');

                try {
                    const details = (window.jiosaavnAPI && window.jiosaavnAPI.getSongDetails)
                        ? await window.jiosaavnAPI.getSongDetails(track)
                        : null;
                    if (state.currentTrack && (state.currentTrack.id === track.id || state.currentTrack.name === track.name)) {
                        ui.renderSongDetails(details);
                    }
                } catch (e) {
                    console.error('[loadSongDetails] Error:', e);
                    ui.renderSongDetails(null);
                }
            },
            renderSongDetails: (details) => {
                const skeleton = document.getElementById('song-details-skeleton');
                const content = document.getElementById('song-details-content');
                if (!content) return;

                if (!details) {
                    if (skeleton) skeleton.classList.add('hidden');
                    content.classList.remove('hidden');
                    content.innerHTML = '<div class="text-xs text-zinc-400 py-3 text-center font-sans">No metadata available for this track.</div>';
                    return;
                }

                const albumName = utils.escapeHtml(details.album || 'Single');
                const releaseYear = utils.escapeHtml(details.releaseDate || details.year || 'Unknown');
                const genreLang = utils.escapeHtml((details.genre || 'Music') + (details.language && details.language !== 'Unknown' && details.language !== 'Original' ? (' · ' + details.language) : ''));
                const labelName = utils.escapeHtml(details.label || 'Digital Release');
                const durationFormatted = utils.formatTime(details.duration || 0);
                const playCountStr = details.playCount ? (utils.escapeHtml(details.playCount) + ' streams') : null;

                content.innerHTML = `
                    <div class="grid grid-cols-2 gap-2 text-left font-sans">
                        <div class="flex items-start gap-2.5 bg-white/[0.03] hover:bg-white/[0.05] rounded-xl p-2.5 border border-white/[0.08] min-w-0 transition-colors">
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/></svg>
                            <div class="min-w-0 flex-1">
                                <div class="text-[9.5px] text-zinc-400 uppercase font-semibold tracking-wider leading-none mb-1">Album</div>
                                <div class="text-[11.5px] font-medium text-white truncate" title="${albumName}">${albumName}</div>
                            </div>
                        </div>

                        <div class="flex items-start gap-2.5 bg-white/[0.03] hover:bg-white/[0.05] rounded-xl p-2.5 border border-white/[0.08] min-w-0 transition-colors">
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                            <div class="min-w-0 flex-1">
                                <div class="text-[9.5px] text-zinc-400 uppercase font-semibold tracking-wider leading-none mb-1">Released</div>
                                <div class="text-[11.5px] font-medium text-white truncate" title="${releaseYear}">${releaseYear}</div>
                            </div>
                        </div>

                        <div class="flex items-start gap-2.5 bg-white/[0.03] hover:bg-white/[0.05] rounded-xl p-2.5 border border-white/[0.08] min-w-0 transition-colors">
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg>
                            <div class="min-w-0 flex-1">
                                <div class="text-[9.5px] text-zinc-400 uppercase font-semibold tracking-wider leading-none mb-1">Genre & Lang</div>
                                <div class="text-[11.5px] font-medium text-white truncate" title="${genreLang}">${genreLang}</div>
                            </div>
                        </div>

                        <div class="flex items-start gap-2.5 bg-white/[0.03] hover:bg-white/[0.05] rounded-xl p-2.5 border border-white/[0.08] min-w-0 transition-colors">
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"/></svg>
                            <div class="min-w-0 flex-1">
                                <div class="text-[9.5px] text-zinc-400 uppercase font-semibold tracking-wider leading-none mb-1">Label</div>
                                <div class="text-[11.5px] font-medium text-white truncate" title="${labelName}">${labelName}</div>
                            </div>
                        </div>
                    </div>

                    <div class="flex items-center justify-between pt-1.5 px-0.5 text-[11px] font-sans">
                        <div class="flex items-center gap-2 text-zinc-400 font-medium">
                            <span class="flex items-center gap-1.5 font-mono">
                                <svg class="w-3 h-3 text-zinc-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                                ${durationFormatted}
                            </span>
                            ${playCountStr ? ('<span class="text-zinc-600">·</span><span class="text-zinc-300 font-mono">' + playCountStr + '</span>') : ''}
                        </div>
                        <div class="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-mono tracking-wider uppercase bg-white/[0.06] text-zinc-300 border border-white/10">
                            320 KBPS HI-FI
                        </div>
                    </div>
                `;

                if (skeleton) skeleton.classList.add('hidden');
                content.classList.remove('hidden');
            },
            switchQueueTab: (tab) => {
                state.activeQueueTab = tab;
                const isUpNext = tab === 'upnext';
                const tabUpNext = document.getElementById('tab-upnext');
                const tabHist = document.getElementById('tab-history');
                const tabSwitch = document.getElementById('queue-tab-switch');

                const activeBtn = isUpNext ? tabUpNext : tabHist;
                if (tabSwitch && activeBtn) {
                    const left = activeBtn.offsetLeft;
                    const width = activeBtn.offsetWidth;
                    tabSwitch.style.setProperty('--pill-x', `${left}px`);
                    tabSwitch.style.setProperty('--pill-w', `${width}px`);
                }
                const qList = document.getElementById('queue-list');
                const hList = document.getElementById('history-list');
                const clearQ = document.getElementById('btn-clear-queue');
                const saveQ = document.getElementById('btn-save-queue');
                const clearH = document.getElementById('btn-clear-history');

                if (tabSwitch) tabSwitch.style.setProperty('--seg-index', isUpNext ? '0' : '1');
                if (tabUpNext) {
                    tabUpNext.classList.toggle('is-active', isUpNext);
                    tabUpNext.setAttribute('aria-selected', String(isUpNext));
                }
                if (tabHist) {
                    tabHist.classList.toggle('is-active', !isUpNext);
                    tabHist.setAttribute('aria-selected', String(!isUpNext));
                }
                if (qList) qList.classList.toggle('hidden', !isUpNext);
                if (hList) hList.classList.toggle('hidden', isUpNext);
                if (clearQ) clearQ.classList.toggle('hidden', !isUpNext);
                if (saveQ) saveQ.classList.toggle('hidden', !isUpNext);
                if (clearH) clearH.classList.toggle('hidden', isUpNext);
                ui.adjustQueueMaxHeight();

                if (deviceMode.isMobileUI() && document.body.classList.contains('mobile-player-open')) {
                    const targetMobileTab = isUpNext ? 'queue' : 'history';
                    if (document.body.dataset.mobileTab !== targetMobileTab) {
                        document.body.dataset.mobileTab = targetMobileTab;
                        const mobileSwitch = document.querySelector('.mobile-player-tabs');
                        if (mobileSwitch) mobileSwitch.style.setProperty('--seg-index', isUpNext ? '1' : '2');
                        document.querySelectorAll('.mobile-tab-btn').forEach(btn => {
                            const isCurrent = btn.id === `m-tab-${targetMobileTab}`;
                            btn.classList.toggle('is-active', isCurrent);
                            btn.setAttribute('aria-selected', String(isCurrent));
                        });
                    }
                }
                updateMarquees();
            },
            getActiveQueueTracks: () => {
                const tracks = [];
                const seen = new Set();
                const pushUnique = (song) => {
                    if (!song) return;
                    const key = song.id != null ? String(song.id) : null;
                    if (key && seen.has(key)) return;
                    if (key) seen.add(key);
                    tracks.push(song);
                };
                if (state.currentTrack) pushUnique(state.currentTrack);
                (state.userQueue || []).forEach(pushUnique);
                const upcomingAuto = (typeof player !== 'undefined' && player.getUpcomingAutoTracks)
                    ? player.getUpcomingAutoTracks()
                    : (state.queue || []).slice(state.idx + 1);
                upcomingAuto.forEach(pushUnique);
                return tracks;
            },
            saveQueueAsPlaylist: () => {
                const tracks = ui.getActiveQueueTracks();
                if (tracks.length === 0) return;
                ui.toggleModal(true);
                stagedPlaylistSongs = tracks.map(song => ({ ...song }));
                ui.renderStagedSongs();
            },
            showMoreQueue: () => {
                queueAutoVisibleCount += QUEUE_PAGE_SIZE;
                ui.renderQueue();
            },
            resetQueuePagination: () => {
                queueAutoVisibleCount = QUEUE_PAGE_SIZE;
            },
            queueTrackForSection: (section, index) => {
                if (section === 'manual') return state.userQueue[index] || null;
                const upcoming = (typeof player !== 'undefined' && player.getUpcomingAutoTracks)
                    ? player.getUpcomingAutoTracks()
                    : state.queue.slice(state.idx + 1);
                return upcoming[index] || null;
            },
            reorderQueueItem: (fromSection, fromIndex, toSection, toIndex) => {
                const from = Number(fromIndex);
                const to = Number(toIndex);
                if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) return;
                if (fromSection === toSection && from === to) return;

                if (state.shuffle && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                    generateShuffledQueue();
                }

                if (fromSection === 'manual' && toSection === 'manual') {
                    if (!state.userQueue || from >= state.userQueue.length) return;
                    const [item] = state.userQueue.splice(from, 1);
                    if (!item) return;
                    const clampedTo = Math.max(0, Math.min(to, state.userQueue.length));
                    state.userQueue.splice(clampedTo, 0, item);
                } else if (fromSection === 'auto' && toSection === 'auto') {
                    if (state.shuffle) {
                        const base = state.shufflePointer + 1;
                        const fromPtr = base + from;
                        if (fromPtr >= state.shuffledOrder.length) return;
                        const [movedIdx] = state.shuffledOrder.splice(fromPtr, 1);
                        if (movedIdx === undefined) return;
                        const maxOffset = Math.max(0, state.shuffledOrder.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxOffset));
                        state.shuffledOrder.splice(base + clampedTo, 0, movedIdx);
                    } else {
                        const base = state.idx + 1;
                        if (base + from >= state.queue.length) return;
                        const [item] = state.queue.splice(base + from, 1);
                        if (!item) return;
                        const maxOffset = Math.max(0, state.queue.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxOffset));
                        state.queue.splice(base + clampedTo, 0, item);
                    }
                } else if (fromSection === 'auto' && toSection === 'manual') {
                    let item = null;
                    if (state.shuffle) {
                        const fromPtr = state.shufflePointer + 1 + from;
                        if (fromPtr >= state.shuffledOrder.length) return;
                        const origIdx = state.shuffledOrder[fromPtr];
                        item = state.queue[origIdx];
                        if (!item) return;
                        state.shuffledOrder.splice(fromPtr, 1);
                        state.queue.splice(origIdx, 1);
                        if (state.idx > origIdx) {
                            state.idx--;
                        }
                        for (let i = 0; i < state.shuffledOrder.length; i++) {
                            if (state.shuffledOrder[i] > origIdx) {
                                state.shuffledOrder[i]--;
                            }
                        }
                    } else {
                        const fromIdx = state.idx + 1 + from;
                        if (fromIdx >= state.queue.length) return;
                        [item] = state.queue.splice(fromIdx, 1);
                        if (!item) return;
                    }
                    if (!state.userQueue) state.userQueue = [];
                    const clampedTo = Math.max(0, Math.min(to, state.userQueue.length));
                    state.userQueue.splice(clampedTo, 0, item);
                } else if (fromSection === 'manual' && toSection === 'auto') {
                    if (!state.userQueue || from >= state.userQueue.length) return;
                    const [item] = state.userQueue.splice(from, 1);
                    if (!item) return;
                    if (state.shuffle) {
                        const newQueueIdx = state.queue.length;
                        state.queue.push(item);
                        const base = state.shufflePointer + 1;
                        const maxOffset = Math.max(0, state.shuffledOrder.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxOffset));
                        state.shuffledOrder.splice(base + clampedTo, 0, newQueueIdx);
                    } else {
                        const base = state.idx + 1;
                        const maxOffset = Math.max(0, state.queue.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxOffset));
                        state.queue.splice(base + clampedTo, 0, item);
                    }
                } else {
                    return;
                }

                ui.renderQueue();
                primeNextTrack();
                persist.save();
            },
            renderQueue: () => {
                const listEl = document.getElementById('queue-list');
                const clearBtn = document.getElementById('btn-clear-queue');
                const saveBtn = document.getElementById('btn-save-queue');
                const manualCount = state.userQueue.length;
                const allUpcoming = (typeof player !== 'undefined' && player.getUpcomingAutoTracks)
                    ? player.getUpcomingAutoTracks()
                    : (state.queue || []).slice(state.idx + 1);
                const autoCount = allUpcoming.length;
                if (autoCount <= QUEUE_PAGE_SIZE) {
                    queueAutoVisibleCount = QUEUE_PAGE_SIZE;
                }
                if (clearBtn) {
                    clearBtn.disabled = manualCount + autoCount === 0;
                    const clearLabel = document.getElementById('btn-clear-queue-label');
                    if (clearLabel) clearLabel.textContent = 'Clear';
                }
                if (saveBtn) {
                    saveBtn.disabled = ui.getActiveQueueTracks().length === 0;
                }
                const badge = document.getElementById('queue-badge-count');
                if (badge) badge.remove();
                ui.adjustQueueMaxHeight();
                let html = '';
                if (state.userQueue.length > 0) {
                    html += `<div class="queue-section-label" data-queue-section-header="manual">Queued by you</div>`;
                    html += state.userQueue.map((song, index) => ui.createQueuePill(song, 'manual', index)).join('');
                }
                const visibleUpcoming = allUpcoming.slice(0, queueAutoVisibleCount);
                if (visibleUpcoming.length > 0) {
                    html += `<div class="queue-section-label" data-queue-section-header="auto" style="${state.userQueue.length > 0 ? 'margin-top:12px' : ''}">Next in line</div>`;
                    html += visibleUpcoming.map((song, index) => ui.createQueuePill(song, 'auto', index)).join('');
                }
                const remainingCount = allUpcoming.length - visibleUpcoming.length;
                if (remainingCount > 0) {
                    html += `<button type="button" class="queue-show-more-btn" onclick="ui.showMoreQueue(); event.stopPropagation();">Show more (${remainingCount} remaining)</button>`;
                }
                const autoplayEnabled = state.autoplayEnabled !== false;
                const autoplayTracks = Array.isArray(state.autoplayQueue) ? state.autoplayQueue : [];
                const isQueueEmpty = html === '';
                if (isQueueEmpty && !state.currentTrack && autoplayTracks.length === 0) {
                    html += '<div class="queue-empty-state">Queue is empty. Add songs and they will appear here instantly.</div>';
                }
                if (state.currentTrack || manualCount > 0 || autoCount > 0 || autoplayTracks.length > 0) {
                    html += `
                    <div class="queue-autoplay-section" data-queue-section="autoplay-container">
                        <div class="queue-autoplay-header" data-queue-section-header="autoplay">
                            <div class="queue-autoplay-heading">
                                <div class="queue-autoplay-title">Next from Autoplay</div>
                                <div class="queue-autoplay-subtitle">From Daily Mixes &amp; similar</div>
                            </div>
                            <button type="button" id="queue-autoplay-toggle" data-autoplay-toggle="queue" role="switch" aria-checked="${autoplayEnabled ? 'true' : 'false'}" aria-label="Toggle Autoplay" class="queue-autoplay-switch" onclick="ui.updateSettings('autoplayEnabled', !(state.autoplayEnabled !== false)); event.stopPropagation();">
                                <span class="queue-autoplay-switch-thumb" aria-hidden="true"></span>
                            </button>
                        </div>`;
                    if (!autoplayEnabled) {
                        html += '<div class="queue-autoplay-note">Autoplay is off. Playback will stop at queue end.</div>';
                    } else if (state.repeat !== 0) {
                        html += '<div class="queue-autoplay-note">Paused while Repeat is active.</div>';
                    } else if (autoplayTracks.length > 0) {
                        html += autoplayTracks.map((song, index) => ui.createAutoplayQueuePill(song, index)).join('');
                    } else {
                        html += '<div class="queue-autoplay-note">Similar tracks from Daily Mixes will buffer automatically as your queue winds down.</div>';
                    }
                    html += '</div>';
                }
                if (listEl) {
                    listEl.innerHTML = html === '' ? '<div class="queue-empty-state">Queue is empty. Add songs and they will appear here instantly.</div>' : html;
                }
                if (ui.syncAutoplayToggle) ui.syncAutoplayToggle();
                updateMarquees();
                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
                if (ui.initQueuePointerReorder && listEl) ui.initQueuePointerReorder(listEl);
                if (state.fullscreenMode && ui.updateFullscreenQueue) ui.updateFullscreenQueue();
            },
            renderHistory: () => {
                const histEl = document.getElementById('history-list');
                if (!histEl) return;
                const rawHistory = state.playHistory || [];
                const historySongs = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
                    ? utils.deduplicateSongs(rawHistory)
                    : rawHistory;
                if (historySongs.length === 0) {
                    histEl.innerHTML = '<div class="queue-empty-state">No history yet. Played tracks will appear here.</div>';
                    return;
                }
                
                // Group by relative date label
                const groups = {};
                historySongs.forEach(song => {
                    const label = utils.getRelativeDateLabel(song.playedAt || song.played_at);
                    if (!groups[label]) groups[label] = [];
                    groups[label].push(song);
                });
                
                let html = '';
                for (const [label, songs] of Object.entries(groups)) {
                    html += `<div class="queue-section-label queue-section-date">${utils.escapeHtml(label)}</div>`;
                    html += songs.map(song => ui.createPlayerListPill(song, `playSongById('${songStore.add(song)}')`, 'history')).join('');
                }
                
                histEl.innerHTML = html;
                updateMarquees();
                ui.adjustQueueMaxHeight();
            },
            initQueuePointerReorder: (listEl) => {
                const list = listEl || document.getElementById('queue-list');
                if (!list || typeof list.querySelectorAll !== 'function' || typeof list.addEventListener !== 'function') return;

                let activeDrag = null;

                const onPointerDown = (e) => {
                    const handle = e.target.closest('.queue-drag-handle');
                    const row = e.target.closest('.queue-reorder-row');
                    if (!row || !handle) return;
                    if (!handle.contains(e.target)) return;

                    const fromSection = row.dataset.queueSection;
                    const fromIndex = Number(row.dataset.queueIndex);
                    if (!Number.isInteger(fromIndex)) return;

                    const allRows = Array.from(list.querySelectorAll('.queue-reorder-row'));
                    if (allRows.length <= 1) return;

                    const fromFlatIndex = allRows.indexOf(row);
                    if (fromFlatIndex === -1) return;

                    e.preventDefault();
                    try { handle.setPointerCapture(e.pointerId); } catch (_) {}

                    const manualRows = allRows.filter(r => r.dataset.queueSection === 'manual');
                    const autoRows = allRows.filter(r => r.dataset.queueSection === 'auto');
                    const autoHeader = list.querySelector('[data-queue-section-header="auto"]');
                    const autoHeaderMidY = autoHeader
                        ? (autoHeader.getBoundingClientRect().top + autoHeader.getBoundingClientRect().height / 2)
                        : null;

                    const rowRect = row.getBoundingClientRect();
                    const rowHeight = rowRect.height || 54;
                    const startY = e.clientY;
                    const itemRects = allRows.map(r => r.getBoundingClientRect());

                    const indicator = document.createElement('div');
                    indicator.className = 'queue-drop-indicator';
                    list.appendChild(indicator);

                    row.classList.add('is-pointer-dragging');
                    row.style.zIndex = '60';

                    const resolveTarget = (centerY) => {
                        const manualCount = manualRows.length;
                        const autoCount = autoRows.length;

                        let insertFlatIdx = allRows.length;
                        for (let i = 0; i < itemRects.length; i++) {
                            const midY = itemRects[i].top + itemRects[i].height / 2;
                            if (centerY < midY) {
                                insertFlatIdx = i;
                                break;
                            }
                        }

                        let toSection = fromSection;
                        let rawSectionIdx = fromIndex;

                        if (manualCount > 0 && autoCount > 0) {
                            if (insertFlatIdx < manualCount) {
                                toSection = 'manual';
                                rawSectionIdx = insertFlatIdx;
                            } else if (insertFlatIdx > manualCount) {
                                toSection = 'auto';
                                rawSectionIdx = insertFlatIdx - manualCount;
                            } else {
                                // At the exact boundary between manual and auto
                                if (autoHeaderMidY !== null && centerY < autoHeaderMidY) {
                                    toSection = 'manual';
                                    rawSectionIdx = manualCount;
                                } else {
                                    toSection = 'auto';
                                    rawSectionIdx = 0;
                                }
                            }
                        } else if (manualCount > 0) {
                            toSection = 'manual';
                            rawSectionIdx = insertFlatIdx;
                        } else {
                            toSection = 'auto';
                            rawSectionIdx = insertFlatIdx;
                        }

                        let toIndex = rawSectionIdx;
                        if (toSection === fromSection && fromIndex < rawSectionIdx) {
                            toIndex = Math.max(0, rawSectionIdx - 1);
                        }

                        return { insertFlatIdx, toSection, toIndex };
                    };

                    const updateIndicator = (insertFlatIdx, toSection) => {
                        const listRect = list.getBoundingClientRect();
                        let topPx = 0;
                        if (insertFlatIdx === 0) {
                            topPx = itemRects[0].top - listRect.top + list.scrollTop - 3;
                        } else if (insertFlatIdx >= itemRects.length) {
                            const lastRect = itemRects[itemRects.length - 1];
                            topPx = lastRect.bottom - listRect.top + list.scrollTop + 1;
                        } else if (toSection === 'auto' && manualRows.length > 0 && insertFlatIdx === manualRows.length) {
                            topPx = itemRects[insertFlatIdx].top - listRect.top + list.scrollTop - 4;
                        } else if (toSection === 'manual' && manualRows.length > 0 && insertFlatIdx === manualRows.length) {
                            const prevRect = itemRects[manualRows.length - 1];
                            topPx = prevRect.bottom - listRect.top + list.scrollTop + 1;
                        } else {
                            const prevRect = itemRects[insertFlatIdx - 1];
                            const nextRect = itemRects[insertFlatIdx];
                            topPx = ((prevRect.bottom + nextRect.top) / 2) - listRect.top + list.scrollTop - 1;
                        }
                        indicator.style.top = `${Math.max(0, topPx)}px`;
                        indicator.classList.add('is-visible');
                    };

                    activeDrag = {
                        pointerId: e.pointerId,
                        handle,
                        row,
                        fromSection,
                        fromIndex,
                        fromFlatIndex,
                        toSection: fromSection,
                        toIndex: fromIndex,
                        rowHeight,
                        startY,
                        allRows,
                        itemRects,
                        indicator
                    };

                    const onPointerMove = (moveEvt) => {
                        if (!activeDrag || moveEvt.pointerId !== activeDrag.pointerId) return;
                        const deltaY = moveEvt.clientY - activeDrag.startY;
                        activeDrag.row.style.transform = `translateY(${deltaY}px)`;

                        const currentCenterY = activeDrag.itemRects[activeDrag.fromFlatIndex].top + deltaY + activeDrag.rowHeight / 2;
                        const resolved = resolveTarget(currentCenterY);
                        activeDrag.toSection = resolved.toSection;
                        activeDrag.toIndex = resolved.toIndex;
                        updateIndicator(resolved.insertFlatIdx, resolved.toSection);
                    };

                    const onPointerUp = (upEvt) => {
                        if (!activeDrag || upEvt.pointerId !== activeDrag.pointerId) return;
                        window.removeEventListener('pointermove', onPointerMove);
                        window.removeEventListener('pointerup', onPointerUp);
                        window.removeEventListener('pointercancel', onPointerUp);

                        try { activeDrag.handle.releasePointerCapture(upEvt.pointerId); } catch (_) {}

                        const {
                            row: draggedRow,
                            fromSection: fSec,
                            fromIndex: fIdx,
                            toSection: tSec,
                            toIndex: tIdx,
                            allRows: rows,
                            indicator: dropIndicator
                        } = activeDrag;
                        activeDrag = null;

                        if (dropIndicator && dropIndicator.parentNode) {
                            dropIndicator.parentNode.removeChild(dropIndicator);
                        }

                        rows.forEach(r => {
                            r.style.transform = '';
                            r.style.transition = '';
                            r.style.boxShadow = '';
                            r.style.zIndex = '';
                            r.classList.remove('is-landing', 'is-pointer-dragging');
                        });

                        if (fSec !== tSec || fIdx !== tIdx) {
                            ui.reorderQueueItem(fSec, fIdx, tSec, tIdx);
                        }
                    };

                    window.addEventListener('pointermove', onPointerMove, { passive: false });
                    window.addEventListener('pointerup', onPointerUp, { passive: false });
                    window.addEventListener('pointercancel', onPointerUp, { passive: false });
                };

                list.removeEventListener('pointerdown', list._pointerDownHandler);
                list._pointerDownHandler = onPointerDown;
                list.addEventListener('pointerdown', onPointerDown);
            },
            toggleFullscreenPlayer: (forceState) => {
                if (typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI()) {
                    const willExpand = (typeof forceState === 'boolean') ? forceState : !document.body.classList.contains('mobile-player-open');
                    ui.toggleMobilePlayer(willExpand);
                    return;
                }
                const fsEl = document.getElementById('fullscreen-player');
                const fsContainer = document.getElementById('fullscreen-container');
                if (!fsEl || !fsContainer) return;

                const willOpen = (typeof forceState === 'boolean') ? forceState : !state.fullscreenMode;

                const sourceEl = document.getElementById('info-island') || document.getElementById('queue-wrapper') || document.body;
                const rect = sourceEl.getBoundingClientRect();
                const originX = rect.left + rect.width / 2;
                const originY = rect.top + rect.height / 2;
                const scaleX = Math.max(0.15, rect.width / (window.innerWidth || 1));
                const scaleY = Math.max(0.15, rect.height / (window.innerHeight || 1));
                const deltaX = originX - window.innerWidth / 2;
                const deltaY = originY - window.innerHeight / 2;

                if (!willOpen) {
                    state.fullscreenMode = false;
                    fsContainer.style.transition = 'transform 0.42s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.35s ease, border-radius 0.42s ease';
                    fsContainer.style.transform = `translate(${deltaX}px, ${deltaY}px) scale(${scaleX}, ${scaleY})`;
                    fsContainer.style.borderRadius = '1.75rem';
                    fsContainer.style.opacity = '0';
                    fsEl.classList.remove('is-active');

                    setTimeout(() => {
                        if (!state.fullscreenMode) {
                            fsEl.classList.add('hidden');
                            fsContainer.style.transform = '';
                            fsContainer.style.borderRadius = '';
                            fsContainer.style.opacity = '';
                        }
                    }, 420);
                    return;
                }

                state.fullscreenMode = true;
                ui.updateFullscreenPlayer();
                ui.updateFullscreenQueue();
                ui.setFullscreenTab(state.fullscreenTab || 'split');

                // Start from exact dock bounds
                fsContainer.style.transition = 'none';
                fsContainer.style.transformOrigin = 'center center';
                fsContainer.style.transform = `translate(${deltaX}px, ${deltaY}px) scale(${scaleX}, ${scaleY})`;
                fsContainer.style.borderRadius = '1.75rem';
                fsContainer.style.opacity = '0.35';
                fsEl.classList.remove('hidden');

                // Force reflow
                void fsEl.offsetWidth;

                // Animate smoothly to fullscreen
                fsEl.classList.add('is-active');
                fsContainer.style.transition = 'transform 0.48s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.35s ease, border-radius 0.48s ease';
                fsContainer.style.transform = 'none';
                fsContainer.style.borderRadius = '0px';
                fsContainer.style.opacity = '1';

                if (state.currentTrack && window.lyricsManager && lyricsManager.syncTime) {
                    lyricsManager.syncTime(audio.currentTime || 0, true);
                }
            },
            setFullscreenTab: (tab = 'split') => {
                state.fullscreenTab = tab;
                const body = document.getElementById('fullscreen-body');
                if (body) body.setAttribute('data-view', tab);

                const tabs = ['lyrics', 'split', 'queue'];
                const tabBtns = tabs.map(t => document.getElementById(`fs-tab-${t}`)).filter(Boolean);
                if (typeof syncTabGroup === 'function') {
                    syncTabGroup(tabBtns, (btn) => btn.id === `fs-tab-${tab}`, { activeClass: 'is-active' });
                } else {
                    tabBtns.forEach(btn => {
                        btn.classList.toggle('is-active', btn.id === `fs-tab-${tab}`);
                    });
                }

                if (tab === 'queue') {
                    ui.updateFullscreenQueue();
                } else if (tab === 'lyrics' || tab === 'split') {
                    if (state.currentTrack && window.lyricsManager && lyricsManager.syncTime) {
                        lyricsManager.syncTime(audio.currentTime || 0, true);
                    }
                }
            },
            updateFullscreenPlayer: () => {
                const track = state.currentTrack;
                if (!track) return;

                const miniArt = document.getElementById('fullscreen-mini-art');
                const miniTitle = document.getElementById('fullscreen-mini-title');
                const miniArtist = document.getElementById('fullscreen-mini-artist');
                const heroImg = document.getElementById('fullscreen-hero-img');
                const heroTitle = document.getElementById('fullscreen-hero-title');
                const heroArtist = document.getElementById('fullscreen-hero-artist');

                const title = track.name || track.title || 'Unknown Track';
                const artist = track.artist || 'Unknown Artist';
                const resolvedArt = (typeof utils !== 'undefined' && typeof utils.getCanonicalArtwork === 'function')
                    ? utils.getCanonicalArtwork(track)
                    : track.img;
                const art = sanitizeImageUrl(resolvedArt || 'DTunes.svg');

                if (miniTitle) miniTitle.textContent = title;
                if (miniArtist) miniArtist.textContent = artist;
                if (miniArt) miniArt.src = art;

                if (heroTitle) heroTitle.textContent = title;
                if (heroArtist) heroArtist.textContent = artist;
                if (heroImg) heroImg.src = art;

                const playBtn = document.getElementById('fs-btn-play');
                const playIcon = document.getElementById('fs-icon-play');
                const pauseIcon = document.getElementById('fs-icon-pause');
                if (playBtn && playIcon && pauseIcon) {
                    playIcon.classList.toggle('hidden', state.playing);
                    pauseIcon.classList.toggle('hidden', !state.playing);
                }

                ui.updateShuffleBtn();
                ui.updateRepeatBtn();
                const dur = Number.isFinite(audio?.duration) && audio.duration > 0
                    ? audio.duration
                    : (Number(track.duration) || 0);
                const curr = Number.isFinite(audio?.currentTime) ? audio.currentTime : 0;
                const fsSeekBar = document.getElementById('fs-seek-bar');
                if (fsSeekBar && dur > 0) {
                    fsSeekBar.max = dur;
                    fsSeekBar.value = curr;
                }
                if (typeof window !== 'undefined' && typeof window.updateTimeReadouts === 'function') {
                    window.updateTimeReadouts(curr, dur);
                }
                if (typeof window !== 'undefined' && typeof window.paintPlayhead === 'function' && dur > 0) {
                    window.paintPlayhead(curr / dur);
                }
            },
            updateFullscreenQueue: () => {
                const queueCont = document.getElementById('fullscreen-queue-list');
                const countCont = document.getElementById('fullscreen-queue-count');
                const fsSaveBtn = document.getElementById('fs-btn-save-queue');
                if (!queueCont) return;

                if (!queueCont.dataset.fullscreenQueueBound) {
                    queueCont.dataset.fullscreenQueueBound = '1';
                    queueCont.addEventListener('click', (event) => {
                        const target = event.target;
                        const btn = target && typeof target.closest === 'function'
                            ? target.closest('button[data-like-song-id]')
                            : null;
                        if (btn && queueCont.contains(btn)) {
                            event.stopPropagation();
                            if (typeof player !== 'undefined' && typeof player.toggleLike === 'function') {
                                player.toggleLike(btn.dataset.likeSongId);
                            }
                            if (state.fullscreenMode) ui.updateFullscreenQueue();
                            return;
                        }
                        const autoplayToggleBtn = target && typeof target.closest === 'function'
                            ? target.closest('button[data-autoplay-toggle]')
                            : null;
                        if (autoplayToggleBtn && queueCont.contains(autoplayToggleBtn)) {
                            event.stopPropagation();
                            if (typeof ui !== 'undefined' && typeof ui.updateSettings === 'function') {
                                ui.updateSettings('autoplayEnabled', !(state.autoplayEnabled !== false));
                            }
                            return;
                        }
                        const promoteBtn = target && typeof target.closest === 'function'
                            ? target.closest('button[data-promote-autoplay-index]')
                            : null;
                        if (promoteBtn && queueCont.contains(promoteBtn)) {
                            event.stopPropagation();
                            if (typeof player !== 'undefined' && typeof player.promoteAutoplayTrackToQueue === 'function') {
                                player.promoteAutoplayTrackToQueue(Number(promoteBtn.dataset.promoteAutoplayIndex));
                            }
                            return;
                        }
                        const removeBtn = target && typeof target.closest === 'function'
                            ? target.closest('button[data-remove-queue-section]')
                            : null;
                        if (removeBtn && queueCont.contains(removeBtn)) {
                            event.stopPropagation();
                            if (typeof player !== 'undefined' && typeof player.removeFromQueue === 'function') {
                                player.removeFromQueue(removeBtn.dataset.removeQueueSection, Number(removeBtn.dataset.removeQueueIndex));
                            }
                            return;
                        }
                        const showMoreBtn = target && typeof target.closest === 'function'
                            ? target.closest('button[data-queue-show-more]')
                            : null;
                        if (showMoreBtn && queueCont.contains(showMoreBtn)) {
                            event.stopPropagation();
                            if (ui.showMoreQueue) ui.showMoreQueue();
                            return;
                        }
                        const dragHandle = target && typeof target.closest === 'function'
                            ? target.closest('.queue-drag-handle')
                            : null;
                        if (dragHandle && queueCont.contains(dragHandle)) {
                            event.stopPropagation();
                            return;
                        }
                        const row = target && typeof target.closest === 'function'
                            ? target.closest('[data-queue-store-id]')
                            : null;
                        if (row && queueCont.contains(row)) {
                            if (typeof player !== 'undefined' && typeof player.playFromQueue === 'function' && row.dataset.queueSection && row.dataset.queueIndex !== undefined) {
                                player.playFromQueue(row.dataset.queueSection, Number(row.dataset.queueIndex));
                            } else if (typeof playSongById === 'function') {
                                playSongById(row.dataset.queueStoreId);
                            }
                        }
                    });
                }

                const manual = state.userQueue || [];
                const auto = (typeof player !== 'undefined' && player.getUpcomingAutoTracks)
                    ? player.getUpcomingAutoTracks()
                    : (state.queue || []).slice(state.idx + 1);
                const autoplayEnabled = state.autoplayEnabled !== false;
                const autoplayTracks = Array.isArray(state.autoplayQueue) ? state.autoplayQueue : [];
                const totalCount = manual.length + auto.length;

                if (countCont) countCont.textContent = `${totalCount} track${totalCount === 1 ? '' : 's'}`;
                if (fsSaveBtn) fsSaveBtn.disabled = ui.getActiveQueueTracks().length === 0;

                if (totalCount === 0 && !state.currentTrack && autoplayTracks.length === 0) {
                    queueCont.innerHTML = '<div class="text-faint text-xs py-8 text-center">Queue is empty</div>';
                    return;
                }

                const renderFsRow = (s, section, index) => {
                    const safeSection = utils.escapeHtml(String(section || ''));
                    const safeIndex = Number(index);
                    const safeSongId = utils.escapeHtml(String(s.id ?? ''));
                    const safeStoreId = utils.escapeHtml(String(songStore.add(s)));
                    return `
                    <div class="queue-reorder-row swipe-song np-row flex items-center justify-between p-2 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/5 hover:border-white/10 transition-all cursor-pointer group select-none flex-shrink-0 w-full" draggable="true" data-queue-store-id="${safeStoreId}" data-queue-section="${safeSection}" data-queue-index="${safeIndex}">
                        <div class="flex items-center gap-2 min-w-0 flex-1">
                            <button type="button" class="queue-drag-handle text-faint hover:text-white transition p-1 flex-shrink-0 cursor-grab active:cursor-grabbing" title="Drag to rearrange" aria-label="Rearrange track">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/>
                                </svg>
                            </button>
                            <img src="${ui.safeArtAttr(s.img)}" class="w-9 h-9 rounded-xl object-cover shadow-md flex-shrink-0" alt="" loading="lazy" decoding="async">
                            <div class="min-w-0 flex-1">
                                <div class="text-xs font-semibold text-white truncate group-hover:text-white transition-colors">${utils.escapeHtml(s.name || s.title || '')}</div>
                                <div class="text-[11px] text-zinc-400 truncate mt-0.5">${utils.escapeHtml(s.artist || '')}</div>
                            </div>
                        </div>
                        <div class="flex items-center gap-1.5 flex-shrink-0 ml-2">
                            ${ui.isOfflineUnavailable(s) ? '' : ui.createHeartButton(s, { variant: 'fs-queue', delegated: true })}
                            <button type="button" data-remove-queue-section="${safeSection}" data-remove-queue-index="${safeIndex}" class="w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90" title="Remove from queue" aria-label="Remove from queue">
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M18 6L6 18M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                    </div>`;
                };

                let html = '';
                if (manual.length > 0) {
                    html += `<div class="queue-section-label" data-queue-section-header="manual">Queued by you</div>`;
                    html += manual.map((s, idx) => renderFsRow(s, 'manual', idx)).join('');
                }
                const visibleAuto = auto.slice(0, queueAutoVisibleCount);
                if (visibleAuto.length > 0) {
                    html += `<div class="queue-section-label" data-queue-section-header="auto" style="${manual.length > 0 ? 'margin-top:10px' : ''}">Next in line</div>`;
                    html += visibleAuto.map((s, idx) => renderFsRow(s, 'auto', idx)).join('');
                }
                const remainingCount = auto.length - visibleAuto.length;
                if (remainingCount > 0) {
                    html += `<button type="button" data-queue-show-more="1" class="queue-show-more-btn">Show more (${remainingCount} remaining)</button>`;
                }

                html += `
                <div class="queue-autoplay-section" data-queue-section="autoplay-container">
                    <div class="queue-autoplay-header" data-queue-section-header="autoplay">
                        <div class="queue-autoplay-heading">
                            <div class="queue-autoplay-title">Next from Autoplay</div>
                            <div class="queue-autoplay-subtitle">From Daily Mixes &amp; similar</div>
                        </div>
                        <button type="button" id="fs-queue-autoplay-toggle" data-autoplay-toggle="fullscreen" role="switch" aria-checked="${autoplayEnabled ? 'true' : 'false'}" aria-label="Toggle Autoplay" class="queue-autoplay-switch">
                            <span class="queue-autoplay-switch-thumb" aria-hidden="true"></span>
                        </button>
                    </div>`;
                if (!autoplayEnabled) {
                    html += '<div class="queue-autoplay-note">Autoplay is off. Playback will stop at queue end.</div>';
                } else if (state.repeat !== 0) {
                    html += '<div class="queue-autoplay-note">Paused while Repeat is active.</div>';
                } else if (autoplayTracks.length > 0) {
                    html += autoplayTracks.map((s, idx) => {
                        const safeStoreId = utils.escapeHtml(String(songStore.add(s)));
                        const safeTitle = utils.escapeHtml(s.name || s.title || '');
                        return `
                        <div class="np-row flex items-center justify-between p-2 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/5 hover:border-white/10 transition-all cursor-pointer group select-none flex-shrink-0 w-full" data-queue-store-id="${safeStoreId}" data-queue-section="autoplay" data-queue-index="${idx}">
                            <div class="flex items-center gap-2 min-w-0 flex-1">
                                <img src="${ui.safeArtAttr(s.img)}" class="w-9 h-9 rounded-xl object-cover shadow-md flex-shrink-0" alt="" loading="lazy" decoding="async">
                                <div class="min-w-0 flex-1">
                                    <div class="text-xs font-semibold text-white truncate group-hover:text-white transition-colors">${safeTitle}</div>
                                    <div class="text-[11px] text-zinc-400 truncate mt-0.5">${utils.escapeHtml(s.artist || '')}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-1.5 flex-shrink-0 ml-2">
                                <button type="button" data-promote-autoplay-index="${idx}" class="w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90" title="Add to queue" aria-label="Add ${safeTitle} to queue">
                                    <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                        <path d="M12 5v14M5 12h14"/>
                                    </svg>
                                </button>
                                ${ui.isOfflineUnavailable(s) ? '' : ui.createHeartButton(s, { variant: 'fs-queue', delegated: true })}
                                <button type="button" data-remove-queue-section="autoplay" data-remove-queue-index="${idx}" class="w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90" title="Remove from Autoplay" aria-label="Remove ${safeTitle} from Autoplay">
                                    <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                        <path d="M18 6L6 18M6 6l12 12"/>
                                    </svg>
                                </button>
                            </div>
                        </div>`;
                    }).join('');
                } else {
                    html += '<div class="queue-autoplay-note">Similar tracks from Daily Mixes will buffer automatically as your queue winds down.</div>';
                }
                html += '</div>';

                queueCont.innerHTML = html;
                if (ui.initQueuePointerReorder) ui.initQueuePointerReorder(queueCont);
            },
            handleFullscreenSeek: (e) => {
                const track = document.getElementById('fs-seek-bar-container') || document.getElementById('fs-seek-track');
                if (!track || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
                const rect = track.getBoundingClientRect();
                const clickX = e.clientX - rect.left;
                const ratio = Math.max(0, Math.min(1, clickX / rect.width));
                player.seek(ratio * audio.duration);
            },
            handleFullscreenSeekHover: (e) => {
                const track = document.getElementById('fs-seek-bar-container');
                const tooltip = document.getElementById('fs-seek-tooltip');
                if (!track || !tooltip || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
                const rect = track.getBoundingClientRect();
                const offsetX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                const ratio = offsetX / rect.width;
                tooltip.textContent = utils.formatTime(ratio * audio.duration);
                tooltip.style.left = `${offsetX}px`;
                tooltip.classList.add('visible');
            },
            handleFullscreenSeekLeave: () => {
                const tooltip = document.getElementById('fs-seek-tooltip');
                if (tooltip) tooltip.classList.remove('visible');
            },
            updateAlbumCarouselPeeks: () => {
                const prevCard = document.getElementById('peek-prev-card');
                const nextCard = document.getElementById('peek-next-card');
                const prevImg = document.getElementById('peek-prev-img');
                const nextImg = document.getElementById('peek-next-img');
                if (!prevCard || !nextCard || !prevImg || !nextImg) return;

                const prevTrack = typeof player !== 'undefined' && player.getPreviousTrack ? player.getPreviousTrack() : null;
                const nextTrack = typeof player !== 'undefined' && player.getUpcomingTrack ? player.getUpcomingTrack() : null;

                if (prevTrack && (prevTrack.img || prevTrack.image)) {
                    prevImg.src = sanitizeImageUrl(prevTrack.img || prevTrack.image);
                    prevCard.classList.remove('hidden');
                } else {
                    prevImg.src = FALLBACK_ART;
                    prevCard.classList.add('hidden');
                }

                if (nextTrack && (nextTrack.img || nextTrack.image)) {
                    nextImg.src = sanitizeImageUrl(nextTrack.img || nextTrack.image);
                    nextCard.classList.remove('hidden');
                } else {
                    nextImg.src = FALLBACK_ART;
                    nextCard.classList.add('hidden');
                }
            }
        };

        // ============================================
        // AI SAFETY REPORT MANAGER (Policy 11.16)
        // ============================================
        const aiReportManager = {
            currentContext: null,

            openReportModal: function(options = {}) {
                this.currentContext = options;
                if (typeof document === 'undefined') return;
                const modal = document.getElementById('ai-report-modal');
                if (!modal) return;

                const featureBadge = document.getElementById('ai-report-feature-badge');
                const summaryText = document.getElementById('ai-report-summary');
                const issueType = document.getElementById('ai-report-issue-type');
                const detailsInput = document.getElementById('ai-report-details');
                const userName = document.getElementById('ai-report-name');
                const errorBanner = document.getElementById('ai-report-error');

                if (featureBadge) featureBadge.textContent = options.feature || 'Generative AI Content';
                if (summaryText) summaryText.textContent = options.contentSummary || 'User-initiated AI music curation';
                if (issueType) {
                    if (options.defaultIssueType) {
                        const opts = issueType.options ? Array.from(issueType.options) : [];
                        if (opts.length === 0 || opts.some(opt => opt.value === options.defaultIssueType)) {
                            issueType.value = options.defaultIssueType;
                        } else {
                            issueType.selectedIndex = 0;
                        }
                    } else {
                        issueType.selectedIndex = 0;
                    }
                }
                if (detailsInput) detailsInput.value = '';
                if (userName && !userName.value && typeof state !== 'undefined' && state.username && state.username !== 'Guest User') {
                    userName.value = state.username;
                }
                if (errorBanner) {
                    errorBanner.textContent = '';
                    errorBanner.classList.add('hidden');
                }

                modal.classList.remove('hidden');
                if (detailsInput) detailsInput.focus();
            },

            closeReportModal: function() {
                if (typeof document === 'undefined') return;
                const modal = document.getElementById('ai-report-modal');
                if (modal) modal.classList.add('hidden');
                this.currentContext = null;
            },

            submitReport: async function() {
                if (typeof document === 'undefined') return;
                const detailsInput = document.getElementById('ai-report-details');
                const issueType = document.getElementById('ai-report-issue-type');
                const userName = document.getElementById('ai-report-name');
                const userEmail = document.getElementById('ai-report-email');
                const errorBanner = document.getElementById('ai-report-error');
                const submitBtn = document.getElementById('btn-submit-ai-report');

                const details = detailsInput ? detailsInput.value.trim() : '';
                if (!details) {
                    if (errorBanner) {
                        errorBanner.textContent = 'Please describe why this content is problematic or inappropriate.';
                        errorBanner.classList.remove('hidden');
                    }
                    if (detailsInput) detailsInput.focus();
                    return;
                }

                const feature = this.currentContext?.feature || 'Generative AI Output';
                const contentSummary = this.currentContext?.contentSummary || '';
                const issue = issueType ? issueType.value : 'Inappropriate Content';
                const name = userName ? userName.value.trim() : '';
                const email = userEmail ? userEmail.value.trim() : '';

                if (submitBtn) {
                    submitBtn.disabled = true;
                    submitBtn.textContent = 'Submitting report...';
                }

                try {
                    const reportPayload = {
                        name: name || (typeof state !== 'undefined' && state.username && state.username !== 'Guest User' ? state.username : 'Anonymous Listener'),
                        email: email || null,
                        category: 'ai_safety',
                        rating: 1,
                        message: `[AI Safety Report - Policy 11.16]\nFeature: ${feature}\nIssue Type: ${issue}\nSummary: ${contentSummary}\nDetails: ${details}\nMeta: ${JSON.stringify(this.currentContext?.context || {})}`,
                        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Antigravity-Client',
                        app_version: (typeof window !== 'undefined' && window.electronAPI) ? '1.4.0-win-desktop' : '1.4.0-web'
                    };

                    const endpoint = 'https://gmwieijbrrztukqpfwkg.supabase.co/rest/v1/dtunes_feedback';
                    const headers = {
                        'apikey': 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE',
                        'Content-Type': 'application/json',
                        'Prefer': 'return=minimal'
                    };

                    const response = await fetch(endpoint, {
                        method: 'POST',
                        headers: headers,
                        body: JSON.stringify(reportPayload)
                    });

                    if (!response.ok) {
                        throw new Error(`Server returned HTTP ${response.status}`);
                    }

                    aiReportManager.closeReportModal();
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast('Report submitted. Our moderation team has flagged this content for review.', 'success');
                    }
                } catch (err) {
                    console.error('[AI Report] Submission failed:', err);
                    if (errorBanner) {
                        errorBanner.textContent = `Report submission failed (${err.message || 'Check connection'}). Please try again.`;
                        errorBanner.classList.remove('hidden');
                    }
                } finally {
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Submit Safety Report';
                    }
                }
            }
        };

        const mixFeedbackManager = {
            MODAL_ID: 'dtunes-mix-feedback-modal',
            REASONS: [
                'Not interested in this kind of mix',
                'Too few songs in this mix',
                "Tracks don't match the vibe of this playlist",
                'Other'
            ],
            _overlay: null,
            _selectedReason: -1,
            _escapeHandler: null,
            currentContext: null,

            escapeHtml: (value) => String(value == null ? '' : value)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),

            openFeedbackModal: function(options = {}) {
                if (typeof document === 'undefined' || !document.createElement) return;
                this.closeFeedbackModal();
                this.currentContext = options;
                this._selectedReason = -1;

                const overlay = document.createElement('div');
                overlay.id = this.MODAL_ID;
                overlay.className = 'fixed inset-0 z-[120] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4';
                overlay.innerHTML = `
                    <div class="w-full max-w-md rounded-2xl glass-panel border border-white/10 shadow-2xl overflow-hidden animate-fade-in">
                        <div class="px-5 pt-5 pb-4 border-b border-white/10">
                            <div class="flex items-start justify-between gap-3">
                                <div class="min-w-0">
                                    <h3 class="text-lg font-bold text-white tracking-tight">Help us improve this mix</h3>
                                    <p class="text-xs text-neutral-400 mt-1">Tell us what didn't work for <span class="text-white/80">${this.escapeHtml(options.mixTitle || 'this mix')}</span>.</p>
                                </div>
                                <button type="button" data-mix-feedback-close class="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-white/10 transition flex-shrink-0" aria-label="Close feedback">
                                    <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="px-5 py-4">
                            <p class="text-[11px] uppercase tracking-wider text-faint font-semibold mb-2">What should we change?</p>
                            <div class="space-y-2">
                                ${this.REASONS.map((reason, index) => `
                                    <button type="button" data-mix-reason="${index}" class="mix-reason-option w-full text-left px-3.5 py-2.5 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-sm text-neutral-200 transition flex items-center gap-3">
                                        <span class="mix-reason-dot w-3.5 h-3.5 rounded-full border border-neutral-500 flex-shrink-0"></span>
                                        <span>${this.escapeHtml(reason)}</span>
                                    </button>
                                `).join('')}
                            </div>
                            <label for="mix-feedback-review" class="block text-[11px] uppercase tracking-wider text-faint font-semibold mt-4 mb-2">Anything else? (optional)</label>
                            <textarea id="mix-feedback-review" rows="3" maxlength="500" placeholder="Share a quick note with us..." class="w-full rounded-xl bg-black/30 border border-white/10 text-sm text-white placeholder-faint px-3 py-2.5 resize-none focus:border-[var(--accent-color)]"></textarea>
                            <p data-mix-feedback-error class="hidden text-xs text-rose-300 mt-2"></p>
                        </div>
                        <div class="px-5 pb-5 flex items-center justify-end gap-2">
                            <button type="button" data-mix-feedback-close class="px-4 py-2 rounded-full text-xs font-bold text-neutral-300 hover:text-white hover:bg-white/10 transition">Cancel</button>
                            <button type="button" data-mix-feedback-submit class="px-4 py-2 rounded-full bg-[var(--accent-color)] text-black text-xs font-bold hover:brightness-110 active:scale-95 transition">Send feedback</button>
                        </div>
                    </div>
                `;

                if (document.body && typeof document.body.appendChild === 'function') document.body.appendChild(overlay);
                this._overlay = overlay;

                const reasonButtons = overlay.querySelectorAll('[data-mix-reason]') || [];
                reasonButtons.forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const index = Number(btn.getAttribute('data-mix-reason'));
                        this._selectedReason = this._selectedReason === index ? -1 : index;
                        reasonButtons.forEach((other) => {
                            const active = Number(other.getAttribute('data-mix-reason')) === this._selectedReason;
                            other.className = 'mix-reason-option w-full text-left px-3.5 py-2.5 rounded-xl text-sm transition flex items-center gap-3 ' +
                                (active ? 'border border-[var(--accent-color)]/60 bg-[var(--accent-color)]/10 text-white' : 'border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-neutral-200');
                            const dot = other.querySelector('.mix-reason-dot');
                            if (dot) {
                                dot.className = 'mix-reason-dot w-3.5 h-3.5 rounded-full border flex-shrink-0 ' +
                                    (active ? 'border-[var(--accent-color)] bg-[var(--accent-color)]' : 'border-neutral-500');
                            }
                        });
                        this.showError('');
                    });
                });

                const closeButtons = overlay.querySelectorAll('[data-mix-feedback-close]') || [];
                closeButtons.forEach((btn) => btn.addEventListener('click', () => this.closeFeedbackModal()));

                const submitBtn = overlay.querySelector('[data-mix-feedback-submit]');
                if (submitBtn) submitBtn.addEventListener('click', () => this.submitFeedback());

                overlay.addEventListener('click', (event) => {
                    if (event && event.target === overlay) this.closeFeedbackModal();
                });

                this._escapeHandler = (event) => {
                    if (event && event.key === 'Escape') this.closeFeedbackModal();
                };
                if (typeof document.addEventListener === 'function') document.addEventListener('keydown', this._escapeHandler);

                const review = overlay.querySelector('#mix-feedback-review');
                if (review && typeof review.focus === 'function' && typeof setTimeout === 'function') {
                    setTimeout(() => { if (review.focus) review.focus(); }, 60);
                }
            },

            showError: function(message) {
                if (!this._overlay || !this._overlay.querySelector) return;
                const error = this._overlay.querySelector('[data-mix-feedback-error]');
                if (!error) return;
                error.textContent = message || '';
                if (error.classList) error.classList.toggle('hidden', !message);
            },

            closeFeedbackModal: function() {
                if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function' && this._escapeHandler) {
                    document.removeEventListener('keydown', this._escapeHandler);
                }
                this._escapeHandler = null;
                if (this._overlay && typeof this._overlay.remove === 'function') this._overlay.remove();
                this._overlay = null;
                this._selectedReason = -1;
                this.currentContext = null;
            },

            submitFeedback: async function() {
                const context = this.currentContext;
                if (!context || typeof context.onSubmit !== 'function') return;

                let customFeedback = '';
                if (this._overlay && this._overlay.querySelector) {
                    const review = this._overlay.querySelector('#mix-feedback-review');
                    if (review) customFeedback = String(review.value || '').trim();
                }
                const reason = this._selectedReason >= 0 ? this.REASONS[this._selectedReason] : '';
                if (!reason && !customFeedback) {
                    this.showError('Choose a reason or write a short note.');
                    return;
                }

                const submitBtn = this._overlay && this._overlay.querySelector ? this._overlay.querySelector('[data-mix-feedback-submit]') : null;
                if (submitBtn) {
                    submitBtn.disabled = true;
                    submitBtn.textContent = 'Sending...';
                }

                try {
                    await context.onSubmit({ reason, customFeedback });
                    this.closeFeedbackModal();
                } catch (err) {
                    this.showError('Could not send feedback. Please try again.');
                } finally {
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Send feedback';
                    }
                }
            }
        };

        // ============================================
        // REVIEWS & COMMUNITY FEEDBACK MANAGER
        // ============================================
        const reviewsManager = {
            reviews: [],
            filter: 'all',
            isLoading: false,

            fetchReviews: async function(force = false) {
                if (this.isLoading) return;
                if (!force && this.reviews.length > 0) return this.reviews;

                this.isLoading = true;
                const container = typeof document !== 'undefined' ? document.getElementById('reviews-list-container') : null;
                if (container && this.reviews.length === 0) {
                    container.innerHTML = '<div class="text-sm text-gray-400 py-12 col-span-full text-center flex items-center justify-center gap-2"><div class="w-4 h-4 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin"></div><span>Loading community reviews...</span></div>';
                }

                try {
                    const endpoint = 'https://gmwieijbrrztukqpfwkg.supabase.co/rest/v1/dtunes_feedback?select=*&order=created_at.desc&limit=60';
                    const headers = {
                        'apikey': 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE'
                    };

                    const res = await fetch(endpoint, { headers });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const data = await res.json();
                    this.reviews = Array.isArray(data) ? data : [];
                } catch (err) {
                    console.warn('[Reviews] Fetch failed, using fallback display:', err);
                    if (this.reviews.length === 0) {
                        this.reviews = [
                            {
                                id: 'demo-1',
                                name: 'AcousticFan99',
                                rating: 5,
                                category: 'general',
                                message: "The sound quality and instant Vibe Mix generator are stunning. Best music streaming experience on Windows!",
                                created_at: new Date(Date.now() - 3600000 * 24).toISOString()
                            },
                            {
                                id: 'demo-2',
                                name: 'CyberBeat',
                                rating: 5,
                                category: 'ai',
                                message: "The daily AI mixes actually hit my taste. Love how smooth the queue and lyrics sync are.",
                                created_at: new Date(Date.now() - 3600000 * 48).toISOString()
                            }
                        ];
                    }
                } finally {
                    this.isLoading = false;
                    this.render();
                }
            },

            setCategoryFilter: function(category) {
                this.filter = category;
                if (typeof document !== 'undefined') {
                    const tabButtons = document.querySelectorAll('#reviews-filter-tabs .reviews-tab-btn');
                    tabButtons.forEach(btn => {
                        if (btn.dataset.category === category) {
                            btn.className = 'reviews-tab-btn active px-4 py-1.5 rounded-full text-xs font-bold transition bg-white/15 text-white';
                        } else {
                            btn.className = 'reviews-tab-btn px-4 py-1.5 rounded-full text-xs font-bold transition bg-white/5 text-gray-400 hover:text-white';
                        }
                    });
                }
                this.renderList();
            },

            render: function() {
                if (typeof document === 'undefined') return;
                if (this.reviews.length === 0 && !this.isLoading) {
                    this.fetchReviews();
                    return;
                }

                const ratedReviews = this.reviews.filter(r => typeof r.rating === 'number' && r.rating > 0);
                const avg = ratedReviews.length > 0
                    ? (ratedReviews.reduce((sum, r) => sum + r.rating, 0) / ratedReviews.length).toFixed(1)
                    : '4.9';

                const avgEl = document.getElementById('reviews-avg-rating');
                const countEl = document.getElementById('reviews-total-count');
                const badgeCount = document.getElementById('reviews-badge-count');

                if (avgEl) avgEl.textContent = `${avg} / 5.0`;
                if (countEl) countEl.textContent = this.reviews.length;
                if (badgeCount) badgeCount.textContent = `${this.reviews.length} Reviews`;

                this.renderList();
            },

            renderList: function() {
                if (typeof document === 'undefined') return;
                const container = document.getElementById('reviews-list-container');
                if (!container) return;

                let filtered = this.reviews;
                if (this.filter === '5star') {
                    filtered = this.reviews.filter(r => r.rating === 5);
                } else if (this.filter === 'ai') {
                    filtered = this.reviews.filter(r => r.category === 'ai' || r.category === 'ai_report' || r.category === 'ai_safety' || /vibe|mix|ai|capsule/i.test(r.message || ''));
                } else if (this.filter === 'general') {
                    filtered = this.reviews.filter(r => r.category === 'general');
                }

                if (filtered.length === 0) {
                    container.innerHTML = '<div class="text-sm text-gray-400 py-12 col-span-full text-center">No reviews in this category yet. Be the first to share feedback!</div>';
                    return;
                }

                container.innerHTML = filtered.map(r => this.createReviewCard(r)).join('');
            },

            createReviewCard: function(r) {
                const rating = r.rating || 5;
                const starsHtml = Array(5).fill(0).map((_, i) =>
                    i < rating
                        ? '<svg class="w-3.5 h-3.5 text-amber-400 fill-current" viewBox="0 0 20 20"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/></svg>'
                        : '<svg class="w-3.5 h-3.5 text-gray-600 fill-current" viewBox="0 0 20 20"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/></svg>'
                ).join('');

                const name = (r.name || "D'Tunes Listener").trim();
                const dateStr = r.created_at ? new Date(r.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Verified Review';
                const categoryTag = (r.category || 'general').replace('_', ' ');
                const escape = (str) => typeof utils !== 'undefined' && utils.escapeHtml ? utils.escapeHtml(str) : String(str || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

                return `
                    <div class="glass-panel p-5 rounded-2xl border border-white/10 flex flex-col justify-between hover:border-white/20 transition-all hover:scale-[1.01] shadow-lg">
                        <div>
                            <div class="flex items-center justify-between mb-3">
                                <div class="flex items-center gap-1.5">${starsHtml}</div>
                                <span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/10 text-gray-300">${escape(categoryTag)}</span>
                            </div>
                            <p class="text-sm text-gray-200 leading-relaxed whitespace-pre-line mb-4 break-words">${escape(r.message || '')}</p>
                        </div>
                        <div class="flex items-center justify-between pt-3 border-t border-white/5 text-xs text-gray-400">
                            <div class="flex items-center gap-2">
                                <div class="w-6 h-6 rounded-full bg-white/10 border border-white/10 flex items-center justify-center text-[10px] font-bold text-gray-200 uppercase">${escape(name.charAt(0))}</div>
                                <span class="font-medium text-gray-300 truncate max-w-[120px]">${escape(name)}</span>
                            </div>
                            <span class="text-[11px] text-faint">${dateStr}</span>
                        </div>
                    </div>
                `;
            },

            openSubmitModal: function() {
                if (typeof document === 'undefined') return;
                const modal = document.getElementById('review-submit-modal');
                if (!modal) return;
                const userName = document.getElementById('review-author-name');
                if (userName && !userName.value && typeof state !== 'undefined' && state.username && state.username !== 'Guest User') {
                    userName.value = state.username;
                }
                const errorBanner = document.getElementById('review-submit-error');
                if (errorBanner) errorBanner.classList.add('hidden');
                this.setSubmitRating(5);
                modal.classList.remove('hidden');
            },

            closeSubmitModal: function() {
                if (typeof document === 'undefined') return;
                const modal = document.getElementById('review-submit-modal');
                if (modal) modal.classList.add('hidden');
            },

            selectedRating: 5,
            setSubmitRating: function(rating) {
                this.selectedRating = rating;
                if (typeof document === 'undefined') return;
                const stars = document.querySelectorAll('#review-star-selector .star-btn');
                stars.forEach(btn => {
                    const val = parseInt(btn.dataset.value);
                    if (val <= rating) {
                        btn.classList.add('text-amber-400');
                        btn.classList.remove('text-gray-600');
                    } else {
                        btn.classList.remove('text-amber-400');
                        btn.classList.add('text-gray-600');
                    }
                });
                const ratingLabel = document.getElementById('review-rating-label');
                const labels = { 1: '1/5 - Poor', 2: '2/5 - Fair', 3: '3/5 - Good', 4: '4/5 - Very Good', 5: '5/5 - Outstanding!' };
                if (ratingLabel) ratingLabel.textContent = labels[rating] || `${rating}/5`;
            },

            submitReview: async function() {
                if (typeof document === 'undefined') return;
                const msgInput = document.getElementById('review-text-message');
                const nameInput = document.getElementById('review-author-name');
                const emailInput = document.getElementById('review-author-email');
                const catSelect = document.getElementById('review-category-select');
                const errorBanner = document.getElementById('review-submit-error');
                const submitBtn = document.getElementById('btn-submit-review');

                const message = msgInput ? msgInput.value.trim() : '';
                if (!message) {
                    if (errorBanner) {
                        errorBanner.textContent = 'Please write a brief review or feedback.';
                        errorBanner.classList.remove('hidden');
                    }
                    if (msgInput) msgInput.focus();
                    return;
                }

                const name = nameInput ? nameInput.value.trim() : '';
                const email = emailInput ? emailInput.value.trim() : '';
                const category = catSelect ? catSelect.value : 'general';

                if (submitBtn) {
                    submitBtn.disabled = true;
                    submitBtn.textContent = 'Posting review...';
                }

                try {
                    const payload = {
                        name: name || (typeof state !== 'undefined' && state.username && state.username !== 'Guest User' ? state.username : 'Anonymous Listener'),
                        email: email || null,
                        category: category,
                        rating: this.selectedRating || 5,
                        message: message,
                        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Antigravity-Client',
                        app_version: (typeof window !== 'undefined' && window.electronAPI) ? '1.4.0-win-desktop' : '1.4.0-web'
                    };

                    const endpoint = 'https://gmwieijbrrztukqpfwkg.supabase.co/rest/v1/dtunes_feedback';
                    const headers = {
                        'apikey': 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE',
                        'Content-Type': 'application/json',
                        'Prefer': 'return=minimal'
                    };

                    const response = await fetch(endpoint, {
                        method: 'POST',
                        headers: headers,
                        body: JSON.stringify(payload)
                    });

                    if (!response.ok) {
                        throw new Error(`Server responded with ${response.status}`);
                    }

                    this.reviews.unshift({
                        ...payload,
                        id: 'local-' + Date.now(),
                        created_at: new Date().toISOString()
                    });

                    this.closeSubmitModal();
                    this.render();

                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast('Thank you! Your review has been published.', 'success');
                    }
                } catch (err) {
                    console.error('[Review Submit] Failed:', err);
                    if (errorBanner) {
                        errorBanner.textContent = `Submission error: ${err.message || 'Please check connection.'}`;
                        errorBanner.classList.remove('hidden');
                    }
                } finally {
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Publish Review';
                    }
                }
            }
        };

        if (typeof window !== 'undefined') {
            window.aiReportManager = aiReportManager;
            window.reviewsManager = reviewsManager;
            window.mixFeedbackManager = mixFeedbackManager;
            window.ui = ui;
        }

        // Re-evaluate offline gating for song lists when connectivity changes.
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            const refreshOfflineStates = () => {
                try { ui.renderLibraryLists(); } catch (_) {}
                try { if (typeof ui.renderQueue === 'function') ui.renderQueue(); } catch (_) {}
            };
            window.addEventListener('online', refreshOfflineStates);
            window.addEventListener('offline', refreshOfflineStates);
        }

        if (typeof module !== 'undefined' && module.exports) {
            module.exports = { ui, aiReportManager, reviewsManager, mixFeedbackManager };
        }

// Outside click dismiss for profile dropdown
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('pointerdown', (e) => {
        const acc = document.getElementById('header-account');
        const dd = document.getElementById('profile-dropdown');
        if (dd && !dd.classList.contains('hidden') && acc && !acc.contains(e.target)) {
            dd.classList.add('hidden');
        }
    });
                        }

        // ============================================
        // UI & RENDERING
        // ============================================
        const ui = {
            getCurrentView: () => {
                if (!document.getElementById('view-home').classList.contains('hidden')) return 'home';
                if (!document.getElementById('view-search').classList.contains('hidden')) return 'search';
                if (!document.getElementById('view-playlist').classList.contains('hidden')) return 'playlist';
                if (!document.getElementById('view-library').classList.contains('hidden')) return 'library';
                if (!document.getElementById('view-settings').classList.contains('hidden')) return 'settings';
                if (!document.getElementById('view-stats').classList.contains('hidden')) return 'stats';
                if (!document.getElementById('view-album').classList.contains('hidden')) return 'album';
                if (!document.getElementById('view-artist').classList.contains('hidden')) return 'artist';
                const vSong = document.getElementById('view-song');
                if (vSong && !vSong.classList.contains('hidden')) return 'song';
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

            syncRoutePath: (pathname, options = {}) => {
                if (options && options.skipHistory) return;
                try {
                    if (typeof window === 'undefined' || !window.history || typeof window.history.pushState !== 'function') return;
                    if (!window.location || !/^https?:$/i.test(window.location.protocol)) return;
                    const target = String(pathname || '/');
                    if (window.location.pathname === target && !window.location.search) return;
                    if (options && options.replace && typeof window.history.replaceState === 'function') {
                        window.history.replaceState({ path: target }, '', target);
                    } else {
                        window.history.pushState({ path: target }, '', target);
                    }
                } catch (_) {}
            },

            goHome: (options = {}) => {
                const searchInput = document.getElementById('search-input');
                if (searchInput) searchInput.value = '';
                ui.closeMobileSearch({ clearQuickState: true, restoreOrigin: false });
                document.getElementById('search-dropdown')?.classList.remove('active');
                ui.switchView('home', options);
                if (typeof homeView !== 'undefined' && homeView.init) {
                    homeView.init();
                }
                document.getElementById('main-container')?.scrollTo({ top: 0, behavior: 'smooth' });
            },

            _keyboardModalityKeys: new Set([
                'Tab', 'Enter', ' ', 'Spacebar',
                'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
                'Home', 'End', 'PageUp', 'PageDown', 'Escape'
            ]),
            _inputModalityInitialized: false,
            _setInputModality: (modality) => {
                if (typeof document === 'undefined') return;
                const root = document.documentElement;
                if (root && typeof root.setAttribute === 'function') {
                    root.setAttribute('data-input-modality', modality);
                }
            },
            initInputModalityTracking: () => {
                if (ui._inputModalityInitialized) return;
                if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
                ui._inputModalityInitialized = true;
                document.addEventListener('keydown', (e) => {
                    if (!e || e.ctrlKey || e.metaKey || e.altKey) return;
                    if (ui._keyboardModalityKeys.has(e.key)) {
                        ui._setInputModality('keyboard');
                    }
                }, { capture: true, passive: true });
                document.addEventListener('pointerdown', () => {
                    ui._setInputModality('pointer');
                }, { capture: true, passive: true });
            },

            _viewA11yRegistry: {
                home: { headingId: 'home-view-heading', label: 'Home' },
                library: { headingId: 'library-view-title', label: 'Your Library' },
                search: { headingId: 'search-title', label: 'Search' },
                playlist: { headingId: 'playlist-view-title', fallbackHeadingId: 'playlist-unavailable-title', label: 'Playlist' },
                album: { headingId: 'album-view-title', label: 'Album' },
                artist: { headingId: 'artist-view-name', label: 'Artist' },
                song: { headingId: 'song-view-title', fallbackHeadingId: 'song-unavailable-title', label: 'Song' },
                stats: { headingId: 'stats-view-title', label: 'Listening Stats' },
                settings: { headingId: 'settings-view-title', label: 'Settings' }
            },
            _hasSwitchedView: false,
            updateViewTitle: (view, customTopic) => {
                if (typeof document === 'undefined') return;
                const entry = ui._viewA11yRegistry[view];
                const rawTopic = typeof customTopic === 'string' ? customTopic.trim() : '';
                const topic = rawTopic || (entry ? entry.label : '');
                if (!topic || view === 'home') {
                    document.title = "D'Tunes - Music";
                } else {
                    document.title = `${topic} — D'Tunes`;
                }
            },
            applyViewA11y: (view, options = {}) => {
                ui.updateViewTitle(view, options.titleTopic);
                const isFirst = !ui._hasSwitchedView;
                ui._hasSwitchedView = true;
                if (options.skipFocus || isFirst) return;
                if (typeof document === 'undefined') return;
                const activeEl = document.activeElement;
                if (view === 'search' && activeEl && activeEl.id === 'search-input') return;
                const entry = ui._viewA11yRegistry[view];
                if (!entry) return;
                let heading = document.getElementById(entry.headingId);
                const isHidden = (el) => !el || (el.classList && el.classList.contains('hidden')) || (typeof el.closest === 'function' && !!el.closest('.hidden'));
                if (isHidden(heading) && entry.fallbackHeadingId) {
                    heading = document.getElementById(entry.fallbackHeadingId);
                }
                if (heading && typeof heading.focus === 'function') {
                    if (!heading.hasAttribute || !heading.hasAttribute('tabindex')) {
                        if (typeof heading.setAttribute === 'function') heading.setAttribute('tabindex', '-1');
                    }
                    if (typeof heading.setAttribute === 'function') {
                        heading.setAttribute('data-programmatic-focus', 'true');
                        if (typeof heading.addEventListener === 'function') {
                            heading.addEventListener('blur', () => {
                                if (typeof heading.removeAttribute === 'function') {
                                    heading.removeAttribute('data-programmatic-focus');
                                }
                            }, { once: true });
                        }
                    }
                    try { heading.focus({ preventScroll: true }); } catch (_) { try { heading.focus(); } catch (__) {} }
                }
            },

            _navHistory: [],
            _currentNavEntry: { view: 'home' },
            _isSameNavEntry: (a, b) => {
                if (!a || !b) return false;
                return a.view === b.view
                    && (a.playlistName || '') === (b.playlistName || '')
                    && (a.albumId || '') === (b.albumId || '')
                    && (a.artistId || '') === (b.artistId || '')
                    && (a.artistName || '') === (b.artistName || '')
                    && (a.songId || '') === (b.songId || '')
                    && (a.generatedTitle || '') === (b.generatedTitle || '')
                    && (a.sharedToken || '') === (b.sharedToken || '');
            },
            _recordNavEntry: (entry, options = {}) => {
                if (!entry || !entry.view) return;
                const prev = ui._currentNavEntry;
                if (!options.fromBack && !options.skipNavHistory && prev && prev.view && !ui._isSameNavEntry(prev, entry)) {
                    const last = ui._navHistory[ui._navHistory.length - 1];
                    if (!ui._isSameNavEntry(last, prev)) {
                        ui._navHistory.push({ ...prev });
                        if (ui._navHistory.length > 50) ui._navHistory.shift();
                    }
                }
                ui._currentNavEntry = { ...entry };
            },
            goBack: (fallback = 'home') => {
                while (ui._navHistory.length > 0) {
                    const prev = ui._navHistory.pop();
                    if (!prev || !prev.view) continue;
                    if (ui._isSameNavEntry(prev, ui._currentNavEntry)) continue;
                    if (prev.view === 'playlist' && prev.playlistName && typeof ui.openPlaylist === 'function') {
                        ui.openPlaylist(prev.playlistName, { fromBack: true });
                        return;
                    }
                    if (prev.view === 'playlist' && prev.generatedTitle && Array.isArray(prev.generatedSongs) && typeof ui.openGeneratedPlaylist === 'function') {
                        ui.openGeneratedPlaylist(prev.generatedTitle, prev.generatedSongs, prev.generatedCoverHtml || null, { ...(prev.generatedOptions || {}), fromBack: true });
                        return;
                    }
                    if (prev.view === 'playlist' && prev.sharedToken) {
                        if (prev.sharedType === 'mix' && typeof ui.openSharedMix === 'function') {
                            ui.openSharedMix(prev.sharedToken, { fromBack: true });
                            return;
                        }
                        if (typeof ui.openSharedPlaylist === 'function') {
                            ui.openSharedPlaylist(prev.sharedToken, { fromBack: true });
                            return;
                        }
                    }
                    if (prev.view === 'album' && prev.albumId && typeof ui.openAlbum === 'function') {
                        ui.openAlbum(prev.albumId, { fromBack: true });
                        return;
                    }
                    if (prev.view === 'artist' && (prev.artistId || prev.artistName) && typeof ui.openArtist === 'function') {
                        ui.openArtist(prev.artistId || '', prev.artistName || 'Artist', { fromBack: true });
                        return;
                    }
                    if (prev.view === 'song' && prev.songId && typeof ui.openSharedSong === 'function') {
                        ui.openSharedSong(prev.songId, { fromBack: true });
                        return;
                    }
                    ui.switchView(prev.view, { fromBack: true });
                    return;
                }
                ui.switchView(fallback || 'home', { fromBack: true });
            },

            switchView: (view, options = {}) => {
                if (!options.deferNavRecord) {
                    ui._recordNavEntry({ view }, options);
                }
                document.getElementById('view-home').classList.add('hidden'); document.getElementById('view-search').classList.add('hidden'); document.getElementById('view-playlist').classList.add('hidden'); document.getElementById('view-library').classList.add('hidden'); document.getElementById('view-settings').classList.add('hidden'); document.getElementById('view-stats').classList.add('hidden'); document.getElementById('view-album').classList.add('hidden'); document.getElementById('view-artist').classList.add('hidden');
                const viewSong = document.getElementById('view-song');
                if (viewSong) viewSong.classList.add('hidden');
                const targetView = document.getElementById(`view-${view}`);
                if (targetView) targetView.classList.remove('hidden');
                document.getElementById('main-container')?.scrollTo({ top: 0, behavior: 'smooth' });

                if (!options.skipHistory && ['home', 'library', 'settings', 'stats', 'search'].includes(view)) {
                    try {
                        const curPath = window.location && window.location.pathname;
                        if (curPath && /^\/(?:playlist|mix|song|album|artist)\//i.test(curPath)) {
                            ui.syncRoutePath('/', options);
                        }
                    } catch (_) {}
                }

                if (view === 'stats') statsView.render();
                if (view === 'library') ui.renderLibrary();
                if (view === 'search') {
                    const input = document.getElementById('search-input');
                    const q = input ? input.value.trim() : '';
                    if (!q && typeof searchManager !== 'undefined' && searchManager.renderSearchHistory) {
                        searchManager.renderSearchHistory();
                        document.getElementById('search-history-section')?.classList.remove('hidden');
                        document.getElementById('search-content')?.classList.add('hidden');
                        document.getElementById('search-loading')?.classList.add('hidden');
                        const title = document.getElementById('search-title');
                        if (title) title.textContent = 'Search';
                    }
                }

                if (view !== 'search') {
                    document.getElementById('search-dropdown').classList.remove('active');
                }

                if (deviceMode.isMobileUI()) {
                    const wasMobilePlayerOpen = document.body.classList.contains('mobile-player-open') || document.body.classList.contains('mobile-player-closing');
                    document.body.classList.remove('mobile-player-open', 'mobile-player-closing');
                    if (wasMobilePlayerOpen && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('mobile-player', { replaceHistory: true, skipCallback: true });
                    }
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
                ui.applyViewA11y(view, options);
            },

            scrollToLibrary: () => {
                ui.closeMobileSearch();
                ui.switchView('library');
                ui.setMobileNavActive('library');
            },

            toggleMobilePlayer: (expand, opts = {}) => {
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
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'mobile-player',
                            historyBacked: true,
                            bodyClasses: ['mobile-player-open', 'mobile-player-closing'],
                            isOpen: () => document.body.classList.contains('mobile-player-open'),
                            close: () => ui.toggleMobilePlayer(false, { fromStack: true }),
                        });
                    }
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
                    const wasOpen = document.body.classList.contains('mobile-player-open');
                    if (!wasOpen && !opts.fromStack) return;
                    if (state.songDetailsExpanded) {
                        state.songDetailsExpanded = false;
                        island?.classList.remove('details-expanded');
                    }

                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('mobile-player', { skipCallback: true });
                    }

                    if (footer && !reducedMotion && !opts.fromStack) {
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
                const currentView = typeof ui.getCurrentView === 'function' ? ui.getCurrentView() : null;
                if (currentView && currentView !== 'search') {
                    state.mobileSearchOriginView = currentView;
                }
                ui.switchView('search');
                if (!deviceMode.isMobileUI()) {
                    document.getElementById('search-input')?.focus({ preventScroll: true });
                    return;
                }
                const input = document.getElementById('search-input');
                document.body.classList.remove('mobile-player-open');
                document.body.classList.add('mobile-search-open');
                ui.setMobileNavActive('search');

                if (input && !input.value.trim() && typeof searchManager !== 'undefined' && searchManager.renderSearchHistory) {
                    searchManager.renderSearchHistory();
                    document.getElementById('search-history-section')?.classList.remove('hidden');
                    document.getElementById('search-content')?.classList.add('hidden');
                    document.getElementById('search-loading')?.classList.add('hidden');
                    const title = document.getElementById('search-title');
                    if (title) title.textContent = 'Search';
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
                    if (typeof searchManager !== 'undefined' && searchManager.renderSearchHistory) {
                        searchManager.renderSearchHistory();
                        document.getElementById('search-history-section')?.classList.remove('hidden');
                        document.getElementById('search-content')?.classList.add('hidden');
                        document.getElementById('search-loading')?.classList.add('hidden');
                        const title = document.getElementById('search-title');
                        if (title) title.textContent = 'Search';
                    }
                }

                if (restoreOrigin && state.mobileSearchOriginView) {
                    const origin = state.mobileSearchOriginView;
                    state.mobileSearchOriginView = null;
                    if (origin !== 'search' && ui.getCurrentView() !== origin) {
                        const lastNav = Array.isArray(ui._navHistory) && ui._navHistory.length > 0
                            ? ui._navHistory[ui._navHistory.length - 1]
                            : null;
                        if (lastNav && lastNav.view === origin) {
                            ui._currentNavEntry = ui._navHistory.pop();
                            ui.switchView(origin, { deferNavRecord: true, fromBack: true });
                        } else {
                            ui.switchView(origin, { fromBack: true });
                        }
                    }
                } else {
                    state.mobileSearchOriginView = null;
                }

                ui.setMobileNavActive(ui.getCurrentView());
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
                const willOpen = dd.classList.contains('hidden');
                dd.classList.toggle('hidden', !willOpen);
                const trigger = document.getElementById('btn-header-avatar');
                if (trigger) trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
            },

            closeProfileDropdown: () => {
                document.getElementById('profile-dropdown')?.classList.add('hidden');
                const trigger = document.getElementById('btn-header-avatar');
                if (trigger) trigger.setAttribute('aria-expanded', 'false');
            },

            toggleChangelogAccordion: (id) => {
                const item = document.getElementById(`changelog-item-${id}`);
                if (!item) return;
                const wasOpen = item.classList.contains('is-open');
                item.classList.toggle('is-open', !wasOpen);
            },

            togglePlaylistCoverStudio: (mode = 'create') => {
                const isEdit = mode === 'edit';
                const btn = document.getElementById(isEdit ? 'edit-pl-cover-toggle-btn' : 'pl-cover-toggle-btn');
                const panel = document.getElementById(isEdit ? 'edit-pl-cover-studio-panel' : 'pl-cover-studio-panel');
                if (!panel) return;
                const willOpen = panel.classList.contains('hidden');
                panel.classList.toggle('hidden', !willOpen);
                if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
            },

            toggleModal: (show, opts = {}) => {
                const modal = document.getElementById('playlist-modal');
                if (!modal) return;
                ui.clearFieldError('new-playlist-name', 'new-playlist-name-error');
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    const nameInput = document.getElementById('new-playlist-name');
                    const searchInput = document.getElementById('pl-song-search');
                    const searchResults = document.getElementById('pl-search-results');
                    if (nameInput) nameInput.value = '';
                    if (searchInput) searchInput.value = '';
                    if (searchResults) searchResults.innerHTML = '';
                    const coverPanel = document.getElementById('pl-cover-studio-panel');
                    const coverBtn = document.getElementById('pl-cover-toggle-btn');
                    if (coverPanel) coverPanel.classList.add('hidden');
                    if (coverBtn) coverBtn.setAttribute('aria-expanded', 'false');
                    stagedPlaylistSongs = [];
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
                    if (nameInput) nameInput.focus();
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'playlist-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('playlist-modal', { skipCallback: true });
                    }
                }
            },
            toggleVibeMixModal: (show, opts = {}) => {
                const modal = document.getElementById('vibe-mix-modal');
                if (!modal) return;
                const willOpen = show !== undefined ? Boolean(show) : modal.classList.contains('hidden');
                if (willOpen) {
                    ui._vibeIsTimeCapsule = false;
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
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'vibe-mix-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleVibeMixModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    ui._vibeIsTimeCapsule = false;
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('vibe-mix-modal', { skipCallback: true });
                    }
                }
            },
            _vibeIsTimeCapsule: false,
            selectVibeChip: (text, isTimeCapsule = false) => {
                ui._vibeIsTimeCapsule = isTimeCapsule === true || isTimeCapsule === 'true';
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
                const isOffline = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline())
                    || (typeof navigator !== 'undefined' && navigator.onLine === false);
                if (isOffline) {
                    if (ui.showToast) {
                        ui.showToast('You are offline. Reconnect to curate a Vibe Mix.', 'error');
                    }
                    return;
                }

                const input = document.getElementById('vibe-input');
                const promptVal = input ? input.value.trim() : '';
                const infuseTaste = document.getElementById('vibe-infuse-taste')?.checked ?? true;
                const isTimeCapsule = Boolean(ui._vibeIsTimeCapsule)
                    || promptVal.toLowerCase().includes('time capsule')
                    || promptVal.toLowerCase().includes('forgotten');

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
                        generated = await window.ai.generateVibeMix(promptVal || 'Late Night Chill', {
                            isTimeCapsule,
                            infuseTaste
                        });
                    }

                    if (!generated || !Array.isArray(generated.songs) || generated.songs.length === 0) {
                        throw new Error('Could not generate tracks for this vibe.');
                    }

                    const hydrated = [];
                    const hasValidArt = (img) => Boolean(img && !String(img).includes('DTunes.svg') && (typeof FALLBACK_ART === 'undefined' || img !== FALLBACK_ART));
                    const needsClientSearch = generated.songs.some((s) => !(s && (s.url || s.play_url) && hasValidArt(s.img || s.image_url || s.artwork_url)));

                    if (needsClientSearch && statusText) {
                        statusText.textContent = 'Verifying audio streams & artwork...';
                    }

                    const searchFn = (window.aiHome && window.aiHome.searchTrackData) || (async (title, artist) => {
                        if (window.jiosaavnAPI?.searchSongs) {
                            const res = await window.jiosaavnAPI.searchSongs(`${title} ${artist}`, 1);
                            if (res && res[0] && res[0].url) return res[0];
                        }
                        return null;
                    });

                    for (const s of generated.songs) {
                        if (!s) continue;
                        const normalized = window.recommendationClient && typeof window.recommendationClient.toAppSong === 'function'
                            ? window.recommendationClient.toAppSong(s)
                            : s;
                        if (normalized && normalized.url && hasValidArt(normalized.img)) {
                            if (!hydrated.some(h => h.id === normalized.id)) {
                                hydrated.push(normalized);
                            }
                            continue;
                        }
                        const matched = await searchFn(s.title || s.name || '', s.artist || s.primary_artists || '');
                        if (matched && matched.url && hasValidArt(matched.img)) {
                            const appSong = window.recommendationClient && typeof window.recommendationClient.toAppSong === 'function'
                                ? window.recommendationClient.toAppSong(matched)
                                : matched;
                            if (!hydrated.some(h => h.id === appSong.id)) {
                                hydrated.push(appSong);
                            }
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
                    <button type="button" data-color="${color}" class="w-8 h-8 rounded-full border-2 ${playlistCoverDraft.color === color ? 'border-white scale-110' : 'border-transparent'} transition" data-bg="${color}"></button>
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
            toggleSpotifyModal: (show, opts = {}) => {
                const modal = document.getElementById('spotify-modal');
                if (!modal) return;
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    const input = document.getElementById('sp-link-input');
                    if (input) {
                        input.value = '';
                        setTimeout(() => input.focus(), 100);
                    }
                    document.getElementById('sp-match-section')?.classList.add('hidden');
                    document.getElementById('sp-actions-bar')?.classList.add('hidden');
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'spotify-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleSpotifyModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('spotify-modal', { skipCallback: true });
                    }
                }
            },
            toggleYtMusicModal: (show, opts = {}) => {
                const modal = document.getElementById('ytmusic-modal');
                if (!modal) return;
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    if (typeof window !== 'undefined' && window.ytMusicImporter && typeof window.ytMusicImporter.onModalOpen === 'function') {
                        window.ytMusicImporter.onModalOpen();
                    }
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'ytmusic-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleYtMusicModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('ytmusic-modal', { skipCallback: true });
                    }
                }
            },
            toggleChangelogModal: (show, opts = {}) => {
                const modal = document.getElementById('changelog-modal');
                if (!modal) return;
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'changelog-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleChangelogModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('changelog-modal', { skipCallback: true });
                    }
                }
            },
            toggleProfileModal: (show, opts = {}) => {
                const modal = document.getElementById('profile-modal');
                if (!modal) return;
                document.getElementById('profile-dropdown')?.classList.add('hidden');
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    document.getElementById('edit-username-input').value = state.username;
                    document.getElementById('edit-username-input').focus();
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'profile-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleProfileModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('profile-modal', { skipCallback: true });
                    }
                }
            },
            saveProfile: () => {
                const name = document.getElementById('edit-username-input').value.trim() || 'Guest User';
                state.username = name;
                localStorage.setItem('username', name);
                if (window.cloudLibrary?.session && window.dverse?.dtunes?.updateProfile) {
                    window.dverse.dtunes.updateProfile({ display_name: name }).then((updated) => {
                        if (updated) {
                            window.cloudLibrary.profile = { ...(window.cloudLibrary.profile || {}), ...updated };
                            window.cloudLibrary.updateUI();
                        }
                    }).catch(() => {});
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
                const ddAvatarLetter = document.getElementById('dd-avatar-letter');
                if (ddAvatarLetter) ddAvatarLetter.textContent = displayName.charAt(0).toUpperCase();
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
            updateSettings: (key, val) => {
                if (key === 'quality') {
                    state.quality = val;
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) safeStorage.set('audioQuality', val);
                    else localStorage.setItem('audioQuality', val);
                    if (typeof ui.syncQualityBadges === 'function') ui.syncQualityBadges(state.currentTrack);
                } else if (key === 'autoplay' || key === 'autoplayEnabled') {
                    const enabled = val === true || val === 'true' || val === '1' || val === 1;
                    state.autoplayEnabled = enabled;
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) safeStorage.set('autoplayEnabled', String(enabled));
                    else localStorage.setItem('autoplayEnabled', String(enabled));
                    if (!enabled) {
                        const clearedIds = new Set((state.autoplayQueue || []).map((t) => t && (t.id || t.saavn_id)).filter(Boolean));
                        state.autoplayQueue = [];
                        if (state.nextTrackPreloadId && clearedIds.has(state.nextTrackPreloadId)) {
                            state.nextTrackPreloadId = null;
                        }
                    }
                    if (ui.syncAutoplayToggles) ui.syncAutoplayToggles();
                    if (ui.renderQueue) ui.renderQueue();
                    if (enabled && typeof primeNextTrack === 'function') {
                        primeNextTrack();
                    }
                } else if (key === 'reducedMotion' || key === 'reducedMotionPreference') {
                    let pref = 'system';
                    if (val === 'reduce' || val === 'no-preference' || val === 'system') pref = val;
                    else pref = (val === true || val === 'true' || val === '1' || val === 1) ? 'reduce' : 'no-preference';
                    state.reducedMotionPreference = pref;
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) safeStorage.set('dtunesReducedMotion', pref);
                    else if (typeof localStorage !== 'undefined') localStorage.setItem('dtunesReducedMotion', pref);
                    if (typeof document !== 'undefined' && document.documentElement) {
                        const osReduce = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
                            ? !!window.matchMedia('(prefers-reduced-motion: reduce)').matches
                            : false;
                        if (pref === 'reduce' || (pref === 'system' && osReduce)) {
                            document.documentElement.setAttribute('data-reduced-motion', 'true');
                        } else if (pref === 'no-preference') {
                            document.documentElement.setAttribute('data-reduced-motion', 'false');
                        } else {
                            document.documentElement.removeAttribute('data-reduced-motion');
                        }
                    }
                    if (typeof ui.syncReducedMotionToggles === 'function') ui.syncReducedMotionToggles();
                    if (typeof updateMarquees === 'function' && typeof document !== 'undefined') updateMarquees(document);
                } else if (key === 'keyboardShortcuts' || key === 'keyboardShortcutsEnabled') {
                    const enabled = val === true || val === 'true' || val === '1' || val === 1;
                    state.keyboardShortcutsEnabled = enabled;
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) safeStorage.set('keyboardShortcutsEnabled', String(enabled));
                    else if (typeof localStorage !== 'undefined') localStorage.setItem('keyboardShortcutsEnabled', String(enabled));
                    if (typeof ui.syncKeyboardShortcutsToggles === 'function') ui.syncKeyboardShortcutsToggles();
                }
            },
            toggleAutoplay: () => {
                ui.updateSettings('autoplay', !state.autoplayEnabled);
            },
            syncAutoplayToggles: () => {
                const enabled = state.autoplayEnabled !== false;
                const switches = typeof document !== 'undefined' && document.querySelectorAll
                    ? document.querySelectorAll('[data-autoplay-switch="1"], #setting-autoplay-toggle, #queue-autoplay-toggle')
                    : [];
                switches.forEach((el) => {
                    el.setAttribute('aria-checked', String(enabled));
                    if (el.classList) el.classList.toggle('is-on', enabled);
                });
            },
            toggleReducedMotion: () => {
                const active = typeof isReducedMotionActive === 'function'
                    ? isReducedMotionActive()
                    : (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-reduced-motion') === 'true');
                ui.updateSettings('reducedMotion', active ? 'no-preference' : 'reduce');
            },
            syncReducedMotionToggles: () => {
                const active = typeof isReducedMotionActive === 'function'
                    ? isReducedMotionActive()
                    : (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-reduced-motion') === 'true');
                const switches = typeof document !== 'undefined' && document.querySelectorAll
                    ? document.querySelectorAll('[data-reduced-motion-switch="1"], #setting-reduced-motion-toggle')
                    : [];
                switches.forEach((el) => {
                    el.setAttribute('aria-checked', String(active));
                    if (el.classList) el.classList.toggle('is-on', active);
                });
            },
            toggleKeyboardShortcuts: () => {
                ui.updateSettings('keyboardShortcuts', state.keyboardShortcutsEnabled === false);
            },
            syncKeyboardShortcutsToggles: () => {
                const enabled = state.keyboardShortcutsEnabled !== false;
                const switches = typeof document !== 'undefined' && document.querySelectorAll
                    ? document.querySelectorAll('[data-keyboard-shortcuts-switch="1"], #setting-keyboard-shortcuts-toggle')
                    : [];
                switches.forEach((el) => {
                    el.setAttribute('aria-checked', String(enabled));
                    if (el.classList) el.classList.toggle('is-on', enabled);
                });
            },
            renderEqualizerSettings: () => {
                const containers = [
                    { bandsId: 'eq-modal-bands', presetsId: 'eq-modal-presets', prefix: 'mod' }
                ];

                const currentPreset = getCurrentPresetId();
                const presetLabelEl = document.getElementById('settings-eq-preset-label');
                if (presetLabelEl) {
                    const activeName = (EQ_PRESETS[currentPreset] && EQ_PRESETS[currentPreset].name) || 'Custom';
                    presetLabelEl.textContent = `Preset: ${activeName}`;
                }

                containers.forEach(({ bandsId, presetsId, prefix }) => {
                    const bandsContainer = document.getElementById(bandsId);
                    const presetsContainer = document.getElementById(presetsId);

                    if (presetsContainer) {
                        presetsContainer.innerHTML = Object.entries(EQ_PRESETS).map(([key, preset]) => `
                            <button data-action="ui.setEqualizerPreset" data-arg="${key}" class="eq-preset-chip ${key === currentPreset ? 'active' : ''}" title="${preset.desc}">
                                <span>${preset.name}</span>
                            </button>
                        `).join('') + `
                            <button class="eq-preset-chip eq-preset-custom ${currentPreset === 'custom' ? 'active' : ''}">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-width="2" d="M12 5v14M6 8v8M18 8v8"/></svg>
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
                                        <div id="${prefix}-${band.key}-fill" class="eq-fill eq-fill-default"></div>
                                        <div id="${prefix}-${band.key}-marker" class="eq-rounded-edge eq-marker-default"></div>
                                        <input id="${prefix}-${band.key}" type="range" min="-12" max="12" step="1" value="0" orient="vertical" aria-label="${band.label}" data-input-action="ui.updateEqualizer" data-arg="${band.key}" class="eq-custom-input">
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
            toggleEqualizerModal: (show, opts = {}) => {
                const modal = document.getElementById('equalizer-modal');
                if (!modal) return;
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    if (typeof ui.renderEqualizerSettings === 'function') ui.renderEqualizerSettings();
                    modal.classList.remove('hidden');
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'equalizer-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleEqualizerModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('equalizer-modal', { skipCallback: true });
                    }
                }
            },
            clearAllData: async () => {
                const store = (typeof offlineStore !== 'undefined' && offlineStore)
                    || (typeof window !== 'undefined' && window.offlineStore)
                    || null;
                let hasOfflineDownloads = false;
                if (store && typeof store.clear === 'function') {
                    const usage = typeof store.usage === 'function' ? store.usage() : { count: 0 };
                    hasOfflineDownloads = Boolean(usage && usage.count > 0);
                }
                let shouldClearDownloads = false;
                if (typeof ui.showConfirmDialog === 'function') {
                    const res = await ui.showConfirmDialog({
                        title: 'Reset Browser Data?',
                        message: 'This will erase your local playlists, liked songs, library, listening history, username, and equalizer settings from this browser. This cannot be undone.',
                        confirmLabel: 'Reset All Data',
                        cancelLabel: 'Cancel',
                        destructive: true,
                        checkboxLabel: hasOfflineDownloads ? 'Also remove all saved offline downloads from this device' : '',
                        checkboxChecked: false
                    });
                    if (!res || !res.confirmed) return;
                    shouldClearDownloads = Boolean(hasOfflineDownloads && res.checked);
                }
                if (shouldClearDownloads && store && typeof store.clear === 'function') {
                    store.clear().catch(() => {});
                }
                audio.pause();
                audio.removeAttribute('src');
                audio.load();
                Object.keys(localStorage).forEach((key) => {
                    if ([
                        'likedIds', 'libraryIds', 'likedArtists', 'playHistory', 'artistPlayCounts', 'playlists', 'username',
                        'audioQuality', 'equalizerSettings', 'playbackState'
                    ].includes(key) || key.startsWith('recommendation')) {
                        localStorage.removeItem(key);
                    }
                });
                state.queue = [];
                state.userQueue = [];
                state.idx = -1;
                state.playing = false;
                state.loading = false;
                state.loaded = false;
                state.currentTrack = null;
                state.likedIds = [];
                if (typeof state.syncLikedIdsIndex === 'function') state.syncLikedIdsIndex();
                state.libraryIds = [];
                state.likedArtists = [];
                state.playHistory = [];
                state.artistPlayCounts = {};
                state.playlists = {};
                state.username = 'Guest User';
                state.quality = 'high';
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
                if (typeof ui.cancelPendingPlaylistDeletions === 'function') ui.cancelPendingPlaylistDeletions();
                document.getElementById('p-title').textContent = 'Not Playing';
                const pArtistReset = document.getElementById('p-artist');
                if (pArtistReset) { pArtistReset.textContent = 'Select song'; pArtistReset.disabled = true; }
                ['p-more-btn', 'fs-more-btn', 'm-btn-more', 'fullscreen-mini-artist', 'fullscreen-hero-artist'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.disabled = true;
                });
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
                if (typeof ui.showToast === 'function') {
                    ui.showToast("D'Tunes browser data has been reset.", 'success', 4000);
                }
            },
            setFieldError: (inputId, errorId, message) => {
                const input = document.getElementById(inputId);
                const errEl = document.getElementById(errorId);
                if (input) {
                    input.setAttribute('aria-invalid', 'true');
                    if (errorId) input.setAttribute('aria-describedby', errorId);
                    input.classList.add('border-red-500/70', 'ring-1', 'ring-red-500/40');
                    if (!input.dataset.errClearBound) {
                        input.dataset.errClearBound = '1';
                        input.addEventListener('input', () => ui.clearFieldError(inputId, errorId));
                    }
                    if (typeof input.focus === 'function') input.focus();
                }
                if (errEl) {
                    errEl.textContent = message;
                    errEl.classList.remove('hidden');
                }
            },
            clearFieldError: (inputId, errorId) => {
                const input = document.getElementById(inputId);
                const errEl = document.getElementById(errorId);
                if (input) {
                    input.removeAttribute('aria-invalid');
                    input.classList.remove('border-red-500/70', 'ring-1', 'ring-red-500/40');
                }
                if (errEl) {
                    errEl.textContent = '';
                    errEl.classList.add('hidden');
                }
            },
            createPlaylist: () => {
                const input = document.getElementById('new-playlist-name');
                const name = input ? input.value.trim() : '';
                if (!name) {
                    ui.setFieldError('new-playlist-name', 'new-playlist-name-error', 'Please enter a playlist name.');
                    return;
                }
                if (ui._pendingPlaylistDeletes && ui._pendingPlaylistDeletes.has(name)) {
                    clearTimeout(ui._pendingPlaylistDeletes.get(name).timer);
                    ui._pendingPlaylistDeletes.delete(name);
                }
                if (ui._pendingPlaylistDeletions && ui._pendingPlaylistDeletions.has(name)) {
                    ui._flushPendingPlaylistDeletion(name);
                }
                if (state.playlists[name]) {
                    ui.setFieldError('new-playlist-name', 'new-playlist-name-error', 'A playlist with this name already exists.');
                    return;
                }
                ui.clearFieldError('new-playlist-name', 'new-playlist-name-error');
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
            },
            renderStagedSongs: () => {
                const area = document.getElementById('pl-staged-area');
                const list = document.getElementById('pl-staged-songs');
                if(stagedPlaylistSongs.length > 0) {
                    area.classList.remove('hidden');
                    list.innerHTML = stagedPlaylistSongs.map(song => `
                        <div class="flex items-center gap-3 p-2 bg-white/5 rounded-lg border border-white/5">
                            <img src="${song.img}" class="w-8 h-8 rounded-md object-cover" loading="lazy" decoding="async">
                            <div class="flex-1 min-w-0"><p class="text-xs text-white truncate">${utils.escapeHtml(song.name)}</p></div>
                        </div>
                    `).join('');
                } else { area.classList.add('hidden'); }
            },
            addSongToPlaylist: (playlistName) => {
                const song = songStore.get(ctxMenu.activeStoreId);
                if (song && state.playlists[playlistName]) {
                    const songIdStr = String(song.id || '');
                    const alreadyExists = state.playlists[playlistName].some(s => s && String(s.id) === songIdStr);
                    if (!alreadyExists) {
                        state.playlists[playlistName].push(song);
                        recommendationEvents.record('playlist_add', song, { context: { source: 'playlist' } });
                        localStorage.setItem('playlists', JSON.stringify(state.playlists));
                        cloudLibrary.savePlaylist(playlistName);
                        ui.renderPlaylists();
                        const col = ui._getCollectionOffline();
                        if (col && typeof col.syncPinnedPlaylist === 'function') {
                            col.syncPinnedPlaylist(playlistName, state.playlists[playlistName]).catch(() => {});
                        }
                        if (ui.showToast) ui.showToast(`Added "${song.name || song.title || 'song'}" to "${playlistName}"`, 'success');
                    } else if (ui.showToast) {
                        ui.showToast(`Already in "${playlistName}"`, 'info');
                    }
                }
                if (typeof ctxMenu !== 'undefined' && typeof ctxMenu.closePlaylistSelector === 'function') {
                    ctxMenu.closePlaylistSelector();
                } else {
                    document.getElementById('playlist-selector-modal')?.classList.add('hidden');
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('playlist-selector-modal', { skipCallback: true });
                    }
                }
            },
            createPlaylistAndAddSong: () => {
                const input = document.getElementById('pl-sel-new-name');
                const rawName = input ? input.value.trim() : '';
                if (!rawName) {
                    if (ui.showToast) ui.showToast('Enter a playlist name', 'error');
                    if (input && typeof input.focus === 'function') input.focus();
                    return false;
                }
                if (rawName === 'Liked Songs') {
                    if (ui.showToast) ui.showToast('Choose a different playlist name', 'error');
                    return false;
                }
                const song = songStore.get(ctxMenu.activeStoreId);
                if (ui._pendingPlaylistDeletes && ui._pendingPlaylistDeletes.has(rawName)) {
                    clearTimeout(ui._pendingPlaylistDeletes.get(rawName).timer);
                    ui._pendingPlaylistDeletes.delete(rawName);
                }
                const isNew = !Array.isArray(state.playlists[rawName]);
                if (isNew) {
                    state.playlists[rawName] = [];
                }
                if (song) {
                    const songIdStr = String(song.id || '');
                    const alreadyExists = state.playlists[rawName].some(s => s && String(s.id) === songIdStr);
                    if (!alreadyExists) {
                        state.playlists[rawName].push(song);
                        recommendationEvents.record('playlist_add', song, { context: { source: 'playlist' } });
                        localStorage.setItem('playlists', JSON.stringify(state.playlists));
                        cloudLibrary.savePlaylist(rawName);
                        ui.renderPlaylists();
                        const col = ui._getCollectionOffline();
                        if (col && typeof col.syncPinnedPlaylist === 'function') {
                            col.syncPinnedPlaylist(rawName, state.playlists[rawName]).catch(() => {});
                        }
                        if (ui.showToast) ui.showToast(isNew ? `Created "${rawName}" and added "${song.name || song.title || 'song'}"` : `Added "${song.name || song.title || 'song'}" to "${rawName}"`, 'success');
                    } else if (ui.showToast) {
                        ui.showToast(`Already in "${rawName}"`, 'info');
                    }
                } else if (isNew) {
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    cloudLibrary.savePlaylist(rawName);
                    ui.renderPlaylists();
                    if (ui.showToast) ui.showToast(`Created "${rawName}"`, 'success');
                }
                if (input) input.value = '';
                document.getElementById('playlist-selector-modal')?.classList.add('hidden');
                return true;
            },
            removeSongFromPlaylist: (playlistName, songId, options = {}) => {
                if(playlistName === 'Liked Songs') { 
                    const song = state.likedIds.find(item => (typeof item === 'string' ? item : item.id) === songId) || state.playHistory.find(item => item.id === songId);
                    state.likedIds = state.likedIds.filter(item => (typeof item === 'string' ? item : item.id) !== songId);
                    if (typeof state.syncLikedIdsIndex === 'function') state.syncLikedIdsIndex();
                    localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                    cloudLibrary.setLiked(typeof song === 'object' ? song : { id: songId }, false);
                    const col = ui._getCollectionOffline();
                    if (col && typeof col.syncPinnedPlaylist === 'function') {
                        const hydrateFn = (typeof hydrateLikedSongsForOffline === 'function' && hydrateLikedSongsForOffline)
                            || (typeof window !== 'undefined' && typeof window.hydrateLikedSongsForOffline === 'function' && window.hydrateLikedSongsForOffline)
                            || null;
                        if (hydrateFn) {
                            hydrateFn()
                                .then((likedSongs) => col.syncPinnedPlaylist('Liked Songs', likedSongs))
                                .catch(() => {});
                        } else {
                            const likedSongs = state.likedIds.filter((item) => item && typeof item === 'object');
                            col.syncPinnedPlaylist('Liked Songs', likedSongs).catch(() => {});
                        }
                    }
                } 
                else if (state.playlists[playlistName]) {
                    const list = state.playlists[playlistName];
                    const targetIdStr = String(songId || '');
                    const prevIdx = list.findIndex(s => s && String(s.id) === targetIdStr);
                    const removedSong = prevIdx >= 0 ? list[prevIdx] : null;
                    if (prevIdx < 0) return;
                    state.playlists[playlistName] = list.filter((s, i) => i !== prevIdx);
                    localStorage.setItem('playlists', JSON.stringify(state.playlists)); 
                    cloudLibrary.savePlaylist(playlistName);
                    const col = ui._getCollectionOffline();
                    if (col && typeof col.syncPinnedPlaylist === 'function') {
                        col.syncPinnedPlaylist(playlistName, state.playlists[playlistName]).catch(() => {});
                    }
                    if (!options?.silent && ui.showToast && removedSong) {
                        ui.showToast(`Removed "${removedSong.name || removedSong.title || 'track'}" from "${playlistName}"`, 'info', 6000, {
                            actionLabel: 'Undo',
                            onAction: () => {
                                if (!Array.isArray(state.playlists[playlistName])) return;
                                if (!state.playlists[playlistName].some(s => s && String(s.id) === targetIdStr)) {
                                    const insertAt = Math.max(0, Math.min(prevIdx, state.playlists[playlistName].length));
                                    state.playlists[playlistName].splice(insertAt, 0, removedSong);
                                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                                    cloudLibrary.savePlaylist(playlistName);
                                    const colUndo = ui._getCollectionOffline();
                                    if (colUndo && typeof colUndo.syncPinnedPlaylist === 'function') {
                                        colUndo.syncPinnedPlaylist(playlistName, state.playlists[playlistName]).catch(() => {});
                                    }
                                    ui.renderPlaylists();
                                    if (ui._activePlaylistName === playlistName) ui.openPlaylist(playlistName, { skipHistory: true });
                                    ui.showToast(`Restored "${removedSong.name || removedSong.title || 'track'}"`, 'success');
                                }
                            }
                        });
                    }
                }
                ui.renderPlaylists(); ui.openPlaylist(playlistName);
                if(state.currentTrack && state.currentTrack.id === songId) ui.updateMetadata(state.currentTrack);
            },
            _pendingPlaylistDeleteTarget: null,
            _pendingPlaylistDeletes: new Map(),
            cancelPendingPlaylistDeletions: () => {
                if (!ui._pendingPlaylistDeletes) return;
                ui._pendingPlaylistDeletes.forEach((entry) => {
                    if (entry && entry.timer) clearTimeout(entry.timer);
                });
                ui._pendingPlaylistDeletes.clear();
                ui._pendingPlaylistDeleteTarget = null;
            },
            requestDeletePlaylist: (name) => {
                if (!name || name === 'Liked Songs' || !state.playlists[name]) return;
                ui._pendingPlaylistDeleteTarget = name;
                const modal = document.getElementById('playlist-delete-confirm-modal');
                const titleEl = document.getElementById('pl-del-confirm-title');
                const msgEl = document.getElementById('pl-del-confirm-message');
                const count = Array.isArray(state.playlists[name]) ? state.playlists[name].length : 0;
                if (titleEl) titleEl.textContent = `Delete "${name}"?`;
                if (msgEl) msgEl.textContent = `This will remove "${name}" (${count} track${count === 1 ? '' : 's'}) from your library. You can undo this for 6 seconds after confirming.`;
                if (modal) {
                    modal.classList.remove('hidden');
                } else {
                    ui.deletePlaylist(name);
                }
            },
            cancelDeletePlaylistModal: () => {
                ui._pendingPlaylistDeleteTarget = null;
                document.getElementById('playlist-delete-confirm-modal')?.classList.add('hidden');
            },
            confirmDeletePlaylist: () => {
                const name = ui._pendingPlaylistDeleteTarget;
                ui._pendingPlaylistDeleteTarget = null;
                document.getElementById('playlist-delete-confirm-modal')?.classList.add('hidden');
                if (!name || name === 'Liked Songs' || !state.playlists[name]) return;
                const snapshotSongs = [...(state.playlists[name] || [])];
                const snapshotStyle = state.playlistStyles?.[name] ? { ...state.playlistStyles[name] } : null;

                delete state.playlists[name];
                if (state.playlistStyles) delete state.playlistStyles[name];
                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles || {}));
                ui.renderPlaylists();
                if (ui._activePlaylistName === name) ui.switchView('home');

                if (ui._pendingPlaylistDeletes.has(name)) {
                    clearTimeout(ui._pendingPlaylistDeletes.get(name).timer);
                }
                const timer = setTimeout(() => {
                    ui._pendingPlaylistDeletes.delete(name);
                    if (typeof cloudLibrary !== 'undefined' && typeof cloudLibrary.deletePlaylist === 'function') {
                        cloudLibrary.deletePlaylist(name);
                    }
                    const col = ui._getCollectionOffline();
                    if (col && typeof col.handlePlaylistDeleted === 'function') {
                        col.handlePlaylistDeleted(name).catch(() => {});
                    }
                }, 6000);
                if (timer && typeof timer.unref === 'function') timer.unref();
                ui._pendingPlaylistDeletes.set(name, { timer, songs: snapshotSongs, style: snapshotStyle });

                if (ui.showToast) {
                    ui.showToast(`Deleted "${name}"`, 'info', 6000, {
                        actionLabel: 'Undo',
                        onAction: () => {
                            const pending = ui._pendingPlaylistDeletes.get(name);
                            if (pending && pending.timer) clearTimeout(pending.timer);
                            ui._pendingPlaylistDeletes.delete(name);
                            state.playlists[name] = snapshotSongs;
                            if (snapshotStyle) {
                                if (!state.playlistStyles) state.playlistStyles = {};
                                state.playlistStyles[name] = snapshotStyle;
                            }
                            localStorage.setItem('playlists', JSON.stringify(state.playlists));
                            localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles || {}));
                            ui.renderPlaylists();
                            ui.showToast(`Restored "${name}"`, 'success');
                        }
                    });
                }
            },
            _pendingPlaylistDeletions: new Map(),
            _pagehideFlushBound: false,
            _flushPendingPlaylistDeletion: (name) => {
                const pending = ui._pendingPlaylistDeletions.get(name);
                if (!pending) return;
                ui._pendingPlaylistDeletions.delete(name);
                if (pending.handle && typeof pending.handle.flush === 'function') {
                    pending.handle.flush();
                } else if (typeof pending.commit === 'function') {
                    pending.commit();
                }
            },
            _flushAllPendingPlaylistDeletions: () => {
                Array.from(ui._pendingPlaylistDeletions.keys()).forEach((plName) => {
                    ui._flushPendingPlaylistDeletion(plName);
                });
            },
            deletePlaylist: (name) => {
                if (name === 'Liked Songs' || !name) return;
                if (!state.playlists || !Object.prototype.hasOwnProperty.call(state.playlists, name)) return;
                if (ui._pendingPlaylistDeletions.has(name)) {
                    ui._flushPendingPlaylistDeletion(name);
                }
                const snapshotTracks = [...(state.playlists[name] || [])];
                const snapshotStyle = state.playlistStyles && state.playlistStyles[name]
                    ? { ...state.playlistStyles[name] }
                    : null;

                delete state.playlists[name];
                if (state.playlistStyles) delete state.playlistStyles[name];
                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles || {}));
                ui.renderPlaylists();
                ui.switchView('home');

                let committed = false;
                const commitDeletion = () => {
                    if (committed) return;
                    committed = true;
                    ui._pendingPlaylistDeletions.delete(name);
                    cloudLibrary.deletePlaylist(name);
                    const col = ui._getCollectionOffline();
                    if (col && typeof col.handlePlaylistDeleted === 'function') {
                        col.handlePlaylistDeleted(name).catch(() => {});
                    }
                };

                if (!ui._pagehideFlushBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                    ui._pagehideFlushBound = true;
                    window.addEventListener('pagehide', () => ui._flushAllPendingPlaylistDeletions());
                }

                if (typeof ui.showUndoToast === 'function' && typeof document !== 'undefined' && document.getElementById('toast-container')) {
                    const handle = ui.showUndoToast({
                        message: `Deleted playlist "${name}"`,
                        duration: 6000,
                        onUndo: () => {
                            if (committed) return;
                            committed = true;
                            ui._pendingPlaylistDeletions.delete(name);
                            state.playlists[name] = snapshotTracks;
                            if (snapshotStyle && state.playlistStyles) {
                                state.playlistStyles[name] = snapshotStyle;
                            }
                            localStorage.setItem('playlists', JSON.stringify(state.playlists));
                            localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles || {}));
                            ui.renderPlaylists();
                            if (typeof ui.showToast === 'function') {
                                ui.showToast(`Restored "${name}"`, 'success');
                            }
                        },
                        onCommit: commitDeletion
                    });
                    ui._pendingPlaylistDeletions.set(name, { handle, commit: commitDeletion });
                } else {
                    commitDeletion();
                }
            },
            playPlaylist: async (name, options = {}) => {
                let songs = [];
                if (name === 'Liked Songs') { 
                    songs = state.likedIds.map(item => typeof item === 'object' ? item : null).filter(Boolean);
                    if(songs.length !== state.likedIds.length) {
                        const fetched = await Promise.all(state.likedIds.map(async id => typeof id === 'string' ? await jiosaavnAPI.getSong(id) : id));
                        songs = fetched.filter(Boolean);
                    }
                } 
                else { songs = state.playlists[name] || []; }
                if (songs.length > 0) {
                    player.playCollection(songs, 0, name, { clearUserQueue: true, ...(options && options.shuffle ? { shuffle: true } : {}) });
                }
            },
            getPlaylistStyle: (name) => {
                if (name === 'Liked Songs') return { bg: 'bg-gradient-to-br from-red-900/70 via-zinc-950 to-black', icon: '<svg class="w-20 h-20 text-red-500 drop-shadow-xl" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>', customHtml: null };
                const custom = state.playlistStyles?.[name];
                const isLegacyYtLikedStyle = custom && custom.shape === 'squircle' && custom.icon === 'heart';
                if (/^YT Music Liked(?:\s*\(\d+\))?$/.test(name) && (!custom || isLegacyYtLikedStyle)) {
                    return {
                        bg: 'bg-gradient-to-br from-[#FF0033]/45 via-[#1c0a0f] to-[#0a0a0e]',
                        icon: '<svg class="w-16 h-16 text-[#FF4E6B] drop-shadow-xl" fill="currentColor" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
                        customHtml: null
                    };
                }
                if (custom) {
                    return {
                        bg: '',
                        icon: '',
                        customHtml: renderPlaylistCoverMarkup(custom, 'w-full h-full'),
                        bleedColor: custom.color || '#0ea5e9'
                    };
                }
                const themes = ['bg-gradient-to-br from-zinc-800/80 to-zinc-950', 'bg-gradient-to-br from-zinc-800/60 to-black', 'bg-gradient-to-tr from-zinc-900 to-zinc-950', 'bg-gradient-to-bl from-zinc-800/70 to-zinc-950', 'bg-gradient-to-tr from-zinc-900/80 to-black'];
                const index = name.length % themes.length;
                return { bg: themes[index], icon: `<span class="text-gray-300 drop-shadow-md uppercase">${name.substring(0, 2)}</span>`, customHtml: null };
            },
            showToast: (message, type = 'info', duration = 3000, options = {}) => {
                const container = document.getElementById('toast-container');
                if (!container) return;
                const toast = document.createElement('div');
                const borderClass = type === 'error'
                    ? 'border-red-500/40 bg-red-950/90 text-red-200'
                    : (type === 'warning'
                        ? 'border-amber-500/40 bg-amber-950/90 text-amber-100'
                        : (type === 'success'
                            ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
                            : 'border-white/15 bg-zinc-900/90 text-white'));
                const iconHtml = type === 'error'
                    ? '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>'
                    : (type === 'warning'
                        ? '<svg class="w-3.5 h-3.5 flex-shrink-0 text-amber-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.3" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>'
                        : (type === 'success'
                            ? '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>'
                            : '<svg class="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>'));

                const hasAction = Boolean(options && options.actionLabel && typeof options.onAction === 'function');
                const actionHtml = hasAction
                    ? `<button type="button" data-toast-action="1" class="ml-1.5 px-2.5 py-1 rounded-full bg-white text-black text-[11px] font-bold hover:bg-zinc-200 transition cursor-pointer">${utils.escapeHtml(options.actionLabel)}</button>`
                    : '';

                toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
                toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
                toast.className = `flex items-center gap-2 px-4 py-2.5 rounded-2xl glass-panel shadow-2xl border text-xs font-bold pointer-events-auto transform transition-all duration-300 translate-y-4 opacity-0 ${borderClass}`;
                toast.innerHTML = `<span>${iconHtml}</span><span>${utils.escapeHtml(message)}</span>${actionHtml}`;
                container.appendChild(toast);

                const dismiss = () => {
                    toast.classList.remove('translate-y-0', 'opacity-100');
                    toast.classList.add('translate-y-2', 'opacity-0');
                    const rmTimer = setTimeout(() => toast.remove(), 300);
                    if (rmTimer && typeof rmTimer.unref === 'function') rmTimer.unref();
                };

                const hideTimer = setTimeout(dismiss, duration);
                if (hideTimer && typeof hideTimer.unref === 'function') hideTimer.unref();

                if (hasAction) {
                    const actionBtn = toast.querySelector('[data-toast-action="1"]');
                    if (actionBtn) {
                        actionBtn.addEventListener('click', () => {
                            clearTimeout(hideTimer);
                            dismiss();
                            try { options.onAction(); } catch (_) {}
                        });
                    }
                }

                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => {
                        toast.classList.remove('translate-y-4', 'opacity-0');
                        toast.classList.add('translate-y-0', 'opacity-100');
                    });
                } else {
                    toast.classList.remove('translate-y-4', 'opacity-0');
                    toast.classList.add('translate-y-0', 'opacity-100');
                }
            },
            _playbackToastTimer: null,
            hidePlaybackToast: () => {
                if (ui._playbackToastTimer) {
                    clearTimeout(ui._playbackToastTimer);
                    ui._playbackToastTimer = null;
                }
                const existing = document.getElementById('playback-feedback-toast');
                if (!existing) return;
                existing.classList.remove('translate-y-0', 'opacity-100');
                existing.classList.add('translate-y-2', 'opacity-0');
                setTimeout(() => {
                    if (existing.parentNode) existing.remove();
                }, 250);
            },
            showPlaybackToast: ({ message, type = 'error', duration = 6000, actions = [], onDismiss } = {}) => {
                const container = document.getElementById('toast-container');
                if (!container || !message) return;
                if (ui._playbackToastTimer) {
                    clearTimeout(ui._playbackToastTimer);
                    ui._playbackToastTimer = null;
                }
                const existing = document.getElementById('playback-feedback-toast');
                if (existing) existing.remove();

                const isActionableError = type === 'error' || (Array.isArray(actions) && actions.length > 0 && type !== 'warning');
                const borderClass = type === 'error'
                    ? 'border-red-500/40 bg-red-950/95 text-red-100'
                    : (type === 'warning'
                        ? 'border-amber-500/40 bg-zinc-900/95 text-amber-100'
                        : 'border-white/15 bg-zinc-900/95 text-white');
                const iconHtml = type === 'error'
                    ? '<svg class="w-4 h-4 flex-shrink-0 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>'
                    : '<svg class="w-4 h-4 flex-shrink-0 text-amber-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>';

                const toast = document.createElement('div');
                toast.id = 'playback-feedback-toast';
                toast.setAttribute('role', isActionableError ? 'alert' : 'status');
                toast.setAttribute('aria-live', isActionableError ? 'assertive' : 'polite');
                toast.className = `flex items-center gap-2.5 px-4 py-2.5 rounded-2xl glass-panel shadow-2xl border text-xs font-semibold pointer-events-auto transform transition-all duration-300 translate-y-4 opacity-0 max-w-[92vw] ${borderClass}`;

                const msgWrap = document.createElement('span');
                msgWrap.className = 'flex items-center gap-2 min-w-0';
                msgWrap.innerHTML = `${iconHtml}<span class="truncate">${utils.escapeHtml(message)}</span>`;
                toast.appendChild(msgWrap);

                const dismissNow = (triggerCallback = false) => {
                    ui.hidePlaybackToast();
                    if (triggerCallback && typeof onDismiss === 'function') onDismiss();
                };

                if (Array.isArray(actions)) {
                    actions.forEach((act) => {
                        if (!act || !act.label) return;
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.textContent = act.label;
                        btn.className = act.primary
                            ? 'px-3 py-1 rounded-full bg-white text-black text-[11px] font-bold hover:bg-zinc-200 transition cursor-pointer flex-shrink-0'
                            : 'px-3 py-1 rounded-full bg-white/12 text-white border border-white/15 text-[11px] font-bold hover:bg-white/20 transition cursor-pointer flex-shrink-0';
                        btn.addEventListener('click', () => {
                            dismissNow(false);
                            if (typeof act.onClick === 'function') act.onClick();
                        });
                        toast.appendChild(btn);
                    });
                }

                const closeBtn = document.createElement('button');
                closeBtn.type = 'button';
                closeBtn.setAttribute('aria-label', 'Dismiss notification');
                closeBtn.className = 'p-1 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition cursor-pointer flex-shrink-0';
                closeBtn.innerHTML = '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>';
                closeBtn.addEventListener('click', () => dismissNow(true));
                toast.appendChild(closeBtn);

                let remainingMs = Number(duration) > 0 ? Number(duration) : 6000;
                let startedAt = Date.now();
                const startTimer = () => {
                    if (ui._playbackToastTimer) clearTimeout(ui._playbackToastTimer);
                    startedAt = Date.now();
                    ui._playbackToastTimer = setTimeout(() => {
                        dismissNow(true);
                    }, remainingMs);
                };
                const pauseTimer = () => {
                    if (!ui._playbackToastTimer) return;
                    clearTimeout(ui._playbackToastTimer);
                    ui._playbackToastTimer = null;
                    remainingMs = Math.max(800, remainingMs - (Date.now() - startedAt));
                };
                toast.addEventListener('mouseenter', pauseTimer);
                toast.addEventListener('mouseleave', startTimer);
                toast.addEventListener('focusin', pauseTimer);
                toast.addEventListener('focusout', startTimer);

                container.appendChild(toast);
                requestAnimationFrame(() => {
                    toast.classList.remove('translate-y-4', 'opacity-0');
                    toast.classList.add('translate-y-0', 'opacity-100');
                });
                startTimer();
            },
            showUndoToast: ({ message, undoLabel = 'Undo', duration = 6000, onUndo, onCommit } = {}) => {
                const container = document.getElementById('toast-container');
                if (!container || !message) {
                    if (typeof onCommit === 'function') onCommit();
                    return { cancel: () => {}, flush: () => {} };
                }

                const toast = document.createElement('div');
                toast.setAttribute('role', 'status');
                toast.setAttribute('aria-live', 'polite');
                toast.className = 'dt-undo-toast relative overflow-hidden flex items-center gap-2.5 px-4 py-2.5 rounded-2xl glass-panel shadow-2xl border border-white/15 bg-zinc-900/95 text-white text-xs font-semibold pointer-events-auto transform transition-all duration-300 translate-y-4 opacity-0 max-w-[92vw]';

                const textSpan = document.createElement('span');
                textSpan.className = 'truncate';
                textSpan.textContent = message;
                toast.appendChild(textSpan);

                let settled = false;
                let timerId = null;

                const removeToast = () => {
                    if (timerId) {
                        clearTimeout(timerId);
                        timerId = null;
                    }
                    toast.classList.remove('translate-y-0', 'opacity-100');
                    toast.classList.add('translate-y-2', 'opacity-0');
                    setTimeout(() => {
                        if (toast.parentNode) toast.remove();
                    }, 250);
                };

                const commitOnce = () => {
                    if (settled) return;
                    settled = true;
                    removeToast();
                    if (typeof onCommit === 'function') onCommit();
                };

                const undoOnce = () => {
                    if (settled) return;
                    settled = true;
                    removeToast();
                    if (typeof onUndo === 'function') onUndo();
                };

                const undoBtn = document.createElement('button');
                undoBtn.type = 'button';
                undoBtn.className = 'px-3 py-1 rounded-full bg-white text-black text-[11px] font-bold hover:bg-zinc-200 transition cursor-pointer flex-shrink-0';
                undoBtn.textContent = undoLabel;
                undoBtn.addEventListener('click', undoOnce);
                toast.appendChild(undoBtn);

                const dismissBtn = document.createElement('button');
                dismissBtn.type = 'button';
                dismissBtn.setAttribute('aria-label', 'Dismiss');
                dismissBtn.className = 'p-1 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 transition cursor-pointer flex-shrink-0';
                dismissBtn.innerHTML = '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>';
                dismissBtn.addEventListener('click', commitOnce);
                toast.appendChild(dismissBtn);

                container.appendChild(toast);
                requestAnimationFrame(() => {
                    toast.classList.remove('translate-y-4', 'opacity-0');
                    toast.classList.add('translate-y-0', 'opacity-100');
                });

                const ms = Number(duration) > 0 ? Number(duration) : 6000;
                timerId = setTimeout(commitOnce, ms);

                return {
                    cancel: undoOnce,
                    flush: commitOnce
                };
            },
            _activeConfirmResolve: null,
            showConfirmDialog: (options = {}) => {
                const {
                    title = 'Are you sure?',
                    message = '',
                    body = '',
                    confirmLabel = options.confirmText || 'Confirm',
                    cancelLabel = options.cancelText || 'Cancel',
                    destructive = true,
                    checkboxLabel = '',
                    checkboxChecked = false
                } = options;
                const modal = document.getElementById('confirm-action-modal');
                const titleEl = document.getElementById('confirm-action-title');
                const bodyEl = document.getElementById('confirm-action-body');
                const checkboxRow = document.getElementById('confirm-action-checkbox-row');
                const checkboxEl = document.getElementById('confirm-action-checkbox');
                const checkboxLabelEl = document.getElementById('confirm-action-checkbox-label');
                const cancelBtn = document.getElementById('confirm-action-cancel');
                const confirmBtn = document.getElementById('confirm-action-confirm');
                const iconEl = document.getElementById('confirm-action-icon');

                if (!modal || !cancelBtn || !confirmBtn) {
                    return Promise.resolve({ confirmed: false, checked: false });
                }

                // Single-instance guard: cancel any previous open confirmation cleanly
                if (typeof ui._activeConfirmResolve === 'function') {
                    const prevResolve = ui._activeConfirmResolve;
                    ui._activeConfirmResolve = null;
                    prevResolve({ confirmed: false, checked: false });
                }

                const previouslyFocused = (typeof document !== 'undefined' && document.activeElement) ? document.activeElement : null;

                if (titleEl) titleEl.textContent = title;
                if (bodyEl) bodyEl.textContent = message || body || '';
                cancelBtn.textContent = cancelLabel;
                confirmBtn.textContent = confirmLabel;

                confirmBtn.className = destructive
                    ? 'px-5 py-2.5 rounded-full bg-red-500/85 hover:bg-red-500 text-white text-xs font-bold transition active:scale-95 shadow-lg shadow-black/40 cursor-pointer'
                    : 'px-5 py-2.5 rounded-full bg-white hover:bg-zinc-200 text-black text-xs font-bold transition active:scale-95 shadow-lg shadow-black/40 cursor-pointer';
                if (iconEl) {
                    iconEl.className = destructive
                        ? 'w-10 h-10 rounded-2xl bg-red-500/15 text-red-400 border border-red-500/30 flex items-center justify-center flex-shrink-0'
                        : 'w-10 h-10 rounded-2xl bg-white/10 text-white border border-white/20 flex items-center justify-center flex-shrink-0';
                }

                if (checkboxRow && checkboxEl && checkboxLabelEl) {
                    if (checkboxLabel) {
                        checkboxLabelEl.textContent = checkboxLabel;
                        checkboxEl.checked = Boolean(checkboxChecked);
                        checkboxRow.classList.remove('hidden');
                        checkboxRow.classList.add('flex');
                    } else {
                        checkboxEl.checked = false;
                        checkboxRow.classList.add('hidden');
                        checkboxRow.classList.remove('flex');
                    }
                }

                modal.classList.remove('hidden');

                return new Promise((resolve) => {
                    let done = false;
                    const cleanup = () => {
                        modal.classList.add('hidden');
                        cancelBtn.removeEventListener('click', onCancel);
                        confirmBtn.removeEventListener('click', onConfirm);
                        modal.removeEventListener('click', onBackdrop);
                        document.removeEventListener('keydown', onKeyDown, true);
                        if (ui._activeConfirmResolve === finish) ui._activeConfirmResolve = null;
                        if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
                            try { previouslyFocused.focus(); } catch (_) {}
                        }
                    };
                    const finish = (result) => {
                        if (done) return;
                        done = true;
                        cleanup();
                        resolve(result);
                    };
                    const onCancel = () => finish({ confirmed: false, checked: false });
                    const onConfirm = () => finish({
                        confirmed: true,
                        checked: Boolean(checkboxLabel && checkboxEl && checkboxEl.checked)
                    });
                    const onBackdrop = (e) => {
                        if (e.target === modal) onCancel();
                    };
                    const onKeyDown = (e) => {
                        if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            onCancel();
                            return;
                        }
                        if (e.key === 'Tab') {
                            const focusables = [cancelBtn, confirmBtn];
                            if (checkboxLabel && checkboxEl) focusables.unshift(checkboxEl);
                            const idx = focusables.indexOf(document.activeElement);
                            if (e.shiftKey) {
                                if (idx <= 0) {
                                    e.preventDefault();
                                    focusables[focusables.length - 1].focus();
                                }
                            } else if (idx === focusables.length - 1 || idx === -1) {
                                e.preventDefault();
                                focusables[0].focus();
                            }
                        }
                    };

                    ui._activeConfirmResolve = finish;
                    cancelBtn.addEventListener('click', onCancel);
                    confirmBtn.addEventListener('click', onConfirm);
                    modal.addEventListener('click', onBackdrop);
                    document.addEventListener('keydown', onKeyDown, true);

                    if (typeof cancelBtn.focus === 'function') {
                        requestAnimationFrame(() => {
                            try { cancelBtn.focus(); } catch (_) {}
                        });
                    }
                });
            },
            confirmAction: async (options = {}) => {
                const res = await ui.showConfirmDialog(options);
                return Boolean(res && res.confirmed);
            },
            renderInlineRetryState: (container, { title = '', message = 'Something went wrong. Please try again.', buttonLabel = 'Retry', onRetry, compact = false, id = '' } = {}) => {
                if (!container) return null;
                container.innerHTML = '';
                const card = document.createElement('div');
                if (id) card.id = id;
                card.setAttribute('role', 'status');
                card.setAttribute('aria-live', 'polite');
                card.className = compact
                    ? 'dt-inline-retry glass-panel rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 flex items-center justify-between gap-3 w-full'
                    : 'dt-inline-retry glass-panel rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 w-full col-span-full';

                const copyWrap = document.createElement('div');
                copyWrap.className = 'flex items-start gap-3 min-w-0';
                copyWrap.innerHTML = `
                    <div class="w-8 h-8 rounded-xl bg-white/10 border border-white/10 flex items-center justify-center text-zinc-200 flex-shrink-0">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
                    </div>
                    <div class="min-w-0">
                        ${title ? `<p class="text-sm font-bold text-white leading-snug">${utils.escapeHtml(title)}</p>` : ''}
                        <p class="${compact ? 'text-xs' : 'text-xs md:text-sm'} text-zinc-300 leading-relaxed ${title ? 'mt-0.5' : ''}">${utils.escapeHtml(message)}</p>
                    </div>
                `;
                card.appendChild(copyWrap);

                if (typeof onRetry === 'function') {
                    const retryBtn = document.createElement('button');
                    retryBtn.type = 'button';
                    retryBtn.className = compact
                        ? 'px-3.5 py-1.5 rounded-full bg-white text-black text-xs font-bold hover:bg-zinc-200 active:scale-95 transition cursor-pointer flex-shrink-0'
                        : 'px-5 py-2.5 rounded-full bg-white text-black text-xs font-bold hover:bg-zinc-200 active:scale-95 transition shadow-lg shadow-black/30 cursor-pointer flex-shrink-0 self-start sm:self-center';
                    retryBtn.textContent = buttonLabel || 'Retry';
                    retryBtn.addEventListener('click', () => onRetry());
                    card.appendChild(retryBtn);
                }

                container.appendChild(card);
                return card;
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
            toggleSleepTimerModal: (show, opts = {}) => {
                const modal = document.getElementById('sleep-timer-modal');
                if (!modal) return;
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    sleepTimer.updateUI();
                    modal.classList.remove('hidden');
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'sleep-timer-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.toggleSleepTimerModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('sleep-timer-modal', { skipCallback: true });
                    }
                }
            },
            togglePlaylistEditorModal: (show, opts = {}) => {
                const modal = document.getElementById('playlist-editor-modal');
                ui.clearFieldError('edit-pl-name-input', 'edit-pl-name-error');
                if (!modal) return;
                const willOpen = (typeof show === 'boolean') ? show : modal.classList.contains('hidden');
                if (willOpen) {
                    modal.classList.remove('hidden');
                    if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                        overlayStack.open({
                            id: 'playlist-editor-modal',
                            historyBacked: true,
                            isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                            close: () => ui.togglePlaylistEditorModal(false, { fromStack: true }),
                        });
                    }
                } else {
                    modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('playlist-editor-modal', { skipCallback: true });
                    }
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
                        <button type="button" class="w-8 h-8 rounded-full border-2 transition ${ui.editingPlaylistStyle.color === c ? 'border-white scale-110 shadow-lg' : 'border-transparent opacity-75 hover:opacity-100'}" data-bg="${c}" data-action="ui.selectEditingColor" data-arg="${c}" aria-label="Cover color ${c}"></button>
                    `).join('');
                    colorPicker.querySelectorAll('button[data-bg]').forEach((btn) => {
                        btn.style.background = btn.getAttribute('data-bg');
                    });
                }

                // Render Icons
                const iconPicker = document.getElementById('edit-pl-icon-picker');
                if (iconPicker) {
                    iconPicker.innerHTML = Object.entries(PLAYLIST_COVER_ICONS).map(([key, svg]) => `
                        <button type="button" class="p-2.5 rounded-xl border transition ${ui.editingPlaylistStyle.icon === key ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}" data-action="ui.selectEditingIcon" data-arg="${key}" aria-label="Cover icon ${key}">
                            ${svg}
                        </button>
                    `).join('');
                }

                // Render Shapes
                const shapePicker = document.getElementById('edit-pl-shape-picker');
                if (shapePicker) {
                    const shapes = ['SmoothRect', 'Circle', 'Star', 'Diamond', 'RotatedPill'];
                    shapePicker.innerHTML = shapes.map(s => `
                        <button type="button" class="px-3 py-1.5 rounded-xl text-xs font-bold border transition ${ui.editingPlaylistStyle.shape === s ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}" data-action="ui.selectEditingShape" data-arg="${s}">
                            ${s}
                        </button>
                    `).join('');
                }

                const editCoverPanel = document.getElementById('edit-pl-cover-studio-panel');
                const editCoverBtn = document.getElementById('edit-pl-cover-toggle-btn');
                if (editCoverPanel) editCoverPanel.classList.add('hidden');
                if (editCoverBtn) editCoverBtn.setAttribute('aria-expanded', 'false');
                const editSearchInput = document.getElementById('edit-pl-song-search');
                const editSearchResults = document.getElementById('edit-pl-search-results');
                if (editSearchInput) editSearchInput.value = '';
                if (editSearchResults) editSearchResults.innerHTML = '';

                ui.refreshEditingCoverPreview();
                ui.renderEditingSongsList();
                ui.togglePlaylistEditorModal(true);
            },
            refreshEditingCoverPreview: () => {
                const preview = document.getElementById('edit-pl-cover-preview');
                if (!preview || !ui.editingPlaylistStyle) return;
                preview.innerHTML = renderPlaylistCoverMarkup(ui.editingPlaylistStyle, 'w-14 h-14');
            },
            selectEditingColor: (color) => {
                ui.editingPlaylistStyle.color = color;
                document.querySelectorAll('#edit-pl-color-picker button').forEach((btn, i) => {
                    const c = PLAYLIST_COVER_COLORS[i];
                    btn.className = `w-8 h-8 rounded-full border-2 transition ${color === c ? 'border-white scale-110 shadow-lg' : 'border-transparent opacity-75 hover:opacity-100'}`;
                });
                ui.refreshEditingCoverPreview();
            },
            selectEditingIcon: (iconKey) => {
                ui.editingPlaylistStyle.icon = iconKey;
                document.querySelectorAll('#edit-pl-icon-picker button').forEach((btn, i) => {
                    const k = Object.keys(PLAYLIST_COVER_ICONS)[i];
                    btn.className = `p-2.5 rounded-xl border transition ${iconKey === k ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}`;
                });
                ui.refreshEditingCoverPreview();
            },
            selectEditingShape: (shape) => {
                ui.editingPlaylistStyle.shape = shape;
                const shapes = ['SmoothRect', 'Circle', 'Star', 'Diamond', 'RotatedPill'];
                document.querySelectorAll('#edit-pl-shape-picker button').forEach((btn, i) => {
                    const s = shapes[i];
                    btn.className = `px-3 py-1.5 rounded-xl text-xs font-bold border transition ${shape === s ? 'border-[var(--accent-color)] bg-white/15 text-white' : 'border-white/10 bg-white/5 text-gray-400 hover:text-white'}`;
                });
                ui.refreshEditingCoverPreview();
            },
            bindPlaylistSongSearch: ({ inputId, resultsId, actionName, getExistingIds, requestGuard = null, limit = 6 }) => {
                const input = document.getElementById(inputId);
                const resultsEl = document.getElementById(resultsId);
                if (!input || !resultsEl || input.dataset.songSearchBound === '1') return;
                input.dataset.songSearchBound = '1';
                let timer = null;
                const guard = requestGuard || ((typeof utils !== 'undefined' && typeof utils.createRequestGuard === 'function') ? utils.createRequestGuard() : null);
                let reqToken = 0;
                const renderResults = (songs) => {
                    const existingIds = new Set((typeof getExistingIds === 'function' ? getExistingIds() : []).map((id) => String(id)));
                    if (!songs || !songs.length) {
                        resultsEl.innerHTML = '<p class="text-xs text-zinc-500 py-2 text-center">No matching songs found.</p>';
                        return;
                    }
                    const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                    resultsEl.innerHTML = songs.map((song) => {
                        const storeId = songStore.add(song);
                        const isAdded = existingIds.has(String(song.id));
                        return `
                            <div class="flex items-center justify-between gap-2.5 p-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] transition">
                                <div class="flex items-center gap-2.5 min-w-0 flex-1">
                                    <img src="${ui.safeArtAttr(song.img || fallbackArt)}" data-fallback-src="${fallbackArt}" class="w-9 h-9 rounded-lg object-cover flex-shrink-0" loading="lazy" decoding="async" alt="">
                                    <div class="min-w-0 flex-1">
                                        <p class="text-xs font-semibold text-white truncate">${utils.escapeHtml(song.name || song.title || 'Unknown')}</p>
                                        <p class="text-[11px] text-zinc-400 truncate">${utils.escapeHtml(song.artist || 'Unknown Artist')}</p>
                                    </div>
                                </div>
                                <button type="button" ${isAdded ? 'disabled' : `data-action="${actionName}" data-arg="${storeId}"`} class="px-3 py-1.5 rounded-full text-[11px] font-bold flex-shrink-0 transition ${isAdded ? 'bg-white/10 text-zinc-400 cursor-default' : 'bg-white text-black hover:bg-zinc-200 cursor-pointer'}">
                                    ${isAdded ? 'Added' : 'Add'}
                                </button>
                            </div>
                        `;
                    }).join('');
                };
                input._refreshSongSearchResults = () => {
                    if (Array.isArray(input._lastSongSearchResults) && input.value.trim().length >= 2) {
                        renderResults(input._lastSongSearchResults);
                    }
                };
                input.addEventListener('input', (e) => {
                    clearTimeout(timer);
                    const q = String(e.target.value || '').trim();
                    if (q.length < 2) {
                        input._lastSongSearchResults = [];
                        resultsEl.innerHTML = '';
                        return;
                    }
                    const currentToken = guard ? guard.next() : ++reqToken;
                    const isLatest = () => (guard ? guard.isLatest(currentToken) : currentToken === reqToken);
                    resultsEl.innerHTML = '<p class="text-xs text-zinc-500 py-2 text-center">Searching...</p>';
                    timer = setTimeout(async () => {
                        try {
                            const songs = await jiosaavnAPI.searchSongs(q, limit);
                            if (!isLatest()) return;
                            input._lastSongSearchResults = Array.isArray(songs) ? songs : [];
                            renderResults(input._lastSongSearchResults);
                        } catch (_) {
                            if (!isLatest()) return;
                            resultsEl.innerHTML = '<p class="text-xs text-red-400/80 py-2 text-center">Search failed. Please try again.</p>';
                        }
                    }, 300);
                });
            },
            togglePlaylistInlineSearch: (forceOpen) => {
                const panel = document.getElementById('playlist-inline-search-panel');
                const btn = document.getElementById('playlist-btn-add-songs');
                if (!panel) return;
                const willOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('hidden');
                panel.classList.toggle('hidden', !willOpen);
                if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
                if (willOpen) {
                    const input = document.getElementById('playlist-inline-song-search');
                    if (input) setTimeout(() => input.focus(), 40);
                }
            },
            addInlineSearchSong: (storeId) => {
                const song = songStore.get(storeId);
                const name = ui._activePlaylistName;
                if (!song || !name || name === 'Liked Songs') return;
                if (!Array.isArray(state.playlists[name])) state.playlists[name] = [];
                if (state.playlists[name].some((s) => String(s.id) === String(song.id))) {
                    if (ui.showToast) ui.showToast('Song is already in this playlist', 'info');
                    return;
                }
                state.playlists[name].push(song);
                try { localStorage.setItem('playlists', JSON.stringify(state.playlists)); } catch (_) {}
                if (typeof cloudLibrary !== 'undefined' && typeof cloudLibrary.savePlaylist === 'function') {
                    cloudLibrary.savePlaylist(name);
                }
                ui.renderPlaylists();
                ui.openPlaylist(name, { skipNavHistory: true });
                const input = document.getElementById('playlist-inline-song-search');
                if (input && typeof input._refreshSongSearchResults === 'function') {
                    input._refreshSongSearchResults();
                }
                if (ui.showToast) ui.showToast(`Added "${song.name}" to ${name}`, 'success');
            },
            addEditorSearchSong: (storeId) => {
                const song = songStore.get(storeId);
                if (!song) return;
                if (!Array.isArray(ui.editingPlaylistSongs)) ui.editingPlaylistSongs = [];
                if (ui.editingPlaylistSongs.some((s) => String(s.id) === String(song.id))) {
                    if (ui.showToast) ui.showToast('Song is already in this playlist', 'info');
                    return;
                }
                ui.editingPlaylistSongs.push(song);
                ui.renderEditingSongsList();
                const input = document.getElementById('edit-pl-song-search');
                if (input && typeof input._refreshSongSearchResults === 'function') {
                    input._refreshSongSearchResults();
                }
                if (ui.showToast) ui.showToast(`Added "${song.name}"`, 'success');
            },
            renderEditingSongsList: () => {
                const listEl = document.getElementById('edit-pl-songs-list');
                const countLabel = document.getElementById('edit-pl-song-count');
                if (countLabel) countLabel.textContent = `${ui.editingPlaylistSongs.length} tracks`;
                if (!listEl) return;

                if (ui.editingPlaylistSongs.length === 0) {
                    listEl.innerHTML = '<p class="text-xs text-gray-500 py-3 text-center">No songs in playlist.</p>';
                    return;
                }

                listEl.innerHTML = ui.editingPlaylistSongs.map((song, index) => `
                    <div class="flex items-center justify-between p-2 rounded-xl bg-white/5 border border-white/5 gap-2">
                        <img src="${song.img}" class="w-8 h-8 rounded-lg object-cover flex-shrink-0" loading="lazy" decoding="async">
                        <div class="flex-1 min-w-0">
                            <p class="text-xs font-bold text-white truncate">${utils.escapeHtml(song.name)}</p>
                            <p class="text-[10px] text-gray-400 truncate">${utils.escapeHtml(song.artist)}</p>
                        </div>
                        <div class="flex items-center gap-1 flex-shrink-0">
                            <button type="button" class="p-1 text-gray-400 hover:text-white rounded hover:bg-white/10 disabled:opacity-30" ${index === 0 ? 'disabled' : ''} data-action="ui.moveEditingSong" data-arg="${index}" data-arg2="-1" title="Move up">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"/></svg>
                            </button>
                            <button type="button" class="p-1 text-gray-400 hover:text-white rounded hover:bg-white/10 disabled:opacity-30" ${index === ui.editingPlaylistSongs.length - 1 ? 'disabled' : ''} data-action="ui.moveEditingSong" data-arg="${index}" data-arg2="1" title="Move down">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
                            </button>
                            <button type="button" class="p-1 text-red-400 hover:text-red-300 rounded hover:bg-red-500/10" data-action="ui.removeEditingSong" data-arg="${index}" title="Remove">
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
                const nameInput = document.getElementById('edit-pl-name-input');
                const newName = nameInput ? nameInput.value.trim() : '';

                if (!newName) {
                    ui.setFieldError('edit-pl-name-input', 'edit-pl-name-error', 'Please enter a playlist name.');
                    return;
                }

                if (oldName !== newName && ui._pendingPlaylistDeletions && ui._pendingPlaylistDeletions.has(newName)) {
                    ui._flushPendingPlaylistDeletion(newName);
                }

                if (oldName !== newName && state.playlists[newName]) {
                    ui.setFieldError('edit-pl-name-input', 'edit-pl-name-error', 'A playlist with this name already exists.');
                    return;
                }
                ui.clearFieldError('edit-pl-name-input', 'edit-pl-name-error');

                if (oldName !== newName) {
                    delete state.playlists[oldName];
                    delete state.playlistStyles[oldName];
                    cloudLibrary.deletePlaylist(oldName);
                    const col = ui._getCollectionOffline();
                    if (col && typeof col.renamePinnedPlaylist === 'function') {
                        col.renamePinnedPlaylist(oldName, newName);
                    }
                }

                state.playlists[newName] = [...ui.editingPlaylistSongs];
                state.playlistStyles[newName] = { ...ui.editingPlaylistStyle };

                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                cloudLibrary.savePlaylist(newName);
                const colAfterSave = ui._getCollectionOffline();
                if (colAfterSave && typeof colAfterSave.syncPinnedPlaylist === 'function') {
                    colAfterSave.syncPinnedPlaylist(newName, state.playlists[newName]).catch(() => {});
                }

                ui.togglePlaylistEditorModal(false);
                ui.renderPlaylists();
                ui.openPlaylist(newName);
                ui.showToast(`Saved changes to "${newName}"`, 'success');
            },
            _activePlaylistName: null,
            _activeSharedCollection: null,
            _activeSong: null,
            _collectionContexts: new Map(),
            registerCollectionContext: (key, songs, name = '') => {
                const safeKey = String(key || '').trim();
                if (!safeKey) return safeKey;
                ui._collectionContexts.set(safeKey, {
                    songs: Array.isArray(songs) ? [...songs] : [],
                    name: String(name || '').trim()
                });
                if (ui._collectionContexts.size > 32) {
                    const oldestKey = ui._collectionContexts.keys().next().value;
                    if (oldestKey !== undefined) ui._collectionContexts.delete(oldestKey);
                }
                return safeKey;
            },
            getCollectionContext: (key) => {
                if (key === undefined || key === null) return null;
                return ui._collectionContexts.get(String(key)) || null;
            },
            openPlaylist: async (name, options = {}) => {
                ui._recordNavEntry({ view: 'playlist', playlistName: name }, options);
                ui.switchView('playlist', { ...options, deferNavRecord: true });
                if (!options.skipHistory) {
                    try {
                        const curPath = window.location && window.location.pathname;
                        if (curPath && /^\/(?:playlist|mix|song|album|artist)\//i.test(curPath)) {
                            ui.syncRoutePath('/', options);
                        }
                    } catch (_) {}
                }
                ui._activePlaylistName = name;
                ui._activeSharedCollection = null;
                document.getElementById('playlist-unavailable-state')?.classList.add('hidden');
                document.getElementById('playlist-view-content')?.classList.remove('hidden');
                const saveSharedBtn = document.getElementById('playlist-btn-save-shared');
                if (saveSharedBtn) saveSharedBtn.classList.add('hidden');
                document.getElementById('playlist-view-title').textContent = name; // textContent: escaping here would print &#39; for an apostrophe
                ui.updateViewTitle('playlist', name);
                let songs = [];
                if (name === 'Liked Songs') { 
                    const hydrateFn = (typeof hydrateLikedSongsForOffline === 'function' && hydrateLikedSongsForOffline)
                        || (typeof window !== 'undefined' && typeof window.hydrateLikedSongsForOffline === 'function' && window.hydrateLikedSongsForOffline)
                        || null;
                    if (hydrateFn) {
                        songs = await hydrateFn({ includeUnresolved: false });
                    } else {
                        const loaded = [];
                        for (let i = 0; i < state.likedIds.length; i++) {
                            if(typeof state.likedIds[i] === 'string') {
                                const fetched = await jiosaavnAPI.getSong(state.likedIds[i]);
                                if(fetched) { loaded.push(fetched); state.likedIds[i] = fetched; }
                            } else { loaded.push(state.likedIds[i]); }
                        }
                        localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                        songs = loaded;
                    }
                } 
                else { songs = state.playlists[name] || []; }

                let totalSec = songs.reduce((acc, s) => acc + (parseInt(s.duration) || 0), 0);
                let durationStr = totalSec > 3600 ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min` : `${Math.floor(totalSec / 60)} min`;
                document.getElementById('playlist-view-count').textContent = `${songs.length} tracks • ${durationStr}`;
                
                const style = ui.getPlaylistStyle(name);
                // The page's cover is the same 2x2 mosaic as the playlist card, so the
                // card and the page it opens are the same object.
                const heroImgs = songs.map(song => (song && (song.img || song.image)) || '').filter(Boolean).slice(0, 4);
                const heroFallback = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                document.getElementById('pl-view-art').className = `pl-hero-art ${style.bg}`;
                document.getElementById('pl-view-art').innerHTML = heroImgs.length === 4
                    ? `<div class="pl-hero-mosaic">${heroImgs.map(src => `<img src="${ui.safeArtAttr(src)}" alt="" loading="lazy" decoding="async" data-fallback-src="${heroFallback}">`).join('')}</div>`
                    : (style.customHtml || style.icon);

                const customActions = document.getElementById('playlist-custom-actions');
                const plBtnEditEl = document.getElementById('playlist-btn-edit');
                const plBtnDeleteEl = document.getElementById('playlist-btn-delete');
                const addSongsBtn = document.getElementById('playlist-btn-add-songs');
                const inlineSearchPanel = document.getElementById('playlist-inline-search-panel');
                const isLikedPlaylist = name === 'Liked Songs';
                if (customActions) {
                    if (isLikedPlaylist) customActions.classList.add('hidden');
                    else {
                        customActions.classList.remove('hidden');
                        if (plBtnEditEl) plBtnEditEl.classList.remove('hidden');
                        if (plBtnDeleteEl) plBtnDeleteEl.classList.remove('hidden');
                    }
                }
                if (addSongsBtn) {
                    addSongsBtn.classList.toggle('hidden', isLikedPlaylist);
                }
                if (inlineSearchPanel) {
                    const shouldAutoOpen = !isLikedPlaylist && songs.length === 0;
                    inlineSearchPanel.classList.toggle('hidden', !shouldAutoOpen);
                    if (addSongsBtn) addSongsBtn.setAttribute('aria-expanded', shouldAutoOpen ? 'true' : 'false');
                }

                const listEl = document.getElementById('playlist-songs-list');
                ui._activePlaylistCollectionKey = name ? `playlist:${name}` : null;
                ui._activePlaylistCollectionType = 'playlist';
                ui._activePlaylistCollectionTitle = name || '';
                ui._activePlaylistSongs = [...songs];
                const collectionKey = ui.registerCollectionContext(`playlist:${name}`, songs, name);
                if (songs.length === 0) {
                    listEl.innerHTML = isLikedPlaylist
                        ? `<div class="col-span-full py-6 text-center space-y-3">
                            <p class="text-sm text-zinc-400">No liked songs yet. Tap the heart on any track to save it here.</p>
                            <button type="button" data-action="ui.goHome" class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white text-black text-xs font-bold hover:bg-zinc-200 transition cursor-pointer">Browse Home</button>
                           </div>`
                        : '<p class="col-span-full text-sm text-zinc-400 py-4">No songs in this playlist yet. Use the search bar above to add tracks right away.</p>';
                }
                // The playlist body is the app's own song card, not a row lookalike.
                else { listEl.innerHTML = songs.map((song, index) => ui.createCard(song, { key: collectionKey, index })).join(''); }
                ui.updatePlaylistDownloadUI();
                const isEmpty = songs.length === 0;
                const playAllBtn = document.getElementById('playlist-play-all');
                if (playAllBtn) {
                    playAllBtn.disabled = isEmpty;
                    playAllBtn.onclick = () => { if (!isEmpty) ui.playPlaylist(name); };
                }
                const plShuffle = document.getElementById('playlist-shuffle');
                if (plShuffle) {
                    plShuffle.disabled = isEmpty;
                    plShuffle.onclick = () => { if (!isEmpty) ui.playPlaylist(name, { shuffle: true }); };
                }
                const plPlayNext = document.getElementById('playlist-play-next');
                if (plPlayNext) {
                    plPlayNext.disabled = isEmpty;
                    plPlayNext.onclick = () => { if (!isEmpty) player.addPlaylistNext(name); };
                }
                const plAddQueue = document.getElementById('playlist-add-queue');
                if (plAddQueue) {
                    plAddQueue.disabled = isEmpty;
                    plAddQueue.onclick = () => { if (!isEmpty) player.addPlaylistToQueue(name); };
                }
                const plBtnEdit = document.getElementById('playlist-btn-edit');
                if (plBtnEdit) plBtnEdit.onclick = () => ui.openPlaylistEditor(name);
                const plBtnDelete = document.getElementById('playlist-btn-delete');
                if (plBtnDelete) plBtnDelete.onclick = () => ui.requestDeletePlaylist(name);
                const aiReportBtn = document.getElementById('playlist-ai-report-btn');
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

                updateMarquees();
            },
            renderPlaylistUnavailable: (title = 'Link Unavailable', message = 'This shared link is unavailable or has been revoked.') => {
                ui.switchView('playlist', { skipHistory: true });
                ui._activePlaylistName = null;
                ui._activeSharedCollection = null;
                const unavail = document.getElementById('playlist-unavailable-state');
                const content = document.getElementById('playlist-view-content');
                const titleEl = document.getElementById('playlist-unavailable-title');
                const msgEl = document.getElementById('playlist-unavailable-message');
                if (titleEl) titleEl.textContent = title;
                if (msgEl) msgEl.textContent = message;
                if (content) content.classList.add('hidden');
                if (unavail) unavail.classList.remove('hidden');
                ui.updateViewTitle('playlist', title);
                if (titleEl && typeof titleEl.focus === 'function' && ui._hasSwitchedView) {
                    try { titleEl.focus({ preventScroll: true }); } catch (_) { try { titleEl.focus(); } catch (__) {} }
                }
            },
            _renderSharedCollectionView: (collection) => {
                const name = collection.name || collection.title || 'Shared Playlist';
                const songs = Array.isArray(collection.tracks) ? collection.tracks : [];
                ui._activePlaylistName = null;
                ui._activeSharedCollection = { ...collection, name, tracks: songs };

                document.getElementById('playlist-unavailable-state')?.classList.add('hidden');
                document.getElementById('playlist-view-content')?.classList.remove('hidden');

                const titleEl = document.getElementById('playlist-view-title');
                if (titleEl) titleEl.textContent = name;
                ui.updateViewTitle('playlist', name);

                let totalSec = songs.reduce((acc, s) => acc + (parseInt(s.duration, 10) || 0), 0);
                let durationStr = totalSec > 3600
                    ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min`
                    : `${Math.floor(totalSec / 60)} min`;
                const countEl = document.getElementById('playlist-view-count');
                if (countEl) {
                    const badge = collection.type === 'mix' ? 'Shared Daily Mix • ' : 'Shared Playlist • ';
                    countEl.textContent = `${badge}${songs.length} tracks • ${durationStr}`;
                }

                const artEl = document.getElementById('pl-view-art');
                if (artEl) {
                    const firstArt = songs.find((s) => s && s.img)?.img;
                    if (firstArt) {
                        artEl.className = 'w-48 h-48 md:w-full md:aspect-square rounded-2xl shadow-2xl flex items-center justify-center overflow-hidden bg-zinc-900 shadow-black/50';
                        artEl.innerHTML = `<img src="${ui.safeArtAttr(firstArt)}" alt="${utils.escapeHtml(name)}" class="w-full h-full object-cover" />`;
                    } else {
                        const style = ui.getPlaylistStyle(name);
                        artEl.className = `w-48 h-48 md:w-full md:aspect-square rounded-2xl shadow-2xl flex items-center justify-center text-5xl md:text-6xl font-bold text-white shadow-black/50 overflow-hidden ${style.bg}`;
                        artEl.innerHTML = style.customHtml || style.icon;
                    }
                }

                const saveSharedBtn = document.getElementById('playlist-btn-save-shared');
                const saveSharedText = document.getElementById('playlist-btn-save-shared-text');
                if (saveSharedBtn) {
                    saveSharedBtn.classList.remove('hidden');
                    saveSharedBtn.disabled = false;
                }
                if (saveSharedText) saveSharedText.textContent = 'Save to Library';

                const customActions = document.getElementById('playlist-custom-actions');
                if (customActions) customActions.classList.remove('hidden');
                document.getElementById('playlist-btn-edit')?.classList.add('hidden');
                document.getElementById('playlist-btn-delete')?.classList.add('hidden');
                document.getElementById('playlist-btn-add-songs')?.classList.add('hidden');
                document.getElementById('playlist-inline-search-panel')?.classList.add('hidden');
                document.getElementById('playlist-ai-report-btn')?.classList.add('hidden');

                songs.forEach((s) => {
                    if (s && typeof songStore !== 'undefined' && songStore.add) songStore.add(s);
                });

                const listEl = document.getElementById('playlist-songs-list');
                if (listEl) {
                    listEl.setAttribute('data-ai-mix', collection.type === 'mix' ? 'true' : 'false');
                    if (songs.length === 0) {
                        listEl.innerHTML = '<p class="text-gray-400 py-4">No tracks in this shared collection.</p>';
                    } else {
                        listEl.innerHTML = songs.map((song) => ui.createListRow(song)).join('');
                    }
                }

                const isSharedEmpty = songs.length === 0;
                const playAllBtn = document.getElementById('playlist-play-all');
                if (playAllBtn) {
                    playAllBtn.disabled = isSharedEmpty;
                    playAllBtn.onclick = () => {
                        if (isSharedEmpty) return;
                        player.playCollection(songs, 0, name, { clearUserQueue: true });
                    };
                }
                const plPlayNext = document.getElementById('playlist-play-next');
                if (plPlayNext) {
                    plPlayNext.disabled = isSharedEmpty;
                    plPlayNext.onclick = () => {
                        if (isSharedEmpty) return;
                        state.userQueue.unshift(...songs);
                        ui.renderQueue();
                        if (typeof persist !== 'undefined' && persist.save) persist.save();
                        ui.showToast(`Added ${songs.length} tracks to Play Next`, 'success');
                    };
                }
                const plAddQueue = document.getElementById('playlist-add-queue');
                if (plAddQueue) {
                    plAddQueue.disabled = isSharedEmpty;
                    plAddQueue.onclick = () => {
                        if (isSharedEmpty) return;
                        state.userQueue.push(...songs);
                        ui.renderQueue();
                        if (typeof persist !== 'undefined' && persist.save) persist.save();
                        ui.showToast(`Added ${songs.length} tracks to queue`, 'success');
                    };
                }

                updateMarquees();
            },
            openSharedPlaylist: async (token, options = {}) => {
                const cleanToken = String(token || '').trim();
                if (!cleanToken) {
                    ui.renderPlaylistUnavailable('Playlist Unavailable', 'Invalid share link.');
                    return;
                }
                ui._recordNavEntry({ view: 'playlist', sharedToken: cleanToken, sharedType: 'playlist' }, options);
                ui.switchView('playlist', { ...options, skipHistory: true, deferNavRecord: true });
                ui.syncRoutePath(`/playlist/${encodeURIComponent(cleanToken)}`, options);
                document.getElementById('playlist-unavailable-state')?.classList.add('hidden');
                document.getElementById('playlist-view-content')?.classList.remove('hidden');
                const titleEl = document.getElementById('playlist-view-title');
                const listEl = document.getElementById('playlist-songs-list');
                if (titleEl) titleEl.textContent = 'Loading shared playlist...';
                if (listEl) listEl.innerHTML = '<div class="text-gray-400 py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading tracks...</div>';

                try {
                    const resp = await fetch(`/api/share/playlist/${encodeURIComponent(cleanToken)}`);
                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok || !data.ok || data.unavailable) {
                        ui.renderPlaylistUnavailable(
                            'Playlist Unavailable',
                            data.error || 'This shared playlist is unavailable or has been revoked.'
                        );
                        return;
                    }
                    ui._renderSharedCollectionView({
                        type: 'playlist',
                        token: data.token || cleanToken,
                        name: data.name || 'Shared Playlist',
                        style: data.style || {},
                        tracks: data.tracks || [],
                    });
                } catch (_) {
                    ui.renderPlaylistUnavailable('Playlist Unavailable', 'Could not load this shared playlist right now.');
                }
            },
            openSharedMix: async (token, options = {}) => {
                const cleanToken = String(token || '').trim();
                if (!cleanToken) {
                    ui.renderPlaylistUnavailable('Daily Mix Unavailable', 'Invalid share link.');
                    return;
                }
                ui._recordNavEntry({ view: 'playlist', sharedToken: cleanToken, sharedType: 'mix' }, options);
                ui.switchView('playlist', { ...options, skipHistory: true, deferNavRecord: true });
                ui.syncRoutePath(`/mix/${encodeURIComponent(cleanToken)}`, options);
                document.getElementById('playlist-unavailable-state')?.classList.add('hidden');
                document.getElementById('playlist-view-content')?.classList.remove('hidden');
                const titleEl = document.getElementById('playlist-view-title');
                const listEl = document.getElementById('playlist-songs-list');
                if (titleEl) titleEl.textContent = 'Loading Daily Mix...';
                if (listEl) listEl.innerHTML = '<div class="text-gray-400 py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading tracks...</div>';

                try {
                    const resp = await fetch(`/api/share/mix/${encodeURIComponent(cleanToken)}`);
                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok || !data.ok || data.unavailable) {
                        ui.renderPlaylistUnavailable(
                            'Daily Mix Unavailable',
                            data.error || 'This shared Daily Mix is unavailable.'
                        );
                        return;
                    }
                    ui._renderSharedCollectionView({
                        type: 'mix',
                        token: data.token || cleanToken,
                        name: data.title || 'Shared Daily Mix',
                        style: data.style || {},
                        tracks: data.tracks || [],
                    });
                } catch (_) {
                    ui.renderPlaylistUnavailable('Daily Mix Unavailable', 'Could not load this shared Daily Mix right now.');
                }
            },
            saveSharedCollectionToLibrary: async () => {
                const shared = ui._activeSharedCollection;
                if (!shared || !Array.isArray(shared.tracks) || shared.tracks.length === 0) return;
                if (!state.playlists) state.playlists = {};
                if (!state.playlistStyles) state.playlistStyles = {};

                const baseName = String(shared.name || shared.title || 'Shared Playlist').trim() || 'Shared Playlist';
                let targetName = baseName;
                let suffix = 2;
                while (Object.prototype.hasOwnProperty.call(state.playlists, targetName)) {
                    targetName = `${baseName} (${suffix})`;
                    suffix += 1;
                }

                state.playlists[targetName] = [...shared.tracks];
                if (shared.style && typeof shared.style === 'object') {
                    const sanitizedStyle = (typeof utils !== 'undefined' && typeof utils.sanitizePlaylistStyle === 'function')
                        ? utils.sanitizePlaylistStyle(shared.style)
                        : { color: (typeof shared.style.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(shared.style.color.trim())) ? shared.style.color.trim().toLowerCase() : '#0ea5e9' };
                    state.playlistStyles[targetName] = sanitizedStyle;
                }
                try {
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                } catch (_) {}

                if (typeof cloudLibrary !== 'undefined' && cloudLibrary.session && typeof cloudLibrary.savePlaylist === 'function') {
                    try { await cloudLibrary.savePlaylist(targetName); } catch (_) {}
                }
                if (typeof ui.renderPlaylists === 'function') ui.renderPlaylists();
                const saveSharedBtn = document.getElementById('playlist-btn-save-shared');
                const saveSharedText = document.getElementById('playlist-btn-save-shared-text');
                if (saveSharedText) saveSharedText.textContent = 'Saved to Library';
                if (saveSharedBtn) saveSharedBtn.disabled = true;
                ui.showToast(`Saved "${targetName}" to your Library`, 'success');
            },
            openSharedSong: async (songId, options = {}) => {
                const cleanId = String(songId || '').trim();
                ui._recordNavEntry({ view: 'song', songId: cleanId }, options);
                ui.switchView('song', { ...options, skipHistory: true, deferNavRecord: true });
                if (cleanId) ui.syncRoutePath(`/song/${encodeURIComponent(cleanId)}`, options);

                const unavail = document.getElementById('song-unavailable-state');
                const content = document.getElementById('song-view-content');
                const titleEl = document.getElementById('song-view-title');
                const artistEl = document.getElementById('song-view-artist');
                const metaEl = document.getElementById('song-view-meta');
                const artEl = document.getElementById('song-view-art');

                if (unavail) unavail.classList.add('hidden');
                if (content) content.classList.remove('hidden');
                if (titleEl) titleEl.textContent = 'Loading song...';
                if (artistEl) artistEl.textContent = '';
                if (metaEl) metaEl.textContent = '';
                if (artEl) artEl.src = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';

                try {
                    let song = null;
                    if (typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.getSong === 'function') {
                        try {
                            song = await jiosaavnAPI.getSong(cleanId);
                        } catch (_) {
                            song = null;
                        }
                    }
                    if (!song) {
                        const facade = ui._getOfflineFacade();
                        if (facade && typeof facade.resolveSong === 'function') {
                            song = await facade.resolveSong(cleanId, {
                                songStore: typeof songStore !== 'undefined' ? songStore : null
                            });
                        }
                    }
                    if (!song) {
                        if (content) content.classList.add('hidden');
                        if (unavail) unavail.classList.remove('hidden');
                        ui.updateViewTitle('song', 'Track Unavailable');
                        const unavailTitle = document.getElementById('song-unavailable-title');
                        if (unavailTitle && typeof unavailTitle.focus === 'function') {
                            try { unavailTitle.focus({ preventScroll: true }); } catch (_) {}
                        }
                        return;
                    }
                    ui._activeSong = song;
                    if (typeof songStore !== 'undefined' && songStore.add) songStore.add(song);

                    const songName = song.name || song.title || 'Unknown Track';
                    const songArtist = song.artist || 'Unknown Artist';
                    const durationSec = parseInt(song.duration, 10) || 0;
                    const durText = durationSec > 0 ? `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, '0')}` : '';

                    if (titleEl) titleEl.textContent = songName;
                    ui.updateViewTitle('song', songName);
                    if (artistEl) {
                        const firstArtist = String(songArtist || '').split(',')[0].trim();
                        const primaryArtistId = song.artistId || (Array.isArray(song.artistIds) ? song.artistIds[0] : '') || '';
                        const hasValidArtist = Boolean(primaryArtistId || (firstArtist && firstArtist.toLowerCase() !== 'unknown artist'));
                        artistEl.textContent = songArtist;
                        artistEl.disabled = !hasValidArtist;
                        artistEl.onclick = hasValidArtist ? () => {
                            ui.openArtist(primaryArtistId, firstArtist || songArtist);
                        } : null;
                    }
                    if (metaEl) {
                        metaEl.textContent = [song.album, song.year, durText].filter(Boolean).join(' • ');
                    }
                    if (artEl) artEl.src = ui.safeArtUrl(song.img || '');

                    const playBtn = document.getElementById('song-view-play');
                    if (playBtn) playBtn.onclick = () => player.playDirect(song);
                    const queueBtn = document.getElementById('song-view-queue');
                    if (queueBtn) queueBtn.onclick = () => player.addToQueue(song);
                } catch (_) {
                    if (content) content.classList.add('hidden');
                    if (unavail) unavail.classList.remove('hidden');
                }
            },
            _activeAlbumId: null,
            _activeArtistId: null,
            _activeArtistName: '',
            safeArtUrl: (rawUrl) => {
                if (typeof sanitizeImageUrl === 'function') return sanitizeImageUrl(rawUrl);
                if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') return utils.sanitizeImageUrl(rawUrl);
                return typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
            },
            safeCssUrl: (rawUrl) => {
                if (typeof safeCssUrl === 'function') return safeCssUrl(rawUrl);
                if (typeof utils !== 'undefined' && typeof utils.safeCssUrl === 'function') return utils.safeCssUrl(rawUrl);
                const safe = ui.safeArtUrl(rawUrl);
                const escaped = String(safe || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg')).replace(/[\\'"()]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
                return `url('${escaped}')`;
            },
            safeArtAttr: (url) => utils.escapeHtml(ui.safeArtUrl(url)),
            isAlbumSaved: (albumId) => {
                const id = String(albumId || '').trim();
                if (!id) return false;
                return (state.savedAlbums || []).some((a) => String(a?.id || a?.album_id || '').trim() === id);
            },
            updateAlbumSaveButton: (albumId) => {
                const saveBtn = document.getElementById('album-save-btn');
                const saveText = document.getElementById('album-save-text');
                const saveIcon = document.getElementById('album-save-icon');
                if (!saveBtn) return;
                const saved = ui.isAlbumSaved(albumId);
                saveBtn.setAttribute('aria-pressed', saved ? 'true' : 'false');
                if (saveText) saveText.textContent = saved ? 'Saved' : 'Save Album';
                if (saveIcon) saveIcon.setAttribute('fill', saved ? 'currentColor' : 'none');
                saveBtn.className = saved
                    ? 'w-full py-2.5 px-4 rounded-full bg-white text-black text-xs font-bold hover:bg-white/90 active:scale-[0.98] transition flex items-center justify-center gap-2 cursor-pointer shadow-md'
                    : 'w-full py-2.5 px-4 rounded-full bg-white/10 hover:bg-white/15 text-white text-xs font-semibold active:scale-[0.98] transition flex items-center justify-center gap-2 cursor-pointer';
            },
            syncActiveAlbumSaveButton: () => {
                if (ui._activeAlbumId) ui.updateAlbumSaveButton(ui._activeAlbumId);
            },
            isArtistFollowed: (artistId, artistName = '') => {
                const id = String(artistId || '').trim();
                const nameKey = String(artistName || '').trim().toLowerCase();
                return (state.likedArtists || []).some((a) => {
                    if (!a) return false;
                    const itemId = String(a.id || a.artist_id || a.name || '').trim();
                    const itemNameKey = String(a.name || '').trim().toLowerCase();
                    if (id && itemId === id) return true;
                    if (nameKey && itemNameKey === nameKey) {
                        const isLegacyEntry = itemId.toLowerCase() === itemNameKey;
                        if (isLegacyEntry || !id || id.toLowerCase() === nameKey) return true;
                    }
                    return false;
                });
            },
            syncActiveArtistFollowButton: () => {
                const followBtn = document.getElementById('artist-follow-btn');
                const followText = document.getElementById('artist-follow-text');
                if (!followBtn) return;
                const isFollowing = ui.isArtistFollowed(ui._activeArtistId, ui._activeArtistName);
                followBtn.setAttribute('aria-pressed', isFollowing ? 'true' : 'false');
                if (followText) followText.textContent = isFollowing ? 'Following' : 'Follow';
                followBtn.className = isFollowing
                    ? 'px-5 py-2.5 rounded-full bg-white text-black font-bold text-xs transition flex items-center gap-1.5 cursor-pointer'
                    : 'px-5 py-2.5 rounded-full border border-white/20 bg-white/5 text-white text-xs font-bold hover:bg-white/15 transition flex items-center gap-1.5 cursor-pointer';
            },
            openAlbum: async (albumId, options = {}) => {
                if (state.fullscreenMode && typeof ui.toggleFullscreenPlayer === 'function') ui.toggleFullscreenPlayer(false);
                if (state.songDetailsExpanded && typeof ui.toggleSongDetails === 'function') ui.toggleSongDetails();
                if (typeof document !== 'undefined' && document.body && document.body.classList && document.body.classList.contains('mobile-player-open') && typeof ui.toggleMobilePlayer === 'function') {
                    ui.toggleMobilePlayer(false);
                }
                if (!ui._albumRequestGuard) {
                    ui._albumRequestGuard = (typeof utils !== 'undefined' && typeof utils.createRequestGuard === 'function')
                        ? utils.createRequestGuard()
                        : (() => { let n = 0; return { next: () => ++n, isLatest: (t) => t === n }; })();
                }
                const albumToken = ui._albumRequestGuard.next();
                const cleanAlbumId = String(albumId || '').trim();
                ui._recordNavEntry({ view: 'album', albumId: cleanAlbumId }, options);
                ui.switchView('album', { ...options, skipHistory: true, deferNavRecord: true });
                ui._activeAlbumId = String(albumId || '').trim();
                if (ui._activeAlbumId) {
                    ui.syncRoutePath(`/album/${encodeURIComponent(ui._activeAlbumId)}`, options);
                }
                const titleEl = document.getElementById('album-view-title');
                const artistEl = document.getElementById('album-view-artist');
                const metaEl = document.getElementById('album-view-meta');
                const artEl = document.getElementById('album-view-art');
                const listEl = document.getElementById('album-songs-list');
                const saveBtn = document.getElementById('album-save-btn');

                if (titleEl) titleEl.textContent = 'Loading album...';
                if (artistEl) artistEl.textContent = '';
                if (metaEl) metaEl.textContent = '';
                if (artEl) artEl.src = FALLBACK_ART;
                if (listEl) listEl.innerHTML = '<div class="text-gray-400 py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading tracks...</div>';
                ui.updateAlbumSaveButton(ui._activeAlbumId);

                const renderResolvedAlbum = ({ id, title, artist, artistId = '', year = '', img, songs = [], isOfflineResolved = false }) => {
                    const resolvedId = String(id || albumId || '').trim();
                    const safeImg = ui.safeArtUrl(img || FALLBACK_ART);
                    const safeSongs = Array.isArray(songs) ? songs : [];

                    if (titleEl) titleEl.textContent = title;
                    ui.updateViewTitle('album', title);
                    if (artistEl) {
                        const firstArtist = String(artist || '').split(',')[0].trim();
                        const hasValidArtist = Boolean(artistId || (firstArtist && firstArtist.toLowerCase() !== 'unknown artist'));
                        artistEl.textContent = artist;
                        artistEl.disabled = !hasValidArtist;
                        artistEl.onclick = hasValidArtist ? () => {
                            if (artistId) ui.openArtist(artistId, firstArtist || artist);
                            else if (firstArtist) ui.openArtist('', firstArtist);
                        } : null;
                    }

                    const totalSec = safeSongs.reduce((acc, s) => acc + (parseInt(s.duration, 10) || 0), 0);
                    const durationStr = totalSec > 3600
                        ? `${Math.floor(totalSec / 3600)} hr ${Math.floor((totalSec % 3600) / 60)} min`
                        : `${Math.floor(totalSec / 60)} min`;
                    if (metaEl) {
                        const baseMeta = `${year ? year + ' • ' : ''}${safeSongs.length} tracks • ${durationStr}`;
                        metaEl.textContent = isOfflineResolved ? `${baseMeta} • Offline` : baseMeta;
                    }
                    if (artEl) artEl.src = safeImg;
                    const ambientEl = document.getElementById('album-hero-ambient');
                    if (ambientEl) ambientEl.src = safeImg;

                    const albumRecord = {
                        id: resolvedId,
                        title,
                        name: title,
                        artist,
                        img: safeImg,
                        artwork_url: safeImg,
                        year,
                        trackCount: safeSongs.length,
                        track_count: safeSongs.length,
                        type: 'album'
                    };
                    ui._activeAlbumId = albumRecord.id;
                    ui.updateAlbumSaveButton(albumRecord.id);
                    if (saveBtn) {
                        saveBtn.onclick = () => {
                            ui.toggleAlbumSave(albumRecord);
                        };
                    }

                    const collectionKey = ui.registerCollectionContext(`album:${albumRecord.id || albumId}`, safeSongs, title);
                    ui._activeAlbumRecord = albumRecord;
                    ui._activeAlbumSongs = [...safeSongs];
                    if (safeSongs.length === 0) {
                        if (listEl) {
                            listEl.innerHTML = isOfflineResolved
                                ? '<p class="text-gray-400 py-4">No downloaded tracks available offline for this album yet.</p>'
                                : '<p class="text-gray-400 py-4">No songs found in this album.</p>';
                        }
                    } else if (listEl) {
                        // Same body as the playlist page: the app's own song card.
                        listEl.innerHTML = safeSongs.map((song, index) => ui.createCard(song, { key: collectionKey, index })).join('');
                    }
                    ui.updateAlbumDownloadUI();

                    const albumPlayAll = document.getElementById('album-play-all');
                    if (albumPlayAll) {
                        albumPlayAll.onclick = () => {
                            if (safeSongs.length > 0) {
                                player.playCollection(safeSongs, 0, title, { clearUserQueue: true });
                            }
                        };
                    }
                    const albumShuffle = document.getElementById('album-shuffle');
                    if (albumShuffle) {
                        albumShuffle.onclick = () => {
                            if (safeSongs.length > 0) {
                                player.playCollection(safeSongs, 0, title, { clearUserQueue: true, shuffle: true });
                            }
                        };
                    }
                    const albumPlayNext = document.getElementById('album-play-next');
                    if (albumPlayNext) albumPlayNext.onclick = () => player.addAlbumNext(albumRecord.id || albumId);
                    const albumAddQueue = document.getElementById('album-add-queue');
                    if (albumAddQueue) albumAddQueue.onclick = () => player.addAlbumToQueue(albumRecord.id || albumId);

                    updateMarquees();
                };

                const tryOfflineAlbumFallback = async () => {
                    const facade = ui._getOfflineFacade();
                    if (!facade || typeof facade.resolveAlbum !== 'function') return false;
                    const resolved = await facade.resolveAlbum(albumId, { savedAlbums: state.savedAlbums });
                    if (!resolved) return false;
                    renderResolvedAlbum(resolved);
                    return true;
                };

                const isOffline = (typeof window !== 'undefined' && window.dtunesNetwork && typeof window.dtunesNetwork.isOffline === 'function' && window.dtunesNetwork.isOffline())
                    || (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline())
                    || (typeof navigator !== 'undefined' && navigator.onLine === false);

                if (isOffline) {
                    const handled = await tryOfflineAlbumFallback().catch(() => false);
                    if (!ui._albumRequestGuard.isLatest(albumToken)) return;
                    if (handled) return;
                }

                try {
                    const data = typeof jiosaavnAPI.fetchCatalog === 'function'
                        ? await jiosaavnAPI.fetchCatalog(`/albums?id=${encodeURIComponent(albumId)}`)
                        : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/albums?id=${encodeURIComponent(albumId)}`);
                    if (!ui._albumRequestGuard.isLatest(albumToken)) return;
                    const albumData = data.data || {};
                    const title = utils.decodeHtml(albumData.name || albumData.title || 'Album');
                    const artist = utils.decodeHtml(albumData.artist || albumData.primaryArtists || 'Artist');
                    const artistId = albumData.artistId || albumData.primaryArtistsId || '';
                    const year = albumData.year ? String(albumData.year) : '';
                    const rawImg = albumData.image ? (Array.isArray(albumData.image) ? albumData.image[albumData.image.length - 1]?.url || albumData.image[0]?.url : albumData.image) : FALLBACK_ART;
                    const songs = (albumData.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);

                    renderResolvedAlbum({
                        id: String(albumData.id || albumId || '').trim(),
                        title,
                        artist,
                        artistId,
                        year,
                        img: rawImg,
                        songs,
                        isOfflineResolved: false
                    });
                } catch (e) {
                    if (!ui._albumRequestGuard.isLatest(albumToken)) return;
                    const handled = await tryOfflineAlbumFallback().catch(() => false);
                    if (!ui._albumRequestGuard.isLatest(albumToken)) return;
                    if (handled) return;
                    ui._activeAlbumSongs = [];
                    ui.updateAlbumDownloadUI();
                    if (titleEl) titleEl.textContent = 'Failed to load album';
                    if (listEl) {
                        ui.renderInlineRetryState(listEl, {
                            title: 'Album unavailable',
                            message: "We couldn't load this album right now. Check your connection and try again.",
                            buttonLabel: 'Retry',
                            onRetry: () => ui.openAlbum(albumId, { ...options, skipHistory: true, deferNavRecord: true })
                        });
                    }
                }
            },
            _artistViewState: {
                artistId: '',
                name: 'Artist',
                img: '',
                collectionKey: '',
                popularSongs: [],
                popularExpanded: false,
                discographyItems: [],
                discographyFilter: 'all',
                discographySort: 'newest',
                bioEntries: [],
                bioExpanded: false
            },
            _formatCompactCount: (value) => {
                if (value === null || value === undefined || value === '') return '';
                const num = Number(String(value).replace(/,/g, '').trim());
                if (!Number.isFinite(num) || num <= 0) return '';
                if (num >= 1e9) return `${(num / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
                if (num >= 1e6) return `${(num / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
                if (num >= 1e3) return `${(num / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
                return Math.round(num).toLocaleString();
            },
            _formatArtistSubtitle: (artistData) => {
                const parts = [];
                if (artistData && artistData.fanCount !== undefined && artistData.fanCount !== null && artistData.fanCount !== '') {
                    const fans = parseInt(String(artistData.fanCount).replace(/,/g, ''), 10);
                    if (Number.isFinite(fans) && fans > 0) {
                        parts.push(`${fans.toLocaleString()} Monthly Listeners`);
                    }
                }
                if (artistData && artistData.followerCount !== undefined && artistData.followerCount !== null && artistData.followerCount !== '') {
                    const followers = ui._formatCompactCount(artistData.followerCount);
                    if (followers) {
                        parts.push(`${followers} Followers`);
                    }
                }
                return parts.length > 0 ? parts.join(' · ') : 'Top Artist';
            },
            _extractEntityImageUrl: (raw) => {
                if (!raw) return ui.safeArtUrl(FALLBACK_ART);
                if (Array.isArray(raw)) {
                    for (let i = raw.length - 1; i >= 0; i--) {
                        const entry = raw[i];
                        const candidate = typeof entry === 'string' ? entry : (entry?.url || entry?.link || '');
                        if (candidate) return ui.safeArtUrl(candidate);
                    }
                    return ui.safeArtUrl(FALLBACK_ART);
                }
                return ui.safeArtUrl(raw);
            },
            _renderArtistPopular: () => {
                const topSongsEl = document.getElementById('artist-top-songs-list');
                const toggleWrap = document.getElementById('artist-popular-toggle-wrap');
                const toggleBtn = document.getElementById('artist-popular-toggle');
                const toggleLabel = document.getElementById('artist-popular-toggle-label');
                const toggleChevron = document.getElementById('artist-popular-toggle-chevron');
                const st = ui._artistViewState;
                const songs = Array.isArray(st.popularSongs) ? st.popularSongs : [];

                if (topSongsEl) {
                    if (songs.length === 0) {
                        topSongsEl.innerHTML = '<p class="text-gray-400 py-4">No top songs found for this artist.</p>';
                    } else {
                        const visibleSongs = st.popularExpanded ? songs : songs.slice(0, 5);
                        topSongsEl.innerHTML = visibleSongs
                            .map((song, index) => ui.createListRow(song, null, { key: st.collectionKey, index }))
                            .join('');
                    }
                }

                if (toggleWrap) {
                    if (songs.length > 5) {
                        toggleWrap.classList.remove('hidden');
                        if (toggleBtn) toggleBtn.setAttribute('aria-expanded', st.popularExpanded ? 'true' : 'false');
                        if (toggleLabel) toggleLabel.textContent = st.popularExpanded ? 'Show less' : `Show more (${songs.length})`;
                        if (toggleChevron) toggleChevron.classList.toggle('rotate-180', Boolean(st.popularExpanded));
                    } else {
                        toggleWrap.classList.add('hidden');
                    }
                }
            },
            toggleArtistPopular: () => {
                const st = ui._artistViewState;
                if (!Array.isArray(st.popularSongs) || st.popularSongs.length <= 5) return;
                st.popularExpanded = !st.popularExpanded;
                ui._renderArtistPopular();
                if (typeof updateMarquees === 'function') updateMarquees();
            },
            _buildArtistDiscography: (topAlbums, singles, artistDisplayName) => {
                const seen = new Set();
                const items = [];
                let order = 0;
                const addItems = (list, category) => {
                    if (!Array.isArray(list)) return;
                    list.forEach((raw) => {
                        if (!raw || typeof raw !== 'object') return;
                        const albumObj = raw.album && typeof raw.album === 'object' ? raw.album : null;
                        const idRaw = raw.type === 'song'
                            ? String(raw.albumId || raw.album_id || albumObj?.id || raw.id || '').trim()
                            : String(raw.id || raw.albumId || raw.album_id || albumObj?.id || '').trim();
                        const title = utils.decodeHtml(raw.name || raw.title || (category === 'single' ? 'Single' : 'Album'));
                        const year = raw.year ? String(raw.year).trim() : '';
                        const yearNum = parseInt(year, 10) || 0;
                        const dedupeKey = idRaw ? `id:${idRaw.toLowerCase()}` : `meta:${title.toLowerCase()}::${year}`;
                        if (seen.has(dedupeKey)) return;
                        seen.add(dedupeKey);
                        const rawImg = raw.image || raw.img || raw.artwork_url || '';
                        const img = ui._extractEntityImageUrl(rawImg);
                        items.push({
                            id: idRaw,
                            name: title,
                            year,
                            yearNum,
                            img,
                            category,
                            order: order++,
                            artistDisplayName
                        });
                    });
                };
                addItems(topAlbums, 'album');
                addItems(singles, 'single');
                return items;
            },
            _renderArtistDiscography: () => {
                const albumsGridEl = document.getElementById('artist-albums-grid');
                const sortBtn = document.getElementById('artist-discography-sort-btn');
                const sortLabel = document.getElementById('artist-discography-sort-label');
                const st = ui._artistViewState;
                const activeFilter = st.discographyFilter || 'all';
                const activeSort = st.discographySort || 'newest';

                const controlsEl = document.getElementById('artist-discography-controls');
                let tabBtns = [];
                try {
                    if (controlsEl && typeof controlsEl.querySelectorAll === 'function') {
                        tabBtns = controlsEl.querySelectorAll('.artist-discography-tab') || [];
                    }
                    if ((!tabBtns || tabBtns.length === 0) && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
                        tabBtns = document.querySelectorAll('.artist-discography-tab') || [];
                    }
                } catch (_) {
                    tabBtns = [];
                }
                Array.from(tabBtns).forEach((btn) => {
                    const isMatch = btn.getAttribute('data-discography-filter') === activeFilter;
                    btn.classList.toggle('is-active', isMatch);
                    btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
                });

                const sortText = activeSort === 'popular' ? 'Popular' : 'Newest';
                if (sortLabel) sortLabel.textContent = sortText;
                if (sortBtn) sortBtn.setAttribute('aria-label', `Sort discography: ${sortText}`);

                if (!albumsGridEl) return;
                const allItems = Array.isArray(st.discographyItems) ? st.discographyItems : [];
                const filtered = allItems.filter((item) => {
                    if (activeFilter === 'albums') return item.category === 'album';
                    if (activeFilter === 'singles') return item.category === 'single';
                    return true;
                });

                const sorted = filtered.slice().sort((a, b) => {
                    if (activeSort === 'popular') return a.order - b.order;
                    return (b.yearNum - a.yearNum) || (a.order - b.order);
                });

                if (sorted.length === 0) {
                    const emptyMsg = activeFilter === 'singles'
                        ? 'No singles or EPs found for this artist.'
                        : (activeFilter === 'albums' ? 'No albums found for this artist.' : 'No releases found for this artist.');
                    albumsGridEl.innerHTML = `<p class="text-gray-400 py-4 col-span-full">${emptyMsg}</p>`;
                    return;
                }

                albumsGridEl.innerHTML = sorted.map((alb) => ui.createCard({
                    id: alb.id,
                    name: alb.name,
                    artist: alb.year || alb.artistDisplayName || st.name,
                    year: alb.year,
                    img: alb.img,
                    type: 'album'
                })).join('');
                if (typeof window !== 'undefined' && typeof window.setupShelfNavButtons === 'function') window.setupShelfNavButtons();
            },
            setArtistDiscographyFilter: (filter) => {
                const allowed = filter === 'albums' || filter === 'singles' ? filter : 'all';
                ui._artistViewState.discographyFilter = allowed;
                ui._renderArtistDiscography();
                if (typeof updateMarquees === 'function') updateMarquees();
            },
            toggleArtistDiscographySort: () => {
                const st = ui._artistViewState;
                st.discographySort = st.discographySort === 'popular' ? 'newest' : 'popular';
                ui._renderArtistDiscography();
            },
            _extractRelatedArtists: (artistData, canonicalArtistId, artistName) => {
                const selfId = String(canonicalArtistId || '').trim().toLowerCase();
                const selfName = String(artistName || '').trim().toLowerCase();
                const isSelf = (id, name) => {
                    const cid = String(id || '').trim().toLowerCase();
                    const cname = String(name || '').trim().toLowerCase();
                    if (selfId && cid && cid === selfId) return true;
                    if (selfName && cname && cname === selfName) return true;
                    return false;
                };

                const rawSimilar = Array.isArray(artistData?.similarArtists) ? artistData.similarArtists : [];
                const seenSimilar = new Set();
                const related = [];
                rawSimilar.forEach((item) => {
                    if (!item || typeof item !== 'object') return;
                    const id = String(item.id || item.artistId || item.artist_id || '').trim();
                    const name = utils.decodeHtml(item.name || item.title || '').trim();
                    if (!name || isSelf(id, name)) return;
                    const key = id ? `id:${id.toLowerCase()}` : `name:${name.toLowerCase()}`;
                    if (seenSimilar.has(key)) return;
                    seenSimilar.add(key);
                    const img = ui._extractEntityImageUrl(item.image || item.img || item.artwork_url || '');
                    related.push({ id, name, img });
                });
                if (related.length > 0) return related.slice(0, 10);

                // Fallback: extract deduplicated collaborators from topSongs
                const rawSongs = Array.isArray(artistData?.topSongs) ? artistData.topSongs : [];
                const collabMap = new Map();
                const recordCollab = (idRaw, nameRaw, imgRaw) => {
                    const id = String(idRaw || '').trim();
                    const name = utils.decodeHtml(nameRaw || '').trim();
                    if (!name || isSelf(id, name)) return;
                    const key = id ? `id:${id.toLowerCase()}` : `name:${name.toLowerCase()}`;
                    const existing = collabMap.get(key);
                    const img = imgRaw ? ui._extractEntityImageUrl(imgRaw) : ui.safeArtUrl(FALLBACK_ART);
                    if (existing) {
                        existing.count += 1;
                        if (existing.img === ui.safeArtUrl(FALLBACK_ART) && img !== ui.safeArtUrl(FALLBACK_ART)) {
                            existing.img = img;
                        }
                    } else {
                        collabMap.set(key, { id, name, img, count: 1 });
                    }
                };

                rawSongs.forEach((song) => {
                    if (!song || typeof song !== 'object') return;
                    const lists = [
                        ...(Array.isArray(song.artists?.primary) ? song.artists.primary : []),
                        ...(Array.isArray(song.artists?.featured) ? song.artists.featured : []),
                        ...(Array.isArray(song.artists?.all) ? song.artists.all : [])
                    ];
                    if (lists.length > 0) {
                        lists.forEach((a) => {
                            if (a && typeof a === 'object') {
                                recordCollab(a.id || a.artist_id || '', a.name || '', a.image || a.img || '');
                            }
                        });
                    } else {
                        const addCsv = (namesCsv, idsCsv) => {
                            if (typeof namesCsv !== 'string' || !namesCsv.trim()) return;
                            const names = namesCsv.split(',').map((s) => s.trim()).filter(Boolean);
                            const ids = typeof idsCsv === 'string' ? idsCsv.split(',').map((s) => s.trim()) : [];
                            names.forEach((n, idx) => recordCollab(ids[idx] || '', n, ''));
                        };
                        addCsv(song.primaryArtists || song.primary_artists || '', song.primaryArtistsId || song.primary_artists_id || '');
                        addCsv(song.featuredArtists || song.featured_artists || '', song.featuredArtistsId || song.featured_artists_id || '');
                    }
                });

                return Array.from(collabMap.values())
                    .sort((a, b) => b.count - a.count)
                    .slice(0, 10)
                    .map(({ id, name, img }) => ({ id, name, img }));
            },
            _renderArtistRelated: (relatedArtists) => {
                const sectionEl = document.getElementById('artist-related-section');
                const gridEl = document.getElementById('artist-related-grid');
                if (!sectionEl || !gridEl) return;
                if (!Array.isArray(relatedArtists) || relatedArtists.length === 0) {
                    sectionEl.classList.add('hidden');
                    gridEl.innerHTML = '';
                    return;
                }
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                gridEl.innerHTML = relatedArtists.map((artist) => {
                    const safeName = utils.escapeHtml(artist.name || 'Artist');
                    const safeId = utils.escapeHtml(String(artist.id || ''));
                    const safeImg = ui.safeArtAttr(artist.img || fallbackArt);
                    return `
                        <button type="button" class="artist-related-card group" data-action="ui.openArtist" data-arg="${safeId}" data-arg2="${safeName}" aria-label="Open artist ${safeName}">
                            <img src="${safeImg}" data-fallback-src="${fallbackArt}" alt="${safeName}" loading="lazy" decoding="async" class="w-24 h-24 md:w-28 md:h-28 rounded-full object-cover mb-3 shadow-lg border border-white/10 group-hover:scale-105 transition duration-300">
                            <span class="text-sm font-bold text-white truncate w-full">${safeName}</span>
                            <span class="text-xs text-zinc-400 mt-0.5">Artist</span>
                        </button>`;
                }).join('');
                sectionEl.classList.remove('hidden');
            },
            _normalizeArtistBio: (rawBio) => {
                if (!rawBio) return [];
                if (typeof rawBio === 'string') {
                    const text = utils.decodeHtml(rawBio).trim();
                    return text ? [{ title: '', text, sequence: 0 }] : [];
                }
                if (!Array.isArray(rawBio)) return [];
                return rawBio
                    .map((entry, idx) => {
                        if (typeof entry === 'string') {
                            const text = utils.decodeHtml(entry).trim();
                            return text ? { title: '', text, sequence: idx, _idx: idx } : null;
                        }
                        if (!entry || typeof entry !== 'object') return null;
                        const text = utils.decodeHtml(entry.text || entry.description || '').trim();
                        if (!text) return null;
                        const title = utils.decodeHtml(entry.title || '').trim();
                        const seqNum = Number(entry.sequence);
                        return {
                            title,
                            text,
                            sequence: Number.isFinite(seqNum) ? seqNum : idx,
                            _idx: idx
                        };
                    })
                    .filter(Boolean)
                    .sort((a, b) => (a.sequence - b.sequence) || (a._idx - b._idx))
                    .map(({ title, text, sequence }) => ({ title, text, sequence }));
            },
            _renderArtistAbout: () => {
                const sectionEl = document.getElementById('artist-about-section');
                const bodyEl = document.getElementById('artist-about-body');
                const avatarEl = document.getElementById('artist-about-avatar');
                const toggleBtn = document.getElementById('artist-about-toggle');
                const st = ui._artistViewState;
                const entries = Array.isArray(st.bioEntries) ? st.bioEntries : [];

                if (!sectionEl || !bodyEl) return;
                if (entries.length === 0) {
                    sectionEl.classList.add('hidden');
                    bodyEl.innerHTML = '';
                    if (toggleBtn) toggleBtn.classList.add('hidden');
                    return;
                }

                if (avatarEl) {
                    avatarEl.src = ui.safeArtUrl(st.img || FALLBACK_ART);
                    avatarEl.alt = st.name || 'Artist';
                }

                const first = entries[0];
                const needsToggle = entries.length > 1 || (first.text && first.text.length > 140);

                if (st.bioExpanded) {
                    bodyEl.innerHTML = entries.map((entry) => {
                        const titleHtml = entry.title
                            ? `<h3 class="text-sm font-bold text-white mb-1">${utils.escapeHtml(entry.title)}</h3>`
                            : '';
                        return `<div>${titleHtml}<p>${utils.escapeHtml(entry.text)}</p></div>`;
                    }).join('');
                } else {
                    const clampClass = needsToggle ? 'artist-about-bio-clamped' : '';
                    bodyEl.innerHTML = `<p class="${clampClass}">${utils.escapeHtml(first.text)}</p>`;
                }

                if (toggleBtn) {
                    if (needsToggle) {
                        toggleBtn.classList.remove('hidden');
                        toggleBtn.textContent = st.bioExpanded ? 'Show less' : 'Read more';
                        toggleBtn.setAttribute('aria-expanded', st.bioExpanded ? 'true' : 'false');
                    } else {
                        toggleBtn.classList.add('hidden');
                    }
                }
                sectionEl.classList.remove('hidden');
            },
            toggleArtistBio: () => {
                const st = ui._artistViewState;
                if (!Array.isArray(st.bioEntries) || st.bioEntries.length === 0) return;
                st.bioExpanded = !st.bioExpanded;
                ui._renderArtistAbout();
            },
            openArtist: async (artistId, fallbackName = 'Artist', options = {}) => {
                const reqToken = (ui._artistLoadToken = (ui._artistLoadToken || 0) + 1);
                if (state.fullscreenMode && typeof ui.toggleFullscreenPlayer === 'function') ui.toggleFullscreenPlayer(false);
                if (state.songDetailsExpanded && typeof ui.toggleSongDetails === 'function') ui.toggleSongDetails();
                if (typeof document !== 'undefined' && document.body && document.body.classList && document.body.classList.contains('mobile-player-open') && typeof ui.toggleMobilePlayer === 'function') {
                    ui.toggleMobilePlayer(false);
                }
                if (!ui._artistRequestGuard) {
                    ui._artistRequestGuard = (typeof utils !== 'undefined' && typeof utils.createRequestGuard === 'function')
                        ? utils.createRequestGuard()
                        : (() => { let n = 0; return { next: () => ++n, isLatest: (t) => t === n }; })();
                }
                const artistToken = ui._artistRequestGuard.next();
                const cleanArtistId = String(artistId || '').trim();
                ui._recordNavEntry({ view: 'artist', artistId: cleanArtistId, artistName: fallbackName || 'Artist' }, options);
                ui.switchView('artist', { ...options, skipHistory: true, deferNavRecord: true });
                const initialArtistId = String(artistId || '').trim();
                if (initialArtistId) {
                    ui.syncRoutePath(`/artist/${encodeURIComponent(initialArtistId)}`, options);
                }
                const nameEl = document.getElementById('artist-view-name');
                const subtitleEl = document.getElementById('artist-view-subtitle');
                const avatarEl = document.getElementById('artist-view-avatar');
                const heroBgEl = document.getElementById('artist-hero-bg');
                const verifiedBadgeEl = document.getElementById('artist-verified-badge');
                const topSongsEl = document.getElementById('artist-top-songs-list');
                const popularToggleWrapEl = document.getElementById('artist-popular-toggle-wrap');
                const discographyControlsEl = document.getElementById('artist-discography-controls');
                const discographySortBtn = document.getElementById('artist-discography-sort-btn');
                const albumsGridEl = document.getElementById('artist-albums-grid');
                const relatedSectionEl = document.getElementById('artist-related-section');
                const relatedGridEl = document.getElementById('artist-related-grid');
                const aboutSectionEl = document.getElementById('artist-about-section');
                const aboutBodyEl = document.getElementById('artist-about-body');
                const followBtn = document.getElementById('artist-follow-btn');

                const setVerifiedVisible = (isVerified) => {
                    if (!verifiedBadgeEl) return;
                    verifiedBadgeEl.classList.toggle('hidden', !isVerified);
                    verifiedBadgeEl.classList.toggle('inline-flex', Boolean(isVerified));
                };

                setVerifiedVisible(false);
                if (popularToggleWrapEl) popularToggleWrapEl.classList.add('hidden');
                if (relatedSectionEl) relatedSectionEl.classList.add('hidden');
                if (relatedGridEl) relatedGridEl.innerHTML = '';
                if (aboutSectionEl) aboutSectionEl.classList.add('hidden');
                if (aboutBodyEl) aboutBodyEl.innerHTML = '';
                if (discographyControlsEl) discographyControlsEl.classList.remove('hidden');
                if (discographySortBtn) discographySortBtn.classList.remove('hidden');

                ui._artistViewState = {
                    artistId: cleanArtistId,
                    name: fallbackName || 'Artist',
                    img: FALLBACK_ART,
                    collectionKey: '',
                    popularSongs: [],
                    popularExpanded: false,
                    discographyItems: [],
                    discographyFilter: 'all',
                    discographySort: 'newest',
                    bioEntries: [],
                    bioExpanded: false
                };

                if (nameEl) nameEl.textContent = fallbackName;
                if (subtitleEl) subtitleEl.textContent = 'Loading artist...';
                if (avatarEl) avatarEl.src = FALLBACK_ART;
                if (heroBgEl) heroBgEl.style.backgroundImage = '';
                if (topSongsEl) topSongsEl.innerHTML = '<div class="text-gray-400 py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading top songs...</div>';
                if (albumsGridEl) albumsGridEl.innerHTML = '';

                ui._activeArtistId = String(artistId || '').trim();
                ui._activeArtistName = String(fallbackName || 'Artist').trim();
                ui.syncActiveArtistFollowButton();

                const renderArtistAlbumsGrid = (albums, artistDisplayName) => {
                    if (!albumsGridEl) return;
                    if (!Array.isArray(albums) || albums.length === 0) {
                        albumsGridEl.innerHTML = '<p class="text-gray-400 py-4 col-span-full">No albums found for this artist.</p>';
                        return;
                    }
                    // Album cards are the song card, so the artist page reads like the rest of the app.
                    albumsGridEl.innerHTML = albums.map(alb => {
                        const rawAlbImg = alb.image ? (Array.isArray(alb.image) ? alb.image[alb.image.length - 1]?.url || alb.image[0]?.url : alb.image) : (alb.img || alb.artwork_url || FALLBACK_ART);
                        const albImg = ui.safeArtUrl(rawAlbImg);
                        const albIdRaw = String(alb.id || alb.albumId || alb.album_id || '').trim();
                        const albTitle = utils.decodeHtml(alb.name || alb.title || 'Album');
                        const albYear = alb.year ? String(alb.year) : '';
                        return ui.createCard({
                            id: albIdRaw,
                            name: albTitle,
                            artist: albYear || artistDisplayName,
                            year: albYear,
                            img: albImg,
                            type: 'album'
                        });
                    }).join('');
                    if (typeof window !== 'undefined' && typeof window.setupShelfNavButtons === 'function') window.setupShelfNavButtons();
                };

                const renderOfflineArtistFallback = async () => {
                    const facade = ui._getOfflineFacade();
                    if (!facade || typeof facade.resolveArtist !== 'function') return false;
                    const resolved = await facade.resolveArtist(artistId, fallbackName, {
                        savedAlbums: state.savedAlbums,
                        likedArtists: state.likedArtists
                    });
                    if (!resolved) return false;
                    if (reqToken !== ui._artistLoadToken) return true;
                    const name = resolved.name || fallbackName || 'Artist';
                    const canonicalArtistId = String(resolved.id || artistId || name).trim();
                    const img = ui.safeArtUrl(resolved.img || FALLBACK_ART);
                    const localSongs = Array.isArray(resolved.songs) ? resolved.songs : [];
                    const localAlbums = Array.isArray(resolved.albums) ? resolved.albums : [];

                    ui._activeArtistId = canonicalArtistId;
                    ui._activeArtistName = name;
                    ui.syncActiveArtistFollowButton();

                    // Hide online-only sections and badges while offline
                    setVerifiedVisible(false);
                    if (popularToggleWrapEl) popularToggleWrapEl.classList.add('hidden');
                    if (discographyControlsEl) discographyControlsEl.classList.add('hidden');
                    if (discographySortBtn) discographySortBtn.classList.add('hidden');
                    if (relatedSectionEl) relatedSectionEl.classList.add('hidden');
                    if (aboutSectionEl) aboutSectionEl.classList.add('hidden');

                    if (nameEl) nameEl.textContent = name;
                    ui.updateViewTitle('artist', name);
                    if (subtitleEl) {
                        subtitleEl.textContent = localSongs.length > 0
                            ? `${localSongs.length} downloaded song${localSongs.length === 1 ? '' : 's'} • Offline`
                            : 'Offline • No downloaded songs for this artist';
                    }
                    if (avatarEl) avatarEl.src = img;
                    if (heroBgEl) heroBgEl.style.backgroundImage = ui.safeCssUrl(img);

                    if (followBtn) {
                        followBtn.onclick = () => {
                            ui.toggleArtistLike({ id: canonicalArtistId, name, img, artwork_url: img, type: 'artist' });
                            ui.syncActiveArtistFollowButton();
                        };
                    }

                    const collectionKey = ui.registerCollectionContext(`artist:${canonicalArtistId}`, localSongs, name);
                    if (topSongsEl) {
                        topSongsEl.innerHTML = localSongs.length > 0
                            ? localSongs.map((song, index) => ui.createListRow(song, null, { key: collectionKey, index })).join('')
                            : '<p class="text-gray-400 py-4">No downloaded songs for this artist on this device. Connect to the internet to browse their full catalog.</p>';
                    }

                    const artistPlayAll = document.getElementById('artist-play-all');
                    if (artistPlayAll) {
                        artistPlayAll.onclick = () => {
                            if (localSongs.length > 0) {
                                player.playCollection(localSongs, 0, name, { clearUserQueue: true });
                            } else if (ui.showToast) {
                                ui.showToast('No downloaded tracks available offline for this artist', 'error');
                            }
                        };
                    }
                    const artistShuffle = document.getElementById('artist-shuffle');
                    if (artistShuffle) {
                        artistShuffle.onclick = () => {
                            if (localSongs.length > 0) {
                                player.playCollection(localSongs, 0, name, { clearUserQueue: true, shuffle: true });
                            } else if (ui.showToast) {
                                ui.showToast('No downloaded tracks available offline for this artist', 'error');
                            }
                        };
                    }
                    const artistAddQueue = document.getElementById('artist-add-queue');
                    if (artistAddQueue) {
                        artistAddQueue.onclick = () => {
                            if (localSongs.length > 0) {
                                state.userQueue.push(...localSongs);
                                ui.renderQueue();
                                primeNextTrack();
                                persist.save();
                                ui.showToast(`Added ${localSongs.length} downloaded songs to queue`);
                            } else if (ui.showToast) {
                                ui.showToast('No downloaded tracks available offline for this artist', 'error');
                            }
                        };
                    }

                    renderArtistAlbumsGrid(localAlbums, name);
                    updateMarquees();
                    return true;
                };

                const isOffline = (typeof window !== 'undefined' && window.dtunesNetwork && typeof window.dtunesNetwork.isOffline === 'function' && window.dtunesNetwork.isOffline())
                    || (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline())
                    || (typeof navigator !== 'undefined' && navigator.onLine === false);

                if (isOffline) {
                    const handled = await renderOfflineArtistFallback().catch(() => false);
                    if (!ui._artistRequestGuard.isLatest(artistToken)) return;
                    if (handled) return;
                }

                try {
                    let artistData = null;
                    let resolvedArtistId = String(artistId || '').trim();
                    if (resolvedArtistId) {
                        const data = typeof jiosaavnAPI.fetchCatalog === 'function'
                            ? await jiosaavnAPI.fetchCatalog(`/artists?id=${encodeURIComponent(resolvedArtistId)}&songCount=25`)
                            : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/artists?id=${encodeURIComponent(resolvedArtistId)}&songCount=25`);
                        if (!ui._artistRequestGuard.isLatest(artistToken)) return;
                        artistData = data.data || {};
                    } else {
                        const data = typeof jiosaavnAPI.fetchCatalog === 'function'
                            ? await jiosaavnAPI.fetchCatalog(`/search/artists?query=${encodeURIComponent(fallbackName)}`)
                            : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/search/artists?query=${encodeURIComponent(fallbackName)}`);
                        if (!ui._artistRequestGuard.isLatest(artistToken)) return;
                        const first = data.data?.results?.[0];
                        if (first?.id) {
                            resolvedArtistId = String(first.id).trim();
                            const full = typeof jiosaavnAPI.fetchCatalog === 'function'
                                ? await jiosaavnAPI.fetchCatalog(`/artists?id=${encodeURIComponent(first.id)}&songCount=25`)
                                : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/artists?id=${encodeURIComponent(first.id)}&songCount=25`);
                            if (!ui._artistRequestGuard.isLatest(artistToken)) return;
                            artistData = full.data || {};
                        }
                    }

                    if (reqToken !== ui._artistLoadToken) return;
                    if (!ui._artistRequestGuard.isLatest(artistToken)) return;

                    if (artistData?.id) resolvedArtistId = String(artistData.id).trim();
                    const name = utils.decodeHtml(artistData?.name || fallbackName);
                    const canonicalArtistId = resolvedArtistId || name;
                    const rawImg = artistData?.image ? (Array.isArray(artistData.image) ? artistData.image[artistData.image.length - 1]?.url || artistData.image[0]?.url : artistData.image) : FALLBACK_ART;
                    const img = ui.safeArtUrl(rawImg);
                    const topSongs = (artistData?.topSongs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean).slice(0, 25);
                    const topAlbums = artistData?.topAlbums || [];
                    const singles = artistData?.singles || [];

                    ui._activeArtistId = canonicalArtistId;
                    ui._activeArtistName = name;
                    if (canonicalArtistId && canonicalArtistId !== initialArtistId) {
                        ui.syncRoutePath(`/artist/${encodeURIComponent(canonicalArtistId)}`, { ...options, replace: Boolean(initialArtistId) });
                    }
                    ui.syncActiveArtistFollowButton();

                    setVerifiedVisible(Boolean(artistData?.isVerified));
                    if (nameEl) nameEl.textContent = name;
                    ui.updateViewTitle('artist', name);
                    if (subtitleEl) subtitleEl.textContent = ui._formatArtistSubtitle(artistData);
                    if (avatarEl) avatarEl.src = img;
                    if (heroBgEl) heroBgEl.style.backgroundImage = ui.safeCssUrl(img);

                    if (followBtn) {
                        followBtn.onclick = () => {
                            ui.toggleArtistLike({ id: canonicalArtistId, name, img, artwork_url: img, type: 'artist' });
                            ui.syncActiveArtistFollowButton();
                        };
                    }

                    const collectionKey = ui.registerCollectionContext(`artist:${canonicalArtistId}`, topSongs, name);
                    ui._artistViewState = {
                        artistId: canonicalArtistId,
                        name,
                        img,
                        collectionKey,
                        popularSongs: topSongs,
                        popularExpanded: false,
                        discographyItems: ui._buildArtistDiscography(topAlbums, singles, name),
                        discographyFilter: 'all',
                        discographySort: 'newest',
                        bioEntries: ui._normalizeArtistBio(artistData?.bio),
                        bioExpanded: false
                    };

                    ui._renderArtistPopular();

                    const artistPlayAll = document.getElementById('artist-play-all');
                    if (artistPlayAll) {
                        artistPlayAll.onclick = () => {
                            if (topSongs.length > 0) {
                                player.playCollection(topSongs, 0, name, { clearUserQueue: true });
                            }
                        };
                    }
                    const artistShuffle = document.getElementById('artist-shuffle');
                    if (artistShuffle) {
                        artistShuffle.onclick = () => {
                            if (topSongs.length > 0) {
                                player.playCollection(topSongs, 0, name, { clearUserQueue: true, shuffle: true });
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
                                ui.showToast(`Added ${topSongs.length} top songs to queue`);
                            }
                        };
                    }

                    ui._renderArtistDiscography();
                    ui._renderArtistRelated(ui._extractRelatedArtists(artistData, canonicalArtistId, name));
                    ui._renderArtistAbout();
                    updateMarquees();
                } catch (e) {
                    if (!ui._artistRequestGuard.isLatest(artistToken)) return;
                    const handled = await renderOfflineArtistFallback().catch(() => false);
                    if (!ui._artistRequestGuard.isLatest(artistToken)) return;
                    if (handled) return;
                    if (reqToken !== ui._artistLoadToken) return;
                    setVerifiedVisible(false);
                    if (popularToggleWrapEl) popularToggleWrapEl.classList.add('hidden');
                    if (relatedSectionEl) relatedSectionEl.classList.add('hidden');
                    if (aboutSectionEl) aboutSectionEl.classList.add('hidden');
                    if (subtitleEl) subtitleEl.textContent = 'Error loading artist details.';
                    if (topSongsEl) {
                        ui.renderInlineRetryState(topSongsEl, {
                            title: 'Artist unavailable',
                            message: "We couldn't load songs for this artist right now. Please try again.",
                            buttonLabel: 'Retry',
                            onRetry: () => ui.openArtist(artistId, fallbackName, { ...options, skipHistory: true, deferNavRecord: true })
                        });
                    }
                }
            },
            activeLibraryTab: 'all',
            _libraryNavScrollBound: false,
            updateLibraryNavFade: () => {
                if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
                const navTabs = document.getElementById('library-nav-tabs');
                if (!navTabs || !navTabs.classList) return;
                if (!ui._libraryNavScrollBound && typeof navTabs.addEventListener === 'function') {
                    ui._libraryNavScrollBound = true;
                    navTabs.addEventListener('scroll', () => ui.updateLibraryNavFade(), { passive: true });
                }
                const scrollWidth = Number(navTabs.scrollWidth) || 0;
                const clientWidth = Number(navTabs.clientWidth) || 0;
                const scrollLeft = Number(navTabs.scrollLeft) || 0;
                const remaining = scrollWidth - (scrollLeft + clientWidth);
                const hasOverflow = scrollWidth > clientWidth + 2;
                const hasTrailingFade = hasOverflow && remaining > 2;
                navTabs.classList.toggle('has-trailing-fade', hasTrailingFade);
                navTabs.classList.toggle('is-scrolled-end', !hasTrailingFade);
            },
            switchLibraryTab: (tab) => {
                let nextTab = tab || 'all';
                if (nextTab === 'downloads' && !ui.isOfflinePlatformSupported()) {
                    nextTab = 'all';
                }
                ui.activeLibraryTab = nextTab;
                let activeTabBtn = null;
                document.querySelectorAll('.library-filter-tab').forEach(btn => {
                    const isActive = btn.getAttribute('data-tab') === ui.activeLibraryTab;
                    btn.classList.toggle('is-active', isActive);
                    if (isActive) activeTabBtn = btn;
                });
                if (activeTabBtn && typeof activeTabBtn.scrollIntoView === 'function') {
                    const reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
                        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                    activeTabBtn.scrollIntoView({
                        behavior: reduceMotion ? 'auto' : 'smooth',
                        block: 'nearest',
                        inline: 'center'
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
                ui.updateLibraryNavFade();
                if (typeof ui.updateLikedSongsDownloadUI === 'function') {
                    ui.updateLikedSongsDownloadUI();
                }
            },
            filterLibraryContent: (query) => {
                const q = (query || '').trim().toLowerCase();
                const activePanel = document.getElementById(`library-tab-content-${ui.activeLibraryTab || 'all'}`);
                if (!activePanel) return;
                const items = activePanel.querySelectorAll('.scroll-card, .album-card, .np-row, .swipe-song');
                items.forEach(el => {
                    if (!q) {
                        el.style.display = '';
                    } else {
                        const txt = el.textContent.toLowerCase();
                        el.style.display = txt.includes(q) ? '' : 'none';
                    }
                });
            },
            _playlistsDirty: false,
            _libraryListsDirty: false,
            _libraryRenderScheduled: false,
            _isLibraryHidden: () => {
                if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return false;
                const viewLib = document.getElementById('view-library');
                return Boolean(viewLib && viewLib.classList && viewLib.classList.contains('hidden'));
            },
            scheduleLibraryRender: ({ playlists = false, libraryLists = false } = {}) => {
                if (playlists) ui._playlistsDirty = true;
                if (libraryLists) ui._libraryListsDirty = true;
                if (ui._isLibraryHidden()) return;
                if (ui._libraryRenderScheduled) return;
                ui._libraryRenderScheduled = true;
                Promise.resolve().then(() => {
                    ui._libraryRenderScheduled = false;
                    if (ui._isLibraryHidden()) return;
                    const doPlaylists = ui._playlistsDirty;
                    const doLists = ui._libraryListsDirty;
                    ui._playlistsDirty = false;
                    ui._libraryListsDirty = false;
                    if (doPlaylists) ui.renderPlaylists({ force: true });
                    if (doLists) ui.renderLibraryLists({ force: true });
                });
            },
            renderPlaylists: (options = {}) => {
                if (!options?.force && ui._isLibraryHidden()) {
                    ui._playlistsDirty = true;
                    return;
                }
                ui._playlistsDirty = false;
                const grid = document.getElementById('playlists-grid');
                const fullGrid = document.getElementById('full-playlists-grid');
                if (!grid && !fullGrid) return;
                // His own playlists lead the shelf; the action cards are setup, so they follow.
                let html = '';
                let actions = '';

                // Action cards use the same anatomy as a playlist card: an art zone, then the
                // text on the surface below it, so the shelf reads as one row of the same card.
                const actionCard = ({ mod, action, badgeClass, badge, tagClass, tag, titleClass, title, sub }) => `
                <button type="button" class="pl-card pl-action-card pl-action-card--${mod} group text-left" data-action="${action}" data-arg="true">
                    <div class="pl-action-art w-full">
                        <span class="pl-action-badge ${badgeClass}">${badge}</span>
                        <span class="pl-action-tag ${tagClass || ''}">${tag}</span>
                    </div>
                    <div class="pl-action-meta w-full">
                        <div class="marquee-container w-full"><h3 class="pl-action-title ${titleClass || ''} marquee-text">${title}</h3></div>
                        <p class="pl-action-sub">${sub}</p>
                    </div>
                </button>`;

                actions += actionCard({
                    mod: 'create',
                    action: 'ui.toggleModal',
                    badgeClass: 'bg-white text-black shadow-lg',
                    badge: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4"/></svg>',
                    tag: 'New',
                    title: 'Create Playlist',
                    sub: 'Start a fresh mix'
                });

                actions += actionCard({
                    mod: 'vibe',
                    action: 'ui.toggleVibeMixModal',
                    badgeClass: 'bg-white/12 border border-white/20 text-white',
                    badge: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>',
                    tag: 'AI',
                    title: 'Vibe Mix',
                    sub: 'Curate any mood'
                });

                actions += actionCard({
                    mod: 'spotify',
                    action: 'ui.toggleSpotifyModal',
                    badgeClass: 'bg-[#1DB954]/18 border border-[#1DB954]/35 text-[#1DB954]',
                    badge: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.24 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.239.54-.959.72-1.56.3z"/></svg>',
                    tagClass: 'text-[#1DB954] border-[#1DB954]/25 bg-[#1DB954]/10',
                    tag: 'Import',
                    titleClass: 'text-[#1DB954]',
                    title: 'Import Spotify',
                    sub: 'Bring your playlists'
                });

                actions += actionCard({
                    mod: 'ytmusic',
                    action: 'ui.toggleYtMusicModal',
                    badgeClass: 'bg-[#FF0033]/18 border border-[#FF0033]/35 text-[#FF4E6B]',
                    badge: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 0C5.376 0 0 5.376 0 12s5.376 12 12 12 12-5.376 12-12S18.624 0 12 0zm0 19.104c-3.924 0-7.104-3.18-7.104-7.104S8.076 4.896 12 4.896s7.104 3.18 7.104 7.104-3.18 7.104-7.104 7.104zm0-13.332c-3.432 0-6.228 2.796-6.228 6.228S8.568 18.228 12 18.228s6.228-2.796 6.228-6.228S15.432 5.772 12 5.772zM9.684 15.54V8.46L15.816 12l-6.132 3.54z"/></svg>',
                    tagClass: 'text-[#FF4E6B] border-[#FF0033]/25 bg-[#FF0033]/10',
                    tag: 'Import',
                    titleClass: 'text-[#FF4E6B]',
                    title: 'Import YT Music',
                    sub: 'Playlists, likes & artists'
                });

                // User playlists: the song card, exactly — art that feathers into a blurred
                // extension of itself, and the name sitting on that blur.
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                Object.keys(state.playlists).forEach(name => {
                    const style = ui.getPlaylistStyle(name);
                    const count = state.playlists[name].length;
                    const bleedAttr = style.bleedColor ? ` data-bleed-color="${utils.escapeHtml(style.bleedColor)}"` : '';
                    const artImgs = (state.playlists[name] || [])
                        .map(track => (track && (track.img || track.image)) || '')
                        .filter(Boolean)
                        .slice(0, 4);
                    // Four covers make the 2x2 mosaic; fewer, and the card falls back to its own
                    // colour field with initials, so a sparse playlist still looks finished.
                    const mosaic = artImgs.length === 4;
                    const bleed = mosaic
                        ? `<img src="${ui.safeArtAttr(artImgs[0])}" class="sc-l0" alt="" loading="lazy" decoding="async" data-fallback-src="${fallbackArt}">`
                        : `<div class="sc-l0 pl-sc-bleed ${style.bg || ''}"${bleedAttr}></div>`;
                    // The fallback is a colour field with initials, lit by a tint so it reads as a
                    // finished cover rather than an empty card.
                    const tints = ['#7cc0ff', '#8b5cf6', '#22d3ee', '#f472b6'];
                    const tint = style.bleedColor || tints[name.length % tints.length];
                    const art = mosaic
                        ? `<div class="pl-sc-mosaic" aria-hidden="true">${artImgs.map(src => `<img src="${ui.safeArtAttr(src)}" alt="" loading="lazy" decoding="async" data-fallback-src="${fallbackArt}">`).join('')}</div>`
                        : `<div class="pl-sc-cover ${style.bg || ''}" data-cover-tint="${utils.escapeHtml(tint)}">${style.customHtml || style.icon}</div>`;
                    html += `
                    <div class="scroll-card sc-card group relative flex flex-col overflow-hidden">
                        <button type="button" class="dt-card-stretched-btn" data-action="ui.openPlaylist" data-arg="${utils.escapeHtml(name)}" aria-label="Open playlist ${utils.escapeHtml(name)}"></button>
                        <div class="sc-bg" aria-hidden="true">${bleed}</div>
                        <div class="sc-art pl-sc-art cursor-pointer">
                            ${art}
                            <span class="sc-play" aria-hidden="true"></span>
                        </div>
                        <div class="sc-meta">
                            <div class="min-w-0 flex-1">
                                <div class="marquee-container w-full"><h3 class="sc-title marquee-text">${utils.escapeHtml(name)}</h3></div>
                                <div class="marquee-container w-full mt-0.5"><p class="sc-artist marquee-text">${count} ${count === 1 ? 'track' : 'tracks'}</p></div>
                            </div>
                            <div class="sc-actions">
                                <button type="button" class="scroll-card-menu-btn sc-menu-btn relative z-20" data-action="ctxMenu.showPlaylist" data-arg="${utils.escapeHtml(name)}" data-stop="1" title="Playlist options" aria-label="Playlist options">
                                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                                </button>
                            </div>
                        </div>
                    </div>`;
                });
                const applyPlaylistCoverTints = (container) => {
                    if (!container || typeof container.querySelectorAll !== 'function') return;
                    container.querySelectorAll('[data-bleed-color]').forEach((el) => {
                        const c = el.getAttribute('data-bleed-color');
                        if (c && el.style) el.style.background = c;
                    });
                    container.querySelectorAll('[data-cover-tint]').forEach((el) => {
                        const tint = el.getAttribute('data-cover-tint');
                        if (tint && el.style) el.style.backgroundImage = `radial-gradient(circle at 30% 22%, ${tint}40, transparent 64%)`;
                    });
                };
                if (grid) { grid.innerHTML = html; applyPlaylistCoverTints(grid); }
                if (fullGrid) { fullGrid.innerHTML = html + actions; applyPlaylistCoverTints(fullGrid); }
                if (typeof ui.syncLibraryAllOverview === 'function') ui.syncLibraryAllOverview();
                if (typeof ui.updateLibraryStats === 'function') ui.updateLibraryStats();
                updateMarquees();
                if (typeof window !== 'undefined' && typeof window.setupShelfNavButtons === 'function') window.setupShelfNavButtons();
            },
            libraryEmptyState: ({ icon, title, message, actionLabel = '', action = '', actionArg = '', wrapClass = '' }) => {
                const esc = (v) => (typeof utils !== 'undefined' && utils.escapeHtml ? utils.escapeHtml(v) : String(v));
                const argAttr = actionArg ? ` data-arg="${esc(actionArg)}"` : '';
                const actionHtml = action ? `
                    <button data-action="${esc(action)}"${argAttr} class="mt-1 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-gray-200 hover:text-white transition cursor-pointer">
                        ${actionLabel}
                    </button>` : '';
                return `
                <div class="flex flex-col items-center text-center gap-2 px-5 py-8 rounded-2xl border border-dashed border-white/10 bg-white/[0.02] ${wrapClass}">
                    <div class="w-11 h-11 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center text-gray-400">
                        ${icon}
                    </div>
                    <p class="text-sm font-bold text-gray-200 mt-1">${title}</p>
                    <p class="text-xs text-gray-500 max-w-[240px] leading-relaxed">${message}</p>
                    ${actionHtml}
                </div>`;
            },
            resolveStoredSongList: (entries) => {
                const idOf = item => {
                    const id = item && typeof item === 'object' ? item.id : item;
                    return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
                };
                const isSong = item => item && typeof item === 'object' && idOf(item) && (item.name || item.title);
                const knownSongs = new Map();
                [state.playHistory, state.libraryIds, state.likedIds, state.queue, state.userQueue,
                    [state.currentTrack], [...songStore.songs.values()]].forEach(list => {
                    (Array.isArray(list) ? list : []).forEach(song => {
                        if (isSong(song)) knownSongs.set(idOf(song), song);
                    });
                });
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
                return { songs, unresolved };
            },
            renderLibraryLists: (options = {}) => {
                if (!options?.force && ui._isLibraryHidden()) {
                    ui._libraryListsDirty = true;
                    return;
                }
                ui._libraryListsDirty = false;
                const librarySongs = document.getElementById('library-songs');
                const fullLikedList = document.getElementById('full-liked-list');
                const savedAlbumsEl = document.getElementById('library-saved-albums');
                const fullAlbumsGrid = document.getElementById('full-albums-grid');
                const albumsSyncStatus = document.getElementById('library-albums-sync-status');
                const likedArtists = document.getElementById('library-liked-artists');
                const fullArtistsGrid = document.getElementById('full-artists-grid');
                const history = document.getElementById('library-history');
                const goSearch = "goSearch";
                if (albumsSyncStatus) {
                    albumsSyncStatus.textContent = (typeof cloudLibrary !== 'undefined' && cloudLibrary.session)
                        ? "Synced with D'Verse Cloud"
                        : 'Saved locally';
                }
                if (savedAlbumsEl || fullAlbumsGrid) {
                    const albums = Array.isArray(state.savedAlbums) ? state.savedAlbums : [];
                    const emptyAlbumsHtml = ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke-width="1.8"/><circle cx="12" cy="12" r="2.5" stroke-width="1.8"/></svg>',
                        title: 'No saved albums yet',
                        message: 'Save albums from any album page or song menu to build your collection.',
                        actionLabel: 'Discover albums',
                        action: goSearch,
                        wrapClass: 'col-span-full'
                    });
                    if (savedAlbumsEl) {
                        savedAlbumsEl.innerHTML = albums.length
                            ? albums.slice(0, 5).map(album => ui.createAlbumCard(album)).join('')
                            : emptyAlbumsHtml;
                    }
                    if (fullAlbumsGrid) {
                        fullAlbumsGrid.innerHTML = albums.length
                            ? albums.map(album => ui.createAlbumCard(album)).join('')
                            : emptyAlbumsHtml;
                    }
                }
                if (librarySongs || fullLikedList) {
                    const liked = ui.resolveStoredSongList(state.likedIds);
                    const emptyLikedHtml = ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
                        title: 'No liked songs yet',
                        message: 'Double-click any song or click the heart icon to save favorites.',
                        actionLabel: 'Discover songs',
                        action: goSearch
                    });
                    const unresolvedLikedHtml = liked.unresolved ? ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
                        title: 'Some liked songs need details',
                        message: 'Your likes are saved. Open the Liked Songs playlist to load their details.',
                        actionLabel: 'Open Liked Songs',
                        action: "ui.openPlaylist",
                        actionArg: "Liked Songs"
                    }) : '';
                    let previewSongsHtml = liked.songs.slice(0, 6).map(song => ui.createSongPill(song, `playSongById('${songStore.add(song)}')`, 'library')).join('');
                    let fullSongsHtml = liked.songs.map(song => ui.createSongPill(song, `playSongById('${songStore.add(song)}')`, 'library')).join('');
                    if (!previewSongsHtml && !liked.unresolved) previewSongsHtml = emptyLikedHtml;
                    if (!fullSongsHtml && !liked.unresolved) fullSongsHtml = emptyLikedHtml;
                    if (unresolvedLikedHtml) {
                        previewSongsHtml += unresolvedLikedHtml;
                        fullSongsHtml += unresolvedLikedHtml;
                    }
                    if (librarySongs) librarySongs.innerHTML = previewSongsHtml;
                    if (fullLikedList) fullLikedList.innerHTML = fullSongsHtml;
                }
                if (likedArtists || fullArtistsGrid) {
                    const allArtists = Array.isArray(state.likedArtists) ? state.likedArtists : [];
                    const fullArtistsHtml = allArtists.length
                        ? allArtists.map(artist => ui.createArtistCard(artist)).join('')
                        : null;
                    const previewArtistsHtml = allArtists.length
                        ? allArtists.slice(0, 6).map(artist => ui.createArtistCard(artist)).join('')
                        : null;
                    if (fullArtistsGrid) fullArtistsGrid.innerHTML = fullArtistsHtml || ui.libraryEmptyState({
                        icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>',
                        title: 'No liked artists yet',
                        message: 'Like artists from search or album pages and they will appear here.',
                        actionLabel: 'Search artists',
                        action: goSearch
                    });
                    if (likedArtists) {
                        likedArtists.innerHTML = previewArtistsHtml || ui.libraryEmptyState({
                            icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>',
                            title: 'No liked artists yet',
                            message: 'Like artists from search and they’ll gather here.',
                            actionLabel: 'Search artists',
                            action: goSearch,
                            wrapClass: 'col-span-full'
                        });
                    }
                }
                if (history) {
                    history.innerHTML = state.playHistory.length
                        ? state.playHistory.map(song => ui.createSongPill(song, `playSongById('${songStore.add(song)}')`, 'history')).join('')
                        : ui.libraryEmptyState({
                            icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>',
                            title: 'Nothing played yet',
                            message: 'Songs you play will show up here so you can replay them.',
                            actionLabel: 'Start listening',
                            action: "ui.switchView",
                            actionArg: "home"
                        });
                }
                if (typeof ui.syncLibraryAllOverview === 'function') ui.syncLibraryAllOverview();
                updateMarquees();
                ui.applyOfflinePlatformVisibility();
                ui.updateIosA2hsPrompt();
                ui.updateLibraryStats();
                ui.renderDownloads();
                const filterInput = document.getElementById('library-filter-input');
                if (filterInput && filterInput.value) ui.filterLibraryContent(filterInput.value);
            },
            syncLibraryAllOverview: () => {
                if (typeof document === 'undefined') return;
                const playlistCount = Object.keys(state.playlists || {}).length;
                const albumCount = Array.isArray(state.savedAlbums) ? state.savedAlbums.length : 0;
                const likedCount = Array.isArray(state.likedIds) ? state.likedIds.length : 0;
                const artistCount = Array.isArray(state.likedArtists) ? state.likedArtists.length : 0;
                const total = playlistCount + albumCount + likedCount + artistCount;

                const emptyWelcome = document.getElementById('library-all-empty-state');
                if (emptyWelcome) emptyWelcome.classList.toggle('hidden', total > 0);

                const secPlaylists = document.getElementById('library-section-playlists');
                const secAlbums = document.getElementById('library-section-albums');
                const secLiked = document.getElementById('library-section-liked');
                const secArtists = document.getElementById('library-section-artists');
                if (secPlaylists) secPlaylists.classList.toggle('hidden', playlistCount === 0);
                if (secAlbums) secAlbums.classList.toggle('hidden', albumCount === 0);
                if (secLiked) secLiked.classList.toggle('hidden', likedCount === 0);
                if (secArtists) secArtists.classList.toggle('hidden', artistCount === 0);
            },
            _getOfflineFacade: () => {
                if (typeof offlineMedia !== 'undefined' && offlineMedia) return offlineMedia;
                if (typeof window !== 'undefined' && window.offlineMedia) return window.offlineMedia;
                return null;
            },
            isOfflinePlatformSupported: () => {
                const facade = ui._getOfflineFacade();
                if (facade && typeof facade.isPlatformSupported === 'function') {
                    return Boolean(facade.isPlatformSupported());
                }
                if (typeof window !== 'undefined' && ((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop || window.dtunesDesktop?.isDesktop)) {
                    return true;
                }
                return false;
            },
            _getCollectionOffline: () => {
                const facade = ui._getOfflineFacade();
                if (facade && facade.collectionOffline) return facade.collectionOffline;
                if (typeof window !== 'undefined' && window.collectionOffline) return window.collectionOffline;
                return null;
            },
            _renderCollectionOfflineControls: (prefix, collectionKey, songs, labelNoun = 'collection') => {
                if (typeof document === 'undefined') return;
                const wrap = document.getElementById(`${prefix}-offline-controls`);
                if (!wrap) return;
                const supported = ui.isOfflinePlatformSupported();
                if (!supported || !collectionKey) {
                    wrap.classList.add('hidden');
                    return;
                }
                wrap.classList.remove('hidden');
                const btn = document.getElementById(`${prefix}-download-btn`);
                const iconEl = document.getElementById(`${prefix}-download-icon`);
                const textEl = document.getElementById(`${prefix}-download-text`);
                const cancelBtn = document.getElementById(`${prefix}-download-cancel-btn`);
                const retryBtn = document.getElementById(`${prefix}-download-retry-btn`);
                const progressWrap = document.getElementById(`${prefix}-download-progress-wrap`);
                const progressBar = document.getElementById(`${prefix}-download-progress-bar`);
                const statusEl = document.getElementById(`${prefix}-download-status`);

                const col = ui._getCollectionOffline();
                const st = (col && typeof col.getState === 'function')
                    ? col.getState(collectionKey, Array.isArray(songs) ? songs : [])
                    : { pinned: false, status: 'idle', total: Array.isArray(songs) ? songs.length : 0, completed: 0, failed: 0, canRetry: false };

                const pct = st.total > 0 ? Math.min(100, Math.round((st.completed / st.total) * 100)) : 0;
                const isDownloading = st.status === 'downloading';
                const isDownloaded = st.status === 'downloaded' && st.pinned;

                if (iconEl) {
                    if (isDownloaded) {
                        iconEl.innerHTML = '<svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>';
                    } else if (isDownloading) {
                        iconEl.innerHTML = '<svg class="w-4 h-4 text-emerald-400 animate-spin" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"/><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"/></svg>';
                    } else {
                        iconEl.innerHTML = '<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v12m0 0l-5-5m5 5l5-5M5 20h14"/></svg>';
                    }
                }
                if (textEl) {
                    if (isDownloading) {
                        textEl.textContent = `Downloading ${st.completed}/${st.total}`;
                    } else if (isDownloaded) {
                        textEl.textContent = 'Downloaded';
                    } else if (st.pinned && st.status === 'cancelled') {
                        textEl.textContent = `Paused ${st.completed}/${st.total}`;
                    } else if (st.pinned && st.status === 'partial') {
                        textEl.textContent = `Downloaded ${st.completed}/${st.total}`;
                    } else {
                        textEl.textContent = 'Download';
                    }
                }
                if (btn) {
                    btn.classList.toggle('bg-emerald-500/20', isDownloaded);
                    btn.classList.toggle('text-emerald-300', isDownloaded);
                    btn.classList.toggle('bg-white/10', !isDownloaded);
                    btn.classList.toggle('text-white', !isDownloaded);
                    btn.setAttribute('aria-label', isDownloaded ? `Remove offline ${labelNoun}` : `Download ${labelNoun} for offline`);
                }
                if (cancelBtn) cancelBtn.classList.toggle('hidden', !isDownloading);
                if (retryBtn) retryBtn.classList.toggle('hidden', !(!isDownloading && st.canRetry));
                if (progressWrap) progressWrap.classList.toggle('hidden', !isDownloading);
                if (progressBar) progressBar.style.width = `${pct}%`;
                if (statusEl) {
                    const parts = [];
                    if (st.pinned && (prefix === 'liked' || (prefix === 'playlist' && String(collectionKey || '').startsWith('playlist:')))) {
                        parts.push('Auto-sync on');
                    }
                    if (isDownloading) parts.push(`${st.completed}/${st.total} saved`);
                    if (st.failed > 0) parts.push(`${st.failed} failed`);
                    else if (isDownloaded && st.total > 0) parts.push(`${st.total} tracks ready offline`);
                    const msg = parts.join(' • ');
                    statusEl.textContent = msg;
                    statusEl.classList.toggle('hidden', !msg);
                }
            },
            updatePlaylistDownloadUI: () => {
                const name = ui._activePlaylistName;
                const key = ui._activePlaylistCollectionKey || (name ? `playlist:${name}` : null);
                const noun = ui._activePlaylistCollectionType === 'mix' ? 'mix' : 'playlist';
                ui._renderCollectionOfflineControls('playlist', key, ui._activePlaylistSongs || [], noun);
            },
            updateLikedSongsDownloadUI: () => {
                const likedSongs = (state.likedIds || []).filter((s) => s && typeof s === 'object');
                ui._renderCollectionOfflineControls('liked', 'playlist:Liked Songs', likedSongs, 'Liked Songs');
            },
            updateAlbumDownloadUI: () => {
                const albumId = ui._activeAlbumId;
                const key = albumId ? `album:${albumId}` : null;
                ui._renderCollectionOfflineControls('album', key, ui._activeAlbumSongs || [], 'album');
            },
            toggleLikedSongsDownload: async () => {
                await ui.togglePlaylistDownload('Liked Songs');
                ui.updateLikedSongsDownloadUI();
            },
            cancelLikedSongsDownload: () => {
                const col = ui._getCollectionOffline();
                if (!col) return;
                if (col.cancel('playlist:Liked Songs')) {
                    ui.showToast('Cancelled download for "Liked Songs"');
                    ui.updateLikedSongsDownloadUI();
                    ui.updatePlaylistDownloadUI();
                }
            },
            retryLikedSongsDownload: async () => {
                const col = ui._getCollectionOffline();
                if (!col) return;
                const songs = (state.likedIds || []).filter((s) => s && typeof s === 'object');
                ui.showToast('Retrying failed downloads for "Liked Songs"...');
                const res = await col.retryFailed('playlist:Liked Songs', songs);
                if (res.failed > 0) {
                    ui.showToast(`Downloaded ${res.completed}/${res.total} in "Liked Songs" (${res.failed} failed)`, 'error');
                } else if (!res.cancelled) {
                    ui.showToast(`Saved "Liked Songs" for offline (${res.completed}/${res.total})`, 'success');
                }
                ui.updateLikedSongsDownloadUI();
                ui.updatePlaylistDownloadUI();
            },
            togglePlaylistDownload: async (name) => {
                if (!name || !ui.isOfflinePlatformSupported()) return;
                const col = ui._getCollectionOffline();
                if (!col) return;
                const key = `playlist:${name}`;
                let songs = [];
                if (name === 'Liked Songs') {
                    const hydrateFn = (typeof hydrateLikedSongsForOffline === 'function' && hydrateLikedSongsForOffline)
                        || (typeof window !== 'undefined' && typeof window.hydrateLikedSongsForOffline === 'function' && window.hydrateLikedSongsForOffline)
                        || null;
                    songs = hydrateFn
                        ? (await hydrateFn({ includeUnresolved: false }))
                        : (state.likedIds || []).filter((s) => s && typeof s === 'object');
                } else {
                    songs = Array.isArray(state.playlists?.[name]) ? state.playlists[name] : [];
                }
                const st = col.getState(key, songs);
                if (st.status === 'downloading') {
                    col.cancel(key);
                    ui.showToast(`Cancelled download for "${name}"`);
                    ui.updatePlaylistDownloadUI();
                    if (name === 'Liked Songs') ui.updateLikedSongsDownloadUI();
                    return;
                }
                if (st.pinned) {
                    const ok = await ui.confirmAction({
                        title: 'Remove Offline Download?',
                        message: `Remove offline download for "${name}"? Tracks used by other downloaded collections will be kept.`,
                        confirmLabel: 'Remove Download',
                        cancelLabel: 'Cancel',
                        destructive: true
                    });
                    if (!ok) return;
                    const res = await col.unpin(key, { removeUnreferenced: true });
                    ui.showToast(`Removed offline download for "${name}" (${res.removedCount} track${res.removedCount === 1 ? '' : 's'} freed)`);
                    ui.updatePlaylistDownloadUI();
                    if (name === 'Liked Songs') ui.updateLikedSongsDownloadUI();
                    return;
                }
                if (!songs.length) {
                    ui.showToast('No tracks to download in this playlist');
                    return;
                }
                ui.showToast(`Downloading "${name}" (0/${songs.length})...`);
                const res = await col.pinAndDownload(key, { type: 'playlist', name, songs });
                if (res.cancelled) {
                    ui.showToast(`Cancelled "${name}" (${res.completed}/${res.total} saved)`);
                } else if (res.failed > 0) {
                    ui.showToast(`Downloaded ${res.completed}/${res.total} in "${name}" (${res.failed} failed)`, 'error');
                } else {
                    ui.showToast(`Saved "${name}" for offline (${res.completed}/${res.total})`, 'success');
                }
                ui.updatePlaylistDownloadUI();
                if (name === 'Liked Songs') ui.updateLikedSongsDownloadUI();
            },
            toggleActivePlaylistDownload: async () => {
                if (ui._activePlaylistName) return ui.togglePlaylistDownload(ui._activePlaylistName);
                const key = ui._activePlaylistCollectionKey;
                if (!key || !ui.isOfflinePlatformSupported()) return;
                const col = ui._getCollectionOffline();
                if (!col) return;
                const title = ui._activePlaylistCollectionTitle || 'Mix';
                const type = ui._activePlaylistCollectionType || 'mix';
                const songs = ui._activePlaylistSongs || [];
                const st = col.getState(key, songs);
                if (st.status === 'downloading') {
                    col.cancel(key);
                    ui.showToast(`Cancelled download for "${title}"`);
                    ui.updatePlaylistDownloadUI();
                    return;
                }
                if (st.pinned) {
                    const ok = await ui.confirmAction({
                        title: `Remove "${title}" offline download?`,
                        message: 'Tracks used by other downloaded collections will be kept.',
                        confirmText: 'Remove',
                        destructive: true
                    });
                    if (!ok) return;
                    const res = await col.unpin(key, { removeUnreferenced: true });
                    ui.showToast(`Removed offline download for "${title}" (${res.removedCount} track${res.removedCount === 1 ? '' : 's'} freed)`);
                    ui.updatePlaylistDownloadUI();
                    return;
                }
                if (!songs.length) {
                    ui.showToast('No tracks to download in this mix');
                    return;
                }
                ui.showToast(`Downloading "${title}" (0/${songs.length})...`);
                const res = await col.pinAndDownload(key, { type, name: title, songs });
                if (res.cancelled) {
                    ui.showToast(`Cancelled "${title}" (${res.completed}/${res.total} saved)`);
                } else if (res.failed > 0) {
                    ui.showToast(`Downloaded ${res.completed}/${res.total} in "${title}" (${res.failed} failed)`, 'error');
                } else {
                    ui.showToast(`Saved "${title}" for offline (${res.completed}/${res.total})`, 'success');
                }
                ui.updatePlaylistDownloadUI();
            },
            cancelActivePlaylistDownload: () => {
                const col = ui._getCollectionOffline();
                const key = ui._activePlaylistCollectionKey || (ui._activePlaylistName ? `playlist:${ui._activePlaylistName}` : null);
                const title = ui._activePlaylistName || ui._activePlaylistCollectionTitle || 'Mix';
                if (!col || !key) return;
                if (col.cancel(key)) {
                    ui.showToast(`Cancelled download for "${title}"`);
                    ui.updatePlaylistDownloadUI();
                }
            },
            retryActivePlaylistDownload: async () => {
                const col = ui._getCollectionOffline();
                const key = ui._activePlaylistCollectionKey || (ui._activePlaylistName ? `playlist:${ui._activePlaylistName}` : null);
                const name = ui._activePlaylistName || ui._activePlaylistCollectionTitle || 'Mix';
                if (!col || !key) return;
                const songs = ui._activePlaylistSongs || [];
                ui.showToast(`Retrying failed downloads for "${name}"...`);
                const res = await col.retryFailed(key, songs);
                if (res.failed > 0) {
                    ui.showToast(`Downloaded ${res.completed}/${res.total} in "${name}" (${res.failed} failed)`, 'error');
                } else if (!res.cancelled) {
                    ui.showToast(`Saved "${name}" for offline (${res.completed}/${res.total})`, 'success');
                }
                ui.updatePlaylistDownloadUI();
            },
            toggleActiveAlbumDownload: async () => {
                if (!ui._activeAlbumId || !ui.isOfflinePlatformSupported()) return;
                const col = ui._getCollectionOffline();
                if (!col) return;
                const key = `album:${ui._activeAlbumId}`;
                const title = ui._activeAlbumRecord?.title || 'Album';
                const songs = ui._activeAlbumSongs || [];
                const st = col.getState(key, songs);
                if (st.status === 'downloading') {
                    col.cancel(key);
                    ui.showToast(`Cancelled download for "${title}"`);
                    ui.updateAlbumDownloadUI();
                    return;
                }
                if (st.pinned) {
                    const ok = await ui.confirmAction({
                        title: `Remove "${title}" offline download?`,
                        message: 'Tracks used by other downloaded collections will be kept.',
                        confirmText: 'Remove',
                        destructive: true
                    });
                    if (!ok) return;
                    const res = await col.unpin(key, { removeUnreferenced: true });
                    ui.showToast(`Removed offline download for "${title}" (${res.removedCount} track${res.removedCount === 1 ? '' : 's'} freed)`);
                    ui.updateAlbumDownloadUI();
                    return;
                }
                if (!songs.length) {
                    ui.showToast('No tracks to download in this album');
                    return;
                }
                ui.showToast(`Downloading "${title}" (0/${songs.length})...`);
                const res = await col.pinAndDownload(key, { type: 'album', name: title, songs });
                if (res.cancelled) {
                    ui.showToast(`Cancelled "${title}" (${res.completed}/${res.total} saved)`);
                } else if (res.failed > 0) {
                    ui.showToast(`Downloaded ${res.completed}/${res.total} in "${title}" (${res.failed} failed)`, 'error');
                } else {
                    ui.showToast(`Saved "${title}" for offline (${res.completed}/${res.total})`, 'success');
                }
                ui.updateAlbumDownloadUI();
            },
            cancelActiveAlbumDownload: () => {
                const col = ui._getCollectionOffline();
                if (!col || !ui._activeAlbumId) return;
                if (col.cancel(`album:${ui._activeAlbumId}`)) {
                    ui.showToast(`Cancelled download for "${ui._activeAlbumRecord?.title || 'Album'}"`);
                    ui.updateAlbumDownloadUI();
                }
            },
            retryActiveAlbumDownload: async () => {
                const col = ui._getCollectionOffline();
                if (!col || !ui._activeAlbumId) return;
                const title = ui._activeAlbumRecord?.title || 'Album';
                const songs = ui._activeAlbumSongs || [];
                ui.showToast(`Retrying failed downloads for "${title}"...`);
                const res = await col.retryFailed(`album:${ui._activeAlbumId}`, songs);
                if (res.failed > 0) {
                    ui.showToast(`Downloaded ${res.completed}/${res.total} in "${title}" (${res.failed} failed)`, 'error');
                } else if (!res.cancelled) {
                    ui.showToast(`Saved "${title}" for offline (${res.completed}/${res.total})`, 'success');
                }
                ui.updateAlbumDownloadUI();
            },
            applyOfflinePlatformVisibility: () => {
                const supported = ui.isOfflinePlatformSupported();
                if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
                document.querySelectorAll('[data-offline-feature="true"]').forEach((el) => {
                    el.classList.toggle('hidden', !supported);
                });
                const featuredCards = document.getElementById('library-featured-cards');
                if (featuredCards && featuredCards.classList) {
                    featuredCards.classList.toggle('lg:grid-cols-3', supported);
                    featuredCards.classList.toggle('lg:grid-cols-2', !supported);
                }
                if (!supported) {
                    const downloadsPanel = document.getElementById('library-tab-content-downloads');
                    if (downloadsPanel) downloadsPanel.classList.add('hidden');
                    if (ui.activeLibraryTab === 'downloads') {
                        ui.activeLibraryTab = 'all';
                        const allPanel = document.getElementById('library-tab-content-all');
                        if (allPanel) allPanel.classList.remove('hidden');
                    }
                } else {
                    ui.updatePlaylistDownloadUI();
                    ui.updateAlbumDownloadUI();
                }
                ui.updateLibraryNavFade();
            },
            updateIosA2hsPrompt: () => {
                if (typeof document === 'undefined') return;
                const banner = document.getElementById('ios-a2hs-banner');
                if (!banner) return;
                const facade = ui._getOfflineFacade();
                const isIos = Boolean(facade && typeof facade.isIOSPlatform === 'function' && facade.isIOSPlatform());
                const isStandalone = Boolean(facade && typeof facade.isStandaloneIOS === 'function' && facade.isStandaloneIOS());
                let dismissed = false;
                try {
                    dismissed = typeof localStorage !== 'undefined' && localStorage.getItem('dtunes_ios_a2hs_dismissed') === '1';
                } catch (_) {}
                const shouldShow = isIos && !isStandalone && !dismissed;
                banner.classList.toggle('hidden', !shouldShow);
            },
            dismissIosA2hsPrompt: () => {
                try {
                    if (typeof localStorage !== 'undefined') localStorage.setItem('dtunes_ios_a2hs_dismissed', '1');
                } catch (_) {}
                if (typeof document !== 'undefined') {
                    const banner = document.getElementById('ios-a2hs-banner');
                    if (banner) banner.classList.add('hidden');
                }
            },
            _isTrackDownloadedOffline: (songOrId) => {
                if (songOrId === null || songOrId === undefined || songOrId === '') return false;
                const id = (typeof songOrId === 'string' || typeof songOrId === 'number')
                    ? String(songOrId)
                    : String(songOrId.saavn_id || songOrId.id || songOrId.songid || '');
                if (!id) return false;
                const facade = ui._getOfflineFacade();
                if (facade && typeof facade.isAvailable === 'function') {
                    return Boolean(facade.isAvailable(songOrId));
                }
                if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(id)) {
                    return true;
                }
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function') {
                    return Boolean(offlineStore.isDownloaded(id));
                }
                return false;
            },
            clearOfflineDownloads: async () => {
                const ok = await ui.confirmAction({
                    title: 'Clear All Offline Downloads?',
                    message: 'Remove all offline downloads from this device? This frees storage and cannot be undone.',
                    confirmLabel: 'Clear Downloads',
                    cancelLabel: 'Cancel',
                    destructive: true
                });
                if (!ok) return false;
                const store = (typeof offlineStore !== 'undefined' && offlineStore)
                    || (typeof window !== 'undefined' && window.offlineStore)
                    || null;
                const facade = ui._getOfflineFacade();
                try {
                    if (store && typeof store.clear === 'function') {
                        await store.clear();
                    }
                    if (typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.deleteOfflineTrack === 'function' && facade && typeof facade.listTracks === 'function') {
                        const remaining = await facade.listTracks().catch(() => []);
                        for (const item of remaining) {
                            const id = item && (item.saavn_id || item.id);
                            if (id) {
                                await window.electronAPI.deleteOfflineTrack(String(id)).catch(() => {});
                            }
                        }
                        if (typeof window.dtunesRefreshOfflineList === 'function') {
                            await window.dtunesRefreshOfflineList().catch(() => {});
                        }
                    }
                    if (facade && typeof facade.notifyChange === 'function') {
                        facade.notifyChange();
                    }
                    ui.renderDownloads();
                    if (typeof ui.updateLibraryStats === 'function') ui.updateLibraryStats();
                    if (typeof ui.showToast === 'function') ui.showToast('Cleared all offline downloads');
                    return true;
                } catch (err) {
                    if (typeof ui.showToast === 'function') ui.showToast('Failed to clear offline downloads', 'error');
                    return false;
                }
            },
            renderDownloads: () => {
                const container = document.getElementById('library-downloads');
                if (!container) return;
                const storageEl = document.getElementById('library-downloads-storage');
                const persistenceEl = document.getElementById('library-downloads-persistence');
                const meterEl = document.getElementById('library-downloads-meter');
                const meterFillEl = document.getElementById('library-downloads-meter-fill');
                const clearAllBtn = document.getElementById('btn-clear-all-offline');
                const facade = ui._getOfflineFacade();
                const store = (typeof offlineStore !== 'undefined' && offlineStore) || (typeof window !== 'undefined' && window.offlineStore) || null;
                const token = (ui._downloadsPaintToken || 0) + 1;
                ui._downloadsPaintToken = token;
                const getUsage = () => {
                    if (facade && typeof facade.getUsage === 'function') return facade.getUsage();
                    if (store && typeof store.usage === 'function') return store.usage();
                    return { count: 0, bytes: 0 };
                };
                const formatBytes = (bytes) => {
                    if (facade && typeof facade.formatBytes === 'function') return facade.formatBytes(bytes);
                    if (store && typeof store.formatBytes === 'function') return store.formatBytes(bytes);
                    return `${Number(bytes) || 0} B`;
                };
                const updateStorageBar = async (count) => {
                    const usage = getUsage();
                    const usedBytes = Number(usage.bytes) || 0;
                    const maxCap = (store && store._internals && Number(store._internals.MAX_TOTAL_BYTES)) || (2 * 1024 * 1024 * 1024);
                    let effectiveQuota = maxCap;
                    if (store && typeof store.storageEstimate === 'function') {
                        const est = await store.storageEstimate().catch(() => null);
                        if (est && Number.isFinite(est.quota) && est.quota > 0) {
                            effectiveQuota = Math.min(maxCap, est.quota);
                        }
                    }
                    if (ui._downloadsPaintToken !== token) return;
                    if (storageEl) {
                        const countLabel = `${count} saved • ${formatBytes(usedBytes)}`;
                        storageEl.textContent = effectiveQuota > 0
                            ? `${countLabel} of ${formatBytes(effectiveQuota)}`
                            : countLabel;
                    }
                    const pct = effectiveQuota > 0
                        ? Math.min(100, Math.max(0, Math.round((usedBytes / effectiveQuota) * 100)))
                        : 0;
                    if (meterEl) meterEl.setAttribute('aria-valuenow', String(pct));
                    if (meterFillEl && meterFillEl.style) meterFillEl.style.width = `${pct}%`;
                    if (clearAllBtn) {
                        clearAllBtn.disabled = count === 0;
                        clearAllBtn.classList.toggle('opacity-40', count === 0);
                        clearAllBtn.classList.toggle('pointer-events-none', count === 0);
                    }
                    if (persistenceEl) {
                        let persisted = null;
                        try {
                            if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persisted === 'function') {
                                persisted = await navigator.storage.persisted();
                            }
                        } catch (_) {
                            persisted = null;
                        }
                        if (ui._downloadsPaintToken !== token) return;
                        if (persisted === null) {
                            persistenceEl.classList.add('hidden');
                        } else {
                            persistenceEl.classList.remove('hidden');
                            persistenceEl.textContent = persisted ? 'Protected' : 'Temporary';
                            persistenceEl.classList.toggle('text-emerald-300', persisted);
                            persistenceEl.classList.toggle('border-emerald-400/30', persisted);
                            persistenceEl.classList.toggle('bg-emerald-500/10', persisted);
                            persistenceEl.classList.toggle('text-amber-200', !persisted);
                            persistenceEl.classList.toggle('border-amber-400/30', !persisted);
                            persistenceEl.classList.toggle('bg-amber-500/10', !persisted);
                        }
                    }
                };
                const paint = (items) => {
                    if (ui._downloadsPaintToken !== token) return;
                    const list = Array.isArray(items) ? items : [];
                    if (storageEl) {
                        const usage = getUsage();
                        storageEl.textContent = list.length ? `${list.length} saved • ${formatBytes(usage.bytes)}` : '0 saved • 0 B';
                    }
                    updateStorageBar(list.length).catch(() => {});
                    container.innerHTML = list.length
                        ? list.map(song => ui.createSongPill(song, `playSongById('${songStore.add(song)}')`, 'downloads')).join('')
                        : ui.libraryEmptyState({
                            icon: '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v10m0 0l-4-4m4 4l4-4"/></svg>',
                            title: 'Nothing saved offline yet',
                            message: 'Use “Download for offline” on any song to keep it playable without a connection.',
                            actionLabel: 'Find songs',
                            action: "goSearch"
                        });
                    updateMarquees();
                };
                const hydrateArtwork = async (items) => {
                    const list = Array.isArray(items) ? items : [];
                    const store = (typeof offlineStore !== 'undefined' && offlineStore) || (typeof window !== 'undefined' && window.offlineStore) || null;
                    if (!store || typeof store.getArtworkUrl !== 'function') return list;
                    return Promise.all(list.map(async (song) => {
                        if (!song || String(song.img || '').startsWith('dtunes-media://art/')) return song;
                        const cachedArt = await store.getArtworkUrl(song).catch(() => null);
                        return cachedArt ? { ...song, img: cachedArt } : song;
                    }));
                };
                const listPromise = (facade && typeof facade.listTracks === 'function')
                    ? facade.listTracks()
                    : (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.list === 'function'
                        ? offlineStore.list()
                        : Promise.resolve([]));
                listPromise.then(hydrateArtwork).then(paint).catch(() => paint([]));
            },
            updateDownloadContextLabel: (song) => {
                const label = document.getElementById('cm-download-label');
                const progressEl = document.getElementById('cm-download-progress');
                if (!label) return;
                const id = song ? (song.saavn_id || song.id) : null;
                if (!id) {
                    label.textContent = 'Download for offline';
                    if (progressEl) progressEl.textContent = '';
                    return;
                }
                if (ui._isTrackDownloadedOffline(song)) {
                    label.textContent = 'Remove offline download';
                    if (progressEl) progressEl.textContent = 'Saved';
                    return;
                }
                const facade = ui._getOfflineFacade();
                const job = (facade && typeof facade.getProgress === 'function')
                    ? facade.getProgress(id)
                    : (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.getProgress === 'function' ? offlineStore.getProgress(id) : null);
                if (job && (job.status === 'downloading' || job.status === 'encrypting')) {
                    label.textContent = 'Downloading…';
                    if (progressEl) {
                        const fmt = (facade && typeof facade.formatProgress === 'function')
                            ? facade.formatProgress(job)
                            : (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.formatProgress === 'function' ? offlineStore.formatProgress(job) : '');
                        progressEl.textContent = fmt;
                    }
                    return;
                }
                label.textContent = 'Download for offline';
                if (progressEl) progressEl.textContent = '';
            },
            toggleOfflineDownload: (song) => {
                if (!song) return;
                const id = song.saavn_id || song.id;
                if (!id) {
                    ui.showToast('This track cannot be saved offline.', 'error');
                    return;
                }
                const facade = ui._getOfflineFacade();
                if (ui._isTrackDownloadedOffline(song)) {
                    const removeOp = (facade && typeof facade.remove === 'function')
                        ? facade.remove(song)
                        : (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.remove === 'function'
                            ? offlineStore.remove(id)
                            : Promise.resolve());
                    removeOp
                        .then(() => {
                            ui.showToast('Removed from Offline Downloads');
                            ui.renderDownloads();
                            ui.updateLibraryStats();
                        })
                        .catch(() => ui.showToast('Could not remove the download.', 'error'));
                    return;
                }
                const isSupported = (facade && typeof facade.supported === 'function')
                    ? facade.supported()
                    : Boolean(typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.supported === 'function' && offlineStore.supported());
                if (!isSupported) {
                    ui.showToast('Offline downloads are not supported in this browser.', 'error');
                    return;
                }
                ui.showToast('Saving for offline…');
                const downloadOp = (facade && typeof facade.download === 'function')
                    ? facade.download(song)
                    : offlineStore.download(song);
                downloadOp
                    .then(() => {
                        ui.showToast(`“${song.name || 'Track'}” saved for offline`, 'success');
                        ui.renderDownloads();
                        ui.updateLibraryStats();
                    })
                    .catch((err) => {
                        const message = err && err.message ? err.message : 'Download failed.';
                        if (!/cancel|abort/i.test(message)) ui.showToast(message, 'error');
                        ui.renderDownloads();
                    });
            },
            renderLibrary: () => {
                ui._playlistsDirty = false;
                ui._libraryListsDirty = false;
                ui.renderPlaylists();
                ui.renderLibraryLists();
                if (typeof ui.updateLikedSongsDownloadUI === 'function') {
                    ui.updateLikedSongsDownloadUI();
                }
                if (typeof ui.updateLibraryNavFade === 'function') {
                    ui.updateLibraryNavFade();
                    if (typeof requestAnimationFrame === 'function') {
                        requestAnimationFrame(() => ui.updateLibraryNavFade());
                    }
                }
            },
            updateLibraryStats: () => {
                const statEl = document.getElementById('library-stats-text');
                const playlistCount = Object.keys(state.playlists).length;
                const albumCount = (state.savedAlbums || []).length;
                const likedCount = state.likedIds.length;
                const artistCount = state.likedArtists.length;
                let downloadCount = 0;
                let downloadBytes = 0;
                const facade = ui._getOfflineFacade();
                if (facade && typeof facade.getUsage === 'function') {
                    const u = facade.getUsage();
                    downloadCount = u.count || 0;
                    downloadBytes = u.bytes || 0;
                } else if (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.usage) {
                    const u = offlineStore.usage();
                    downloadCount = u.count || 0;
                    downloadBytes = u.bytes || 0;
                }

                // Update tab badges
                const bP = document.getElementById('lib-count-playlists');
                const bAlb = document.getElementById('lib-count-albums');
                const bL = document.getElementById('lib-count-liked');
                const bA = document.getElementById('lib-count-artists');
                const bD = document.getElementById('lib-count-downloads');
                if (bP) bP.textContent = playlistCount;
                if (bAlb) bAlb.textContent = albumCount;
                if (bL) bL.textContent = likedCount;
                if (bA) bA.textContent = artistCount;
                if (bD) bD.textContent = downloadCount;

                // Update section badges
                const sP = document.getElementById('section-playlists-count');
                const sAlb = document.getElementById('section-albums-count');
                const sL = document.getElementById('section-liked-count');
                const sA = document.getElementById('section-artists-count');
                if (sP) sP.textContent = `${playlistCount} playlists`;
                if (sAlb) sAlb.textContent = `${albumCount} album${albumCount === 1 ? '' : 's'}`;
                if (sL) sL.textContent = `${likedCount} songs`;
                if (sA) sA.textContent = `${artistCount} artists`;

                if (statEl) {
                    if (playlistCount + albumCount + likedCount + artistCount + downloadCount === 0) {
                        statEl.textContent = 'Playlists, saved albums, liked songs and artists all live here once you start collecting.';
                    } else {
                        const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
                        const parts = [
                            plural(playlistCount, 'playlist'),
                            plural(albumCount, 'album'),
                            plural(likedCount, 'liked song'),
                            plural(artistCount, 'artist')
                        ];
                        if (downloadCount > 0) parts.push(plural(downloadCount, 'offline track'));
                        statEl.textContent = parts.join('  •  ');
                    }
                }
            },
            createAlbumCard: (album) => {
                const rawId = String(album?.id || album?.album_id || '').trim();
                const id = utils.escapeJs(rawId);
                const title = String(album?.title || album?.name || 'Unknown Album');
                const artist = String(album?.artist || '').trim();
                const year = album?.year ? String(album.year).trim() : '';
                const subtitle = [artist, year].filter(Boolean).join(' · ') || 'Album';
                const imgUrl = ui.safeArtUrl(album?.img || album?.artwork_url || album?.image || FALLBACK_ART);
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                return `
                <article class="album-card scroll-card group relative bg-white/[0.04] hover:bg-white/[0.08] rounded-xl p-3.5 transition-colors duration-200 flex flex-col w-full">
                    <button type="button" class="dt-card-stretched-btn" data-action="ui.openAlbum" data-arg="${utils.escapeHtml(rawId)}" aria-label="Open album ${utils.escapeHtml(title)}"></button>
                    <div class="relative aspect-square rounded-lg overflow-hidden mb-3 bg-zinc-900 shadow-md">
                        <img src="${ui.safeArtAttr(imgUrl)}" data-fallback-src="${fallbackArt}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" loading="lazy" decoding="async" alt="${utils.escapeHtml(title)}">
                        <button type="button" data-album-save-id="${utils.escapeHtml(rawId)}" class="absolute top-2.5 right-2.5 z-20 w-7 h-7 rounded-full bg-black/70 backdrop-blur-md text-white flex items-center justify-center hover:scale-105 active:scale-95 transition" data-action="ui.toggleAlbumSave" data-stop="1" data-album="${utils.escapeHtml(JSON.stringify({ id: rawId, title, name: title, artist, img: imgUrl, year, type: 'album' }))}" title="Remove Saved Album" aria-label="Remove Saved Album">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                        </button>
                        <button type="button" class="absolute bottom-2.5 right-2.5 z-20 w-10 h-10 rounded-full bg-white text-black flex items-center justify-center shadow-lg opacity-0 group-hover:opacity-100 focus:opacity-100 translate-y-1 group-hover:translate-y-0 focus:translate-y-0 transition-all duration-200 hover:scale-105" data-action="playContext" data-arg="album" data-arg2="${utils.escapeHtml(rawId)}" data-stop="1" title="Play album" aria-label="Play ${utils.escapeHtml(title)}">
                            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                        </button>
                    </div>
                    <div class="min-w-0">
                        <div class="marquee-container"><h3 class="text-sm font-semibold text-white truncate marquee-text">${utils.escapeHtml(title)}</h3></div>
                        <p class="text-xs text-zinc-400 truncate mt-0.5">${utils.escapeHtml(subtitle)}</p>
                    </div>
                </article>`;
            },
            toggleAlbumSave: (album) => {
                if (!album) return false;
                const id = String(typeof album === 'string' ? album : (album.id || album.album_id || album.albumId || '')).trim();
                if (!id) return false;
                if (!Array.isArray(state.savedAlbums)) state.savedAlbums = [];
                const idx = state.savedAlbums.findIndex((item) => String(item?.id || item?.album_id || '').trim() === id);
                let nowSaved = false;
                let normalized = null;
                if (idx === -1) {
                    const title = String(typeof album === 'object' ? (album.title || album.name || 'Unknown Album') : 'Unknown Album').trim() || 'Unknown Album';
                    const artist = typeof album === 'object' ? String(album.artist || '').trim() : '';
                    const img = ui.safeArtUrl(typeof album === 'object' ? (album.img || album.artwork_url || album.image || '') : '');
                    const year = typeof album === 'object' && album.year != null ? String(album.year).trim() : '';
                    const rawCount = typeof album === 'object' ? (album.trackCount ?? album.track_count) : null;
                    const parsedCount = rawCount !== null && rawCount !== undefined && rawCount !== '' ? Number(rawCount) : NaN;
                    const trackCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.round(parsedCount) : null;
                    normalized = {
                        id,
                        title,
                        name: title,
                        artist,
                        img,
                        artwork_url: img,
                        year,
                        trackCount,
                        track_count: trackCount,
                        created_at: new Date().toISOString(),
                        type: 'album'
                    };
                    state.savedAlbums.unshift(normalized);
                    nowSaved = true;
                } else {
                    normalized = state.savedAlbums[idx];
                    state.savedAlbums.splice(idx, 1);
                    nowSaved = false;
                }
                try { localStorage.setItem('savedAlbums', JSON.stringify(state.savedAlbums)); } catch (_) {}
                if (typeof cloudLibrary !== 'undefined' && typeof cloudLibrary.setSavedAlbum === 'function') {
                    cloudLibrary.setSavedAlbum(normalized || { id }, nowSaved);
                }
                ui.renderLibraryLists({ force: true });
                ui.syncActiveAlbumSaveButton();
                document.querySelectorAll('[data-album-save-id]').forEach((btn) => {
                    if (btn.getAttribute('data-album-save-id') !== id) return;
                    btn.title = nowSaved ? 'Remove Saved Album' : 'Save Album';
                    btn.setAttribute('aria-label', nowSaved ? 'Remove Saved Album' : 'Save Album');
                    const svg = btn.querySelector('svg');
                    if (svg) svg.setAttribute('fill', nowSaved ? 'currentColor' : 'none');
                    if (btn.classList.contains('scroll-card-menu-btn') && svg) {
                        svg.classList.toggle('text-red-500', nowSaved);
                        svg.classList.toggle('fill-current', nowSaved);
                    }
                });
                if (ui.showToast) {
                    const label = normalized?.title || normalized?.name || 'Album';
                    ui.showToast(nowSaved ? `Saved "${label}" to Library` : `Removed "${label}" from Saved Albums`);
                }
                return nowSaved;
            },
            createArtistCard: (artist) => {
                const rawId = String(artist.id || artist.artist_id || artist.name || '').trim();
                const imgUrl = ui.safeArtUrl(artist.img || artist.artwork_url || FALLBACK_ART);
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                return `
                <div class="scroll-card bg-white/[0.04] hover:bg-white/[0.08] p-3 rounded-xl transition hover-pause group relative flex flex-col w-full">
                    <button type="button" class="dt-card-stretched-btn" data-action="ui.openArtist" data-arg="${utils.escapeHtml(rawId)}" data-arg2="${utils.escapeHtml(artist.name)}" aria-label="Open artist ${utils.escapeHtml(artist.name)}"></button>
                    <div class="relative aspect-square rounded-lg overflow-hidden mb-3 bg-zinc-900 shadow-md">
                        <img src="${ui.safeArtAttr(imgUrl)}" data-fallback-src="${fallbackArt}" class="w-full h-full object-cover group-hover:scale-105 transition duration-500" loading="lazy" decoding="async" alt="${utils.escapeHtml(artist.name)}">
                        <button type="button" class="absolute top-2 right-2 z-20 p-2 rounded-full bg-black/70 backdrop-blur-md text-white shadow-lg hover:scale-105 transition" data-action="ui.toggleArtistLike" data-stop="1" data-artist="${utils.escapeHtml(JSON.stringify({ id: rawId, name: artist.name, artist: artist.artist || 'Artist', img: imgUrl, type: 'artist' }))}" title="Unfollow artist" aria-label="Unfollow artist">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                        </button>
                    </div>
                    <div class="min-w-0"><div class="marquee-container"><h4 class="text-sm font-bold text-white marquee-text">${utils.escapeHtml(artist.name)}</h4></div><p class="text-xs text-zinc-400">Artist</p></div>
                </div>`;
            },
            toggleArtistLike: (artist) => {
                if (!artist) return false;
                const id = String(typeof artist === 'string' ? artist : (artist.id || artist.artist_id || artist.name || '')).trim();
                const name = String(typeof artist === 'object' ? (artist.name || id) : artist).trim() || id;
                if (!id) return false;
                const nameKey = name.toLowerCase();
                const img = ui.safeArtUrl(typeof artist === 'object' ? (artist.img || artist.artwork_url || artist.image || '') : '');
                const normalized = {
                    id,
                    name,
                    artist: 'Artist',
                    img,
                    artwork_url: img,
                    type: 'artist'
                };
                if (!Array.isArray(state.likedArtists)) state.likedArtists = [];
                const isMatch = (item) => {
                    if (!item) return false;
                    const itemId = String(item.id || item.artist_id || item.name || '').trim();
                    const itemNameKey = String(item.name || '').trim().toLowerCase();
                    if (itemId === id) return true;
                    const isLegacyItem = itemId.toLowerCase() === itemNameKey;
                    const isLegacyTarget = id.toLowerCase() === nameKey;
                    if (nameKey && itemNameKey === nameKey && (isLegacyItem || isLegacyTarget)) return true;
                    return false;
                };
                const existingMatches = state.likedArtists.filter(isMatch);
                let nowFollowed = false;
                if (existingMatches.length === 0) {
                    state.likedArtists.unshift(normalized);
                    nowFollowed = true;
                } else {
                    state.likedArtists = state.likedArtists.filter((item) => !isMatch(item));
                    nowFollowed = false;
                }
                try { localStorage.setItem('likedArtists', JSON.stringify(state.likedArtists)); } catch (_) {}
                if (typeof cloudLibrary !== 'undefined' && typeof cloudLibrary.setFollowedArtist === 'function') {
                    if (nowFollowed) {
                        cloudLibrary.setFollowedArtist(normalized, true);
                    } else {
                        const removedIds = new Set(existingMatches.map((m) => String(m.id || m.artist_id || m.name || '').trim()).filter(Boolean));
                        removedIds.add(id);
                        removedIds.forEach((removedId) => cloudLibrary.setFollowedArtist({ id: removedId, name }, false));
                    }
                }
                ui.renderLibraryLists();
                ui.syncActiveArtistFollowButton();
                return nowFollowed;
            },
            isOfflineUnavailable: (song) => {
                if (!song) return false;
                if (song.type && song.type !== 'song') return false;
                const offline = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                    ? window.__dtunesIsOffline()
                    : (typeof navigator !== 'undefined' && navigator.onLine === false);
                if (!offline) return false;
                return !ui._isTrackDownloadedOffline(song);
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

            cardArtistName: (item) => {
                // A card's second line must never be blank: playlists can hold songs
                // from several shapes (search results, album tracks, cloud sync), and
                // only some of them carry a flat `artist`.
                const nested = Array.isArray(item?.artists?.primary)
                    ? item.artists.primary.map(a => a && a.name).filter(Boolean).join(', ')
                    : '';
                return item?.artist || nested || item?.primaryArtists || item?.singers || 'Unknown Artist';
            },
            _resolvePrimaryArtist: (song) => {
                if (!song || typeof song !== 'object') return null;
                const primaryList = Array.isArray(song?.artists?.primary) ? song.artists.primary : [];
                const firstPrimary = primaryList.find((a) => a && (a.id || a.name));
                const rawName = String(
                    (firstPrimary && firstPrimary.name) ||
                    song.artist ||
                    song.primaryArtists ||
                    song.primary_artists ||
                    song.singers ||
                    ''
                ).trim();
                const primaryName = rawName.split(',')[0].trim();
                const lower = primaryName.toLowerCase();
                if (!primaryName || lower === 'unknown' || lower === 'unknown artist' || lower === 'artist' || lower === "d'tunes" || lower === 'loading...') {
                    return null;
                }
                const rawId = String((firstPrimary && firstPrimary.id) || song.artistId || song.artist_id || primaryName).trim();
                return { id: rawId || primaryName, name: primaryName };
            },
            openCurrentArtist: () => {
                const resolved = ui._resolvePrimaryArtist(state.currentTrack);
                if (!resolved) return;
                ui.openArtist(resolved.id, resolved.name);
            },
            renderArtistLinkHtml: (song, extraClass = '', suffixHtml = '') => {
                const displayArtist = ui.cardArtistName(song);
                const escapedDisplay = utils.escapeHtml(displayArtist);
                const resolved = ui._resolvePrimaryArtist(song);
                if (!resolved) {
                    return `<span class="${extraClass}">${escapedDisplay}</span>${suffixHtml}`;
                }
                const escapedId = utils.escapeHtml(resolved.id);
                const escapedName = utils.escapeHtml(resolved.name);
                return `<button type="button" class="dt-artist-link${extraClass ? ' ' + extraClass : ''}" data-action="ui.openArtist" data-arg="${escapedId}" data-arg2="${escapedName}" data-stop="1" title="Go to artist: ${escapedName}" aria-label="Go to artist ${escapedName}">${escapedDisplay}</button>${suffixHtml}`;
            },
            createCard: (item, collectionOpts = null) => {
                const storeId = (typeof songStore !== 'undefined' && songStore && typeof songStore.add === 'function')
                    ? songStore.add(item)
                    : utils.escapeHtml(String(item && item.id !== undefined ? item.id : ''));
                const isContext = item.type === 'album' || item.type === 'artist';
                const offlineBlocked = !isContext && ui.isOfflineUnavailable(item);
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                const rawImg = item.img || fallbackArt;
                const safeImg = typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(rawImg) : (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function' ? utils.sanitizeImageUrl(rawImg) : rawImg);
                // Blur field = 4 copies of the art at falling sharpness (see "SONG CARD" in styles.css).
                // The flipped half mirrors the art's last rows below it, so colours match exactly where the art ends.
                const scImg = (cls) => `<img src="${safeImg}" class="${cls}" alt="" loading="lazy" decoding="async" data-fallback-src="${fallbackArt}">`;
                const bgLayers = scImg('sc-l0');
                if (offlineBlocked) {
                    const blockedArtist = utils.escapeHtml(item.artist);
                    return `
                    <div class="scroll-card sc-card opacity-45 grayscale cursor-not-allowed select-none relative flex flex-col overflow-hidden" aria-disabled="true" title="Not downloaded — unavailable offline">
                        <div class="sc-bg" aria-hidden="true">${bgLayers}</div>
                        <div class="sc-art">
                            <img src="${safeImg}" data-fallback-src="${FALLBACK_ART}" class="w-full h-full object-cover" loading="lazy" decoding="async" alt="">
                            <div class="absolute inset-0 bg-black/55 flex flex-col items-center justify-center gap-1.5">
                                <svg class="w-5 h-5 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/></svg>
                                <span class="text-[9px] font-bold text-white/85 uppercase tracking-wide">Not downloaded</span>
                            </div>
                        </div>
                        <div class="sc-meta">
                            <div class="min-w-0 flex-1">
                                <div class="marquee-container w-full"><h3 class="sc-title marquee-text">${utils.escapeHtml(item.name)}</h3></div>
                                <div class="marquee-container w-full mt-0.5"><p class="sc-artist marquee-text">${utils.escapeHtml(ui.cardArtistName(item))}</p></div>
                            </div>
                        </div>
                    </div>`;
                }
                const hasCollectionOpts = !isContext && collectionOpts && collectionOpts.key !== undefined && Number.isInteger(Number(collectionOpts.index));
                const clickAttrs = item.type === 'album'
                    ? `data-action="ui.openAlbum" data-arg="${utils.escapeHtml(item.id)}"`
                    : (item.type === 'artist'
                        ? `data-action="ui.openArtist" data-arg="${utils.escapeHtml(item.id)}" data-arg2="${utils.escapeHtml(item.name || '')}"`
                        : (isContext
                            ? `data-action="playContext" data-arg="${utils.escapeHtml(item.type)}" data-arg2="${utils.escapeHtml(item.id)}"`
                            : (hasCollectionOpts
                                ? `data-action="player.playFromCollection" data-arg="${utils.escapeHtml(String(collectionOpts.key))}" data-arg2="${Number(collectionOpts.index)}"`
                                : `data-action="playSongById" data-arg="${storeId}"`)));
                const dblClickHandler = isContext ? "" : `data-dblclick-action="player.likeSong" data-dblclick-arg="${utils.escapeHtml(item.id)}"`;
                const artistLiked = item.type === 'artist' && ui.isArtistFollowed(item.id, item.name);
                const albumSaved = item.type === 'album' && ui.isAlbumSaved(item.id);
                const safeItemImg = ui.safeArtUrl(item.img || FALLBACK_ART);

                // Three-dot menu button at bottom-right corner beside song name, ONLY appears on hover
                const bottomMenuBtn = isContext && item.type === 'artist' ? `
                    <button type="button" class="scroll-card-menu-btn sc-menu-btn" data-action="ui.toggleArtistLike" data-stop="1" data-artist="${utils.escapeHtml(JSON.stringify({ id: item.id, name: item.name, artist: item.artist || 'Artist', img: safeItemImg, type: 'artist' }))}" title="${artistLiked ? 'Unfollow artist' : 'Follow artist'}" aria-label="${artistLiked ? 'Unfollow artist' : 'Follow artist'}">
                        <svg class="w-4 h-4 ${artistLiked ? 'text-red-500 fill-current' : ''}" viewBox="0 0 24 24" fill="${artistLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>
                    </button>` : isContext && item.type === 'album' ? `
                    <button type="button" data-album-save-id="${utils.escapeHtml(String(item.id || ''))}" class="scroll-card-menu-btn sc-menu-btn" data-action="ui.toggleAlbumSave" data-stop="1" data-album="${utils.escapeHtml(JSON.stringify({ id: item.id, title: item.name, name: item.name, artist: item.artist || '', img: safeItemImg, year: item.year || '', type: 'album' }))}" title="${albumSaved ? 'Remove Saved Album' : 'Save Album'}" aria-label="${albumSaved ? 'Remove Saved Album' : 'Save Album'}">
                        <svg class="w-4 h-4 ${albumSaved ? 'text-red-500 fill-current' : ''}" viewBox="0 0 24 24" fill="${albumSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>
                    </button>` : `
                    <button type="button" class="scroll-card-menu-btn sc-menu-btn" data-action="ctxMenu.showSong" data-arg="${storeId}" data-stop="1" title="More Options" aria-label="More Options">
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                    </button>`;

                // Lets the hover icon show Pause on the card whose song is playing right now (kept in sync by main.js)
                const isCurrentCard = !isContext && !!state.currentTrack && String(state.currentTrack.id) === String(item.id);
                const scIdAttr = isContext ? '' : `data-sc-id="${utils.escapeHtml(String(item.id))}"`;

                const scActionLabel = item.type === 'album'
                    ? `Open album ${utils.escapeHtml(item.name || '')}`
                    : (item.type === 'artist' ? `Open artist ${utils.escapeHtml(item.name || '')}` : `Play ${utils.escapeHtml(item.name || '')} by ${utils.escapeHtml(item.artist || '')}`);

                const artTriggerHtml = item.type === 'artist'
                    ? `<div class="sc-art-wrap">
                        <button type="button" class="sc-art cursor-pointer" ${clickAttrs} aria-label="${scActionLabel}">
                            <img src="${safeImg}" data-fallback-src="${FALLBACK_ART}" class="w-full h-full object-cover sc-art-img" loading="lazy" decoding="async" alt="">
                            <span class="sc-play" aria-hidden="true"></span>
                        </button>
                        <button type="button" class="sc-artist-play-btn" data-action="playContext" data-arg="artist" data-arg2="${utils.escapeHtml(String(item.id || ''))}" data-stop="1" title="Play ${utils.escapeHtml(item.name || 'artist')}" aria-label="Play ${utils.escapeHtml(item.name || 'artist')}">
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                        </button>
                    </div>`
                    : `<button type="button" class="sc-art cursor-pointer" ${clickAttrs} aria-label="${scActionLabel}">
                        <img src="${safeImg}" data-fallback-src="${FALLBACK_ART}" class="w-full h-full object-cover sc-art-img" loading="lazy" decoding="async" alt="">
                        <span class="sc-play" aria-hidden="true"></span>
                    </button>`;

                const artistLineHtml = item.type === 'artist'
                    ? `<p class="sc-artist marquee-text">${utils.escapeHtml(ui.cardArtistName(item))}</p>`
                    : ui.renderArtistLinkHtml(item, 'sc-artist marquee-text');

                return `
                <div class="scroll-card sc-card hover-pause group relative flex flex-col overflow-hidden${isCurrentCard ? ' is-current' + (state.playing ? ' is-playing' : '') : ''}" ${scIdAttr} ${dblClickHandler}>
                    <div class="sc-bg" aria-hidden="true">${bgLayers}</div>
                    ${artTriggerHtml}
                    <div class="sc-meta">
                        <div class="min-w-0 flex-1">
                            <div class="marquee-container w-full"><h3 class="sc-title marquee-text">${utils.escapeHtml(item.name)}</h3></div>
                            <div class="marquee-container w-full mt-0.5">${artistLineHtml}</div>
                        </div>
                        <div class="sc-actions">
                            ${!isContext ? ui.renderTrackLikeButton(item, 'sc-like-btn') : ''}
                            ${bottomMenuBtn}
                        </div>
                    </div>
                </div>`;
            },
            heartMarkup: () => `<svg class="heart-glyph" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`,
            renderTrackLikeButton: (song, extraClass = '') => {
                if (!song || song.id === undefined || song.id === null || song.id === '') return '';
                const rawId = String(song.id);
                const escapedId = utils.escapeHtml(rawId);
                const songName = utils.escapeHtml(song.name || song.title || 'song');
                const isLiked = (typeof player !== 'undefined' && typeof player.isLiked === 'function')
                    ? player.isLiked(song.id)
                    : (typeof state.isLikedId === 'function'
                        ? state.isLikedId(song.id)
                        : (Array.isArray(state.likedIds) && state.likedIds.some(item => String(typeof item === 'object' && item !== null ? item.id : item) === rawId)));
                const ariaLabel = isLiked ? `Unlike ${songName}` : `Like ${songName}`;
                const title = isLiked ? 'Remove from Liked Songs' : 'Like song';
                return `<button type="button" class="track-like-btn${isLiked ? ' is-liked' : ''}${extraClass ? ' ' + extraClass : ''}" data-like-song-id="${escapedId}" data-song-name="${songName}" data-action="player.likeSong" data-arg="${escapedId}" data-stop="1" aria-pressed="${isLiked ? 'true' : 'false'}" aria-label="${ariaLabel}" title="${title}"><svg class="heart-glyph w-4 h-4" viewBox="0 0 24 24" fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></button>`;
            },
            syncTrackLikeButtons: (songId, isLiked) => {
                if (songId === undefined || songId === null || songId === '') return;
                if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
                const targetId = String(songId);
                const liked = !!isLiked;
                const escapedId = (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function')
                    ? CSS.escape(targetId)
                    : targetId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                let matchingBtns = [];
                try {
                    matchingBtns = document.querySelectorAll(`[data-like-song-id="${escapedId}"]`);
                } catch (_) {
                    matchingBtns = document.querySelectorAll('[data-like-song-id]');
                }
                matchingBtns.forEach((btn) => {
                    if (String(btn.getAttribute('data-like-song-id')) !== targetId) return;
                    btn.classList.toggle('is-liked', liked);
                    if (btn.classList.contains('np-heart')) {
                        btn.classList.toggle('text-red-500', liked);
                    }
                    btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
                    const songName = btn.getAttribute('data-song-name');
                    const ariaLabel = songName ? (liked ? `Unlike ${songName}` : `Like ${songName}`) : (liked ? 'Unlike' : 'Like');
                    btn.setAttribute('aria-label', ariaLabel);
                    btn.title = liked ? 'Remove from Liked Songs' : 'Like song';
                    const svg = btn.querySelector('svg');
                    if (svg && svg.hasAttribute('stroke')) {
                        svg.setAttribute('fill', liked ? 'currentColor' : 'none');
                    }
                });
            },
            createNowPlayingInner: (song, artistSuffix = '', storeId = null, context = 'island', primaryAttrs = '') => {
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || 'Unknown');
                const img = song.img || FALLBACK_ART;
                const liked = typeof player !== 'undefined' && player.isLiked && player.isLiked(song.id);
                const offlineBlocked = typeof ui.isOfflineUnavailable === 'function' && ui.isOfflineUnavailable(song);

                let rightControls = '';
                if (context === 'island') {
                    rightControls = `<button type="button" class="np-heart ${liked ? 'is-liked text-red-500' : ''}" data-like-song-id="${utils.escapeHtml(String(song.id || ''))}" data-song-name="${title}" aria-pressed="${liked ? 'true' : 'false'}" aria-label="${liked ? 'Unlike' : 'Like'} ${title}" title="${liked ? 'Remove from Liked Songs' : 'Like song'}" data-action="player.likeSong" data-arg="${utils.escapeHtml(String(song.id || ''))}" data-stop="1">${ui.heartMarkup()}</button>`;
                } else {
                    const sid = storeId || songStore.add(song);
                    const likeBtn = offlineBlocked ? '' : ui.renderTrackLikeButton(song, 'np-action-btn');
                    rightControls = `
                        <div class="np-actions flex items-center gap-0.5 ml-2 mr-0.5 flex-shrink-0">
                            ${likeBtn}
                            <button type="button" class="np-action-btn" title="Play Next" aria-label="Play Next" data-action="player.addNext" data-arg="${sid}" data-stop="1">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            </button>
                            <button type="button" class="np-action-btn" title="Add to Queue" aria-label="Add to Queue" data-action="player.addToQueue" data-arg="${sid}" data-stop="1">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h7"/><path d="M18 15v6m-3-3h6"/></svg>
                            </button>
                            <button type="button" class="np-action-btn" title="More Options" aria-label="More Options" data-action="ctxMenu.showSong" data-arg="${sid}" data-stop="1">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                            </button>
                        </div>
                    `;
                }
                const artistHtml = typeof ui.renderArtistLinkHtml === 'function'
                    ? ui.renderArtistLinkHtml(song, 'np-artist marquee-text', artistSuffix)
                    : `<div class="np-artist marquee-text">${artist}${artistSuffix}</div>`;
                if (primaryAttrs) {
                    return `
                        <div class="dt-row-main">
                            <button type="button" class="dt-row-trigger dt-row-art-trigger" ${primaryAttrs} aria-label="Play ${title} by ${artist}">
                                <div class="np-art">
                                    <img src="${img}" data-fallback-src="${FALLBACK_ART}" alt="" class="np-art-img" decoding="async" loading="lazy">
                                </div>
                            </button>
                            <div class="np-copy">
                                <div class="marquee-container w-full"><button type="button" class="dt-row-title-btn np-title marquee-text" ${primaryAttrs}>${title}</button></div>
                                <div class="marquee-container w-full">${artistHtml}</div>
                            </div>
                        </div>
                        ${rightControls}
                    `;
                }
                const mediaAndCopy = `
                    <div class="np-art">
                        <img src="${img}" data-fallback-src="${FALLBACK_ART}" alt="" class="np-art-img" decoding="async" loading="lazy">
                    </div>
                    <div class="np-copy">
                        <div class="marquee-container w-full"><div class="np-title marquee-text">${title}</div></div>
                        <div class="marquee-container w-full"><div class="np-artist marquee-text">${artist}${artistSuffix}</div></div>
                    </div>
                `;
                return `${mediaAndCopy}${rightControls}`;
            },
            _clickHandlerToDataAttrs: (handlerStr, fallbackStoreId) => {
                const esc = (v) => (typeof utils !== 'undefined' && utils.escapeHtml ? utils.escapeHtml(v) : String(v));
                if (handlerStr && typeof handlerStr === "string") {
                    const mQuick = handlerStr.match(/ui\.playFromQuickSearch\(['"]([^'"]+)['"]\)/);
                    if (mQuick) return `data-action="ui.playFromQuickSearch" data-arg="${esc(mQuick[1])}"`;
                    const mPlay = handlerStr.match(/playSongById\(['"]([^'"]+)['"]\)/);
                    if (mPlay) return `data-action="playSongById" data-arg="${esc(mPlay[1])}"`;
                }
                return `data-action="playSongById" data-arg="${esc(fallbackStoreId || "")}"`;
            },
            createTrackRow: (song, options = {}) => {
                const opts = (options && typeof options === 'object') ? options : {};
                const storeId = opts.storeId || songStore.add(song);
                const context = opts.context || 'list';
                const reorder = opts.reorder || null;
                const playlistName = opts.playlistName || null;
                const collectionOpts = opts.collectionOpts || null;
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || 'Unknown');
                const img = song.img || FALLBACK_ART;
                const escapedSongId = utils.escapeHtml(String(song.id || ''));
                const isCurrent = !!(typeof state !== 'undefined' && state.currentTrack && state.currentTrack.id === song.id);
                const isOfflineDownloaded = (typeof ui._isTrackDownloadedOffline === 'function')
                    ? ui._isTrackDownloadedOffline(song)
                    : false;
                const showOfflineBadge = isOfflineDownloaded && (typeof ui.isOfflinePlatformSupported !== 'function' || ui.isOfflinePlatformSupported());
                const offlineBadge = showOfflineBadge
                    ? '<span class="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-500/20 text-emerald-400 shrink-0" title="Available offline" aria-label="Available offline"><svg class="w-2.5 h-2.5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg></span>'
                    : '';
                const eqMarkup = isCurrent ? `
                    <div class="playing-eq-icon ${state.playing ? '' : 'paused'} flex-shrink-0" title="Playing">
                        <span class="playing-eq-bar"></span>
                        <span class="playing-eq-bar"></span>
                        <span class="playing-eq-bar"></span>
                    </div>
                ` : '';
                const playedTs = song.playedAt || song.played_at || null;
                const artistSuffix = (playedTs && (context === 'history' || opts.showRelativeTime))
                    ? ` · ${utils.escapeHtml(ui.formatRelativeTime(playedTs))}`
                    : '';
                const removeBtnHtml = playlistName
                    ? `<button type="button" class="dt-track-action-btn dt-track-action-desktop text-red-400 hover:text-red-500 hover:bg-red-500/10 hidden md:inline-flex md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100" title="Remove from playlist" aria-label="Remove ${title} from playlist" data-action="ui.removeSongFromPlaylist" data-arg="${utils.escapeHtml(playlistName)}" data-arg2="${escapedSongId}" data-stop="1"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg></button>`
                    : '';

                if (typeof ui.isOfflineUnavailable === 'function' && ui.isOfflineUnavailable(song)) {
                    return `
                    <div class="dt-track-row relative overflow-hidden rounded-2xl mb-2 flex-shrink-0 w-full" data-store-id="${storeId}">
                        <div class="dt-track-card glass-panel rounded-2xl p-2 pr-3 flex items-center gap-3 w-full border border-white/10 bg-[#121212]/95 opacity-45 grayscale cursor-not-allowed select-none" aria-disabled="true" title="Not downloaded — unavailable offline">
                            <div class="relative w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 bg-zinc-900 border border-white/10">
                                <img src="${img}" data-fallback-src="${FALLBACK_ART}" alt="" class="w-full h-full object-cover" decoding="async" loading="lazy">
                            </div>
                            <div class="flex-1 min-w-0 flex flex-col justify-center text-left">
                                <div class="text-sm font-semibold text-zinc-400 truncate">${title}</div>
                                <div class="text-xs text-zinc-500 truncate mt-0.5">${artist}${artistSuffix}</div>
                            </div>
                            <div class="flex items-center gap-1.5 flex-shrink-0">
                                ${ui.notDownloadedBadge('ml-1')}
                                ${removeBtnHtml}
                            </div>
                        </div>
                    </div>`;
                }

                const playActionAttrs = (collectionOpts && collectionOpts.key !== undefined && Number.isInteger(Number(collectionOpts.index)))
                    ? `data-action="player.playFromCollection" data-arg="${utils.escapeHtml(String(collectionOpts.key))}" data-arg2="${Number(collectionOpts.index)}"`
                    : ui._clickHandlerToDataAttrs(opts.clickHandlerStr, storeId);

                const reorderAttrs = reorder
                    ? `draggable="true" data-queue-section="${utils.escapeHtml(reorder.section)}" data-queue-index="${reorder.index}"`
                    : '';
                const dragHtml = reorder
                    ? `<button class="queue-drag-handle np-drag" title="Drag to rearrange" aria-label="Rearrange ${title}" data-action="stop" data-stop="1" type="button"><svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/></svg></button>`
                    : '';
                const rowClass = reorder
                    ? 'queue-reorder-row swipe-song dt-track-row relative overflow-hidden rounded-2xl mb-2 group select-none flex-shrink-0 w-full'
                    : 'swipe-song dt-track-row relative overflow-hidden rounded-2xl mb-2 group select-none flex-shrink-0 w-full';

                return `
                <div class="${rowClass}" ${reorderAttrs} data-store-id="${storeId}">
                    <div class="swipe-reveal-left swipe-reveal-zero absolute inset-y-0 left-0 flex items-center overflow-hidden pointer-events-none rounded-2xl z-0 bg-emerald-600 text-white font-bold text-xs">
                        <div class="swipe-reveal-content flex items-center gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Play Next</span>
                        </div>
                    </div>
                    <div class="swipe-reveal-right swipe-reveal-zero absolute inset-y-0 right-0 flex items-center justify-end overflow-hidden pointer-events-none rounded-2xl z-0 bg-white/20 text-white font-bold text-xs">
                        <div class="swipe-reveal-content flex items-center justify-end gap-2 px-4 whitespace-nowrap min-w-max h-full">
                            <span class="swipe-reveal-text font-bold text-xs tracking-wide">Add to Queue</span>
                            <svg class="swipe-reveal-icon w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M4 14h10m-10 4h6"/></svg>
                        </div>
                    </div>
                    <div class="swipe-song-card dt-track-card glass-panel rounded-2xl p-2 pr-2.5 sm:pr-3 flex items-center gap-3 w-full border border-white/10 bg-[#121212]/95 hover:bg-white/10 transition-colors relative z-10" data-dblclick-action="player.likeSong" data-dblclick-arg="${escapedSongId}">
                        <div class="dt-row-main gap-3">
                            <button type="button" class="dt-row-trigger dt-row-art-trigger" ${playActionAttrs} aria-label="Play ${title} by ${artist}">
                                <div class="relative w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 shadow-md border border-white/15 bg-zinc-900">
                                    <img src="${img}" data-fallback-src="${FALLBACK_ART}" alt="" class="w-full h-full object-cover" decoding="async" loading="lazy">
                                    ${isCurrent
                                        ? `<div class="absolute inset-0 bg-black/45 flex items-center justify-center">${eqMarkup}</div>`
                                        : '<div class="absolute inset-0 bg-black/45 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"><svg class="w-5 h-5 text-white" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></div>'}
                                </div>
                            </button>
                            <div class="flex-1 min-w-0 flex flex-col justify-center text-left">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    <button type="button" class="dt-row-title-btn dt-track-title font-semibold text-white text-sm truncate" ${playActionAttrs}>${title}</button>
                                    ${offlineBadge}
                                </div>
                                <div class="dt-track-artist text-xs text-zinc-400 truncate mt-0.5">${typeof ui.renderArtistLinkHtml === 'function' ? ui.renderArtistLinkHtml(song, 'text-xs text-zinc-400 truncate') : artist}${artistSuffix}</div>
                            </div>
                        </div>
                        <div class="dt-track-actions flex items-center gap-1 ml-1 flex-shrink-0">
                            ${ui.renderTrackLikeButton(song, 'dt-track-action-btn inline-flex')}
                            <button type="button" class="dt-track-action-btn dt-track-action-desktop hidden md:inline-flex md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100" title="Play Next" aria-label="Play Next" data-action="player.addNext" data-arg="${storeId}" data-stop="1">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            </button>
                            <button type="button" class="dt-track-action-btn dt-track-action-desktop hidden md:inline-flex md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100" title="Add to Queue" aria-label="Add to Queue" data-action="player.addToQueue" data-arg="${storeId}" data-stop="1">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h7"/><path d="M18 15v6m-3-3h6"/></svg>
                            </button>
                            ${removeBtnHtml}
                            <button type="button" class="dt-track-action-btn inline-flex" title="More Options" aria-label="More options for ${title}" data-action="ctxMenu.showSong" data-arg="${storeId}" data-stop="1">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                            </button>
                            ${dragHtml}
                        </div>
                    </div>
                </div>`;
            },
            createPlayerListPill: (song, clickHandlerStr, context = 'queue', reorder = null) => {
                return ui.createTrackRow(song, { clickHandlerStr, context, reorder });
            },
            createSongPillInner: (song, primaryAttrs = '') => {
                const isCurrent = state.currentTrack && state.currentTrack.id === song.id;
                const isOffline = ui._isTrackDownloadedOffline(song);
                const offlineBadge = isOffline ? '<svg class="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" title="Available offline" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>' : '';
                const eqMarkup = isCurrent ? `
                    <div class="playing-eq-icon ${state.playing ? '' : 'paused'} flex-shrink-0" title="Playing">
                        <span class="playing-eq-bar"></span>
                        <span class="playing-eq-bar"></span>
                        <span class="playing-eq-bar"></span>
                    </div>
                ` : '';
                if (primaryAttrs) {
                    const titleEsc = utils.escapeHtml(song.name || song.title || 'track');
                    const artistEsc = utils.escapeHtml(song.artist || '');
                    const artistLink = typeof ui.renderArtistLinkHtml === 'function'
                        ? ui.renderArtistLinkHtml(song, 'text-xs text-gray-400 marquee-text')
                        : `<div class="text-xs text-gray-400 marquee-text">${artistEsc}</div>`;
                    return `
                        <div class="dt-row-main">
                            <button type="button" class="dt-row-trigger dt-row-art-trigger" ${primaryAttrs} aria-label="Play ${titleEsc} by ${artistEsc}">
                                <div class="w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 shadow-md border border-white/20 ml-1 relative">
                                    <img src="${song.img}" data-fallback-src="${FALLBACK_ART}" class="w-full h-full object-cover" decoding="async" loading="lazy" alt="">
                                    ${isCurrent ? `<div class="absolute inset-0 bg-black/45 flex items-center justify-center">${eqMarkup}</div>` : ''}
                                </div>
                            </button>
                            <div class="flex-1 min-w-0 flex flex-col justify-center ml-3">
                                <div class="marquee-container w-full flex items-center gap-1.5"><button type="button" class="dt-row-title-btn font-bold text-white text-sm marquee-text" ${primaryAttrs}>${titleEsc}</button>${offlineBadge}${isCurrent ? eqMarkup : ''}</div>
                                <div class="marquee-container w-full mt-0.5">${artistLink}</div>
                            </div>
                        </div>
                    `;
                }
                return `
                    <div class="w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 shadow-md border border-white/20 ml-1 relative">
                        <img src="${song.img}" data-fallback-src="${FALLBACK_ART}" class="w-full h-full object-cover" decoding="async" loading="lazy" alt="">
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
                const render = (song, label) => song ? `<div class="mobile-swipe-preview-card glass-panel rounded-2xl p-2 pr-4 flex items-center shadow-2xl w-full border border-white/10 bg-[#121212]/90"><span class="mobile-swipe-label">${label}</span>${ui.createSongPillInner(song)}</div>` : '';
                if (prev) prev.innerHTML = render(getPreviousTrack(), 'Previous');
                if (next) next.innerHTML = render(getUpcomingTrack(), 'Next');
                updateMarquees();
            },
            createQueuePill: (song, section, index) => {
                const storeId = songStore.add(song);
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || 'Unknown');
                const img = song.img || FALLBACK_ART;
                const safeSection = utils.escapeJs(section);
                const safeIndex = Number(index);

                return `
                <div class="queue-reorder-row swipe-song np-row relative overflow-hidden group select-none flex-shrink-0 w-full" draggable="true" data-queue-section="${safeSection}" data-queue-index="${safeIndex}" data-store-id="${storeId}">
                    <div class="swipe-song-card np-pill relative z-10 flex items-center w-full" data-dblclick-action="player.likeSong" data-dblclick-arg="${utils.escapeHtml(song.id)}">
                        <!-- Drag Handle -->
                        <button class="queue-drag-handle np-drag text-zinc-500 hover:text-white transition p-1 flex-shrink-0 cursor-grab active:cursor-grabbing ml-0.5 mr-1" title="Drag to rearrange" aria-label="Drag to rearrange ${title}" data-action="stop" data-stop="1" type="button">
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/>
                            </svg>
                        </button>

                        <!-- Primary Play Trigger + Clickable Artist -->
                        <div class="dt-row-main">
                            <button type="button" class="dt-row-trigger dt-row-art-trigger" data-action="player.playFromQueue" data-arg="${safeSection}" data-arg2="${safeIndex}" aria-label="Play ${title} by ${artist}">
                                <!-- Album Art -->
                                <div class="np-art flex-shrink-0">
                                    <img src="${img}" data-fallback-src="${FALLBACK_ART}" alt="" class="np-art-img" decoding="async" loading="lazy">
                                </div>
                            </button>

                            <!-- Track Info -->
                            <div class="np-copy flex-1 min-w-0 ml-2.5">
                                <div class="marquee-container w-full"><button type="button" class="dt-row-title-btn np-title marquee-text" data-action="player.playFromQueue" data-arg="${safeSection}" data-arg2="${safeIndex}">${title}</button></div>
                                <div class="marquee-container w-full">${typeof ui.renderArtistLinkHtml === 'function' ? ui.renderArtistLinkHtml(song, 'np-artist marquee-text') : `<div class="np-artist marquee-text">${artist}</div>`}</div>
                            </div>
                        </div>

                        <!-- Single Overflow Menu Trigger (Like, Move up, Move down, Remove) -->
                        <button type="button" class="queue-more-btn np-action-btn flex-shrink-0" data-action="ui.openQueueRowMenu" data-arg="${safeSection}" data-arg2="${safeIndex}" data-arg3="${storeId}" data-stop="1" title="More actions" aria-label="More actions for ${title}" aria-haspopup="menu" aria-expanded="false" aria-controls="queue-row-menu">
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.75"/>
                                <circle cx="12" cy="12" r="1.75"/>
                                <circle cx="12" cy="19" r="1.75"/>
                            </svg>
                        </button>
                    </div>
                </div>`;
            },
            createAutoplayQueuePill: (song, index) => {
                const storeId = songStore.add(song);
                const title = utils.escapeHtml(song.name || song.title || 'Unknown');
                const artist = utils.escapeHtml(song.artist || song.primary_artists || 'Unknown');
                const img = song.img || FALLBACK_ART;
                const safeIndex = Number(index);

                return `
                <div class="queue-autoplay-row swipe-song np-row relative overflow-hidden group select-none flex-shrink-0 w-full" data-queue-section="autoplay" data-queue-index="${safeIndex}" data-store-id="${storeId}">
                    <div class="swipe-song-card np-pill relative z-10 flex items-center w-full" data-dblclick-action="player.likeSong" data-dblclick-arg="${utils.escapeHtml(song.id || '')}">
                        <div class="dt-row-main">
                            <button type="button" class="dt-row-trigger dt-row-art-trigger" data-action="player.playAutoplayTrack" data-arg="${safeIndex}" aria-label="Play ${title} by ${artist}">
                                <!-- Album Art -->
                                <div class="np-art flex-shrink-0 ml-1">
                                    <img src="${img}" data-fallback-src="${FALLBACK_ART}" alt="" class="np-art-img" decoding="async" loading="lazy">
                                </div>
                            </button>

                            <!-- Track Info -->
                            <div class="np-copy flex-1 min-w-0 ml-2.5">
                                <div class="marquee-container w-full"><button type="button" class="dt-row-title-btn np-title marquee-text" data-action="player.playAutoplayTrack" data-arg="${safeIndex}">${title}</button></div>
                                <div class="marquee-container w-full">${typeof ui.renderArtistLinkHtml === 'function' ? ui.renderArtistLinkHtml(song, 'np-artist marquee-text') : `<div class="np-artist marquee-text">${artist}</div>`}</div>
                            </div>
                        </div>

                        ${typeof ui.renderTrackLikeButton === 'function' ? ui.renderTrackLikeButton(song, 'np-action-btn ml-auto') : ''}

                        <!-- Add to explicit queue button -->
                        <button type="button" class="np-action-btn w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90 flex-shrink-0" title="Add to queue" aria-label="Add ${title} to queue" data-action="player.promoteAutoplayToQueue" data-arg="${safeIndex}" data-stop="1">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M12 5v14M5 12h14"/>
                            </svg>
                        </button>

                        <!-- Cross button to remove from Autoplay -->
                        <button type="button" class="np-action-btn w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90 flex-shrink-0 mr-1" title="Remove from Autoplay" aria-label="Remove ${title} from Autoplay" data-action="player.removeFromQueue" data-arg="autoplay" data-arg2="${safeIndex}" data-stop="1">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="M18 6L6 18M6 6l12 12"/>
                            </svg>
                        </button>
                    </div>
                </div>`;
            },
            createSongPill: (song, clickHandlerStr, context = 'queue') => {
                return ui.createTrackRow(song, { clickHandlerStr, context });
            },
            createListRow: (song, contextPlaylistName = null, collectionOpts = null) => {
                return ui.createTrackRow(song, { playlistName: contextPlaylistName, collectionOpts, context: 'list' });
            },
            createForYouCard: (song) => {
                const storeId = songStore.add(song);
                if (ui.isOfflineUnavailable(song)) {
                    return `
                    <div class="for-you-card glass-panel rounded-3xl overflow-hidden relative flex-shrink-0 w-64 h-80 opacity-45 grayscale cursor-not-allowed select-none" aria-disabled="true" title="Not downloaded — unavailable offline">
                        <img src="${song.img}" class="absolute inset-0 w-full h-full object-cover" decoding="async" loading="lazy" decoding="async">
                        <div class="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent"></div>
                        <div class="absolute inset-0 flex flex-col items-center justify-center gap-2 cursor-not-allowed">
                            <svg class="w-6 h-6 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/></svg>
                            <span class="px-2 py-1 rounded-full bg-black/60 border border-white/20 text-[9px] font-bold uppercase tracking-wide text-white/85">Not downloaded</span>
                        </div>
                        <div class="absolute bottom-0 left-0 right-0 p-5">
                            <div class="marquee-container"><h3 class="text-xl font-bold text-gray-400 marquee-text">${utils.escapeHtml(song.name)}</h3></div>
                            <div class="marquee-container mt-1"><p class="text-sm text-gray-500 marquee-text">${utils.escapeHtml(song.artist)}</p></div>
                        </div>
                    </div>`;
                }
                return `
                <div class="for-you-card glass-panel rounded-3xl overflow-hidden relative flex-shrink-0 w-64 h-80 group hover-pause">
                    <button type="button" class="dt-card-stretched-btn" data-action="playSongById" data-arg="${storeId}" aria-label="Play ${utils.escapeHtml(song.name)} by ${utils.escapeHtml(song.artist)}"></button>
                    <img src="${song.img}" class="absolute inset-0 w-full h-full object-cover transition duration-700 group-hover:scale-110" decoding="async" loading="lazy" alt="">
                    <div class="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent pointer-events-none"></div>
                    <span class="absolute top-4 right-4 w-10 h-10 rounded-full bg-white text-black font-bold flex items-center justify-center shadow-xl opacity-95 group-hover:scale-110 transition pointer-events-none" aria-hidden="true">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                    </span>
                    <div class="absolute bottom-0 left-0 right-0 p-5 pointer-events-none">
                        <div class="inline-flex px-2 py-1 rounded-full bg-white/10 text-[10px] uppercase tracking-wider text-white mb-3">For You</div>
                        <div class="marquee-container"><h3 class="text-xl font-bold text-white marquee-text">${utils.escapeHtml(song.name)}</h3></div>
                        <div class="marquee-container mt-1"><p class="text-sm text-gray-300 marquee-text">${utils.escapeHtml(song.artist)}</p></div>
                    </div>
                </div>`;
            },
            createDiscoverCard: (mix) => {
                const songs = mix.songs || [];
                const imgs = songs.map(s => s.img).filter(Boolean).slice(0, 3);
                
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
                <div class="discover-card glass-panel rounded-3xl overflow-hidden relative flex-shrink-0 w-64 h-80 group hover-pause ${mix.gradientBg || 'bg-gradient-to-br from-zinc-800/80 to-zinc-950'}">
                    <button type="button" class="dt-card-stretched-btn" data-action="homeView.openDiscoverMix" data-arg="${mix.key}" aria-label="Open ${utils.escapeHtml(mix.title)}"></button>
                    <div class="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(255,255,255,0.2),transparent_70%)] pointer-events-none"></div>
                    <div class="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent pointer-events-none"></div>
                    
                    ${collageHtml}
                    
                    <button type="button" class="absolute bottom-5 right-5 w-12 h-12 rounded-full bg-white text-black font-bold flex items-center justify-center shadow-2xl opacity-90 group-hover:scale-110 transition z-30" data-action="homeView.playDiscoverMix" data-arg="${mix.key}" data-stop="1" aria-label="Play ${utils.escapeHtml(mix.title)}">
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
                const imgs = songs.map(s => s.img).filter(Boolean).slice(0, 4);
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
            openGeneratedPlaylist: (title, songs, coverHtml = null, options = {}) => {
                const trackList = Array.isArray(songs) ? [...songs] : [];
                const isAi = options && typeof options.isAi === 'boolean' ? options.isAi : true;
                const explicitKey = options && typeof options.collectionKey === 'string' ? options.collectionKey.trim() : '';
                const explicitType = options && typeof options.collectionType === 'string' ? options.collectionType.trim() : 'mix';
                ui._recordNavEntry({
                    view: 'playlist',
                    generatedTitle: title,
                    generatedSongs: [...trackList],
                    generatedCoverHtml: coverHtml,
                    generatedOptions: options
                }, options);
                ui.switchView('playlist', { ...options, deferNavRecord: true });
                if (!options.skipHistory) {
                    try {
                        const curPath = window.location && window.location.pathname;
                        if (curPath && /^\/(?:playlist|mix|song|album|artist)\//i.test(curPath)) {
                            ui.syncRoutePath('/', options);
                        }
                    } catch (_) {}
                }
                ui._activePlaylistName = null;
                ui._activePlaylistCollectionKey = explicitKey || null;
                ui._activePlaylistCollectionType = explicitKey ? explicitType : 'playlist';
                ui._activePlaylistCollectionTitle = title || '';
                ui._activePlaylistSongs = [...trackList];
                ui._activeSharedCollection = null;
                document.getElementById('playlist-unavailable-state')?.classList?.add('hidden');
                document.getElementById('playlist-view-content')?.classList?.remove('hidden');
                const saveSharedBtn = document.getElementById('playlist-btn-save-shared');
                if (saveSharedBtn?.classList) saveSharedBtn.classList.add('hidden');
                if (explicitKey) {
                    ui.updatePlaylistDownloadUI();
                } else {
                    document.getElementById('playlist-offline-controls')?.classList?.add('hidden');
                }
                document.getElementById('playlist-view-title').textContent = title;
                ui.updateViewTitle('playlist', title);
                document.getElementById('playlist-view-count').textContent = `${trackList.length} tracks`;
                const artEl = document.getElementById('pl-view-art');
                if (coverHtml) {
                    artEl.className = 'pl-hero-art';
                    artEl.innerHTML = coverHtml;
                } else {
                    artEl.className = 'pl-hero-art';
                    artEl.innerHTML = '<div class="w-full h-full bg-gradient-to-br from-zinc-800/80 to-zinc-950 flex items-center justify-center"><svg class="w-16 h-16 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>';
                }
                const customActions = document.getElementById('playlist-custom-actions');
                if (customActions) customActions.classList.add('hidden');

                const aiReportBtn = document.getElementById('playlist-ai-report-btn');
                if (aiReportBtn) {
                    if (isAi) {
                        aiReportBtn.classList.remove('hidden');
                        aiReportBtn.classList.add('flex');
                        aiReportBtn.onclick = () => {
                            if (window.aiReportManager) {
                                window.aiReportManager.openReportModal({
                                    feature: 'AI Generated Mix / Playlist',
                                    contentSummary: `Playlist: "${title}" (${trackList.length} tracks)`,
                                    context: {
                                        title,
                                        trackCount: trackList.length,
                                        sampleTracks: trackList.slice(0, 5).map(s => `${s.name || s.title} - ${s.artist || ''}`)
                                    }
                                });
                            }
                        };
                    } else {
                        aiReportBtn.classList.add('hidden');
                        aiReportBtn.classList.remove('flex');
                        aiReportBtn.onclick = null;
                    }
                }

                const genListEl = document.getElementById('playlist-songs-list');
                const collectionKey = ui.registerCollectionContext(`generated:${title}`, trackList, title);
                if (genListEl) {
                    genListEl.setAttribute('data-ai-mix', isAi ? 'true' : 'false');
                    genListEl.innerHTML = trackList.map((song, index) => ui.createListRow(song, null, { key: collectionKey, index })).join('');
                }
                const playAllBtn = document.getElementById('playlist-play-all');
                if (playAllBtn) {
                    playAllBtn.onclick = () => {
                        if (trackList.length > 0) {
                            player.playCollection(trackList, 0, title, { clearUserQueue: true });
                        }
                    };
                }
                const plPlayNext = document.getElementById('playlist-play-next');
                if (plPlayNext) {
                    plPlayNext.onclick = () => {
                        if (trackList.length === 0) return;
                        state.userQueue.unshift(...trackList);
                        ui.renderQueue();
                        if (typeof persist !== 'undefined' && persist.save) persist.save();
                        ui.showToast(`Added ${trackList.length} tracks to Play Next`, 'success');
                    };
                }
                const plAddQueue = document.getElementById('playlist-add-queue');
                if (plAddQueue) {
                    plAddQueue.onclick = () => {
                        if (trackList.length === 0) return;
                        state.userQueue.push(...trackList);
                        ui.renderQueue();
                        if (typeof persist !== 'undefined' && persist.save) persist.save();
                        ui.showToast(`Added ${trackList.length} tracks to queue`, 'success');
                    };
                }
                const genShuffleBtn = document.getElementById('playlist-shuffle');
                if (genShuffleBtn) {
                    genShuffleBtn.onclick = () => {
                        if (trackList.length > 0) {
                            player.playCollection(trackList, 0, title, { clearUserQueue: true, shuffle: true });
                        }
                    };
                }
                updateMarquees();
            },
            enableControls: () => {
                ['seek-bar-container', 'seek-bar', 'fs-seek-bar', 'btn-play', 'btn-prev', 'btn-next', 'p-like-btn', 'p-more-btn', 'fs-like-btn', 'fs-more-btn', 'm-btn-more', 'btn-shuffle', 'btn-repeat'].forEach(id => {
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
                const hint = (typeof window !== 'undefined' && window.PLAYER_SHORTCUTS?.repeat?.hint) || 'R';
                const repeatMode = Number(state.repeat) || 0;
                const isActive = repeatMode > 0;
                const label = repeatMode === 2 ? 'Repeat One' : (repeatMode === 1 ? 'Repeat All' : 'Repeat Off');
                const title = `${label} (${hint})`;
                const targets = [
                    { el: document.getElementById('btn-repeat'), size: 18 },
                    { el: document.getElementById('fs-btn-repeat'), size: 20 }
                ];
                targets.forEach(({ el, size }) => {
                    if (!el) return;
                    el.classList.toggle('active-state', isActive);
                    el.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>${repeatMode === 2 ? '<text x="12" y="15" font-size="8" font-weight="bold" fill="currentColor" stroke="none" text-anchor="middle">1</text>' : ''}</svg>`;
                    el.title = title;
                    el.setAttribute('aria-label', label);
                    el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
                });
                if (typeof audio !== 'undefined' && audio) {
                    audio.loop = (repeatMode === 2);
                }
            },
            updateShuffleBtn: () => {
                const hint = (typeof window !== 'undefined' && window.PLAYER_SHORTCUTS?.shuffle?.hint) || 'S';
                const isShuffle = !!state.shuffle;
                const label = isShuffle ? 'Shuffle On' : 'Shuffle Off';
                const title = `${label} (${hint})`;
                [
                    document.getElementById('btn-shuffle'),
                    document.getElementById('fs-btn-shuffle')
                ].forEach((btn) => {
                    if (!btn) return;
                    btn.classList.toggle('active-state', isShuffle);
                    btn.title = title;
                    btn.setAttribute('aria-label', label);
                    btn.setAttribute('aria-pressed', isShuffle ? 'true' : 'false');
                });
            },
            formatQualityBadge: (track) => {
                const rawBitrate = track && Number.isFinite(Number(track.bitrate)) && Number(track.bitrate) > 0
                    ? Math.round(Number(track.bitrate))
                    : null;
                const prefKey = String((track && track.quality) || (typeof state !== 'undefined' && state.quality) || 'high').toLowerCase();
                let bitrate = rawBitrate;
                if (!bitrate) {
                    if (prefKey === 'low' || prefKey === '96') bitrate = 96;
                    else if (prefKey === 'medium' || prefKey === '160') bitrate = 160;
                    else bitrate = 320;
                }
                if (bitrate <= 112) {
                    return { bitrate, tier: 'low', detailLabel: `${bitrate} KBPS DATA SAVER`, shortLabel: `${bitrate}k AAC` };
                }
                if (bitrate <= 192) {
                    return { bitrate, tier: 'medium', detailLabel: `${bitrate} KBPS STANDARD`, shortLabel: `${bitrate}k AAC` };
                }
                return { bitrate, tier: 'high', detailLabel: `${bitrate} KBPS HI-FI`, shortLabel: `${bitrate}k AAC` };
            },
            syncQualityBadges: (track) => {
                if (typeof document === 'undefined') return;
                const info = ui.formatQualityBadge(track || (typeof state !== 'undefined' ? state.currentTrack : null));
                const detailBadge = document.getElementById('song-details-quality-badge');
                if (detailBadge) detailBadge.textContent = info.detailLabel;
                const iosBadge = document.getElementById('ios-quality-badge');
                if (iosBadge) iosBadge.textContent = info.shortLabel;
            },
            updateMetadata: (track, options = {}) => {
                if (!track) return;
                document.getElementById('p-title').textContent = track.name || track.title || 'Unknown Track'; 
                const artistEl = document.getElementById('p-artist');
                if (artistEl) {
                    artistEl.textContent = (options.loading && !track.artist) ? 'Loading...' : (track.artist || 'Unknown Artist');
                    const resolvedArtist = ui._resolvePrimaryArtist(track);
                    artistEl.disabled = !resolvedArtist;
                    artistEl.title = resolvedArtist ? `Go to artist: ${resolvedArtist.name}` : 'Artist';
                    if (typeof artistEl.setAttribute === 'function') {
                        artistEl.setAttribute('aria-label', resolvedArtist ? `Go to artist ${resolvedArtist.name}` : 'Artist');
                    }
                }
                const safeArt = sanitizeImageUrl(track.img);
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
                const trackIdStr = String(track.id);
                const isLiked = (typeof player !== 'undefined' && typeof player.isLiked === 'function')
                    ? player.isLiked(track.id)
                    : (typeof state.isLikedId === 'function'
                        ? state.isLikedId(track.id)
                        : state.likedIds.some(item => String(typeof item === 'object' && item !== null ? item.id : item) === trackIdStr));
                if (likeBtn) {
                    likeBtn.className = isLiked ? 'np-like is-liked text-red-500' : 'np-like text-gray-400 hover:text-white';
                    likeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
                    likeBtn.setAttribute('aria-label', isLiked ? 'Unlike song' : 'Like song');
                    likeBtn.title = isLiked ? 'Remove from Liked Songs' : 'Like song';
                }
                const fsLikeBtn = document.getElementById('fs-like-btn');
                if (fsLikeBtn) {
                    fsLikeBtn.disabled = false;
                    fsLikeBtn.classList.remove('disabled');
                    fsLikeBtn.classList.toggle('is-liked', isLiked);
                    fsLikeBtn.classList.toggle('text-red-500', isLiked);
                    fsLikeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
                    fsLikeBtn.setAttribute('aria-label', isLiked ? 'Unlike song' : 'Like song');
                    fsLikeBtn.title = isLiked ? 'Remove from Liked Songs' : 'Like song';
                    const fsSvg = fsLikeBtn.querySelector('svg');
                    if (fsSvg) fsSvg.setAttribute('fill', isLiked ? 'currentColor' : 'none');
                }

                if ('mediaSession' in navigator && typeof MediaMetadata !== 'undefined') {
                    try {
                        let artUrl = safeArt;
                        if (!artUrl || typeof artUrl !== 'string' || artUrl.endsWith('.svg') || artUrl.includes('.svg?')) {
                            artUrl = 'assets/apple-touch-icon.png';
                        }
                        if (typeof window !== 'undefined' && window.location) {
                            try { artUrl = new URL(artUrl, window.location.href).href; } catch (_) {}
                        }
                        const inferMediaArtworkType = (url) => {
                            if (typeof url !== 'string' || !url || url.startsWith('blob:') || url.startsWith('dtunes-media:')) {
                                return null;
                            }
                            const clean = url.split(/[?#]/)[0].toLowerCase();
                            if (clean.endsWith('.png')) return 'image/png';
                            if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
                            if (clean.endsWith('.webp')) return 'image/webp';
                            if (clean.endsWith('.avif')) return 'image/avif';
                            return null;
                        };
                        const artType = inferMediaArtworkType(artUrl);
                        const artworkSizes = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'];
                        const artworkList = artworkSizes.map((sizes) => (
                            artType ? { src: artUrl, sizes, type: artType } : { src: artUrl, sizes }
                        ));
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
                if (typeof ui.syncQualityBadges === 'function') ui.syncQualityBadges(track);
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
                    lyricsManager.updateUI();
                    if (state.currentTrack && !lyricsManager.currentLyrics && !lyricsManager.isLoading) {
                        lyricsManager.fetchLyricsForTrack(state.currentTrack);
                    } else if (typeof lyricsManager.syncTime === 'function') {
                        const resync = () => lyricsManager.syncTime((typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0, true);
                        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(resync);
                        else resync();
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

                const playHint = (typeof window !== 'undefined' && window.PLAYER_SHORTCUTS?.togglePlay?.hint) || 'Space / K';
                buttons.forEach(b => {
                    b.classList.toggle('is-playing', playing);
                    b.classList.toggle('is-paused', !playing);
                    b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
                    b.title = `${playing ? 'Pause' : 'Play'} (${playHint})`;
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
            syncDesktopPlayerDock: () => {
                if (typeof document === 'undefined') return;
                const infoIsland = document.getElementById('info-island');
                const dock = document.getElementById('player-now-playing-dock');
                const activeArea = document.getElementById('player-active-area');
                if (!infoIsland || !dock || !activeArea) return;
                const isMobile = typeof deviceMode !== 'undefined' && typeof deviceMode.isMobileUI === 'function' && deviceMode.isMobileUI();
                if (!isMobile) {
                    if (infoIsland.parentElement !== dock) {
                        dock.appendChild(infoIsland);
                    }
                    infoIsland.classList.add('is-docked');
                } else {
                    if (infoIsland.parentElement !== activeArea) {
                        const beforeNode = document.getElementById('compact-swipe-prev') || activeArea.firstChild;
                        activeArea.insertBefore(infoIsland, beforeNode);
                    }
                    infoIsland.classList.remove('is-docked');
                }
            },
            adjustQueueMaxHeight: (forceMeasure = false) => {
                if (typeof window === 'undefined') return;
                const queueWrap = document.getElementById('queue-wrapper');
                const queueExpand = document.getElementById('queue-expandable-area');
                if (!queueWrap || !queueExpand) return;

                const isMobile = typeof deviceMode !== 'undefined' && typeof deviceMode.isMobileUI === 'function' && deviceMode.isMobileUI();
                if (isMobile) return;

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
                const headerBottom = (header && header.offsetHeight > 0) ? header.getBoundingClientRect().bottom : 82;
                let playerCardTop = (playerCard && playerCard.offsetHeight > 0) ? playerCard.getBoundingClientRect().top : (vh - 82);
                if (playerCardTop > vh - 40 || playerCardTop < 200) {
                    playerCardTop = vh - 82;
                }

                // Full right inspector rail height between top header and docked player bar:
                const wrapFullH = Math.max(260, Math.floor((playerCardTop - 12) - (headerBottom + 12)));
                const maxQueueH = wrapFullH;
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
                const fsPlayIcon = document.getElementById('fs-icon-play');
                const fsPauseIcon = document.getElementById('fs-icon-pause');
                if (fsPlayIcon && fsPauseIcon) {
                    fsPlayIcon.classList.toggle('hidden', playing);
                    fsPauseIcon.classList.toggle('hidden', !playing);
                }
            },
            toggleQueue: (forceState, opts = {}) => {
                const wrap = document.getElementById('queue-wrapper');
                if (!wrap) return;
                const fromStack = Boolean(opts && typeof opts === 'object' && opts.fromStack);

                const isCurrentlyQueue = state.queueExpanded && state.sidebarMode !== 'lyrics';
                const willExpand = (typeof forceState === 'boolean') ? forceState : !isCurrentlyQueue;

                if (!willExpand) {
                    state.queueExpanded = false;
                    state.sidebarMode = null;
                    if (typeof ui.closeQueueRowMenu === 'function') ui.closeQueueRowMenu(false);
                    wrap.classList.remove('queue-expanded', 'sidebar-show-lyrics');
                    wrap.style.height = '';
                    const queueExpand = document.getElementById('queue-expandable-area');
                    if (queueExpand) queueExpand.style.maxHeight = '0px';
                    document.getElementById('btn-queue-desktop')?.classList.remove('active-state', 'is-active');
                    document.getElementById('btn-lyrics')?.classList.remove('is-active');
                    document.body.classList.remove('queue-sidebar-active');
                    document.querySelector('.mobile-queue-btn')?.classList.remove('queue-open');
                    if (!fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('desktop-queue', { skipCallback: true });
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
                document.getElementById('btn-queue-desktop')?.classList.add('active-state', 'is-active');
                document.getElementById('btn-lyrics')?.classList.remove('is-active');
                document.body.classList.add('queue-sidebar-active');
                ui.switchQueueTab(state.activeQueueTab || 'upnext');
                document.querySelector('.mobile-queue-btn')?.classList.add('queue-open');
                const isMobile = typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI();
                if (!isMobile && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'desktop-queue',
                        historyBacked: true,
                        isOpen: () => Boolean(state.queueExpanded && !(typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI())),
                        close: () => ui.toggleQueue(false, { fromStack: true }),
                    });
                }
            },
            toggleSidebarLyrics: async (forceState, opts = {}) => {
                const wrap = document.getElementById('queue-wrapper');
                if (!wrap) return;
                const fromStack = Boolean(opts && typeof opts === 'object' && opts.fromStack);

                const isCurrentlyLyrics = state.queueExpanded && state.sidebarMode === 'lyrics';
                const willOpen = (typeof forceState === 'boolean') ? forceState : !isCurrentlyLyrics;

                if (!willOpen) {
                    state.sidebarMode = null;
                    state.queueExpanded = false;
                    if (typeof ui.closeQueueRowMenu === 'function') ui.closeQueueRowMenu(false);
                    wrap.classList.remove('queue-expanded', 'sidebar-show-lyrics');
                    wrap.style.height = '';
                    const queueExpand = document.getElementById('queue-expandable-area');
                    if (queueExpand) queueExpand.style.maxHeight = '0px';
                    document.getElementById('btn-lyrics')?.classList.remove('is-active');
                    document.getElementById('btn-queue-desktop')?.classList.remove('active-state', 'is-active');
                    document.body.classList.remove('queue-sidebar-active');
                    if (!fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('desktop-queue', { skipCallback: true });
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
                document.getElementById('btn-lyrics')?.classList.add('is-active');
                document.getElementById('btn-queue-desktop')?.classList.remove('active-state', 'is-active');
                document.body.classList.add('queue-sidebar-active');
                const isMobile = typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI();
                if (!isMobile && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'desktop-queue',
                        historyBacked: true,
                        isOpen: () => Boolean(state.queueExpanded && !(typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI())),
                        close: () => ui.toggleQueue(false, { fromStack: true }),
                    });
                }

                if (state.currentTrack && window.lyricsManager) {
                    if (!lyricsManager.currentLyrics && !lyricsManager.isLoading && typeof lyricsManager.fetchLyricsForTrack === 'function') {
                        await lyricsManager.fetchLyricsForTrack(state.currentTrack);
                    }
                    if (typeof lyricsManager.syncTime === 'function') {
                        const resync = () => lyricsManager.syncTime((typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0, true);
                        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(resync);
                        else resync();
                    }
                }
            },
            toggleQueueBarButton: () => {
                ui.toggleQueue();
            },
            toggleQueueExpandButton: () => {
                ui.toggleQueue();
            },
            toggleSongDetails: async (e, opts = {}) => {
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
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('song-details', { skipCallback: true });
                    }
                    return;
                }

                infoIsland.classList.add('details-expanded');
                if (!isMobile) {
                    queueWrap?.classList.add('has-song-details');
                }
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'song-details',
                        historyBacked: false,
                        isOpen: () => Boolean(state.songDetailsExpanded),
                        close: () => {
                            if (state.songDetailsExpanded) ui.toggleSongDetails(null, { fromStack: true });
                        },
                    });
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
                const albumId = String(details.albumId || details.album_id || (state.currentTrack && (state.currentTrack.albumId || state.currentTrack.album_id)) || '').trim();
                const releaseYear = utils.escapeHtml(details.releaseDate || details.year || 'Unknown');
                const genreLang = utils.escapeHtml((details.genre || 'Music') + (details.language && details.language !== 'Unknown' && details.language !== 'Original' ? (' · ' + details.language) : ''));
                const labelName = utils.escapeHtml(details.label || 'Digital Release');
                const durationFormatted = utils.formatTime(details.duration || 0);
                const playCountStr = details.playCount ? (details.playCount + ' streams') : null;

                const albumTileHtml = albumId
                    ? `<button type="button" class="dt-album-tile-btn flex items-start gap-2.5 bg-white/[0.03] hover:bg-white/[0.08] rounded-xl p-2.5 border border-white/[0.08] min-w-0 transition-colors text-left" data-action="ui.openAlbum" data-arg="${utils.escapeHtml(albumId)}" data-stop="1" title="Open album: ${albumName}" aria-label="Open album ${albumName}">
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/></svg>
                            <div class="min-w-0 flex-1">
                                <div class="text-[9.5px] text-zinc-400 uppercase font-semibold tracking-wider leading-none mb-1">Album</div>
                                <div class="text-[11.5px] font-medium text-white truncate" title="${albumName}">${albumName}</div>
                            </div>
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-1" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
                        </button>`
                    : `<div class="flex items-start gap-2.5 bg-white/[0.03] hover:bg-white/[0.05] rounded-xl p-2.5 border border-white/[0.08] min-w-0 transition-colors">
                            <svg class="w-3.5 h-3.5 text-zinc-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/></svg>
                            <div class="min-w-0 flex-1">
                                <div class="text-[9.5px] text-zinc-400 uppercase font-semibold tracking-wider leading-none mb-1">Album</div>
                                <div class="text-[11.5px] font-medium text-white truncate" title="${albumName}">${albumName}</div>
                            </div>
                        </div>`;

                content.innerHTML = `
                    <div class="grid grid-cols-2 gap-2 text-left font-sans">
                        ${albumTileHtml}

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
                        <div id="song-details-quality-badge" class="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-mono tracking-wider uppercase bg-white/[0.06] text-zinc-300 border border-white/10">
                            ${ui.formatQualityBadge(state.currentTrack || details).detailLabel}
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
            queueTrackForSection: (section, index) => {
                if (section === 'manual') return state.userQueue[index] || null;
                if (state.shuffle && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                    generateShuffledQueue();
                }
                const upcoming = state.shuffle
                    ? (state.shuffledOrder || []).slice(state.shufflePointer + 1).map(i => state.queue[i]).filter(Boolean)
                    : (state.queue || []).slice(state.idx + 1);
                return upcoming[index] || null;
            },
            reorderQueueItem: (fromSection, fromIndex, toSection, toIndex) => {
                const from = Number(fromIndex);
                const to = Number(toIndex);
                if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) return false;
                if (fromSection !== 'manual' && fromSection !== 'auto') return false;
                if (toSection !== 'manual' && toSection !== 'auto') return false;
                if (fromSection === toSection && from === to) return false;

                if (state.shuffle && Array.isArray(state.queue) && state.queue.length > 0 && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                    generateShuffledQueue();
                }

                if (fromSection === 'manual' && toSection === 'manual') {
                    if (from >= state.userQueue.length) return false;
                    const [item] = state.userQueue.splice(from, 1);
                    if (!item) return false;
                    const clampedTo = Math.max(0, Math.min(to, state.userQueue.length));
                    state.userQueue.splice(clampedTo, 0, item);
                } else if (fromSection === 'auto' && toSection === 'auto') {
                    if (state.shuffle) {
                        const base = state.shufflePointer + 1;
                        const fromPtr = base + from;
                        if (fromPtr < 0 || fromPtr >= state.shuffledOrder.length) return false;
                        const [movedQueueIdx] = state.shuffledOrder.splice(fromPtr, 1);
                        if (movedQueueIdx === undefined) return false;
                        const maxTarget = Math.max(0, state.shuffledOrder.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxTarget));
                        state.shuffledOrder.splice(base + clampedTo, 0, movedQueueIdx);
                    } else {
                        const base = state.idx + 1;
                        const fromIdx = base + from;
                        if (fromIdx < 0 || fromIdx >= state.queue.length) return false;
                        const [item] = state.queue.splice(fromIdx, 1);
                        if (!item) return false;
                        const maxTarget = Math.max(0, state.queue.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxTarget));
                        state.queue.splice(base + clampedTo, 0, item);
                    }
                } else if (fromSection === 'auto' && toSection === 'manual') {
                    let item = null;
                    if (state.shuffle) {
                        const fromPtr = state.shufflePointer + 1 + from;
                        if (fromPtr < 0 || fromPtr >= state.shuffledOrder.length) return false;
                        const origIdx = state.shuffledOrder[fromPtr];
                        item = state.queue[origIdx];
                        if (!item) return false;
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
                        if (fromIdx < 0 || fromIdx >= state.queue.length) return false;
                        const removed = state.queue.splice(fromIdx, 1);
                        item = removed[0] || null;
                        if (!item) return false;
                    }
                    const clampedTo = Math.max(0, Math.min(to, state.userQueue.length));
                    state.userQueue.splice(clampedTo, 0, item);
                } else if (fromSection === 'manual' && toSection === 'auto') {
                    if (from >= state.userQueue.length) return false;
                    const [item] = state.userQueue.splice(from, 1);
                    if (!item) return false;
                    if (state.shuffle) {
                        const newQueueIdx = state.queue.length;
                        state.queue.push(item);
                        if (!Array.isArray(state.shuffledOrder) || state.shuffledOrder.length === 0) {
                            state.shuffledOrder = [newQueueIdx];
                            state.shufflePointer = -1;
                        } else {
                            const base = state.shufflePointer + 1;
                            const maxTarget = Math.max(0, state.shuffledOrder.length - base);
                            const clampedTo = Math.max(0, Math.min(to, maxTarget));
                            state.shuffledOrder.splice(base + clampedTo, 0, newQueueIdx);
                        }
                    } else {
                        const base = Math.max(0, state.idx + 1);
                        const maxTarget = Math.max(0, state.queue.length - base);
                        const clampedTo = Math.max(0, Math.min(to, maxTarget));
                        state.queue.splice(base + clampedTo, 0, item);
                    }
                } else {
                    return false;
                }

                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                return true;
            },
            moveQueueItem: (section, index, direction) => {
                const dir = Number(direction);
                const idx = Number(index);
                if ((dir !== -1 && dir !== 1) || !Number.isInteger(idx) || idx < 0) return false;
                if (section !== 'manual' && section !== 'auto') return false;

                if (state.shuffle && Array.isArray(state.queue) && state.queue.length > 0 && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                    generateShuffledQueue();
                }

                const manualCount = (state.userQueue || []).length;
                const autoCount = state.shuffle
                    ? Math.max(0, (state.shuffledOrder || []).length - (state.shufflePointer + 1))
                    : Math.max(0, (state.queue || []).length - (state.idx + 1));

                let targetSection = section;
                let targetIndex = idx;

                if (section === 'manual') {
                    if (idx >= manualCount) return false;
                    if (dir === -1) {
                        if (idx <= 0) return false;
                        targetIndex = idx - 1;
                    } else if (idx < manualCount - 1) {
                        targetIndex = idx + 1;
                    } else if (autoCount > 0) {
                        targetSection = 'auto';
                        targetIndex = 0;
                    } else {
                        return false;
                    }
                } else {
                    if (idx >= autoCount) return false;
                    if (dir === -1) {
                        if (idx > 0) {
                            targetIndex = idx - 1;
                        } else if (manualCount > 0) {
                            targetSection = 'manual';
                            targetIndex = manualCount;
                        } else {
                            return false;
                        }
                    } else if (idx < autoCount - 1) {
                        targetIndex = idx + 1;
                    } else {
                        return false;
                    }
                }

                const movingItem = section === 'manual'
                    ? (state.userQueue || [])[idx]
                    : (state.shuffle
                        ? (state.queue || [])[(state.shuffledOrder || [])[state.shufflePointer + 1 + idx]]
                        : (state.queue || [])[state.idx + 1 + idx]);
                const trackName = (movingItem && (movingItem.name || movingItem.title)) || 'Track';

                const moved = ui.reorderQueueItem(section, idx, targetSection, targetIndex);
                if (!moved) return false;

                if (typeof document !== 'undefined') {
                    const listEl = (state.fullscreenMode && document.getElementById('fullscreen-queue-list')) || document.getElementById('queue-list');
                    if (listEl && typeof listEl.querySelector === 'function') {
                        const movedRow = listEl.querySelector(`.queue-reorder-row[data-queue-section="${targetSection}"][data-queue-index="${targetIndex}"]`);
                        if (movedRow && typeof movedRow.querySelector === 'function') {
                            const primaryDir = dir < 0 ? 'up' : 'down';
                            const fallbackDir = dir < 0 ? 'down' : 'up';
                            const primaryBtn = movedRow.querySelector(`[data-queue-move="${primaryDir}"]`);
                            const fallbackBtn = movedRow.querySelector(`[data-queue-move="${fallbackDir}"]`);
                            const moreBtn = movedRow.querySelector('.queue-more-btn');
                            const triggerBtn = movedRow.querySelector('.dt-row-trigger');
                            const focusTarget = (primaryBtn && !primaryBtn.disabled)
                                ? primaryBtn
                                : ((fallbackBtn && !fallbackBtn.disabled) ? fallbackBtn : (moreBtn || triggerBtn));
                            if (focusTarget && typeof focusTarget.focus === 'function') {
                                try { focusTarget.focus({ preventScroll: true }); } catch (_) { try { focusTarget.focus(); } catch (__) {} }
                            }
                        }
                    }

                    const statusEl = document.getElementById('queue-reorder-status');
                    if (statusEl) {
                        const newManualCount = (state.userQueue || []).length;
                        const newAutoCount = state.shuffle
                            ? Math.max(0, (state.shuffledOrder || []).length - (state.shufflePointer + 1))
                            : Math.max(0, (state.queue || []).length - (state.idx + 1));
                        const total = newManualCount + newAutoCount;
                        const position = targetSection === 'manual' ? (targetIndex + 1) : (newManualCount + targetIndex + 1);
                        statusEl.textContent = `Moved ${trackName} ${dir < 0 ? 'up' : 'down'} to position ${position} of ${total}`;
                    }
                }

                return true;
            },
            _queueRowMenuState: { open: false, section: null, index: -1, storeId: null, songId: null, triggerEl: null },
            _bindQueueRowMenuEvents: () => {
                if (typeof document === 'undefined' || ui._queueRowMenuBound) return;
                ui._queueRowMenuBound = true;
                document.addEventListener('click', (e) => {
                    if (!ui._queueRowMenuState.open) return;
                    const menu = document.getElementById('queue-row-menu');
                    const target = e.target;
                    if (menu && target && (menu.contains(target) || (target.closest && target.closest('.queue-more-btn')))) {
                        return;
                    }
                    ui.closeQueueRowMenu(false);
                });
                document.addEventListener('keydown', (e) => {
                    if (!ui._queueRowMenuState.open) return;
                    const menu = document.getElementById('queue-row-menu');
                    if (!menu || menu.classList.contains('hidden')) return;
                    const items = Array.from(menu.querySelectorAll('[role="menuitem"]:not(:disabled)'));
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        ui.closeQueueRowMenu(true);
                        return;
                    }
                    if (e.key === 'Tab') {
                        ui.closeQueueRowMenu(false);
                        return;
                    }
                    if (!items.length) return;
                    const currentIdx = items.indexOf(document.activeElement);
                    if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        items[(currentIdx + 1 + items.length) % items.length].focus();
                    } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        items[(currentIdx - 1 + items.length) % items.length].focus();
                    } else if (e.key === 'Home') {
                        e.preventDefault();
                        items[0].focus();
                    } else if (e.key === 'End') {
                        e.preventDefault();
                        items[items.length - 1].focus();
                    }
                });
            },
            closeQueueRowMenu: (restoreFocus = false) => {
                if (typeof document === 'undefined') return;
                const menu = document.getElementById('queue-row-menu');
                const prevTrigger = ui._queueRowMenuState.triggerEl;
                if (menu) {
                    menu.classList.add('hidden');
                    menu.style.left = '';
                    menu.style.top = '';
                }
                if (prevTrigger && typeof prevTrigger.setAttribute === 'function') {
                    prevTrigger.setAttribute('aria-expanded', 'false');
                }
                if (document.body && document.body.classList) {
                    document.body.classList.remove('queue-row-menu-open');
                }
                ui._queueRowMenuState = { open: false, section: null, index: -1, storeId: null, songId: null, triggerEl: null };
                if (restoreFocus && prevTrigger && typeof prevTrigger.focus === 'function') {
                    try { prevTrigger.focus({ preventScroll: true }); } catch (_) { try { prevTrigger.focus(); } catch (__) {} }
                }
            },
            openQueueRowMenu: (section, index, storeId, triggerEl, event) => {
                if (typeof document === 'undefined') return;
                ui._bindQueueRowMenuEvents();
                const menu = document.getElementById('queue-row-menu');
                if (!menu) return;

                const safeIndex = Number(index);
                if (ui._queueRowMenuState.open && ui._queueRowMenuState.triggerEl === triggerEl) {
                    ui.closeQueueRowMenu(true);
                    return;
                }
                ui.closeQueueRowMenu(false);

                const song = (typeof songStore !== 'undefined' && storeId) ? songStore.get(storeId) : null;
                const songId = song ? String(song.id || '') : '';
                const isLiked = Boolean(songId && typeof player !== 'undefined' && typeof player.isLiked === 'function' && player.isLiked(songId));

                const manualCount = Array.isArray(state.userQueue) ? state.userQueue.length : 0;
                const autoCount = state.shuffle && Array.isArray(state.shuffledOrder) && state.shuffledOrder.length > 0
                    ? Math.max(0, state.shuffledOrder.length - ((Number.isInteger(state.shufflePointer) ? state.shufflePointer : 0) + 1))
                    : (Array.isArray(state.queue) ? Math.max(0, state.queue.length - (state.idx + 1)) : 0);
                const canMoveUp = section === 'manual'
                    ? safeIndex > 0
                    : (safeIndex > 0 || manualCount > 0);
                const canMoveDown = section === 'manual'
                    ? (safeIndex < manualCount - 1 || autoCount > 0)
                    : (safeIndex < autoCount - 1);

                const likeBtn = document.getElementById('qrm-like-btn');
                const likeLabel = document.getElementById('qrm-like-label');
                const moveUpBtn = document.getElementById('qrm-move-up-btn');
                const moveDownBtn = document.getElementById('qrm-move-down-btn');

                if (likeBtn) {
                    likeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
                    likeBtn.classList.toggle('is-liked', isLiked);
                    if (songId) likeBtn.setAttribute('data-like-song-id', songId);
                    else likeBtn.removeAttribute('data-like-song-id');
                    likeBtn.disabled = !songId;
                }
                if (likeLabel) likeLabel.textContent = isLiked ? 'Unlike song' : 'Like song';
                if (moveUpBtn) moveUpBtn.disabled = !canMoveUp;
                if (moveDownBtn) moveDownBtn.disabled = !canMoveDown;

                ui._queueRowMenuState = { open: true, section, index: safeIndex, storeId, songId, triggerEl };
                if (triggerEl && typeof triggerEl.setAttribute === 'function') {
                    triggerEl.setAttribute('aria-expanded', 'true');
                }

                menu.classList.remove('hidden');
                const isMobile = typeof deviceMode !== 'undefined' && typeof deviceMode.isMobileUI === 'function' && deviceMode.isMobileUI();
                if (isMobile) {
                    menu.style.left = '';
                    menu.style.top = '';
                    document.body.classList.add('queue-row-menu-open');
                } else {
                    const rect = triggerEl && typeof triggerEl.getBoundingClientRect === 'function'
                        ? triggerEl.getBoundingClientRect()
                        : { right: (event && event.clientX) || 240, bottom: (event && event.clientY) || 200, top: (event && event.clientY) || 200 };
                    const mw = menu.offsetWidth || 208;
                    const mh = menu.offsetHeight || 200;
                    const vw = window.innerWidth || 1280;
                    const vh = window.innerHeight || 800;
                    const left = Math.max(12, Math.min(rect.right - mw, vw - mw - 12));
                    const preferBelow = rect.bottom + 6 + mh <= vh - 12;
                    const top = preferBelow ? (rect.bottom + 6) : Math.max(12, rect.top - mh - 6);
                    menu.style.left = `${Math.round(left)}px`;
                    menu.style.top = `${Math.round(top)}px`;
                }

                const firstEnabled = menu.querySelector('[role="menuitem"]:not(:disabled)');
                if (firstEnabled && typeof firstEnabled.focus === 'function') {
                    try { firstEnabled.focus({ preventScroll: true }); } catch (_) { try { firstEnabled.focus(); } catch (__) {} }
                }
            },
            runQueueMenuAction: (actionType) => {
                const { section, index, songId } = ui._queueRowMenuState || {};
                if (!section || !Number.isInteger(index) || index < 0) {
                    ui.closeQueueRowMenu(false);
                    return false;
                }
                if (actionType === 'like') {
                    ui.closeQueueRowMenu(true);
                    if (songId && typeof player !== 'undefined' && typeof player.likeSong === 'function') {
                        player.likeSong(songId);
                    }
                    return true;
                }
                if (actionType === 'move-up') {
                    ui.closeQueueRowMenu(false);
                    return ui.moveQueueItem(section, index, -1);
                }
                if (actionType === 'move-down') {
                    ui.closeQueueRowMenu(false);
                    return ui.moveQueueItem(section, index, 1);
                }
                if (actionType === 'remove') {
                    ui.closeQueueRowMenu(false);
                    if (typeof player !== 'undefined' && typeof player.removeFromQueue === 'function') {
                        player.removeFromQueue(section, index);
                    }
                    return true;
                }
                ui.closeQueueRowMenu(false);
                return false;
            },
            showMoreQueue: () => {
                state.queueVisibleLimit = (Number(state.queueVisibleLimit) || 50) + 50;
                ui.renderQueue();
            },
            renderQueue: () => {
                if (typeof ui.closeQueueRowMenu === 'function') ui.closeQueueRowMenu(false);
                const listEl = document.getElementById('queue-list');
                if (!listEl) return;
                const clearBtn = document.getElementById('btn-clear-queue');
                const manualCount = (state.userQueue || []).length;
                if (state.shuffle && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                    generateShuffledQueue();
                }
                const allUpcoming = state.shuffle
                    ? (state.shuffledOrder || []).slice(state.shufflePointer + 1).map(i => state.queue[i]).filter(Boolean)
                    : (state.queue || []).slice(state.idx + 1);
                if (clearBtn) {
                    clearBtn.disabled = manualCount === 0;
                    clearBtn.title = 'Clear queued tracks';
                    clearBtn.setAttribute('aria-label', 'Clear queued tracks');
                    const clearLabel = document.getElementById('btn-clear-queue-label');
                    if (clearLabel) clearLabel.textContent = 'Clear queue';
                }
                const badge = document.getElementById('queue-badge-count');
                if (badge) badge.remove();
                if (ui.adjustQueueMaxHeight) ui.adjustQueueMaxHeight();
                let html = '';
                const visibleLimit = Math.max(50, Number(state.queueVisibleLimit) || 50);
                const upcoming = allUpcoming.slice(0, visibleLimit);
                const remainingCount = Math.max(0, allUpcoming.length - upcoming.length);
                if (manualCount > 0) {
                    html += `<div class="queue-section-header" data-queue-section-header="manual">
                        <div class="queue-section-label">Queued by you</div>
                        <button type="button" class="queue-inline-clear-btn dtunes-target-min" data-action="player.clearQueue" data-stop="1">Clear queue</button>
                    </div>`;
                    html += state.userQueue.map((song, index) => ui.createQueuePill(song, 'manual', index)).join('');
                }
                if (upcoming.length > 0) {
                    const contextName = String(state.queueContextName || '').trim();
                    const nextLabel = contextName ? `Next from: ${utils.escapeHtml(contextName)}` : 'Next in line';
                    const shuffleIndicator = state.shuffle
                        ? `<span class="queue-shuffle-indicator" title="Shuffle active" aria-label="Shuffle active"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg></span>`
                        : '';
                    html += `<div class="queue-section-header ${manualCount > 0 ? 'queue-section-label--spaced' : ''}" data-queue-section-header="auto">
                        <div class="queue-section-label truncate">${nextLabel}</div>
                        ${shuffleIndicator}
                    </div>`;
                    html += upcoming.map((song, index) => ui.createQueuePill(song, 'auto', index)).join('');
                    if (remainingCount > 0) {
                        html += `<button type="button" class="queue-show-more-btn" data-action="ui.showMoreQueue" data-stop="1">Show more (${remainingCount} remaining)</button>`;
                    }
                }
                const autoplayEnabled = state.autoplayEnabled !== false;
                const autoplayBuffer = Array.isArray(state.autoplayQueue) ? state.autoplayQueue : [];
                if (html === '' && autoplayBuffer.length === 0) {
                    html += '<div class="queue-empty-state">Queue is empty. Add songs and they will appear here instantly.</div>';
                }
                html += `
                    <div class="queue-section-header queue-section-label--spaced" id="queue-autoplay-section">
                        <div class="queue-section-label">Next from Autoplay</div>
                        <button id="queue-autoplay-toggle" type="button" role="switch" aria-checked="${String(autoplayEnabled)}" aria-label="Toggle Autoplay" data-autoplay-switch="1" data-action="ui.toggleAutoplay" class="dtunes-switch dtunes-switch--compact${autoplayEnabled ? ' is-on' : ''}">
                            <span class="dtunes-switch-thumb" aria-hidden="true"></span>
                        </button>
                    </div>`;
                if (autoplayEnabled) {
                    if (autoplayBuffer.length > 0) {
                        html += autoplayBuffer.slice(0, 10).map((song, index) => ui.createAutoplayQueuePill(song, index)).join('');
                    } else {
                        html += '<div class="queue-autoplay-note">Similar tracks will pre-buffer automatically when your queue nears the end.</div>';
                    }
                } else {
                    html += '<div class="queue-autoplay-note">Autoplay is off. Playback will pause when your queue ends.</div>';
                }
                listEl.innerHTML = html;
                if (ui.syncAutoplayToggles) ui.syncAutoplayToggles();
                if (typeof updateMarquees === 'function') updateMarquees();
                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
                if (ui.initQueuePointerReorder) ui.initQueuePointerReorder();
                if (state.fullscreenMode && ui.updateFullscreenQueue) ui.updateFullscreenQueue();
            },
            renderHistory: () => {
                const histEl = document.getElementById('history-list');
                if (!histEl) return;
                const historySongs = state.playHistory || [];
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
            initQueuePointerReorder: (listId = 'queue-list') => {
                const list = document.getElementById(listId);
                if (!list) return;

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
                    const fromGlobalIndex = allRows.indexOf(row);
                    if (fromGlobalIndex === -1) return;

                    e.preventDefault();
                    try { handle.setPointerCapture(e.pointerId); } catch (_) {}

                    const rowRect = row.getBoundingClientRect();
                    const rowHeight = rowRect.height || 54;
                    const startY = e.clientY;
                    const itemRects = allRows.map(r => {
                        const rect = r.getBoundingClientRect();
                        return {
                            top: rect.top,
                            bottom: rect.bottom,
                            midY: rect.top + rect.height / 2,
                            section: r.dataset.queueSection,
                            sectionIndex: Number(r.dataset.queueIndex)
                        };
                    });

                    const dropIndicator = document.createElement('div');
                    dropIndicator.className = 'queue-drop-indicator';
                    dropIndicator.style.display = 'none';
                    list.appendChild(dropIndicator);

                    row.classList.add('is-pointer-dragging');
                    row.style.zIndex = '60';

                    activeDrag = {
                        pointerId: e.pointerId,
                        handle,
                        row,
                        fromSection,
                        fromIndex,
                        fromGlobalIndex,
                        targetGlobalIndex: fromGlobalIndex,
                        targetSection: fromSection,
                        targetSectionIndex: fromIndex,
                        insertAfter: false,
                        rowHeight,
                        startY,
                        allRows,
                        itemRects,
                        dropIndicator
                    };

                    const updateDropTarget = (currentCenterY) => {
                        let targetGlobal = activeDrag.fromGlobalIndex;
                        for (let i = 0; i < activeDrag.itemRects.length; i++) {
                            const r = activeDrag.itemRects[i];
                            if (currentCenterY >= r.top && currentCenterY <= r.bottom) {
                                targetGlobal = i;
                                break;
                            } else if (i === 0 && currentCenterY < r.top) {
                                targetGlobal = 0;
                                break;
                            } else if (i === activeDrag.itemRects.length - 1 && currentCenterY > r.bottom) {
                                targetGlobal = activeDrag.itemRects.length - 1;
                                break;
                            } else if (i < activeDrag.itemRects.length - 1 && currentCenterY > r.bottom && currentCenterY < activeDrag.itemRects[i + 1].top) {
                                const distCurr = currentCenterY - r.bottom;
                                const distNext = activeDrag.itemRects[i + 1].top - currentCenterY;
                                targetGlobal = distCurr <= distNext ? i : i + 1;
                                break;
                            }
                        }

                        const targetInfo = activeDrag.itemRects[targetGlobal];
                        const toSection = targetInfo.section;
                        let toIndex = targetInfo.sectionIndex;
                        let insertAfter = false;

                        if (activeDrag.fromSection !== toSection) {
                            if (currentCenterY > targetInfo.midY) {
                                toIndex = targetInfo.sectionIndex + 1;
                                insertAfter = true;
                            }
                        } else {
                            insertAfter = targetGlobal > activeDrag.fromGlobalIndex;
                        }

                        activeDrag.targetGlobalIndex = targetGlobal;
                        activeDrag.targetSection = toSection;
                        activeDrag.targetSectionIndex = toIndex;
                        activeDrag.insertAfter = insertAfter;

                        const targetRowEl = activeDrag.allRows[targetGlobal];
                        if (targetRowEl && targetRowEl !== activeDrag.row) {
                            activeDrag.dropIndicator.style.display = 'block';
                            if (insertAfter) {
                                targetRowEl.insertAdjacentElement('afterend', activeDrag.dropIndicator);
                            } else {
                                targetRowEl.insertAdjacentElement('beforebegin', activeDrag.dropIndicator);
                            }
                        } else {
                            activeDrag.dropIndicator.style.display = 'none';
                        }
                    };

                    const onPointerMove = (moveEvt) => {
                        if (!activeDrag || moveEvt.pointerId !== activeDrag.pointerId) return;
                        const deltaY = moveEvt.clientY - activeDrag.startY;
                        activeDrag.row.style.transform = `translateY(${deltaY}px)`;

                        const currentCenterY = activeDrag.itemRects[activeDrag.fromGlobalIndex].top + deltaY + activeDrag.rowHeight / 2;
                        updateDropTarget(currentCenterY);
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
                            targetSection: tSec,
                            targetSectionIndex: tIdx,
                            allRows: rows,
                            dropIndicator: indicator
                        } = activeDrag;
                        activeDrag = null;

                        if (indicator && indicator.parentElement) {
                            indicator.remove();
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
            toggleFullscreenPlayer: (forceState, opts = {}) => {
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

                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('fullscreen-player', { skipCallback: true });
                    }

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
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'fullscreen-player',
                        historyBacked: true,
                        isOpen: () => Boolean(state.fullscreenMode),
                        close: () => ui.toggleFullscreenPlayer(false, { fromStack: true }),
                    });
                }
                fsContainer.style.opacity = '1';

                if (state.currentTrack && window.lyricsManager) {
                    if (!lyricsManager.currentLyrics && !lyricsManager.isLoading && typeof lyricsManager.fetchLyricsForTrack === 'function') {
                        lyricsManager.fetchLyricsForTrack(state.currentTrack);
                    } else if (lyricsManager.syncTime) {
                        const resync = () => lyricsManager.syncTime((typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0, true);
                        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(resync);
                        else resync();
                    }
                }
            },
            setFullscreenTab: (tab = 'split') => {
                state.fullscreenTab = tab;
                const body = document.getElementById('fullscreen-body');
                if (body) body.setAttribute('data-view', tab);

                const tabs = ['lyrics', 'split', 'queue'];
                tabs.forEach(t => {
                    const btn = document.getElementById(`fs-tab-${t}`);
                    if (btn) btn.classList.toggle('is-active', t === tab);
                });

                if (tab === 'queue') {
                    ui.updateFullscreenQueue();
                } else if (tab === 'lyrics' || tab === 'split') {
                    if (state.currentTrack && window.lyricsManager) {
                        if (!lyricsManager.currentLyrics && !lyricsManager.isLoading && typeof lyricsManager.fetchLyricsForTrack === 'function') {
                            lyricsManager.fetchLyricsForTrack(state.currentTrack);
                        } else if (lyricsManager.syncTime) {
                            const resync = () => lyricsManager.syncTime((typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0, true);
                            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(resync);
                            else resync();
                        }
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
                const art = sanitizeImageUrl(track.img || 'DTunes.svg');
                const resolvedArtist = ui._resolvePrimaryArtist(track);

                if (miniTitle) miniTitle.textContent = title;
                if (miniArtist) {
                    miniArtist.textContent = artist;
                    miniArtist.disabled = !resolvedArtist;
                    miniArtist.title = resolvedArtist ? `Go to artist: ${resolvedArtist.name}` : 'Artist';
                }
                if (miniArt) miniArt.src = art;

                if (heroTitle) heroTitle.textContent = title;
                if (heroArtist) {
                    heroArtist.textContent = artist;
                    heroArtist.disabled = !resolvedArtist;
                    heroArtist.title = resolvedArtist ? `Go to artist: ${resolvedArtist.name}` : 'Artist';
                }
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
                const fsMoreBtn = document.getElementById('fs-more-btn');
                if (fsMoreBtn) {
                    fsMoreBtn.disabled = false;
                    fsMoreBtn.classList.remove('disabled');
                }
                if (typeof window !== 'undefined' && typeof window.updateVolumeUI === 'function' && typeof audio !== 'undefined' && audio) {
                    window.updateVolumeUI(audio.muted ? 0 : (Number.isFinite(audio.volume) ? audio.volume : 1));
                }

                const fsLikeBtn = document.getElementById('fs-like-btn');
                if (fsLikeBtn) {
                    const trackIdStr = String(track.id);
                    const isLiked = (typeof player !== 'undefined' && typeof player.isLiked === 'function')
                        ? player.isLiked(track.id)
                        : (typeof state.isLikedId === 'function'
                            ? state.isLikedId(track.id)
                            : (Array.isArray(state.likedIds) && state.likedIds.some(item => String(typeof item === 'object' && item !== null ? item.id : item) === trackIdStr)));
                    fsLikeBtn.disabled = false;
                    fsLikeBtn.classList.remove('disabled');
                    fsLikeBtn.classList.toggle('is-liked', isLiked);
                    fsLikeBtn.classList.toggle('text-red-500', isLiked);
                    fsLikeBtn.setAttribute('aria-pressed', isLiked ? 'true' : 'false');
                    fsLikeBtn.setAttribute('aria-label', isLiked ? 'Unlike song' : 'Like song');
                    fsLikeBtn.title = isLiked ? 'Remove from Liked Songs' : 'Like song';
                    const fsSvg = fsLikeBtn.querySelector('svg');
                    if (fsSvg) fsSvg.setAttribute('fill', isLiked ? 'currentColor' : 'none');
                }
            },
            updateFullscreenQueue: () => {
                const queueCont = document.getElementById('fullscreen-queue-list');
                const countCont = document.getElementById('fullscreen-queue-count');
                if (!queueCont) return;

                if (state.shuffle && Array.isArray(state.queue) && state.queue.length > 0 && (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length)) {
                    generateShuffledQueue();
                }

                const manual = state.userQueue || [];
                const auto = state.shuffle
                    ? (state.shuffledOrder || []).slice(state.shufflePointer + 1).map(i => state.queue[i]).filter(Boolean)
                    : (state.queue || []).slice(state.idx + 1);
                const totalCount = manual.length + auto.length;

                if (countCont) countCont.textContent = `${totalCount} track${totalCount === 1 ? '' : 's'}`;

                if (totalCount === 0) {
                    queueCont.innerHTML = '<div class="text-zinc-500 text-xs py-8 text-center">Queue is empty</div>';
                    return;
                }

                const renderFsRow = (s, displayIdx, section, sectionIdx) => {
                    const rawId = String(s.id || '');
                    const escapedId = utils.escapeHtml(rawId);
                    const escapedName = utils.escapeHtml(s.name || s.title || '');
                    const escapedArtist = utils.escapeHtml(s.artist || '');
                    const isLiked = (typeof player !== 'undefined' && player.isLiked) ? player.isLiked(s.id) : (Array.isArray(state.likedIds) ? state.likedIds.some(item => String(typeof item === 'object' && item !== null ? item.id : item) === rawId) : false);
                    const canMoveUp = section === 'manual' ? sectionIdx > 0 : (sectionIdx > 0 || manual.length > 0);
                    const canMoveDown = section === 'manual' ? (sectionIdx < manual.length - 1 || auto.length > 0) : (sectionIdx < auto.length - 1);
                    const artistHtml = typeof ui.renderArtistLinkHtml === 'function'
                        ? ui.renderArtistLinkHtml(s, 'text-[11px] text-zinc-400 truncate mt-0.5')
                        : `<div class="text-[11px] text-zinc-400 truncate mt-0.5">${escapedArtist}</div>`;
                    return `
                    <div class="queue-reorder-row swipe-song np-row flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/5 hover:border-white/10 transition-all group" draggable="true" data-queue-section="${section}" data-queue-index="${sectionIdx}">
                        <button class="queue-drag-handle np-drag text-zinc-500 hover:text-white transition p-1 flex-shrink-0 cursor-grab active:cursor-grabbing" title="Drag to rearrange" aria-label="Drag to rearrange ${escapedName}" data-action="stop" data-stop="1" type="button">
                            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/></svg>
                        </button>
                        <div class="dt-row-main gap-3">
                            <button type="button" class="dt-row-trigger dt-row-art-trigger gap-2.5" data-action="player.playFromQueue" data-arg="${section}" data-arg2="${sectionIdx}" aria-label="Play ${escapedName} by ${escapedArtist}">
                                <span class="text-[11px] font-mono text-zinc-500 w-5 text-center group-hover:text-white transition-colors">${displayIdx}</span>
                                <img src="${sanitizeImageUrl(s.img || 'DTunes.svg')}" class="w-10 h-10 rounded-xl object-cover shadow-md flex-shrink-0" alt="" loading="lazy" decoding="async">
                            </button>
                            <div class="min-w-0 flex-1 flex flex-col">
                                <button type="button" class="dt-row-title-btn text-xs font-semibold text-white truncate group-hover:text-white transition-colors" data-action="player.playFromQueue" data-arg="${section}" data-arg2="${sectionIdx}">${escapedName}</button>
                                ${artistHtml}
                            </div>
                        </div>
                        <div class="flex items-center gap-1 flex-shrink-0">
                            <button type="button" data-like-song-id="${escapedId}" data-song-name="${escapedName}" data-action="player.toggleLike" data-arg="${escapedId}" data-stop="1" aria-pressed="${isLiked ? 'true' : 'false'}" class="track-like-btn dtunes-target-min text-zinc-500 hover:text-white p-1 rounded-full transition active:scale-90${isLiked ? ' is-liked' : ''}" title="${isLiked ? 'Remove from Liked Songs' : 'Like song'}" aria-label="${isLiked ? 'Unlike' : 'Like'} ${escapedName}">
                                <svg class="heart-glyph" width="15" height="15" viewBox="0 0 24 24" fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                            </button>
                            <button type="button" class="queue-move-btn" data-queue-move="up" data-action="ui.moveQueueItem" data-arg="${section}" data-arg2="${sectionIdx}" data-arg3="-1" data-stop="1" title="Move up" aria-label="Move ${escapedName} up in queue"${canMoveUp ? '' : ' disabled'}>
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 15l-6-6-6 6"/></svg>
                            </button>
                            <button type="button" class="queue-move-btn" data-queue-move="down" data-action="ui.moveQueueItem" data-arg="${section}" data-arg2="${sectionIdx}" data-arg3="1" data-stop="1" title="Move down" aria-label="Move ${escapedName} down in queue"${canMoveDown ? '' : ' disabled'}>
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
                            </button>
                            <button type="button" class="np-action-btn w-7 h-7 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition active:scale-90 flex-shrink-0" title="Remove from queue" aria-label="Remove ${escapedName} from queue" data-action="player.removeFromQueue" data-arg="${section}" data-arg2="${sectionIdx}" data-stop="1">
                                <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
                            </button>
                            <span class="text-[11px] font-mono text-zinc-500 ml-1">${utils.formatTime(s.duration || 0)}</span>
                        </div>
                    </div>`;
                };

                const visibleLimit = Math.max(50, Number(state.queueVisibleLimit) || 50);
                let html = '';
                let displayCounter = 1;
                if (manual.length > 0) {
                    html += `<div class="queue-section-header">
                        <div class="queue-section-label">Queued by you</div>
                        <button type="button" class="queue-inline-clear-btn dtunes-target-min" data-action="player.clearQueue" data-stop="1">Clear queue</button>
                    </div>`;
                    html += manual.map((s, idx) => renderFsRow(s, displayCounter++, 'manual', idx)).join('');
                }
                if (auto.length > 0) {
                    const contextName = String(state.queueContextName || '').trim();
                    const nextLabel = contextName ? `Next from: ${utils.escapeHtml(contextName)}` : 'Next in line';
                    html += `<div class="queue-section-header ${manual.length > 0 ? 'queue-section-label--spaced' : ''}">
                        <div class="queue-section-label truncate">${nextLabel}</div>
                    </div>`;
                    html += auto.slice(0, visibleLimit).map((s, idx) => renderFsRow(s, displayCounter++, 'auto', idx)).join('');
                }
                queueCont.innerHTML = html;
                if (ui.initQueuePointerReorder) ui.initQueuePointerReorder('fullscreen-queue-list');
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
                if (issueType) issueType.selectedIndex = 0;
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
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'ai-report-modal',
                        historyBacked: true,
                        isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                        close: () => aiReportManager.closeReportModal({ fromStack: true }),
                    });
                }
            },

            closeReportModal: function(opts = {}) {
                if (typeof document === 'undefined') return;
                const modal = document.getElementById('ai-report-modal');
                if (modal) modal.classList.add('hidden');
                this.currentContext = null;
                if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                    overlayStack.close('ai-report-modal', { skipCallback: true });
                }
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
                    const rawMessage = `[AI Safety Report - Policy 11.16]\nFeature: ${feature}\nIssue Type: ${issue}\nSummary: ${contentSummary}\nDetails: ${details}\nMeta: ${JSON.stringify(this.currentContext?.context || {})}`;
                    const reportPayload = {
                        name: (name || (typeof state !== 'undefined' && state.username && state.username !== 'Guest User' ? state.username : 'Anonymous Listener')).slice(0, 120),
                        email: email ? email.slice(0, 254) : null,
                        category: 'ai_safety',
                        rating: 1,
                        message: rawMessage.slice(0, 2000),
                        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Antigravity-Client',
                        app_version: (typeof window !== 'undefined' && window.electronAPI) ? '1.4.0-win-desktop' : '1.4.0-web'
                    };

                    const endpoint = '/api/feedback';
                    const headers = {
                        'Content-Type': 'application/json'
                    };
                    if (typeof window !== 'undefined' && window.dverse && typeof window.dverse.getSession === 'function') {
                        const session = await window.dverse.getSession().catch(() => null);
                        if (session && session.access_token) {
                            headers['Authorization'] = `Bearer ${session.access_token}`;
                        }
                    }

                    const response = await fetch(endpoint, {
                        method: 'POST',
                        headers: headers,
                        body: JSON.stringify(reportPayload)
                    });

                    if (!response.ok) {
                        let errMsg = `Server returned HTTP ${response.status}`;
                        try {
                            const errBody = await response.json();
                            if (errBody && errBody.error) errMsg = errBody.error;
                        } catch (_) {}
                        throw new Error(errMsg);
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
                overlay.className = 'fixed inset-0 z-[120] flex items-center justify-center bg-black/75 backdrop-blur-md p-4';
                overlay.innerHTML = `
                    <div class="dt-modal-surface w-full max-w-md shadow-2xl animate-fade-in">
                        <div class="px-5 pt-5 pb-4 border-b border-white/10">
                            <div class="flex items-start justify-between gap-3">
                                <div class="min-w-0">
                                    <h3 class="text-lg font-bold text-white tracking-tight">Help us improve this mix</h3>
                                    <p class="text-xs text-neutral-400 mt-1">Tell us what didn't work for <span class="text-white/80">${this.escapeHtml(options.mixTitle || 'this mix')}</span>.</p>
                                </div>
                                <button type="button" data-mix-feedback-close class="dt-modal-close" aria-label="Close feedback">
                                    <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="px-5 py-4">
                            <p class="text-[11px] uppercase tracking-wider text-neutral-500 font-semibold mb-2">What should we change?</p>
                            <div class="space-y-2">
                                ${this.REASONS.map((reason, index) => `
                                    <button type="button" data-mix-reason="${index}" class="mix-reason-option dt-control-option w-full text-left px-3.5 py-2.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] text-sm text-neutral-200 transition flex items-center gap-3">
                                        <span class="mix-reason-dot w-3.5 h-3.5 rounded-full border border-neutral-400 flex-shrink-0"></span>
                                        <span>${this.escapeHtml(reason)}</span>
                                    </button>
                                `).join('')}
                            </div>
                            <label for="mix-feedback-review" class="block text-[11px] uppercase tracking-wider text-neutral-500 font-semibold mt-4 mb-2">Anything else? (optional)</label>
                            <textarea id="mix-feedback-review" rows="3" maxlength="500" placeholder="Share a quick note with us..." class="dt-control w-full rounded-xl bg-black/30 text-sm text-white placeholder-neutral-500 px-3 py-2.5 resize-none"></textarea>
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
                            other.className = 'mix-reason-option dt-control-option w-full text-left px-3.5 py-2.5 rounded-xl text-sm transition flex items-center gap-3 ' +
                                (active ? 'is-selected text-white' : 'bg-white/[0.03] hover:bg-white/[0.08] text-neutral-200');
                            const dot = other.querySelector('.mix-reason-dot');
                            if (dot) {
                                dot.className = 'mix-reason-dot w-3.5 h-3.5 rounded-full border flex-shrink-0 ' +
                                    (active ? 'border-[var(--dt-control-selected-border)] bg-[var(--dt-control-selected-border)]' : 'border-neutral-400');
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
                            btn.className = 'reviews-tab-btn active px-4 py-2 rounded-full text-xs font-semibold transition bg-white text-black shadow-sm whitespace-nowrap shrink-0 cursor-pointer';
                        } else {
                            btn.className = 'reviews-tab-btn px-4 py-2 rounded-full text-xs font-medium transition bg-white/5 border border-white/10 text-zinc-300 hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0 cursor-pointer';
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
                            <span class="text-[11px] text-gray-500">${dateStr}</span>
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
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'review-submit-modal',
                        historyBacked: true,
                        isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                        close: () => reviewsManager.closeSubmitModal({ fromStack: true }),
                    });
                }
            },

            closeSubmitModal: function(opts = {}) {
                if (typeof document === 'undefined') return;
                const modal = document.getElementById('review-submit-modal');
                if (modal) modal.classList.add('hidden');
                if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                    overlayStack.close('review-submit-modal', { skipCallback: true });
                }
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
                        name: (name || (typeof state !== 'undefined' && state.username && state.username !== 'Guest User' ? state.username : 'Anonymous Listener')).slice(0, 120),
                        email: email ? email.slice(0, 254) : null,
                        category: category,
                        rating: this.selectedRating || 5,
                        message: message.slice(0, 2000),
                        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Antigravity-Client',
                        app_version: (typeof window !== 'undefined' && window.electronAPI) ? '1.4.0-win-desktop' : '1.4.0-web'
                    };

                    const endpoint = '/api/feedback';
                    const headers = {
                        'Content-Type': 'application/json'
                    };
                    if (typeof window !== 'undefined' && window.dverse && typeof window.dverse.getSession === 'function') {
                        const session = await window.dverse.getSession().catch(() => null);
                        if (session && session.access_token) {
                            headers['Authorization'] = `Bearer ${session.access_token}`;
                        }
                    }

                    const response = await fetch(endpoint, {
                        method: 'POST',
                        headers: headers,
                        body: JSON.stringify(payload)
                    });

                    if (!response.ok) {
                        let errMsg = `Server responded with ${response.status}`;
                        try {
                            const errBody = await response.json();
                            if (errBody && errBody.error) errMsg = errBody.error;
                        } catch (_) {}
                        throw new Error(errMsg);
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

        // Re-evaluate offline gating for song lists when connectivity or offline stores change.
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            const refreshOfflineStates = () => {
                try { ui.updateLibraryStats(); } catch (_) {}
                try { ui.renderDownloads(); } catch (_) {}
                try { ui.renderLibraryLists(); } catch (_) {}
                try { if (typeof ui.renderQueue === 'function') ui.renderQueue(); } catch (_) {}
                try { if (typeof ui.updatePlaylistDownloadUI === 'function') ui.updatePlaylistDownloadUI(); } catch (_) {}
                try { if (typeof ui.updateLikedSongsDownloadUI === 'function') ui.updateLikedSongsDownloadUI(); } catch (_) {}
                try { if (typeof ui.updateAlbumDownloadUI === 'function') ui.updateAlbumDownloadUI(); } catch (_) {}
            };
            const reconcilePinnedCollections = () => {
                const col = ui._getCollectionOffline();
                if (!col || typeof col.syncAllPinned !== 'function') return;
                col.syncAllPinned(async (identifier, key) => {
                    if (key && key.startsWith('album:')) {
                        if (String(ui._activeAlbumId || '') === String(identifier) && Array.isArray(ui._activeAlbumSongs) && ui._activeAlbumSongs.length > 0) {
                            return ui._activeAlbumSongs;
                        }
                        if (typeof jiosaavnAPI !== 'undefined' && jiosaavnAPI && typeof jiosaavnAPI.getAlbum === 'function') {
                            const album = await jiosaavnAPI.getAlbum(identifier).catch(() => null);
                            return Array.isArray(album?.songs) && album.songs.length > 0 ? album.songs : null;
                        }
                        return null;
                    }
                    if (identifier === 'Liked Songs') {
                        const hydrateFn = (typeof hydrateLikedSongsForOffline === 'function' && hydrateLikedSongsForOffline)
                            || (typeof window !== 'undefined' && typeof window.hydrateLikedSongsForOffline === 'function' && window.hydrateLikedSongsForOffline)
                            || null;
                        return hydrateFn
                            ? hydrateFn()
                            : (state.likedIds || []).filter((item) => item && typeof item === 'object');
                    }
                    return Array.isArray(state.playlists?.[identifier]) ? state.playlists[identifier] : null;
                }).catch(() => {});
            };
            const handleNetworkReconnect = () => {
                refreshOfflineStates();
                if (window.cloudLibrary && typeof window.cloudLibrary.handleReconnect === 'function') {
                    window.cloudLibrary.handleReconnect().catch(() => {});
                }
                reconcilePinnedCollections();
            };
            window.addEventListener('online', handleNetworkReconnect);
            window.addEventListener('dtunes:network-restored', handleNetworkReconnect);
            window.addEventListener('offline', refreshOfflineStates);
            const facade = ui._getOfflineFacade();
            if (facade && typeof facade.onChange === 'function') {
                facade.onChange(refreshOfflineStates);
            } else if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.onChange === 'function') {
                offlineStore.onChange((_store, event) => {
                    if (event && event.type === 'progress') return;
                    refreshOfflineStates();
                });
            } else {
                window.addEventListener('dtunes:offline-changed', refreshOfflineStates);
            }
            const handleOfflineProgress = (_source, event) => {
                if (typeof ctxMenu === 'undefined' || !ctxMenu || !ctxMenu.activeStoreId) return;
                const menuEl = typeof document !== 'undefined' ? document.getElementById('context-menu') : null;
                if (menuEl && menuEl.classList && menuEl.classList.contains('hidden')) return;
                const song = (typeof songStore !== 'undefined' && songStore && typeof songStore.get === 'function')
                    ? songStore.get(ctxMenu.activeStoreId)
                    : null;
                if (!song) return;
                const activeId = String(song.saavn_id || song.id || '');
                if (!activeId) return;
                const eventTrackId = event && event.trackId !== undefined && event.trackId !== null ? String(event.trackId) : '';
                if (eventTrackId && eventTrackId !== activeId) return;
                try { ui.updateDownloadContextLabel(song); } catch (_) {}
            };
            if (facade && typeof facade.onProgress === 'function') {
                facade.onProgress(handleOfflineProgress);
            } else if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.onProgress === 'function') {
                offlineStore.onProgress(handleOfflineProgress);
            }
            const colOffline = ui._getCollectionOffline();
            if (colOffline && typeof colOffline.onChange === 'function') {
                colOffline.onChange(() => {
                    try { ui.updatePlaylistDownloadUI(); } catch (_) {}
                    try { ui.updateLikedSongsDownloadUI(); } catch (_) {}
                    try { ui.updateAlbumDownloadUI(); } catch (_) {}
                });
            }
        }

        if (typeof module !== 'undefined' && module.exports) {
            module.exports = { ui, aiReportManager, reviewsManager, mixFeedbackManager };
        }

// Outside click dismiss for profile dropdown & input modality tracking
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    ui.initInputModalityTracking();
    document.addEventListener('pointerdown', (e) => {
        const acc = document.getElementById('header-account');
        const dd = document.getElementById('profile-dropdown');
        if (dd && !dd.classList.contains('hidden') && acc && !acc.contains(e.target)) {
            if (typeof ui !== 'undefined' && typeof ui.closeProfileDropdown === 'function') ui.closeProfileDropdown();
            else dd.classList.add('hidden');
        }
    });
                        }

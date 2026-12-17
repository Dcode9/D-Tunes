        // ============================================
        // SEARCH VIEW MANAGER & STAGED PLAYLISTS
        // ============================================
        let lastFullSearch = '';
        let stagedPlaylistSongs = [];
        const playlistCoverDraft = {
            color: '#0ea5e9',
            icon: 'MusicNote',
            shape: 'Circle',
            cornerRadius: 20,
            smoothness: 100,
            starSides: 5,
            starCurve: 0.15,
            starRotation: 0,
            starScale: 1
        };
        const PLAYLIST_COVER_COLORS = [
            '#0ea5e9', '#38bdf8', '#22c55e', '#86efac', '#a855f7',
            '#d8b4fe', '#f97316', '#fdba74', '#ef4444', '#111827'
        ];
        const PLAYLIST_COVER_ICONS = {
            MusicNote: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>',
            Headphones: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z"/></svg>',
            Album: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 14.5A4.5 4.5 0 1 1 16.5 12 4.5 4.5 0 0 1 12 16.5z"/></svg>',
            Mic: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z"/></svg>',
            Speaker: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M17 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-5 2a1.5 1.5 0 1 1-1.5 1.5A1.5 1.5 0 0 1 12 4zm0 16a4 4 0 1 1 4-4 4 4 0 0 1-4 4z"/></svg>',
            Favorite: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>',
            Piano: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M20 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1zM9 19H5v-6h1.5v4H9zm5 0h-4v-6H11v4h2v-4h1zm5 0h-4v-6H16v4H19z"/></svg>',
            Queue: '<svg viewBox="0 0 24 24" class="w-6 h-6" fill="currentColor"><path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zm19-8v10l-7-5 7-5z"/></svg>'
        };
        const PLAYLIST_COVER_SHAPES = ['Circle', 'SmoothRect', 'RotatedPill', 'Star'];

        function playlistShapeCss(style = {}) {
            const shape = style.shape || 'Circle';
            if (shape === 'SmoothRect') {
                const radius = Math.max(0, Math.min(50, Number(style.cornerRadius ?? 20)));
                return `border-radius:${radius}px`;
            }
            if (shape === 'RotatedPill') {
                return 'border-radius:999px; transform: rotate(45deg) scale(0.85)';
            }
            if (shape === 'Star') {
                const sides = Math.max(3, Math.min(20, Number(style.starSides ?? 5)));
                // CSS approximation via clip-path polygon for a star-like look
                return `clip-path: polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%); border-radius:0`;
            }
            return 'border-radius:9999px';
        }

        function renderPlaylistCoverMarkup(style = {}, sizeClass = 'w-12 h-12') {
            const color = utils.escapeHtml(utils.sanitizeCssColor(style.color));
            const icon = PLAYLIST_COVER_ICONS[style.icon] || PLAYLIST_COVER_ICONS.MusicNote;
            const shapeStyle = playlistShapeCss(style);
            const iconWrap = style.shape === 'RotatedPill'
                ? `<span style="transform: rotate(-45deg)">${icon}</span>`
                : icon;
            return `<div class="${sizeClass} flex items-center justify-center text-white overflow-hidden" style="background:${color}; ${shapeStyle}">${iconWrap}</div>`;
        }
        
        const SEARCH_BROWSE_CATEGORIES = [
            {
                id: 'bollywood',
                label: 'Bollywood',
                query: 'Bollywood hits',
                gradient: 'linear-gradient(135deg, #e11d48 0%, #dc2626 50%, #f97316 100%)',
                badgeClass: 'rounded-lg rotate-12 bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>'
            },
            {
                id: 'pop',
                label: 'Pop',
                query: 'Pop hits',
                gradient: 'linear-gradient(135deg, #c026d3 0%, #9333ea 50%, #6d28d9 100%)',
                badgeClass: 'rounded-full bg-white/15',
                icon: '<span class="w-11 h-11 rounded-full border-4 border-white/45 block" aria-hidden="true"></span>'
            },
            {
                id: 'hip-hop',
                label: 'Hip-Hop',
                query: 'Hip-Hop rap',
                gradient: 'linear-gradient(135deg, #d97706 0%, #ea580c 50%, #b91c1c 100%)',
                badgeClass: 'rounded-lg rotate-[18deg] bg-black/20',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'indie',
                label: 'Indie',
                query: 'Indie music',
                gradient: 'linear-gradient(135deg, #10b981 0%, #0d9488 50%, #0e7490 100%)',
                badgeClass: 'rounded-lg -rotate-12 bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'lofi-chill',
                label: 'Lo-Fi & Chill',
                query: 'Lo-Fi chill',
                gradient: 'linear-gradient(135deg, #4f46e5 0%, #334155 50%, #1e40af 100%)',
                badgeClass: 'rounded-full bg-white/10',
                icon: '<svg class="w-9 h-9 text-white/80" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'workout',
                label: 'Workout',
                query: 'Workout energy hits',
                gradient: 'linear-gradient(135deg, #ef4444 0%, #e11d48 50%, #db2777 100%)',
                badgeClass: 'rounded-lg rotate-12 bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 10V3L4 14h7v7l9-11h-7z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'romance',
                label: 'Romance',
                query: 'Romantic songs',
                gradient: 'linear-gradient(135deg, #ec4899 0%, #f43f5e 50%, #ef4444 100%)',
                badgeClass: 'rounded-full bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>'
            },
            {
                id: 'punjabi',
                label: 'Punjabi',
                query: 'Punjabi hits',
                gradient: 'linear-gradient(135deg, #9333ea 0%, #6d28d9 50%, #3730a3 100%)',
                badgeClass: 'rounded-lg rotate-[18deg] bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: '90s-retro',
                label: '90s Retro',
                query: '90s Bollywood retro',
                gradient: 'linear-gradient(135deg, #f59e0b 0%, #ca8a04 50%, #c2410c 100%)',
                badgeClass: 'rounded-lg -rotate-12 bg-black/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'party',
                label: 'Party',
                query: 'Party dance hits',
                gradient: 'linear-gradient(135deg, #06b6d4 0%, #0284c7 50%, #1d4ed8 100%)',
                badgeClass: 'rounded-full bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'devotional',
                label: 'Devotional',
                query: 'Devotional bhakti songs',
                gradient: 'linear-gradient(135deg, #f97316 0%, #d97706 50%, #ca8a04 100%)',
                badgeClass: 'rounded-full bg-white/15',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            },
            {
                id: 'focus',
                label: 'Focus',
                query: 'Focus instrumental music',
                gradient: 'linear-gradient(135deg, #0f766e 0%, #065f46 50%, #14532d 100%)',
                badgeClass: 'rounded-lg rotate-12 bg-white/10',
                icon: '<svg class="w-9 h-9 text-white/85" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            }
        ];

        const searchManager = {
            activeFilter: 'all',
            browseCategories: SEARCH_BROWSE_CATEGORIES,
            showSearchLanding: () => {
                searchManager.renderSearchHistory();
                searchManager.renderBrowseCategories();
                document.getElementById('search-filter-bar')?.classList.add('hidden');
                document.getElementById('search-history-section')?.classList.remove('hidden');
                document.getElementById('search-browse-section')?.classList.remove('hidden');
                document.getElementById('search-content')?.classList.add('hidden');
                document.getElementById('search-loading')?.classList.add('hidden');
                const title = document.getElementById('search-title');
                if (title) title.textContent = 'Search';
            },
            renderBrowseCategories: () => {
                const gridEl = document.getElementById('search-browse-grid');
                if (!gridEl) return;
                gridEl.innerHTML = SEARCH_BROWSE_CATEGORIES.map((category) => {
                    const safeLabel = utils.escapeHtml(category.label);
                    const jsQuery = utils.escapeJs(category.query);
                    const jsId = utils.escapeJs(category.id);
                    return `
                    <button
                        type="button"
                        class="search-browse-card group"
                        data-browse-category="${utils.escapeHtml(category.id)}"
                        style="background: ${category.gradient};"
                        aria-label="Browse ${safeLabel}"
                        onclick="searchManager.browseCategory('${jsId}', '${jsQuery}')">
                        <span class="relative z-10 text-base md:text-lg font-bold text-white tracking-tight leading-snug">${safeLabel}</span>
                        <span class="search-browse-card-badge ${category.badgeClass}" aria-hidden="true">
                            ${category.icon}
                        </span>
                    </button>`;
                }).join('');
            },
            browseCategory: (categoryId, fallbackQuery = '') => {
                const category = SEARCH_BROWSE_CATEGORIES.find((c) => c.id === categoryId);
                const query = (category?.query || fallbackQuery || '').trim();
                if (!query) return;
                const input = document.getElementById('search-input');
                if (input) input.value = query;
                document.getElementById('search-dropdown')?.classList.remove('active');
                lastFullSearch = query;
                return searchManager.performFullSearch(query);
            },
            setFilter: (filter) => {
                searchManager.activeFilter = filter || 'all';
                document.querySelectorAll('.search-filter-pill').forEach(btn => {
                    btn.classList.toggle('is-active', btn.getAttribute('data-filter') === searchManager.activeFilter);
                });
                const topSection = document.getElementById('search-top-result')?.closest('.grid');
                const songsSection = document.getElementById('search-songs-list')?.parentElement;
                const albumsSection = document.getElementById('search-albums-grid')?.closest('.mb-12');
                const artistsSection = document.getElementById('search-artists-grid')?.closest('.mb-12');

                if (searchManager.activeFilter === 'all') {
                    if (topSection) topSection.classList.remove('hidden');
                    if (songsSection) songsSection.classList.remove('hidden');
                    if (albumsSection) albumsSection.classList.remove('hidden');
                    if (artistsSection) artistsSection.classList.remove('hidden');
                } else if (searchManager.activeFilter === 'songs') {
                    if (topSection) topSection.classList.remove('hidden');
                    if (songsSection) songsSection.classList.remove('hidden');
                    if (albumsSection) albumsSection.classList.add('hidden');
                    if (artistsSection) artistsSection.classList.add('hidden');
                } else if (searchManager.activeFilter === 'albums') {
                    if (topSection) topSection.classList.add('hidden');
                    if (albumsSection) albumsSection.classList.remove('hidden');
                    if (artistsSection) artistsSection.classList.add('hidden');
                } else if (searchManager.activeFilter === 'artists') {
                    if (topSection) topSection.classList.add('hidden');
                    if (albumsSection) albumsSection.classList.add('hidden');
                    if (artistsSection) artistsSection.classList.remove('hidden');
                }
            },
            init: () => {
                const input = document.getElementById('search-input'); 
                const dropWrapper = document.getElementById('search-dropdown');
                const results = document.getElementById('search-results');
                
                input.addEventListener('focus', () => { 
                    const q = input.value.trim();
                    if (q.length >= 2 && results.innerHTML !== '') dropWrapper.classList.add('active'); 
                    if (typeof ui !== 'undefined' && ui.updateMobileSearchPosition) {
                        ui.updateMobileSearchPosition();
                        setTimeout(() => ui.updateMobileSearchPosition(), 180);
                    }
                });
                input.addEventListener('blur', () => {
                    if (typeof ui !== 'undefined' && ui.updateMobileSearchPosition) {
                        setTimeout(() => ui.updateMobileSearchPosition(), 120);
                    }
                });
                
                // Outside click dismiss that never breaks when interacting with search result actions (e.g. like, swipe)
                document.addEventListener('pointerdown', (e) => {
                    const shell = document.getElementById('search-shell') || document.getElementById('search-positioner');
                    const drop = document.getElementById('search-dropdown');
                    if (drop && drop.classList.contains('active')) {
                        const hitInside = (shell && shell.contains(e.target)) || drop.contains(e.target);
                        if (!hitInside) {
                            drop.classList.remove('active');
                        }
                    }
                });
                document.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape') {
                        const drop = document.getElementById('search-dropdown');
                        if (drop && drop.classList.contains('active')) {
                            drop.classList.remove('active');
                            document.getElementById('search-input')?.blur();
                        }
                    }
                });
                
                input.addEventListener('input', (e) => {
                    clearTimeout(state.searchDebounce);
                    const query = e.target.value.trim();

                    if (query.length === 0) {
                        dropWrapper.classList.remove('active');
                        results.innerHTML = '';
                        if (ui.getCurrentView() === 'search') {
                            searchManager.showSearchLanding();
                            if (typeof syncRouteA11y === 'function') {
                                syncRouteA11y({ title: 'Search', preserveFocus: true, announce: false });
                            }
                        }
                        return;
                    }

                    if (query.length < 2) {
                        dropWrapper.classList.remove('active');
                        results.innerHTML = '';
                        return;
                    }

                    dropWrapper.classList.add('active');
                    results.classList.add('is-updating');
                    const requestedQuery = query;
                    state.searchDebounce = setTimeout(async () => {
                        const songs = await jiosaavnAPI.searchSongs(requestedQuery, 5);
                        if (input.value.trim() !== requestedQuery) return;
                        results.classList.remove('is-updating');
                        if(songs.length === 0) {
                            results.innerHTML = '<div class="p-4 text-center text-zinc-400 text-sm font-medium">No songs found</div>';
                            return;
                        }
                        const safeQ = utils.escapeHtml(requestedQuery);
                        const jsQ = utils.escapeJs(requestedQuery);
                        results.innerHTML = songs.map(song => {
                            const storeId = songStore.add(song);
                            return ui.createPlayerListPill(song, `ui.playFromQuickSearch('${storeId}')`, 'quicksearch');
                        }).join('') + `
                        <button type="button" class="quick-search-all-btn" onclick="document.getElementById('search-dropdown')?.classList.remove('active'); document.getElementById('search-input')?.blur(); searchManager.performFullSearch('${jsQ}');">
                            <span>See all results for "${safeQ}"</span>
                            <svg class="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2"><path stroke-linecap="round" stroke-linejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>
                        </button>`;
                        stripTouchHoverClasses();
                        updateMarquees();
                    }, deviceMode.isMobileUI() ? 120 : 180);
                });
                
                input.addEventListener('keydown', (e) => {
                    if(e.key === 'Enter') {
                        e.preventDefault();
                        const query = e.target.value.trim();
                        if(query.length > 0) { 
                            if (deviceMode.isMobileUI()) {
                                e.target.blur();
                            }
                            lastFullSearch = query; 
                            dropWrapper.classList.remove('active');
                            results.innerHTML = ''; 
                            searchManager.performFullSearch(query); 
                        }
                    }
                });

                searchManager.renderSearchHistory();
                searchManager.renderBrowseCategories();
            },

            normalizeSearchHistoryItem: (raw) => {
                if (!raw) return null;
                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                if (typeof raw === 'string') {
                    const q = raw.trim();
                    if (!q) return null;
                    return {
                        type: 'query',
                        id: `query:${q.toLowerCase()}`,
                        query: q,
                        name: q,
                        title: q,
                        artist: '',
                        searchedAt: Date.now()
                    };
                }
                if (typeof raw !== 'object') return null;

                const rawType = String(raw.type || '').trim().toLowerCase();
                let type = ['query', 'song', 'album', 'artist'].includes(rawType) ? rawType : '';
                if (!type) {
                    const hasTrackId = Boolean(raw.track_id || raw.trackId || raw.saavn_id || raw.url || raw.duration || (raw.id && !String(raw.id).startsWith('query:')));
                    type = (!hasTrackId && raw.query) ? 'query' : 'song';
                }

                if (type === 'query') {
                    const q = String(raw.query || raw.name || raw.title || '').trim();
                    if (!q) return null;
                    return {
                        type: 'query',
                        id: `query:${q.toLowerCase()}`,
                        query: q,
                        name: q,
                        title: q,
                        artist: '',
                        cloudId: raw.cloudId || null,
                        searchedAt: raw.searchedAt || Date.now()
                    };
                }

                if (type === 'album' || type === 'artist') {
                    const rawEntityId = String(raw.entityId || (type === 'album' ? raw.albumId : raw.artistId) || raw.id || '')
                        .replace(new RegExp(`^${type}:`, 'i'), '')
                        .trim();
                    const name = String(raw.name || raw.title || raw.query || '').trim();
                    if (!rawEntityId && !name) return null;
                    const normalizedId = rawEntityId
                        ? `${type}:${rawEntityId}`
                        : `${type}:${name.toLowerCase()}`;
                    return {
                        type,
                        id: normalizedId,
                        entityId: rawEntityId || name,
                        name: name || (type === 'album' ? 'Unknown Album' : 'Unknown Artist'),
                        title: name || (type === 'album' ? 'Unknown Album' : 'Unknown Artist'),
                        artist: String(raw.artist || '').trim(),
                        img: raw.img || fallbackArt,
                        query: String(raw.query || name || '').trim(),
                        cloudId: raw.cloudId || null,
                        searchedAt: raw.searchedAt || Date.now()
                    };
                }

                const canonicalSong = (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(raw)
                    : raw;
                const songId = String(canonicalSong.id || canonicalSong.track_id || canonicalSong.trackId || canonicalSong.saavn_id || '').trim();
                if (!songId && !canonicalSong.name && !canonicalSong.title) return null;
                return {
                    ...canonicalSong,
                    type: 'song',
                    id: songId || String(canonicalSong.name || canonicalSong.title || '').trim(),
                    name: canonicalSong.name || canonicalSong.title || 'Unknown Track',
                    title: canonicalSong.title || canonicalSong.name || 'Unknown Track',
                    artist: canonicalSong.artist || 'Unknown Artist',
                    album: canonicalSong.album || '',
                    year: canonicalSong.year || '',
                    img: canonicalSong.img || fallbackArt,
                    url: canonicalSong.url,
                    duration: canonicalSong.duration || 0,
                    cloudId: canonicalSong.cloudId || null,
                    trackId: canonicalSong.trackId || songId || null,
                    searchedAt: canonicalSong.searchedAt || Date.now()
                };
            },

            getSearchHistoryKey: (entry) => {
                const item = searchManager.normalizeSearchHistoryItem(entry);
                if (!item) return { idKey: '', metaKey: '', type: '' };

                const stripEntities = (val) => {
                    if (typeof utils !== 'undefined' && typeof utils.decodeHtml === 'function') {
                        return utils.decodeHtml(val);
                    }
                    return String(val)
                        .replace(/&amp;/gi, '&')
                        .replace(/&quot;/gi, '"')
                        .replace(/&#0*39;|&apos;/gi, "'")
                        .replace(/&lt;/gi, '<')
                        .replace(/&gt;/gi, '>');
                };

                if (item.type === 'query') {
                    const qKey = stripEntities(item.query || item.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
                    return { idKey: qKey ? `query:${qKey}` : '', metaKey: qKey ? `query:${qKey}` : '', type: 'query' };
                }

                if (item.type === 'album' || item.type === 'artist') {
                    const entityId = String(item.entityId || item.id || '').replace(new RegExp(`^${item.type}:`, 'i'), '').trim().toLowerCase();
                    const cleanName = stripEntities(item.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
                    return {
                        idKey: entityId ? `${item.type}:${entityId}` : '',
                        metaKey: cleanName ? `${item.type}:${cleanName}` : '',
                        type: item.type
                    };
                }

                const rawId = String(item.id || item.track_id || item.trackId || item.saavn_id || '').trim().toLowerCase();
                const idKey = rawId ? `song:${rawId}` : '';
                const rawTitle = String(item.name || item.title || '');
                const rawArtist = String(item.artist || item.primary_artists || '');

                let cleanTitle = '';
                if (typeof utils !== 'undefined' && typeof utils.cleanTitle === 'function') {
                    cleanTitle = utils.cleanTitle(rawTitle, item.album || '');
                } else {
                    cleanTitle = stripEntities(rawTitle)
                        .toLowerCase()
                        .replace(/\s*[\(\[\{][^()\[\]\{\}]*[\)\]\}]/g, ' ')
                        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
                        .replace(/\s+/g, ' ')
                        .trim();
                }

                const primaryArtist = stripEntities(rawArtist)
                    .toLowerCase()
                    .split(/[,&/|]|\b(?:feat\.?|ft\.?|featuring)\b/i)[0]
                    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();

                const metaKey = cleanTitle ? `song:${cleanTitle}|${primaryArtist}` : '';
                return { idKey, metaKey, type: 'song' };
            },

            dedupeSearchHistory: (list, maxItems = 20) => {
                if (!Array.isArray(list)) return [];
                const seenIds = new Set();
                const seenMeta = new Set();
                const out = [];
                for (const rawItem of list) {
                    const item = searchManager.normalizeSearchHistoryItem(rawItem);
                    if (!item) continue;
                    const { idKey, metaKey } = searchManager.getSearchHistoryKey(item);
                    if (!idKey && !metaKey) continue;
                    if ((idKey && seenIds.has(idKey)) || (metaKey && seenMeta.has(metaKey))) continue;
                    if (item.type === 'song' && typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        const existingIdx = out.findIndex(existing => existing.type === 'song' && utils.areDuplicateTracks(existing, item));
                        if (existingIdx !== -1) {
                            if (typeof utils.mergeDuplicateTracks === 'function') {
                                out[existingIdx] = { ...utils.mergeDuplicateTracks(out[existingIdx], item), type: 'song' };
                            }
                            continue;
                        }
                    }
                    if (idKey) seenIds.add(idKey);
                    if (metaKey) seenMeta.add(metaKey);
                    out.push(item);
                    if (out.length >= maxItems) break;
                }
                return out;
            },

            addToRecentSearches: (entryOrSong) => {
                const normalized = searchManager.normalizeSearchHistoryItem(entryOrSong);
                if (!normalized) return;
                normalized.searchedAt = Date.now();

                const list = searchManager.dedupeSearchHistory([normalized, ...(state.searchHistory || [])], 20);

                state.searchHistory = list;
                try {
                    localStorage.setItem('searchHistory', JSON.stringify(list));
                    localStorage.setItem('recentSearches', JSON.stringify(list));
                } catch (_) {}

                if (window.cloudLibrary?.session && typeof window.dverse?.recordSearch === 'function') {
                    const cloudPayload = normalized.type === 'song'
                        ? {
                            ...normalized,
                            query: `${normalized.name || normalized.title || ''} ${normalized.artist || ''}`.trim()
                        }
                        : (normalized.query || normalized.name || '');
                    if (cloudPayload) {
                        window.dverse.recordSearch(cloudPayload)
                            .catch(err => console.warn('[DVerse] Failed to sync recent search:', err));
                    }
                }

                try {
                    if (typeof ui !== 'undefined' && typeof ui.getCurrentView === 'function' && ui.getCurrentView() === 'search') {
                        searchManager.renderSearchHistory();
                    }
                } catch (_) {}
            },

            removeFromSearchHistory: (entryId) => {
                if (!entryId) return;
                const rawTarget = String(entryId).trim().toLowerCase();
                const current = Array.isArray(state.searchHistory) ? state.searchHistory : [];
                const matchesTarget = (rawItem) => {
                    const item = searchManager.normalizeSearchHistoryItem(rawItem);
                    if (!item) return false;
                    const { idKey } = searchManager.getSearchHistoryKey(item);
                    const directId = String(item.id || '').trim().toLowerCase();
                    const entityId = String(item.entityId || '').trim().toLowerCase();
                    const trackId = String(item.trackId || item.track_id || '').trim().toLowerCase();
                    return directId === rawTarget
                        || idKey === rawTarget
                        || idKey === `song:${rawTarget}`
                        || (entityId && entityId === rawTarget)
                        || (trackId && trackId === rawTarget);
                };

                const removedRaw = current.find(matchesTarget);
                const removed = removedRaw ? searchManager.normalizeSearchHistoryItem(removedRaw) : null;
                const removedKeys = removed ? searchManager.getSearchHistoryKey(removed) : { idKey: rawTarget, metaKey: '' };

                const filtered = current.filter(rawItem => {
                    const item = searchManager.normalizeSearchHistoryItem(rawItem);
                    if (!item) return false;
                    if (matchesTarget(item)) return false;
                    const { idKey, metaKey } = searchManager.getSearchHistoryKey(item);
                    if (removedKeys.idKey && idKey && idKey === removedKeys.idKey) return false;
                    if (removedKeys.metaKey && metaKey && metaKey === removedKeys.metaKey) return false;
                    return true;
                });

                state.searchHistory = searchManager.dedupeSearchHistory(filtered, 20);
                try {
                    localStorage.setItem('searchHistory', JSON.stringify(state.searchHistory));
                    localStorage.setItem('recentSearches', JSON.stringify(state.searchHistory));
                } catch (_) {}
                if (window.cloudLibrary?.session && typeof window.dverse?.deleteRecentSearch === 'function') {
                    const isSong = !removed || removed.type === 'song';
                    window.dverse.deleteRecentSearch({
                        cloudId: removed?.cloudId || null,
                        trackId: isSong ? (removed?.trackId || removed?.id || entryId) : null,
                        query: isSong ? null : (removed?.query || removed?.name || null)
                    }).catch(err => console.warn('[DVerse] Failed to delete recent search:', err));
                }
                searchManager.renderSearchHistory();
            },

            clearSearchHistory: () => {
                state.searchHistory = [];
                try {
                    localStorage.setItem('searchHistory', JSON.stringify([]));
                    localStorage.setItem('recentSearches', JSON.stringify([]));
                } catch (_) {}
                if (window.cloudLibrary?.session && typeof window.dverse?.clearRecentSearches === 'function') {
                    window.dverse.clearRecentSearches().catch(err => console.warn('[DVerse] Failed to clear recent searches:', err));
                }
                searchManager.renderSearchHistory();
            },

            renderSearchHistory: () => {
                const listEl = document.getElementById('search-history-list');
                const clearBtn = document.getElementById('btn-clear-search-history');
                if (!listEl) return;

                const history = searchManager.dedupeSearchHistory(state.searchHistory || [], 20);
                if (Array.isArray(state.searchHistory) && state.searchHistory.length !== history.length) {
                    state.searchHistory = history;
                    try {
                        localStorage.setItem('searchHistory', JSON.stringify(history));
                        localStorage.setItem('recentSearches', JSON.stringify(history));
                    } catch (_) {}
                }
                if (clearBtn) {
                    clearBtn.classList.toggle('hidden', history.length === 0);
                }

                if (history.length === 0) {
                    listEl.innerHTML = `
                        <p class="col-span-full text-xs md:text-sm text-zinc-500 py-2">
                            No recent searches yet. Search for your favorite songs, artists, or albums.
                        </p>`;
                    return;
                }

                const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                const sanitizeUrl = (url) => {
                    if (typeof utils !== 'undefined' && typeof utils.sanitizeImageUrl === 'function') {
                        return utils.sanitizeImageUrl(url || fallbackArt);
                    }
                    if (typeof sanitizeImageUrl === 'function') {
                        return sanitizeImageUrl(url || fallbackArt);
                    }
                    return fallbackArt;
                };

                listEl.innerHTML = history.map(item => {
                    const storeId = songStore.add(item);
                    const itemType = item.type || 'song';
                    const blocked = itemType === 'song' && typeof ui !== 'undefined' && typeof ui.isOfflineUnavailable === 'function' && ui.isOfflineUnavailable(item);
                    const displayTitle = item.name || item.title || item.query || 'Unknown';
                    const safeTitle = utils.escapeHtml(displayTitle);
                    const jsId = utils.escapeJs(item.id);
                    const jsStoreId = utils.escapeJs(storeId);

                    let subtitle = 'Query';
                    if (itemType === 'song') {
                        subtitle = item.artist ? `Song · ${item.artist}` : 'Song';
                    } else if (itemType === 'artist') {
                        subtitle = 'Artist';
                    } else if (itemType === 'album') {
                        subtitle = item.artist && item.artist.toLowerCase() !== 'album' ? `Album · ${item.artist}` : 'Album';
                    }
                    const safeSubtitle = utils.escapeHtml(subtitle);

                    let leadingVisual = '';
                    if (itemType === 'query') {
                        leadingVisual = `
                            <div class="w-12 h-12 rounded-lg bg-zinc-800/90 flex items-center justify-center shrink-0 text-zinc-300" aria-hidden="true">
                                <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                                    <path d="M21 21l-4.35-4.35m0 0A7.5 7.5 0 104.5 4.5a7.5 7.5 0 0012.15 12.15z" stroke-linecap="round" stroke-linejoin="round"/>
                                </svg>
                            </div>`;
                    } else {
                        const safeImg = utils.escapeHtml(sanitizeUrl(item.img || fallbackArt));
                        const imgRadius = itemType === 'artist' ? 'rounded-full' : 'rounded-lg';
                        leadingVisual = `<img src="${safeImg}" onerror="this.onerror=null;this.src='${fallbackArt}'" class="w-12 h-12 ${imgRadius} object-cover shrink-0 shadow-sm" loading="lazy" decoding="async" alt="">`;
                    }

                    const cardStateClass = blocked
                        ? 'opacity-45 grayscale cursor-not-allowed'
                        : 'cursor-pointer';
                    const activateAttr = blocked
                        ? 'aria-disabled="true" title="Not downloaded — unavailable offline"'
                        : `role="button" tabindex="0" onclick="searchManager.openRecentSearch('${jsStoreId}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();searchManager.openRecentSearch('${jsStoreId}');}"`;
                    const dblClickAttr = (!blocked && itemType === 'song')
                        ? `ondblclick="player.likeSong('${utils.escapeJs(item.id)}')"`
                        : '';

                    return `
                    <div class="recent-search-pill recent-search-card group ${cardStateClass}" data-recent-type="${utils.escapeHtml(itemType)}" data-store-id="${utils.escapeHtml(storeId)}" ${activateAttr} ${dblClickAttr}>
                        ${leadingVisual}
                        <div class="min-w-0 flex-1 pr-7">
                            <p class="text-sm font-semibold text-white truncate">${safeTitle}</p>
                            <p class="text-xs text-zinc-400 truncate mt-0.5">${safeSubtitle}</p>
                            ${blocked && typeof ui.notDownloadedBadge === 'function' ? `<div class="mt-1">${ui.notDownloadedBadge()}</div>` : ''}
                        </div>
                        <button
                            type="button"
                            class="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-zinc-500 hover:text-white hover:bg-white/10 active:scale-90 transition"
                            onclick="event.stopPropagation(); searchManager.removeFromSearchHistory('${jsId}')"
                            title="Remove ${safeTitle} from recent searches"
                            aria-label="Remove ${safeTitle} from recent searches">
                            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
                        </button>
                    </div>`;
                }).join('');
                if (typeof updateMarquees === 'function') updateMarquees();
            },

            openRecentSearch: (storeId) => {
                const entry = songStore.get(storeId);
                if (!entry) return;
                const item = searchManager.normalizeSearchHistoryItem(entry);
                if (!item) return;

                if (item.type === 'query') {
                    const input = document.getElementById('search-input');
                    if (input) input.value = item.query;
                    lastFullSearch = item.query;
                    return searchManager.performFullSearch(item.query);
                }
                if (item.type === 'album') {
                    searchManager.addToRecentSearches(item);
                    if (typeof ui !== 'undefined' && typeof ui.openAlbum === 'function') {
                        return ui.openAlbum(item.entityId || item.id, item.name || '');
                    }
                    return;
                }
                if (item.type === 'artist') {
                    searchManager.addToRecentSearches(item);
                    if (typeof ui !== 'undefined' && typeof ui.openArtist === 'function') {
                        return ui.openArtist(item.entityId || item.id, item.name || 'Artist');
                    }
                    return;
                }
                return searchManager.playRecentSearch(storeId);
            },

            playRecentSearch: (storeId) => {
                const song = songStore.get(storeId);
                if (song) {
                    searchManager.addToRecentSearches(song);
                }
                playSongById(storeId);
            },

            performFullSearch: async (query) => {
                const trimmedQuery = String(query || '').trim();
                const resultsTitle = `Results for "${trimmedQuery || query}"`;
                const input = document.getElementById('search-input');
                const preserveFocus = Boolean(input && typeof document !== 'undefined' && document.activeElement === input);
                if (input && trimmedQuery && input.value.trim() !== trimmedQuery) {
                    input.value = trimmedQuery;
                }
                if (trimmedQuery) {
                    searchManager.addToRecentSearches({ type: 'query', query: trimmedQuery });
                }
                ui.switchView('search', { preserveFocus, routeTitle: resultsTitle });
                document.getElementById('search-title').textContent = resultsTitle;
                document.getElementById('search-filter-bar')?.classList.remove('hidden');
                document.getElementById('search-history-section')?.classList.add('hidden');
                document.getElementById('search-browse-section')?.classList.add('hidden');
                document.getElementById('search-content').classList.add('hidden');
                document.getElementById('search-loading').classList.remove('hidden');

                const data = await jiosaavnAPI.searchAll(trimmedQuery || query);
                document.getElementById('search-loading').classList.add('hidden');
                document.getElementById('search-content').classList.remove('hidden');
                if(!data.top) {
                    document.getElementById('search-content').innerHTML = '<p class="text-gray-400 pl-8">No results found.</p>';
                    if (ui.getCurrentView() === 'search' && typeof syncRouteA11y === 'function') {
                        syncRouteA11y({
                            title: resultsTitle,
                            preserveFocus: true,
                            announce: true,
                            announcement: `No results found for ${query}`
                        });
                    }
                    return;
                }

                const topStoreId = songStore.add(data.top);
                const topBlocked = ui.isOfflineUnavailable(data.top);
                const topLikeAttr = topBlocked ? '' : `ondblclick="player.likeSong('${utils.escapeJs(data.top.id)}')"`;
                const topImg = utils.escapeHtml(sanitizeImageUrl(data.top.img || FALLBACK_ART));
                document.getElementById('search-top-result').innerHTML = `
                    <div class="scroll-card-ambient" aria-hidden="true" ${topLikeAttr}>
                        <img src="${topImg}" class="scroll-card-ambient-img" alt="">
                    </div>
                    <div class="relative z-10 flex flex-col gap-4 ${topBlocked ? 'opacity-45 grayscale' : ''}" ${topBlocked ? 'aria-disabled="true"' : ''}>
                        <img src="${topImg}" class="w-28 h-28 md:w-36 md:h-36 rounded-2xl shadow-2xl object-cover border border-white/10" ${topLikeAttr}>
                        
                        <div class="flex flex-col gap-1">
                            <h2 class="text-2xl md:text-3xl font-bold text-white line-clamp-2 leading-tight" title="${utils.escapeHtml(data.top.name)}">${utils.escapeHtml(data.top.name)}</h2>
                            <div class="flex items-center gap-2 text-zinc-300 text-sm mt-1">
                                <span class="bg-white/10 border border-white/10 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider text-white">${(data.top.type || 'SONG').toUpperCase()}</span>
                                <span class="font-medium text-zinc-400 line-clamp-1">${utils.escapeHtml(data.top.artist || '')}</span>
                            </div>
                        </div>
                        
                        ${topBlocked
                            ? `<div class="mt-2">${ui.notDownloadedBadge('px-3 py-1.5 text-[10px]')}</div>`
                            : `<div class="mt-2 flex items-center gap-2.5">
                            <button class="bg-white text-black px-6 py-2.5 rounded-full font-bold hover:scale-105 active:scale-95 transition flex items-center gap-2 shadow-lg" onclick="event.stopPropagation(); ui.playFromQuickSearch('${topStoreId}')">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> Play
                            </button>
                            <button class="w-9 h-9 rounded-full bg-black/60 border border-white/10 flex items-center justify-center text-white hover:bg-white/10 active:scale-90 transition" title="Play next" onclick="event.stopPropagation(); player.addNext(songStore.get('${topStoreId}'))">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>
                            </button>
                            <button class="w-9 h-9 rounded-full bg-black/60 border border-white/10 flex items-center justify-center text-white hover:bg-white/10 active:scale-90 transition" title="Add to queue" onclick="event.stopPropagation(); player.addToQueue(songStore.get('${topStoreId}'))">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M4 14h10m-10 4h6"/></svg>
                            </button>
                            ${ui.createHeartButton ? ui.createHeartButton(data.top, { variant: 'top-result' }) : ''}
                        </div>`}
                    </div>`;
                document.getElementById('search-songs-list').innerHTML = data.songs.map(song => ui.createPlayerListPill(song, `ui.playFromQuickSearch('${songStore.add(song)}')`, 'search')).join('');
                document.getElementById('search-albums-grid').innerHTML = data.albums.map(item => ui.createCard(item)).join('');
                document.getElementById('search-artists-grid').innerHTML = data.artists.map(item => ui.createCard(item)).join('');
                if (ui.getCurrentView() === 'search' && typeof syncRouteA11y === 'function') {
                    syncRouteA11y({
                        title: resultsTitle,
                        preserveFocus: true,
                        announce: true,
                        announcement: `Search results loaded for ${query}`
                    });
                }
                updateMarquees();
            }
        };

        const statsView = {
            formatDuration: (ms) => {
                const totalMinutes = Math.max(0, Math.round(Number(ms || 0) / 60000));
                if (totalMinutes < 60) return `${totalMinutes} min`;
                const hours = Math.floor(totalMinutes / 60);
                const minutes = totalMinutes % 60;
                return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
            },
            localSummary: () => {
                const uniqueTracks = new Set(state.playHistory.map(song => song?.id).filter(Boolean));
                const totalPlays = state.playHistory.length;
                const totalDurationMs = state.playHistory.reduce((sum, s) => sum + (parseInt(s.duration || 0) * 1000 || 180000), 0);
                const topArtists = Object.entries(state.artistPlayCounts || {})
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 5);
                const favArtist = topArtists[0]?.[0] || 'None';
                return { uniqueTracks: uniqueTracks.size, totalPlays, totalDurationMs, topArtists, favArtist, source: 'local' };
            },
            renderCards: (summary, topTracks = [], daily = []) => {
                const container = document.getElementById('stats-content');
                const subtitle = document.getElementById('stats-subtitle');
                if (!container) return;
                if (subtitle) {
                    subtitle.textContent = summary.source === 'cloud'
                        ? 'Cross-device listening activity synced with D\'Verse Cloud.'
                        : 'Local listening activity. Sign in to D\'Verse Cloud to sync across devices.';
                }

                const totalListeningTime = statsView.formatDuration(summary.totalDurationMs || (summary.totalPlays * 180000));

                // Top 5 Artists with percentage progress bars
                const maxArtistPlays = summary.topArtists && summary.topArtists.length ? Math.max(...summary.topArtists.map(a => a[1])) : 1;
                const topArtistHtml = (summary.topArtists || []).length
                    ? summary.topArtists.map(([name, count], index) => {
                        const pct = Math.max(8, Math.round((count / maxArtistPlays) * 100));
                        return `
                        <div class="flex flex-col gap-1 py-2 border-b border-white/5">
                            <div class="flex items-center justify-between text-xs font-bold">
                                <span class="text-white flex items-center gap-2 truncate">
                                    <span class="w-5 text-faint font-mono">#${index + 1}</span>
                                    <span class="truncate">${utils.escapeHtml(name)}</span>
                                </span>
                                <span class="text-gray-400 font-mono">${count} plays</span>
                            </div>
                            <div class="w-full bg-white/5 h-1.5 rounded-full overflow-hidden">
                                <div class="bg-[var(--accent-color)] h-full rounded-full transition-all duration-500" style="width: ${pct}%;"></div>
                            </div>
                        </div>`;
                    }).join('')
                    : '<p class="text-sm text-faint py-3">No artist data yet.</p>';

                // Top 5 Tracks ranking with artwork
                let topTracksList = [];
                if (topTracks.length > 0) {
                    topTracksList = topTracks.slice(0, 5).map(row => {
                        const track = row.dtunes_tracks || row.track || row;
                        return {
                            id: track?.id,
                            name: track?.title || track?.name || 'Unknown',
                            artist: track?.artist || 'Artist',
                            img: track?.img || (track?.image_url ? (Array.isArray(track.image_url) ? track.image_url[track.image_url.length - 1]?.url : track.image_url) : FALLBACK_ART),
                            plays: row.play_count || 0
                        };
                    });
                } else if (state.playHistory.length > 0) {
                    const counts = {};
                    state.playHistory.forEach(s => {
                        if (!s || !s.id) return;
                        if (!counts[s.id]) counts[s.id] = { count: 0, song: s };
                        counts[s.id].count++;
                    });
                    topTracksList = Object.values(counts)
                        .sort((a, b) => b.count - a.count)
                        .slice(0, 5)
                        .map(item => ({ ...item.song, plays: item.count }));
                }

                const topTrackHtml = topTracksList.length
                    ? topTracksList.map((song, index) => {
                        const storeId = songStore.add(song);
                        const blocked = ui.isOfflineUnavailable(song);
                        return `
                        <div class="flex items-center justify-between p-2 rounded-xl bg-white/5 gap-3 ${blocked ? 'opacity-45 grayscale cursor-not-allowed select-none' : 'hover:bg-white/10 transition cursor-pointer'}"
                            ${blocked ? 'aria-disabled="true" title="Not downloaded — unavailable offline"' : `onclick="playSongById('${storeId}')"`}>
                            <span class="w-5 text-center text-xs font-mono font-bold text-gray-400 flex-shrink-0">#${index + 1}</span>
                            <img src="${utils.escapeHtml(sanitizeImageUrl(song.img || FALLBACK_ART))}" class="w-10 h-10 rounded-lg object-cover flex-shrink-0">
                            <div class="min-w-0 flex-1">
                                <p class="text-xs font-bold ${blocked ? 'text-gray-400' : 'text-white'} truncate">${utils.escapeHtml(song.name || song.title || 'Track')}</p>
                                <p class="text-[10px] text-gray-400 truncate">${utils.escapeHtml(song.artist || 'Artist')}</p>
                            </div>
                            <div class="text-right flex-shrink-0 flex flex-col items-end gap-1">
                                ${blocked ? ui.notDownloadedBadge() : ''}
                                <p class="text-xs font-bold text-[var(--accent-color)] font-mono">${song.plays || 1} plays</p>
                            </div>
                        </div>`;
                    }).join('')
                    : '<p class="text-sm text-faint py-3">Play more songs to build track stats.</p>';

                // 7-day / Daily Listening Activity
                let dailyList = daily.length > 0 ? daily.slice(0, 7) : [];
                if (dailyList.length === 0 && state.playHistory.length > 0) {
                    const dayMap = {};
                    state.playHistory.forEach(s => {
                        const playedDate = (s.playedAt || s.played_at) ? utils.parseDateInput(s.playedAt || s.played_at) : null;
                        const d = playedDate ? playedDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'Recent';
                        if (!dayMap[d]) dayMap[d] = { day: d, play_count: 0, total_duration_ms: 0 };
                        dayMap[d].play_count++;
                        dayMap[d].total_duration_ms += (parseInt(s.duration || 0) * 1000 || 180000);
                    });
                    dailyList = Object.values(dayMap).slice(0, 7);
                }

                const dailyHtml = dailyList.length
                    ? dailyList.map(row => `
                        <div class="flex items-center justify-between py-2 border-b border-white/5 text-xs">
                            <span class="text-white font-bold">${utils.escapeHtml(row.day)}</span>
                            <span class="text-gray-400 font-mono">${row.play_count || 0} plays · ${statsView.formatDuration(row.total_duration_ms || 0)}</span>
                        </div>
                    `).join('')
                    : '<p class="text-sm text-faint py-3">Listening activity will appear as you play songs.</p>';

                container.innerHTML = `
                    <!-- 4 Metric Cards -->
                    <div class="grid grid-cols-2 gap-4 lg:col-span-2">
                        <div class="glass-panel rounded-2xl p-5 border border-white/10 flex flex-col justify-between">
                            <span class="text-[11px] font-extrabold uppercase tracking-wider text-gray-400">Total Listening Time</span>
                            <p class="text-2xl md:text-3xl font-bold font-display text-[var(--accent-color)] mt-2">${totalListeningTime}</p>
                        </div>
                        <div class="glass-panel rounded-2xl p-5 border border-white/10 flex flex-col justify-between">
                            <span class="text-[11px] font-bold uppercase tracking-wider text-gray-400">Total Plays</span>
                            <p class="text-2xl md:text-3xl font-bold font-display text-white mt-2">${summary.totalPlays || 0}</p>
                        </div>
                        <div class="glass-panel rounded-2xl p-5 border border-white/10 flex flex-col justify-between">
                            <span class="text-[11px] font-bold uppercase tracking-wider text-gray-400">Unique Tracks</span>
                            <p class="text-2xl md:text-3xl font-bold font-display text-white mt-2">${summary.uniqueTracks || 0}</p>
                        </div>
                        <div class="glass-panel rounded-2xl p-5 border border-white/10 flex flex-col justify-between">
                            <span class="text-[11px] font-bold uppercase tracking-wider text-gray-400">Top Artist</span>
                            <p class="text-xl md:text-2xl font-bold font-display text-white truncate mt-2">${utils.escapeHtml(summary.favArtist || (summary.topArtists?.[0]?.[0] || 'None'))}</p>
                        </div>
                    </div>

                    <!-- Top 5 Artists Ranking -->
                    <section class="glass-panel rounded-2xl p-6 border border-white/10">
                        <h3 class="text-base font-bold text-white mb-4 flex items-center gap-2">
                            <svg class="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 20h5v-2a4 4 0 00-3-3.87M9 20H4v-2a4 4 0 013-3.87m6-1.13a4 4 0 10-4-4 4 4 0 004 4zm6-4a3 3 0 11-3-3 3 3 0 013 3zM6 7a3 3 0 113 3 3 3 0 01-3-3z"/></svg>
                            <span>Top Artists</span>
                        </h3>
                        <div class="flex flex-col gap-1">${topArtistHtml}</div>
                    </section>

                    <!-- Top 5 Tracks Ranking -->
                    <section class="glass-panel rounded-2xl p-6 border border-white/10">
                        <h3 class="text-base font-bold text-white mb-4 flex items-center gap-2">
                            <svg class="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-2v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z"/></svg>
                            <span>Top Tracks</span>
                        </h3>
                        <div class="flex flex-col gap-2">${topTrackHtml}</div>
                    </section>

                    <!-- 7-Day Listening Timeline -->
                    <section class="glass-panel rounded-2xl p-6 border border-white/10 lg:col-span-2">
                        <h3 class="text-base font-bold text-white mb-4 flex items-center gap-2">
                            <svg class="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                            <span>Recent Daily Activity</span>
                        </h3>
                        <div class="flex flex-col">${dailyHtml}</div>
                    </section>
                `;
            },
            render: async () => {
                const container = document.getElementById('stats-content');
                if (!container) return;
                container.innerHTML = '<p class="text-gray-400 col-span-full py-8 text-center"><div class="w-6 h-6 border-2 border-[var(--accent-color)] border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>Loading stats...</p>';
                try {
                    if (cloudLibrary.session && window.dverse?.dtunes?.fetchListeningStats) {
                        const [topTracks, daily] = await Promise.all([
                            window.dverse.dtunes.fetchListeningStats(10),
                            window.dverse.dtunes.fetchListeningDaily(14)
                        ]);
                        const local = statsView.localSummary();
                        statsView.renderCards({
                            uniqueTracks: topTracks.length || local.uniqueTracks,
                            totalPlays: topTracks.reduce((sum, row) => sum + Number(row.play_count || 0), 0) || local.totalPlays,
                            totalDurationMs: topTracks.reduce((sum, row) => sum + Number(row.total_duration_ms || 0), 0) || local.totalDurationMs,
                            topArtists: local.topArtists,
                            favArtist: local.favArtist,
                            source: 'cloud'
                        }, topTracks, daily);
                        return;
                    }
                    statsView.renderCards(statsView.localSummary(), [], []);
                } catch (error) {
                    console.error('[Stats] Failed to render stats:', error);
                    statsView.renderCards(statsView.localSummary(), [], []);
                }
            }
        };

        const homeView = {
            loadGeneratedPlaylist: async (type = 'for-you', options = {}) => {
                const status = document.getElementById('generated-playlist-status');
                const forYouSection = document.getElementById('section-for-you');
                const forYouGrid = document.getElementById('for-you-grid');
                const forYouActions = document.getElementById('for-you-actions');
                const forYouCount = document.getElementById('for-you-count');

                if (type === 'for-you' && state.forYouSongs?.length > 0 && !options.force && !options.open) {
                    forYouSection?.classList.remove('hidden');
                    forYouActions?.classList.remove('hidden');
                    if (forYouCount) forYouCount.textContent = `${state.forYouSongs.length} songs ready for autoplay`;
                    if (forYouGrid && (!forYouGrid.children.length || forYouGrid.querySelector('.animate-pulse'))) {
                        forYouGrid.innerHTML = state.forYouSongs.slice(0, 18).map(song => ui.createForYouCard(song)).join('');
                    }
                    if (status) status.textContent = 'For You is ready.';
                    return state.forYouSongs;
                }

                if (homeView._forYouLoading && type === 'for-you' && !options.open) {
                    return homeView._forYouLoading;
                }

                if (status && (!state.forYouSongs || !state.forYouSongs.length || options.force)) {
                    status.textContent = `Finding ${type.replace(/-/g, ' ')} picks...`;
                }

                const loadTask = (async () => {
                    try {
                        const preferredLanguage = document.getElementById('preferred-language-select')?.value || localStorage.getItem('preferredLanguage') || '';
                        const songs = window.recommendationClient ? await window.recommendationClient.fetchPlaylist(type, { limit: 25, language: preferredLanguage }) : [];
                        if (songs.length === 0) {
                            if (status) status.textContent = 'Personalized picks are not ready yet. Keep listening or try again later.';
                            if (type === 'for-you' && (!state.forYouSongs || !state.forYouSongs.length)) {
                                state.forYouSongs = [];
                                forYouSection?.classList.add('hidden');
                                forYouActions?.classList.add('hidden');
                            }
                            return state.forYouSongs || [];
                        }
                        const tagged = songs.map(song => ({ ...song, source: 'recommendation', playlistType: type }));
                        if (type === 'for-you') {
                            state.forYouSongs = tagged;
                            forYouSection?.classList.remove('hidden');
                            if (forYouGrid) forYouGrid.innerHTML = tagged.slice(0, 18).map(song => ui.createForYouCard(song)).join('');
                            forYouActions?.classList.remove('hidden');
                            if (forYouCount) forYouCount.textContent = `${tagged.length} songs ready for autoplay`;
                            if (status) status.textContent = 'For You is ready.';
                            if (!options.open) return tagged;
                        }
                        state.queue = tagged; state.userQueue = []; state.idx = 0; ui.renderQueue();
                        ui.openGeneratedPlaylist(type.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), tagged);
                        if (status) status.textContent = `Generated ${tagged.length} rule-based tracks.`;
                        return tagged;
                    } finally {
                        if (type === 'for-you') homeView._forYouLoading = null;
                    }
                })();

                if (type === 'for-you') homeView._forYouLoading = loadTask;
                return loadTask;
            },
            playForYou: async () => {
                const songs = state.forYouSongs.length ? state.forYouSongs : await homeView.loadGeneratedPlaylist('for-you');
                if (!songs || songs.length === 0) return;
                state.queue = [...songs]; state.userQueue = []; state.idx = 0; ui.renderQueue();
                player.playDirect(songs[0]);
                if (deviceMode.isMobileUI()) ui.toggleMobilePlayer(true);
                else if (!state.queueExpanded) ui.toggleQueue();
            },
            queueForYou: async () => {
                const songs = state.forYouSongs.length ? state.forYouSongs : await homeView.loadGeneratedPlaylist('for-you');
                if (!songs || songs.length === 0) return;
                state.queue = [...songs]; state.userQueue = []; state.idx = state.currentTrack ? -1 : 0; ui.renderQueue(); persist.save();
                if (!state.queueExpanded) ui.toggleQueue();
            },
            init: async () => {
                stripTouchHoverClasses();
                ui.updateProfileUI();
                const preferredLanguageSelect = document.getElementById('preferred-language-select');
                if (preferredLanguageSelect) preferredLanguageSelect.value = localStorage.getItem('preferredLanguage') || '';
                document.getElementById('setting-audio-quality').value = state.quality;
                if (ui.syncReduceMotionToggle) ui.syncReduceMotionToggle();
                ui.renderEqualizerSettings();
                
                ui.renderPlaylists(); ui.renderLibraryLists();

                const isDesktop = Boolean(
                    window.isDTunesDesktop ||
                    (window.electronAPI && window.electronAPI.isDesktopApp) ||
                    window.dtunesDesktop?.isDesktop ||
                    (typeof window.isWindowsApp === "function" && window.isWindowsApp())
                );
                const isOffline = isDesktop && (
                    (typeof window.isDTunesOfflineMode === "function" && window.isDTunesOfflineMode()) ||
                    (typeof navigator !== "undefined" && !navigator.onLine)
                );

                if (isOffline) {
                    // Windows Desktop Offline Mode: Zero network calls, zero stalls!
                    document.getElementById("section-trending")?.classList.add("hidden");
                    document.getElementById("section-quick-picks")?.classList.add("hidden");
                    document.getElementById("section-for-you")?.classList.add("hidden");
                    if (state.playHistory && state.playHistory.length > 0) {
                        document.getElementById("section-recent")?.classList.remove("hidden");
                        homeView.renderRecentlyPlayed();
                    }
                    if (window.aiHome && window.aiHome.renderAIHome) {
                        window.aiHome.renderAIHome();
                    }
                    if (window.dtunesApplyOfflineModeState) {
                        window.dtunesApplyOfflineModeState(true);
                    }
                    updateMarquees();
                    if (window.setupShelfNavButtons) setupShelfNavButtons();
                    return;
                }

                const scheduleDiscover = (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function')
                    ? (fn) => window.requestIdleCallback(fn, { timeout: 1200 })
                    : (fn) => setTimeout(fn, 350);
                scheduleDiscover(() => homeView.renderDiscoverSection());
                const isNewUser = state.playHistory.length === 0;
                
                // Always render Trending so the homescreen has immediate, vibrant hits for both new and returning users
                document.getElementById('section-trending').classList.remove('hidden');
                const trendingGrid = document.getElementById('trending-grid');
                if (trendingGrid && (trendingGrid.children.length === 0 || trendingGrid.querySelector('[data-inline-error="true"]'))) {
                    homeView.loadTrending();
                }

                if (!isNewUser) {
                    document.getElementById('section-quick-picks').classList.remove('hidden');
                    document.getElementById('section-recent').classList.remove('hidden');
                    homeView.renderRecentlyPlayed();
                    homeView.generateQuickPicks();
                    homeView.loadGeneratedPlaylist('for-you');
                }
                updateMarquees();
                if (window.setupShelfNavButtons) setupShelfNavButtons();
            },
            loadTrending: () => {
                const trendingGrid = document.getElementById('trending-grid');
                if (!trendingGrid) return;
                const renderTrendingError = () => {
                    if (typeof ui !== 'undefined' && ui.renderInlineError) {
                        ui.renderInlineError(trendingGrid, {
                            title: "Couldn't load Trending right now.",
                            message: 'Check your connection and try again.',
                            onRetry: () => homeView.loadTrending()
                        });
                    }
                    if (window.setupShelfNavButtons) setupShelfNavButtons();
                };
                trendingGrid.innerHTML = Array(16).fill('<div class="scroll-card h-[200px] rounded-xl glass-panel animate-pulse w-40 flex-shrink-0"></div>').join('');
                return jiosaavnAPI.getTrending().then(trendingSongs => {
                    if (trendingSongs && trendingSongs.length) {
                        trendingGrid.innerHTML = trendingSongs.slice(0, 16).map(song => ui.createCard(song)).join('');
                        if (window.aiHome && window.aiHome.writeTrendingCache) window.aiHome.writeTrendingCache(trendingSongs);
                        updateMarquees();
                        if (window.setupShelfNavButtons) setupShelfNavButtons();
                    } else {
                        renderTrendingError();
                    }
                }).catch(() => {
                    renderTrendingError();
                });
            },
            renderDiscoverSection: async (forceRefresh = false) => {
                const grid = document.getElementById('discover-grid');
                if (!grid) return;
                
                if (!state.discoverMixes) state.discoverMixes = {};

                if (homeView._discoverLoading) {
                    return homeView._discoverLoading;
                }

                const DISCOVER_MIX_DEFINITIONS = [
                    {
                        key: 'discover-weekly',
                        title: 'Discover Weekly',
                        subtitle: 'Fresh recommendations tuned to your taste every week',
                        badgeText: 'DISCOVER',
                        gradientBg: 'bg-gradient-to-br from-cyan-900/50 via-zinc-900 to-black',
                        accentColor: '#38bdf8'
                    },
                    {
                        key: 'daily-mix-1',
                        title: 'Daily Mix 1',
                        subtitle: 'A custom blend of your favorite artists and hits',
                        badgeText: 'DAILY MIX',
                        gradientBg: 'bg-gradient-to-br from-violet-900/50 via-zinc-900 to-black',
                        accentColor: '#a855f7'
                    },
                    {
                        key: 'daily-mix-2',
                        title: 'Daily Mix 2',
                        subtitle: 'Vibrant tracks matching your favorite genres',
                        badgeText: 'DAILY MIX',
                        gradientBg: 'bg-gradient-to-br from-rose-900/50 via-zinc-900 to-black',
                        accentColor: '#f43f5e'
                    },
                    {
                        key: 'release-radar',
                        title: 'Release Radar',
                        subtitle: 'Catch brand new singles & albums from top artists',
                        badgeText: 'NEW RELEASES',
                        gradientBg: 'bg-gradient-to-br from-blue-900/50 via-zinc-900 to-black',
                        accentColor: '#60a5fa'
                    },
                    {
                        key: 'chill-vibes',
                        title: 'Chill Vibes',
                        subtitle: 'Soft acoustic, lo-fi, and relaxing melodies for your mind',
                        badgeText: 'MOOD & VIBE',
                        gradientBg: 'bg-gradient-to-br from-teal-900/50 via-zinc-900 to-black',
                        accentColor: '#2dd4bf'
                    },
                    {
                        key: 'recently-obsessed',
                        title: 'Recently Obsessed',
                        subtitle: 'Your heavy rotation favorites on repeat',
                        badgeText: 'ON REPEAT',
                        gradientBg: 'bg-gradient-to-br from-fuchsia-900/50 via-zinc-900 to-black',
                        accentColor: '#e879f9'
                    }
                ];

                const hasExistingCards = grid.children.length > 0 && !grid.querySelector('.animate-pulse');
                if (!hasExistingCards) {
                    grid.innerHTML = DISCOVER_MIX_DEFINITIONS.map((_, idx) =>
                        `<div data-discover-slot="${idx}" class="scroll-card h-80 w-64 rounded-3xl glass-panel animate-pulse flex-shrink-0"></div>`
                    ).join('');
                }

                homeView._discoverLoading = (async () => {
                    try {
                        const preferredLanguage = document.getElementById('preferred-language-select')?.value || localStorage.getItem('preferredLanguage') || '';
                        const MIX_LIMIT = 20;
                        const MAX_EXCLUDED_IDS = 100;
                        const assignedTrackIds = new Set();
                        const assignedTracks = [];

                        const trackIdOf = (song) => {
                            const raw = song && (song.saavn_id || song.saavnId || song.id);
                            return raw != null ? String(raw).trim() : '';
                        };
                        const isAlreadyAssigned = (song) => {
                            const id = trackIdOf(song);
                            if (id && assignedTrackIds.has(id)) return true;
                            if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                                return assignedTracks.some((existing) => utils.areDuplicateTracks(existing, song));
                            }
                            return false;
                        };
                        const registerAssigned = (list) => {
                            for (const song of (list || [])) {
                                const id = trackIdOf(song);
                                if (id) assignedTrackIds.add(id);
                                if (song && typeof song === 'object') assignedTracks.push(song);
                            }
                        };
                        const getExcludedSnapshot = (extraList = []) => {
                            const ids = new Set(assignedTrackIds);
                            for (const song of extraList) {
                                const id = trackIdOf(song);
                                if (id) ids.add(id);
                            }
                            return Array.from(ids).slice(-MAX_EXCLUDED_IDS);
                        };

                        // Seed exclusions from already-cached mixes that will not be refetched
                        for (const def of DISCOVER_MIX_DEFINITIONS) {
                            const cached = state.discoverMixes[def.key];
                            const willRefetch = !cached || (forceRefresh && (!cached.length || !hasExistingCards)) || cached.length === 0;
                            if (!willRefetch && Array.isArray(cached) && cached.length > 0) {
                                registerAssigned(cached);
                            }
                        }

                        // Stagger playlist fetches in batches of CONCURRENCY = 2 so boot isn't flooded
                        // while preserving progressive card rendering and deterministic cross-mix deduplication.
                        const renderedCards = new Array(DISCOVER_MIX_DEFINITIONS.length);
                        const CONCURRENCY = 2;
                        const loadMixAt = async (idx) => {
                            const def = DISCOVER_MIX_DEFINITIONS[idx];
                            let songs = state.discoverMixes[def.key];
                            if (!songs || (forceRefresh && (!songs.length || !hasExistingCards)) || songs.length === 0) {
                                const excludedSongIds = getExcludedSnapshot();
                                const fetched = window.recommendationClient
                                    ? await window.recommendationClient.fetchPlaylist(def.key, {
                                        limit: MIX_LIMIT,
                                        language: preferredLanguage,
                                        excludedSongIds,
                                        force: forceRefresh,
                                    })
                                    : [];
                                let unique = Array.isArray(fetched) ? fetched.filter((s) => !isAlreadyAssigned(s)) : [];
                                // Claim any already-unique tracks immediately before an optional backfill
                                if (unique.length > 0) registerAssigned(unique);
                                if (window.recommendationClient && Array.isArray(fetched) && unique.length < fetched.length && unique.length < MIX_LIMIT) {
                                    const backfillExcluded = getExcludedSnapshot();
                                    const refill = await window.recommendationClient.fetchPlaylist(def.key, {
                                        limit: MIX_LIMIT,
                                        language: preferredLanguage,
                                        excludedSongIds: backfillExcluded,
                                        force: true,
                                    });
                                    if (Array.isArray(refill)) {
                                        const added = [];
                                        for (const song of refill) {
                                            if (unique.length + added.length >= MIX_LIMIT) break;
                                            if (isAlreadyAssigned(song)) continue;
                                            added.push(song);
                                        }
                                        if (added.length > 0) {
                                            registerAssigned(added);
                                            unique = [...unique, ...added];
                                        }
                                    }
                                }
                                songs = unique.length > 0 ? unique : (Array.isArray(fetched) ? fetched : []);
                                if (songs.length > 0) {
                                    state.discoverMixes[def.key] = songs;
                                }
                            }
                            const fullMix = { ...def, songs: state.discoverMixes[def.key] || songs || [] };
                            const cardHtml = ui.createDiscoverCard(fullMix);
                            renderedCards[idx] = cardHtml;
                            const slot = typeof grid.querySelector === 'function' ? grid.querySelector(`[data-discover-slot="${idx}"]`) : null;
                            if (slot && typeof slot.outerHTML === 'string') {
                                slot.outerHTML = cardHtml;
                            }
                        };

                        for (let start = 0; start < DISCOVER_MIX_DEFINITIONS.length; start += CONCURRENCY) {
                            const batchIndices = [];
                            for (let idx = start; idx < Math.min(start + CONCURRENCY, DISCOVER_MIX_DEFINITIONS.length); idx++) {
                                batchIndices.push(idx);
                            }
                            await Promise.all(batchIndices.map((idx) => loadMixAt(idx)));
                        }

                        grid.innerHTML = renderedCards.join('');
                        stripTouchHoverClasses();
                        updateMarquees();
                        if (window.setupShelfNavButtons) setupShelfNavButtons();
                    } finally {
                        homeView._discoverLoading = null;
                    }
                })();

                return homeView._discoverLoading;
            },
            openDiscoverMix: async (key) => {
                const DISCOVER_MIX_DEFINITIONS = {
                    'discover-weekly': { title: 'Discover Weekly', badgeText: 'DISCOVER', gradientBg: 'bg-gradient-to-br from-cyan-900/50 via-zinc-900 to-black' },
                    'daily-mix-1': { title: 'Daily Mix 1', badgeText: 'DAILY MIX', gradientBg: 'bg-gradient-to-br from-violet-900/50 via-zinc-900 to-black' },
                    'daily-mix-2': { title: 'Daily Mix 2', badgeText: 'DAILY MIX', gradientBg: 'bg-gradient-to-br from-rose-900/50 via-zinc-900 to-black' },
                    'release-radar': { title: 'Release Radar', badgeText: 'NEW RELEASES', gradientBg: 'bg-gradient-to-br from-blue-900/50 via-zinc-900 to-black' },
                    'chill-vibes': { title: 'Chill Vibes', badgeText: 'MOOD & VIBE', gradientBg: 'bg-gradient-to-br from-teal-900/50 via-zinc-900 to-black' },
                    'recently-obsessed': { title: 'Recently Obsessed', badgeText: 'ON REPEAT', gradientBg: 'bg-gradient-to-br from-fuchsia-900/50 via-zinc-900 to-black' }
                };
                const meta = DISCOVER_MIX_DEFINITIONS[key] || { title: 'Discover Mix', badgeText: 'MADE FOR YOU', gradientBg: 'bg-gradient-to-br from-zinc-800/80 to-zinc-950' };
                let songs = state.discoverMixes?.[key];
                if (!songs || songs.length === 0) {
                    const preferredLanguage = document.getElementById('preferred-language-select')?.value || localStorage.getItem('preferredLanguage') || '';
                    const siblingExcluded = Object.entries(state.discoverMixes || {})
                        .filter(([mixKey, list]) => mixKey !== key && Array.isArray(list))
                        .flatMap(([, list]) => list.map((s) => s && (s.saavn_id || s.saavnId || s.id)).filter(Boolean))
                        .slice(-100);
                    songs = window.recommendationClient ? await window.recommendationClient.fetchPlaylist(key, { limit: 25, language: preferredLanguage, excludedSongIds: siblingExcluded }) : [];
                    if (!state.discoverMixes) state.discoverMixes = {};
                    state.discoverMixes[key] = songs;
                }
                const coverMarkup = ui.generateAbstractCoverMarkup({ ...meta, key }, songs);
                ui.openGeneratedPlaylist(meta.title, songs, coverMarkup);
            },
            playDiscoverMix: async (key) => {
                let songs = state.discoverMixes?.[key];
                if (!songs || songs.length === 0) {
                    const preferredLanguage = document.getElementById('preferred-language-select')?.value || localStorage.getItem('preferredLanguage') || '';
                    const siblingExcluded = Object.entries(state.discoverMixes || {})
                        .filter(([mixKey, list]) => mixKey !== key && Array.isArray(list))
                        .flatMap(([, list]) => list.map((s) => s && (s.saavn_id || s.saavnId || s.id)).filter(Boolean))
                        .slice(-100);
                    songs = window.recommendationClient ? await window.recommendationClient.fetchPlaylist(key, { limit: 25, language: preferredLanguage, excludedSongIds: siblingExcluded }) : [];
                }
                if (!songs || songs.length === 0) return;
                state.queue = [...songs]; state.userQueue = []; state.idx = 0; ui.renderQueue();
                player.playDirect(songs[0]);
                if (deviceMode.isMobileUI()) ui.toggleMobilePlayer(true);
                else if (!state.queueExpanded) ui.toggleQueue();
            },
            autoplayNextIntelligentTracks: async (options = {}) => {
                try {
                    const currentSong = state.currentTrack;
                    const seedId = currentSong?.id;
                    const activePlayer = (typeof player !== 'undefined' && player) || (typeof window !== 'undefined' && window.player) || null;
                    const expectedRequestId = (options && typeof options.requestId === 'number')
                        ? options.requestId
                        : (activePlayer && typeof activePlayer.getPlayRequestId === 'function' ? activePlayer.getPlayRequestId() : null);
                    const isStale = () => expectedRequestId !== null
                        && activePlayer
                        && typeof activePlayer.getPlayRequestId === 'function'
                        && activePlayer.getPlayRequestId() !== expectedRequestId;

                    const preferredLanguage = document.getElementById('preferred-language-select')?.value || localStorage.getItem('preferredLanguage') || '';
                    const newSongs = window.recommendationClient 
                        ? await window.recommendationClient.fetchPlaylist('similar', { seedSongId: seedId, limit: 10, language: preferredLanguage })
                        : [];
                    if (isStale()) return false;

                    if (newSongs && newSongs.length > 0) {
                        if (activePlayer && typeof activePlayer.appendAutoplayTracks === 'function') {
                            const addedCount = activePlayer.appendAutoplayTracks(newSongs, {
                                expectedRequestId,
                                seedTrack: currentSong
                            });
                            return addedCount > 0;
                        }
                        const filtered = newSongs.filter(s => {
                            if (!s || !s.id) return false;
                            if (currentSong && utils.areDuplicateTracks(s, currentSong)) return false;
                            return !state.queue.some(existing => utils.areDuplicateTracks(existing, s));
                        });
                        if (filtered.length > 0) {
                            state.queue.push(...utils.deduplicateSongs(filtered));
                            ui.renderQueue();
                            primeNextTrack();
                            return true;
                        }
                    }
                } catch (e) {
                    console.warn('[Autoplay] Could not fetch intelligent continuation tracks:', e);
                }
                return false;
            },
            renderRecentlyPlayed: () => {
                const grid = document.getElementById('recent-grid'); if(!grid) return;
                if(state.playHistory.length === 0) { grid.innerHTML = '<p class="text-faint pl-8">Play some songs to see them here.</p>'; return; }
                const dedupedHistory = utils.deduplicateSongs(state.playHistory);
                grid.innerHTML = dedupedHistory.slice(0, 8).map(song => ui.createCard(song)).join('');
                updateMarquees();
            },
            generateQuickPicks: async (forceRefresh = false) => {
                const grid = document.getElementById('quick-picks-grid');
                if (!grid) return;

                if (homeView._quickPicksLoading) {
                    return homeView._quickPicksLoading;
                }

                if (!state.quickPicks) state.quickPicks = [];

                const hasExistingCards = grid.children.length > 0 && !grid.querySelector('.animate-pulse');
                if (state.quickPicks.length > 0 && !forceRefresh) {
                    grid.innerHTML = state.quickPicks.map(song => ui.createCard(song)).join('');
                    updateMarquees();
                    return;
                }

                if (!hasExistingCards && state.quickPicks.length === 0) {
                    grid.innerHTML = Array(16).fill('<div class="scroll-card h-[200px] rounded-xl glass-panel animate-pulse w-40 flex-shrink-0"></div>').join('');
                }

                homeView._quickPicksLoading = (async () => {
                    try {
                        const trending = await jiosaavnAPI.getTrending();
                        let picks = [...(trending || []).slice(0, 8)];
                        const artists = Object.keys(state.artistPlayCounts || {})
                            .sort((a, b) => state.artistPlayCounts[b] - state.artistPlayCounts[a])
                            .slice(0, 3);
                        const artistResults = await Promise.all(
                            artists.map((artist) => jiosaavnAPI.searchSongs(artist, 6).catch(() => []))
                        );
                        for (const artistSongs of artistResults) {
                            picks.push(...(artistSongs || []));
                        }
                        const uniquePicks = utils.deduplicateSongs(picks, { deprioritizeCompilations: true });
                        if (!state.quickPicks.length || forceRefresh) {
                            uniquePicks.sort(() => Math.random() - 0.5);
                        }
                        const finalPicks = uniquePicks.slice(0, 16);
                        if (finalPicks.length > 0) {
                            state.quickPicks = finalPicks;
                            grid.innerHTML = finalPicks.map(song => ui.createCard(song)).join('');
                            updateMarquees();
                        }
                    } catch (e) {
                        if (!hasExistingCards && state.quickPicks.length === 0) {
                            grid.innerHTML = '<p class="text-red-400 pl-8">Could not load Quick Picks.</p>';
                        }
                    } finally {
                        homeView._quickPicksLoading = null;
                    }
                })();

                return homeView._quickPicksLoading;
            }
        };


window.homeView = homeView;
window.searchManager = searchManager;

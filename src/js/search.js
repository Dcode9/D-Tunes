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
        
        const searchManager = {
            activeFilter: 'all',
            searchRequestSeq: 0,
            _lastQuery: '',
            _lastResultPresence: null,
            retryLastSearch: () => {
                if (searchManager._lastQuery) {
                    return searchManager.performFullSearch(searchManager._lastQuery);
                }
            },
            setFilter: (filter) => {
                searchManager.activeFilter = filter || 'all';
                document.querySelectorAll('.search-filter-pill').forEach(btn => {
                    btn.classList.toggle('is-active', btn.getAttribute('data-filter') === searchManager.activeFilter);
                });
                const topResultEl = document.getElementById('search-top-result');
                const topSection = typeof topResultEl?.closest === 'function' ? topResultEl.closest('.grid') : null;
                const topResultCol = topResultEl?.parentElement;
                const songsSection = document.getElementById('search-songs-list')?.parentElement;
                const albumsGridEl = document.getElementById('search-albums-grid');
                const albumsSection = typeof albumsGridEl?.closest === 'function' ? albumsGridEl.closest('.mb-12') : null;
                const artistsGridEl = document.getElementById('search-artists-grid');
                const artistsSection = typeof artistsGridEl?.closest === 'function' ? artistsGridEl.closest('.mb-12') : null;
                const playlistsGridEl = document.getElementById('search-playlists-grid');
                const playlistsSection = typeof playlistsGridEl?.closest === 'function' ? playlistsGridEl.closest('.mb-12') : null;
                const presence = searchManager._lastResultPresence;

                if (searchManager.activeFilter === 'all') {
                    const showTop = !presence || presence.hasTop;
                    const showSongs = !presence || presence.hasSongs || presence.hasTop;
                    const showTopGrid = !presence || presence.hasTop || presence.hasSongs;
                    if (topSection) topSection.classList.toggle('hidden', !showTopGrid);
                    if (topResultCol) topResultCol.classList.toggle('hidden', !showTop);
                    if (songsSection) songsSection.classList.toggle('hidden', !showSongs);
                    if (albumsSection) albumsSection.classList.toggle('hidden', Boolean(presence && !presence.hasAlbums));
                    if (artistsSection) artistsSection.classList.toggle('hidden', Boolean(presence && !presence.hasArtists));
                    if (playlistsSection) playlistsSection.classList.toggle('hidden', Boolean(presence && !presence.hasPlaylists));
                } else if (searchManager.activeFilter === 'songs') {
                    if (topSection) topSection.classList.remove('hidden');
                    if (topResultCol) topResultCol.classList.toggle('hidden', Boolean(presence && !presence.hasTop));
                    if (songsSection) songsSection.classList.remove('hidden');
                    if (albumsSection) albumsSection.classList.add('hidden');
                    if (artistsSection) artistsSection.classList.add('hidden');
                    if (playlistsSection) playlistsSection.classList.add('hidden');
                } else if (searchManager.activeFilter === 'albums') {
                    if (topSection) topSection.classList.add('hidden');
                    if (albumsSection) albumsSection.classList.remove('hidden');
                    if (artistsSection) artistsSection.classList.add('hidden');
                    if (playlistsSection) playlistsSection.classList.add('hidden');
                } else if (searchManager.activeFilter === 'artists') {
                    if (topSection) topSection.classList.add('hidden');
                    if (albumsSection) albumsSection.classList.add('hidden');
                    if (artistsSection) artistsSection.classList.remove('hidden');
                    if (playlistsSection) playlistsSection.classList.add('hidden');
                } else if (searchManager.activeFilter === 'playlists') {
                    if (topSection) topSection.classList.add('hidden');
                    if (albumsSection) albumsSection.classList.add('hidden');
                    if (artistsSection) artistsSection.classList.add('hidden');
                    if (playlistsSection) playlistsSection.classList.remove('hidden');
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
                        searchManager.searchRequestSeq++;
                        dropWrapper.classList.remove('active');
                        results.innerHTML = '';
                        if (ui.getCurrentView() === 'search') {
                            searchManager.renderSearchHistory();
                            document.getElementById('search-history-section')?.classList.remove('hidden');
                            document.getElementById('search-content')?.classList.add('hidden');
                            document.getElementById('search-status')?.classList.add('hidden');
                            document.getElementById('search-loading')?.classList.add('hidden');
                            const title = document.getElementById('search-title');
                            if (title) title.textContent = 'Search';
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
            },

            getSearchHistoryKey: (song) => {
                if (!song || typeof song !== 'object') return { idKey: '', metaKey: '' };
                const idKey = String(song.id || song.track_id || song.trackId || song.saavn_id || '').trim().toLowerCase();
                const rawTitle = String(song.name || song.title || '');
                const rawArtist = String(song.artist || song.primary_artists || '');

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

                let cleanTitle = '';
                if (typeof utils !== 'undefined' && typeof utils.cleanTitle === 'function') {
                    cleanTitle = utils.cleanTitle(rawTitle, song.album || '');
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

                const metaKey = cleanTitle ? `${cleanTitle}|${primaryArtist}` : '';
                return { idKey, metaKey };
            },

            dedupeSearchHistory: (list, maxItems = 20) => {
                if (!Array.isArray(list)) return [];
                const seenIds = new Set();
                const seenMeta = new Set();
                const out = [];
                for (const rawItem of list) {
                    if (!rawItem || typeof rawItem !== 'object') continue;
                    const item = (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                        ? utils.applyCanonicalArtwork(rawItem)
                        : rawItem;
                    const { idKey, metaKey } = searchManager.getSearchHistoryKey(item);
                    if (!idKey && !metaKey) continue;
                    if ((idKey && seenIds.has(idKey)) || (metaKey && seenMeta.has(metaKey))) continue;
                    if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        const existingIdx = out.findIndex(existing => utils.areDuplicateTracks(existing, item));
                        if (existingIdx !== -1) {
                            if (typeof utils.mergeDuplicateTracks === 'function') {
                                out[existingIdx] = utils.mergeDuplicateTracks(out[existingIdx], item);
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

            addToRecentSearches: (song) => {
                if (!song || !song.id) return;
                const canonicalSong = (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(song)
                    : song;
                const normalized = {
                    id: canonicalSong.id,
                    name: canonicalSong.name || canonicalSong.title || 'Unknown Track',
                    title: canonicalSong.title || canonicalSong.name || 'Unknown Track',
                    artist: canonicalSong.artist || 'Unknown Artist',
                    album: canonicalSong.album || '',
                    year: canonicalSong.year || '',
                    img: canonicalSong.img || FALLBACK_ART,
                    url: canonicalSong.url,
                    duration: canonicalSong.duration || 0,
                    searchedAt: Date.now()
                };

                const list = searchManager.dedupeSearchHistory([normalized, ...(state.searchHistory || [])], 20);

                state.searchHistory = list;
                localStorage.setItem('searchHistory', JSON.stringify(list));
                localStorage.setItem('recentSearches', JSON.stringify(list));

                if (window.cloudLibrary?.session && typeof window.dverse?.recordSearch === 'function') {
                    window.dverse.recordSearch({
                        ...song,
                        query: `${song.name || song.title || ''} ${song.artist || ''}`.trim()
                    }).catch(err => console.warn('[DVerse] Failed to sync recent search:', err));
                }

                if (ui.getCurrentView() === 'search') {
                    searchManager.renderSearchHistory();
                }
            },

            removeFromSearchHistory: (songId) => {
                if (!songId) return;
                const targetIdKey = String(songId).trim().toLowerCase();
                const current = Array.isArray(state.searchHistory) ? state.searchHistory : [];
                const removed = current.find(item => item && String(item.id || item.track_id || item.trackId || '').trim().toLowerCase() === targetIdKey);
                const removedKeys = removed ? searchManager.getSearchHistoryKey(removed) : { idKey: targetIdKey, metaKey: '' };

                const filtered = current.filter(item => {
                    if (!item) return false;
                    const { idKey, metaKey } = searchManager.getSearchHistoryKey(item);
                    if (idKey && idKey === targetIdKey) return false;
                    if (removedKeys.idKey && idKey && idKey === removedKeys.idKey) return false;
                    if (removedKeys.metaKey && metaKey && metaKey === removedKeys.metaKey) return false;
                    return true;
                });

                state.searchHistory = searchManager.dedupeSearchHistory(filtered, 20);
                localStorage.setItem('searchHistory', JSON.stringify(state.searchHistory));
                localStorage.setItem('recentSearches', JSON.stringify(state.searchHistory));
                if (window.cloudLibrary?.session && typeof window.dverse?.deleteRecentSearch === 'function') {
                    window.dverse.deleteRecentSearch({
                        cloudId: removed?.cloudId || null,
                        trackId: removed?.trackId || removed?.id || songId
                    }).catch(err => console.warn('[DVerse] Failed to delete recent search:', err));
                }
                searchManager.renderSearchHistory();
            },

            clearSearchHistory: () => {
                state.searchHistory = [];
                localStorage.setItem('searchHistory', JSON.stringify([]));
                localStorage.setItem('recentSearches', JSON.stringify([]));
                if (window.cloudLibrary?.session && typeof window.dverse?.clearRecentSearches === 'function') {
                    window.dverse.clearRecentSearches().catch(err => console.warn('[DVerse] Failed to clear recent searches:', err));
                }
                searchManager.renderSearchHistory();
            },

            renderSearchHistory: () => {
                const listEl = document.getElementById('search-history-list');
                const clearBtn = document.getElementById('btn-clear-search-history');
                if (!listEl) return;

                let history = searchManager.dedupeSearchHistory(state.searchHistory || [], 20);
                if (Array.isArray(state.searchHistory) && state.searchHistory.length !== history.length) {
                    state.searchHistory = history;
                    try {
                        localStorage.setItem('searchHistory', JSON.stringify(history));
                        localStorage.setItem('recentSearches', JSON.stringify(history));
                    } catch (_) {}
                }
                if (history.length === 0 && Array.isArray(state.playHistory) && state.playHistory.length > 0) {
                    history = searchManager.dedupeSearchHistory(state.playHistory, 10);
                }
                if (clearBtn) {
                    clearBtn.classList.toggle('hidden', history.length === 0);
                }

                if (history.length === 0) {
                    listEl.innerHTML = `
                        <div class="py-8 text-center text-faint text-sm">
                            No recent searches yet. Search for your favorite songs, artists, or albums.
                        </div>`;
                    return;
                }

                listEl.innerHTML = history.map(song => {
                    const storeId = songStore.add(song);
                    const blocked = ui.isOfflineUnavailable(song);
                    const rowClass = blocked
                        ? 'np-row relative overflow-hidden rounded-full mb-2 group select-none flex-shrink-0 w-full flex items-center'
                        : 'swipe-song np-row relative overflow-hidden rounded-full mb-2 group select-none flex-shrink-0 w-full flex items-center';
                    const cardClass = blocked
                        ? 'recent-search-pill opacity-45 grayscale cursor-not-allowed relative z-10'
                        : 'swipe-song-card recent-search-pill cursor-pointer relative z-10';
                    const playAttr = blocked ? '' : `onclick="searchManager.playRecentSearch('${storeId}')" ondblclick="player.likeSong('${utils.escapeJs(song.id)}')"`;
                    const fallbackArt = typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : 'DTunes.svg';
                    const safeImg = utils.escapeHtml(utils.sanitizeImageUrl ? utils.sanitizeImageUrl(song.img || fallbackArt) : sanitizeImageUrl(song.img || fallbackArt));
                    return `
                    <div class="${rowClass}" data-store-id="${storeId}">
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
                        <div class="${cardClass}" ${playAttr} ${blocked ? 'aria-disabled="true" title="Not downloaded — unavailable offline"' : ''}>
                            <div class="np-art">
                                <img src="${safeImg}" onerror="this.onerror=null;this.src='${fallbackArt}'" class="np-art-img" loading="lazy" decoding="async" alt="">
                            </div>
                            <div class="np-copy">
                                <div class="marquee-container w-full"><div class="np-title marquee-text">${utils.escapeHtml(song.name || song.title || 'Unknown')}</div></div>
                                <div class="marquee-container w-full"><div class="np-artist marquee-text">${utils.escapeHtml(song.artist || 'Unknown')}</div></div>
                            </div>
                            ${blocked ? ui.notDownloadedBadge('ml-1') : ''}
                            <button class="w-9 h-9 flex items-center justify-center text-zinc-400 hover:text-white rounded-full hover:bg-white/10 active:scale-90 transition flex-shrink-0 ml-1" onclick="event.stopPropagation(); searchManager.removeFromSearchHistory('${utils.escapeJs(song.id)}')" title="Remove from recent searches" aria-label="Remove from recent searches">
                                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
                            </button>
                        </div>
                    </div>`;
                }).join('');
                updateMarquees();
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
                if (!trimmedQuery) return;
                const reqId = ++searchManager.searchRequestSeq;
                searchManager._lastQuery = trimmedQuery;
                lastFullSearch = trimmedQuery;

                ui.switchView('search');
                const titleEl = document.getElementById('search-title');
                if (titleEl) titleEl.textContent = `Results for "${trimmedQuery}"`;
                document.getElementById('search-history-section')?.classList.add('hidden');
                document.getElementById('search-content')?.classList.add('hidden');
                document.getElementById('search-status')?.classList.add('hidden');
                document.getElementById('search-loading')?.classList.remove('hidden');

                const data = await jiosaavnAPI.searchAll(trimmedQuery);
                if (reqId !== searchManager.searchRequestSeq) return;

                const loadingEl = document.getElementById('search-loading');
                const statusEl = document.getElementById('search-status');
                const contentEl = document.getElementById('search-content');
                if (loadingEl) loadingEl.classList.add('hidden');

                if (data && data.error) {
                    if (contentEl) contentEl.classList.add('hidden');
                    if (statusEl) {
                        const subtitle = data.error === 'offline'
                            ? "You're offline. Check your connection and try again."
                            : 'Check your connection and try again.';
                        statusEl.innerHTML = `
                            <section class="flex items-center justify-center py-12 md:py-16" data-purpose="search-error-recovery">
                                <div class="w-full max-w-md px-8 py-12 rounded-2xl glass-panel border border-white/10 shadow-2xl flex flex-col items-center text-center">
                                    <div class="w-12 h-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center mb-5 text-zinc-400">
                                        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" viewBox="0 0 24 24">
                                            <line x1="1" x2="23" y1="1" y2="23"></line>
                                            <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"></path>
                                            <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"></path>
                                            <path d="M10.71 5.05A16 16 0 0 1 22.58 9"></path>
                                            <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"></path>
                                            <path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path>
                                            <line x1="12" x2="12.01" y1="20" y2="20"></line>
                                        </svg>
                                    </div>
                                    <h3 class="text-lg font-medium text-white mb-1.5">Couldn't load search results</h3>
                                    <p class="text-sm text-zinc-400 mb-6">${subtitle}</p>
                                    <button type="button" id="search-retry-btn" onclick="searchManager.retryLastSearch()" class="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-white text-black text-xs font-semibold hover:bg-zinc-200 active:scale-95 transition shadow-sm cursor-pointer">
                                        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" viewBox="0 0 24 24">
                                            <polyline points="23 4 23 10 17 10"></polyline>
                                            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
                                        </svg>
                                        Retry
                                    </button>
                                </div>
                            </section>`;
                        statusEl.classList.remove('hidden');
                    }
                    return;
                }

                const songs = Array.isArray(data?.songs) ? data.songs : [];
                const albums = Array.isArray(data?.albums) ? data.albums : [];
                const artists = Array.isArray(data?.artists) ? data.artists : [];
                const playlists = Array.isArray(data?.playlists) ? data.playlists : [];
                const hasTop = Boolean(data?.top);
                const hasAnyResults = hasTop || songs.length > 0 || albums.length > 0 || artists.length > 0 || playlists.length > 0;

                if (!hasAnyResults) {
                    if (contentEl) contentEl.classList.add('hidden');
                    if (statusEl) {
                        statusEl.innerHTML = `
                            <section class="flex items-center justify-center py-12 md:py-16" data-purpose="search-empty-state">
                                <div class="w-full max-w-md px-8 py-12 rounded-2xl glass-panel border border-white/10 shadow-2xl flex flex-col items-center text-center">
                                    <div class="w-12 h-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center mb-5 text-zinc-400">
                                        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" viewBox="0 0 24 24">
                                            <circle cx="11" cy="11" r="8"></circle>
                                            <line x1="21" x2="16.65" y1="21" y2="16.65"></line>
                                        </svg>
                                    </div>
                                    <h3 class="text-lg font-medium text-white mb-1.5">No results found</h3>
                                    <p class="text-sm text-zinc-400">We couldn't find any songs, albums, artists, or playlists for "${utils.escapeHtml(trimmedQuery)}".</p>
                                </div>
                            </section>`;
                        statusEl.classList.remove('hidden');
                    }
                    return;
                }

                if (statusEl) {
                    statusEl.classList.add('hidden');
                    statusEl.innerHTML = '';
                }
                if (contentEl) contentEl.classList.remove('hidden');

                const topResultEl = document.getElementById('search-top-result');
                if (topResultEl) {
                    if (hasTop) {
                        const topStoreId = songStore.add(data.top);
                        const topBlocked = ui.isOfflineUnavailable(data.top);
                        const topLikeAttr = topBlocked ? '' : `ondblclick="player.likeSong('${utils.escapeJs(data.top.id)}')"`;
                        const topImg = utils.escapeHtml(sanitizeImageUrl(data.top.img || FALLBACK_ART));
                        topResultEl.innerHTML = `
                            <div class="scroll-card-ambient" aria-hidden="true" ${topLikeAttr}>
                                <img src="${topImg}" class="scroll-card-ambient-img" alt="">
                            </div>
                            <div class="relative z-10 flex flex-col gap-4 ${topBlocked ? 'opacity-45 grayscale' : ''}" ${topBlocked ? 'aria-disabled="true"' : ''}>
                                <img src="${topImg}" class="w-28 h-28 md:w-36 md:h-36 rounded-2xl shadow-2xl object-cover border border-white/10" ${topLikeAttr}>
                                
                                <div class="flex flex-col gap-1">
                                    <h2 class="text-2xl md:text-3xl font-bold text-white line-clamp-2 leading-tight" title="${utils.escapeHtml(data.top.name)}">${utils.escapeHtml(data.top.name)}</h2>
                                    <div class="flex items-center gap-2 text-zinc-300 text-sm mt-1">
                                        <span class="bg-white/10 border border-white/10 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider text-white">${utils.escapeHtml((data.top.type || 'SONG').toUpperCase())}</span>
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
                    } else {
                        topResultEl.innerHTML = '';
                    }
                }

                const songsListEl = document.getElementById('search-songs-list');
                if (songsListEl) {
                    songsListEl.innerHTML = songs.length > 0
                        ? songs.map(song => ui.createPlayerListPill(song, `ui.playFromQuickSearch('${songStore.add(song)}')`, 'search')).join('')
                        : '<p class="text-zinc-400 text-sm py-4">No songs found.</p>';
                }
                const albumsGridEl = document.getElementById('search-albums-grid');
                if (albumsGridEl) {
                    albumsGridEl.innerHTML = albums.length > 0
                        ? albums.map(item => ui.createCard(item)).join('')
                        : '<p class="text-zinc-400 text-sm px-4 md:px-8 py-4">No albums found.</p>';
                }
                const artistsGridEl = document.getElementById('search-artists-grid');
                if (artistsGridEl) {
                    artistsGridEl.innerHTML = artists.length > 0
                        ? artists.map(item => ui.createCard(item)).join('')
                        : '<p class="text-zinc-400 text-sm px-4 md:px-8 py-4">No artists found.</p>';
                }
                const playlistsGridEl = document.getElementById('search-playlists-grid');
                if (playlistsGridEl) {
                    playlistsGridEl.innerHTML = playlists.length > 0
                        ? playlists.map(item => ui.createCard(item)).join('')
                        : '<p class="text-zinc-400 text-sm px-4 md:px-8 py-4">No playlists found.</p>';
                }

                searchManager._lastResultPresence = {
                    hasTop,
                    hasSongs: songs.length > 0,
                    hasAlbums: albums.length > 0,
                    hasArtists: artists.length > 0,
                    hasPlaylists: playlists.length > 0
                };
                searchManager.setFilter(searchManager.activeFilter);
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
                    grid.innerHTML = DISCOVER_MIX_DEFINITIONS.map(() => 
                        '<div class="scroll-card h-80 w-64 rounded-3xl glass-panel animate-pulse flex-shrink-0"></div>'
                    ).join('');
                }

                homeView._discoverLoading = (async () => {
                    try {
                        const preferredLanguage = document.getElementById('preferred-language-select')?.value || localStorage.getItem('preferredLanguage') || '';

                        // Stagger playlist fetches (concurrency 2) so boot isn't flooded by 6 concurrent heavy calls
                        const renderedCards = new Array(DISCOVER_MIX_DEFINITIONS.length);
                        const CONCURRENCY = 2;
                        let nextIdx = 0;
                        const worker = async () => {
                            while (nextIdx < DISCOVER_MIX_DEFINITIONS.length) {
                                const idx = nextIdx++;
                                const def = DISCOVER_MIX_DEFINITIONS[idx];
                                let songs = state.discoverMixes[def.key];
                                if (!songs || (forceRefresh && (!songs.length || !hasExistingCards)) || songs.length === 0) {
                                    songs = window.recommendationClient ? await window.recommendationClient.fetchPlaylist(def.key, { limit: 20, language: preferredLanguage }) : [];
                                    if (songs && songs.length > 0) {
                                        state.discoverMixes[def.key] = songs;
                                    }
                                }
                                const fullMix = { ...def, songs: state.discoverMixes[def.key] || songs || [] };
                                renderedCards[idx] = ui.createDiscoverCard(fullMix);
                            }
                        };
                        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, DISCOVER_MIX_DEFINITIONS.length) }, () => worker()));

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
                    songs = window.recommendationClient ? await window.recommendationClient.fetchPlaylist(key, { limit: 25, language: preferredLanguage }) : [];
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
                    songs = window.recommendationClient ? await window.recommendationClient.fetchPlaylist(key, { limit: 25, language: preferredLanguage }) : [];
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

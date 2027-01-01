        // ============================================
        // LYRICS ENGINE & REAL-TIME SYNC
        // ============================================
        const LYRICS_USER_SCROLL_COOLDOWN_MS = 3500;

        const lyricsManager = {
            currentLyrics: null,
            activeLineIndex: -1,
            isLoading: false,
            cache: new Map(),
            _fetchToken: 0,
            _surfaces: [],
            _userScrollPausedUntil: new WeakMap(),
            _programmaticScrollUntil: new WeakMap(),
            _scrollRafId: 0,

            _surfaceDefinitions: [
                { key: 'sidebar', contentId: 'sidebar-lyrics-scroll', scrollId: 'sidebar-lyrics-scroll' },
                { key: 'fullscreen', contentId: 'fullscreen-lyrics-scroll', scrollId: 'fullscreen-lyrics-scroll' },
                { key: 'mobile', contentId: 'mobile-lyrics-scroll', scrollId: 'mobile-lyrics-container' }
            ],

            _getSurfaceConfigs: () => {
                if (typeof document === 'undefined') return [];
                const configs = [];

                for (let i = 0; i < lyricsManager._surfaceDefinitions.length; i++) {
                    const def = lyricsManager._surfaceDefinitions[i];
                    const contentEl = document.getElementById(def.contentId);
                    const scrollEl = def.scrollId === def.contentId
                        ? contentEl
                        : (document.getElementById(def.scrollId) || contentEl);
                    if (contentEl || scrollEl) {
                        configs.push({
                            key: def.key,
                            contentEl: contentEl || scrollEl,
                            scrollEl: scrollEl || contentEl
                        });
                    }
                }

                return configs;
            },

            _bindUserScrollListeners: (scrollEl) => {
                if (!scrollEl || typeof scrollEl.addEventListener !== 'function') return;
                if (scrollEl.dataset && scrollEl.dataset.lyricsScrollBound === '1') return;
                if (scrollEl.dataset) scrollEl.dataset.lyricsScrollBound = '1';

                const markUserScroll = () => {
                    lyricsManager._userScrollPausedUntil.set(scrollEl, Date.now() + LYRICS_USER_SCROLL_COOLDOWN_MS);
                };

                scrollEl.addEventListener('wheel', markUserScroll, { passive: true });
                scrollEl.addEventListener('touchstart', markUserScroll, { passive: true });
                scrollEl.addEventListener('touchmove', markUserScroll, { passive: true });
                scrollEl.addEventListener('pointerdown', (e) => {
                    // Tapping a lyric line to seek should not pause auto-scroll
                    if (e && e.target && typeof e.target.closest === 'function' && e.target.closest('.lyric-line')) return;
                    markUserScroll();
                }, { passive: true });
                scrollEl.addEventListener('scroll', () => {
                    const progUntil = lyricsManager._programmaticScrollUntil.get(scrollEl) || 0;
                    if (Date.now() > progUntil) {
                        markUserScroll();
                    }
                }, { passive: true });
            },

            _isSurfaceVisible: (surface) => {
                if (!surface || !surface.scrollEl || !surface.contentEl) return false;
                const { key, scrollEl } = surface;
                if (scrollEl.isConnected === false) return false;

                if (key === 'fullscreen') {
                    const fsPlayer = document.getElementById('fullscreen-player');
                    if (fsPlayer) {
                        const isOpen = fsPlayer.classList.contains('is-active') && !fsPlayer.classList.contains('hidden');
                        if (!isOpen) return false;
                        const fsBody = document.getElementById('fullscreen-body');
                        if (fsBody && fsBody.getAttribute('data-view') === 'queue') return false;
                        return true;
                    }
                    return scrollEl.offsetParent !== null;
                }

                if (key === 'sidebar') {
                    const wrap = document.getElementById('queue-wrapper');
                    if (wrap) {
                        return wrap.classList.contains('queue-expanded') && wrap.classList.contains('sidebar-show-lyrics');
                    }
                    return scrollEl.offsetParent !== null;
                }

                if (key === 'mobile') {
                    if (document.body && document.body.classList) {
                        const isMobileOpen = document.body.classList.contains('mobile-player-open');
                        const isLyricsTab = document.body.dataset && document.body.dataset.mobileTab === 'lyrics';
                        if (isMobileOpen && isLyricsTab) return true;
                        if (document.body.dataset && document.body.dataset.mobileTab && !isLyricsTab) return false;
                    }
                    return scrollEl.offsetParent !== null;
                }

                return scrollEl.offsetParent !== null;
            },

            _scrollActiveLineIntoView: (scrollEl, activeEl, forceScroll) => {
                if (!scrollEl || !activeEl) return;
                if (scrollEl.isConnected === false) return;

                if (forceScroll) {
                    lyricsManager._userScrollPausedUntil.delete(scrollEl);
                } else {
                    const pausedUntil = lyricsManager._userScrollPausedUntil.get(scrollEl) || 0;
                    if (Date.now() < pausedUntil) return;
                }

                const behavior = forceScroll ? 'auto' : 'smooth';
                const now = Date.now();
                lyricsManager._programmaticScrollUntil.set(scrollEl, now + (forceScroll ? 120 : 650));

                if (typeof scrollEl.getBoundingClientRect === 'function' && typeof activeEl.getBoundingClientRect === 'function') {
                    const containerRect = scrollEl.getBoundingClientRect();
                    const lineRect = activeEl.getBoundingClientRect();
                    const containerHeight = containerRect.height || scrollEl.clientHeight || 0;
                    if (containerHeight > 0) {
                        const scaleY = (scrollEl.clientHeight > 0 && containerRect.height > 0)
                            ? (containerRect.height / scrollEl.clientHeight)
                            : 1;
                        const safeScaleY = scaleY > 0.01 ? scaleY : 1;
                        const delta = ((lineRect.top + lineRect.height / 2) - (containerRect.top + containerHeight / 2)) / safeScaleY;
                        if (!forceScroll && Math.abs(delta) <= 4) return;

                        const currentTop = typeof scrollEl.scrollTop === 'number' ? scrollEl.scrollTop : 0;
                        const maxScroll = Math.max(0, (scrollEl.scrollHeight || 0) - (scrollEl.clientHeight || containerHeight));
                        const targetTop = Math.max(0, Math.min(maxScroll > 0 ? maxScroll : Math.max(0, currentTop + delta), currentTop + delta));

                        if (typeof scrollEl.scrollTo === 'function') {
                            scrollEl.scrollTo({ top: targetTop, behavior });
                            return;
                        }
                        if (typeof scrollEl.scrollBy === 'function') {
                            scrollEl.scrollBy({ top: delta, behavior });
                            return;
                        }
                        scrollEl.scrollTop = targetTop;
                        return;
                    }
                }

                if (typeof activeEl.scrollIntoView === 'function') {
                    try {
                        activeEl.scrollIntoView({ block: 'center', behavior });
                    } catch (_) {
                        activeEl.scrollIntoView();
                    }
                }
            },

            resetUserScrollPause: () => {
                lyricsManager._userScrollPausedUntil = new WeakMap();
            },

            cleanTitle: (title = '') => {
                return String(title)
                    .replace(/\s*[\(\[](?:from|feat\.?|featuring|with|prod\.?|official|video|audio|remix|version|deluxe|soundtrack|ost)[^\)\]]*[\)\]]/gi, '')
                    .replace(/\s*-\s*(?:from|feat\.?|featuring|with|prod\.?|remix|version|soundtrack|ost).*$/gi, '')
                    .replace(/\s*-\s*[^-]+$/g, '')
                    .trim();
            },

            cleanArtist: (artist = '') => {
                const first = String(artist).split(/[,/&|]/)[0];
                return (first || artist).trim();
            },

            parseLrc: (lrcString = '') => {
                if (!lrcString || typeof lrcString !== 'string') return [];
                const lines = lrcString.split('\n');
                const result = [];
                const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/g;
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    timeRegex.lastIndex = 0;
                    const matches = [...trimmed.matchAll(timeRegex)];
                    if (!matches || matches.length === 0) continue;
                    const text = trimmed.replace(timeRegex, '').trim();
                    for (const match of matches) {
                        const min = parseInt(match[1], 10);
                        const sec = parseInt(match[2], 10);
                        const msStr = match[3];
                        const ms = msStr.length === 2 ? parseInt(msStr, 10) * 10 : parseInt(msStr.padEnd(3, '0').slice(0, 3), 10);
                        const time = min * 60 + sec + ms / 1000;
                        result.push({ time, text });
                    }
                }
                result.sort((a, b) => a.time - b.time);
                return result;
            },

            _trackId: (track) => {
                if (!track || typeof track !== 'object') return '';
                const raw = track.saavn_id || track.id || track.songid || '';
                return raw === null || raw === undefined ? '' : String(raw).trim();
            },

            _cacheKeyFor: (track) => {
                if (!track) return '';
                const trackTitle = track.title || track.name || '';
                const trackArtist = track.artist || track.primary_artists || '';
                return `${trackTitle}:::${trackArtist}`.toLowerCase();
            },

            getCachedLyrics: (track) => {
                const key = lyricsManager._cacheKeyFor(track);
                return key && lyricsManager.cache.has(key) ? lyricsManager.cache.get(key) : null;
            },

            _hydrateParsedLines: (data) => {
                if (!data || typeof data !== 'object') return null;
                if (data.syncedLyrics && (!Array.isArray(data.parsedLines) || data.parsedLines.length === 0)) {
                    return { ...data, parsedLines: lyricsManager.parseLrc(data.syncedLyrics) };
                }
                return data;
            },

            _readOfflineLyrics: async (track) => {
                const id = lyricsManager._trackId(track);
                if (!id) return null;
                try {
                    if (typeof window !== 'undefined' && window.electronAPI && typeof window.electronAPI.getOfflineLyrics === 'function') {
                        const nativeLyrics = await window.electronAPI.getOfflineLyrics(id).catch(() => null);
                        if (nativeLyrics && (nativeLyrics.syncedLyrics || nativeLyrics.plainLyrics || nativeLyrics.instrumental)) {
                            return lyricsManager._hydrateParsedLines(nativeLyrics);
                        }
                    }
                } catch (_) {}
                try {
                    const store = (typeof offlineStore !== 'undefined' && offlineStore)
                        || (typeof window !== 'undefined' && window.offlineStore)
                        || null;
                    if (store && typeof store.getLyrics === 'function') {
                        const webLyrics = await store.getLyrics(id).catch(() => null);
                        if (webLyrics && (webLyrics.syncedLyrics || webLyrics.plainLyrics || webLyrics.instrumental)) {
                            return lyricsManager._hydrateParsedLines(webLyrics);
                        }
                    }
                } catch (_) {}
                return null;
            },

            _persistOfflineLyricsIfDownloaded: (track, data) => {
                if (!track || !data) return;
                const id = lyricsManager._trackId(track);
                if (!id) return;
                try {
                    if (
                        typeof window !== 'undefined'
                        && window.electronAPI
                        && typeof window.electronAPI.saveOfflineLyrics === 'function'
                        && typeof window.dtunesIsOfflineTrack === 'function'
                        && window.dtunesIsOfflineTrack(id)
                    ) {
                        window.electronAPI.saveOfflineLyrics(id, data).catch(() => {});
                    }
                } catch (_) {}
                try {
                    const store = (typeof offlineStore !== 'undefined' && offlineStore)
                        || (typeof window !== 'undefined' && window.offlineStore)
                        || null;
                    if (
                        store
                        && typeof store.saveLyrics === 'function'
                        && ((typeof store.isIndexedDbDownloaded === 'function' && store.isIndexedDbDownloaded(id))
                            || (typeof store.isDownloaded === 'function' && store.isDownloaded(id)))
                    ) {
                        store.saveLyrics(id, data).catch(() => {});
                    }
                } catch (_) {}
            },

            fetchLyricsData: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const trackTitle = track.title || track.name;
                const trackArtist = track.artist || track.primary_artists || '';
                const queryParams = new URLSearchParams({
                    track: trackTitle,
                    artist: trackArtist,
                    album: track.album || '',
                    duration: String(track.duration || 0)
                });
                let res = await fetch(`/api/music/lyrics?${queryParams.toString()}`).catch(() => null);
                let data = null;
                if (res && res.ok) {
                    const json = await res.json();
                    if (json.success && json.lyrics) data = lyricsManager._hydrateParsedLines(json.lyrics);
                }

                // Fallback to direct LRCLIB fetch if backend didn't find lyrics
                if (!data) {
                    const cleanT = lyricsManager.cleanTitle(trackTitle);
                    const cleanA = lyricsManager.cleanArtist(trackArtist);
                    const directRes = await fetch(`https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanT)}&artist_name=${encodeURIComponent(cleanA)}`).catch(() => null);
                    if (directRes && directRes.ok) {
                        const lrcJson = await directRes.json();
                        if (lrcJson.syncedLyrics || lrcJson.plainLyrics || lrcJson.instrumental) {
                            data = {
                                track: lrcJson.trackName || trackTitle,
                                artist: lrcJson.artistName || trackArtist,
                                syncedLyrics: lrcJson.syncedLyrics || null,
                                plainLyrics: lrcJson.plainLyrics || null,
                                instrumental: Boolean(lrcJson.instrumental),
                                parsedLines: lrcJson.syncedLyrics ? lyricsManager.parseLrc(lrcJson.syncedLyrics) : null
                            };
                        }
                    }
                }
                return data;
            },

            fetchLyricsForTrack: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const cacheKey = lyricsManager._cacheKeyFor(track);
                const token = ++lyricsManager._fetchToken;
                const requestedTrackId = lyricsManager._trackId(track);
                const getCurrentTrackId = () => (typeof state !== 'undefined' && state && state.currentTrack)
                    ? lyricsManager._trackId(state.currentTrack)
                    : '';
                const initialCurrentTrackId = getCurrentTrackId();
                const isStale = () => {
                    if (token !== lyricsManager._fetchToken) return true;
                    const currentTrackId = getCurrentTrackId();
                    if (requestedTrackId && currentTrackId && currentTrackId !== requestedTrackId) {
                        if (initialCurrentTrackId === requestedTrackId || currentTrackId !== initialCurrentTrackId) {
                            return true;
                        }
                    }
                    return false;
                };
                lyricsManager.resetUserScrollPause();

                if (lyricsManager.cache.has(cacheKey)) {
                    lyricsManager.isLoading = false;
                    lyricsManager.currentLyrics = lyricsManager.cache.get(cacheKey);
                    lyricsManager.setIndicator(Boolean(lyricsManager.currentLyrics && (lyricsManager.currentLyrics.syncedLyrics || lyricsManager.currentLyrics.plainLyrics)));
                    lyricsManager.updateUI();
                    return lyricsManager.currentLyrics;
                }

                lyricsManager.isLoading = true;
                lyricsManager.currentLyrics = null;
                lyricsManager.activeLineIndex = -1;
                lyricsManager._surfaces = [];
                lyricsManager.setIndicator(false);
                lyricsManager.renderLoading();

                try {
                    const offlineData = await lyricsManager._readOfflineLyrics(track);
                    if (isStale()) return null;
                    if (offlineData) {
                        lyricsManager.currentLyrics = offlineData;
                        lyricsManager.cache.set(cacheKey, offlineData);
                        lyricsManager.setIndicator(Boolean(offlineData.syncedLyrics || offlineData.plainLyrics));
                        lyricsManager.updateUI();
                        return offlineData;
                    }

                    const isOffline = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function' && window.__dtunesIsOffline())
                        || (typeof navigator !== 'undefined' && navigator.onLine === false);
                    if (isOffline) {
                        if (isStale()) return null;
                        lyricsManager.currentLyrics = null;
                        lyricsManager.setIndicator(false);
                        lyricsManager.updateUI();
                        return null;
                    }

                    const data = await lyricsManager.fetchLyricsData(track);
                    if (isStale()) return null;

                    lyricsManager.currentLyrics = data;
                    if (data) {
                        lyricsManager.cache.set(cacheKey, data);
                        lyricsManager._persistOfflineLyricsIfDownloaded(track, data);
                        lyricsManager.setIndicator(Boolean(data.syncedLyrics || data.plainLyrics));
                    } else {
                        lyricsManager.setIndicator(false);
                    }
                    lyricsManager.updateUI();
                    return data;
                } catch (e) {
                    if (isStale()) return null;
                    console.warn('[DTunes] Lyrics fetch warning:', e);
                    lyricsManager.currentLyrics = null;
                    lyricsManager.setIndicator(false);
                    lyricsManager.updateUI();
                    return null;
                } finally {
                    if (token === lyricsManager._fetchToken) {
                        lyricsManager.isLoading = false;
                    }
                }
            },

            setIndicator: (hasLyrics) => {
                const available = Boolean(hasLyrics);
                const isSynced = available && Boolean(lyricsManager.currentLyrics && lyricsManager.currentLyrics.syncedLyrics);
                const sidebarBadge = document.getElementById('sidebar-lyrics-sync-badge');
                if (sidebarBadge) {
                    sidebarBadge.classList.toggle('hidden', !isSynced);
                }
                const btnLyrics = document.getElementById('btn-lyrics');
                if (btnLyrics) btnLyrics.classList.toggle('lyrics-unavailable', !available);
                const mobileTabLyrics = document.getElementById('m-tab-lyrics');
                if (mobileTabLyrics) mobileTabLyrics.classList.toggle('lyrics-unavailable', !available);
                if (typeof ui !== 'undefined' && typeof ui.syncMobilePlayerTabs === 'function') {
                    ui.syncMobilePlayerTabs();
                }
                if (!available && document.body?.dataset?.mobileTab === 'lyrics' && typeof ui !== 'undefined' && typeof ui.switchMobilePlayerTab === 'function') {
                    ui.switchMobilePlayerTab('track');
                }
            },

            renderLoading: () => {
                const placeholder = '<div class="text-gray-400 my-auto text-sm flex flex-col items-center gap-3 py-10"><svg class="w-8 h-8 text-gray-500 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg><span>Searching synchronized lyrics...</span></div>';
                const configs = lyricsManager._getSurfaceConfigs();
                lyricsManager._surfaces = configs.map((cfg) => {
                    cfg.contentEl.innerHTML = placeholder;
                    if (cfg.scrollEl && typeof cfg.scrollEl.scrollTop === 'number') cfg.scrollEl.scrollTop = 0;
                    return { ...cfg, lines: [], lastSyncedIndex: -1 };
                });
            },

            updateUI: () => {
                const lyrics = lyricsManager.currentLyrics;
                const configs = lyricsManager._getSurfaceConfigs();
                lyricsManager._surfaces = configs.map((cfg) => {
                    lyricsManager._bindUserScrollListeners(cfg.scrollEl);
                    return { ...cfg, lines: [], lastSyncedIndex: -1 };
                });

                if (!lyrics) {
                    const emptyHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-10 h-10 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold text-gray-300">No lyrics available for this track</span><span class="text-xs text-gray-500">Lyrics match based on track title and artist name</span></div>';
                    lyricsManager._surfaces.forEach((s) => {
                        s.contentEl.innerHTML = emptyHtml;
                        if (s.scrollEl && typeof s.scrollEl.scrollTop === 'number') s.scrollEl.scrollTop = 0;
                    });
                    return;
                }

                if (lyrics.instrumental) {
                    const instHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9 19V6l12-2v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z"/></svg><span class="font-bold text-white text-base">Instrumental Piece</span><span class="text-xs text-gray-400">This track has no vocal lyrics. Enjoy the music!</span></div>';
                    lyricsManager._surfaces.forEach((s) => {
                        s.contentEl.innerHTML = instHtml;
                        if (s.scrollEl && typeof s.scrollEl.scrollTop === 'number') s.scrollEl.scrollTop = 0;
                    });
                    return;
                }

                if (lyrics.parsedLines && lyrics.parsedLines.length > 0) {
                    const markup = lyrics.parsedLines.map((line, idx) => `
                        <button type="button" class="lyric-line" data-index="${idx}" data-time="${line.time}" data-action="player.seek" data-arg="${line.time}">
                            ${utils.escapeHtml(line.text)}
                        </button>
                    `).join('');
                    lyricsManager._surfaces.forEach((s) => {
                        s.contentEl.innerHTML = markup;
                        s.lines = typeof s.contentEl.querySelectorAll === 'function'
                            ? Array.from(s.contentEl.querySelectorAll('.lyric-line'))
                            : [];
                        s.lastSyncedIndex = -1;
                    });
                    lyricsManager.activeLineIndex = -1;
                    const curTime = (typeof audio !== 'undefined' && audio && typeof audio.currentTime === 'number') ? audio.currentTime : 0;
                    lyricsManager.syncTime(curTime, true);
                    return;
                }

                if (lyrics.plainLyrics) {
                    const plainHtml = `<div class="plain-lyrics-text">${utils.escapeHtml(lyrics.plainLyrics)}</div>`;
                    lyricsManager._surfaces.forEach((s) => {
                        s.contentEl.innerHTML = plainHtml;
                        if (s.scrollEl && typeof s.scrollEl.scrollTop === 'number') s.scrollEl.scrollTop = 0;
                    });
                }
            },

            syncTime: (currentTime, forceScroll = false) => {
                const lyrics = lyricsManager.currentLyrics;
                if (!lyrics || !lyrics.parsedLines || lyrics.parsedLines.length === 0) return;

                if (!lyricsManager._surfaces || lyricsManager._surfaces.length === 0) {
                    lyricsManager._surfaces = lyricsManager._getSurfaceConfigs().map((cfg) => {
                        lyricsManager._bindUserScrollListeners(cfg.scrollEl);
                        const lines = typeof cfg.contentEl.querySelectorAll === 'function'
                            ? Array.from(cfg.contentEl.querySelectorAll('.lyric-line'))
                            : [];
                        return { ...cfg, lines, lastSyncedIndex: -1 };
                    });
                }

                const surfaceStates = lyricsManager._surfaces.map((surface) => ({
                    surface,
                    visible: lyricsManager._isSurfaceVisible(surface)
                }));
                const anyVisible = surfaceStates.some((entry) => entry.visible);

                // Bail out early when no lyrics surface is visible and not forcing a sync
                if (!anyVisible && !forceScroll) return;

                const lines = lyrics.parsedLines;
                const safeTime = Number.isFinite(Number(currentTime)) ? Number(currentTime) : 0;
                let newIndex = -1;
                for (let i = 0; i < lines.length; i++) {
                    if (safeTime >= lines[i].time) {
                        newIndex = i;
                    } else {
                        break;
                    }
                }

                lyricsManager.activeLineIndex = newIndex;

                const scrollTargets = [];
                const docVisible = typeof document === 'undefined' || !document.visibilityState || document.visibilityState === 'visible';

                const applyClasses = (surface, isVisible) => {
                    const lineElements = surface.lines;
                    if (!lineElements || lineElements.length === 0) return;
                    if (!isVisible && !forceScroll) return;

                    const surfacePrev = typeof surface.lastSyncedIndex === 'number' ? surface.lastSyncedIndex : -1;
                    if (!forceScroll && surfacePrev === newIndex) return;

                    if (!forceScroll && surfacePrev >= 0 && newIndex === surfacePrev + 1) {
                        // O(1) sequential playback tick
                        const prevEl = lineElements[surfacePrev];
                        if (prevEl) {
                            prevEl.classList.remove('active');
                            prevEl.classList.add('past');
                        }
                        const currEl = lineElements[newIndex];
                        if (currEl) {
                            currEl.classList.remove('past');
                            currEl.classList.add('active');
                        }
                    } else if (forceScroll || surfacePrev === -1) {
                        // Initial paint or forced resync (e.g. toggling view open mid-song)
                        for (let i = 0; i < lineElements.length; i++) {
                            lineElements[i].classList.toggle('past', newIndex >= 0 && i < newIndex);
                            lineElements[i].classList.toggle('active', i === newIndex);
                        }
                    } else {
                        // Seek jump or previously hidden panel catching up from surfacePrev to newIndex
                        const start = Math.max(0, Math.min(surfacePrev, newIndex));
                        const end = Math.min(lineElements.length - 1, Math.max(surfacePrev, newIndex));
                        for (let i = start; i <= end; i++) {
                            lineElements[i].classList.toggle('active', i === newIndex);
                            lineElements[i].classList.toggle('past', newIndex >= 0 && i < newIndex);
                        }
                    }

                    surface.lastSyncedIndex = newIndex;

                    const activeEl = newIndex >= 0 ? lineElements[newIndex] : null;
                    if (activeEl && isVisible && (forceScroll || docVisible)) {
                        scrollTargets.push({ scrollEl: surface.scrollEl, activeEl });
                    }
                };

                for (let i = 0; i < surfaceStates.length; i++) {
                    const { surface, visible } = surfaceStates[i];
                    applyClasses(surface, visible);
                }

                if (scrollTargets.length > 0) {
                    const runScroll = () => {
                        lyricsManager._scrollRafId = 0;
                        for (let i = 0; i < scrollTargets.length; i++) {
                            const { scrollEl, activeEl } = scrollTargets[i];
                            lyricsManager._scrollActiveLineIntoView(scrollEl, activeEl, forceScroll);
                        }
                    };
                    if (typeof requestAnimationFrame === 'function') {
                        if (lyricsManager._scrollRafId && typeof cancelAnimationFrame === 'function') {
                            cancelAnimationFrame(lyricsManager._scrollRafId);
                        }
                        lyricsManager._scrollRafId = requestAnimationFrame(runScroll);
                    } else {
                        runScroll();
                    }
                }
            }
        };

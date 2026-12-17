        // ============================================
        // LYRICS ENGINE & REAL-TIME SYNC
        // ============================================
        const lyricsManager = {
            currentLyrics: null,
            activeLineIndex: -1,
            isLoading: false,
            cache: new Map(),
            _fetchToken: 0,
            _renderedLyricsRef: null,
            _desktopCont: null,
            _mobileCont: null,
            _mobileScrollViewport: null,
            _desktopLines: [],
            _mobileLines: [],
            _extraTargets: [],
            _scrollRafId: 0,
            _userScrollUntil: 0,
            _boundScrollViewports: new WeakSet(),

            _bindUserScrollGuard: (viewportEl) => {
                if (!viewportEl || typeof viewportEl.addEventListener !== 'function') return;
                if (lyricsManager._boundScrollViewports.has(viewportEl)) return;
                lyricsManager._boundScrollViewports.add(viewportEl);
                const markUserScroll = () => {
                    lyricsManager._userScrollUntil = Date.now() + 3500;
                };
                viewportEl.addEventListener('touchstart', markUserScroll, { passive: true });
                viewportEl.addEventListener('touchmove', markUserScroll, { passive: true });
                viewportEl.addEventListener('wheel', markUserScroll, { passive: true });
                viewportEl.addEventListener('pointerdown', (e) => {
                    if (e && e.target && typeof e.target.closest === 'function' && e.target.closest('.lyric-line')) return;
                    markUserScroll();
                }, { passive: true });
            },

            _getTargets: () => {
                const mobileContent = document.getElementById('mobile-lyrics-scroll');
                const mobileViewport = document.getElementById('mobile-lyrics-container') || mobileContent;
                const targets = [];
                if (mobileContent) {
                    targets.push({ key: 'mobile', content: mobileContent, viewport: mobileViewport || mobileContent });
                }
                const desktopIds = ['sidebar-lyrics-scroll', 'fullscreen-lyrics-scroll', 'lyrics-scroll-container'];
                for (const id of desktopIds) {
                    const el = document.getElementById(id);
                    if (el) targets.push({ key: id, content: el, viewport: el });
                }
                for (const t of targets) {
                    lyricsManager._bindUserScrollGuard(t.viewport);
                }
                return targets;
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

            normalizeLyrics: (data) => {
                if (!data || typeof data !== 'object') return null;
                if (data.syncedLyrics && (!Array.isArray(data.parsedLines) || data.parsedLines.length === 0)) {
                    return { ...data, parsedLines: lyricsManager.parseLrc(data.syncedLyrics) };
                }
                return data;
            },

            _fetchLyricsFromApi: async (track) => {
                if (!track || (!track.title && !track.name)) return { data: null, confirmedMiss: false };
                const trackTitle = track.title || track.name;
                const trackArtist = track.artist || track.primary_artists || '';

                const queryParams = new URLSearchParams({
                    track: trackTitle,
                    artist: trackArtist,
                    album: track.album || '',
                    duration: String(track.duration || 0)
                });
                const res = await fetch(`/api/music/lyrics?${queryParams.toString()}`).catch(() => null);
                let data = null;
                let confirmedMiss = false;
                if (res && res.ok) {
                    const json = await res.json().catch(() => null);
                    if (json && json.success && json.lyrics) {
                        data = json.lyrics;
                    } else if (json && json.success === false) {
                        confirmedMiss = true;
                    }
                }

                return {
                    data: lyricsManager.normalizeLyrics(data),
                    confirmedMiss
                };
            },

            fetchLyricsData: async (track) => {
                const { data } = await lyricsManager._fetchLyricsFromApi(track);
                return data;
            },

            fetchLyricsForTrack: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const trackTitle = track.title || track.name;
                const trackArtist = track.artist || track.primary_artists || '';
                const trackId = track.saavn_id || track.id || track.songid || null;
                const cacheKey = `${trackTitle}:::${trackArtist}`.toLowerCase();
                const token = ++lyricsManager._fetchToken;

                if (lyricsManager.cache.has(cacheKey)) {
                    lyricsManager.isLoading = false;
                    lyricsManager.currentLyrics = lyricsManager.normalizeLyrics(lyricsManager.cache.get(cacheKey));
                    lyricsManager._renderedLyricsRef = null;
                    lyricsManager._userScrollUntil = 0;
                    lyricsManager.setIndicator(Boolean(lyricsManager.currentLyrics && (lyricsManager.currentLyrics.syncedLyrics || lyricsManager.currentLyrics.plainLyrics)));
                    lyricsManager.updateUI();
                    return lyricsManager.currentLyrics;
                }

                // Check persisted offline lyrics (Electron IPC or Web IndexedDB) before network calls
                if (trackId) {
                    let persisted = null;
                    const electronApi = typeof window !== 'undefined' ? window.electronAPI : null;
                    if (electronApi && typeof electronApi.getOfflineLyrics === 'function') {
                        persisted = await electronApi.getOfflineLyrics(String(trackId)).catch(() => null);
                    }
                    const store = (typeof offlineStore !== 'undefined' && offlineStore)
                        || (typeof window !== 'undefined' ? window.offlineStore : null);
                    if (!persisted && store && typeof store.getLyrics === 'function') {
                        persisted = await store.getLyrics(String(trackId)).catch(() => null);
                    }
                    if (persisted && (persisted.syncedLyrics || persisted.plainLyrics || persisted.instrumental)) {
                        const normalized = lyricsManager.normalizeLyrics(persisted);
                        lyricsManager.cache.set(cacheKey, normalized);
                        lyricsManager.isLoading = false;
                        lyricsManager.currentLyrics = normalized;
                        lyricsManager._renderedLyricsRef = null;
                        lyricsManager.activeLineIndex = -1;
                        lyricsManager._userScrollUntil = 0;
                        lyricsManager.setIndicator(Boolean(normalized.syncedLyrics || normalized.plainLyrics));
                        lyricsManager.updateUI();
                        return normalized;
                    }
                }

                lyricsManager.isLoading = true;
                lyricsManager.currentLyrics = null;
                lyricsManager._renderedLyricsRef = null;
                lyricsManager.activeLineIndex = -1;
                lyricsManager._userScrollUntil = 0;
                lyricsManager._desktopLines = [];
                lyricsManager._mobileLines = [];
                lyricsManager._extraTargets = [];
                lyricsManager.setIndicator(false);
                lyricsManager.renderLoading();

                try {
                    const { data, confirmedMiss } = await lyricsManager._fetchLyricsFromApi(track);

                    // Ignore stale response if track changed while request was in flight
                    if (token !== lyricsManager._fetchToken) return null;

                    lyricsManager.isLoading = false;
                    lyricsManager.currentLyrics = data;
                    lyricsManager._renderedLyricsRef = null;
                    if (data) {
                        lyricsManager.cache.set(cacheKey, data);
                        lyricsManager.setIndicator(Boolean(data.syncedLyrics || data.plainLyrics));

                        // Backfill persisted lyrics for downloaded tracks
                        if (trackId) {
                            const electronApi = typeof window !== 'undefined' ? window.electronAPI : null;
                            const isDesktopOffline = Boolean(
                                track.isOffline
                                || (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(trackId))
                            );
                            if (electronApi && typeof electronApi.saveOfflineLyrics === 'function' && isDesktopOffline) {
                                Promise.resolve(electronApi.saveOfflineLyrics(String(trackId), data)).catch(() => {});
                            }
                            const store = (typeof offlineStore !== 'undefined' && offlineStore)
                                || (typeof window !== 'undefined' ? window.offlineStore : null);
                            if (store && typeof store.isDownloaded === 'function' && store.isDownloaded(trackId) && typeof store.saveLyrics === 'function') {
                                Promise.resolve(store.saveLyrics(String(trackId), data)).catch(() => {});
                            }
                        }
                    } else {
                        if (confirmedMiss) {
                            lyricsManager.cache.set(cacheKey, null);
                        }
                        lyricsManager.setIndicator(false);
                    }
                    lyricsManager.updateUI();
                    return data;
                } catch (e) {
                    if (token !== lyricsManager._fetchToken) return null;
                    console.warn('[DTunes] Lyrics fetch warning:', e);
                    lyricsManager.isLoading = false;
                    lyricsManager.currentLyrics = null;
                    lyricsManager._renderedLyricsRef = null;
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
                const dot = document.getElementById('lyrics-indicator-dot');
                if (dot) {
                    dot.style.opacity = available ? '1' : '0';
                }
                const isSynced = Boolean(lyricsManager.currentLyrics?.syncedLyrics);
                const badge = document.getElementById('lyrics-sync-badge');
                if (badge) {
                    badge.classList.toggle('hidden', !isSynced);
                }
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
                const placeholder = '<div class="lyrics-status-state text-gray-400 my-auto text-sm flex flex-col items-center justify-center text-center gap-3 py-10 px-4"><svg class="w-8 h-8 text-faint animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg><span>Searching synchronized lyrics...</span></div>';
                const targets = lyricsManager._getTargets();
                for (const t of targets) {
                    t.content.innerHTML = placeholder;
                    if (t.content.dataset) t.content.dataset.state = 'loading';
                    if (t.viewport && typeof t.viewport.scrollTop === 'number') t.viewport.scrollTop = 0;
                }
                lyricsManager._desktopCont = document.getElementById('lyrics-scroll-container') || document.getElementById('sidebar-lyrics-scroll');
                lyricsManager._mobileCont = document.getElementById('mobile-lyrics-scroll');
                lyricsManager._mobileScrollViewport = document.getElementById('mobile-lyrics-container') || lyricsManager._mobileCont;
                lyricsManager._desktopLines = [];
                lyricsManager._mobileLines = [];
                lyricsManager._extraTargets = [];
                lyricsManager._renderedLyricsRef = null;
            },

            updateUI: () => {
                if (lyricsManager.isLoading) {
                    lyricsManager.renderLoading();
                    return;
                }

                const lyrics = lyricsManager.currentLyrics;
                const targets = lyricsManager._getTargets();
                const desktopCont = document.getElementById('lyrics-scroll-container') || document.getElementById('sidebar-lyrics-scroll');
                const mobileCont = document.getElementById('mobile-lyrics-scroll');
                const mobileViewport = document.getElementById('mobile-lyrics-container') || mobileCont;
                lyricsManager._desktopCont = desktopCont;
                lyricsManager._mobileCont = mobileCont;
                lyricsManager._mobileScrollViewport = mobileViewport;

                const titleEl = document.getElementById('lyrics-modal-title');
                const artistEl = document.getElementById('lyrics-modal-artist');
                const artImg = document.getElementById('lyrics-modal-art-img');
                if (titleEl && state.currentTrack) titleEl.textContent = state.currentTrack.name || state.currentTrack.title || 'Unknown';
                if (artistEl && state.currentTrack) artistEl.textContent = state.currentTrack.artist || 'Unknown';
                if (artImg && state.currentTrack) artImg.src = state.currentTrack.img || 'DTunes.svg';

                // Avoid rebuilding DOM if this exact lyrics payload is already rendered
                if (lyrics && lyricsManager._renderedLyricsRef === lyrics) {
                    if (lyrics.parsedLines && lyrics.parsedLines.length > 0 && lyricsManager._extraTargets.length > 0) {
                        lyricsManager._userScrollUntil = 0;
                        lyricsManager.syncTime((typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0, true);
                    }
                    return;
                }

                lyricsManager._desktopLines = [];
                lyricsManager._mobileLines = [];
                lyricsManager._extraTargets = [];

                if (!lyrics) {
                    const emptyHtml = '<div class="lyrics-status-state text-gray-400 my-auto text-sm py-12 px-4 flex flex-col items-center justify-center text-center gap-3"><svg class="w-10 h-10 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold text-gray-300">No lyrics available for this track</span><span class="text-xs text-faint">Lyrics match based on track title and artist name</span></div>';
                    for (const t of targets) {
                        t.content.innerHTML = emptyHtml;
                        if (t.content.dataset) t.content.dataset.state = 'empty';
                        if (t.viewport && typeof t.viewport.scrollTop === 'number') t.viewport.scrollTop = 0;
                    }
                    lyricsManager._renderedLyricsRef = null;
                    return;
                }

                if (lyrics.instrumental) {
                    const instHtml = '<div class="lyrics-status-state text-gray-400 my-auto text-sm py-12 px-4 flex flex-col items-center justify-center text-center gap-3"><svg class="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9 19V6l12-2v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z"/></svg><span class="font-bold text-white text-base">Instrumental Piece</span><span class="text-xs text-gray-400">This track has no vocal lyrics. Enjoy the music!</span></div>';
                    for (const t of targets) {
                        t.content.innerHTML = instHtml;
                        if (t.content.dataset) t.content.dataset.state = 'instrumental';
                        if (t.viewport && typeof t.viewport.scrollTop === 'number') t.viewport.scrollTop = 0;
                    }
                    lyricsManager._renderedLyricsRef = lyrics;
                    return;
                }

                if (lyrics.parsedLines && lyrics.parsedLines.length > 0) {
                    const markup = lyrics.parsedLines.map((line, idx) => {
                        const hasText = Boolean(line.text && line.text.trim().length > 0);
                        const interludeClass = hasText ? '' : ' lyric-line--interlude';
                        const body = hasText ? utils.escapeHtml(line.text) : '<span class="lyric-interlude-dots" aria-hidden="true">•••</span>';
                        return `
                        <div class="lyric-line${interludeClass}" data-index="${idx}" data-time="${line.time}" onclick="player.seek(${line.time})">
                            ${body}
                        </div>
                    `;
                    }).join('');
                    for (const t of targets) {
                        t.content.innerHTML = markup;
                        if (t.content.dataset) t.content.dataset.state = 'synced';
                        const lines = Array.from(t.content.querySelectorAll('.lyric-line'));
                        if (t.key === 'mobile') {
                            lyricsManager._mobileLines = lines;
                        } else if (t.content === desktopCont) {
                            lyricsManager._desktopLines = lines;
                        }
                        lyricsManager._extraTargets.push({ key: t.key, content: t.content, viewport: t.viewport, lines });
                    }
                    lyricsManager._renderedLyricsRef = lyrics;
                    lyricsManager.activeLineIndex = -1;
                    lyricsManager._userScrollUntil = 0;
                    lyricsManager.syncTime((typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0, true);
                    return;
                }

                if (lyrics.plainLyrics) {
                    const plainHtml = `<div class="plain-lyrics-text">${utils.escapeHtml(lyrics.plainLyrics)}</div>`;
                    for (const t of targets) {
                        t.content.innerHTML = plainHtml;
                        if (t.content.dataset) t.content.dataset.state = 'plain';
                        if (t.viewport && typeof t.viewport.scrollTop === 'number') t.viewport.scrollTop = 0;
                    }
                    lyricsManager._renderedLyricsRef = lyrics;
                }
            },

            syncTime: (currentTime, forceScroll = false) => {
                const lyrics = lyricsManager.currentLyrics;
                if (!lyrics || !lyrics.parsedLines || lyrics.parsedLines.length === 0) return;

                if (forceScroll) {
                    lyricsManager._userScrollUntil = 0;
                }

                const targets = lyricsManager._extraTargets.length > 0
                    ? lyricsManager._extraTargets
                    : (() => {
                        const fallback = [];
                        const desktopCont = lyricsManager._desktopCont || document.getElementById('lyrics-scroll-container') || document.getElementById('sidebar-lyrics-scroll');
                        const mobileCont = lyricsManager._mobileCont || document.getElementById('mobile-lyrics-scroll');
                        const mobileViewport = lyricsManager._mobileScrollViewport || document.getElementById('mobile-lyrics-container') || mobileCont;
                        if (desktopCont) fallback.push({ key: 'desktop', content: desktopCont, viewport: desktopCont, lines: lyricsManager._desktopLines });
                        if (mobileCont) fallback.push({ key: 'mobile', content: mobileCont, viewport: mobileViewport || mobileCont, lines: lyricsManager._mobileLines });
                        return fallback;
                    })();

                const anyVisible = targets.some((t) => Boolean(t.viewport && t.viewport.offsetParent !== null));

                // Bail out early when no lyrics container is visible
                if (!anyVisible && !forceScroll) return;

                const lines = lyrics.parsedLines;
                let newIndex = -1;
                for (let i = 0; i < lines.length; i++) {
                    if (currentTime >= lines[i].time) {
                        newIndex = i;
                    } else {
                        break;
                    }
                }

                const prevIndex = lyricsManager.activeLineIndex;
                if (newIndex === prevIndex && !forceScroll) return;
                lyricsManager.activeLineIndex = newIndex;

                const isUserScrolling = !forceScroll && Date.now() < lyricsManager._userScrollUntil;
                const scrollTargets = [];
                const applyClasses = (viewport, lineElements, isVisible) => {
                    if (!viewport || !lineElements || lineElements.length === 0) return;
                    if (!isVisible && !forceScroll) return;

                    if (prevIndex >= 0 && newIndex === prevIndex + 1) {
                        // O(1) sequential playback tick
                        const prevEl = lineElements[prevIndex];
                        if (prevEl) {
                            prevEl.classList.remove('active');
                            prevEl.classList.add('past');
                        }
                        const currEl = lineElements[newIndex];
                        if (currEl) {
                            currEl.classList.remove('past');
                            currEl.classList.add('active');
                        }
                    } else if (prevIndex === -1 || forceScroll) {
                        // Initial paint or forced full sync
                        for (let i = 0; i < lineElements.length; i++) {
                            lineElements[i].classList.toggle('past', i < newIndex);
                            lineElements[i].classList.toggle('active', i === newIndex);
                        }
                    } else {
                        // Seek jump: update only the affected range
                        const start = Math.max(0, Math.min(prevIndex, newIndex));
                        const end = Math.min(lineElements.length - 1, Math.max(prevIndex, newIndex));
                        for (let i = start; i <= end; i++) {
                            lineElements[i].classList.toggle('active', i === newIndex);
                            lineElements[i].classList.toggle('past', i < newIndex);
                        }
                    }

                    const activeEl = newIndex >= 0 ? lineElements[newIndex] : null;
                    if (activeEl && isVisible && !isUserScrolling && (forceScroll || document.visibilityState === 'visible')) {
                        scrollTargets.push({ viewport, activeEl });
                    }
                };

                for (let i = 0; i < targets.length; i++) {
                    const t = targets[i];
                    const isVisible = Boolean(t.viewport && t.viewport.offsetParent !== null);
                    applyClasses(t.viewport, t.lines, isVisible);
                }

                if (scrollTargets.length > 0) {
                    if (lyricsManager._scrollRafId) cancelAnimationFrame(lyricsManager._scrollRafId);
                    lyricsManager._scrollRafId = requestAnimationFrame(() => {
                        lyricsManager._scrollRafId = 0;
                        for (let i = 0; i < scrollTargets.length; i++) {
                            const { viewport, activeEl } = scrollTargets[i];
                            if (!viewport.isConnected || viewport.offsetParent === null) continue;
                            const viewportRect = viewport.getBoundingClientRect();
                            if (!viewportRect || viewportRect.height <= 0) continue;
                            const lineRect = activeEl.getBoundingClientRect();
                            // Bias slightly above vertical center (42%) for comfortable mobile/desktop reading ahead
                            const targetCenterY = viewportRect.top + viewportRect.height * 0.44;
                            const lineCenterY = lineRect.top + lineRect.height / 2;
                            const delta = lineCenterY - targetCenterY;
                            if (forceScroll || Math.abs(delta) > 4) {
                                const maxScroll = Math.max(0, (viewport.scrollHeight || 0) - (viewport.clientHeight || 0));
                                const nextTop = Math.max(0, Math.min(maxScroll, (viewport.scrollTop || 0) + delta));
                                if (typeof viewport.scrollTo === 'function') {
                                    viewport.scrollTo({
                                        top: nextTop,
                                        behavior: forceScroll ? 'auto' : 'smooth'
                                    });
                                } else {
                                    viewport.scrollTop = nextTop;
                                }
                            }
                        }
                    });
                }
            }
        };

        // ============================================
        // LYRICS ENGINE & REAL-TIME SYNC
        // ============================================
        const lyricsManager = {
            currentLyrics: null,
            activeLineIndex: -1,
            isLoading: false,
            cache: new Map(),
            _fetchToken: 0,
            _containers: {
                sidebar: null,
                fullscreen: null,
                mobile: null
            },
            _lines: {
                sidebar: [],
                fullscreen: [],
                mobile: []
            },
            _scrollRafId: 0,

            _containerIds: {
                sidebar: 'sidebar-lyrics-scroll',
                fullscreen: 'fullscreen-lyrics-scroll',
                mobile: 'mobile-lyrics-scroll'
            },

            _refreshContainers: () => {
                const keys = ['sidebar', 'fullscreen', 'mobile'];
                for (let i = 0; i < keys.length; i++) {
                    const key = keys[i];
                    lyricsManager._containers[key] = document.getElementById(lyricsManager._containerIds[key]);
                    lyricsManager._lines[key] = [];
                }
                return lyricsManager._containers;
            },

            _normalizeLrcData: (lrcJson, trackTitle, trackArtist) => {
                if (!lrcJson || (!lrcJson.syncedLyrics && !lrcJson.plainLyrics && !lrcJson.instrumental)) {
                    return null;
                }
                return {
                    track: lrcJson.trackName || trackTitle,
                    artist: lrcJson.artistName || trackArtist,
                    syncedLyrics: lrcJson.syncedLyrics || null,
                    plainLyrics: lrcJson.plainLyrics || null,
                    instrumental: Boolean(lrcJson.instrumental),
                    parsedLines: lrcJson.syncedLyrics ? lyricsManager.parseLrc(lrcJson.syncedLyrics) : null
                };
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

            fetchLyricsForTrack: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const requestToken = ++lyricsManager._fetchToken;
                const trackTitle = track.title || track.name;
                const trackArtist = track.artist || track.primary_artists || '';
                const cacheKey = `${trackTitle}:::${trackArtist}`.toLowerCase();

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
                lyricsManager._lines.sidebar = [];
                lyricsManager._lines.fullscreen = [];
                lyricsManager._lines.mobile = [];
                lyricsManager.setIndicator(false);
                lyricsManager.renderLoading();

                try {
                    const queryParams = new URLSearchParams({
                        track: trackTitle,
                        artist: trackArtist,
                        album: track.album || '',
                        duration: String(track.duration || 0)
                    });
                    let res = await fetch(`/api/music/lyrics?${queryParams.toString()}`).catch(() => null);
                    if (requestToken !== lyricsManager._fetchToken) return null;

                    let data = null;
                    if (res && res.ok) {
                        const json = await res.json().catch(() => null);
                        if (requestToken !== lyricsManager._fetchToken) return null;
                        if (json && json.success && json.lyrics) data = json.lyrics;
                    }

                    // Fallback to direct LRCLIB fetch if backend didn't find lyrics
                    if (!data) {
                        const cleanT = lyricsManager.cleanTitle(trackTitle);
                        const cleanA = lyricsManager.cleanArtist(trackArtist);
                        const directRes = await fetch(`https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanT)}&artist_name=${encodeURIComponent(cleanA)}`).catch(() => null);
                        if (requestToken !== lyricsManager._fetchToken) return null;
                        if (directRes && directRes.ok) {
                            const lrcJson = await directRes.json().catch(() => null);
                            if (requestToken !== lyricsManager._fetchToken) return null;
                            data = lyricsManager._normalizeLrcData(lrcJson, trackTitle, trackArtist);
                        }

                        // Fuzzy LRCLIB search fallback if exact /api/get returned no match
                        if (!data) {
                            const searchQuery = `${cleanT} ${cleanA}`.trim();
                            if (searchQuery) {
                                const searchRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`).catch(() => null);
                                if (requestToken !== lyricsManager._fetchToken) return null;
                                if (searchRes && searchRes.ok) {
                                    const list = await searchRes.json().catch(() => null);
                                    if (requestToken !== lyricsManager._fetchToken) return null;
                                    if (Array.isArray(list) && list.length > 0) {
                                        const withSynced = list.find(item => item && item.syncedLyrics);
                                        const match = withSynced || list[0];
                                        data = lyricsManager._normalizeLrcData(match, trackTitle, trackArtist);
                                    }
                                }
                            }
                        }
                    }

                    if (requestToken !== lyricsManager._fetchToken) return null;

                    lyricsManager.currentLyrics = data;
                    if (data) {
                        lyricsManager.cache.set(cacheKey, data);
                        lyricsManager.setIndicator(Boolean(data.syncedLyrics || data.plainLyrics));
                    } else {
                        lyricsManager.setIndicator(false);
                    }
                    lyricsManager.updateUI();
                    return data;
                } catch (e) {
                    if (requestToken !== lyricsManager._fetchToken) return null;
                    console.warn('[DTunes] Lyrics fetch warning:', e);
                    lyricsManager.currentLyrics = null;
                    lyricsManager.setIndicator(false);
                    lyricsManager.updateUI();
                    return null;
                } finally {
                    if (requestToken === lyricsManager._fetchToken) {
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
                const badge = document.getElementById('sidebar-lyrics-sync-badge');
                if (badge) {
                    const isSynced = Boolean(lyricsManager.currentLyrics?.syncedLyrics);
                    badge.classList.toggle('hidden', !isSynced);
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
                const containers = lyricsManager._refreshContainers();
                const keys = ['sidebar', 'fullscreen', 'mobile'];
                for (let i = 0; i < keys.length; i++) {
                    const cont = containers[keys[i]];
                    if (cont) cont.innerHTML = placeholder;
                }
            },

            updateUI: () => {
                const lyrics = lyricsManager.currentLyrics;
                const containers = lyricsManager._refreshContainers();
                const keys = ['sidebar', 'fullscreen', 'mobile'];
                const writeAll = (html) => {
                    for (let i = 0; i < keys.length; i++) {
                        const cont = containers[keys[i]];
                        if (cont) cont.innerHTML = html;
                    }
                };

                const emptyHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-10 h-10 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold text-gray-300">No lyrics available for this track</span><span class="text-xs text-gray-500">Lyrics match based on track title and artist name</span></div>';

                if (!lyrics) {
                    writeAll(emptyHtml);
                    return;
                }

                if (lyrics.instrumental) {
                    const instHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9 19V6l12-2v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z"/></svg><span class="font-bold text-white text-base">Instrumental Piece</span><span class="text-xs text-gray-400">This track has no vocal lyrics. Enjoy the music!</span></div>';
                    writeAll(instHtml);
                    return;
                }

                if (lyrics.parsedLines && lyrics.parsedLines.length > 0) {
                    const markup = lyrics.parsedLines.map((line, idx) => `
                        <div class="lyric-line" data-index="${idx}" data-time="${line.time}" onclick="player.seek(${line.time})">
                            ${utils.escapeHtml(line.text)}
                        </div>
                    `).join('');
                    for (let i = 0; i < keys.length; i++) {
                        const key = keys[i];
                        const cont = containers[key];
                        if (cont) {
                            cont.innerHTML = markup;
                            lyricsManager._lines[key] = Array.from(cont.querySelectorAll('.lyric-line'));
                        }
                    }
                    lyricsManager.activeLineIndex = -1;
                    const currentTime = (typeof audio !== 'undefined' && audio ? audio.currentTime : 0) || 0;
                    lyricsManager.syncTime(currentTime, true);
                    return;
                }

                if (lyrics.plainLyrics) {
                    const plainHtml = `<div class="plain-lyrics-text">${utils.escapeHtml(lyrics.plainLyrics)}</div>`;
                    writeAll(plainHtml);
                    return;
                }

                writeAll(emptyHtml);
            },

            syncTime: (currentTime, forceScroll = false) => {
                const lyrics = lyricsManager.currentLyrics;
                if (!lyrics || !lyrics.parsedLines || lyrics.parsedLines.length === 0) return;

                const sidebarCont = lyricsManager._containers.sidebar || document.getElementById('sidebar-lyrics-scroll');
                const fullscreenCont = lyricsManager._containers.fullscreen || document.getElementById('fullscreen-lyrics-scroll');
                const mobileCont = lyricsManager._containers.mobile || document.getElementById('mobile-lyrics-scroll');

                const sidebarVisible = Boolean(sidebarCont && sidebarCont.offsetParent !== null);
                const fullscreenVisible = Boolean(fullscreenCont && fullscreenCont.offsetParent !== null);
                const mobileVisible = Boolean(mobileCont && mobileCont.offsetParent !== null);

                // Bail out early when no lyrics container is visible
                if (!sidebarVisible && !fullscreenVisible && !mobileVisible && !forceScroll) return;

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

                const scrollTargets = [];
                const applyClasses = (container, lineElements, isVisible) => {
                    if (!container || !lineElements || lineElements.length === 0) return;
                    if (!isVisible && !forceScroll) return;

                    if (forceScroll) {
                        // Reconcile all line classes so newly opened panels highlight the current line accurately
                        for (let i = 0; i < lineElements.length; i++) {
                            lineElements[i].classList.toggle('past', newIndex >= 0 && i < newIndex);
                            lineElements[i].classList.toggle('active', i === newIndex);
                        }
                    } else if (prevIndex >= 0 && newIndex === prevIndex + 1) {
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
                    } else if (prevIndex === -1) {
                        // Initial paint
                        for (let i = 0; i <= newIndex && i < lineElements.length; i++) {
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
                    if (activeEl && isVisible && (forceScroll || document.visibilityState === 'visible')) {
                        scrollTargets.push({ container, activeEl });
                    }
                };

                applyClasses(sidebarCont, lyricsManager._lines.sidebar, sidebarVisible);
                applyClasses(fullscreenCont, lyricsManager._lines.fullscreen, fullscreenVisible);
                applyClasses(mobileCont, lyricsManager._lines.mobile, mobileVisible);

                if (scrollTargets.length > 0) {
                    if (lyricsManager._scrollRafId) cancelAnimationFrame(lyricsManager._scrollRafId);
                    lyricsManager._scrollRafId = requestAnimationFrame(() => {
                        lyricsManager._scrollRafId = 0;
                        for (let i = 0; i < scrollTargets.length; i++) {
                            const { container, activeEl } = scrollTargets[i];
                            if (!container.isConnected || container.offsetParent === null) continue;
                            const containerRect = container.getBoundingClientRect();
                            const lineRect = activeEl.getBoundingClientRect();
                            const delta = (lineRect.top + lineRect.height / 2) - (containerRect.top + containerRect.height / 2);
                            if (forceScroll || Math.abs(delta) > 4) {
                                container.scrollBy({
                                    top: delta,
                                    behavior: forceScroll ? 'auto' : 'smooth'
                                });
                            }
                        }
                    });
                }
            }
        };

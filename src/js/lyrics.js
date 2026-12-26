        // ============================================
        // LYRICS ENGINE & REAL-TIME SYNC
        // ============================================
        const lyricsManager = {
            currentLyrics: null,
            activeLineIndex: -1,
            isLoading: false,
            cache: new Map(),
            _desktopCont: null,
            _mobileCont: null,
            _desktopLines: [],
            _mobileLines: [],
            _scrollRafId: 0,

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

                if (lyricsManager.cache.has(cacheKey)) {
                    lyricsManager.currentLyrics = lyricsManager.cache.get(cacheKey);
                    lyricsManager.setIndicator(Boolean(lyricsManager.currentLyrics && (lyricsManager.currentLyrics.syncedLyrics || lyricsManager.currentLyrics.plainLyrics)));
                    lyricsManager.updateUI();
                    return lyricsManager.currentLyrics;
                }

                lyricsManager.isLoading = true;
                lyricsManager.currentLyrics = null;
                lyricsManager.activeLineIndex = -1;
                lyricsManager._desktopLines = [];
                lyricsManager._mobileLines = [];
                lyricsManager.setIndicator(false);
                lyricsManager.renderLoading();

                try {
                    const offlineData = await lyricsManager._readOfflineLyrics(track);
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
                        lyricsManager.currentLyrics = null;
                        lyricsManager.setIndicator(false);
                        lyricsManager.updateUI();
                        return null;
                    }

                    const data = await lyricsManager.fetchLyricsData(track);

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
                    console.warn('[DTunes] Lyrics fetch warning:', e);
                    lyricsManager.currentLyrics = null;
                    lyricsManager.setIndicator(false);
                    lyricsManager.updateUI();
                    return null;
                } finally {
                    lyricsManager.isLoading = false;
                }
            },

            setIndicator: (hasLyrics) => {
                const available = Boolean(hasLyrics);
                const dot = document.getElementById('lyrics-indicator-dot');
                if (dot) {
                    dot.style.opacity = available ? '1' : '0';
                }
                const badge = document.getElementById('lyrics-sync-badge');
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
                const desktopCont = document.getElementById('lyrics-scroll-container');
                if (desktopCont) desktopCont.innerHTML = placeholder;
                const mobileCont = document.getElementById('mobile-lyrics-scroll');
                if (mobileCont) mobileCont.innerHTML = placeholder;
                lyricsManager._desktopCont = desktopCont;
                lyricsManager._mobileCont = mobileCont;
                lyricsManager._desktopLines = [];
                lyricsManager._mobileLines = [];
            },

            updateUI: () => {
                const lyrics = lyricsManager.currentLyrics;
                const desktopCont = document.getElementById('lyrics-scroll-container');
                const mobileCont = document.getElementById('mobile-lyrics-scroll');
                lyricsManager._desktopCont = desktopCont;
                lyricsManager._mobileCont = mobileCont;
                lyricsManager._desktopLines = [];
                lyricsManager._mobileLines = [];

                const titleEl = document.getElementById('lyrics-modal-title');
                const artistEl = document.getElementById('lyrics-modal-artist');
                const artImg = document.getElementById('lyrics-modal-art-img');
                if (titleEl && state.currentTrack) titleEl.textContent = state.currentTrack.name || state.currentTrack.title || 'Unknown';
                if (artistEl && state.currentTrack) artistEl.textContent = state.currentTrack.artist || 'Unknown';
                if (artImg && state.currentTrack) {
                    const rawArt = state.currentTrack.img || 'DTunes.svg';
                    artImg.src = typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(rawArt) : rawArt;
                }

                if (!lyrics) {
                    const emptyHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-10 h-10 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold text-gray-300">No lyrics available for this track</span><span class="text-xs text-gray-500">Lyrics match based on track title and artist name</span></div>';
                    if (desktopCont) desktopCont.innerHTML = emptyHtml;
                    if (mobileCont) mobileCont.innerHTML = emptyHtml;
                    return;
                }

                if (lyrics.instrumental) {
                    const instHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9 19V6l12-2v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z"/></svg><span class="font-bold text-white text-base">Instrumental Piece</span><span class="text-xs text-gray-400">This track has no vocal lyrics. Enjoy the music!</span></div>';
                    if (desktopCont) desktopCont.innerHTML = instHtml;
                    if (mobileCont) mobileCont.innerHTML = instHtml;
                    return;
                }

                if (lyrics.parsedLines && lyrics.parsedLines.length > 0) {
                    const markup = lyrics.parsedLines.map((line, idx) => `
                        <button type="button" class="lyric-line" data-index="${idx}" data-time="${line.time}" data-action="player.seek" data-arg="${line.time}">
                            ${utils.escapeHtml(line.text)}
                        </button>
                    `).join('');
                    if (desktopCont) {
                        desktopCont.innerHTML = markup;
                        lyricsManager._desktopLines = Array.from(desktopCont.querySelectorAll('.lyric-line'));
                    }
                    if (mobileCont) {
                        mobileCont.innerHTML = markup;
                        lyricsManager._mobileLines = Array.from(mobileCont.querySelectorAll('.lyric-line'));
                    }
                    lyricsManager.activeLineIndex = -1;
                    lyricsManager.syncTime(audio.currentTime || 0, true);
                    return;
                }

                if (lyrics.plainLyrics) {
                    const plainHtml = `<div class="plain-lyrics-text">${utils.escapeHtml(lyrics.plainLyrics)}</div>`;
                    if (desktopCont) desktopCont.innerHTML = plainHtml;
                    if (mobileCont) mobileCont.innerHTML = plainHtml;
                }
            },

            syncTime: (currentTime, forceScroll = false) => {
                const lyrics = lyricsManager.currentLyrics;
                if (!lyrics || !lyrics.parsedLines || lyrics.parsedLines.length === 0) return;

                const desktopCont = lyricsManager._desktopCont || document.getElementById('lyrics-scroll-container');
                const mobileCont = lyricsManager._mobileCont || document.getElementById('mobile-lyrics-scroll') || document.getElementById('mobile-lyrics-container');
                const desktopVisible = Boolean(desktopCont && desktopCont.offsetParent !== null);
                const mobileVisible = Boolean(mobileCont && mobileCont.offsetParent !== null);

                // Bail out early when neither lyrics container is visible
                if (!desktopVisible && !mobileVisible && !forceScroll) return;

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

                applyClasses(desktopCont, lyricsManager._desktopLines, desktopVisible);
                applyClasses(mobileCont, lyricsManager._mobileLines, mobileVisible);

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

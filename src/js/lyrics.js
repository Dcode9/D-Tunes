        // ============================================
        // LYRICS ENGINE & INTERMIX-AWARE REAL-TIME SYNC
        // ============================================
        const lyricsManager = {
            currentLyrics: null,
            activeLineIndex: -1,
            isLoading: false,
            cache: new Map(),
            _fetchSeq: 0,
            _containers: [],
            _lineSets: [],
            _dividers: [],
            _scrollRafId: 0,
            _intermixPlan: null,
            _intermixTimeline: null, // Array of { side: 'A' | 'B', time: number, text: string }

            getCacheKey: (track) => {
                if (!track) return '';
                const trackTitle = track.title || track.name || '';
                const trackArtist = track.artist || track.primary_artists || '';
                return `${trackTitle}:::${trackArtist}`.toLowerCase();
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
                    if (!text) continue;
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

            _getAllContainers: () => {
                const ids = [
                    'sidebar-lyrics-scroll',
                    'fullscreen-lyrics-scroll',
                    'mobile-lyrics-scroll',
                    'lyrics-scroll-container',
                ];
                const out = [];
                for (let i = 0; i < ids.length; i++) {
                    const el = document.getElementById(ids[i]);
                    if (el) out.push(el);
                }
                return out;
            },

            _fetchLyricsDataOnly: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const trackTitle = track.title || track.name;
                const trackArtist = track.artist || track.primary_artists || '';
                const cacheKey = lyricsManager.getCacheKey(track);

                if (lyricsManager.cache.has(cacheKey)) {
                    return lyricsManager.cache.get(cacheKey);
                }

                try {
                    const queryParams = new URLSearchParams({
                        track: trackTitle,
                        artist: trackArtist,
                        album: track.album || '',
                        duration: String(track.duration || 0)
                    });
                    const res = await fetch(`/api/music/lyrics?${queryParams.toString()}`).catch(() => null);
                    let data = null;
                    if (res && res.ok) {
                        const json = await res.json();
                        if (json.success && json.lyrics) data = json.lyrics;
                    }

                    // Fallback to direct LRCLIB fetch if backend didn't find lyrics
                    if (!data || (!data.syncedLyrics && !data.plainLyrics && !data.instrumental)) {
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

                    if (data && data.syncedLyrics && (!Array.isArray(data.parsedLines) || data.parsedLines.length === 0)) {
                        data.parsedLines = lyricsManager.parseLrc(data.syncedLyrics);
                    }

                    if (data && (data.syncedLyrics || data.plainLyrics || data.instrumental)) {
                        lyricsManager.cache.set(cacheKey, data);
                        return data;
                    }
                    return null;
                } catch (e) {
                    console.warn('[DTunes] Lyrics fetch warning:', e);
                    return null;
                }
            },

            prefetchLyricsForTrack: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const data = await lyricsManager._fetchLyricsDataOnly(track);
                // If an Intermix plan is already waiting for this Track B, refresh the continuous lyrics view
                if (
                    data &&
                    lyricsManager._intermixPlan &&
                    lyricsManager._intermixPlan.trackB &&
                    lyricsManager._intermixPlan.trackB.id === track.id
                ) {
                    lyricsManager.updateUI(true);
                }
                return data;
            },

            setIntermixPlan: (plan) => {
                if (!plan || !plan.trackA || !plan.trackB) {
                    lyricsManager.clearIntermixPlan();
                    return;
                }
                const prev = lyricsManager._intermixPlan;
                const samePlan = prev &&
                    prev.trackA?.id === plan.trackA.id &&
                    prev.trackB?.id === plan.trackB.id &&
                    Math.abs((prev.aCutIn || 0) - (plan.aCutIn || 0)) < 0.05;
                lyricsManager._intermixPlan = plan;
                lyricsManager.prefetchLyricsForTrack(plan.trackB);
                if (!samePlan) {
                    lyricsManager.updateUI(true);
                }
            },

            clearIntermixPlan: (rerender = false) => {
                const hadPlan = Boolean(lyricsManager._intermixPlan);
                lyricsManager._intermixPlan = null;
                lyricsManager._intermixTimeline = null;
                lyricsManager._dividers = [];
                if (hadPlan && rerender) {
                    lyricsManager.updateUI(true);
                }
            },

            commitIntermixToTrackB: (trackB, currentTrackBTime = 0) => {
                if (!trackB) return;
                const key = lyricsManager.getCacheKey(trackB);
                const cachedB = lyricsManager.cache.get(key) || null;
                lyricsManager._intermixPlan = null;
                lyricsManager._intermixTimeline = null;
                lyricsManager._dividers = [];

                if (cachedB) {
                    lyricsManager.currentLyrics = cachedB;
                    lyricsManager.setIndicator(Boolean(cachedB.syncedLyrics || cachedB.plainLyrics));
                    lyricsManager.updateUI(true);
                    lyricsManager.syncTime(currentTrackBTime, true);
                } else {
                    lyricsManager.fetchLyricsForTrack(trackB);
                }
            },

            fetchLyricsForTrack: async (track) => {
                if (!track || (!track.title && !track.name)) return null;
                const seq = ++lyricsManager._fetchSeq;
                const cacheKey = lyricsManager.getCacheKey(track);

                // If an active Intermix bridge already owns this Track A -> Track B view, don't flash-reload!
                if (
                    lyricsManager._intermixPlan &&
                    lyricsManager._intermixPlan.trackB?.id === track.id &&
                    typeof window !== 'undefined' &&
                    window.automix &&
                    window.automix.isBridgeActive &&
                    window.automix.isBridgeActive()
                ) {
                    await lyricsManager.prefetchLyricsForTrack(track);
                    return lyricsManager.cache.get(cacheKey) || null;
                }

                // Clear stale Intermix plan if switching to an unrelated track
                if (
                    lyricsManager._intermixPlan &&
                    lyricsManager._intermixPlan.trackA?.id !== track.id &&
                    lyricsManager._intermixPlan.trackB?.id !== track.id
                ) {
                    lyricsManager._intermixPlan = null;
                    lyricsManager._intermixTimeline = null;
                }

                if (lyricsManager.cache.has(cacheKey)) {
                    lyricsManager.currentLyrics = lyricsManager.cache.get(cacheKey);
                    lyricsManager.setIndicator(Boolean(lyricsManager.currentLyrics && (lyricsManager.currentLyrics.syncedLyrics || lyricsManager.currentLyrics.plainLyrics)));
                    lyricsManager.updateUI();
                    return lyricsManager.currentLyrics;
                }

                lyricsManager.isLoading = true;
                lyricsManager.currentLyrics = null;
                lyricsManager.activeLineIndex = -1;
                lyricsManager._lineSets = [];
                lyricsManager._dividers = [];
                lyricsManager.setIndicator(false);
                lyricsManager.renderLoading();

                try {
                    const data = await lyricsManager._fetchLyricsDataOnly(track);
                    if (seq !== lyricsManager._fetchSeq) return null; // Stale request

                    lyricsManager.currentLyrics = data;
                    lyricsManager.setIndicator(Boolean(data && (data.syncedLyrics || data.plainLyrics)));
                    lyricsManager.updateUI();
                    return data;
                } catch (e) {
                    if (seq !== lyricsManager._fetchSeq) return null;
                    console.warn('[DTunes] Lyrics fetch warning:', e);
                    lyricsManager.currentLyrics = null;
                    lyricsManager.setIndicator(false);
                    lyricsManager.updateUI();
                    return null;
                } finally {
                    if (seq === lyricsManager._fetchSeq) {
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
                const isIntermixView = Boolean(lyricsManager._intermixTimeline && lyricsManager._intermixTimeline.some((l) => l.side === 'B'));
                const isSynced = Boolean(lyricsManager.currentLyrics?.syncedLyrics || isIntermixView);
                ['lyrics-sync-badge', 'sidebar-lyrics-sync-badge'].forEach((id) => {
                    const badge = document.getElementById(id);
                    if (!badge) return;
                    badge.classList.toggle('hidden', !available);
                    if (available) {
                        const label = isIntermixView ? 'Intermix Sync' : (isSynced ? 'Synced' : 'Plain');
                        const dotHtml = isSynced ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>' : '';
                        badge.innerHTML = `${dotHtml}<span>${label}</span>`;
                    }
                });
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
                const containers = lyricsManager._getAllContainers();
                lyricsManager._containers = containers;
                lyricsManager._lineSets = [];
                lyricsManager._dividers = [];
                for (let i = 0; i < containers.length; i++) {
                    containers[i].innerHTML = placeholder;
                }
            },

            handleLyricClick: (side, timeSec) => {
                const t = Number(timeSec);
                if (!Number.isFinite(t)) return;
                if (
                    typeof window !== 'undefined' &&
                    window.automix &&
                    typeof window.automix.seekToIntermixLyric === 'function' &&
                    (lyricsManager._intermixPlan || (window.automix.isBridgeActive && window.automix.isBridgeActive()))
                ) {
                    const handled = window.automix.seekToIntermixLyric(side || 'A', t);
                    if (handled) return;
                }
                if (typeof player !== 'undefined' && player.seek) {
                    player.seek(t);
                }
            },

            _buildIntermixLines: (lyricsA, plan) => {
                if (!plan || !plan.trackA || !plan.trackB) return null;
                const linesA = Array.isArray(lyricsA?.parsedLines) ? lyricsA.parsedLines : [];
                const lyricsB = lyricsManager.cache.get(lyricsManager.getCacheKey(plan.trackB)) || null;
                const linesB = Array.isArray(lyricsB?.parsedLines) ? lyricsB.parsedLines : [];

                if (!linesA.length && !linesB.length) return null;

                const cutEndA = (plan.aCutIn || 0) + (plan.overlapDur || 0) * 0.65;
                const filteredA = linesA
                    .filter((l) => l.time <= cutEndA)
                    .map((l) => ({ side: 'A', time: l.time, text: l.text }));

                const bFloor = Math.max(0, (plan.bStart || 0) - 0.5);
                const filteredB = linesB
                    .filter((l) => l.time >= bFloor)
                    .map((l) => ({ side: 'B', time: l.time, text: l.text }));

                return { linesA: filteredA, linesB: filteredB, hasB: filteredB.length > 0 };
            },

            updateUI: (preserveScroll = false) => {
                const lyrics = lyricsManager.currentLyrics;
                const containers = lyricsManager._getAllContainers();
                lyricsManager._containers = containers;
                lyricsManager._lineSets = [];
                lyricsManager._dividers = [];

                const titleEl = document.getElementById('lyrics-modal-title');
                const artistEl = document.getElementById('lyrics-modal-artist');
                const artImg = document.getElementById('lyrics-modal-art-img');
                if (titleEl && state.currentTrack) titleEl.textContent = state.currentTrack.name || state.currentTrack.title || 'Unknown';
                if (artistEl && state.currentTrack) artistEl.textContent = state.currentTrack.artist || 'Unknown';
                if (artImg && state.currentTrack) artImg.src = state.currentTrack.img || 'DTunes.svg';

                const plan = lyricsManager._intermixPlan;
                const planApplies = Boolean(
                    plan &&
                    state.currentTrack &&
                    (state.currentTrack.id === plan.trackA?.id || state.currentTrack.id === plan.trackB?.id)
                );

                // Intermix Dual-Track Continuous Lyrics Mode
                if (planApplies) {
                    const lyricsA = lyricsManager.cache.get(lyricsManager.getCacheKey(plan.trackA)) || lyrics;
                    const built = lyricsManager._buildIntermixLines(lyricsA, plan);
                    if (built && (built.linesA.length > 0 || built.linesB.length > 0)) {
                        const combined = [];
                        let htmlParts = [];
                        built.linesA.forEach((line) => {
                            const idx = combined.length;
                            combined.push(line);
                            htmlParts.push(
                                `<div class="lyric-line" data-index="${idx}" data-side="A" data-time="${line.time}" onclick="lyricsManager.handleLyricClick('A', ${line.time})">${utils.escapeHtml(line.text)}</div>`
                            );
                        });

                        const nextTitle = utils.escapeHtml(plan.trackB.name || plan.trackB.title || 'Up Next');
                        const nextImg = utils.escapeHtml(plan.trackB.img || 'DTunes.svg');
                        htmlParts.push(
                            `<div class="intermix-lyrics-divider" data-intermix-divider="1">` +
                                `<span class="intermix-lyrics-pill">` +
                                    `<img class="intermix-lyrics-thumb" src="${nextImg}" alt="" loading="lazy">` +
                                    `<span class="intermix-lyrics-tag">Intermix</span>` +
                                    `<span class="intermix-lyrics-next-title">${nextTitle}</span>` +
                                `</span>` +
                            `</div>`
                        );

                        if (built.linesB.length > 0) {
                            built.linesB.forEach((line) => {
                                const idx = combined.length;
                                combined.push(line);
                                htmlParts.push(
                                    `<div class="lyric-line intermix-next-line" data-index="${idx}" data-side="B" data-time="${line.time}" onclick="lyricsManager.handleLyricClick('B', ${line.time})">${utils.escapeHtml(line.text)}</div>`
                                );
                            });
                        } else {
                            htmlParts.push(`<div class="text-xs text-zinc-500 py-3">Seamless transition into ${nextTitle}</div>`);
                        }

                        const markup = htmlParts.join('');
                        lyricsManager._intermixTimeline = combined;
                        for (let i = 0; i < containers.length; i++) {
                            containers[i].innerHTML = markup;
                            lyricsManager._lineSets.push(Array.from(containers[i].querySelectorAll('.lyric-line')));
                            const div = containers[i].querySelector('.intermix-lyrics-divider');
                            if (div) lyricsManager._dividers.push(div);
                        }
                        lyricsManager.activeLineIndex = -1;
                        lyricsManager.setIndicator(true);

                        if (typeof window !== 'undefined' && window.automix && window.automix.isBridgeActive && window.automix.isBridgeActive() && window.automix.prepared?.bridge) {
                            lyricsManager.syncIntermixTime(window.automix.getBridgeElapsed(), window.automix.prepared.bridge, !preserveScroll);
                        } else if (typeof audio !== 'undefined' && audio) {
                            lyricsManager.syncTime(audio.currentTime || 0, !preserveScroll);
                        }
                        return;
                    }
                }

                lyricsManager._intermixTimeline = null;

                if (!lyrics) {
                    const emptyHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-10 h-10 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold text-gray-300">No lyrics available for this track</span><span class="text-xs text-gray-500">Lyrics match based on track title and artist name</span></div>';
                    for (let i = 0; i < containers.length; i++) containers[i].innerHTML = emptyHtml;
                    return;
                }

                if (lyrics.instrumental) {
                    const instHtml = '<div class="text-gray-400 my-auto text-sm py-16 flex flex-col items-center gap-3"><svg class="w-8 h-8 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M9 19V6l12-2v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z"/></svg><span class="font-bold text-white text-base">Instrumental Piece</span><span class="text-xs text-gray-400">This track has no vocal lyrics. Enjoy the music!</span></div>';
                    for (let i = 0; i < containers.length; i++) containers[i].innerHTML = instHtml;
                    return;
                }

                if (lyrics.parsedLines && lyrics.parsedLines.length > 0) {
                    const markup = lyrics.parsedLines.map((line, idx) => `
                        <div class="lyric-line" data-index="${idx}" data-time="${line.time}" onclick="lyricsManager.handleLyricClick('A', ${line.time})">
                            ${utils.escapeHtml(line.text)}
                        </div>
                    `).join('');
                    for (let i = 0; i < containers.length; i++) {
                        containers[i].innerHTML = markup;
                        lyricsManager._lineSets.push(Array.from(containers[i].querySelectorAll('.lyric-line')));
                    }
                    lyricsManager.activeLineIndex = -1;
                    lyricsManager.setIndicator(true);
                    if (typeof audio !== 'undefined' && audio) {
                        lyricsManager.syncTime(audio.currentTime || 0, true);
                    }
                    return;
                }

                if (lyrics.plainLyrics) {
                    const plainHtml = `<div class="plain-lyrics-text">${utils.escapeHtml(lyrics.plainLyrics)}</div>`;
                    for (let i = 0; i < containers.length; i++) containers[i].innerHTML = plainHtml;
                    lyricsManager.setIndicator(true);
                }
            },

            _applyActiveIndex: (newIndex, forceScroll = false) => {
                const containers = lyricsManager._containers.length ? lyricsManager._containers : lyricsManager._getAllContainers();
                const prevIndex = lyricsManager.activeLineIndex;
                if (newIndex === prevIndex && !forceScroll) return;
                lyricsManager.activeLineIndex = newIndex;

                const scrollTargets = [];
                for (let c = 0; c < containers.length; c++) {
                    const container = containers[c];
                    const lineElements = lyricsManager._lineSets[c];
                    if (!container || !lineElements || lineElements.length === 0) continue;
                    const isVisible = Boolean(container.offsetParent !== null);
                    if (!isVisible && !forceScroll) continue;

                    if (prevIndex >= 0 && newIndex === prevIndex + 1) {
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
                        for (let i = 0; i < lineElements.length; i++) {
                            lineElements[i].classList.toggle('past', i < newIndex);
                            lineElements[i].classList.toggle('active', i === newIndex);
                        }
                    } else {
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
                }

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
            },

            syncIntermixTime: (bridgeElapsed, bridge, forceScroll = false) => {
                if (!bridge) return;
                const inOverlap = bridgeElapsed >= bridge.preSec && bridgeElapsed <= bridge.tEnd;
                for (let i = 0; i < lyricsManager._dividers.length; i++) {
                    lyricsManager._dividers[i].classList.toggle('is-live', inOverlap);
                }

                const timeline = lyricsManager._intermixTimeline;
                if (!timeline || timeline.length === 0) {
                    // Fallback to standard sync if only single-track lyrics exist
                    const targetTime = bridgeElapsed >= bridge.tSwap
                        ? bridge.bPosAt(bridgeElapsed)
                        : (bridge.handoffInSec + bridgeElapsed);
                    lyricsManager.syncTime(targetTime, forceScroll);
                    return;
                }

                const containers = lyricsManager._containers.length ? lyricsManager._containers : lyricsManager._getAllContainers();
                const anyVisible = containers.some((c) => c && c.offsetParent !== null);
                if (!anyVisible && !forceScroll) return;

                const onSideB = bridgeElapsed >= bridge.tSwap;
                const tA = bridge.handoffInSec + bridgeElapsed;
                const tB = bridge.bPosAt(bridgeElapsed);

                let newIndex = -1;
                if (!onSideB) {
                    for (let i = 0; i < timeline.length; i++) {
                        if (timeline[i].side !== 'A') break;
                        if (tA >= timeline[i].time) newIndex = i;
                        else break;
                    }
                } else {
                    // Find last Side A index as baseline so Side A stays marked .past
                    let lastA = -1;
                    let foundB = -1;
                    for (let i = 0; i < timeline.length; i++) {
                        if (timeline[i].side === 'A') {
                            lastA = i;
                        } else if (tB >= timeline[i].time) {
                            foundB = i;
                        } else {
                            break;
                        }
                    }
                    newIndex = foundB >= 0 ? foundB : lastA;
                }

                lyricsManager._applyActiveIndex(newIndex, forceScroll);
            },

            syncTime: (currentTime, forceScroll = false) => {
                // When Intermix dual-track timeline is rendered during normal Track A playback
                if (lyricsManager._intermixTimeline && lyricsManager._intermixTimeline.length > 0) {
                    const containers = lyricsManager._containers.length ? lyricsManager._containers : lyricsManager._getAllContainers();
                    const anyVisible = containers.some((c) => c && c.offsetParent !== null);
                    if (!anyVisible && !forceScroll) return;

                    let newIndex = -1;
                    for (let i = 0; i < lyricsManager._intermixTimeline.length; i++) {
                        const item = lyricsManager._intermixTimeline[i];
                        if (item.side !== 'A') break;
                        if (currentTime >= item.time) newIndex = i;
                        else break;
                    }
                    lyricsManager._applyActiveIndex(newIndex, forceScroll);
                    return;
                }

                const lyrics = lyricsManager.currentLyrics;
                if (!lyrics || !lyrics.parsedLines || lyrics.parsedLines.length === 0) return;

                const containers = lyricsManager._containers.length ? lyricsManager._containers : lyricsManager._getAllContainers();
                const anyVisible = containers.some((c) => c && c.offsetParent !== null);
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

                lyricsManager._applyActiveIndex(newIndex, forceScroll);
            }
        };

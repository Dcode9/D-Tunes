        // Custom Volume Slider Synchronization
        window.updateVolumeUI = function(val) {
            const parsed = Number(val);
            const v = Math.max(0, Math.min(1, Number.isFinite(parsed) ? parsed : 0));
            const pct = (v * 100) + '%';
            const syncPair = (sliderId, fillId, edgeId, muteId, iconSize) => {
                const volSlider = document.getElementById(sliderId);
                const volFill = document.getElementById(fillId);
                const volEdge = document.getElementById(edgeId);
                const muteBtn = document.getElementById(muteId);
                if (volFill) volFill.style.width = pct;
                if (volEdge) volEdge.style.left = pct;
                if (volSlider && document.activeElement !== volSlider) volSlider.value = String(v);
                if (muteBtn) {
                    const isMuted = v <= 0.0001;
                    const stateName = isMuted ? 'muted' : (v < 0.5 ? 'low' : 'high');
                    muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false');
                    muteBtn.setAttribute('aria-label', isMuted ? 'Unmute' : 'Mute');
                    muteBtn.title = isMuted ? 'Unmute (M)' : 'Mute (M)';
                    muteBtn.classList.toggle('is-muted', isMuted);
                    if (muteBtn.dataset.volumeState !== stateName) {
                        muteBtn.dataset.volumeState = stateName;
                        const speakerBase = '<path d="M11 4.5a1 1 0 0 0-1.62-.78L5.2 7.5H3a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h2.2l4.18 3.78a1 1 0 0 0 1.62-.78V4.5z"/>';
                        let waves = '';
                        if (stateName === 'muted') {
                            waves = '<path d="M22 9l-6 6M16 9l6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';
                        } else if (stateName === 'low') {
                            waves = '<path d="M15.5 8.5a1 1 0 0 1 1.41 0 5 5 0 0 1 0 7.07 1 1 0 0 1-1.41-1.41 3 3 0 0 0 0-4.25 1 1 0 0 1 0-1.41z"/>';
                        } else {
                            waves = '<path d="M15.5 8.5a1 1 0 0 1 1.41 0 5 5 0 0 1 0 7.07 1 1 0 0 1-1.41-1.41 3 3 0 0 0 0-4.25 1 1 0 0 1 0-1.41z"/><path d="M18.6 5.4a1 1 0 0 1 1.41 0 9.5 9.5 0 0 1 0 13.2 1 1 0 0 1-1.41-1.42 7.5 7.5 0 0 0 0-10.36 1 1 0 0 1 0-1.42z"/>';
                        }
                        muteBtn.innerHTML = `<svg width="${iconSize}" height="${iconSize}" viewBox="0 0 24 24" fill="currentColor" data-volume-state="${stateName}" aria-hidden="true">${speakerBase}${waves}</svg>`;
                    }
                }
            };
            syncPair('volume-slider', 'volume-fill', 'volume-edge-marker', 'btn-volume-mute', 15);
            syncPair('fs-volume-slider', 'fs-volume-fill', 'fs-volume-edge-marker', 'fs-btn-volume-mute', 17);
        };

        let _cachedSeekEdgeEl = null;
        function paintPlayhead(progress) {
            const p = Math.max(0, Math.min(1, progress));
            currentProgress = p;
            if (!_cachedSeekEdgeEl || !_cachedSeekEdgeEl.isConnected) {
                _cachedSeekEdgeEl = document.getElementById('seek-edge-marker');
            }
            if (_cachedSeekEdgeEl) _cachedSeekEdgeEl.style.left = (p * 100) + '%';
            if (vizSeekTrack) vizSeekTrack.style.clipPath = `inset(0 0 0 ${p * 100}%)`;
            if (vizCanvas) {
                // Percentage-based clipping keeps the played waveform edge
                // glued to the needle marker regardless of layout/resize.
                vizCanvas.style.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`;
                lastClipProgress = p;
            }
        }

        function paintUpNextPreview() {
            const nextTrack = (typeof getUpcomingTrack === 'function') ? getUpcomingTrack() : null;
            const wrap = document.getElementById('queue-wrapper');
            const pill = document.getElementById('queue-preview-pill');
            if (!wrap || !pill || !nextTrack || state.queueExpanded) return false;
            if (pill.dataset.trackId !== String(nextTrack.id)) {
                pill.dataset.trackId = String(nextTrack.id);
                pill.className = 'np-pill';
                pill.innerHTML = ui.createNowPlayingInner(nextTrack, '', null, 'island', 'data-action="player.triggerUpNextHandoff"');
                if (typeof updateMarquees === 'function') updateMarquees();
            }
            wrap.classList.add('preview-expanded');
            return true;
        }

        async function initApp() {
            installGlobalImageFallback();

            const vCanvas = document.getElementById('visualizer-canvas'); visualizerCtx = vCanvas.getContext('2d');
            vizCanvas = vCanvas;
            vizSeekTrack = document.getElementById('seek-bar-track');
            resizeCanvas = () => {
                const container = document.getElementById('seek-bar-container'); const dpr = Math.min(window.devicePixelRatio || 1, 2);
                if (container && vCanvas) {
                    vCanvas.width = container.offsetWidth * dpr; vCanvas.height = container.offsetHeight * dpr;
                    visualizerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
                }
                const fsContainer = document.getElementById('fs-seek-bar-container');
                const fsCanvas = document.getElementById('fs-visualizer-canvas');
                if (fsContainer && fsCanvas) {
                    fsCanvas.width = fsContainer.offsetWidth * dpr;
                    fsCanvas.height = fsContainer.offsetHeight * dpr;
                }
                lastClipProgress = -1; // Force clipPath update on resize
                if (window.ui && ui.adjustQueueMaxHeight) ui.adjustQueueMaxHeight();
            };
            resizeCanvas();
            if (window.ResizeObserver) {
                const seekResizeObserver = new ResizeObserver(() => resizeCanvas());
                const seekContainer = document.getElementById('seek-bar-container');
                if (seekContainer) seekResizeObserver.observe(seekContainer);
            }

            deviceMode.apply();
            ui.setMobileNavActive('home');
            ui.updateMobileSearchPosition();

            const searchShell = document.getElementById('search-shell');
            if (searchShell) {
                searchShell.addEventListener('click', (e) => {
                    if (!deviceMode.isMobileUI()) return;
                    if (e.target.closest('.mobile-search-cancel')) return;
                    if (document.body.classList.contains('mobile-search-open')) return;
                    e.preventDefault();
                    haptics.trigger('selection');
                    ui.openMobileSearch();
                });
            }

            // Keep haptics user-driven by triggering only on direct pointer interactions.
            document.addEventListener('pointerdown', (e) => {
                const control = e.target.closest('button, [onclick], #mobile-nav [data-nav]');
                if (!control) return;
                if (control.tagName === 'BUTTON' && (control.disabled || control.classList.contains('disabled'))) return;

                const id = (control.id || '').toLowerCase();
                const nav = (control.dataset?.nav || '').toLowerCase();
                const clickExpr = (control.getAttribute('onclick') || '').toLowerCase();
                const semantic = `${id} ${nav} ${clickExpr}`;

                if (/delete|remove|error|danger/.test(semantic)) {
                    haptics.trigger('warning');
                    return;
                }
                if (/toggleplay|playsongbyid|playcontext|playplaylist|btn-play|btn-next|btn-prev|next|prev/.test(semantic)) {
                    haptics.trigger('medium');
                    return;
                }
                if (/togglelike|like|shuffle|repeat/.test(semantic)) {
                    haptics.trigger('light');
                    return;
                }
                if (/openmobilesearch|closemobilesearch|switchview|scrolltolibrary|togglemodal|settings|profile|search|home|library/.test(semantic)) {
                    haptics.trigger('selection');
                    return;
                }

                haptics.trigger('selection');
            }, { passive: true });

            if ('virtualKeyboard' in navigator) {
                try {
                    navigator.virtualKeyboard.overlaysContent = true;
                    navigator.virtualKeyboard.addEventListener('geometrychange', () => ui.updateMobileSearchPosition());
                } catch (e) {}
            }

            if (window.visualViewport) {
                const onViewportChange = () => ui.updateMobileSearchPosition();
                window.visualViewport.addEventListener('resize', onViewportChange);
                window.visualViewport.addEventListener('scroll', onViewportChange);
            }

            const seekBar = document.getElementById('seek-bar'); const container = document.getElementById('seek-bar-container'); const tooltip = document.getElementById('seek-tooltip');
            const setDragging = (dragging) => {
                state.isDragging = dragging;
                if (container) container.classList.toggle('is-pressed', dragging);
                if (!dragging) persist.save();
            };

            const initVolSlider = document.getElementById('volume-slider');
            if (initVolSlider) {
                initVolSlider.addEventListener('input', (e) => {
                    if (window.player && window.player.setVolume) {
                        player.setVolume(e.target.value);
                    }
                });
                let initialVol = Number.isFinite(audio.volume) ? audio.volume : 1;
                if (!Number.isFinite(window.dtunesVolume)) {
                    try {
                        const savedVolRaw = localStorage.getItem('dtunes_volume');
                        if (savedVolRaw !== null && savedVolRaw !== '') {
                            const parsedVol = Number(savedVolRaw);
                            if (Number.isFinite(parsedVol) && parsedVol >= 0 && parsedVol <= 1) {
                                initialVol = parsedVol;
                            }
                        }
                    } catch (_) {}
                    audio.volume = initialVol;
                    if (initialVol > 0 && window.player) {
                        window.player._lastNonZeroVolume = initialVol;
                    }
                } else {
                    initialVol = window.dtunesVolume;
                }
                window.updateVolumeUI(initialVol);
            }
            audio.addEventListener('volumechange', () => {
                if (Number.isFinite(window.dtunesVolume)) return;
                const nextVol = audio.muted ? 0 : (Number.isFinite(audio.volume) ? audio.volume : 1);
                window.updateVolumeUI(nextVol);
            });

            const nextBtn = document.getElementById('btn-next');
            if (nextBtn) {
                nextBtn.addEventListener('pointerenter', () => {
                    state.nextBtnHover = true;
                    paintUpNextPreview();
                });
                nextBtn.addEventListener('pointerleave', () => {
                    state.nextBtnHover = false;
                    const remaining = (audio.duration || 0) - (audio.currentTime || 0);
                    const nearEnd = Number.isFinite(audio.duration) && audio.duration > 12 && audio.currentTime > 3 && remaining <= 5 && remaining > 0.15;
                    if (!nearEnd) {
                        state.upNextTriggered = false;
                        document.getElementById('queue-wrapper')?.classList.remove('preview-expanded');
                    }
                });
            }

            let playheadRafId = null;
            const stopPlayheadTick = () => {
                if (playheadRafId !== null) {
                    cancelAnimationFrame(playheadRafId);
                    playheadRafId = null;
                }
            };
            const tickPlayhead = () => {
                playheadRafId = null;
                if (document.hidden || !state.playing || audio.paused || audio.ended) return;
                const isTransitioning = (typeof trackTransition !== 'undefined' && trackTransition.active);
                if (!state.isDragging && !state.isGlidingToStart && !isTransitioning && Number.isFinite(audio.duration) && audio.duration > 0) {
                    paintPlayhead(audio.currentTime / audio.duration);
                }
                playheadRafId = requestAnimationFrame(tickPlayhead);
            };
            const startPlayheadTick = () => {
                if (document.hidden || !state.playing || audio.paused || audio.ended) return;
                if (playheadRafId === null) {
                    playheadRafId = requestAnimationFrame(tickPlayhead);
                }
            };
            audio.addEventListener('play', () => {
                startPlayheadTick();
                if (!document.hidden && typeof viz !== 'undefined' && viz.start) viz.start();
            });
            audio.addEventListener('playing', () => {
                startPlayheadTick();
                if (!document.hidden && typeof viz !== 'undefined' && viz.start) viz.start();
            });
            audio.addEventListener('pause', () => {
                stopPlayheadTick();
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    paintPlayhead(audio.currentTime / audio.duration);
                }
                if (typeof viz !== 'undefined' && viz.drawStatic) viz.drawStatic();
            });
            audio.addEventListener('ended', () => {
                stopPlayheadTick();
                if (typeof viz !== 'undefined' && viz.drawStatic) viz.drawStatic();
            });
            audio.addEventListener('seeked', () => {
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    paintPlayhead(audio.currentTime / audio.duration);
                }
                if (typeof viz !== 'undefined') {
                    if (state.playing && !audio.paused && !document.hidden && viz.start) viz.start();
                    else if (viz.drawStatic) viz.drawStatic();
                }
                startPlayheadTick();
            });
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) {
                    stopPlayheadTick();
                    if (typeof viz !== 'undefined' && viz.stop) viz.stop();
                } else if (state.playing && !audio.paused && !audio.ended) {
                    startPlayheadTick();
                    if (typeof viz !== 'undefined' && viz.start) viz.start();
                } else {
                    if (Number.isFinite(audio.duration) && audio.duration > 0) {
                        paintPlayhead(audio.currentTime / audio.duration);
                    }
                    if (typeof viz !== 'undefined' && viz.drawStatic) viz.drawStatic();
                }
            });

            seekBar.addEventListener('mousedown', () => setDragging(true));
            seekBar.addEventListener('pointerdown', () => setDragging(true));
            seekBar.addEventListener('touchstart', () => setDragging(true), { passive: true });

            const volContainer = document.getElementById('volume-slider-container');
            if (container) {
                container.addEventListener('mousedown', () => container.classList.add('is-pressed'));
                container.addEventListener('pointerdown', () => container.classList.add('is-pressed'));
                container.addEventListener('touchstart', () => container.classList.add('is-pressed'), { passive: true });
            }
            if (volContainer) {
                volContainer.addEventListener('mousedown', () => volContainer.classList.add('is-pressed'));
                volContainer.addEventListener('pointerdown', () => volContainer.classList.add('is-pressed'));
                volContainer.addEventListener('touchstart', () => volContainer.classList.add('is-pressed'), { passive: true });
            }
            const endDragging = () => {
                if (state.isDragging) setDragging(false);
                container?.classList.remove('is-pressed');
                volContainer?.classList.remove('is-pressed');
            };
            window.addEventListener('mouseup', endDragging);
            window.addEventListener('pointerup', endDragging);
            window.addEventListener('pointercancel', endDragging);
            window.addEventListener('touchend', endDragging, { passive: true });
            window.addEventListener('touchcancel', endDragging, { passive: true });
            window.addEventListener('blur', endDragging);

            const currTimeEl = document.getElementById('seek-current-time');
            const durTimeEl = document.getElementById('seek-duration-time');
            const fsCurrEl = document.getElementById('fs-curr-time');
            const fsDurEl = document.getElementById('fs-dur-time');

            seekBar.addEventListener('input', () => {
                if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
                const nextTime = parseFloat(seekBar.value);
                if (!Number.isFinite(nextTime)) return;
                audio.currentTime = nextTime;
                if (typeof syncPlayheadAndTimes === 'function') {
                    syncPlayheadAndTimes(nextTime, audio.duration, { syncInputs: true });
                } else {
                    paintPlayhead(nextTime / audio.duration);
                    if (currTimeEl) currTimeEl.textContent = utils.formatTime(Math.floor(nextTime));
                }
                updateMediaPosition();
                if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                    lyricsManager.syncTime(nextTime, true);
                }
                if (typeof viz !== 'undefined') viz.start();
            });

            seekBar.addEventListener('change', () => {
                if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
                const nextTime = parseFloat(seekBar.value);
                if (!Number.isFinite(nextTime)) return;
                audio.currentTime = nextTime;
                if (typeof syncPlayheadAndTimes === 'function') {
                    syncPlayheadAndTimes(nextTime, audio.duration, { syncInputs: true });
                } else {
                    if (currTimeEl) currTimeEl.textContent = utils.formatTime(Math.floor(nextTime));
                    paintPlayhead(nextTime / audio.duration);
                }
                updateMediaPosition();
                if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                    lyricsManager.syncTime(nextTime, true);
                }
                if (typeof viz !== 'undefined') viz.start();
                setDragging(false);
            });

            const fsSeekBar = document.getElementById('fs-seek-bar');
            const fsSeekEdgeEl = document.getElementById('fs-seek-edge-marker');
            const fsVisualizerEl = document.getElementById('fs-visualizer-canvas');
            const fsSeekOldEl = document.getElementById('fs-seek-progress');
            const queueWrapEl = document.getElementById('queue-wrapper');

            if (fsSeekBar) {
                const applyFsSeek = (commit) => {
                    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
                    const nextTime = parseFloat(fsSeekBar.value);
                    if (!Number.isFinite(nextTime)) return;
                    audio.currentTime = nextTime;
                    if (typeof syncPlayheadAndTimes === 'function') {
                        syncPlayheadAndTimes(nextTime, audio.duration, { syncInputs: true });
                    } else {
                        const pct = (nextTime / audio.duration) * 100;
                        if (fsSeekEdgeEl) fsSeekEdgeEl.style.left = `${pct}%`;
                        if (fsVisualizerEl) fsVisualizerEl.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
                        if (fsSeekOldEl) fsSeekOldEl.style.width = `${pct}%`;
                        if (fsCurrEl) fsCurrEl.textContent = utils.formatTime(Math.floor(nextTime));
                        paintPlayhead(nextTime / audio.duration);
                        if (seekBar && document.activeElement !== seekBar) seekBar.value = nextTime;
                    }
                    updateMediaPosition();
                    if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                        lyricsManager.syncTime(nextTime, true);
                    }
                    if (typeof viz !== 'undefined') viz.start();
                    if (commit) setDragging(false);
                };
                fsSeekBar.addEventListener('mousedown', () => setDragging(true));
                fsSeekBar.addEventListener('pointerdown', () => setDragging(true));
                fsSeekBar.addEventListener('touchstart', () => setDragging(true), { passive: true });
                fsSeekBar.addEventListener('input', () => applyFsSeek(false));
                fsSeekBar.addEventListener('change', () => applyFsSeek(true));
            }

            const syncDurationDisplay = () => {
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    seekBar.max = audio.duration;
                    if (fsSeekBar) fsSeekBar.max = audio.duration;
                    const formattedDur = utils.formatTime(audio.duration);
                    if (durTimeEl) durTimeEl.textContent = formattedDur;
                    if (fsDurEl) fsDurEl.textContent = formattedDur;
                    updateMediaPosition();
                }
            };
            audio.addEventListener('loadedmetadata', () => {
                syncDurationDisplay();
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    primeNextTrack();
                }
            });
            audio.addEventListener('durationchange', syncDurationDisplay);

            let hoverFrame = 0;
            let hoverPoint = null;
            const applyHover = () => {
                hoverFrame = 0;
                const point = hoverPoint;
                if (!point || !state.loaded || !audio.duration) return;
                const rect = container.getBoundingClientRect();
                if (point.y - rect.top < rect.height / 2) { state.hoverProgress = -1; tooltip.classList.remove('visible'); return; }
                const progress = Math.max(0, Math.min(1, (point.x - rect.left) / rect.width)); state.hoverProgress = progress; state.lastHoverProgress = progress;
                const hoverTime = progress * audio.duration; tooltip.textContent = `${Math.floor(hoverTime / 60)}:${Math.floor(hoverTime % 60).toString().padStart(2, '0')}`;
                tooltip.style.left = `${(point.x - rect.left)}px`; tooltip.classList.add('visible');
            };
            container.addEventListener('mousemove', (e) => {
                if (!state.loaded || !audio.duration) return;
                hoverPoint = { x: e.clientX, y: e.clientY };
                if (!hoverFrame) hoverFrame = requestAnimationFrame(applyHover);
            });
            container.addEventListener('mouseleave', () => {
                if (hoverFrame) cancelAnimationFrame(hoverFrame);
                hoverFrame = 0; hoverPoint = null;
                state.hoverProgress = -1; tooltip.classList.remove('visible');
            });

            // Mobile compact player: drag horizontally to preview and slide into previous/next track.
            let touchStartX = 0; let touchStartY = 0; let touchDeltaX = 0; let touchDeltaY = 0; let compactSwipeActive = false;
            const island = document.getElementById('info-island');
            const activeArea = document.getElementById('player-active-area');
            const resetCompactSwipe = () => {
                compactSwipeActive = false;
                touchDeltaX = 0;
                touchDeltaY = 0;
                activeArea?.style.setProperty('--swipe-x', '0px');
                activeArea?.classList.remove('swiping', 'swipe-left', 'swipe-right', 'commit-next', 'commit-prev');
            };
            island.addEventListener('touchstart', e => {
                if (!deviceMode.isMobileUI() || !state.currentTrack || document.body.classList.contains('mobile-player-open') || e.target.closest('button')) return;
                touchStartX = e.changedTouches[0].screenX;
                touchStartY = e.changedTouches[0].screenY;
                touchDeltaX = 0;
                touchDeltaY = 0;
                compactSwipeActive = true;
                ui.renderCompactSwipePreview();
                activeArea?.classList.add('swiping');
            }, {passive: true});
            island.addEventListener('touchmove', e => {
                if (!compactSwipeActive || !deviceMode.isMobileUI() || document.body.classList.contains('mobile-player-open')) return;
                touchDeltaX = e.changedTouches[0].screenX - touchStartX;
                touchDeltaY = e.changedTouches[0].screenY - touchStartY;
                if (Math.abs(touchDeltaX) < 8 && Math.abs(touchDeltaY) < 8) return;
                if (Math.abs(touchDeltaX) > Math.abs(touchDeltaY)) {
                    const clamped = Math.max(-112, Math.min(112, touchDeltaX));
                    activeArea?.style.setProperty('--swipe-x', `${clamped}px`);
                    activeArea?.classList.toggle('swipe-left', clamped < -12);
                    activeArea?.classList.toggle('swipe-right', clamped > 12);
                }
            }, {passive: true});
            island.addEventListener('touchend', e => {
                if (!deviceMode.isMobileUI() || !state.currentTrack || document.body.classList.contains('mobile-player-open')) return;
                if (e.target.closest('button')) { resetCompactSwipe(); return; }
                const touchEndX = e.changedTouches[0].screenX; const touchEndY = e.changedTouches[0].screenY;
                const deltaX = touchEndX - touchStartX; const deltaY = touchEndY - touchStartY;

                if (Math.abs(deltaX) < 12 && Math.abs(deltaY) < 12) {
                    resetCompactSwipe();
                    haptics.pulse('medium');
                    ui.toggleMobilePlayer(true);
                    return;
                }

                if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 56) {
                    haptics.pulse('soft');
                    const goNext = deltaX < 0;
                    activeArea?.classList.add(goNext ? 'commit-next' : 'commit-prev');
                    activeArea?.style.setProperty('--swipe-x', goNext ? '-130%' : '130%');
                    setTimeout(() => {
                        if (goNext) player.next(); else player.prev();
                        resetCompactSwipe();
                    }, 170);
                } else if (deltaY < -40) {
                    resetCompactSwipe();
                    haptics.pulse('medium');
                    ui.toggleMobilePlayer(true);
                } else {
                    resetCompactSwipe();
                }
            }, {passive: true});
            island.addEventListener('touchcancel', resetCompactSwipe, {passive: true});

            const albumTrack = document.getElementById('album-carousel-track') || document.getElementById('album-art-wrapper');
            let albumSwipeStart = null;
            const resetAlbumSwipe = () => {
                albumSwipeStart = null;
                if (albumTrack) {
                    albumTrack.style.transition = '';
                    albumTrack.style.setProperty('--album-swipe-x', '0px');
                    albumTrack.style.transform = 'translate3d(0, 0, 0)';
                    albumTrack.classList.remove('album-swiping');
                }
                const currCard = document.getElementById('curr-art-card');
                const prevCard = document.getElementById('peek-prev-card');
                const nextCard = document.getElementById('peek-next-card');
                if (currCard) { currCard.style.transform = ''; currCard.style.opacity = ''; }
                if (prevCard) { prevCard.style.transform = ''; prevCard.style.opacity = ''; }
                if (nextCard) { nextCard.style.transform = ''; nextCard.style.opacity = ''; }
            };

            const albumSwipeContainer = document.getElementById('album-art-wrapper') || albumTrack;
            albumSwipeContainer?.addEventListener('touchstart', e => {
                if (!deviceMode.isMobileUI() || !document.body.classList.contains('mobile-player-open') || !state.currentTrack) return;
                const touch = e.changedTouches[0];
                albumSwipeStart = { x: touch.clientX, y: touch.clientY, startTime: Date.now() };
                if (albumTrack) {
                    albumTrack.classList.add('album-swiping');
                    albumTrack.style.transition = 'none';
                }
                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
            }, { passive: true });

            albumSwipeContainer?.addEventListener('touchmove', e => {
                if (!albumSwipeStart || !albumTrack) return;
                const touch = e.changedTouches[0];
                let dx = touch.clientX - albumSwipeStart.x;
                const dy = touch.clientY - albumSwipeStart.y;

                if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
                    if (e.cancelable) e.preventDefault();

                    const prevTrack = typeof player !== 'undefined' && player.getPreviousTrack ? player.getPreviousTrack() : null;
                    const nextTrack = typeof player !== 'undefined' && player.getUpcomingTrack ? player.getUpcomingTrack() : null;

                    // Add resistance if swiping towards an empty direction
                    if ((dx > 0 && !prevTrack) || (dx < 0 && !nextTrack)) {
                        dx = dx * 0.28;
                    }

                    albumTrack.style.setProperty('--album-swipe-x', `${dx}px`);
                    albumTrack.style.transform = `translate3d(${dx}px, 0, 0)`;

                    const prevCard = document.getElementById('peek-prev-card');
                    const nextCard = document.getElementById('peek-next-card');
                    const currCard = document.getElementById('curr-art-card');
                    const absDx = Math.abs(dx);
                    const progress = Math.min(1.0, absDx / 280);

                    if (currCard) {
                        const currScale = Math.max(0.88, 1.0 - progress * 0.12);
                        const currOpacity = Math.max(0.65, 1.0 - progress * 0.35);
                        currCard.style.transform = `scale(${currScale})`;
                        currCard.style.opacity = `${currOpacity}`;
                    }

                    if (dx > 0 && prevCard) {
                        const s = Math.min(1.0, 0.90 + progress * 0.10);
                        const op = Math.min(1.0, 0.75 + progress * 0.25);
                        prevCard.style.transform = `scale(${s})`;
                        prevCard.style.opacity = `${op}`;
                    }
                    if (dx < 0 && nextCard) {
                        const s = Math.min(1.0, 0.90 + progress * 0.10);
                        const op = Math.min(1.0, 0.75 + progress * 0.25);
                        nextCard.style.transform = `scale(${s})`;
                        nextCard.style.opacity = `${op}`;
                    }
                }
            }, { passive: false });

            albumSwipeContainer?.addEventListener('touchend', e => {
                if (!albumSwipeStart || !albumTrack) return;
                const touch = e.changedTouches[0];
                const dx = touch.clientX - albumSwipeStart.x;
                const dy = touch.clientY - albumSwipeStart.y;
                const duration = Math.max(1, Date.now() - albumSwipeStart.startTime);
                const vx = Math.abs(dx) / duration;
                const isCommitted = (Math.abs(dx) > 60 || vx > 0.42) && Math.abs(dx) > Math.abs(dy) * 1.1;

                const prevTrack = typeof player !== 'undefined' && player.getPreviousTrack ? player.getPreviousTrack() : null;
                const nextTrack = typeof player !== 'undefined' && player.getUpcomingTrack ? player.getUpcomingTrack() : null;
                const goNext = dx < 0;
                const targetTrack = goNext ? nextTrack : prevTrack;

                if (isCommitted && targetTrack) {
                    albumTrack.classList.remove('album-swiping');
                    albumTrack.style.transition = 'transform 0.26s cubic-bezier(0.2, 0.8, 0.2, 1)';
                    const slideTarget = goNext ? 'calc(-100% - 18px)' : 'calc(100% + 18px)';
                    albumTrack.style.setProperty('--album-swipe-x', slideTarget);
                    albumTrack.style.transform = `translate3d(${slideTarget}, 0, 0)`;
                    haptics.pulse('soft');

                    setTimeout(() => {
                        // Instantly swap current artwork image and reset carousel position without backwards animation
                        const currImg = document.getElementById('curr-art-img');
                        if (currImg && (targetTrack.img || targetTrack.image)) {
                            currImg.src = sanitizeImageUrl(targetTrack.img || targetTrack.image);
                        }
                        albumTrack.style.transition = 'none';
                        albumTrack.style.setProperty('--album-swipe-x', '0px');
                        albumTrack.style.transform = 'translate3d(0, 0, 0)';

                        if (goNext) player.next(); else player.prev();

                        requestAnimationFrame(() => {
                            setTimeout(() => {
                                if (albumTrack) albumTrack.style.transition = '';
                                resetAlbumSwipe();
                                if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
                            }, 50);
                        });
                    }, 250);
                } else {
                    albumTrack.classList.remove('album-swiping');
                    albumTrack.style.transition = 'transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1)';
                    albumTrack.style.setProperty('--album-swipe-x', '0px');
                    albumTrack.style.transform = 'translate3d(0, 0, 0)';
                    const currCard = document.getElementById('curr-art-card');
                    const prevCard = document.getElementById('peek-prev-card');
                    const nextCard = document.getElementById('peek-next-card');
                    if (currCard) { currCard.style.transition = 'transform 0.24s ease, opacity 0.24s ease'; currCard.style.transform = ''; currCard.style.opacity = ''; }
                    if (prevCard) { prevCard.style.transition = 'transform 0.24s ease, opacity 0.24s ease'; prevCard.style.transform = ''; prevCard.style.opacity = ''; }
                    if (nextCard) { nextCard.style.transition = 'transform 0.24s ease, opacity 0.24s ease'; nextCard.style.transform = ''; nextCard.style.opacity = ''; }
                    setTimeout(resetAlbumSwipe, 260);
                }
            }, { passive: true });

            albumSwipeContainer?.addEventListener('touchcancel', resetAlbumSwipe, { passive: true });

            // Expanded mobile player: pull down on header to collapse
            const playerFooter = document.getElementById('player-footer');
            const mobileHeader = document.querySelector('.mobile-player-header');
            let expandedPlayerTouchStartY = 0;

            const resetExpandedPlayerScroll = () => {
                if (playerFooter) playerFooter.scrollTop = 0;
            };

            mobileHeader?.addEventListener('touchstart', e => {
                if (!deviceMode.isMobileUI() || !document.body.classList.contains('mobile-player-open')) return;
                expandedPlayerTouchStartY = e.changedTouches[0].clientY;
            }, {passive: true});

            mobileHeader?.addEventListener('touchmove', e => {
                if (!deviceMode.isMobileUI() || !document.body.classList.contains('mobile-player-open') || !expandedPlayerTouchStartY) return;
                const pullDistance = e.changedTouches[0].clientY - expandedPlayerTouchStartY;
                if (pullDistance > 55) {
                    expandedPlayerTouchStartY = 0;
                    haptics.pulse('soft');
                    ui.toggleMobilePlayer(false);
                }
            }, {passive: true});

            mobileHeader?.addEventListener('touchend', () => {
                expandedPlayerTouchStartY = 0;
            }, {passive: true});

            document.addEventListener('mobile-player-opened', resetExpandedPlayerScroll);

            // Native drag listeners replaced with smooth pointer reorder system in ui.initQueuePointerReorder

            let swipeSongStart = null;
            document.addEventListener('touchstart', (e) => {
                const row = e.target.closest('.swipe-song');
                if (!row || e.target.closest('button, input, select, textarea')) return;
                const touch = e.changedTouches[0];
                const card = row.querySelector('.swipe-song-card') || row;
                const revealLeft = row.querySelector('.swipe-reveal-left');
                const revealRight = row.querySelector('.swipe-reveal-right');

                swipeSongStart = {
                    row,
                    card,
                    revealLeft,
                    revealRight,
                    startX: touch.clientX,
                    startY: touch.clientY,
                    dx: 0,
                    dy: 0,
                    isSwiping: false,
                    hapticFired: false
                };
            }, { passive: true });

            document.addEventListener('touchmove', (e) => {
                if (!swipeSongStart) return;
                const touch = e.changedTouches[0];
                const dx = touch.clientX - swipeSongStart.startX;
                const dy = touch.clientY - swipeSongStart.startY;
                swipeSongStart.dx = dx;
                swipeSongStart.dy = dy;

                if (!swipeSongStart.isSwiping) {
                    if (Math.abs(dx) > 7 && Math.abs(dx) > Math.abs(dy)) {
                        swipeSongStart.isSwiping = true;
                        swipeSongStart.row.classList.add('is-swiping');
                        swipeSongStart.card.style.transition = 'none';
                        if (swipeSongStart.revealLeft) swipeSongStart.revealLeft.style.transition = 'none';
                        if (swipeSongStart.revealRight) swipeSongStart.revealRight.style.transition = 'none';
                    } else if (Math.abs(dy) > 7) {
                        swipeSongStart = null;
                        return;
                    }
                }

                if (swipeSongStart.isSwiping) {
                    if (e.cancelable) e.preventDefault();

                    const clamped = Math.max(-140, Math.min(140, dx));
                    swipeSongStart.card.style.setProperty('--swipe-card-x', `${clamped}px`);
                    swipeSongStart.card.style.transform = `translate3d(${clamped}px, 0, 0)`;

                    const revealWidth = Math.abs(clamped);
                    const iconScale = Math.min(1, Math.max(0, revealWidth / 36));
                    const textProgress = Math.min(1, Math.max(0, (revealWidth - 40) / 36));

                    if (clamped > 0) {
                        if (swipeSongStart.revealLeft) {
                            swipeSongStart.revealLeft.style.width = `${clamped}px`;
                            const icon = swipeSongStart.revealLeft.querySelector('svg');
                            const text = swipeSongStart.revealLeft.querySelector('span');
                            if (icon) {
                                icon.style.transform = `scale(${iconScale})`;
                                icon.style.opacity = iconScale > 0.1 ? '1' : '0';
                            }
                            if (text) {
                                text.style.opacity = `${textProgress}`;
                                text.style.transform = `translate3d(${(1 - textProgress) * -8}px, 0, 0)`;
                            }
                        }
                        if (swipeSongStart.revealRight) {
                            swipeSongStart.revealRight.style.width = '0px';
                        }
                    } else {
                        if (swipeSongStart.revealRight) {
                            swipeSongStart.revealRight.style.width = `${revealWidth}px`;
                            const icon = swipeSongStart.revealRight.querySelector('svg');
                            const text = swipeSongStart.revealRight.querySelector('span');
                            if (icon) {
                                icon.style.transform = `scale(${iconScale})`;
                                icon.style.opacity = iconScale > 0.1 ? '1' : '0';
                            }
                            if (text) {
                                text.style.opacity = `${textProgress}`;
                                text.style.transform = `translate3d(${(1 - textProgress) * 8}px, 0, 0)`;
                            }
                        }
                        if (swipeSongStart.revealLeft) {
                            swipeSongStart.revealLeft.style.width = '0px';
                        }
                    }

                    if (Math.abs(clamped) >= 65 && !swipeSongStart.hapticFired) {
                        swipeSongStart.hapticFired = true;
                        haptics.pulse('soft');
                    } else if (Math.abs(clamped) < 65 && swipeSongStart.hapticFired) {
                        swipeSongStart.hapticFired = false;
                    }
                }
            }, { passive: false });

            const finishSwipe = (stateObj, isCommitted) => {
                if (!stateObj) return;
                const { row, card, revealLeft, revealRight, dx } = stateObj;
                row.classList.remove('is-swiping');

                const duration = '0.26s';
                const ease = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
                if (revealLeft) {
                    revealLeft.style.transition = `width ${duration} ${ease}`;
                    const icon = revealLeft.querySelector('svg');
                    const text = revealLeft.querySelector('span');
                    if (icon) icon.style.transition = `transform ${duration} ${ease}, opacity ${duration} ${ease}`;
                    if (text) text.style.transition = `transform ${duration} ${ease}, opacity ${duration} ${ease}`;
                }
                if (revealRight) {
                    revealRight.style.transition = `width ${duration} ${ease}`;
                    const icon = revealRight.querySelector('svg');
                    const text = revealRight.querySelector('span');
                    if (icon) icon.style.transition = `transform ${duration} ${ease}, opacity ${duration} ${ease}`;
                    if (text) text.style.transition = `transform ${duration} ${ease}, opacity ${duration} ${ease}`;
                }

                if (isCommitted) {
                    const song = songStore.get(row.dataset.storeId);
                    if (song) {
                        haptics.pulse('medium');
                        const isSearch = !document.getElementById('view-search')?.classList.contains('hidden') ||
                                         document.body.classList.contains('mobile-search-open');
                        if (isSearch && typeof searchManager !== 'undefined' && searchManager.addToRecentSearches) {
                            searchManager.addToRecentSearches(song);
                        }
                        if (dx > 0) {
                            player.addNext(song);
                        } else {
                            player.addToQueue(song);
                        }
                    }
                }

                card.style.setProperty('--swipe-card-x', '0px');
                card.style.transform = 'translate3d(0, 0, 0)';
                if (revealLeft) revealLeft.style.width = '0px';
                if (revealRight) revealRight.style.width = '0px';

                setTimeout(() => {
                    card.style.transition = '';
                    if (revealLeft) {
                        revealLeft.style.transition = '';
                        const icon = revealLeft.querySelector('svg');
                        const text = revealLeft.querySelector('span');
                        if (icon) { icon.style.transition = ''; icon.style.transform = ''; }
                        if (text) { text.style.transition = ''; text.style.opacity = ''; text.style.transform = ''; }
                    }
                    if (revealRight) {
                        revealRight.style.transition = '';
                        const icon = revealRight.querySelector('svg');
                        const text = revealRight.querySelector('span');
                        if (icon) { icon.style.transition = ''; icon.style.transform = ''; }
                        if (text) { text.style.transition = ''; text.style.opacity = ''; text.style.transform = ''; }
                    }
                }, 280);
            };

            document.addEventListener('touchend', (e) => {
                if (!swipeSongStart) return;
                const stateObj = swipeSongStart;
                swipeSongStart = null;

                if (!stateObj.isSwiping) return;

                const isCommitted = Math.abs(stateObj.dx) >= 65;
                finishSwipe(stateObj, isCommitted);
                if (e.cancelable) e.preventDefault();
            }, { passive: false });

            document.addEventListener('touchcancel', () => {
                if (swipeSongStart) {
                    finishSwipe(swipeSongStart, false);
                    swipeSongStart = null;
                }
            }, { passive: true });

            // Touch swiping / dragging for overflowing marquee text
            let marqueeTouchStart = null;
            document.addEventListener('touchstart', (e) => {
                const container = e.target.closest('.marquee-container.is-overflowing');
                if (!container) return;
                const text = container.querySelector('.marquee-text');
                if (!text) return;

                const touch = e.changedTouches[0];
                const computed = window.getComputedStyle(text);
                const matrix = new DOMMatrixReadOnly(computed.transform);
                marqueeTouchStart = {
                    container,
                    text,
                    startX: touch.clientX,
                    startMatrixX: matrix.m41 || 0,
                    scrollDist: parseFloat(text.style.getPropertyValue('--scroll-dist')) || 0,
                    moved: false
                };
            }, { passive: true });

            document.addEventListener('touchmove', (e) => {
                if (!marqueeTouchStart) return;
                const touch = e.changedTouches[0];
                const dx = touch.clientX - marqueeTouchStart.startX;
                if (Math.abs(dx) > 4) {
                    marqueeTouchStart.moved = true;
                    marqueeTouchStart.text.style.animationPlayState = 'paused';
                    const maxScroll = marqueeTouchStart.scrollDist; // negative e.g. -120px
                    const clampedX = Math.max(maxScroll - 12, Math.min(12, marqueeTouchStart.startMatrixX + dx));
                    marqueeTouchStart.text.style.transform = `translateX(${clampedX}px)`;
                }
            }, { passive: true });

            document.addEventListener('touchend', () => {
                if (!marqueeTouchStart) return;
                const { text, moved } = marqueeTouchStart;
                marqueeTouchStart = null;
                if (moved) {
                    setTimeout(() => {
                        text.style.transform = '';
                        text.style.animationPlayState = 'running';
                    }, 1200);
                }
            }, { passive: true });

            let lastPersistSecond = -1;
            let lastRenderedSecond = -1;
            audio.addEventListener('timeupdate', () => {
                if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) lyricsManager.syncTime(audio.currentTime);
                if (window.listeningSession) listeningSession.update();
                if (Number.isFinite(audio.duration) && audio.duration > 0 && !state.isDragging) {
                    if (document.activeElement !== seekBar) seekBar.value = audio.currentTime;
                    paintPlayhead(audio.currentTime / audio.duration);
                    if (state.playing && !document.hidden && !isVizLoopRunning && typeof viz !== 'undefined' && viz.start) {
                        viz.start();
                    }

                    const currentSecond = Math.floor(audio.currentTime || 0);
                    if (currentSecond !== lastRenderedSecond) {
                        lastRenderedSecond = currentSecond;
                        const formattedCurr = utils.formatTime(currentSecond);
                        if (currTimeEl) currTimeEl.textContent = formattedCurr;
                        if (state.fullscreenMode && fsCurrEl) fsCurrEl.textContent = formattedCurr;
                    }
                    if (state.fullscreenMode) {
                        const pct = (audio.currentTime / audio.duration) * 100;
                        if (fsSeekBar && document.activeElement !== fsSeekBar) fsSeekBar.value = audio.currentTime;
                        if (fsSeekEdgeEl) fsSeekEdgeEl.style.left = `${pct}%`;
                        if (fsVisualizerEl) fsVisualizerEl.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
                        if (fsSeekOldEl) fsSeekOldEl.style.width = `${pct}%`;
                    }

                    if (currentProgress >= 0.9 && state.currentTrack && recommendationEvents.completedSongId !== state.currentTrack.id) {
                        recommendationEvents.completedSongId = state.currentTrack.id;
                        recommendationEvents.record('play_complete', state.currentTrack, {
                            playDurationSeconds: currentSecond,
                            songDurationSeconds: Math.floor(audio.duration),
                        });
                    }

                    if (currentSecond % 5 === 0 && currentSecond !== lastPersistSecond) {
                        lastPersistSecond = currentSecond;
                        if (typeof persist.savePosition === 'function') {
                            persist.savePosition();
                        } else {
                            persist.save();
                        }
                    }

                    // Up Next appears in the last ~5 seconds, and also while Next is hovered.
                    const timeRemaining = audio.duration - audio.currentTime;
                    const hasNext = Boolean(getUpcomingTrack());
                    const wrap = queueWrapEl || document.getElementById('queue-wrapper');
                    const nearEnd = Number.isFinite(audio.duration) && audio.duration > 12 && audio.currentTime > 3 && timeRemaining <= 5 && timeRemaining > 0.15 && hasNext;

                    if (nearEnd && !state.queueExpanded) {
                        if (!state.upNextTriggered) {
                            state.upNextTriggered = true;
                            primeNextTrack();
                        }
                        paintUpNextPreview();
                    } else if (!state.nextBtnHover && state.upNextTriggered && timeRemaining > 5) {
                        state.upNextTriggered = false;
                        if (wrap) wrap.classList.remove('preview-expanded');
                    }
                }
            });
            
            // Seamless Swap Out Track Animation
            audio.addEventListener('ended', () => {
                resetSeekbarAndTimes(null);
                if (state.currentTrack && recommendationEvents.completedSongId !== state.currentTrack.id) {
                    recommendationEvents.completedSongId = state.currentTrack.id;
                    recommendationEvents.record('play_complete', state.currentTrack, {
                        playDurationSeconds: Math.floor(audio.duration || audio.currentTime || 0),
                        songDurationSeconds: Math.floor(audio.duration || 0),
                    });
                }

                // If sleep timer is set to end-of-track, pause and finish
                if (sleepTimer.onTrackEnded()) {
                    return;
                }

                if (state.repeat === 2) {
                    audio.currentTime = 0;
                    requestPlay();
                    state.upNextTriggered = false;
                    return;
                }

                if (typeof player !== 'undefined' && player.triggerUpNextHandoff) {
                    player.triggerUpNextHandoff();
                } else {
                    player.next();
                }
            });

            // Unified Modal Lifecycle Registry (ordered top-to-bottom by stacking priority)
            let _lastModalTriggerEl = null;
            const MODAL_REGISTRY = [
                { id: 'confirm-action-modal', close: () => { if (typeof ui.closeConfirmModal === 'function') ui.closeConfirmModal(false); else document.getElementById('confirm-action-modal')?.classList.add('hidden'); } },
                { id: 'playlist-delete-confirm-modal', close: () => { if (typeof ui.cancelDeletePlaylistModal === 'function') ui.cancelDeletePlaylistModal(); else document.getElementById('playlist-delete-confirm-modal')?.classList.add('hidden'); } },
                { id: 'ai-report-modal', close: () => { if (window.aiReportManager && typeof aiReportManager.closeReportModal === 'function') aiReportManager.closeReportModal(); else document.getElementById('ai-report-modal')?.classList.add('hidden'); } },
                { id: 'review-submit-modal', close: () => { if (window.reviewsManager && typeof reviewsManager.closeSubmitModal === 'function') reviewsManager.closeSubmitModal(); else document.getElementById('review-submit-modal')?.classList.add('hidden'); } },
                { id: 'equalizer-modal', close: () => ui.toggleEqualizerModal(false) },
                { id: 'share-modal', close: () => { if (window.shareManager && typeof shareManager.closeModal === 'function') shareManager.closeModal(); else document.getElementById('share-modal')?.classList.add('hidden'); } },
                { id: 'changelog-modal', close: () => ui.toggleChangelogModal(false) },
                { id: 'ytmusic-modal', close: () => { if (typeof ui.toggleYtMusicModal === 'function') ui.toggleYtMusicModal(false); else document.getElementById('ytmusic-modal')?.classList.add('hidden'); } },
                { id: 'spotify-modal', close: () => ui.toggleSpotifyModal(false) },
                { id: 'playlist-editor-modal', close: () => ui.togglePlaylistEditorModal(false) },
                { id: 'playlist-selector-modal', close: () => document.getElementById('playlist-selector-modal')?.classList.add('hidden') },
                { id: 'playlist-modal', close: () => ui.toggleModal(false) },
                { id: 'vibe-mix-modal', close: () => ui.toggleVibeMixModal(false) },
                { id: 'sleep-timer-modal', close: () => ui.toggleSleepTimerModal(false) },
                { id: 'profile-modal', close: () => ui.toggleProfileModal(false) }
            ];

            const getTopOpenModal = () => {
                for (let i = 0; i < MODAL_REGISTRY.length; i++) {
                    const entry = MODAL_REGISTRY[i];
                    const el = document.getElementById(entry.id);
                    if (el && !el.classList.contains('hidden')) return { entry, el };
                }
                return null;
            };
            const isAnyModalOpen = () => Boolean(getTopOpenModal());
            const closeTopModal = () => {
                const top = getTopOpenModal();
                if (!top) return false;
                try { top.entry.close(); } catch (_) { top.el.classList.add('hidden'); }
                if (!isAnyModalOpen() && _lastModalTriggerEl && _lastModalTriggerEl.isConnected && typeof _lastModalTriggerEl.focus === 'function') {
                    const restoreEl = _lastModalTriggerEl;
                    _lastModalTriggerEl = null;
                    try { restoreEl.focus({ preventScroll: true }); } catch (_) { try { restoreEl.focus(); } catch (__) {} }
                }
                return true;
            };
            document.addEventListener('click', (e) => {
                if (!isAnyModalOpen() && e.target && typeof e.target.closest === 'function') {
                    const trigger = e.target.closest('button, a[href], [role="button"], [tabindex]');
                    if (trigger) _lastModalTriggerEl = trigger;
                }
            }, true);
            window.DTUNES_MODAL_REGISTRY = MODAL_REGISTRY;
            window.DTUNES_IS_ANY_MODAL_OPEN = isAnyModalOpen;
            window.DTUNES_CLOSE_TOP_MODAL = closeTopModal;

            // Single-Source Keyboard Shortcut Map (drives tooltips, Settings reference, and keydown dispatch)
            const SHORTCUT_MAP = [
                { id: 'play-pause', group: 'playback', label: 'Play / Pause', keys: ['Space', 'K'], tooltips: [{ id: 'btn-play', text: 'Play / Pause (Space / K)' }, { id: 'fs-btn-play', text: 'Play / Pause (Space / K)' }] },
                { id: 'shuffle', group: 'playback', label: 'Shuffle', keys: ['S'], tooltips: [] },
                { id: 'repeat', group: 'playback', label: 'Repeat', keys: ['R'], tooltips: [] },
                { id: 'prev', group: 'playback', label: 'Previous Track', keys: ['Shift+A', 'Shift+←'], tooltips: [{ id: 'btn-prev', text: 'Previous Track (Shift+A)' }, { id: 'fs-btn-prev', text: 'Previous Track (Shift+A)' }] },
                { id: 'next', group: 'playback', label: 'Next Track', keys: ['Shift+D', 'Shift+→'], tooltips: [{ id: 'btn-next', text: 'Next Track (Shift+D)' }, { id: 'fs-btn-next', text: 'Next Track (Shift+D)' }] },
                { id: 'mute', group: 'playback', label: 'Mute / Unmute', keys: ['M'], tooltips: [{ id: 'btn-mute', text: 'Mute / Unmute (M)' }] },
                { id: 'seek-5', group: 'navigation', label: 'Seek -5s / +5s', keys: ['A', 'D'], tooltips: [] },
                { id: 'seek-10', group: 'navigation', label: 'Seek -10s / +10s', keys: ['J', 'Shift+L'], tooltips: [] },
                { id: 'volume', group: 'navigation', label: 'Volume Up / Down', keys: ['↑', '↓'], tooltips: [] },
                { id: 'overlays', group: 'navigation', label: 'Lyrics / Queue / EQ', keys: ['L', 'Q', 'E'], tooltips: [{ id: 'btn-lyrics', text: 'Lyrics (L)' }, { id: 'fs-btn-lyrics', text: 'Lyrics (L)' }, { id: 'btn-queue-desktop', text: 'Queue (Q)' }, { id: 'btn-equalizer', text: 'Equalizer (E)' }] },
                { id: 'fs-search', group: 'navigation', label: 'Fullscreen / Search', keys: ['F', '/'], tooltips: [{ id: 'btn-fullscreen', text: 'Fullscreen Player (F)' }] },
                { id: 'close-modal', group: 'navigation', label: 'Close any modal', keys: ['Esc'], tooltips: [] }
            ];
            window.DTUNES_SHORTCUT_MAP = SHORTCUT_MAP;

            const hydrateShortcutUI = () => {
                SHORTCUT_MAP.forEach((item) => {
                    (item.tooltips || []).forEach(({ id, text }) => {
                        const el = document.getElementById(id);
                        if (el) el.title = text;
                    });
                });
                const refEl = document.getElementById('settings-shortcuts-reference');
                if (!refEl) return;
                const renderGroup = (heading, items) => `
                    <div class="space-y-2.5">
                        <div class="text-[11px] font-bold uppercase tracking-wider text-zinc-500">${heading}</div>
                        <div class="space-y-2">
                            ${items.map((item) => `
                                <div class="flex items-center justify-between gap-3 py-1">
                                    <span class="text-xs text-zinc-300 font-medium">${utils.escapeHtml(item.label)}</span>
                                    <span class="flex items-center gap-1.5 flex-shrink-0">
                                        ${item.keys.map((k) => `<kbd class="dt-keycap">${utils.escapeHtml(k)}</kbd>`).join('<span class="text-[10px] text-zinc-500">/</span>')}
                                    </span>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                `;
                const playbackItems = SHORTCUT_MAP.filter((s) => s.group === 'playback');
                const navItems = SHORTCUT_MAP.filter((s) => s.group === 'navigation');
                refEl.innerHTML = renderGroup('Playback', playbackItems) + renderGroup('Navigation & Overlays', navItems);
            };

            // Global Cross-Platform Keyboard Shortcuts (Windows / macOS / Web)
            const SPACE_BYPASS_SELECTOR = 'button, a[href], select, summary, input, textarea, [contenteditable], [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"], [role="combobox"], [role="listbox"], [role="slider"]';
            const ARROW_BYPASS_SELECTOR = 'select, input, textarea, [contenteditable], [role="slider"], [role="listbox"], [role="menu"], [role="radiogroup"], [role="tablist"], [role="combobox"]';
            const PLAYER_SHORTCUTS = Object.freeze({
                togglePlay: Object.freeze({ keys: [' ', 'k'], hint: 'Space / K', label: 'Play / Pause', buttonIds: ['btn-play', 'fs-btn-play'] }),
                shuffle: Object.freeze({ keys: ['s'], hint: 'S', label: 'Shuffle', buttonIds: ['btn-shuffle', 'fs-btn-shuffle'] }),
                repeat: Object.freeze({ keys: ['r'], hint: 'R', label: 'Repeat', buttonIds: ['btn-repeat', 'fs-btn-repeat'] }),
                prev: Object.freeze({ keys: ['shift+arrowleft', 'shift+a'], hint: 'Shift+ArrowLeft', label: 'Previous Track', buttonIds: ['btn-prev', 'fs-btn-prev'] }),
                next: Object.freeze({ keys: ['shift+arrowright', 'shift+d'], hint: 'Shift+ArrowRight', label: 'Next Track', buttonIds: ['btn-next', 'fs-btn-next'] }),
                lyrics: Object.freeze({ keys: ['l'], hint: 'L', label: 'Lyrics', buttonIds: ['btn-lyrics'] }),
                equalizer: Object.freeze({ keys: ['e'], hint: 'E', label: 'Studio Equalizer & Bass Control', buttonIds: ['btn-equalizer'] }),
                queue: Object.freeze({ keys: ['q'], hint: 'Q', label: 'Queue', buttonIds: ['btn-queue-desktop'] }),
                mute: Object.freeze({ keys: ['m'], hint: 'M', label: 'Mute', buttonIds: ['btn-volume-mute'] }),
                fullscreen: Object.freeze({ keys: ['f'], hint: 'F', label: 'Full Screen', buttonIds: [] }),
                search: Object.freeze({ keys: ['/'], hint: '/', label: 'Search', buttonIds: [] })
            });
            if (typeof window !== 'undefined') {
                window.PLAYER_SHORTCUTS = PLAYER_SHORTCUTS;
            }
            const syncPlayerShortcutTooltips = () => {
                Object.values(PLAYER_SHORTCUTS).forEach((entry) => {
                    const title = `${entry.label} (${entry.hint})`;
                    (entry.buttonIds || []).forEach((id) => {
                        const el = document.getElementById(id);
                        if (el) el.title = title;
                    });
                });
            };
            const SINGLE_CHAR_SHORTCUTS = new Set([' ', 'a', 'd', 'j', 'k', 'l', 'f', 'q', 'e', '/', 'm', 's', 'r']);
            const MEDIA_KEYS = new Set(['mediaplaypause', 'mediatracknext', 'mediatrackprevious', 'mediastop']);

            document.addEventListener('keydown', (e) => {
                if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
                const key = String(e.key || '').toLowerCase();
                // Block background single-key/arrow shortcuts while any modal dialog is open
                if (key !== 'escape' && typeof isAnyModalOpen === 'function' && isAnyModalOpen() && !MEDIA_KEYS.has(key)) return;
                const target = e.target;
                const hasClosest = Boolean(target && typeof target.closest === 'function');
                const tagName = target && target.tagName ? String(target.tagName).toUpperCase() : '';
                if (
                    key !== 'escape' &&
                    target &&
                    (tagName === 'INPUT' ||
                        tagName === 'TEXTAREA' ||
                        tagName === 'SELECT' ||
                        target.isContentEditable ||
                        (hasClosest && target.closest('input, textarea, select, [contenteditable]')))
                ) {
                    return;
                }
                if (key === ' ' && hasClosest && target.closest(SPACE_BYPASS_SELECTOR)) return;
                if (
                    (key === 'arrowup' || key === 'arrowdown' || key === 'arrowleft' || key === 'arrowright') &&
                    hasClosest &&
                    target.closest(ARROW_BYPASS_SELECTOR)
                ) {
                    return;
                }
                if (state.keyboardShortcutsEnabled === false && SINGLE_CHAR_SHORTCUTS.has(key)) return;

                switch(key) {
                    case ' ':
                        e.preventDefault();
                        player.togglePlay();
                        break;
                    case 'arrowleft':
                    case 'a':
                        if (e.shiftKey) player.prev();
                        else player.seek(audio.currentTime - 5);
                        break;
                    case 'arrowright':
                    case 'd':
                        if (e.shiftKey) player.next();
                        else player.seek(audio.currentTime + 5);
                        break;
                    case 'arrowup':
                        e.preventDefault();
                        player.setVolume((Number.isFinite(window.dtunesVolume) ? window.dtunesVolume : audio.volume) + 0.05);
                        break;
                    case 'arrowdown':
                        e.preventDefault();
                        player.setVolume((Number.isFinite(window.dtunesVolume) ? window.dtunesVolume : audio.volume) - 0.05);
                        break;
                    case 'j':
                        player.seek(audio.currentTime - 10);
                        break;
                    case 'k':
                        player.togglePlay();
                        break;
                    case 'l':
                        if (e.shiftKey) {
                            player.seek(audio.currentTime + 10);
                        } else {
                            ui.toggleSidebarLyrics();
                        }
                        break;
                    case 's':
                        if (player.toggleShuffle) player.toggleShuffle();
                        break;
                    case 'r':
                        if (player.toggleRepeat) player.toggleRepeat();
                        break;
                    case 'f':
                        ui.toggleFullscreenPlayer();
                        break;
                    case 'q':
                        ui.toggleQueueBarButton();
                        break;
                    case 'e':
                        ui.toggleEqualizerModal();
                        break;
                    case '/':
                        e.preventDefault();
                        const searchInp = document.getElementById('search-input');
                        if (searchInp) {
                            searchInp.focus();
                            searchInp.select();
                        }
                        break;
                    case 'm':
                        player.toggleMute();
                        break;
                    case 'escape': {
                        const dd = typeof document !== 'undefined' && document.getElementById ? document.getElementById('profile-dropdown') : null;
                        if (dd && dd.classList && !dd.classList.contains('hidden')) {
                            if (typeof ui.closeProfileDropdown === 'function') ui.closeProfileDropdown();
                            else dd.classList.add('hidden');
                            const trigger = document.getElementById('btn-header-avatar');
                            if (trigger && typeof trigger.focus === 'function') {
                                try { trigger.focus({ preventScroll: true }); } catch (_) { try { trigger.focus(); } catch (__) {} }
                            }
                            return;
                        }
                        const deleteModal = document.getElementById('playlist-delete-confirm-modal');
                        if (deleteModal && deleteModal.classList && !deleteModal.classList.contains('hidden')) {
                            if (typeof ui.cancelDeletePlaylistModal === 'function') ui.cancelDeletePlaylistModal();
                            else deleteModal.classList.add('hidden');
                            return;
                        }
                        if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.dismissTop === 'function') {
                            if (overlayStack.dismissTop({ fromEscape: true })) return;
                        }
                        if (typeof closeTopModal === 'function' && closeTopModal()) return;
                        if (state.fullscreenMode) {
                            ui.toggleFullscreenPlayer(false);
                            return;
                        }
                        if (typeof closeTopModal !== 'function') {
                            ui.toggleEqualizerModal(false);
                        }
                        if (typeof document !== 'undefined' && document.body && document.body.classList && document.body.classList.contains('mobile-player-open')) {
                            ui.toggleMobilePlayer(false);
                            return;
                        }
                        if (typeof ui.closeQueueRowMenu === 'function' && ui._queueRowMenuState && ui._queueRowMenuState.open) { ui.closeQueueRowMenu(true); return; }
                        if (state.songDetailsExpanded) { ui.toggleSongDetails(); return; }
                        if (state.queueExpanded && !deviceMode.isMobileUI()) ui.toggleQueue(false);
                        break;
                    }
                    case 'mediaplaypause':
                        player.togglePlay();
                        break;
                    case 'mediatracknext':
                        player.next();
                        break;
                    case 'mediatrackprevious':
                        player.prev();
                        break;
                    case 'mediastop':
                        if (state.playing) player.togglePlay();
                        break;
                }
            });

            // Android Hardware Back Button / Swipe-Back Navigation (popstate)
            // Register fallback DOM overlays on overlayStack so Escape closes any open modal top-down
            // even if opened outside its toggle helper.
            if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.registerFallback === 'function') {
                const isModalOpen = (id) => {
                    const el = document.getElementById(id);
                    return Boolean(el && !el.classList.contains('hidden'));
                };
                const registerModalFallback = (id, closeFn, bodyClasses = []) => {
                    overlayStack.registerFallback({
                        id,
                        bodyClasses,
                        isOpen: () => isModalOpen(id),
                        close: closeFn,
                    });
                };

                registerModalFallback('confirm-action-modal', () => {
                    if (typeof ui.closeConfirmModal === 'function') ui.closeConfirmModal(false);
                    else document.getElementById('confirm-action-modal')?.classList.add('hidden');
                });
                registerModalFallback('playlist-delete-confirm-modal', () => {
                    if (typeof ui.cancelDeletePlaylistModal === 'function') ui.cancelDeletePlaylistModal();
                    else document.getElementById('playlist-delete-confirm-modal')?.classList.add('hidden');
                });
                registerModalFallback('context-menu', () => {
                    if (typeof ctxMenu !== 'undefined' && typeof ctxMenu.close === 'function') ctxMenu.close({ fromStack: true });
                    else document.getElementById('context-menu')?.classList.add('hidden');
                }, ['mobile-context-open']);
                registerModalFallback('share-modal', () => {
                    if (typeof shareManager !== 'undefined' && typeof shareManager.closeModal === 'function') shareManager.closeModal({ fromStack: true });
                    else document.getElementById('share-modal')?.classList.add('hidden');
                });
                registerModalFallback('ai-report-modal', () => {
                    if (typeof aiReportManager !== 'undefined' && typeof aiReportManager.closeReportModal === 'function') aiReportManager.closeReportModal({ fromStack: true });
                    else document.getElementById('ai-report-modal')?.classList.add('hidden');
                });
                registerModalFallback('review-submit-modal', () => {
                    if (typeof reviewsManager !== 'undefined' && typeof reviewsManager.closeSubmitModal === 'function') reviewsManager.closeSubmitModal({ fromStack: true });
                    else document.getElementById('review-submit-modal')?.classList.add('hidden');
                });
                registerModalFallback('sleep-timer-modal', () => ui.toggleSleepTimerModal(false, { fromStack: true }));
                registerModalFallback('playlist-editor-modal', () => ui.togglePlaylistEditorModal(false, { fromStack: true }));
                registerModalFallback('playlist-selector-modal', () => {
                    if (typeof ctxMenu !== 'undefined' && typeof ctxMenu.closePlaylistSelector === 'function') ctxMenu.closePlaylistSelector({ fromStack: true });
                    else document.getElementById('playlist-selector-modal')?.classList.add('hidden');
                });
                registerModalFallback('playlist-modal', () => ui.toggleModal(false, { fromStack: true }));
                registerModalFallback('create-playlist-modal', () => document.getElementById('create-playlist-modal')?.classList.add('hidden'));
                registerModalFallback('profile-modal', () => ui.toggleProfileModal(false, { fromStack: true }));
                registerModalFallback('vibe-mix-modal', () => ui.toggleVibeMixModal(false, { fromStack: true }));
                registerModalFallback('spotify-modal', () => ui.toggleSpotifyModal(false, { fromStack: true }));
                registerModalFallback('ytmusic-modal', () => ui.toggleYtMusicModal(false, { fromStack: true }));
                registerModalFallback('changelog-modal', () => ui.toggleChangelogModal(false, { fromStack: true }));
                registerModalFallback('equalizer-modal', () => ui.toggleEqualizerModal(false, { fromStack: true }));
                overlayStack.registerFallback({
                    id: 'fullscreen-player',
                    isOpen: () => Boolean(state.fullscreenMode),
                    close: () => ui.toggleFullscreenPlayer(false, { fromStack: true }),
                });
                overlayStack.registerFallback({
                    id: 'mobile-player',
                    bodyClasses: ['mobile-player-open', 'mobile-player-closing'],
                    isOpen: () => Boolean(document.body && document.body.classList.contains('mobile-player-open')),
                    close: () => ui.toggleMobilePlayer(false, { fromStack: true }),
                });
                overlayStack.registerFallback({
                    id: 'song-details',
                    isOpen: () => Boolean(state.songDetailsExpanded),
                    close: () => { if (state.songDetailsExpanded) ui.toggleSongDetails(null, { fromStack: true }); },
                });
                overlayStack.registerFallback({
                    id: 'desktop-queue',
                    isOpen: () => Boolean(state.queueExpanded && !(typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI())),
                    close: () => ui.toggleQueue(false, { fromStack: true }),
                });
            }

            const dismissOpenOverlayOnPopstate = (event) => {
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.handlePopstate === 'function') {
                    if (overlayStack.handlePopstate(event)) return true;
                }
                if (closeTopModal()) return true;
                return false;
            };

            // Strict Scrolling Isolation: Bind wheel listener only on .horizontal-scroll elements
            // so vertical page scrolling on document remains 100% compositor-threaded.
            const bindShelfWheelListener = (scrollShelf) => {
                if (!scrollShelf || scrollShelf._wheelListenerBound) return;
                scrollShelf._wheelListenerBound = true;
                scrollShelf.addEventListener('wheel', (e) => {
                    const isHorizontalIntent = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
                    if (isHorizontalIntent) {
                        const canScrollLeft = scrollShelf.scrollLeft > 0;
                        const canScrollRight = scrollShelf.scrollLeft < (scrollShelf.scrollWidth - scrollShelf.clientWidth - 1);
                        const delta = e.shiftKey ? e.deltaY : e.deltaX;
                        if ((delta < 0 && canScrollLeft) || (delta > 0 && canScrollRight)) {
                            e.preventDefault();
                            scrollShelf.style.scrollBehavior = 'auto';
                            scrollShelf.scrollLeft += delta;
                            clearTimeout(scrollShelf._wheelTimer);
                            scrollShelf._wheelTimer = setTimeout(() => {
                                scrollShelf.style.scrollBehavior = '';
                            }, 120);
                        }
                    }
                }, { passive: false });
            };

            // Desktop Mouse Drag-to-Scroll & Panning
            let activeDragShelf = null;
            let dragStartX = 0;
            let dragStartScrollLeft = 0;
            let isDraggingShelf = false;

            document.addEventListener('pointerdown', (e) => {
                if (e.pointerType !== 'mouse' || e.button !== 0) return;
                const shelf = e.target.closest('.horizontal-scroll');
                if (!shelf) return;
                activeDragShelf = shelf;
                dragStartX = e.clientX;
                dragStartScrollLeft = shelf.scrollLeft;
                isDraggingShelf = false;
            });

            document.addEventListener('pointermove', (e) => {
                if (!activeDragShelf) return;
                const deltaX = e.clientX - dragStartX;
                if (!isDraggingShelf && Math.abs(deltaX) > 4) {
                    isDraggingShelf = true;
                    activeDragShelf.classList.add('is-dragging');
                    activeDragShelf.style.scrollBehavior = 'auto';
                }
                if (isDraggingShelf) {
                    activeDragShelf.scrollLeft = dragStartScrollLeft - deltaX;
                }
            });

            const endShelfDrag = () => {
                if (!activeDragShelf) return;
                const shelf = activeDragShelf;
                activeDragShelf = null;
                shelf.classList.remove('is-dragging');
                shelf.style.scrollBehavior = '';
                if (isDraggingShelf) {
                    isDraggingShelf = false;
                    // Suppress accidental click on song cards when ending a mouse drag gesture
                    const captureClick = (clickEvt) => {
                        clickEvt.stopPropagation();
                        clickEvt.preventDefault();
                        window.removeEventListener('click', captureClick, true);
                    };
                    window.addEventListener('click', captureClick, true);
                    setTimeout(() => window.removeEventListener('click', captureClick, true), 60);
                }
            };

            document.addEventListener('pointerup', endShelfDrag);
            document.addEventListener('pointercancel', endShelfDrag);

            // Desktop Shelf Navigation Chevrons (< and >) & Permanent Edge Blur Updates
            // Batched in write -> read -> write phases to eliminate layout thrashing.
            let shelfNavScheduled = false;
            window.setupShelfNavButtons = () => {
                if (shelfNavScheduled) return;
                shelfNavScheduled = true;
                requestAnimationFrame(() => {
                    shelfNavScheduled = false;
                    const items = [];
                    const wrappers = document.querySelectorAll('.relative.group\\/track');

                    // Phase 1: DOM writes (attach missing nav buttons & listeners)
                    for (let i = 0; i < wrappers.length; i++) {
                        const wrapper = wrappers[i];
                        const shelf = wrapper.querySelector('.horizontal-scroll');
                        if (!shelf) continue;

                        bindShelfWheelListener(shelf);

                        let prevBtn = wrapper.querySelector('.shelf-nav-prev');
                        if (!prevBtn) {
                            prevBtn = document.createElement('button');
                            prevBtn.type = 'button';
                            prevBtn.className = 'shelf-nav-btn shelf-nav-prev';
                            prevBtn.setAttribute('aria-label', 'Scroll left');
                            prevBtn.innerHTML = '<svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M15 19l-7-7 7-7"/></svg>';
                            prevBtn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                shelf.scrollBy({ left: -Math.max(260, shelf.clientWidth * 0.7), behavior: 'smooth' });
                            });
                            wrapper.appendChild(prevBtn);
                        }

                        let nextBtn = wrapper.querySelector('.shelf-nav-next');
                        if (!nextBtn) {
                            nextBtn = document.createElement('button');
                            nextBtn.type = 'button';
                            nextBtn.className = 'shelf-nav-btn shelf-nav-next';
                            nextBtn.setAttribute('aria-label', 'Scroll right');
                            nextBtn.innerHTML = '<svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/></svg>';
                            nextBtn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                shelf.scrollBy({ left: Math.max(260, shelf.clientWidth * 0.7), behavior: 'smooth' });
                            });
                            wrapper.appendChild(nextBtn);
                        }

                        const leftBlur = wrapper.querySelector('.row-blur-left');
                        const rightBlur = wrapper.querySelector('.row-blur-right');

                        if (!shelf._navListenerBound) {
                            shelf._navListenerBound = true;
                            shelf.addEventListener('scroll', () => {
                                const maxScroll = shelf.scrollWidth - shelf.clientWidth;
                                const hasScrollableContent = maxScroll > 4;
                                const scrollLeft = shelf.scrollLeft;
                                if (prevBtn) prevBtn.classList.toggle('is-visible', hasScrollableContent && scrollLeft > 6);
                                if (nextBtn) nextBtn.classList.toggle('is-visible', hasScrollableContent && scrollLeft < maxScroll - 6);
                                if (leftBlur) leftBlur.classList.toggle('edge-hidden', !hasScrollableContent || scrollLeft <= 2);
                                if (rightBlur) rightBlur.classList.toggle('edge-hidden', !hasScrollableContent || scrollLeft >= maxScroll - 2);
                            }, { passive: true });
                        }

                        items.push({ shelf, prevBtn, nextBtn, leftBlur, rightBlur, maxScroll: 0, scrollLeft: 0 });
                    }

                    // Bind wheel listener to any standalone .horizontal-scroll shelves
                    document.querySelectorAll('.horizontal-scroll').forEach(bindShelfWheelListener);

                    // Phase 2: Batched layout reads
                    for (let i = 0; i < items.length; i++) {
                        const it = items[i];
                        it.maxScroll = it.shelf.scrollWidth - it.shelf.clientWidth;
                        it.scrollLeft = it.shelf.scrollLeft;
                    }

                    // Phase 3: Batched class writes
                    for (let i = 0; i < items.length; i++) {
                        const it = items[i];
                        const hasScrollableContent = it.maxScroll > 4;
                        if (it.prevBtn) it.prevBtn.classList.toggle('is-visible', hasScrollableContent && it.scrollLeft > 6);
                        if (it.nextBtn) it.nextBtn.classList.toggle('is-visible', hasScrollableContent && it.scrollLeft < it.maxScroll - 6);
                        if (it.leftBlur) it.leftBlur.classList.toggle('edge-hidden', !hasScrollableContent || it.scrollLeft <= 2);
                        if (it.rightBlur) it.rightBlur.classList.toggle('edge-hidden', !hasScrollableContent || it.scrollLeft >= it.maxScroll - 2);
                    }
                });
            };

            // Queue sidebar opening: shelves stay exactly where they are, EXCEPT a shelf that was scrolled
            // fully to the right. That one glides left so its last card is not left under the sidebar.
            // (The sidebar clearance padding itself comes from CSS: body.queue-sidebar-active .horizontal-scroll.)
            let sidebarWasActive = document.body.classList.contains('queue-sidebar-active');
            new MutationObserver(() => {
                const active = document.body.classList.contains('queue-sidebar-active');
                if (active === sidebarWasActive) return;
                sidebarWasActive = active;
                if (!active) return;
                document.querySelectorAll('.relative.group\\/track .horizontal-scroll').forEach((shelf) => {
                    const cs = getComputedStyle(shelf);
                    // width the CSS spacer just added (spacer + the flex gap in front of it)
                    const extraPad = (parseFloat(getComputedStyle(shelf, '::after').width) || 0) + (parseFloat(cs.columnGap) || 0);
                    const maxNow = shelf.scrollWidth - shelf.clientWidth;
                    const maxBefore = maxNow - extraPad;
                    const wasFullyRight = maxBefore > 4 && shelf.scrollLeft >= maxBefore - 4;
                    if (wasFullyRight) shelf.scrollTo({ left: maxNow, behavior: 'smooth' });
                });
            }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

            // Song cards: the hover icon is Play, or Pause on the card whose song is playing right now.
            const syncCardPlayState = () => {
                const cur = state.currentTrack ? String(state.currentTrack.id) : '';
                document.querySelectorAll('.sc-card[data-sc-id]').forEach((card) => {
                    const isCur = !!cur && card.dataset.scId === cur;
                    card.classList.toggle('is-current', isCur);
                    card.classList.toggle('is-playing', isCur && !!state.playing);
                });
                if (window.aiHome && typeof window.aiHome.syncQuickAccessPlayState === 'function') {
                    window.aiHome.syncQuickAccessPlayState();
                }
            };
            const cardAudio = document.getElementById('audio-el');
            if (cardAudio) {
                ['play', 'pause', 'loadstart', 'emptied'].forEach((evt) =>
                    cardAudio.addEventListener(evt, () => setTimeout(syncCardPlayState, 0)));
            }

            // Edge blurs maintain constant GPU composite cache without per-frame reflow

            // iOS Platform Optimizations (Hardware Volume & AudioContext Unlock)
            const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
            if (isIOS) {
                const volWrap = document.getElementById('volume-control-wrapper');
                const iosBadge = document.getElementById('ios-quality-badge');
                if (volWrap) volWrap.classList.add('hidden');
                if (iosBadge) iosBadge.classList.remove('hidden');
                if (typeof ui.syncQualityBadges === 'function') ui.syncQualityBadges(state.currentTrack);
            }

            const detachAudioUnlockListeners = () => {
                document.removeEventListener('touchstart', unlockAudioContext, { passive: true });
                document.removeEventListener('pointerdown', unlockAudioContext, { passive: true });
            };
            const unlockAudioContext = () => {
                const resumeFn = typeof resumeAudioContext === 'function'
                    ? resumeAudioContext
                    : (typeof window !== 'undefined' && typeof window.resumeAudioContext === 'function' ? window.resumeAudioContext : null);
                if (!resumeFn) return;
                Promise.resolve(resumeFn()).then((result) => {
                    if (result && result.shouldDetach) {
                        detachAudioUnlockListeners();
                    }
                }).catch(() => {});
            };
            if (typeof isMobileDevice === 'undefined' || !isMobileDevice) {
                document.addEventListener('touchstart', unlockAudioContext, { passive: true });
                document.addEventListener('pointerdown', unlockAudioContext, { passive: true });
            }

            // Playlist Staging Search Logic
            // Shared Playlist Song Search Controllers (Create Modal, Edit Modal, Playlist Detail View)
            if (typeof ui.bindPlaylistSongSearch === 'function') {
                ui.bindPlaylistSongSearch({
                    inputId: 'pl-song-search',
                    resultsId: 'pl-search-results',
                    actionName: 'stageSongForPlaylist',
                    getExistingIds: () => (stagedPlaylistSongs || []).map((s) => s.id),
                    requestGuard: (typeof utils !== 'undefined' && typeof utils.createRequestGuard === 'function') ? utils.createRequestGuard() : null,
                    limit: 5
                });
                ui.bindPlaylistSongSearch({
                    inputId: 'edit-pl-song-search',
                    resultsId: 'edit-pl-search-results',
                    actionName: 'ui.addEditorSearchSong',
                    getExistingIds: () => (ui.editingPlaylistSongs || []).map((s) => s.id),
                    limit: 5
                });
                ui.bindPlaylistSongSearch({
                    inputId: 'playlist-inline-song-search',
                    resultsId: 'playlist-inline-search-results',
                    actionName: 'ui.addInlineSearchSong',
                    getExistingIds: () => ((state.playlists && state.playlists[ui._activePlaylistName]) || []).map((s) => s.id),
                    limit: 6
                });
            }

            window.stageSongForPlaylist = (storeId) => {
                const song = songStore.get(storeId);
                if (song && !stagedPlaylistSongs.find((s) => String(s.id) === String(song.id))) {
                    stagedPlaylistSongs.push(song);
                    ui.renderStagedSongs();
                    const input = document.getElementById('pl-song-search');
                    if (input && typeof input._refreshSongSearchResults === 'function') {
                        input._refreshSongSearchResults();
                    }
                }
            };

            window.player = player;
            window.ui = ui;
            window.lyricsManager = lyricsManager;

            // Delay Service Worker registration until window.load so startup bandwidth/CPU stay clear
            if ('serviceWorker' in navigator) {
                const SW_IDLE_ACTIVATION_DELAY_MS = 1800;
                let hadController = Boolean(navigator.serviceWorker.controller);
                let refreshing = false;
                let pendingWorker = null;
                let activatedWorker = null;
                let dismissedWorker = null;
                let updatePromptDismissed = false;
                let idleListenersBound = false;
                let idleActivationTimer = null;

                const isPlaybackActive = () => {
                    const activePlayer = (typeof player !== 'undefined' && player) || window.player;
                    if (activePlayer && typeof activePlayer.isPlaybackActive === 'function') {
                        return Boolean(activePlayer.isPlaybackActive());
                    }
                    const audioEl = document.getElementById('audio-el');
                    const audioPlaying = Boolean(audioEl && !audioEl.paused && !audioEl.ended);
                    const statePlaying = Boolean(typeof state !== 'undefined' && state && state.playing);
                    const stateLoading = Boolean(typeof state !== 'undefined' && state && state.loading);
                    return statePlaying || stateLoading || audioPlaying;
                };

                const cancelIdleActivation = () => {
                    if (idleActivationTimer !== null) {
                        clearTimeout(idleActivationTimer);
                        idleActivationTimer = null;
                    }
                };

                const activateWaitingWorker = (worker) => {
                    cancelIdleActivation();
                    if (!worker || typeof worker.postMessage !== 'function') return;
                    if (worker.state === 'redundant' || activatedWorker === worker) return;
                    activatedWorker = worker;
                    pendingWorker = null;
                    if (window.ui && typeof ui.hideUpdatePrompt === 'function') {
                        ui.hideUpdatePrompt();
                    }
                    worker.postMessage({ type: 'SKIP_WAITING' });
                };

                const checkIdleAndActivate = () => {
                    if (!pendingWorker || updatePromptDismissed) return;
                    cancelIdleActivation();
                    idleActivationTimer = setTimeout(() => {
                        idleActivationTimer = null;
                        if (!pendingWorker || updatePromptDismissed || isPlaybackActive()) return;
                        activateWaitingWorker(pendingWorker);
                    }, SW_IDLE_ACTIVATION_DELAY_MS);
                };

                const bindIdleListeners = () => {
                    if (idleListenersBound) return;
                    const audioEl = document.getElementById('audio-el');
                    if (!audioEl) return;
                    idleListenersBound = true;
                    audioEl.addEventListener('pause', checkIdleAndActivate);
                    audioEl.addEventListener('ended', checkIdleAndActivate);
                    audioEl.addEventListener('play', cancelIdleActivation);
                    audioEl.addEventListener('playing', cancelIdleActivation);
                    audioEl.addEventListener('loadstart', cancelIdleActivation);
                };

                const handleWaitingWorker = (worker) => {
                    if (!worker || !navigator.serviceWorker.controller) return;
                    if (updatePromptDismissed || dismissedWorker === worker) return;
                    if (isPlaybackActive()) {
                        pendingWorker = worker;
                        bindIdleListeners();
                        if (window.ui && typeof ui.showUpdatePrompt === 'function') {
                            ui.showUpdatePrompt({
                                onReload: () => activateWaitingWorker(pendingWorker || worker),
                                onDismiss: () => {
                                    dismissedWorker = pendingWorker || worker;
                                    updatePromptDismissed = true;
                                    pendingWorker = null;
                                    cancelIdleActivation();
                                }
                            });
                        }
                    } else {
                        activateWaitingWorker(worker);
                    }
                };

                const trackInstallingWorker = (worker, registration) => {
                    if (!worker) return;
                    worker.addEventListener('statechange', () => {
                        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                            handleWaitingWorker(registration.waiting || worker);
                        }
                    });
                };

                navigator.serviceWorker.addEventListener('controllerchange', () => {
                    if (!hadController) {
                        hadController = true;
                        return;
                    }
                    if (refreshing) return;
                    refreshing = true;
                    window.location.reload();
                });

                const registerSw = () => {
                    const swUrl = window.location.pathname.startsWith('/d-tunes') ? '/d-tunes/sw.js' : '/sw.js';
                    const swScope = window.location.pathname.startsWith('/d-tunes') ? '/d-tunes/' : '/';
                    navigator.serviceWorker.register(swUrl, { scope: swScope }).then((registration) => {
                        if (!registration) return;
                        if (registration.waiting && navigator.serviceWorker.controller) {
                            handleWaitingWorker(registration.waiting);
                        }
                        if (registration.installing) {
                            trackInstallingWorker(registration.installing, registration);
                        }
                        registration.addEventListener('updatefound', () => {
                            trackInstallingWorker(registration.installing, registration);
                        });
                    }).catch((e) => {
                        console.warn('[DTunes] Service worker registration failed:', e && e.message);
                    });
                };
                if (document.readyState === 'complete') {
                    registerSw();
                } else {
                    window.addEventListener('load', registerSw, { once: true });
                }
            }

            // Hydrate local UI immediately before waiting on IndexedDB or cloud auth
            ctxMenu.init();
            searchManager.init();
            persist.load();
            ui.renderQueue();
            ui.renderHistory();
            if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
            syncPlayerShortcutTooltips();
            ui.updateRepeatBtn();
            ui.updateShuffleBtn();
            hydrateShortcutUI();
            if (typeof ui.syncQualityBadges === 'function') ui.syncQualityBadges(state.currentTrack);

            // Break startup await waterfall: start homeView.init() immediately while running
            // offlineStore.init() and cloudLibrary.init() concurrently.
            await Promise.allSettled([
                Promise.resolve().then(async () => { await cloudLibrary.init(); }).catch((e) => {
                    console.warn('[DTunes] Cloud library init warning:', e && e.message);
                }),
                Promise.resolve().then(async () => { await offlineStore.init(); }).catch((e) => {
                    console.warn('[DTunes] Offline downloads unavailable:', e && e.message);
                }),
                Promise.resolve().then(async () => { await homeView.init(); }).catch((e) => {
                    console.warn('[DTunes] Home init warning:', e && e.message);
                })
            ]);

            // Deep-link path & hash routing (/playlist/:token, /mix/:token, /song/:id, /album/:id, /artist/:id)
            const parseEntityRoute = (rawPathname) => {
                const pathname = String(rawPathname || '/').replace(/\/+$/, '') || '/';
                const match = pathname.match(/^\/(playlist|mix|song|album|artist)\/([^/]+)$/);
                if (!match) return null;
                let id;
                try { id = decodeURIComponent(match[2]); } catch (_) { return null; }
                if (!id) return null;
                return { type: match[1].toLowerCase(), id };
            };

            const parseQueryEntityRoute = (rawSearch) => {
                try {
                    const params = new URLSearchParams(rawSearch || '');
                    for (const type of ['song', 'playlist', 'mix', 'album', 'artist']) {
                        const rawVal = params.get(type);
                        const id = String(rawVal || '').trim();
                        if (id) return { type, id };
                    }
                } catch (_) {}
                return null;
            };

            const dispatchEntityRoute = async (route, navOptions = {}) => {
                if (!route || !route.type || !route.id) return false;
                if (route.type === 'playlist' && typeof ui.openSharedPlaylist === 'function') {
                    await ui.openSharedPlaylist(route.id, navOptions);
                    return true;
                }
                if (route.type === 'mix' && typeof ui.openSharedMix === 'function') {
                    await ui.openSharedMix(route.id, navOptions);
                    return true;
                }
                if (route.type === 'song' && typeof ui.openSharedSong === 'function') {
                    await ui.openSharedSong(route.id, navOptions);
                    return true;
                }
                if (route.type === 'album' && typeof ui.openAlbum === 'function') {
                    await ui.openAlbum(route.id, navOptions);
                    return true;
                }
                if (route.type === 'artist' && typeof ui.openArtist === 'function') {
                    await ui.openArtist(route.id, '', navOptions);
                    return true;
                }
                return false;
            };

            const navigateByPathname = async (rawPathname, options = {}) => {
                const route = parseEntityRoute(rawPathname);
                if (!route) {
                    if (options.fromPopstate) {
                        if (typeof ui !== 'undefined' && typeof ui.goBack === 'function' && Array.isArray(ui._navHistory) && ui._navHistory.length > 0) {
                            ui.goBack('home');
                        } else {
                            ui.switchView('home', { skipHistory: true, fromBack: true });
                        }
                    }
                    return false;
                }
                const navOpts = { skipHistory: true, skipNavHistory: true };
                if (options.fromPopstate && typeof ui !== 'undefined' && Array.isArray(ui._navHistory) && ui._navHistory.length > 0) {
                    const top = ui._navHistory[ui._navHistory.length - 1];
                    const matchesTop = top && (
                        (route.type === 'playlist' && top.view === 'playlist' && top.sharedToken === route.id) ||
                        (route.type === 'mix' && top.view === 'playlist' && top.sharedToken === route.id) ||
                        (route.type === 'song' && top.view === 'song' && top.songId === route.id) ||
                        (route.type === 'album' && top.view === 'album' && top.albumId === route.id) ||
                        (route.type === 'artist' && top.view === 'artist' && top.artistId === route.id)
                    );
                    if (matchesTop) ui._navHistory.pop();
                }
                return dispatchEntityRoute(route, navOpts);
            };

            const navigateByQuery = async (rawSearch) => {
                const route = parseQueryEntityRoute(rawSearch);
                if (!route) return false;
                return dispatchEntityRoute(route, { replace: true });
            };
            window.dtunesRouter = { parseEntityRoute, parseQueryEntityRoute, navigateByPathname, navigateByQuery };

            // Direct deep-link support (clean entity URLs, query-param entity URLs, ?view=..., or #...)
            try {
                let handledEntity = await navigateByPathname(window.location.pathname, { fromPopstate: false });
                if (!handledEntity && window.location.search) {
                    handledEntity = await navigateByQuery(window.location.search);
                }
                if (!handledEntity) {
                    const urlParams = new URLSearchParams(window.location.search);
                    const rawHash = (window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
                    const requestedView = (urlParams.get('view') || (rawHash && !rawHash.includes('=') ? rawHash : '')).toLowerCase();
                    if (['settings', 'library', 'stats'].includes(requestedView)) {
                        ui.switchView(requestedView);
                    }
                }
            } catch (e) {}

            window.addEventListener('popstate', () => {
                if (dismissOpenOverlayOnPopstate()) return;
                navigateByPathname(window.location.pathname, { fromPopstate: true }).catch(() => {});
            });

            window.addEventListener('hashchange', () => {
                const h = (window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
                if (['settings', 'library', 'stats', 'home'].includes(h)) {
                    ui.switchView(h);
                }
            });

            if (state.playing && !document.hidden && typeof viz !== 'undefined' && viz.start) {
                viz.start();
            }
            deviceMode.apply();
            setupShelfNavButtons();

            if (typeof window.matchMedia === 'function') {
                const narrowMq = window.matchMedia('(max-width: 767px)');
                const onBreakpointChange = () => {
                    deviceMode.apply();
                    resizeCanvas();
                    ui.updateMobileSearchPosition();
                    updateMarquees();
                    if (window.setupShelfNavButtons) setupShelfNavButtons();
                };
                if (typeof narrowMq.addEventListener === 'function') {
                    narrowMq.addEventListener('change', onBreakpointChange);
                } else if (typeof narrowMq.addListener === 'function') {
                    narrowMq.addListener(onBreakpointChange);
                }
            }

            let resizeDebounceTimer = null;
            let resizeRafId = null;
            window.addEventListener('resize', () => {
                if (resizeDebounceTimer) clearTimeout(resizeDebounceTimer);
                resizeDebounceTimer = setTimeout(() => {
                    resizeDebounceTimer = null;
                    if (resizeRafId) cancelAnimationFrame(resizeRafId);
                    resizeRafId = requestAnimationFrame(() => {
                        resizeRafId = null;
                        resizeCanvas();
                        deviceMode.apply();
                        ui.updateMobileSearchPosition();
                        updateMarquees();
                        if (window.setupShelfNavButtons) setupShelfNavButtons();
                    });
                }, 100);
            });
        }

        const daiReady = initApp();

        // D'Ai bridge: search (and optionally play the top hit) from the D'Ai Apps sidebar,
        // via ?q=song&play=1 or a postMessage from D'Ai.
        (function daiBridge() {
            const run = async (q, play) => {
                const query = String(q || '').trim().slice(0, 120);
                if (!query) return;
                try { await daiReady; } catch (e) { /* app failed to start */ }
                try {
                    searchManager.performFullSearch(query);
                    if (play) {
                        const songs = await jiosaavnAPI.searchSongs(query, 1);
                        if (songs && songs[0]) window.playSongById(songStore.add(songs[0]));
                    }
                } catch (e) { console.warn('[dai-bridge]', e); }
            };
            try {
                const p = new URLSearchParams(location.search);
                run(p.get('q'), p.get('play') === '1');
            } catch (e) { /* ignore */ }
            window.addEventListener('message', (ev) => {
                if (!/^https:\/\/(ai\.d-verse\.in|d-ai[\w-]*\.vercel\.app)$/.test(ev.origin)) return;
                const d = ev.data;
                if (d && d.type === 'dai:search') run(d.q, !!d.play);
            });
        })();


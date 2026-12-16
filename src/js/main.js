        // Custom Volume Slider Synchronization
        window.updateVolumeUI = function(val) {
            const v = Math.max(0, Math.min(1, Number(val) || 0));
            const volSlider = document.getElementById('volume-slider');
            const volFill = document.getElementById('volume-fill');
            const volEdge = document.getElementById('volume-edge-marker');
            const muteBtn = document.getElementById('btn-volume-mute') || document.getElementById('btn-mute') || (typeof document.querySelector === 'function' ? document.querySelector('#volume-control-wrapper button') : null);
            const pct = (v * 100) + '%';
            if (volFill) volFill.style.width = pct;
            if (volEdge) volEdge.style.left = pct;
            if (volSlider && document.activeElement !== volSlider) volSlider.value = String(v);
            if (muteBtn) {
                const isMuted = v <= 0;
                const isLow = v > 0 && v < 0.5;
                const volumeState = isMuted ? 'muted' : (isLow ? 'low' : 'high');
                const label = isMuted ? 'Unmute' : 'Mute';
                const tooltip = isMuted ? 'Unmute (M)' : 'Mute (M)';
                const baseSpeaker = '<path d="M11 4.5a1 1 0 0 0-1.62-.78L5.2 7.5H3a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h2.2l4.18 3.78a1 1 0 0 0 1.62-.78V4.5z"/>';
                const stateGlyph = isMuted
                    ? '<path d="M15.7 9.3a1 1 0 0 1 1.4 0L19 11.2l1.9-1.9a1 1 0 1 1 1.4 1.4L20.4 12.6l1.9 1.9a1 1 0 0 1-1.4 1.4L19 14l-1.9 1.9a1 1 0 0 1-1.4-1.4l1.9-1.9-1.9-1.9a1 1 0 0 1 0-1.4z"/>'
                    : (isLow
                        ? '<path d="M15.5 8.5a1 1 0 0 1 1.41 0 5 5 0 0 1 0 7.07 1 1 0 0 1-1.41-1.41 3 3 0 0 0 0-4.25 1 1 0 0 1 0-1.41z"/>'
                        : '<path d="M15.5 8.5a1 1 0 0 1 1.41 0 5 5 0 0 1 0 7.07 1 1 0 0 1-1.41-1.41 3 3 0 0 0 0-4.25 1 1 0 0 1 0-1.41z"/><path d="M18.36 5.64a1 1 0 0 1 1.41 0 9 9 0 0 1 0 12.72 1 1 0 1 1-1.41-1.41 7 7 0 0 0 0-9.9 1 1 0 0 1 0-1.41z"/>');
                const muteSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${baseSpeaker}${stateGlyph}</svg>`;
                if (typeof syncToggleButton === 'function') {
                    syncToggleButton(muteBtn, isMuted, {
                        label,
                        title: tooltip,
                        html: muteSvg
                    });
                } else {
                    muteBtn.innerHTML = muteSvg;
                    muteBtn.title = tooltip;
                    if (typeof muteBtn.setAttribute === 'function') {
                        muteBtn.setAttribute('aria-label', label);
                        muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false');
                    }
                }
                if (muteBtn.dataset) muteBtn.dataset.volumeState = volumeState;
                if (muteBtn.classList && typeof muteBtn.classList.toggle === 'function') {
                    muteBtn.classList.toggle('is-muted', isMuted);
                }
            }
        };

        let _cachedSeekEdgeEl = null;
        let _cachedFsSeekEdgeEl = null;
        let _cachedFsSeekTrackEl = null;
        let _cachedFsVisualizerEl = null;
        let _cachedFsSeekOldEl = null;
        function paintPlayhead(progress) {
            const p = Math.max(0, Math.min(1, Number(progress) || 0));
            const pct = p * 100;
            currentProgress = p;
            if (!_cachedSeekEdgeEl || !_cachedSeekEdgeEl.isConnected) {
                _cachedSeekEdgeEl = document.getElementById('seek-edge-marker');
            }
            if (_cachedSeekEdgeEl) _cachedSeekEdgeEl.style.left = pct + '%';
            if (vizSeekTrack) vizSeekTrack.style.clipPath = `inset(0 0 0 ${pct}%)`;
            if (vizCanvas) {
                // Percentage-based clipping keeps the played waveform edge
                // glued to the needle marker regardless of layout/resize.
                vizCanvas.style.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`;
                lastClipProgress = p;
            }
            if (!_cachedFsSeekEdgeEl || !_cachedFsSeekEdgeEl.isConnected) {
                _cachedFsSeekEdgeEl = document.getElementById('fs-seek-edge-marker');
            }
            if (!_cachedFsSeekTrackEl || !_cachedFsSeekTrackEl.isConnected) {
                _cachedFsSeekTrackEl = document.getElementById('fs-seek-bar-track');
            }
            if (!_cachedFsVisualizerEl || !_cachedFsVisualizerEl.isConnected) {
                _cachedFsVisualizerEl = document.getElementById('fs-visualizer-canvas');
            }
            if (!_cachedFsSeekOldEl || !_cachedFsSeekOldEl.isConnected) {
                _cachedFsSeekOldEl = document.getElementById('fs-seek-progress');
            }
            if (_cachedFsSeekEdgeEl) _cachedFsSeekEdgeEl.style.left = pct + '%';
            if (_cachedFsSeekTrackEl) _cachedFsSeekTrackEl.style.clipPath = `inset(0 0 0 ${pct}%)`;
            if (_cachedFsVisualizerEl) _cachedFsVisualizerEl.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
            if (_cachedFsSeekOldEl) _cachedFsSeekOldEl.style.width = pct + '%';
        }
        window.paintPlayhead = paintPlayhead;

        window.updateTimeReadouts = function(currentTime, duration) {
            const safeDur = (Number.isFinite(duration) && duration > 0) ? duration : 0;
            const safeCurr = (Number.isFinite(currentTime) && currentTime > 0)
                ? (safeDur > 0 ? Math.min(currentTime, safeDur) : currentTime)
                : 0;
            const showRemaining = !!(typeof state !== 'undefined' && state && state.showRemainingTime);
            const formattedCurr = utils.formatTime(Math.floor(safeCurr));
            let formattedDur = '0:00';
            if (safeDur > 0) {
                if (showRemaining) {
                    const remainingSecs = Math.max(0, Math.floor(safeDur) - Math.floor(safeCurr));
                    formattedDur = `-${utils.formatTime(remainingSecs)}`;
                } else {
                    formattedDur = utils.formatTime(safeDur);
                }
            }
            const toggleLabel = showRemaining ? 'Show total duration' : 'Show remaining time';
            const currTimeEl = document.getElementById('seek-current-time');
            const durTimeEl = document.getElementById('seek-duration-time');
            const fsCurrEl = document.getElementById('fs-curr-time');
            const fsDurEl = document.getElementById('fs-dur-time');
            if (currTimeEl) currTimeEl.textContent = formattedCurr;
            if (fsCurrEl) fsCurrEl.textContent = formattedCurr;
            if (durTimeEl) {
                durTimeEl.textContent = formattedDur;
                durTimeEl.title = toggleLabel;
                if (typeof durTimeEl.setAttribute === 'function') {
                    durTimeEl.setAttribute('aria-label', toggleLabel);
                    durTimeEl.setAttribute('aria-pressed', showRemaining ? 'true' : 'false');
                }
            }
            if (fsDurEl) {
                fsDurEl.textContent = formattedDur;
                fsDurEl.title = toggleLabel;
                if (typeof fsDurEl.setAttribute === 'function') {
                    fsDurEl.setAttribute('aria-label', toggleLabel);
                    fsDurEl.setAttribute('aria-pressed', showRemaining ? 'true' : 'false');
                }
            }
        };

        window.toggleRemainingTimeMode = function() {
            if (typeof state === 'undefined' || !state) return;
            state.showRemainingTime = !state.showRemainingTime;
            if (typeof safeStorage !== 'undefined' && typeof safeStorage.set === 'function') {
                safeStorage.set('dtunes_show_remaining_time', state.showRemainingTime ? '1' : '0');
            } else {
                try { localStorage.setItem('dtunes_show_remaining_time', state.showRemainingTime ? '1' : '0'); } catch (_) {}
            }
            const dur = (typeof audio !== 'undefined' && audio && Number.isFinite(audio.duration) && audio.duration > 0)
                ? audio.duration
                : (Number(state.currentTrack?.duration) || 0);
            const curr = (typeof audio !== 'undefined' && audio && Number.isFinite(audio.currentTime))
                ? audio.currentTime
                : 0;
            window.updateTimeReadouts(curr, dur);
        };

        function paintUpNextPreview() {
            const nextTrack = (typeof getUpcomingTrack === 'function') ? getUpcomingTrack() : null;
            const wrap = document.getElementById('queue-wrapper');
            const pill = document.getElementById('queue-preview-pill');
            if (!wrap || !pill || !nextTrack || state.queueExpanded) return false;
            if (pill.dataset.trackId !== String(nextTrack.id)) {
                pill.dataset.trackId = String(nextTrack.id);
                pill.className = 'np-pill';
                pill.innerHTML = ui.createNowPlayingInner(nextTrack);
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
                const control = e.target.closest('button, [onclick], #mobile-nav [data-nav], #app-logo');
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

            const seekBar = document.getElementById('seek-bar');
            const container = document.getElementById('seek-bar-container');
            const tooltip = document.getElementById('seek-tooltip');
            const fsSeekBar = document.getElementById('fs-seek-bar');
            const fsContainer = document.getElementById('fs-seek-bar-container');
            const fsTooltip = document.getElementById('fs-seek-tooltip');
            const setDragging = (dragging, activeContainer = null) => {
                state.isDragging = dragging;
                if (activeContainer) {
                    activeContainer.classList.toggle('is-pressed', dragging);
                } else {
                    if (container) container.classList.toggle('is-pressed', dragging);
                    if (fsContainer) fsContainer.classList.toggle('is-pressed', dragging);
                }
                if (!dragging) persist.save();
            };

            const initialVolume = (typeof state !== 'undefined' && state && Number.isFinite(state.volume)) ? state.volume : 1;
            audio.volume = initialVolume;
            const initVolSlider = document.getElementById('volume-slider');
            if (initVolSlider) {
                initVolSlider.addEventListener('input', (e) => {
                    if (window.player && window.player.setVolume) {
                        player.setVolume(e.target.value);
                    }
                });
            }
            window.updateVolumeUI(initialVolume);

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

            const bindSeekBar = (inputEl, containerEl, tooltipEl) => {
                if (!inputEl) return;
                const startDrag = () => setDragging(true, containerEl);
                const endDrag = () => {
                    if (state.isDragging) setDragging(false, containerEl);
                };
                inputEl.addEventListener('mousedown', startDrag);
                inputEl.addEventListener('pointerdown', startDrag);
                inputEl.addEventListener('touchstart', startDrag, { passive: true });

                inputEl.addEventListener('mouseup', endDrag);
                inputEl.addEventListener('pointerup', endDrag);
                inputEl.addEventListener('pointercancel', endDrag);
                inputEl.addEventListener('touchend', endDrag, { passive: true });
                inputEl.addEventListener('touchcancel', endDrag, { passive: true });

                const applySeekValue = (commit = false) => {
                    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
                    const nextTime = Math.max(0, Math.min(parseFloat(inputEl.value), audio.duration));
                    if (!Number.isFinite(nextTime)) return;
                    state.pendingResumeTime = null;
                    const progress = nextTime / audio.duration;
                    paintPlayhead(progress);
                    if (seekBar && seekBar !== inputEl) seekBar.value = nextTime;
                    if (fsSeekBar && fsSeekBar !== inputEl) fsSeekBar.value = nextTime;
                    window.updateTimeReadouts(nextTime, audio.duration);
                    if (tooltipEl && containerEl && !commit) {
                        const rect = containerEl.getBoundingClientRect();
                        if (rect.width > 0) {
                            tooltipEl.textContent = utils.formatTime(nextTime);
                            tooltipEl.style.left = `${progress * rect.width}px`;
                            tooltipEl.classList.add('visible');
                        }
                    }
                    audio.currentTime = nextTime;
                    updateMediaPosition();
                    if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) {
                        lyricsManager.syncTime(nextTime, true);
                    }
                    if (typeof viz !== 'undefined') viz.start();
                    if (commit) {
                        if (tooltipEl) tooltipEl.classList.remove('visible');
                        setDragging(false, containerEl);
                    }
                };

                inputEl.addEventListener('input', () => applySeekValue(false));
                inputEl.addEventListener('change', () => applySeekValue(true));
            };

            bindSeekBar(seekBar, container, tooltip);
            bindSeekBar(fsSeekBar, fsContainer, fsTooltip);

            const volContainer = document.getElementById('volume-slider-container');
            if (container) {
                container.addEventListener('mousedown', () => container.classList.add('is-pressed'));
                container.addEventListener('pointerdown', () => container.classList.add('is-pressed'));
                container.addEventListener('touchstart', () => container.classList.add('is-pressed'), { passive: true });
            }
            if (fsContainer) {
                fsContainer.addEventListener('mousedown', () => fsContainer.classList.add('is-pressed'));
                fsContainer.addEventListener('pointerdown', () => fsContainer.classList.add('is-pressed'));
                fsContainer.addEventListener('touchstart', () => fsContainer.classList.add('is-pressed'), { passive: true });
            }
            if (volContainer) {
                volContainer.addEventListener('mousedown', () => volContainer.classList.add('is-pressed'));
                volContainer.addEventListener('pointerdown', () => volContainer.classList.add('is-pressed'));
                volContainer.addEventListener('touchstart', () => volContainer.classList.add('is-pressed'), { passive: true });
            }
            const clearAllPressed = () => {
                container?.classList.remove('is-pressed');
                fsContainer?.classList.remove('is-pressed');
                volContainer?.classList.remove('is-pressed');
                if (state.isDragging) setDragging(false);
            };
            window.addEventListener('mouseup', clearAllPressed);
            window.addEventListener('pointerup', clearAllPressed);
            window.addEventListener('touchend', clearAllPressed, { passive: true });
            window.addEventListener('touchcancel', clearAllPressed, { passive: true });

            const durTimeEl = document.getElementById('seek-duration-time');
            const fsDurEl = document.getElementById('fs-dur-time');
            const queueWrapEl = document.getElementById('queue-wrapper');

            [durTimeEl, fsDurEl].forEach((el) => {
                if (!el) return;
                el.addEventListener('click', (e) => {
                    e.stopPropagation();
                    window.toggleRemainingTimeMode();
                });
                el.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        window.toggleRemainingTimeMode();
                    }
                });
            });

            const syncDurationDisplay = () => {
                if (Number.isFinite(audio.duration) && audio.duration > 0) {
                    if (seekBar) seekBar.max = audio.duration;
                    if (fsSeekBar) fsSeekBar.max = audio.duration;
                    window.updateTimeReadouts(audio.currentTime || 0, audio.duration);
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
                    if (seekBar && document.activeElement !== seekBar) seekBar.value = audio.currentTime;
                    if (fsSeekBar && document.activeElement !== fsSeekBar) fsSeekBar.value = audio.currentTime;
                    paintPlayhead(audio.currentTime / audio.duration);
                    if (state.playing && !document.hidden && !isVizLoopRunning && typeof viz !== 'undefined' && viz.start) {
                        viz.start();
                    }

                    const currentSecond = Math.floor(audio.currentTime || 0);
                    if (currentSecond !== lastRenderedSecond) {
                        lastRenderedSecond = currentSecond;
                        window.updateTimeReadouts(currentSecond, audio.duration);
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
                const trackDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (Number(state.currentTrack?.duration) || 0);
                resetSeekbarAndTimes(state.currentTrack);
                lastRenderedSecond = -1;
                if (state.currentTrack && recommendationEvents.completedSongId !== state.currentTrack.id) {
                    recommendationEvents.completedSongId = state.currentTrack.id;
                    recommendationEvents.record('play_complete', state.currentTrack, {
                        playDurationSeconds: Math.floor(audio.duration || audio.currentTime || 0),
                        songDurationSeconds: Math.floor(audio.duration || 0),
                    });
                }

                // If sleep timer is set to end-of-track, pause and finish before Repeat One replay
                if (sleepTimer.onTrackEnded()) {
                    if (trackDuration > 0) syncDurationDisplay();
                    return;
                }

                if (state.repeat === 2) {
                    audio.currentTime = 0;
                    if (trackDuration > 0) syncDurationDisplay();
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

            // Global Cross-Platform Keyboard Shortcuts (Windows / macOS / Web)
            document.addEventListener('keydown', (e) => {
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                const target = e.target;
                if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
                if (!e.key) return;
                const key = e.key.toLowerCase();
                switch(key) {
                    case ' ':
                        if (e.target && typeof e.target.closest === 'function' && e.target.closest('button, a, select, [role="switch"], [role="button"]')) return;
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
                        player.toggleShuffle();
                        break;
                    case 'r':
                        player.toggleRepeat();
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
                        if (state.fullscreenMode) {
                            ui.toggleFullscreenPlayer(false);
                            break;
                        }
                        const lyricsModal = document.getElementById('lyrics-modal');
                        if (lyricsModal && !lyricsModal.classList.contains('hidden')) {
                            ui.toggleLyricsModal(false);
                            break;
                        }
                        const eqModal = document.getElementById('equalizer-modal');
                        if (eqModal && !eqModal.classList.contains('hidden')) {
                            ui.toggleEqualizerModal(false);
                            break;
                        }
                        const searchDropdown = document.getElementById('search-dropdown');
                        if (searchDropdown && searchDropdown.classList.contains('active')) {
                            break;
                        }
                        if (document.body.classList.contains('mobile-player-open')) {
                            ui.toggleMobilePlayer(false);
                            break;
                        }
                        if (state.songDetailsExpanded) {
                            ui.toggleSongDetails();
                            break;
                        }
                        if (state.queueExpanded && !deviceMode.isMobileUI()) {
                            ui.toggleQueue(false);
                            break;
                        }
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

            // Android Hardware Back Button / Swipe-Back Navigation & Browser History (popstate)
            window.addEventListener('popstate', (event) => {
                const lyricsModal = document.getElementById('lyrics-modal');
                if (lyricsModal && !lyricsModal.classList.contains('hidden')) {
                    ui.toggleLyricsModal(false);
                    return;
                }
                const eqModal = document.getElementById('equalizer-modal');
                if (eqModal && !eqModal.classList.contains('hidden')) {
                    ui.toggleEqualizerModal(false);
                    return;
                }
                if (document.body.classList.contains('mobile-player-open')) {
                    ui.toggleMobilePlayer(false);
                    return;
                }
                if (state.queueExpanded && !deviceMode.isMobileUI()) {
                    ui.toggleQueue(false, true);
                    return;
                }
                if (ui.router && typeof ui.router.handlePopState === 'function') {
                    ui.router.handlePopState(event);
                    return;
                }
                const currentView = ui.getCurrentView();
                if (currentView && currentView !== 'home') {
                    ui.switchView('home');
                    return;
                }
            });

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
                            prevBtn.disabled = true;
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
                            nextBtn.disabled = true;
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
                                const showPrev = hasScrollableContent && scrollLeft > 6;
                                const showNext = hasScrollableContent && scrollLeft < maxScroll - 6;
                                if (prevBtn) {
                                    prevBtn.classList.toggle('is-visible', showPrev);
                                    prevBtn.disabled = !showPrev;
                                }
                                if (nextBtn) {
                                    nextBtn.classList.toggle('is-visible', showNext);
                                    nextBtn.disabled = !showNext;
                                }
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
                        const showPrev = hasScrollableContent && it.scrollLeft > 6;
                        const showNext = hasScrollableContent && it.scrollLeft < it.maxScroll - 6;
                        if (it.prevBtn) {
                            it.prevBtn.classList.toggle('is-visible', showPrev);
                            it.prevBtn.disabled = !showPrev;
                        }
                        if (it.nextBtn) {
                            it.nextBtn.classList.toggle('is-visible', showNext);
                            it.nextBtn.disabled = !showNext;
                        }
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
                    const isPlaying = isCur && !!state.playing;
                    card.classList.toggle('is-current', isCur);
                    card.classList.toggle('is-playing', isPlaying);
                    const songName = card.dataset.scName || card.querySelector('.sc-title')?.textContent?.trim() || 'song';
                    const actionLabel = isPlaying ? `Pause ${songName}` : `Play ${songName}`;
                    card.setAttribute('aria-label', actionLabel);
                    const artEl = card.querySelector('.sc-art');
                    if (artEl) artEl.setAttribute('aria-label', actionLabel);
                });
            };
            window.syncCardPlayState = syncCardPlayState;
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
            }

            const unlockAudioContext = () => {
                if (window.audioCtx && window.audioCtx.state === 'suspended') {
                    window.audioCtx.resume().catch(() => {});
                }
                document.removeEventListener('touchstart', unlockAudioContext, { passive: true });
                document.removeEventListener('pointerdown', unlockAudioContext, { passive: true });
            };
            document.addEventListener('touchstart', unlockAudioContext, { passive: true });
            document.addEventListener('pointerdown', unlockAudioContext, { passive: true });

            // Playlist Staging Search Logic
            let plSearchDebounce;
            document.getElementById('pl-song-search').addEventListener('input', (e) => {
                clearTimeout(plSearchDebounce); const query = e.target.value.trim();
                const resultsBox = document.getElementById('pl-search-results');
                if (query.length < 2) { resultsBox.innerHTML = ''; return; }
                plSearchDebounce = setTimeout(async () => {
                    resultsBox.innerHTML = '<div class="p-2 text-xs text-gray-400">Searching...</div>';
                    const songs = await jiosaavnAPI.searchSongs(query, 5);
                    if(songs.length === 0) { resultsBox.innerHTML = '<div class="p-2 text-xs text-faint">No results.</div>'; return; }
                    resultsBox.innerHTML = songs.map(song => {
                        const id = songStore.add(song);
                        return `<div class="flex items-center gap-2 p-1.5 hover:bg-white/10 rounded cursor-pointer transition" onclick="window.stageSongForPlaylist('${id}')">
                            <img src="${utils.escapeHtml(sanitizeImageUrl(song.img || FALLBACK_ART))}" class="w-8 h-8 rounded object-cover">
                            <div class="flex-1 min-w-0"><p class="text-xs text-white truncate">${utils.escapeHtml(song.name)}</p><p class="text-[10px] text-gray-400 truncate">${utils.escapeHtml(song.artist)}</p></div>
                            <svg class="w-4 h-4 text-[var(--accent-color)]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
                        </div>`;
                    }).join('');
                }, 400);
            });

            window.stageSongForPlaylist = (storeId) => {
                const song = songStore.get(storeId);
                if(song && !stagedPlaylistSongs.find(s => s.id === song.id)) {
                    stagedPlaylistSongs.push(song);
                    ui.renderStagedSongs();
                    document.getElementById('pl-song-search').value = '';
                    document.getElementById('pl-search-results').innerHTML = '';
                }
            };

            spotifyManager.checkToken();

            window.player = player;
            window.ui = ui;
            window.lyricsManager = lyricsManager;

            // Delay Service Worker registration until window.load so startup bandwidth/CPU stay clear.
            // Coordinate updates so new shells activate immediately when idle or defer until playback stops / user confirms.
            if ('serviceWorker' in navigator) {
                let hadController = Boolean(navigator.serviceWorker.controller);
                let refreshing = false;
                let pendingWorker = null;
                let activatedWorker = null;
                let idleListenersBound = false;

                const isPlaybackActive = () => {
                    const audioEl = document.getElementById('audio-el');
                    const audioPlaying = Boolean(audioEl && !audioEl.paused && !audioEl.ended);
                    const statePlaying = Boolean(typeof state !== 'undefined' && state && state.playing);
                    return statePlaying || audioPlaying;
                };

                const activateWaitingWorker = (worker) => {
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
                    if (!pendingWorker) return;
                    setTimeout(() => {
                        if (!pendingWorker || isPlaybackActive()) return;
                        activateWaitingWorker(pendingWorker);
                    }, 0);
                };

                const bindIdleListeners = () => {
                    if (idleListenersBound) return;
                    const audioEl = document.getElementById('audio-el');
                    if (!audioEl) return;
                    idleListenersBound = true;
                    audioEl.addEventListener('pause', checkIdleAndActivate);
                    audioEl.addEventListener('ended', checkIdleAndActivate);
                };

                const handleWaitingWorker = (worker) => {
                    if (!worker || !navigator.serviceWorker.controller) return;
                    if (isPlaybackActive()) {
                        pendingWorker = worker;
                        bindIdleListeners();
                        if (window.ui && typeof ui.showUpdatePrompt === 'function') {
                            ui.showUpdatePrompt({
                                onReload: () => activateWaitingWorker(pendingWorker || worker),
                                onDismiss: () => {}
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
            ui.updateRepeatBtn();
            ui.updateShuffleBtn();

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

            // Developer Reviews Access: strictly restricted to 9dhairy@gmail.com
            if (window.isAuthorizedDev && window.isAuthorizedDev()) {
                document.getElementById('profile-dropdown-reviews')?.classList.remove('hidden');
            }

            // Initialize hash router & direct deep-link support (?view=settings, #library, #/artist/<id>, #/album/<id>, #/playlist/<name>, #/track/<id>)
            try {
                if (ui.router && typeof ui.router.init === 'function') {
                    ui.router.init();
                }
                const urlParams = new URLSearchParams(window.location.search);
                const queryView = (urlParams.get('view') || '').trim().toLowerCase();
                const parsedHash = (ui.router && typeof ui.router.parseHash === 'function')
                    ? ui.router.parseHash(window.location.hash)
                    : null;

                if (queryView === 'reviews') {
                    if (window.isAuthorizedDev && window.isAuthorizedDev()) {
                        ui.switchView('reviews', { fromRouter: true });
                    }
                } else if (['settings', 'library', 'stats', 'search', 'home'].includes(queryView)) {
                    ui.switchView(queryView, { fromRouter: true });
                } else if (parsedHash && parsedHash.view && parsedHash.view !== 'home') {
                    ui.router.applyEntry(parsedHash);
                }
            } catch (e) {}

            window.addEventListener('hashchange', () => {
                if (ui.router && typeof ui.router.handleHashChange === 'function') {
                    ui.router.handleHashChange(window.location.hash);
                    return;
                }
                const h = (window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
                if (h === 'reviews') {
                    if (window.isAuthorizedDev && window.isAuthorizedDev()) {
                        ui.switchView('reviews');
                    }
                } else if (['settings', 'library', 'stats', 'home', 'search'].includes(h)) {
                    ui.switchView(h);
                }
            });

            if (state.playing && !document.hidden && typeof viz !== 'undefined' && viz.start) {
                viz.start();
            }
            deviceMode.apply();
            setupShelfNavButtons();
            if (window.msStoreManager && msStoreManager.init) msStoreManager.init();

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


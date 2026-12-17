        // ============================================
        // PLAYER LOGIC & MEDIA SESSION
        // ============================================
        const audio = document.getElementById('audio-el');
        const isMobileDevice = /Mobi|Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        audio.crossOrigin = 'anonymous';
        audio.setAttribute('crossorigin', 'anonymous');
        audio.setAttribute('playsinline', '');
        audio.setAttribute('webkit-playsinline', '');
        audio.preload = 'auto';
        const preloadAudio = isMobileDevice ? null : new Audio();
        if (preloadAudio) {
            preloadAudio.crossOrigin = 'anonymous';
            preloadAudio.setAttribute('crossorigin', 'anonymous');
            preloadAudio.preload = 'auto';
        }
        let isPlaybackPending = false;
        let isAudioRecoveryPending = false;
        let playRequestId = 0;
        let isAutoplayInFlight = false;
        let activeAutoplayRequestId = null;
        let activeAutoplayPromise = null;
        let lastAutoplayPrefetchRequestId = null;
        let pendingAutoplayAdvanceRequestId = null;
        let playRequestStartedAt = null;
        let playRequestTrackId = null;
        let stallStartedAt = null;
        let stallTrackId = null;
        let _likedTrackIndex = null;
        let _likedTrackArrayRef = null;
        let _likedTrackLength = -1;
        let _likedTrackIndexDirty = true;

        const _invalidateLikedTrackIndex = () => {
            _likedTrackIndexDirty = true;
        };

        const _getLikedTrackIndex = () => {
            const liked = Array.isArray(state.likedIds) ? state.likedIds : [];
            if (
                !_likedTrackIndex ||
                _likedTrackIndexDirty ||
                _likedTrackArrayRef !== liked ||
                _likedTrackLength !== liked.length
            ) {
                if (typeof utils !== 'undefined' && typeof utils.createLikedTrackIndex === 'function') {
                    _likedTrackIndex = utils.createLikedTrackIndex(liked);
                } else {
                    const idSet = new Set();
                    for (let i = 0; i < liked.length; i++) {
                        const item = liked[i];
                        if (item === null || item === undefined) continue;
                        const rawId = typeof item === 'object' ? item.id : item;
                        if (rawId !== undefined && rawId !== null && rawId !== '') {
                            idSet.add(String(rawId));
                        }
                    }
                    _likedTrackIndex = {
                        hasMatch: (targetIdStr) => Boolean(targetIdStr && idSet.has(targetIdStr))
                    };
                }
                _likedTrackArrayRef = liked;
                _likedTrackLength = liked.length;
                _likedTrackIndexDirty = false;
            }
            return _likedTrackIndex;
        };

        const isTelemetryOffline = () => {
            try {
                if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                    return Boolean(window.__dtunesIsOffline());
                }
                return typeof navigator !== 'undefined' && navigator.onLine === false;
            } catch (_) {
                return false;
            }
        };

        const recordStreamHealth = (eventType, extra = {}, track = state.currentTrack) => {
            try {
                const telemetry = typeof streamHealthTelemetry !== 'undefined'
                    ? streamHealthTelemetry
                    : (typeof window !== 'undefined' ? window.streamHealthTelemetry : null);
                if (!telemetry || typeof telemetry.record !== 'function') return;
                const trackId = track && (track.saavn_id || track.id) ? String(track.saavn_id || track.id) : null;
                const isOfflineTrack = Boolean(
                    trackId && (
                        (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(trackId)) ||
                        (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(trackId))
                    )
                );
                const streamUrl = (track && track.url) || (audio && audio.src) || null;
                telemetry.record(eventType, {
                    trackId,
                    upstreamHost: streamUrl || (typeof JIOSAAVN_API === 'string' && JIOSAAVN_API ? JIOSAAVN_API : null),
                    streamUrl,
                    isOnline: !isTelemetryOffline(),
                    isOfflineTrack,
                    ...extra,
                });
            } catch (_) {}
        };

        const finalizeActiveStall = (reason = null) => {
            if (stallStartedAt === null) return;
            const startedAt = stallStartedAt;
            const stalledId = stallTrackId;
            stallStartedAt = null;
            stallTrackId = null;
            const stallDurationMs = Math.max(0, Date.now() - startedAt);
            const track = state.currentTrack && (!stalledId || String(state.currentTrack.saavn_id || state.currentTrack.id) === String(stalledId))
                ? state.currentTrack
                : (stalledId ? { id: stalledId } : state.currentTrack);
            recordStreamHealth('buffer_stall', {
                stallDurationMs,
                errorReason: reason || undefined,
            }, track);
        };

        try {
            const telemetry = typeof streamHealthTelemetry !== 'undefined'
                ? streamHealthTelemetry
                : (typeof window !== 'undefined' ? window.streamHealthTelemetry : null);
            if (telemetry && typeof telemetry.registerBeforeFlush === 'function') {
                telemetry.registerBeforeFlush(() => finalizeActiveStall('page_unload'));
            }
        } catch (_) {}


        const generateShuffledQueue = () => {
            if (!state.queue || state.queue.length <= 1) {
                state.shuffledOrder = (state.queue || []).map((_, i) => i);
                state.shufflePointer = 0;
                return;
            }
            const currentIdx = state.idx >= 0 && state.idx < state.queue.length ? state.idx : 0;
            const remaining = state.queue.map((_, i) => i).filter(i => i !== currentIdx);
            // Deterministic Fisher-Yates shuffle of remaining queue tracks
            for (let i = remaining.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                const temp = remaining[i];
                remaining[i] = remaining[j];
                remaining[j] = temp;
            }
            state.shuffledOrder = [currentIdx, ...remaining];
            state.shufflePointer = 0;
        };

        const isAtFinalQueueTrack = () => {
            if ((state.userQueue || []).length > 0) return false;
            if (!state.queue || state.queue.length === 0) return Boolean(state.currentTrack);
            if (state.shuffle) {
                if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                    generateShuffledQueue();
                }
                return state.shufflePointer >= state.shuffledOrder.length - 1;
            }
            return state.idx >= state.queue.length - 1;
        };

        const getUpcomingTrack = () => {
            if (state.userQueue.length > 0) return state.userQueue[0];
            if (state.queue && state.queue.length > 0) {
                if (state.shuffle) {
                    if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                        generateShuffledQueue();
                    }
                    const nextShuffleIdx = state.shuffledOrder[state.shufflePointer + 1];
                    if (nextShuffleIdx !== undefined && state.queue[nextShuffleIdx]) {
                        return state.queue[nextShuffleIdx];
                    }
                    if (state.repeat === 1 && state.shuffledOrder.length > 0) {
                        return state.queue[state.shuffledOrder[0]];
                    }
                } else if (state.idx >= 0 && state.idx < state.queue.length - 1) {
                    return state.queue[state.idx + 1];
                } else if (state.repeat === 1 && state.queue.length > 0) {
                    return state.queue[0];
                }
            }
            if (state.repeat === 0 && state.autoplayEnabled !== false && Array.isArray(state.autoplayQueue) && state.autoplayQueue.length > 0) {
                return state.autoplayQueue[0];
            }
            return null;
        };

        const getPreviousTrack = () => {
            if (state.queue && state.queue.length > 0) {
                if (state.shuffle) {
                    if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                        generateShuffledQueue();
                    }
                    if (state.shufflePointer > 0) {
                        const prevShuffleIdx = state.shuffledOrder[state.shufflePointer - 1];
                        if (state.queue[prevShuffleIdx]) return state.queue[prevShuffleIdx];
                    }
                    if (state.queue.length > 1 && state.shuffledOrder.length > 0) {
                        return state.queue[state.shuffledOrder[state.shuffledOrder.length - 1]];
                    }
                } else if (state.idx > 0) {
                    return state.queue[state.idx - 1];
                } else if (state.queue.length > 1) {
                    return state.queue[state.queue.length - 1];
                }
            }
            if (state.playHistory && state.playHistory.length > 1) {
                return state.playHistory[1];
            }
            return null;
        };

        const maybePrefetchAutoplay = () => {
            if (state.autoplayEnabled === false) return null;
            if (state.repeat !== 0) return null;
            if (!state.currentTrack) return null;
            if (!isAtFinalQueueTrack()) return null;
            const buffered = Array.isArray(state.autoplayQueue) ? state.autoplayQueue : [];
            if (buffered.length >= 3) return null;
            if (typeof homeView === 'undefined' || !homeView || typeof homeView.autoplayNextIntelligentTracks !== 'function') {
                return null;
            }
            if (isAutoplayInFlight && activeAutoplayRequestId === playRequestId) {
                return activeAutoplayPromise;
            }
            if (lastAutoplayPrefetchRequestId === playRequestId) {
                return null;
            }

            const prefetchRequestId = playRequestId;
            lastAutoplayPrefetchRequestId = prefetchRequestId;
            isAutoplayInFlight = true;
            activeAutoplayRequestId = prefetchRequestId;

            let promise;
            try {
                promise = Promise.resolve(homeView.autoplayNextIntelligentTracks({
                    requestId: prefetchRequestId,
                    prefetch: true,
                    silent: true,
                    append: buffered.length > 0
                }));
            } catch (_) {
                promise = Promise.resolve(false);
            }
            activeAutoplayPromise = promise;

            promise.catch(() => false).then((ok) => {
                if (activeAutoplayRequestId === prefetchRequestId) {
                    isAutoplayInFlight = false;
                    activeAutoplayRequestId = null;
                    activeAutoplayPromise = null;
                }
                if (prefetchRequestId !== playRequestId || state.autoplayEnabled === false) return;
                if (ok && Array.isArray(state.autoplayQueue) && state.autoplayQueue.length > 0) {
                    primeNextTrack();
                }
            });

            return promise;
        };

        const primeNextTrack = async () => {
            maybePrefetchAutoplay();
            const nextTrack = getUpcomingTrack();
            if (!nextTrack?.id || state.nextTrackPreloadId === nextTrack.id) return;
            state.nextTrackPreloadId = nextTrack.id;
            try {
                const offlineUrl = (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(nextTrack.id))
                    ? await offlineAdapter.getPlayUrl(nextTrack.id).catch(() => null)
                    : ((typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(nextTrack.id))
                        ? await offlineStore.getPlayUrl(nextTrack.id).catch(() => null)
                        : null);
                const freshDetails = nextTrack.url || offlineUrl ? null : await jiosaavnAPI.getSong(nextTrack.id);
                const playUrl = offlineUrl || freshDetails?.url || nextTrack.url;
                if (!playUrl || state.nextTrackPreloadId !== nextTrack.id) return;
                if (freshDetails) {
                    const merged = (typeof utils !== 'undefined' && typeof utils.mergeTrackPreservingArtwork === 'function')
                        ? utils.mergeTrackPreservingArtwork(nextTrack, freshDetails)
                        : { ...nextTrack, ...freshDetails };
                    Object.assign(nextTrack, merged, { url: playUrl });
                }
                if (preloadAudio) {
                    preloadAudio.src = playUrl;
                    preloadAudio.load();
                }
            } catch (e) {}
        };

        const updateMediaPosition = () => {
            if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function' || !state.currentTrack) return;
            const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(state.currentTrack.duration) || 0;
            const position = Number.isFinite(audio.currentTime) ? Math.max(0, Math.min(audio.currentTime, duration || audio.currentTime)) : 0;
            if (duration > 0) {
                try { navigator.mediaSession.setPositionState({ duration, playbackRate: audio.playbackRate || 1, position }); } catch (e) {}
            }
        };

        const resetSeekbarAndTimes = (track = null) => {
            currentProgress = 0;
            if (audio) {
                try { audio.currentTime = 0; } catch (_) {}
            }
            const seekBarEl = document.getElementById('seek-bar');
            if (seekBarEl) {
                seekBarEl.value = 0;
                seekBarEl.max = track?.duration ? track.duration : 100;
            }
            const fsSeekBarEl = document.getElementById('fs-seek-bar');
            if (fsSeekBarEl) {
                fsSeekBarEl.value = 0;
                fsSeekBarEl.max = track?.duration ? track.duration : 100;
            }
            const trackDur = track?.duration ? Number(track.duration) : 0;
            if (typeof window !== 'undefined' && typeof window.updateTimeReadouts === 'function') {
                window.updateTimeReadouts(0, trackDur);
            } else {
                const currTimeEl = document.getElementById('seek-current-time');
                const durTimeEl = document.getElementById('seek-duration-time');
                if (currTimeEl) currTimeEl.textContent = '0:00';
                if (durTimeEl) durTimeEl.textContent = track?.duration ? utils.formatTime(track.duration) : '0:00';
            }
            const tooltipEl = document.getElementById('seek-tooltip');
            if (tooltipEl) tooltipEl.textContent = '0:00';
            const vizTrackEl = document.getElementById('seek-bar-track');
            if (vizTrackEl) {
                vizTrackEl.style.clipPath = 'inset(0 0 0 0%)';
            }
            const vizCanvasEl = document.getElementById('viz-canvas');
            if (vizCanvasEl) {
                const dpr = Math.min(window.devicePixelRatio || 1, 2);
                const canvasW = (vizCanvasEl.width || 0) / dpr;
                vizCanvasEl.style.clipPath = `inset(0 ${canvasW}px 0 0)`;
            }
        };

        const requestPlay = async () => {
            if (!state.loaded && !state.currentTrack) return;
            state.userPaused = false;
            const pendingResume = Number.isFinite(state.pendingResumeTime) && state.pendingResumeTime > 0
                ? state.pendingResumeTime
                : 0;
            if (state.currentTrack && (!audio.src || !(jiosaavnAPI.isStreamingUrl(audio.src) || String(audio.src).startsWith('blob:')))) {
                await player.playDirect(state.currentTrack, pendingResume > 0 ? { startTime: pendingResume } : undefined);
                return;
            }
            if (pendingResume > 0 && Number.isFinite(audio.duration) && audio.duration > 0) {
                const clampedResume = Math.max(0, Math.min(pendingResume, audio.duration));
                if (Math.abs((audio.currentTime || 0) - clampedResume) > 0.5) {
                    try { audio.currentTime = clampedResume; } catch (_) {}
                }
                state.pendingResumeTime = null;
            }
            try {
                if (!isAudioContextInitialized) setupAudioContext();
                if (audioContext && audioContext.state === 'suspended') {
                    try { await audioContext.resume(); } catch (acErr) {}
                }
                if (typeof viz !== 'undefined' && viz.start) viz.start();
                await audio.play();
                state.playing = true;
                ui.updatePlayBtn();
                if (typeof window !== 'undefined' && typeof window.syncCardPlayState === 'function') window.syncCardPlayState();
            } catch (e) {
                console.warn('[DTunes] Playback failed, resetting state:', e);
                recordStreamHealth('play_failure', {
                    errorReason: e && (e.name || e.message) ? String(e.name || e.message) : 'request_play_failed',
                });
                state.playing = false;
                state.loading = false;
                ui.setPlayerLoading(false);
                ui.updatePlayBtn();
                if (typeof window !== 'undefined' && typeof window.syncCardPlayState === 'function') window.syncCardPlayState();
            }
        };

        const requestPause = () => {
            state.userPaused = true;
            audio.pause();
            state.playing = false;
            ui.updatePlayBtn();
            if (typeof window !== 'undefined' && typeof window.syncCardPlayState === 'function') window.syncCardPlayState();
        };

        const recoverFromAudioError = async () => {
            if (!state.currentTrack || isAudioRecoveryPending) return;
            // Ignore aborts (e.g. from rapid track skipping or new track load) and non-errors
            if (audio.error && (audio.error.code === 1 || audio.error.code === 0)) {
                return;
            }
            const emitStreamHealth = typeof recordStreamHealth === 'function' ? recordStreamHealth : () => {};
            const mediaErrorCode = audio.error && Number.isFinite(Number(audio.error.code))
                ? Number(audio.error.code)
                : null;
            const isOfflineNow = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                ? window.__dtunesIsOffline()
                : (typeof navigator !== 'undefined' && !navigator.onLine);
            const isDownloadedNow = Boolean(
                (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(state.currentTrack.id)) ||
                (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(state.currentTrack.id))
            );

            if (isOfflineNow && !isDownloadedNow) {
                // If offline and current track is an online stream, stop retries and pause gracefully
                if (typeof finalizeActiveStall === 'function') finalizeActiveStall('offline_pause');
                emitStreamHealth('media_error', {
                    errorCode: mediaErrorCode,
                    retryCount: state._audioRetryCount || 0,
                    errorReason: 'offline_pause',
                    isOnline: false,
                    isOfflineTrack: false,
                });
                const pausedTime = Math.max(0, audio.currentTime || 0);
                audio.pause();
                state.playing = false;
                state.loading = false;
                isAudioRecoveryPending = false;
                state._playbackPausedDueToNetwork = {
                    trackId: state.currentTrack.id,
                    position: pausedTime
                };
                ui.setPlayerLoading(false);
                ui.updatePlayBtn();
                if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                if (window.ui && ui.showToast) {
                    ui.showToast('Offline — streaming paused. Downloaded songs are ready to play.', 'warning', 4000);
                }
                return;
            }

            isAudioRecoveryPending = true;
            state.loading = true;
            ui.setPlayerLoading(true);

            const resumeTime = Math.max(0, audio.currentTime || 0);
            state._audioRetryCount = (state._audioRetryCount || 0) + 1;
            emitStreamHealth('media_error', {
                errorCode: mediaErrorCode,
                retryCount: state._audioRetryCount,
                errorReason: 'audio_element_error',
                isOnline: !isOfflineNow,
                isOfflineTrack: Boolean(isDownloadedNow),
            });

            try {
                // Attempt 0: an offline copy is always preferred over the network
                if (
                    (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(state.currentTrack.id)) ||
                    (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(state.currentTrack.id))
                ) {
                    const offlineUrl = (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.getPlayUrl === 'function')
                        ? await offlineAdapter.getPlayUrl(state.currentTrack.id).catch(() => null)
                        : await offlineStore.getPlayUrl(state.currentTrack.id).catch(() => null);
                    if (offlineUrl) {
                        emitStreamHealth('retry_attempt', {
                            errorCode: mediaErrorCode,
                            retryCount: state._audioRetryCount,
                            errorReason: 'offline_fallback',
                            isOnline: !isOfflineNow,
                            isOfflineTrack: true,
                        });
                        audio.crossOrigin = 'anonymous';
                        audio.src = offlineUrl;
                        audio.load();
                        if (resumeTime > 0) {
                            try { audio.currentTime = resumeTime; } catch (_) {}
                        }
                        if (state.playing || !state.userPaused) await audio.play();
                        return;
                    }
                }

                // Attempts 1 & 2: Smooth retry at current timestamp before skipping track
                if (state._audioRetryCount <= 2 && state.currentTrack.url) {
                    emitStreamHealth('retry_attempt', {
                        errorCode: mediaErrorCode,
                        retryCount: state._audioRetryCount,
                        errorReason: 'smooth_retry',
                        isOnline: !isOfflineNow,
                        isOfflineTrack: Boolean(isDownloadedNow),
                    });
                    await new Promise(r => setTimeout(r, 400));
                    audio.crossOrigin = 'anonymous';
                    audio.src = state.currentTrack.url;
                    audio.load();
                    if (resumeTime > 0) {
                        try { audio.currentTime = resumeTime; } catch (_) {}
                    }
                    if (state.playing || !state.userPaused) await audio.play();
                    return;
                }

                // Attempt 3: Refresh song details via server catalog proxy (?refresh=1 forces alternate mirror)
                if (state._audioRetryCount === 3) {
                    emitStreamHealth('retry_attempt', {
                        errorCode: mediaErrorCode,
                        retryCount: state._audioRetryCount,
                        errorReason: 'api_refresh',
                        isOnline: !isOfflineNow,
                        isOfflineTrack: Boolean(isDownloadedNow),
                    });
                    const refreshed = await jiosaavnAPI.getSong(state.currentTrack.id, { refresh: true });
                    if (refreshed?.url) {
                        state.currentTrack.url = refreshed.url;
                        state._usingStreamProxy = false;
                        try {
                            audio.crossOrigin = 'anonymous';
                            audio.src = refreshed.url;
                            audio.load();
                            if (resumeTime > 0) {
                                try { audio.currentTime = resumeTime; } catch (_) {}
                            }
                            if (state.playing || !state.userPaused) await audio.play();
                            return;
                        } catch (directPlayErr) {
                            // Fall through to allowlisted stream relay fallback
                        }
                    }
                }

                // Attempt 4 (or direct CDN failure after refresh): fall back to validated server stream relay
                if (state._audioRetryCount <= 4 && !state._usingStreamProxy && state.currentTrack.url && typeof jiosaavnAPI.getStreamProxyUrl === 'function') {
                    const directUrl = state.currentTrack.url;
                    if (directUrl.startsWith('https://')) {
                        emitStreamHealth('retry_attempt', {
                            errorCode: mediaErrorCode,
                            retryCount: state._audioRetryCount,
                            errorReason: 'stream_proxy',
                            isOnline: !isOfflineNow,
                            isOfflineTrack: Boolean(isDownloadedNow),
                        });
                        state._usingStreamProxy = true;
                        audio.crossOrigin = 'anonymous';
                        audio.src = jiosaavnAPI.getStreamProxyUrl(directUrl);
                        audio.load();
                        if (resumeTime > 0) {
                            try { audio.currentTime = resumeTime; } catch (_) {}
                        }
                        if (state.playing || !state.userPaused) await audio.play();
                        return;
                    }
                }

                emitStreamHealth('forced_skip', {
                    errorCode: mediaErrorCode,
                    retryCount: state._audioRetryCount,
                    errorReason: 'retry_exhausted',
                    isOnline: !isOfflineNow,
                    isOfflineTrack: Boolean(isDownloadedNow),
                });
                if (typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast("Couldn't play this track. Skipping to next...", 'error', 4000);
                }
                player.next();
            } catch (e) {
                if (state._audioRetryCount > 4 || state._usingStreamProxy) {
                    emitStreamHealth('forced_skip', {
                        errorCode: mediaErrorCode,
                        retryCount: state._audioRetryCount,
                        errorReason: e && (e.name || e.message) ? String(e.name || e.message) : 'recovery_failed',
                        isOnline: !isOfflineNow,
                        isOfflineTrack: Boolean(isDownloadedNow),
                    });
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast("Couldn't play this track. Skipping to next...", 'error', 4000);
                    }
                    player.next();
                }
            } finally {
                isAudioRecoveryPending = false;
                state.loading = false;
                ui.setPlayerLoading(false);
            }
        };

        // Offline safety net: a track that is not saved on this device can never
        // start playback while the app has no connection, whatever UI path led here.
        const isOfflineBlockedTrack = (track) => {
            if (!track) return false;
            try {
                const offline = typeof window !== 'undefined' &&
                    typeof window.__dtunesIsOffline === 'function' &&
                    window.__dtunesIsOffline();
                if (!offline) return false;
                const trackId = track.saavn_id || track.id;
                if (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(trackId)) {
                    return false;
                }
                if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(trackId)) {
                    return false;
                }
                if (typeof offlineStore === 'undefined' || !offlineStore || typeof offlineStore.isDownloaded !== 'function') return true;
                return !offlineStore.isDownloaded(trackId);
            } catch (_) {
                return false;
            }
        };

        const notifyOfflineBlockedTrack = (track) => {
            if (typeof ui !== 'undefined' && ui.showToast) {
                const name = track && track.name ? `"${track.name}" ` : 'This song ';
                ui.showToast(`${name}is not downloaded for offline playback`, 'warning', 3000);
            }
        };

        window.playSongById = (storeId, shelfId = null, trackIndex = -1) => {
            const song = songStore.get(storeId);
            if (!song) return;

            if (isOfflineBlockedTrack(song)) {
                notifyOfflineBlockedTrack(song);
                return;
            }

            const clickedId = String(song.id ?? song.saavn_id ?? '');
            const currentId = state.currentTrack ? String(state.currentTrack.id ?? state.currentTrack.saavn_id ?? '') : '';
            if (clickedId && currentId === clickedId && state.loaded) {
                player.togglePlay();
                return;
            }

            if (shelfId !== null && shelfId !== undefined && String(shelfId) !== '' &&
                typeof shelfStore !== 'undefined' && shelfStore && typeof shelfStore.get === 'function') {
                const shelfTracks = shelfStore.get(shelfId);
                if (Array.isArray(shelfTracks) && shelfTracks.length > 0) {
                    let resolvedIdx = -1;
                    const playableTracks = [];
                    for (let i = 0; i < shelfTracks.length; i++) {
                        const candidate = shelfTracks[i];
                        if (!candidate || isOfflineBlockedTrack(candidate)) continue;
                        if (i === trackIndex) {
                            resolvedIdx = playableTracks.length;
                        }
                        playableTracks.push(candidate);
                    }
                    if (resolvedIdx === -1 && clickedId) {
                        resolvedIdx = playableTracks.findIndex(t => String(t.id ?? t.saavn_id ?? '') === clickedId);
                    }
                    if (playableTracks.length > 0 && resolvedIdx >= 0) {
                        state.queue = playableTracks.map(t => ({ ...t }));
                        state.idx = resolvedIdx;
                        state.shuffledOrder = [];
                        state.shufflePointer = 0;
                        if (state.shuffle) {
                            generateShuffledQueue();
                        }
                    }
                }
            }

            const isSearch = !document.getElementById('view-search')?.classList.contains('hidden') ||
                             document.body.classList.contains('mobile-search-open');
            if (isSearch && typeof searchManager !== 'undefined' && searchManager.addToRecentSearches) {
                searchManager.addToRecentSearches(song);
            }
            player.playDirect(song);
        };

        const isPlayerOffline = () => {
            if (typeof isNetworkOffline === 'function') return isNetworkOffline();
            if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                return window.__dtunesIsOffline();
            }
            return typeof navigator !== 'undefined' && navigator.onLine === false;
        };

        window.playContext = async (type, id, fallbackName = '') => {
            try {
                let songs = [];
                if (type === 'liked') {
                    if (typeof ui !== 'undefined' && typeof ui.playPlaylist === 'function') {
                        await ui.playPlaylist('Liked Songs');
                        return;
                    }
                    const likedSongs = await resolveLikedSongs();
                    songs = isPlayerOffline() ? likedSongs.filter(s => !isOfflineBlockedTrack(s)) : likedSongs;
                    if (songs.length === 0 && isPlayerOffline()) {
                        if (typeof ui !== 'undefined' && ui.showToast) {
                            ui.showToast('No downloaded tracks available offline in Liked Songs', 'warning');
                        }
                        return;
                    }
                } else if (isPlayerOffline()) {
                    if (typeof localTrackResolver !== 'undefined' && localTrackResolver) {
                        if (type === 'album') {
                            const res = await localTrackResolver.findOfflineAlbumTracks({ albumId: id });
                            songs = res.tracks || [];
                        } else if (type === 'artist') {
                            const res = await localTrackResolver.findOfflineArtistTracks({ artistId: id, artistName: fallbackName || '' });
                            songs = res.tracks || [];
                        }
                    }
                    if (songs.length === 0) {
                        if (typeof ui !== 'undefined' && ui.showToast) {
                            const label = type === 'album' ? 'album' : (type === 'artist' ? 'artist' : 'collection');
                            ui.showToast(`No downloaded tracks available offline for this ${label}`, 'warning');
                        }
                        return;
                    }
                } else {
                    const cleanId = id ? String(id).trim() : '';
                    if (cleanId) {
                        const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/${type}s?id=${encodeURIComponent(cleanId)}`);
                        if (type === 'album') songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                        else if (type === 'artist') songs = (data.data?.topSongs || data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                    }
                    if (type === 'artist' && songs.length === 0) {
                        const queryName = String(fallbackName || cleanId || '').trim();
                        if (queryName) {
                            try {
                                const searchRes = await jiosaavnAPI.fetchWithRetry(`/api/catalog/search/artists?query=${encodeURIComponent(queryName)}`);
                                const firstArtist = searchRes.data?.results?.[0];
                                if (firstArtist?.id) {
                                    const full = await jiosaavnAPI.fetchWithRetry(`/api/catalog/artists?id=${encodeURIComponent(firstArtist.id)}`);
                                    songs = (full.data?.topSongs || full.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                                }
                            } catch (_) {}
                            if (songs.length === 0 && typeof jiosaavnAPI.searchSongs === 'function') {
                                const searched = await jiosaavnAPI.searchSongs(queryName, 12);
                                songs = (Array.isArray(searched) ? searched : []).filter(Boolean);
                            }
                        }
                    }
                }

                if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs, { deprioritizeCompilations: type === 'artist' });
                }

                if (songs.length > 0) {
                    player.playFromList(songs, 0);
                } else if (typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast(type === 'liked' ? 'No liked songs to play' : 'No playable tracks found', 'info');
                }
            } catch (e) {
                console.error('[DTunes] Failed to play context:', type, id, e);
                if (typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast('Unable to start playback. Please try again.', 'error');
                }
            }
        };

        const recommendationEvents = {
            currentPlayStartAt: 0,
            lastStartedSongId: null,
            completedSongId: null,
            contextForTrack: (track, extra = {}) => {
                const source = track?.source === 'recommendation'
                    ? 'recommendation'
                    : (!document.getElementById('view-search').classList.contains('hidden') ? 'search' : 'manual');
                return { source, playlistType: track?.playlistType, ...extra };
            },
            record: (eventType, song, details = {}) => {
                if (!window.recommendationClient) return;
                window.recommendationClient.recordEvent(eventType, song, {
                    ...details,
                    context: details.context || recommendationEvents.contextForTrack(song),
                });
            },
            maybeRecordSkip: () => {
                if (!state.currentTrack || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
                const progress = audio.currentTime / audio.duration;
                if (progress > 0.02 && progress < 0.5 && recommendationEvents.completedSongId !== state.currentTrack.id) {
                    recommendationEvents.record('skip', state.currentTrack, {
                        playDurationSeconds: Math.floor(audio.currentTime),
                        songDurationSeconds: Math.floor(audio.duration),
                    });
                }
            }
        };

        const LIKED_SONG_HYDRATION_CONCURRENCY = 6;
        const resolveLikedSongs = async () => {
            if (!Array.isArray(state.likedIds) || state.likedIds.length === 0) return [];
            const entries = state.likedIds.slice();
            let mutated = false;

            if (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.resolveTrackList === 'function') {
                const { tracks, resolvedByIndex } = await localTrackResolver.resolveTrackList(entries, {
                    allowNetwork: !isPlayerOffline(),
                    concurrency: LIKED_SONG_HYDRATION_CONCURRENCY
                });
                for (let i = 0; i < entries.length; i++) {
                    if (typeof entries[i] === 'string' && resolvedByIndex[i] && state.likedIds[i] === entries[i]) {
                        state.likedIds[i] = resolvedByIndex[i];
                        mutated = true;
                    }
                }
                if (mutated) {
                    if (typeof player !== 'undefined' && typeof player.invalidateLikedIndex === 'function') {
                        player.invalidateLikedIndex();
                    } else {
                        _invalidateLikedTrackIndex();
                    }
                    try {
                        localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                    } catch (_) {}
                }
                return tracks;
            }

            const resolved = new Array(entries.length).fill(null);
            const pending = [];
            let localCache = null;

            const getLocalCache = async () => {
                if (localCache) return localCache;
                localCache = new Map();
                const indexSong = (song) => {
                    if (!song || typeof song !== 'object') return;
                    const sid = song.id ?? song.saavn_id;
                    if (sid !== undefined && sid !== null && String(sid) !== '') {
                        const key = String(sid);
                        if (!localCache.has(key)) localCache.set(key, song);
                    }
                };
                indexSong(state.currentTrack);
                for (const list of [state.queue, state.userQueue, state.playHistory, state.libraryIds]) {
                    if (!Array.isArray(list)) continue;
                    for (const item of list) indexSong(item);
                }
                if (typeof window !== 'undefined' && typeof window.dtunesOfflineList === 'function') {
                    try {
                        const desktopList = window.dtunesOfflineList() || [];
                        for (const item of desktopList) indexSong(item);
                    } catch (_) {}
                }
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.list === 'function') {
                    try {
                        const webList = await offlineStore.list();
                        for (const item of (webList || [])) indexSong(item);
                    } catch (_) {}
                }
                return localCache;
            };

            const findLocalSong = async (id) => {
                if (typeof songStore !== 'undefined' && songStore && typeof songStore.getByTrackId === 'function') {
                    const stored = songStore.getByTrackId(id);
                    if (stored && typeof stored === 'object') return stored;
                }
                return (await getLocalCache()).get(String(id)) || null;
            };

            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (typeof entry === 'string') {
                    if (!entry) continue;
                    const cached = await findLocalSong(entry);
                    if (cached) {
                        resolved[i] = cached;
                        if (state.likedIds[i] === entry) {
                            state.likedIds[i] = cached;
                            mutated = true;
                        }
                    } else {
                        pending.push({ index: i, id: entry });
                    }
                } else if (entry && typeof entry === 'object') {
                    resolved[i] = entry;
                }
            }

            if (pending.length > 0 && !isPlayerOffline()) {
                const workerCount = Math.min(LIKED_SONG_HYDRATION_CONCURRENCY, pending.length);
                let cursor = 0;
                const runWorker = async () => {
                    while (cursor < pending.length) {
                        const { index, id } = pending[cursor++];
                        try {
                            const fetched = await jiosaavnAPI.getSong(id);
                            if (fetched && typeof fetched === 'object') {
                                resolved[index] = fetched;
                                if (state.likedIds[index] === id) {
                                    state.likedIds[index] = fetched;
                                    mutated = true;
                                }
                            }
                        } catch (_) {}
                    }
                };
                await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
            }

            if (mutated) {
                if (typeof player !== 'undefined' && typeof player.invalidateLikedIndex === 'function') {
                    player.invalidateLikedIndex();
                } else {
                    _invalidateLikedTrackIndex();
                }
                try {
                    localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                } catch (_) {}
            }

            return resolved.filter(Boolean);
        };

        const player = {
            getUpcomingAutoTracks: () => {
                if (!state.queue || state.queue.length === 0) return [];
                if (state.shuffle) {
                    if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                        generateShuffledQueue();
                    }
                    return state.shuffledOrder
                        .slice(state.shufflePointer + 1)
                        .map(i => state.queue[i])
                        .filter(Boolean);
                }
                return state.queue.slice(state.idx + 1).filter(Boolean);
            },
            playFromQueue: (section, index) => {
                index = Number(index);
                if (!Number.isInteger(index) || index < 0) return;

                if (section === 'manual') {
                    if (!state.userQueue || index >= state.userQueue.length) return;
                    const target = state.userQueue[index];
                    if (!target) return;
                    if (isOfflineBlockedTrack(target)) {
                        notifyOfflineBlockedTrack(target);
                        return;
                    }
                    state.userQueue.splice(0, index + 1);
                    player.playDirect(target);
                    return;
                }

                if (section === 'auto') {
                    if (!state.queue || state.queue.length === 0) return;
                    if (state.shuffle) {
                        if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                            generateShuffledQueue();
                        }
                        const targetPointer = state.shufflePointer + 1 + index;
                        if (targetPointer >= state.shuffledOrder.length) return;
                        const queueIdx = state.shuffledOrder[targetPointer];
                        const target = state.queue[queueIdx];
                        if (!target) return;
                        if (isOfflineBlockedTrack(target)) {
                            notifyOfflineBlockedTrack(target);
                            return;
                        }
                        state.userQueue = [];
                        state.shufflePointer = targetPointer;
                        state.idx = queueIdx;
                        player.playDirect(target);
                    } else {
                        const targetIdx = state.idx + 1 + index;
                        if (targetIdx >= state.queue.length) return;
                        const target = state.queue[targetIdx];
                        if (!target) return;
                        if (isOfflineBlockedTrack(target)) {
                            notifyOfflineBlockedTrack(target);
                            return;
                        }
                        state.userQueue = [];
                        state.idx = targetIdx;
                        player.playDirect(target);
                    }
                    return;
                }

                if (section === 'autoplay') {
                    if (!Array.isArray(state.autoplayQueue) || index >= state.autoplayQueue.length) return;
                    const target = state.autoplayQueue[index];
                    if (!target) return;
                    if (isOfflineBlockedTrack(target)) {
                        notifyOfflineBlockedTrack(target);
                        return;
                    }
                    state.autoplayQueue.splice(index, 1);
                    if (!Array.isArray(state.queue)) state.queue = [];
                    const prevLen = state.queue.length;
                    state.queue.push(target);
                    if (state.shuffle) {
                        if (!Array.isArray(state.shuffledOrder) || state.shuffledOrder.length !== prevLen) {
                            generateShuffledQueue();
                        } else {
                            state.shuffledOrder.push(prevLen);
                            state.shufflePointer = state.shuffledOrder.length - 1;
                        }
                    }
                    state.idx = prevLen;
                    player.playDirect(target);
                }
            },
            removeFromQueue: (section, index) => {
                index = Number(index);
                if (section === 'manual') {
                    if (state.userQueue && index >= 0 && index < state.userQueue.length) {
                        state.userQueue.splice(index, 1);
                    }
                } else if (section === 'autoplay') {
                    if (Array.isArray(state.autoplayQueue) && index >= 0 && index < state.autoplayQueue.length) {
                        const [removed] = state.autoplayQueue.splice(index, 1);
                        if (removed && state.nextTrackPreloadId === removed.id) {
                            state.nextTrackPreloadId = null;
                        }
                    }
                } else if (section === 'auto') {
                    if (state.shuffle && state.shuffledOrder) {
                        const targetPointer = state.shufflePointer + 1 + index;
                        if (targetPointer < state.shuffledOrder.length) {
                            const origIdx = state.shuffledOrder[targetPointer];
                            state.shuffledOrder.splice(targetPointer, 1);
                            if (origIdx >= 0 && origIdx < state.queue.length) {
                                state.queue.splice(origIdx, 1);
                                if (state.idx > origIdx) {
                                    state.idx--;
                                }
                                for (let i = 0; i < state.shuffledOrder.length; i++) {
                                    if (state.shuffledOrder[i] > origIdx) {
                                        state.shuffledOrder[i]--;
                                    }
                                }
                            }
                        }
                    } else if (state.queue) {
                        const targetIdx = state.idx + 1 + index;
                        if (targetIdx < state.queue.length) {
                            state.queue.splice(targetIdx, 1);
                        }
                    }
                }
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
            },
            triggerUpNextHandoff: () => {
                // Desktop Next button entry point. It used to bail out unless `state.nextTrack` was
                // truthy, but nothing in the app ever sets that field, so Next silently did nothing.
                player.next();
            },
            smoothGlideToStart: () => {
                audio.currentTime = 0;
            },

            playFromList: (songs, index = 0, options = {}) => {
                const list = Array.isArray(songs) ? songs.filter(Boolean) : [];
                if (list.length === 0) return false;

                const shouldShuffle = Boolean(options && options.shuffle);
                state.autoplayQueue = [];
                let targetIdx = Number.isInteger(index) ? index : parseInt(index, 10);
                if (!Number.isFinite(targetIdx) || targetIdx < 0 || targetIdx >= list.length) {
                    targetIdx = 0;
                }

                if (shouldShuffle) {
                    const playableIndices = [];
                    for (let i = 0; i < list.length; i++) {
                        if (!isOfflineBlockedTrack(list[i])) playableIndices.push(i);
                    }
                    if (playableIndices.length === 0) {
                        notifyOfflineBlockedTrack(list[0]);
                        return false;
                    }
                    targetIdx = playableIndices[Math.floor(Math.random() * playableIndices.length)];
                } else if (isOfflineBlockedTrack(list[targetIdx])) {
                    notifyOfflineBlockedTrack(list[targetIdx]);
                    return false;
                }

                state.queue = [...list];
                state.userQueue = [];
                state.idx = targetIdx;

                if (shouldShuffle) {
                    state.shuffle = true;
                    try { localStorage.setItem('playShuffle', 'true'); } catch (_) {}
                    generateShuffledQueue();
                    if (typeof ui !== 'undefined' && ui.updateShuffleBtn) ui.updateShuffleBtn();
                } else if (state.shuffle) {
                    generateShuffledQueue();
                }

                player.playDirect(state.queue[state.idx]);
                return true;
            },

            playDirect: async (track, options = {}) => {
                if (!track) return;
                if (isOfflineBlockedTrack(track)) {
                    notifyOfflineBlockedTrack(track);
                    return;
                }
                const requestedStartTime = Number(options?.startTime);
                const startTime = Number.isFinite(requestedStartTime) && requestedStartTime > 0 ? requestedStartTime : 0;
                if (typeof persist !== 'undefined' && typeof persist.cancelHydration === 'function') {
                    persist.cancelHydration();
                }
                const currentRequestId = ++playRequestId;
                finalizeActiveStall('track_change');
                playRequestStartedAt = Date.now();
                playRequestTrackId = track.saavn_id || track.id || null;
                recommendationEvents.maybeRecordSkip();
                isPlaybackPending = true;
                
                state.upNextTriggered = false;
                state.loading = true;
                state.loaded = false;
                state._audioRetryCount = 0;
                state._usingStreamProxy = false;
                const canonicalTrack = (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork({ ...track })
                    : { ...track };
                state.currentTrack = canonicalTrack;
                if (startTime > 0) {
                    const trackDur = Number.isFinite(Number(canonicalTrack.duration)) && Number(canonicalTrack.duration) > 0 ? Number(canonicalTrack.duration) : 0;
                    const clampedInitial = trackDur > 0 ? Math.min(startTime, trackDur) : startTime;
                    const seekBarEl = document.getElementById('seek-bar');
                    const fsSeekBarEl = document.getElementById('fs-seek-bar');
                    if (seekBarEl) {
                        if (trackDur > 0) seekBarEl.max = trackDur;
                        else if (clampedInitial > (Number(seekBarEl.max) || 0)) seekBarEl.max = clampedInitial;
                        seekBarEl.value = clampedInitial;
                    }
                    if (fsSeekBarEl) {
                        if (trackDur > 0) fsSeekBarEl.max = trackDur;
                        else if (clampedInitial > (Number(fsSeekBarEl.max) || 0)) fsSeekBarEl.max = clampedInitial;
                        fsSeekBarEl.value = clampedInitial;
                    }
                    if (typeof window !== 'undefined' && typeof window.updateTimeReadouts === 'function') {
                        window.updateTimeReadouts(clampedInitial, trackDur);
                    } else {
                        const currTimeEl = document.getElementById('seek-current-time');
                        const durTimeEl = document.getElementById('seek-duration-time');
                        if (currTimeEl) currTimeEl.textContent = utils.formatTime(clampedInitial);
                        if (durTimeEl && trackDur > 0) durTimeEl.textContent = utils.formatTime(trackDur);
                    }
                    if (typeof paintPlayhead === 'function' && trackDur > 0) {
                        paintPlayhead(clampedInitial / trackDur);
                    }
                } else {
                    state.pendingResumeTime = null;
                    resetSeekbarAndTimes(canonicalTrack);
                }

                document.body.classList.add('has-active-track');
                document.getElementById('queue-wrapper')?.classList.remove('preview-expanded', 'track-swap-out');
                document.getElementById('player-footer')?.classList.remove('translate-y-[150%]', 'opacity-0');
                ui.updateMetadata(state.currentTrack, { loading: true });
                ui.setPlayerLoading(true);
                ui.updatePlayBtn();
                ui.renderQueue();
                persist.save();
                
                const safetyTimer = setTimeout(() => {
                    if (currentRequestId === playRequestId && isPlaybackPending) {
                        isPlaybackPending = false;
                        state.loading = false;
                        ui.setPlayerLoading(false);
                    }
                }, 8000);

                const setupAndStartPlayback = async (urlToPlay) => {
                    if (currentRequestId !== playRequestId) return false;
                    let appliedStartTime = false;
                    let onResumeMeta = null;
                    const applyStartTime = () => {
                        if (appliedStartTime || startTime <= 0 || currentRequestId !== playRequestId) return;
                        const dur = (Number.isFinite(audio.duration) && audio.duration > 0)
                            ? audio.duration
                            : (Number.isFinite(Number(state.currentTrack?.duration)) && Number(state.currentTrack.duration) > 0
                                ? Number(state.currentTrack.duration)
                                : 0);
                        const target = dur > 0 ? Math.max(0, Math.min(startTime, dur)) : startTime;
                        try {
                            audio.currentTime = target;
                            appliedStartTime = true;
                        } catch (_) {}
                        state.pendingResumeTime = null;
                        const sb = document.getElementById('seek-bar');
                        if (sb) {
                            if (dur > 0) sb.max = dur;
                            else if (target > (Number(sb.max) || 0)) sb.max = target;
                            sb.value = target;
                        }
                        const currTimeEl = document.getElementById('seek-current-time');
                        const durTimeEl = document.getElementById('seek-duration-time');
                        if (currTimeEl) currTimeEl.textContent = utils.formatTime(target);
                        if (durTimeEl && dur > 0) durTimeEl.textContent = utils.formatTime(dur);
                        if (typeof paintPlayhead === 'function' && dur > 0) {
                            paintPlayhead(target / dur);
                        }
                    };
                    if (startTime > 0) {
                        onResumeMeta = () => {
                            audio.removeEventListener('loadedmetadata', onResumeMeta);
                            onResumeMeta = null;
                            applyStartTime();
                        };
                        audio.addEventListener('loadedmetadata', onResumeMeta);
                    }

                    audio.crossOrigin = 'anonymous';
                    audio.preload = 'auto';
                    audio.src = urlToPlay;
                    audio.load();

                    state.loaded = true;
                    ui.enableControls();
                    audio.loop = false;

                    try {
                        await audio.play();
                    } catch (playErr) {
                        const isNonCorsPlayRejection =
                            currentRequestId !== playRequestId ||
                            playErr?.name === 'AbortError' ||
                            playErr?.name === 'NotAllowedError';
                        if (isNonCorsPlayRejection) {
                            if (onResumeMeta) audio.removeEventListener('loadedmetadata', onResumeMeta);
                            throw playErr;
                        }
                        const isWebAudioBound =
                            (typeof isAudioContextInitialized !== 'undefined' && isAudioContextInitialized) ||
                            (typeof source !== 'undefined' && Boolean(source));
                        if (audio.crossOrigin && !isWebAudioBound) {
                            console.warn('[DTunes] Retrying audio play without crossOrigin:', playErr);
                            audio.removeAttribute('crossorigin');
                            appliedStartTime = false;
                            audio.load();
                            await audio.play();
                        } else {
                            if (onResumeMeta) audio.removeEventListener('loadedmetadata', onResumeMeta);
                            throw playErr;
                        }
                    }
                    if (currentRequestId !== playRequestId) {
                        if (onResumeMeta) audio.removeEventListener('loadedmetadata', onResumeMeta);
                        return false;
                    }
                    if (startTime > 0 && !appliedStartTime && Number.isFinite(audio.duration) && audio.duration > 0) {
                        if (onResumeMeta) {
                            audio.removeEventListener('loadedmetadata', onResumeMeta);
                            onResumeMeta = null;
                        }
                        applyStartTime();
                    }
                    state.pendingResumeTime = null;

                    state.playing = true;
                    state.loading = false;
                    ui.setPlayerLoading(false);
                    ui.updatePlayBtn();

                    const isRepeatStart = recommendationEvents.lastStartedSongId === track.id && Date.now() - recommendationEvents.currentPlayStartAt < 15 * 60 * 1000;
                    recommendationEvents.currentPlayStartAt = Date.now();
                    recommendationEvents.lastStartedSongId = track.id;
                    recommendationEvents.completedSongId = null;
                    recommendationEvents.record(isRepeatStart ? 'repeat' : (recommendationEvents.contextForTrack(track).source === 'search' ? 'search_play' : 'play_start'), track, {
                        songDurationSeconds: track.duration,
                        context: recommendationEvents.contextForTrack(track),
                    });
                    
                    if (!isAudioContextInitialized) setupAudioContext();
                    if (audioContext && audioContext.state === 'suspended') {
                        audioContext.resume().catch(err => console.warn('[DTunes] Could not resume audioContext in playDirect:', err));
                    }
                    applyEqualizer();
                    
                    ui.updateMetadata(state.currentTrack);
                    ui.renderQueue();
                    primeNextTrack(); 
                    if (typeof lyricsManager !== 'undefined') lyricsManager.fetchLyricsForTrack(state.currentTrack);
                    if (typeof viz !== 'undefined') viz.start();
                    
                    const nowPlayedIso = new Date().toISOString();
                    const trackWithTime = { ...state.currentTrack, playedAt: nowPlayedIso, played_at: nowPlayedIso };
                    state.playHistory = state.playHistory.filter(t => {
                        if (!t) return false;
                        if (t.id === track.id) return false;
                        if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                            return !utils.areDuplicateTracks(t, state.currentTrack);
                        }
                        return true;
                    });
                    state.playHistory.unshift(trackWithTime);
                    if(state.playHistory.length > 100) state.playHistory.pop();
                    localStorage.setItem('playHistory', JSON.stringify(state.playHistory));

                    if (typeof searchManager !== 'undefined' && searchManager.addToRecentSearches) {
                        const isSearchView = (typeof ui !== 'undefined' && ui.getCurrentView && ui.getCurrentView() === 'search') || document.body.classList.contains('mobile-search-open');
                        if (isSearchView || track.source === 'search' || track.isSearchResult) {
                            searchManager.addToRecentSearches(track);
                        }
                    }
                    
                    if (window.listeningSession) listeningSession.start(state.currentTrack);
                    const historyListEl = document.getElementById('history-list');
                    const isHistoryVisible = Boolean(
                        (state.activeQueueTab === 'history' && state.queueExpanded) ||
                        (historyListEl && historyListEl.offsetParent !== null)
                    );
                    if (isHistoryVisible) {
                        state.historyDirty = false;
                        ui.renderHistory();
                    } else {
                        state.historyDirty = true;
                        const scheduleIdle = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function'
                            ? window.requestIdleCallback
                            : (fn) => setTimeout(fn, 250);
                        scheduleIdle(() => {
                            if (state.historyDirty) {
                                state.historyDirty = false;
                                ui.renderHistory();
                            }
                        });
                    }
                    if (ui.updateAlbumCarouselPeeks) ui.updateAlbumCarouselPeeks();
                    if(!document.getElementById('view-home').classList.contains('hidden')) homeView.renderRecentlyPlayed();
                    persist.save();
                    return true;
                };

                try {
                    // Offline copies play instantly and need no network round-trip
                    const offlineId = track.saavn_id || track.id;
                    if (
                        (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(offlineId)) ||
                        (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(offlineId))
                    ) {
                        const offlineUrl = (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.getPlayUrl === 'function')
                            ? await offlineAdapter.getPlayUrl(offlineId).catch(() => null)
                            : await offlineStore.getPlayUrl(offlineId).catch(() => null);
                        if (currentRequestId !== playRequestId) return;
                        if (offlineUrl) {
                            await setupAndStartPlayback(offlineUrl);
                            return;
                        }
                    }
                    const hasStreamUrl = Boolean(track.url && jiosaavnAPI.isStreamingUrl(track.url));
                    if (hasStreamUrl) {
                        // Instant playback with known streaming URL
                        await setupAndStartPlayback(track.url);
                        // Refresh details asynchronously in background for 320kbps upgrade and accurate lyrics (online only)
                        if (!track.isOffline && !String(track.url).startsWith('dtunes-media://')) {
                            jiosaavnAPI.getSong(track.id).then((freshDetails) => {
                                if (currentRequestId === playRequestId && freshDetails) {
                                    const prev = state.currentTrack || {};
                                    const mergedTrack = (typeof utils !== 'undefined' && typeof utils.mergeTrackPreservingArtwork === 'function')
                                        ? utils.mergeTrackPreservingArtwork(prev, freshDetails)
                                        : { ...prev, ...freshDetails };
                                    const prevTitle = prev.name || prev.title || '';
                                    const nextTitle = mergedTrack.name || mergedTrack.title || prevTitle;
                                    const prevArtist = prev.artist || '';
                                    const nextArtist = mergedTrack.artist || prevArtist;
                                    const lyricsKeyChanged = nextTitle !== prevTitle || nextArtist !== prevArtist;
                                    const sameMetadata = mergedTrack.img === prev.img && !lyricsKeyChanged;
                                    state.currentTrack = mergedTrack;
                                    if (!sameMetadata) {
                                        ui.updateMetadata(state.currentTrack);
                                    }
                                    if (lyricsKeyChanged && typeof lyricsManager !== 'undefined') {
                                        lyricsManager.fetchLyricsForTrack(state.currentTrack);
                                    }
                                }
                            }).catch(() => {});
                        }
                    } else {
                        // URL not in memory or failed allowlist validation; fetch canonical details before playing
                        let freshDetails = await jiosaavnAPI.getSong(track.id);
                        if (currentRequestId !== playRequestId) return;

                        let playUrl = (freshDetails?.url && jiosaavnAPI.isStreamingUrl(freshDetails.url))
                            ? freshDetails.url
                            : (track.url && jiosaavnAPI.isStreamingUrl(track.url) ? track.url : null);
                        if (!playUrl) {
                            const searchQuery = `${track.name || track.title || ''} ${track.artist || ''}`.trim();
                            if (searchQuery) {
                                try {
                                    const searchResults = await jiosaavnAPI.searchSongs(searchQuery, 1);
                                    if (currentRequestId !== playRequestId) return;
                                    if (searchResults && searchResults.length > 0 && searchResults[0].url && jiosaavnAPI.isStreamingUrl(searchResults[0].url)) {
                                        freshDetails = searchResults[0];
                                        playUrl = searchResults[0].url;
                                    }
                                } catch (_) {}
                            }
                        }
                        if (currentRequestId !== playRequestId) return;
                        if (!playUrl || !jiosaavnAPI.isStreamingUrl(playUrl)) throw new Error('No audio URL found');
                        
                        track = (typeof utils !== 'undefined' && typeof utils.mergeTrackPreservingArtwork === 'function')
                            ? { ...utils.mergeTrackPreservingArtwork(track, freshDetails), url: playUrl }
                            : { ...track, ...freshDetails, url: playUrl };
                        state.currentTrack = track;
                        await setupAndStartPlayback(playUrl);
                    }
                } catch (error) {
                    if (currentRequestId === playRequestId) {
                        console.error('[DTunes] Error playing track:', error);
                        playRequestStartedAt = null;
                        playRequestTrackId = null;
                        recordStreamHealth('play_failure', {
                            errorReason: error && (error.name || error.message) ? String(error.name || error.message) : 'play_direct_failed',
                        }, track);
                        state.playing = false;
                        state.loading = false;
                        ui.setPlayerLoading(false);
                        ui.updatePlayBtn();
                        if (error?.name !== 'AbortError' && typeof ui !== 'undefined' && ui.showToast) {
                            const trackTitle = track?.name || track?.title;
                            const msg = trackTitle
                                ? `Couldn't play "${trackTitle}". Try again or pick another track.`
                                : "Couldn't play this track. Try again or pick another track.";
                            ui.showToast(msg, 'error', 4000);
                        }
                    }
                } finally {
                    clearTimeout(safetyTimer);
                    if (currentRequestId === playRequestId) {
                        isPlaybackPending = false;
                    }
                }
            },
            togglePlay: () => {
                if(!state.loaded) return;
                if (typeof viz !== 'undefined') viz.start();
                if(state.playing && !audio.paused && !audio.ended) { requestPause(); } else { requestPlay(); }
            },
            pause: () => requestPause(),
            seek: (time) => {
                if (!state.loaded || !Number.isFinite(time)) return;
                state.pendingResumeTime = null;
                const targetTime = Math.max(0, Math.min(time, audio.duration || time));
                audio.currentTime = targetTime;
                currentProgress = audio.duration ? targetTime / audio.duration : 0;
                const sb = document.getElementById('seek-bar');
                if (sb) sb.value = targetTime;
                const fsSb = document.getElementById('fs-seek-bar');
                if (fsSb) fsSb.value = targetTime;
                if (typeof window !== 'undefined' && typeof window.updateTimeReadouts === 'function') {
                    window.updateTimeReadouts(targetTime, audio.duration);
                }
                if (typeof lyricsManager !== 'undefined') lyricsManager.syncTime(targetTime, true);
                if (typeof viz !== 'undefined') viz.start();
                updateMediaPosition();
            },
            getPlayRequestId: () => playRequestId,
            maybePrefetchAutoplay,
            clearAutoplayQueue: (options = {}) => {
                const hadPreloaded = Array.isArray(state.autoplayQueue)
                    && state.autoplayQueue.some(t => t && t.id && t.id === state.nextTrackPreloadId);
                state.autoplayQueue = [];
                lastAutoplayPrefetchRequestId = null;
                if (hadPreloaded) {
                    state.nextTrackPreloadId = null;
                }
                if (options.render !== false && typeof ui !== 'undefined' && ui && typeof ui.renderQueue === 'function') {
                    ui.renderQueue();
                }
            },
            setAutoplayQueue: (tracks, options = {}) => {
                if (state.autoplayEnabled === false) return 0;
                if (!Array.isArray(tracks) || tracks.length === 0) return 0;
                const expectedRequestId = options && typeof options.expectedRequestId === 'number'
                    ? options.expectedRequestId
                    : null;
                if (expectedRequestId !== null && expectedRequestId !== playRequestId) {
                    return 0;
                }
                if (!Array.isArray(state.autoplayQueue)) state.autoplayQueue = [];
                const baseBuffer = options && options.append ? state.autoplayQueue : [];
                const cleanId = (val) => String(val || '').replace(/^jiosaavn:\/\//, '').trim();
                const normTitle = (val) => String(val || '').trim().toLowerCase();
                const isDup = (a, b) => {
                    if (!a || !b) return false;
                    if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        return utils.areDuplicateTracks(a, b);
                    }
                    const idA = cleanId(a.id || a.saavn_id);
                    const idB = cleanId(b.id || b.saavn_id);
                    if (idA && idB && idA === idB) return true;
                    const tA = normTitle(a.name || a.title);
                    const tB = normTitle(b.name || b.title);
                    return Boolean(tA && tB && tA === tB);
                };

                const excluded = [
                    ...(state.currentTrack ? [state.currentTrack] : []),
                    ...(state.dislikedSongs || []),
                    ...(state.playHistory || []),
                    ...(state.queue || []),
                    ...(state.userQueue || []),
                    ...baseBuffer
                ];
                const excludedIds = new Set();
                const excludedTitles = new Set();
                for (const item of excluded) {
                    if (!item) continue;
                    if (typeof item === 'string') {
                        const id = cleanId(item);
                        if (id) excludedIds.add(id);
                        const title = normTitle(item);
                        if (title) excludedTitles.add(title);
                    } else if (typeof item === 'object') {
                        const id = cleanId(item.id || item.saavn_id);
                        if (id) excludedIds.add(id);
                        const title = normTitle(item.name || item.title);
                        if (title) excludedTitles.add(title);
                    }
                }

                const filtered = [];
                for (const candidate of tracks) {
                    if (!candidate || !(candidate.id || candidate.saavn_id)) continue;
                    const cid = cleanId(candidate.id || candidate.saavn_id);
                    const ctitle = normTitle(candidate.name || candidate.title);
                    if (cid && excludedIds.has(cid)) continue;
                    if (ctitle && excludedTitles.has(ctitle)) continue;
                    if (excluded.some(existing => typeof existing === 'object' && isDup(existing, candidate))) continue;
                    if (filtered.some(existing => isDup(existing, candidate))) continue;
                    filtered.push(candidate);
                }

                const deduped = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
                    ? utils.deduplicateSongs(filtered)
                    : filtered;
                if (deduped.length === 0) return 0;

                const MAX_AUTOPLAY_PREVIEW = 10;
                state.autoplayQueue = [...baseBuffer, ...deduped].slice(0, MAX_AUTOPLAY_PREVIEW);

                if (options.render !== false && typeof ui !== 'undefined' && ui && typeof ui.renderQueue === 'function') {
                    ui.renderQueue();
                }
                if (options.prime !== false) {
                    primeNextTrack();
                }
                return deduped.length;
            },
            promoteAutoplayTrackToQueue: (index) => {
                index = Number(index);
                if (!Array.isArray(state.autoplayQueue) || !Number.isInteger(index) || index < 0 || index >= state.autoplayQueue.length) {
                    return false;
                }
                const [track] = state.autoplayQueue.splice(index, 1);
                if (!track) return false;
                if (state.nextTrackPreloadId === track.id) {
                    state.nextTrackPreloadId = null;
                }
                player.addToQueue(track);
                return true;
            },
            appendAutoplayTracks: (tracks, options = {}) => {
                if (!Array.isArray(tracks) || tracks.length === 0) return 0;
                const expectedRequestId = options && typeof options.expectedRequestId === 'number'
                    ? options.expectedRequestId
                    : null;
                if (expectedRequestId !== null && expectedRequestId !== playRequestId) {
                    return 0;
                }
                if (!Array.isArray(state.queue)) state.queue = [];
                const seedTrack = options && options.seedTrack ? options.seedTrack : null;
                const isDup = (a, b) => {
                    if (!a || !b) return false;
                    if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        return utils.areDuplicateTracks(a, b);
                    }
                    const idA = String(a.id || a.saavn_id || '');
                    const idB = String(b.id || b.saavn_id || '');
                    return Boolean(idA && idB && idA === idB);
                };

                const filtered = [];
                for (const candidate of tracks) {
                    if (!candidate || !(candidate.id || candidate.saavn_id)) continue;
                    if (seedTrack && isDup(candidate, seedTrack)) continue;
                    if (state.queue.some(existing => isDup(existing, candidate))) continue;
                    if (filtered.some(existing => isDup(existing, candidate))) continue;
                    filtered.push(candidate);
                }

                const deduped = (typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function')
                    ? utils.deduplicateSongs(filtered)
                    : filtered;
                if (deduped.length === 0) return 0;

                const prevQueueLen = state.queue.length;
                state.queue.push(...deduped);

                if (state.shuffle) {
                    if (!Array.isArray(state.shuffledOrder) || state.shuffledOrder.length !== prevQueueLen) {
                        generateShuffledQueue();
                    } else {
                        for (let i = 0; i < deduped.length; i++) {
                            state.shuffledOrder.push(prevQueueLen + i);
                        }
                    }
                } else if (Array.isArray(state.shuffledOrder) && state.shuffledOrder.length === prevQueueLen && prevQueueLen > 0) {
                    for (let i = 0; i < deduped.length; i++) {
                        state.shuffledOrder.push(prevQueueLen + i);
                    }
                }

                if (options.render !== false && typeof ui !== 'undefined' && ui && typeof ui.renderQueue === 'function') {
                    ui.renderQueue();
                }
                if (options.prime !== false) {
                    primeNextTrack();
                }
                return deduped.length;
            },
            next: (force = false) => { 
                const isOfflineNow = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                    ? window.__dtunesIsOffline()
                    : (typeof navigator !== 'undefined' && !navigator.onLine);

                if (isOfflineNow) {
                    while (state.userQueue.length > 0) {
                        const candidate = state.userQueue.shift();
                        if (!isOfflineBlockedTrack(candidate)) {
                            player.playDirect(candidate);
                            return;
                        }
                    }
                    if (state.queue.length > 0) {
                        for (let offset = 1; offset <= state.queue.length; offset++) {
                            const nextIdx = (state.idx + offset) % state.queue.length;
                            if (nextIdx === 0 && state.repeat !== 1) break;
                            const candidate = state.queue[nextIdx];
                            if (candidate && !isOfflineBlockedTrack(candidate)) {
                                state.idx = nextIdx;
                                player.playDirect(candidate);
                                return;
                            }
                        }
                    }
                    if (state.repeat === 0 && state.autoplayEnabled !== false && Array.isArray(state.autoplayQueue)) {
                        while (state.autoplayQueue.length > 0) {
                            const candidate = state.autoplayQueue.shift();
                            if (candidate && !isOfflineBlockedTrack(candidate)) {
                                if (!Array.isArray(state.queue)) state.queue = [];
                                const prevLen = state.queue.length;
                                state.queue.push(candidate);
                                state.idx = prevLen;
                                player.playDirect(candidate);
                                return;
                            }
                        }
                    }
                    audio.pause();
                    state.playing = false;
                    state.loading = false;
                    ui.setPlayerLoading(false);
                    ui.updatePlayBtn();
                    if (ui.showToast) ui.showToast('No more downloaded songs in queue', 'warning');
                    return;
                }

                const pauseAtQueueEnd = () => {
                    audio.pause();
                    audio.currentTime = 0;
                    state.playing = false;
                    state.loading = false;
                    ui.setPlayerLoading(false);
                    ui.updatePlayBtn();
                    persist.save();
                };

                const promoteBufferedAutoplayTrack = () => {
                    if (state.autoplayEnabled === false) return false;
                    if (!Array.isArray(state.autoplayQueue) || state.autoplayQueue.length === 0) return false;
                    const nextAuto = state.autoplayQueue.shift();
                    if (!nextAuto) return false;
                    if (!Array.isArray(state.queue)) state.queue = [];
                    const prevQueueLen = state.queue.length;
                    state.queue.push(nextAuto);
                    if (state.shuffle) {
                        if (!Array.isArray(state.shuffledOrder) || state.shuffledOrder.length !== prevQueueLen) {
                            if (!Array.isArray(state.shuffledOrder)) {
                                state.shuffledOrder = state.queue.map((_, i) => i);
                            } else if (!state.shuffledOrder.includes(prevQueueLen)) {
                                state.shuffledOrder.push(prevQueueLen);
                            }
                        } else {
                            state.shuffledOrder.push(prevQueueLen);
                        }
                        state.shufflePointer = state.shuffledOrder.length - 1;
                    }
                    state.idx = prevQueueLen;
                    player.playDirect(nextAuto);
                    return true;
                };

                const triggerQueueEndAutoplay = () => {
                    if (state.autoplayEnabled === false || state.repeat !== 0) {
                        pauseAtQueueEnd();
                        return;
                    }
                    if (promoteBufferedAutoplayTrack()) {
                        return;
                    }
                    const autoplayRequestId = playRequestId;
                    const prevShuffledLen = Array.isArray(state.shuffledOrder) && state.shuffledOrder.length === state.queue.length
                        ? state.shuffledOrder.length
                        : state.queue.length;
                    const finishQueueEndAdvance = (success) => {
                        if (pendingAutoplayAdvanceRequestId === autoplayRequestId) {
                            pendingAutoplayAdvanceRequestId = null;
                        }
                        if (autoplayRequestId !== playRequestId) return;
                        if (state.autoplayEnabled === false) {
                            pauseAtQueueEnd();
                            return;
                        }
                        if (success) {
                            if (promoteBufferedAutoplayTrack()) {
                                return;
                            }
                            if (state.shuffle) {
                                if (!Array.isArray(state.shuffledOrder) || state.shuffledOrder.length !== state.queue.length) {
                                    const startIdx = Math.min(prevShuffledLen, state.queue.length);
                                    if (!Array.isArray(state.shuffledOrder)) {
                                        state.shuffledOrder = state.queue.map((_, i) => i);
                                    } else {
                                        for (let i = startIdx; i < state.queue.length; i++) {
                                            if (!state.shuffledOrder.includes(i)) state.shuffledOrder.push(i);
                                        }
                                    }
                                }
                                const targetPointer = prevShuffledLen;
                                if (targetPointer < state.shuffledOrder.length) {
                                    const nextShuffleIdx = state.shuffledOrder[targetPointer];
                                    if (nextShuffleIdx !== undefined && state.queue[nextShuffleIdx]) {
                                        state.shufflePointer = targetPointer;
                                        state.idx = nextShuffleIdx;
                                        player.playDirect(state.queue[state.idx]);
                                        return;
                                    }
                                }
                            } else if (state.idx + 1 < state.queue.length) {
                                state.idx = state.idx + 1;
                                player.playDirect(state.queue[state.idx]);
                                return;
                            }
                        }
                        pauseAtQueueEnd();
                    };

                    if (isAutoplayInFlight && activeAutoplayRequestId === autoplayRequestId) {
                        if (pendingAutoplayAdvanceRequestId === autoplayRequestId) return;
                        if (activeAutoplayPromise) {
                            pendingAutoplayAdvanceRequestId = autoplayRequestId;
                            activeAutoplayPromise.catch(() => false).then(finishQueueEndAdvance);
                        }
                        return;
                    }
                    if (typeof homeView === 'undefined' || !homeView || typeof homeView.autoplayNextIntelligentTracks !== 'function') {
                        pauseAtQueueEnd();
                        return;
                    }
                    isAutoplayInFlight = true;
                    activeAutoplayRequestId = autoplayRequestId;
                    pendingAutoplayAdvanceRequestId = autoplayRequestId;

                    let autoplayPromise;
                    try {
                        autoplayPromise = Promise.resolve(homeView.autoplayNextIntelligentTracks({ requestId: autoplayRequestId, prefetch: false }));
                    } catch (_) {
                        autoplayPromise = Promise.resolve(false);
                    }
                    activeAutoplayPromise = autoplayPromise;

                    autoplayPromise.catch(() => false).then((success) => {
                        if (activeAutoplayRequestId === autoplayRequestId) {
                            isAutoplayInFlight = false;
                            activeAutoplayRequestId = null;
                            activeAutoplayPromise = null;
                        }
                        finishQueueEndAdvance(success);
                    });
                };

                if (state.userQueue.length > 0) {
                    const nextSong = state.userQueue.shift();
                    player.playDirect(nextSong);
                } else if (state.queue.length > 0) {
                    let nextIdx;
                    if (state.shuffle) {
                        if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                            generateShuffledQueue();
                        }
                        const nextPointer = state.shufflePointer + 1;
                        if (nextPointer >= state.shuffledOrder.length) {
                            if (state.repeat === 1) {
                                generateShuffledQueue();
                                state.shufflePointer = 0;
                            } else {
                                triggerQueueEndAutoplay();
                                return;
                            }
                        } else {
                            state.shufflePointer = nextPointer;
                        }
                        nextIdx = state.shuffledOrder[state.shufflePointer];
                    } else {
                        nextIdx = state.idx + 1;
                        if (nextIdx >= state.queue.length) {
                            if (state.repeat === 1) {
                                nextIdx = 0;
                            } else {
                                triggerQueueEndAutoplay();
                                return;
                            }
                        }
                    }
                    if (nextIdx !== undefined && state.queue[nextIdx]) {
                        state.idx = nextIdx;
                        player.playDirect(state.queue[nextIdx]);
                    }
                } else if (state.repeat === 0 && state.autoplayEnabled !== false) {
                    triggerQueueEndAutoplay();
                }
            },
            prev: () => { 
                if (state.queue.length === 0) return;
                if (audio.currentTime > 3) {
                    audio.currentTime = 0;
                    if (typeof viz !== 'undefined' && viz.start) viz.start();
                    updateMediaPosition();
                    return;
                }
                const isOfflineNow = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                    ? window.__dtunesIsOffline()
                    : (typeof navigator !== 'undefined' && !navigator.onLine);

                if (isOfflineNow) {
                    for (let offset = 1; offset <= state.queue.length; offset++) {
                        let prevIdx = state.idx - offset;
                        if (prevIdx < 0) {
                            if (state.repeat === 1) prevIdx = state.queue.length - 1;
                            else break;
                        }
                        const candidate = state.queue[prevIdx];
                        if (candidate && !isOfflineBlockedTrack(candidate)) {
                            state.idx = prevIdx;
                            player.playDirect(candidate);
                            return;
                        }
                    }
                    audio.currentTime = 0;
                    updateMediaPosition();
                    return;
                }
                let prevIdx;
                if (state.shuffle) {
                    if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                        generateShuffledQueue();
                    }
                    if (state.shufflePointer > 0) {
                        state.shufflePointer--;
                        prevIdx = state.shuffledOrder[state.shufflePointer];
                    } else {
                        prevIdx = state.shuffledOrder[state.shuffledOrder.length - 1];
                    }
                } else {
                    prevIdx = state.idx - 1;
                    if (prevIdx < 0) prevIdx = state.queue.length - 1;
                }
                if (prevIdx !== undefined && state.queue[prevIdx]) {
                    state.idx = prevIdx;
                    player.playDirect(state.queue[prevIdx]);
                }
            },
            setVolume: (val) => {
                if (val === null || val === undefined || val === '') return;
                const numeric = Number(val);
                if (!Number.isFinite(numeric)) return;
                const v = Math.max(0, Math.min(1, numeric));
                audio.volume = v;
                if (typeof state !== 'undefined' && state) {
                    state.volume = v;
                    if (v > 0) {
                        state.lastNonZeroVolume = v;
                        if (typeof safeStorage !== 'undefined') safeStorage.set('lastNonZeroVolume', String(v));
                    }
                }
                if (typeof safeStorage !== 'undefined') safeStorage.set('audioVolume', String(v));
                if (typeof window !== 'undefined' && typeof window.updateVolumeUI === 'function') {
                    window.updateVolumeUI(v);
                }
            },
            toggleMute: () => {
                const currentVol = (typeof window !== 'undefined' && Number.isFinite(window.dtunesVolume))
                    ? window.dtunesVolume
                    : (typeof state !== 'undefined' && state && Number.isFinite(state.volume) ? state.volume : audio.volume);
                let nextVol = 0;
                if (currentVol > 0) {
                    if (typeof state !== 'undefined' && state) {
                        state.lastNonZeroVolume = currentVol;
                        if (typeof safeStorage !== 'undefined') safeStorage.set('lastNonZeroVolume', String(currentVol));
                    }
                    nextVol = 0;
                    player.setVolume(0);
                } else {
                    const fallbackVol = (typeof state !== 'undefined' && state && Number.isFinite(state.lastNonZeroVolume) && state.lastNonZeroVolume > 0)
                        ? state.lastNonZeroVolume
                        : 0.8;
                    nextVol = fallbackVol;
                    player.setVolume(fallbackVol);
                }
                if (typeof document !== 'undefined' && typeof syncToggleButton === 'function') {
                    const muteBtn = document.getElementById('btn-volume-mute') || document.getElementById('btn-mute') || (typeof document.querySelector === 'function' ? document.querySelector('#volume-control-wrapper button') : null);
                    if (muteBtn) {
                        const isMuted = nextVol <= 0;
                        const muteSvg = isMuted
                            ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4.5a1 1 0 0 0-1.62-.78L5.2 7.5H3a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h2.2l4.18 3.78a1 1 0 0 0 1.62-.78V4.5z" fill="currentColor" stroke="none"/><line x1="3" y1="3" x2="21" y2="21"/></svg>'
                            : '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11 4.5a1 1 0 0 0-1.62-.78L5.2 7.5H3a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h2.2l4.18 3.78a1 1 0 0 0 1.62-.78V4.5z"/><path d="M15.5 8.5a1 1 0 0 1 1.41 0 5 5 0 0 1 0 7.07 1 1 0 0 1-1.41-1.41 3 3 0 0 0 0-4.25 1 1 0 0 1 0-1.41z"/></svg>';
                        syncToggleButton(muteBtn, isMuted, {
                            label: isMuted ? 'Unmute' : 'Mute',
                            title: isMuted ? 'Unmute' : 'Mute',
                            html: muteSvg
                        });
                    }
                }
            },
            toggleShuffle: () => { 
                state.shuffle = !state.shuffle; 
                localStorage.setItem('playShuffle', state.shuffle);
                if (state.shuffle) {
                    generateShuffledQueue();
                }
                ui.updateShuffleBtn();
                ui.renderQueue(); 
                persist.save(); 
            },
            toggleRepeat: () => { 
                state.repeat = (state.repeat + 1) % 3; 
                localStorage.setItem('playRepeat', state.repeat);
                ui.updateRepeatBtn(); 
                if (ui.renderQueue) ui.renderQueue();
                primeNextTrack();
                persist.save(); 
            },
            likeSong: (songId = null) => {
                let songToLike = null;
                if(!songId) { 
                    if(!state.currentTrack) return; 
                    songId = state.currentTrack.id; 
                    songToLike = state.currentTrack;
                } else {
                    const targetStr = String(songId);
                    songToLike = String(state.currentTrack?.id) === targetStr ? state.currentTrack : 
                                 state.queue.find(s => String(s?.id) === targetStr) || 
                                 state.userQueue.find(s => String(s?.id) === targetStr) || 
                                 state.playHistory.find(s => String(s?.id) === targetStr);
                    if (!songToLike && songStore.getByTrackId) {
                        songToLike = songStore.getByTrackId(songId) || null;
                    }
                    if (!songToLike) {
                        for (let s of songStore.songs.values()) {
                            if (String(s?.id) === targetStr) { songToLike = s; break; }
                        }
                    }
                    if (!songToLike && typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.resolveTrackByIdSync === 'function') {
                        songToLike = localTrackResolver.resolveTrackByIdSync(songId) || null;
                    }
                    if (!songToLike && typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.getMetaSync === 'function') {
                        songToLike = offlineStore.getMetaSync(songId) || null;
                    }
                    if (!songToLike && typeof window !== 'undefined' && typeof window.dtunesOfflineList === 'function') {
                        try {
                            const found = (window.dtunesOfflineList() || []).find(s => s && String(s.id) === String(songId));
                            if (found) songToLike = found;
                        } catch (_) {}
                    }
                }

                const targetIdStr = String(songId);
                const canonicalSongToLike = (songToLike && typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(songToLike)
                    : songToLike;
                const matchesLikedItem = (item) => {
                    if (item === null || item === undefined) return false;
                    const itemId = typeof item === 'object' ? item.id : item;
                    if (String(itemId) === targetIdStr) return true;
                    return Boolean(typeof item === 'object' && canonicalSongToLike && typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function' && utils.areDuplicateTracks(item, canonicalSongToLike));
                };
                const idx = state.likedIds.findIndex(matchesLikedItem);
                const nextLiked = idx === -1;
                if(idx === -1) { 
                    state.likedIds.push(canonicalSongToLike || songId); 
                    recommendationEvents.record('like', canonicalSongToLike || { id: songId }, { context: { source: 'manual' } });
                } else { 
                    state.likedIds = state.likedIds.filter(item => !matchesLikedItem(item));
                    recommendationEvents.record('unlike', canonicalSongToLike || { id: songId }, { context: { source: 'manual' } });
                }
                player.invalidateLikedIndex();
                
                localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                cloudLibrary.setLiked(canonicalSongToLike || { id: songId }, nextLiked);
                // Liking always adds to Library Songs; unliking does not remove from library.
                if (nextLiked && !player.isInLibrary(songId)) {
                    state.libraryIds.push(canonicalSongToLike || songId);
                    localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                    cloudLibrary.setLibrary(canonicalSongToLike || { id: songId }, true);
                    ui.renderLibraryLists();
                }
                if(state.currentTrack && String(state.currentTrack.id) === targetIdStr) ui.updateMetadata(state.currentTrack); 
                if(typeof ui !== 'undefined' && typeof ui.syncLikeButtons === 'function') {
                    ui.syncLikeButtons(songId, { animate: nextLiked });
                }
                if(typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                    ui.showToast(nextLiked ? 'Added to Liked Songs' : 'Removed from Liked Songs', nextLiked ? 'like' : 'info', 2200);
                }
                ui.renderPlaylists(); 
                const playlistView = document.getElementById('view-playlist');
                const playlistTitle = document.getElementById('playlist-view-title');
                if (playlistView && !playlistView.classList.contains('hidden') && playlistTitle && playlistTitle.textContent === 'Liked Songs') { ui.openPlaylist('Liked Songs'); }
            },
            toggleLike: (songId = null) => { player.likeSong(songId); },
            invalidateLikedIndex: () => {
                _invalidateLikedTrackIndex();
            },
            isLiked: (songId) => {
                if (songId === undefined || songId === null || songId === '') return false;
                const targetId = typeof songId === 'object' ? songId.id : songId;
                if (targetId === undefined || targetId === null || targetId === '') return false;
                const targetStr = String(targetId);
                const index = _getLikedTrackIndex();
                if (index.hasMatch(targetStr, null)) return true;
                if (typeof utils === 'undefined' || typeof utils.createLikedTrackIndex !== 'function') return false;
                const targetObj = typeof songId === 'object'
                    ? songId
                    : (state.currentTrack && String(state.currentTrack.id) === targetStr ? state.currentTrack : (typeof songStore !== 'undefined' && songStore.getByTrackId ? songStore.getByTrackId(targetId) : null));
                if (!targetObj) return false;
                return index.hasMatch(targetStr, targetObj);
            },
            isDisliked: (songId) => {
                if (!state.dislikedSongs || songId === undefined || songId === null || songId === '') return false;
                const targetId = typeof songId === 'object' ? (songId.id || songId.saavn_id) : songId;
                const targetStr = targetId !== undefined && targetId !== null ? String(targetId) : '';
                if (targetStr && state.dislikedSongs.some(item => String(typeof item === 'object' && item !== null ? (item.id || item.saavn_id) : item) === targetStr)) {
                    return true;
                }
                if (typeof utils === 'undefined' || typeof utils.areDuplicateTracks !== 'function') return false;
                const targetObj = typeof songId === 'object'
                    ? songId
                    : (state.currentTrack && String(state.currentTrack.id) === targetStr ? state.currentTrack : (typeof songStore !== 'undefined' && songStore.getByTrackId ? songStore.getByTrackId(targetId) : null));
                if (!targetObj) return false;
                return state.dislikedSongs.some(item => typeof item === 'object' && item && utils.areDuplicateTracks(item, targetObj));
            },
            dislikeSong: (songId = null) => {
                let song = null;
                if (!songId) {
                    if (!state.currentTrack) return;
                    song = state.currentTrack;
                } else if (typeof songId === 'object') {
                    song = songId;
                } else {
                    const targetIdStr = String(songId);
                    song = (typeof songStore !== 'undefined' && songStore && songStore.get) ? songStore.get(songId) : null;
                    if (!song && typeof songStore !== 'undefined' && songStore && songStore.getByTrackId) {
                        song = songStore.getByTrackId(songId);
                    }
                    if (!song) {
                        song = (state.currentTrack && String(state.currentTrack.id) === targetIdStr ? state.currentTrack : null) ||
                            (state.queue || []).find(s => s && String(s.id) === targetIdStr) ||
                            (state.userQueue || []).find(s => s && String(s.id) === targetIdStr) ||
                            (state.playHistory || []).find(s => s && String(s.id) === targetIdStr) ||
                            (state.dislikedSongs || []).find(s => s && typeof s === 'object' && String(s.id) === targetIdStr) ||
                            null;
                    }
                }
                if (!song) return;

                if (!Array.isArray(state.dislikedSongs)) state.dislikedSongs = [];
                const sId = song.id || song.saavn_id;
                const sIdStr = sId !== undefined && sId !== null ? String(sId) : '';
                const sName = song.name || song.title || 'Unknown';
                const sArtist = song.artist || song.primary_artists || '';
                const sImg = song.img || song.image_url || '';

                const matchesTarget = (item) => {
                    if (item === null || item === undefined) return false;
                    if (typeof item !== 'object') return Boolean(sIdStr && String(item) === sIdStr);
                    const itemId = item.id || item.saavn_id;
                    if (sIdStr && itemId !== undefined && itemId !== null && String(itemId) === sIdStr) return true;
                    const itemName = item.name || item.title || '';
                    const itemArtist = item.artist || item.primary_artists || '';
                    if (sName && itemName && itemName === sName && itemArtist === sArtist) return true;
                    if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function' && utils.areDuplicateTracks(item, song)) return true;
                    return false;
                };

                const idx = state.dislikedSongs.findIndex(matchesTarget);
                const nextDisliked = idx === -1;

                if (nextDisliked) {
                    const entry = { id: sId, name: sName, artist: sArtist };
                    if (sImg) entry.img = sImg;
                    state.dislikedSongs.push(entry);
                    if (typeof ui !== 'undefined' && ui.showToast) ui.showToast(`We won't recommend "${sName}" anymore`);
                } else {
                    state.dislikedSongs = state.dislikedSongs.filter(item => !matchesTarget(item));
                    if (typeof ui !== 'undefined' && ui.showToast) ui.showToast(`Removed "${sName}" from hidden songs`);
                }

                try { localStorage.setItem('dislikedSongs', JSON.stringify(state.dislikedSongs)); } catch (_) {}

                if (typeof cloudLibrary !== 'undefined' && typeof cloudLibrary.setDisliked === 'function') {
                    cloudLibrary.setDisliked(song, nextDisliked);
                }

                if (nextDisliked) {
                    if (typeof recommendationEvents !== 'undefined' && typeof recommendationEvents.record === 'function') {
                        recommendationEvents.record('dislike', song, { context: { source: 'manual' } });
                    }

                    const wasCurrentTrack = Boolean(state.currentTrack && matchesTarget(state.currentTrack));

                    // Prune from manual userQueue
                    if (Array.isArray(state.userQueue)) {
                        state.userQueue = state.userQueue.filter(item => !matchesTarget(item));
                    }

                    // Prune from main queue while preserving state.idx accurately
                    let nextTrackIdxAfterPrune = state.idx;
                    if (Array.isArray(state.queue) && state.queue.length > 0) {
                        const prevIdx = state.idx;
                        let removedBeforeOrAtCurrent = 0;
                        const nextQueue = [];
                        for (let i = 0; i < state.queue.length; i++) {
                            const item = state.queue[i];
                            if (matchesTarget(item)) {
                                if (i <= prevIdx) removedBeforeOrAtCurrent++;
                            } else {
                                nextQueue.push(item);
                            }
                        }
                        state.queue = nextQueue;
                        if (state.queue.length === 0) {
                            state.idx = -1;
                        } else if (wasCurrentTrack) {
                            // Position state.idx right before the next track so player.next(true) lands on it
                            nextTrackIdxAfterPrune = Math.max(0, prevIdx - removedBeforeOrAtCurrent + 1);
                            state.idx = nextTrackIdxAfterPrune - 1;
                        } else {
                            state.idx = Math.max(-1, Math.min(prevIdx - removedBeforeOrAtCurrent, state.queue.length - 1));
                        }
                        if (state.shuffle && typeof generateShuffledQueue === 'function') {
                            generateShuffledQueue();
                        }
                    } else if (wasCurrentTrack) {
                        state.idx = -1;
                    }

                    if (wasCurrentTrack) {
                        const hasNextTrack = (Array.isArray(state.userQueue) && state.userQueue.length > 0)
                            || (Array.isArray(state.queue) && state.queue.length > 0 && (state.idx + 1 < state.queue.length || state.repeat === 1));
                        if (hasNextTrack) {
                            player.next(true);
                        } else {
                            if (typeof audio !== 'undefined' && audio) {
                                try {
                                    audio.pause();
                                    audio.currentTime = 0;
                                } catch (_) {}
                            }
                            state.playing = false;
                            state.loading = false;
                            if (!Array.isArray(state.queue) || state.queue.length === 0) {
                                state.currentTrack = null;
                                state.idx = -1;
                            }
                            if (typeof ui !== 'undefined') {
                                if (typeof ui.setPlayerLoading === 'function') ui.setPlayerLoading(false);
                                if (typeof ui.updatePlayBtn === 'function') ui.updatePlayBtn();
                            }
                        }
                    }

                    if (typeof ui !== 'undefined' && typeof ui.renderQueue === 'function') ui.renderQueue();
                    if (typeof primeNextTrack === 'function') primeNextTrack();
                    if (typeof persist !== 'undefined' && typeof persist.save === 'function') persist.save();

                    // Remove from rendered Daily Mixes
                    if (typeof window !== 'undefined' && window.aiHome && typeof window.aiHome.removeTrackFromRenderedMixes === 'function') {
                        window.aiHome.removeTrackFromRenderedMixes(song);
                    }

                    // Remove from in-memory For You and Discover shelves
                    if (Array.isArray(state.forYouSongs) && state.forYouSongs.length > 0) {
                        const nextForYou = state.forYouSongs.filter(item => !matchesTarget(item));
                        if (nextForYou.length !== state.forYouSongs.length) {
                            state.forYouSongs = nextForYou;
                            const forYouGrid = document.getElementById('for-you-grid');
                            if (forYouGrid && typeof ui !== 'undefined' && typeof ui.createForYouCard === 'function') {
                                forYouGrid.innerHTML = state.forYouSongs.slice(0, 18).map(s => ui.createForYouCard(s)).join('');
                            }
                            const forYouCount = document.getElementById('for-you-count');
                            if (forYouCount) forYouCount.textContent = `${state.forYouSongs.length} songs ready for autoplay`;
                        }
                    }
                    if (state.discoverMixes && typeof state.discoverMixes === 'object') {
                        for (const key of Object.keys(state.discoverMixes)) {
                            if (Array.isArray(state.discoverMixes[key])) {
                                state.discoverMixes[key] = state.discoverMixes[key].filter(item => !matchesTarget(item));
                            }
                        }
                    }
                }

                // Invalidate Daily Mixes cache and recommendation playlist cache
                if (typeof window !== 'undefined' && window.aiHome && typeof window.aiHome.invalidateDailyMixCache === 'function') {
                    window.aiHome.invalidateDailyMixCache();
                } else {
                    try { localStorage.removeItem('dtunes_daily_mixes_cache_v1'); } catch (_) {}
                }
                if (typeof window !== 'undefined' && window.recommendationClient && typeof window.recommendationClient.clearPlaylistCache === 'function') {
                    window.recommendationClient.clearPlaylistCache();
                }

                if (typeof ui !== 'undefined' && typeof ui.renderHiddenTracks === 'function') {
                    ui.renderHiddenTracks();
                }
            },
            restoreDislikedSong: (songId) => {
                if (songId === undefined || songId === null || songId === '') return;
                if (!player.isDisliked(songId)) return;
                player.dislikeSong(songId);
            },
            clearDislikedSongs: () => {
                const count = Array.isArray(state.dislikedSongs) ? state.dislikedSongs.length : 0;
                if (count === 0) return;
                state.dislikedSongs = [];
                try { localStorage.setItem('dislikedSongs', JSON.stringify([])); } catch (_) {}
                if (typeof cloudLibrary !== 'undefined' && typeof cloudLibrary.clearDisliked === 'function') {
                    cloudLibrary.clearDisliked();
                }
                if (typeof window !== 'undefined' && window.aiHome && typeof window.aiHome.invalidateDailyMixCache === 'function') {
                    window.aiHome.invalidateDailyMixCache();
                } else {
                    try { localStorage.removeItem('dtunes_daily_mixes_cache_v1'); } catch (_) {}
                }
                if (typeof window !== 'undefined' && window.recommendationClient && typeof window.recommendationClient.clearPlaylistCache === 'function') {
                    window.recommendationClient.clearPlaylistCache();
                }
                if (typeof ui !== 'undefined') {
                    if (typeof ui.renderHiddenTracks === 'function') ui.renderHiddenTracks();
                    if (typeof ui.showToast === 'function') ui.showToast('Cleared all hidden tracks', 'info');
                }
            },
            isInLibrary: (songId) => {
                if (!songId) return false;
                const targetId = typeof songId === 'object' ? songId.id : songId;
                if (state.libraryIds.some(item => (typeof item === 'object' ? item?.id : item) === targetId)) return true;
                if (typeof utils === 'undefined' || typeof utils.areDuplicateTracks !== 'function') return false;
                const targetObj = typeof songId === 'object'
                    ? songId
                    : (state.currentTrack?.id === targetId ? state.currentTrack : (typeof songStore !== 'undefined' && songStore.getByTrackId ? songStore.getByTrackId(targetId) : null));
                if (!targetObj) return false;
                return state.libraryIds.some(item => typeof item === 'object' && item && utils.areDuplicateTracks(item, targetObj));
            },
            addToLibrary: (songId = null) => {
                let songToAdd = null;
                if (!songId) {
                    if (!state.currentTrack) return;
                    songId = state.currentTrack.id;
                    songToAdd = state.currentTrack;
                } else {
                    songToAdd = state.currentTrack?.id === songId ? state.currentTrack :
                        state.queue.find(s => s.id === songId) ||
                        state.userQueue.find(s => s.id === songId) ||
                        state.playHistory.find(s => s.id === songId);
                    if (!songToAdd && songStore.getByTrackId) {
                        songToAdd = songStore.getByTrackId(songId) || null;
                    }
                    if (!songToAdd) {
                        for (let s of songStore.songs.values()) {
                            if (s.id === songId) { songToAdd = s; break; }
                        }
                    }
                    if (!songToAdd && typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.resolveTrackByIdSync === 'function') {
                        songToAdd = localTrackResolver.resolveTrackByIdSync(songId) || null;
                    }
                }
                const canonicalSongToAdd = (songToAdd && typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(songToAdd)
                    : songToAdd;
                const matchesLibItem = (item) => {
                    if (typeof item === 'string') return item === songId;
                    if (!item) return false;
                    if (item.id === songId) return true;
                    return Boolean(canonicalSongToAdd && typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function' && utils.areDuplicateTracks(item, canonicalSongToAdd));
                };
                const idx = state.libraryIds.findIndex(matchesLibItem);
                const nextInLibrary = idx === -1;
                if (idx === -1) state.libraryIds.push(canonicalSongToAdd || songId);
                else state.libraryIds = state.libraryIds.filter(item => !matchesLibItem(item));
                localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                cloudLibrary.setLibrary(canonicalSongToAdd || { id: songId }, nextInLibrary);
                ui.renderLibraryLists();
            },
            addNext: (song) => { 
                const canonical = (song && typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(song)
                    : song;
                state.userQueue = (state.userQueue || []).filter(item => {
                    if (!item || !canonical) return true;
                    if (item.id && canonical.id && item.id === canonical.id) return false;
                    if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        return !utils.areDuplicateTracks(item, canonical);
                    }
                    return true;
                });
                state.userQueue.unshift(canonical); 
                recommendationEvents.record('queue_add', canonical, { context: { source: 'manual' } }); 
                ui.renderQueue(); 
                primeNextTrack(); 
                persist.save(); 
                if (ui.showToast) ui.showToast(`Playing "${canonical?.name || 'Song'}" next`);
            },
            addToQueue: (song) => { 
                const canonical = (song && typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                    ? utils.applyCanonicalArtwork(song)
                    : song;
                state.userQueue = (state.userQueue || []).filter(item => {
                    if (!item || !canonical) return true;
                    if (item.id && canonical.id && item.id === canonical.id) return false;
                    if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                        return !utils.areDuplicateTracks(item, canonical);
                    }
                    return true;
                });
                state.userQueue.push(canonical); 
                recommendationEvents.record('queue_add', canonical, { context: { source: 'manual' } }); 
                ui.renderQueue(); 
                primeNextTrack(); 
                persist.save(); 
                if (ui.showToast) ui.showToast(`Added "${canonical?.name || 'Song'}" to queue`);
            },
            addPlaylistNext: async (name) => {
                let songs = name === 'Liked Songs'
                    ? await resolveLikedSongs()
                    : (state.playlists[name] || []);
                if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs);
                }
                if (songs.length === 0) { if (ui.showToast) ui.showToast('No tracks in playlist to add', 'error'); return; }
                state.userQueue.unshift(...songs);
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui.showToast) ui.showToast(`Added ${songs.length} tracks to play next`);
            },
            addPlaylistToQueue: async (name) => {
                let songs = name === 'Liked Songs'
                    ? await resolveLikedSongs()
                    : (state.playlists[name] || []);
                if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                    songs = utils.deduplicateSongs(songs);
                }
                if (songs.length === 0) { if (ui.showToast) ui.showToast('No tracks in playlist to add', 'error'); return; }
                state.userQueue.push(...songs);
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui.showToast) ui.showToast(`Added ${songs.length} tracks to queue`);
            },
            addAlbumNext: async (albumId, albumName = '') => {
                try {
                    if (isPlayerOffline()) {
                        const res = (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.findOfflineAlbumTracks === 'function')
                            ? await localTrackResolver.findOfflineAlbumTracks({ albumId, albumName })
                            : { tracks: [] };
                        const songs = res.tracks || [];
                        if (songs.length === 0) {
                            if (ui.showToast) ui.showToast('No downloaded tracks found for this album', 'warning');
                            return;
                        }
                        state.userQueue.unshift(...songs);
                        ui.renderQueue();
                        primeNextTrack();
                        persist.save();
                        if (ui.showToast) ui.showToast(`Added ${songs.length} downloaded album track${songs.length === 1 ? '' : 's'} to play next`);
                        return;
                    }
                    const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/albums?id=${encodeURIComponent(albumId)}`);
                    let songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                    if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                        songs = utils.deduplicateSongs(songs);
                    }
                    if (songs.length === 0) { if (ui.showToast) ui.showToast('No album songs found', 'error'); return; }
                    state.userQueue.unshift(...songs);
                    ui.renderQueue();
                    primeNextTrack();
                    persist.save();
                    if (ui.showToast) ui.showToast(`Added ${songs.length} album tracks to play next`);
                } catch (e) {
                    if (ui.showToast) ui.showToast('Failed to load album tracks', 'error');
                }
            },
            addAlbumToQueue: async (albumId, albumName = '') => {
                try {
                    if (isPlayerOffline()) {
                        const res = (typeof localTrackResolver !== 'undefined' && localTrackResolver && typeof localTrackResolver.findOfflineAlbumTracks === 'function')
                            ? await localTrackResolver.findOfflineAlbumTracks({ albumId, albumName })
                            : { tracks: [] };
                        const songs = res.tracks || [];
                        if (songs.length === 0) {
                            if (ui.showToast) ui.showToast('No downloaded tracks found for this album', 'warning');
                            return;
                        }
                        state.userQueue.push(...songs);
                        ui.renderQueue();
                        primeNextTrack();
                        persist.save();
                        if (ui.showToast) ui.showToast(`Added ${songs.length} downloaded album track${songs.length === 1 ? '' : 's'} to queue`);
                        return;
                    }
                    const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/albums?id=${encodeURIComponent(albumId)}`);
                    let songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                    if (songs.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                        songs = utils.deduplicateSongs(songs);
                    }
                    if (songs.length === 0) { if (ui.showToast) ui.showToast('No album songs found', 'error'); return; }
                    state.userQueue.push(...songs);
                    ui.renderQueue();
                    primeNextTrack();
                    persist.save();
                    if (ui.showToast) ui.showToast(`Added ${songs.length} album tracks to queue`);
                } catch (e) {
                    if (ui.showToast) ui.showToast('Failed to load album tracks', 'error');
                }
            },
            triggerQueueAutoplay: async (count = 8) => {
                const current = state.currentTrack || (state.playHistory && state.playHistory[0]);
                const seedTitle = current?.name || current?.title || 'Starboy';
                const seedArtist = current?.artist || current?.primary_artists || 'The Weeknd';

                if (window.ui?.showToast) ui.showToast(`Finding ${count} songs for autoplay...`);

                try {
                    const disliked = state.dislikedSongs || [];
                    const preferredLanguage = (typeof document !== 'undefined' ? document.getElementById('preferred-language-select')?.value : '')
                        || (typeof localStorage !== 'undefined' ? localStorage.getItem('preferredLanguage') : '')
                        || '';
                    const sessionHistory = (state.playHistory || []).slice(0, 10).map(h => ({
                        id: h.id || h.saavn_id,
                        saavn_id: h.saavn_id || h.id,
                        title: h.name || h.title || '',
                        artist: h.artist || h.primary_artists || ''
                    })).filter(h => h.id || h.title);

                    let songList = [];
                    let serverTimedOut = false;
                    let serverRespondedWithTracks = false;
                    if (window.ai && window.ai.fetchServerAutoplay) {
                        const serverSongs = await window.ai.fetchServerAutoplay({
                            seedSongId: current?.saavn_id || current?.id,
                            seedTitle,
                            seedArtist,
                            language: preferredLanguage || undefined,
                            limit: count,
                            currentQueueIds: [
                                ...(state.queue || []),
                                ...(state.userQueue || []),
                                ...(state.autoplayQueue || [])
                            ].map(s => String(typeof s === 'string' ? s : (s?.saavn_id || s?.id || '')).trim()).filter(Boolean),
                            excludedSongIds: disliked.map(d => typeof d === 'object' ? (d.id || d.saavn_id) : d).filter(Boolean),
                            negativeTitles: disliked.map(d => typeof d === 'object' ? (d.name || d.title) : d).filter(Boolean),
                            sessionHistory
                        });
                        if (Array.isArray(serverSongs) && serverSongs.length > 0) {
                            songList = serverSongs;
                            serverRespondedWithTracks = true;
                        }
                        if (songList.length === 0 && typeof window.ai.didServerRequestTimeout === 'function') {
                            serverTimedOut = Boolean(window.ai.didServerRequestTimeout('/api/music/autoplay'));
                        }
                    }

                    if (!serverRespondedWithTracks && songList.length === 0 && window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                        songList = await jiosaavnAPI.searchSongs(`${seedArtist} hits`, count);
                    }

                    if (!serverTimedOut && !serverRespondedWithTracks && songList.length === 0 && window.ai && window.ai.generateQueueAutoplay) {
                        songList = await window.ai.generateQueueAutoplay(seedTitle, seedArtist, count, disliked);
                    }

                    const cleanSongId = (val) => String(val || '').replace(/^jiosaavn:\/\//, '').trim();
                    const normTitle = (val) => String(val || '').trim().toLowerCase();
                    const excludedIds = new Set();
                    const excludedTitles = new Set();
                    const addExcludedEntry = (entry) => {
                        if (!entry) return;
                        if (typeof entry === 'string') {
                            const id = cleanSongId(entry);
                            if (id) excludedIds.add(id);
                            const title = normTitle(entry);
                            if (title) excludedTitles.add(title);
                            return;
                        }
                        if (typeof entry === 'object') {
                            const id = cleanSongId(entry.id || entry.saavn_id);
                            if (id) excludedIds.add(id);
                            const title = normTitle(entry.name || entry.title);
                            if (title) excludedTitles.add(title);
                        }
                    };
                    const excludedTracks = [
                        ...(disliked || []),
                        ...(state.playHistory || []),
                        ...(state.queue || []),
                        ...(state.userQueue || [])
                    ].filter(item => item && typeof item === 'object');
                    for (const item of disliked) addExcludedEntry(item);
                    for (const item of (state.playHistory || [])) addExcludedEntry(item);
                    for (const item of (state.queue || [])) addExcludedEntry(item);
                    for (const item of (state.userQueue || [])) addExcludedEntry(item);

                    let hydrated = [];
                    const seenIds = new Set();
                    const seenTitles = new Set();
                    const resolvedTracks = new Array(songList.length).fill(null);
                    const AUTOPLAY_HYDRATION_CONCURRENCY = typeof LIKED_SONG_HYDRATION_CONCURRENCY === 'number'
                        ? LIKED_SONG_HYDRATION_CONCURRENCY
                        : 6;
                    let hydrationCursor = 0;
                    const workerCount = Math.min(AUTOPLAY_HYDRATION_CONCURRENCY, songList.length);
                    const runHydrationWorker = async () => {
                        while (hydrationCursor < songList.length) {
                            const idx = hydrationCursor++;
                            const s = songList[idx];
                            if (!s) continue;
                            try {
                                let track = null;
                                if (s.id && s.url && s.img && !s.img.includes('DTunes.svg')) {
                                    track = s;
                                } else if (window.aiHome && window.aiHome.searchTrackData) {
                                    track = await window.aiHome.searchTrackData(s.title || s.name, s.artist);
                                } else if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                                    const results = await jiosaavnAPI.searchSongs(`${s.title || s.name} ${s.artist}`, 1);
                                    if (results && results.length > 0) track = results[0];
                                }
                                resolvedTracks[idx] = track;
                            } catch (_) {}
                        }
                    };
                    await Promise.all(Array.from({ length: workerCount }, () => runHydrationWorker()));

                    for (const track of resolvedTracks) {
                        if (track && track.url && track.img && !track.img.includes('DTunes.svg') && track.img !== FALLBACK_ART) {
                            const canonicalTrack = (typeof utils !== 'undefined' && typeof utils.applyCanonicalArtwork === 'function')
                                ? utils.applyCanonicalArtwork(track)
                                : track;
                            const trackId = cleanSongId(canonicalTrack.id || canonicalTrack.saavn_id);
                            const normalizedTitle = normTitle(canonicalTrack.name || canonicalTrack.title);
                            if (trackId && (excludedIds.has(trackId) || seenIds.has(trackId))) continue;
                            if (normalizedTitle && (excludedTitles.has(normalizedTitle) || seenTitles.has(normalizedTitle))) continue;
                            if (typeof utils !== 'undefined' && typeof utils.areDuplicateTracks === 'function') {
                                if (excludedTracks.some(existing => utils.areDuplicateTracks(canonicalTrack, existing))) continue;
                                if (hydrated.some(existing => utils.areDuplicateTracks(canonicalTrack, existing))) continue;
                            }
                            if (trackId) seenIds.add(trackId);
                            if (normalizedTitle) seenTitles.add(normalizedTitle);
                            hydrated.push(canonicalTrack);
                        }
                    }

                    if (hydrated.length > 0 && typeof utils !== 'undefined' && typeof utils.deduplicateSongs === 'function') {
                        hydrated = utils.deduplicateSongs(hydrated, { deprioritizeCompilations: true });
                    }

                    if (hydrated.length > 0) {
                        state.queue.push(...hydrated);
                        ui.renderQueue();
                        primeNextTrack();
                        persist.save();
                        if (window.ui?.showToast) ui.showToast(`Added ${hydrated.length} songs to Queue`);
                        return true;
                    }
                } catch (err) {
                    console.error("[Autoplay] Failed to queue autoplay tracks:", err);
                }
                if (window.ui?.showToast) ui.showToast("Could not find autoplay tracks", "error");
                return false;
            },
            clearQueue: () => {
                state.userQueue = [];
                state.queue = state.currentTrack ? [state.currentTrack] : [];
                state.idx = state.currentTrack ? 0 : -1;
                state.upNextTriggered = false;
                if (typeof ui !== 'undefined' && ui.resetQueuePagination) ui.resetQueuePagination();
                document.getElementById('queue-wrapper')?.classList.remove('preview-expanded', 'track-swap-out');
                ui.renderQueue();
                primeNextTrack();
                persist.save();
            },
            clearHistory: () => {
                state.playHistory = [];
                localStorage.setItem('playHistory', JSON.stringify([]));
                ui.renderHistory();
                if (ui.renderLibraryLists) ui.renderLibraryLists();
                persist.save();
            },
            getUpcomingTrack,
            getPreviousTrack,
            showSimilarSongs: async () => {
                if (!state.currentTrack || !window.recommendationClient) return;
                const songs = await window.recommendationClient.fetchPlaylist('similar', { songId: state.currentTrack.id, limit: 25 });
                if (songs.length === 0) return alert('No similar songs found yet. Try again after the API warms up.');
                state.queue = songs.map(song => ({ ...song, source: 'recommendation', playlistType: 'similar' })); state.userQueue = []; state.idx = 0;
                ui.openGeneratedPlaylist('Similar Songs', state.queue);
            },
            startRadioFromCurrent: async () => {
                if (!state.currentTrack || !window.recommendationClient) return;
                const artist = (state.currentTrack.artist || '').split(',')[0].trim();
                const songs = await window.recommendationClient.fetchPlaylist('artist-radio', { artist, limit: 25 });
                if (songs.length === 0) return alert('No radio songs found yet.');
                state.queue = songs.map(song => ({ ...song, source: 'recommendation', playlistType: 'artist-radio' })); state.userQueue = []; state.idx = 0;
                ui.openGeneratedPlaylist(`${artist} Radio`, state.queue);
            }
        };

        audio.addEventListener('play', () => { 
            state.playing = true;
            state.wasPlayingBeforeHidden = true;
            state.userPaused = false;
            if (window.listeningSession) listeningSession.setPlaying(true);
            ui.updatePlayBtn();
            persist.save();
            if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';

            // Ensure AudioContext and Visualizer animate smoothly on external/system play
            if (!isAudioContextInitialized) setupAudioContext();
            if (audioContext && audioContext.state === 'suspended') {
                audioContext.resume().catch(() => {});
            }
            if (typeof viz !== 'undefined' && viz.start) viz.start();
        });
        audio.addEventListener('pause', () => { 
            finalizeActiveStall('paused');
            // Only update play state if the user explicitly requested a pause,
            // or if the playback naturally ended, or if the page is visible.
            if (state.userPaused || audio.ended || document.visibilityState !== 'hidden') {
                state.playing = false;
                state.wasPlayingBeforeHidden = false;
            }
            if (window.listeningSession) listeningSession.setPlaying(false);
            state.loading = false;
            ui.setPlayerLoading(false);
            ui.updatePlayBtn();
            if (document.visibilityState !== 'hidden') {
                persist.save();
            }
            if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
            if (typeof viz !== 'undefined' && viz.start) viz.start();
        });

        audio.addEventListener('playing', () => {
            finalizeActiveStall();
            if (playRequestStartedAt !== null) {
                const currentTrackId = state.currentTrack ? (state.currentTrack.saavn_id || state.currentTrack.id || null) : null;
                if (!playRequestTrackId || !currentTrackId || String(playRequestTrackId) === String(currentTrackId)) {
                    const timeToFirstAudioMs = Math.max(0, Date.now() - playRequestStartedAt);
                    playRequestStartedAt = null;
                    playRequestTrackId = null;
                    recordStreamHealth('time_to_first_audio', { timeToFirstAudioMs });
                }
            }
            state._audioRetryCount = 0;
            state.loading = false;
            ui.setPlayerLoading(false);
            if (typeof viz !== 'undefined' && viz.start) viz.start();
        });

        let stallCheckTimer = null;
        ['loadstart', 'waiting', 'stalled'].forEach((eventName) => {
            audio.addEventListener(eventName, () => {
                if (!state.currentTrack) return;
                state.loading = true;
                ui.setPlayerLoading(true);

                if (eventName === 'waiting' || eventName === 'stalled') {
                    if (stallStartedAt === null) {
                        stallStartedAt = Date.now();
                        stallTrackId = state.currentTrack.saavn_id || state.currentTrack.id || null;
                    }
                    if (stallCheckTimer) clearTimeout(stallCheckTimer);
                    stallCheckTimer = setTimeout(() => {
                        stallCheckTimer = null;
                        if (!state.playing || !state.currentTrack) return;
                        const isOffline = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                            ? window.__dtunesIsOffline()
                            : (typeof navigator !== 'undefined' && !navigator.onLine);
                        const isDownloaded = Boolean(
                            (typeof offlineAdapter !== 'undefined' && offlineAdapter && typeof offlineAdapter.isDownloaded === 'function' && offlineAdapter.isDownloaded(state.currentTrack.id)) ||
                            (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(state.currentTrack.id))
                        );
                        if (isOffline && !isDownloaded) {
                            finalizeActiveStall('offline_stall');
                            const pausedTime = Math.max(0, audio.currentTime || 0);
                            audio.pause();
                            state.playing = false;
                            state.loading = false;
                            state._playbackPausedDueToNetwork = {
                                trackId: state.currentTrack.id,
                                position: pausedTime
                            };
                            ui.setPlayerLoading(false);
                            ui.updatePlayBtn();
                            if (typeof desktop !== 'undefined' && desktop.sendMediaState) {
                                desktop.sendMediaState();
                            }
                            if (window.ui && ui.showToast) {
                                const min = Math.floor(pausedTime / 60);
                                const sec = Math.floor(pausedTime % 60).toString().padStart(2, '0');
                                ui.showToast(`Streaming paused — connection lost at ${min}:${sec}. Downloaded songs ready.`, 'warning', 4500);
                            }
                        }
                    }, 1800);
                }
            });
        });

        // Resume stream if connection is restored
        window.addEventListener('dtunes:network-restored', async () => {
            if (state._playbackPausedDueToNetwork && state.currentTrack && state._playbackPausedDueToNetwork.trackId === state.currentTrack.id) {
                const resumePos = state._playbackPausedDueToNetwork.position || 0;
                state._playbackPausedDueToNetwork = null;
                if (window.ui && ui.showToast) {
                    ui.showToast('Connection restored! Resuming music...', 'success', 3000);
                }
                try {
                    if (state.currentTrack.url) {
                        audio.crossOrigin = 'anonymous';
                        audio.src = state.currentTrack.url;
                        audio.load();
                        if (resumePos > 0) {
                            try { audio.currentTime = resumePos; } catch (_) {}
                        }
                        await audio.play();
                        state.playing = true;
                        ui.updatePlayBtn();
                        if (typeof desktop !== 'undefined' && desktop.sendMediaState) {
                            desktop.sendMediaState();
                        }
                    }
                } catch (err) {
                    console.warn('[DTunes] Reconnect resume error:', err);
                }
            }
        });
        ['canplay', 'canplaythrough', 'loadeddata', 'loadedmetadata'].forEach((eventName) => {
            audio.addEventListener(eventName, () => {
                if (eventName === 'canplay' || eventName === 'canplaythrough') {
                    finalizeActiveStall();
                }
                state.loading = false;
                ui.setPlayerLoading(false);
            });
        });

        audio.addEventListener('error', recoverFromAudioError);

        // Periodic state reconciliation: catches any desync between audio
        // element and UI state without false triggers from buffering readyState.
        setInterval(() => {
            if (!state.loaded || isPlaybackPending) return;
            const isAudioRunning = !audio.paused && !audio.ended;
            if (isAudioRunning !== state.playing && !state.loading) {
                state.playing = isAudioRunning;
                ui.updatePlayBtn();
            }
        }, 2000);

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                state.wasPlayingBeforeHidden = Boolean(state.playing || !audio.paused);
                persist.save();
                cloudLibrary.flushPlaybackState(true);
            } else {
                isPlaybackPending = false;
                state.loading = false;
                ui.setPlayerLoading(false);

                if (audioContext && audioContext.state === 'suspended') {
                    audioContext.resume().catch(err => console.warn('[DTunes] audioContext resume failed:', err));
                }

                // If audio is already playing smoothly in the background, DO NOT touch or restart it!
                if (!audio.paused && !audio.ended) {
                    state.playing = true;
                    ui.updatePlayBtn();
                } else if (state.wasPlayingBeforeHidden && !state.userPaused && audio.paused && !audio.ended) {
                    // Only resume if OS/browser paused the element while hidden
                    audio.play().then(() => {
                        state.playing = true;
                        ui.updatePlayBtn();
                    }).catch(err => {
                        console.warn('[DTunes] Could not resume audio on focus:', err);
                    });
                }
            }
            if ('mediaSession' in navigator && (state.playing || !audio.paused)) {
                navigator.mediaSession.playbackState = 'playing';
            }
        });
        window.addEventListener('pagehide', () => {
            if (window.listeningSession) listeningSession.finalize();
            persist.save();
            cloudLibrary.flushPlaybackState(true);
        });
        window.addEventListener('beforeunload', () => {
            if (window.listeningSession) listeningSession.finalize();
            persist.save();
            cloudLibrary.flushPlaybackState(true);
        });


        window.requestPlay = requestPlay;
        window.requestPause = requestPause;
        player.updateMediaPosition = updateMediaPosition;

        // Register initial MediaSession action handlers so Windows SMTC detects transport capability immediately
        if ('mediaSession' in navigator) {
            const safeSet = (act, fn) => {
                try { navigator.mediaSession.setActionHandler(act, fn); } catch (_) {}
            };
            safeSet('play', () => requestPlay());
            safeSet('pause', () => requestPause());
            safeSet('stop', () => requestPause());
            safeSet('previoustrack', () => player.prev());
            safeSet('nexttrack', () => player.next(true));
            safeSet('seekbackward', (details) => {
                audio.currentTime = Math.max(audio.currentTime - (details?.seekOffset || 10), 0);
                updateMediaPosition();
            });
            safeSet('seekforward', (details) => {
                audio.currentTime = Math.min(audio.currentTime + (details?.seekOffset || 10), audio.duration || 0);
                updateMediaPosition();
            });
            safeSet('seekto', (details) => {
                if (!details || !Number.isFinite(details.seekTime)) return;
                audio.currentTime = Math.max(0, Math.min(details.seekTime, audio.duration || details.seekTime));
                updateMediaPosition();
            });
        }

        window.__dtunesMediaHandlers = {
            play: () => requestPlay(),
            pause: () => requestPause(),
            playpause: () => { if (state.playing || !audio.paused) requestPause(); else requestPlay(); },
            nexttrack: () => player.next(true),
            previoustrack: () => player.prev()
        };

        window.player = player;

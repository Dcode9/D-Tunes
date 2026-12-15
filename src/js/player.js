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
        let isSwappingStreamSource = false;
        let playRequestId = 0;
        let streamSwapId = 0;
        let stallCheckTimer = null;
        let adaptiveStallTimer = null;
        const MAX_ADAPTIVE_STEP_DOWNS_PER_TRACK = 2;
        const ADAPTIVE_STALL_THRESHOLD_MS = 3500;
        let isAutoplayInFlight = false;
        let activeAutoplayRequestId = null;
        let playRequestStartedAt = null;
        let playRequestTrackId = null;
        let stallStartedAt = null;
        let stallTrackId = null;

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
                    trackId &&
                    typeof offlineStore !== 'undefined' &&
                    offlineStore &&
                    typeof offlineStore.isDownloaded === 'function' &&
                    offlineStore.isDownloaded(trackId)
                );
                const streamUrl = (track && track.url) || (audio && audio.src) || null;
                telemetry.record(eventType, {
                    trackId,
                    upstreamHost: typeof JIOSAAVN_API === 'string' && JIOSAAVN_API ? JIOSAAVN_API : streamUrl,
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

        const clearStallTimers = () => {
            if (stallCheckTimer) {
                clearTimeout(stallCheckTimer);
                stallCheckTimer = null;
            }
            if (adaptiveStallTimer) {
                clearTimeout(adaptiveStallTimer);
                adaptiveStallTimer = null;
            }
        };

        const isCurrentTrackOffline = (track = state.currentTrack) => {
            if (!track) return false;
            if (track.isOffline) return true;
            const currentSrc = String(audio?.src || '');
            if (currentSrc.startsWith('blob:') || currentSrc.startsWith('dtunes-media://')) return true;
            const trackId = track.saavn_id || track.id;
            if (trackId && typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function') {
                return Boolean(offlineStore.isDownloaded(trackId));
            }
            return false;
        };

        const resolveTrackUrlForTier = (track, tier = state.quality || 'high') => {
            if (!track) return null;
            if (typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.resolveStreamUrl === 'function') {
                return jiosaavnAPI.resolveStreamUrl(track, tier);
            }
            return track.url || null;
        };

        const findNextLowerStream = (track, currentTier, currentUrl) => {
            if (!track || !track.streamUrls || typeof track.streamUrls !== 'object') return null;
            if (typeof jiosaavnAPI === 'undefined' || typeof jiosaavnAPI.getLowerQualityTier !== 'function') return null;
            let tier = jiosaavnAPI.getLowerQualityTier(currentTier);
            while (tier) {
                const candidateUrl = track.streamUrls[tier];
                if (jiosaavnAPI.isStreamingUrl(candidateUrl) && candidateUrl !== currentUrl) {
                    return { tier, url: candidateUrl };
                }
                tier = jiosaavnAPI.getLowerQualityTier(tier);
            }
            return null;
        };

        const hotSwapAudioSource = async (targetUrl, { preservePlayState = true } = {}) => {
            if (!targetUrl) return false;
            const savedTime = Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
            const shouldPlay = preservePlayState ? (state.playing || (!audio.paused && !state.userPaused)) : false;
            const mySwapId = ++streamSwapId;
            clearStallTimers();
            isSwappingStreamSource = true;

            try {
                audio.crossOrigin = 'anonymous';
                audio.src = targetUrl;
                audio.load();

                if (savedTime > 0) {
                    try { audio.currentTime = savedTime; } catch (_) {}
                    const onMetaLoaded = () => {
                        audio.removeEventListener('loadedmetadata', onMetaLoaded);
                        if (mySwapId !== streamSwapId) return;
                        try {
                            const maxTime = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : savedTime;
                            if (Math.abs((audio.currentTime || 0) - savedTime) > 0.5) {
                                audio.currentTime = Math.min(savedTime, maxTime);
                            }
                        } catch (_) {}
                    };
                    audio.addEventListener('loadedmetadata', onMetaLoaded);
                }

                if (shouldPlay) {
                    try {
                        await audio.play();
                    } catch (playErr) {
                        if (playErr?.name === 'AbortError') {
                            return true;
                        }
                        if (audio.crossOrigin) {
                            audio.removeAttribute('crossorigin');
                            audio.load();
                            if (savedTime > 0) {
                                try { audio.currentTime = savedTime; } catch (_) {}
                            }
                            await audio.play();
                        } else {
                            throw playErr;
                        }
                    }
                    state.playing = true;
                } else {
                    try { audio.pause(); } catch (_) {}
                    state.playing = false;
                }
                ui.updatePlayBtn();
                return true;
            } finally {
                if (mySwapId === streamSwapId) {
                    isSwappingStreamSource = false;
                }
            }
        };

        const stepDownCurrentStream = async (reason = 'stall') => {
            if (!state.currentTrack || isSwappingStreamSource) return false;
            if (isCurrentTrackOffline(state.currentTrack)) return false;
            const isOfflineNow = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                ? window.__dtunesIsOffline()
                : (typeof navigator !== 'undefined' && !navigator.onLine);
            if (isOfflineNow) return false;
            if ((state._stepDownCount || 0) >= MAX_ADAPTIVE_STEP_DOWNS_PER_TRACK) return false;

            const currentTier = state._activeStreamTier || state.quality || 'high';
            const currentUrl = audio.src || state.currentTrack.url || '';
            const nextLower = findNextLowerStream(state.currentTrack, currentTier, currentUrl);
            if (!nextLower) return false;

            state._stepDownCount = (state._stepDownCount || 0) + 1;
            state._activeStreamTier = nextLower.tier;
            state.currentTrack.url = nextLower.url;

            await hotSwapAudioSource(nextLower.url, { preservePlayState: true });
            return true;
        };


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

        const getUpcomingTrack = () => {
            if (state.userQueue.length > 0) return state.userQueue[0];
            if (!state.queue || state.queue.length === 0) return null;
            if (state.shuffle) {
                if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                    generateShuffledQueue();
                }
                const nextShuffleIdx = state.shuffledOrder[state.shufflePointer + 1];
                if (nextShuffleIdx !== undefined && state.queue[nextShuffleIdx]) {
                    return state.queue[nextShuffleIdx];
                }
                return state.repeat === 1 && state.shuffledOrder.length > 0 ? state.queue[state.shuffledOrder[0]] : null;
            }
            return state.idx >= 0 && state.idx < state.queue.length - 1 ? state.queue[state.idx + 1] : null;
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

        const primeNextTrack = async () => {
            const nextTrack = getUpcomingTrack();
            if (!nextTrack?.id || state.nextTrackPreloadId === nextTrack.id) return;
            state.nextTrackPreloadId = nextTrack.id;
            try {
                const offlineUrl = (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(nextTrack.id))
                    ? await offlineStore.getPlayUrl(nextTrack.id).catch(() => null)
                    : null;
                const resolvedLocalUrl = offlineUrl || resolveTrackUrlForTier(nextTrack, state.quality || 'high');
                const freshDetails = resolvedLocalUrl ? null : await jiosaavnAPI.getSong(nextTrack.id);
                const playUrl = offlineUrl || (freshDetails ? resolveTrackUrlForTier(freshDetails, state.quality || 'high') : resolvedLocalUrl);
                if (!playUrl || state.nextTrackPreloadId !== nextTrack.id) return;
                if (freshDetails) Object.assign(nextTrack, freshDetails, { url: playUrl });
                else if (!offlineUrl && nextTrack.streamUrls) nextTrack.url = playUrl;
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
            const currTimeEl = document.getElementById('seek-current-time');
            const durTimeEl = document.getElementById('seek-duration-time');
            if (currTimeEl) currTimeEl.textContent = '0:00';
            if (durTimeEl) durTimeEl.textContent = track?.duration ? utils.formatTime(track.duration) : '0:00';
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
            if (state.currentTrack && (!audio.src || !(jiosaavnAPI.isStreamingUrl(audio.src) || String(audio.src).startsWith('blob:')))) {
                await player.playDirect(state.currentTrack);
                return;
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
            if (!state.currentTrack || isAudioRecoveryPending || (typeof isSwappingStreamSource !== 'undefined' && isSwappingStreamSource)) return;
            // Ignore aborts (e.g. from rapid track skipping, quality hot-swap, or new track load) and non-errors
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
            const isDownloadedNow = typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(state.currentTrack.id);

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
                if (typeof clearStallTimers === 'function') clearStallTimers();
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

            state._audioRetryCount = (state._audioRetryCount || 0) + 1;
            const resumeTime = Number.isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : 0;
            const applyRecoverySource = async (targetUrl) => {
                if (typeof hotSwapAudioSource === 'function') {
                    await hotSwapAudioSource(targetUrl, { preservePlayState: true });
                    return;
                }
                audio.crossOrigin = 'anonymous';
                audio.src = targetUrl;
                audio.load();
                if (resumeTime > 0) {
                    try { audio.currentTime = resumeTime; } catch (_) {}
                }
                if (state.playing || !state.userPaused) await audio.play();
            };
            emitStreamHealth('media_error', {
                errorCode: mediaErrorCode,
                retryCount: state._audioRetryCount,
                errorReason: 'audio_element_error',
                isOnline: !isOfflineNow,
                isOfflineTrack: Boolean(isDownloadedNow),
            });

            try {
                // Attempt 0: an offline copy is always preferred over the network
                if (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(state.currentTrack.id)) {
                    const offlineUrl = await offlineStore.getPlayUrl(state.currentTrack.id).catch(() => null);
                    if (offlineUrl) {
                        emitStreamHealth('retry_attempt', {
                            errorCode: mediaErrorCode,
                            retryCount: state._audioRetryCount,
                            errorReason: 'offline_fallback',
                            isOnline: !isOfflineNow,
                            isOfflineTrack: true,
                        });
                        await applyRecoverySource(offlineUrl);
                        return;
                    }
                }

                // Cap total recovery attempts per track to prevent infinite loops
                if (state._audioRetryCount > 4) {
                    player.next();
                    return;
                }

                // Attempt 1+: Step down one bitrate tier in streamUrls before re-fetching or skipping
                const isTrackOffline = typeof isCurrentTrackOffline === 'function' ? isCurrentTrackOffline(state.currentTrack) : false;
                const maxStepDowns = typeof MAX_ADAPTIVE_STEP_DOWNS_PER_TRACK !== 'undefined' ? MAX_ADAPTIVE_STEP_DOWNS_PER_TRACK : 2;
                if (!isTrackOffline && state.currentTrack.streamUrls && (state._stepDownCount || 0) < maxStepDowns && typeof stepDownCurrentStream === 'function') {
                    const steppedDown = await stepDownCurrentStream('error');
                    if (steppedDown) {
                        return;
                    }
                }

                // Smooth retry at current timestamp for lowest tier or legacy tracks without streamUrls
                if (state._audioRetryCount <= 2 && state.currentTrack.url) {
                    emitStreamHealth('retry_attempt', {
                        errorCode: mediaErrorCode,
                        retryCount: state._audioRetryCount,
                        errorReason: 'smooth_retry',
                        isOnline: !isOfflineNow,
                        isOfflineTrack: Boolean(isDownloadedNow),
                    });
                    await new Promise(r => setTimeout(r, 400));
                    await applyRecoverySource(state.currentTrack.url);
                    return;
                }

                // Attempt 3: Refresh song details via server catalog proxy (?refresh=1 forces alternate mirror)
                if (state._legacyRefreshedForTrackId !== state.currentTrack.id) {
                    state._legacyRefreshedForTrackId = state.currentTrack.id;
                    emitStreamHealth('retry_attempt', {
                        errorCode: mediaErrorCode,
                        retryCount: state._audioRetryCount,
                        errorReason: 'api_refresh',
                        isOnline: !isOfflineNow,
                        isOfflineTrack: Boolean(isDownloadedNow),
                    });
                    const refreshed = await jiosaavnAPI.getSong(state.currentTrack.id, { refresh: true });
                    if (refreshed) {
                        if (refreshed.streamUrls) {
                            state.currentTrack.streamUrls = refreshed.streamUrls;
                        }
                        const refreshedTier = state._activeStreamTier || state.quality || 'high';
                        const refreshedUrl = (typeof resolveTrackUrlForTier === 'function' ? resolveTrackUrlForTier(refreshed, refreshedTier) : null) || refreshed.url;
                        if (refreshedUrl) {
                            state.currentTrack.url = refreshedUrl;
                            state._usingStreamProxy = false;
                            try {
                                await applyRecoverySource(refreshedUrl);
                                return;
                            } catch (directPlayErr) {
                                // Fall through to allowlisted stream relay fallback
                            }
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
                        await applyRecoverySource(jiosaavnAPI.getStreamProxyUrl(directUrl));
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
                if (typeof offlineStore === 'undefined' || !offlineStore || typeof offlineStore.isDownloaded !== 'function') return true;
                return !offlineStore.isDownloaded(track.saavn_id || track.id);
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

        window.playContext = async (type, id) => {
            try {
                const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/${type}s?id=${encodeURIComponent(id)}`);
                let songs = [];
                if(type === 'album') songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                else if (type === 'artist') songs = (data.data?.topSongs || data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                
                if (songs.length > 0) { state.queue = songs; state.userQueue = []; state.idx = 0; player.playDirect(songs[0]); }
            } catch(e) {}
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
            const resolved = new Array(entries.length).fill(null);
            const pending = [];
            let localCache = null;
            let mutated = false;

            const getLocalCache = () => {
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
                return localCache;
            };

            const findLocalSong = (id) => {
                if (typeof songStore !== 'undefined' && songStore && typeof songStore.getByTrackId === 'function') {
                    const stored = songStore.getByTrackId(id);
                    if (stored && typeof stored === 'object') return stored;
                }
                return getLocalCache().get(String(id)) || null;
            };

            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (typeof entry === 'string') {
                    if (!entry) continue;
                    const cached = findLocalSong(entry);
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

            if (pending.length > 0) {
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
                }
            },
            removeFromQueue: (section, index) => {
                index = Number(index);
                if (section === 'manual') {
                    if (state.userQueue && index >= 0 && index < state.userQueue.length) {
                        state.userQueue.splice(index, 1);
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

            playDirect: async (track) => {
                if (!track) return;
                if (isOfflineBlockedTrack(track)) {
                    notifyOfflineBlockedTrack(track);
                    return;
                }
                const currentRequestId = ++playRequestId;
                streamSwapId++;
                clearStallTimers();
                finalizeActiveStall('track_change');
                playRequestStartedAt = Date.now();
                playRequestTrackId = track.saavn_id || track.id || null;
                recommendationEvents.maybeRecordSkip();
                isPlaybackPending = true;
                
                state.upNextTriggered = false;
                state.loading = true;
                state.loaded = false;
                state._audioRetryCount = 0;
                state._stepDownCount = 0;
                state._legacyRefreshedForTrackId = null;
                state._activeStreamTier = state.quality || 'high';
                state._usingStreamProxy = false;
                state.currentTrack = { ...track };
                resetSeekbarAndTimes(track);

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
                    audio.crossOrigin = 'anonymous';
                    audio.preload = 'auto';
                    audio.src = urlToPlay;
                    audio.load();

                    state.loaded = true;
                    ui.enableControls();
                    audio.loop = (state.repeat === 2);

                    try {
                        await audio.play();
                    } catch (playErr) {
                        const isNonCorsPlayRejection =
                            currentRequestId !== playRequestId ||
                            playErr?.name === 'AbortError' ||
                            playErr?.name === 'NotAllowedError';
                        if (isNonCorsPlayRejection) {
                            throw playErr;
                        }
                        const isWebAudioBound =
                            (typeof isAudioContextInitialized !== 'undefined' && isAudioContextInitialized) ||
                            (typeof source !== 'undefined' && Boolean(source));
                        if (audio.crossOrigin && !isWebAudioBound) {
                            console.warn('[DTunes] Retrying audio play without crossOrigin:', playErr);
                            audio.removeAttribute('crossorigin');
                            audio.load();
                            await audio.play();
                        } else {
                            throw playErr;
                        }
                    }
                    if (currentRequestId !== playRequestId) return false;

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
                    
                    const trackWithTime = { ...state.currentTrack, playedAt: new Date().toISOString() };
                    state.playHistory = state.playHistory.filter(t => t.id !== track.id);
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
                    if (typeof offlineStore !== 'undefined' && offlineStore.isDownloaded(offlineId)) {
                        const offlineUrl = await offlineStore.getPlayUrl(offlineId).catch(() => null);
                        if (currentRequestId !== playRequestId) return;
                        if (offlineUrl) {
                            await setupAndStartPlayback(offlineUrl);
                            return;
                        }
                    }
                    const resolvedStreamUrl = resolveTrackUrlForTier(track, state._activeStreamTier || state.quality || 'high') || track.url;
                    const hasStreamUrl = Boolean(resolvedStreamUrl && (jiosaavnAPI.isStreamingUrl(resolvedStreamUrl) || resolvedStreamUrl.startsWith('http')));
                    if (hasStreamUrl) {
                        state.currentTrack.url = resolvedStreamUrl;
                        // Instant playback with known streaming URL
                        await setupAndStartPlayback(resolvedStreamUrl);
                        // Refresh details asynchronously in background for metadata/streamUrls and accurate lyrics (online only)
                        if (!track.isOffline && !String(resolvedStreamUrl).startsWith('dtunes-media://')) {
                            jiosaavnAPI.getSong(track.id).then((freshDetails) => {
                                if (currentRequestId === playRequestId && freshDetails) {
                                    const prev = state.currentTrack || {};
                                    const prevTitle = prev.name || prev.title || '';
                                    const nextTitle = freshDetails.name || freshDetails.title || prevTitle;
                                    const prevArtist = prev.artist || '';
                                    const nextArtist = freshDetails.artist || prevArtist;
                                    const sameMetadata = freshDetails.img === prev.img && nextTitle === prevTitle && nextArtist === prevArtist;
                                    const mergedStreamUrls = freshDetails.streamUrls || prev.streamUrls || null;
                                    const activeTier = state._activeStreamTier || state.quality || 'high';
                                    const preservedUrl = mergedStreamUrls
                                        ? (resolveTrackUrlForTier({ streamUrls: mergedStreamUrls, url: prev.url }, activeTier) || prev.url)
                                        : (prev.url || freshDetails.url);
                                    state.currentTrack = { ...prev, ...freshDetails, streamUrls: mergedStreamUrls, url: preservedUrl };
                                    if (!sameMetadata) {
                                        ui.updateMetadata(state.currentTrack);
                                        if (typeof lyricsManager !== 'undefined') lyricsManager.fetchLyricsForTrack(state.currentTrack);
                                    }
                                }
                            }).catch(() => {});
                        }
                    } else {
                        // URL not in memory; fetch before playing
                        let freshDetails = await jiosaavnAPI.getSong(track.id);
                        if (currentRequestId !== playRequestId) return;

                        let playUrl = (freshDetails ? resolveTrackUrlForTier(freshDetails, state._activeStreamTier || state.quality || 'high') : null) || freshDetails?.url || track.url;
                        if (!playUrl) {
                            const searchQuery = `${track.name || track.title || ''} ${track.artist || ''}`.trim();
                            if (searchQuery) {
                                try {
                                    const searchResults = await jiosaavnAPI.searchSongs(searchQuery, 1);
                                    if (currentRequestId !== playRequestId) return;
                                    if (searchResults && searchResults.length > 0) {
                                        const candidateUrl = resolveTrackUrlForTier(searchResults[0], state._activeStreamTier || state.quality || 'high') || searchResults[0].url;
                                        if (candidateUrl) {
                                            freshDetails = searchResults[0];
                                            playUrl = candidateUrl;
                                        }
                                    }
                                } catch (_) {}
                            }
                        }
                        if (currentRequestId !== playRequestId) return;
                        if (!playUrl) throw new Error('No audio URL found');
                        
                        track = { ...track, ...freshDetails, url: playUrl };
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
                if(state.playing || !audio.paused) { requestPause(); } else { requestPlay(); }
            },
            pause: () => requestPause(),
            seek: (time) => {
                if (!state.loaded || !Number.isFinite(time)) return;
                const targetTime = Math.max(0, Math.min(time, audio.duration || time));
                audio.currentTime = targetTime;
                currentProgress = audio.duration ? targetTime / audio.duration : 0;
                const sb = document.getElementById('seek-bar');
                if (sb) sb.value = targetTime;
                if (typeof lyricsManager !== 'undefined') lyricsManager.syncTime(targetTime, true);
                if (typeof viz !== 'undefined') viz.start();
                updateMediaPosition();
            },
            getPlayRequestId: () => playRequestId,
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
                            if (nextIdx === 0 && state.repeat !== 1 && !force) break;
                            const candidate = state.queue[nextIdx];
                            if (candidate && !isOfflineBlockedTrack(candidate)) {
                                state.idx = nextIdx;
                                player.playDirect(candidate);
                                return;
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
                }

                const triggerQueueEndAutoplay = () => {
                    if (isAutoplayInFlight && activeAutoplayRequestId === playRequestId) return;
                    const pauseAtQueueEnd = () => {
                        audio.pause();
                        audio.currentTime = 0;
                        state.playing = false;
                        state.loading = false;
                        ui.setPlayerLoading(false);
                        ui.updatePlayBtn();
                        persist.save();
                    };
                    if (typeof homeView === 'undefined' || !homeView || typeof homeView.autoplayNextIntelligentTracks !== 'function') {
                        pauseAtQueueEnd();
                        return;
                    }
                    const autoplayRequestId = playRequestId;
                    const prevShuffledLen = Array.isArray(state.shuffledOrder) && state.shuffledOrder.length === state.queue.length
                        ? state.shuffledOrder.length
                        : state.queue.length;
                    isAutoplayInFlight = true;
                    activeAutoplayRequestId = autoplayRequestId;

                    let autoplayPromise;
                    try {
                        autoplayPromise = Promise.resolve(homeView.autoplayNextIntelligentTracks({ requestId: autoplayRequestId }));
                    } catch (_) {
                        autoplayPromise = Promise.resolve(false);
                    }

                    autoplayPromise.catch(() => false).then((success) => {
                        if (activeAutoplayRequestId === autoplayRequestId) {
                            isAutoplayInFlight = false;
                            activeAutoplayRequestId = null;
                        }
                        if (autoplayRequestId !== playRequestId) return;

                        if (success) {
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
                            if (state.repeat === 1 || force) {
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
                            if (state.repeat === 1 || force) {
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
                if (currentVol > 0) {
                    if (typeof state !== 'undefined' && state) {
                        state.lastNonZeroVolume = currentVol;
                        if (typeof safeStorage !== 'undefined') safeStorage.set('lastNonZeroVolume', String(currentVol));
                    }
                    player.setVolume(0);
                } else {
                    const fallbackVol = (typeof state !== 'undefined' && state && Number.isFinite(state.lastNonZeroVolume) && state.lastNonZeroVolume > 0)
                        ? state.lastNonZeroVolume
                        : 0.8;
                    player.setVolume(fallbackVol);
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
                persist.save(); 
            },
            likeSong: (songId = null) => {
                let songToLike = null;
                if(!songId) { 
                    if(!state.currentTrack) return; 
                    songId = state.currentTrack.id; 
                    songToLike = state.currentTrack;
                } else {
                    songToLike = state.currentTrack?.id === songId ? state.currentTrack : 
                                 state.queue.find(s => s.id === songId) || 
                                 state.userQueue.find(s => s.id === songId) || 
                                 state.playHistory.find(s => s.id === songId);
                    if (!songToLike && songStore.getByTrackId) {
                        songToLike = songStore.getByTrackId(songId) || null;
                    }
                    if (!songToLike) {
                        for (let s of songStore.songs.values()) {
                            if (s.id === songId) { songToLike = s; break; }
                        }
                    }
                }

                const idx = state.likedIds.findIndex(item => (typeof item === 'string' ? item === songId : item.id === songId));
                const nextLiked = idx === -1;
                if(idx === -1) { 
                    state.likedIds.push(songToLike || songId); 
                    recommendationEvents.record('like', songToLike || { id: songId }, { context: { source: 'manual' } });
                } else { 
                    state.likedIds.splice(idx, 1); 
                    recommendationEvents.record('unlike', songToLike || { id: songId }, { context: { source: 'manual' } });
                }
                
                localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                cloudLibrary.setLiked(songToLike || { id: songId }, nextLiked);
                // Liking always adds to Library Songs; unliking does not remove from library.
                if (nextLiked && !player.isInLibrary(songId)) {
                    state.libraryIds.push(songToLike || songId);
                    localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                    cloudLibrary.setLibrary(songToLike || { id: songId }, true);
                    ui.renderLibraryLists();
                }
                if(state.currentTrack && state.currentTrack.id === songId) ui.updateMetadata(state.currentTrack); 
                ui.renderPlaylists(); 
                if (!document.getElementById('view-playlist').classList.contains('hidden') && document.getElementById('playlist-view-title').textContent === 'Liked Songs') { ui.openPlaylist('Liked Songs'); }
            },
            toggleLike: (songId = null) => { player.likeSong(songId); },
            isLiked: (songId) => state.likedIds.some(item => (typeof item === 'object' ? item.id : item) === songId),
            isDisliked: (songId) => {
                if (!state.dislikedSongs) return false;
                return state.dislikedSongs.some(item => (typeof item === 'object' ? item.id : item) === songId);
            },
            dislikeSong: (songId = null) => {
                let song = null;
                if (!songId) {
                    if (!state.currentTrack) return;
                    song = state.currentTrack;
                } else {
                    song = (songStore && songStore.get) ? songStore.get(songId) : null;
                    if (!song) {
                        song = state.currentTrack?.id === songId ? state.currentTrack :
                            state.queue.find(s => s.id === songId) ||
                            state.userQueue.find(s => s.id === songId) ||
                            state.playHistory.find(s => s.id === songId);
                    }
                }
                if (!song) return;

                if (!state.dislikedSongs) state.dislikedSongs = [];
                const sId = song.id;
                const sName = song.name || song.title || 'Unknown';
                const sArtist = song.artist || song.primary_artists || '';

                const idx = state.dislikedSongs.findIndex(item => {
                    const id = typeof item === 'object' ? item.id : item;
                    return id === sId || (item.name === sName && item.artist === sArtist);
                });

                if (idx === -1) {
                    state.dislikedSongs.push({ id: sId, name: sName, artist: sArtist });
                    if (ui.showToast) ui.showToast(`We won't recommend "${sName}" anymore`);
                } else {
                    state.dislikedSongs.splice(idx, 1);
                    if (ui.showToast) ui.showToast(`Removed "${sName}" from hidden songs`);
                }

                localStorage.setItem('dislikedSongs', JSON.stringify(state.dislikedSongs));
            },
            isInLibrary: (songId) => state.libraryIds.some(item => (typeof item === 'object' ? item.id : item) === songId),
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
                }
                const idx = state.libraryIds.findIndex(item => (typeof item === 'string' ? item === songId : item.id === songId));
                const nextInLibrary = idx === -1;
                if (idx === -1) state.libraryIds.push(songToAdd || songId);
                else state.libraryIds.splice(idx, 1);
                localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                cloudLibrary.setLibrary(songToAdd || { id: songId }, nextInLibrary);
                ui.renderLibraryLists();
            },
            addNext: (song) => { 
                state.userQueue.unshift(song); 
                recommendationEvents.record('queue_add', song, { context: { source: 'manual' } }); 
                ui.renderQueue(); 
                primeNextTrack(); 
                persist.save(); 
                if (ui.showToast) ui.showToast(`Playing "${song.name || 'Song'}" next`);
            },
            addToQueue: (song) => { 
                state.userQueue.push(song); 
                recommendationEvents.record('queue_add', song, { context: { source: 'manual' } }); 
                ui.renderQueue(); 
                primeNextTrack(); 
                persist.save(); 
                if (ui.showToast) ui.showToast(`Added "${song.name || 'Song'}" to queue`);
            },
            addPlaylistNext: async (name) => {
                const songs = name === 'Liked Songs'
                    ? await resolveLikedSongs()
                    : (state.playlists[name] || []);
                if (songs.length === 0) { if (ui.showToast) ui.showToast('No tracks in playlist to add', 'error'); return; }
                state.userQueue.unshift(...songs);
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui.showToast) ui.showToast(`Added ${songs.length} tracks to play next`);
            },
            addPlaylistToQueue: async (name) => {
                const songs = name === 'Liked Songs'
                    ? await resolveLikedSongs()
                    : (state.playlists[name] || []);
                if (songs.length === 0) { if (ui.showToast) ui.showToast('No tracks in playlist to add', 'error'); return; }
                state.userQueue.push(...songs);
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui.showToast) ui.showToast(`Added ${songs.length} tracks to queue`);
            },
            addAlbumNext: async (albumId) => {
                try {
                    const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/albums?id=${encodeURIComponent(albumId)}`);
                    const songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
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
            addAlbumToQueue: async (albumId) => {
                try {
                    const data = await jiosaavnAPI.fetchWithRetry(`/api/catalog/albums?id=${encodeURIComponent(albumId)}`);
                    const songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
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
                    if (window.ai && window.ai.fetchServerAutoplay) {
                        songList = await window.ai.fetchServerAutoplay({
                            seedSongId: current?.saavn_id || current?.id,
                            seedTitle,
                            seedArtist,
                            language: preferredLanguage || undefined,
                            limit: count,
                            currentQueueIds: (state.queue || []).map(s => s.saavn_id || s.id),
                            excludedSongIds: disliked.map(d => typeof d === 'object' ? (d.id || d.saavn_id) : d).filter(Boolean),
                            negativeTitles: disliked.map(d => typeof d === 'object' ? (d.name || d.title) : d).filter(Boolean),
                            sessionHistory
                        }) || [];
                    }

                    if (songList.length === 0 && window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                        songList = await jiosaavnAPI.searchSongs(`${seedArtist} hits`, count);
                    }

                    if (songList.length === 0 && window.ai && window.ai.generateQueueAutoplay) {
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
                    for (const item of disliked) addExcludedEntry(item);
                    for (const item of (state.playHistory || [])) addExcludedEntry(item);
                    for (const item of (state.queue || [])) addExcludedEntry(item);

                    const hydrated = [];
                    const seenIds = new Set();
                    const seenTitles = new Set();
                    for (const s of songList) {
                        let track = null;
                        if (s.id && s.url && s.img && !s.img.includes('DTunes.svg')) {
                            track = s;
                        } else if (window.aiHome && window.aiHome.searchTrackData) {
                            track = await window.aiHome.searchTrackData(s.title || s.name, s.artist);
                        } else if (window.jiosaavnAPI && jiosaavnAPI.searchSongs) {
                            const results = await jiosaavnAPI.searchSongs(`${s.title || s.name} ${s.artist}`, 1);
                            if (results && results.length > 0) track = results[0];
                        }
                        if (track && track.url && track.img && !track.img.includes('DTunes.svg') && track.img !== FALLBACK_ART) {
                            const trackId = cleanSongId(track.id || track.saavn_id);
                            const normalizedTitle = normTitle(track.name || track.title);
                            if (trackId && (excludedIds.has(trackId) || seenIds.has(trackId))) continue;
                            if (normalizedTitle && (excludedTitles.has(normalizedTitle) || seenTitles.has(normalizedTitle))) continue;
                            if (trackId) seenIds.add(trackId);
                            if (normalizedTitle) seenTitles.add(normalizedTitle);
                            hydrated.push(track);
                        }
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
            handleQualityChange: async (newQuality = state.quality) => {
                const targetTier = (newQuality === 'low' || newQuality === 'medium' || newQuality === 'high') ? newQuality : 'high';

                const updateQueueUrls = (list) => {
                    if (!Array.isArray(list)) return;
                    for (const item of list) {
                        if (!item || item.isOffline || !item.streamUrls) continue;
                        const nextUrl = resolveTrackUrlForTier(item, targetTier);
                        if (nextUrl) item.url = nextUrl;
                    }
                };
                updateQueueUrls(state.queue);
                updateQueueUrls(state.userQueue);

                state.nextTrackPreloadId = null;
                if (preloadAudio) {
                    try { preloadAudio.pause(); } catch (_) {}
                    try { preloadAudio.removeAttribute('src'); } catch (_) {}
                    try { preloadAudio.load(); } catch (_) {}
                }
                primeNextTrack();

                if (!state.currentTrack) {
                    if (typeof persist !== 'undefined' && persist.save) persist.save();
                    return;
                }

                // Never replace an active offline downloaded blob URL with a network URL
                if (isCurrentTrackOffline(state.currentTrack)) {
                    if (typeof persist !== 'undefined' && persist.save) persist.save();
                    return;
                }

                state._activeStreamTier = targetTier;
                state._stepDownCount = 0;

                let targetUrl = state.currentTrack.streamUrls
                    ? resolveTrackUrlForTier(state.currentTrack, targetTier)
                    : null;

                if (!targetUrl && state.currentTrack.id) {
                    const isOfflineNow = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                        ? window.__dtunesIsOffline()
                        : (typeof navigator !== 'undefined' && !navigator.onLine);
                    if (!isOfflineNow && state._legacyRefreshedForTrackId !== state.currentTrack.id) {
                        state._legacyRefreshedForTrackId = state.currentTrack.id;
                        const refreshed = await jiosaavnAPI.getSong(state.currentTrack.id).catch(() => null);
                        if (refreshed) {
                            if (refreshed.streamUrls) state.currentTrack.streamUrls = refreshed.streamUrls;
                            targetUrl = resolveTrackUrlForTier(refreshed, targetTier) || refreshed.url;
                        }
                    }
                }

                if (targetUrl) {
                    state.currentTrack.url = targetUrl;
                    if (audio.src !== targetUrl) {
                        await hotSwapAudioSource(targetUrl, { preservePlayState: true });
                    }
                }

                if (typeof persist !== 'undefined' && persist.save) persist.save();
            },
            stepDownCurrentStream,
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
            if (isSwappingStreamSource) return;
            clearStallTimers();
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
            clearStallTimers();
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
                        const isDownloaded = typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(state.currentTrack.id);
                        if (isOffline && !isDownloaded) {
                            finalizeActiveStall('offline_stall');
                            const pausedTime = Math.max(0, audio.currentTime || 0);
                            clearStallTimers();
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

                    if (!adaptiveStallTimer && !isCurrentTrackOffline(state.currentTrack) && state.currentTrack.streamUrls) {
                        adaptiveStallTimer = setTimeout(() => {
                            adaptiveStallTimer = null;
                            if (!state.playing || audio.paused || !state.currentTrack) return;
                            if (isAudioRecoveryPending || isSwappingStreamSource) return;
                            stepDownCurrentStream('stall').catch(() => {});
                        }, ADAPTIVE_STALL_THRESHOLD_MS);
                    }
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
                    clearStallTimers();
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

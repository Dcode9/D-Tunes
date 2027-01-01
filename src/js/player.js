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
        let playbackCoordinator = {
            requestId: 0,
            owner: null, // null | 'startup' | 'recovery'
            phase: 'idle', // 'idle' | 'starting' | 'recovering' | 'playing' | 'failed' | 'aborted'
            finalizedRequestId: -1,
            deferredErrorForRequestId: -1
        };
        const isStartupOwnedForCurrentRequest = () => (
            playbackCoordinator.requestId === playRequestId
            && playbackCoordinator.owner === 'startup'
            && playbackCoordinator.phase === 'starting'
        );
        const isCoordinatorBusyForCurrentRequest = () => (
            playbackCoordinator.requestId === playRequestId
            && (playbackCoordinator.owner === 'startup' || playbackCoordinator.owner === 'recovery')
        );
        const isNonRetryablePlayError = (err) => {
            const name = err?.name || '';
            return name === 'AbortError' || name === 'NotAllowedError';
        };
        const removeCorruptOfflineTrack = async (trackId) => {
            const id = getNormalizedTrackId(trackId);
            if (!id) return false;
            try {
                if (typeof offlineMedia !== 'undefined' && offlineMedia && typeof offlineMedia.remove === 'function') {
                    return Boolean(await offlineMedia.remove(id).catch(() => false));
                }
                if (typeof window !== 'undefined' && window.offlineMedia && typeof window.offlineMedia.remove === 'function') {
                    return Boolean(await window.offlineMedia.remove(id).catch(() => false));
                }
            } catch (_) {}
            return false;
        };
        let activeAutoplayToken = 0;
        let activeAutoplayRequestId = -1;
        let autoplayPrefetchPromise = null;
        let autoplayPrefetchRequestId = -1;
        let autoplayTriggerPromise = null;
        let autoplayTriggerRequestId = -1;
        let playRequestId = 0;
        let consecutiveMissingUrlSkips = 0;
        let isAutoSkippingMissingUrl = false;
        const MAX_MISSING_URL_SKIPS = 5;
        let activeDeferredSeekCleanup = null;
        let onlineStallWatchdogTimer = null;
        const ONLINE_STALL_TIMEOUT_MS = 6500;

        const STREAM_PROXY_CDN_SUFFIXES = ['saavncdn.com', 'cdnsrv.jio.com', 'jiocdn.com'];
        const getStreamProxyOrigin = () => {
            try {
                if (typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
                    return window.location.origin;
                }
            } catch (_) {}
            return 'https://tunes.d-verse.in';
        };
        const isProxyEligibleUrl = (rawUrl) => {
            if (typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.isProxyEligibleStreamUrl === 'function') {
                return jiosaavnAPI.isProxyEligibleStreamUrl(rawUrl);
            }
            if (typeof rawUrl !== 'string') return false;
            const trimmed = rawUrl.trim();
            if (!trimmed || /^(?:blob:|data:|dtunes-media:)/i.test(trimmed) || trimmed.includes('/api/catalog/stream-proxy')) {
                return false;
            }
            try {
                const parsed = new URL(trimmed);
                if (parsed.protocol !== 'https:') return false;
                const host = parsed.hostname.toLowerCase();
                return STREAM_PROXY_CDN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
            } catch (_) {
                return false;
            }
        };
        const buildStreamProxyUrl = (rawUrl) => {
            if (typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.getStreamProxyUrl === 'function') {
                return jiosaavnAPI.getStreamProxyUrl(rawUrl);
            }
            if (!isProxyEligibleUrl(rawUrl)) return null;
            return `${getStreamProxyOrigin()}/api/catalog/stream-proxy?url=${encodeURIComponent(rawUrl.trim())}`;
        };

        const cancelPendingDeferredSeek = () => {
            if (typeof activeDeferredSeekCleanup === 'function') {
                try { activeDeferredSeekCleanup(); } catch (_) {}
                activeDeferredSeekCleanup = null;
            }
        };

        const attachDeferredSeek = (targetTime, requestId) => {
            cancelPendingDeferredSeek();
            const safeTarget = Number.isFinite(targetTime) && targetTime > 0 ? targetTime : 0;
            if (safeTarget <= 0) return;

            const applySeek = () => {
                if (requestId !== playRequestId) return;
                const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
                const clamped = duration > 0 ? Math.min(safeTarget, duration) : safeTarget;
                try { audio.currentTime = clamped; } catch (_) {}
                currentProgress = duration > 0 ? clamped / duration : 0;
                const sb = document.getElementById('seek-bar');
                if (sb) sb.value = clamped;
                const currTimeEl = document.getElementById('seek-current-time');
                if (currTimeEl && typeof utils !== 'undefined' && typeof utils.formatTime === 'function') {
                    currTimeEl.textContent = utils.formatTime(clamped);
                }
            };

            if (Number(audio.readyState) >= 1) {
                applySeek();
                return;
            }

            let cleaned = false;
            const cleanup = () => {
                if (cleaned) return;
                cleaned = true;
                if (typeof audio.removeEventListener === 'function') {
                    audio.removeEventListener('loadedmetadata', onMeta);
                }
                if (activeDeferredSeekCleanup === cleanup) {
                    activeDeferredSeekCleanup = null;
                }
            };
            const onMeta = () => {
                cleanup();
                applySeek();
            };
            activeDeferredSeekCleanup = cleanup;
            if (typeof audio.addEventListener === 'function') {
                audio.addEventListener('loadedmetadata', onMeta);
            }
        };

        const clearOnlineStallWatchdog = () => {
            if (onlineStallWatchdogTimer) {
                clearTimeout(onlineStallWatchdogTimer);
                onlineStallWatchdogTimer = null;
            }
        };

        const isAutoplayEnabled = () => state.autoplayEnabled !== false;
        const getAutoplayQueue = () => {
            if (!Array.isArray(state.autoplayQueue)) state.autoplayQueue = [];
            return state.autoplayQueue;
        };
        const isOfflineNow = () => {
            if (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function') {
                return Boolean(window.__dtunesIsOffline());
            }
            if (typeof window !== 'undefined' && typeof window.isDTunesOfflineMode === 'function') {
                return Boolean(window.isDTunesOfflineMode());
            }
            return typeof navigator !== 'undefined' && navigator.onLine === false;
        };

        const getNormalizedTrackId = (trackOrId) => {
            if (trackOrId === null || trackOrId === undefined || trackOrId === '') return null;
            if (typeof trackOrId === 'string' || typeof trackOrId === 'number') {
                const str = String(trackOrId).trim();
                return str ? str : null;
            }
            const raw = trackOrId.saavn_id || trackOrId.id || trackOrId.songid || null;
            return raw === null || raw === undefined || raw === '' ? null : String(raw);
        };

        const isTrackAvailableOffline = (trackOrId) => {
            const id = getNormalizedTrackId(trackOrId);
            if (!id) return false;
            try {
                if (typeof offlineMedia !== 'undefined' && offlineMedia && typeof offlineMedia.isAvailable === 'function') {
                    return Boolean(offlineMedia.isAvailable(trackOrId));
                }
                if (typeof window !== 'undefined' && window.offlineMedia && typeof window.offlineMedia.isAvailable === 'function') {
                    return Boolean(window.offlineMedia.isAvailable(trackOrId));
                }
                if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(id)) {
                    return true;
                }
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function') {
                    return Boolean(offlineStore.isDownloaded(id));
                }
                return false;
            } catch (_) {
                return false;
            }
        };

        const resolveOfflineTrackUrl = async (trackOrId) => {
            const id = getNormalizedTrackId(trackOrId);
            if (!id) return null;
            try {
                if (typeof offlineMedia !== 'undefined' && offlineMedia && typeof offlineMedia.resolvePlayUrl === 'function') {
                    const url = await offlineMedia.resolvePlayUrl(trackOrId, null).catch(() => null);
                    if (url) return url;
                }
                if (typeof window !== 'undefined' && window.offlineMedia && typeof window.offlineMedia.resolvePlayUrl === 'function') {
                    const url = await window.offlineMedia.resolvePlayUrl(trackOrId, null).catch(() => null);
                    if (url) return url;
                }
                if (typeof window !== 'undefined' && typeof window.dtunesIsOfflineTrack === 'function' && window.dtunesIsOfflineTrack(id)) {
                    return typeof window.dtunesOfflineUrl === 'function'
                        ? window.dtunesOfflineUrl(id)
                        : `dtunes-media://track/${encodeURIComponent(id)}`;
                }
                if (typeof offlineStore !== 'undefined' && offlineStore && typeof offlineStore.isDownloaded === 'function' && offlineStore.isDownloaded(id)) {
                    return await offlineStore.getPlayUrl(id).catch(() => null);
                }
            } catch (_) {}
            return null;
        };
        const syncOfflineBlobPins = () => {
            try {
                const store = (typeof offlineStore !== 'undefined' && offlineStore)
                    || (typeof window !== 'undefined' && window.offlineStore)
                    || null;
                if (!store || typeof store.setPinnedTracks !== 'function') return;
                const activeId = getNormalizedTrackId(state.currentTrack);
                const preloadedId = getNormalizedTrackId(state.nextTrackPreloadId);
                store.setPinnedTracks({ activeId, preloadedId });
            } catch (_) {}
        };
        const isOnFinalQueuedTrack = () => {
            if (Array.isArray(state.userQueue) && state.userQueue.length > 0) return false;
            if (!Array.isArray(state.queue) || state.queue.length === 0) return true;
            if (state.shuffle) {
                if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                    generateShuffledQueue();
                }
                return state.shufflePointer >= state.shuffledOrder.length - 1;
            }
            return state.idx >= state.queue.length - 1;
        };
        const pauseCleanlyAtQueueEnd = () => {
            audio.pause();
            try { audio.currentTime = 0; } catch (_) {}
            state.playing = false;
            state.loading = false;
            if (ui && ui.setPlayerLoading) ui.setPlayerLoading(false);
            if (ui && ui.updatePlayBtn) ui.updatePlayBtn();
            if (typeof persist !== 'undefined' && persist.save) persist.save();
        };
        const promoteAndPlayAutoplayTrack = (index = 0) => {
            const buffer = getAutoplayQueue();
            const safeIdx = Number(index);
            if (!Number.isInteger(safeIdx) || safeIdx < 0 || safeIdx >= buffer.length) return false;
            const [track] = buffer.splice(safeIdx, 1);
            if (!track) return false;
            if (!Array.isArray(state.queue)) state.queue = [];
            state.queue.push(track);
            const newQueueIdx = state.queue.length - 1;
            state.idx = newQueueIdx;
            if (state.shuffle) {
                if (!Array.isArray(state.shuffledOrder)) state.shuffledOrder = [];
                state.shuffledOrder.push(newQueueIdx);
                state.shufflePointer = state.shuffledOrder.length - 1;
            }
            player.playDirect(track);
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

        const findAdjacentQueueTarget = (direction, options = {}) => {
            if (!Array.isArray(state.queue) || state.queue.length === 0) return null;
            const offline = options.offline !== undefined ? Boolean(options.offline) : isOfflineNow();
            const allowWrap = options.allowWrap !== undefined ? Boolean(options.allowWrap) : false;
            const len = state.queue.length;
            const isPlayable = (track) => Boolean(track) && (!offline || !isOfflineBlockedTrack(track));

            if (state.shuffle) {
                if (!state.shuffledOrder || state.shuffledOrder.length !== len) {
                    generateShuffledQueue();
                }
                const order = state.shuffledOrder;
                const orderLen = order.length;
                if (orderLen === 0) return null;
                const pointer = Number.isInteger(state.shufflePointer) && state.shufflePointer >= 0 && state.shufflePointer < orderLen
                    ? state.shufflePointer
                    : 0;

                if (direction > 0) {
                    for (let p = pointer + 1; p < orderLen; p++) {
                        const qIdx = order[p];
                        const candidate = state.queue[qIdx];
                        if (isPlayable(candidate)) {
                            return { queueIdx: qIdx, shufflePointer: p, track: candidate, wrapped: false };
                        }
                    }
                    if (allowWrap) {
                        for (let p = 0; p <= pointer; p++) {
                            const qIdx = order[p];
                            const candidate = state.queue[qIdx];
                            if (isPlayable(candidate)) {
                                return { queueIdx: qIdx, shufflePointer: p, track: candidate, wrapped: true };
                            }
                        }
                    }
                    return null;
                }

                for (let p = pointer - 1; p >= 0; p--) {
                    const qIdx = order[p];
                    const candidate = state.queue[qIdx];
                    if (isPlayable(candidate)) {
                        return { queueIdx: qIdx, shufflePointer: p, track: candidate, wrapped: false };
                    }
                }
                if (allowWrap) {
                    for (let p = orderLen - 1; p >= pointer; p--) {
                        if (p === pointer && orderLen > 1) continue;
                        const qIdx = order[p];
                        const candidate = state.queue[qIdx];
                        if (isPlayable(candidate)) {
                            return { queueIdx: qIdx, shufflePointer: p, track: candidate, wrapped: true };
                        }
                    }
                }
                return null;
            }

            const curIdx = Number.isInteger(state.idx) && state.idx >= 0 && state.idx < len ? state.idx : 0;
            if (direction > 0) {
                for (let i = curIdx + 1; i < len; i++) {
                    const candidate = state.queue[i];
                    if (isPlayable(candidate)) {
                        return { queueIdx: i, shufflePointer: state.shufflePointer, track: candidate, wrapped: false };
                    }
                }
                if (allowWrap) {
                    for (let i = 0; i <= curIdx; i++) {
                        const candidate = state.queue[i];
                        if (isPlayable(candidate)) {
                            return { queueIdx: i, shufflePointer: state.shufflePointer, track: candidate, wrapped: true };
                        }
                    }
                }
                return null;
            }

            for (let i = curIdx - 1; i >= 0; i--) {
                const candidate = state.queue[i];
                if (isPlayable(candidate)) {
                    return { queueIdx: i, shufflePointer: state.shufflePointer, track: candidate, wrapped: false };
                }
            }
            if (allowWrap) {
                for (let i = len - 1; i >= curIdx; i--) {
                    if (i === curIdx && len > 1) continue;
                    const candidate = state.queue[i];
                    if (isPlayable(candidate)) {
                        return { queueIdx: i, shufflePointer: state.shufflePointer, track: candidate, wrapped: true };
                    }
                }
            }
            return null;
        };

        const getUpcomingTrack = () => {
            const offline = isOfflineNow();
            if (state.userQueue.length > 0) {
                if (!offline) return state.userQueue[0];
                const available = state.userQueue.find((t) => t && !isOfflineBlockedTrack(t));
                if (available) return available;
            }
            const nextTarget = findAdjacentQueueTarget(1, { offline, allowWrap: state.repeat === 1 });
            if (nextTarget) return nextTarget.track;
            if (state.repeat === 0 && isAutoplayEnabled()) {
                const autoplayBuffer = getAutoplayQueue();
                if (!offline && autoplayBuffer.length > 0) return autoplayBuffer[0];
                if (offline) {
                    const availableAuto = autoplayBuffer.find((t) => t && !isOfflineBlockedTrack(t));
                    if (availableAuto) return availableAuto;
                }
            }
            return null;
        };

        const getPreviousTrack = () => {
            const offline = isOfflineNow();
            const prevTarget = findAdjacentQueueTarget(-1, {
                offline,
                allowWrap: !offline || state.repeat === 1
            });
            if (prevTarget) return prevTarget.track;
            if (state.playHistory && state.playHistory.length > 1) {
                if (!offline) return state.playHistory[1];
                const availableHist = state.playHistory.slice(1).find((t) => t && !isOfflineBlockedTrack(t));
                if (availableHist) return availableHist;
            }
            return null;
        };

        const primeNextTrack = async () => {
            const requestId = playRequestId;
            const shouldPrefetchAutoplay = Boolean(
                isAutoplayEnabled()
                && state.repeat === 0
                && state.currentTrack
                && isOnFinalQueuedTrack()
                && getAutoplayQueue().length === 0
                && !isOfflineNow()
            );

            if (shouldPrefetchAutoplay && activeAutoplayRequestId !== requestId && typeof homeView !== 'undefined' && typeof homeView.fetchAutoplayCandidates === 'function') {
                const token = ++activeAutoplayToken;
                activeAutoplayRequestId = requestId;
                autoplayPrefetchRequestId = requestId;
                const prefetchTask = (async () => {
                    try {
                        const candidates = await homeView.fetchAutoplayCandidates({
                            seedTrack: state.currentTrack,
                            limit: 8,
                            silent: true
                        });
                        if (requestId !== playRequestId || !isAutoplayEnabled() || state.repeat !== 0 || isOfflineNow()) {
                            return [];
                        }
                        if (Array.isArray(candidates) && candidates.length > 0) {
                            const buffer = getAutoplayQueue();
                            const existingIds = new Set(buffer.map((t) => String(t?.id || t?.saavn_id || '')).filter(Boolean));
                            for (const candidate of candidates) {
                                const cid = String(candidate?.id || candidate?.saavn_id || '');
                                if (!cid || existingIds.has(cid)) continue;
                                existingIds.add(cid);
                                buffer.push(candidate);
                            }
                            if (ui && ui.renderQueue) ui.renderQueue();
                        }
                        return getAutoplayQueue();
                    } catch (_) {
                        return [];
                    } finally {
                        if (token === activeAutoplayToken) {
                            activeAutoplayRequestId = -1;
                        }
                        if (autoplayPrefetchPromise === prefetchTask) {
                            autoplayPrefetchPromise = null;
                            autoplayPrefetchRequestId = -1;
                        }
                    }
                })();
                autoplayPrefetchPromise = prefetchTask;
                await prefetchTask;
                if (requestId !== playRequestId) return;
            }

            const nextTrack = getUpcomingTrack();
            if (!nextTrack?.id || state.nextTrackPreloadId === nextTrack.id) return;
            state.nextTrackPreloadId = nextTrack.id;
            syncOfflineBlobPins();
            try {
                const offlineUrl = isTrackAvailableOffline(nextTrack)
                    ? await resolveOfflineTrackUrl(nextTrack)
                    : null;
                if (requestId !== playRequestId) return;
                const freshDetails = (nextTrack.url || offlineUrl || isOfflineNow()) ? null : await jiosaavnAPI.getSong(nextTrack.id);
                if (requestId !== playRequestId) return;
                const playUrl = offlineUrl || freshDetails?.url || nextTrack.url;
                if (!playUrl || state.nextTrackPreloadId !== nextTrack.id) return;
                if (freshDetails) Object.assign(nextTrack, freshDetails, { url: playUrl });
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

        const syncPlayheadAndTimes = (time = 0, duration = null, options = {}) => {
            const {
                syncInputs = true,
                syncDuration = false,
                forceInputSync = false,
                resetTooltip = false
            } = options || {};
            const fallbackDur = (typeof audio !== 'undefined' && audio && Number.isFinite(audio.duration) && audio.duration > 0)
                ? audio.duration
                : (Number(state.currentTrack?.duration) || 0);
            const safeDuration = (Number.isFinite(duration) && duration > 0) ? duration : fallbackDur;
            const rawTime = Number.isFinite(time) ? time : 0;
            const safeTime = Math.max(0, safeDuration > 0 ? Math.min(rawTime, safeDuration) : rawTime);
            const progress = safeDuration > 0 ? Math.max(0, Math.min(1, safeTime / safeDuration)) : 0;
            const pct = progress * 100;
            currentProgress = progress;

            const activeEl = (typeof document !== 'undefined') ? document.activeElement : null;
            const formattedCurr = (typeof utils !== 'undefined' && utils.formatTime)
                ? utils.formatTime(Math.floor(safeTime))
                : '0:00';
            const formattedDur = (safeDuration > 0 && typeof utils !== 'undefined' && utils.formatTime)
                ? utils.formatTime(safeDuration)
                : '0:00';

            const seekBarEl = document.getElementById('seek-bar');
            if (seekBarEl) {
                if (syncDuration || safeDuration > 0) {
                    seekBarEl.max = safeDuration > 0 ? safeDuration : 100;
                }
                if (syncInputs && (forceInputSync || activeEl !== seekBarEl)) {
                    seekBarEl.value = safeTime;
                }
            }
            const fsSeekBarEl = document.getElementById('fs-seek-bar');
            if (fsSeekBarEl) {
                if (syncDuration || safeDuration > 0) {
                    fsSeekBarEl.max = safeDuration > 0 ? safeDuration : 100;
                }
                if (syncInputs && (forceInputSync || activeEl !== fsSeekBarEl)) {
                    fsSeekBarEl.value = safeTime;
                }
            }

            const currTimeEl = document.getElementById('seek-current-time');
            if (currTimeEl) currTimeEl.textContent = formattedCurr;
            const fsCurrEl = document.getElementById('fs-curr-time');
            if (fsCurrEl) fsCurrEl.textContent = formattedCurr;

            if (syncDuration) {
                const durTimeEl = document.getElementById('seek-duration-time');
                if (durTimeEl) durTimeEl.textContent = formattedDur;
                const fsDurEl = document.getElementById('fs-dur-time');
                if (fsDurEl) fsDurEl.textContent = formattedDur;
            }

            if (resetTooltip) {
                const tooltipEl = document.getElementById('seek-tooltip');
                if (tooltipEl) tooltipEl.textContent = '0:00';
                const fsTooltipEl = document.getElementById('fs-seek-tooltip');
                if (fsTooltipEl) fsTooltipEl.textContent = '0:00';
            }

            const edgeEl = document.getElementById('seek-edge-marker');
            if (edgeEl) edgeEl.style.left = `${pct}%`;
            const vizTrackEl = document.getElementById('seek-bar-track');
            if (vizTrackEl) vizTrackEl.style.clipPath = `inset(0 0 0 ${pct}%)`;
            const vizCanvasEl = document.getElementById('visualizer-canvas');
            if (vizCanvasEl) vizCanvasEl.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;

            const fsEdgeEl = document.getElementById('fs-seek-edge-marker');
            if (fsEdgeEl) fsEdgeEl.style.left = `${pct}%`;
            const fsTrackEl = document.getElementById('fs-seek-bar-track');
            if (fsTrackEl) fsTrackEl.style.clipPath = `inset(0 0 0 ${pct}%)`;
            const fsVizCanvasEl = document.getElementById('fs-visualizer-canvas');
            if (fsVizCanvasEl) fsVizCanvasEl.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
            const fsSeekOldEl = document.getElementById('fs-seek-progress');
            if (fsSeekOldEl) fsSeekOldEl.style.width = `${pct}%`;

            if (typeof lastClipProgress !== 'undefined') {
                lastClipProgress = progress;
            }
            return { time: safeTime, duration: safeDuration, progress };
        };
        if (typeof window !== 'undefined') {
            window.syncPlayheadAndTimes = syncPlayheadAndTimes;
        }

        const resetSeekbarAndTimes = (track = null) => {
            if (typeof audio !== 'undefined' && audio) {
                try { audio.currentTime = 0; } catch (_) {}
            }
            const trackDuration = Number.isFinite(Number(track?.duration)) && Number(track.duration) > 0
                ? Number(track.duration)
                : 0;
            syncPlayheadAndTimes(0, trackDuration, {
                syncInputs: true,
                syncDuration: true,
                forceInputSync: true,
                resetTooltip: true
            });
        };

        const requestPlay = async () => {
            if (!state.loaded && !state.currentTrack) return;
            state.userPaused = false;
            const resolveSavedResumeTime = () => {
                let resumeTime = 0;
                if (Number.isFinite(state.pendingResumeTime) && state.pendingResumeTime > 0) {
                    resumeTime = state.pendingResumeTime;
                } else if (
                    state._playbackPausedDueToNetwork
                    && state.currentTrack
                    && String(state._playbackPausedDueToNetwork.trackId) === String(state.currentTrack.id)
                    && Number.isFinite(state._playbackPausedDueToNetwork.position)
                    && state._playbackPausedDueToNetwork.position >= 0
                ) {
                    resumeTime = state._playbackPausedDueToNetwork.position;
                } else {
                    resumeTime = Math.max(0, Number(audio.currentTime) || 0);
                }
                state.pendingResumeTime = null;
                if (
                    state._playbackPausedDueToNetwork
                    && state.currentTrack
                    && String(state._playbackPausedDueToNetwork.trackId) === String(state.currentTrack.id)
                ) {
                    state._playbackPausedDueToNetwork = null;
                }
                return resumeTime;
            };

            if (state.currentTrack && isOfflineBlockedTrack(state.currentTrack)) {
                notifyOfflineBlockedTrack(state.currentTrack);
                state.playing = false;
                state.loading = false;
                ui.setPlayerLoading(false);
                ui.updatePlayBtn();
                return;
            }

            if (state.currentTrack && (!audio.src || !(jiosaavnAPI.isStreamingUrl(audio.src) || String(audio.src).startsWith('blob:') || String(audio.src).startsWith('dtunes-media://')))) {
                const pendingResume = resolveSavedResumeTime();
                await player.playDirect(state.currentTrack, pendingResume > 0 ? { startTime: pendingResume } : undefined);
                return;
            }

            const hasNonAbortAudioError = Boolean(audio.error && audio.error.code !== 1 && audio.error.code !== 0);
            const hasNetworkPauseMarker = Boolean(
                state._playbackPausedDueToNetwork
                && state.currentTrack
                && String(state._playbackPausedDueToNetwork.trackId) === String(state.currentTrack.id)
            );
            if (state.currentTrack && (hasNonAbortAudioError || hasNetworkPauseMarker)) {
                const resumePos = resolveSavedResumeTime();
                if (!isAudioRecoveryPending) {
                    const recovered = await runUnifiedPlaybackRecovery({
                        reason: hasNetworkPauseMarker ? 'network-resume' : 'errored-resume',
                        resumeTimeOverride: resumePos,
                        skipInitialDelay: true
                    });
                    if (recovered) {
                        state.playing = true;
                        ui.updatePlayBtn();
                    } else if (!isAudioRecoveryPending) {
                        state.playing = false;
                        state.loading = false;
                        ui.setPlayerLoading(false);
                        ui.updatePlayBtn();
                    }
                }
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
            } catch (e) {
                if (isNonRetryablePlayError(e) || !state.currentTrack || state.userPaused) {
                    console.warn('[DTunes] Playback failed, resetting state:', e);
                    state.playing = false;
                    state.loading = false;
                    ui.setPlayerLoading(false);
                    ui.updatePlayBtn();
                    return;
                }
                if (isOfflineBlockedTrack(state.currentTrack)) {
                    notifyOfflineBlockedTrack(state.currentTrack);
                    state.playing = false;
                    state.loading = false;
                    ui.setPlayerLoading(false);
                    ui.updatePlayBtn();
                    return;
                }
                if (isAudioRecoveryPending) {
                    return;
                }
                console.warn('[DTunes] Playback rejected, routing to recovery:', e);
                const resumePos = resolveSavedResumeTime();
                const recovered = await runUnifiedPlaybackRecovery({
                    reason: 'play-rejected',
                    resumeTimeOverride: resumePos,
                    skipInitialDelay: true
                });
                if (recovered) {
                    state.playing = true;
                    ui.updatePlayBtn();
                } else {
                    state.playing = false;
                    state.loading = false;
                    ui.setPlayerLoading(false);
                    ui.updatePlayBtn();
                }
            }
        };

        const requestPause = () => {
            state.userPaused = true;
            clearOnlineStallWatchdog();
            audio.pause();
            state.playing = false;
            ui.updatePlayBtn();
        };

        const finalizeSuccessfulPlayback = (requestId, track) => {
            if (requestId !== playRequestId) return false;
            if (playbackCoordinator.finalizedRequestId === requestId) return false;
            const activeTrack = track || state.currentTrack;
            if (!activeTrack) return false;

            playbackCoordinator.finalizedRequestId = requestId;
            playbackCoordinator.phase = 'playing';
            playbackCoordinator.owner = null;

            consecutiveMissingUrlSkips = 0;
            state._audioRetryCount = 0;
            state.playing = true;
            state.loading = false;
            ui.setPlayerLoading(false);
            ui.updatePlayBtn();

            const isRepeatStart = recommendationEvents.lastStartedSongId === activeTrack.id && Date.now() - recommendationEvents.currentPlayStartAt < 15 * 60 * 1000;
            recommendationEvents.currentPlayStartAt = Date.now();
            recommendationEvents.lastStartedSongId = activeTrack.id;
            recommendationEvents.completedSongId = null;
            recommendationEvents.record(isRepeatStart ? 'repeat' : (recommendationEvents.contextForTrack(activeTrack).source === 'search' ? 'search_play' : 'play_start'), activeTrack, {
                songDurationSeconds: activeTrack.duration,
                context: recommendationEvents.contextForTrack(activeTrack),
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
            state.playHistory = state.playHistory.filter(t => t.id !== activeTrack.id);
            state.playHistory.unshift(trackWithTime);
            if (state.playHistory.length > 100) state.playHistory.pop();
            localStorage.setItem('playHistory', JSON.stringify(state.playHistory));

            if (typeof searchManager !== 'undefined' && searchManager.addToRecentSearches) {
                const isSearchView = (typeof ui !== 'undefined' && ui.getCurrentView && ui.getCurrentView() === 'search') || document.body.classList.contains('mobile-search-open');
                if (isSearchView || activeTrack.source === 'search' || activeTrack.isSearchResult) {
                    searchManager.addToRecentSearches(activeTrack);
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
            if (!document.getElementById('view-home').classList.contains('hidden')) homeView.renderRecentlyPlayed();
            persist.save();
            return true;
        };

        const runUnifiedPlaybackRecovery = async ({
            reason = 'error',
            resumeTimeOverride = null,
            skipInitialDelay = false,
            fromStartup = false,
            initialUrlOverride = null,
            trackOverride = null,
            requestIdOverride = null
        } = {}) => {
            if (!state.currentTrack || isAudioRecoveryPending) return false;
            if (!fromStartup && isStartupOwnedForCurrentRequest()) return false;

            const recoveryRequestId = requestIdOverride !== null && requestIdOverride !== undefined
                ? requestIdOverride
                : playRequestId;
            const activeTrack = trackOverride || state.currentTrack;
            const trackId = activeTrack.id;
            const resumeTime = Number.isFinite(resumeTimeOverride) && resumeTimeOverride >= 0
                ? resumeTimeOverride
                : Math.max(0, audio.currentTime || 0);
            const isRecoveryAborted = () => (
                recoveryRequestId !== playRequestId
                || Boolean(state.userPaused)
                || !state.currentTrack
                || String(state.currentTrack.id) !== String(trackId)
            );

            playbackCoordinator.requestId = recoveryRequestId;
            playbackCoordinator.owner = 'recovery';
            playbackCoordinator.phase = 'recovering';
            isAudioRecoveryPending = true;
            clearOnlineStallWatchdog();
            state.loading = true;
            ui.setPlayerLoading(true);
            state._audioRetryCount = (state._audioRetryCount || 0) + 1;

            const tryLoadAndPlay = async (urlToPlay, { stripCrossOrigin = false } = {}) => {
                if (!urlToPlay || isRecoveryAborted()) return 'aborted';
                if (stripCrossOrigin) {
                    audio.removeAttribute('crossorigin');
                    audio.crossOrigin = null;
                } else {
                    audio.crossOrigin = 'anonymous';
                }
                audio.src = urlToPlay;
                audio.load();
                if (resumeTime > 0) {
                    attachDeferredSeek(resumeTime, recoveryRequestId);
                }
                if (fromStartup || state.playing || !state.userPaused) {
                    try {
                        await audio.play();
                    } catch (playErr) {
                        if (isNonRetryablePlayError(playErr)) {
                            if (playErr?.name === 'NotAllowedError') {
                                return 'not-allowed';
                            }
                            return 'aborted';
                        }
                        if (isRecoveryAborted()) return 'aborted';
                        return 'failed';
                    }
                }
                if (isRecoveryAborted()) return 'aborted';
                return 'ok';
            };

            let lastStatus = 'failed';
            let succeeded = false;

            try {
                const failedSrc = String(initialUrlOverride || audio.src || state.currentTrack.url || '');
                const isLocalMediaFailure = failedSrc.startsWith('dtunes-media://track/');
                let skipOfflineAndLocalRetry = false;
                if (isLocalMediaFailure && !(audio.error && audio.error.code === 1) && !isRecoveryAborted()) {
                    await removeCorruptOfflineTrack(trackId);
                    skipOfflineAndLocalRetry = true;
                    if (state.currentTrack && String(state.currentTrack.id) === String(trackId)) {
                        state.currentTrack.isOffline = false;
                        if (String(state.currentTrack.url || '').startsWith('dtunes-media://')) {
                            state.currentTrack.url = '';
                        }
                    }
                    if (isRecoveryAborted()) {
                        lastStatus = 'aborted';
                        return false;
                    }
                }

                // Stage 0: Offline copy is always preferred over the network (unless local copy just failed)
                if (!skipOfflineAndLocalRetry && isTrackAvailableOffline(state.currentTrack)) {
                    const offlineUrl = await resolveOfflineTrackUrl(state.currentTrack).catch(() => null);
                    if (isRecoveryAborted()) {
                        lastStatus = 'aborted';
                        return false;
                    }
                    if (offlineUrl && offlineUrl !== failedSrc) {
                        const status = await tryLoadAndPlay(offlineUrl);
                        lastStatus = status;
                        if (status === 'ok') {
                            succeeded = true;
                            if (fromStartup) finalizeSuccessfulPlayback(recoveryRequestId, state.currentTrack);
                            return true;
                        }
                        if (status === 'aborted' || status === 'not-allowed') return false;
                    }
                }

                const initialUrl = skipOfflineAndLocalRetry
                    ? ''
                    : (initialUrlOverride || state.currentTrack.url || '');

                if (fromStartup) {
                    const isWebAudioBound = typeof isAudioContextInitialized !== 'undefined' && Boolean(isAudioContextInitialized);
                    let triedProxyUrl = null;

                    // Startup Stage A: Stream proxy fallback immediately (no 400ms startup delay)
                    if (isProxyEligibleUrl(initialUrl)) {
                        const proxyUrl = buildStreamProxyUrl(initialUrl);
                        if (proxyUrl) {
                            triedProxyUrl = proxyUrl;
                            console.warn('[DTunes] Retrying startup audio play via stream proxy');
                            const status = await tryLoadAndPlay(proxyUrl);
                            lastStatus = status;
                            if (status === 'ok') {
                                succeeded = true;
                                finalizeSuccessfulPlayback(recoveryRequestId, state.currentTrack);
                                return true;
                            }
                            if (status === 'aborted' || status === 'not-allowed') return false;
                        }
                    }

                    // Startup Stage B: Cache-bypassed URL refresh (?refresh=1) when online
                    if (!isOfflineNow() && typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.getSong === 'function') {
                        const refreshed = await jiosaavnAPI.getSong(trackId, { refresh: true }).catch(() => null);
                        if (isRecoveryAborted()) {
                            lastStatus = 'aborted';
                            return false;
                        }
                        if (refreshed?.url) {
                            state.currentTrack.url = refreshed.url;
                            const status = await tryLoadAndPlay(refreshed.url);
                            lastStatus = status;
                            if (status === 'ok') {
                                succeeded = true;
                                finalizeSuccessfulPlayback(recoveryRequestId, state.currentTrack);
                                return true;
                            }
                            if (status === 'aborted' || status === 'not-allowed') return false;

                            if (isProxyEligibleUrl(refreshed.url)) {
                                const refreshedProxyUrl = buildStreamProxyUrl(refreshed.url);
                                if (refreshedProxyUrl && refreshedProxyUrl !== triedProxyUrl) {
                                    const proxyStatus = await tryLoadAndPlay(refreshedProxyUrl);
                                    lastStatus = proxyStatus;
                                    if (proxyStatus === 'ok') {
                                        succeeded = true;
                                        finalizeSuccessfulPlayback(recoveryRequestId, state.currentTrack);
                                        return true;
                                    }
                                    if (proxyStatus === 'aborted' || proxyStatus === 'not-allowed') return false;
                                }
                            }
                        }
                    }

                    // Startup Stage C: Unbound no-CORS fallback (only when Web Audio is not bound)
                    if (!isWebAudioBound && initialUrl && !String(initialUrl).startsWith('dtunes-media://') && !String(initialUrl).includes('/api/catalog/stream-proxy')) {
                        console.warn('[DTunes] Retrying audio play without crossOrigin');
                        const status = await tryLoadAndPlay(initialUrl, { stripCrossOrigin: true });
                        lastStatus = status;
                        if (status === 'ok') {
                            succeeded = true;
                            finalizeSuccessfulPlayback(recoveryRequestId, state.currentTrack);
                            return true;
                        }
                        if (status === 'aborted' || status === 'not-allowed') return false;
                    }

                    return false;
                }

                // Mid-stream Stage 1: Direct stream retry at saved position
                if (!skipOfflineAndLocalRetry && initialUrl && !String(initialUrl).includes('/api/catalog/stream-proxy')) {
                    if (!skipInitialDelay) {
                        await new Promise((r) => setTimeout(r, 400));
                        if (isRecoveryAborted()) {
                            lastStatus = 'aborted';
                            return false;
                        }
                    }
                    const status = await tryLoadAndPlay(initialUrl);
                    lastStatus = status;
                    if (status === 'ok') {
                        succeeded = true;
                        return true;
                    }
                    if (status === 'aborted' || status === 'not-allowed') return false;
                }

                // Mid-stream Stage 2: Cache-bypassed URL refresh (?refresh=1), at most once per recovery cycle
                let refreshedUrl = null;
                if (!isOfflineNow() && typeof jiosaavnAPI !== 'undefined' && typeof jiosaavnAPI.getSong === 'function') {
                    const refreshed = await jiosaavnAPI.getSong(trackId, { refresh: true }).catch(() => null);
                    if (isRecoveryAborted()) {
                        lastStatus = 'aborted';
                        return false;
                    }
                    if (refreshed?.url) {
                        refreshedUrl = refreshed.url;
                        state.currentTrack.url = refreshed.url;
                        const status = await tryLoadAndPlay(refreshed.url);
                        lastStatus = status;
                        if (status === 'ok') {
                            succeeded = true;
                            return true;
                        }
                        if (status === 'aborted' || status === 'not-allowed') return false;
                    }
                }

                // Mid-stream Stage 3: Stream proxy fallback (/api/catalog/stream-proxy), at most once per recovery cycle
                const proxyCandidate = refreshedUrl || initialUrl;
                if (!isOfflineNow() && isProxyEligibleUrl(proxyCandidate)) {
                    const proxyUrl = buildStreamProxyUrl(proxyCandidate);
                    if (proxyUrl) {
                        const status = await tryLoadAndPlay(proxyUrl);
                        lastStatus = status;
                        if (status === 'ok') {
                            succeeded = true;
                            return true;
                        }
                        if (status === 'aborted' || status === 'not-allowed') return false;
                    }
                }

                const notifyMidStreamSkip = () => {
                    const skippedName = (recoveryTrack && (recoveryTrack.name || recoveryTrack.title))
                        || (state.currentTrack && (state.currentTrack.name || state.currentTrack.title))
                        || 'Track';
                    if (typeof ui !== 'undefined' && typeof ui.showPlaybackToast === 'function') {
                        ui.showPlaybackToast({
                            message: `Skipped "${skippedName}" — audio stream interrupted`,
                            type: 'warning',
                            duration: 4000
                        });
                    } else if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                        ui.showToast(`Skipped "${skippedName}" — audio stream interrupted`, 'warning', 4000);
                    }
                };

                // Mid-stream Stage 4: Exhausted all recovery stages -> advance to next track
                if (!isRecoveryAborted() && reason !== 'network-restored' && lastStatus !== 'not-allowed') {
                    notifyMidStreamSkip();
                    player.next();
                }
                return false;
            } catch (_) {
                if (!fromStartup && !isRecoveryAborted() && reason !== 'network-restored' && lastStatus !== 'not-allowed') {
                    const skippedName = (recoveryTrack && (recoveryTrack.name || recoveryTrack.title))
                        || (state.currentTrack && (state.currentTrack.name || state.currentTrack.title))
                        || 'Track';
                    if (typeof ui !== 'undefined' && typeof ui.showPlaybackToast === 'function') {
                        ui.showPlaybackToast({
                            message: `Skipped "${skippedName}" — audio stream interrupted`,
                            type: 'warning',
                            duration: 4000
                        });
                    } else if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                        ui.showToast(`Skipped "${skippedName}" — audio stream interrupted`, 'warning', 4000);
                    }
                    player.next();
                }
                return false;
            } finally {
                isAudioRecoveryPending = false;
                if (playbackCoordinator.requestId === recoveryRequestId && playbackCoordinator.owner === 'recovery') {
                    playbackCoordinator.owner = null;
                    if (succeeded) {
                        playbackCoordinator.phase = 'playing';
                    } else if (lastStatus === 'aborted' || isRecoveryAborted()) {
                        playbackCoordinator.phase = 'aborted';
                    } else {
                        playbackCoordinator.phase = 'failed';
                    }
                }
                if (recoveryRequestId === playRequestId) {
                    state.loading = false;
                    ui.setPlayerLoading(false);
                }
            }
        };

        const recoverFromAudioError = async () => {
            if (!state.currentTrack || isAudioRecoveryPending) return;
            // Ignore aborts (e.g. from rapid track skipping or new track load) and non-errors
            if (audio.error && (audio.error.code === 1 || audio.error.code === 0)) {
                return;
            }
            const isOfflineNow = typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function'
                ? window.__dtunesIsOffline()
                : (typeof navigator !== 'undefined' && !navigator.onLine);
            const isDownloadedNow = isTrackAvailableOffline(state.currentTrack);

            if (isOfflineNow && !isDownloadedNow) {
                // If offline and current track is an online stream, stop retries and pause gracefully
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

            if (isStartupOwnedForCurrentRequest()) {
                playbackCoordinator.deferredErrorForRequestId = playRequestId;
                return;
            }

            await runUnifiedPlaybackRecovery({ reason: 'error' });
        };

        // Offline safety net: a track that is not saved on this device can never
        // start playback while the app has no connection, whatever UI path led here.
        const isOfflineBlockedTrack = (track) => {
            if (!track) return false;
            try {
                if (!isOfflineNow()) return false;
                return !isTrackAvailableOffline(track);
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

        window.playSongById = (storeId) => {
            const song = songStore.get(storeId);
            if (song) {
                if (isOfflineBlockedTrack(song)) {
                    notifyOfflineBlockedTrack(song);
                    return;
                }
                const isSearch = !document.getElementById('view-search')?.classList.contains('hidden') ||
                                 document.body.classList.contains('mobile-search-open');
                if (isSearch && typeof searchManager !== 'undefined' && searchManager.addToRecentSearches) {
                    searchManager.addToRecentSearches(song);
                }
                player.playDirect(song);
            } 
        };

        window.playContext = async (type, id, options = {}) => {
            const shuffleOpt = Boolean(options && options.shuffle);
            const playOpts = { clearUserQueue: true, ...(shuffleOpt ? { shuffle: true } : {}) };
            const playOfflineFallback = async () => {
                const facade = typeof window !== 'undefined' ? window.offlineMedia : null;
                if (!facade) return false;
                if (type === 'album' && typeof facade.resolveAlbum === 'function') {
                    const resolved = await facade.resolveAlbum(id, { savedAlbums: state.savedAlbums });
                    if (resolved && Array.isArray(resolved.songs) && resolved.songs.length > 0) {
                        player.playCollection(resolved.songs, 0, resolved.title || 'Album', playOpts);
                        return true;
                    }
                } else if (type === 'artist' && typeof facade.resolveArtist === 'function') {
                    const resolved = await facade.resolveArtist(id, '', {
                        savedAlbums: state.savedAlbums,
                        likedArtists: state.likedArtists
                    });
                    if (resolved && Array.isArray(resolved.songs) && resolved.songs.length > 0) {
                        player.playCollection(resolved.songs, 0, resolved.name || 'Artist', playOpts);
                        return true;
                    }
                }
                return false;
            };

            try {
                if (type === 'liked' && typeof ui !== 'undefined' && ui.playPlaylist) {
                    await ui.playPlaylist('Liked Songs', { shuffle: shuffleOpt });
                    return;
                }
                if (typeof isOfflineNow === 'function' && isOfflineNow()) {
                    const ok = await playOfflineFallback();
                    if (!ok && typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(`No downloaded tracks available offline for this ${type || 'collection'}`, 'error');
                    }
                    return;
                }
                const data = typeof jiosaavnAPI.fetchCatalog === 'function'
                    ? await jiosaavnAPI.fetchCatalog(`/${type}s?id=${encodeURIComponent(id)}`)
                    : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/${type}s?id=${encodeURIComponent(id)}`);
                let songs = [];
                if(type === 'album') songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                else if (type === 'artist') songs = (data.data?.topSongs || data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                const rawContextName = data.data?.name || data.data?.title || '';
                const contextName = typeof utils !== 'undefined' && utils.decodeHtml ? utils.decodeHtml(rawContextName) : rawContextName;
                
                if (songs.length > 0) {
                    player.playCollection(songs, 0, contextName, playOpts);
                }
            } catch (e) {
                const ok = await playOfflineFallback().catch(() => false);
                if (!ok && typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast(
                        (typeof isOfflineNow === 'function' && isOfflineNow())
                            ? `No downloaded tracks available offline for this ${type || 'collection'}`
                            : `Failed to load ${type || 'collection'} tracks`,
                        'error'
                    );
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
                if (progress >= 0 && progress < 0.5 && recommendationEvents.completedSongId !== state.currentTrack.id) {
                    recommendationEvents.record('skip', state.currentTrack, {
                        playDurationSeconds: Math.floor(audio.currentTime),
                        songDurationSeconds: Math.floor(audio.duration),
                    });
                }
            }
        };

        const player = {
            playCollection: (songs, startIndex = 0, contextName = '', options = {}) => {
                if (!Array.isArray(songs) || songs.length === 0) return false;
                const parsedIndex = Number(startIndex);
                let index = Number.isInteger(parsedIndex)
                    ? Math.max(0, Math.min(parsedIndex, songs.length - 1))
                    : 0;
                const explicitTrack = Boolean(options && options.explicitTrack);
                const requestShuffle = Boolean(options && options.shuffle);
                const offline = isOfflineNow();

                if (offline) {
                    const initialTarget = songs[index];
                    if (explicitTrack && isOfflineBlockedTrack(initialTarget)) {
                        notifyOfflineBlockedTrack(initialTarget);
                        return false;
                    }
                    const availableIndices = [];
                    for (let i = 0; i < songs.length; i++) {
                        if (songs[i] && !isOfflineBlockedTrack(songs[i])) {
                            availableIndices.push(i);
                        }
                    }
                    if (availableIndices.length === 0) {
                        notifyOfflineBlockedTrack(initialTarget);
                        return false;
                    }
                    if (requestShuffle || (state.shuffle && !explicitTrack)) {
                        index = availableIndices[Math.floor(Math.random() * availableIndices.length)];
                    } else if (isOfflineBlockedTrack(initialTarget)) {
                        index = availableIndices[0];
                    }
                } else if (requestShuffle && !explicitTrack && songs.length > 1) {
                    index = Math.floor(Math.random() * songs.length);
                }

                const target = songs[index];
                if (!target) return false;
                if (isOfflineBlockedTrack(target)) {
                    notifyOfflineBlockedTrack(target);
                    return false;
                }
                if (requestShuffle) {
                    state.shuffle = true;
                    try { localStorage.setItem('playShuffle', 'true'); } catch (_) {}
                    if (typeof ui !== 'undefined' && ui.updateShuffleBtn) ui.updateShuffleBtn();
                }
                state.queue = [...songs];
                if (options && options.clearUserQueue) {
                    state.userQueue = [];
                }
                state.idx = index;
                state.queueContextName = String(contextName || '').trim();
                state.queueVisibleLimit = 50;
                state.upNextTriggered = false;
                if (state.shuffle) {
                    generateShuffledQueue();
                } else {
                    state.shuffledOrder = [];
                    state.shufflePointer = 0;
                }
                player.playDirect(target);
                primeNextTrack();
                if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                return true;
            },
            playFromCollection: (contextKey, index) => {
                const ctx = (typeof ui !== 'undefined' && ui.getCollectionContext)
                    ? ui.getCollectionContext(contextKey)
                    : null;
                if (!ctx || !Array.isArray(ctx.songs) || ctx.songs.length === 0) return false;
                return player.playCollection(ctx.songs, index, ctx.name || '', { explicitTrack: true });
            },
            playFromQueue: (section, index) => {
                index = Number(index);
                if (!Number.isInteger(index) || index < 0) return false;
                if (section === 'manual') {
                    const target = Array.isArray(state.userQueue) ? state.userQueue[index] : null;
                    if (!target) return false;
                    if (isOfflineBlockedTrack(target)) {
                        notifyOfflineBlockedTrack(target);
                        return false;
                    }
                    state.userQueue.splice(0, index + 1);
                    state.upNextTriggered = false;
                    player.playDirect(target);
                    primeNextTrack();
                    persist.save();
                    if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                    return true;
                }
                if (section === 'auto') {
                    if (!Array.isArray(state.queue) || state.queue.length === 0) return false;
                    let target = null;
                    if (state.shuffle) {
                        if (!state.shuffledOrder || state.shuffledOrder.length !== state.queue.length) {
                            generateShuffledQueue();
                        }
                        const targetPointer = state.shufflePointer + 1 + index;
                        if (targetPointer < 0 || targetPointer >= state.shuffledOrder.length) return false;
                        const targetQueueIdx = state.shuffledOrder[targetPointer];
                        target = state.queue[targetQueueIdx];
                        if (!target) return false;
                        if (isOfflineBlockedTrack(target)) {
                            notifyOfflineBlockedTrack(target);
                            return false;
                        }
                        state.userQueue = [];
                        state.shufflePointer = targetPointer;
                        state.idx = targetQueueIdx;
                    } else {
                        const targetQueueIdx = state.idx + 1 + index;
                        target = state.queue[targetQueueIdx];
                        if (!target) return false;
                        if (isOfflineBlockedTrack(target)) {
                            notifyOfflineBlockedTrack(target);
                            return false;
                        }
                        state.userQueue = [];
                        state.idx = targetQueueIdx;
                    }
                    state.upNextTriggered = false;
                    player.playDirect(target);
                    primeNextTrack();
                    persist.save();
                    if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                    return true;
                }
                return false;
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
                } else if (section === 'autoplay') {
                    const buffer = getAutoplayQueue();
                    if (index >= 0 && index < buffer.length) {
                        const [removed] = buffer.splice(index, 1);
                        if (removed && state.nextTrackPreloadId === (removed.id || removed.saavn_id)) {
                            state.nextTrackPreloadId = null;
                        }
                        if (index === 0) primeNextTrack();
                    }
                }
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
            },
            promoteAutoplayToQueue: (index) => {
                const safeIdx = Number(index);
                const buffer = getAutoplayQueue();
                if (!Number.isInteger(safeIdx) || safeIdx < 0 || safeIdx >= buffer.length) return;
                const [song] = buffer.splice(safeIdx, 1);
                if (!song) return;
                state.userQueue.push(song);
                if (typeof recommendationEvents !== 'undefined' && recommendationEvents.record) {
                    recommendationEvents.record('queue_add', song, { context: { source: 'autoplay' } });
                }
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui && ui.showToast) ui.showToast(`Added "${song.name || song.title || 'Song'}" to queue`);
            },
            playAutoplayTrack: (index) => {
                promoteAndPlayAutoplayTrack(Number(index));
            },
            triggerUpNextHandoff: () => {
                // Desktop Next button entry point. It used to bail out unless `state.nextTrack` was
                // truthy, but nothing in the app ever sets that field, so Next silently did nothing.
                player.next();
            },
            isPlaybackActive: () => {
                const audioPlaying = Boolean(audio && !audio.paused && !audio.ended);
                const hasActiveAutoplay = activeAutoplayRequestId === playRequestId;
                return Boolean(
                    state.playing
                    || state.loading
                    || audioPlaying
                    || isPlaybackPending
                    || isAudioRecoveryPending
                    || hasActiveAutoplay
                );
            },
            triggerQueueEndAutoplay: async () => {
                if (!isAutoplayEnabled() || isOfflineNow()) {
                    pauseCleanlyAtQueueEnd();
                    return;
                }
                if (getAutoplayQueue().length > 0) {
                    promoteAndPlayAutoplayTrack(0);
                    return;
                }
                const requestId = playRequestId;
                if (autoplayTriggerPromise && autoplayTriggerRequestId === requestId) {
                    return autoplayTriggerPromise;
                }
                const triggerTask = (async () => {
                    if (autoplayPrefetchPromise && autoplayPrefetchRequestId === requestId) {
                        try {
                            await autoplayPrefetchPromise;
                        } catch (_) {}
                        if (requestId !== playRequestId) return;
                        if (!isAutoplayEnabled() || isOfflineNow()) {
                            pauseCleanlyAtQueueEnd();
                            return;
                        }
                        if (getAutoplayQueue().length > 0) {
                            promoteAndPlayAutoplayTrack(0);
                            return;
                        }
                    }

                    const token = ++activeAutoplayToken;
                    activeAutoplayRequestId = requestId;
                    try {
                        const prevQueueLen = (state.queue || []).length;
                        let success = false;
                        if (typeof homeView !== 'undefined' && typeof homeView.fetchAutoplayCandidates === 'function') {
                            const candidates = await homeView.fetchAutoplayCandidates({
                                seedTrack: state.currentTrack,
                                limit: 8,
                                silent: false
                            });
                            if (requestId !== playRequestId) return;
                            if (isAutoplayEnabled() && !isOfflineNow() && Array.isArray(candidates) && candidates.length > 0) {
                                const buffer = getAutoplayQueue();
                                const existingIds = new Set(buffer.map((t) => String(t?.id || t?.saavn_id || '')).filter(Boolean));
                                for (const candidate of candidates) {
                                    const cid = String(candidate?.id || candidate?.saavn_id || '');
                                    if (!cid || existingIds.has(cid)) continue;
                                    existingIds.add(cid);
                                    buffer.push(candidate);
                                }
                                if (ui && ui.renderQueue) ui.renderQueue();
                                success = buffer.length > 0;
                            }
                        } else if (typeof homeView !== 'undefined' && typeof homeView.autoplayNextIntelligentTracks === 'function') {
                            success = await homeView.autoplayNextIntelligentTracks();
                            if (requestId !== playRequestId) return;
                        }

                        if (!isAutoplayEnabled() || isOfflineNow()) {
                            pauseCleanlyAtQueueEnd();
                            return;
                        }

                        if (getAutoplayQueue().length > 0) {
                            promoteAndPlayAutoplayTrack(0);
                        } else if (success && (state.queue || []).length > prevQueueLen && state.idx + 1 < state.queue.length) {
                            state.idx = state.idx + 1;
                            player.playDirect(state.queue[state.idx]);
                        } else {
                            pauseCleanlyAtQueueEnd();
                        }
                    } catch (err) {
                        console.warn('[DTunes] Queue-end autoplay failed:', err);
                        if (requestId === playRequestId) {
                            pauseCleanlyAtQueueEnd();
                        }
                    } finally {
                        if (token === activeAutoplayToken) {
                            activeAutoplayRequestId = -1;
                        }
                        if (autoplayTriggerPromise === triggerTask) {
                            autoplayTriggerPromise = null;
                            autoplayTriggerRequestId = -1;
                        }
                    }
                })();
                autoplayTriggerPromise = triggerTask;
                autoplayTriggerRequestId = requestId;
                return triggerTask;
            },
            smoothGlideToStart: () => {
                audio.currentTime = 0;
            },

            playDirect: async (track, options = {}) => {
                if (!track) return;
                if (isOfflineBlockedTrack(track)) {
                    notifyOfflineBlockedTrack(track);
                    return;
                }
                if (typeof persist !== 'undefined' && typeof persist.cancelHydration === 'function') {
                    persist.cancelHydration();
                }
                const currentRequestId = ++playRequestId;
                playbackCoordinator.requestId = currentRequestId;
                playbackCoordinator.owner = 'startup';
                playbackCoordinator.phase = 'starting';
                playbackCoordinator.deferredErrorForRequestId = -1;
                cancelPendingDeferredSeek();
                clearOnlineStallWatchdog();
                state.pendingResumeTime = null;
                const isAutoSkip = isAutoSkippingMissingUrl || Boolean(options && options._autoSkip);
                isAutoSkippingMissingUrl = false;
                if (!isAutoSkip) {
                    consecutiveMissingUrlSkips = 0;
                }
                const startTime = Number.isFinite(options?.startTime) && options.startTime > 0 ? options.startTime : 0;

                recommendationEvents.maybeRecordSkip();
                isPlaybackPending = true;
                if (Array.isArray(state.autoplayQueue) && state.autoplayQueue.length > 0) {
                    const playingId = String(track.id || track.saavn_id || '');
                    if (playingId) {
                        state.autoplayQueue = state.autoplayQueue.filter((t) => String(t?.id || t?.saavn_id || '') !== playingId);
                    }
                }
                
                state.upNextTriggered = false;
                state.loading = true;
                state.loaded = false;
                state.currentTrack = { ...track };
                if (startTime > 0) {
                    const dur = Number(track?.duration) || 0;
                    const clampedPreview = dur > 0 ? Math.min(startTime, dur) : startTime;
                    currentProgress = dur > 0 ? clampedPreview / dur : 0;
                    const seekBarEl = document.getElementById('seek-bar');
                    if (seekBarEl) {
                        seekBarEl.max = dur > 0 ? dur : Math.max(100, clampedPreview);
                        seekBarEl.value = clampedPreview;
                    }
                    const currTimeEl = document.getElementById('seek-current-time');
                    const durTimeEl = document.getElementById('seek-duration-time');
                    if (currTimeEl && typeof utils !== 'undefined' && typeof utils.formatTime === 'function') {
                        currTimeEl.textContent = utils.formatTime(clampedPreview);
                    }
                    if (durTimeEl && typeof utils !== 'undefined' && typeof utils.formatTime === 'function') {
                        durTimeEl.textContent = dur > 0 ? utils.formatTime(dur) : '0:00';
                    }
                } else {
                    resetSeekbarAndTimes(track);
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
                    audio.crossOrigin = 'anonymous';
                    audio.preload = 'auto';
                    audio.src = urlToPlay;
                    audio.load();
                    if (startTime > 0) {
                        attachDeferredSeek(startTime, currentRequestId);
                    }

                    state.loaded = true;
                    ui.enableControls();
                    audio.loop = (state.repeat === 2);

                    try {
                        await audio.play();
                    } catch (playErr) {
                        if (currentRequestId !== playRequestId) {
                            if (playbackCoordinator.requestId === currentRequestId) {
                                playbackCoordinator.phase = 'aborted';
                                playbackCoordinator.owner = null;
                            }
                            return false;
                        }
                        if (isNonRetryablePlayError(playErr)) {
                            if (playbackCoordinator.requestId === currentRequestId) {
                                playbackCoordinator.phase = playErr?.name === 'AbortError' ? 'aborted' : 'failed';
                                playbackCoordinator.owner = null;
                            }
                            throw playErr;
                        }
                        const recovered = await runUnifiedPlaybackRecovery({
                            reason: 'startup-fallback',
                            resumeTimeOverride: startTime > 0 ? startTime : null,
                            skipInitialDelay: true,
                            fromStartup: true,
                            initialUrlOverride: urlToPlay,
                            trackOverride: state.currentTrack || track,
                            requestIdOverride: currentRequestId
                        });
                        if (currentRequestId !== playRequestId) return false;
                        if (recovered) {
                            return true;
                        }
                        throw playErr;
                    }
                    if (currentRequestId !== playRequestId) return false;

                    finalizeSuccessfulPlayback(currentRequestId, state.currentTrack || track);
                    return true;
                };

                try {
                    syncOfflineBlobPins();
                    // Offline copies play instantly and need no network round-trip
                    if (isTrackAvailableOffline(track)) {
                        const offlineUrl = await resolveOfflineTrackUrl(track);
                        if (currentRequestId !== playRequestId) return;
                        if (offlineUrl) {
                            let hydratedImg = state.currentTrack?.img || track.img || '';
                            if (!String(hydratedImg).startsWith('dtunes-media://art/')) {
                                const store = (typeof offlineStore !== 'undefined' && offlineStore) || (typeof window !== 'undefined' && window.offlineStore) || null;
                                if (store && typeof store.getArtworkUrl === 'function') {
                                    const cachedArt = await store.getArtworkUrl(track).catch(() => null);
                                    if (currentRequestId !== playRequestId) return;
                                    if (cachedArt) hydratedImg = cachedArt;
                                }
                            }
                            state.currentTrack = { ...state.currentTrack, url: offlineUrl, img: hydratedImg, isOffline: true };
                            await setupAndStartPlayback(offlineUrl);
                            return;
                        }
                    }
                    const hasStreamUrl = Boolean(track.url && (jiosaavnAPI.isStreamingUrl(track.url) || track.url.startsWith('http') || String(track.url).startsWith('dtunes-media://')));
                    if (hasStreamUrl) {
                        // Instant playback with known streaming URL
                        await setupAndStartPlayback(track.url);
                        // Refresh details asynchronously in background for 320kbps upgrade and accurate lyrics (online only)
                        if (!track.isOffline && !String(track.url).startsWith('dtunes-media://') && !String(track.url).startsWith('blob:') && !isOfflineNow()) {
                            jiosaavnAPI.getSong(track.id).then((freshDetails) => {
                                if (currentRequestId === playRequestId && freshDetails) {
                                    const prev = state.currentTrack || {};
                                    const prevTitle = prev.name || prev.title || '';
                                    const nextTitle = freshDetails.name || freshDetails.title || prevTitle;
                                    const prevArtist = prev.artist || '';
                                    const nextArtist = freshDetails.artist || prevArtist;
                                    const sameMetadata = freshDetails.img === prev.img && nextTitle === prevTitle && nextArtist === prevArtist;
                                    state.currentTrack = { ...prev, ...freshDetails };
                                    if (!sameMetadata) {
                                        ui.updateMetadata(state.currentTrack);
                                        if (typeof lyricsManager !== 'undefined') lyricsManager.fetchLyricsForTrack(state.currentTrack);
                                    } else if (typeof ui !== 'undefined' && typeof ui.syncQualityBadges === 'function') {
                                        ui.syncQualityBadges(state.currentTrack);
                                    }
                                }
                            }).catch(() => {});
                        }
                    } else {
                        // URL not in memory; fetch before playing
                        let freshDetails = await jiosaavnAPI.getSong(track.id);
                        if (currentRequestId !== playRequestId) return;

                        let playUrl = freshDetails?.url || track.url;
                        if (!playUrl) {
                            const searchQuery = `${track.name || track.title || ''} ${track.artist || ''}`.trim();
                            if (searchQuery) {
                                try {
                                    const searchResults = await jiosaavnAPI.searchSongs(searchQuery, 1);
                                    if (searchResults && searchResults.length > 0 && searchResults[0].url) {
                                        freshDetails = searchResults[0];
                                        playUrl = searchResults[0].url;
                                    }
                                } catch (_) {}
                            }
                        }
                        if (!playUrl) throw new Error('No audio URL found');
                        
                        track = { ...track, ...freshDetails, url: playUrl };
                        state.currentTrack = track;
                        await setupAndStartPlayback(playUrl);
                    }
                } catch (error) {
                    if (currentRequestId === playRequestId) {
                        if (playbackCoordinator.requestId === currentRequestId && playbackCoordinator.owner === 'startup') {
                            playbackCoordinator.owner = null;
                            if (playbackCoordinator.phase === 'starting') {
                                playbackCoordinator.phase = error?.name === 'AbortError' ? 'aborted' : 'failed';
                            }
                        }
                        const isTerminalForCurrent = !isAudioRecoveryPending
                            && playbackCoordinator.requestId === currentRequestId
                            && (playbackCoordinator.phase === 'failed' || playbackCoordinator.phase === 'aborted');
                        if (isTerminalForCurrent) {
                            console.error('[DTunes] Error playing track:', error);
                            state.playing = false;
                            state.loading = false;
                            ui.setPlayerLoading(false);
                            ui.updatePlayBtn();
                        }

                        if (error && error.message === 'No audio URL found') {
                            consecutiveMissingUrlSkips += 1;
                            const hasNextInQueue = Boolean(
                                (state.userQueue && state.userQueue.length > 0)
                                || (state.queue && state.queue.length > 1 && (state.repeat === 1 || state.idx + 1 < state.queue.length || (state.shuffle && state.shuffledOrder && state.shufflePointer + 1 < state.shuffledOrder.length)))
                                || (isAutoplayEnabled() && !isOfflineNow() && getAutoplayQueue().length > 0)
                            );
                            if (hasNextInQueue && consecutiveMissingUrlSkips < MAX_MISSING_URL_SKIPS) {
                                if (typeof ui !== 'undefined' && ui.showToast) {
                                    ui.showToast(`Skipping "${track.name || track.title || 'Track'}" — audio unavailable`, 'warning', 3000);
                                }
                                isAutoSkippingMissingUrl = true;
                                try {
                                    player.next();
                                } finally {
                                    isAutoSkippingMissingUrl = false;
                                }
                            } else {
                                consecutiveMissingUrlSkips = 0;
                                if (typeof ui !== 'undefined' && ui.showToast) {
                                    ui.showToast(`Unable to play "${track.name || track.title || 'Track'}" — no audio stream available`, 'error', 3500);
                                }
                            }
                        } else if (isTerminalForCurrent && error?.name !== 'AbortError') {
                            const failedTrack = state.currentTrack || track;
                            const trackLabel = (failedTrack && (failedTrack.name || failedTrack.title)) || 'this track';
                            const errName = error?.name || '';
                            let toastConfig;
                            if (errName === 'NotAllowedError') {
                                toastConfig = {
                                    message: `Browser blocked autoplay for "${trackLabel}". Press Play to listen.`,
                                    type: 'warning',
                                    duration: 6000,
                                    actions: [
                                        { label: 'Play', primary: true, onClick: () => player.playDirect(failedTrack) }
                                    ]
                                };
                            } else if (errName === 'NotSupportedError') {
                                toastConfig = {
                                    message: `Audio format isn't supported for "${trackLabel}".`,
                                    type: 'error',
                                    duration: 6000,
                                    actions: [
                                        { label: 'Skip', primary: true, onClick: () => player.next() }
                                    ]
                                };
                            } else {
                                toastConfig = {
                                    message: `Couldn't play "${trackLabel}" — audio stream failed.`,
                                    type: 'error',
                                    duration: 6000,
                                    actions: [
                                        { label: 'Retry', primary: true, onClick: () => player.playDirect(failedTrack) },
                                        { label: 'Skip', primary: false, onClick: () => player.next() }
                                    ]
                                };
                            }
                            if (typeof ui !== 'undefined' && typeof ui.showPlaybackToast === 'function') {
                                ui.showPlaybackToast(toastConfig);
                            } else if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                                ui.showToast(toastConfig.message, toastConfig.type, toastConfig.duration);
                            }
                        }
                    }
                } finally {
                    clearTimeout(safetyTimer);
                    if (currentRequestId === playRequestId) {
                        isPlaybackPending = false;
                        if (playbackCoordinator.requestId === currentRequestId && playbackCoordinator.owner === 'startup') {
                            playbackCoordinator.owner = null;
                        }
                    }
                }
            },
            pause: () => requestPause(),
            togglePlay: () => {
                if(!state.loaded) return;
                if (typeof viz !== 'undefined') viz.start();
                if(state.playing || !audio.paused) { requestPause(); } else { requestPlay(); }
            },
            seek: (time) => {
                if (!state.loaded || !Number.isFinite(time)) return;
                const duration = (Number.isFinite(audio.duration) && audio.duration > 0)
                    ? audio.duration
                    : (Number(state.currentTrack?.duration) || 0);
                const targetTime = Math.max(0, duration > 0 ? Math.min(time, duration) : time);
                audio.currentTime = targetTime;
                syncPlayheadAndTimes(targetTime, duration, {
                    syncInputs: true,
                    forceInputSync: true
                });
                if (typeof lyricsManager !== 'undefined' && lyricsManager.syncTime) lyricsManager.syncTime(targetTime, true);
                if (typeof viz !== 'undefined') {
                    if (state.playing && !audio.paused && viz.start) viz.start();
                    else if (viz.drawStatic) viz.drawStatic();
                    else if (viz.start) viz.start();
                }
                updateMediaPosition();
            },
            next: (force = false) => {
                const isOfflineNow = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                    ? window.__dtunesIsOffline()
                    : (typeof navigator !== 'undefined' && navigator.onLine === false);

                while (state.userQueue.length > 0) {
                    const candidate = state.userQueue.shift();
                    if (!isOfflineNow || !isOfflineBlockedTrack(candidate)) {
                        player.playDirect(candidate);
                        return;
                    }
                }

                if (state.queue.length > 0) {
                    if (isOfflineNow) {
                        const target = findAdjacentQueueTarget(1, {
                            offline: true,
                            allowWrap: state.repeat === 1
                        });
                        const candidate = target ? target.track : null;
                        if (candidate && !isOfflineBlockedTrack(candidate)) {
                            if (state.shuffle) {
                                state.shufflePointer = target.shufflePointer;
                            }
                            state.idx = target.queueIdx;
                            player.playDirect(candidate);
                            return;
                        }
                    } else {
                        const target = findAdjacentQueueTarget(1, {
                            offline: false,
                            allowWrap: state.repeat === 1
                        });
                        if (target) {
                            if (state.shuffle) {
                                if (target.wrapped) {
                                    generateShuffledQueue();
                                    state.shufflePointer = 0;
                                    const nextIdx = state.shuffledOrder[0];
                                    if (nextIdx !== undefined && state.queue[nextIdx]) {
                                        state.idx = nextIdx;
                                        player.playDirect(state.queue[nextIdx]);
                                        return;
                                    }
                                } else {
                                    state.shufflePointer = target.shufflePointer;
                                }
                            }
                            state.idx = target.queueIdx;
                            player.playDirect(target.track);
                            return;
                        }

                        if (state.repeat !== 1 && isAutoplayEnabled()) {
                            if (getAutoplayQueue().length > 0) {
                                promoteAndPlayAutoplayTrack(0);
                            } else {
                                player.triggerQueueEndAutoplay();
                            }
                            return;
                        }
                    }
                }

                if (state.repeat === 0 && isAutoplayEnabled()) {
                    const buffer = getAutoplayQueue();
                    if (isOfflineNow) {
                        while (buffer.length > 0) {
                            const candidate = buffer.shift();
                            if (candidate && !isOfflineBlockedTrack(candidate)) {
                                state.queue.push(candidate);
                                const newQueueIdx = state.queue.length - 1;
                                state.idx = newQueueIdx;
                                if (state.shuffle) {
                                    if (!Array.isArray(state.shuffledOrder)) state.shuffledOrder = [];
                                    state.shuffledOrder.push(newQueueIdx);
                                    state.shufflePointer = state.shuffledOrder.length - 1;
                                }
                                player.playDirect(candidate);
                                return;
                            }
                        }
                    } else if (buffer.length > 0) {
                        promoteAndPlayAutoplayTrack(0);
                        return;
                    }
                }

                if (isAutoplayEnabled() && state.currentTrack && !isOfflineNow) {
                    player.triggerQueueEndAutoplay();
                    return;
                }

                pauseCleanlyAtQueueEnd();
                if (isOfflineNow && ui && ui.showToast) {
                    ui.showToast('No more downloaded songs in queue', 'warning');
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
                const isOfflineNow = (typeof window !== 'undefined' && typeof window.__dtunesIsOffline === 'function')
                    ? window.__dtunesIsOffline()
                    : (typeof navigator !== 'undefined' && navigator.onLine === false);
                if (isOfflineNow) {
                    const target = findAdjacentQueueTarget(-1, {
                        offline: true,
                        allowWrap: state.repeat === 1
                    });
                    const candidate = target ? target.track : null;
                    if (candidate && !isOfflineBlockedTrack(candidate)) {
                        if (state.shuffle) {
                            state.shufflePointer = target.shufflePointer;
                        }
                        state.idx = target.queueIdx;
                        player.playDirect(candidate);
                        return;
                    }
                    audio.currentTime = 0;
                    updateMediaPosition();
                    return;
                }
                const target = findAdjacentQueueTarget(-1, {
                    offline: false,
                    allowWrap: true
                });
                if (target) {
                    if (state.shuffle) {
                        state.shufflePointer = target.shufflePointer;
                    }
                    state.idx = target.queueIdx;
                    player.playDirect(target.track);
                    return;
                }
                audio.currentTime = 0;
                updateMediaPosition();
            },
            _lastNonZeroVolume: 0.8,
            setVolume: (val) => {
                const parsed = Number(val);
                if (!Number.isFinite(parsed)) return;
                const clamped = Math.max(0, Math.min(1, parsed));
                if (clamped > 0) player._lastNonZeroVolume = clamped;
                audio.volume = clamped;
                try {
                    localStorage.setItem('dtunes_volume', String(clamped));
                } catch (_) {}
                if (typeof window !== 'undefined' && typeof window.updateVolumeUI === 'function') {
                    window.updateVolumeUI(clamped);
                }
            },
            toggleMute: () => {
                const activeVol = (typeof window !== 'undefined' && Number.isFinite(window.dtunesVolume))
                    ? window.dtunesVolume
                    : (typeof audio !== 'undefined' && Number.isFinite(audio.volume) ? audio.volume : 1);
                if (activeVol > 0) {
                    player._lastNonZeroVolume = activeVol;
                    player.setVolume(0);
                } else {
                    const restore = (Number.isFinite(player._lastNonZeroVolume) && player._lastNonZeroVolume > 0)
                        ? player._lastNonZeroVolume
                        : 0.8;
                    player.setVolume(restore);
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
                if (state.repeat === 0) primeNextTrack();
                persist.save(); 
            },
            likeSong: (songId = null) => {
                let songToLike = null;
                if (songId === null || songId === undefined || songId === '') {
                    if (!state.currentTrack) return;
                    songId = state.currentTrack.id;
                    songToLike = state.currentTrack;
                } else {
                    const targetId = String(songId);
                    songToLike = (state.currentTrack && String(state.currentTrack.id) === targetId) ? state.currentTrack :
                                 state.queue.find(s => String(s.id) === targetId) ||
                                 state.userQueue.find(s => String(s.id) === targetId) ||
                                 state.playHistory.find(s => String(s.id) === targetId);
                    if (!songToLike && songStore.getByTrackId) {
                        songToLike = songStore.getByTrackId(songId) || null;
                    }
                    if (!songToLike && songStore.songs) {
                        for (let s of songStore.songs.values()) {
                            if (String(s.id) === targetId) { songToLike = s; break; }
                        }
                    }
                }

                const normalizedId = String(songId);
                const idx = state.likedIds.findIndex(item => String(typeof item === 'object' && item !== null ? item.id : item) === normalizedId);
                const nextLiked = idx === -1;
                if (idx === -1) {
                    state.likedIds.push(songToLike || songId);
                    if (state._likedIdSet instanceof Set && state._likedIdsRef === state.likedIds) {
                        state._likedIdSet.add(normalizedId);
                        state._likedIdsLen = state.likedIds.length;
                    }
                    recommendationEvents.record('like', songToLike || { id: songId }, { context: { source: 'manual' } });
                } else {
                    state.likedIds.splice(idx, 1);
                    if (state._likedIdSet instanceof Set && state._likedIdsRef === state.likedIds) {
                        state._likedIdSet.delete(normalizedId);
                        state._likedIdsLen = state.likedIds.length;
                    }
                    recommendationEvents.record('unlike', songToLike || { id: songId }, { context: { source: 'manual' } });
                }

                localStorage.setItem('likedIds', JSON.stringify(state.likedIds));
                cloudLibrary.setLiked(songToLike || { id: songId }, nextLiked);
                if (typeof window !== 'undefined' && window.collectionOffline && typeof window.collectionOffline.syncPinnedPlaylist === 'function') {
                    const hydrateFn = (typeof hydrateLikedSongsForOffline === 'function' && hydrateLikedSongsForOffline)
                        || (typeof window.hydrateLikedSongsForOffline === 'function' && window.hydrateLikedSongsForOffline)
                        || null;
                    if (hydrateFn) {
                        hydrateFn()
                            .then((likedSongs) => window.collectionOffline.syncPinnedPlaylist('Liked Songs', likedSongs))
                            .catch(() => {});
                    } else {
                        const likedSongs = state.likedIds.filter((item) => item && typeof item === 'object');
                        window.collectionOffline.syncPinnedPlaylist('Liked Songs', likedSongs).catch(() => {});
                    }
                }
                // Liking always adds to Library Songs; unliking does not remove from library.
                let addedToLibrary = false;
                if (nextLiked && !player.isInLibrary(songId)) {
                    state.libraryIds.push(songToLike || songId);
                    localStorage.setItem('libraryIds', JSON.stringify(state.libraryIds));
                    cloudLibrary.setLibrary(songToLike || { id: songId }, true);
                    addedToLibrary = true;
                }
                if (state.currentTrack && String(state.currentTrack.id) === normalizedId) ui.updateMetadata(state.currentTrack);
                if (typeof ui !== 'undefined' && typeof ui.syncTrackLikeButtons === 'function') {
                    ui.syncTrackLikeButtons(songId, nextLiked);
                }
                if (typeof ui !== 'undefined' && typeof ui.scheduleLibraryRender === 'function') {
                    ui.scheduleLibraryRender({ playlists: true, libraryLists: true });
                } else {
                    if (addedToLibrary && typeof ui !== 'undefined' && typeof ui.renderLibraryLists === 'function') {
                        ui.renderLibraryLists();
                    }
                    if (typeof ui !== 'undefined' && typeof ui.renderPlaylists === 'function') {
                        ui.renderPlaylists();
                    }
                }
                const plView = document.getElementById('view-playlist');
                const plTitle = document.getElementById('playlist-view-title');
                if (plView && !plView.classList.contains('hidden') && plTitle && plTitle.textContent === 'Liked Songs') { ui.openPlaylist('Liked Songs'); }
            },
            toggleLike: (songId = null) => { player.likeSong(songId); },
            isLiked: (songId) => {
                if (songId === null || songId === undefined || songId === '') return false;
                const arr = Array.isArray(state.likedIds) ? state.likedIds : [];
                let set = state._likedIdSet;
                if (!(set instanceof Set) || state._likedIdsRef !== arr || state._likedIdsLen !== arr.length) {
                    set = new Set();
                    for (let i = 0; i < arr.length; i++) {
                        const item = arr[i];
                        if (item === null || item === undefined || item === '') continue;
                        const raw = (typeof item === 'object') ? item.id : item;
                        if (raw !== null && raw !== undefined && raw !== '') {
                            set.add(String(raw));
                        }
                    }
                    state._likedIdSet = set;
                    state._likedIdsRef = arr;
                    state._likedIdsLen = arr.length;
                }
                return set.has(String(songId));
            },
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
                    if (Array.isArray(state.autoplayQueue) && state.autoplayQueue.length > 0) {
                        state.autoplayQueue = state.autoplayQueue.filter((t) => String(t?.id || t?.saavn_id || '') !== String(sId));
                        if (ui && ui.renderQueue) ui.renderQueue();
                    }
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
                let songs = [];
                if (name === 'Liked Songs') {
                    const loaded = [];
                    for (let i = 0; i < state.likedIds.length; i++) {
                        if (typeof state.likedIds[i] === 'string') {
                            const fetched = await jiosaavnAPI.getSong(state.likedIds[i]);
                            if (fetched) { loaded.push(fetched); state.likedIds[i] = fetched; }
                        } else { loaded.push(state.likedIds[i]); }
                    }
                    songs = loaded;
                } else {
                    songs = state.playlists[name] || [];
                }
                if (songs.length === 0) { if (ui.showToast) ui.showToast('No tracks in playlist to add', 'error'); return; }
                state.userQueue.unshift(...songs);
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui.showToast) ui.showToast(`Added ${songs.length} tracks to play next`);
            },
            addPlaylistToQueue: async (name) => {
                let songs = [];
                if (name === 'Liked Songs') {
                    const loaded = [];
                    for (let i = 0; i < state.likedIds.length; i++) {
                        if (typeof state.likedIds[i] === 'string') {
                            const fetched = await jiosaavnAPI.getSong(state.likedIds[i]);
                            if (fetched) { loaded.push(fetched); state.likedIds[i] = fetched; }
                        } else { loaded.push(state.likedIds[i]); }
                    }
                    songs = loaded;
                } else {
                    songs = state.playlists[name] || [];
                }
                if (songs.length === 0) { if (ui.showToast) ui.showToast('No tracks in playlist to add', 'error'); return; }
                state.userQueue.push(...songs);
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (ui.showToast) ui.showToast(`Added ${songs.length} tracks to queue`);
            },
            addAlbumNext: async (albumId) => {
                const resolveLocal = async () => {
                    const facade = typeof window !== 'undefined' ? window.offlineMedia : null;
                    if (!facade || typeof facade.resolveAlbum !== 'function') return [];
                    const resolved = await facade.resolveAlbum(albumId, { savedAlbums: state.savedAlbums });
                    return Array.isArray(resolved?.songs) ? resolved.songs : [];
                };
                try {
                    let songs = [];
                    if (typeof isOfflineNow === 'function' && isOfflineNow()) {
                        songs = await resolveLocal();
                    } else {
                        const data = typeof jiosaavnAPI.fetchCatalog === 'function'
                            ? await jiosaavnAPI.fetchCatalog(`/albums?id=${encodeURIComponent(albumId)}`)
                            : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/albums?id=${encodeURIComponent(albumId)}`);
                        songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                    }
                    if (songs.length === 0) {
                        if (ui.showToast) ui.showToast(
                            (typeof isOfflineNow === 'function' && isOfflineNow())
                                ? 'No downloaded tracks available offline for this album'
                                : 'No album songs found',
                            'error'
                        );
                        return;
                    }
                    state.userQueue.unshift(...songs);
                    ui.renderQueue();
                    primeNextTrack();
                    persist.save();
                    if (ui.showToast) ui.showToast(`Added ${songs.length} album tracks to play next`);
                } catch (e) {
                    const localSongs = await resolveLocal().catch(() => []);
                    if (localSongs.length > 0) {
                        state.userQueue.unshift(...localSongs);
                        ui.renderQueue();
                        primeNextTrack();
                        persist.save();
                        if (ui.showToast) ui.showToast(`Added ${localSongs.length} album tracks to play next`);
                        return;
                    }
                    if (ui.showToast) ui.showToast('Failed to load album tracks', 'error');
                }
            },
            addAlbumToQueue: async (albumId) => {
                const resolveLocal = async () => {
                    const facade = typeof window !== 'undefined' ? window.offlineMedia : null;
                    if (!facade || typeof facade.resolveAlbum !== 'function') return [];
                    const resolved = await facade.resolveAlbum(albumId, { savedAlbums: state.savedAlbums });
                    return Array.isArray(resolved?.songs) ? resolved.songs : [];
                };
                try {
                    let songs = [];
                    if (typeof isOfflineNow === 'function' && isOfflineNow()) {
                        songs = await resolveLocal();
                    } else {
                        const data = typeof jiosaavnAPI.fetchCatalog === 'function'
                            ? await jiosaavnAPI.fetchCatalog(`/albums?id=${encodeURIComponent(albumId)}`)
                            : await jiosaavnAPI.fetchWithRetry(`${JIOSAAVN_API}/albums?id=${encodeURIComponent(albumId)}`);
                        songs = (data.data?.songs || []).map(jiosaavnAPI.normalizeSong).filter(Boolean);
                    }
                    if (songs.length === 0) {
                        if (ui.showToast) ui.showToast(
                            (typeof isOfflineNow === 'function' && isOfflineNow())
                                ? 'No downloaded tracks available offline for this album'
                                : 'No album songs found',
                            'error'
                        );
                        return;
                    }
                    state.userQueue.push(...songs);
                    ui.renderQueue();
                    primeNextTrack();
                    persist.save();
                    if (ui.showToast) ui.showToast(`Added ${songs.length} album tracks to queue`);
                } catch (e) {
                    const localSongs = await resolveLocal().catch(() => []);
                    if (localSongs.length > 0) {
                        state.userQueue.push(...localSongs);
                        ui.renderQueue();
                        primeNextTrack();
                        persist.save();
                        if (ui.showToast) ui.showToast(`Added ${localSongs.length} album tracks to queue`);
                        return;
                    }
                    if (ui.showToast) ui.showToast('Failed to load album tracks', 'error');
                }
            },
            triggerQueueAutoplay: async (count = 8) => {
                if (!isAutoplayEnabled() || isOfflineNow()) return false;
                if (typeof homeView !== 'undefined' && typeof homeView.autoplayNextIntelligentTracks === 'function') {
                    const ok = await homeView.autoplayNextIntelligentTracks({ limit: count, silent: false });
                    if (ok) primeNextTrack();
                    return ok;
                }
                if (window.ui?.showToast) ui.showToast("Could not find autoplay tracks", "error");
                return false;
            },
            clearQueue: () => {
                if (!state.userQueue || state.userQueue.length === 0) return;
                const previousQueue = [...state.userQueue];
                const removedCount = previousQueue.length;
                state.userQueue = [];
                state.upNextTriggered = false;
                document.getElementById('queue-wrapper')?.classList.remove('preview-expanded', 'track-swap-out');
                ui.renderQueue();
                primeNextTrack();
                persist.save();
                if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                if (typeof ui !== 'undefined' && typeof ui.showUndoToast === 'function') {
                    ui.showUndoToast({
                        message: `Cleared ${removedCount} queued track${removedCount === 1 ? '' : 's'}`,
                        duration: 6000,
                        onUndo: () => {
                            state.userQueue = [...previousQueue, ...(state.userQueue || [])];
                            ui.renderQueue();
                            primeNextTrack();
                            persist.save();
                            if (typeof desktop !== 'undefined' && desktop.sendMediaState) desktop.sendMediaState();
                            if (typeof ui.showToast === 'function') ui.showToast('Restored queued tracks', 'success');
                        }
                    });
                } else if (typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast('Cleared queued tracks');
                }
            },
            clearHistory: () => {
                if (!state.playHistory || state.playHistory.length === 0) return;
                const previousHistory = [...state.playHistory];
                state.playHistory = [];
                localStorage.setItem('playHistory', JSON.stringify([]));
                ui.renderHistory();
                if (ui.renderLibraryLists) ui.renderLibraryLists();
                persist.save();
                if (typeof ui !== 'undefined' && typeof ui.showUndoToast === 'function') {
                    ui.showUndoToast({
                        message: 'Cleared listening history',
                        duration: 6000,
                        onUndo: () => {
                            state.playHistory = [...previousHistory];
                            localStorage.setItem('playHistory', JSON.stringify(state.playHistory));
                            ui.renderHistory();
                            if (ui.renderLibraryLists) ui.renderLibraryLists();
                            persist.save();
                            if (typeof ui.showToast === 'function') ui.showToast('Restored listening history', 'success');
                        }
                    });
                } else if (typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast('Cleared listening history');
                }
            },
            generateShuffledQueue,
            getUpcomingTrack,
            getPreviousTrack,
            showSimilarSongs: async () => {
                if (!state.currentTrack || !window.recommendationClient) return;
                const songs = await window.recommendationClient.fetchPlaylist('similar', { songId: state.currentTrack.id, limit: 25 });
                if (songs.length === 0) {
                    if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                        ui.showToast('No similar songs found yet. Please try again in a moment.', 'info', 3500);
                    }
                    return;
                }
                const tagged = songs.map(song => ({ ...song, source: 'recommendation', playlistType: 'similar' }));
                state.queue = tagged; state.userQueue = []; state.idx = 0; state.queueContextName = 'Similar Songs';
                if (state.shuffle) generateShuffledQueue();
                ui.openGeneratedPlaylist('Similar Songs', tagged);
            },
            startRadioFromCurrent: async () => {
                if (!state.currentTrack || !window.recommendationClient) return;
                const artist = (state.currentTrack.artist || '').split(',')[0].trim();
                const songs = await window.recommendationClient.fetchPlaylist('artist-radio', { artist, limit: 25 });
                if (songs.length === 0) {
                    if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                        ui.showToast('No radio songs found for this artist yet. Please try again in a moment.', 'info', 3500);
                    }
                    return;
                }
                const tagged = songs.map(song => ({ ...song, source: 'recommendation', playlistType: 'artist-radio' }));
                state.queue = tagged; state.userQueue = []; state.idx = 0; state.queueContextName = `${artist} Radio`;
                if (state.shuffle) generateShuffledQueue();
                ui.openGeneratedPlaylist(`${artist} Radio`, tagged);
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
            // Only update play state if the user explicitly requested a pause,
            // or if the playback naturally ended, or if the page is visible.
            if (state.userPaused || audio.ended || document.visibilityState !== 'hidden') {
                state.playing = false;
                state.wasPlayingBeforeHidden = false;
            }
            if (window.listeningSession) listeningSession.setPlaying(false);
            if (!isPlaybackPending && !isAudioRecoveryPending) {
                state.loading = false;
                ui.setPlayerLoading(false);
            }
            ui.updatePlayBtn();
            if (document.visibilityState !== 'hidden') {
                persist.save();
            }
            if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
            if (typeof viz !== 'undefined' && viz.start) viz.start();
        });

        audio.addEventListener('playing', () => {
            clearOnlineStallWatchdog();
            state._audioRetryCount = 0;
            state.loading = false;
            ui.setPlayerLoading(false);
            if (typeof viz !== 'undefined' && viz.start) viz.start();
        });

        audio.addEventListener('ended', () => {
            clearOnlineStallWatchdog();
        });

        let stallCheckTimer = null;
        ['loadstart', 'waiting', 'stalled'].forEach((eventName) => {
            audio.addEventListener(eventName, () => {
                if (!state.currentTrack) return;
                state.loading = true;
                ui.setPlayerLoading(true);

                if (eventName === 'waiting' || eventName === 'stalled') {
                    if (stallCheckTimer) clearTimeout(stallCheckTimer);
                    stallCheckTimer = setTimeout(() => {
                        stallCheckTimer = null;
                        if (!state.playing || !state.currentTrack) return;
                        const isOffline = isOfflineNow();
                        const isDownloaded = isTrackAvailableOffline(state.currentTrack);
                        if (isOffline && !isDownloaded) {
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

                    const stallReqId = playRequestId;
                    const stalledAtTime = Math.max(0, audio.currentTime || 0);
                    clearOnlineStallWatchdog();
                    onlineStallWatchdogTimer = setTimeout(() => {
                        onlineStallWatchdogTimer = null;
                        if (stallReqId !== playRequestId || !state.playing || state.userPaused || !state.currentTrack) return;
                        if (audio.paused || audio.ended || isOfflineNow() || isAudioRecoveryPending || isPlaybackPending || isCoordinatorBusyForCurrentRequest()) return;
                        const currentPos = Math.max(0, audio.currentTime || 0);
                        if (Math.abs(currentPos - stalledAtTime) < 0.25) {
                            runUnifiedPlaybackRecovery({
                                reason: 'online-stall',
                                resumeTimeOverride: currentPos,
                                skipInitialDelay: true
                            });
                        }
                    }, ONLINE_STALL_TIMEOUT_MS);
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
                    const resumed = await runUnifiedPlaybackRecovery({
                        reason: 'network-restored',
                        resumeTimeOverride: resumePos,
                        skipInitialDelay: true
                    });
                    if (resumed) {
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

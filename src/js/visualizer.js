        // ============================================
        // VISUALIZER & AUDIO ENGINE
        // ============================================
        let audioContext, analyser, source, deckGainNode, intermixBusGain, preAmpGain, masterLimiter, eqFilters = {}, isAudioContextInitialized = false;
        let mobileIntermixCtx = null, mobileIntermixInput = null, mobileIntermixPreAmp = null, mobileIntermixEqFilters = {}, mobileIntermixLimiter = null, mobileIntermixVolGain = null;
        let analyserData = null;
        let smoothedLow = 0, smoothedMid = 0, currentProgress = 0, time = 0, hoverIntensity = 0; let visualizerCtx;
        let vizCanvas = null, vizSeekTrack = null, lastClipProgress = -1;
        let resizeCanvas = () => {};

        const applyEqualizerToChain = (ctx, filtersMap, preAmpNode) => {
            if (!ctx || !filtersMap) return 0;
            const now = ctx.currentTime;
            let maxPositiveGain = 0;
            let positiveGainSum = 0;

            EQ_BANDS.forEach((band) => {
                const val = Number(state.equalizer[band.key] || 0);
                if (val > 0) {
                    if (val > maxPositiveGain) maxPositiveGain = val;
                    positiveGainSum += val;
                }
                if (filtersMap[band.key]) {
                    // Smooth exponential transition prevents zipper noise and pops
                    filtersMap[band.key].gain.setTargetAtTime(val, now, 0.02);
                }
            });

            // Dynamic Headroom Staging:
            // When boosting bass (e.g. +6dB to +12dB), automatically trim pre-amp gain
            // so signal peaks never exceed 0dBFS before hitting the limiter.
            let targetPreAmpDb = 0;
            if (maxPositiveGain > 0) {
                targetPreAmpDb = -(maxPositiveGain * 0.7 + (positiveGainSum - maxPositiveGain) * 0.12);
                targetPreAmpDb = Math.max(-12, Math.min(0, targetPreAmpDb));
            }

            if (preAmpNode) {
                const linearPreAmp = Math.pow(10, targetPreAmpDb / 20);
                preAmpNode.gain.setTargetAtTime(linearPreAmp, now, 0.02);
            }
            return targetPreAmpDb;
        };

        const applyEqualizer = () => {
            let targetPreAmpDb = 0;
            if (isAudioContextInitialized && audioContext) {
                targetPreAmpDb = applyEqualizerToChain(audioContext, eqFilters, preAmpGain);
            }
            if (mobileIntermixCtx) {
                targetPreAmpDb = applyEqualizerToChain(mobileIntermixCtx, mobileIntermixEqFilters, mobileIntermixPreAmp);
            }
            if (ui && typeof ui.updateEqualizerMonitoring === 'function') {
                ui.updateEqualizerMonitoring(targetPreAmpDb);
            }
        };

        function ensureMobileIntermixBus() {
            if (mobileIntermixCtx) {
                if (mobileIntermixCtx.state === 'suspended') {
                    mobileIntermixCtx.resume().catch(() => {});
                }
                return mobileIntermixCtx;
            }
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return null;
                mobileIntermixCtx = new AudioCtx();
                if (mobileIntermixCtx.state === 'suspended') {
                    mobileIntermixCtx.resume().catch(() => {});
                }
                mobileIntermixInput = mobileIntermixCtx.createGain();
                mobileIntermixInput.gain.setValueAtTime(1.0, mobileIntermixCtx.currentTime);

                mobileIntermixPreAmp = mobileIntermixCtx.createGain();
                mobileIntermixPreAmp.gain.setValueAtTime(1.0, mobileIntermixCtx.currentTime);
                mobileIntermixInput.connect(mobileIntermixPreAmp);

                let prev = mobileIntermixPreAmp;
                mobileIntermixEqFilters = {};
                EQ_BANDS.forEach((band) => {
                    const filter = mobileIntermixCtx.createBiquadFilter();
                    filter.type = band.type;
                    filter.frequency.setValueAtTime(band.frequency, mobileIntermixCtx.currentTime);
                    filter.Q.setValueAtTime(band.q || (band.type === 'peaking' ? 1.414 : 0.707), mobileIntermixCtx.currentTime);
                    filter.gain.setValueAtTime(Number(state.equalizer[band.key] || 0), mobileIntermixCtx.currentTime);
                    mobileIntermixEqFilters[band.key] = filter;
                    prev.connect(filter);
                    prev = filter;
                });

                mobileIntermixLimiter = mobileIntermixCtx.createDynamicsCompressor();
                mobileIntermixLimiter.threshold.setValueAtTime(-0.8, mobileIntermixCtx.currentTime);
                mobileIntermixLimiter.knee.setValueAtTime(3.0, mobileIntermixCtx.currentTime);
                mobileIntermixLimiter.ratio.setValueAtTime(20.0, mobileIntermixCtx.currentTime);
                mobileIntermixLimiter.attack.setValueAtTime(0.002, mobileIntermixCtx.currentTime);
                mobileIntermixLimiter.release.setValueAtTime(0.050, mobileIntermixCtx.currentTime);

                mobileIntermixVolGain = mobileIntermixCtx.createGain();
                mobileIntermixVolGain.gain.setValueAtTime(Math.max(0, Math.min(1, audio ? audio.volume : 1)), mobileIntermixCtx.currentTime);

                prev.connect(mobileIntermixLimiter);
                mobileIntermixLimiter.connect(mobileIntermixVolGain);
                mobileIntermixVolGain.connect(mobileIntermixCtx.destination);

                applyEqualizerToChain(mobileIntermixCtx, mobileIntermixEqFilters, mobileIntermixPreAmp);
                return mobileIntermixCtx;
            } catch (e) {
                console.warn('[DTunes] Mobile Intermix bus setup failed:', e);
                return null;
            }
        }

        function setupAudioContext() {
            if (isMobileDevice) return; // Do not attach Web Audio API on mobile as it mutes audio in background and silent mode
            if (isAudioContextInitialized) {
                if (audioContext && audioContext.state === 'suspended') {
                    audioContext.resume().catch(() => {});
                }
                return;
            }
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;
                audioContext = new AudioCtx();
                if (audioContext.state === 'suspended') {
                    audioContext.resume().catch(() => {});
                }
                
                analyser = audioContext.createAnalyser();
                analyser.fftSize = 256;
                analyser.smoothingTimeConstant = 0.8;
                
                source = audioContext.createMediaElementSource(audio);
                
                // Deck A & Intermix Bus Gains (both feed preAmpGain -> 10-Band EQ -> Limiter -> Analyser)
                deckGainNode = audioContext.createGain();
                deckGainNode.gain.setValueAtTime(1.0, audioContext.currentTime);

                intermixBusGain = audioContext.createGain();
                intermixBusGain.gain.setValueAtTime(Math.max(0, Math.min(1, audio ? audio.volume : 1)), audioContext.currentTime);

                // 1. Dynamic Headroom Pre-Amp Stage
                preAmpGain = audioContext.createGain();
                preAmpGain.gain.setValueAtTime(1.0, audioContext.currentTime);
                
                source.connect(deckGainNode);
                deckGainNode.connect(preAmpGain);
                intermixBusGain.connect(preAmpGain);
                let previousNode = preAmpGain;
                
                // 2. 10-Band Studio Equalizer Chain with musical Q
                eqFilters = {};
                EQ_BANDS.forEach((band) => {
                    const filter = audioContext.createBiquadFilter();
                    filter.type = band.type;
                    filter.frequency.setValueAtTime(band.frequency, audioContext.currentTime);
                    filter.Q.setValueAtTime(band.q || (band.type === 'peaking' ? 1.414 : 0.707), audioContext.currentTime);
                    filter.gain.setValueAtTime(Number(state.equalizer[band.key] || 0), audioContext.currentTime);
                    
                    eqFilters[band.key] = filter;
                    previousNode.connect(filter);
                    previousNode = filter;
                });
                
                // 3. Studio Mastering Peak Limiter & Anti-Clipping Dynamics Compressor
                masterLimiter = audioContext.createDynamicsCompressor();
                masterLimiter.threshold.setValueAtTime(-0.8, audioContext.currentTime);
                masterLimiter.knee.setValueAtTime(3.0, audioContext.currentTime);
                masterLimiter.ratio.setValueAtTime(20.0, audioContext.currentTime);
                masterLimiter.attack.setValueAtTime(0.002, audioContext.currentTime);
                masterLimiter.release.setValueAtTime(0.050, audioContext.currentTime);
                
                previousNode.connect(masterLimiter);
                masterLimiter.connect(analyser);
                analyser.connect(audioContext.destination);
                
                analyserData = new Uint8Array(analyser.frequencyBinCount);
                isAudioContextInitialized = true;
                
                applyEqualizer();
            } catch(e) {
                console.warn('[DTunes] AudioContext setup notice, falling back to direct audio:', e);
                isAudioContextInitialized = false;
            }
        }

        // Unified Audio Bus API for seamless EQ-integrated Intermix & Cue transitions
        window.__dtunesAudioBus = {
            ensureContext: () => {
                if (!isMobileDevice) {
                    if (!isAudioContextInitialized) setupAudioContext();
                    if (audioContext && audioContext.state === 'suspended') {
                        audioContext.resume().catch(() => {});
                    }
                    if (isAudioContextInitialized && audioContext) return audioContext;
                }
                return ensureMobileIntermixBus();
            },
            getContext: () => {
                if (isAudioContextInitialized && audioContext) return audioContext;
                return mobileIntermixCtx || null;
            },
            getDeckGain: () => (isAudioContextInitialized ? deckGainNode : null),
            getIntermixInput: () => {
                if (isAudioContextInitialized && intermixBusGain) return intermixBusGain;
                ensureMobileIntermixBus();
                return mobileIntermixInput;
            },
            isUnifiedDesktopBus: () => Boolean(isAudioContextInitialized && audioContext && deckGainNode && intermixBusGain),
            setVolume: (val) => {
                const v = Math.max(0, Math.min(1, Number(val) || 0));
                if (isAudioContextInitialized && audioContext && intermixBusGain) {
                    intermixBusGain.gain.setTargetAtTime(v, audioContext.currentTime, 0.015);
                }
                if (mobileIntermixCtx && mobileIntermixVolGain) {
                    mobileIntermixVolGain.gain.setTargetAtTime(v, mobileIntermixCtx.currentTime, 0.015);
                }
            },
        };

        // Visualizer frequency bin ranges: bins 0-4 = bass/low, bins 10-39 = mid frequencies.
        const VIZ_LOW_BINS_END = 5, VIZ_MID_BINS_START = 10, VIZ_MID_BINS_END = 40;
        const VIZ_SILENCE_THRESHOLD = 0.001;
        let isVizLoopRunning = false;
        let vizRafId = 0;

        const drawFlatLine = () => {
            const canvas = vizCanvas;
            if (!canvas || !visualizerCtx) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const width = canvas.width / dpr;
            const height = canvas.height / dpr;
            if (width <= 0 || height <= 0) return;
            const centerY = height * 0.5;
            visualizerCtx.clearRect(0, 0, width, height);
            if (vizSeekTrack && currentProgress !== lastClipProgress) {
                const progressWidth = width * currentProgress;
                canvas.style.clipPath = `inset(0 ${width - progressWidth}px 0 0)`;
                vizSeekTrack.style.clipPath = `inset(0 0 0 ${currentProgress * 100}%)`;
                lastClipProgress = currentProgress;
            }
            visualizerCtx.beginPath();
            visualizerCtx.moveTo(0, centerY);
            visualizerCtx.lineTo(width, centerY);
            visualizerCtx.lineWidth = 2;
            visualizerCtx.strokeStyle = '#fff';
            visualizerCtx.stroke();
        };

        const viz = {
            stop: () => {
                if (vizRafId) {
                    cancelAnimationFrame(vizRafId);
                    vizRafId = 0;
                }
                isVizLoopRunning = false;
            },
            drawStatic: () => {
                viz.stop();
                smoothedLow = 0;
                smoothedMid = 0;
                if (!state.loaded || document.hidden) return;
                drawFlatLine();
            },
            start: () => {
                if (document.hidden || !state.loaded) {
                    viz.stop();
                    return;
                }
                const isIntermixPlaying = Boolean(window.__dtunesIntermixActive && !window.__dtunesIntermixPaused);
                const isActuallyPlaying = Boolean(state.playing && ((!audio.paused && !audio.ended) || isIntermixPlaying));
                if (!isActuallyPlaying) {
                    viz.drawStatic();
                    return;
                }
                if (!isVizLoopRunning) {
                    isVizLoopRunning = true;
                    vizRafId = requestAnimationFrame(viz.render);
                }
            },
            render: () => {
                vizRafId = 0;
                if (!state.loaded || document.hidden) {
                    isVizLoopRunning = false;
                    return;
                }
                const canvas = vizCanvas;
                if (!canvas || !visualizerCtx) {
                    isVizLoopRunning = false;
                    return;
                }
                const isIntermixPlaying = Boolean(window.__dtunesIntermixActive && !window.__dtunesIntermixPaused);
                const isActuallyPlaying = Boolean(state.playing && ((!audio.paused && !audio.ended) || isIntermixPlaying));
                if (!isActuallyPlaying) {
                    smoothedLow = 0;
                    smoothedMid = 0;
                    drawFlatLine();
                    isVizLoopRunning = false;
                    return;
                }

                const dpr = Math.min(window.devicePixelRatio || 1, 2);
                const width = canvas.width / dpr;
                const height = canvas.height / dpr;
                const centerY = height * 0.5;
                visualizerCtx.clearRect(0, 0, width, height);

                if (vizSeekTrack && currentProgress !== lastClipProgress) {
                    const progressWidth = width * currentProgress;
                    canvas.style.clipPath = `inset(0 ${width - progressWidth}px 0 0)`;
                    vizSeekTrack.style.clipPath = `inset(0 0 0 ${currentProgress * 100}%)`;
                    lastClipProgress = currentProgress;
                }

                time += 0.05;
                let targetLow = 0, targetMid = 0;
                if (isAudioContextInitialized && analyserData) {
                    analyser.getByteFrequencyData(analyserData);
                    let sumLow = 0;
                    for (let i = 0; i < VIZ_LOW_BINS_END; i++) sumLow += analyserData[i];
                    let sumMid = 0;
                    for (let i = VIZ_MID_BINS_START; i < VIZ_MID_BINS_END; i++) sumMid += analyserData[i];
                    targetLow = sumLow / (VIZ_LOW_BINS_END * 255);
                    targetMid = sumMid / ((VIZ_MID_BINS_END - VIZ_MID_BINS_START) * 255);
                } else {
                    // Fallback motion when frequency data is unavailable (e.g., iOS restrictions).
                    targetLow = 0.2 + (0.16 * (0.5 + 0.5 * Math.sin(time * 2.8)));
                    targetMid = 0.12 + (0.09 * (0.5 + 0.5 * Math.cos(time * 3.4)));
                }

                smoothedLow += (targetLow - smoothedLow) * 0.1;
                smoothedMid += (targetMid - smoothedMid) * 0.1;

                // Hoist all loop-invariant math outside the x-loop
                const verticalScale = audio.duration > 0 ? (0.3 + 0.7 * Math.min(1, currentProgress / 0.4)) * 0.8 : 1.0;
                const activeWidth = width * currentProgress || 1;
                const invActiveWidth = 1 / activeWidth;
                const invWidth = width > 0 ? 1 / width : 0;
                const waveCount = Math.min(14, Math.max(2, activeWidth * 0.03));
                const waveBaseFreq = invWidth * waveCount * Math.PI;
                const waveFastFreq = waveBaseFreq * 2.5;
                const loudness = Math.max(0.45, audio.volume);
                const baseAmplitude = (centerY * 1.05) * Math.pow(smoothedLow, 1.7) * loudness * verticalScale;
                const detailAmplitude = (centerY * 0.34) * Math.pow(smoothedMid, 1.35) * loudness * verticalScale;
                const isHovering = state.hoverProgress >= 0;
                hoverIntensity += ((isHovering ? 1.0 : 0.0) - hoverIntensity) * 0.1;
                const hasHover = hoverIntensity > 0.01;
                const hoverX = hasHover ? (isHovering ? state.hoverProgress : state.lastHoverProgress) * width : 0;

                visualizerCtx.beginPath();
                visualizerCtx.moveTo(0, centerY);
                for (let x = 0; x <= width; x += 2) {
                    const taper = Math.sin((x * invActiveWidth) * Math.PI);
                    const baseWave = Math.sin(x * waveBaseFreq);
                    const fastWave = Math.sin(x * waveFastFreq + time);
                    let interactionFactor = 1.0;
                    if (hasHover) {
                        const dist = Math.abs(x - hoverX);
                        if (dist < 60) {
                            const norm = dist / 60;
                            interactionFactor = 1.0 - (hoverIntensity * (1.0 - norm * norm * (3 - 2 * norm)));
                        }
                    }
                    visualizerCtx.lineTo(x, centerY + (baseWave * baseAmplitude + fastWave * detailAmplitude) * taper * interactionFactor);
                }

                // Crisp two-stroke glow (replaces expensive GPU shadowBlur)
                if (smoothedLow > 0.3) {
                    visualizerCtx.lineWidth = 6;
                    visualizerCtx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
                    visualizerCtx.stroke();
                }
                visualizerCtx.lineWidth = 2;
                visualizerCtx.strokeStyle = '#fff';
                visualizerCtx.stroke();

                vizRafId = requestAnimationFrame(viz.render);
            }
        };

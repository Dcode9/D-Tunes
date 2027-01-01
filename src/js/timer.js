        // ============================================
        // SLEEP TIMER ENGINE
        // ============================================
        const sleepTimer = {
            intervalId: null,
            targetEndTime: 0,
            durationMs: 0,
            mode: 'off', // 'duration' | 'end-of-track' | 'off'
            fadeDurationMs: 10000,
            originalVolume: 1,
            isFading: false,

            start: (minutesOrMode) => {
                sleepTimer.cancel();
                if (!minutesOrMode) return;

                if (minutesOrMode === 'end-of-track') {
                    sleepTimer.mode = 'end-of-track';
                    sleepTimer.updateUI();
                    if (ui.showToast) ui.showToast('Sleep timer set: Pauses after current track', 'info');
                    ui.toggleSleepTimerModal(false);
                    return;
                }

                const mins = parseInt(minutesOrMode);
                if (isNaN(mins) || mins <= 0) return;

                sleepTimer.mode = 'duration';
                sleepTimer.durationMs = mins * 60 * 1000;
                sleepTimer.targetEndTime = Date.now() + sleepTimer.durationMs;
                sleepTimer.originalVolume = (typeof audio !== 'undefined' && audio) ? (audio.volume || 1) : 1;
                sleepTimer.isFading = false;

                sleepTimer.intervalId = setInterval(sleepTimer.tick, 1000);
                sleepTimer.updateUI();
                if (ui.showToast) ui.showToast(`Sleep timer set for ${mins} minutes`, 'info');
                ui.toggleSleepTimerModal(false);
            },

            cancel: (options = {}) => {
                const restoreVolume = options?.restoreVolume !== false;
                if (sleepTimer.intervalId) clearInterval(sleepTimer.intervalId);
                if (restoreVolume && sleepTimer.isFading && typeof audio !== 'undefined' && audio) {
                    audio.volume = sleepTimer.originalVolume;
                }
                sleepTimer.intervalId = null;
                sleepTimer.targetEndTime = 0;
                sleepTimer.durationMs = 0;
                sleepTimer.mode = 'off';
                sleepTimer.isFading = false;
                sleepTimer.updateUI();
            },

            extend: (extraMinutes) => {
                if (sleepTimer.mode !== 'duration' || !sleepTimer.targetEndTime) {
                    sleepTimer.start(extraMinutes);
                    return;
                }
                const extraMs = extraMinutes * 60 * 1000;
                sleepTimer.targetEndTime += extraMs;
                sleepTimer.durationMs += extraMs;
                if (sleepTimer.isFading && typeof audio !== 'undefined' && audio) {
                    sleepTimer.isFading = false;
                    audio.volume = sleepTimer.originalVolume;
                }
                sleepTimer.updateUI();
                if (ui.showToast) ui.showToast(`Sleep timer extended by ${extraMinutes} min`, 'info');
            },

            tick: () => {
                if (sleepTimer.mode !== 'duration') return;
                const now = Date.now();
                const remainingMs = Math.max(0, sleepTimer.targetEndTime - now);

                if (remainingMs <= 0) {
                    sleepTimer.finish();
                    return;
                }

                // 10-second volume fade-out before ending
                if (remainingMs <= sleepTimer.fadeDurationMs && typeof audio !== 'undefined' && audio) {
                    sleepTimer.isFading = true;
                    const fraction = remainingMs / sleepTimer.fadeDurationMs;
                    audio.volume = Math.max(0, Math.min(1, sleepTimer.originalVolume * fraction));
                }

                sleepTimer.updateUI(remainingMs);
            },

            finish: () => {
                const volumeToRestore = sleepTimer.originalVolume;
                sleepTimer.cancel({ restoreVolume: false });
                if (typeof player !== 'undefined' && typeof player.pause === 'function') {
                    player.pause();
                } else if (typeof audio !== 'undefined' && audio && typeof audio.pause === 'function') {
                    audio.pause();
                }
                if (typeof audio !== 'undefined' && audio) audio.volume = volumeToRestore;
                if (ui.showToast) ui.showToast('Sleep timer finished: Playback paused', 'info');
            },

            onTrackEnded: () => {
                if (sleepTimer.mode === 'end-of-track') {
                    const volumeToRestore = sleepTimer.originalVolume;
                    const wasFading = sleepTimer.isFading;
                    sleepTimer.cancel({ restoreVolume: false });
                    if (typeof player !== 'undefined' && typeof player.pause === 'function') {
                        player.pause();
                    } else if (typeof audio !== 'undefined' && audio && typeof audio.pause === 'function') {
                        audio.pause();
                    }
                    if (wasFading && typeof audio !== 'undefined' && audio) {
                        audio.volume = volumeToRestore;
                    }
                    if (ui.showToast) ui.showToast('Sleep timer finished: End of track reached', 'info');
                    return true;
                }
                return false;
            },

            updateUI: (remainingMs = null) => {
                const badge = document.getElementById('sleep-timer-badge');
                const badgeText = document.getElementById('sleep-timer-badge-text');
                const statusBox = document.getElementById('sleep-timer-status-box');
                const statusText = document.getElementById('sleep-timer-status-text');
                const barBtn = document.getElementById('btn-sleep-timer');
                const fsBtn = document.getElementById('fs-btn-sleep-timer');
                const fsLabel = document.getElementById('fs-sleep-timer-label');
                const mobileBtn = document.getElementById('m-btn-sleep-timer');

                if (sleepTimer.mode === 'off') {
                    if (badge) { badge.classList.add('hidden'); badge.classList.remove('flex'); }
                    if (statusBox) statusBox.classList.add('hidden');
                    [barBtn, fsBtn, mobileBtn].forEach((btn) => {
                        if (!btn) return;
                        btn.classList.remove('active-state', 'is-active', 'text-amber-300');
                        btn.setAttribute('aria-pressed', 'false');
                        btn.title = 'Sleep Timer';
                        btn.setAttribute('aria-label', 'Sleep Timer');
                    });
                    if (fsLabel) {
                        fsLabel.textContent = '';
                        fsLabel.classList.add('hidden');
                    }
                    return;
                }

                let label = '';
                if (sleepTimer.mode === 'end-of-track') {
                    label = 'End of song';
                } else {
                    const ms = remainingMs !== null ? remainingMs : Math.max(0, sleepTimer.targetEndTime - Date.now());
                    const totalSec = Math.ceil(ms / 1000);
                    const m = Math.floor(totalSec / 60);
                    const s = totalSec % 60;
                    label = `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
                }

                if (badge) {
                    badge.classList.remove('hidden');
                    badge.classList.add('flex');
                    if (badgeText) badgeText.textContent = label;
                }
                if (statusBox) {
                    statusBox.classList.remove('hidden');
                    if (statusText) statusText.textContent = `${label} remaining`;
                }
                [barBtn, fsBtn, mobileBtn].forEach((btn) => {
                    if (!btn) return;
                    btn.classList.add('active-state', 'is-active', 'text-amber-300');
                    btn.setAttribute('aria-pressed', 'true');
                    btn.title = `Sleep Timer (${label})`;
                    btn.setAttribute('aria-label', `Sleep Timer active: ${label} remaining`);
                });
                if (fsLabel) {
                    fsLabel.textContent = label;
                    fsLabel.classList.remove('hidden');
                }
            }
        };
        window.sleepTimer = sleepTimer;


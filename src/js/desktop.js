/*
 * D'Tunes desktop integration (Windows Electron).
 * Loaded as a classic script after main.js so window.player / state / ui exist.
 * Focused exclusively on Electron-only integrations:
 *   - Windows desktop identity flags
 *   - Taskbar / SMTC media state
 *   - Bi-directional Windows system-level volume sync
 *   - Native Electron IPC network status events wired into offlineManager / dtunesNetwork
 */
(function () {
  const api = window.electronAPI;
  const isDesktop = Boolean((api && api.isDesktopApp) || window.isDTunesDesktop || window.dtunesDesktop?.isDesktop);
  if (isDesktop && typeof window !== 'undefined') {
    window.isDTunesDesktop = true;
    window.dtunesDesktop = { isDesktop: true };
    window.isWindowsApp = () => true;
  } else if (typeof window !== 'undefined' && typeof window.isWindowsApp !== 'function') {
    window.isWindowsApp = () => false;
  }

  let systemVolumeEnabled = false;

  function audioEl() { return document.getElementById('audio-el'); }

  // ----- Offline-first playback routing fallback (delegates to offlineManager when present) -----
  function patchPlayback() {
    if (window.offlineManager && typeof window.offlineManager.patchPlayback === 'function') {
      window.offlineManager.patchPlayback();
      return;
    }
    if (!window.player || window.player.__dtunesOfflinePatched) return;
    window.player.__dtunesOfflinePatched = true;

    const originalPlayDirect = window.player.playDirect;
    window.player.playDirect = function (track) {
      if (track && track.id && window.offlineStore && offlineStore.isDownloaded(track.id)) {
        return originalPlayDirect.call(window.player, Object.assign({}, track, {
          isOffline: true
        }));
      }
      return originalPlayDirect.call(window.player, track);
    };

    const japi = window.jiosaavnAPI;
    if (japi && typeof japi.isStreamingUrl === 'function' && !japi.__dtunesOfflinePatched) {
      japi.__dtunesOfflinePatched = true;
      const originalIsStreaming = japi.isStreamingUrl.bind(japi);
      japi.isStreamingUrl = function (candidate) {
        if (typeof candidate === 'string' && candidate.startsWith('dtunes-media://')) return true;
        return originalIsStreaming(candidate);
      };
    }
  }

  // ----- Taskbar / SMTC media state -----
  function sendMediaState() {
    if (!isDesktop || !api || !api.sendMediaState) return;
    const el = audioEl();
    const track = window.state && window.state.currentTrack;
    const duration = el && Number.isFinite(el.duration) && el.duration > 0
      ? el.duration
      : (Number(track && track.duration) || 0);
    api.sendMediaState({
      playing: Boolean(window.state && window.state.playing),
      hasTrack: Boolean(track),
      position: el && Number.isFinite(el.currentTime) ? Math.max(0, el.currentTime) : 0,
      duration,
      title: (track && (track.name || track.title)) || '',
      artist: (track && track.artist) || '',
      shuffle: Boolean(window.state && window.state.shuffle),
      repeat: (window.state && window.state.repeat) || 0
    });
  }

  function initMediaState() {
    if (!isDesktop || !api || !api.sendMediaState) return;
    const el = audioEl();
    ['play', 'pause', 'playing', 'loadedmetadata', 'ended', 'seeked'].forEach((evt) => {
      if (el) el.addEventListener(evt, sendMediaState);
    });
    let lastTimeUpdate = 0;
    if (el) {
      el.addEventListener('timeupdate', () => {
        const now = Date.now();
        if (now - lastTimeUpdate > 300) {
          lastTimeUpdate = now;
          sendMediaState();
        }
      });
    }
    if (window.player) {
      const origShuffle = window.player.toggleShuffle;
      window.player.toggleShuffle = function () {
        const result = origShuffle.apply(this, arguments);
        setTimeout(sendMediaState, 0);
        return result;
      };
      const origRepeat = window.player.toggleRepeat;
      window.player.toggleRepeat = function () {
        const result = origRepeat.apply(this, arguments);
        setTimeout(sendMediaState, 0);
        return result;
      };
    }
    setInterval(sendMediaState, 1000);
    sendMediaState();
  }

  // ----- System-level volume from the in-app slider -----
  let volumeSendTimer = null;
  function pushSystemVolume(v) {
    if (!api || !api.setSystemVolume) return;
    if (volumeSendTimer) clearTimeout(volumeSendTimer);
    volumeSendTimer = setTimeout(() => {
      volumeSendTimer = null;
      try { api.setSystemVolume(v); } catch (err) { /* ignore */ }
    }, 40);
  }

  function applyVolume(value, fromSystem) {
    const v = Math.max(0, Math.min(1, Number(value)));
    if (!Number.isFinite(v)) return;
    window.dtunesVolume = v;
    const slider = document.getElementById('volume-slider');
    if (slider) {
      // If updating from Windows system volume, sync slider position unless actively being dragged
      if (!fromSystem || !slider._dtunesUserDragging) {
        slider.value = v;
      }
    }
    if (typeof window.updateVolumeUI === 'function' && (!fromSystem || !slider || !slider._dtunesUserDragging)) {
      window.updateVolumeUI(v);
    }
    const el = audioEl();
    if (isDesktop && api && api.setSystemVolume) {
      if (!fromSystem) {
        pushSystemVolume(v);
      }
      if (el) el.volume = 1;
    } else if (el) {
      el.volume = v;
    }
  }
  window.dtunesApplyVolume = applyVolume;

  function patchVolume() {
    if (!window.player || window.player.__dtunesVolumePatched) return;
    window.player.__dtunesVolumePatched = true;
    const original = window.player.setVolume;
    window.player.setVolume = function (value) {
      if (isDesktop) { applyVolume(value, false); return; }
      return original.call(window.player, value);
    };
  }

  async function initSystemVolume() {
    if (!isDesktop || !api || !api.getSystemVolume) return;
    const slider = document.getElementById('volume-slider');
    if (slider && !slider._dtunesSystemBound) {
      slider._dtunesSystemBound = true;
      slider.addEventListener('pointerdown', () => { slider._dtunesUserDragging = true; });
      slider.addEventListener('pointerup', () => { slider._dtunesUserDragging = false; });
      slider.addEventListener('change', () => { slider._dtunesUserDragging = false; });
      slider.addEventListener('input', (e) => {
        applyVolume(e.target.value, false);
      });
    }

    // Subscribe to system master volume changes (from hardware volume keys / taskbar slider)
    if (api.onSystemVolumeChanged && !api._dtunesVolumeSubscribed) {
      api._dtunesVolumeSubscribed = true;
      api.onSystemVolumeChanged((vol) => {
        if (typeof vol === 'number' && Number.isFinite(vol)) {
          systemVolumeEnabled = true;
          applyVolume(vol, true);
        }
      });
    }

    // Initial read with retry shim compilation
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const current = await api.getSystemVolume();
        if (typeof current === 'number' && current >= 0) {
          systemVolumeEnabled = true;
          applyVolume(current, true);
          window.addEventListener('focus', async () => {
            try {
              const v = await api.getSystemVolume();
              if (typeof v === 'number' && v >= 0) applyVolume(v, true);
            } catch (err) { /* ignore */ }
          });
          return;
        }
      } catch (err) {
        /* retry */
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  // ----- Native Electron IPC Network Events -----
  function initDesktopNetworkIpc() {
    if (!isDesktop || !api) return;
    const net = window.dtunesNetwork;
    const applyState = window.dtunesApplyOfflineModeState;

    if (api.checkNetwork && net) {
      try {
        api.checkNetwork().then((sysOnline) => {
          if (!sysOnline) {
            net.setStatus(false);
            if (applyState) applyState(true);
          }
        }).catch(() => {});
      } catch (_) {}
    }

    if (api.onNetworkStatusChanged && net) {
      api.onNetworkStatusChanged(async (sysOnline) => {
        if (!sysOnline) {
          net.setStatus(false);
          if (applyState) applyState(true);
          if (window.ui && ui.showToast) ui.showToast('Offline — downloaded songs & cached music ready', 'warning');
          window.dispatchEvent(new CustomEvent('dtunes:network-lost'));
        } else {
          const ok = await net.checkNow();
          if (ok) {
            if (applyState) applyState(false);
            if (window.homeView && homeView.init) homeView.init();
            if (window.ui && ui.showToast) ui.showToast('Back online! Syncing music...', 'success');
            window.dispatchEvent(new CustomEvent('dtunes:network-restored'));
          }
        }
      });
    }
  }

  function boot() {
    patchPlayback();
    patchVolume();
    if (!isDesktop) return;

    initDesktopNetworkIpc();
    if (window.offlineManager && typeof window.offlineManager.refreshOfflineList === 'function') {
      window.offlineManager.refreshOfflineList().then(() => {
        if (window.offlineManager.renderDownloadedSongsSection) {
          window.offlineManager.renderDownloadedSongsSection();
        }
      }).catch(() => {});
    }
    initMediaState();
    initSystemVolume();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

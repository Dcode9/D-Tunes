/*
 * D'Tunes Tauri v2 Desktop Bridge (injected before page scripts run).
 * Replaces Electron's preload.js with full window.electronAPI compatibility:
 *  - Routes relative /api/* fetches to https://tunes.d-verse.in/api/*
 *  - Bridges window controls, Google OAuth, encrypted offline tracks, system volume,
 *    Spotify embed fetch, network status, and OTA bundle status to Rust Tauri commands
 *  - Injects the frameless Mezzotint pill window controls and drag region
 */
(function () {
  if (window.__dtunesTauriBridgeLoaded) return;
  window.__dtunesTauriBridgeLoaded = true;

  const API_ORIGIN = 'https://tunes.d-verse.in';
  const OFFLINE_MEDIA_BASE = 'http://dtunes-media.localhost/';

  // Route relative /api/* requests from the local bundle to the live Vercel API
  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string' && input.startsWith('/api/')) {
          return origFetch(API_ORIGIN + input, init);
        }
        if (input instanceof Request) {
          const u = new URL(input.url);
          if (
            (u.hostname === 'dtunes-app.localhost' || u.hostname === 'tauri.localhost') &&
            u.pathname.startsWith('/api/')
          ) {
            return origFetch(API_ORIGIN + u.pathname + u.search, init || input);
          }
        }
      } catch (_) {}
      return origFetch(input, init);
    };
  }

  function tauriInvoke(cmd, args) {
    if (!window.__TAURI__ || !window.__TAURI__.core) {
      return Promise.reject(new Error('Tauri core API unavailable'));
    }
    return window.__TAURI__.core.invoke(cmd, args || {});
  }

  function tauriListen(eventName, cb) {
    let unlistenFn = null;
    let cancelled = false;
    if (window.__TAURI__ && window.__TAURI__.event) {
      window.__TAURI__.event
        .listen(eventName, (event) => {
          try {
            cb(event.payload);
          } catch (_) {}
        })
        .then((fn) => {
          if (cancelled) fn();
          else unlistenFn = fn;
        })
        .catch(() => {});
    }
    return function unsubscribe() {
      cancelled = true;
      if (typeof unlistenFn === 'function') unlistenFn();
    };
  }

  // Expose full window.electronAPI compatibility object so existing D'Tunes web JS works untouched
  window.isDTunesDesktop = true;
  window.electronAPI = {
    isDesktopApp: true,
    runtime: 'tauri',
    platform: 'windows',
    version: '1.5.0',
    offlineMediaBaseUrl: OFFLINE_MEDIA_BASE,

    minimizeWindow: () => { tauriInvoke('window_minimize').catch(() => {}); },
    maximizeWindow: () => { tauriInvoke('window_maximize').catch(() => {}); },
    closeWindow: () => { tauriInvoke('window_close').catch(() => {}); },
    isMaximized: () => tauriInvoke('is_window_maximized').catch(() => false),

    openExternalUrl: (url) => tauriInvoke('app_open_external_url', { targetUrl: url }),
    startGoogleLogin: (customUrl) =>
      tauriInvoke('app_start_google_login', { customUrl: customUrl || null }),
    clearStorageAndLogout: () => {
      tauriInvoke('app_clear_storage_and_logout').catch(() => {});
    },

    sendMediaState: (state) => {
      tauriInvoke('media_state_update', { state: state || {} }).catch(() => {});
    },

    downloadTrack: (data) => tauriInvoke('download_track', { data }),
    listOfflineTracks: () => tauriInvoke('offline_list').catch(() => []),
    deleteOfflineTrack: (id) => tauriInvoke('offline_delete', { id: String(id) }),

    setSystemVolume: (value) => {
      tauriInvoke('system_volume_set', { value: Number(value) }).catch(() => {});
    },
    getSystemVolume: () => tauriInvoke('system_volume_get').catch(() => null),
    onSystemVolumeChanged: (cb) => tauriListen('system-volume-changed', cb),

    checkNetwork: () => tauriInvoke('net_is_online').catch(() => navigator.onLine),
    onNetworkStatusChanged: (cb) => tauriListen('network-status-changed', cb),

    fetchSpotifyEmbed: (url) => tauriInvoke('fetch_spotify_embed', { embedUrl: url }),

    // OTA bundle introspection
    getBundleInfo: () => tauriInvoke('get_bundle_info').catch(() => null),
    onOtaUpdateReady: (cb) => tauriListen('ota-update-ready', cb)
  };

  function updateMaxIcon(isMax, iconElem) {
    if (!iconElem) iconElem = document.getElementById('dtunes-max-icon');
    if (!iconElem) return;
    if (isMax) {
      iconElem.innerHTML =
        '<path d="M2.5 1.5H8.5V7.5M1.5 3.5H7.5V9.5H1.5V3.5Z" stroke="currentColor" stroke-width="1.2"/>';
    } else {
      iconElem.innerHTML =
        '<rect x="1" y="1" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.5"/>';
    }
  }

  function injectCustomWindowControls() {
    if (!document.body || document.getElementById('dtunes-window-controls')) return;

    const controls = document.createElement('div');
    controls.id = 'dtunes-window-controls';
    controls.className = 'dtunes-window-controls';
    controls.innerHTML = `
      <button id="dtunes-btn-minimize" class="dtunes-win-btn" title="Minimize" aria-label="Minimize">
        <svg width="11" height="2" viewBox="0 0 11 2" fill="currentColor"><rect width="11" height="2" rx="1"/></svg>
      </button>
      <button id="dtunes-btn-maximize" class="dtunes-win-btn" title="Maximize" aria-label="Maximize">
        <svg id="dtunes-max-icon" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1" y="1" width="8" height="8" rx="1.5"/></svg>
      </button>
      <button id="dtunes-btn-close" class="dtunes-win-btn dtunes-btn-close" title="Close" aria-label="Close">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5"/></svg>
      </button>
    `;

    const minBtn = controls.querySelector('#dtunes-btn-minimize');
    const maxBtn = controls.querySelector('#dtunes-btn-maximize');
    const closeBtn = controls.querySelector('#dtunes-btn-close');
    const maxIcon = controls.querySelector('#dtunes-max-icon');

    if (minBtn) minBtn.addEventListener('click', (e) => { e.stopPropagation(); window.electronAPI.minimizeWindow(); });
    if (maxBtn) maxBtn.addEventListener('click', (e) => { e.stopPropagation(); window.electronAPI.maximizeWindow(); });
    if (closeBtn) closeBtn.addEventListener('click', (e) => { e.stopPropagation(); window.electronAPI.closeWindow(); });

    window.electronAPI.isMaximized().then((isMax) => updateMaxIcon(isMax, maxIcon));
    tauriListen('window-maximized-change', (isMax) => updateMaxIcon(isMax, maxIcon));

    document.body.appendChild(controls);
  }

  function enableHeaderWindowDrag() {
    const interactiveSelector =
      'button, input, a, select, textarea, [role="button"], .clickable, #dtunes-window-controls, #header-account, #app-logo, #search-positioner, .desktop-auth-button, #profile-dropdown';

    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const header = e.target && e.target.closest ? e.target.closest('header') : null;
      if (!header) return;
      if (e.target.closest(interactiveSelector)) return;
      if (window.__TAURI__?.window?.getCurrentWindow) {
        if (e.detail === 2) {
          window.electronAPI.maximizeWindow();
        } else {
          window.__TAURI__.window.getCurrentWindow().startDragging().catch(() => {});
        }
      }
    });
  }

  function patchAuthHooks() {
    if (window.dverse && !window.dverse.__desktopHooked) {
      window.dverse.__desktopHooked = true;
      const originalSignOut = window.dverse.signOut;
      window.dverse.signOut = async function () {
        try {
          if (originalSignOut) await originalSignOut();
        } catch (_) {}
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch (_) {}
        window.electronAPI.clearStorageAndLogout();
      };
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.isDTunesDesktop = true;

    const style = document.createElement('style');
    style.id = 'dtunes-desktop-styles';
    style.textContent = `
      .dtunes-window-controls {
        position: fixed;
        top: 16px;
        right: 24px;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 3px 5px;
        background: rgba(18, 18, 24, 0.75);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 9999px;
        height: 38px;
        pointer-events: auto !important;
        z-index: 999999;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
        flex-shrink: 0;
      }
      .dtunes-win-btn {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        background: transparent;
        border: none;
        color: #a1a1aa;
        cursor: pointer;
        transition: all 0.18s cubic-bezier(0.4, 0, 0.2, 1);
        padding: 0;
      }
      .dtunes-win-btn:hover {
        background: rgba(255, 255, 255, 0.15);
        color: #ffffff;
        transform: scale(1.06);
      }
      .dtunes-win-btn.dtunes-btn-close:hover {
        background: rgba(239, 68, 68, 0.85);
        color: #ffffff;
        transform: scale(1.06);
        box-shadow: 0 0 12px rgba(239, 68, 68, 0.5);
      }
      .dtunes-win-btn:active {
        transform: scale(0.94);
      }
      @media (min-width: 768px) {
        header { padding-right: 148px !important; }
        #search-positioner { padding-right: 148px !important; }
      }
      ::-webkit-scrollbar { width: 8px; height: 8px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); border-radius: 8px; }
      ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.35); }
      body { user-select: none; -webkit-user-select: none; }
      input, textarea { user-select: auto; -webkit-user-select: auto; }
    `;
    document.head.appendChild(style);

    injectCustomWindowControls();
    enableHeaderWindowDrag();

    const observer = new MutationObserver(() => {
      if (!document.getElementById('dtunes-window-controls')) {
        injectCustomWindowControls();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    patchAuthHooks();
    window.addEventListener('dverse:ready', patchAuthHooks);
    setInterval(patchAuthHooks, 1000);
  });
})();

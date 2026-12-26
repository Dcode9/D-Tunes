(function () {
      const DESKTOP_NONCE_KEY = 'dverse_desktop_nonce';
      const DESKTOP_STATE_KEY = 'dverse_desktop_state';

      function readStoredDesktopParam(key) {
        try {
          return sessionStorage.getItem(key) || '';
        } catch (_) {
          return '';
        }
      }

      function persistDesktopAuthParams(nonceVal, stateVal) {
        try {
          if (nonceVal) sessionStorage.setItem(DESKTOP_NONCE_KEY, nonceVal);
          if (stateVal) sessionStorage.setItem(DESKTOP_STATE_KEY, stateVal);
        } catch (_) {}
      }

      function clearStoredDesktopAuthParams() {
        try {
          sessionStorage.removeItem(DESKTOP_NONCE_KEY);
          sessionStorage.removeItem(DESKTOP_STATE_KEY);
        } catch (_) {}
      }

      const searchParams = new URLSearchParams(window.location.search);
      const hash = window.location.hash ? window.location.hash.replace(/^#\/?/, '') : '';
      const hashParams = new URLSearchParams(hash.startsWith('?') ? hash.slice(1) : hash);

      const allParams = new URLSearchParams();
      searchParams.forEach((val, key) => allParams.set(key, val));
      hashParams.forEach((val, key) => allParams.set(key, val));

      const urlDesktopNonce = searchParams.get('nonce') || hashParams.get('nonce') || '';
      const urlDesktopState = searchParams.get('state') || hashParams.get('state') || '';
      if (urlDesktopNonce || urlDesktopState) {
        persistDesktopAuthParams(urlDesktopNonce, urlDesktopState);
      }

      const desktopNonce = urlDesktopNonce || readStoredDesktopParam(DESKTOP_NONCE_KEY);
      const desktopState = urlDesktopState || readStoredDesktopParam(DESKTOP_STATE_KEY);

      if (desktopState && !allParams.has('state')) {
        allParams.set('state', desktopState);
      }

      const hasAuthPayload = Boolean(allParams.get('code') || (allParams.get('access_token') && allParams.get('refresh_token')));
      if (hasAuthPayload) {
        clearStoredDesktopAuthParams();
      }

      const qs = allParams.toString();
      const dtunesUrl = 'dtunes://auth' + (qs ? '?' + qs : '');
      const intentUrl = 'intent://auth' + (qs ? '?' + qs : '') +
        '#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';

      const isAndroid = /Android/i.test(navigator.userAgent || '');
      const primaryUrl = isAndroid ? intentUrl : dtunesUrl;

      let handoffRejected = false;
      let retryTimer1 = null;
      let retryTimer2 = null;

      function showRetryMessage(message) {
        handoffRejected = true;
        if (retryTimer1) clearTimeout(retryTimer1);
        if (retryTimer2) clearTimeout(retryTimer2);
        const titleEl = document.getElementById('title');
        const descEl = document.getElementById('desc');
        const hintEl = document.querySelector('.hint');
        if (titleEl) titleEl.textContent = "Sign-in didn't finish";
        if (descEl) descEl.textContent = message;
        if (hintEl) hintEl.textContent = "Close this tab and try signing in again from the D'Tunes desktop app.";
      }

      // 1. Post to local desktop port 49200 only when a desktop nonce is present
      if (!isAndroid && desktopNonce && hasAuthPayload) {
        try {
          const payload = {};
          allParams.forEach((v, k) => { payload[k] = v; });
          payload.nonce = desktopNonce;
          if (desktopState) {
            payload.state = desktopState;
          }
          fetch('http://127.0.0.1:49200/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          }).then(function (res) {
            if (res && res.status === 403) {
              clearStoredDesktopAuthParams();
              showRetryMessage("Your desktop sign-in attempt expired or was rejected. Return to D'Tunes and try signing in again.");
            }
          }).catch(function () {});
        } catch (_) {}
      }

      // 2. Setup button href
      const btn = document.getElementById('open-app-btn');
      if (btn) {
        btn.href = primaryUrl;
      }

      // 3. Launch function
      function launchApp() {
        if (handoffRejected) return;
        try {
          window.location.replace(primaryUrl);
        } catch (e1) {
          try {
            window.location.href = dtunesUrl;
          } catch (e2) {}
        }
      }

      // 4. Immediate attempt
      launchApp();

      // 5. Secondary click on button
      if (btn) {
        try { btn.click(); } catch (_) {}
      }

      // 6. User gesture fallback: tapping anywhere triggers the intent
      document.body.addEventListener('click', function () {
        launchApp();
      });
      document.body.addEventListener('touchend', function () {
        launchApp();
      });

      // 7. Periodic retries
      retryTimer1 = setTimeout(launchApp, 400);
      retryTimer2 = setTimeout(launchApp, 1200);
    })();

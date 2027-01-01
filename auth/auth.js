(function () {
      const searchParams = new URLSearchParams(window.location.search);
      const hash = window.location.hash ? window.location.hash.replace(/^#\/?/, '') : '';
      const hashParams = new URLSearchParams(hash.startsWith('?') ? hash.slice(1) : hash);

      const allParams = new URLSearchParams();
      searchParams.forEach((val, key) => allParams.set(key, val));
      hashParams.forEach((val, key) => allParams.set(key, val));

      const qs = allParams.toString();
      const dtunesUrl = 'dtunes://auth' + (qs ? '?' + qs : '');
      const intentUrl = 'intent://auth' + (qs ? '?' + qs : '') +
        '#Intent;scheme=dtunes;package=com.dcode9.dtunes;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';

      const isAndroid = /Android/i.test(navigator.userAgent);
      const primaryUrl = isAndroid ? intentUrl : dtunesUrl;

      // 1. Post to local desktop port 49200 (if running on desktop Electron app)
      if (allParams.get('code') || (allParams.get('access_token') && allParams.get('refresh_token'))) {
        try {
          const payload = {};
          allParams.forEach((v, k) => { payload[k] = v; });
          fetch('http://127.0.0.1:49200/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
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
      setTimeout(launchApp, 400);
      setTimeout(launchApp, 1200);
    })();

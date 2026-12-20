(function () {
      var PACKAGE = 'com.dcode9.dtunes';
      var SUPABASE_URL = window.DVERSE_SUPABASE_URL || 'https://gmwieijbrrztukqpfwkg.supabase.co';
      var SUPABASE_ANON_KEY = window.DVERSE_SUPABASE_ANON_KEY || 'sb_publishable_KX3MYtV84QJJdy9bPDuMEA_V99sLKSE';
      var DVERSE_TOKENS_COOKIE = 'dverse_auth_tokens';

      var searchParams = new URLSearchParams(window.location.search);
      var hash = window.location.hash ? window.location.hash.replace(/^#\/?/, '') : '';
      var hashParams = new URLSearchParams(hash.charAt(0) === '?' ? hash.slice(1) : hash);

      var desktopAuth = searchParams.get('desktop_auth') === '1' || hashParams.get('desktop_auth') === '1';
      var switchAccount = searchParams.get('switch_account') === '1' || hashParams.get('switch_account') === '1';
      var isAndroid = /Android/i.test(navigator.userAgent || '');

      var DESKTOP_NONCE_KEY = 'dverse_desktop_nonce';
      var DESKTOP_STATE_KEY = 'dverse_desktop_state';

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

      var urlDesktopNonce = searchParams.get('nonce') || hashParams.get('nonce') || '';
      var urlDesktopState = searchParams.get('state') || hashParams.get('state') || '';
      var desktopNonce = desktopAuth ? (urlDesktopNonce || readStoredDesktopParam(DESKTOP_NONCE_KEY)) : '';
      var desktopState = desktopAuth ? (urlDesktopState || readStoredDesktopParam(DESKTOP_STATE_KEY)) : '';

      if (desktopAuth && (urlDesktopNonce || urlDesktopState)) {
        persistDesktopAuthParams(urlDesktopNonce, urlDesktopState);
      }

      var AUTH_START_URL = window.location.origin + '/auth.html?start=1'
        + (desktopAuth ? '&desktop_auth=1' : '')
        + (switchAccount ? '&switch_account=1' : '')
        + (desktopAuth && desktopNonce ? '&nonce=' + encodeURIComponent(desktopNonce) : '')
        + (desktopAuth && desktopState ? '&state=' + encodeURIComponent(desktopState) : '');

      function base64UrlDecode(value) {
        try {
          var normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
          var padded = normalized + '==='.slice((normalized.length + 3) % 4);
          var binary = atob(padded);
          var bytes = Uint8Array.from(binary, function (c) { return c.charCodeAt(0); });
          return JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
          return null;
        }
      }

      function base64UrlEncode(value) {
        try {
          var bytes = new TextEncoder().encode(value);
          var binary = '';
          for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        } catch (e) {
          return '';
        }
      }

      function getCookie(name) {
        try {
          var match = document.cookie.match(new RegExp('(?:^|;\\s*)' + encodeURIComponent(name) + '=([^;]*)'));
          return match ? decodeURIComponent(match[1]) : null;
        } catch (_) {
          return null;
        }
      }

      function setCrossSubdomainCookie(payload) {
        try {
          var serialized = JSON.stringify({
            access_token: payload.access_token || '',
            refresh_token: payload.refresh_token,
            expires_at: payload.expires_at || null,
            user_id: payload.user_id || null,
            email: payload.email || null
          });
          if (serialized.length > 3500) return;
          var isSecure = window.location.protocol === 'https:';
          var domainAttr = window.location.hostname.endsWith('d-verse.in') ? '; domain=.d-verse.in' : '';
          document.cookie = DVERSE_TOKENS_COOKIE + '=' + encodeURIComponent(serialized)
            + '; max-age=31536000; path=/' + domainAttr + '; SameSite=Lax' + (isSecure ? '; Secure' : '');
        } catch (_) {}
      }

      function readStoredBrowserTokens() {
        try {
          var rawCookie = getCookie(DVERSE_TOKENS_COOKIE);
          if (rawCookie) {
            var parsedCookie = JSON.parse(rawCookie);
            if (parsedCookie && parsedCookie.refresh_token) return parsedCookie;
          }
        } catch (_) {}
        try {
          var rawLs = localStorage.getItem('dverse_session_cache') || localStorage.getItem(DVERSE_TOKENS_COOKIE);
          if (rawLs) {
            var parsedLs = JSON.parse(rawLs);
            if (parsedLs && parsedLs.refresh_token) return parsedLs;
          }
        } catch (_) {}
        return null;
      }

      var allParams = new URLSearchParams();
      searchParams.forEach(function (val, key) { allParams.set(key, val); });
      hashParams.forEach(function (val, key) { allParams.set(key, val); });
      allParams.delete('desktop_auth');
      allParams.delete('switch_account');

      var card = document.getElementById('card');
      var btn = document.getElementById('open-app-btn');
      var webBtn = document.getElementById('continue-web-btn');
      var hintEl = document.getElementById('hint');

      function cleanBrowserUrl() {
        try { window.history.replaceState(null, document.title, window.location.pathname); } catch (_) {}
      }

      function showError(message) {
        clearStoredDesktopAuthParams();
        card.classList.add('error');
        document.getElementById('icon').textContent = '!';
        document.getElementById('title').textContent = "Sign-in didn't finish";
        document.getElementById('desc').textContent = message;
        hintEl.textContent = "Go back to D'Tunes and tap Continue with Google again.";
        btn.hidden = true;
        webBtn.hidden = true;
        cleanBrowserUrl();
      }

      function showRetry(message) {
        showError(message);
        btn.hidden = false;
        btn.textContent = 'Try again with Google';
        btn.href = AUTH_START_URL;
        hintEl.textContent = 'Tap above to reopen the Google account picker.';
      }

      function whenSupabaseReady(callback) {
        if (window.supabase && typeof window.supabase.createClient === 'function') {
          callback();
          return;
        }
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', callback, { once: true });
        } else {
          setTimeout(callback, 0);
        }
      }

      function createSupabaseClient() {
        return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: {
            flowType: 'pkce',
            detectSessionInUrl: false,
            persistSession: true,
            autoRefreshToken: false
          }
        });
      }

      function buildAppDeepLinks(payload) {
        // Put tokens in the URL fragment (#) so they are never logged in HTTP/proxy access logs.
        var handoffParams = new URLSearchParams();
        handoffParams.set('dverse_session', base64UrlEncode(JSON.stringify(payload)));
        handoffParams.set('access_token', payload.access_token);
        handoffParams.set('refresh_token', payload.refresh_token);
        handoffParams.set('expires_in', String(payload.expires_in));
        handoffParams.set('token_type', payload.token_type);
        if (desktopAuth && desktopState) {
          handoffParams.set('state', desktopState);
        }
        var frag = handoffParams.toString();
        var dtunesUrl = 'dtunes://auth#' + frag;
        var intentUrl = 'intent://auth#' + frag +
          ';#Intent;scheme=dtunes;package=' + PACKAGE +
          ';action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';
        // Standard Chrome Intent URI puts fragment right before #Intent:
        intentUrl = 'intent://auth#Intent;scheme=dtunes;package=' + PACKAGE +
          ';action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';
        // Keep query on intent:// for Android Intent.parseUri compatibility (Intent.parseUri strips
        // fragment after #Intent), while using # on dtunes:// custom scheme.
        intentUrl = 'intent://auth?' + frag +
          '#Intent;scheme=dtunes;package=' + PACKAGE +
          ';action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';
        return { dtunesUrl: dtunesUrl, intentUrl: intentUrl, primaryUrl: isAndroid ? intentUrl : dtunesUrl };
      }

      function persistSession(payload) {
        try {
          var serialized = JSON.stringify({
            access_token: payload.access_token,
            refresh_token: payload.refresh_token,
            expires_at: payload.expires_at,
            user_id: payload.user_id || null,
            email: payload.email || null
          });
          localStorage.setItem('dverse_session_cache', serialized);
          localStorage.setItem('dverse_auth_tokens', serialized);
          sessionStorage.setItem('dverse_session_cache', serialized);
        } catch (_) {}
        setCrossSubdomainCookie(payload);
      }

      function completeHandoff(session, fromExistingBrowserSession) {
        if (!session || !session.access_token || !session.refresh_token) {
          showRetry('Google did not return a complete session. Please try again.');
          return;
        }

        var now = Math.floor(Date.now() / 1000);
        var sessionExpiresIn = Number(session.expires_in);
        if (!sessionExpiresIn && session.expires_at) {
          sessionExpiresIn = Math.max(0, Number(session.expires_at) - now);
        }
        if (!sessionExpiresIn || !isFinite(sessionExpiresIn)) sessionExpiresIn = 3600;

        var user = session.user || {};
        var payload = {
          access_token: session.access_token,
          refresh_token: session.refresh_token,
          expires_in: sessionExpiresIn,
          expires_at: session.expires_at || (now + sessionExpiresIn),
          token_type: session.token_type || 'bearer',
          user_id: user.id || returnedUserId || null,
          email: user.email || returnedEmail || null
        };
        persistSession(payload);

        var links = buildAppDeepLinks(payload);

        // Plain desktop web sign-in: keep session in browser and return straight to web player.
        if (!desktopAuth && !isAndroid) {
          document.getElementById('title').textContent = 'Signed in';
          document.getElementById('desc').textContent = "Returning you to D'Tunes…";
          hintEl.textContent = 'Your session is saved in this browser.';
          btn.hidden = true;
          webBtn.hidden = true;
          cleanBrowserUrl();
          setTimeout(function () { window.location.replace(window.location.origin + '/'); }, 250);
          return;
        }

        // Android browser sign-in (user signed in from browser without app launch):
        // Save browser session AND offer one-tap handoff to the installed Android app!
        if (!desktopAuth && isAndroid) {
          document.getElementById('title').textContent = 'Signed in';
          document.getElementById('desc').textContent = payload.email
            ? ('Signed in as ' + payload.email + '. Open the D\'Tunes app to sync your sign-in, or continue on web.')
            : "Signed in. Open the D'Tunes app to sync your sign-in, or continue on web.";
          btn.hidden = false;
          btn.href = links.primaryUrl;
          btn.textContent = "Open in D'Tunes App";
          webBtn.hidden = false;
          webBtn.href = window.location.origin + '/';
          hintEl.textContent = 'Tapping Open in D\'Tunes App sends your sign-in directly to the installed app.';
          cleanBrowserUrl();
          return;
        }

        // Clear persisted desktop handoff tokens once handoff is dispatched.
        clearStoredDesktopAuthParams();

        var launched = false;
        var retryLaunchTimer = null;
        function launchApp() {
          if (launched) return;
          try { window.location.href = links.primaryUrl; } catch (_) {}
        }

        // Desktop (Electron) listener; only post when a valid desktop nonce is present.
        if (!isAndroid && desktopNonce) {
          try {
            var tokenPayload = {
              access_token: payload.access_token,
              refresh_token: payload.refresh_token,
              expires_in: payload.expires_in,
              token_type: payload.token_type,
              nonce: desktopNonce
            };
            if (desktopState) {
              tokenPayload.state = desktopState;
            }
            fetch('http://127.0.0.1:49200/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(tokenPayload)
            }).then(function (res) {
              if (res && res.status === 403) {
                launched = true;
                if (retryLaunchTimer) clearTimeout(retryLaunchTimer);
                showRetry("Your desktop sign-in attempt expired or was rejected. Return to D'Tunes and try signing in again.");
              }
            }).catch(function () {});
          } catch (_) {}
        }

        btn.hidden = false;
        btn.href = links.primaryUrl;
        btn.textContent = "Open D'Tunes";
        webBtn.hidden = true;
        document.getElementById('title').textContent = fromExistingBrowserSession ? 'Browser session found' : 'Signed in';
        document.getElementById('desc').textContent = fromExistingBrowserSession
          ? "Using your existing D'Verse browser sign-in to return to D'Tunes…"
          : "Returning you to the D'Tunes app…";
        hintEl.textContent = "If the app didn't open automatically, tap the button above.";

        cleanBrowserUrl();

        launchApp();
        retryLaunchTimer = setTimeout(function () { if (!launched) launchApp(); }, 550);

        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'hidden') launched = true;
        });
      }

      function startGoogleSignIn() {
        whenSupabaseReady(function () {
          if (!window.supabase || typeof window.supabase.createClient !== 'function') {
            showRetry('The sign-in service could not be loaded. Check your connection and try again.');
            return;
          }

          var supabase = createSupabaseClient();

          function launchOAuth() {
            document.getElementById('title').textContent = 'Choosing your Google account…';
            document.getElementById('desc').textContent = 'Opening the Google account picker so you can choose which account to use.';
            hintEl.textContent = 'Use the account picker to choose or switch Google accounts.';
            try {
              if (desktopAuth && (desktopNonce || desktopState)) {
                persistDesktopAuthParams(desktopNonce, desktopState);
              }
              var redirectToUrl = window.location.origin + '/auth.html';
              if (desktopAuth) {
                var redirectParams = new URLSearchParams();
                redirectParams.set('desktop_auth', '1');
                if (desktopNonce) redirectParams.set('nonce', desktopNonce);
                if (desktopState) redirectParams.set('state', desktopState);
                redirectToUrl += '?' + redirectParams.toString();
              }
              supabase.auth.signInWithOAuth({
                provider: 'google',
                options: {
                  queryParams: { prompt: 'select_account', access_type: 'online' },
                  redirectTo: redirectToUrl,
                  skipBrowserRedirect: false
                }
              }).then(function (result) {
                if (result && result.error) showRetry(result.error.message || 'Google sign-in could not be started.');
              }).catch(function (error) {
                showRetry((error && error.message) || 'Google sign-in could not be started.');
              });
            } catch (error) {
              showRetry((error && error.message) || 'Google sign-in could not be started.');
            }
          }

          // If this is an app sign-in (and NOT an explicit switch_account), check whether
          // the browser ALREADY has a valid D'Verse session! If so, hand it straight to the app.
          if (desktopAuth && !switchAccount) {
            var stored = readStoredBrowserTokens();
            if (stored && stored.refresh_token) {
              document.getElementById('title').textContent = "Reading browser sign-in…";
              document.getElementById('desc').textContent = "Found your D'Verse session in this browser. Syncing to the app…";
              supabase.auth.refreshSession({ refresh_token: stored.refresh_token }).then(function (res) {
                if (res && !res.error && res.data && res.data.session) {
                  completeHandoff(res.data.session, true);
                } else {
                  launchOAuth();
                }
              }).catch(function () {
                launchOAuth();
              });
              return;
            }
          }

          launchOAuth();
        });
      }

      var providerError = allParams.get('error_description') || allParams.get('error');
      if (providerError) {
        showRetry(providerError.replace(/\+/g, ' '));
        return;
      }

      var dverseSession = allParams.get('dverse_session');
      var decoded = dverseSession ? base64UrlDecode(dverseSession) : null;
      var code = allParams.get('code');
      var accessToken = allParams.get('access_token') || (decoded && decoded.access_token) || null;
      var refreshToken = allParams.get('refresh_token') || (decoded && decoded.refresh_token) || null;
      var expiresIn = allParams.get('expires_in') || (decoded && decoded.expires_in) || null;
      var tokenType = allParams.get('token_type') || (decoded && decoded.token_type) || 'bearer';
      var returnedUserId = (decoded && decoded.user_id) || null;
      var returnedEmail = (decoded && decoded.email) || null;
      var hasReturnedAuth = Boolean(code || accessToken || decoded);

      if (searchParams.get('start') === '1' && !hasReturnedAuth) {
        startGoogleSignIn();
        return;
      }

      if (!hasReturnedAuth) {
        showRetry('No session was returned from Google. Please sign in again.');
        return;
      }

      if (accessToken && refreshToken) {
        completeHandoff({
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: Number(expiresIn) || null,
          token_type: tokenType,
          user: returnedUserId ? { id: returnedUserId, email: returnedEmail } : null
        }, false);
        return;
      }

      if (code) {
        whenSupabaseReady(function () {
          if (!window.supabase || typeof window.supabase.createClient !== 'function') {
            showRetry('The sign-in service could not be loaded. Check your connection and try again.');
            return;
          }
          document.getElementById('title').textContent = 'Finishing sign-in…';
          document.getElementById('desc').textContent = 'Verifying your Google session…';
          try {
            var supabase = createSupabaseClient();
            supabase.auth.exchangeCodeForSession(code).then(function (result) {
              if (!result || result.error || !result.data || !result.data.session) {
                showRetry('Google sign-in could not be completed in this browser. Please try again.');
                return;
              }
              completeHandoff(result.data.session, false);
            }).catch(function () {
              showRetry('Google sign-in could not be completed in this browser. Please try again.');
            });
          } catch (error) {
            showRetry('Google sign-in could not be completed in this browser. Please try again.');
          }
        });
        return;
      }

      showRetry('No session was returned from Google. Please sign in again.');
    })();

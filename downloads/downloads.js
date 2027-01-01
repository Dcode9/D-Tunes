(function () {
            var STORE_URL = 'https://apps.microsoft.com/store/detail/9P4W2JHQ03N1?cid=DevShareMCLPCS';
            var STORE_PROTOCOL = 'ms-windows-store://pdp/?productid=9P4W2JHQ03N1';

            document.getElementById('year').textContent = new Date().getFullYear();

            function isWindows() {
                var nav = navigator;
                if (nav.userAgentData && nav.userAgentData.platform) {
                    return /windows/i.test(nav.userAgentData.platform);
                }
                var ua = ((nav.userAgent || '') + ' ' + (nav.platform || '')).toLowerCase();
                return (ua.indexOf('windows') !== -1 || /\b(win32|win64|wow64)\b/.test(ua)) &&
                    ua.indexOf('windows phone') === -1 && ua.indexOf('android') === -1;
            }

            var platform = 'web';
            var androidUa = /android/i.test(navigator.userAgent || '');
            if (androidUa) platform = 'android';
            else if (isWindows()) platform = 'windows';

            var card = document.querySelector('[data-platform="' + platform + '"]');
            if (card) {
                card.classList.add('recommended');
                var badge = document.createElement('span');
                badge.className = 'rec-badge';
                badge.textContent = 'Best for you';
                card.appendChild(badge);
            }

            function openStore() {
                if (!isWindows()) {
                    window.open(STORE_URL, '_blank', 'noopener,noreferrer');
                    return;
                }
                var launched = false;
                try {
                    var f = document.createElement('iframe');
                    f.style.display = 'none';
                    f.setAttribute('aria-hidden', 'true');
                    f.src = STORE_PROTOCOL;
                    document.body.appendChild(f);
                    setTimeout(function () { try { f.remove(); } catch (e) {} }, 2000);
                    launched = true;
                } catch (e) { launched = false; }

                setTimeout(function () {
                    if (document.hidden) return;
                    window.open(STORE_URL, '_blank', 'noopener,noreferrer');
                }, 1200);
                if (!launched) window.open(STORE_URL, '_blank', 'noopener,noreferrer');
            }

            document.querySelectorAll('[data-store]').forEach(function (el) {
                el.addEventListener('click', function (event) {
                    event.preventDefault();
                    openStore();
                });
            });
        })();

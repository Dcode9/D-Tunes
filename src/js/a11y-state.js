// ============================================
// ROUTE ACCESSIBILITY HELPERS (WCAG 2.2)
// ============================================
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (typeof root !== 'undefined' && root) {
        root.a11yState = api;
        root.formatRouteTitle = api.formatRouteTitle;
        root.announceRoute = api.announceRoute;
        root.syncRouteA11y = api.syncRouteA11y;
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    const ROUTE_APP_NAME = "D'Tunes";

    function formatRouteTitle(title, appName = ROUTE_APP_NAME) {
        const brand = String(appName || ROUTE_APP_NAME).trim() || ROUTE_APP_NAME;
        const raw = String(title || '').replace(/\s+/g, ' ').trim();
        if (!raw || raw.toLowerCase() === brand.toLowerCase()) {
            return brand;
        }
        const suffix = ` - ${brand}`;
        if (raw.toLowerCase().endsWith(suffix.toLowerCase())) {
            return raw;
        }
        return `${raw}${suffix}`;
    }

    function _findRouteHeading(viewEl) {
        if (!viewEl) return null;
        if (typeof viewEl.querySelector === 'function') {
            const focusableHeading = viewEl.querySelector('h1[tabindex="-1"]');
            if (focusableHeading) return focusableHeading;
            const anyHeading = viewEl.querySelector('h1');
            if (anyHeading) return anyHeading;
        }
        if (typeof viewEl.querySelectorAll === 'function') {
            const headings = viewEl.querySelectorAll('h1');
            if (headings && headings.length > 0) return headings[0];
        }
        return null;
    }

    function _focusSafely(el) {
        if (!el || typeof el.focus !== 'function') return false;
        try {
            el.focus({ preventScroll: true });
        } catch (_) {
            try {
                el.focus();
            } catch (__) {
                return false;
            }
        }
        return true;
    }

    function _isVisibleHeading(el) {
        if (!el) return false;
        const tag = String(el.tagName || '').toUpperCase();
        if (!/^H[1-6]$/.test(tag)) return false;
        if (el.classList && typeof el.classList.contains === 'function' && el.classList.contains('sr-only')) {
            return false;
        }
        return true;
    }

    function announceRoute(message, options = {}) {
        const doc = options.doc || (typeof document !== 'undefined' ? document : null);
        const announcer = options.announcer || (doc && typeof doc.getElementById === 'function' ? doc.getElementById('route-announcer') : null);
        const text = String(message || '').replace(/\s+/g, ' ').trim();
        if (!announcer || !text) return '';
        if (!options.force && announcer.textContent === text) {
            return '';
        }
        announcer.textContent = text;
        return text;
    }

    function syncRouteA11y(options = {}) {
        const doc = options.doc || (typeof document !== 'undefined' ? document : null);
        const fullTitle = formatRouteTitle(options.title, options.appName || ROUTE_APP_NAME);
        if (doc && typeof doc === 'object') {
            doc.title = fullTitle;
        }

        const viewEl = options.viewEl || (
            options.viewId && doc && typeof doc.getElementById === 'function'
                ? doc.getElementById(options.viewId)
                : null
        );
        const fallbackTarget = options.fallbackTarget !== undefined
            ? options.fallbackTarget
            : (doc && typeof doc.getElementById === 'function' ? doc.getElementById('main-container') : null);

        let focusedElement = null;
        let focusedVisibleHeading = false;

        if (!options.preserveFocus) {
            const candidate = options.focusTarget || _findRouteHeading(viewEl) || fallbackTarget;
            if (candidate) {
                if (
                    typeof candidate.getAttribute === 'function' &&
                    candidate.getAttribute('tabindex') === null &&
                    typeof candidate.setAttribute === 'function' &&
                    /^H[1-6]$/.test(String(candidate.tagName || '').toUpperCase())
                ) {
                    candidate.setAttribute('tabindex', '-1');
                }
                if (_focusSafely(candidate)) {
                    focusedElement = candidate;
                    focusedVisibleHeading = _isVisibleHeading(candidate);
                }
            }
        }

        const announceMode = options.announce === undefined ? 'auto' : options.announce;
        const shouldAnnounce = announceMode === true || (announceMode === 'auto' && !focusedVisibleHeading);
        const rawAnnouncement = options.announcement !== undefined ? options.announcement : options.title;
        let announcementText = '';
        let announced = false;
        if (shouldAnnounce && rawAnnouncement) {
            announcementText = announceRoute(rawAnnouncement, {
                doc,
                announcer: options.announcer,
                force: Boolean(options.forceAnnounce)
            });
            announced = Boolean(announcementText);
        }

        return {
            title: fullTitle,
            focusedElement,
            announced,
            announcementText
        };
    }

    return {
        formatRouteTitle,
        announceRoute,
        syncRouteA11y
    };
});

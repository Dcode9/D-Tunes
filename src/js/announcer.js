// ============================================
// SHARED ARIA LIVE-REGION ANNOUNCER
// Zero-dependency status & alert announcer (WCAG 2.2 SC 4.1.3 / ARIA22 / ARIA19)
// ============================================
(function () {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.announcer && typeof window.announcer.announce === 'function') return;

    const POLITE_ID = 'dtunes-live-polite';
    const ASSERTIVE_ID = 'dtunes-live-assertive';
    const DEFAULT_DELAY_MS = 30;

    const pendingTimers = {
        polite: null,
        assertive: null
    };

    const throttleState = new Map();
    let pendingMountAnnouncements = [];
    let domReadyBound = false;

    function applyVisuallyHiddenStyles(el) {
        el.style.position = 'fixed';
        el.style.top = '0';
        el.style.left = '0';
        el.style.width = '1px';
        el.style.height = '1px';
        el.style.padding = '0';
        el.style.margin = '-1px';
        el.style.overflow = 'hidden';
        el.style.clip = 'rect(0, 0, 0, 0)';
        el.style.clipPath = 'inset(50%)';
        el.style.whiteSpace = 'nowrap';
        el.style.border = '0';
        el.style.pointerEvents = 'none';
    }

    function createLiveRegion(id, role, politeness) {
        let el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            el.setAttribute('role', role);
            el.setAttribute('aria-live', politeness);
            el.setAttribute('aria-atomic', 'true');
            el.setAttribute('aria-relevant', 'additions text');
            applyVisuallyHiddenStyles(el);
            if (document.body) {
                document.body.appendChild(el);
            }
        }
        return el;
    }

    function ensureRegions() {
        if (!document.body) {
            if (!domReadyBound && typeof document.addEventListener === 'function') {
                domReadyBound = true;
                document.addEventListener('DOMContentLoaded', function () {
                    ensureRegions();
                    const queued = pendingMountAnnouncements.slice();
                    pendingMountAnnouncements = [];
                    queued.forEach(function (item) {
                        announcer.announce(item.message, item.options);
                    });
                }, { once: true });
            }
            return null;
        }
        return {
            polite: createLiveRegion(POLITE_ID, 'status', 'polite'),
            assertive: createLiveRegion(ASSERTIVE_ID, 'alert', 'assertive')
        };
    }

    function normalizePoliteness(options) {
        if (!options || typeof options !== 'object') return 'polite';
        if (options.assertive === true) return 'assertive';
        const raw = String(options.politeness || 'polite').toLowerCase();
        return (raw === 'assertive' || raw === 'alert') ? 'assertive' : 'polite';
    }

    function scheduleText(channel, region, text, delayMs) {
        if (pendingTimers[channel]) {
            clearTimeout(pendingTimers[channel]);
            pendingTimers[channel] = null;
        }

        // Clear first so assistive technologies re-announce identical consecutive messages
        region.textContent = '';

        const effectiveDelay = typeof delayMs === 'number' && delayMs >= 0 ? delayMs : DEFAULT_DELAY_MS;
        pendingTimers[channel] = setTimeout(function () {
            pendingTimers[channel] = null;
            region.textContent = text;
        }, effectiveDelay);
    }

    const announcer = {
        POLITE_ID: POLITE_ID,
        ASSERTIVE_ID: ASSERTIVE_ID,

        ensureRegions: ensureRegions,

        announce: function (message, options) {
            const text = String(message == null ? '' : message).trim();
            if (!text) return false;

            const opts = (options && typeof options === 'object') ? options : {};
            const channel = normalizePoliteness(opts);
            const regions = ensureRegions();
            if (!regions) {
                pendingMountAnnouncements.push({ message: text, options: opts });
                return true;
            }

            const key = opts.key ? String(opts.key) : channel;
            const throttleMs = Number(opts.throttleMs) || 0;
            const dedupe = Boolean(opts.dedupe);
            const force = Boolean(opts.force);
            const now = Date.now();
            const prev = throttleState.get(key);

            if (!force && prev) {
                if (dedupe && prev.text === text) {
                    return false;
                }
                if (throttleMs > 0 && (now - prev.timestamp) < throttleMs) {
                    return false;
                }
            }

            throttleState.set(key, { text: text, timestamp: now });
            scheduleText(channel, regions[channel], text, opts.delayMs);
            return true;
        },

        polite: function (message, options) {
            const opts = Object.assign({}, options || {}, { politeness: 'polite' });
            return announcer.announce(message, opts);
        },

        assertive: function (message, options) {
            const opts = Object.assign({}, options || {}, { politeness: 'assertive' });
            return announcer.announce(message, opts);
        },

        clear: function (politeness) {
            const regions = ensureRegions();
            const channels = politeness ? [normalizePoliteness({ politeness: politeness })] : ['polite', 'assertive'];
            channels.forEach(function (channel) {
                if (pendingTimers[channel]) {
                    clearTimeout(pendingTimers[channel]);
                    pendingTimers[channel] = null;
                }
                if (regions && regions[channel]) {
                    regions[channel].textContent = '';
                }
            });
        },

        resetThrottle: function (key) {
            if (typeof key === 'string' && key) {
                throttleState.delete(key);
            } else {
                throttleState.clear();
            }
        }
    };

    window.announcer = announcer;

    // Mount persistent live regions at initial page load before any announcement fires
    if (document.readyState === 'loading') {
        ensureRegions();
    } else {
        ensureRegions();
    }
})();

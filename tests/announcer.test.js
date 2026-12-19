const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function read(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createMockDomEnv() {
    const elementsById = new Map();

    class MockNode {
        constructor(tagName) {
            this.tagName = String(tagName || 'div').toUpperCase();
            this._id = '';
            this.attributes = new Map();
            this.style = {};
            this.children = [];
            this.parentElement = null;
            this.textContent = '';
            this.classList = {
                _set: new Set(),
                add(...cls) { cls.forEach((c) => this._set.add(c)); },
                remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
                contains(c) { return this._set.has(c); }
            };
        }
        get id() { return this._id; }
        set id(val) {
            if (this._id && elementsById.get(this._id) === this) {
                elementsById.delete(this._id);
            }
            this._id = String(val || '');
            if (this._id) elementsById.set(this._id, this);
        }
        setAttribute(name, value) {
            const v = String(value);
            this.attributes.set(name, v);
            if (name === 'id') this.id = v;
        }
        getAttribute(name) {
            if (name === 'id') return this._id || null;
            return this.attributes.has(name) ? this.attributes.get(name) : null;
        }
        appendChild(child) {
            child.parentElement = this;
            this.children.push(child);
            if (child.id) elementsById.set(child.id, child);
            return child;
        }
        remove() {
            if (this.parentElement) {
                const idx = this.parentElement.children.indexOf(this);
                if (idx >= 0) this.parentElement.children.splice(idx, 1);
            }
        }
    }

    const body = new MockNode('body');
    const listeners = new Map();
    const document = {
        readyState: 'complete',
        body,
        createElement(tag) { return new MockNode(tag); },
        getElementById(id) { return elementsById.get(id) || null; },
        addEventListener(event, fn) {
            if (!listeners.has(event)) listeners.set(event, []);
            listeners.get(event).push(fn);
        },
        dispatch(event) {
            for (const fn of (listeners.get(event) || [])) fn();
        }
    };

    const window = { document };
    const sandbox = {
        window,
        document,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        Date,
        Map,
        Set,
        Object,
        Array,
        String,
        Number,
        Boolean,
        console,
        requestAnimationFrame: (cb) => setTimeout(cb, 0)
    };
    vm.createContext(sandbox);

    return { sandbox, window, document, body, MockNode };
}

function loadAnnouncer(env) {
    const code = read('src/js/announcer.js');
    vm.runInContext(code, env.sandbox, { filename: 'src/js/announcer.js' });
    return env.window.announcer;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Shared ARIA Live-Region Announcer Suite', async (t) => {
    await t.test('mounts persistent visually hidden polite and assertive regions at page load', () => {
        const env = createMockDomEnv();
        const announcer = loadAnnouncer(env);

        assert.ok(announcer && typeof announcer.announce === 'function');

        const polite = env.document.getElementById(announcer.POLITE_ID);
        const assertive = env.document.getElementById(announcer.ASSERTIVE_ID);

        assert.ok(polite, 'Polite live region must be mounted');
        assert.ok(assertive, 'Assertive live region must be mounted');

        assert.equal(polite.getAttribute('role'), 'status');
        assert.equal(polite.getAttribute('aria-live'), 'polite');
        assert.equal(polite.getAttribute('aria-atomic'), 'true');

        assert.equal(assertive.getAttribute('role'), 'alert');
        assert.equal(assertive.getAttribute('aria-live'), 'assertive');
        assert.equal(assertive.getAttribute('aria-atomic'), 'true');

        // Visually hidden CSS properties
        assert.equal(polite.style.width, '1px');
        assert.equal(polite.style.height, '1px');
        assert.equal(polite.style.overflow, 'hidden');
        assert.equal(assertive.style.width, '1px');
        assert.equal(assertive.style.overflow, 'hidden');
    });

    await t.test('routes polite and assertive announcements to their respective live regions', async () => {
        const env = createMockDomEnv();
        const announcer = loadAnnouncer(env);

        const polite = env.document.getElementById(announcer.POLITE_ID);
        const assertive = env.document.getElementById(announcer.ASSERTIVE_ID);

        announcer.announce('Added to queue', { politeness: 'polite', delayMs: 5 });
        announcer.announce('Network connection lost', { politeness: 'assertive', delayMs: 5 });

        await wait(25);

        assert.equal(polite.textContent, 'Added to queue');
        assert.equal(assertive.textContent, 'Network connection lost');
    });

    await t.test('clears and reinserts textContent so identical consecutive messages re-announce', async () => {
        const env = createMockDomEnv();
        const announcer = loadAnnouncer(env);
        const polite = env.document.getElementById(announcer.POLITE_ID);

        announcer.announce('No songs found', { politeness: 'polite', delayMs: 5 });
        await wait(20);
        assert.equal(polite.textContent, 'No songs found');

        // Re-announce the exact same message
        announcer.announce('No songs found', { politeness: 'polite', delayMs: 15 });
        assert.equal(polite.textContent, '', 'Region must be cleared immediately before reinserting identical message');

        await wait(30);
        assert.equal(polite.textContent, 'No songs found', 'Identical message must be reinserted after delay');
    });

    await t.test('throttles high-frequency progress updates by key and allows force:true for completion', async () => {
        const env = createMockDomEnv();
        const announcer = loadAnnouncer(env);
        const polite = env.document.getElementById(announcer.POLITE_ID);

        const r1 = announcer.announce('Matching 1 of 10 tracks', {
            politeness: 'polite',
            key: 'spotify-import-progress',
            throttleMs: 1000,
            delayMs: 5
        });
        const r2 = announcer.announce('Matching 2 of 10 tracks', {
            politeness: 'polite',
            key: 'spotify-import-progress',
            throttleMs: 1000,
            delayMs: 5
        });
        const r3 = announcer.announce('Matching 3 of 10 tracks', {
            politeness: 'polite',
            key: 'spotify-import-progress',
            throttleMs: 1000,
            delayMs: 5
        });

        assert.equal(r1, true, 'First progress announcement should succeed');
        assert.equal(r2, false, 'Second rapid progress announcement should be throttled');
        assert.equal(r3, false, 'Third rapid progress announcement should be throttled');

        await wait(20);
        assert.equal(polite.textContent, 'Matching 1 of 10 tracks');

        // Completion bypasses throttle with force: true
        const rFinal = announcer.announce('Matched 10 of 10 tracks', {
            politeness: 'polite',
            key: 'spotify-import-progress',
            throttleMs: 1000,
            force: true,
            delayMs: 5
        });
        assert.equal(rFinal, true, 'Forced completion announcement must bypass throttle');
        await wait(20);
        assert.equal(polite.textContent, 'Matched 10 of 10 tracks');
    });

    await t.test('deduplicates when dedupe:true is enabled and ignores empty messages', () => {
        const env = createMockDomEnv();
        const announcer = loadAnnouncer(env);

        assert.equal(announcer.announce('   '), false);
        assert.equal(announcer.announce(''), false);

        assert.equal(announcer.announce('Loading...', { key: 'status', dedupe: true, delayMs: 5 }), true);
        assert.equal(announcer.announce('Loading...', { key: 'status', dedupe: true, delayMs: 5 }), false);
        assert.equal(announcer.announce('Done', { key: 'status', dedupe: true, delayMs: 5 }), true);
    });

    await t.test('sleepTimer.cancel announces cancellation only for active non-silent cancellations', async () => {
        const env = createMockDomEnv();
        const announcer = loadAnnouncer(env);

        const toasts = [];
        env.sandbox.ui = {
            showToast: (msg, type) => {
                toasts.push({ msg, type });
                announcer.announce(msg, { politeness: type === 'error' ? 'assertive' : 'polite', delayMs: 5 });
            },
            toggleSleepTimerModal: () => {}
        };
        env.sandbox.audio = { volume: 1 };
        env.sandbox.player = { pause: () => {} };

        const timerCode = read('src/js/timer.js');
        vm.runInContext(timerCode, env.sandbox, { filename: 'src/js/timer.js' });
        const sleepTimer = env.window.sleepTimer;

        const announcements = [];
        const origAnnounce = announcer.announce;
        announcer.announce = (msg, opts) => {
            announcements.push({ msg, opts });
            return origAnnounce(msg, { ...opts, delayMs: 5 });
        };

        // Cancelling when inactive should not announce
        sleepTimer.cancel();
        assert.equal(announcements.length, 0, 'Cancelling an inactive timer must not announce');

        // Starting calls internal silent cancel -> only start toast announces
        sleepTimer.start(15);
        assert.equal(announcements.length, 1);
        assert.match(announcements[0].msg, /Sleep timer set for 15 minutes/);

        // Extending announces via toast
        sleepTimer.extend(5);
        assert.equal(announcements.length, 2);
        assert.match(announcements[1].msg, /Sleep timer extended by 5 min/);

        // User-initiated cancel announces cancellation politely
        sleepTimer.cancel();
        assert.equal(announcements.length, 3);
        assert.equal(announcements[2].msg, 'Sleep timer cancelled');
        assert.equal(announcements[2].opts.politeness, 'polite');

        // Finishing calls silent cancel -> only finish toast announces
        sleepTimer.start(1);
        announcements.length = 0;
        sleepTimer.finish();
        assert.equal(announcements.length, 1);
        assert.match(announcements[0].msg, /Sleep timer finished/);
    });

    await t.test('build pipeline, HTML markup, and module integrations satisfy WCAG 4.1.3 contracts', () => {
        const buildScript = read('scripts/build-web.mjs');
        assert.ok(
            buildScript.includes("'src/js/announcer.js'"),
            'build-web.mjs must include src/js/announcer.js'
        );
        assert.ok(
            buildScript.indexOf("'src/js/announcer.js'") < buildScript.indexOf("'src/js/ui.js'"),
            'build-web.mjs must include src/js/announcer.js before src/js/ui.js'
        );

        const indexHtml = read('index.html');
        const toastContainerMatch = indexHtml.match(/<div id="toast-container"[^>]*>/);
        assert.ok(toastContainerMatch, '#toast-container must exist in index.html');
        assert.ok(!/aria-live/i.test(toastContainerMatch[0]), '#toast-container must remain purely visual without aria-live');

        const statusTimerMatch = indexHtml.match(/<p id="sleep-timer-status-text"[^>]*>/);
        const badgeTimerMatch = indexHtml.match(/<span id="sleep-timer-badge-text"[^>]*>/);
        assert.ok(statusTimerMatch && /role="timer"/.test(statusTimerMatch[0]), '#sleep-timer-status-text must have role="timer"');
        assert.ok(!/aria-live/i.test(statusTimerMatch[0]), '#sleep-timer-status-text must not have aria-live');
        assert.ok(badgeTimerMatch && /role="timer"/.test(badgeTimerMatch[0]), '#sleep-timer-badge-text must have role="timer"');
        assert.ok(!/aria-live/i.test(badgeTimerMatch[0]), '#sleep-timer-badge-text must not have aria-live');

        const uiJs = read('src/js/ui.js');
        assert.ok(uiJs.includes("type === 'error' || type === 'warning'"), 'ui.showToast must route error and warning assertively');
        assert.ok(uiJs.includes("key: 'vibe-mix-status'"), 'ui.submitVibeMix must announce generation stages');

        const searchJs = read('src/js/search.js');
        assert.ok(searchJs.includes("announce('No songs found'"), 'Quick search must announce empty state');
        assert.ok(searchJs.includes("announce('No results found.'"), 'Full search must announce empty state');

        const spotifyJs = read('src/js/spotify.js');
        assert.ok(spotifyJs.includes("politeness: 'assertive', key: 'spotify-import-error'"), 'Spotify import must announce extraction errors assertively');
        assert.ok(spotifyJs.includes("throttleMs: 2500"), 'Spotify import must throttle progress milestones');
        assert.ok(spotifyJs.includes("force: true"), 'Spotify import must force final matched count announcement');

        const feedbackHtml = read('feedback/index.html');
        assert.ok(feedbackHtml.includes('<script defer src="../src/js/announcer.js"></script>'), 'feedback/index.html must load announcer.js deferred');
        assert.ok(feedbackHtml.includes('id="successHeading" tabindex="-1"'), 'feedback/index.html success heading must have tabindex="-1"');
        assert.ok(feedbackHtml.includes("announce('Submitting...'"), 'feedback/index.html must announce Submitting...');
        assert.ok(feedbackHtml.includes("politeness: 'assertive', key: 'feedback-error'"), 'feedback/index.html must announce errors assertively');
        assert.ok(feedbackHtml.includes('successHeading.focus()'), 'feedback/index.html must move focus to #successHeading on success');

        const authHtml = read('auth.html');
        assert.ok(authHtml.includes('<script defer src="src/js/announcer.js"></script>'), 'auth.html must load announcer.js deferred');
        assert.ok(authHtml.includes("announceStatus(\"Sign-in didn't finish. \" + message, 'assertive')"), 'auth.html must announce showError/showRetry assertively');
        assert.ok(authHtml.includes("announceStatus(\"Checking your D'Verse session…\", 'polite')"), 'auth.html must announce session check politely');
        assert.ok(authHtml.includes("announceStatus('Choosing your Google account. Opening the Google account picker.', 'polite')"), 'auth.html must announce OAuth launch politely');

        const wrappedHtml = read('wrapped/index.html');
        assert.ok(
            wrappedHtml.includes('id="wrapped-toast"') &&
            wrappedHtml.includes('role="status"') &&
            wrappedHtml.includes('aria-live="polite"') &&
            wrappedHtml.includes('aria-atomic="true"'),
            'wrapped/index.html must keep its polite status live region intact and aligned with ARIA22'
        );
    });
});

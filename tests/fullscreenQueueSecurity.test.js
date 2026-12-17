const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTestEnvironment } = require('./testHarness');

function decodeHtmlAttr(val) {
    return String(val)
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function parseAttributes(attrText) {
    const attrs = new Map();
    const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m;
    while ((m = re.exec(attrText)) !== null) {
        const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
        attrs.set(m[1], decodeHtmlAttr(rawVal));
    }
    return attrs;
}

function makeParsedElement(tagName, attrs, container) {
    const dataset = {};
    for (const [k, v] of attrs.entries()) {
        if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            dataset[camel] = v;
        }
    }
    const el = {
        tagName: tagName.toUpperCase(),
        attributes: attrs,
        dataset,
        parentElement: container,
        getAttribute(name) {
            return attrs.has(name) ? attrs.get(name) : null;
        },
        closest(selector) {
            if (selector === 'button[data-like-song-id]') {
                return this.tagName === 'BUTTON' && attrs.has('data-like-song-id') ? this : null;
            }
            if (selector === '[data-queue-store-id]') {
                return attrs.has('data-queue-store-id') ? this : null;
            }
            return null;
        }
    };
    return el;
}

function loadUiSandbox() {
    const listeners = [];
    let renderedHtml = '';
    const parsedButtons = [];
    const parsedRows = [];

    const queueCont = {
        id: 'fullscreen-queue-list',
        dataset: {},
        get innerHTML() {
            return renderedHtml;
        },
        set innerHTML(html) {
            renderedHtml = String(html || '');
            parsedButtons.length = 0;
            parsedRows.length = 0;
            const btnRe = /<button\b([^>]*)>/gi;
            let bm;
            while ((bm = btnRe.exec(renderedHtml)) !== null) {
                const attrs = parseAttributes(bm[1]);
                if (attrs.has('data-like-song-id')) {
                    parsedButtons.push(makeParsedElement('button', attrs, queueCont));
                }
                if (attrs.has('data-queue-store-id')) {
                    parsedRows.push(makeParsedElement('button', attrs, queueCont));
                }
            }
            const divRe = /<div\b([^>]*)>/gi;
            let dm;
            while ((dm = divRe.exec(renderedHtml)) !== null) {
                const attrs = parseAttributes(dm[1]);
                if (attrs.has('data-queue-store-id')) {
                    parsedRows.push(makeParsedElement('div', attrs, queueCont));
                }
            }
        },
        addEventListener(type, handler) {
            listeners.push({ type, handler });
        },
        contains(node) {
            return parsedButtons.includes(node) || parsedRows.includes(node);
        },
        dispatchClick(target) {
            let stopped = false;
            const event = {
                type: 'click',
                target,
                stopPropagation() { stopped = true; }
            };
            for (const l of listeners) {
                if (l.type === 'click') l.handler.call(queueCont, event);
            }
            return { stopped };
        }
    };

    const countCont = { id: 'fullscreen-queue-count', textContent: '' };

    const toggleLikeCalls = [];
    const playSongByIdCalls = [];
    let storeSeq = 0;

    const sandbox = {
        console,
        document: {
            getElementById(id) {
                if (id === 'fullscreen-queue-list') return queueCont;
                if (id === 'fullscreen-queue-count') return countCont;
                return null;
            },
            createElement() {
                return { innerHTML: '', value: '' };
            }
        },
        window: {},
        state: {
            userQueue: [],
            queue: [],
            idx: 0,
            likedIds: []
        },
        player: {
            isLiked: () => false,
            toggleLike: (songId) => { toggleLikeCalls.push(songId); }
        },
        songStore: {
            add: () => `store_${++storeSeq}`
        },
        sanitizeImageUrl: (url) => url,
        playSongById: (storeId) => { playSongByIdCalls.push(storeId); }
    };
    sandbox.window = sandbox;

    const utilsCode = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'utils.js'), 'utf8');
    const uiCode = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'ui.js'), 'utf8');

    const ctx = vm.createContext(sandbox);
    vm.runInContext(`${utilsCode}\n${uiCode}\nglobalThis.__ui = ui; globalThis.__utils = utils;`, ctx);

    return {
        ui: sandbox.__ui,
        state: sandbox.state,
        queueCont,
        countCont,
        listeners,
        parsedButtons,
        parsedRows,
        toggleLikeCalls,
        playSongByIdCalls
    };
}

test('Fullscreen Queue Like Button XSS & Delegation Security Suite', async (t) => {
    await t.test('escapes quotes in track IDs so attributes cannot be injected on Like button', () => {
        const ctx = loadUiSandbox();
        const markerId = 'track-1" data-xss-marker="1" data-rest="';
        ctx.state.userQueue = [{
            id: markerId,
            name: 'Inert Verification Track',
            artist: 'Test Artist',
            duration: 180,
            img: 'DTunes.svg'
        }];
        ctx.state.queue = [];
        ctx.state.idx = 0;

        ctx.ui.updateFullscreenQueue();

        const likeButtons = ctx.parsedButtons.filter((b) => b.getAttribute('data-like-song-id') !== null);
        assert.equal(likeButtons.length, 1);
        for (const btn of ctx.parsedButtons) {
            assert.equal(btn.getAttribute('onclick'), null, 'must not render inline onclick on fullscreen queue buttons');
        }
        const likeBtn = likeButtons[0];
        assert.equal(likeBtn.getAttribute('data-xss-marker'), null, 'must not inject data-xss-marker attribute');
        assert.equal(likeBtn.getAttribute('onclick'), null, 'must not render inline onclick on Like button');
        assert.equal(likeBtn.dataset.likeSongId, markerId, 'dataset.likeSongId must round-trip exact track ID');

        // Verify clicking the Like button invokes player.toggleLike(markerId) and stops propagation without triggering row playback
        const { stopped } = ctx.queueCont.dispatchClick(likeBtn);
        assert.equal(stopped, true, 'Like click must call event.stopPropagation()');
        assert.deepEqual(ctx.toggleLikeCalls, [markerId]);
        assert.deepEqual(ctx.playSongByIdCalls, [], 'Like click must not trigger playSongById');
    });

    await t.test('handles null, undefined, and numeric s.id values safely', () => {
        const ctx = loadUiSandbox();
        ctx.state.userQueue = [
            { id: null, name: 'Null ID', artist: 'A', duration: 60, img: 'DTunes.svg' },
            { id: undefined, name: 'Undef ID', artist: 'B', duration: 60, img: 'DTunes.svg' },
            { id: 0, name: 'Zero ID', artist: 'C', duration: 60, img: 'DTunes.svg' },
            { id: 4299, name: 'Numeric ID', artist: 'D', duration: 60, img: 'DTunes.svg' }
        ];

        ctx.ui.updateFullscreenQueue();

        const likeButtons = ctx.parsedButtons.filter((b) => b.getAttribute('data-like-song-id') !== null);
        assert.equal(likeButtons.length, 4);
        assert.equal(likeButtons[0].dataset.likeSongId, '');
        assert.equal(likeButtons[1].dataset.likeSongId, '');
        assert.equal(likeButtons[2].dataset.likeSongId, '0');
        assert.equal(likeButtons[3].dataset.likeSongId, '4299');
    });

    await t.test('clicking a queue row invokes playSongById and repeated renders do not bind duplicate listeners', () => {
        const ctx = loadUiSandbox();
        ctx.state.userQueue = [
            { id: 'song-safe-1', name: 'Safe Track', artist: 'Artist', duration: 120, img: 'DTunes.svg' }
        ];

        ctx.ui.updateFullscreenQueue();
        ctx.ui.updateFullscreenQueue();
        ctx.ui.updateFullscreenQueue();

        assert.equal(ctx.listeners.length, 1, 'delegated click listener must only be bound once');

        const row = ctx.parsedRows[0];
        assert.ok(row, 'rendered row must have data-queue-store-id');
        assert.equal(row.getAttribute('onclick'), null, 'row must not use inline onclick');

        ctx.queueCont.dispatchClick(row);
        assert.equal(ctx.playSongByIdCalls.length, 1);
        assert.equal(ctx.playSongByIdCalls[0], row.dataset.queueStoreId);
        assert.deepEqual(ctx.toggleLikeCalls, []);
    });

    await t.test('dverseClient songFromTrack prevents dtunes_tracks.metadata.id from overriding effectiveId', async () => {
        const env = createTestEnvironment();
        const sandbox = env.window;
        sandbox.window = sandbox;
        sandbox.document = env.document;
        sandbox.localStorage = env.localStorage;
        sandbox.sessionStorage = env.sessionStorage;
        sandbox.navigator = env.navigator;
        sandbox.fetch = env.fetch;
        sandbox.URLSearchParams = URLSearchParams;
        sandbox.location = {
            origin: 'https://tunes.d-verse.in',
            pathname: '/',
            search: '',
            hash: '',
            href: 'https://tunes.d-verse.in/'
        };
        sandbox.console = console;
        sandbox.setTimeout = setTimeout;
        sandbox.clearTimeout = clearTimeout;
        sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
            constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; }
        };

        const poisonedMetadataId = 'poison" data-xss-marker="1" onclick="alert(1)';
        const dbTrackId = 'canonical-track-id-123';

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({
                        data: { session: { user: { id: 'user-1' } } },
                        error: null
                    }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
                },
                from: (table) => ({
                    select: () => ({
                        eq: () => ({
                            order: async () => {
                                if (table === 'dtunes_likes') {
                                    return {
                                        data: [{
                                            track_id: dbTrackId,
                                            created_at: '2026-01-01T00:00:00Z',
                                            dtunes_tracks: {
                                                id: dbTrackId,
                                                title: 'Canonical Title',
                                                artist: 'Canonical Artist',
                                                duration_ms: 210000,
                                                artwork_url: 'DTunes.svg',
                                                source: 'jiosaavn',
                                                metadata: {
                                                    id: poisonedMetadataId,
                                                    url: 'https://evil.example.com/hijack.mp3',
                                                    album: 'Canonical Album',
                                                    language: 'english',
                                                    year: 2025,
                                                    extraField: 'should-be-stripped'
                                                }
                                            }
                                        }],
                                        error: null
                                    };
                                }
                                return { data: [], error: null };
                            }
                        })
                    })
                })
            })
        };

        const dverseCode = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'dverseClient.js'), 'utf8');
        const vmCtx = vm.createContext(sandbox);
        vm.runInContext(dverseCode, vmCtx);

        const likes = await sandbox.dverse.dtunes.listLikes();
        assert.equal(likes.length, 1);
        assert.equal(likes[0].id, dbTrackId, 'metadata.id must not overwrite canonical effectiveId');
        assert.equal(likes[0].url, undefined, 'metadata.url must never be copied from shared metadata');
        assert.equal(likes[0].extraField, undefined, 'arbitrary untrusted metadata fields must be stripped');
        assert.equal(likes[0].album, 'Canonical Album', 'allowlisted album field should be preserved');
        assert.equal(likes[0].language, 'english', 'allowlisted language field should be preserved');
        assert.equal(likes[0].year, 2025, 'allowlisted year field should be preserved');
    });
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Desktop player bar dock, opaque inspector rail, sharp lyrics, and opaque fullscreen CSS', () => {
    const html = read('index.html');
    const css = read('src/css/styles.css');
    const stateJs = read('src/js/state.js');
    const cspJs = read('src/js/csp-handlers.js');

    // Requirement 1: Desktop now-playing dock inside #player-card
    const cardStart = html.indexOf('id="player-card"');
    const dockIdx = html.indexOf('id="player-now-playing-dock"');
    const leftGroupIdx = html.indexOf('id="player-left-group"');
    assert.ok(cardStart > 0 && dockIdx > cardStart && leftGroupIdx > dockIdx, '#player-now-playing-dock must sit in the left zone of #player-card before #player-left-group');
    assert.ok(stateJs.includes('ui.syncDesktopPlayerDock()'), 'deviceMode.apply must call ui.syncDesktopPlayerDock()');

    // Requirement 2: Right-side inspector rail reserves width next to <main>
    assert.match(
        css,
        /html\[data-ui-mode="desktop"\]\s+body\.queue-sidebar-active\s+#main-container\s*\{[^}]*margin-right:/s,
        'Opening inspector rail on desktop must reserve layout width next to #main-container'
    );
    assert.match(
        css,
        /html\[data-ui-mode="desktop"\]\s+#queue-anchor\s*\{[^}]*position:\s*fixed\s*!important;/s,
        'Desktop #queue-anchor must dock as a fixed right-side inspector rail'
    );

    // Requirement 3: High-opacity dark scrim (>= 96% alpha) with preserved ink grain & ridge
    const scrimMatch = css.match(/--mezzotint-scrim-bg:\s*rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/);
    assert.ok(scrimMatch, 'styles.css must define --mezzotint-scrim-bg');
    assert.ok(parseFloat(scrimMatch[1]) >= 0.96, `--mezzotint-scrim-bg alpha must be >= 0.96 (got ${scrimMatch[1]})`);
    assert.match(css, /#player-card\s*\{[^}]*background:\s*var\(--mezzotint-scrim-bg\)/s, '#player-card must use --mezzotint-scrim-bg');
    assert.match(css, /#queue-expandable-area\s*\{[^}]*background:\s*var\(--mezzotint-scrim-bg\)/s, '#queue-expandable-area must use --mezzotint-scrim-bg');

    // Requirement 4: Inactive .lyric-line elements have no blur filter and higher opacity
    assert.doesNotMatch(css, /\.lyric-line(?:\.past)?\s*\{[^}]*filter:\s*blur\(/s, 'Inactive .lyric-line and .lyric-line.past must not apply blur filter');
    assert.doesNotMatch(css, /#sidebar-lyrics-scroll\s+\.lyric-line\s*\{[^}]*filter:\s*blur\(/s, 'Sidebar inactive .lyric-line must not apply blur filter');
    assert.doesNotMatch(css, /#fullscreen-lyrics-scroll\s+\.lyric-line\s*\{[^}]*filter:\s*blur\(/s, 'Fullscreen inactive .lyric-line must not apply blur filter');

    // Requirement 5: #fullscreen-player has fully opaque #08080c base background
    assert.match(css, /#fullscreen-player\s*\{[^}]*background:\s*(?:#08080c|var\(--dt-bg-elevated\));/s, '#fullscreen-player must use opaque #08080c background');

    // Requirement 6 & 7: Overflow menu markup & CSP handlers (no inline onclick/style)
    assert.ok(html.includes('id="queue-row-menu"'), 'index.html must include #queue-row-menu');
    assert.ok(html.includes('data-action="ui.runQueueMenuAction" data-arg="like"'), 'Queue row menu must include Like action');
    assert.ok(html.includes('data-action="ui.runQueueMenuAction" data-arg="move-up"'), 'Queue row menu must include Move up action');
    assert.ok(html.includes('data-action="ui.runQueueMenuAction" data-arg="move-down"'), 'Queue row menu must include Move down action');
    assert.ok(html.includes('data-action="ui.runQueueMenuAction" data-arg="remove"'), 'Queue row menu must include Remove action');
    assert.ok(cspJs.includes("case 'ui.openQueueRowMenu':"), 'csp-handlers.js must wire ui.openQueueRowMenu');
    assert.ok(cspJs.includes("case 'ui.runQueueMenuAction':"), 'csp-handlers.js must wire ui.runQueueMenuAction');
    assert.match(css, /\.queue-more-btn\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/s, '.queue-more-btn must maintain >= 44x44px touch target');
    assert.match(css, /\.queue-row-menu-item\s*\{[^}]*min-height:\s*44px;/s, '.queue-row-menu-item must maintain >= 44px touch target');
});

test('ui.createQueuePill renders only drag handle, play trigger, and single More actions button; overflow menu runs Like, Move up/down, and Remove', () => {
    const uiSrc = read('src/js/ui.js');
    const createQueuePillSrc = uiSrc.slice(
        uiSrc.indexOf('createQueuePill: (song, section, index) => {'),
        uiSrc.indexOf('createAutoplayQueuePill: (song, index) => {')
    );
    const menuSrc = uiSrc.slice(
        uiSrc.indexOf('_queueRowMenuState:'),
        uiSrc.indexOf('showMoreQueue: () => {')
    );

    const songs = [
        { id: 't1', name: 'First Song', artist: 'Artist 1', img: '1.jpg' },
        { id: 't2', name: 'Second Song', artist: 'Artist 2', img: '2.jpg' }
    ];
    const store = new Map([['st_0', songs[0]], ['st_1', songs[1]]]);
    const calls = [];
    const makeEl = (id) => {
        const attrs = new Map();
        const classes = new Set(['hidden']);
        return {
            id,
            disabled: false,
            textContent: '',
            style: {},
            offsetWidth: 216,
            offsetHeight: 200,
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
                contains: (c) => classes.has(c)
            },
            setAttribute: (k, v) => attrs.set(k, String(v)),
            getAttribute: (k) => attrs.get(k) ?? null,
            removeAttribute: (k) => attrs.delete(k),
            getBoundingClientRect: () => ({ right: 1200, bottom: 300, top: 256 }),
            querySelector: () => null,
            querySelectorAll: () => [],
            focus: () => {}
        };
    };

    const nodes = new Map([
        ['queue-row-menu', makeEl('queue-row-menu')],
        ['qrm-like-btn', makeEl('qrm-like-btn')],
        ['qrm-like-label', makeEl('qrm-like-label')],
        ['qrm-move-up-btn', makeEl('qrm-move-up-btn')],
        ['qrm-move-down-btn', makeEl('qrm-move-down-btn')],
        ['qrm-remove-btn', makeEl('qrm-remove-btn')]
    ]);

    const ctx = {
        FALLBACK_ART: 'DTunes.svg',
        state: { userQueue: [songs[0], songs[1]], queue: [], idx: 0, shuffle: false },
        utils: { escapeHtml: (s) => String(s || ''), escapeJs: (s) => String(s || '') },
        songStore: {
            add: (s) => (s.id === 't1' ? 'st_0' : 'st_1'),
            get: (id) => store.get(id) || null
        },
        deviceMode: { isMobileUI: () => false },
        player: {
            isLiked: (id) => id === 't1',
            likeSong: (id) => calls.push(['like', id]),
            removeFromQueue: (sec, idx) => calls.push(['remove', sec, idx])
        },
        window: { innerWidth: 1280, innerHeight: 800 },
        document: {
            body: { classList: { add() {}, remove() {} } },
            getElementById: (id) => nodes.get(id) || null,
            addEventListener: () => {}
        },
        calls,
        console
    };
    vm.createContext(ctx);
    vm.runInContext(
        `const ui = {
            moveQueueItem: (sec, idx, dir) => { calls.push(['move', sec, idx, dir]); return true; },
            ${createQueuePillSrc}
            ${menuSrc}
        }; globalThis.ui = ui;`,
        ctx
    );

    const rowHtml = ctx.ui.createQueuePill(songs[0], 'manual', 0);
    assert.match(rowHtml, /class="queue-drag-handle/);
    assert.match(rowHtml, /class="queue-more-btn/);
    assert.doesNotMatch(rowHtml, /queue-move-btn/, 'Inline move up/down buttons must not crowd the queue row');
    assert.doesNotMatch(rowHtml, /player\.removeFromQueue/, 'Inline remove button must not crowd the queue row');
    assert.doesNotMatch(rowHtml, /onclick=/i, 'Queue row must not contain inline event handlers');

    const trigger = makeEl('trigger-0');
    ctx.ui.openQueueRowMenu('manual', 0, 'st_0', trigger, {});
    assert.equal(nodes.get('queue-row-menu').classList.contains('hidden'), false);
    assert.equal(nodes.get('qrm-like-label').textContent, 'Unlike song');
    assert.equal(nodes.get('qrm-move-up-btn').disabled, true, 'First manual item cannot move up');
    assert.equal(nodes.get('qrm-move-down-btn').disabled, false, 'First manual item can move down');

    ctx.ui.runQueueMenuAction('move-down');
    ctx.ui.openQueueRowMenu('manual', 1, 'st_1', trigger, {});
    assert.equal(nodes.get('qrm-like-label').textContent, 'Like song');
    assert.equal(nodes.get('qrm-move-up-btn').disabled, false);
    assert.equal(nodes.get('qrm-move-down-btn').disabled, true);
    ctx.ui.runQueueMenuAction('like');
    ctx.ui.openQueueRowMenu('manual', 1, 'st_1', trigger, {});
    ctx.ui.runQueueMenuAction('remove');

    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
        ['move', 'manual', 0, 1],
        ['like', 't2'],
        ['remove', 'manual', 1]
    ]);
});

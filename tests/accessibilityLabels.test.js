const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const feedbackHtml = fs.readFileSync(path.join(ROOT, 'feedback', 'index.html'), 'utf8');
const searchJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'search.js'), 'utf8');
const uiJs = fs.readFileSync(path.join(ROOT, 'src', 'js', 'ui.js'), 'utf8');

function extractTagById(html, id) {
    const re = new RegExp(`<([a-zA-Z0-9-]+)\\b[^>]*\\bid="${id}"[^>]*>`, 'i');
    const match = html.match(re);
    return match ? match[0] : null;
}

function getAttr(tag, name) {
    if (!tag) return null;
    const re = new RegExp(`\\b${name}="([^"]*)"`, 'i');
    const match = tag.match(re);
    return match ? match[1] : null;
}

function createUiSandbox() {
    const elementsById = new Map();
    const selectorResults = new Map();

    function makeMockElement(id) {
        const attrs = {};
        const classes = new Set();
        const el = {
            id,
            _innerHTML: '',
            textContent: '',
            value: '',
            dataset: {},
            style: {},
            className: '',
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                toggle: (c, force) => {
                    if (force === undefined) {
                        if (classes.has(c)) classes.delete(c);
                        else classes.add(c);
                    } else if (force) {
                        classes.add(c);
                    } else {
                        classes.delete(c);
                    }
                },
                contains: (c) => classes.has(c)
            },
            setAttribute(k, v) { attrs[k] = String(v); },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
            get innerHTML() { return this._innerHTML; },
            set innerHTML(val) { this._innerHTML = String(val); },
            querySelectorAll() { return []; }
        };
        return el;
    }

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        URLSearchParams,
        window: {},
        navigator: { onLine: true, userAgent: 'node-test' },
        localStorage: {
            _store: {},
            getItem(k) { return this._store[k] ?? null; },
            setItem(k, v) { this._store[k] = String(v); },
            removeItem(k) { delete this._store[k]; }
        },
        document: {
            getElementById(id) {
                if (!elementsById.has(id)) elementsById.set(id, makeMockElement(id));
                return elementsById.get(id);
            },
            querySelectorAll(sel) {
                return selectorResults.get(sel) || [];
            },
            querySelector() { return null; },
            addEventListener() {},
            documentElement: { style: { setProperty() {} } },
            body: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } }
        },
        utils: {
            escapeHtml: (str) => String(str ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;'),
            escapeJs: (str) => String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        },
        songStore: {
            _n: 0,
            add() { return `song_${++this._n}`; }
        },
        state: {
            playlists: {},
            playlistStyles: {},
            username: 'Guest User',
            downloadedSongs: {}
        },
        FALLBACK_ART: 'DTunes.svg',
        __elementsById: elementsById,
        __selectorResults: selectorResults,
        __makeMockElement: makeMockElement
    };
    sandbox.window = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(
        `${searchJs}\n${uiJs}\nglobalThis.__exports = { ui, reviewsManager, PLAYLIST_COVER_COLORS, PLAYLIST_COVER_COLOR_LABELS, PLAYLIST_COVER_ICONS, PLAYLIST_COVER_ICON_LABELS, PLAYLIST_COVER_SHAPES };`,
        sandbox
    );

    return sandbox;
}

test('index.html: all 9 previously unlabeled form controls have programmatic labels', () => {
    const labelForControls = [
        { id: 'edit-username-input', expectedText: 'Your Name' },
        { id: 'pl-song-search', expectedText: 'Search songs to add to playlist' },
        { id: 'sp-link-input', expectedText: 'Spotify playlist, album, or track link' },
        { id: 'custom-timer-input', expectedText: 'Custom sleep timer minutes' },
        { id: 'edit-pl-name-input', expectedText: 'Playlist Name' },
        { id: 'search-input', expectedText: 'Search songs, albums, and artists' },
        { id: 'library-filter-input', expectedText: 'Filter library' }
    ];

    for (const { id, expectedText } of labelForControls) {
        const labelRe = new RegExp(`<label\\b[^>]*\\bfor="${id}"[^>]*>([^<]+)</label>`, 'i');
        const match = indexHtml.match(labelRe);
        assert.ok(match, `Missing <label for="${id}"> in index.html`);
        assert.equal(match[1].trim(), expectedText, `Unexpected label text for #${id}`);
        assert.ok(extractTagById(indexHtml, id), `Input #${id} must exist in index.html`);
    }

    const labelledByControls = [
        { id: 'vibe-infuse-taste', labelledBy: 'vibe-infuse-taste-label', describedBy: 'vibe-infuse-taste-desc' },
        { id: 'setting-audio-quality', labelledBy: 'setting-audio-quality-label', describedBy: 'setting-audio-quality-desc' }
    ];

    for (const { id, labelledBy, describedBy } of labelledByControls) {
        const tag = extractTagById(indexHtml, id);
        assert.ok(tag, `Control #${id} must exist in index.html`);
        assert.equal(getAttr(tag, 'aria-labelledby'), labelledBy, `#${id} must reference ${labelledBy}`);
        assert.equal(getAttr(tag, 'aria-describedby'), describedBy, `#${id} must reference ${describedBy}`);
        assert.ok(extractTagById(indexHtml, labelledBy), `Referenced label #${labelledBy} must exist`);
        assert.ok(extractTagById(indexHtml, describedBy), `Referenced description #${describedBy} must exist`);
    }
});

test('index.html: static icon buttons, avatars, Beta 1.5 Label in Name, and picker groups are accessible', () => {
    // 1. Sleep timer modal close button
    assert.match(
        indexHtml,
        /<button\b[^>]*onclick="ui\.toggleSleepTimerModal\(false\)"[^>]*aria-label="Close Sleep Timer"[^>]*>\s*<svg\b[^>]*aria-hidden="true"/,
        'Sleep timer close button must expose aria-label and hide decorative SVG'
    );

    // 2. Playlist editor modal close button
    assert.match(
        indexHtml,
        /<button\b[^>]*onclick="ui\.togglePlaylistEditorModal\(false\)"[^>]*aria-label="Close Edit Playlist"[^>]*>\s*<svg\b[^>]*aria-hidden="true"/,
        'Playlist editor close button must expose aria-label and hide decorative SVG'
    );

    // 3. Playlist delete button
    assert.match(
        indexHtml,
        /<button\b[^>]*id="playlist-btn-delete"[^>]*aria-label="Delete playlist"[^>]*>\s*<svg\b[^>]*aria-hidden="true"/,
        '#playlist-btn-delete must expose aria-label and hide decorative SVG'
    );

    // 4. Five review star selector buttons + group semantics
    const starGroupTag = extractTagById(indexHtml, 'review-star-selector');
    assert.equal(getAttr(starGroupTag, 'role'), 'group');
    assert.ok(extractTagById(indexHtml, getAttr(starGroupTag, 'aria-labelledby')));
    for (let i = 1; i <= 5; i++) {
        assert.match(
            indexHtml,
            new RegExp(`<button\\b[^>]*class="star-btn[^"]*"[^>]*data-value="${i}"[^>]*aria-label="Rate ${i} out of 5 stars"[^>]*aria-pressed="${i === 5 ? 'true' : 'false'}"[^>]*>\\s*<svg\\b[^>]*aria-hidden="true"`),
            `Review star button ${i} must have aria-label, aria-pressed, and aria-hidden SVG`
        );
    }

    // 5. Header and mobile avatars have alt=""
    const headerAvatar = extractTagById(indexHtml, 'header-avatar');
    const mobileAvatar = extractTagById(indexHtml, 'mobile-nav-avatar');
    assert.equal(getAttr(headerAvatar, 'alt'), '', '#header-avatar must have alt=""');
    assert.equal(getAttr(mobileAvatar, 'alt'), '', '#mobile-nav-avatar must have alt=""');

    // 6. Beta 1.5 button satisfies WCAG 2.5.3 Label in Name
    const betaMatch = indexHtml.match(/<button\b([^>]*class="beta-label[^"]*"[^>]*)>([^<]+)<\/button>/);
    assert.ok(betaMatch, 'Beta 1.5 button must exist with .beta-label class');
    const visibleText = betaMatch[2].trim();
    const ariaLabel = getAttr(`<button ${betaMatch[1]}>`, 'aria-label');
    assert.equal(visibleText, 'Beta 1.5');
    assert.equal(ariaLabel, 'Beta 1.5 changelog');
    assert.ok(ariaLabel.toLowerCase().startsWith(visibleText.toLowerCase()), 'aria-label must start with visible label');

    // 7. Playlist cover picker containers have role="group" and valid aria-labelledby
    const pickerIds = [
        'pl-color-picker', 'pl-icon-picker', 'pl-shape-picker',
        'edit-pl-color-picker', 'edit-pl-icon-picker', 'edit-pl-shape-picker'
    ];
    for (const id of pickerIds) {
        const tag = extractTagById(indexHtml, id);
        assert.equal(getAttr(tag, 'role'), 'group', `#${id} must have role="group"`);
        const labelledBy = getAttr(tag, 'aria-labelledby');
        assert.ok(labelledBy && extractTagById(indexHtml, labelledBy), `#${id} must reference a valid label element`);
    }
});

test('all <img> tags in index.html, feedback/index.html, and src/js/ui.js define an alt attribute', () => {
    for (const [name, content] of [['index.html', indexHtml], ['feedback/index.html', feedbackHtml], ['src/js/ui.js', uiJs]]) {
        const imgs = content.match(/<img\b[^>]*>/g) || [];
        assert.ok(imgs.length > 0, `${name} should contain img tags`);
        for (const img of imgs) {
            assert.match(img, /\balt\s*=/, `Missing alt attribute in ${name}: ${img.slice(0, 100)}`);
        }
    }
});

test('feedback/index.html: star ratings use labeled native buttons and Category uses fieldset/legend', () => {
    const starGroupTag = extractTagById(feedbackHtml, 'starRating');
    assert.equal(getAttr(starGroupTag, 'role'), 'group');
    assert.ok(extractTagById(feedbackHtml, getAttr(starGroupTag, 'aria-labelledby')));

    for (let i = 1; i <= 5; i++) {
        assert.match(
            feedbackHtml,
            new RegExp(`<button\\s+type="button"\\s+class="star"\\s+data-value="${i}"\\s+aria-label="Rate ${i} out of 5 stars"\\s+aria-pressed="${i === 5 ? 'true' : 'false'}"><span aria-hidden="true">&#9733;</span></button>`),
            `Feedback star ${i} must be a native button with aria-label and aria-pressed`
        );
    }

    assert.doesNotMatch(feedbackHtml, /<span\s+class="star"/, 'Clickable span stars must be replaced with native buttons');
    assert.match(
        feedbackHtml,
        /<fieldset\b[^>]*>\s*<legend\b[^>]*>Category<\/legend>[\s\S]*?name="category"[\s\S]*?<\/fieldset>/,
        'Category radio group must be wrapped in <fieldset> and <legend>'
    );
    assert.match(feedbackHtml, /setAttribute\('aria-pressed'/, 'feedback/index.html must update aria-pressed on star selection');
});

test('src/js/search.js and src/js/ui.js: shared cover picker helper, card renderers, and review stars expose accessible names and state', () => {
    const sandbox = createUiSandbox();
    const {
        ui,
        reviewsManager,
        PLAYLIST_COVER_COLORS,
        PLAYLIST_COVER_COLOR_LABELS,
        PLAYLIST_COVER_ICONS,
        PLAYLIST_COVER_ICON_LABELS,
        PLAYLIST_COVER_SHAPES
    } = sandbox.__exports;

    // 1. Every cover color and icon has a human-readable label and aria-hidden SVG
    for (const color of PLAYLIST_COVER_COLORS) {
        assert.ok(PLAYLIST_COVER_COLOR_LABELS[color], `Missing color label for ${color}`);
    }
    for (const [key, svg] of Object.entries(PLAYLIST_COVER_ICONS)) {
        assert.ok(PLAYLIST_COVER_ICON_LABELS[key], `Missing icon label for ${key}`);
        assert.match(svg, /aria-hidden="true"/, `Icon SVG ${key} must have aria-hidden="true"`);
    }

    // 2. Shared cover picker helper outputs accessible buttons with aria-label & aria-pressed
    const colorEl = sandbox.__makeMockElement('pl-color-picker');
    const iconEl = sandbox.__makeMockElement('pl-icon-picker');
    const shapeEl = sandbox.__makeMockElement('pl-shape-picker');

    ui.renderPlaylistCoverPickers({
        colorEl,
        iconEl,
        shapeEl,
        selectedColor: '#22c55e',
        selectedIcon: 'Headphones',
        selectedShape: 'Star',
        shapes: PLAYLIST_COVER_SHAPES,
        colorLabelId: 'pl-color-label',
        iconLabelId: 'pl-icon-label',
        shapeLabelId: 'pl-shape-label',
        colorClass: (sel) => (sel ? 'selected' : 'unselected'),
        iconClass: (sel) => (sel ? 'selected' : 'unselected'),
        shapeClass: (sel) => (sel ? 'selected' : 'unselected')
    });

    assert.equal(colorEl.getAttribute('role'), 'group');
    assert.equal(colorEl.getAttribute('aria-labelledby'), 'pl-color-label');
    assert.match(colorEl.innerHTML, /data-color="#22c55e" aria-label="Cover color: Emerald Green" aria-pressed="true"/);
    assert.match(colorEl.innerHTML, /data-color="#0ea5e9" aria-label="Cover color: Ocean Blue" aria-pressed="false"/);

    assert.equal(iconEl.getAttribute('role'), 'group');
    assert.equal(iconEl.getAttribute('aria-labelledby'), 'pl-icon-label');
    assert.match(iconEl.innerHTML, /data-icon="Headphones" aria-label="Cover icon: Headphones" aria-pressed="true"/);
    assert.match(iconEl.innerHTML, /data-icon="MusicNote" aria-label="Cover icon: Music note" aria-pressed="false"/);

    assert.equal(shapeEl.getAttribute('role'), 'group');
    assert.equal(shapeEl.getAttribute('aria-labelledby'), 'pl-shape-label');
    assert.match(shapeEl.innerHTML, /data-shape="Star" aria-pressed="true"/);
    assert.match(shapeEl.innerHTML, /data-shape="Circle" aria-pressed="false"/);

    // 3. updatePlaylistCoverPickerSelection toggles aria-pressed
    ui.editingPlaylistStyle = { color: '#0ea5e9', icon: 'MusicNote', shape: 'Circle' };
    const mockColorBtns = PLAYLIST_COVER_COLORS.map((c) => {
        const b = sandbox.__makeMockElement('');
        b.dataset = { color: c };
        return b;
    });
    sandbox.__selectorResults.set('#edit-pl-color-picker button', mockColorBtns);
    ui.selectEditingColor('#ef4444');
    for (const b of mockColorBtns) {
        assert.equal(b.getAttribute('aria-pressed'), b.dataset.color === '#ef4444' ? 'true' : 'false');
    }

    // 4. Card renderers & abstract cover markup include contextual aria-labels and alt=""
    const forYouHtml = ui.createForYouCard({ id: '1', name: 'Midnight City', artist: 'M83', img: 'cover.jpg' });
    assert.match(forYouHtml, /<img\b[^>]*alt=""/);
    assert.match(forYouHtml, /<button\b[^>]*aria-label="Play Midnight City"[^>]*>\s*<svg\b[^>]*aria-hidden="true"/);

    const discoverHtml = ui.createDiscoverCard({
        key: 'daily-1',
        title: 'Chill Synthwave',
        subtitle: 'Late night vibes',
        songs: [{ img: 'a.jpg' }, { img: 'b.jpg' }, { img: 'c.jpg' }]
    });
    const discoverImgs = discoverHtml.match(/<img\b[^>]*>/g) || [];
    assert.equal(discoverImgs.length, 3);
    for (const img of discoverImgs) assert.match(img, /\balt=""/);
    assert.match(discoverHtml, /<button\b[^>]*aria-label="Play Chill Synthwave"[^>]*>\s*<svg\b[^>]*aria-hidden="true"/);

    const abstractHtml = ui.generateAbstractCoverMarkup(
        { title: 'Focus Flow' },
        [{ img: '1.jpg' }, { img: '2.jpg' }, { img: '3.jpg' }, { img: '4.jpg' }]
    );
    const abstractImgs = abstractHtml.match(/<img\b[^>]*>/g) || [];
    assert.equal(abstractImgs.length, 4);
    for (const img of abstractImgs) assert.match(img, /\balt=""/);

    // 5. reviewsManager.setSubmitRating updates aria-pressed on all 5 stars
    const mockStarBtns = [1, 2, 3, 4, 5].map((n) => {
        const b = sandbox.__makeMockElement('');
        b.dataset = { value: String(n) };
        return b;
    });
    sandbox.__selectorResults.set('#review-star-selector .star-btn', mockStarBtns);
    reviewsManager.setSubmitRating(3);
    for (const b of mockStarBtns) {
        assert.equal(b.getAttribute('aria-pressed'), b.dataset.value === '3' ? 'true' : 'false');
    }
});

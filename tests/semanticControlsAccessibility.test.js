const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Static HTML: zero non-backdrop clickable div elements with onclick handlers', () => {
    const html = read('index.html');
    const divOnclicks = html.match(/<div\b[^>]*\bonclick="[^"]*"[^>]*>/gi) || [];
    const nonBackdrop = divOnclicks.filter((tag) => !/if\s*\(\s*event\.target\s*===\s*this\s*\)/.test(tag));
    assert.deepEqual(nonBackdrop, [], `Unexpected clickable divs in index.html: ${nonBackdrop.join('\n')}`);
});

test('Static HTML: header brand logo and changelog are sibling native buttons', () => {
    const html = read('index.html');
    assert.match(html, /<div id="app-logo"[^>]*>/);
    assert.doesNotMatch(html, /<div id="app-logo"[^>]*onclick=/);
    assert.match(html, /<button type="button" id="app-logo-home-btn"[^>]*onclick="ui\.goHome\(\);"/);
    assert.match(html, /<button type="button" onclick="ui\.toggleChangelogModal\(true\);" class="beta-label/);
});

test('Static HTML: profile card and library featured tiles are native buttons', () => {
    const html = read('index.html');
    assert.match(html, /<button type="button"[^>]*onclick="ui\.toggleProfileModal\(true\); ui\.closeProfileDropdown\(\);"/);
    const tileMatches = html.match(/<button type="button"[^>]*class="[^"]*library-featured-tile[^"]*"/g) || [];
    assert.equal(tileMatches.length, 3, 'All three library featured tiles should be native buttons');
});

test('Static HTML: scrollable queue and history regions are keyboard focusable with semantics', () => {
    const html = read('index.html');
    assert.match(html, /id="queue-list"[^>]*tabindex="0"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-upnext"/);
    assert.match(html, /id="history-list"[^>]*tabindex="0"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-history"/);
    assert.match(html, /id="fullscreen-queue-list"[^>]*tabindex="0"[^>]*role="region"[^>]*aria-label="Upcoming queue"/);
});

test('Static HTML: fullscreen seek bar uses native range input matching main seek bar', () => {
    const html = read('index.html');
    assert.doesNotMatch(html, /id="fs-seek-bar-container"[^>]*onclick=/);
    assert.match(html, /<input type="range" id="fs-seek-bar"[^>]*aria-label="Seek track"[^>]*aria-valuetext=/);
});

test('Source JS: zero clickable div elements with onclick handlers in UI/search/ai-hub/lyrics/main', () => {
    for (const rel of ['src/js/ui.js', 'src/js/search.js', 'src/js/ai-hub.js', 'src/js/lyrics.js', 'src/js/main.js']) {
        const src = read(rel);
        const matches = src.match(/<div\b[^>]*\bonclick=/gi) || [];
        assert.deepEqual(matches, [], `Found clickable div in ${rel}: ${matches.join('\n')}`);
    }
});

test('Global keydown listener guards Space on buttons and ArrowUp/Down in scrollable regions', () => {
    const mainJs = read('src/js/main.js');
    assert.ok(mainJs.includes('isInteractiveControl'), 'main.js must guard Space key on interactive controls');
    assert.ok(mainJs.includes('if (isInteractiveControl) return;'), 'Space handler must return early on buttons/controls');
    assert.ok(mainJs.includes('scrollRegion'), 'main.js must guard ArrowUp/ArrowDown inside focusable scroll regions');
    assert.ok(mainJs.includes('if (scrollRegion) return;'), 'ArrowUp/ArrowDown handler must return early in scroll regions');
});

test('CSS: defines button reset, stretched-trigger overlay, focus-visible rings, and focus-within reveals', () => {
    const css = read('src/css/styles.css');
    assert.ok(css.includes('.btn-reset {'), 'styles.css must define .btn-reset');
    assert.ok(css.includes('.card-stretch-trigger::after {'), 'styles.css must define .card-stretch-trigger::after');
    assert.ok(css.includes('.card-action-elevated {'), 'styles.css must define .card-action-elevated');
    assert.ok(css.includes('#fs-seek-bar-container:has(#fs-seek-bar:focus-visible)'), 'styles.css must style fullscreen seek bar focus');
    assert.ok(css.includes('.sc-card:focus-within .sc-menu-btn'), 'styles.css must reveal song card menu button on focus-within');
    const uiJs = read('src/js/ui.js');
    assert.ok(uiJs.includes('md:group-focus-within:opacity-100'), 'createListRow must reveal hover actions on focus-within');
});

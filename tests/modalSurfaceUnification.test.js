const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/css/styles.css'), 'utf8');
const glassIosCss = fs.readFileSync(path.join(ROOT, 'src/css/glass-ios.css'), 'utf8');

const ALL_MODAL_IDS = [
    'profile-modal',
    'playlist-modal',
    'vibe-mix-modal',
    'playlist-selector-modal',
    'equalizer-modal',
    'spotify-modal',
    'ytmusic-modal',
    'sleep-timer-modal',
    'playlist-editor-modal',
    'changelog-modal',
    'share-modal',
    'ai-report-modal',
    'review-submit-modal',
];

function extractModalCardClasses(html, modalId) {
    const marker = `id="${modalId}"`;
    const idx = html.indexOf(marker);
    assert.notEqual(idx, -1, `Expected #${modalId} in index.html`);
    const afterOpenTag = html.indexOf('>', idx);
    assert.notEqual(afterOpenTag, -1, `Expected closing bracket for #${modalId}`);
    const snippet = html.slice(afterOpenTag + 1, afterOpenTag + 400);
    const childDivMatch = snippet.match(/<div\s+[^>]*class="([^"]+)"/);
    assert.ok(childDivMatch, `Expected direct card <div> inside #${modalId}`);
    return childDivMatch[1].trim().split(/\s+/);
}

test('all 13 modal dialogs use .mezzotint-modal-card without conflicting legacy surface classes', () => {
    for (const modalId of ALL_MODAL_IDS) {
        const classes = extractModalCardClasses(indexHtml, modalId);
        assert.ok(
            classes.includes('mezzotint-modal-card'),
            `#${modalId} card must include .mezzotint-modal-card (got: ${classes.join(' ')})`
        );
        assert.ok(
            !classes.includes('glass-panel'),
            `#${modalId} card must not include legacy .glass-panel`
        );
        assert.ok(
            !classes.includes('changelog-glass-card'),
            `#${modalId} card must not include legacy .changelog-glass-card`
        );
        assert.ok(
            !classes.includes('rounded-2xl') && !classes.includes('rounded-3xl'),
            `#${modalId} card must not override .mezzotint-modal-card border-radius with Tailwind rounded-* utilities`
        );
    }
});

test('no .changelog-glass-card references remain in index.html, styles.css, or glass-ios.css', () => {
    assert.equal(indexHtml.includes('changelog-glass-card'), false, 'index.html must not contain changelog-glass-card');
    assert.equal(stylesCss.includes('changelog-glass-card'), false, 'src/css/styles.css must not contain changelog-glass-card');
    assert.equal(glassIosCss.includes('changelog-glass-card'), false, 'src/css/glass-ios.css must not contain changelog-glass-card');
});

test('no orphaned modal .glass-panel selectors remain and glass-ios.css unifies on .mezzotint-modal-card', () => {
    for (const modalId of ALL_MODAL_IDS) {
        assert.equal(
            stylesCss.includes(`#${modalId} .glass-panel`),
            false,
            `src/css/styles.css must not keep orphaned #${modalId} .glass-panel selector`
        );
        assert.equal(
            glassIosCss.includes(`#${modalId} .glass-panel`),
            false,
            `src/css/glass-ios.css must not keep orphaned #${modalId} .glass-panel selector`
        );
    }

    assert.ok(
        glassIosCss.includes('html[data-os="android"][data-ui-mode="mobile"] .mezzotint-modal-card'),
        'src/css/glass-ios.css must target .mezzotint-modal-card on Android mobile'
    );
    assert.ok(
        glassIosCss.includes('html[data-os="ios"] .mezzotint-modal-card'),
        'src/css/glass-ios.css must target .mezzotint-modal-card on iOS'
    );
});

test('non-modal .glass-panel chrome selectors remain intact in src/css/styles.css', () => {
    for (const selector of ['header.glass-panel', '#mobile-nav', '#player-card', '#profile-dropdown', '#context-menu']) {
        assert.ok(stylesCss.includes(selector), `src/css/styles.css must preserve ${selector}`);
    }
});

test('#ai-report-modal preserves amber accent border without double border class', () => {
    const classes = extractModalCardClasses(indexHtml, 'ai-report-modal');
    assert.ok(classes.includes('mezzotint-modal-card'));
    assert.ok(classes.includes('border-amber-500/30') || classes.includes('border-dt-warning/30'));
    assert.equal(classes.includes('border'), false, '#ai-report-modal should tint .mezzotint-modal-card border via border-amber-500/30 without redundant border utility');
});

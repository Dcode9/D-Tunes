'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MockElement, createTestEnvironment } = require('./testHarness');

const ROOT = path.join(__dirname, '..');

function loadOverlayA11yInEnv(env, extraGlobals = {}) {
    const code = fs.readFileSync(path.join(ROOT, 'src/js/overlay-a11y.js'), 'utf8');
    // Wire focus() on MockElement to update env.document.activeElement
    const origFocus = MockElement.prototype.focus;
    MockElement.prototype.focus = function focus() {
        env.document.activeElement = this;
        return origFocus.call(this);
    };
    const sandbox = {
        window: env.window,
        document: env.document,
        console,
        setTimeout,
        clearTimeout,
        ...extraGlobals
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(code, sandbox, { filename: 'src/js/overlay-a11y.js' });
    return {
        overlayA11y: env.window.overlayA11y,
        cleanup() {
            MockElement.prototype.focus = origFocus;
        }
    };
}

test('Static HTML contracts: all 12 static modals expose dialog semantics and valid aria-labelledby', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const expectedModals = [
        ['profile-modal', 'profile-modal-title'],
        ['playlist-modal', 'playlist-modal-title'],
        ['vibe-mix-modal', 'vibe-mix-modal-title'],
        ['playlist-selector-modal', 'pl-sel-title'],
        ['equalizer-modal', 'equalizer-modal-title'],
        ['spotify-modal', 'spotify-modal-title'],
        ['ytmusic-modal', 'ytmusic-modal-title'],
        ['sleep-timer-modal', 'sleep-timer-modal-title'],
        ['playlist-editor-modal', 'playlist-editor-modal-title'],
        ['changelog-modal', 'changelog-modal-title'],
        ['ai-report-modal', 'ai-report-modal-title'],
        ['review-submit-modal', 'review-submit-modal-title'],
    ];

    for (const [modalId, headingId] of expectedModals) {
        const modalTagRe = new RegExp(`<div[^>]*id="${modalId}"[^>]*>`, 'i');
        const match = html.match(modalTagRe);
        assert.ok(match, `Expected modal #${modalId} in index.html`);
        const tag = match[0];
        assert.ok(tag.includes('role="dialog"'), `#${modalId} must have role="dialog"`);
        assert.ok(tag.includes('aria-modal="true"'), `#${modalId} must have aria-modal="true"`);
        assert.ok(tag.includes(`aria-labelledby="${headingId}"`), `#${modalId} must have aria-labelledby="${headingId}"`);
        assert.ok(html.includes(`id="${headingId}"`), `Heading #${headingId} must exist in index.html`);
    }

    // Icon-only close buttons in #sleep-timer-modal and #playlist-editor-modal
    assert.ok(html.includes('onclick="ui.toggleSleepTimerModal(false)"') && html.includes('aria-label="Close Sleep Timer"'),
        '#sleep-timer-modal close button must have aria-label');
    assert.ok(html.includes('onclick="ui.togglePlaylistEditorModal(false)"') && html.includes('aria-label="Close Edit Playlist"'),
        '#playlist-editor-modal close button must have aria-label');
});

test('Static HTML contracts: menus, semantic buttons, song details drawer, and about/#ios', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const aboutHtml = fs.readFileSync(path.join(ROOT, 'about/index.html'), 'utf8');

    // Context menu & profile dropdown
    assert.match(html, /<div[^>]*id="context-menu"[^>]*role="menu"/);
    assert.match(html, /<button[^>]*role="menuitem"[^>]*id="cm-play-next"/);
    const avatarBtnMatch = html.match(/<button[^>]*id="btn-header-avatar"[^>]*>/);
    assert.ok(avatarBtnMatch, 'index.html must contain #btn-header-avatar button');
    assert.ok(avatarBtnMatch[0].includes('aria-haspopup="menu"'), '#btn-header-avatar must declare aria-haspopup="menu"');
    assert.ok(avatarBtnMatch[0].includes('aria-expanded="false"'), '#btn-header-avatar must declare aria-expanded="false"');
    assert.ok(avatarBtnMatch[0].includes('aria-controls="profile-dropdown"'), '#btn-header-avatar must declare aria-controls="profile-dropdown"');
    assert.match(html, /<div[^>]*id="profile-dropdown"[^>]*role="menu"/);
    assert.match(html, /<button[^>]*type="button"[^>]*role="menuitem"[^>]*id="profile-identity-card-btn"/);

    // Song details trigger & drawer
    assert.match(html, /<button[^>]*type="button"[^>]*id="p-title"[^>]*aria-expanded="false"[^>]*aria-controls="song-details-drawer"/);
    assert.match(html, /<div[^>]*id="song-details-drawer"[^>]*role="region"[^>]*aria-labelledby="song-details-heading"/);
    assert.ok(html.includes('id="song-details-heading"'));

    // about/index.html #ios dialog
    assert.match(aboutHtml, /<div[^>]*id="ios"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="ios-dialog-title"/);
    assert.ok(aboutHtml.includes('id="ios-dialog-title"'));
});

test('Build order and main.js single Escape path contracts', () => {
    const buildScript = fs.readFileSync(path.join(ROOT, 'scripts/build-web.mjs'), 'utf8');
    const overlayIdx = buildScript.indexOf("'src/js/overlay-a11y.js'");
    const dverseIdx = buildScript.indexOf("'src/js/dverseClient.js'");
    assert.ok(overlayIdx !== -1, 'scripts/build-web.mjs must include src/js/overlay-a11y.js');
    assert.ok(overlayIdx < dverseIdx, 'src/js/overlay-a11y.js must be loaded before src/js/dverseClient.js');

    const mainJs = fs.readFileSync(path.join(ROOT, 'src/js/main.js'), 'utf8');
    const escapeCases = mainJs.match(/case\s+'escape'\s*:/g) || [];
    assert.equal(escapeCases.length, 1, 'src/js/main.js must contain only one case \'escape\': handler');
    const escapeCheckIdx = mainJs.indexOf("if (key === 'escape')");
    const inputReturnIdx = mainJs.indexOf("e.target.tagName === 'INPUT'");
    assert.ok(escapeCheckIdx !== -1 && escapeCheckIdx < inputReturnIdx,
        'Escape must be handled before the INPUT/TEXTAREA early return in src/js/main.js');
});

test('overlayA11y dialog lifecycle: focus move, Tab trap, background isolation excluding #toast-container, and focus return', () => {
    const env = createTestEnvironment();
    const { overlayA11y, cleanup } = loadOverlayA11yInEnv(env);
    try {
        const main = new MockElement('main', 'main-container');
        const toast = new MockElement('div', 'toast-container');
        const trigger = new MockElement('button', 'open-btn');
        main.appendChild(trigger);

        const dialog = new MockElement('div', 'profile-modal');
        const input = new MockElement('input', 'edit-username-input');
        const cancelBtn = new MockElement('button', 'cancel-btn');
        const saveBtn = new MockElement('button', 'save-btn');
        dialog.appendChild(input);
        dialog.appendChild(cancelBtn);
        dialog.appendChild(saveBtn);

        env.document.body.appendChild(main);
        env.document.body.appendChild(toast);
        env.document.body.appendChild(dialog);

        trigger.focus();
        assert.equal(env.document.activeElement, trigger);

        let closedCount = 0;
        overlayA11y.openDialog(dialog, {
            initialFocus: input,
            onClose: () => {
                closedCount++;
                overlayA11y.closeDialog(dialog);
            }
        });

        assert.equal(env.document.activeElement, input, 'Initial focus should move to input');
        assert.equal(main.getAttribute('aria-hidden'), 'true', 'Background sibling should be hidden via fallback');
        assert.equal(toast.getAttribute('aria-hidden'), null, '#toast-container must be excluded from isolation');
        assert.equal(dialog.getAttribute('aria-hidden'), null, 'Active dialog must not be hidden');

        // Tab wrap from last -> first
        saveBtn.focus();
        let tabPrevented = false;
        env.document.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, preventDefault: () => { tabPrevented = true; } });
        assert.equal(tabPrevented, true);
        assert.equal(env.document.activeElement, input, 'Tab from last focusable wraps to first');

        // Shift+Tab wrap from first -> last
        let shiftTabPrevented = false;
        env.document.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true, preventDefault: () => { shiftTabPrevented = true; } });
        assert.equal(shiftTabPrevented, true);
        assert.equal(env.document.activeElement, saveBtn, 'Shift+Tab from first focusable wraps to last');

        // Escape from INPUT closes dialog and restores focus to trigger
        input.focus();
        let escPrevented = false;
        env.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => { escPrevented = true; }, stopPropagation: () => {} });
        assert.equal(escPrevented, true);
        assert.equal(closedCount, 1);
        assert.equal(overlayA11y.hasOpenOverlay(), false);
        assert.equal(main.getAttribute('aria-hidden'), null, 'Background sibling should be restored on close');
        assert.equal(env.document.activeElement, trigger, 'Focus should return to trigger');
    } finally {
        overlayA11y.reset();
        cleanup();
    }
});

test('overlayA11y LIFO stacked dialogs: Escape closes only topmost overlay and restores parent', () => {
    const env = createTestEnvironment();
    const { overlayA11y, cleanup } = loadOverlayA11yInEnv(env);
    try {
        const trigger = new MockElement('button', 'root-trigger');
        const dialogA = new MockElement('div', 'vibe-mix-modal');
        const btnInA = new MockElement('button', 'open-report-btn');
        dialogA.appendChild(btnInA);

        const dialogB = new MockElement('div', 'ai-report-modal');
        const textareaInB = new MockElement('textarea', 'ai-report-details');
        dialogB.appendChild(textareaInB);

        env.document.body.appendChild(trigger);
        env.document.body.appendChild(dialogA);
        env.document.body.appendChild(dialogB);

        trigger.focus();
        overlayA11y.openDialog(dialogA, { initialFocus: btnInA });
        assert.equal(env.document.activeElement, btnInA);

        overlayA11y.openDialog(dialogB, { initialFocus: textareaInB });
        assert.equal(env.document.activeElement, textareaInB);
        assert.equal(dialogA.getAttribute('aria-hidden'), 'true', 'Lower dialog should be isolated while top dialog is open');
        assert.equal(dialogB.getAttribute('aria-hidden'), null);

        // First Escape closes B and restores focus to btnInA
        env.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(overlayA11y.getStack().length, 1);
        assert.equal(dialogA.getAttribute('aria-hidden'), null, 'Parent dialog should be un-isolated');
        assert.equal(env.document.activeElement, btnInA);

        // Second Escape closes A and restores focus to root trigger
        env.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(overlayA11y.hasOpenOverlay(), false);
        assert.equal(env.document.activeElement, trigger);
    } finally {
        overlayA11y.reset();
        cleanup();
    }
});

test('overlayA11y menu navigation: aria-expanded, ArrowDown/ArrowUp/Home/End, hidden item skip, and Escape', () => {
    const env = createTestEnvironment();
    const { overlayA11y, cleanup } = loadOverlayA11yInEnv(env);
    try {
        const trigger = new MockElement('button', 'btn-header-avatar');
        trigger.setAttribute('aria-expanded', 'false');

        const menu = new MockElement('div', 'profile-dropdown');
        menu.setAttribute('role', 'menu');
        const item1 = new MockElement('button', 'm1');
        item1.setAttribute('role', 'menuitem');
        const itemHidden = new MockElement('button', 'm-hidden');
        itemHidden.setAttribute('role', 'menuitem');
        itemHidden.classList.add('hidden');
        const item2 = new MockElement('button', 'm2');
        item2.setAttribute('role', 'menuitem');
        const item3 = new MockElement('button', 'm3');
        item3.setAttribute('role', 'menuitem');

        menu.appendChild(item1);
        menu.appendChild(itemHidden);
        menu.appendChild(item2);
        menu.appendChild(item3);

        trigger.focus();
        overlayA11y.openMenu(menu, { triggerEl: trigger });

        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(env.document.activeElement, item1);

        env.document.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(env.document.activeElement, item2, 'ArrowDown should skip hidden item');

        env.document.dispatchEvent({ type: 'keydown', key: 'End', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(env.document.activeElement, item3);

        env.document.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(env.document.activeElement, item1, 'ArrowDown from last wraps to first');

        env.document.dispatchEvent({ type: 'keydown', key: 'ArrowUp', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(env.document.activeElement, item3, 'ArrowUp from first wraps to last');

        env.document.dispatchEvent({ type: 'keydown', key: 'Home', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(env.document.activeElement, item1);

        env.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(env.document.activeElement, trigger);
    } finally {
        overlayA11y.reset();
        cleanup();
    }
});

test('overlayA11y disclosure: updates aria-expanded and closes on Escape restoring focus', () => {
    const env = createTestEnvironment();
    const { overlayA11y, cleanup } = loadOverlayA11yInEnv(env);
    try {
        const trigger = new MockElement('button', 'p-title');
        trigger.setAttribute('aria-expanded', 'false');
        const drawer = new MockElement('div', 'song-details-drawer');

        let closed = false;
        trigger.focus();
        overlayA11y.openDisclosure(drawer, {
            triggerEl: trigger,
            onClose: () => {
                closed = true;
                overlayA11y.closeDisclosure(drawer, { triggerEl: trigger });
            }
        });

        assert.equal(trigger.getAttribute('aria-expanded'), 'true');
        env.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
        assert.equal(closed, true);
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(env.document.activeElement, trigger);
    } finally {
        overlayA11y.reset();
        cleanup();
    }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const UIUI_CSS_FILES = [
    'src/css/ios-uiui-tokens.css',
    'src/css/ios-uiui-chrome.css',
    'src/css/ios-uiui-player.css',
    'src/css/ios-uiui-surfaces.css',
];

function checkBalancedDelimiters(css, label) {
    let braces = 0;
    let parens = 0;
    let brackets = 0;
    let inString = null;
    for (let i = 0; i < css.length; i++) {
        const ch = css[i];
        const prev = i > 0 ? css[i - 1] : '';
        if (inString) {
            if (ch === inString && prev !== '\\') inString = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            inString = ch;
            continue;
        }
        if (ch === '{') braces++;
        else if (ch === '}') braces--;
        else if (ch === '(') parens++;
        else if (ch === ')') parens--;
        else if (ch === '[') brackets++;
        else if (ch === ']') brackets--;

        assert.ok(braces >= 0, `${label}: unmatched closing '}' at offset ${i}`);
        assert.ok(parens >= 0, `${label}: unmatched closing ')' at offset ${i}`);
        assert.ok(brackets >= 0, `${label}: unmatched closing ']' at offset ${i}`);
    }
    assert.equal(inString, null, `${label}: unclosed string literal`);
    assert.equal(braces, 0, `${label}: unbalanced curly braces (${braces})`);
    assert.equal(parens, 0, `${label}: unbalanced parentheses (${parens})`);
    assert.equal(brackets, 0, `${label}: unbalanced square brackets (${brackets})`);
}

function assertColorMixHasFallback(rawCss, fileLabel) {
    const clean = stripComments(rawCss);
    const regex = /color-mix\(/g;
    let match;
    while ((match = regex.exec(clean)) !== null) {
        const idx = match.index;
        // Skip feature-query test headers like `@supports (color: color-mix(...)) {`
        const priorAtSupports = clean.lastIndexOf('@supports', idx);
        if (priorAtSupports !== -1 && !clean.slice(priorAtSupports, idx).includes('{')) {
            continue;
        }

        const blockStart = clean.lastIndexOf('{', idx);
        const insideBlockBefore = clean.slice(blockStart + 1, idx);
        const propColonRel = insideBlockBefore.lastIndexOf(':');
        const prevSemiRel = insideBlockBefore.lastIndexOf(';', Math.max(0, propColonRel - 1));
        const propName = insideBlockBefore.slice(prevSemiRel + 1, propColonRel).trim().split(/\s+/).pop();

        // If inside an `@supports (color: color-mix(...))` block, check prior rule for fallback
        const outerSupports = clean.lastIndexOf('@supports', blockStart);
        if (outerSupports !== -1) {
            const supportsHeader = clean.slice(outerSupports, clean.indexOf('{', outerSupports));
            if (supportsHeader.includes('color-mix(')) {
                const priorCss = clean.slice(0, outerSupports);
                assert.ok(
                    propName && priorCss.includes(`${propName}:`) && /rgba?\(/.test(priorCss),
                    `${fileLabel}: @supports color-mix() for '${propName || 'unknown'}' must have a prior rgba()/rgb() fallback`
                );
                continue;
            }
        }

        const blockPrefix = prevSemiRel >= 0 ? insideBlockBefore.slice(0, prevSemiRel + 1) : '';
        assert.ok(
            propName && blockPrefix.includes(`${propName}:`) && /rgba?\(/.test(blockPrefix),
            `${fileLabel}: color-mix() for '${propName || 'unknown'}' must be preceded by a solid rgba()/rgb() fallback for Safari 15`
        );
    }
}

test('Android MZB rules remain isolated in src/css/glass-ios.css with required iOS guards intact', () => {
    const glassIos = stripComments(read('src/css/glass-ios.css'));

    // Zero html[data-os="ios"] selectors may share a declaration block referencing --mzb-*
    const blockRegex = /([^{}]+)\{([^{}]*)\}/g;
    let match;
    while ((match = blockRegex.exec(glassIos)) !== null) {
        const selector = match[1].trim();
        const body = match[2];
        if (selector.includes('data-os="ios"')) {
            assert.ok(
                !body.includes('--mzb-'),
                `iOS selector must not share an Android --mzb-* block: ${selector}`
            );
        }
    }

    // Core Android MZB tokens & rules remain intact
    assert.ok(glassIos.includes('--mzb-fill:'), 'Android --mzb-fill token must remain intact');
    assert.ok(glassIos.includes('--mzb-deep:'), 'Android --mzb-deep token must remain intact');
    assert.ok(glassIos.includes('--mzb-fx:'), 'Android --mzb-fx token must remain intact');
    assert.ok(
        glassIos.includes('html[data-os="android"][data-ui-mode="mobile"] header.glass-panel'),
        'Android floating header rule must remain intact'
    );
    assert.ok(
        glassIos.includes('html[data-os="android"][data-ui-mode="mobile"] #mobile-nav'),
        'Android bottom nav rule must remain intact'
    );
    assert.ok(
        glassIos.includes('html[data-os="android"][data-ui-mode="mobile"] #player-card'),
        'Android player card rule must remain intact'
    );

    // Two test-required iOS compositor/layout guards remain intact
    assert.match(
        glassIos,
        /html\[data-os="ios"\]\[data-ui-mode="mobile"\]\s+body:not\(\.mobile-player-open\)\s+#player-card\s*\{\s*display:\s*none\s*!important;/,
        'Collapsed iOS #player-card guard must remain in glass-ios.css'
    );
    assert.match(
        glassIos,
        /html\[data-os="ios"\]\[data-ui-mode="mobile"\]\s+body\.mobile-keyboard-open:not\(\.mobile-player-open\)\s+#player-footer:not\(\.opacity-0\)\s*\{[^}]*transform:\s*none\s*!important/s,
        'iOS keyboard-open transform guard must remain in glass-ios.css'
    );
});

test('All 4 ios-uiui-*.css modules exist, are well-formed, isolated from Android, and Safari 15 safe', () => {
    const definedTokens = new Set();
    const usedTokens = new Set();

    for (const rel of UIUI_CSS_FILES) {
        const fullPath = path.join(ROOT, rel);
        assert.ok(fs.existsSync(fullPath), `${rel} must exist`);
        const raw = read(rel);
        const clean = stripComments(raw);

        checkBalancedDelimiters(clean, rel);
        assert.ok(!clean.includes('data-os="android"'), `${rel} must not contain Android overrides`);
        assert.ok(
            !/\.mobile-tab-btn\.active(?![a-zA-Z0-9_-])/.test(clean),
            `${rel} must use .mobile-tab-btn.is-active instead of dead .mobile-tab-btn.active`
        );
        assert.ok(
            !/:last-child\b/.test(clean),
            `${rel} must not use :last-child (conflicts with haptics.js overlay label)`
        );
        assert.match(clean, /prefers-reduced-transparency:\s*reduce/, `${rel} must handle prefers-reduced-transparency`);
        assert.match(clean, /prefers-reduced-motion:\s*reduce/, `${rel} must handle prefers-reduced-motion`);
        assertColorMixHasFallback(raw, rel);

        for (const m of clean.matchAll(/(--uiui-[a-z0-9-]+)\s*:/gi)) definedTokens.add(m[1]);
        for (const m of clean.matchAll(/var\(\s*(--uiui-[a-z0-9-]+)/gi)) usedTokens.add(m[1]);
    }

    const js = read('src/js/ios-liquid-glass.js');
    for (const m of js.matchAll(/setProperty\(\s*'(--uiui-[a-z0-9-]+)'/g)) definedTokens.add(m[1]);

    const missingTokens = [...usedTokens].filter((t) => !definedTokens.has(t));
    assert.deepEqual(missingTokens, [], `All referenced --uiui-* tokens must be defined (missing: ${missingTokens.join(', ')})`);
});

test('iOS UiUi CSS suppresses mezzotint grain, fixes active tabs & switch contrast, and covers all modals', () => {
    const tokens = stripComments(read('src/css/ios-uiui-tokens.css'));
    const chrome = stripComments(read('src/css/ios-uiui-chrome.css'));
    const player = stripComments(read('src/css/ios-uiui-player.css'));
    const surfaces = stripComments(read('src/css/ios-uiui-surfaces.css'));

    // Grain suppression on iOS
    assert.match(tokens, /html\[data-os="ios"\]\s*\{[^}]*--mezzotint-grain-overlay:\s*none/s, 'Must suppress --mezzotint-grain-overlay on iOS');
    assert.match(tokens, /\.fullscreen-mezzotint-grain\s*\{[^}]*background-image:\s*none\s*!important/s, 'Must suppress fullscreen mezzotint grain on iOS');

    // Toast lifted to top clear of mini-player
    assert.match(chrome, /#toast-container\s*\{[^}]*top:\s*var\(--uiui-toast-top/s, 'Mobile toast container must lift to --uiui-toast-top');

    // Active segmented tab fix (dead .active -> .is-active)
    assert.ok(player.includes('.mobile-tab-btn.is-active'), 'Player CSS must style .mobile-tab-btn.is-active');

    // #vibe-infuse-taste checked contrast fix (no white knob on white track)
    assert.ok(player.includes('#vibe-infuse-taste'), 'Player CSS must style #vibe-infuse-taste switch');
    assert.match(
        player,
        /#vibe-infuse-taste:checked[^{]*\{[^}]*(?:#30d158|var\(--uiui-success)/s,
        '#vibe-infuse-taste checked track must use iOS green contrast instead of white-on-white'
    );

    // Previously missed modals & dynamic modal coverage
    for (const sel of [
        '.mezzotint-modal-card',
        '.changelog-glass-card',
        '#vibe-mix-modal',
        '#ytmusic-modal',
        '#sleep-timer-modal',
        '#ai-report-modal',
        '#review-submit-modal',
        '#dtunes-mix-feedback-modal',
    ]) {
        assert.ok(surfaces.includes(sel), `ios-uiui-surfaces.css must cover ${sel}`);
    }
});

test('src/js/ios-liquid-glass.js gates on data-os=ios, protects Safari/WebKit/Firefox, implements Spring & LiquidLens, and is bundled', () => {
    const js = read('src/js/ios-liquid-glass.js');
    const distJs = read('dist/app.min.js');

    // Early iOS gate
    assert.match(
        js,
        /getAttribute\('data-os'\)\s*!==\s*'ios'\)\s*\{\s*return;/,
        'ios-liquid-glass.js must bail immediately when data-os !== ios'
    );

    // Strict Safari / iOS WebKit / Firefox exclusions for SVG backdrop-filter: url(#...)
    assert.match(js, /\/iP\(hone\|ad\|od\)\/i\.test\(ua\)/, 'Must exclude iOS WebKit devices from SVG backdrop refraction');
    assert.match(js, /Firefox\|FxiOS\|CriOS\|EdgiOS/, 'Must exclude Firefox & iOS third-party browsers from SVG backdrop refraction');
    assert.match(js, /\/Safari\/i\.test\(ua\)\s*&&\s*!\/Chrome\|Chromium\|Edg\\\//, 'Must exclude macOS Safari from SVG backdrop refraction');
    assert.match(js, /navigator\.platform === 'MacIntel'\s*&&\s*navigator\.maxTouchPoints > 1/, 'Must exclude iPadOS desktop-mode UA');

    // Exact Spring solver + LiquidLens hooks
    assert.ok(js.includes('springFromResponse') && js.includes('springFromSettlingDuration') && js.includes('springStep'), 'Must implement analytical Spring solver');
    assert.ok(js.includes('createLensScrubber') && js.includes('uiui-lens-lifted') && js.includes('uiui-lens-tracking'), 'Must implement LiquidLens scrubbing');
    assert.ok(js.includes("setAttribute('data-haptic', 'none')"), 'Must disable haptics.js cover labels on scrubbed tab controls');

    // Bundled into dist/app.min.js
    assert.ok(distJs.includes('dtunesIosGlass'), 'dist/app.min.js must bundle ios-liquid-glass.js');
    assert.ok(distJs.includes('uiui-glass-refract'), 'dist/app.min.js must include progressive Chromium refraction filter ID');
});

test('dist/glass-ios.min.css, index.html cache-busting & viewport-fit, and sw.js VERSION are wired and synchronized', () => {
    const distCss = read('dist/glass-ios.min.css');
    const html = read('index.html');
    const sw = read('sw.js');
    const build = read('scripts/build-web.mjs');

    // build-web.mjs cascade order
    const order = [
        "'src/css/glass-ios.css'",
        "'src/css/ios-uiui-tokens.css'",
        "'src/css/ios-uiui-chrome.css'",
        "'src/css/ios-uiui-player.css'",
        "'src/css/ios-uiui-surfaces.css'",
    ];
    let prevPos = -1;
    for (const entry of order) {
        const pos = build.indexOf(entry);
        assert.ok(pos > prevPos, `build-web.mjs must include ${entry} in exact cascade order`);
        prevPos = pos;
    }
    assert.ok(
        build.indexOf("'src/js/ios-liquid-glass.js'") > build.indexOf("'src/js/desktop.js'")
        && build.indexOf("'src/js/ios-liquid-glass.js'") < build.indexOf("'haptics.js'"),
        'build-web.mjs must place ios-liquid-glass.js after desktop.js and before haptics.js'
    );

    // dist/glass-ios.min.css includes both Android MZB & iOS UiUi tokens/rules
    for (const token of ['--mzb-fill', '--uiui-glass-fx-regular', '#vibe-infuse-taste', '#dtunes-mix-feedback-modal', '.mezzotint-modal-card']) {
        assert.ok(distCss.includes(token), `dist/glass-ios.min.css must contain ${token}`);
    }

    // index.html viewport-fit=cover and synchronized ?v= query strings
    assert.match(html, /<meta\s+name="viewport"[^>]*viewport-fit=cover/, 'index.html viewport meta must include viewport-fit=cover');
    const vMatches = [...html.matchAll(/(?:href|src)="dist\/(?:app\.min\.css|app\.min\.js|glass-ios\.min\.css)\?v=([^"]+)"/g)];
    assert.equal(vMatches.length, 5, 'Expected 5 versioned dist/ references in index.html');
    const versions = new Set(vMatches.map((m) => m[1]));
    assert.deepEqual([...versions], ['1.6.0-uiui'], `All 5 dist/ ?v= query strings must be synchronized to 1.6.0-uiui (got: ${[...versions].join(', ')})`);

    // sw.js VERSION bumped and shell intact
    assert.match(sw, /const VERSION = 'dtunes-shell-v1\.6\.0-uiui-1';/, 'sw.js VERSION must be bumped to dtunes-shell-v1.6.0-uiui-1');
    assert.ok(sw.includes("'/dist/glass-ios.min.css'"), 'sw.js must continue precaching /dist/glass-ios.min.css');
});

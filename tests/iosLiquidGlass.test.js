const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('iOS Liquid Glass: lazy-loads dist/glass-ios.min.js strictly on iOS / ?ios-glass', () => {
    const html = read('index.html');
    assert.ok(
        html.includes("lgScript.src = 'dist/glass-ios.min.js?v=1.6.0'"),
        'index.html must dynamically load dist/glass-ios.min.js only when data-os="ios" is active'
    );
    assert.ok(
        fs.existsSync(path.join(ROOT, 'dist/glass-ios.min.js')),
        'Compiled dist/glass-ios.min.js bundle must exist'
    );
    assert.ok(
        fs.existsSync(path.join(ROOT, 'dist/glass-ios.min.css')),
        'Compiled dist/glass-ios.min.css bundle must exist'
    );
});

test('iOS Liquid Glass: integrates React Bits GlassSurface/GlassGroup/GlassLens + UiUi controls', () => {
    const engine = read('src/js/liquid-glass-engine.js');
    const ios = read('src/js/liquid-glass-ios.js');
    const css = read('src/css/glass-ios.css');

    for (const sym of ['createSheet', 'createPiece', 'createLens', 'holdPiece', 'holdLens', 'wake']) {
        assert.ok(engine.includes(sym), `Engine must expose ${sym}`);
    }
    assert.ok(ios.includes("control: 'tabs'"), 'Mobile TabBar must use GlassLens tabs control');
    assert.ok(ios.includes("control: 'segments'"), 'Expanded player tabs must use GlassLens segments control');
    assert.ok(ios.includes("control: 'slider'"), 'Seekbar must use GlassLens slider control');
    assert.ok(ios.includes("control: 'switch'"), 'Toggle switches must use GlassLens switch control');
    assert.ok(ios.includes('mountGlassGroup'), 'Expanded player header must use GlassGroup metaball merging');
    assert.ok(css.includes('html[data-os="android"][data-ui-mode="mobile"]'), 'Android MZB rules must remain intact');
    assert.ok(css.includes('prefers-reduced-transparency: reduce'), 'Reduced transparency fallback must be preserved');
});

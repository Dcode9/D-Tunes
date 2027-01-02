const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('PWA manifest does not lock screen orientation (WCAG 2.2 SC 1.3.4)', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(raw);

    assert.ok(
        manifest.orientation === undefined || manifest.orientation === 'any',
        `manifest.json must omit "orientation" or set it to "any" to respect user rotation settings (found: ${JSON.stringify(manifest.orientation)})`
    );
    assert.equal(manifest.display, 'standalone', 'manifest.json must keep standalone display mode');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, 'manifest.json must retain app icons');
});

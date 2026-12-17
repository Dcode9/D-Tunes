const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function getBodyContent(html) {
  const match = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  assert.ok(match, 'HTML document must have a <body> element');
  return match[1];
}

function stripNonInteractiveLead(bodyHtml) {
  return bodyHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .trim();
}

test('Shared .skip-link and .sr-only utilities are defined and bundled across CSS targets', () => {
  const tokensCss = read('src/css/tokens.css');
  assert.match(tokensCss, /\.sr-only\s*\{[\s\S]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/, 'tokens.css must define .sr-only');
  assert.match(tokensCss, /\.skip-link\s*\{[\s\S]*position:\s*fixed[\s\S]*z-index:\s*9999/, 'tokens.css must define fixed .skip-link with z-index 9999');
  assert.match(tokensCss, /\.skip-link:focus,\s*\.skip-link:focus-visible\s*\{[\s\S]*outline:\s*2px solid var\(--focus/, 'tokens.css must style .skip-link focus ring');
  assert.match(tokensCss, /\.skip-link:focus,\s*\.skip-link:focus-visible\s*\{[\s\S]*box-shadow:\s*0 0 0 2px var\(--focus-halo/, 'tokens.css must include two-color focus halo on .skip-link');
  assert.match(tokensCss, /@media\s*\(forced-colors:\s*active\)[\s\S]*\.skip-link:focus/, 'tokens.css must include forced-colors support for .skip-link');

  const wrappedCss = read('src/css/wrapped.css');
  assert.match(wrappedCss, /@import\s+url\(['"]\.\/tokens\.css['"]\);/, 'src/css/wrapped.css must import ./tokens.css');

  const appMinCss = read('dist/app.min.css');
  assert.match(appMinCss, /\.skip-link\{[^}]*z-index:9999/, 'dist/app.min.css must contain bundled .skip-link with z-index:9999');
  assert.match(appMinCss, /\.skip-link:focus,\.skip-link:focus-visible\{/, 'dist/app.min.css must contain .skip-link focus rules');

  const wrappedMinCss = read('dist/wrapped.min.css');
  assert.match(wrappedMinCss, /\.skip-link\{[^}]*z-index:9999/, 'dist/wrapped.min.css must contain bundled .skip-link with z-index:9999');
  assert.match(wrappedMinCss, /\.skip-link:focus,\.skip-link:focus-visible\{/, 'dist/wrapped.min.css must contain .skip-link focus rules');
  assert.doesNotMatch(wrappedMinCss, /@import/, 'dist/wrapped.min.css must inline tokens.css without unresolved @import');

  const aboutHtml = read('about/index.html');
  assert.match(aboutHtml, /\.skip-link\{[^}]*z-index:9999/, 'about/index.html must include matching .skip-link styles');
  assert.match(aboutHtml, /\.skip-link:focus,\.skip-link:focus-visible\{[^}]*outline:2px solid var\(--focus,#8fc4ff\)/, 'about/index.html must include two-color focus ring for .skip-link');
  assert.match(aboutHtml, /@media\(forced-colors:active\)\{[^}]*\.skip-link:focus/, 'about/index.html must include forced-colors support for .skip-link');
});

test('All 7 routes expose a skip link as the first interactive element targeting a focusable <main>', () => {
  const routes = [
    { file: 'index.html', targetId: 'main-container' },
    { file: 'about/index.html', targetId: 'main-content' },
    { file: 'auth.html', targetId: 'main-content' },
    { file: 'downloads/index.html', targetId: 'main-content' },
    { file: 'feedback/index.html', targetId: 'main-content' },
    { file: 'privacy_policy/index.html', targetId: 'main-content' },
    { file: 'wrapped/index.html', targetId: 'main-content' },
  ];

  for (const { file, targetId } of routes) {
    const html = read(file);
    const body = stripNonInteractiveLead(getBodyContent(html));

    // Skip link must be the first interactive element in <body>
    const firstInteractive = body.match(/<(a|button|input|select|textarea)\b[^>]*>/i);
    assert.ok(firstInteractive, `${file} must have an interactive element in <body>`);
    assert.match(
      firstInteractive[0],
      new RegExp(`^<a\\b[^>]*class="[^"]*\\bskip-link\\b[^"]*"[^>]*href="#${targetId}"`, 'i'),
      `${file} first interactive element must be .skip-link targeting #${targetId}, got: ${firstInteractive[0]}`
    );

    // Matching skip link text
    assert.match(
      body,
      new RegExp(`<a\\b[^>]*class="[^"]*\\bskip-link\\b[^"]*"[^>]*href="#${targetId}"[^>]*>\\s*Skip to main content\\s*</a>`, 'i'),
      `${file} must include "Skip to main content" link pointing to #${targetId}`
    );

    // <main> element must have matching id and tabindex="-1"
    const mainTag = body.match(/<main\b[^>]*>/i);
    assert.ok(mainTag, `${file} must contain a <main> landmark`);
    assert.match(
      mainTag[0],
      new RegExp(`\\bid="${targetId}"`),
      `${file} <main> must have id="${targetId}", got: ${mainTag[0]}`
    );
    assert.match(
      mainTag[0],
      /\btabindex="-1"/,
      `${file} <main> must have tabindex="-1", got: ${mainTag[0]}`
    );
  }
});

test('index.html exposes a single sr-only h1 in #view-home, h2 on Wrapped banner, and h1 on every SPA view', () => {
  const html = read('index.html');

  // Extract #view-home slice up to #view-library
  const homeStart = html.indexOf('id="view-home"');
  const libraryStart = html.indexOf('id="view-library"');
  assert.ok(homeStart !== -1 && libraryStart > homeStart, '#view-home and #view-library must exist');
  const homeSlice = html.slice(homeStart, libraryStart);

  // One sr-only h1 ("D'Tunes Home") before any h2 or h3
  const homeHeadings = [...homeSlice.matchAll(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => ({
    tag: m[1].toLowerCase(),
    full: m[0],
    text: m[2].replace(/<[^>]+>/g, '').trim(),
  }));

  assert.ok(homeHeadings.length > 0, '#view-home must contain headings');
  assert.equal(homeHeadings[0].tag, 'h1', 'First heading in #view-home must be <h1>');
  assert.match(homeHeadings[0].full, /class="[^"]*\bsr-only\b[^"]*"/, '#view-home <h1> must have class="sr-only"');
  assert.equal(homeHeadings[0].text, "D'Tunes Home", '#view-home <h1> text must be "D\'Tunes Home"');

  const h1CountInHome = homeHeadings.filter((h) => h.tag === 'h1').length;
  assert.equal(h1CountInHome, 1, '#view-home must contain exactly one <h1>');

  // Wrapped 2026 banner heading must be h2, not h3
  const wrappedHeading = homeHeadings.find((h) => h.text.includes('Your 2026 in sound is ready.'));
  assert.ok(wrappedHeading, 'Wrapped 2026 banner heading must exist in #view-home');
  assert.equal(wrappedHeading.tag, 'h2', 'Wrapped 2026 banner heading must be <h2>');

  // Verify no skipped levels in static #view-home headings
  let prevLevel = 0;
  for (const h of homeHeadings) {
    const level = Number(h.tag.slice(1));
    assert.ok(
      level <= prevLevel + 1,
      `#view-home heading skipped a level: h${prevLevel} -> h${level} ("${h.text}")`
    );
    prevLevel = level;
  }

  // Every SPA view container must have an h1 primary heading
  const spaViews = [
    { id: 'view-home', nextId: 'view-library' },
    { id: 'view-library', nextId: 'view-search' },
    { id: 'view-search', nextId: 'view-playlist' },
    { id: 'view-playlist', nextId: 'view-album' },
    { id: 'view-album', nextId: 'view-artist' },
    { id: 'view-artist', nextId: 'view-stats' },
    { id: 'view-stats', nextId: 'view-settings' },
    { id: 'view-settings', nextId: 'view-reviews' },
    { id: 'view-reviews', nextId: '</main>' },
  ];

  for (const { id, nextId } of spaViews) {
    const start = html.indexOf(`id="${id}"`);
    const end = nextId === '</main>' ? html.indexOf('</main>', start) : html.indexOf(`id="${nextId}"`, start);
    assert.ok(start !== -1 && end > start, `SPA view #${id} must exist`);
    const slice = html.slice(start, end);
    const h1Matches = [...slice.matchAll(/<h1\b[^>]*>/gi)];
    assert.equal(h1Matches.length, 1, `SPA view #${id} must contain exactly one <h1>, found ${h1Matches.length}`);
  }
});

test('downloads/index.html has valid h1 -> h2 -> h3 heading hierarchy with zero h4 elements and matching CSS selectors', () => {
  const html = read('downloads/index.html');
  const body = getBodyContent(html);

  const headings = [...body.matchAll(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => ({
    level: Number(m[1].slice(1)),
    text: m[2].replace(/<[^>]+>/g, '').trim(),
  }));

  const h1s = headings.filter((h) => h.level === 1);
  const h4s = headings.filter((h) => h.level === 4);
  assert.equal(h1s.length, 1, 'downloads/index.html must have exactly one <h1>');
  assert.equal(h4s.length, 0, 'downloads/index.html must have zero <h4> elements');

  let prevLevel = 0;
  for (const h of headings) {
    assert.ok(
      h.level <= prevLevel + 1,
      `downloads/index.html skipped a heading level: h${prevLevel} -> h${h.level} ("${h.text}")`
    );
    prevLevel = h.level;
  }

  assert.match(html, /\.feature\s+h3\s*\{/, 'downloads/index.html CSS must style .feature h3');
  assert.match(html, /\.step\s+h3\s*\{/, 'downloads/index.html CSS must style .step h3');
  assert.doesNotMatch(html, /\.feature\s+h4\b/, 'downloads/index.html CSS must not reference stale .feature h4');
  assert.doesNotMatch(html, /\.step\s+h4\b/, 'downloads/index.html CSS must not reference stale .step h4');
});

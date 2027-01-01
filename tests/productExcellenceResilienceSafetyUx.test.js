const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function readFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// ============================================================================
// Solution 1: Actionable Playback Error & Mid-Stream Skip Toasts
// ============================================================================
test('Solution 1: playDirect classifies terminal startup errors and keeps AbortError silent', () => {
    const playerSrc = readFile('src/js/player.js');
    const uiSrc = readFile('src/js/ui.js');

    assert.ok(playerSrc.includes('NotAllowedError'), 'playDirect must handle NotAllowedError');
    assert.ok(playerSrc.includes('NotSupportedError'), 'playDirect must handle NotSupportedError');
    assert.ok(playerSrc.includes("error?.name !== 'AbortError'"), 'playDirect must keep AbortError silent');
    assert.ok(playerSrc.includes('ui.showPlaybackToast'), 'playDirect must invoke ui.showPlaybackToast');
    assert.ok(playerSrc.includes("label: 'Play'"), 'NotAllowedError toast must offer a Play action');
    assert.ok(playerSrc.includes("label: 'Retry'"), 'Network/decode error toast must offer a Retry action');
    assert.ok(playerSrc.includes("label: 'Skip'"), 'Error toast must offer a Skip action');

    // Stage 4 mid-stream skip notification in both normal and catch paths
    const skipToastMatches = playerSrc.match(/Skipped "\$\{skippedName\}" — audio stream interrupted/g) || [];
    assert.ok(skipToastMatches.length >= 2, 'Stage 4 recovery must notify user in both normal and catch skip paths');

    // showPlaybackToast features: single active toast (replaces existing), 6000ms, hover/focus pause, ARIA roles
    assert.ok(uiSrc.includes('showPlaybackToast:'), 'ui.js must define showPlaybackToast');
    assert.ok(uiSrc.includes('hidePlaybackToast:'), 'ui.js must define hidePlaybackToast');
    assert.ok(uiSrc.includes('ui.hidePlaybackToast()'), 'showPlaybackToast must replace any active playback toast');
    assert.ok(uiSrc.includes('mouseenter'), 'showPlaybackToast must pause auto-dismiss on hover');
    assert.ok(uiSrc.includes('focusin'), 'showPlaybackToast must pause auto-dismiss on focus');
    assert.ok(uiSrc.includes("setAttribute('role', isActionableError ? 'alert' : 'status')"), 'showPlaybackToast must set role="alert" for errors and role="status" for warnings');
    assert.ok(uiSrc.includes("setAttribute('aria-live', isActionableError ? 'assertive' : 'polite')"), 'showPlaybackToast must set aria-live appropriately');
});

// ============================================================================
// Solution 2: Tiered Undo Toast & Confirmation Sheet for Destructive Actions
// ============================================================================
test('Solution 2: Undo toast and confirmation sheet cover destructive actions and settings reset copy', () => {
    const uiSrc = readFile('src/js/ui.js');
    const playerSrc = readFile('src/js/player.js');
    const stateSrc = readFile('src/js/state.js');
    const shareSrc = readFile('src/js/share.js');
    const indexHtml = readFile('index.html');

    // Undo toast for playlist deletion, queue clear, history clear
    assert.ok(uiSrc.includes('showUndoToast:'), 'ui.js must define showUndoToast');
    assert.ok(uiSrc.includes("window.addEventListener('pagehide'"), 'deletePlaylist must flush pending deletion on pagehide');
    assert.ok(uiSrc.includes('state.playlists[name]'), 'deletePlaylist must guard against deleting a newly re-created same-name playlist');
    assert.ok(playerSrc.includes('Cleared ${removedCount} queued track'), 'clearQueue must show an undo toast');
    assert.ok(playerSrc.includes('Cleared listening history'), 'clearHistory must show an undo toast');

    // Confirmation dialog gates irreversible destructive actions
    assert.ok(stateSrc.includes('ui.confirmAction'), 'cloudLibrary.signOutAndPurgeAll must gate behind ui.confirmAction');
    assert.ok(shareSrc.includes('ui.confirmAction'), 'shareManager.revokePlaylistLink must gate behind ui.confirmAction');
    assert.ok(uiSrc.includes('ui.showConfirmDialog'), 'ui.clearAllData must gate behind ui.showConfirmDialog');

    // Settings reset card renamed accurately
    assert.ok(indexHtml.includes('Reset Browser Data'), 'Settings reset card heading must say Reset Browser Data');
    assert.ok(indexHtml.includes('Reset All Data'), 'Settings reset button must say Reset All Data');
    assert.ok(indexHtml.includes('id="confirm-action-modal"'), 'index.html must include #confirm-action-modal');
});

// ============================================================================
// Solution 3: Zero Native Dialogs & Inline Playlist Form Validation
// ============================================================================
test('Solution 3: Zero native window.confirm or alert calls remain in src/js/', () => {
    const jsDir = path.join(ROOT, 'src', 'js');
    const files = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'));
    const offenders = [];

    for (const file of files) {
        const content = fs.readFileSync(path.join(jsDir, file), 'utf8');
        if (/\bwindow\.(confirm|alert)\b|\b(?<![.\w])(confirm|alert)\s*\(/.test(content)) {
            offenders.push(file);
        }
    }

    assert.deepEqual(offenders, [], `Found native confirm/alert calls in: ${offenders.join(', ')}`);
});

test('Solution 3: Inline validation errors and single-step clearAllData with offline checkbox', () => {
    const indexHtml = readFile('index.html');
    const uiSrc = readFile('src/js/ui.js');

    assert.ok(indexHtml.includes('id="new-playlist-name-error"'), 'index.html must include #new-playlist-name-error');
    assert.ok(indexHtml.includes('id="edit-pl-name-error"'), 'index.html must include #edit-pl-name-error');
    assert.ok(uiSrc.includes('setFieldError:'), 'ui.js must define setFieldError');
    assert.ok(uiSrc.includes('clearFieldError:'), 'ui.js must define clearFieldError');
    assert.ok(uiSrc.includes("setAttribute('aria-invalid', 'true')"), 'setFieldError must set aria-invalid="true"');
    assert.ok(uiSrc.includes("setAttribute('aria-describedby', errorId)"), 'setFieldError must wire aria-describedby');
    assert.ok(uiSrc.includes('Also remove all saved offline downloads'), 'clearAllData must include optional offline downloads checkbox');
    assert.ok(uiSrc.includes("ui.showToast(\"D'Tunes browser data has been reset.\""), 'clearAllData must confirm completion with a toast instead of alert');
});

// ============================================================================
// Solution 4: Shared Async State Helper, _apiError & Inline Retry Cards
// ============================================================================
test('Solution 4: utils.createRequestGuard rejects stale responses and handles invalidation', () => {
    const utilsSrc = readFile('src/js/utils.js');
    const sandbox = { window: {}, console };
    vm.runInNewContext(`${utilsSrc}\nthis.__utils = utils;`, sandbox);
    const guard = sandbox.__utils.createRequestGuard();

    const t1 = guard.next();
    assert.equal(guard.isLatest(t1), true);
    assert.equal(guard.current(), t1);

    const t2 = guard.next();
    assert.equal(guard.isLatest(t1), false, 'older token must be rejected after newer request starts');
    assert.equal(guard.isLatest(t2), true, 'latest token must remain current');

    guard.invalidate();
    assert.equal(guard.isLatest(t2), false, 'invalidate must reject in-flight token');
});

test('Solution 4: jiosaavnAPI attaches non-enumerable _apiError on failure while returning an empty array', async () => {
    const apiSrc = readFile('src/js/api.js');
    const sandbox = {
        window: { location: { origin: 'http://localhost:3000', protocol: 'http:' } },
        console,
        fetch: async () => {
            throw new Error('Network unreachable');
        },
        AbortController,
        setTimeout,
        clearTimeout,
        URLSearchParams,
        encodeURIComponent,
        dtunesCache: { get: () => null, set: () => {} },
        utils: { dedupeById: (a) => a, decodeEntities: (s) => s }
    };
    vm.runInNewContext(`${apiSrc}\nthis.__jiosaavnAPI = jiosaavnAPI;`, sandbox);

    const songs = await sandbox.__jiosaavnAPI.searchSongs('test query', 1, 5);
    assert.equal(Array.isArray(songs), true, 'searchSongs must still return an Array on error');
    assert.equal(songs.length, 0, 'searchSongs must return an empty array on error');
    assert.ok(songs._apiError, 'searchSongs must attach _apiError metadata');
    assert.equal(Object.keys(songs).includes('_apiError'), false, '_apiError must be non-enumerable');
});

test('Solution 4: Inline retry cards wired in Home, AI Hub, Search, Playlist Search, Album, Artist, and Spotify Importer', () => {
    const uiSrc = readFile('src/js/ui.js');
    const aiHubSrc = readFile('src/js/ai-hub.js');
    const searchSrc = readFile('src/js/search.js');
    const mainSrc = readFile('src/js/main.js');
    const spotifySrc = readFile('src/js/spotify.js');

    assert.ok(uiSrc.includes('renderInlineRetryState:'), 'ui.js must define renderInlineRetryState');
    assert.ok(aiHubSrc.includes('ui.renderInlineRetryState'), 'ai-hub.js must render inline retry cards for Trending & Daily Mixes');
    assert.ok(searchSrc.includes('utils.createRequestGuard'), 'search.js must use request guards');
    assert.ok(searchSrc.includes('ui.renderInlineRetryState'), 'search.js must render inline retry cards on API failure');
    assert.ok(mainSrc.includes('utils.createRequestGuard'), 'main.js must guard #pl-song-search requests');
    assert.ok(uiSrc.includes('_albumRequestGuard') && uiSrc.includes('_artistRequestGuard'), 'ui.js must guard openAlbum and openArtist');
    assert.ok(spotifySrc.includes('try {') && spotifySrc.includes('} finally {'), 'spotifyImporterWeb.startImport must wrap import in try/catch/finally');
    assert.ok(spotifySrc.includes('Try Again'), 'spotifyImporterWeb.startImport must offer Try Again on 0 matches');
    assert.ok(spotifySrc.includes('`${baseName} (${suffix})`'), 'spotifyImporterWeb.saveAsPlaylist must append (2), (3) suffix instead of overwriting');
});

// ============================================================================
// Solution 5: Sync data-ui-mode with Viewport Width via matchMedia
// ============================================================================
test('Solution 5: preload.js and deviceMode sync data-ui-mode with matchMedia while keeping pointer input mode separate', () => {
    const preloadSrc = readFile('src/js/preload.js');
    const stateSrc = readFile('src/js/state.js');
    const mainSrc = readFile('src/js/main.js');

    function runPreload({ narrow, touch }) {
        const attrs = {};
        const nav = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0', maxTouchPoints: touch ? 5 : 0 };
        const sandbox = {
            navigator: nav,
            window: {
                location: { search: '' },
                navigator: nav,
                matchMedia: (q) => ({
                    matches: q.includes('767px') ? narrow : q.includes('coarse') ? touch : false
                }),
                innerWidth: narrow ? 390 : 1280
            },
            document: {
                documentElement: {
                    setAttribute: (k, v) => { attrs[k] = v; },
                    getAttribute: (k) => attrs[k]
                }
            },
            localStorage: { getItem: () => null },
            URLSearchParams
        };
        vm.runInNewContext(preloadSrc, sandbox);
        return { attrs, sandbox };
    }

    const narrowDesktop = runPreload({ narrow: true, touch: false });
    assert.equal(narrowDesktop.attrs['data-ui-mode'], 'mobile', 'Narrow desktop viewport must resolve to data-ui-mode="mobile"');
    assert.equal(narrowDesktop.attrs['data-input-mode'], 'pointer', 'Narrow desktop viewport must preserve data-input-mode="pointer"');

    const wideDesktop = runPreload({ narrow: false, touch: false });
    assert.equal(wideDesktop.attrs['data-ui-mode'], 'desktop', 'Wide desktop viewport must resolve to data-ui-mode="desktop"');
    assert.equal(wideDesktop.attrs['data-input-mode'], 'pointer', 'Wide desktop viewport must have data-input-mode="pointer"');

    const touchMobile = runPreload({ narrow: true, touch: true });
    assert.equal(touchMobile.attrs['data-ui-mode'], 'mobile', 'Touch mobile viewport must resolve to data-ui-mode="mobile"');
    assert.equal(touchMobile.attrs['data-input-mode'], 'touch', 'Touch mobile viewport must have data-input-mode="touch"');

    // Verify stripTouchHoverClasses is gated on isTouchDevice and matchMedia listener is wired in main.js
    assert.ok(stateSrc.includes('if (!deviceMode.isTouchDevice()) return;'), 'stripTouchHoverClasses must only run on touch devices');
    assert.ok(stateSrc.includes("document.documentElement.setAttribute('data-input-mode'"), 'deviceMode.apply must set data-input-mode');
    assert.ok(mainSrc.includes("window.matchMedia('(max-width: 767px)')"), 'main.js must listen for matchMedia (max-width: 767px) changes');
});

// ============================================================================
// Solution 6: Plain Listener Copy & Zero Developer Jargon Leaks
// ============================================================================
test('Solution 6: Developer jargon, personal email, and broken toastManager references are removed', () => {
    const indexHtml = readFile('index.html');
    const downloadsHtml = readFile('downloads/index.html');
    const ytmSrc = readFile('src/js/youtubeMusic.js');
    const spotifySrc = readFile('src/js/spotify.js');
    const playerSrc = readFile('src/js/player.js');
    const uiSrc = readFile('src/js/ui.js');

    // No YOUTUBE_CLIENT_ID or Google Cloud instructions in index.html
    assert.equal(indexHtml.includes('YOUTUBE_CLIENT_ID'), false, 'index.html must not expose YOUTUBE_CLIENT_ID');
    assert.equal(indexHtml.includes('Google Cloud'), false, 'index.html must not mention Google Cloud');
    assert.equal(indexHtml.includes('>Policy 11.16<'), false, 'index.html must not render visible Policy 11.16 badge');
    assert.equal(indexHtml.includes('Web/Electron'), false, 'index.html must not include Web/Electron in listener changelog');

    // Plain listener copy in JS modules
    assert.equal(ytmSrc.includes('Google Cloud'), false, 'youtubeMusic.js must not mention Google Cloud');
    assert.equal(spotifySrc.includes('Google OAuth'), false, 'spotify.js must not mention Google OAuth');
    assert.equal(playerSrc.includes('iTunes'), false, 'player.js must not mention iTunes in user-facing copy');

    // Broken window.toastManager and personal email removed from ui.js switchView
    assert.equal(uiSrc.includes('window.toastManager'), false, 'ui.js must not call non-existent window.toastManager');
    assert.equal(uiSrc.includes('divyanshpatel862@gmail.com'), false, 'ui.js must not expose hardcoded personal email in error copy');

    // downloads/index.html version parity
    assert.ok(downloadsHtml.includes('Beta 1.5'), 'downloads/index.html must reference Beta 1.5');
    assert.equal(downloadsHtml.includes('Beta 1.4'), false, 'downloads/index.html must not reference stale Beta 1.4');
});

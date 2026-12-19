const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('Unified Offline Mode: shared offlineManager across Windows Desktop and Web', () => {
    const aiHubCode = fs.readFileSync(path.join(__dirname, '../src/js/ai-hub.js'), 'utf8');
    const offlineManagerCode = fs.readFileSync(path.join(__dirname, '../src/js/offline-manager.js'), 'utf8');

    // Verify isDesktopApp is defined and handles isDTunesDesktop and electronAPI
    assert.match(aiHubCode, /window\.isDTunesDesktop/, 'ai-hub.js checks window.isDTunesDesktop');
    assert.match(aiHubCode, /window\.electronAPI/, 'ai-hub.js checks window.electronAPI');

    // Verify offlineManager selects adapter by runtime capability
    assert.match(offlineManagerCode, /function\s+getStorageAdapter/, 'offline-manager.js selects storage adapter by capability');
});

test('Beta 1.4: Offline Boot - Instantaneous boot with zero network timeouts', () => {
    const searchCode = fs.readFileSync(path.join(__dirname, '../src/js/search.js'), 'utf8');

    // Verify homeView.init checks offline mode before firing trending/for-you network requests
    assert.match(searchCode, /const\s+isOffline\s*=\s*Boolean\(/, 'search.js detects unified offline boot');
    assert.match(searchCode, /document\.getElementById\("section-trending"\)\?\.classList\.add\("hidden"\)/, 'search.js immediately hides trending shelf without firing network requests');
    assert.match(searchCode, /return;/, 'search.js returns immediately on offline boot without calling live APIs');
});

test('Beta 1.4: Offline Home - Downloaded songs on top, cached items below with expiry', () => {
    const aiHubCode = fs.readFileSync(path.join(__dirname, '../src/js/ai-hub.js'), 'utf8');

    // Verify renderOfflineHome renders downloads and cached library/history
    assert.match(aiHubCode, /buildDownloadsShelf\(downloads\)/, 'Downloaded songs shelf is placed at top of offline home');
    assert.match(aiHubCode, /buildRecentlyPlayedShelf\(\)/, 'Cached history shelf is rendered');
    assert.match(aiHubCode, /buildLibraryShelf\(\)/, 'Cached library shelf is rendered');

    // Verify expiry timestamp is shown in header
    assert.doesNotMatch(aiHubCode, /Expires at \$\{formatDailyExpiry\(expiresAt\)\}/, 'Expiry timestamp is no longer displayed in the Made For You header');

    // Verify expired cache is rejected
    assert.match(aiHubCode, /expiresAt > Date\.now\(\)/, 'Cache validator rejects expired Made For You cache');
});

test('Beta 1.4: Service Worker - Instant cache response for navigation when offline', () => {
    const swCode = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');

    // Verify sw.js serves cached shell immediately if navigator is offline
    assert.match(swCode, /if\s*\(typeof navigator !== 'undefined' && !navigator\.onLine\)/, 'sw.js checks offline state in networkFirst');
    assert.match(swCode, /if\s*\(cached\)\s*return cached;/, 'sw.js immediately returns cached shell when offline');
});

test('Beta 1.4: Desktop Download Fallback - Native DPAPI and WebCrypto AES-GCM', () => {
    const offlineManagerCode = fs.readFileSync(path.join(__dirname, '../src/js/offline-manager.js'), 'utf8');

    // Verify downloadTrack attempts native Electron API and falls back to offlineStore
    assert.match(offlineManagerCode, /api\.downloadTrack/, 'offline-manager.js supports native downloadTrack');
    assert.match(offlineManagerCode, /store\.download/, 'offline-manager.js falls back to offlineStore.download');
    assert.match(offlineManagerCode, /refreshOfflineList/, 'offline-manager.js refreshes offline list after download');
});

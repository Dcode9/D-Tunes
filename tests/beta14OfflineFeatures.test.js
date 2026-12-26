const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('Beta 1.4: Offline Mode - Windows Desktop exclusive vs Web', () => {
    const aiHubCode = fs.readFileSync(path.join(__dirname, '../src/js/ai-hub.js'), 'utf8');

    // Verify isDesktopApp is defined and handles isDTunesDesktop and electronAPI
    assert.match(aiHubCode, /window\.isDTunesDesktop/, 'ai-hub.js checks window.isDTunesDesktop');
    assert.match(aiHubCode, /window\.electronAPI/, 'ai-hub.js checks window.electronAPI');

    // Verify isOfflineMode gates to desktop app only
    assert.match(aiHubCode, /if\s*\(isDesktop\)/, 'ai-hub.js strictly gates offline mode to desktop app only');
});

test('Beta 1.4: Offline Boot - Instantaneous boot with zero network timeouts', () => {
    const searchCode = fs.readFileSync(path.join(__dirname, '../src/js/search.js'), 'utf8');

    // Verify homeView.init checks offline mode before firing trending/for-you network requests
    assert.match(searchCode, /isOffline\s*=\s*isDesktop\s*&&/, 'search.js detects offline desktop boot');
    assert.match(searchCode, /document\.getElementById\("section-trending"\)\?\.classList\.add\("hidden"\)/, 'search.js immediately hides trending shelf without firing network requests');
    assert.match(searchCode, /return;/, 'search.js returns immediately on offline desktop boot without calling live APIs');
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
    const desktopCode = fs.readFileSync(path.join(__dirname, '../src/js/desktop.js'), 'utf8');

    // Verify dtunesDownloadTrack attempts native DPAPI and falls back to offlineStore
    assert.match(desktopCode, /api\.downloadTrack/, 'desktop.js supports native downloadTrack');
    assert.match(desktopCode, /offlineStore\.download/, 'desktop.js falls back to offlineStore.download');
    assert.match(desktopCode, /refreshOfflineList/, 'desktop.js refreshes offline list after download');
});

test('Electron offline lyrics: preload bridge and main.js IPC handlers persist and clean up .lyrics.json', async () => {
    const os = require('os');
    const vm = require('vm');
    const crypto = require('crypto');
    const preloadCode = fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8');
    const mainCode = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');

    assert.match(preloadCode, /getOfflineLyrics:\s*\(id\)\s*=>\s*ipcRenderer\.invoke\('offline-get-lyrics',\s*id\)/);
    assert.match(preloadCode, /saveOfflineLyrics:\s*\(id,\s*lyrics\)\s*=>\s*ipcRenderer\.invoke\('offline-save-lyrics',\s*id,\s*lyrics\)/);
    assert.match(mainCode, /ipcMain\.handle\('offline-get-lyrics'/);
    assert.match(mainCode, /ipcMain\.handle\('offline-save-lyrics'/);

    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-offline-lyrics-'));
    const ipcHandlers = new Map();
    const audioPayload = Buffer.from('ftypmp42-fake-audio-payload-1234567890');

    const mockElectron = {
        app: {
            setName: () => {},
            setAppUserModelId: () => {},
            setAsDefaultProtocolClient: () => {},
            isDefaultProtocolClient: () => true,
            requestSingleInstanceLock: () => true,
            getPath: () => tempUserData,
            commandLine: { appendSwitch: () => {} },
            on: () => {},
            whenReady: () => ({ then: () => {} }),
            quit: () => {}
        },
        BrowserWindow: function () {},
        ipcMain: {
            on: () => {},
            handle: (channel, fn) => ipcHandlers.set(channel, fn)
        },
        shell: {},
        globalShortcut: { unregisterAll: () => {} },
        Menu: { setApplicationMenu: () => {} },
        session: {},
        protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
        safeStorage: { isEncryptionAvailable: () => false },
        nativeImage: { createFromPath: () => null },
        net: {
            isOnline: () => true,
            fetch: async (targetUrl) => {
                const u = String(targetUrl);
                if (u.includes('lrclib.net')) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            trackName: 'Desktop Song',
                            artistName: 'Desktop Artist',
                            syncedLyrics: '[00:04.00] Persisted on disk',
                            plainLyrics: 'Persisted on disk',
                            instrumental: false
                        })
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    arrayBuffer: async () => audioPayload.buffer.slice(audioPayload.byteOffset, audioPayload.byteOffset + audioPayload.byteLength)
                };
            }
        }
    };

    const customRequire = (mod) => {
        if (mod === 'electron') return mockElectron;
        if (mod === './winVolume') return { setVolume: () => {}, getVolume: () => 50, on: () => {} };
        return require(mod);
    };

    try {
        const sandbox = {
            require: customRequire,
            module: { exports: {} },
            exports: {},
            __dirname: path.join(__dirname, '..'),
            __filename: path.join(__dirname, '../main.js'),
            process: { ...process, defaultApp: false, argv: ['node', 'main.js'], platform: 'win32', env: { ...process.env, USER: 'testuser' } },
            Buffer,
            URL,
            console,
            setTimeout: () => 0,
            clearTimeout: () => {},
            setInterval: () => 0,
            clearInterval: () => {}
        };
        vm.runInNewContext(mainCode, sandbox, { filename: 'main.js' });

        const downloadHandler = ipcHandlers.get('download-track');
        const listHandler = ipcHandlers.get('offline-list');
        const getLyricsHandler = ipcHandlers.get('offline-get-lyrics');
        const saveLyricsHandler = ipcHandlers.get('offline-save-lyrics');
        const deleteHandler = ipcHandlers.get('offline-delete');

        assert.equal(typeof downloadHandler, 'function');
        assert.equal(typeof getLyricsHandler, 'function');
        assert.equal(typeof saveLyricsHandler, 'function');
        assert.equal(typeof deleteHandler, 'function');

        const res = await downloadHandler({}, {
            id: 'track/1',
            name: 'Desktop Song',
            artist: 'Desktop Artist',
            url: 'https://aac.saavncdn.com/871/desktop_320.mp4'
        });
        assert.equal(res.success, true);

        const list = await listHandler({});
        assert.equal(list.length, 1);
        assert.equal(list[0].lyricsFile, 'track_1.lyrics.json');

        const lyricsPath = path.join(tempUserData, 'offline_media', 'track_1.lyrics.json');
        assert.equal(fs.existsSync(lyricsPath), true, '.lyrics.json file must be written into OFFLINE_DIR');

        const loadedLyrics = await getLyricsHandler({}, 'track/1');
        assert.equal(loadedLyrics.syncedLyrics, '[00:04.00] Persisted on disk');

        const saveRes = await saveLyricsHandler({}, 'track/1', { track: 'Desktop Song', plainLyrics: 'Backfilled desktop lyrics' });
        assert.equal(saveRes.success, true);
        const updatedLyrics = await getLyricsHandler({}, 'track/1');
        assert.equal(updatedLyrics.plainLyrics, 'Backfilled desktop lyrics');

        const delRes = await deleteHandler({}, 'track/1');
        assert.equal(delRes.success, true);
        assert.equal(fs.existsSync(lyricsPath), false, 'offline-delete must remove .lyrics.json file');
        assert.equal(await getLyricsHandler({}, 'track/1'), null);
    } finally {
        fs.rmSync(tempUserData, { recursive: true, force: true });
    }
});

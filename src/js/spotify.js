        // ============================================
        // SPOTIFY API INTEGRATION
        // ============================================
        const spotifyManager = {
            clientId: '8fba37005d964e2599ce567c69ee7f1d', // 🔴 ADD YOUR SPOTIFY CLIENT ID HERE
            redirectUri: window.location.href.split('#')[0].split('?')[0],
            token: null,

            login: () => {
                if(!spotifyManager.clientId) {
                    if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                        ui.showToast('Spotify sign-in is currently unavailable. Please try again later.', 'warning', 4000);
                    } else {
                        console.warn('[Spotify] Sign-in is currently unavailable.');
                    }
                    return;
                }
                const scopes = 'playlist-read-private playlist-read-collaborative';
                const authUrl = `https://accounts.spotify.com/authorize?client_id=${spotifyManager.clientId}&response_type=token&redirect_uri=${encodeURIComponent(spotifyManager.redirectUri)}&scope=${encodeURIComponent(scopes)}`;
                window.location.href = authUrl;
            },
            
            checkToken: () => {
                const hash = window.location.hash;
                if (hash && hash.includes('access_token=')) {
                    const params = new URLSearchParams(hash.substring(1));
                    spotifyManager.token = params.get('access_token');
                    window.location.hash = ''; 
                    setTimeout(() => ui.toggleSpotifyModal(true), 500); 
                }
            },

            getPlaylists: async () => {
                if(!spotifyManager.token) return [];
                try {
                    const res = await fetch('https://api.spotify.com/v1/me/playlists?limit=50', {
                        headers: { 'Authorization': `Bearer ${spotifyManager.token}` }
                    });
                    const data = await res.json();
                    return data.items || [];
                } catch(e) { return []; }
            },

            importPlaylist: async (playlistId, playlistName) => {
                if(!spotifyManager.token) return;
                ui.setSpotifyState('importing');
                
                try {
                    let tracks = [];
                    let nextUrl = `https://api.spotify.com/v1/playlists/${playlistId}/tracks?limit=50`;
                    
                    while (nextUrl) {
                        const res = await fetch(nextUrl, { headers: { 'Authorization': `Bearer ${spotifyManager.token}` } });
                        const data = await res.json();
                        tracks = [...tracks, ...(data.items || [])];
                        nextUrl = data.next;
                    }

                    tracks = tracks.filter(item => item.track && !item.is_local);
                    
                    const matchedResults = new Array(tracks.length).fill(null);
                    const progressText = document.getElementById('sp-import-progress');
                    const CONCURRENCY = 5;
                    let nextIdx = 0;
                    let completedCount = 0;

                    const worker = async () => {
                        while (nextIdx < tracks.length) {
                            const i = nextIdx++;
                            const track = tracks[i].track;
                            const artistName = track.artists && track.artists.length > 0 ? track.artists[0].name : '';
                            const query = `${track.name} ${artistName}`.trim();
                            try {
                                const results = await jiosaavnAPI.searchSongs(query, 1);
                                if (results && results.length > 0) {
                                    matchedResults[i] = results[0];
                                }
                            } catch (_) {}
                            completedCount++;
                            if (progressText) {
                                progressText.textContent = `Matching "${track.name}" (${completedCount}/${tracks.length})...`;
                            }
                        }
                    };

                    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tracks.length) }, () => worker()));
                    const jioSongs = matchedResults.filter(Boolean);
                    
                    // Ensure unique name if conflict exists
                    let baseName = playlistName;
                    let num = 1;
                    while (state.playlists[baseName]) { baseName = `${playlistName} (${num++})`; }
                    
                    state.playlists[baseName] = jioSongs;
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    cloudLibrary.savePlaylist(baseName);
                    if (window.aiHome && typeof window.aiHome.invalidateDailyMixesForTasteChange === 'function') {
                        window.aiHome.invalidateDailyMixesForTasteChange({ immediate: true });
                    }
                    
                    ui.toggleSpotifyModal(false);
                    ui.renderPlaylists();
                    ui.openPlaylist(baseName);
                    
                } catch (e) {
                    if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                        ui.showToast('Could not import that Spotify playlist. Please try again.', 'error', 4000);
                    } else {
                        console.warn('[Spotify] Error importing playlist:', e);
                    }
                    ui.setSpotifyState('list');
                }
            }
        };

        const spotifyImporterWeb = {
            matchedSongs: [],
            playlistTitle: 'Imported Spotify Playlist',
            pasteFromClipboard: async () => {
                try {
                    const text = await navigator.clipboard.readText();
                    const input = document.getElementById('sp-link-input');
                    if (input && text) input.value = text.trim();
                } catch (e) {
                    console.warn('Clipboard read failed', e);
                }
            },
            extractTracksFromInput: async (input) => {
                const trimmed = input.trim();
                const spotifyUrlRegex = /(?:https?:\/\/)?(?:open\.spotify\.com\/(?:embed\/)?|spotify:)(playlist|album|track)[/:]([a-zA-Z0-9]+)/i;
                const match = trimmed.match(spotifyUrlRegex);
                let title = "Imported Spotify List";
                let tracks = [];

                if (match) {
                    const type = match[1].toLowerCase();
                    const id = match[2];
                    const embedUrl = `https://open.spotify.com/embed/${type}/${id}`;
                    let html = null;

                    // Tier 1: Desktop Electron IPC (bypass browser CORS completely)
                    if (window.electronAPI && typeof window.electronAPI.fetchSpotifyEmbed === 'function') {
                        try {
                            const res = await window.electronAPI.fetchSpotifyEmbed(embedUrl);
                            if (res && res.ok && res.html) {
                                html = res.html;
                            }
                        } catch (e) {
                            console.warn('[SpotifyImporter] Desktop IPC fetch error:', e);
                        }
                    }

                    // Tier 2: Internal server endpoint
                    if (!html) {
                        try {
                            const serverRes = await fetch(`/api/music/spotify-playlist?url=${encodeURIComponent(trimmed)}`).catch(() => null);
                            if (serverRes && serverRes.ok) {
                                const data = await serverRes.json().catch(() => null);
                                if (data && data.ok && Array.isArray(data.tracks) && data.tracks.length > 0) {
                                    return {
                                        title: data.title || title,
                                        tracks: data.tracks,
                                        isSpotifyUrl: true
                                    };
                                }
                            }
                        } catch (e) {
                            console.warn('[SpotifyImporter] Server endpoint error:', e);
                        }
                    }

                    // Parse JSON from embed HTML (when provided via Desktop Electron IPC)
                    if (html) {
                        try {
                            const scriptMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
                            if (scriptMatch && scriptMatch[1]) {
                                const json = JSON.parse(scriptMatch[1]);
                                const pageProps = json.props?.pageProps;
                                const stateData = pageProps?.state?.data;
                                const entity = stateData?.entity || pageProps?.entity || stateData?.[type];
                                if (entity) {
                                    title = entity.name || entity.title || `Spotify ${type}`;
                                    const trackList = entity.trackList || stateData?.playlist?.trackList || stateData?.album?.trackList;
                                    if (Array.isArray(trackList)) {
                                        tracks = trackList.map(t => {
                                            const songTitle = t.title || t.name || '';
                                            const subtitle = t.subtitle || (Array.isArray(t.artists) ? t.artists.map(a => a.name).join(', ') : '');
                                            return { title: songTitle, artist: subtitle };
                                        }).filter(t => t.title);
                                    } else if (type === 'track') {
                                        tracks = [{
                                            title: entity.name || entity.title || '',
                                            artist: entity.subtitle || (Array.isArray(entity.artists) ? entity.artists.map(a => a.name).join(', ') : '')
                                        }];
                                    }
                                }
                            }
                        } catch (err) {
                            console.warn('[SpotifyImporter] Embed parse fallback', err);
                        }
                    }

                    // If still empty, try Spotify oEmbed for title
                    if (tracks.length === 0) {
                        try {
                            const oembedRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(trimmed)}`).catch(() => null);
                            if (oembedRes && oembedRes.ok) {
                                const oembed = await oembedRes.json().catch(() => null);
                                if (oembed && oembed.title) title = oembed.title;
                            }
                        } catch (_) {}
                    }

                    // Policy 10.1.2.10 FIX: NEVER treat the URL itself as a track name when parsing a Spotify link!
                    return { title, tracks, isSpotifyUrl: true };
                }

                // Plain text track entries (e.g. "Song - Artist" or "Song by Artist")
                const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                tracks = lines.map(line => {
                    if (line.includes(' - ')) {
                        const parts = line.split(' - ');
                        return { title: parts[1].trim(), artist: parts[0].trim() };
                    } else if (/ by /i.test(line)) {
                        const parts = line.split(/ by /i);
                        return { title: parts[0].trim(), artist: parts[1].trim() };
                    }
                    return { title: line, artist: '' };
                });

                return { title, tracks, isSpotifyUrl: false };
            },
            startImport: async () => {
                const inputEl = document.getElementById('sp-link-input');
                const raw = inputEl ? inputEl.value.trim() : '';
                if (!raw) return;

                const btn = document.getElementById('btn-start-spotify-import');
                if (btn) btn.disabled = true;

                const matchSection = document.getElementById('sp-match-section');
                const actionsBar = document.getElementById('sp-actions-bar');
                const listEl = document.getElementById('sp-matched-tracks-list');
                const titleEl = document.getElementById('sp-imported-title');
                const counterEl = document.getElementById('sp-match-counter');
                const spinner = document.getElementById('sp-match-spinner');

                matchSection.classList.remove('hidden');
                matchSection.classList.add('flex');
                actionsBar.classList.add('hidden');
                actionsBar.classList.remove('flex');
                listEl.innerHTML = '';
                if (spinner) spinner.classList.remove('hidden');

                try {
                    const extracted = await spotifyImporterWeb.extractTracksFromInput(raw);
                    spotifyImporterWeb.playlistTitle = extracted.title || 'Imported Playlist';
                    if (titleEl) titleEl.textContent = spotifyImporterWeb.playlistTitle;

                    const tracks = extracted.tracks;
                    if (tracks.length === 0) {
                        const failMsg = extracted.isSpotifyUrl
                            ? 'Could not extract tracks from this Spotify link. Please ensure the playlist is public and try again.'
                            : 'No tracks could be found. Please enter song titles (e.g. "Song - Artist").';
                        if (typeof ui !== 'undefined' && typeof ui.renderInlineRetryState === 'function') {
                            ui.renderInlineRetryState(listEl, {
                                message: failMsg,
                                buttonLabel: 'Try Again',
                                compact: true,
                                onRetry: () => spotifyImporterWeb.startImport()
                            });
                        } else {
                            listEl.innerHTML = `<div class="text-xs text-red-400 py-4 text-center px-4 font-semibold">${failMsg}</div>`;
                        }
                        return;
                    }

                    spotifyImporterWeb.matchedSongs = [];
                    listEl.innerHTML = tracks.map((t, idx) => `
                        <div id="sp-item-${idx}" class="sp-track-item flex items-center justify-between p-2 rounded-xl bg-white/5 border border-white/5 text-xs">
                            <div class="flex items-center gap-2.5 min-w-0">
                                <span class="w-5 text-gray-500 font-mono text-[10px] text-center">${idx + 1}</span>
                                <div class="min-w-0">
                                    <p class="font-bold text-white truncate">${utils.escapeHtml(t.title)}</p>
                                    <p class="text-[11px] text-gray-400 truncate">${utils.escapeHtml(t.artist || 'Searching...')}</p>
                                </div>
                            </div>
                            <span id="sp-status-${idx}" class="sp-badge-searching px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0">Searching</span>
                        </div>
                    `).join('');

                    const matchedResults = new Array(tracks.length).fill(null);
                    let matchedCount = 0;
                    let processedCount = 0;
                    let nextIdx = 0;
                    const CONCURRENCY = 5;

                    const matchWorker = async () => {
                        while (nextIdx < tracks.length) {
                            const i = nextIdx++;
                            const track = tracks[i];
                            const statusEl = document.getElementById(`sp-status-${i}`);
                            const query = track.artist ? `${track.title} ${track.artist}` : track.title;

                            try {
                                const results = await jiosaavnAPI.searchSongs(query, 5);
                                const best = results && results.length > 0 ? results[0] : null;
                                if (best) {
                                    matchedResults[i] = best;
                                    songStore.add(best);
                                    matchedCount++;
                                    if (statusEl) {
                                        statusEl.className = 'sp-badge-matched px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0 flex items-center gap-1';
                                        statusEl.innerHTML = `✓ Matched`;
                                    }
                                } else {
                                    if (statusEl) {
                                        statusEl.className = 'sp-badge-error px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0';
                                        statusEl.textContent = results?._apiError ? 'Error' : 'Not found';
                                    }
                                }
                            } catch (e) {
                                if (statusEl) {
                                    statusEl.className = 'sp-badge-error px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0';
                                    statusEl.textContent = 'Error';
                                }
                            }
                            processedCount++;
                            if (counterEl) counterEl.textContent = `Matching ${processedCount} / ${tracks.length} tracks...`;
                        }
                    };

                    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tracks.length) }, () => matchWorker()));
                    spotifyImporterWeb.matchedSongs = matchedResults.filter(Boolean);

                    if (counterEl) counterEl.textContent = `Matched ${matchedCount} of ${tracks.length} tracks`;
                    if (spotifyImporterWeb.matchedSongs.length === 0) {
                        actionsBar.classList.add('hidden');
                        actionsBar.classList.remove('flex');
                        const recoveryHost = document.createElement('div');
                        recoveryHost.id = 'sp-zero-match-recovery';
                        listEl.prepend(recoveryHost);
                        if (typeof ui !== 'undefined' && typeof ui.renderInlineRetryState === 'function') {
                            ui.renderInlineRetryState(recoveryHost, {
                                message: 'No matching tracks were found. Check your link or track names and try again.',
                                buttonLabel: 'Try Again',
                                compact: true,
                                onRetry: () => {
                                    if (inputEl) {
                                        inputEl.focus();
                                        inputEl.select();
                                    }
                                    spotifyImporterWeb.startImport();
                                }
                            });
                        } else {
                            recoveryHost.innerHTML = '<div class="text-xs text-zinc-300 py-3 text-center">No matching tracks were found. Please try again.</div>';
                        }
                    } else {
                        actionsBar.classList.remove('hidden');
                        actionsBar.classList.add('flex');
                    }
                } catch (err) {
                    console.warn('[SpotifyImporter] Import failed:', err);
                    spotifyImporterWeb.matchedSongs = [];
                    actionsBar.classList.add('hidden');
                    actionsBar.classList.remove('flex');
                    if (typeof ui !== 'undefined' && typeof ui.renderInlineRetryState === 'function') {
                        ui.renderInlineRetryState(listEl, {
                            message: 'Something went wrong while importing this playlist. Please try again.',
                            buttonLabel: 'Retry',
                            compact: true,
                            onRetry: () => spotifyImporterWeb.startImport()
                        });
                    } else {
                        listEl.innerHTML = '<div class="text-xs text-red-400 py-4 text-center px-4 font-semibold">Something went wrong while importing. Please try again.</div>';
                    }
                } finally {
                    if (spinner) spinner.classList.add('hidden');
                    if (btn) btn.disabled = false;
                }
            },
            playImported: () => {
                if (spotifyImporterWeb.matchedSongs.length === 0) return;
                state.queue = [...spotifyImporterWeb.matchedSongs];
                state.userQueue = [];
                state.idx = 0;
                player.playDirect(state.queue[0]);
                ui.toggleSpotifyModal(false);
                ui.renderQueue();
            },
            saveAsPlaylist: async () => {
                if (spotifyImporterWeb.matchedSongs.length === 0) return;
                const baseName = (spotifyImporterWeb.playlistTitle || 'Spotify Import').trim() || 'Spotify Import';
                let name = baseName;
                if (state.playlists && state.playlists[name]) {
                    let suffix = 2;
                    while (state.playlists[`${baseName} (${suffix})`]) {
                        suffix += 1;
                    }
                    name = `${baseName} (${suffix})`;
                }
                state.playlists[name] = [...spotifyImporterWeb.matchedSongs];
                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                if (window.cloudLibrary && cloudLibrary.savePlaylist) {
                    cloudLibrary.savePlaylist(name);
                }
                if (window.aiHome && typeof window.aiHome.invalidateDailyMixesForTasteChange === 'function') {
                    window.aiHome.invalidateDailyMixesForTasteChange({ immediate: true });
                }
                ui.toggleSpotifyModal(false);
                ui.renderPlaylists();
                ui.openPlaylist(name);
            }
        };
        window.spotifyImporterWeb = spotifyImporterWeb;


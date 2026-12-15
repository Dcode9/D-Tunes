        // ============================================
        // SPOTIFY API INTEGRATION
        // ============================================
        const spotifyManager = {
            clientId: '8fba37005d964e2599ce567c69ee7f1d', // 🔴 ADD YOUR SPOTIFY CLIENT ID HERE
            redirectUri: window.location.href.split('#')[0].split('?')[0],
            token: null,

            login: () => {
                if(!spotifyManager.clientId) {
                    alert("Developer setup required: Please open the HTML file and add your Spotify Client ID to the 'spotifyManager.clientId' variable.");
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
                    const seenIds = new Set();
                    const jioSongs = matchedResults.filter((song) => {
                        if (!song || !song.id) return false;
                        const id = String(song.id);
                        if (seenIds.has(id)) return false;
                        seenIds.add(id);
                        return true;
                    });
                    
                    // Ensure unique name if conflict exists
                    let baseName = playlistName;
                    let num = 1;
                    while (state.playlists[baseName]) { baseName = `${playlistName} (${num++})`; }
                    
                    state.playlists[baseName] = jioSongs;
                    localStorage.setItem('playlists', JSON.stringify(state.playlists));
                    cloudLibrary.savePlaylist(baseName);
                    
                    ui.toggleSpotifyModal(false);
                    ui.renderPlaylists();
                    ui.openPlaylist(baseName);
                    
                } catch (e) {
                    alert("Error importing playlist.");
                    ui.setSpotifyState('list');
                }
            }
        };

        const _SP_MODIFIER_REGEX = /\b(remix|acoustic|lofi|lo-fi|live|slowed|sped\s*up|orchestral|piano|instrumental|karaoke|club\s*mix|reverb|cover|dj\s*mix)\b/gi;

        const _extractVersionModifiers = (text = '') => {
            const matches = String(text || '').toLowerCase().match(_SP_MODIFIER_REGEX);
            return new Set((matches || []).map((m) => m.replace(/\s+/g, ' ').trim()));
        };

        const _normalizeForScoring = (text = '') => {
            if (typeof utils !== 'undefined' && typeof utils.cleanTitle === 'function') {
                return utils.cleanTitle(text);
            }
            return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
        };

        const _tokenizeWords = (text = '') => {
            return _normalizeForScoring(text).split(' ').filter((w) => w.length > 0);
        };

        const _getArtistTokensSafe = (text = '') => {
            if (typeof utils !== 'undefined' && typeof utils.getArtistTokens === 'function') {
                return utils.getArtistTokens(text);
            }
            return String(text || '').toLowerCase().split(/[,&/|]/).map((s) => s.trim()).filter((s) => s.length > 1);
        };

        const _formatDurationSafe = (secs) => {
            const n = Number(secs) || 0;
            if (n <= 0) return '';
            if (typeof utils !== 'undefined' && typeof utils.formatTime === 'function') {
                return utils.formatTime(n);
            }
            const m = Math.floor(n / 60);
            const s = Math.floor(n % 60);
            return `${m}:${String(s).padStart(2, '0')}`;
        };

        const spotifyImporterWeb = {
            matchedSongs: [],
            trackEntries: [],
            playlistTitle: 'Imported Spotify Playlist',
            originalPlaylistTitle: 'Imported Spotify Playlist',
            truncated: false,
            totalCount: 0,
            source: 'embed',
            activeSessionId: 0,
            abortController: null,
            isImporting: false,

            isSpotifyUrl: (input) => {
                const trimmed = String(input || '').trim();
                if (!trimmed) return false;
                if (/^spotify:(?:user:[^:\s]+:)?(playlist|album|track):[a-zA-Z0-9]+/i.test(trimmed)) return true;
                if (/^(?:https?:\/\/)?open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z0-9-]+\/)?(?:user\/[^/\s]+\/)?(playlist|album|track)\/[a-zA-Z0-9]+/i.test(trimmed)) return true;
                if (/^(?:https?:\/\/)?(?:spotify\.link|spotify\.app\.link)\/[^\s]+/i.test(trimmed)) return true;
                return false;
            },

            parseDirectSpotifyUrl: (input) => {
                const trimmed = String(input || '').trim();
                const uriMatch = trimmed.match(/^spotify:(?:user:[^:\s]+:)?(playlist|album|track):([a-zA-Z0-9]+)/i);
                if (uriMatch) {
                    return { type: uriMatch[1].toLowerCase(), id: uriMatch[2] };
                }
                const webMatch = trimmed.match(/^(?:https?:\/\/)?open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z0-9-]+\/)?(?:user\/[^/\s]+\/)?(playlist|album|track)\/([a-zA-Z0-9]+)/i);
                if (webMatch) {
                    return { type: webMatch[1].toLowerCase(), id: webMatch[2] };
                }
                return null;
            },

            scoreCandidate: (spotifyTrack, candidate) => {
                if (!spotifyTrack || !candidate) return -Infinity;
                const spRawTitle = String(spotifyTrack.title || '').trim();
                const candRawTitle = String(candidate.name || candidate.title || '').trim();
                const spClean = _normalizeForScoring(spRawTitle);
                const candClean = _normalizeForScoring(candRawTitle);

                let score = 0;

                // 1. Title similarity (0 - 55 pts)
                if (spClean && candClean) {
                    if (spClean === candClean) {
                        score += 55;
                    } else {
                        const spRoot = typeof utils !== 'undefined' && utils.getTitleRoot ? utils.getTitleRoot(spRawTitle) : spClean;
                        const candRoot = typeof utils !== 'undefined' && utils.getTitleRoot ? utils.getTitleRoot(candRawTitle) : candClean;
                        if (spRoot && candRoot && spRoot === candRoot) {
                            score += 42;
                        } else if (candClean.includes(spClean) || spClean.includes(candClean)) {
                            score += 36;
                        } else {
                            const spWords = new Set(_tokenizeWords(spClean));
                            const candWords = new Set(_tokenizeWords(candClean));
                            if (spWords.size > 0 && candWords.size > 0) {
                                let overlap = 0;
                                spWords.forEach((w) => { if (candWords.has(w)) overlap++; });
                                const union = new Set([...spWords, ...candWords]).size;
                                score += Math.round((overlap / union) * 35);
                            }
                        }
                    }
                }

                // 2. Version modifier alignment (penalize unexpected remix/live/slowed/karaoke)
                const spMods = _extractVersionModifiers(spRawTitle);
                const candMods = _extractVersionModifiers(candRawTitle);
                let unexpectedMod = false;
                candMods.forEach((mod) => {
                    if (!spMods.has(mod)) unexpectedMod = true;
                });
                if (unexpectedMod) {
                    score -= 20;
                } else if (spMods.size > 0) {
                    let matchedMod = false;
                    spMods.forEach((mod) => { if (candMods.has(mod)) matchedMod = true; });
                    if (matchedMod) score += 10;
                    else score -= 8;
                }

                // 3. Artist similarity (0 - 30 pts)
                const spArtists = _getArtistTokensSafe(spotifyTrack.artist || '');
                const candArtists = _getArtistTokensSafe(candidate.artist || candidate.primaryArtists || '');
                if (spArtists.length > 0 && candArtists.length > 0) {
                    const exactArtist = spArtists.some((a) => candArtists.some((b) => a === b));
                    const partialArtist = !exactArtist && spArtists.some((a) => candArtists.some((b) => a.includes(b) || b.includes(a)));
                    if (exactArtist) {
                        score += 30;
                    } else if (partialArtist) {
                        score += 20;
                    } else {
                        score -= 6;
                    }
                }

                // 4. Duration similarity (-6 to +15 pts)
                const spDurationSec = Number(spotifyTrack.durationMs) > 0
                    ? Number(spotifyTrack.durationMs) / 1000
                    : (Number(spotifyTrack.duration) || 0);
                const candDurationSec = Number(candidate.duration || candidate.duration_seconds || 0);
                if (spDurationSec > 0 && candDurationSec > 0) {
                    const diff = Math.abs(spDurationSec - candDurationSec);
                    if (diff <= 3) score += 15;
                    else if (diff <= 8) score += 11;
                    else if (diff <= 15) score += 6;
                    else if (diff <= 30) score += 2;
                    else if (diff > 45) score -= 6;
                }

                return score;
            },

            rankCandidates: (spotifyTrack, candidates = []) => {
                if (!Array.isArray(candidates) || candidates.length === 0) return [];
                return candidates
                    .map((candidate, idx) => ({
                        candidate,
                        score: spotifyImporterWeb.scoreCandidate(spotifyTrack, candidate),
                        idx,
                    }))
                    .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
                    .map((item) => item.candidate);
            },

            getUniquePlaylistName: (rawName) => {
                const playlistName = String(rawName || '').trim() || 'Spotify Import';
                const existing = (typeof state !== 'undefined' && state && state.playlists) ? state.playlists : {};
                let baseName = playlistName;
                let num = 1;
                while (existing[baseName]) {
                    baseName = `${playlistName} (${num++})`;
                }
                return baseName;
            },

            pasteFromClipboard: async () => {
                try {
                    const text = await navigator.clipboard.readText();
                    const input = document.getElementById('sp-link-input');
                    if (input && text) input.value = text.trim();
                } catch (e) {
                    console.warn('Clipboard read failed', e);
                }
            },

            _setImportButtonMode: (mode) => {
                const btn = document.getElementById('btn-start-spotify-import');
                if (!btn) return;
                if (mode === 'refetch') {
                    btn.className = 'h-9 px-2.5 rounded-lg bg-zinc-800/90 hover:bg-zinc-700/90 border border-white/10 text-xs font-medium text-zinc-200 flex items-center gap-1.5 transition-colors shrink-0';
                    btn.innerHTML = `<svg class="w-3.5 h-3.5 text-zinc-400" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg><span>Re-fetch</span>`;
                } else {
                    btn.className = 'h-9 px-3 rounded-lg bg-[#1DB954] hover:bg-[#1ed760] text-xs font-semibold text-black flex items-center gap-1.5 transition-colors shrink-0';
                    btn.innerHTML = `<span>Import</span>`;
                }
            },

            resetModalState: () => {
                spotifyImporterWeb.cancelImport({ silent: true });
                spotifyImporterWeb.matchedSongs = [];
                spotifyImporterWeb.trackEntries = [];
                spotifyImporterWeb.truncated = false;
                spotifyImporterWeb.totalCount = 0;
                spotifyImporterWeb.source = 'embed';
                const input = document.getElementById('sp-link-input');
                if (input) input.classList.remove('sp-link-active');
                const banner = document.getElementById('sp-truncation-banner');
                if (banner) banner.classList.add('hidden');
                const warning = document.getElementById('sp-duplicate-warning');
                if (warning) warning.classList.add('hidden');
                const listEl = document.getElementById('sp-matched-tracks-list');
                if (listEl) listEl.innerHTML = '';
                const btn = document.getElementById('btn-start-spotify-import');
                if (btn) btn.disabled = false;
                spotifyImporterWeb._setImportButtonMode('import');
            },

            cancelImport: (options = {}) => {
                const silent = Boolean(options && options.silent);
                spotifyImporterWeb.activeSessionId++;
                if (spotifyImporterWeb.abortController) {
                    try {
                        spotifyImporterWeb.abortController.abort();
                    } catch (_) {}
                    spotifyImporterWeb.abortController = null;
                }
                const wasImporting = spotifyImporterWeb.isImporting;
                spotifyImporterWeb.isImporting = false;

                if (silent) return;

                const spinner = document.getElementById('sp-match-spinner');
                const btn = document.getElementById('btn-start-spotify-import');
                if (spinner) spinner.classList.add('hidden');
                if (btn) btn.disabled = false;

                if (wasImporting && spotifyImporterWeb.trackEntries.length > 0) {
                    spotifyImporterWeb.trackEntries.forEach((entry, idx) => {
                        if (entry.status === 'searching') {
                            entry.status = 'not_found';
                            spotifyImporterWeb.renderTrackRow(idx);
                        }
                    });
                    spotifyImporterWeb.syncMatchedSongs();
                    spotifyImporterWeb.updateMatchCounter({ cancelled: true });
                    spotifyImporterWeb.showActionsBar();
                } else if (typeof ui !== 'undefined' && typeof ui.toggleSpotifyModal === 'function') {
                    ui.toggleSpotifyModal(false);
                }
            },

            extractTracksFromInput: async (input, options = {}) => {
                const signal = options && options.signal ? options.signal : undefined;
                const trimmed = String(input || '').trim();
                let title = "Imported Spotify List";
                let tracks = [];

                if (spotifyImporterWeb.isSpotifyUrl(trimmed)) {
                    const direct = spotifyImporterWeb.parseDirectSpotifyUrl(trimmed);
                    const type = direct ? direct.type : 'playlist';
                    const id = direct ? direct.id : null;
                    const embedUrl = id ? `https://open.spotify.com/embed/${type}/${id}` : null;
                    let html = null;

                    // Tier 1 (Web & Mobile Links): Internal server endpoint (resolves spotify.link + paginates Spotify Web API)
                    try {
                        const serverRes = await fetch(
                            `/api/music/spotify-playlist?url=${encodeURIComponent(trimmed)}`,
                            signal ? { signal } : undefined
                        ).catch((err) => {
                            if (signal && signal.aborted) throw err;
                            return null;
                        });
                        if (signal && signal.aborted) {
                            const abortErr = new Error('Aborted');
                            abortErr.name = 'AbortError';
                            throw abortErr;
                        }
                        if (serverRes && serverRes.ok) {
                            const data = await serverRes.json().catch(() => null);
                            if (data && data.ok && Array.isArray(data.tracks) && data.tracks.length > 0) {
                                return {
                                    title: data.title || title,
                                    tracks: data.tracks,
                                    isSpotifyUrl: true,
                                    truncated: Boolean(data.truncated),
                                    totalCount: Number(data.totalCount) || data.tracks.length,
                                    source: data.source || 'embed',
                                    canonicalUrl: data.canonicalUrl || trimmed,
                                };
                            }
                        }
                    } catch (e) {
                        if (e && e.name === 'AbortError') throw e;
                        console.warn('[SpotifyImporter] Server endpoint error:', e);
                    }

                    // Tier 2: Desktop Electron IPC (bypass browser CORS completely when direct embedUrl is available)
                    if (!html && embedUrl && window.electronAPI && typeof window.electronAPI.fetchSpotifyEmbed === 'function') {
                        try {
                            const res = await window.electronAPI.fetchSpotifyEmbed(embedUrl);
                            if (res && res.ok && res.html) {
                                html = res.html;
                            }
                        } catch (e) {
                            console.warn('[SpotifyImporter] Desktop IPC fetch error:', e);
                        }
                    }

                    // Tier 3: Resilient public CORS proxies (for direct open.spotify.com URLs when server is unavailable)
                    if (!html && embedUrl) {
                        const proxies = [
                            `https://api.allorigins.win/raw?url=${encodeURIComponent(embedUrl)}`,
                            `https://corsproxy.io/?url=${encodeURIComponent(embedUrl)}`,
                            `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(embedUrl)}`
                        ];
                        for (const proxyUrl of proxies) {
                            if (signal && signal.aborted) {
                                const abortErr = new Error('Aborted');
                                abortErr.name = 'AbortError';
                                throw abortErr;
                            }
                            try {
                                const proxyRes = await fetch(
                                    proxyUrl,
                                    signal ? { headers: { 'Accept': 'text/html' }, signal } : { headers: { 'Accept': 'text/html' } }
                                ).catch(() => null);
                                if (proxyRes && proxyRes.ok) {
                                    const text = await proxyRes.text();
                                    if (text && text.includes('__NEXT_DATA__')) {
                                        html = text;
                                        break;
                                    }
                                }
                            } catch (e) {
                                if (e && e.name === 'AbortError') throw e;
                            }
                        }
                    }

                    // Parse JSON from embed HTML
                    let declaredTotal = 0;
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
                                    declaredTotal = Number(entity.trackCount ?? entity.totalTracks ?? entity.tracks?.total ?? 0) || 0;
                                    const trackList = entity.trackList || stateData?.playlist?.trackList || stateData?.album?.trackList;
                                    if (Array.isArray(trackList)) {
                                        tracks = trackList.map(t => {
                                            const songTitle = t.title || t.name || '';
                                            const subtitle = t.subtitle || (Array.isArray(t.artists) ? t.artists.map(a => a.name).join(', ') : '');
                                            const durationMs = Number(t.duration || t.duration_ms || 0) || 0;
                                            return { title: songTitle, artist: subtitle, durationMs };
                                        }).filter(t => t.title);
                                    } else if (type === 'track') {
                                        tracks = [{
                                            title: entity.name || entity.title || '',
                                            artist: entity.subtitle || (Array.isArray(entity.artists) ? entity.artists.map(a => a.name).join(', ') : ''),
                                            durationMs: Number(entity.duration || entity.duration_ms || 0) || 0
                                        }];
                                    }
                                }
                            }
                        } catch (err) {
                            console.warn('[SpotifyImporter] Embed parse fallback', err);
                        }
                    }

                    // If still empty, try Spotify oEmbed for title
                    if (tracks.length === 0 && (!signal || !signal.aborted)) {
                        try {
                            const oembedRes = await fetch(
                                `https://open.spotify.com/oembed?url=${encodeURIComponent(trimmed)}`,
                                signal ? { signal } : undefined
                            ).catch(() => null);
                            if (oembedRes && oembedRes.ok) {
                                const oembed = await oembedRes.json().catch(() => null);
                                if (oembed && oembed.title) title = oembed.title;
                            }
                        } catch (e) {
                            if (e && e.name === 'AbortError') throw e;
                        }
                    }

                    const totalCount = Math.max(declaredTotal, tracks.length);
                    const truncated = Boolean((declaredTotal > tracks.length) || (type === 'playlist' && tracks.length >= 100));

                    // Policy 10.1.2.10 FIX: NEVER treat the URL itself as a track name when parsing a Spotify link!
                    return { title, tracks, isSpotifyUrl: true, truncated, totalCount, source: 'embed' };
                }

                // Plain text track entries (e.g. "Song - Artist" or "Song by Artist")
                const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                tracks = lines.map(line => {
                    if (line.includes(' - ')) {
                        const parts = line.split(' - ');
                        return { title: parts[1].trim(), artist: parts[0].trim(), durationMs: 0 };
                    } else if (/ by /i.test(line)) {
                        const parts = line.split(/ by /i);
                        return { title: parts[0].trim(), artist: parts[1].trim(), durationMs: 0 };
                    }
                    return { title: line, artist: '', durationMs: 0 };
                });

                return { title, tracks, isSpotifyUrl: false, truncated: false, totalCount: tracks.length, source: 'text' };
            },

            syncMatchedSongs: () => {
                const sourceSongs = spotifyImporterWeb.trackEntries.length > 0
                    ? spotifyImporterWeb.trackEntries
                        .map((entry) => (entry.selectedIndex >= 0 ? entry.candidates[entry.selectedIndex] : null))
                        .filter(Boolean)
                    : (Array.isArray(spotifyImporterWeb.matchedSongs) ? spotifyImporterWeb.matchedSongs : []);
                const seenWebIds = new Set();
                spotifyImporterWeb.matchedSongs = sourceSongs.filter((song) => {
                    if (!song || !song.id) return false;
                    const id = String(song.id);
                    if (seenWebIds.has(id)) return false;
                    seenWebIds.add(id);
                    return true;
                });
                const saveBtn = document.getElementById('btn-sp-save-playlist');
                const playBtn = document.getElementById('btn-sp-play-now');
                const hasMatches = spotifyImporterWeb.matchedSongs.length > 0;
                if (saveBtn) saveBtn.disabled = !hasMatches;
                if (playBtn) playBtn.disabled = !hasMatches;
            },

            updateMatchCounter: (options = {}) => {
                const counterEl = document.getElementById('sp-match-counter');
                if (!counterEl) return;
                const total = spotifyImporterWeb.trackEntries.length;
                const matched = spotifyImporterWeb.trackEntries.filter((e) => e.status === 'matched' && e.selectedIndex >= 0).length;
                const processed = spotifyImporterWeb.trackEntries.filter((e) => e.status !== 'searching').length;

                if (options.cancelled) {
                    counterEl.textContent = `Cancelled — matched ${matched} of ${total} tracks`;
                    return;
                }
                if (spotifyImporterWeb.isImporting && processed < total) {
                    counterEl.textContent = `Matching ${processed} / ${total} tracks...`;
                    return;
                }
                const suffix = spotifyImporterWeb.source === 'api' && !spotifyImporterWeb.truncated
                    ? ' (All pages loaded)'
                    : (spotifyImporterWeb.truncated ? ' (100-track embed limit)' : '');
                counterEl.textContent = `Matched ${matched} of ${total} tracks${suffix}`;
            },

            _renderRowInnerHtml: (entry, idx) => {
                const selectedSong = entry.selectedIndex >= 0 ? entry.candidates[entry.selectedIndex] : null;
                const displayTitle = selectedSong ? selectedSong.name : entry.title;
                const displayArtist = selectedSong ? selectedSong.artist : (entry.artist || '');
                const artistMarkup = displayArtist ? ` — <span class="text-zinc-400 font-normal">${utils.escapeHtml(displayArtist)}</span>` : '';

                let rightControls = '';
                if (entry.status === 'searching') {
                    rightControls = `<span id="sp-status-${idx}" class="sp-badge-searching inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium">Searching</span>`;
                } else if (entry.status === 'matched') {
                    const swapLabel = entry.expanded ? 'Close' : 'Swap';
                    const swapBtnClass = entry.expanded
                        ? 'text-[11px] font-medium text-zinc-200 underline underline-offset-2 decoration-zinc-500'
                        : 'text-[11px] font-medium text-zinc-400 hover:text-white underline underline-offset-2 decoration-zinc-600 hover:decoration-zinc-300 transition-colors';
                    rightControls = `
                        <span id="sp-status-${idx}" class="sp-badge-matched inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium">Matched</span>
                        <button type="button" onclick="spotifyImporterWeb.toggleSwap(${idx})" class="${swapBtnClass}">${swapLabel}</button>
                    `;
                } else {
                    const badgeLabel = entry.status === 'error' ? 'Error' : 'Not found';
                    rightControls = `
                        <span id="sp-status-${idx}" class="sp-badge-error inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium mr-1">${badgeLabel}</span>
                        <button type="button" onclick="spotifyImporterWeb.retryTrack(${idx})" class="px-2 py-1 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 border border-white/10 transition-colors">Retry</button>
                        <button type="button" onclick="spotifyImporterWeb.toggleEditQuery(${idx})" class="px-2 py-1 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 border border-white/10 transition-colors">Edit query</button>
                    `;
                }

                let expandedMarkup = '';
                if (entry.expanded && entry.status === 'matched') {
                    const candidateRows = entry.candidates.map((cand, cIdx) => {
                        const isSelected = cIdx === entry.selectedIndex;
                        const dur = _formatDurationSafe(cand.duration);
                        const durMarkup = dur ? `<span class="text-[10px] text-zinc-500 shrink-0">${utils.escapeHtml(dur)}</span>` : '';
                        const btnMarkup = isSelected
                            ? `<span class="px-2 py-0.5 rounded bg-[#1DB954]/20 text-[11px] font-medium text-[#1DB954] border border-[#1DB954]/30 shrink-0">Active</span>`
                            : `<button type="button" onclick="spotifyImporterWeb.selectCandidate(${idx}, ${cIdx})" class="px-2 py-0.5 rounded bg-zinc-800 hover:bg-[#1DB954] hover:text-black text-[11px] font-medium text-zinc-200 border border-white/10 transition-colors shrink-0">Use</button>`;
                        return `
                            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                                <div class="min-w-0 flex items-center gap-2">
                                    <span class="text-[11px] text-zinc-200 truncate">${utils.escapeHtml(cand.name)}${cand.artist ? ` — ${utils.escapeHtml(cand.artist)}` : ''}</span>
                                    ${durMarkup}
                                </div>
                                ${btnMarkup}
                            </div>
                        `;
                    }).join('');
                    const emptyHint = entry.candidates.length <= 1
                        ? `<p class="text-[11px] text-zinc-500 px-1">Only 1 candidate returned. Refine the search query to find alternates.</p>`
                        : '';
                    expandedMarkup = `
                        <div class="pl-3 border-l-2 border-white/10 space-y-1.5 mt-2.5">
                            ${candidateRows}
                            ${emptyHint}
                            <div class="flex justify-end pt-0.5">
                                <button type="button" onclick="spotifyImporterWeb.toggleEditQuery(${idx})" class="text-[11px] text-zinc-400 hover:text-zinc-200 underline underline-offset-2">Edit search query</button>
                            </div>
                        </div>
                    `;
                }

                let editQueryMarkup = '';
                if (entry.editingQuery) {
                    editQueryMarkup = `
                        <div class="mt-2.5 flex items-center gap-1.5">
                            <input type="text" id="sp-edit-query-${idx}" value="${utils.escapeHtml(entry.query)}" class="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-white/[0.06] border border-white/15 text-xs text-zinc-100 focus:border-[#1DB954]" onkeydown="if(event.key==='Enter'){event.preventDefault();spotifyImporterWeb.submitEditedQuery(${idx});}">
                            <button type="button" onclick="spotifyImporterWeb.submitEditedQuery(${idx})" class="h-8 px-2.5 rounded-md bg-[#1DB954] hover:bg-[#1ed760] text-[11px] font-semibold text-black shrink-0">Search</button>
                            <button type="button" onclick="spotifyImporterWeb.toggleEditQuery(${idx})" class="h-8 px-2 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-300 border border-white/10 shrink-0">Cancel</button>
                        </div>
                    `;
                }

                return `
                    <div class="flex items-center justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-xs font-medium text-zinc-100 truncate">${utils.escapeHtml(displayTitle)}${artistMarkup}</p>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            ${rightControls}
                        </div>
                    </div>
                    ${expandedMarkup}
                    ${editQueryMarkup}
                `;
            },

            renderTrackRow: (idx) => {
                const entry = spotifyImporterWeb.trackEntries[idx];
                const rowEl = document.getElementById(`sp-item-${idx}`);
                if (!entry || !rowEl) return;
                rowEl.innerHTML = spotifyImporterWeb._renderRowInnerHtml(entry, idx);
            },

            toggleSwap: (idx) => {
                const entry = spotifyImporterWeb.trackEntries[idx];
                if (!entry) return;
                entry.expanded = !entry.expanded;
                if (!entry.expanded) entry.editingQuery = false;
                spotifyImporterWeb.renderTrackRow(idx);
            },

            selectCandidate: (idx, candidateIndex) => {
                const entry = spotifyImporterWeb.trackEntries[idx];
                if (!entry || !entry.candidates[candidateIndex]) return;
                entry.selectedIndex = candidateIndex;
                entry.status = 'matched';
                entry.expanded = false;
                entry.editingQuery = false;
                const chosen = entry.candidates[candidateIndex];
                if (typeof songStore !== 'undefined' && songStore && typeof songStore.add === 'function') {
                    songStore.add(chosen);
                }
                spotifyImporterWeb.syncMatchedSongs();
                spotifyImporterWeb.renderTrackRow(idx);
                spotifyImporterWeb.updateMatchCounter();
            },

            toggleEditQuery: (idx) => {
                const entry = spotifyImporterWeb.trackEntries[idx];
                if (!entry) return;
                entry.editingQuery = !entry.editingQuery;
                spotifyImporterWeb.renderTrackRow(idx);
                if (entry.editingQuery) {
                    const input = document.getElementById(`sp-edit-query-${idx}`);
                    if (input) {
                        input.focus();
                        if (typeof input.select === 'function') input.select();
                    }
                }
            },

            submitEditedQuery: async (idx) => {
                const entry = spotifyImporterWeb.trackEntries[idx];
                if (!entry) return;
                const input = document.getElementById(`sp-edit-query-${idx}`);
                const nextQuery = input ? input.value.trim() : entry.query;
                if (!nextQuery) return;
                entry.query = nextQuery;
                entry.editingQuery = false;
                await spotifyImporterWeb.retryTrack(idx);
            },

            retryTrack: async (idx) => {
                const entry = spotifyImporterWeb.trackEntries[idx];
                if (!entry) return;
                const sessionId = spotifyImporterWeb.activeSessionId;
                const signal = spotifyImporterWeb.abortController ? spotifyImporterWeb.abortController.signal : undefined;

                entry.status = 'searching';
                entry.editingQuery = false;
                spotifyImporterWeb.renderTrackRow(idx);

                try {
                    const rawResults = await jiosaavnAPI.searchSongs(entry.query, 5, signal ? { signal } : undefined);
                    if (sessionId !== spotifyImporterWeb.activeSessionId || (signal && signal.aborted)) return;
                    const ranked = spotifyImporterWeb.rankCandidates(entry, rawResults || []);
                    entry.candidates = ranked;
                    if (ranked.length > 0) {
                        entry.selectedIndex = 0;
                        entry.status = 'matched';
                        if (typeof songStore !== 'undefined' && songStore && typeof songStore.add === 'function') {
                            songStore.add(ranked[0]);
                        }
                    } else {
                        entry.selectedIndex = -1;
                        entry.status = 'not_found';
                    }
                } catch (e) {
                    if (sessionId !== spotifyImporterWeb.activeSessionId || (e && e.name === 'AbortError')) return;
                    entry.candidates = [];
                    entry.selectedIndex = -1;
                    entry.status = 'error';
                }

                spotifyImporterWeb.syncMatchedSongs();
                spotifyImporterWeb.renderTrackRow(idx);
                spotifyImporterWeb.updateMatchCounter();
            },

            updatePlaylistNameWarning: () => {
                const input = document.getElementById('sp-playlist-name-input');
                const warning = document.getElementById('sp-duplicate-warning');
                if (!input || !warning) return;
                const existing = (typeof state !== 'undefined' && state && state.playlists) ? state.playlists : {};
                const typed = input.value.trim();
                const original = spotifyImporterWeb.originalPlaylistTitle || '';

                if (typed && existing[typed]) {
                    const suggested = spotifyImporterWeb.getUniquePlaylistName(typed);
                    warning.textContent = `A playlist named ${typed} already exists — saving will create "${suggested}"`;
                    warning.classList.remove('hidden');
                } else if (original && existing[original] && typed && typed !== original) {
                    warning.textContent = `A playlist named ${original} already exists`;
                    warning.classList.remove('hidden');
                } else {
                    warning.textContent = '';
                    warning.classList.add('hidden');
                }
            },

            showActionsBar: () => {
                const actionsBar = document.getElementById('sp-actions-bar');
                const nameInput = document.getElementById('sp-playlist-name-input');
                if (nameInput) {
                    const uniqueName = spotifyImporterWeb.getUniquePlaylistName(spotifyImporterWeb.originalPlaylistTitle);
                    nameInput.value = uniqueName;
                    spotifyImporterWeb.playlistTitle = uniqueName;
                }
                spotifyImporterWeb.updatePlaylistNameWarning();
                spotifyImporterWeb.syncMatchedSongs();
                if (actionsBar) {
                    actionsBar.classList.remove('hidden');
                    actionsBar.classList.add('flex');
                }
            },

            startImport: async () => {
                const inputEl = document.getElementById('sp-link-input');
                const raw = inputEl ? inputEl.value.trim() : '';
                if (!raw) return;

                // Abort any previous in-flight import before starting a new session
                spotifyImporterWeb.cancelImport({ silent: true });
                const sessionId = ++spotifyImporterWeb.activeSessionId;
                const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                spotifyImporterWeb.abortController = controller;
                spotifyImporterWeb.isImporting = true;

                const btn = document.getElementById('btn-start-spotify-import');
                if (btn) btn.disabled = true;
                if (inputEl) inputEl.classList.add('sp-link-active');
                spotifyImporterWeb._setImportButtonMode('refetch');

                const matchSection = document.getElementById('sp-match-section');
                const actionsBar = document.getElementById('sp-actions-bar');
                const listEl = document.getElementById('sp-matched-tracks-list');
                const titleEl = document.getElementById('sp-imported-title');
                const counterEl = document.getElementById('sp-match-counter');
                const spinner = document.getElementById('sp-match-spinner');
                const banner = document.getElementById('sp-truncation-banner');
                const bannerText = document.getElementById('sp-truncation-text');

                if (matchSection) {
                    matchSection.classList.remove('hidden');
                    matchSection.classList.add('flex');
                }
                if (actionsBar) {
                    actionsBar.classList.add('hidden');
                    actionsBar.classList.remove('flex');
                }
                if (banner) banner.classList.add('hidden');
                if (listEl) listEl.innerHTML = '';
                if (counterEl) counterEl.textContent = 'Resolving Spotify link...';
                if (spinner) spinner.classList.remove('hidden');

                let extracted;
                try {
                    extracted = await spotifyImporterWeb.extractTracksFromInput(
                        raw,
                        controller ? { signal: controller.signal } : undefined
                    );
                } catch (err) {
                    if (sessionId !== spotifyImporterWeb.activeSessionId || (err && err.name === 'AbortError')) return;
                    extracted = { title: 'Imported Playlist', tracks: [], isSpotifyUrl: spotifyImporterWeb.isSpotifyUrl(raw), truncated: false, totalCount: 0, source: 'embed' };
                }

                if (sessionId !== spotifyImporterWeb.activeSessionId || (controller && controller.signal.aborted)) return;

                spotifyImporterWeb.originalPlaylistTitle = extracted.title || 'Imported Playlist';
                spotifyImporterWeb.playlistTitle = spotifyImporterWeb.getUniquePlaylistName(spotifyImporterWeb.originalPlaylistTitle);
                spotifyImporterWeb.truncated = Boolean(extracted.truncated);
                spotifyImporterWeb.totalCount = Number(extracted.totalCount) || extracted.tracks.length;
                spotifyImporterWeb.source = extracted.source || 'embed';
                if (titleEl) titleEl.textContent = spotifyImporterWeb.originalPlaylistTitle;

                const tracks = extracted.tracks || [];
                if (tracks.length === 0) {
                    spotifyImporterWeb.isImporting = false;
                    const failMsg = extracted.isSpotifyUrl
                        ? 'Could not extract tracks from this Spotify link. Please ensure the playlist is public and try again.'
                        : 'No tracks could be found. Please enter song titles (e.g. "Song - Artist").';
                    if (listEl) listEl.innerHTML = `<div class="text-xs text-red-400 py-5 text-center px-4 font-semibold">${failMsg}</div>`;
                    if (counterEl) counterEl.textContent = '0 tracks found';
                    if (btn) btn.disabled = false;
                    if (spinner) spinner.classList.add('hidden');
                    return;
                }

                if (spotifyImporterWeb.truncated && banner) {
                    if (bannerText) {
                        const totalNote = spotifyImporterWeb.totalCount > tracks.length
                            ? `Showing first ${tracks.length} of ${spotifyImporterWeb.totalCount} tracks`
                            : `Showing first ${tracks.length} tracks`;
                        bannerText.textContent = `${totalNote} — Spotify embed fallback is limited to 100 tracks. Configure Spotify API credentials on the server to import full playlists.`;
                    }
                    banner.classList.remove('hidden');
                }

                spotifyImporterWeb.matchedSongs = [];
                spotifyImporterWeb.trackEntries = tracks.map((t, idx) => ({
                    index: idx,
                    title: t.title || '',
                    artist: t.artist || '',
                    durationMs: Number(t.durationMs || t.duration_ms || 0) || 0,
                    query: t.artist ? `${t.title} ${t.artist}` : t.title,
                    status: 'searching',
                    candidates: [],
                    selectedIndex: -1,
                    expanded: false,
                    editingQuery: false,
                }));

                if (listEl) {
                    listEl.innerHTML = spotifyImporterWeb.trackEntries.map((entry, idx) => `
                        <div id="sp-item-${idx}" class="sp-track-item py-3">
                            ${spotifyImporterWeb._renderRowInnerHtml(entry, idx)}
                        </div>
                    `).join('');
                }
                spotifyImporterWeb.updateMatchCounter();

                let nextIdx = 0;
                const CONCURRENCY = 5;

                const matchWorker = async () => {
                    while (nextIdx < spotifyImporterWeb.trackEntries.length) {
                        if (sessionId !== spotifyImporterWeb.activeSessionId || (controller && controller.signal.aborted)) return;
                        const i = nextIdx++;
                        const entry = spotifyImporterWeb.trackEntries[i];

                        try {
                            const rawResults = await jiosaavnAPI.searchSongs(
                                entry.query,
                                5,
                                controller ? { signal: controller.signal } : undefined
                            );
                            if (sessionId !== spotifyImporterWeb.activeSessionId || (controller && controller.signal.aborted)) return;
                            const ranked = spotifyImporterWeb.rankCandidates(entry, rawResults || []);
                            entry.candidates = ranked;
                            if (ranked.length > 0) {
                                entry.selectedIndex = 0;
                                entry.status = 'matched';
                                if (typeof songStore !== 'undefined' && songStore && typeof songStore.add === 'function') {
                                    songStore.add(ranked[0]);
                                }
                            } else {
                                entry.selectedIndex = -1;
                                entry.status = 'not_found';
                            }
                        } catch (e) {
                            if (sessionId !== spotifyImporterWeb.activeSessionId || (controller && controller.signal.aborted) || (e && e.name === 'AbortError')) {
                                return;
                            }
                            entry.candidates = [];
                            entry.selectedIndex = -1;
                            entry.status = 'error';
                        }

                        if (sessionId !== spotifyImporterWeb.activeSessionId || (controller && controller.signal.aborted)) return;
                        spotifyImporterWeb.renderTrackRow(i);
                        spotifyImporterWeb.updateMatchCounter();
                    }
                };

                await Promise.all(
                    Array.from({ length: Math.min(CONCURRENCY, spotifyImporterWeb.trackEntries.length) }, () => matchWorker())
                );

                if (sessionId !== spotifyImporterWeb.activeSessionId || (controller && controller.signal.aborted)) return;

                spotifyImporterWeb.isImporting = false;
                spotifyImporterWeb.syncMatchedSongs();
                spotifyImporterWeb.updateMatchCounter();
                if (spinner) spinner.classList.add('hidden');
                if (btn) btn.disabled = false;
                spotifyImporterWeb.showActionsBar();
            },

            playImported: () => {
                spotifyImporterWeb.syncMatchedSongs();
                if (spotifyImporterWeb.matchedSongs.length === 0) return;
                state.queue = [...spotifyImporterWeb.matchedSongs];
                state.userQueue = [];
                state.idx = 0;
                player.playDirect(state.queue[0]);
                ui.toggleSpotifyModal(false);
                ui.renderQueue();
            },

            saveAsPlaylist: async () => {
                spotifyImporterWeb.syncMatchedSongs();
                if (spotifyImporterWeb.matchedSongs.length === 0) return;
                const seenSaveIds = new Set();
                const uniqueSongs = spotifyImporterWeb.matchedSongs.filter((song) => {
                    if (!song || !song.id) return false;
                    const id = String(song.id);
                    if (seenSaveIds.has(id)) return false;
                    seenSaveIds.add(id);
                    return true;
                });
                if (uniqueSongs.length === 0) return;

                const nameInput = document.getElementById('sp-playlist-name-input');
                const desiredName = (nameInput && nameInput.value.trim()) || spotifyImporterWeb.playlistTitle || 'Spotify Import';
                const uniqueName = spotifyImporterWeb.getUniquePlaylistName(desiredName);

                state.playlists[uniqueName] = uniqueSongs;
                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                if (window.cloudLibrary && cloudLibrary.savePlaylist) {
                    cloudLibrary.savePlaylist(uniqueName);
                }
                ui.toggleSpotifyModal(false);
                ui.renderPlaylists();
                ui.openPlaylist(uniqueName);
            }
        };
        window.spotifyImporterWeb = spotifyImporterWeb;


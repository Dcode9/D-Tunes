        // ============================================
        // YOUTUBE MUSIC (YOUTUBE DATA API v3) IMPORTER
        // ============================================
        // Note: Google does not offer an official YouTube Music API.
        // This importer uses the official YouTube Data API v3 with the
        // read-only scope (youtube.readonly) via Google Identity Services
        // popup OAuth so any D'Tunes user (including guests) can connect
        // any Google account without exposing tokens to D'Tunes servers.
        const YTM_API_BASE = 'https://www.googleapis.com/youtube/v3';
        const YTM_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
        const YTM_GSI_SRC = 'https://accounts.google.com/gsi/client';
        const YTM_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
        const YTM_DEFAULT_CLIENT_ID = '906225273455-bu2ec4j3rmverrq7mojos30fsa2bk0va.apps.googleusercontent.com';
        const YTM_MAX_LIKED_VIDEOS = 500;
        const YTM_MAX_SUBSCRIPTIONS = 250;
        const YTM_MAX_PLAYLIST_ITEMS = 500;
        const YTM_MATCH_CONCURRENCY = 5;
        const YTM_ARTIST_CONCURRENCY = 4;

        const ytmHelpers = {
            sanitizeThumbUrl: (url) => {
                if (typeof url !== 'string') return '';
                const trimmed = url.trim();
                if (!trimmed) return '';
                try {
                    const parsed = new URL(trimmed);
                    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
                } catch (_) {}
                return '';
            },

            pickBestThumbnail: (thumbnails) => {
                if (!thumbnails || typeof thumbnails !== 'object') return '';
                const candidate = thumbnails.high?.url || thumbnails.medium?.url || thumbnails.standard?.url || thumbnails.default?.url || thumbnails.maxres?.url || '';
                return ytmHelpers.sanitizeThumbUrl(candidate);
            },

            escapeHtmlFallback: (str) => {
                if (typeof utils !== 'undefined' && typeof utils.escapeHtml === 'function') {
                    return utils.escapeHtml(str);
                }
                return String(str ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;')
                    .replace(/'/g, '&#39;');
            },

            normalizeName: (str) => {
                return String(str || '')
                    .toLowerCase()
                    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
                    .replace(/[^a-z0-9\s]/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
            },

            cleanChannelName: (name) => {
                return String(name || '')
                    .replace(/\s*-\s*Topic$/i, '')
                    .replace(/\s*VEVO$/i, '')
                    .replace(/\s+(?:Official|Music|Channel|Records|Entertainment)$/i, '')
                    .replace(/\s+/g, ' ')
                    .trim();
            },

            parseTrackMetadata: (rawTitle, rawChannel) => {
                const originalTitle = String(rawTitle || '').trim();
                const originalChannel = String(rawChannel || '').trim();

                if (!originalTitle || /^(deleted video|private video)$/i.test(originalTitle)) {
                    return null;
                }

                // Strip common YouTube video noise suffixes/tags
                let cleanedTitle = originalTitle
                    .replace(/\s*[\(\[]\s*(?:official\s*(?:music\s*)?video|official\s*audio|official\s*lyric\s*video|lyric(?:s)?\s*video|lyrics?|audio|visualizer|mv|m\/v|hd|hq|4k|8k|remastered(?:\s*\d{4})?|full\s*(?:song|video|audio)|explicit|clean|prod\.?[^)\]]*)\s*[\)\]]/gi, '')
                    .replace(/\s*\|\s*(?:official\s*(?:music\s*)?video|official\s*audio|lyric(?:s)?\s*video|lyrics?|full\s*(?:song|video)|ts|t-series.*|zee music.*|sony music.*|yrf.*|saregama.*|tips official.*).*$/i, '')
                    .replace(/\s+/g, ' ')
                    .trim();

                let artist = ytmHelpers.cleanChannelName(originalChannel);
                let title = cleanedTitle || originalTitle;

                // Split "Artist - Song Title" when present
                const dashMatch = title.match(/^(.+?)\s+[-\u2013\u2014]\s+(.+)$/);
                if (dashMatch) {
                    const left = dashMatch[1].trim();
                    const right = dashMatch[2].trim();
                    if (left && right) {
                        artist = left;
                        title = right;
                    }
                }

                // Strip inline feat./ft. tails slightly for cleaner JioSaavn search
                const searchTitle = title.replace(/\s*[\(\[]?\s*(?:ft\.?|feat\.?)\s+[^)\]]+[\)\]]?/gi, '').trim() || title;
                const query = artist ? `${searchTitle} ${artist}` : searchTitle;

                return {
                    title,
                    artist,
                    query: query.trim(),
                    rawTitle: originalTitle,
                    rawChannel: originalChannel
                };
            },

            matchArtistResult: (channelName, candidates) => {
                if (!Array.isArray(candidates) || candidates.length === 0) return null;
                const clean = ytmHelpers.cleanChannelName(channelName);
                const target = ytmHelpers.normalizeName(clean);
                if (!target || target.length < 2) return null;

                // 1. Exact normalized match
                for (const candidate of candidates) {
                    const candNorm = ytmHelpers.normalizeName(candidate?.name || candidate?.title);
                    if (candNorm && candNorm === target) return candidate;
                }

                // 2. Strong prefix/token containment match (avoids random unrelated channels)
                for (const candidate of candidates) {
                    const candNorm = ytmHelpers.normalizeName(candidate?.name || candidate?.title);
                    if (!candNorm || candNorm.length < 3) continue;
                    const shorter = target.length <= candNorm.length ? target : candNorm;
                    const longer = target.length <= candNorm.length ? candNorm : target;
                    if (shorter.length >= 4 && (longer.startsWith(`${shorter} `) || longer === shorter)) {
                        return candidate;
                    }
                }

                return null;
            },

            getUniquePlaylistName: (desiredName, existingPlaylists) => {
                const base = String(desiredName || 'YT Music Import').trim() || 'YT Music Import';
                const map = existingPlaylists || {};
                if (!Object.prototype.hasOwnProperty.call(map, base)) return base;
                let num = 1;
                while (Object.prototype.hasOwnProperty.call(map, `${base} (${num})`)) {
                    num++;
                }
                return `${base} (${num})`;
            },

            dedupeSongsById: (songs) => {
                const seen = new Set();
                const out = [];
                for (const song of (songs || [])) {
                    if (!song || !song.id) continue;
                    const id = String(song.id);
                    if (seen.has(id)) continue;
                    seen.add(id);
                    out.push(song);
                }
                return out;
            }
        };

        const ytMusicImporter = {
            clientId: '',
            desktopClientId: '',
            configured: false,
            configLoaded: false,
            token: null,
            tokenClient: null,
            gsiPromise: null,
            includeNonMusicLikes: false,

            isDesktopElectron: () => Boolean(
                typeof window !== 'undefined'
                && window.electronAPI
                && window.electronAPI.isDesktopApp
                && typeof window.electronAPI.startYouTubeMusicAuth === 'function'
            ),

            profile: null,
            playlists: [],
            allLikedVideos: [],
            musicLikedVideos: [],
            subscriptions: [],
            selectedPlaylistIds: new Set(),
            importLikedMusic: true,
            importSubscriptions: true,
            isImporting: false,

            helpers: ytmHelpers,

            setView: (viewName) => {
                const views = ['connect', 'unconfigured', 'loading', 'select', 'importing', 'done'];
                views.forEach((v) => {
                    const el = document.getElementById(`ytm-view-${v}`);
                    if (!el) return;
                    if (v === viewName) {
                        el.classList.remove('hidden');
                        el.classList.add('flex');
                    } else {
                        el.classList.add('hidden');
                        el.classList.remove('flex');
                    }
                });
            },

            setError: (msg) => {
                const el = document.getElementById('ytm-error-banner');
                if (!el) return;
                if (!msg) {
                    el.classList.add('hidden');
                    el.textContent = '';
                    return;
                }
                el.textContent = msg;
                el.classList.remove('hidden');
            },

            loadConfig: async (force = false) => {
                const isDesktop = ytMusicImporter.isDesktopElectron();
                if (ytMusicImporter.configLoaded && !force) {
                    const activeId = isDesktop ? ytMusicImporter.desktopClientId : ytMusicImporter.clientId;
                    return {
                        configured: Boolean(activeId),
                        clientId: activeId,
                        webClientId: ytMusicImporter.clientId,
                        desktopClientId: ytMusicImporter.desktopClientId
                    };
                }

                // Optional inline override for self-hosted builds/tests
                const inlineWebId = typeof window !== 'undefined' && typeof window.__DTUNES_YOUTUBE_CLIENT_ID__ === 'string'
                    ? window.__DTUNES_YOUTUBE_CLIENT_ID__.trim()
                    : '';
                const inlineDesktopId = typeof window !== 'undefined' && typeof window.__DTUNES_YOUTUBE_DESKTOP_CLIENT_ID__ === 'string'
                    ? window.__DTUNES_YOUTUBE_DESKTOP_CLIENT_ID__.trim()
                    : '';
                if (inlineWebId || inlineDesktopId) {
                    ytMusicImporter.clientId = inlineWebId || inlineDesktopId;
                    ytMusicImporter.desktopClientId = inlineDesktopId || inlineWebId;
                    const activeId = isDesktop ? ytMusicImporter.desktopClientId : ytMusicImporter.clientId;
                    ytMusicImporter.configured = Boolean(activeId);
                    ytMusicImporter.configLoaded = true;
                    return {
                        configured: ytMusicImporter.configured,
                        clientId: activeId,
                        webClientId: ytMusicImporter.clientId,
                        desktopClientId: ytMusicImporter.desktopClientId
                    };
                }

                try {
                    const res = await fetch('/api/config/youtube', { cache: 'no-store' });
                    if (res.ok) {
                        const data = await res.json();
                        const cid = String(data?.clientId || '').trim();
                        const hasDesktopField = data && Object.prototype.hasOwnProperty.call(data, 'desktopClientId');
                        const dcid = hasDesktopField ? String(data.desktopClientId || '').trim() : cid;
                        ytMusicImporter.clientId = cid;
                        ytMusicImporter.desktopClientId = dcid;
                        const activeId = isDesktop ? dcid : cid;
                        ytMusicImporter.configured = Boolean(activeId);
                        ytMusicImporter.configLoaded = true;
                        return {
                            configured: ytMusicImporter.configured,
                            clientId: activeId,
                            webClientId: cid,
                            desktopClientId: dcid
                        };
                    }
                } catch (err) {
                    console.warn('[YTMusic] Failed to load YouTube OAuth config, using default client ID:', err);
                }

                ytMusicImporter.clientId = YTM_DEFAULT_CLIENT_ID;
                ytMusicImporter.desktopClientId = YTM_DEFAULT_CLIENT_ID;
                ytMusicImporter.configured = Boolean(YTM_DEFAULT_CLIENT_ID);
                ytMusicImporter.configLoaded = true;
                return {
                    configured: ytMusicImporter.configured,
                    clientId: YTM_DEFAULT_CLIENT_ID,
                    webClientId: YTM_DEFAULT_CLIENT_ID,
                    desktopClientId: YTM_DEFAULT_CLIENT_ID
                };
            },

            loadGsiScript: () => {
                if (typeof window !== 'undefined' && window.google?.accounts?.oauth2?.initTokenClient) {
                    return Promise.resolve();
                }
                if (ytMusicImporter.gsiPromise) return ytMusicImporter.gsiPromise;

                ytMusicImporter.gsiPromise = new Promise((resolve, reject) => {
                    const existing = document.querySelector(`script[src="${YTM_GSI_SRC}"]`);
                    if (existing) {
                        existing.addEventListener('load', () => resolve(), { once: true });
                        existing.addEventListener('error', () => reject(new Error('Failed to load Google Identity Services')), { once: true });
                        return;
                    }
                    const script = document.createElement('script');
                    script.src = YTM_GSI_SRC;
                    script.async = true;
                    script.defer = true;
                    script.onload = () => resolve();
                    script.onerror = () => {
                        ytMusicImporter.gsiPromise = null;
                        reject(new Error('Could not load Google sign-in script. Check your network or ad blocker.'));
                    };
                    document.head.appendChild(script);
                });

                return ytMusicImporter.gsiPromise;
            },

            onModalOpen: async () => {
                ytMusicImporter.setError('');
                if (ytMusicImporter.isImporting) {
                    ytMusicImporter.setView('importing');
                    return;
                }
                if (ytMusicImporter.token && ytMusicImporter.profile) {
                    ytMusicImporter.renderSelectionView();
                    ytMusicImporter.setView('select');
                    return;
                }

                ytMusicImporter.setView('loading');
                const loadingLabel = document.getElementById('ytm-loading-label');
                if (loadingLabel) loadingLabel.textContent = 'Checking YouTube Music setup...';

                const cfg = await ytMusicImporter.loadConfig();
                if (!cfg.configured) {
                    ytMusicImporter.setView('unconfigured');
                    return;
                }
                ytMusicImporter.setView('connect');
            },

            connect: async () => {
                ytMusicImporter.setError('');
                const cfg = await ytMusicImporter.loadConfig();
                if (!cfg.configured || !cfg.clientId) {
                    ytMusicImporter.setView('unconfigured');
                    return;
                }

                const btn = document.getElementById('btn-ytm-connect');
                if (btn) btn.disabled = true;

                if (ytMusicImporter.isDesktopElectron()) {
                    try {
                        const result = await window.electronAPI.startYouTubeMusicAuth({
                            clientId: cfg.clientId,
                            scope: YTM_SCOPE
                        });
                        if (btn) btn.disabled = false;
                        if (!result || !result.ok || !result.accessToken) {
                            const errText = result?.error || 'Google authorization was cancelled.';
                            ytMusicImporter.setError(errText);
                            return;
                        }
                        // Keep token in memory only — never persist to localStorage or send to D'Tunes backend
                        ytMusicImporter.token = result.accessToken;
                        await ytMusicImporter.loadUserData();
                    } catch (err) {
                        if (btn) btn.disabled = false;
                        ytMusicImporter.setError(err?.message || 'Failed to complete Google sign-in.');
                    }
                    return;
                }

                try {
                    await ytMusicImporter.loadGsiScript();
                    const tokenClient = window.google.accounts.oauth2.initTokenClient({
                        client_id: cfg.clientId,
                        scope: YTM_SCOPE,
                        prompt: 'select_account',
                        callback: async (response) => {
                            if (btn) btn.disabled = false;
                            if (!response || response.error || !response.access_token) {
                                const errText = response?.error_description || response?.error || 'Google authorization was cancelled.';
                                ytMusicImporter.setError(errText);
                                return;
                            }
                            // Keep token in memory only — never persist to localStorage or send to D'Tunes backend
                            ytMusicImporter.token = response.access_token;
                            await ytMusicImporter.loadUserData();
                        },
                        error_callback: (err) => {
                            if (btn) btn.disabled = false;
                            const msg = err?.type === 'popup_closed'
                                ? 'Sign-in popup was closed before completing authorization.'
                                : (err?.message || 'Google authorization popup could not be opened.');
                            ytMusicImporter.setError(msg);
                        }
                    });
                    ytMusicImporter.tokenClient = tokenClient;
                    tokenClient.requestAccessToken();
                } catch (err) {
                    if (btn) btn.disabled = false;
                    ytMusicImporter.setError(err?.message || 'Failed to initialize Google sign-in.');
                }
            },

            disconnect: (silent = false) => {
                const token = ytMusicImporter.token;
                if (token) {
                    if (typeof window !== 'undefined' && window.google?.accounts?.oauth2?.revoke) {
                        try { window.google.accounts.oauth2.revoke(token, () => {}); } catch (_) {}
                    } else if (typeof fetch === 'function') {
                        try {
                            Promise.resolve(
                                fetch(YTM_REVOKE_ENDPOINT, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                                    body: `token=${encodeURIComponent(token)}`
                                })
                            ).catch(() => {});
                        } catch (_) {}
                    }
                }
                ytMusicImporter.token = null;
                ytMusicImporter.profile = null;
                ytMusicImporter.playlists = [];
                ytMusicImporter.allLikedVideos = [];
                ytMusicImporter.musicLikedVideos = [];
                ytMusicImporter.subscriptions = [];
                ytMusicImporter.selectedPlaylistIds = new Set();
                ytMusicImporter.includeNonMusicLikes = false;
                ytMusicImporter.isImporting = false;
                ytMusicImporter.setError('');
                if (!silent) {
                    ytMusicImporter.setView(ytMusicImporter.configured ? 'connect' : 'unconfigured');
                }
            },

            apiGet: async (endpoint, params = {}) => {
                if (!ytMusicImporter.token) throw new Error('Not authenticated with YouTube.');
                const url = new URL(`${YTM_API_BASE}/${endpoint}`);
                Object.entries(params).forEach(([key, value]) => {
                    if (value !== undefined && value !== null && value !== '') {
                        url.searchParams.set(key, String(value));
                    }
                });
                const res = await fetch(url.toString(), {
                    headers: { 'Authorization': `Bearer ${ytMusicImporter.token}` }
                });
                if (!res.ok) {
                    let message = `YouTube API error (${res.status})`;
                    try {
                        const errJson = await res.json();
                        if (errJson?.error?.message) message = errJson.error.message;
                    } catch (_) {}
                    const err = new Error(message);
                    err.status = res.status;
                    throw err;
                }
                return res.json();
            },

            fetchPaginated: async (endpoint, params, maxItems = 500) => {
                const items = [];
                let pageToken = '';
                do {
                    const data = await ytMusicImporter.apiGet(endpoint, {
                        ...params,
                        maxResults: 50,
                        ...(pageToken ? { pageToken } : {})
                    });
                    const batch = Array.isArray(data?.items) ? data.items : [];
                    items.push(...batch);
                    pageToken = data?.nextPageToken || '';
                } while (pageToken && items.length < maxItems);
                return items.slice(0, maxItems);
            },

            loadUserData: async () => {
                ytMusicImporter.setView('loading');
                ytMusicImporter.setError('');
                const label = document.getElementById('ytm-loading-label');

                try {
                    if (label) label.textContent = 'Reading your YouTube profile...';
                    const channelRes = await ytMusicImporter.apiGet('channels', {
                        part: 'snippet,statistics,contentDetails',
                        mine: 'true'
                    });
                    const channel = channelRes?.items?.[0] || null;
                    ytMusicImporter.profile = channel ? {
                        id: channel.id || '',
                        title: channel.snippet?.title || 'YouTube User',
                        handle: channel.snippet?.customUrl || '',
                        avatar: ytmHelpers.pickBestThumbnail(channel.snippet?.thumbnails),
                        subscriberCount: Number(channel.statistics?.subscriberCount || 0),
                        videoCount: Number(channel.statistics?.videoCount || 0),
                        likesPlaylistId: channel.contentDetails?.relatedPlaylists?.likes || ''
                    } : {
                        id: '',
                        title: 'YouTube Account',
                        handle: '',
                        avatar: '',
                        subscriberCount: 0,
                        videoCount: 0,
                        likesPlaylistId: ''
                    };

                    if (label) label.textContent = 'Fetching your playlists...';
                    const rawPlaylists = await ytMusicImporter.fetchPaginated('playlists', {
                        part: 'snippet,contentDetails,status',
                        mine: 'true'
                    }, 200);
                    ytMusicImporter.playlists = rawPlaylists.map((p) => ({
                        id: p.id,
                        title: p.snippet?.title || 'Untitled Playlist',
                        description: p.snippet?.description || '',
                        thumbnail: ytmHelpers.pickBestThumbnail(p.snippet?.thumbnails),
                        itemCount: Number(p.contentDetails?.itemCount || 0),
                        privacy: p.status?.privacyStatus || 'private'
                    })).filter((p) => p.id && p.itemCount > 0);
                    ytMusicImporter.selectedPlaylistIds = new Set(ytMusicImporter.playlists.map((p) => p.id));

                    if (label) label.textContent = 'Fetching your liked music...';
                    let rawLikes = [];
                    try {
                        rawLikes = await ytMusicImporter.fetchPaginated('videos', {
                            part: 'snippet,contentDetails',
                            myRating: 'like'
                        }, YTM_MAX_LIKED_VIDEOS);
                    } catch (likesErr) {
                        console.warn('[YTMusic] Failed to fetch liked videos:', likesErr);
                    }
                    ytMusicImporter.allLikedVideos = rawLikes.map((v) => ({
                        videoId: v.id || '',
                        title: v.snippet?.title || '',
                        channelTitle: v.snippet?.channelTitle || '',
                        categoryId: String(v.snippet?.categoryId || ''),
                        thumbnail: ytmHelpers.pickBestThumbnail(v.snippet?.thumbnails)
                    })).filter((v) => v.title && !/^(deleted video|private video)$/i.test(v.title));
                    ytMusicImporter.musicLikedVideos = ytMusicImporter.allLikedVideos.filter((v) => v.categoryId === '10');

                    if (label) label.textContent = 'Fetching your subscribed artists & channels...';
                    let rawSubs = [];
                    try {
                        rawSubs = await ytMusicImporter.fetchPaginated('subscriptions', {
                            part: 'snippet',
                            mine: 'true',
                            order: 'relevance'
                        }, YTM_MAX_SUBSCRIPTIONS);
                    } catch (subsErr) {
                        console.warn('[YTMusic] Failed to fetch subscriptions:', subsErr);
                    }
                    ytMusicImporter.subscriptions = rawSubs.map((s) => ({
                        channelId: s.snippet?.resourceId?.channelId || '',
                        title: s.snippet?.title || '',
                        thumbnail: ytmHelpers.pickBestThumbnail(s.snippet?.thumbnails),
                        description: s.snippet?.description || ''
                    })).filter((s) => s.title);

                    ytMusicImporter.importLikedMusic = ytMusicImporter.getActiveLikedVideos().length > 0;
                    ytMusicImporter.importSubscriptions = ytMusicImporter.subscriptions.length > 0;

                    ytMusicImporter.renderSelectionView();
                    ytMusicImporter.setView('select');
                } catch (err) {
                    console.error('[YTMusic] Load account data error:', err);
                    if (err?.status === 401) {
                        ytMusicImporter.disconnect(false);
                        ytMusicImporter.setError('Your Google session expired. Please reconnect.');
                        return;
                    }
                    ytMusicImporter.setView('connect');
                    ytMusicImporter.setError(err?.message || 'Could not read your YouTube data. Make sure YouTube Data API v3 is enabled and you granted read access.');
                }
            },

            getActiveLikedVideos: () => {
                return ytMusicImporter.includeNonMusicLikes
                    ? ytMusicImporter.allLikedVideos
                    : ytMusicImporter.musicLikedVideos;
            },

            toggleLikedMusic: (checked) => {
                ytMusicImporter.importLikedMusic = Boolean(checked);
                ytMusicImporter.updateImportButtonLabel();
            },

            toggleIncludeNonMusicLikes: (checked) => {
                ytMusicImporter.includeNonMusicLikes = Boolean(checked);
                const countEl = document.getElementById('ytm-liked-count');
                const activeCount = ytMusicImporter.getActiveLikedVideos().length;
                if (countEl) {
                    countEl.textContent = ytMusicImporter.includeNonMusicLikes
                        ? `${activeCount} liked videos (all categories)`
                        : `${activeCount} music videos (of ${ytMusicImporter.allLikedVideos.length} liked)`;
                }
                const checkbox = document.getElementById('ytm-check-liked');
                if (activeCount > 0 && checkbox && checkbox.disabled) {
                    checkbox.disabled = false;
                }
                ytMusicImporter.updateImportButtonLabel();
            },

            toggleSubscriptions: (checked) => {
                ytMusicImporter.importSubscriptions = Boolean(checked);
                ytMusicImporter.updateImportButtonLabel();
            },

            togglePlaylist: (playlistId, checked) => {
                if (checked) ytMusicImporter.selectedPlaylistIds.add(playlistId);
                else ytMusicImporter.selectedPlaylistIds.delete(playlistId);
                ytMusicImporter.updateImportButtonLabel();
            },

            toggleAllPlaylists: (selectAll) => {
                if (selectAll) {
                    ytMusicImporter.selectedPlaylistIds = new Set(ytMusicImporter.playlists.map((p) => p.id));
                } else {
                    ytMusicImporter.selectedPlaylistIds.clear();
                }
                document.querySelectorAll('.ytm-playlist-checkbox').forEach((cb) => {
                    cb.checked = Boolean(selectAll);
                });
                ytMusicImporter.updateImportButtonLabel();
            },

            updateImportButtonLabel: () => {
                const btn = document.getElementById('btn-ytm-start-import');
                if (!btn) return;
                const likedCount = ytMusicImporter.importLikedMusic ? ytMusicImporter.getActiveLikedVideos().length : 0;
                const plCount = ytMusicImporter.selectedPlaylistIds.size;
                const subCount = ytMusicImporter.importSubscriptions ? ytMusicImporter.subscriptions.length : 0;
                const totalSelections = plCount + (likedCount > 0 ? 1 : 0) + (subCount > 0 ? 1 : 0);
                btn.disabled = totalSelections === 0;
                const parts = [];
                if (plCount > 0) parts.push(`${plCount} playlist${plCount === 1 ? '' : 's'}`);
                if (likedCount > 0) parts.push(`${likedCount} liked`);
                if (subCount > 0) parts.push(`${subCount} channels`);
                btn.textContent = parts.length > 0 ? `Import (${parts.join(', ')})` : 'Select items to import';
            },

            renderSelectionView: () => {
                const esc = ytmHelpers.escapeHtmlFallback;
                const profileEl = document.getElementById('ytm-profile-card');
                if (profileEl && ytMusicImporter.profile) {
                    const p = ytMusicImporter.profile;
                    const avatarHtml = p.avatar
                        ? `<img src="${esc(p.avatar)}" alt="" class="w-10 h-10 rounded-full object-cover border border-white/15 flex-shrink-0">`
                        : `<div class="w-10 h-10 rounded-full bg-[#FF0033]/20 text-[#FF4E6B] flex items-center justify-center font-bold text-sm flex-shrink-0">${esc((p.title || 'Y').slice(0, 1).toUpperCase())}</div>`;
                    const subMeta = [
                        p.handle || '',
                        `${ytMusicImporter.playlists.length} playlists`,
                        `${ytMusicImporter.musicLikedVideos.length} liked music`,
                        `${ytMusicImporter.subscriptions.length} subs`
                    ].filter(Boolean).join(' • ');
                    profileEl.innerHTML = `
                        ${avatarHtml}
                        <div class="min-w-0 flex-1">
                            <p class="text-sm font-semibold text-white truncate">${esc(p.title)}</p>
                            <p class="text-[11px] text-gray-400 truncate">${esc(subMeta)}</p>
                        </div>
                        <button type="button" data-action="ytMusicImporter.disconnect" data-arg="false" class="text-[11px] text-gray-400 hover:text-white px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 transition flex-shrink-0 cursor-pointer">
                            Disconnect
                        </button>
                    `;
                }

                const likedCheckbox = document.getElementById('ytm-check-liked');
                const likedCountEl = document.getElementById('ytm-liked-count');
                const nonMusicToggle = document.getElementById('ytm-include-nonmusic');
                const activeLikedCount = ytMusicImporter.getActiveLikedVideos().length;
                if (likedCheckbox) {
                    likedCheckbox.checked = ytMusicImporter.importLikedMusic && activeLikedCount > 0;
                    likedCheckbox.disabled = activeLikedCount === 0 && ytMusicImporter.allLikedVideos.length === 0;
                }
                if (nonMusicToggle) {
                    nonMusicToggle.checked = ytMusicImporter.includeNonMusicLikes;
                }
                if (likedCountEl) {
                    likedCountEl.textContent = ytMusicImporter.includeNonMusicLikes
                        ? `${activeLikedCount} liked videos (all categories)`
                        : `${activeLikedCount} music videos (of ${ytMusicImporter.allLikedVideos.length} liked)`;
                }

                const subsCheckbox = document.getElementById('ytm-check-subs');
                const subsCountEl = document.getElementById('ytm-subs-count');
                if (subsCheckbox) {
                    subsCheckbox.checked = ytMusicImporter.importSubscriptions && ytMusicImporter.subscriptions.length > 0;
                    subsCheckbox.disabled = ytMusicImporter.subscriptions.length === 0;
                }
                if (subsCountEl) {
                    subsCountEl.textContent = `${ytMusicImporter.subscriptions.length} channels → matched to Liked Artists`;
                }

                const plListEl = document.getElementById('ytm-playlists-list');
                const plHeaderCount = document.getElementById('ytm-playlists-header-count');
                if (plHeaderCount) plHeaderCount.textContent = `(${ytMusicImporter.playlists.length})`;

                if (plListEl) {
                    if (ytMusicImporter.playlists.length === 0) {
                        plListEl.innerHTML = `<div class="text-xs text-gray-400 py-4 text-center">No playlists found on this YouTube account.</div>`;
                    } else {
                        plListEl.innerHTML = ytMusicImporter.playlists.map((pl) => {
                            const checked = ytMusicImporter.selectedPlaylistIds.has(pl.id) ? 'checked' : '';
                            const thumb = pl.thumbnail
                                ? `<img src="${esc(pl.thumbnail)}" alt="" class="w-9 h-9 rounded-lg object-cover bg-white/5 flex-shrink-0" loading="lazy">`
                                : `<div class="w-9 h-9 rounded-lg bg-[#FF0033]/15 text-[#FF4E6B] flex items-center justify-center text-xs font-bold flex-shrink-0">♫</div>`;
                            const privacyLabel = pl.privacy === 'private' ? ' • Private' : (pl.privacy === 'unlisted' ? ' • Unlisted' : '');
                            return `
                                <label class="flex items-center gap-3 p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/5 transition cursor-pointer">
                                    <input type="checkbox" class="ytm-playlist-checkbox accent-[#FF0033] w-4 h-4 rounded flex-shrink-0" data-playlist-id="${esc(pl.id)}" ${checked} data-change-action="ytMusicImporter.togglePlaylist">
                                    ${thumb}
                                    <div class="min-w-0 flex-1">
                                        <p class="text-xs font-semibold text-white truncate">${esc(pl.title)}</p>
                                        <p class="text-[11px] text-gray-400 truncate">${pl.itemCount} ${pl.itemCount === 1 ? 'track' : 'tracks'}${privacyLabel}</p>
                                    </div>
                                </label>
                            `;
                        }).join('');
                    }
                }

                ytMusicImporter.updateImportButtonLabel();
            },

            matchTracksWithConcurrency: async (rawTracks, onProgress) => {
                const parsedTracks = rawTracks
                    .map((t) => ytmHelpers.parseTrackMetadata(t.title, t.channelTitle))
                    .filter(Boolean);

                const results = new Array(parsedTracks.length).fill(null);
                let nextIdx = 0;
                let processed = 0;
                let matched = 0;

                const worker = async () => {
                    while (nextIdx < parsedTracks.length) {
                        const i = nextIdx++;
                        const track = parsedTracks[i];
                        let best = null;
                        try {
                            const found = await jiosaavnAPI.searchSongs(track.query, 5);
                            best = Array.isArray(found) && found.length > 0 ? found[0] : null;
                            if (best) {
                                results[i] = best;
                                matched++;
                                if (typeof songStore !== 'undefined' && typeof songStore.add === 'function') {
                                    songStore.add(best);
                                }
                            }
                        } catch (_) {}
                        processed++;
                        if (typeof onProgress === 'function') {
                            onProgress({ track, best, processed, total: parsedTracks.length, matched });
                        }
                    }
                };

                await Promise.all(
                    Array.from({ length: Math.min(YTM_MATCH_CONCURRENCY, parsedTracks.length) }, () => worker())
                );
                return {
                    songs: ytmHelpers.dedupeSongsById(results.filter(Boolean)),
                    totalParsed: parsedTracks.length,
                    matchedCount: matched
                };
            },

            matchSubscriptionsAsArtists: async (subscriptions, onProgress) => {
                const matchedArtists = [];
                const seenKeys = new Set();
                let nextIdx = 0;
                let processed = 0;

                const worker = async () => {
                    while (nextIdx < subscriptions.length) {
                        const i = nextIdx++;
                        const sub = subscriptions[i];
                        const cleanName = ytmHelpers.cleanChannelName(sub.title);
                        let matched = null;
                        if (cleanName && cleanName.length >= 2) {
                            try {
                                const candidates = await jiosaavnAPI.searchArtists(cleanName);
                                matched = ytmHelpers.matchArtistResult(sub.title, candidates);
                                if (matched) {
                                    const key = String(matched.id || matched.name || '').toLowerCase();
                                    if (key && !seenKeys.has(key)) {
                                        seenKeys.add(key);
                                        matchedArtists.push({
                                            id: matched.id,
                                            name: matched.name,
                                            artist: matched.artist || 'Artist',
                                            img: matched.img || sub.thumbnail || (typeof FALLBACK_ART !== 'undefined' ? FALLBACK_ART : ''),
                                            type: 'artist'
                                        });
                                    }
                                }
                            } catch (_) {}
                        }
                        processed++;
                        if (typeof onProgress === 'function') {
                            onProgress({ sub, matched, processed, total: subscriptions.length, matchedCount: matchedArtists.length });
                        }
                    }
                };

                await Promise.all(
                    Array.from({ length: Math.min(YTM_ARTIST_CONCURRENCY, subscriptions.length) }, () => worker())
                );
                return matchedArtists;
            },

            appendProgressRow: (id, title, subtitle, statusText, statusClass) => {
                const listEl = document.getElementById('ytm-progress-list');
                if (!listEl) return;
                const esc = ytmHelpers.escapeHtmlFallback;
                const existing = document.getElementById(id);
                if (existing) {
                    const badge = existing.querySelector('.ytm-row-status');
                    if (badge) {
                        badge.className = `ytm-row-status ${statusClass} px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0`;
                        badge.textContent = statusText;
                    }
                    const subEl = existing.querySelector('.ytm-row-sub');
                    if (subEl && subtitle !== undefined) subEl.textContent = subtitle;
                    return;
                }
                const row = document.createElement('div');
                row.id = id;
                row.className = 'ytm-track-item flex items-center justify-between gap-2 p-2.5 rounded-xl bg-white/5 border border-white/5 text-xs';
                row.innerHTML = `
                    <div class="min-w-0 flex-1">
                        <p class="font-semibold text-white truncate">${esc(title)}</p>
                        <p class="ytm-row-sub text-[11px] text-gray-400 truncate">${esc(subtitle || '')}</p>
                    </div>
                    <span class="ytm-row-status ${statusClass} px-2 py-0.5 rounded-full text-[10px] font-bold flex-shrink-0">${esc(statusText)}</span>
                `;
                listEl.appendChild(row);
                listEl.scrollTop = listEl.scrollHeight;
            },

            saveImportedPlaylist: (desiredName, songs, customStyle = null) => {
                const uniqueName = ytmHelpers.getUniquePlaylistName(desiredName, state.playlists);
                state.playlists[uniqueName] = songs;
                if (customStyle && typeof customStyle === 'object') {
                    state.playlistStyles[uniqueName] = customStyle;
                    localStorage.setItem('playlistStyles', JSON.stringify(state.playlistStyles));
                }
                localStorage.setItem('playlists', JSON.stringify(state.playlists));
                const synced = Boolean(window.cloudLibrary && window.cloudLibrary.session && typeof window.cloudLibrary.savePlaylist === 'function');
                if (synced) {
                    window.cloudLibrary.savePlaylist(uniqueName);
                }
                return { name: uniqueName, synced };
            },

            startImport: async () => {
                if (ytMusicImporter.isImporting) return;
                ytMusicImporter.isImporting = true;
                ytMusicImporter.setError('');
                ytMusicImporter.setView('importing');

                const titleEl = document.getElementById('ytm-import-title');
                const counterEl = document.getElementById('ytm-import-counter');
                const listEl = document.getElementById('ytm-progress-list');
                if (listEl) listEl.innerHTML = '';

                let totalPlaylistsCreated = 0;
                let totalTracksMatched = 0;
                let totalArtistsAdded = 0;
                let cloudSyncedCount = 0;
                let lastPlaylistName = null;

                try {
                    // 1. Liked Music -> separate "YT Music Liked" playlist
                    const likedVideos = ytMusicImporter.importLikedMusic ? ytMusicImporter.getActiveLikedVideos() : [];
                    if (likedVideos.length > 0) {
                        const rowId = 'ytm-row-liked';
                        if (titleEl) titleEl.textContent = 'Importing YT Music Liked';
                        if (counterEl) counterEl.textContent = `Matching 0 / ${likedVideos.length} tracks...`;
                        ytMusicImporter.appendProgressRow(rowId, 'YT Music Liked', `${likedVideos.length} videos`, 'Matching', 'ytm-badge-searching');

                        const matched = await ytMusicImporter.matchTracksWithConcurrency(likedVideos, ({ processed, total, matched: count }) => {
                            if (counterEl) counterEl.textContent = `YT Music Liked: ${processed} / ${total} (${count} matched)`;
                            ytMusicImporter.appendProgressRow(rowId, 'YT Music Liked', `${processed}/${total} checked • ${count} matched`, 'Matching', 'ytm-badge-searching');
                        });

                        if (matched.songs.length > 0) {
                            const saved = ytMusicImporter.saveImportedPlaylist('YT Music Liked', matched.songs);
                            totalPlaylistsCreated++;
                            totalTracksMatched += matched.songs.length;
                            if (saved.synced) cloudSyncedCount++;
                            lastPlaylistName = saved.name;
                            ytMusicImporter.appendProgressRow(rowId, saved.name, `${matched.songs.length} of ${matched.totalParsed} tracks matched`, 'Saved', 'ytm-badge-matched');
                        } else {
                            ytMusicImporter.appendProgressRow(rowId, 'YT Music Liked', 'No matching tracks found on JioSaavn', 'Skipped', 'ytm-badge-error');
                        }
                    }

                    // 2. Selected User Playlists
                    const selectedPlaylists = ytMusicImporter.playlists.filter((p) => ytMusicImporter.selectedPlaylistIds.has(p.id));
                    for (const pl of selectedPlaylists) {
                        const rowId = `ytm-row-pl-${pl.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
                        if (titleEl) titleEl.textContent = `Fetching "${pl.title}"`;
                        if (counterEl) counterEl.textContent = 'Reading playlist tracks from YouTube...';
                        ytMusicImporter.appendProgressRow(rowId, pl.title, 'Fetching tracks...', 'Loading', 'ytm-badge-searching');

                        let rawItems = [];
                        try {
                            const items = await ytMusicImporter.fetchPaginated('playlistItems', {
                                part: 'snippet,contentDetails',
                                playlistId: pl.id
                            }, YTM_MAX_PLAYLIST_ITEMS);
                            rawItems = items.map((item) => ({
                                videoId: item.contentDetails?.videoId || item.snippet?.resourceId?.videoId || '',
                                title: item.snippet?.title || '',
                                channelTitle: item.snippet?.videoOwnerChannelTitle || item.snippet?.channelTitle || ''
                            }));
                        } catch (err) {
                            console.warn(`[YTMusic] Failed to load playlist "${pl.title}":`, err);
                            ytMusicImporter.appendProgressRow(rowId, pl.title, err?.message || 'Could not load playlist', 'Error', 'ytm-badge-error');
                            continue;
                        }

                        if (titleEl) titleEl.textContent = `Matching "${pl.title}"`;
                        const matched = await ytMusicImporter.matchTracksWithConcurrency(rawItems, ({ processed, total, matched: count }) => {
                            if (counterEl) counterEl.textContent = `"${pl.title}": ${processed} / ${total} (${count} matched)`;
                            ytMusicImporter.appendProgressRow(rowId, pl.title, `${processed}/${total} checked • ${count} matched`, 'Matching', 'ytm-badge-searching');
                        });

                        if (matched.songs.length > 0) {
                            const saved = ytMusicImporter.saveImportedPlaylist(pl.title, matched.songs);
                            totalPlaylistsCreated++;
                            totalTracksMatched += matched.songs.length;
                            if (saved.synced) cloudSyncedCount++;
                            lastPlaylistName = saved.name;
                            ytMusicImporter.appendProgressRow(rowId, saved.name, `${matched.songs.length} of ${matched.totalParsed} tracks matched`, 'Saved', 'ytm-badge-matched');
                        } else {
                            ytMusicImporter.appendProgressRow(rowId, pl.title, 'No matching tracks found', 'Skipped', 'ytm-badge-error');
                        }
                    }

                    // 3. Subscribed Channels -> Liked Artists (best-effort match)
                    if (ytMusicImporter.importSubscriptions && ytMusicImporter.subscriptions.length > 0) {
                        const rowId = 'ytm-row-subs';
                        if (titleEl) titleEl.textContent = 'Matching subscribed artists';
                        if (counterEl) counterEl.textContent = `Checking 0 / ${ytMusicImporter.subscriptions.length} channels...`;
                        ytMusicImporter.appendProgressRow(rowId, 'Subscribed Artists', `${ytMusicImporter.subscriptions.length} channels`, 'Matching', 'ytm-badge-searching');

                        const matchedArtists = await ytMusicImporter.matchSubscriptionsAsArtists(ytMusicImporter.subscriptions, ({ processed, total, matchedCount }) => {
                            if (counterEl) counterEl.textContent = `Channels: ${processed} / ${total} (${matchedCount} artists matched)`;
                            ytMusicImporter.appendProgressRow(rowId, 'Subscribed Artists', `${processed}/${total} checked • ${matchedCount} artists found`, 'Matching', 'ytm-badge-searching');
                        });

                        if (!Array.isArray(state.likedArtists)) state.likedArtists = [];
                        const existingArtistKeys = new Set(
                            state.likedArtists.map((a) => String(a?.id || a?.name || '').toLowerCase()).filter(Boolean)
                        );
                        const existingArtistNames = new Set(
                            state.likedArtists.map((a) => ytmHelpers.normalizeName(a?.name)).filter(Boolean)
                        );

                        let newlyAdded = 0;
                        for (const artist of matchedArtists) {
                            const idKey = String(artist.id || '').toLowerCase();
                            const nameKey = ytmHelpers.normalizeName(artist.name);
                            if ((idKey && existingArtistKeys.has(idKey)) || (nameKey && existingArtistNames.has(nameKey))) {
                                continue;
                            }
                            state.likedArtists.push(artist);
                            if (idKey) existingArtistKeys.add(idKey);
                            if (nameKey) existingArtistNames.add(nameKey);
                            newlyAdded++;
                        }

                        if (newlyAdded > 0) {
                            localStorage.setItem('likedArtists', JSON.stringify(state.likedArtists));
                        }
                        let artistsCloudSynced = false;
                        if (matchedArtists.length > 0 && window.cloudLibrary?.session && typeof window.dverse?.dtunes?.setFollowedArtistsBatch === 'function') {
                            try {
                                await window.dverse.dtunes.setFollowedArtistsBatch(matchedArtists);
                                artistsCloudSynced = true;
                            } catch (syncErr) {
                                console.warn('[YTMusic] Failed to sync followed artists to cloud:', syncErr);
                            }
                        }
                        totalArtistsAdded = newlyAdded;
                        ytMusicImporter.appendProgressRow(
                            rowId,
                            'Liked Artists',
                            newlyAdded > 0
                                ? `Added ${newlyAdded} new artists (${matchedArtists.length} matched total)`
                                : `${matchedArtists.length} matched (already in your library)`,
                            newlyAdded > 0 ? (artistsCloudSynced ? 'Synced' : 'Added') : 'Done',
                            newlyAdded > 0 ? 'ytm-badge-matched' : 'ytm-badge-searching'
                        );
                    }

                    // Invalidate daily mix caches so Home refreshes with imported taste
                    if ((totalPlaylistsCreated > 0 || totalArtistsAdded > 0) && window.aiHome && typeof window.aiHome.invalidateDailyMixesForTasteChange === 'function') {
                        window.aiHome.invalidateDailyMixesForTasteChange({ immediate: true });
                    }

                    // Refresh UI
                    if (typeof ui !== 'undefined') {
                        if (typeof ui.renderPlaylists === 'function') ui.renderPlaylists();
                        if (typeof ui.renderLibraryLists === 'function') ui.renderLibraryLists();
                    }

                    // Populate Summary view
                    const summaryTitle = document.getElementById('ytm-done-title');
                    const summarySub = document.getElementById('ytm-done-summary');
                    const summarySync = document.getElementById('ytm-done-sync');
                    if (summaryTitle) {
                        summaryTitle.textContent = (totalPlaylistsCreated > 0 || totalArtistsAdded > 0)
                            ? 'YouTube Music Import Complete'
                            : 'Nothing New to Import';
                    }
                    if (summarySub) {
                        const parts = [];
                        if (totalPlaylistsCreated > 0) parts.push(`${totalPlaylistsCreated} playlist${totalPlaylistsCreated === 1 ? '' : 's'} (${totalTracksMatched} tracks)`);
                        if (totalArtistsAdded > 0) parts.push(`${totalArtistsAdded} liked artist${totalArtistsAdded === 1 ? '' : 's'}`);
                        summarySub.textContent = parts.length > 0
                            ? `Added ${parts.join(' and ')} to your D'Tunes library.`
                            : 'No matching tracks or new artists were found for the selected items.';
                    }
                    if (summarySync) {
                        if (cloudSyncedCount > 0 || (window.cloudLibrary?.session && totalArtistsAdded > 0)) {
                            summarySync.textContent = `Synced your imported library to your D'Tunes cloud account. Daily Mixes will refresh on your next Home visit.`;
                        } else if (totalPlaylistsCreated > 0 || totalArtistsAdded > 0) {
                            summarySync.textContent = 'Saved locally on this device. Sign in to D\'Tunes to sync playlists across devices.';
                        } else {
                            summarySync.textContent = '';
                        }
                    }

                    ytMusicImporter.lastImportedPlaylistName = lastPlaylistName;
                    ytMusicImporter.setView('done');
                } catch (err) {
                    console.error('[YTMusic] Import error:', err);
                    ytMusicImporter.setError(err?.message || 'An error occurred while importing from YouTube Music.');
                    ytMusicImporter.setView('select');
                } finally {
                    ytMusicImporter.isImporting = false;
                }
            },

            openLibraryAfterDone: () => {
                if (typeof ui !== 'undefined' && typeof ui.toggleYtMusicModal === 'function') {
                    ui.toggleYtMusicModal(false);
                }
                if (ytMusicImporter.lastImportedPlaylistName && typeof ui !== 'undefined' && typeof ui.openPlaylist === 'function') {
                    ui.openPlaylist(ytMusicImporter.lastImportedPlaylistName);
                } else if (typeof ui !== 'undefined' && typeof ui.switchView === 'function') {
                    ui.switchView('library');
                }
            }
        };

        if (typeof window !== 'undefined') {
            window.ytMusicImporter = ytMusicImporter;
        }
        if (typeof module !== 'undefined' && module.exports) {
            module.exports = { ytMusicImporter, ytmHelpers };
        }

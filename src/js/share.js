        // ============================================
        // SHARE MANAGER & DEEP-LINK URL HELPERS
        // ============================================
        const shareManager = {
            _modalState: {
                kind: null,
                playlistName: null,
                token: null,
                url: '',
                title: '',
                shareEnabled: false,
                isOwner: false,
            },

            getOrigin: () => {
                try {
                    if (typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
                        return window.location.origin;
                    }
                } catch (_) {}
                return 'https://tunes.d-verse.in';
            },

            buildEntityUrl: (type, idOrToken) => {
                const clean = String(idOrToken || '').trim();
                if (!clean) return '';
                const origin = shareManager.getOrigin();
                const encoded = encodeURIComponent(clean);
                switch (type) {
                    case 'playlist': return `${origin}/playlist/${encoded}`;
                    case 'mix': return `${origin}/mix/${encoded}`;
                    case 'song': return `${origin}/song/${encoded}`;
                    case 'album': return `${origin}/album/${encoded}`;
                    case 'artist': return `${origin}/artist/${encoded}`;
                    default: return `${origin}/`;
                }
            },

            formatDisplayUrl: (fullUrl) => {
                return String(fullUrl || '').replace(/^https?:\/\//i, '');
            },

            getAuthHeaders: () => {
                const headers = { 'Content-Type': 'application/json' };
                try {
                    const token = (typeof cloudLibrary !== 'undefined' && cloudLibrary.session && cloudLibrary.session.access_token)
                        ? cloudLibrary.session.access_token
                        : '';
                    if (token) headers.Authorization = `Bearer ${token}`;
                } catch (_) {}
                return headers;
            },

            _readMetaMap: () => {
                try {
                    if (typeof safeStorage !== 'undefined' && safeStorage.getJSON) {
                        const map = safeStorage.getJSON('playlistShareMeta', {});
                        return (map && typeof map === 'object') ? map : {};
                    }
                } catch (_) {}
                return {};
            },

            _writeMetaMap: (map) => {
                try {
                    if (typeof safeStorage !== 'undefined' && safeStorage.set) {
                        safeStorage.set('playlistShareMeta', map || {});
                    }
                } catch (_) {}
            },

            getPlaylistShareMeta: (playlistName) => {
                if (!playlistName) return null;
                const map = shareManager._readMetaMap();
                return map[playlistName] || null;
            },

            setPlaylistShareMeta: (playlistName, meta) => {
                if (!playlistName) return;
                const map = shareManager._readMetaMap();
                map[playlistName] = meta;
                shareManager._writeMetaMap(map);
            },

            clearPlaylistShareMeta: (playlistName) => {
                if (!playlistName) return;
                const map = shareManager._readMetaMap();
                delete map[playlistName];
                shareManager._writeMetaMap(map);
            },

            copyText: async (text) => {
                const value = String(text || '');
                if (!value) return false;
                try {
                    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                        await navigator.clipboard.writeText(value);
                        return true;
                    }
                } catch (_) {}
                try {
                    if (typeof document !== 'undefined' && document.body && typeof document.createElement === 'function') {
                        const ta = document.createElement('textarea');
                        ta.value = value;
                        ta.setAttribute('readonly', '');
                        ta.className = 'sr-only';
                        document.body.appendChild(ta);
                        ta.select();
                        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
                        document.body.removeChild(ta);
                        return Boolean(ok);
                    }
                } catch (_) {}
                return false;
            },

            shareOrCopy: async ({ title = "D'Tunes", text = '', url = '', preferNative = true, toastMessage = 'Link copied to clipboard' } = {}) => {
                if (!url) return false;
                const isMobile = typeof deviceMode !== 'undefined' && typeof deviceMode.isMobileUI === 'function' && deviceMode.isMobileUI();
                if (preferNative && isMobile && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
                    try {
                        await navigator.share({ title, text: text || title, url });
                        return true;
                    } catch (err) {
                        if (err && err.name === 'AbortError') return false;
                    }
                }
                const copied = await shareManager.copyText(url);
                if (typeof ui !== 'undefined' && typeof ui.showToast === 'function') {
                    ui.showToast(copied ? toastMessage : 'Share link ready', copied ? 'success' : 'info');
                }
                return copied;
            },

            _serializeTracks: (songs) => {
                return (Array.isArray(songs) ? songs : [])
                    .map((s) => {
                        if (!s || typeof s !== 'object') return null;
                        const id = String(s.id || s.track_id || s.saavn_id || '').trim();
                        if (!id) return null;
                        return {
                            id,
                            name: s.name || s.title || 'Unknown Track',
                            artist: s.artist || s.primary_artists || 'Unknown Artist',
                            album: s.album || '',
                            albumId: s.albumId || s.album_id || '',
                            img: s.img || s.artwork_url || '',
                            duration: parseInt(s.duration, 10) || 0,
                            year: s.year ? String(s.year) : '',
                        };
                    })
                    .filter(Boolean);
            },

            ensurePlaylistShare: async (playlistName, { regenerate = false } = {}) => {
                const name = String(playlistName || '').trim();
                if (!name) throw new Error('Playlist name is required');
                const songs = (typeof state !== 'undefined' && state.playlists && state.playlists[name]) || [];
                const style = (typeof state !== 'undefined' && state.playlistStyles && state.playlistStyles[name]) || {};
                const existing = shareManager.getPlaylistShareMeta(name);

                if (typeof cloudLibrary !== 'undefined' && cloudLibrary.session && typeof cloudLibrary.savePlaylist === 'function') {
                    try { await cloudLibrary.savePlaylist(name); } catch (_) {}
                }

                const resp = await fetch('/api/share/playlist', {
                    method: 'POST',
                    headers: shareManager.getAuthHeaders(),
                    body: JSON.stringify({
                        playlistName: name,
                        tracks: shareManager._serializeTracks(songs),
                        style,
                        token: existing ? existing.token : undefined,
                        ownerSecret: existing ? existing.ownerSecret : undefined,
                        regenerate,
                    }),
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok || !data.ok || !data.token) {
                    throw new Error(data.error || 'Could not generate share link');
                }
                const meta = {
                    token: data.token,
                    ownerSecret: data.ownerSecret || (existing ? existing.ownerSecret : null),
                    shareEnabled: data.shareEnabled !== false,
                    playlistId: data.playlistId || (existing ? existing.playlistId : null),
                };
                shareManager.setPlaylistShareMeta(name, meta);
                const url = shareManager.buildEntityUrl('playlist', data.token);
                return { ...meta, url, name };
            },

            _renderModal: () => {
                const modal = document.getElementById('share-modal');
                const titleEl = document.getElementById('share-modal-title');
                const inputEl = document.getElementById('share-link-input');
                const copyBtn = document.getElementById('share-copy-btn');
                const ownerControls = document.getElementById('share-owner-controls');
                const toggleBtn = document.getElementById('share-public-toggle');
                const toggleKnob = document.getElementById('share-public-toggle-knob');
                const statusText = document.getElementById('share-modal-status');

                if (!modal) return;
                const s = shareManager._modalState;
                if (titleEl) titleEl.textContent = s.title || 'Share Playlist';
                if (inputEl) inputEl.value = s.url ? shareManager.formatDisplayUrl(s.url) : 'Generating link...';
                if (copyBtn) {
                    copyBtn.disabled = !s.url;
                    copyBtn.textContent = 'Copy Link';
                }
                if (ownerControls) {
                    ownerControls.classList.toggle('hidden', !s.isOwner);
                }
                if (toggleBtn) {
                    const enabled = Boolean(s.shareEnabled);
                    toggleBtn.setAttribute('aria-checked', enabled ? 'true' : 'false');
                }
                if (statusText) {
                    statusText.textContent = s.isOwner && !s.shareEnabled
                        ? 'Public link is paused. Enable it to allow others to view this playlist.'
                        : '';
                    statusText.classList.toggle('hidden', !(s.isOwner && !s.shareEnabled));
                }
                modal.classList.remove('hidden');
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'share-modal',
                        historyBacked: true,
                        isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                        close: () => shareManager.closeModal({ fromStack: true }),
                    });
                }
            },

            closeModal: (opts = {}) => {
                const modal = document.getElementById('share-modal');
                if (modal) modal.classList.add('hidden');
                if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                    overlayStack.close('share-modal', { skipCallback: true });
                }
            },

            openPlaylistShareModal: async (playlistName) => {
                const targetName = playlistName || (typeof ui !== 'undefined' ? ui._activePlaylistName : '');
                const sharedCollection = typeof ui !== 'undefined' ? ui._activeSharedCollection : null;

                // Recipient re-sharing an opened shared playlist or Daily Mix
                if (sharedCollection && (!targetName || !state?.playlists?.[targetName])) {
                    const url = shareManager.buildEntityUrl(sharedCollection.type || 'playlist', sharedCollection.token);
                    shareManager._modalState = {
                        kind: sharedCollection.type || 'playlist',
                        playlistName: null,
                        token: sharedCollection.token,
                        url,
                        title: sharedCollection.type === 'mix' ? 'Share Daily Mix' : 'Share Playlist',
                        shareEnabled: true,
                        isOwner: false,
                    };
                    shareManager._renderModal();
                    await shareManager.shareOrCopy({
                        title: sharedCollection.name || sharedCollection.title || "D'Tunes",
                        url,
                        preferNative: true,
                        toastMessage: 'Share link copied to clipboard',
                    });
                    return;
                }

                if (!targetName || targetName === 'Liked Songs') {
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast('Custom playlists can be shared', 'info');
                    }
                    return;
                }

                const existing = shareManager.getPlaylistShareMeta(targetName);
                shareManager._modalState = {
                    kind: 'playlist',
                    playlistName: targetName,
                    token: existing ? existing.token : null,
                    url: existing && existing.token ? shareManager.buildEntityUrl('playlist', existing.token) : '',
                    title: 'Share Playlist',
                    shareEnabled: existing ? existing.shareEnabled !== false : true,
                    isOwner: true,
                };
                shareManager._renderModal();

                try {
                    const result = await shareManager.ensurePlaylistShare(targetName);
                    shareManager._modalState.token = result.token;
                    shareManager._modalState.url = result.url;
                    shareManager._modalState.shareEnabled = result.shareEnabled;
                    shareManager._renderModal();
                    await shareManager.shareOrCopy({
                        title: `${targetName} — D'Tunes`,
                        text: `Listen to "${targetName}" on D'Tunes`,
                        url: result.url,
                        preferNative: true,
                        toastMessage: 'Playlist link copied to clipboard',
                    });
                } catch (err) {
                    shareManager.closeModal();
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(err && err.message ? err.message : 'Could not create share link', 'error');
                    }
                }
            },

            copyModalLink: async () => {
                const url = shareManager._modalState.url;
                if (!url) return;
                const copyBtn = document.getElementById('share-copy-btn');
                const copied = await shareManager.copyText(url);
                if (copyBtn) {
                    copyBtn.textContent = copied ? 'Copied!' : 'Copy Link';
                    setTimeout(() => {
                        if (copyBtn) copyBtn.textContent = 'Copy Link';
                    }, 1500);
                }
                if (typeof ui !== 'undefined' && ui.showToast) {
                    ui.showToast(copied ? 'Link copied to clipboard' : 'Could not copy link', copied ? 'success' : 'error');
                }
            },

            togglePublicLink: async () => {
                const s = shareManager._modalState;
                if (!s.isOwner || !s.token || !s.playlistName) return;
                const nextEnabled = !s.shareEnabled;
                const meta = shareManager.getPlaylistShareMeta(s.playlistName);
                try {
                    const resp = await fetch('/api/share/playlist/update', {
                        method: 'POST',
                        headers: shareManager.getAuthHeaders(),
                        body: JSON.stringify({
                            token: s.token,
                            playlistName: s.playlistName,
                            playlistId: meta ? meta.playlistId : undefined,
                            ownerSecret: meta ? meta.ownerSecret : undefined,
                            enabled: nextEnabled,
                        }),
                    });
                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok || !data.ok) {
                        throw new Error(data.error || 'Could not update link status');
                    }
                    s.shareEnabled = nextEnabled;
                    if (meta) {
                        shareManager.setPlaylistShareMeta(s.playlistName, { ...meta, shareEnabled: nextEnabled });
                    }
                    shareManager._renderModal();
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(nextEnabled ? 'Public link enabled' : 'Public link disabled', 'info');
                    }
                } catch (err) {
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(err && err.message ? err.message : 'Failed to update share link', 'error');
                    }
                }
            },

            revokePlaylistLink: async () => {
                const s = shareManager._modalState;
                if (!s.isOwner || !s.token || !s.playlistName) return;
                if (typeof ui !== 'undefined' && typeof ui.confirmAction === 'function') {
                    const confirmed = await ui.confirmAction({
                        title: 'Revoke Share Link?',
                        message: `Anyone with the current link for "${s.playlistName}" will immediately lose access to this shared playlist.`,
                        confirmLabel: 'Revoke Link',
                        cancelLabel: 'Cancel',
                        destructive: true
                    });
                    if (!confirmed) return;
                }
                const meta = shareManager.getPlaylistShareMeta(s.playlistName);
                try {
                    const resp = await fetch('/api/share/playlist/update', {
                        method: 'POST',
                        headers: shareManager.getAuthHeaders(),
                        body: JSON.stringify({
                            token: s.token,
                            playlistName: s.playlistName,
                            playlistId: meta ? meta.playlistId : undefined,
                            ownerSecret: meta ? meta.ownerSecret : undefined,
                            revoke: true,
                        }),
                    });
                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok || !data.ok) {
                        throw new Error(data.error || 'Could not revoke link');
                    }
                    shareManager.clearPlaylistShareMeta(s.playlistName);
                    s.token = null;
                    s.url = '';
                    s.shareEnabled = false;
                    shareManager.closeModal();
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast('Share link revoked', 'info');
                    }
                } catch (err) {
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(err && err.message ? err.message : 'Failed to revoke share link', 'error');
                    }
                }
            },

            copyPlaylistLink: async (playlistName) => {
                if (!playlistName || playlistName === 'Liked Songs') return;
                try {
                    const result = await shareManager.ensurePlaylistShare(playlistName);
                    await shareManager.shareOrCopy({
                        title: `${playlistName} — D'Tunes`,
                        text: `Listen to "${playlistName}" on D'Tunes`,
                        url: result.url,
                        preferNative: true,
                        toastMessage: 'Playlist link copied to clipboard',
                    });
                } catch (err) {
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(err && err.message ? err.message : 'Could not copy playlist link', 'error');
                    }
                }
            },

            shareDailyMix: async (mix) => {
                if (!mix || !Array.isArray(mix.songs) || mix.songs.length === 0) {
                    if (typeof ui !== 'undefined' && ui.showToast) ui.showToast('No tracks available to share', 'info');
                    return;
                }
                const title = mix.categoryTitle || mix.title || 'Daily Mix';
                const subtitle = mix.description || mix.subtitle || 'Daily Mix snapshot from D\'Tunes';

                shareManager._modalState = {
                    kind: 'mix',
                    playlistName: null,
                    token: mix._shareToken || null,
                    url: mix._shareToken ? shareManager.buildEntityUrl('mix', mix._shareToken) : '',
                    title: 'Share Daily Mix',
                    shareEnabled: true,
                    isOwner: false,
                };
                shareManager._renderModal();

                try {
                    let token = mix._shareToken;
                    if (!token) {
                        const resp = await fetch('/api/share/mix', {
                            method: 'POST',
                            headers: shareManager.getAuthHeaders(),
                            body: JSON.stringify({
                                title,
                                subtitle,
                                style: { styleIndex: mix.styleIndex || 0 },
                                tracks: shareManager._serializeTracks(mix.songs),
                            }),
                        });
                        const data = await resp.json().catch(() => ({}));
                        if (!resp.ok || !data.ok || !data.token) {
                            throw new Error(data.error || 'Could not share Daily Mix');
                        }
                        token = data.token;
                        mix._shareToken = token;
                    }
                    const url = shareManager.buildEntityUrl('mix', token);
                    shareManager._modalState.token = token;
                    shareManager._modalState.url = url;
                    shareManager._renderModal();
                    await shareManager.shareOrCopy({
                        title: `${title} — D'Tunes`,
                        text: `Check out "${title}" on D'Tunes`,
                        url,
                        preferNative: true,
                        toastMessage: 'Daily Mix link copied to clipboard',
                    });
                } catch (err) {
                    shareManager.closeModal();
                    if (typeof ui !== 'undefined' && ui.showToast) {
                        ui.showToast(err && err.message ? err.message : 'Could not share Daily Mix', 'error');
                    }
                }
            },

            shareSong: async (song) => {
                const id = String(song && (song.id || song.track_id || song.saavn_id) || '').trim();
                if (!id) return;
                const url = shareManager.buildEntityUrl('song', id);
                const songTitle = song.name || song.title || 'Track';
                const artist = song.artist || '';
                await shareManager.shareOrCopy({
                    title: `${songTitle} — D'Tunes`,
                    text: artist ? `Listen to ${songTitle} by ${artist} on D'Tunes` : `Listen to ${songTitle} on D'Tunes`,
                    url,
                    preferNative: true,
                    toastMessage: 'Song link copied to clipboard',
                });
            },

            shareActiveSong: async () => {
                const song = typeof ui !== 'undefined' ? ui._activeSong : null;
                if (song) await shareManager.shareSong(song);
            },

            shareActiveAlbum: async () => {
                const albumId = typeof ui !== 'undefined' ? ui._activeAlbumId : '';
                if (!albumId) return;
                const title = document.getElementById('album-view-title')?.textContent || 'Album';
                const url = shareManager.buildEntityUrl('album', albumId);
                await shareManager.shareOrCopy({
                    title: `${title} — D'Tunes`,
                    text: `Listen to ${title} on D'Tunes`,
                    url,
                    preferNative: true,
                    toastMessage: 'Album link copied to clipboard',
                });
            },

            shareActiveArtist: async () => {
                const artistId = typeof ui !== 'undefined' ? ui._activeArtistId : '';
                if (!artistId) return;
                const name = (typeof ui !== 'undefined' && ui._activeArtistName) || document.getElementById('artist-view-name')?.textContent || 'Artist';
                const url = shareManager.buildEntityUrl('artist', artistId);
                await shareManager.shareOrCopy({
                    title: `${name} — D'Tunes`,
                    text: `Listen to ${name} on D'Tunes`,
                    url,
                    preferNative: true,
                    toastMessage: 'Artist link copied to clipboard',
                });
            },
        };
        if (typeof window !== 'undefined') window.shareManager = shareManager;

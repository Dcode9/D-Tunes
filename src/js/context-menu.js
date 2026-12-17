        // ============================================
        // CONTEXT MENU LOGIC
        // ============================================
        const ctxMenu = {
            activeStoreId: null, activePlaylistName: null, activeSongPlaylist: null, activeDailyMixId: null, activeIsAiMixSong: false,
            _docListenersBound: false,
            positionMenu: (menu, event) => {
                if (!menu) return;
                if (typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI()) {
                    menu.style.left = '';
                    menu.style.top = '';
                    document.body.classList.add('mobile-context-open');
                    return;
                }
                const mw = menu.offsetWidth || 220;
                const mh = menu.offsetHeight || 280;
                const hasPointerCoords = event && typeof event.clientX === 'number' && typeof event.clientY === 'number' && (event.clientX !== 0 || event.clientY !== 0);
                let cx = 16;
                let cy = 16;
                if (hasPointerCoords) {
                    cx = event.clientX;
                    cy = event.clientY;
                } else {
                    const triggerEl = event && (event.currentTarget || event.target);
                    if (triggerEl && typeof triggerEl.getBoundingClientRect === 'function') {
                        const rect = triggerEl.getBoundingClientRect();
                        if (rect && (rect.width || rect.height || rect.left || rect.top)) {
                            cx = typeof rect.right === 'number' && rect.right > 0 ? rect.right : (rect.left || 16);
                            cy = typeof rect.bottom === 'number' && rect.bottom > 0 ? rect.bottom : (rect.top || 16);
                        }
                    }
                }
                const maxX = Math.max(12, (window.innerWidth || 1024) - mw - 12);
                const maxY = Math.max(12, (window.innerHeight || 768) - mh - 12);
                const x = Math.max(12, Math.min(cx, maxX));
                const y = Math.max(12, Math.min(cy, maxY));
                menu.style.left = `${x}px`;
                menu.style.top = `${y}px`;
            },
            init: () => {
                const menu = document.getElementById('context-menu');
                const closeMenu = () => {
                    menu.classList.add('hidden');
                    document.body.classList.remove('mobile-context-open');
                };
                ctxMenu.close = closeMenu;
                if (!ctxMenu._docListenersBound) {
                    ctxMenu._docListenersBound = true;
                    document.addEventListener('click', (e) => {
                        closeMenu();
                        if (e && e.target && typeof e.target.closest === 'function' && !e.target.closest('#profile-dropdown') && !e.target.closest('#btn-header-avatar') && !e.target.closest('[onclick*="toggleProfileDropdown"]')) {
                            document.getElementById('profile-dropdown')?.classList.add('hidden');
                        }
                    });
                    document.addEventListener('keydown', (e) => {
                        if (e && e.key === 'Escape' && menu && !menu.classList.contains('hidden')) {
                            closeMenu();
                        }
                    });
                    document.addEventListener('contextmenu', (e) => {
                        const target = e && e.target;
                        if (!target || typeof target.closest !== 'function') return;
                        if (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
                            return;
                        }
                        const dmEl = target.closest('[data-daily-mix-id]');
                        if (dmEl) {
                            if (dmEl.getAttribute('aria-disabled') === 'true' || target.closest('[aria-disabled="true"]')) return;
                            const mixId = dmEl.getAttribute('data-daily-mix-id');
                            if (mixId) {
                                e.preventDefault();
                                ctxMenu.showDailyMix(e, mixId);
                                return;
                            }
                        }
                        const songEl = target.closest('[data-store-id]');
                        if (songEl) {
                            const storeId = songEl.getAttribute('data-store-id');
                            if (!storeId) return;
                            const playlistCtx = songEl.getAttribute('data-context-playlist') || null;
                            const isOfflineDisabled = songEl.getAttribute('aria-disabled') === 'true' || Boolean(target.closest('[aria-disabled="true"]'));
                            if (isOfflineDisabled && !playlistCtx) return;
                            const song = typeof songStore !== 'undefined' && songStore && typeof songStore.get === 'function'
                                ? songStore.get(storeId)
                                : null;
                            if (!song) return;
                            e.preventDefault();
                            ctxMenu.showSong(e, storeId, playlistCtx);
                        }
                    });
                }
                document.getElementById('cm-play-next').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addNext(s); };
                document.getElementById('cm-add-queue').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addToQueue(s); };
                document.getElementById('cm-add-playlist').onclick = (e) => { e.stopPropagation(); menu.classList.add('hidden'); ctxMenu.showPlaylistSelector(); };
                const cmRemovePlaylist = document.getElementById('cm-remove-playlist');
                if (cmRemovePlaylist) {
                    cmRemovePlaylist.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        const plName = ctxMenu.activeSongPlaylist;
                        closeMenu();
                        if (s && plName && typeof ui !== 'undefined' && ui.removeSongFromPlaylist) {
                            ui.removeSongFromPlaylist(plName, s.id);
                        }
                    };
                }
                document.getElementById('cm-like-song').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.likeSong(s.id); menu.classList.add('hidden'); };
                document.getElementById('cm-add-library').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addToLibrary(s.id); menu.classList.add('hidden'); };
                const cmDownload = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (cmDownload) {
                    cmDownload.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        menu.classList.add('hidden');
                        if (!s) return;
                        const adapter = (typeof offlineAdapter !== 'undefined' && offlineAdapter)
                            ? offlineAdapter
                            : (typeof window !== 'undefined' ? window.offlineAdapter : null);
                        if (adapter && typeof adapter.isDownloaded === 'function') {
                            if (adapter.isDownloaded(s.id)) {
                                Promise.resolve(adapter.remove(s.id, { silent: true }))
                                    .then(() => {
                                        if (window.ui && ui.showToast) ui.showToast('Removed offline download');
                                    })
                                    .catch(() => {
                                        if (window.ui && ui.showToast) ui.showToast('Could not remove offline download', 'error');
                                    });
                            } else {
                                if (window.ui && ui.showToast) ui.showToast(`Downloading "${s.name || s.title || 'track'}"...`);
                                Promise.resolve(adapter.download(s, { silent: true }))
                                    .then((res) => {
                                        if (res && res.alreadyDownloaded) {
                                            if (window.ui && ui.showToast) ui.showToast('Already available offline');
                                        } else if (window.ui && ui.showToast) {
                                            ui.showToast(`Saved "${s.name || s.title || 'track'}" for offline`, 'success');
                                        }
                                    })
                                    .catch((err) => {
                                        const msg = (err && err.message) ? err.message : 'Download failed';
                                        if (!/cancel|abort/i.test(msg) && window.ui && ui.showToast) {
                                            ui.showToast(msg, 'error');
                                        }
                                    });
                            }
                            return;
                        }
                        if (window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(s.id)) {
                            if (window.dtunesDeleteOffline) window.dtunesDeleteOffline(s.id);
                        } else if (window.dtunesDownloadTrack) {
                            window.dtunesDownloadTrack(s);
                        }
                    };
                }
                const cmGoArtist = document.getElementById('cm-go-artist');
                if (cmGoArtist) {
                    cmGoArtist.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (!s) return;
                        const primaryArtist = String(s.artist || '').split(',')[0].trim();
                        if (s.artistId || primaryArtist) {
                            ui.openArtist(s.artistId || '', primaryArtist || 'Artist');
                        }
                    };
                }
                const cmGoAlbum = document.getElementById('cm-go-album');
                if (cmGoAlbum) {
                    cmGoAlbum.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (s && s.albumId) {
                            ui.openAlbum(s.albumId);
                        }
                    };
                }
                const cmCopyLink = document.getElementById('cm-copy-link');
                if (cmCopyLink) {
                    cmCopyLink.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (s && s.id && typeof ui !== 'undefined' && ui.copyEntityLink) {
                            ui.copyEntityLink('track', s.id);
                        }
                    };
                }
                const cmDislike = document.getElementById('cm-dislike-song');
                if (cmDislike) {
                    cmDislike.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        if (s && player.dislikeSong) player.dislikeSong(s.id);
                        menu.classList.add('hidden');
                    };
                }
                const cmReportAi = document.getElementById('cm-report-ai');
                if (cmReportAi) {
                    cmReportAi.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        const isAiMix = Boolean(ctxMenu.activeIsAiMixSong);
                        menu.classList.add('hidden');
                        if (window.aiReportManager) {
                            window.aiReportManager.openReportModal({
                                feature: isAiMix ? 'Song Recommendation / Track Output' : 'Audio Playback / Broken Stream',
                                contentSummary: s ? `Track: "${s.name || s.title}" by ${s.artist || 'Unknown'}` : 'Track output',
                                defaultIssueType: isAiMix ? undefined : 'Broken Audio / Poor Quality',
                                context: s || {}
                            });
                        }
                    };
                }
                document.getElementById('cm-pl-play').onclick = () => { ui.playPlaylist(ctxMenu.activePlaylistName); };
                const cmPlNext = document.getElementById('cm-pl-play-next');
                if (cmPlNext) cmPlNext.onclick = () => { player.addPlaylistNext(ctxMenu.activePlaylistName); };
                const cmPlQueue = document.getElementById('cm-pl-add-queue');
                if (cmPlQueue) cmPlQueue.onclick = () => { player.addPlaylistToQueue(ctxMenu.activePlaylistName); };
                const cmPlEdit = document.getElementById('cm-pl-edit');
                if (cmPlEdit) cmPlEdit.onclick = () => { ui.openPlaylistEditor(ctxMenu.activePlaylistName); };
                document.getElementById('cm-pl-delete').onclick = () => { ui.deletePlaylist(ctxMenu.activePlaylistName); };
                const cmDmPlay = document.getElementById('cm-dm-play');
                if (cmDmPlay) cmDmPlay.onclick = () => { const id = ctxMenu.activeDailyMixId; closeMenu(); if (id && window.aiHome?.playEntirePlaylist) window.aiHome.playEntirePlaylist(id); };
                const cmDmShuffle = document.getElementById('cm-dm-shuffle');
                if (cmDmShuffle) cmDmShuffle.onclick = () => { const id = ctxMenu.activeDailyMixId; closeMenu(); if (id && window.aiHome?.shufflePlayPlaylist) window.aiHome.shufflePlayPlaylist(id); };
                const cmDmPlayNext = document.getElementById('cm-dm-play-next');
                if (cmDmPlayNext) cmDmPlayNext.onclick = () => { const id = ctxMenu.activeDailyMixId; closeMenu(); if (id && window.aiHome?.playPlaylistNext) window.aiHome.playPlaylistNext(id); };
                const cmDmAddQueue = document.getElementById('cm-dm-add-queue');
                if (cmDmAddQueue) cmDmAddQueue.onclick = () => { const id = ctxMenu.activeDailyMixId; closeMenu(); if (id && window.aiHome?.addPlaylistToQueue) window.aiHome.addPlaylistToQueue(id); };
                const cmDmSave = document.getElementById('cm-dm-save');
                if (cmDmSave) cmDmSave.onclick = () => { const id = ctxMenu.activeDailyMixId; closeMenu(); if (id && window.aiHome?.savePlaylistToLibrary) window.aiHome.savePlaylistToLibrary(id); };
                const cmDmOpen = document.getElementById('cm-dm-open');
                if (cmDmOpen) cmDmOpen.onclick = () => { const id = ctxMenu.activeDailyMixId; closeMenu(); if (id && window.aiHome?.openDailyMixPreview) window.aiHome.openDailyMixPreview(id); };
            },
            showSong: (event, storeId, playlistContext = null) => {
                ctxMenu.activeStoreId = storeId;
                ctxMenu.activeSongPlaylist = playlistContext || null;
                const menu = document.getElementById('context-menu');
                const song = songStore.get(storeId);
                const likeLabel = document.getElementById('cm-like-song-label');
                const libraryLabel = document.getElementById('cm-add-library-label');
                if (likeLabel && song) likeLabel.textContent = player.isLiked(song.id) ? 'Unlike song' : 'Like song';
                if (libraryLabel && song) libraryLabel.textContent = player.isInLibrary(song.id) ? 'Remove from Library' : 'Add to Library';
                const removePlaylistBtn = document.getElementById('cm-remove-playlist');
                const removePlaylistLabel = document.getElementById('cm-remove-playlist-label');
                if (removePlaylistBtn) {
                    const hasPlaylistCtx = Boolean(playlistContext);
                    removePlaylistBtn.classList.toggle('hidden', !hasPlaylistCtx);
                    removePlaylistBtn.style.display = hasPlaylistCtx ? '' : 'none';
                    if (removePlaylistLabel && hasPlaylistCtx) {
                        removePlaylistLabel.textContent = playlistContext === 'Liked Songs'
                            ? 'Remove from Liked Songs'
                            : 'Remove from Playlist';
                    }
                }
                const downloadBtn = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (downloadBtn) {
                    const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                    const adapter = (typeof offlineAdapter !== 'undefined' && offlineAdapter)
                        ? offlineAdapter
                        : (typeof window !== 'undefined' ? window.offlineAdapter : null);
                    const canDownload = (adapter && typeof adapter.isSupported === 'function')
                        ? adapter.isSupported()
                        : isDesktop;
                    downloadBtn.classList.toggle('hidden', !canDownload);
                    downloadBtn.style.display = canDownload ? '' : 'none';
                    const label = document.getElementById('cm-download-label') || document.getElementById('cm-download-song-label');
                    if (label && song) {
                        const isSaved = (adapter && typeof adapter.isDownloaded === 'function')
                            ? adapter.isDownloaded(song.id)
                            : Boolean(window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(song.id));
                        label.textContent = isSaved
                            ? 'Remove offline download'
                            : 'Download for offline';
                    }
                }
                const goArtistBtn = document.getElementById('cm-go-artist');
                if (goArtistBtn) {
                    const hasArtist = Boolean(song && (song.artistId || (song.artist && String(song.artist).trim())));
                    goArtistBtn.classList.toggle('hidden', !hasArtist);
                    goArtistBtn.style.display = hasArtist ? '' : 'none';
                }
                const goAlbumBtn = document.getElementById('cm-go-album');
                if (goAlbumBtn) {
                    const hasAlbum = Boolean(song && song.albumId && String(song.albumId).trim());
                    goAlbumBtn.classList.toggle('hidden', !hasAlbum);
                    goAlbumBtn.style.display = hasAlbum ? '' : 'none';
                }
                const copyLinkBtn = document.getElementById('cm-copy-link');
                if (copyLinkBtn) {
                    const hasTrackId = Boolean(song && song.id && String(song.id).trim());
                    copyLinkBtn.classList.toggle('hidden', !hasTrackId);
                    copyLinkBtn.style.display = hasTrackId ? '' : 'none';
                }
                const navDivider = document.getElementById('cm-nav-divider');
                if (navDivider) {
                    const anyNavVisible = Boolean(
                        (goArtistBtn && !goArtistBtn.classList.contains('hidden'))
                        || (goAlbumBtn && !goAlbumBtn.classList.contains('hidden'))
                        || (copyLinkBtn && !copyLinkBtn.classList.contains('hidden'))
                    );
                    navDivider.classList.toggle('hidden', !anyNavVisible);
                    navDivider.style.display = anyNavVisible ? '' : 'none';
                }
                const triggerEl = event && (event.currentTarget || event.target);
                const isAiMixSong = Boolean(
                    (triggerEl && typeof triggerEl.closest === 'function' && triggerEl.closest('[data-ai-mix="true"]'))
                    || (song && song._fromAiMix)
                );
                ctxMenu.activeIsAiMixSong = isAiMixSong;
                const recDivider = document.getElementById('cm-rec-divider');
                const dislikeBtn = document.getElementById('cm-dislike-song');
                const reportAiBtn = document.getElementById('cm-report-ai');
                const reportAiLabel = document.getElementById('cm-report-ai-label');
                if (recDivider) { recDivider.classList.remove('hidden'); recDivider.style.display = ''; }
                if (dislikeBtn) { dislikeBtn.classList.toggle('hidden', !isAiMixSong); dislikeBtn.style.display = isAiMixSong ? '' : 'none'; }
                if (reportAiBtn) { reportAiBtn.classList.remove('hidden'); reportAiBtn.style.display = ''; }
                if (reportAiLabel) { reportAiLabel.textContent = isAiMixSong ? 'Report AI output' : 'Report broken stream'; }
                const dislikeLabel = document.getElementById('cm-dislike-song-label');
                if (dislikeLabel && song) {
                    dislikeLabel.textContent = (player.isDisliked && player.isDisliked(song.id)) ? 'Remove from hidden' : "Don't recommend this";
                }
                document.getElementById('cm-song-options')?.classList.remove('hidden');
                document.getElementById('cm-playlist-options')?.classList.add('hidden');
                document.getElementById('cm-daily-mix-options')?.classList.add('hidden');
                menu.classList.remove('hidden');
                ctxMenu.positionMenu(menu, event);
            },
            showPlaylist: (event, playlistName) => {
                ctxMenu.activePlaylistName = playlistName; const menu = document.getElementById('context-menu');
                document.getElementById('cm-song-options')?.classList.add('hidden');
                document.getElementById('cm-playlist-options')?.classList.remove('hidden');
                document.getElementById('cm-daily-mix-options')?.classList.add('hidden');
                menu.classList.remove('hidden');
                ctxMenu.positionMenu(menu, event);
            },
            showDailyMix: (event, playlistId) => {
                ctxMenu.activeDailyMixId = playlistId;
                const menu = document.getElementById('context-menu');
                if (!menu) return;
                const saveLabel = document.getElementById('cm-dm-save-label');
                if (saveLabel) {
                    const isSaved = Boolean(
                        (window.aiHome && typeof window.aiHome.isMixSaved === 'function' && window.aiHome.isMixSaved(playlistId))
                        || (typeof document !== 'undefined' && typeof document.querySelector === 'function'
                            && document.querySelector(`[data-daily-mix-save="${playlistId}"][data-saved="true"]`))
                    );
                    saveLabel.textContent = isSaved ? 'Saved in Library' : 'Save to Library';
                }
                document.getElementById('cm-song-options')?.classList.add('hidden');
                document.getElementById('cm-playlist-options')?.classList.add('hidden');
                document.getElementById('cm-daily-mix-options')?.classList.remove('hidden');
                menu.classList.remove('hidden');
                ctxMenu.positionMenu(menu, event);
            },
            createPlaylistWithActiveSong: () => {
                const song = songStore.get(ctxMenu.activeStoreId);
                document.getElementById('playlist-selector-modal')?.classList.add('hidden');
                if (typeof ui !== 'undefined' && ui.toggleModal) {
                    ui.toggleModal(true, song ? [song] : []);
                }
            },
            showPlaylistSelector: () => {
                const song = songStore.get(ctxMenu.activeStoreId); if(!song) return;
                const modal = document.getElementById('playlist-selector-modal'); const list = document.getElementById('playlist-selector-list');
                const playlistNames = Object.keys(state.playlists || {});
                let html = '';
                playlistNames.forEach(name => {
                    const tracks = Array.isArray(state.playlists[name]) ? state.playlists[name] : [];
                    const isAdded = tracks.some(s => s && String(s.id) === String(song.id));
                    const rowClasses = isAdded
                        ? 'border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/15 text-white'
                        : 'border-white/10 bg-white/5 hover:bg-white/10 text-zinc-200';
                    const badgeHtml = isAdded
                        ? `<span class="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 flex-shrink-0"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>Added</span>`
                        : '';
                    html += `<button type="button" class="w-full flex items-center justify-between gap-3 text-left px-4 py-3 rounded-2xl border transition ${rowClasses}" data-playlist-added="${isAdded ? 'true' : 'false'}" onclick="ui.addSongToPlaylist('${utils.escapeJs(name)}')"><span class="text-sm font-medium truncate">${utils.escapeHtml(name)}</span>${badgeHtml}</button>`;
                });
                if (playlistNames.length === 0) html = '<p class="text-zinc-400 text-xs text-center py-3">No playlists created yet. Create one above to add this track.</p>';
                list.innerHTML = html; modal.classList.remove('hidden');
            }
        };


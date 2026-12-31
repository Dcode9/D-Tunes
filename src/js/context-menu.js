        // ============================================
        // CONTEXT MENU LOGIC
        // ============================================
        const ctxMenu = {
            activeStoreId: null, activePlaylistName: null, activeSongPlaylist: null, activeDailyMixId: null,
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
                document.getElementById('cm-like-song').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.likeSong(s.id); menu.classList.add('hidden'); };
                document.getElementById('cm-add-library').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addToLibrary(s.id); menu.classList.add('hidden'); };
                const cmDownload = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (cmDownload) {
                    cmDownload.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        menu.classList.add('hidden');
                        if (!s) return;
                        if (window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(s.id)) {
                            if (window.dtunesDeleteOffline) window.dtunesDeleteOffline(s.id);
                        } else if (window.dtunesDownloadTrack) {
                            window.dtunesDownloadTrack(s);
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
                        menu.classList.add('hidden');
                        if (window.aiReportManager) {
                            window.aiReportManager.openReportModal({
                                feature: 'Song Recommendation / Track Output',
                                contentSummary: s ? `Track: "${s.name || s.title}" by ${s.artist || 'Unknown'}` : 'Track output',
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
                const removePlBtn = document.getElementById('cm-remove-playlist');
                if (removePlBtn) {
                    const hasPl = Boolean(ctxMenu.activeSongPlaylist);
                    removePlBtn.classList.toggle('hidden', !hasPl);
                    removePlBtn.style.display = hasPl ? '' : 'none';
                    const removePlLabel = document.getElementById('cm-remove-playlist-label');
                    if (removePlLabel && hasPl) removePlLabel.textContent = 'Remove from Playlist';
                }
                const likeLabel = document.getElementById('cm-like-song-label');
                const libraryLabel = document.getElementById('cm-add-library-label');
                if (likeLabel && song) likeLabel.textContent = player.isLiked(song.id) ? 'Unlike song' : 'Like song';
                if (libraryLabel && song) libraryLabel.textContent = player.isInLibrary(song.id) ? 'Remove from Library' : 'Add to Library';
                const downloadBtn = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (downloadBtn) {
                    const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                    downloadBtn.classList.toggle('hidden', !isDesktop);
                    downloadBtn.style.display = isDesktop ? '' : 'none';
                    const label = document.getElementById('cm-download-label') || document.getElementById('cm-download-song-label');
                    if (label && song) {
                        label.textContent = (window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(song.id))
                            ? 'Remove offline download'
                            : 'Download for offline';
                    }
                }
                const triggerEl = event && (event.currentTarget || event.target);
                const isAiMixSong = Boolean(
                    (triggerEl && typeof triggerEl.closest === 'function' && triggerEl.closest('[data-ai-mix="true"]'))
                    || (song && song._fromAiMix)
                );
                const recDivider = document.getElementById('cm-rec-divider');
                const dislikeBtn = document.getElementById('cm-dislike-song');
                const reportAiBtn = document.getElementById('cm-report-ai');
                if (recDivider) { recDivider.classList.toggle('hidden', !isAiMixSong); recDivider.style.display = isAiMixSong ? '' : 'none'; }
                if (dislikeBtn) { dislikeBtn.classList.toggle('hidden', !isAiMixSong); dislikeBtn.style.display = isAiMixSong ? '' : 'none'; }
                if (reportAiBtn) { reportAiBtn.classList.toggle('hidden', !isAiMixSong); reportAiBtn.style.display = isAiMixSong ? '' : 'none'; }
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
                const openBtn = document.getElementById('cm-dm-open');
                if (openBtn) {
                    const canOpen = Boolean(window.aiHome && typeof window.aiHome.openDailyMixPreview === 'function');
                    openBtn.classList.toggle('hidden', !canOpen);
                    openBtn.style.display = canOpen ? '' : 'none';
                }
                document.getElementById('cm-song-options')?.classList.add('hidden');
                document.getElementById('cm-playlist-options')?.classList.add('hidden');
                document.getElementById('cm-daily-mix-options')?.classList.remove('hidden');
                menu.classList.remove('hidden');
                ctxMenu.positionMenu(menu, event);
            },
            showPlaylistSelector: () => {
                const song = songStore.get(ctxMenu.activeStoreId); if(!song) return;
                const modal = document.getElementById('playlist-selector-modal'); const list = document.getElementById('playlist-selector-list');
                let html = '';
                Object.keys(state.playlists).forEach(name => {
                    html += `<button class="w-full text-left px-4 py-3 glass-panel rounded-lg hover:bg-white/10 text-white transition" onclick="ui.addSongToPlaylist('${utils.escapeJs(name)}')">${utils.escapeHtml(name)}</button>`;
                });
                if(Object.keys(state.playlists).length === 0) html = '<p class="text-gray-400 text-sm py-2">No playlists created yet.</p>';
                list.innerHTML = html; modal.classList.remove('hidden');
            }
        };


        // ============================================
        // CONTEXT MENU LOGIC
        // ============================================
        const ctxMenu = {
            activeStoreId: null, activePlaylistName: null, activeIsAiMixSong: false,
            init: () => {
                const menu = document.getElementById('context-menu');
                const closeMenu = (options = {}) => {
                    if (!menu) return;
                    const wasOpen = !menu.classList.contains('hidden');
                    menu.classList.add('hidden');
                    document.body.classList.remove('mobile-context-open');
                    if (wasOpen && typeof overlayA11y !== 'undefined') {
                        overlayA11y.closeMenu(menu, { restoreFocus: options.restoreFocus !== false });
                    }
                };
                ctxMenu.close = closeMenu;
                document.addEventListener('click', (e) => {
                    closeMenu({ restoreFocus: false });
                    if (e.target && typeof e.target.closest === 'function' && !e.target.closest('#profile-dropdown') && !e.target.closest('#btn-header-avatar') && !e.target.closest('[onclick*="toggleProfileDropdown"]')) {
                        if (typeof ui !== 'undefined' && ui.closeProfileDropdown) {
                            ui.closeProfileDropdown({ restoreFocus: false });
                        } else {
                            document.getElementById('profile-dropdown')?.classList.add('hidden');
                        }
                    }
                });
                document.getElementById('cm-play-next').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addNext(s); closeMenu({ restoreFocus: true }); };
                document.getElementById('cm-add-queue').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addToQueue(s); closeMenu({ restoreFocus: true }); };
                document.getElementById('cm-add-playlist').onclick = (e) => { e.stopPropagation(); closeMenu({ restoreFocus: true }); ctxMenu.showPlaylistSelector(); };
                document.getElementById('cm-like-song').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.likeSong(s.id); closeMenu({ restoreFocus: true }); };
                document.getElementById('cm-add-library').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); if(s) player.addToLibrary(s.id); closeMenu({ restoreFocus: true }); };
                const cmDownload = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (cmDownload) {
                    cmDownload.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu({ restoreFocus: true });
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
                        closeMenu({ restoreFocus: true });
                    };
                }
                const cmReportAi = document.getElementById('cm-report-ai');
                if (cmReportAi) {
                    cmReportAi.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        const isAiMix = Boolean(ctxMenu.activeIsAiMixSong);
                        closeMenu({ restoreFocus: true });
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
                document.getElementById('cm-pl-play').onclick = () => { closeMenu({ restoreFocus: true }); ui.playPlaylist(ctxMenu.activePlaylistName); };
                const cmPlNext = document.getElementById('cm-pl-play-next');
                if (cmPlNext) cmPlNext.onclick = () => { closeMenu({ restoreFocus: true }); player.addPlaylistNext(ctxMenu.activePlaylistName); };
                const cmPlQueue = document.getElementById('cm-pl-add-queue');
                if (cmPlQueue) cmPlQueue.onclick = () => { closeMenu({ restoreFocus: true }); player.addPlaylistToQueue(ctxMenu.activePlaylistName); };
                const cmPlEdit = document.getElementById('cm-pl-edit');
                if (cmPlEdit) cmPlEdit.onclick = () => { closeMenu({ restoreFocus: true }); ui.openPlaylistEditor(ctxMenu.activePlaylistName); };
                document.getElementById('cm-pl-delete').onclick = () => { closeMenu({ restoreFocus: true }); ui.deletePlaylist(ctxMenu.activePlaylistName); };
            },
            showSong: (event, storeId) => {
                ctxMenu.activeStoreId = storeId; const menu = document.getElementById('context-menu');
                const song = songStore.get(storeId);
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
                document.getElementById('cm-song-options').classList.remove('hidden'); document.getElementById('cm-playlist-options').classList.add('hidden');
                menu.classList.remove('hidden');
                if (typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI()) {
                    menu.style.left = '';
                    menu.style.top = '';
                    document.body.classList.add('mobile-context-open');
                } else {
                    const mw = menu.offsetWidth || 220;
                    const mh = menu.offsetHeight || 280;
                    const cx = (event && typeof event.clientX === 'number') ? event.clientX : 16;
                    const cy = (event && typeof event.clientY === 'number') ? event.clientY : 16;
                    const x = Math.max(12, Math.min(cx, window.innerWidth - mw - 12));
                    const y = Math.max(12, Math.min(cy, window.innerHeight - mh - 12));
                    menu.style.left = `${x}px`;
                    menu.style.top = `${y}px`;
                }
                if (typeof overlayA11y !== 'undefined') {
                    overlayA11y.openMenu(menu, {
                        triggerEl: triggerEl || null,
                        onClose: (opts) => ctxMenu.close && ctxMenu.close(opts)
                    });
                }
            },
            showPlaylist: (event, playlistName) => {
                ctxMenu.activePlaylistName = playlistName; const menu = document.getElementById('context-menu');
                const triggerEl = event && (event.currentTarget || event.target);
                document.getElementById('cm-song-options').classList.add('hidden'); document.getElementById('cm-playlist-options').classList.remove('hidden');
                menu.classList.remove('hidden');
                if (typeof deviceMode !== 'undefined' && deviceMode.isMobileUI && deviceMode.isMobileUI()) {
                    menu.style.left = '';
                    menu.style.top = '';
                    document.body.classList.add('mobile-context-open');
                } else {
                    const mw = menu.offsetWidth || 220;
                    const mh = menu.offsetHeight || 280;
                    const cx = (event && typeof event.clientX === 'number') ? event.clientX : 16;
                    const cy = (event && typeof event.clientY === 'number') ? event.clientY : 16;
                    const x = Math.max(12, Math.min(cx, window.innerWidth - mw - 12));
                    const y = Math.max(12, Math.min(cy, window.innerHeight - mh - 12));
                    menu.style.left = `${x}px`;
                    menu.style.top = `${y}px`;
                }
                if (typeof overlayA11y !== 'undefined') {
                    overlayA11y.openMenu(menu, {
                        triggerEl: triggerEl || null,
                        onClose: (opts) => ctxMenu.close && ctxMenu.close(opts)
                    });
                }
            },
            showPlaylistSelector: () => {
                const song = songStore.get(ctxMenu.activeStoreId); if(!song) return;
                const modal = document.getElementById('playlist-selector-modal'); const list = document.getElementById('playlist-selector-list');
                let html = '';
                Object.keys(state.playlists).forEach(name => {
                    html += `<button type="button" class="w-full text-left px-4 py-3 glass-panel rounded-lg hover:bg-white/10 text-white transition" onclick="ui.addSongToPlaylist('${utils.escapeJs(name)}')">${utils.escapeHtml(name)}</button>`;
                });
                if(Object.keys(state.playlists).length === 0) html = '<p class="text-gray-400 text-sm py-2">No playlists created yet.</p>';
                list.innerHTML = html; modal.classList.remove('hidden');
                if (typeof overlayA11y !== 'undefined') {
                    overlayA11y.openDialog(modal, {
                        onClose: () => ctxMenu.closePlaylistSelector()
                    });
                }
            },
            closePlaylistSelector: () => {
                const modal = document.getElementById('playlist-selector-modal');
                if (modal) modal.classList.add('hidden');
                if (typeof overlayA11y !== 'undefined') overlayA11y.closeDialog(modal);
            }
        };


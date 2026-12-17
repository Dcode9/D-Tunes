        // ============================================
        // CONTEXT MENU LOGIC
        // ============================================
        const ctxMenu = {
            activeStoreId: null, activePlaylistName: null, activeSongPlaylist: null, activeIsAiMixSong: false,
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
                const cmRemovePlaylist = document.getElementById('cm-remove-playlist');
                if (cmRemovePlaylist) {
                    cmRemovePlaylist.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        const plName = ctxMenu.activeSongPlaylist;
                        closeMenu({ restoreFocus: true });
                        if (s && plName && typeof ui !== 'undefined' && ui.removeSongFromPlaylist) {
                            ui.removeSongFromPlaylist(plName, s.id);
                        }
                    };
                }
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
                    downloadBtn.classList.toggle('hidden', !isDesktop);
                    downloadBtn.style.display = isDesktop ? '' : 'none';
                    const label = document.getElementById('cm-download-label') || document.getElementById('cm-download-song-label');
                    if (label && song) {
                        label.textContent = (window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(song.id))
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
            createPlaylistWithActiveSong: () => {
                const song = songStore.get(ctxMenu.activeStoreId);
                ctxMenu.closePlaylistSelector();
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


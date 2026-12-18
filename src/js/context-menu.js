        // ============================================
        // CONTEXT MENU LOGIC
        // ============================================
        const ctxMenu = {
            activeStoreId: null, activePlaylistName: null,
            init: () => {
                const menu = document.getElementById('context-menu');
                const closeMenu = () => {
                    menu.classList.add('hidden');
                    document.body.classList.remove('mobile-context-open');
                };
                ctxMenu.close = closeMenu;
                document.addEventListener('click', (e) => {
                    closeMenu();
                    if (!e.target.closest('#profile-dropdown') && !e.target.closest('#btn-header-avatar') && !e.target.closest('[onclick*="toggleProfileDropdown"]')) {
                        document.getElementById('profile-dropdown')?.classList.add('hidden');
                    }
                });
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
            },
            showPlaylist: (event, playlistName) => {
                ctxMenu.activePlaylistName = playlistName; const menu = document.getElementById('context-menu');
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


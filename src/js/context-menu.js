        // ============================================
        // CONTEXT MENU LOGIC
        // ============================================
        const ctxMenu = {
            activeStoreId: null, activePlaylistName: null,
            init: () => {
                const menu = document.getElementById('context-menu');
                const closeMenu = (opts = {}) => {
                    if (menu) menu.classList.add('hidden');
                    if (document.body && document.body.classList) {
                        document.body.classList.remove('mobile-context-open');
                    }
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('context-menu', { skipCallback: true });
                    }
                };
                ctxMenu.close = closeMenu;
                ctxMenu.closePlaylistSelector = (opts = {}) => {
                    const modal = document.getElementById('playlist-selector-modal');
                    if (modal) modal.classList.add('hidden');
                    if (!opts.fromStack && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
                        overlayStack.close('playlist-selector-modal', { skipCallback: true });
                    }
                };
                document.addEventListener('click', (e) => {
                    closeMenu();
                    if (!e.target.closest('#profile-dropdown') && !e.target.closest('#btn-header-avatar') && !e.target.closest('[data-action="ui.toggleProfileDropdown"]')) {
                        document.getElementById('profile-dropdown')?.classList.add('hidden');
                    }
                });
                const handleScrollDismiss = (e) => {
                    if (!menu || menu.classList.contains('hidden')) return;
                    const target = e && e.target;
                    if (target && (target === menu || (typeof menu.contains === 'function' && menu.contains(target)))) {
                        return;
                    }
                    closeMenu();
                };
                if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                    window.addEventListener('scroll', handleScrollDismiss, { capture: true, passive: true });
                }
                const mainContainer = document.getElementById('main-container');
                if (mainContainer && typeof mainContainer.addEventListener === 'function') {
                    mainContainer.addEventListener('scroll', handleScrollDismiss, { passive: true });
                }
                if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                    document.addEventListener('keydown', (e) => {
                        if (String(e && e.key || '').toLowerCase() !== 'escape') return;
                        if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.dismissTop === 'function') return;
                        if (menu && !menu.classList.contains('hidden')) {
                            closeMenu();
                        }
                    });
                }
                document.getElementById('cm-play-next').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); closeMenu(); if(s) player.addNext(s); };
                document.getElementById('cm-add-queue').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); closeMenu(); if(s) player.addToQueue(s); };
                document.getElementById('cm-add-playlist').onclick = (e) => { e.stopPropagation(); closeMenu(); ctxMenu.showPlaylistSelector(); };
                document.getElementById('cm-like-song').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); closeMenu(); if(s) player.likeSong(s.id); };
                document.getElementById('cm-add-library').onclick = () => { const s = songStore.get(ctxMenu.activeStoreId); closeMenu(); if(s) player.addToLibrary(s.id); };
                const cmSaveAlbum = document.getElementById('cm-save-album');
                if (cmSaveAlbum) {
                    cmSaveAlbum.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (!s) return;
                        const albumId = String(s.albumId || s.album_id || '').trim();
                        if (!albumId || typeof ui === 'undefined' || typeof ui.toggleAlbumSave !== 'function') return;
                        ui.toggleAlbumSave({
                            id: albumId,
                            title: s.album || s.name || s.title || 'Album',
                            name: s.album || s.name || s.title || 'Album',
                            artist: s.artist || '',
                            img: s.img || s.image || '',
                            year: s.year ? String(s.year) : '',
                            type: 'album'
                        });
                    };
                }
                const cmCopyLink = document.getElementById('cm-copy-link');
                if (cmCopyLink) {
                    cmCopyLink.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (s && typeof shareManager !== 'undefined' && typeof shareManager.shareSong === 'function') {
                            shareManager.shareSong(s);
                        }
                    };
                }
                const cmDownload = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (cmDownload) {
                    cmDownload.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (!s) return;
                        const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                        const facade = (typeof offlineMedia !== 'undefined' && offlineMedia) || window.offlineMedia || null;
                        const canOfflineDownload = isDesktop || Boolean(facade && typeof facade.isPlatformSupported === 'function' && facade.isPlatformSupported());
                        if (!canOfflineDownload) return;
                        const isSaved = facade && typeof facade.isAvailable === 'function'
                            ? facade.isAvailable(s)
                            : Boolean((window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(s.saavn_id || s.id))
                                || (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(s.saavn_id || s.id)));
                        if (isSaved) {
                            if (facade && typeof facade.remove === 'function') {
                                facade.remove(s).then((removed) => {
                                    if (removed && typeof ui !== 'undefined' && ui.showToast) ui.showToast('Removed offline download');
                                }).catch(() => {
                                    if (typeof ui !== 'undefined' && ui.showToast) ui.showToast('Could not remove offline download', 'error');
                                });
                            } else if (window.dtunesDeleteOffline) {
                                window.dtunesDeleteOffline(s.saavn_id || s.id);
                            } else if (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.remove) {
                                offlineStore.remove(s.saavn_id || s.id);
                            }
                        } else if (facade && typeof facade.download === 'function') {
                            if (typeof ui !== 'undefined' && ui.showToast) ui.showToast(`Downloading "${s.name || s.title || 'track'}"...`);
                            facade.download(s).then(() => {
                                if (typeof ui !== 'undefined' && ui.showToast) ui.showToast(`Saved "${s.name || s.title || 'track'}" for offline`, 'success');
                            }).catch((err) => {
                                const msg = err && err.message ? err.message : 'Download failed';
                                if (!/cancel|abort/i.test(msg) && typeof ui !== 'undefined' && ui.showToast) ui.showToast(msg, 'error');
                            });
                        } else if (window.dtunesDownloadTrack) {
                            window.dtunesDownloadTrack(s);
                        } else if (typeof ui !== 'undefined' && typeof ui.toggleOfflineDownload === 'function') {
                            ui.toggleOfflineDownload(s);
                        }
                    };
                }
                const cmDislike = document.getElementById('cm-dislike-song');
                if (cmDislike) {
                    cmDislike.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (s && player.dislikeSong) player.dislikeSong(s.id);
                    };
                }
                const cmReportAi = document.getElementById('cm-report-ai');
                if (cmReportAi) {
                    cmReportAi.onclick = () => {
                        const s = songStore.get(ctxMenu.activeStoreId);
                        closeMenu();
                        if (window.aiReportManager) {
                            window.aiReportManager.openReportModal({
                                feature: 'Song Recommendation / Track Output',
                                contentSummary: s ? `Track: "${s.name || s.title}" by ${s.artist || 'Unknown'}` : 'Track output',
                                context: s || {}
                            });
                        }
                    };
                }
                document.getElementById('cm-pl-play').onclick = () => { const plName = ctxMenu.activePlaylistName; closeMenu(); ui.playPlaylist(plName); };
                const cmPlNext = document.getElementById('cm-pl-play-next');
                if (cmPlNext) cmPlNext.onclick = () => { const plName = ctxMenu.activePlaylistName; closeMenu(); player.addPlaylistNext(plName); };
                const cmPlQueue = document.getElementById('cm-pl-add-queue');
                if (cmPlQueue) cmPlQueue.onclick = () => { const plName = ctxMenu.activePlaylistName; closeMenu(); player.addPlaylistToQueue(plName); };
                const cmPlDownload = document.getElementById('cm-pl-download');
                if (cmPlDownload) {
                    cmPlDownload.onclick = () => {
                        const plName = ctxMenu.activePlaylistName;
                        closeMenu();
                        if (!plName) return;
                        const facade = (typeof offlineMedia !== 'undefined' && offlineMedia) || window.offlineMedia || null;
                        const canOffline = Boolean(facade && typeof facade.isPlatformSupported === 'function' && facade.isPlatformSupported());
                        if (!canOffline) return;
                        if (typeof ui !== 'undefined' && typeof ui.togglePlaylistDownload === 'function') {
                            ui.togglePlaylistDownload(plName);
                        }
                    };
                }
                const cmPlCopyLink = document.getElementById('cm-pl-copy-link');
                if (cmPlCopyLink) {
                    cmPlCopyLink.onclick = () => {
                        const plName = ctxMenu.activePlaylistName;
                        closeMenu();
                        if (plName && typeof shareManager !== 'undefined' && typeof shareManager.copyPlaylistLink === 'function') {
                            shareManager.copyPlaylistLink(plName);
                        }
                    };
                }
                const cmPlEdit = document.getElementById('cm-pl-edit');
                if (cmPlEdit) cmPlEdit.onclick = () => { const plName = ctxMenu.activePlaylistName; closeMenu(); ui.openPlaylistEditor(plName); };
                document.getElementById('cm-pl-delete').onclick = () => { const plName = ctxMenu.activePlaylistName; closeMenu(); ui.deletePlaylist(plName); };
            },
            showSong: (event, storeId) => {
                ctxMenu.activeStoreId = storeId; const menu = document.getElementById('context-menu');
                const song = songStore.get(storeId);
                const likeLabel = document.getElementById('cm-like-song-label');
                const libraryLabel = document.getElementById('cm-add-library-label');
                if (likeLabel && song) likeLabel.textContent = player.isLiked(song.id) ? 'Unlike song' : 'Like song';
                if (libraryLabel && song) libraryLabel.textContent = player.isInLibrary(song.id) ? 'Remove from Library' : 'Add to Library';
                const saveAlbumBtn = document.getElementById('cm-save-album');
                const saveAlbumLabel = document.getElementById('cm-save-album-label');
                if (saveAlbumBtn) {
                    const albumId = String(song?.albumId || song?.album_id || '').trim();
                    const hasAlbum = Boolean(albumId);
                    saveAlbumBtn.classList.toggle('hidden', !hasAlbum);
                    saveAlbumBtn.style.display = hasAlbum ? '' : 'none';
                    if (saveAlbumLabel && hasAlbum) {
                        const isSaved = typeof ui !== 'undefined' && typeof ui.isAlbumSaved === 'function' && ui.isAlbumSaved(albumId);
                        saveAlbumLabel.textContent = isSaved ? 'Remove Saved Album' : 'Save Album';
                    }
                }
                const downloadBtn = document.getElementById('cm-download') || document.getElementById('cm-download-song');
                if (downloadBtn) {
                    const isDesktop = Boolean((window.electronAPI && window.electronAPI.isDesktopApp) || window.isDTunesDesktop);
                    const facade = (typeof offlineMedia !== 'undefined' && offlineMedia) || window.offlineMedia || null;
                    const canOfflineDownload = isDesktop || Boolean(facade && typeof facade.isPlatformSupported === 'function' && facade.isPlatformSupported());
                    downloadBtn.classList.toggle('hidden', !canOfflineDownload);
                    downloadBtn.style.display = canOfflineDownload ? '' : 'none';
                    if (canOfflineDownload && song && typeof ui !== 'undefined' && typeof ui.updateDownloadContextLabel === 'function') {
                        ui.updateDownloadContextLabel(song);
                    } else {
                        const label = document.getElementById('cm-download-label') || document.getElementById('cm-download-song-label');
                        if (label && song) {
                            const isSaved = facade && typeof facade.isAvailable === 'function'
                                ? facade.isAvailable(song)
                                : Boolean((window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(song.saavn_id || song.id))
                                    || (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(song.saavn_id || song.id)));
                            label.textContent = isSaved
                                ? 'Remove offline download'
                                : 'Download for offline';
                        }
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
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'context-menu',
                        historyBacked: false,
                        bodyClasses: ['mobile-context-open'],
                        isOpen: () => Boolean(menu && !menu.classList.contains('hidden')),
                        close: () => {
                            if (typeof ctxMenu.close === 'function') ctxMenu.close({ fromStack: true });
                            else {
                                menu.classList.add('hidden');
                                document.body.classList.remove('mobile-context-open');
                            }
                        },
                    });
                }
            },
            showPlaylist: (event, playlistName) => {
                ctxMenu.activePlaylistName = playlistName; const menu = document.getElementById('context-menu');
                const cmPlDownload = document.getElementById('cm-pl-download');
                if (cmPlDownload) {
                    const facade = (typeof offlineMedia !== 'undefined' && offlineMedia) || window.offlineMedia || null;
                    const canOffline = Boolean(facade && typeof facade.isPlatformSupported === 'function' && facade.isPlatformSupported());
                    cmPlDownload.classList.toggle('hidden', !canOffline);
                    cmPlDownload.style.display = canOffline ? '' : 'none';
                    if (canOffline && playlistName) {
                        const label = document.getElementById('cm-pl-download-label');
                        const col = facade?.collectionOffline || window.collectionOffline || null;
                        if (label && col && typeof col.getState === 'function') {
                            const songs = playlistName === 'Liked Songs'
                                ? (Array.isArray(state?.likedIds) ? state.likedIds.filter((s) => s && typeof s === 'object') : [])
                                : (Array.isArray(state?.playlists?.[playlistName]) ? state.playlists[playlistName] : []);
                            const st = col.getState(`playlist:${playlistName}`, songs);
                            if (st.status === 'downloading') {
                                label.textContent = `Downloading ${st.completed}/${st.total}...`;
                            } else if (st.pinned) {
                                label.textContent = 'Remove offline download';
                            } else {
                                label.textContent = 'Download for offline';
                            }
                        }
                    }
                }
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
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'context-menu',
                        historyBacked: false,
                        bodyClasses: ['mobile-context-open'],
                        isOpen: () => Boolean(menu && !menu.classList.contains('hidden')),
                        close: () => {
                            if (typeof ctxMenu.close === 'function') ctxMenu.close({ fromStack: true });
                            else {
                                menu.classList.add('hidden');
                                document.body.classList.remove('mobile-context-open');
                            }
                        },
                    });
                }
            },
            showPlaylistSelector: () => {
                const song = songStore.get(ctxMenu.activeStoreId); if(!song) return;
                const modal = document.getElementById('playlist-selector-modal'); const list = document.getElementById('playlist-selector-list');
                let html = '';
                Object.keys(state.playlists).forEach(name => {
                    html += `<button class="w-full text-left px-4 py-3 glass-panel rounded-lg hover:bg-white/10 text-white transition" data-action="ui.addSongToPlaylist" data-arg="${utils.escapeHtml(name)}">${utils.escapeHtml(name)}</button>`;
                });
                if(Object.keys(state.playlists).length === 0) html = '<p class="text-gray-400 text-sm py-2">No playlists created yet.</p>';
                list.innerHTML = html; modal.classList.remove('hidden');
                if (typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.open === 'function') {
                    overlayStack.open({
                        id: 'playlist-selector-modal',
                        historyBacked: true,
                        isOpen: () => Boolean(modal && !modal.classList.contains('hidden')),
                        close: () => {
                            if (typeof ctxMenu.closePlaylistSelector === 'function') ctxMenu.closePlaylistSelector({ fromStack: true });
                            else modal.classList.add('hidden');
                        },
                    });
                }
            }
        };


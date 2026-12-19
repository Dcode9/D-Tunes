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
                        const id = s.saavn_id || s.id;
                        const isSaved = Boolean(
                            (window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(id)) ||
                            (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(id))
                        );
                        if (isSaved) {
                            if (window.dtunesDeleteOffline) window.dtunesDeleteOffline(id);
                            else if (typeof offlineStore !== 'undefined' && offlineStore.remove) offlineStore.remove(id);
                        } else if (window.dtunesDownloadTrack) {
                            window.dtunesDownloadTrack(s);
                        } else if (typeof ui !== 'undefined' && ui.toggleOfflineDownload) {
                            ui.toggleOfflineDownload(s);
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
                    const isDesktop = Boolean(
                        (typeof window.__dtunesIsWindowsWrapper === 'function' && window.__dtunesIsWindowsWrapper()) ||
                        (window.electronAPI && window.electronAPI.isDesktopApp) ||
                        window.isDTunesDesktop
                    );
                    const isIOS = Boolean(
                        (typeof window.__dtunesIsIOS === 'function' && window.__dtunesIsIOS()) ||
                        (typeof navigator !== 'undefined' && (
                            (/iPad|iPhone|iPod/i.test(navigator.userAgent || '') && !window.MSStream) ||
                            (navigator.platform === 'MacIntel' && (Number(navigator.maxTouchPoints) || 0) > 1)
                        ))
                    );
                    const canOffline = isDesktop || isIOS;
                    downloadBtn.classList.toggle('hidden', !canOffline);
                    downloadBtn.style.display = canOffline ? '' : 'none';
                    const label = document.getElementById('cm-download-label') || document.getElementById('cm-download-song-label');
                    const progressEl = document.getElementById('cm-download-progress');
                    if (label && song && canOffline) {
                        const id = song.saavn_id || song.id;
                        const isSaved = Boolean(
                            (window.dtunesIsOfflineTrack && window.dtunesIsOfflineTrack(id)) ||
                            (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.isDownloaded && offlineStore.isDownloaded(id))
                        );
                        const job = (typeof offlineStore !== 'undefined' && offlineStore && offlineStore.getProgress)
                            ? offlineStore.getProgress(id)
                            : null;
                        if (isSaved) {
                            label.textContent = 'Remove offline download';
                            if (progressEl) progressEl.textContent = 'Saved';
                        } else if (job && (job.status === 'downloading' || job.status === 'encrypting')) {
                            label.textContent = 'Downloading…';
                            if (progressEl) progressEl.textContent = offlineStore.formatProgress ? offlineStore.formatProgress(job) : '';
                        } else {
                            label.textContent = 'Download for offline';
                            if (progressEl) progressEl.textContent = '';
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
                    const tracks = Array.isArray(state.playlists[name]) ? state.playlists[name] : [];
                    const isAdded = tracks.some(s => s && String(s.id) === String(song.id));
                    const rowClasses = isAdded
                        ? 'border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/15 text-white'
                        : 'border-white/10 bg-white/[0.05] hover:bg-white/[0.1] hover:border-white/20 text-zinc-200';
                    const badgeHtml = isAdded
                        ? `<span class="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 flex-shrink-0"><svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>Added</span>`
                        : '';
                    html += `<button type="button" class="w-full flex items-center justify-between gap-3 text-left px-4 py-3 rounded-2xl border transition cursor-pointer ${rowClasses}" data-playlist-added="${isAdded ? 'true' : 'false'}" onclick="ui.addSongToPlaylist('${utils.escapeJs(name)}')"><span class="text-sm font-medium truncate">${utils.escapeHtml(name)}</span>${badgeHtml}</button>`;
                });
                if(Object.keys(state.playlists).length === 0) html = '<p class="text-zinc-400 text-xs text-center py-3">No playlists created yet. Create one above to add this track.</p>';
                list.innerHTML = html; modal.classList.remove('hidden');
            }
        };


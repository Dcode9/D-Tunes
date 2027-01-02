/* D'Tunes CSP-safe delegated event dispatcher & media fallback handlers */
(function () {
  if (typeof document === 'undefined') return;
  if (window.__dtunesCspHandlersBound) return;
  window.__dtunesCspHandlersBound = true;

  function parseBool(val) {
    return val === 'true' || val === '1';
  }

  function parseJsonAttr(el, attr) {
    var raw = el.getAttribute(attr);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function runClickAction(el, event) {
    var action = el.getAttribute('data-action');
    if (!action) return;

    // Backdrop-only handlers fire only when clicking the backdrop itself.
    if (el.getAttribute('data-backdrop') === '1' && event.target !== el) {
      return;
    }

    if (el.getAttribute('data-stop') === '1') {
      event.stopPropagation();
    }

    var arg = el.getAttribute('data-arg');
    var arg2 = el.getAttribute('data-arg2');
    var arg3 = el.getAttribute('data-arg3');

    switch (action) {
      case 'stop':
        event.stopPropagation();
        return;
      case 'hide-self':
        el.classList.add('hidden');
        if (el.id && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
          overlayStack.close(el.id, { skipCallback: true });
        }
        return;
      case 'hide-target': {
        var targetEl = arg ? document.getElementById(arg) : null;
        if (targetEl) targetEl.classList.add('hidden');
        if (arg && typeof overlayStack !== 'undefined' && overlayStack && typeof overlayStack.close === 'function') {
          overlayStack.close(arg, { skipCallback: true });
        }
        return;
      }
      case 'history-back-or-home':
        if (typeof ui !== 'undefined' && typeof ui.goBack === 'function') {
          ui.goBack();
        } else if (typeof ui !== 'undefined' && typeof ui.switchView === 'function') {
          ui.switchView('home');
        }
        return;

      // UI modals & views
      case 'ui.goBack':
        if (typeof ui !== 'undefined' && typeof ui.goBack === 'function') {
          ui.goBack(arg || undefined);
        }
        return;
      case 'ui.goHome':
        ui.goHome();
        return;
      case 'ui.switchView':
        ui.switchView(arg);
        if (el.getAttribute('data-close-mobile-search') === '1') ui.closeMobileSearch();
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'goSearch':
        ui.switchView('search');
        setTimeout(function () {
          var searchInput = document.getElementById('search-input');
          if (searchInput) searchInput.focus();
        }, 60);
        return;
      case 'ui.switchLibraryTab':
        ui.switchLibraryTab(arg);
        return;
      case 'ui.dismissIosA2hsPrompt':
        if (typeof ui !== 'undefined' && typeof ui.dismissIosA2hsPrompt === 'function') {
          ui.dismissIosA2hsPrompt();
        }
        return;
      case 'ui.switchMobilePlayerTab':
        ui.switchMobilePlayerTab(arg);
        return;
      case 'ui.switchQueueTab':
        ui.switchQueueTab(arg);
        return;
      case 'ui.scrollToLibrary':
        ui.scrollToLibrary();
        return;
      case 'ui.openMobileSearch':
        ui.openMobileSearch();
        return;
      case 'ui.closeMobileSearch':
        ui.closeMobileSearch(parseJsonAttr(el, 'data-args') || undefined);
        return;
      case 'ui.toggleProfileModal':
        ui.toggleProfileModal(parseBool(arg));
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'ui.saveProfile':
        ui.saveProfile();
        return;
      case 'ui.toggleProfileDropdown':
        ui.toggleProfileDropdown(event);
        return;
      case 'ui.toggleModal':
        ui.toggleModal(parseBool(arg));
        return;
      case 'ui.switchCreateToVibeMix':
        ui.toggleModal(false);
        ui.toggleVibeMixModal(true);
        return;
      case 'ui.createPlaylist':
        ui.createPlaylist();
        return;
      case 'ui.togglePlaylistEditorModal':
        ui.togglePlaylistEditorModal(parseBool(arg));
        return;
      case 'ui.savePlaylistEditorChanges':
        ui.savePlaylistEditorChanges();
        return;
      case 'ui.togglePlaylistInlineSearch':
        if (typeof ui !== 'undefined' && typeof ui.togglePlaylistInlineSearch === 'function') {
          ui.togglePlaylistInlineSearch(arg !== null ? parseBool(arg) : undefined);
        }
        return;
      case 'ui.togglePlaylistCoverStudio':
        if (typeof ui !== 'undefined' && typeof ui.togglePlaylistCoverStudio === 'function') {
          ui.togglePlaylistCoverStudio(arg || 'create');
        }
        return;
      case 'ui.addInlineSearchSong':
        if (typeof ui !== 'undefined' && typeof ui.addInlineSearchSong === 'function') {
          ui.addInlineSearchSong(arg);
        }
        return;
      case 'ui.addEditorSearchSong':
        if (typeof ui !== 'undefined' && typeof ui.addEditorSearchSong === 'function') {
          ui.addEditorSearchSong(arg);
        }
        return;
      case 'ui.toggleVibeMixModal':
        ui.toggleVibeMixModal(parseBool(arg));
        return;
      case 'ui.selectVibeChip':
        ui.selectVibeChip(arg || '', parseBool(arg2));
        return;
      case 'ui.submitVibeMix':
        ui.submitVibeMix();
        return;
      case 'ui.reportVibeMix':
        ui.toggleVibeMixModal(false);
        if (window.aiReportManager) {
          var vibeInput = document.getElementById('vibe-input');
          window.aiReportManager.openReportModal({
            feature: 'Vibe Mix Generator',
            contentSummary: 'Vibe Mix Prompt: ' + ((vibeInput && vibeInput.value) || 'Prompt')
          });
        }
        return;
      case 'ui.toggleSpotifyModal':
        ui.toggleSpotifyModal(parseBool(arg));
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'ui.toggleYtMusicModal':
        if (typeof ui !== 'undefined' && typeof ui.toggleYtMusicModal === 'function') {
          ui.toggleYtMusicModal(parseBool(arg));
        }
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'ytMusicImporter.connect':
        if (window.ytMusicImporter && typeof window.ytMusicImporter.connect === 'function') {
          window.ytMusicImporter.connect();
        }
        return;
      case 'ytMusicImporter.disconnect':
        if (window.ytMusicImporter && typeof window.ytMusicImporter.disconnect === 'function') {
          window.ytMusicImporter.disconnect(parseBool(arg));
        }
        return;
      case 'ytMusicImporter.toggleAllPlaylists':
        if (window.ytMusicImporter && typeof window.ytMusicImporter.toggleAllPlaylists === 'function') {
          window.ytMusicImporter.toggleAllPlaylists(parseBool(arg));
        }
        return;
      case 'ytMusicImporter.startImport':
        if (window.ytMusicImporter && typeof window.ytMusicImporter.startImport === 'function') {
          window.ytMusicImporter.startImport();
        }
        return;
      case 'ytMusicImporter.openLibraryAfterDone':
        if (window.ytMusicImporter && typeof window.ytMusicImporter.openLibraryAfterDone === 'function') {
          window.ytMusicImporter.openLibraryAfterDone();
        }
        return;
      case 'ui.toggleEqualizerModal':
        ui.toggleEqualizerModal(parseBool(arg));
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'ui.resetEqualizer':
        ui.resetEqualizer();
        return;
      case 'ui.setEqualizerPreset':
        ui.setEqualizerPreset(arg);
        return;
      case 'ui.toggleSleepTimerModal':
        ui.toggleSleepTimerModal(parseBool(arg));
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'ui.toggleChangelogModal':
        ui.toggleChangelogModal(parseBool(arg));
        return;
      case 'ui.toggleFullscreenPlayer':
        ui.toggleFullscreenPlayer(parseBool(arg));
        return;
      case 'ui.setFullscreenTab':
        ui.setFullscreenTab(arg);
        return;
      case 'ui.handleFullscreenSeek':
        ui.handleFullscreenSeek(event);
        return;
      case 'ui.toggleMobilePlayer':
        ui.toggleMobilePlayer(parseBool(arg));
        return;
      case 'ui.toggleQueue':
        ui.toggleQueue();
        return;
      case 'ui.toggleQueueBarButton':
        ui.toggleQueueBarButton();
        return;
      case 'ui.toggleQueueExpandButton':
        ui.toggleQueueExpandButton();
        return;
      case 'ui.toggleSidebarLyrics':
        if (arg !== null) ui.toggleSidebarLyrics(parseBool(arg));
        else ui.toggleSidebarLyrics();
        return;
      case 'ui.toggleSongDetails':
        ui.toggleSongDetails(event);
        return;
      case 'ui.toggleAutoplay':
        if (typeof ui !== 'undefined' && ui.toggleAutoplay) ui.toggleAutoplay();
        else if (typeof ui !== 'undefined' && ui.updateSettings && typeof state !== 'undefined') {
          ui.updateSettings('autoplay', !state.autoplayEnabled);
        }
        return;
      case 'ui.toggleReducedMotion':
        if (typeof ui !== 'undefined' && ui.toggleReducedMotion) ui.toggleReducedMotion();
        return;
      case 'ui.toggleKeyboardShortcuts':
        if (typeof ui !== 'undefined' && ui.toggleKeyboardShortcuts) ui.toggleKeyboardShortcuts();
        return;
      case 'ui.clearAllData':
        ui.clearAllData();
        return;
      case 'ui.clearOfflineDownloads':
        if (typeof ui !== 'undefined' && typeof ui.clearOfflineDownloads === 'function') {
          ui.clearOfflineDownloads();
        }
        return;
      case 'ui.openAlbum':
        ui.openAlbum(arg);
        return;
      case 'ui.openArtist':
        ui.openArtist(arg, arg2 || '');
        return;
      case 'ui.toggleArtistPopular':
        if (typeof ui.toggleArtistPopular === 'function') ui.toggleArtistPopular();
        return;
      case 'ui.setArtistDiscographyFilter':
        if (typeof ui.setArtistDiscographyFilter === 'function') ui.setArtistDiscographyFilter(arg);
        return;
      case 'ui.toggleArtistDiscographySort':
        if (typeof ui.toggleArtistDiscographySort === 'function') ui.toggleArtistDiscographySort();
        return;
      case 'ui.toggleArtistBio':
        if (typeof ui.toggleArtistBio === 'function') ui.toggleArtistBio();
        return;
      case 'ui.openCurrentArtist':
        if (typeof ui !== 'undefined' && typeof ui.openCurrentArtist === 'function') {
          ui.openCurrentArtist();
        }
        return;
      case 'ui.toggleAlbumSave': {
        var albumObj = parseJsonAttr(el, 'data-album');
        if (albumObj) ui.toggleAlbumSave(albumObj);
        return;
      }
      case 'ui.openPlaylist':
        ui.openPlaylist(arg);
        return;
      case 'ui.toggleActivePlaylistDownload':
        if (typeof ui.toggleActivePlaylistDownload === 'function') ui.toggleActivePlaylistDownload();
        return;
      case 'ui.cancelActivePlaylistDownload':
        if (typeof ui.cancelActivePlaylistDownload === 'function') ui.cancelActivePlaylistDownload();
        return;
      case 'ui.retryActivePlaylistDownload':
        if (typeof ui.retryActivePlaylistDownload === 'function') ui.retryActivePlaylistDownload();
        return;
      case 'ui.toggleActiveAlbumDownload':
        if (typeof ui.toggleActiveAlbumDownload === 'function') ui.toggleActiveAlbumDownload();
        return;
      case 'ui.cancelActiveAlbumDownload':
        if (typeof ui.cancelActiveAlbumDownload === 'function') ui.cancelActiveAlbumDownload();
        return;
      case 'ui.retryActiveAlbumDownload':
        if (typeof ui.retryActiveAlbumDownload === 'function') ui.retryActiveAlbumDownload();
        return;
      case 'ui.toggleLikedSongsDownload':
        if (typeof ui !== 'undefined' && ui && typeof ui.toggleLikedSongsDownload === 'function') ui.toggleLikedSongsDownload();
        return;
      case 'ui.cancelLikedSongsDownload':
        if (typeof ui !== 'undefined' && ui && typeof ui.cancelLikedSongsDownload === 'function') ui.cancelLikedSongsDownload();
        return;
      case 'ui.retryLikedSongsDownload':
        if (typeof ui !== 'undefined' && ui && typeof ui.retryLikedSongsDownload === 'function') ui.retryLikedSongsDownload();
        return;
      case 'ui.saveSharedCollectionToLibrary':
        if (typeof ui.saveSharedCollectionToLibrary === 'function') ui.saveSharedCollectionToLibrary();
        return;
      case 'shareManager.openPlaylistShareModal':
        if (window.shareManager) window.shareManager.openPlaylistShareModal(arg || undefined);
        return;
      case 'shareManager.closeModal':
        if (window.shareManager) window.shareManager.closeModal();
        return;
      case 'shareManager.copyModalLink':
        if (window.shareManager) window.shareManager.copyModalLink();
        return;
      case 'shareManager.togglePublicLink':
        if (window.shareManager) window.shareManager.togglePublicLink();
        return;
      case 'shareManager.revokePlaylistLink':
        if (window.shareManager) window.shareManager.revokePlaylistLink();
        return;
      case 'shareManager.shareActiveAlbum':
        if (window.shareManager) window.shareManager.shareActiveAlbum();
        return;
      case 'shareManager.shareActiveArtist':
        if (window.shareManager) window.shareManager.shareActiveArtist();
        return;
      case 'shareManager.shareActiveSong':
        if (window.shareManager) window.shareManager.shareActiveSong();
        return;
      case 'ui.addSongToPlaylist':
        ui.addSongToPlaylist(arg);
        return;
      case 'ui.createPlaylistAndAddSong':
        if (typeof ui !== 'undefined' && typeof ui.createPlaylistAndAddSong === 'function') {
          ui.createPlaylistAndAddSong();
        }
        return;
      case 'ui.cancelDeletePlaylistModal':
        if (typeof ui !== 'undefined' && typeof ui.cancelDeletePlaylistModal === 'function') {
          ui.cancelDeletePlaylistModal();
        }
        return;
      case 'ui.confirmDeletePlaylist':
        if (typeof ui !== 'undefined' && typeof ui.confirmDeletePlaylist === 'function') {
          ui.confirmDeletePlaylist();
        }
        return;
      case 'ui.removeSongFromPlaylist':
        ui.removeSongFromPlaylist(arg, arg2);
        return;
      case 'ui.playFromQuickSearch':
        ui.playFromQuickSearch(arg);
        return;
      case 'ui.selectEditingColor':
        ui.selectEditingColor(arg);
        return;
      case 'ui.selectEditingIcon':
        ui.selectEditingIcon(arg);
        return;
      case 'ui.selectEditingShape':
        ui.selectEditingShape(arg);
        return;
      case 'ui.moveEditingSong':
        ui.moveEditingSong(parseInt(arg, 10), parseInt(arg2, 10));
        return;
      case 'ui.removeEditingSong':
        ui.removeEditingSong(parseInt(arg, 10));
        return;
      case 'ui.toggleArtistLike': {
        var artistObj = parseJsonAttr(el, 'data-artist');
        if (artistObj) ui.toggleArtistLike(artistObj);
        return;
      }

      // Player actions
      case 'player.togglePlay':
        player.togglePlay();
        return;
      case 'player.prev':
        player.prev();
        return;
      case 'player.next':
        player.next();
        return;
      case 'player.toggleShuffle':
        player.toggleShuffle();
        return;
      case 'player.toggleRepeat':
        player.toggleRepeat();
        return;
      case 'player.toggleLike':
        if (arg) player.toggleLike(arg);
        else player.toggleLike();
        return;
      case 'player.likeSong':
        player.likeSong(arg);
        return;
      case 'player.toggleMute':
        if (player.toggleMute) player.toggleMute();
        return;
      case 'player.clearHistory':
        player.clearHistory();
        return;
      case 'player.clearQueue':
        player.clearQueue();
        return;
      case 'player.triggerUpNextHandoff':
        if (player.triggerUpNextHandoff) player.triggerUpNextHandoff();
        else player.next();
        return;
      case 'player.addNext':
        player.addNext(songStore.get(arg));
        return;
      case 'player.addToQueue':
        player.addToQueue(songStore.get(arg));
        return;
      case 'player.removeFromQueue':
        player.removeFromQueue(arg, parseInt(arg2, 10));
        return;
      case 'player.promoteAutoplayToQueue':
        if (player.promoteAutoplayToQueue) player.promoteAutoplayToQueue(parseInt(arg, 10));
        return;
      case 'player.playAutoplayTrack':
        if (player.playAutoplayTrack) player.playAutoplayTrack(parseInt(arg, 10));
        return;
      case 'player.playFromQueue':
        if (player.playFromQueue) player.playFromQueue(arg, parseInt(arg2, 10));
        return;
      case 'player.playFromCollection':
        if (player.playFromCollection) player.playFromCollection(arg, parseInt(arg2, 10));
        return;
      case 'ui.showMoreQueue':
        if (ui.showMoreQueue) ui.showMoreQueue();
        return;
      case 'ui.moveQueueItem':
        if (ui.moveQueueItem) ui.moveQueueItem(arg, parseInt(arg2, 10), parseInt(arg3, 10));
        return;
      case 'ui.openQueueRowMenu':
        if (ui.openQueueRowMenu) ui.openQueueRowMenu(arg, parseInt(arg2, 10), arg3, el, event);
        return;
      case 'ui.runQueueMenuAction':
        if (ui.runQueueMenuAction) ui.runQueueMenuAction(arg);
        return;
      case 'player.seek':
        player.seek(parseFloat(arg));
        return;
      case 'playSongById':
        playSongById(arg);
        return;
      case 'playContext':
        playContext(arg, arg2 || '');
        return;
      case 'playLiked':
        if (typeof state !== 'undefined' && state.likedIds && state.likedIds.length > 0) {
          playContext('liked', '');
        }
        return;
      case 'shuffleLiked':
        if (typeof state !== 'undefined' && state.likedIds && state.likedIds.length > 0) {
          playContext('liked', '', { shuffle: true });
        }
        return;

      // Context menu
      case 'ctxMenu.showSong':
        ctxMenu.showSong(event, arg);
        return;
      case 'ctxMenu.showCurrentSong':
        if (typeof ctxMenu !== 'undefined' && typeof ctxMenu.showCurrentSong === 'function') {
          ctxMenu.showCurrentSong(event);
        }
        return;
      case 'ctxMenu.showPlaylist':
        ctxMenu.showPlaylist(event, arg);
        return;

      // Search
      case 'searchManager.clearSearchHistory':
        searchManager.clearSearchHistory();
        return;
      case 'searchManager.setFilter':
        searchManager.setFilter(arg);
        return;
      case 'searchManager.performFullSearch': {
        var dd = document.getElementById('search-dropdown');
        if (dd) dd.classList.remove('active');
        var inp = document.getElementById('search-input');
        if (inp) inp.blur();
        searchManager.performFullSearch(arg || '');
        return;
      }
      case 'searchManager.playRecentSearch':
        searchManager.playRecentSearch(arg);
        return;
      case 'searchManager.removeFromSearchHistory':
        searchManager.removeFromSearchHistory(arg);
        return;

      // Sleep timer
      case 'sleepTimer.start': {
        var val = arg === 'end-of-track' ? 'end-of-track' : parseInt(arg, 10);
        sleepTimer.start(val);
        return;
      }
      case 'sleepTimer.startCustom': {
        var customInput = document.getElementById('custom-timer-input');
        var mins = customInput ? parseInt(customInput.value, 10) : 0;
        if (mins > 0) sleepTimer.start(mins);
        return;
      }
      case 'sleepTimer.cancel':
        sleepTimer.cancel();
        return;

      // Spotify importer
      case 'spotifyImporterWeb.pasteFromClipboard':
        spotifyImporterWeb.pasteFromClipboard();
        return;
      case 'spotifyImporterWeb.startImport':
        spotifyImporterWeb.startImport();
        return;
      case 'spotifyImporterWeb.playImported':
        spotifyImporterWeb.playImported();
        return;
      case 'spotifyImporterWeb.saveAsPlaylist':
        spotifyImporterWeb.saveAsPlaylist();
        return;

      // Cloud library & auth
      case 'cloudLibrary.toggleAuth':
        cloudLibrary.toggleAuth();
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'cloudLibrary.signOutAndPurgeAll':
        cloudLibrary.signOutAndPurgeAll();
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'dverse.signInWithGoogle':
        if (window.dverse && window.dverse.signInWithGoogle) window.dverse.signInWithGoogle();
        return;

      // AI Hub / Home / Reviews / AI Report
      case 'aiHome.rateMix':
        if (window.aiHome) window.aiHome.rateMix(arg);
        return;
      case 'aiHome.openMixFeedback':
        if (window.aiHome) window.aiHome.openMixFeedback(arg);
        return;
      case 'aiHome.shareMix':
        if (window.aiHome && typeof window.aiHome.shareMix === 'function') window.aiHome.shareMix(arg);
        return;
      case 'aiHome.playEntirePlaylist':
        if (window.aiHome) window.aiHome.playEntirePlaylist(arg);
        return;
      case 'aiHome.addPlaylistToQueue':
        if (window.aiHome) window.aiHome.addPlaylistToQueue(arg);
        return;
      case 'aiHome.renderAIHome':
        if (window.aiHome) window.aiHome.renderAIHome(parseBool(arg));
        return;
      case 'aiHome.toggleMixDownload':
        if (window.aiHome && typeof window.aiHome.toggleMixDownload === 'function') window.aiHome.toggleMixDownload(arg);
        return;
      case 'aiHome.cancelMixDownload':
        if (window.aiHome && typeof window.aiHome.cancelMixDownload === 'function') window.aiHome.cancelMixDownload(arg);
        return;
      case 'aiHome.retryMixDownload':
        if (window.aiHome && typeof window.aiHome.retryMixDownload === 'function') window.aiHome.retryMixDownload(arg);
        return;
      case 'homeView.openDiscoverMix':
        if (typeof homeView !== 'undefined') homeView.openDiscoverMix(arg);
        return;
      case 'homeView.playDiscoverMix':
        if (typeof homeView !== 'undefined') homeView.playDiscoverMix(arg);
        return;
      case 'aiReportManager.openReportModal':
        if (window.aiReportManager) {
          window.aiReportManager.openReportModal({ feature: arg || 'General' });
        }
        if (el.getAttribute('data-close-profile') === '1') ui.closeProfileDropdown();
        return;
      case 'aiReportManager.closeReportModal':
        if (window.aiReportManager) window.aiReportManager.closeReportModal();
        return;
      case 'aiReportManager.submitReport':
        if (window.aiReportManager) window.aiReportManager.submitReport();
        return;
      case 'reviewsManager.fetchReviews':
        if (window.reviewsManager) window.reviewsManager.fetchReviews(parseBool(arg));
        return;
      case 'reviewsManager.openSubmitModal':
        if (window.reviewsManager) window.reviewsManager.openSubmitModal();
        return;
      case 'reviewsManager.closeSubmitModal':
        if (window.reviewsManager) window.reviewsManager.closeSubmitModal();
        return;
      case 'reviewsManager.setCategoryFilter':
        if (window.reviewsManager) window.reviewsManager.setCategoryFilter(arg);
        return;
      case 'reviewsManager.setSubmitRating':
        if (window.reviewsManager) window.reviewsManager.setSubmitRating(parseInt(arg, 10));
        return;
      case 'reviewsManager.submitReview':
        if (window.reviewsManager) window.reviewsManager.submitReview();
        return;

      // Desktop / Offline / Playlist staging
      case 'dtunesCheckConnection':
        if (window.dtunesCheckConnection) window.dtunesCheckConnection();
        return;
      case 'dtunesPlayAllDownloaded':
        if (window.dtunesPlayAllDownloaded) window.dtunesPlayAllDownloaded(parseBool(arg));
        return;
      case 'stageSongForPlaylist':
        if (window.stageSongForPlaylist) window.stageSongForPlaylist(arg);
        return;
    }
  }

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var el = target.closest('[data-action]');
    if (!el) return;
    runClickAction(el, event);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    var target = event.target;
    if (!target || !target.closest) return;
    var tag = target.tagName;
    if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    var el = target.closest('[role="button"][data-action]');
    if (!el || el !== target) return;
    event.preventDefault();
    runClickAction(el, event);
  });

  document.addEventListener('dblclick', function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var el = target.closest('[data-dblclick-action]');
    if (!el) return;
    var action = el.getAttribute('data-dblclick-action');
    if (action === 'stop') {
      event.stopPropagation();
    } else if (action === 'player.toggleLike') {
      player.toggleLike();
    } else if (action === 'player.likeSong') {
      var id = el.getAttribute('data-dblclick-arg');
      if (id) player.likeSong(id);
    }
  });

  document.addEventListener('input', function (event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var action = target.getAttribute('data-input-action');
    if (!action) return;
    if (action === 'player.setVolume') {
      player.setVolume(target.value);
    } else if (action === 'ui.filterLibraryContent') {
      ui.filterLibraryContent(target.value);
    } else if (action === 'ui.updateEqualizer') {
      ui.updateEqualizer(target.getAttribute('data-arg'), target.value);
    }
  });

  document.addEventListener('change', function (event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var action = target.getAttribute('data-change-action');
    if (action === 'ui.updateSettings') {
      ui.updateSettings(target.getAttribute('data-arg'), target.value);
    } else if (action === 'ytMusicImporter.toggleLikedMusic') {
      if (window.ytMusicImporter && typeof window.ytMusicImporter.toggleLikedMusic === 'function') {
        window.ytMusicImporter.toggleLikedMusic(Boolean(target.checked));
      }
    } else if (action === 'ytMusicImporter.toggleIncludeNonMusicLikes') {
      if (window.ytMusicImporter && typeof window.ytMusicImporter.toggleIncludeNonMusicLikes === 'function') {
        window.ytMusicImporter.toggleIncludeNonMusicLikes(Boolean(target.checked));
      }
    } else if (action === 'ytMusicImporter.toggleSubscriptions') {
      if (window.ytMusicImporter && typeof window.ytMusicImporter.toggleSubscriptions === 'function') {
        window.ytMusicImporter.toggleSubscriptions(Boolean(target.checked));
      }
    } else if (action === 'ytMusicImporter.togglePlaylist') {
      if (window.ytMusicImporter && typeof window.ytMusicImporter.togglePlaylist === 'function') {
        window.ytMusicImporter.togglePlaylist(target.dataset ? target.dataset.playlistId : target.getAttribute('data-playlist-id'), Boolean(target.checked));
      }
    }
  });

  // Capture-phase image load/error handlers (replaces inline onload/onerror attributes)
  document.addEventListener('load', function (event) {
    var img = event.target;
    if (!img || img.tagName !== 'IMG') return;
    if (img.classList && img.classList.contains('reveal-blur-img')) {
      img.classList.add('revealed');
      if (img.getAttribute('data-reveal-card') === '1') {
        var card = img.closest('.scroll-card');
        if (card) {
          card.querySelectorAll('.reveal-text').forEach(function (el) {
            el.classList.add('revealed');
          });
        }
      }
    }
  }, true);

  document.addEventListener('error', function (event) {
    var img = event.target;
    if (!img || img.tagName !== 'IMG') return;
    if (img.getAttribute('data-remove-on-error') === '1') {
      img.remove();
      return;
    }
    if (img.getAttribute('data-avatar-fallback') === '1') {
      if (img.dataset.fallbackApplied === '1') return;
      img.dataset.fallbackApplied = '1';
      if (window.ui && typeof window.ui.avatarFallback === 'function') {
        img.src = window.ui.avatarFallback();
      }
      return;
    }
    var fallback = img.getAttribute('data-fallback-src');
    if (fallback && img.dataset.fallbackApplied !== '1') {
      img.dataset.fallbackApplied = '1';
      img.src = fallback;
    }
  }, true);

  function applyDataStylesToElement(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    var bg = el.getAttribute('data-bg');
    if (typeof bg === 'string') {
      var trimmedBg = bg.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(trimmedBg)) {
        el.style.backgroundColor = trimmedBg.toLowerCase();
      }
    }
    var width = el.getAttribute('data-width');
    if (width) el.style.width = width;
    var shape = el.getAttribute('data-pl-shape');
    if (shape) {
      if (shape === 'SmoothRect') {
        var r = el.getAttribute('data-pl-corner') || '10';
        el.style.borderRadius = r + 'px';
      } else if (shape === 'RotatedPill') {
        el.style.borderRadius = '999px';
        el.style.transform = 'rotate(45deg) scale(0.85)';
      } else if (shape === 'Star') {
        el.style.clipPath = 'polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)';
        el.style.borderRadius = '0';
      } else {
        el.style.borderRadius = '9999px';
      }
    }
  }

  function hydrateDataStyles(root) {
    if (!root || root.nodeType !== 1) return;
    applyDataStylesToElement(root);
    if (root.querySelectorAll) {
      root.querySelectorAll('[data-bg],[data-width],[data-pl-shape]').forEach(applyDataStylesToElement);
    }
  }

  function initStaticBindings() {
    if (document.body) {
      hydrateDataStyles(document.body);
      if (typeof MutationObserver === 'function' && !document.body.dataset.cspStyleObserver) {
        document.body.dataset.cspStyleObserver = '1';
        var observer = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i++) {
            var added = mutations[i].addedNodes;
            for (var j = 0; j < added.length; j++) {
              if (added[j].nodeType === 1) hydrateDataStyles(added[j]);
            }
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }
    }

    var fsSeek = document.getElementById('fs-seek-bar-container');
    if (fsSeek && !fsSeek.dataset.cspSeekBound) {
      fsSeek.dataset.cspSeekBound = '1';
      fsSeek.addEventListener('mousemove', function (e) {
        if (typeof ui !== 'undefined' && ui.handleFullscreenSeekHover) {
          ui.handleFullscreenSeekHover(e);
        }
      });
      fsSeek.addEventListener('mouseleave', function () {
        if (typeof ui !== 'undefined' && ui.handleFullscreenSeekLeave) {
          ui.handleFullscreenSeekLeave();
        }
      });
    }

    // Wrapped 2026 seasonal banner visibility & dismiss (guest-gated; auth transitions handled by aiHome.syncHomeLayoutForAuth)
    try {
      var banner = document.getElementById('wrapped-2026-banner');
      if (banner) {
        var params = new URLSearchParams(window.location.search || '');
        var forceShow = params.get('wrapped') === '1' || localStorage.getItem('dtunes_force_wrapped') === 'true';
        if (forceShow) {
          banner.classList.remove('hidden');
        }
        var dismissBtn = document.getElementById('wrapped-2026-dismiss');
        if (dismissBtn && !dismissBtn.dataset.cspBound) {
          dismissBtn.dataset.cspBound = '1';
          dismissBtn.addEventListener('click', function () {
            banner.classList.add('hidden');
            try { localStorage.setItem('dtunes_wrapped_2026_dismissed', 'true'); } catch (_) {}
          });
        }
      }
    } catch (_) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initStaticBindings);
  } else {
    initStaticBindings();
  }
})();

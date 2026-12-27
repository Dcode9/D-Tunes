#pragma once

#include "UiUi/Menus/ContextMenuConfiguration/ContextMenuConfiguration.h"
#include "UiUi/Menus/Menu/Menu.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>

namespace dtunes::ui {

// Navigation and modal callbacks passed to context menu builders so components stay decoupled from views/modals.
struct ContextMenuHandlers {
    std::function<void(const Track &track)> onOpenPlaylistSelector;
    std::function<void(const std::string &albumId)> onGoToAlbum;
    std::function<void(const std::string &artistId, const std::string &artistName)> onGoToArtist;
    std::function<void(const std::string &contextId, const std::string &label)> onReportAiIssue;
    std::function<void(const PlaylistSummary &playlist)> onEditPlaylist;
    std::function<void(const PlaylistSummary &playlist)> onConfirmDeletePlaylist;
    std::function<void(const MixCard &mix)> onOpenMixFeedback;
    std::function<void(const Track &track)> onRemoveFromCurrentPlaylist;
    std::function<void(const Track &track)> onRemoveFromQueue;
};

// Builders for native uiui::Menu / uiui::ContextMenuConfiguration across songs, playlists, mixes, and albums.
namespace ContextMenus {

std::shared_ptr<uiui::Menu> buildSongMenu(
    const Track &track,
    const ContextMenuHandlers &handlers = {},
    bool includeRemoveFromPlaylist = false,
    bool includeRemoveFromQueue = false
);

std::shared_ptr<uiui::ContextMenuConfiguration> buildSongConfiguration(
    const Track &track,
    const ContextMenuHandlers &handlers = {},
    bool includeRemoveFromPlaylist = false,
    bool includeRemoveFromQueue = false
);

std::shared_ptr<uiui::Menu> buildPlaylistMenu(
    const PlaylistSummary &playlist,
    const ContextMenuHandlers &handlers = {}
);

std::shared_ptr<uiui::ContextMenuConfiguration> buildPlaylistConfiguration(
    const PlaylistSummary &playlist,
    const ContextMenuHandlers &handlers = {}
);

std::shared_ptr<uiui::Menu> buildMixMenu(
    const MixCard &mix,
    const ContextMenuHandlers &handlers = {}
);

std::shared_ptr<uiui::ContextMenuConfiguration> buildMixConfiguration(
    const MixCard &mix,
    const ContextMenuHandlers &handlers = {}
);

std::shared_ptr<uiui::Menu> buildAlbumMenu(
    const AlbumSummary &album,
    const ContextMenuHandlers &handlers = {}
);

std::shared_ptr<uiui::ContextMenuConfiguration> buildAlbumConfiguration(
    const AlbumSummary &album,
    const ContextMenuHandlers &handlers = {}
);

} // namespace ContextMenus

} // namespace dtunes::ui

#pragma once

#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/BarButtonItem/BarButtonItem.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "components/ContextMenus.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>

namespace dtunes::ui {

// Library tab: Summary counts header, 2x2 Action Card Grid (Create Playlist, Vibe Mix, Spotify Import,
// YouTube Music Import), horizontally scrollable 6-pill filter strip (NOT a crammed SegmentedControl),
// inline filter InputOverlay, and active tab list/grid.
class LibraryViewController : public uiui::ViewController {
    public:
    struct Handlers {
        std::function<void()> onOpenCreatePlaylist;
        std::function<void(const PlaylistSummary &playlist)> onOpenEditPlaylist;
        std::function<void(const PlaylistSummary &playlist)> onConfirmDeletePlaylist;
        std::function<void()> onOpenVibeMix;
        std::function<void()> onOpenSpotifyImport;
        std::function<void()> onOpenYouTubeMusicImport;
        std::function<void(const std::string &playlistName)> onOpenPlaylist;
        std::function<void(const std::string &albumId)> onOpenAlbum;
        std::function<void(const std::string &artistId, const std::string &artistName)> onOpenArtist;
        std::function<void(const Track &track)> onOpenPlaylistSelector;
        std::function<void(const std::string &contextId, const std::string &label)> onReportAiIssue;
    };

    LibraryViewController();
    ~LibraryViewController() override;

    void setHandlers(Handlers handlers) {
        handlers_ = std::move(handlers);
    }

    void selectTab(LibraryTab tab);

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;

    void setupNavigationBar();
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);
    void syncFilterOverlay(bool visible);
    ContextMenuHandlers menuHandlers() const;

    Handlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    LibraryTab activeTab_ = LibraryTab::Playlists;
    std::string filterText_;
    bool viewVisible_ = false;

    std::shared_ptr<uiui::BarButtonItem> addButtonItem_;
    std::shared_ptr<uiui::VisualEffectView> filterPill_;
    std::shared_ptr<uiui::View> filterAnchor_;
    std::shared_ptr<uiui::Button> clearFilterButton_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
};

} // namespace dtunes::ui

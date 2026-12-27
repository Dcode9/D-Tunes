#pragma once

#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/ActivityIndicatorView/ActivityIndicatorView.h"
#include "UiUi/Views/BarButtonItem/BarButtonItem.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "UiUi/Views/SegmentedControl/SegmentedControl.h"
#include "components/ContextMenus.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>

namespace dtunes::ui {

struct DetailHandlers {
    std::function<void(const PlaylistSummary &playlist)> onEditPlaylist;
    std::function<void(const PlaylistSummary &playlist)> onConfirmDeletePlaylist;
    std::function<void(const std::string &albumId)> onOpenAlbum;
    std::function<void(const std::string &artistId, const std::string &artistName)> onOpenArtist;
    std::function<void(const Track &track)> onOpenPlaylistSelector;
    std::function<void(const std::string &contextId, const std::string &label)> onReportAiIssue;
    std::function<void()> onOpenReviewSubmit;
};

// ============================================================================
// Playlist Detail (pushed inside NavigationController)
// ============================================================================
class PlaylistDetailViewController : public uiui::ViewController {
    public:
    explicit PlaylistDetailViewController(std::string playlistName);
    ~PlaylistDetailViewController() override;

    void setHandlers(DetailHandlers handlers) {
        handlers_ = std::move(handlers);
    }

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);

    std::string playlistName_;
    DetailHandlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::BarButtonItem> moreItem_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
};

// ============================================================================
// Album Detail (pushed inside NavigationController)
// ============================================================================
class AlbumDetailViewController : public uiui::ViewController {
    public:
    explicit AlbumDetailViewController(std::string albumId);
    ~AlbumDetailViewController() override;

    void setHandlers(DetailHandlers handlers) {
        handlers_ = std::move(handlers);
    }

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);

    std::string albumId_;
    DetailHandlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::BarButtonItem> moreItem_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
};

// ============================================================================
// Artist Detail (pushed inside NavigationController)
// ============================================================================
class ArtistDetailViewController : public uiui::ViewController {
    public:
    ArtistDetailViewController(std::string artistId, std::string artistName);
    ~ArtistDetailViewController() override;

    void setHandlers(DetailHandlers handlers) {
        handlers_ = std::move(handlers);
    }

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);

    std::string artistId_;
    std::string artistName_;
    DetailHandlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
};

// ============================================================================
// Listening Stats View (pushed from Settings)
// 2x2 metric summary cards + Top Artists progress bars + Top Tracks + recent daily activity
// ============================================================================
class StatsViewController : public uiui::ViewController {
    public:
    StatsViewController();
    ~StatsViewController() override;

    void setHandlers(DetailHandlers handlers) {
        handlers_ = std::move(handlers);
    }

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);

    DetailHandlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
};

// ============================================================================
// Reviews View (dev-only via AppState::auth.isAuthorizedDev, pushed from Settings)
// ============================================================================
class ReviewsViewController : public uiui::ViewController {
    public:
    ReviewsViewController();
    ~ReviewsViewController() override;

    void setHandlers(DetailHandlers handlers) {
        handlers_ = std::move(handlers);
    }

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);

    DetailHandlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::BarButtonItem> addItem_;
    std::shared_ptr<uiui::SegmentedControl> filterSegment_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
};

} // namespace dtunes::ui

#pragma once

#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/BarButtonItem/BarButtonItem.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "components/ContextMenus.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>

namespace dtunes::ui {

// Home tab: Wrapped 2026 native card, AI Hub sign-in / Daily Mixes horizontal shelf,
// Trending Right Now horizontal shelf, and Recently Played horizontal shelf.
class HomeViewController : public uiui::ViewController {
    public:
    struct Handlers {
        std::function<void()> onOpenWrapped;
        std::function<void()> onOpenProfile;
        std::function<void()> onOpenSleepTimer;
        std::function<void()> onOpenVibeMix;
        std::function<void(const MixCard &mix)> onOpenMixFeedback;
        std::function<void(const std::string &playlistName)> onOpenPlaylist;
        std::function<void(const std::string &albumId)> onOpenAlbum;
        std::function<void(const std::string &artistId, const std::string &artistName)> onOpenArtist;
        std::function<void(const Track &track)> onOpenPlaylistSelector;
        std::function<void(const std::string &contextId, const std::string &label)> onReportAiIssue;
    };

    HomeViewController();
    ~HomeViewController() override;

    void setHandlers(Handlers handlers) {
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

    void setupNavigationBar();
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);
    ContextMenuHandlers menuHandlers() const;

    Handlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::BarButtonItem> refreshItem_;
    std::shared_ptr<uiui::BarButtonItem> timerItem_;
    std::shared_ptr<uiui::BarButtonItem> accountItem_;
};

} // namespace dtunes::ui

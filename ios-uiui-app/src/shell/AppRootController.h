#pragma once

#include "UiUi/Application/WindowScene.h"
#include "UiUi/Controllers/NavigationController/NavigationController.h"
#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/TabBar/TabBar.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "components/MiniPlayerView.h"
#include "components/ToastHud.h"
#include "core/AppState.h"
#include <array>
#include <memory>
#include <string>
#include <string_view>

namespace dtunes::ui {

class HomeViewController;
class SearchViewController;
class LibraryViewController;
class SettingsViewController;
class NowPlayingSheetController;

enum class RootTab : size_t {
    Home = 0,
    Search = 1,
    Library = 2,
    Settings = 3,
};

// Persistent root shell for DTunesIosWeb:
// - 4-tab floating uiui::TabBar (Home, Search, Library, Settings), each owning a NavigationController
// - Floating collapsed MiniPlayerView glass capsule positioned 8pt above the TabBar platter
// - Shared GlassContainerEffect grouping option & pass-through ToastHudWindow
// - Centralized sheet & AlertController::Style::Alert presenter (never ActionSheet)
class AppRootController : public uiui::ViewController, public uiui::TabBarDelegate {
    public:
    static constexpr size_t kTabCount = 4;
    static constexpr double kTabBarHeight = 62.0;
    static constexpr double kSideInset = 21.0;
    static constexpr double kMiniPlayerGap = 8.0;

    AppRootController();
    ~AppRootController() override;

    // Called by main.cpp once CanvasHost creates the WindowScene so ToastHudWindow can attach.
    void attachWindowScene(const std::shared_ptr<uiui::WindowScene> &scene);

    void selectTab(RootTab tab, bool animated = false);
    RootTab selectedTab() const {
        return selectedTab_;
    }

    // Handles routes pushed from JS via extern "C" dtunes_uiui_open_route.
    void openRoute(std::string_view route);

    // Centralized sheet & detail navigation helpers wired into all child controllers.
    void presentNowPlaying(NowPlayingTab initialTab = NowPlayingTab::Playing);
    void presentEqualizer();
    void presentVibeMix();
    void presentSleepTimer();
    void presentQualityPicker();
    void presentProfileEdit();
    void presentChangelog();
    void presentAiReport(const std::string &contextId = {}, const std::string &contextLabel = {});
    void presentReviewSubmit();
    void presentMixFeedback(const MixCard &mix);
    void presentPlaylistCreator(std::optional<Track> initialTrack = std::nullopt);
    void presentPlaylistEditor(const PlaylistSummary &playlist);
    void presentPlaylistSelector(const Track &track);
    void presentSpotifyImport();
    void presentYouTubeMusicImport();

    void pushPlaylistDetail(const std::string &playlistName);
    void pushAlbumDetail(const std::string &albumId);
    void pushArtistDetail(const std::string &artistId, const std::string &artistName);
    void pushStats();
    void pushReviews();

    void confirmDeletePlaylist(const PlaylistSummary &playlist);
    void confirmClearDownloads();
    void confirmResetAllData();

    // uiui::TabBarDelegate
    bool shouldSelectItem(uiui::TabBar &tabBar, size_t index) override;
    void didSelectItem(uiui::TabBar &tabBar, size_t index) override;

    uiui::StatusBarStyle preferredStatusBarStyle() const override;

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void setupTabs();
    void wireHandlers();
    void rebuildTabBarItems();
    void updateChromeLayout();
    void updateMiniPlayerVisibility(bool animated);
    void updateChildBottomInsets();
    void applyState(const AppState &state, StateDirty dirty);
    std::shared_ptr<uiui::NavigationController> activeNavigationController() const;
    std::shared_ptr<uiui::ViewController> topPresenter() const;

    AppState::ListenerId stateSub_ = 0;
    RootTab selectedTab_ = RootTab::Home;
    double lastTabItemScale_ = 0.0;
    bool nowPlayingPresented_ = false;

    std::shared_ptr<uiui::View> contentContainer_;
    std::shared_ptr<uiui::VisualEffectView> chromeGlassContainer_;
    std::shared_ptr<MiniPlayerView> miniPlayer_;
    std::shared_ptr<uiui::TabBar> tabBar_;
    std::shared_ptr<ToastHudWindow> toastWindow_;

    std::shared_ptr<HomeViewController> homeVC_;
    std::shared_ptr<SearchViewController> searchVC_;
    std::shared_ptr<LibraryViewController> libraryVC_;
    std::shared_ptr<SettingsViewController> settingsVC_;
    std::array<std::shared_ptr<uiui::NavigationController>, kTabCount> navControllers_{};
    std::weak_ptr<NowPlayingSheetController> activeNowPlaying_;
    std::weak_ptr<uiui::WindowScene> windowScene_;
};

} // namespace dtunes::ui

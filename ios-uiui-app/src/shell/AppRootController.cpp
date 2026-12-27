#include "shell/AppRootController.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Controllers/AlertController/AlertController.h"
#include "UiUi/VisualEffects/GlassContainerEffect.h"
#include "core/Icons.h"
#include "core/InputOverlay.h"
#include "core/JsBridge.h"
#include "modals/EqualizerSheetController.h"
#include "modals/InfoModals.h"
#include "modals/LibraryModals.h"
#include "modals/NowPlayingSheetController.h"
#include "modals/VibeMixSheetController.h"
#include "views/DetailViewControllers.h"
#include "views/HomeViewController.h"
#include "views/LibraryViewController.h"
#include "views/SearchViewController.h"
#include "views/SettingsViewController.h"
#include <algorithm>
#include <cctype>
#include <cmath>
#include <string>

namespace dtunes::ui {

namespace {
constexpr double kWideLayoutBreakpoint = 700.0;
constexpr double kMaxContentWidth = 1280.0;
constexpr double kMaxMiniPlayerWideWidth = 460.0;
constexpr double kKeyboardHideChromeThreshold = 40.0;

uint64_t gLastToastSeq = 0;

int hexDigit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

std::string urlDecode(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    for (size_t i = 0; i < input.size(); ++i) {
        if (input[i] == '%' && i + 2 < input.size()) {
            const int hi = hexDigit(input[i + 1]);
            const int lo = hexDigit(input[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
        }
        out.push_back(input[i] == '+' ? ' ' : input[i]);
    }
    return out;
}

uiui::UserInterfaceStyle toUiUiStyle(AppearanceMode mode) {
    switch (mode) {
        case AppearanceMode::Light:
            return uiui::UserInterfaceStyle::Light;
        case AppearanceMode::Dark:
            return uiui::UserInterfaceStyle::Dark;
        case AppearanceMode::System:
        default:
            return uiui::UserInterfaceStyle::Unspecified;
    }
}

std::string_view statusBarStyleName(AppearanceMode mode) {
    switch (mode) {
        case AppearanceMode::Light:
            return "light";
        case AppearanceMode::Dark:
            return "dark";
        case AppearanceMode::System:
        default:
            return "default";
    }
}
} // namespace

AppRootController::AppRootController() = default;

AppRootController::~AppRootController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    setOpenRouteHandler({});
}

void AppRootController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemBackground());
    setView(root);
}

void AppRootController::viewDidLoad() {
    ViewController::viewDidLoad();

    auto root = view();
    root->setBackgroundColor(uiui::Color::systemBackground());

    contentContainer_ = std::make_shared<uiui::View>();
    contentContainer_->setBackgroundColor(uiui::Color::systemBackground());
    root->addSubview(contentContainer_);

    // Shared GlassContainerEffect hosts floating glass accessories (MiniPlayerView) above TabBar.
    chromeGlassContainer_ = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassContainerEffect::effectWithSpacing(kMiniPlayerGap)
    );
    chromeGlassContainer_->setBackgroundColor(uiui::Color::clear());
    chromeGlassContainer_->setHidden(true);
    root->addSubview(chromeGlassContainer_);

    miniPlayer_ = std::make_shared<MiniPlayerView>();
    miniPlayer_->setHidden(true);
    miniPlayer_->setAlpha(0.0);
    chromeGlassContainer_->contentView()->addSubview(miniPlayer_);

    tabBar_ = std::make_shared<uiui::TabBar>();
    root->addSubview(tabBar_);

    setupTabs();
    rebuildTabBarItems();
    tabBar_->setSelectedIndex(static_cast<size_t>(selectedTab_), false);
    wireHandlers();

    auto selfSharedRoot = std::static_pointer_cast<AppRootController>(shared_from_this());
    auto weakSelf = std::weak_ptr<AppRootController>(selfSharedRoot);
    tabBar_->setDelegate(selfSharedRoot);

    setOpenRouteHandler([weakSelf](std::string_view route) {
        if (auto self = weakSelf.lock()) {
            self->openRoute(route);
        }
    });

    gLastToastSeq = AppState::shared().lastToast.seq;
    stateSub_ = AppState::shared().subscribe(
        StateDirty::Playback | StateDirty::Settings | StateDirty::Environment | StateDirty::Toast,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );

    applyState(AppState::shared(), StateDirty::Playback | StateDirty::Settings | StateDirty::Environment);
    updateChromeLayout();
    updateChildBottomInsets();
}

void AppRootController::attachWindowScene(const std::shared_ptr<uiui::WindowScene> &scene) {
    windowScene_ = scene;
    if (!scene) {
        return;
    }
    if (!toastWindow_) {
        toastWindow_ = std::make_shared<ToastHudWindow>();
    }
    toastWindow_->setOverrideUserInterfaceStyle(toUiUiStyle(AppState::shared().settings.appearance));
    toastWindow_->attachToScene(scene);
    const auto &pendingToast = AppState::shared().lastToast;
    if (pendingToast.seq > gLastToastSeq && !pendingToast.text.empty()) {
        gLastToastSeq = pendingToast.seq;
        toastWindow_->showToast(pendingToast);
    }
}

void AppRootController::setupTabs() {
    homeVC_ = std::make_shared<HomeViewController>();
    homeVC_->setTitle("Home");
    searchVC_ = std::make_shared<SearchViewController>();
    searchVC_->setTitle("Search");
    libraryVC_ = std::make_shared<LibraryViewController>();
    libraryVC_->setTitle("Library");
    settingsVC_ = std::make_shared<SettingsViewController>();
    settingsVC_->setTitle("Settings");

    const std::array<std::shared_ptr<uiui::ViewController>, kTabCount> roots{
        homeVC_, searchVC_, libraryVC_, settingsVC_
    };

    auto selfShared = std::static_pointer_cast<AppRootController>(shared_from_this());
    for (size_t i = 0; i < kTabCount; ++i) {
        auto nav = std::make_shared<uiui::NavigationController>();
        nav->setViewControllers({roots[i]}, false);
        addChild(nav);
        contentContainer_->addSubview(nav->view());
        nav->didMoveToParent(selfShared);
        const bool active = (i == static_cast<size_t>(selectedTab_));
        nav->view()->setHidden(!active);
        if (active) {
            nav->beginAppearanceTransition(true, false);
            nav->endAppearanceTransition();
        }
        navControllers_[i] = std::move(nav);
    }
}

void AppRootController::rebuildTabBarItems() {
    if (!tabBar_) {
        return;
    }
    double scale = traitCollection().displayScale;
    if (scale <= 0.0) {
        scale = 2.0;
    }
    if (std::abs(scale - lastTabItemScale_) < 0.01) {
        return;
    }
    lastTabItemScale_ = scale;

    tabBar_->setItems({
        makeTabBarItem("home", "Home", IconName::House, IconName::HouseFill, scale),
        makeTabBarItem("search", "Search", IconName::MagnifyingGlass, IconName::MagnifyingGlassCircle, scale),
        makeTabBarItem("library", "Library", IconName::SquareStack, IconName::MusicNoteList, scale),
        makeTabBarItem("settings", "Settings", IconName::Gearshape, IconName::GearshapeFill, scale),
    });
}

void AppRootController::wireHandlers() {
    auto weakSelf = std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    );

    miniPlayer_->setOnExpand([weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentNowPlaying(NowPlayingTab::Playing);
        }
    });
    miniPlayer_->setOnPlayPause([] { JsBridge::shared().togglePlay(); });
    miniPlayer_->setOnToggleLike([] {
        const auto &pb = AppState::shared().playback;
        if (pb.hasTrack && !pb.currentTrack.id.empty()) {
            JsBridge::shared().toggleLike(pb.currentTrack.id);
        }
    });
    miniPlayer_->setOnNext([] { JsBridge::shared().next(true); });
    miniPlayer_->setOnPrevious([] { JsBridge::shared().prev(); });

    HomeViewController::Handlers homeHandlers;
    homeHandlers.onOpenWrapped = [] { JsBridge::shared().openExternal("/wrapped"); };
    homeHandlers.onOpenProfile = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->selectTab(RootTab::Settings, false);
        }
    };
    homeHandlers.onOpenSleepTimer = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentSleepTimer();
        }
    };
    homeHandlers.onOpenVibeMix = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentVibeMix();
        }
    };
    homeHandlers.onOpenMixFeedback = [weakSelf](const MixCard &mix) {
        if (auto self = weakSelf.lock()) {
            self->presentMixFeedback(mix);
        }
    };
    homeHandlers.onOpenPlaylist = [weakSelf](const std::string &name) {
        if (auto self = weakSelf.lock()) {
            self->pushPlaylistDetail(name);
        }
    };
    homeHandlers.onOpenAlbum = [weakSelf](const std::string &albumId) {
        if (auto self = weakSelf.lock()) {
            self->pushAlbumDetail(albumId);
        }
    };
    homeHandlers.onOpenArtist = [weakSelf](const std::string &artistId, const std::string &artistName) {
        if (auto self = weakSelf.lock()) {
            self->pushArtistDetail(artistId, artistName);
        }
    };
    homeHandlers.onOpenPlaylistSelector = [weakSelf](const Track &track) {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistSelector(track);
        }
    };
    homeHandlers.onReportAiIssue = [weakSelf](const std::string &id, const std::string &label) {
        if (auto self = weakSelf.lock()) {
            self->presentAiReport(id, label);
        }
    };
    homeVC_->setHandlers(std::move(homeHandlers));

    SearchViewController::Handlers searchHandlers;
    searchHandlers.onOpenAlbum = [weakSelf](const std::string &albumId) {
        if (auto self = weakSelf.lock()) {
            self->pushAlbumDetail(albumId);
        }
    };
    searchHandlers.onOpenArtist = [weakSelf](const std::string &artistId, const std::string &artistName) {
        if (auto self = weakSelf.lock()) {
            self->pushArtistDetail(artistId, artistName);
        }
    };
    searchHandlers.onOpenPlaylistSelector = [weakSelf](const Track &track) {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistSelector(track);
        }
    };
    searchHandlers.onReportAiIssue = [weakSelf](const std::string &id, const std::string &label) {
        if (auto self = weakSelf.lock()) {
            self->presentAiReport(id, label);
        }
    };
    searchVC_->setHandlers(std::move(searchHandlers));

    LibraryViewController::Handlers libHandlers;
    libHandlers.onOpenCreatePlaylist = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistCreator(std::nullopt);
        }
    };
    libHandlers.onOpenEditPlaylist = [weakSelf](const PlaylistSummary &pl) {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistEditor(pl);
        }
    };
    libHandlers.onConfirmDeletePlaylist = [weakSelf](const PlaylistSummary &pl) {
        if (auto self = weakSelf.lock()) {
            self->confirmDeletePlaylist(pl);
        }
    };
    libHandlers.onOpenVibeMix = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentVibeMix();
        }
    };
    libHandlers.onOpenSpotifyImport = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentSpotifyImport();
        }
    };
    libHandlers.onOpenYouTubeMusicImport = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentYouTubeMusicImport();
        }
    };
    libHandlers.onOpenPlaylist = [weakSelf](const std::string &name) {
        if (auto self = weakSelf.lock()) {
            self->pushPlaylistDetail(name);
        }
    };
    libHandlers.onOpenAlbum = [weakSelf](const std::string &albumId) {
        if (auto self = weakSelf.lock()) {
            self->pushAlbumDetail(albumId);
        }
    };
    libHandlers.onOpenArtist = [weakSelf](const std::string &artistId, const std::string &artistName) {
        if (auto self = weakSelf.lock()) {
            self->pushArtistDetail(artistId, artistName);
        }
    };
    libHandlers.onOpenPlaylistSelector = [weakSelf](const Track &track) {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistSelector(track);
        }
    };
    libHandlers.onReportAiIssue = [weakSelf](const std::string &id, const std::string &label) {
        if (auto self = weakSelf.lock()) {
            self->presentAiReport(id, label);
        }
    };
    libraryVC_->setHandlers(std::move(libHandlers));

    SettingsViewController::Handlers settingsHandlers;
    settingsHandlers.onOpenProfileEdit = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentProfileEdit();
        }
    };
    settingsHandlers.onOpenQualityPicker = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentQualityPicker();
        }
    };
    settingsHandlers.onOpenEqualizer = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentEqualizer();
        }
    };
    settingsHandlers.onOpenSleepTimer = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentSleepTimer();
        }
    };
    settingsHandlers.onOpenStats = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->pushStats();
        }
    };
    settingsHandlers.onOpenReviews = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->pushReviews();
        }
    };
    settingsHandlers.onOpenChangelog = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentChangelog();
        }
    };
    settingsHandlers.onOpenReviewSubmit = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentReviewSubmit();
        }
    };
    settingsHandlers.onOpenAiReport = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentAiReport({}, "Settings");
        }
    };
    settingsHandlers.onConfirmClearDownloads = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->confirmClearDownloads();
        }
    };
    settingsHandlers.onConfirmResetAllData = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->confirmResetAllData();
        }
    };
    settingsVC_->setHandlers(std::move(settingsHandlers));
}

bool AppRootController::shouldSelectItem(uiui::TabBar &, size_t index) {
    return index < kTabCount;
}

void AppRootController::didSelectItem(uiui::TabBar &, size_t index) {
    if (index >= kTabCount) {
        return;
    }
    const auto target = static_cast<RootTab>(index);
    if (target == selectedTab_) {
        // Native iOS behavior: re-tapping active tab pops to root of its navigation stack.
        if (auto nav = activeNavigationController(); nav && nav->viewControllers().size() > 1) {
            nav->popToRootViewController(true);
        }
        return;
    }
    selectTab(target, false);
}

void AppRootController::selectTab(RootTab tab, bool animated) {
    const size_t newIndex = static_cast<size_t>(tab);
    if (newIndex >= kTabCount) {
        return;
    }

    if (tabBar_ && tabBar_->selectedIndex().value_or(kTabCount) != newIndex) {
        tabBar_->setSelectedIndex(newIndex, animated);
    }

    const size_t oldIndex = static_cast<size_t>(selectedTab_);
    if (oldIndex == newIndex && navControllers_[newIndex] && !navControllers_[newIndex]->view()->isHidden()) {
        return;
    }

    InputOverlayManager::shared().hideAll();

    auto oldNav = navControllers_[oldIndex];
    auto newNav = navControllers_[newIndex];
    selectedTab_ = tab;

    if (oldNav && oldIndex != newIndex) {
        oldNav->beginAppearanceTransition(false, animated);
        oldNav->view()->setHidden(true);
        oldNav->endAppearanceTransition();
    }
    if (newNav) {
        newNav->view()->setHidden(false);
        newNav->beginAppearanceTransition(true, animated);
        newNav->endAppearanceTransition();
    }

    updateChildBottomInsets();
    if (isViewLoaded()) {
        view()->setNeedsLayout();
    }
}

void AppRootController::openRoute(std::string_view rawRoute) {
    std::string route(rawRoute);
    if (const auto qpos = route.find('?'); qpos != std::string::npos) {
        route.resize(qpos);
    }
    if (route.empty() || route == "/" || route == "/home" || route == "home") {
        selectTab(RootTab::Home);
    } else if (route == "/search" || route == "search") {
        selectTab(RootTab::Search);
    } else if (route == "/library" || route == "library") {
        selectTab(RootTab::Library);
    } else if (route == "/settings" || route == "settings" || route == "/profile" || route == "profile") {
        selectTab(RootTab::Settings);
    } else if (route == "/player" || route == "/now-playing" || route == "now-playing") {
        presentNowPlaying(NowPlayingTab::Playing);
    } else if (route == "/lyrics" || route == "lyrics") {
        presentNowPlaying(NowPlayingTab::Lyrics);
    } else if (route == "/queue" || route == "queue") {
        presentNowPlaying(NowPlayingTab::Queue);
    } else if (route == "/equalizer" || route == "/eq" || route == "eq") {
        presentEqualizer();
    } else if (route == "/vibe" || route == "/vibe-mix" || route == "vibe-mix") {
        presentVibeMix();
    } else if (route == "/timer" || route == "/sleep-timer" || route == "sleep-timer") {
        presentSleepTimer();
    } else if (route == "/stats" || route == "stats") {
        selectTab(RootTab::Settings);
        pushStats();
    } else if (route == "/reviews" || route == "reviews") {
        selectTab(RootTab::Settings);
        pushReviews();
    } else if (route == "/changelog" || route == "changelog") {
        presentChangelog();
    } else if (route == "/wrapped" || route == "wrapped") {
        JsBridge::shared().openExternal("/wrapped");
    } else if (route == "/import/spotify") {
        presentSpotifyImport();
    } else if (route == "/import/ytmusic") {
        presentYouTubeMusicImport();
    } else if (route.rfind("/playlist/", 0) == 0) {
        selectTab(RootTab::Library);
        pushPlaylistDetail(urlDecode(std::string_view(route).substr(10)));
    } else if (route.rfind("/album/", 0) == 0) {
        pushAlbumDetail(urlDecode(std::string_view(route).substr(7)));
    } else if (route.rfind("/artist/", 0) == 0) {
        pushArtistDetail(urlDecode(std::string_view(route).substr(8)), {});
    }
}

void AppRootController::presentNowPlaying(NowPlayingTab initialTab) {
    if (auto existing = activeNowPlaying_.lock(); existing && existing->presentingViewController()) {
        existing->selectTab(initialTab, true);
        return;
    }

    auto sheet = std::make_shared<NowPlayingSheetController>();
    sheet->configureSheet();
    sheet->selectTab(initialTab, false);

    auto weakSelf = std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    );
    auto weakSheet = std::weak_ptr<NowPlayingSheetController>(sheet);

    NowPlayingSheetController::Handlers handlers;
    handlers.onOpenEqualizer = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentEqualizer();
        }
    };
    handlers.onOpenSleepTimer = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentSleepTimer();
        }
    };
    handlers.onOpenQualityPicker = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->presentQualityPicker();
        }
    };
    handlers.onOpenPlaylistSelector = [weakSelf](const Track &track) {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistSelector(track);
        }
    };
    handlers.onGoToAlbum = [weakSelf, weakSheet](const std::string &albumId) {
        auto dismissAndPush = [weakSelf, albumId] {
            if (auto self = weakSelf.lock()) {
                self->nowPlayingPresented_ = false;
                self->updateMiniPlayerVisibility(true);
                self->updateChildBottomInsets();
                self->pushAlbumDetail(albumId);
            }
        };
        if (auto np = weakSheet.lock(); np && np->presentingViewController()) {
            np->dismiss(true, [dismissAndPush](bool) { dismissAndPush(); });
        } else {
            dismissAndPush();
        }
    };
    handlers.onGoToArtist = [weakSelf, weakSheet](const std::string &artistId, const std::string &artistName) {
        auto dismissAndPush = [weakSelf, artistId, artistName] {
            if (auto self = weakSelf.lock()) {
                self->nowPlayingPresented_ = false;
                self->updateMiniPlayerVisibility(true);
                self->updateChildBottomInsets();
                self->pushArtistDetail(artistId, artistName);
            }
        };
        if (auto np = weakSheet.lock(); np && np->presentingViewController()) {
            np->dismiss(true, [dismissAndPush](bool) { dismissAndPush(); });
        } else {
            dismissAndPush();
        }
    };
    handlers.onReportAiIssue = [weakSelf](const std::string &id, const std::string &label) {
        if (auto self = weakSelf.lock()) {
            self->presentAiReport(id, label);
        }
    };
    sheet->setHandlers(std::move(handlers));

    InputOverlayManager::shared().hideAll();
    activeNowPlaying_ = sheet;
    nowPlayingPresented_ = true;
    updateMiniPlayerVisibility(true);
    updateChildBottomInsets();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentEqualizer() {
    auto sheet = std::make_shared<EqualizerSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentVibeMix() {
    auto sheet = std::make_shared<VibeMixSheetController>();
    sheet->configureSheet();
    auto weakSelf = std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    );
    sheet->setOnMixGenerated([weakSelf](const PlaylistSummary &pl) {
        if (auto self = weakSelf.lock(); self && !pl.name.empty()) {
            self->selectTab(RootTab::Library, false);
            self->pushPlaylistDetail(pl.name);
        }
    });
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentSleepTimer() {
    auto sheet = std::make_shared<SleepTimerSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentQualityPicker() {
    auto sheet = std::make_shared<AudioQualitySheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentProfileEdit() {
    auto sheet = std::make_shared<ProfileEditSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentChangelog() {
    auto sheet = std::make_shared<ChangelogSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentAiReport(const std::string &contextId, const std::string &contextLabel) {
    auto sheet = std::make_shared<AiReportSheetController>(contextId, contextLabel);
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentReviewSubmit() {
    auto sheet = std::make_shared<ReviewSubmitSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentMixFeedback(const MixCard &mix) {
    auto sheet = std::make_shared<MixFeedbackSheetController>(mix);
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentPlaylistCreator(std::optional<Track> initialTrack) {
    PlaylistSummary existing;
    auto sheet = std::make_shared<PlaylistEditorSheetController>(
        PlaylistEditorSheetController::Mode::Create, std::move(existing)
    );
    sheet->configureSheet();
    auto weakSelf = std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    );
    sheet->setOnSaved([weakSelf, initialTrack](const std::string &name) {
        if (initialTrack.has_value() && !name.empty()) {
            JsBridge::shared().addSongToPlaylist(name, *initialTrack);
        }
        if (auto self = weakSelf.lock(); self && !name.empty()) {
            self->selectTab(RootTab::Library, false);
            self->pushPlaylistDetail(name);
        }
    });
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentPlaylistEditor(const PlaylistSummary &playlist) {
    auto sheet = std::make_shared<PlaylistEditorSheetController>(
        PlaylistEditorSheetController::Mode::Edit, playlist
    );
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentPlaylistSelector(const Track &track) {
    auto sheet = std::make_shared<PlaylistSelectorSheetController>(track);
    sheet->configureSheet();
    auto weakSelf = std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    );
    sheet->setOnCreateNewPlaylist([weakSelf](const Track &selectedTrack) {
        if (auto self = weakSelf.lock()) {
            self->presentPlaylistCreator(selectedTrack);
        }
    });
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentSpotifyImport() {
    auto sheet = std::make_shared<SpotifyImportSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

void AppRootController::presentYouTubeMusicImport() {
    auto sheet = std::make_shared<YouTubeMusicImportSheetController>();
    sheet->configureSheet();
    InputOverlayManager::shared().hideAll();
    topPresenter()->present(sheet, true);
}

namespace {
DetailHandlers makeDetailHandlers(const std::weak_ptr<AppRootController> &weakSelf) {
    DetailHandlers handlers;
    handlers.onEditPlaylist = [weakSelf](const PlaylistSummary &pl) {
        if (auto self = weakSelf.lock()) self->presentPlaylistEditor(pl);
    };
    handlers.onConfirmDeletePlaylist = [weakSelf](const PlaylistSummary &pl) {
        if (auto self = weakSelf.lock()) self->confirmDeletePlaylist(pl);
    };
    handlers.onOpenAlbum = [weakSelf](const std::string &albumId) {
        if (auto self = weakSelf.lock()) self->pushAlbumDetail(albumId);
    };
    handlers.onOpenArtist = [weakSelf](const std::string &artistId, const std::string &artistName) {
        if (auto self = weakSelf.lock()) self->pushArtistDetail(artistId, artistName);
    };
    handlers.onOpenPlaylistSelector = [weakSelf](const Track &track) {
        if (auto self = weakSelf.lock()) self->presentPlaylistSelector(track);
    };
    handlers.onReportAiIssue = [weakSelf](const std::string &id, const std::string &label) {
        if (auto self = weakSelf.lock()) self->presentAiReport(id, label);
    };
    handlers.onOpenReviewSubmit = [weakSelf] {
        if (auto self = weakSelf.lock()) self->presentReviewSubmit();
    };
    return handlers;
}
} // namespace

void AppRootController::pushPlaylistDetail(const std::string &playlistName) {
    auto nav = activeNavigationController();
    if (!nav || playlistName.empty()) {
        return;
    }
    auto vc = std::make_shared<PlaylistDetailViewController>(playlistName);
    vc->setTitle(playlistName);
    vc->setHandlers(makeDetailHandlers(std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    )));
    nav->pushViewController(vc, true);
}

void AppRootController::pushAlbumDetail(const std::string &albumId) {
    auto nav = activeNavigationController();
    if (!nav || albumId.empty()) {
        return;
    }
    auto vc = std::make_shared<AlbumDetailViewController>(albumId);
    vc->setTitle("Album");
    vc->setHandlers(makeDetailHandlers(std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    )));
    nav->pushViewController(vc, true);
}

void AppRootController::pushArtistDetail(const std::string &artistId, const std::string &artistName) {
    auto nav = activeNavigationController();
    if (!nav || (artistId.empty() && artistName.empty())) {
        return;
    }
    auto vc = std::make_shared<ArtistDetailViewController>(artistId, artistName);
    vc->setTitle(artistName.empty() ? "Artist" : artistName);
    vc->setHandlers(makeDetailHandlers(std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    )));
    nav->pushViewController(vc, true);
}

void AppRootController::pushStats() {
    auto nav = activeNavigationController();
    if (!nav) {
        return;
    }
    auto vc = std::make_shared<StatsViewController>();
    vc->setTitle("Listening Stats");
    vc->setHandlers(makeDetailHandlers(std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    )));
    nav->pushViewController(vc, true);
}

void AppRootController::pushReviews() {
    auto nav = activeNavigationController();
    if (!nav) {
        return;
    }
    auto vc = std::make_shared<ReviewsViewController>();
    vc->setTitle("Reviews");
    vc->setHandlers(makeDetailHandlers(std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    )));
    nav->pushViewController(vc, true);
}

void AppRootController::confirmDeletePlaylist(const PlaylistSummary &playlist) {
    auto alert = uiui::AlertController::create(
        "Delete Playlist",
        "Delete \"" + playlist.name + "\" from your library? This cannot be undone.",
        uiui::AlertController::Style::Alert
    );
    alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
    auto weakSelf = std::weak_ptr<AppRootController>(
        std::static_pointer_cast<AppRootController>(shared_from_this())
    );
    alert->addAction(uiui::AlertAction::create(
        "Delete",
        uiui::AlertAction::Style::Destructive,
        [name = playlist.name, weakSelf](uiui::AlertAction &) {
            JsBridge::shared().deletePlaylist(name);
            if (auto self = weakSelf.lock()) {
                if (auto nav = self->activeNavigationController(); nav && nav->viewControllers().size() > 1) {
                    nav->popViewController(true);
                }
            }
        }
    ));
    topPresenter()->present(alert, true);
}

void AppRootController::confirmClearDownloads() {
    auto alert = uiui::AlertController::create(
        "Clear Offline Downloads",
        "Remove all downloaded tracks stored on this device?",
        uiui::AlertController::Style::Alert
    );
    alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
    alert->addAction(uiui::AlertAction::create(
        "Clear",
        uiui::AlertAction::Style::Destructive,
        [](uiui::AlertAction &) { JsBridge::shared().clearDownloads(); }
    ));
    topPresenter()->present(alert, true);
}

void AppRootController::confirmResetAllData() {
    auto alert = uiui::AlertController::create(
        "Reset All Data",
        "This clears your cached library, history, preferences, and local settings on this device.",
        uiui::AlertController::Style::Alert
    );
    alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
    alert->addAction(uiui::AlertAction::create(
        "Reset",
        uiui::AlertAction::Style::Destructive,
        [](uiui::AlertAction &) { JsBridge::shared().clearAllData(); }
    ));
    topPresenter()->present(alert, true);
}

uiui::StatusBarStyle AppRootController::preferredStatusBarStyle() const {
    const auto mode = AppState::shared().settings.appearance;
    if (mode == AppearanceMode::Dark) {
        return uiui::StatusBarStyle::LightContent;
    }
    if (mode == AppearanceMode::Light) {
        return uiui::StatusBarStyle::DarkContent;
    }
    return uiui::StatusBarStyle::Default;
}

void AppRootController::applyState(const AppState &state, StateDirty dirty) {
    if (hasDirty(dirty, StateDirty::Playback)) {
        if (miniPlayer_) {
            miniPlayer_->update(state.playback);
        }
        updateMiniPlayerVisibility(true);
        updateChildBottomInsets();
    }

    if (hasDirty(dirty, StateDirty::Settings) || hasDirty(dirty, StateDirty::Environment)) {
        const auto style = toUiUiStyle(state.settings.appearance);
        if (overrideUserInterfaceStyle() != style) {
            setOverrideUserInterfaceStyle(style);
        }
        if (toastWindow_ && toastWindow_->overrideUserInterfaceStyle() != style) {
            toastWindow_->setOverrideUserInterfaceStyle(style);
        }
        setNeedsStatusBarAppearanceUpdate();
        JsBridge::shared().setStatusBarAppearance(statusBarStyleName(state.settings.appearance));

        updateChromeLayout();
        updateMiniPlayerVisibility(false);
        updateChildBottomInsets();
    }

    if (hasDirty(dirty, StateDirty::Toast)) {
        if (state.lastToast.seq > gLastToastSeq && !state.lastToast.text.empty()) {
            gLastToastSeq = state.lastToast.seq;
            if (toastWindow_) {
                toastWindow_->showToast(state.lastToast);
            }
        }
    }
}

void AppRootController::updateChromeLayout() {
    if (!isViewLoaded() || !tabBar_ || !miniPlayer_ || !contentContainer_ || !chromeGlassContainer_) {
        return;
    }

    const auto bounds = view()->bounds();
    const auto size = bounds.size;
    const auto safe = view()->safeAreaInsets();
    const double bottomSafe = std::max(safe.bottom, AppState::shared().env.safeBottomPt);
    const double keyboardInset = AppState::shared().env.keyboardInsetPt;
    const bool keyboardVisible = keyboardInset > kKeyboardHideChromeThreshold;
    const bool isWide = size.width >= kWideLayoutBreakpoint;
    AppState::shared().env.isCompactWidth = !isWide;

    // Keep views centered and readable on large desktop screens while filling seamlessly up to 1280pt.
    const double contentWidth = isWide ? std::min(size.width, kMaxContentWidth) : size.width;
    const double contentX = std::floor((size.width - contentWidth) * 0.5);
    const ipr::Rect contentFrame{contentX, 0.0, contentWidth, size.height};
    contentContainer_->setFrame(contentFrame);
    for (auto &nav : navControllers_) {
        if (nav) {
            nav->view()->setFrame({0.0, 0.0, contentWidth, size.height});
        }
    }

    // Position floating TabBar capsule centered near the bottom safe edge.
    const auto idiom = traitCollection().userInterfaceIdiom;
    const double barBottom = size.height - bottomSafe - (idiom == uiui::UserInterfaceIdiom::Phone ? 0.0 : 8.0);
    double barX = 0.0;
    double barW = size.width;
    if (idiom != uiui::UserInterfaceIdiom::Phone) {
        const auto fitted = tabBar_->sizeThatFits(size);
        const double maxBarW = std::max(0.0, size.width - kSideInset * 2.0);
        barW = std::min(maxBarW, std::max(std::min(240.0, maxBarW), fitted.width));
        barX = std::floor((size.width - barW) * 0.5);
    }
    const double barY = std::max(safe.top, barBottom - kTabBarHeight);
    tabBar_->setFrame({barX, barY, barW, kTabBarHeight});
    tabBar_->setHidden(keyboardVisible);

    // Dock MiniPlayerView cleanly 8pt above the floating TabBar platter, sizing the glass container tightly around it.
    const double maxMiniW = isWide ? kMaxMiniPlayerWideWidth : (size.width - kSideInset * 2.0);
    const double miniW = std::max(180.0, std::min(size.width - kSideInset * 2.0, maxMiniW));
    const double miniX = std::floor((size.width - miniW) * 0.5);
    const double miniY = barY - kMiniPlayerGap - MiniPlayerView::kHeight;
    chromeGlassContainer_->setFrame({miniX, miniY, miniW, MiniPlayerView::kHeight});
    miniPlayer_->resetPanTransform();
    miniPlayer_->setFrame({0.0, 0.0, miniW, MiniPlayerView::kHeight});
}

void AppRootController::updateMiniPlayerVisibility(bool animated) {
    if (!miniPlayer_) {
        return;
    }

    // Detect interactive swipe-down dismissal of NowPlayingSheetController.
    if (nowPlayingPresented_) {
        const auto np = activeNowPlaying_.lock();
        if (!np || !np->presentingViewController()) {
            nowPlayingPresented_ = false;
        }
    }

    const bool keyboardVisible = AppState::shared().env.keyboardInsetPt > kKeyboardHideChromeThreshold;
    const bool shouldShow = AppState::shared().playback.hasTrack && !nowPlayingPresented_ && !keyboardVisible;
    if (shouldShow) {
        const bool wasHidden = miniPlayer_->isHidden();
        if (chromeGlassContainer_) {
            chromeGlassContainer_->setHidden(false);
        }
        miniPlayer_->setHidden(false);
        if (!miniPlayer_->transform().isIdentity()) {
            miniPlayer_->setTransform(ipr::Transform3D::identity);
        }
        if (wasHidden) {
            miniPlayer_->setNeedsLayout();
        }
        if (animated && wasHidden) {
            miniPlayer_->setAlpha(0.0);
            uiui::View::animate(0.24, [mp = miniPlayer_] {
                mp->setAlpha(1.0);
            });
        } else {
            miniPlayer_->setAlpha(1.0);
        }
    } else if (animated && !miniPlayer_->isHidden()) {
        auto mp = miniPlayer_;
        auto container = chromeGlassContainer_;
        if (!mp->transform().isIdentity()) {
            mp->setTransform(ipr::Transform3D::identity);
        }
        uiui::View::animate(
            0.20,
            [mp] {
                mp->setAlpha(0.0);
            },
            [mp,
             container,
             weakSelf = std::weak_ptr<AppRootController>(
                 std::static_pointer_cast<AppRootController>(shared_from_this())
             )](bool) {
                if (auto self = weakSelf.lock()) {
                    const bool stillHidden = !AppState::shared().playback.hasTrack ||
                                             self->nowPlayingPresented_ ||
                                             AppState::shared().env.keyboardInsetPt > kKeyboardHideChromeThreshold;
                    if (stillHidden) {
                        mp->setHidden(true);
                        if (container) {
                            container->setHidden(true);
                        }
                    }
                }
            }
        );
    } else {
        if (!miniPlayer_->transform().isIdentity()) {
            miniPlayer_->setTransform(ipr::Transform3D::identity);
        }
        miniPlayer_->setAlpha(0.0);
        miniPlayer_->setHidden(true);
        if (chromeGlassContainer_) {
            chromeGlassContainer_->setHidden(true);
        }
    }
}

void AppRootController::updateChildBottomInsets() {
    const auto safe = isViewLoaded() ? view()->safeAreaInsets() : uiui::EdgeInsets{};
    const double bottomSafe = std::max(safe.bottom, AppState::shared().env.safeBottomPt);
    const double keyboardInset = AppState::shared().env.keyboardInsetPt;

    double extraBottom = 0.0;
    if (keyboardInset > kKeyboardHideChromeThreshold) {
        extraBottom = std::max(0.0, keyboardInset - bottomSafe) + 8.0;
    } else {
        const double idiomLift = (traitCollection().userInterfaceIdiom == uiui::UserInterfaceIdiom::Phone) ? 0.0 : 8.0;
        extraBottom = kTabBarHeight + idiomLift + 16.0;
        if (AppState::shared().playback.hasTrack && !nowPlayingPresented_) {
            extraBottom += MiniPlayerView::kHeight + kMiniPlayerGap;
        }
    }

    const uiui::EdgeInsets inset{0.0, 0.0, extraBottom, 0.0};
    for (auto &nav : navControllers_) {
        if (nav) {
            nav->setAdditionalSafeAreaInsets(inset);
        }
    }
}

std::shared_ptr<uiui::NavigationController> AppRootController::activeNavigationController() const {
    const size_t idx = static_cast<size_t>(selectedTab_);
    return idx < kTabCount ? navControllers_[idx] : nullptr;
}

std::shared_ptr<uiui::ViewController> AppRootController::topPresenter() const {
    std::shared_ptr<uiui::ViewController> current = std::const_pointer_cast<AppRootController>(
        std::static_pointer_cast<const AppRootController>(shared_from_this())
    );
    while (auto presented = current->presentedViewController()) {
        current = std::move(presented);
    }
    return current;
}

void AppRootController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    updateChromeLayout();
    updateMiniPlayerVisibility(false);
    updateChildBottomInsets();
}

void AppRootController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    updateChromeLayout();
    updateChildBottomInsets();
}

void AppRootController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!tabBar_ || !contentContainer_) {
        return;
    }
    if (previous.displayScale != traitCollection().displayScale) {
        rebuildTabBarItems();
    }
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        if (isViewLoaded()) {
            view()->setBackgroundColor(uiui::Color::systemBackground());
        }
        contentContainer_->setBackgroundColor(uiui::Color::systemBackground());
    }
    updateChromeLayout();
}

} // namespace dtunes::ui

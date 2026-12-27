#pragma once

#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/ActivityIndicatorView/ActivityIndicatorView.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/ScrollView/ScrollView.h"
#include "UiUi/Views/SegmentedControl/SegmentedControl.h"
#include "UiUi/Views/Slider/Slider.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "components/ContextMenus.h"
#include "core/AppState.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace dtunes::ui {

// Expanded Now Playing sheet (Detent::large(), grabber visible, preferredCornerRadius = 38).
// Top SegmentedControl switches between Playing, Queue, History, and Lyrics.
class NowPlayingSheetController : public uiui::ViewController {
    public:
    struct Handlers {
        std::function<void()> onOpenEqualizer;
        std::function<void()> onOpenSleepTimer;
        std::function<void()> onOpenQualityPicker;
        std::function<void(const Track &track)> onOpenPlaylistSelector;
        std::function<void(const std::string &albumId)> onGoToAlbum;
        std::function<void(const std::string &artistId, const std::string &artistName)> onGoToArtist;
        std::function<void(const std::string &contextId, const std::string &label)> onReportAiIssue;
    };

    NowPlayingSheetController();
    ~NowPlayingSheetController() override;

    void setHandlers(Handlers handlers) {
        handlers_ = std::move(handlers);
    }

    void selectTab(NowPlayingTab tab, bool animated = true);
    NowPlayingTab activeTab() const {
        return activeTab_;
    }

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class QueueAdapter;
    class ArtworkCarouselDelegate;

    void buildPlayingPanel();
    void buildQueuePanel();
    void buildLyricsPanel();
    void layoutPanels();
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);
    void updatePlayingControls(const PlaybackState &playback);
    void updateQueueList(const PlaybackState &playback);
    void updateLyricsView(const LyricsState &lyrics, double currentTimeSec);
    void updateSongIntelCard(const Track &track);
    void loadCarouselArtwork(const PlaybackState &playback);
    void handleSegmentChanged();
    void handleSeekChanged(bool commit);
    void toggleEditQueue();
    void toggleSongIntel();
    void openMoreMenu();

    Handlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    NowPlayingTab activeTab_ = NowPlayingTab::Playing;
    bool queueEditing_ = false;
    bool songIntelExpanded_ = false;
    bool isScrubbing_ = false;
    std::string currentTrackId_;
    uint64_t artworkGen_ = 0;
    int activeLyricIndex_ = -1;

    // Top chrome
    std::shared_ptr<uiui::SegmentedControl> modeSegment_;

    // Playing panel
    std::shared_ptr<uiui::ScrollView> playingScrollView_;
    std::shared_ptr<uiui::ScrollView> artworkCarousel_;
    std::shared_ptr<ArtworkCarouselDelegate> carouselDelegate_;
    std::shared_ptr<uiui::ImageView> prevArtView_;
    std::shared_ptr<uiui::ImageView> currArtView_;
    std::shared_ptr<uiui::ImageView> currArtPlaceholder_;
    std::shared_ptr<uiui::ImageView> nextArtView_;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> artistLabel_;
    std::shared_ptr<uiui::Button> likeButton_;
    std::shared_ptr<uiui::Button> intelButton_;

    std::shared_ptr<uiui::VisualEffectView> intelCard_;
    std::shared_ptr<uiui::Label> intelAlbumLabel_;
    std::shared_ptr<uiui::Label> intelYearLabel_;
    std::shared_ptr<uiui::Label> intelQualityLabel_;
    std::shared_ptr<uiui::Label> intelLanguageLabel_;

    std::shared_ptr<uiui::Slider> seekSlider_;
    std::shared_ptr<uiui::Label> elapsedLabel_;
    std::shared_ptr<uiui::Label> remainingLabel_;

    std::shared_ptr<uiui::Button> shuffleButton_;
    std::shared_ptr<uiui::Button> prevButton_;
    std::shared_ptr<uiui::Button> playPauseButton_;
    std::shared_ptr<uiui::Button> nextButton_;
    std::shared_ptr<uiui::Button> repeatButton_;

    std::shared_ptr<uiui::Slider> volumeSlider_; // Shown only on non-iOS desktop ?ios-glass previews
    std::shared_ptr<uiui::Button> timerButton_;
    std::shared_ptr<uiui::Button> eqButton_;
    std::shared_ptr<uiui::Button> qualityButton_;
    std::shared_ptr<uiui::Button> moreButton_;

    // Queue / History panel
    std::shared_ptr<uiui::View> queueContainer_;
    std::shared_ptr<uiui::Button> queueEditButton_;
    std::shared_ptr<uiui::Button> queueClearButton_;
    std::shared_ptr<uiui::CollectionView> queueCollectionView_;
    std::shared_ptr<QueueAdapter> queueAdapter_;
    std::shared_ptr<uiui::Label> queueEmptyLabel_;

    // Lyrics panel
    std::shared_ptr<uiui::ScrollView> lyricsScrollView_;
    std::shared_ptr<uiui::ActivityIndicatorView> lyricsSpinner_;
    std::shared_ptr<uiui::Label> lyricsStatusLabel_;
    std::vector<std::shared_ptr<uiui::Button>> lyricLineButtons_;
};

} // namespace dtunes::ui

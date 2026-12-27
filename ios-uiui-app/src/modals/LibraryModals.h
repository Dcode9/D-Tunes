#pragma once

#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/ActivityIndicatorView/ActivityIndicatorView.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/ProgressView/ProgressView.h"
#include "UiUi/Views/ScrollView/ScrollView.h"
#include "UiUi/Views/Slider/Slider.h"
#include "UiUi/Views/Stepper/Stepper.h"
#include "UiUi/Views/Switch/Switch.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace dtunes::ui {

// ============================================================================
// Playlist Creator & Editor Sheet (Detent::large())
// Live cover preview, name InputOverlay, color/icon/shape pickers, corner radius & star sides controls,
// song search InputOverlay, and staged/existing track list.
// ============================================================================
class PlaylistEditorSheetController : public uiui::ViewController {
    public:
    enum class Mode : uint8_t {
        Create = 0,
        Edit = 1,
    };

    PlaylistEditorSheetController(Mode mode = Mode::Create, PlaylistSummary existing = {});
    ~PlaylistEditorSheetController() override;

    void setOnSaved(std::function<void(const std::string &playlistName)> callback) {
        onSaved_ = std::move(callback);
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
    class TrackListAdapter;

    void updateColors();
    void updateCoverPreview();
    void syncOverlays(bool visible);
    void savePlaylist();
    void runSongSearch(std::string_view query);

    Mode mode_ = Mode::Create;
    std::string originalName_;
    std::string nameInput_;
    std::string songSearchQuery_;
    PlaylistStyle style_;
    std::vector<Track> stagedTracks_;
    std::vector<Track> searchResults_;
    std::function<void(const std::string &)> onSaved_;
    AppState::ListenerId stateSub_ = 0;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::Button> saveButton_;
    std::shared_ptr<uiui::ScrollView> scrollView_;
    std::shared_ptr<uiui::View> coverPreview_;
    std::shared_ptr<uiui::ImageView> coverIconView_;
    std::shared_ptr<uiui::VisualEffectView> nameFieldBg_;
    std::shared_ptr<uiui::View> nameAnchor_;
    std::vector<std::shared_ptr<uiui::Button>> colorButtons_;
    std::vector<std::shared_ptr<uiui::Button>> iconButtons_;
    std::vector<std::shared_ptr<uiui::Button>> shapeButtons_;
    std::shared_ptr<uiui::Label> radiusLabel_;
    std::shared_ptr<uiui::Slider> radiusSlider_;
    std::shared_ptr<uiui::Label> sidesLabel_;
    std::shared_ptr<uiui::Stepper> sidesStepper_;
    std::shared_ptr<uiui::VisualEffectView> songSearchBg_;
    std::shared_ptr<uiui::View> songSearchAnchor_;
    std::shared_ptr<uiui::CollectionView> tracksCollectionView_;
    std::shared_ptr<TrackListAdapter> tracksAdapter_;
};

// ============================================================================
// Playlist Selector Sheet (Detent::medium()) — add a track to an existing or new playlist
// ============================================================================
class PlaylistSelectorSheetController : public uiui::ViewController {
    public:
    explicit PlaylistSelectorSheetController(Track trackToAdd);
    ~PlaylistSelectorSheetController() override;

    void setOnCreateNewPlaylist(std::function<void(const Track &track)> callback) {
        onCreateNewPlaylist_ = std::move(callback);
    }

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;

    void updateColors();
    void applyLibrary(const LibraryState &library);

    Track track_;
    std::function<void(const Track &)> onCreateNewPlaylist_;
    AppState::ListenerId stateSub_ = 0;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
};

// ============================================================================
// Spotify Import Sheet (Detent::large())
// ============================================================================
class SpotifyImportSheetController : public uiui::ViewController {
    public:
    SpotifyImportSheetController();
    ~SpotifyImportSheetController() override;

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
    class Adapter;

    void updateColors();
    void applyState(const SpotifyImportState &importState);
    void syncInputOverlay(bool visible);

    AppState::ListenerId stateSub_ = 0;
    std::string linkText_;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> closeButton_;
    std::shared_ptr<uiui::VisualEffectView> linkFieldBg_;
    std::shared_ptr<uiui::View> linkAnchor_;
    std::shared_ptr<uiui::Button> pasteButton_;
    std::shared_ptr<uiui::Button> startButton_;
    std::shared_ptr<uiui::ProgressView> progressView_;
    std::shared_ptr<uiui::Label> statusLabel_;
    std::shared_ptr<uiui::CollectionView> matchedCollectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::Button> playButton_;
    std::shared_ptr<uiui::Button> saveButton_;
};

// ============================================================================
// YouTube Music Import Sheet (Detent::large())
// Connect Google / Sign out + 3 uiui::Switch toggles + selectable playlists + import progress
// ============================================================================
class YouTubeMusicImportSheetController : public uiui::ViewController {
    public:
    YouTubeMusicImportSheetController();
    ~YouTubeMusicImportSheetController() override;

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
    class Adapter;

    void updateColors();
    void applyState(const YouTubeImportState &importState);

    AppState::ListenerId stateSub_ = 0;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> closeButton_;
    std::shared_ptr<uiui::Button> connectButton_;
    std::shared_ptr<uiui::Label> likedMusicLabel_;
    std::shared_ptr<uiui::Switch> likedMusicSwitch_;
    std::shared_ptr<uiui::Label> nonMusicLabel_;
    std::shared_ptr<uiui::Switch> nonMusicSwitch_;
    std::shared_ptr<uiui::Label> subscriptionsLabel_;
    std::shared_ptr<uiui::Switch> subscriptionsSwitch_;
    std::shared_ptr<uiui::CollectionView> playlistsCollectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
    std::shared_ptr<uiui::Label> statusLabel_;
    std::shared_ptr<uiui::Button> startImportButton_;
};

} // namespace dtunes::ui

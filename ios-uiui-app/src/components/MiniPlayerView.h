#pragma once

#include "UiUi/Gestures/PanGestureRecognizer/PanGestureRecognizer.h"
#include "UiUi/Gestures/TapGestureRecognizer/TapGestureRecognizer.h"
#include "UiUi/Interactions/FlexInteraction/FlexInteraction.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/View/View.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "core/AppState.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace dtunes::ui {

// Floating collapsed mini-player glass capsule positioned 8pt above the TabBar platter.
// Height: 54pt, continuous corner radius: 27pt, Regular interactive GlassEffect.
// Supports tap to expand Now Playing and horizontal pan (>48pt) to skip next/prev with spring snap-back.
class MiniPlayerView : public uiui::View {
    public:
    static constexpr double kHeight = 54.0;
    static constexpr double kCornerRadius = 27.0;
    static constexpr double kSwipeThreshold = 48.0;

    MiniPlayerView();
    ~MiniPlayerView() override = default;

    void update(const PlaybackState &playback);
    void resetPanTransform();

    void setOnExpand(std::function<void()> callback) {
        onExpand_ = std::move(callback);
    }

    void setOnPlayPause(std::function<void()> callback) {
        onPlayPause_ = std::move(callback);
    }

    void setOnToggleLike(std::function<void()> callback) {
        onToggleLike_ = std::move(callback);
    }

    void setOnNext(std::function<void()> callback) {
        onNext_ = std::move(callback);
    }

    void setOnPrevious(std::function<void()> callback) {
        onPrevious_ = std::move(callback);
    }

    ipr::Size sizeThatFits(ipr::Size availableSize) const override;

    protected:
    void layoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void ensureSubviews();
    void updateColors();
    void handleTap();
    void handlePan(uiui::PanGestureRecognizer &pan);
    void loadArtwork(std::string_view url);

    std::shared_ptr<uiui::VisualEffectView> glassView_;
    std::shared_ptr<uiui::View> progressTrack_;
    std::shared_ptr<uiui::View> progressFill_;
    std::shared_ptr<uiui::ImageView> artworkView_;
    std::shared_ptr<uiui::ImageView> placeholderView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> artistLabel_;
    std::shared_ptr<uiui::Button> likeButton_;
    std::shared_ptr<uiui::Button> playPauseButton_;
    std::shared_ptr<uiui::FlexInteraction> flexInteraction_;
    std::shared_ptr<uiui::TapGestureRecognizer> tapGesture_;
    std::shared_ptr<uiui::PanGestureRecognizer> panGesture_;

    std::function<void()> onExpand_;
    std::function<void()> onPlayPause_;
    std::function<void()> onToggleLike_;
    std::function<void()> onNext_;
    std::function<void()> onPrevious_;

    std::string currentUrl_;
    uint64_t imageGeneration_ = 0;
    double progress_ = 0.0;
    double panOffsetX_ = 0.0;
    bool playing_ = false;
    bool liked_ = false;
    bool hasRenderedIcons_ = false;
    bool lastIconPlaying_ = false;
    bool lastIconLiked_ = false;
};

} // namespace dtunes::ui

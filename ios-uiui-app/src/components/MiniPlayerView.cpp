#include "components/MiniPlayerView.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include <algorithm>
#include <cmath>

namespace dtunes::ui {

namespace {
constexpr double kHorizontalPadding = 8.0;
constexpr double kArtworkSize = 40.0;
constexpr double kArtworkCornerRadius = 10.0;
constexpr double kTextGap = 10.0;
constexpr double kActionButtonSize = 42.0;
constexpr double kProgressHeight = 2.0;
constexpr double kProgressHorizontalInset = 24.0;
constexpr double kMaxVisualPan = 96.0;
constexpr double kSwipeVelocityThreshold = 450.0;
} // namespace

MiniPlayerView::MiniPlayerView() = default;

void MiniPlayerView::ensureSubviews() {
    if (glassView_) {
        return;
    }

    setBackgroundColor(uiui::Color::clear());
    setClipsToBounds(false);

    auto effect = uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular);
    effect->setInteractive(true);
    glassView_ = std::make_shared<uiui::VisualEffectView>(effect);
    glassView_->setContinuousCornerRadius(kCornerRadius);
    addSubview(glassView_);

    auto content = glassView_->contentView();
    content->setBackgroundColor(uiui::Color::clear());
    content->setClipsToBounds(true);

    artworkView_ = std::make_shared<uiui::ImageView>();
    artworkView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
    artworkView_->setClipsToBounds(true);
    artworkView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    artworkView_->layer()->setCornerRadius(kArtworkCornerRadius);
    artworkView_->setUserInteractionEnabled(false);
    content->addSubview(artworkView_);

    placeholderView_ = std::make_shared<uiui::ImageView>();
    placeholderView_->setContentGravity(ipr::ContentGravity::Center);
    placeholderView_->setImage(
        systemIcon(IconName::MusicNote, 16.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium)
    );
    placeholderView_->setUserInteractionEnabled(false);
    artworkView_->addSubview(placeholderView_);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Semibold));
    titleLabel_->setNumberOfLines(1);
    titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    titleLabel_->setUserInteractionEnabled(false);
    content->addSubview(titleLabel_);

    artistLabel_ = std::make_shared<uiui::Label>();
    artistLabel_->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Regular));
    artistLabel_->setNumberOfLines(1);
    artistLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    artistLabel_->setUserInteractionEnabled(false);
    content->addSubview(artistLabel_);

    auto weakSelf = std::weak_ptr<MiniPlayerView>(
        std::static_pointer_cast<MiniPlayerView>(shared_from_this())
    );

    likeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    likeButton_->setContentEdgeInsets({6.0, 6.0, 6.0, 6.0});
    likeButton_->setAction([weakSelf](std::shared_ptr<uiui::Control>) {
        if (auto self = weakSelf.lock(); self && self->onToggleLike_) {
            self->onToggleLike_();
        }
    });
    content->addSubview(likeButton_);

    playPauseButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    playPauseButton_->setContentEdgeInsets({6.0, 6.0, 6.0, 6.0});
    playPauseButton_->setAction([weakSelf](std::shared_ptr<uiui::Control>) {
        if (auto self = weakSelf.lock(); self && self->onPlayPause_) {
            self->onPlayPause_();
        }
    });
    content->addSubview(playPauseButton_);

    progressTrack_ = std::make_shared<uiui::View>();
    progressTrack_->layer()->setCornerRadius(kProgressHeight * 0.5);
    progressTrack_->setUserInteractionEnabled(false);
    content->addSubview(progressTrack_);

    progressFill_ = std::make_shared<uiui::View>();
    progressFill_->layer()->setCornerRadius(kProgressHeight * 0.5);
    progressFill_->setUserInteractionEnabled(false);
    progressTrack_->addSubview(progressFill_);

    flexInteraction_ = std::make_shared<uiui::FlexInteraction>();
    flexInteraction_->setPreferredVariant(uiui::FlexVariant::Automatic);
    flexInteraction_->setPreferredActivationMode(uiui::FlexActivationMode::OnContact);
    glassView_->addInteraction(flexInteraction_);

    auto selfShared = std::static_pointer_cast<MiniPlayerView>(shared_from_this());
    tapGesture_ = std::make_shared<uiui::TapGestureRecognizer>(1);
    tapGesture_->setCancelsTouchesInView(false);
    tapGesture_->addTarget(selfShared, &MiniPlayerView::handleTap);
    glassView_->addGestureRecognizer(tapGesture_);

    panGesture_ = std::make_shared<uiui::PanGestureRecognizer>();
    panGesture_->setMaximumNumberOfTouches(1);
    panGesture_->addTarget(selfShared, &MiniPlayerView::handlePan);
    glassView_->addGestureRecognizer(panGesture_);

    updateColors();
}

void MiniPlayerView::updateColors() {
    if (!glassView_) {
        return;
    }
    artworkView_->setBackgroundColor(uiui::Color::secondarySystemFill());
    placeholderView_->setTintColor(uiui::Color::tertiaryLabel());
    titleLabel_->setTextColor(uiui::Color::label());
    artistLabel_->setTextColor(uiui::Color::secondaryLabel());

    if (!hasRenderedIcons_ || lastIconLiked_ != liked_) {
        likeButton_->setTintColor(liked_ ? uiui::Color::systemRed() : uiui::Color::secondaryLabel());
        likeButton_->setImage(
            systemIcon(liked_ ? IconName::HeartFill : IconName::Heart, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium)
        );
        lastIconLiked_ = liked_;
    }

    if (!hasRenderedIcons_ || lastIconPlaying_ != playing_) {
        playPauseButton_->setTintColor(uiui::Color::label());
        playPauseButton_->setImage(
            systemIcon(playing_ ? IconName::PauseFill : IconName::PlayFill, 18.0, uiui::ImageSymbolWeight::Semibold, uiui::ImageSymbolScale::Medium)
        );
        lastIconPlaying_ = playing_;
    }
    hasRenderedIcons_ = true;

    progressTrack_->setBackgroundColor(uiui::Color::quaternarySystemFill());
    progressFill_->setBackgroundColor(tintColor());
}

void MiniPlayerView::loadArtwork(std::string_view url) {
    ensureSubviews();
    if (currentUrl_ == url) {
        return;
    }

    const uint64_t generation = ++imageGeneration_;
    currentUrl_.assign(url);

    if (currentUrl_.empty()) {
        artworkView_->setImage(nullptr);
        placeholderView_->setHidden(false);
        return;
    }

    const auto selfWeak = std::weak_ptr<MiniPlayerView>(
        std::static_pointer_cast<MiniPlayerView>(shared_from_this())
    );
    auto cached = ImageLoader::shared().load(
        currentUrl_,
        ArtworkBucket::Thumbnail,
        [selfWeak, generation](std::shared_ptr<const uiui::Image> image) {
            auto self = selfWeak.lock();
            if (!self || self->imageGeneration_ != generation) {
                return;
            }
            if (image) {
                self->artworkView_->setImage(std::move(image));
                self->placeholderView_->setHidden(true);
            } else {
                self->currentUrl_.clear();
                self->artworkView_->setImage(nullptr);
                self->placeholderView_->setHidden(false);
            }
        }
    );

    if (cached) {
        artworkView_->setImage(std::move(cached));
        placeholderView_->setHidden(true);
    } else {
        artworkView_->setImage(nullptr);
        placeholderView_->setHidden(false);
    }
}

void MiniPlayerView::update(const PlaybackState &playback) {
    ensureSubviews();
    if (!playback.hasTrack) {
        titleLabel_->setText("Not Playing");
        artistLabel_->setText({});
        progress_ = 0.0;
        playing_ = false;
        liked_ = false;
        loadArtwork({});
        updateColors();
        setNeedsLayout();
        return;
    }

    titleLabel_->setText(playback.currentTrack.title.empty() ? "Unknown Title" : playback.currentTrack.title);
    artistLabel_->setText(playback.currentTrack.artist);
    playing_ = playback.playing;
    liked_ = playback.currentTrack.liked;
    progress_ = (playback.durationSec > 0.0)
                    ? std::clamp(playback.currentTimeSec / playback.durationSec, 0.0, 1.0)
                    : 0.0;

    loadArtwork(playback.currentTrack.artworkUrl);
    updateColors();

    // Fast path: update progress fill width without full relayout when bounds are valid.
    const double trackW = progressTrack_->bounds().size.width;
    if (trackW > 0.0) {
        progressFill_->setFrame({0.0, 0.0, trackW * progress_, kProgressHeight});
    } else {
        setNeedsLayout();
    }
}

void MiniPlayerView::resetPanTransform() {
    panOffsetX_ = 0.0;
    if (glassView_ && !glassView_->transform().isIdentity()) {
        glassView_->setTransform(ipr::Transform3D::identity);
    }
}

void MiniPlayerView::handleTap() {
    if (!glassView_ || !onExpand_) {
        return;
    }
    if (tapGesture_) {
        if (const auto loc = tapGesture_->locationInView(likeButton_); loc && likeButton_->pointInside(*loc)) {
            return;
        }
        if (const auto loc = tapGesture_->locationInView(playPauseButton_); loc && playPauseButton_->pointInside(*loc)) {
            return;
        }
    }
    onExpand_();
}

void MiniPlayerView::handlePan(uiui::PanGestureRecognizer &pan) {
    if (!glassView_) {
        return;
    }

    const auto selfShared = std::static_pointer_cast<MiniPlayerView>(shared_from_this());
    const auto translation = pan.translationInView(selfShared).value_or(pan.translation());
    const auto velocity = pan.velocityInView(selfShared).value_or(pan.velocity());

    switch (pan.state()) {
        case uiui::GestureState::Began:
        case uiui::GestureState::Changed: {
            if (std::abs(translation.y) > std::abs(translation.x) * 1.6 && std::abs(panOffsetX_) < 4.0) {
                return;
            }
            const double raw = translation.x;
            const double sign = raw < 0.0 ? -1.0 : 1.0;
            const double mag = std::abs(raw);
            panOffsetX_ = sign * std::min(kMaxVisualPan, mag <= kSwipeThreshold ? mag : kSwipeThreshold + (mag - kSwipeThreshold) * 0.35);
            glassView_->setTransform(ipr::Transform3D::translation(panOffsetX_, 0.0, 0.0));
            break;
        }
        case uiui::GestureState::Ended: {
            const bool horizontalDominant = std::abs(translation.x) > std::abs(translation.y) * 1.25 || std::abs(panOffsetX_) >= 12.0;
            const bool triggerNext = horizontalDominant && ((translation.x <= -kSwipeThreshold) || (velocity.x <= -kSwipeVelocityThreshold));
            const bool triggerPrev = horizontalDominant && ((translation.x >= kSwipeThreshold) || (velocity.x >= kSwipeVelocityThreshold));
            panOffsetX_ = 0.0;
            uiui::View::animateSpring(0.38, 0.16, 0.0, 0.0, {}, [glass = glassView_] {
                glass->setTransform(ipr::Transform3D::identity);
            });
            if (triggerNext && onNext_) {
                onNext_();
            } else if (triggerPrev && onPrevious_) {
                onPrevious_();
            }
            break;
        }
        case uiui::GestureState::Cancelled:
        case uiui::GestureState::Failed: {
            panOffsetX_ = 0.0;
            uiui::View::animateSpring(0.35, 0.12, 0.0, 0.0, {}, [glass = glassView_] {
                glass->setTransform(ipr::Transform3D::identity);
            });
            break;
        }
        default:
            break;
    }
}

ipr::Size MiniPlayerView::sizeThatFits(ipr::Size availableSize) const {
    const double width = availableSize.width > 0.0 ? availableSize.width : 350.0;
    return {width, kHeight};
}

void MiniPlayerView::layoutSubviews() {
    View::layoutSubviews();
    if (!glassView_) {
        return;
    }

    const auto size = bounds().size;
    const double pillH = size.height > 0.0 ? size.height : kHeight;
    if (glassView_->transform().isIdentity()) {
        glassView_->setFrame({0.0, 0.0, size.width, pillH});
    }
    glassView_->setContinuousCornerRadius(std::min(kCornerRadius, pillH * 0.5));

    const double midY = pillH * 0.5;
    const double artY = std::floor((pillH - kArtworkSize) * 0.5);
    artworkView_->setFrame({kHorizontalPadding, artY, kArtworkSize, kArtworkSize});
    placeholderView_->setFrame({0.0, 0.0, kArtworkSize, kArtworkSize});

    double trailingX = size.width - 8.0;
    trailingX -= kActionButtonSize;
    playPauseButton_->setFrame({trailingX, midY - kActionButtonSize * 0.5, kActionButtonSize, kActionButtonSize});
    trailingX -= 2.0;
    trailingX -= kActionButtonSize;
    likeButton_->setFrame({trailingX, midY - kActionButtonSize * 0.5, kActionButtonSize, kActionButtonSize});
    trailingX -= 6.0;

    const double textX = kHorizontalPadding + kArtworkSize + kTextGap;
    const double textW = std::max(0.0, trailingX - textX);
    const double textTop = std::floor((pillH - 33.0) * 0.5) - 1.0;
    titleLabel_->setFrame({textX, textTop, textW, 18.0});
    artistLabel_->setFrame({textX, textTop + 18.0, textW, 15.0});

    const double trackW = std::max(0.0, size.width - kProgressHorizontalInset * 2.0);
    progressTrack_->setFrame({kProgressHorizontalInset, pillH - kProgressHeight - 1.5, trackW, kProgressHeight});
    progressFill_->setFrame({0.0, 0.0, trackW * progress_, kProgressHeight});
}

void MiniPlayerView::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    View::traitCollectionDidChange(previous);
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        hasRenderedIcons_ = false;
        updateColors();
    }
}

} // namespace dtunes::ui

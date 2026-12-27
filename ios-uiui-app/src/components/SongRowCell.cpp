#include "components/SongRowCell.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include <algorithm>
#include <cmath>

namespace dtunes::ui {

namespace {
constexpr double kRowHeight = 60.0;
constexpr double kSideInset = 16.0;
constexpr double kArtworkSize = 46.0;
constexpr double kArtworkCornerRadius = 8.0;
constexpr double kIndexWidth = 26.0;
constexpr double kContentGap = 12.0;
constexpr double kButtonSize = 40.0;
constexpr double kDurationWidth = 38.0;
constexpr double kSeparatorHeight = 0.5;
} // namespace

SongRowCell::SongRowCell() = default;

void SongRowCell::ensureSubviews() {
    if (titleLabel_) {
        return;
    }

    auto content = contentView();
    content->setBackgroundColor(uiui::Color::clear());

    auto selectedBg = std::make_shared<uiui::View>();
    selectedBg->setBackgroundColor(uiui::Color::tertiarySystemFill());
    setSelectedBackgroundView(selectedBg);

    indexLabel_ = std::make_shared<uiui::Label>();
    indexLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline));
    indexLabel_->setTextAlignment(uiui::TextAlignment::Center);
    indexLabel_->setNumberOfLines(1);
    indexLabel_->setUserInteractionEnabled(false);
    content->addSubview(indexLabel_);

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
        systemIcon(IconName::MusicNote, 18.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium)
    );
    placeholderView_->setUserInteractionEnabled(false);
    artworkView_->addSubview(placeholderView_);

    playingBadge_ = std::make_shared<uiui::ImageView>();
    playingBadge_->setContentGravity(ipr::ContentGravity::Center);
    playingBadge_->setImage(
        systemIcon(IconName::Waveform, 15.0, uiui::ImageSymbolWeight::Semibold, uiui::ImageSymbolScale::Medium)
    );
    playingBadge_->setUserInteractionEnabled(false);
    playingBadge_->setHidden(true);
    content->addSubview(playingBadge_);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Body));
    titleLabel_->setNumberOfLines(1);
    titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    titleLabel_->setAdjustsFontForContentSizeCategory(true);
    titleLabel_->setUserInteractionEnabled(false);
    content->addSubview(titleLabel_);

    subtitleLabel_ = std::make_shared<uiui::Label>();
    subtitleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Footnote));
    subtitleLabel_->setNumberOfLines(1);
    subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    subtitleLabel_->setAdjustsFontForContentSizeCategory(true);
    subtitleLabel_->setUserInteractionEnabled(false);
    content->addSubview(subtitleLabel_);

    durationLabel_ = std::make_shared<uiui::Label>();
    durationLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Footnote));
    durationLabel_->setTextAlignment(uiui::TextAlignment::Right);
    durationLabel_->setNumberOfLines(1);
    durationLabel_->setUserInteractionEnabled(false);
    content->addSubview(durationLabel_);

    auto weakSelf = std::weak_ptr<SongRowCell>(
        std::static_pointer_cast<SongRowCell>(shared_from_this())
    );

    likeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    likeButton_->setContentEdgeInsets({6.0, 6.0, 6.0, 6.0});
    likeButton_->setAction([weakSelf](std::shared_ptr<uiui::Control>) {
        if (auto self = weakSelf.lock(); self && self->callbacks_.onLikeTap) {
            self->callbacks_.onLikeTap();
        }
    });
    content->addSubview(likeButton_);

    moreButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    moreButton_->setContentEdgeInsets({6.0, 6.0, 6.0, 6.0});
    moreButton_->setImage(
        systemIcon(IconName::Ellipsis, 16.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium)
    );
    moreButton_->setAction([weakSelf](std::shared_ptr<uiui::Control>) {
        if (auto self = weakSelf.lock(); self && self->callbacks_.onMoreTap) {
            self->callbacks_.onMoreTap();
        }
    });
    content->addSubview(moreButton_);

    separatorView_ = std::make_shared<uiui::View>();
    separatorView_->setUserInteractionEnabled(false);
    content->addSubview(separatorView_);

    updateColors();
}

void SongRowCell::updateColors() {
    if (!titleLabel_) {
        return;
    }
    const auto activeTint = tintColor();
    indexLabel_->setTextColor(isPlaying_ ? activeTint : uiui::Color::secondaryLabel());
    artworkView_->setBackgroundColor(uiui::Color::secondarySystemFill());
    placeholderView_->setTintColor(uiui::Color::tertiaryLabel());
    playingBadge_->setTintColor(activeTint);
    titleLabel_->setTextColor(isPlaying_ ? activeTint : uiui::Color::label());
    subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
    durationLabel_->setTextColor(uiui::Color::tertiaryLabel());

    const auto heartColor = isLiked_ ? uiui::Color::systemRed() : uiui::Color::tertiaryLabel();
    const auto heartName = isLiked_ ? IconName::HeartFill : IconName::Heart;
    likeButton_->setTintColor(heartColor);
    likeButton_->setImage(
        systemIcon(heartName, 16.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium)
    );

    moreButton_->setTintColor(uiui::Color::secondaryLabel());
    separatorView_->setBackgroundColor(uiui::Color::separator());
}

void SongRowCell::loadArtwork(std::string_view url) {
    ensureSubviews();
    const uint64_t generation = ++imageGeneration_;
    currentUrl_.assign(url);

    if (!showArtwork_ || currentUrl_.empty()) {
        artworkView_->setImage(nullptr);
        placeholderView_->setHidden(false);
        return;
    }

    const auto selfWeak = std::weak_ptr<SongRowCell>(
        std::static_pointer_cast<SongRowCell>(shared_from_this())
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

void SongRowCell::configure(
    const Track &track,
    bool isPlaying,
    std::optional<int> trackNumber,
    bool showArtwork,
    bool showLikeButton,
    bool showMoreButton,
    Callbacks callbacks
) {
    ensureSubviews();
    callbacks_ = std::move(callbacks);
    isPlaying_ = isPlaying;
    isLiked_ = track.liked;
    showArtwork_ = showArtwork;
    showIndex_ = trackNumber.has_value();
    showLike_ = showLikeButton;
    showMore_ = showMoreButton;

    if (showIndex_) {
        indexLabel_->setText(std::to_string(*trackNumber));
    } else {
        indexLabel_->setText({});
    }
    indexLabel_->setHidden(!showIndex_ || isPlaying_);
    artworkView_->setHidden(!showArtwork_);
    playingBadge_->setHidden(!isPlaying_);

    titleLabel_->setText(track.title);
    std::string subtitle = track.artist;
    if (track.downloaded) {
        subtitle += subtitle.empty() ? "Offline" : " · Offline";
    }
    subtitleLabel_->setText(subtitle);
    subtitleLabel_->setHidden(subtitle.empty());

    const std::string formatted = track.durationSec > 0.0 ? AppState::formatDuration(track.durationSec) : "";
    durationLabel_->setText(formatted);
    durationLabel_->setHidden(formatted.empty());

    likeButton_->setHidden(!showLike_);
    moreButton_->setHidden(!showMore_);
    separatorView_->setHidden(!showSeparator_);

    loadArtwork(track.artworkUrl);
    updateColors();
    setNeedsLayout();
}

void SongRowCell::setPlaying(bool isPlaying) {
    ensureSubviews();
    if (isPlaying_ == isPlaying) {
        return;
    }
    isPlaying_ = isPlaying;
    indexLabel_->setHidden(!showIndex_ || isPlaying_);
    playingBadge_->setHidden(!isPlaying_);
    updateColors();
    setNeedsLayout();
}

void SongRowCell::setLiked(bool liked) {
    ensureSubviews();
    if (isLiked_ == liked) {
        return;
    }
    isLiked_ = liked;
    updateColors();
}

void SongRowCell::setShowSeparator(bool show) {
    showSeparator_ = show;
    if (separatorView_) {
        separatorView_->setHidden(!showSeparator_);
    }
}

void SongRowCell::prepareForReuse() {
    CollectionViewCell::prepareForReuse();
    ++imageGeneration_;
    currentUrl_.clear();
    callbacks_ = {};
    isPlaying_ = false;
    isLiked_ = false;
    showArtwork_ = true;
    showIndex_ = false;
    showLike_ = true;
    showMore_ = true;
    showSeparator_ = true;
    if (artworkView_) {
        artworkView_->setImage(nullptr);
        placeholderView_->setHidden(false);
        indexLabel_->setText({});
        titleLabel_->setText({});
        subtitleLabel_->setText({});
        durationLabel_->setText({});
        playingBadge_->setHidden(true);
        separatorView_->setHidden(false);
    }
}

ipr::Size SongRowCell::sizeThatFits(ipr::Size size) const {
    return {std::max(160.0, size.width), kRowHeight};
}

void SongRowCell::layoutSubviews() {
    CollectionViewCell::layoutSubviews();
    if (!titleLabel_) {
        return;
    }

    const auto size = bounds().size;
    const double midY = size.height * 0.5;
    double leadingX = kSideInset;

    if (showIndex_ && !showArtwork_) {
        indexLabel_->setFrame({leadingX, midY - 10.0, kIndexWidth, 20.0});
        playingBadge_->setFrame({leadingX, midY - 10.0, kIndexWidth, 20.0});
        leadingX += kIndexWidth + kContentGap;
    } else if (showArtwork_) {
        if (showIndex_) {
            indexLabel_->setFrame({leadingX, midY - 10.0, 20.0, 20.0});
            if (isPlaying_) {
                playingBadge_->setFrame({leadingX, midY - 10.0, 20.0, 20.0});
            }
            leadingX += 20.0 + 8.0;
        }
        const double artY = std::floor((size.height - kArtworkSize) * 0.5);
        artworkView_->setFrame({leadingX, artY, kArtworkSize, kArtworkSize});
        placeholderView_->setFrame({0.0, 0.0, kArtworkSize, kArtworkSize});
        leadingX += kArtworkSize + kContentGap;
    }

    double trailingX = size.width - kSideInset + 4.0;
    if (showMore_) {
        trailingX -= kButtonSize;
        moreButton_->setFrame({trailingX, midY - kButtonSize * 0.5, kButtonSize, kButtonSize});
        trailingX -= 2.0;
    }
    if (showLike_) {
        trailingX -= kButtonSize;
        likeButton_->setFrame({trailingX, midY - kButtonSize * 0.5, kButtonSize, kButtonSize});
        trailingX -= 4.0;
    }

    const bool showDuration = !durationLabel_->isHidden() && (trailingX - leadingX > 180.0);
    if (showDuration) {
        trailingX -= kDurationWidth;
        durationLabel_->setFrame({trailingX, midY - 9.0, kDurationWidth, 18.0});
        trailingX -= 8.0;
    } else {
        durationLabel_->setFrame({0.0, 0.0, 0.0, 0.0});
    }

    if (isPlaying_ && showArtwork_ && !showIndex_) {
        trailingX -= 20.0;
        playingBadge_->setFrame({trailingX, midY - 10.0, 18.0, 20.0});
        trailingX -= 6.0;
    }

    const double textWidth = std::max(0.0, trailingX - leadingX);
    const bool hasSubtitle = !subtitleLabel_->isHidden();
    if (hasSubtitle) {
        const double blockH = 20.0 + 1.0 + 16.0;
        const double topY = std::floor((size.height - blockH) * 0.5);
        titleLabel_->setFrame({leadingX, topY, textWidth, 20.0});
        subtitleLabel_->setFrame({leadingX, topY + 21.0, textWidth, 16.0});
    } else {
        titleLabel_->setFrame({leadingX, midY - 10.0, textWidth, 20.0});
        subtitleLabel_->setFrame({0.0, 0.0, 0.0, 0.0});
    }

    separatorView_->setFrame({
        leadingX,
        std::max(0.0, size.height - kSeparatorHeight),
        std::max(0.0, size.width - leadingX),
        kSeparatorHeight
    });
}

void SongRowCell::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    CollectionViewCell::traitCollectionDidChange(previous);
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        updateColors();
    }
}

} // namespace dtunes::ui

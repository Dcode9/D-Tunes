#include "components/ArtworkCell.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "core/ImageLoader.h"
#include <algorithm>
#include <cmath>

namespace dtunes::ui {

namespace {
constexpr double kRoundedCornerRadius = 12.0;
constexpr double kTitleGap = 7.0;
constexpr double kSubtitleGap = 2.0;
constexpr double kTitleHeight = 18.0;
constexpr double kSubtitleHeight = 16.0;
constexpr double kFooterHeight = kTitleGap + kTitleHeight + kSubtitleGap + kSubtitleHeight;
} // namespace

ArtworkCell::ArtworkCell() = default;

void ArtworkCell::ensureSubviews() {
    if (artworkView_) {
        return;
    }

    auto content = contentView();
    content->setBackgroundColor(uiui::Color::clear());

    artworkView_ = std::make_shared<uiui::ImageView>();
    artworkView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
    artworkView_->setClipsToBounds(true);
    artworkView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    artworkView_->layer()->setCornerRadius(kRoundedCornerRadius);
    artworkView_->setUserInteractionEnabled(false);
    content->addSubview(artworkView_);

    placeholderView_ = std::make_shared<uiui::ImageView>();
    placeholderView_->setContentGravity(ipr::ContentGravity::Center);
    placeholderView_->setUserInteractionEnabled(false);
    artworkView_->addSubview(placeholderView_);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline).withWeight(uiui::FontWeight::Semibold));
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

    flexInteraction_ = std::make_shared<uiui::FlexInteraction>();
    flexInteraction_->setPreferredVariant(uiui::FlexVariant::Small);
    flexInteraction_->setPreferredActivationMode(uiui::FlexActivationMode::OnContact);
    artworkView_->addInteraction(flexInteraction_);

    updateColors();
}

void ArtworkCell::updateColors() {
    if (!artworkView_) {
        return;
    }
    artworkView_->setBackgroundColor(uiui::Color::secondarySystemFill());
    placeholderView_->setTintColor(uiui::Color::tertiaryLabel());
    titleLabel_->setTextColor(uiui::Color::label());
    subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
}

void ArtworkCell::loadArtwork(std::string_view url, std::string_view placeholderIcon) {
    ensureSubviews();

    const uint64_t generation = ++imageGeneration_;
    const std::string urlStr(url);
    currentUrl_ = urlStr;

    placeholderView_->setImage(
        systemIcon(placeholderIcon, 28.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large)
    );

    if (urlStr.empty()) {
        artworkView_->setImage(nullptr);
        placeholderView_->setHidden(false);
        return;
    }

    const auto selfWeak = std::weak_ptr<ArtworkCell>(
        std::static_pointer_cast<ArtworkCell>(shared_from_this())
    );
    auto cached = ImageLoader::shared().load(
        urlStr,
        ArtworkBucket::Card,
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

void ArtworkCell::configure(
    std::string_view title,
    std::string_view subtitle,
    std::string_view imageUrl,
    ArtworkShape shape,
    std::string_view placeholderIcon
) {
    ensureSubviews();
    shape_ = shape;
    titleLabel_->setText(std::string(title));
    subtitleLabel_->setText(std::string(subtitle));
    subtitleLabel_->setHidden(subtitle.empty());

    loadArtwork(imageUrl, placeholderIcon);
    setNeedsLayout();
}

void ArtworkCell::configure(const Track &track) {
    configure(track.title, track.artist, track.artworkUrl, ArtworkShape::RoundedSquare, IconName::MusicNote);
}

void ArtworkCell::configure(const AlbumSummary &album) {
    const std::string subtitle = !album.artist.empty() ? album.artist : album.year;
    configure(album.title, subtitle, album.artworkUrl, ArtworkShape::RoundedSquare, IconName::OpticalDisc);
}

void ArtworkCell::configure(const ArtistSummary &artist) {
    const std::string subtitle = !artist.subtitle.empty() ? artist.subtitle : "Artist";
    configure(artist.name, subtitle, artist.imageUrl, ArtworkShape::Circle, IconName::PersonCircle);
}

void ArtworkCell::configure(const MixCard &mix) {
    const std::string subtitle = !mix.subtitle.empty() ? mix.subtitle : mix.reason;
    configure(mix.title, subtitle, mix.artworkUrl, ArtworkShape::RoundedSquare, IconName::Sparkles);
}

void ArtworkCell::configure(const PlaylistSummary &playlist) {
    std::string subtitle = playlist.subtitle;
    if (subtitle.empty() && playlist.trackCount > 0) {
        subtitle = std::to_string(playlist.trackCount) + (playlist.trackCount == 1 ? " song" : " songs");
    }
    const std::string_view icon = playlist.isAiGenerated ? IconName::Sparkles : IconName::MusicNoteList;
    const std::string_view imageUrl = !playlist.artworkUrl.empty()
                                          ? std::string_view(playlist.artworkUrl)
                                          : (!playlist.mosaicUrls.empty() ? std::string_view(playlist.mosaicUrls.front())
                                                                          : std::string_view{});
    configure(playlist.name, subtitle, imageUrl, ArtworkShape::RoundedSquare, icon);
}

void ArtworkCell::prepareForReuse() {
    CollectionViewCell::prepareForReuse();
    ++imageGeneration_;
    currentUrl_.clear();
    if (artworkView_) {
        artworkView_->setImage(nullptr);
        placeholderView_->setHidden(false);
        titleLabel_->setText({});
        subtitleLabel_->setText({});
        subtitleLabel_->setHidden(false);
    }
}

ipr::Size ArtworkCell::sizeThatFits(ipr::Size size) const {
    const double width = size.width > 0.0 ? size.width : 148.0;
    return {width, width + kFooterHeight};
}

void ArtworkCell::layoutSubviews() {
    CollectionViewCell::layoutSubviews();
    if (!artworkView_) {
        return;
    }

    const auto size = bounds().size;
    const double artSize = std::max(0.0, std::min(size.width, size.height - kFooterHeight));
    const double artX = (shape_ == ArtworkShape::Circle) ? std::floor((size.width - artSize) * 0.5) : 0.0;
    const double artWidth = (shape_ == ArtworkShape::Circle) ? artSize : size.width;
    const double artHeight = (shape_ == ArtworkShape::Circle) ? artSize : std::max(0.0, artSize);

    artworkView_->setFrame({artX, 0.0, artWidth, artHeight});
    const double radius = (shape_ == ArtworkShape::Circle)
                              ? std::min(artWidth, artHeight) * 0.5
                              : kRoundedCornerRadius;
    artworkView_->layer()->setCornerRadius(radius);
    placeholderView_->setFrame({0.0, 0.0, artWidth, artHeight});

    const double textY = artHeight + kTitleGap;
    const bool centerText = (shape_ == ArtworkShape::Circle);
    titleLabel_->setTextAlignment(centerText ? uiui::TextAlignment::Center : uiui::TextAlignment::Natural);
    subtitleLabel_->setTextAlignment(centerText ? uiui::TextAlignment::Center : uiui::TextAlignment::Natural);
    titleLabel_->setFrame({0.0, textY, size.width, kTitleHeight});
    subtitleLabel_->setFrame({0.0, textY + kTitleHeight + kSubtitleGap, size.width, kSubtitleHeight});
}

void ArtworkCell::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    CollectionViewCell::traitCollectionDidChange(previous);
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        updateColors();
    }
}

} // namespace dtunes::ui

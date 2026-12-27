#pragma once

#include "UiUi/Interactions/FlexInteraction/FlexInteraction.h"
#include "UiUi/Views/CollectionView/CollectionViewCell.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "core/AppState.h"
#include "core/Icons.h"
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>

namespace dtunes::ui {

enum class ArtworkShape : uint8_t {
    RoundedSquare = 0, // Albums, tracks, mixes (cornerRadius = 12)
    Circle = 1,        // Artists
};

// Reusable horizontal-shelf card cell: artwork thumbnail + primary title + secondary subtitle.
// Uses native UiUi SystemColors and optional FlexInteraction press feedback.
class ArtworkCell : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.cell.artwork";

    ArtworkCell();
    ~ArtworkCell() override = default;

    void configure(
        std::string_view title,
        std::string_view subtitle,
        std::string_view imageUrl,
        ArtworkShape shape = ArtworkShape::RoundedSquare,
        std::string_view placeholderIcon = IconName::MusicNote
    );
    void configure(const Track &track);
    void configure(const AlbumSummary &album);
    void configure(const ArtistSummary &artist);
    void configure(const MixCard &mix);
    void configure(const PlaylistSummary &playlist);

    void prepareForReuse() override;
    ipr::Size sizeThatFits(ipr::Size size) const override;

    protected:
    void layoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void ensureSubviews();
    void updateColors();
    void loadArtwork(std::string_view url, std::string_view placeholderIcon);

    std::shared_ptr<uiui::ImageView> artworkView_;
    std::shared_ptr<uiui::ImageView> placeholderView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::FlexInteraction> flexInteraction_;
    ArtworkShape shape_ = ArtworkShape::RoundedSquare;
    std::string currentUrl_;
    uint64_t imageGeneration_ = 0;
};

} // namespace dtunes::ui

#pragma once

#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionViewCell.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "core/AppState.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

namespace dtunes::ui {

// Reusable native track row cell: optional track number or 48x48 rounded artwork, title/artist,
// duration or active playing indicator, like button, and ellipsis menu trigger.
class SongRowCell : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.cell.songRow";

    struct Callbacks {
        std::function<void()> onLikeTap;
        std::function<void()> onMoreTap;
    };

    SongRowCell();
    ~SongRowCell() override = default;

    void configure(
        const Track &track,
        bool isPlaying = false,
        std::optional<int> trackNumber = std::nullopt,
        bool showArtwork = true,
        bool showLikeButton = true,
        bool showMoreButton = true,
        Callbacks callbacks = {}
    );

    void setPlaying(bool isPlaying);
    void setLiked(bool liked);
    void setShowSeparator(bool show);
    void prepareForReuse() override;
    ipr::Size sizeThatFits(ipr::Size size) const override;

    protected:
    void layoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void ensureSubviews();
    void updateColors();
    void loadArtwork(std::string_view url);

    std::shared_ptr<uiui::Label> indexLabel_;
    std::shared_ptr<uiui::ImageView> artworkView_;
    std::shared_ptr<uiui::ImageView> placeholderView_;
    std::shared_ptr<uiui::ImageView> playingBadge_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Label> durationLabel_;
    std::shared_ptr<uiui::Button> likeButton_;
    std::shared_ptr<uiui::Button> moreButton_;
    std::shared_ptr<uiui::View> separatorView_;

    Callbacks callbacks_;
    std::string currentUrl_;
    uint64_t imageGeneration_ = 0;
    bool isPlaying_ = false;
    bool isLiked_ = false;
    bool showArtwork_ = true;
    bool showIndex_ = false;
    bool showLike_ = true;
    bool showMore_ = true;
    bool showSeparator_ = true;
};

} // namespace dtunes::ui

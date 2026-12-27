#pragma once

#include "UiUi/Interactions/FlexInteraction/FlexInteraction.h"
#include "UiUi/Views/CollectionView/CollectionViewCell.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include <memory>
#include <string_view>

namespace dtunes::ui {

// Native grouped action tile (used in Library's 2x2 action grid and Stats's 2x2 metric cards).
class ActionTileCell : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.cell.actionTile";

    ActionTileCell();
    ~ActionTileCell() override = default;

    void configure(
        std::string_view iconName,
        std::string_view title,
        std::string_view subtitle = {},
        bool useGlassMaterial = false
    );

    void prepareForReuse() override;
    ipr::Size sizeThatFits(ipr::Size size) const override;

    protected:
    void layoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void ensureSubviews();
    void updateColors();

    std::shared_ptr<uiui::View> cardView_;
    std::shared_ptr<uiui::VisualEffectView> glassView_;
    std::shared_ptr<uiui::ImageView> iconView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::FlexInteraction> flexInteraction_;
    bool useGlass_ = false;
};

} // namespace dtunes::ui

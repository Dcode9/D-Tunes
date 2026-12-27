#pragma once

#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionReusableView.h"
#include "UiUi/Views/Label/Label.h"
#include <functional>
#include <memory>
#include <string_view>

namespace dtunes::ui {

// Reusable section header supplementary view with bold title, optional subtitle, and trailing action button.
class SectionHeaderView : public uiui::CollectionReusableView {
    public:
    static inline constexpr const char *kElementKind = "dtunes.supplementary.sectionHeader";
    static inline constexpr const char *kReuseIdentifier = "dtunes.header.section";

    SectionHeaderView();
    ~SectionHeaderView() override = default;

    void configure(
        std::string_view title,
        std::string_view subtitle = {},
        std::string_view actionTitle = {},
        std::function<void()> onAction = {}
    );

    void prepareForReuse() override;
    ipr::Size sizeThatFits(ipr::Size size) const override;

    protected:
    void layoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void ensureSubviews();
    void updateColors();

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> actionButton_;
    std::function<void()> onAction_;
    bool hasSubtitle_ = false;
    bool hasAction_ = false;
};

} // namespace dtunes::ui

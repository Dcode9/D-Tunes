#include "components/ActionTileCell.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "core/Icons.h"
#include <algorithm>

namespace dtunes::ui {

namespace {
constexpr double kCardCornerRadius = 14.0;
constexpr double kPadding = 14.0;
constexpr double kIconSize = 22.0;
constexpr double kTileHeight = 90.0;
} // namespace

ActionTileCell::ActionTileCell() = default;

void ActionTileCell::ensureSubviews() {
    if (cardView_) {
        return;
    }

    auto content = contentView();
    content->setBackgroundColor(uiui::Color::clear());

    cardView_ = std::make_shared<uiui::View>();
    cardView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    cardView_->layer()->setCornerRadius(kCardCornerRadius);
    cardView_->setClipsToBounds(true);
    cardView_->setUserInteractionEnabled(false);
    content->addSubview(cardView_);

    auto glass = uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular);
    glass->setInteractive(true);
    glassView_ = std::make_shared<uiui::VisualEffectView>(glass);
    glassView_->setContinuousCornerRadius(kCardCornerRadius);
    glassView_->setUserInteractionEnabled(false);
    glassView_->setHidden(true);
    content->addSubview(glassView_);

    iconView_ = std::make_shared<uiui::ImageView>();
    iconView_->setContentGravity(ipr::ContentGravity::Center);
    iconView_->setUserInteractionEnabled(false);
    content->addSubview(iconView_);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline).withWeight(uiui::FontWeight::Semibold));
    titleLabel_->setNumberOfLines(1);
    titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    titleLabel_->setAdjustsFontForContentSizeCategory(true);
    titleLabel_->setUserInteractionEnabled(false);
    content->addSubview(titleLabel_);

    subtitleLabel_ = std::make_shared<uiui::Label>();
    subtitleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
    subtitleLabel_->setNumberOfLines(1);
    subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    subtitleLabel_->setAdjustsFontForContentSizeCategory(true);
    subtitleLabel_->setUserInteractionEnabled(false);
    content->addSubview(subtitleLabel_);

    flexInteraction_ = std::make_shared<uiui::FlexInteraction>();
    flexInteraction_->setPreferredVariant(uiui::FlexVariant::Small);
    flexInteraction_->setPreferredActivationMode(uiui::FlexActivationMode::OnContact);
    content->addInteraction(flexInteraction_);

    updateColors();
}

void ActionTileCell::updateColors() {
    if (!cardView_) {
        return;
    }
    cardView_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    iconView_->setTintColor(tintColor());
    titleLabel_->setTextColor(uiui::Color::label());
    subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
}

void ActionTileCell::configure(
    std::string_view iconName,
    std::string_view title,
    std::string_view subtitle,
    bool useGlassMaterial
) {
    ensureSubviews();
    useGlass_ = useGlassMaterial;

    cardView_->setHidden(useGlass_);
    glassView_->setHidden(!useGlass_);

    iconView_->setImage(
        systemIcon(iconName, 20.0, uiui::ImageSymbolWeight::Semibold, uiui::ImageSymbolScale::Medium)
    );
    titleLabel_->setText(std::string(title));
    subtitleLabel_->setText(std::string(subtitle));
    subtitleLabel_->setHidden(subtitle.empty());

    updateColors();
    setNeedsLayout();
}

void ActionTileCell::prepareForReuse() {
    CollectionViewCell::prepareForReuse();
    useGlass_ = false;
    if (cardView_) {
        cardView_->setHidden(false);
        glassView_->setHidden(true);
        iconView_->setImage(nullptr);
        titleLabel_->setText({});
        subtitleLabel_->setText({});
        subtitleLabel_->setHidden(false);
    }
}

ipr::Size ActionTileCell::sizeThatFits(ipr::Size size) const {
    return {std::max(120.0, size.width), kTileHeight};
}

void ActionTileCell::layoutSubviews() {
    CollectionViewCell::layoutSubviews();
    if (!cardView_) {
        return;
    }

    const auto size = bounds().size;
    const ipr::Rect fullBounds{0.0, 0.0, size.width, size.height};
    cardView_->setFrame(fullBounds);
    glassView_->setFrame(fullBounds);

    const double innerWidth = std::max(0.0, size.width - kPadding * 2.0);
    iconView_->setFrame({kPadding, kPadding, kIconSize, kIconSize});

    const bool hasSubtitle = !subtitleLabel_->isHidden();
    if (hasSubtitle) {
        const double minTitleY = kPadding + kIconSize + 6.0;
        const double idealSubY = size.height - kPadding - 15.0;
        const double titleY = std::max(minTitleY, idealSubY - 20.0);
        const double subY = titleY + 20.0;
        titleLabel_->setFrame({kPadding, titleY, innerWidth, 19.0});
        subtitleLabel_->setFrame({kPadding, subY, innerWidth, 15.0});
    } else {
        const double titleY = std::max(kPadding + kIconSize + 8.0, size.height - kPadding - 19.0);
        titleLabel_->setFrame({kPadding, titleY, innerWidth, 19.0});
        subtitleLabel_->setFrame({0.0, 0.0, 0.0, 0.0});
    }
}

void ActionTileCell::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    CollectionViewCell::traitCollectionDidChange(previous);
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        updateColors();
    }
}

} // namespace dtunes::ui

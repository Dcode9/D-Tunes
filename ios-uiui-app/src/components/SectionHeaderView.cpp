#include "components/SectionHeaderView.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include <algorithm>
#include <cmath>

namespace dtunes::ui {

namespace {
constexpr double kSideInset = 16.0;
constexpr double kTopInset = 10.0;
constexpr double kBottomInset = 6.0;
constexpr double kTitleHeight = 26.0;
constexpr double kSubtitleHeight = 16.0;
constexpr double kSubtitleGap = 2.0;
} // namespace

SectionHeaderView::SectionHeaderView() = default;

void SectionHeaderView::ensureSubviews() {
    if (titleLabel_) {
        return;
    }

    setBackgroundColor(uiui::Color::clear());

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Title2).withWeight(uiui::FontWeight::Bold));
    titleLabel_->setNumberOfLines(1);
    titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    titleLabel_->setAdjustsFontForContentSizeCategory(true);
    titleLabel_->setUserInteractionEnabled(false);
    addSubview(titleLabel_);

    subtitleLabel_ = std::make_shared<uiui::Label>();
    subtitleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Footnote));
    subtitleLabel_->setNumberOfLines(1);
    subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    subtitleLabel_->setAdjustsFontForContentSizeCategory(true);
    subtitleLabel_->setUserInteractionEnabled(false);
    subtitleLabel_->setHidden(true);
    addSubview(subtitleLabel_);

    auto weakSelf = std::weak_ptr<SectionHeaderView>(
        std::static_pointer_cast<SectionHeaderView>(shared_from_this())
    );
    actionButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    actionButton_->setHidden(true);
    actionButton_->setAction([weakSelf](std::shared_ptr<uiui::Control>) {
        if (auto self = weakSelf.lock(); self && self->onAction_) {
            self->onAction_();
        }
    });
    addSubview(actionButton_);

    updateColors();
}

void SectionHeaderView::updateColors() {
    if (!titleLabel_) {
        return;
    }
    titleLabel_->setTextColor(uiui::Color::label());
    subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
    actionButton_->setTintColor(tintColor());
}

void SectionHeaderView::configure(
    std::string_view title,
    std::string_view subtitle,
    std::string_view actionTitle,
    std::function<void()> onAction
) {
    ensureSubviews();
    titleLabel_->setText(std::string(title));

    hasSubtitle_ = !subtitle.empty();
    subtitleLabel_->setText(std::string(subtitle));
    subtitleLabel_->setHidden(!hasSubtitle_);

    hasAction_ = !actionTitle.empty();
    onAction_ = std::move(onAction);
    if (hasAction_) {
        uiui::ButtonConfiguration cfg;
        cfg.style = uiui::ButtonConfiguration::Style::Plain;
        cfg.title = std::string(actionTitle);
        cfg.fontSize = 15.0;
        cfg.contentInsets = {4.0, 6.0, 4.0, 0.0};
        actionButton_->setConfiguration(cfg);
    } else {
        actionButton_->setConfiguration(std::nullopt);
    }
    actionButton_->setHidden(!hasAction_);

    updateColors();
    setNeedsLayout();
}

void SectionHeaderView::prepareForReuse() {
    CollectionReusableView::prepareForReuse();
    hasSubtitle_ = false;
    hasAction_ = false;
    onAction_ = {};
    if (titleLabel_) {
        titleLabel_->setText({});
        subtitleLabel_->setText({});
        subtitleLabel_->setHidden(true);
        actionButton_->setConfiguration(std::nullopt);
        actionButton_->setHidden(true);
    }
}

ipr::Size SectionHeaderView::sizeThatFits(ipr::Size size) const {
    const double height = kTopInset + kTitleHeight + (hasSubtitle_ ? (kSubtitleGap + kSubtitleHeight) : 0.0) + kBottomInset;
    return {std::max(160.0, size.width), height};
}

void SectionHeaderView::layoutSubviews() {
    CollectionReusableView::layoutSubviews();
    if (!titleLabel_) {
        return;
    }

    const auto size = bounds().size;
    double trailingX = size.width - kSideInset;
    if (hasAction_) {
        const auto fit = actionButton_->sizeThatFits({140.0, 32.0});
        const double btnW = std::min(140.0, std::max(44.0, fit.width));
        const double btnH = 44.0;
        trailingX -= btnW;
        actionButton_->setFrame({
            trailingX,
            std::floor(kTopInset + (kTitleHeight - btnH) * 0.5),
            btnW,
            btnH
        });
        trailingX -= 8.0;
    }

    const double textWidth = std::max(0.0, trailingX - kSideInset);
    titleLabel_->setFrame({kSideInset, kTopInset, textWidth, kTitleHeight});
    if (hasSubtitle_) {
        subtitleLabel_->setFrame({
            kSideInset,
            kTopInset + kTitleHeight + kSubtitleGap,
            std::max(0.0, size.width - kSideInset * 2.0),
            kSubtitleHeight
        });
    } else {
        subtitleLabel_->setFrame({0.0, 0.0, 0.0, 0.0});
    }
}

void SectionHeaderView::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    CollectionReusableView::traitCollectionDidChange(previous);
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        updateColors();
    }
}

} // namespace dtunes::ui

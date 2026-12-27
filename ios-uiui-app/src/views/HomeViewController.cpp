#include "views/HomeViewController.h"

#include "UiUi/Controllers/NavigationController/NavigationController.h"
#include "UiUi/Interactions/FlexInteraction/FlexInteraction.h"
#include "UiUi/Views/ActivityIndicatorView/ActivityIndicatorView.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionViewCell.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutItem.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutSection.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/NavigationBar/NavigationBar.h"
#include "UiUi/Views/NavigationItem/NavigationItem.h"
#include "components/ArtworkCell.h"
#include "components/MiniPlayerView.h"
#include "components/SectionHeaderView.h"
#include "components/SongRowCell.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include "core/JsBridge.h"
#include "shell/AppRootController.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace dtunes::ui {

namespace {

constexpr double kMaxReadableColumnWidth = 1040.0;
constexpr double kWideBreakpointWidth = 640.0;
constexpr double kCompactSideInset = 16.0;
constexpr double kWideMinSideInset = 24.0;

double horizontalInsetForWidth(double width) {
    if (width <= kWideBreakpointWidth) {
        return kCompactSideInset;
    }
    return std::max(kWideMinSideInset, (width - kMaxReadableColumnWidth) * 0.5);
}

double trackCardWidthForWidth(double width) {
    return width >= 760.0 ? 176.0 : 156.0;
}

double mixCardWidthForWidth(double width) {
    return width >= 760.0 ? 184.0 : 168.0;
}

std::shared_ptr<const uiui::Image> barIcon(std::string_view name) {
    return systemIcon(name, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large);
}

std::shared_ptr<uiui::Button> makePlainSymbolButton(
    std::string_view iconName,
    double pointSize,
    uiui::Color tint,
    std::function<void()> onTap
) {
    auto button = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    button->setImage(systemIcon(iconName, pointSize, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium));
    button->setTintColor(tint);
    button->setAction([fn = std::move(onTap)](const std::shared_ptr<uiui::Control> &) {
        if (fn) {
            fn();
        }
    });
    return button;
}

// ============================================================================
// Native Grouped Wrapped 2026 Banner Cell (no neon web styling / no heavy borders)
// ============================================================================

class WrappedBannerCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.home.wrappedBanner";

    WrappedBannerCell() = default;

    void configure(
        const WrappedCardState &wrapped,
        std::function<void()> onOpen,
        std::function<void()> onDismiss
    ) {
        ensureSubviews();
        onOpen_ = std::move(onOpen);
        onDismiss_ = std::move(onDismiss);
        titleLabel_->setText(wrapped.title.empty() ? "D'Tunes Wrapped 2026" : wrapped.title);
        subtitleLabel_->setText(
            wrapped.subtitle.empty()
                ? "See your top tracks, artists & listening milestones"
                : wrapped.subtitle
        );
        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        onOpen_ = {};
        onDismiss_ = {};
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const double width = size.width > 0.0 ? size.width : 358.0;
        return {width, width >= 600.0 ? 84.0 : 88.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double w = bounds.size.width;
        const double h = bounds.size.height;
        cardView_->setFrame({0.0, 0.0, w, h});

        const double pad = 12.0;
        const double iconBoxSize = 40.0;
        iconContainer_->setFrame({pad, std::floor((h - iconBoxSize) * 0.5), iconBoxSize, iconBoxSize});
        iconView_->setFrame({9.0, 9.0, 22.0, 22.0});

        const double dismissSize = 26.0;
        const double dismissX = w - 8.0 - dismissSize;
        dismissButton_->setFrame({dismissX, std::floor((h - dismissSize) * 0.5), dismissSize, dismissSize});

        const double openW = 54.0;
        const double openH = 28.0;
        const double openX = dismissX - 4.0 - openW;
        openButton_->setFrame({
            openX,
            std::floor((h - openH) * 0.5),
            openW,
            openH
        });

        const double textX = pad + iconBoxSize + 10.0;
        const double textMaxW = std::max(40.0, openX - 8.0 - textX);
        const auto titleSize = titleLabel_->sizeThatFits({textMaxW, 24.0});
        const auto subSize = subtitleLabel_->sizeThatFits({textMaxW, 36.0});
        const double textBlockH = titleSize.height + 2.0 + std::min(subSize.height, 34.0);
        const double textY = std::floor((h - textBlockH) * 0.5);
        titleLabel_->setFrame({textX, textY, textMaxW, titleSize.height});
        subtitleLabel_->setFrame({textX, textY + titleSize.height + 2.0, textMaxW, std::min(subSize.height, 34.0)});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (cardView_) {
            return;
        }
        auto content = contentView();

        cardView_ = std::make_shared<uiui::View>();
        cardView_->layer()->setCornerRadius(16.0);
        cardView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        cardView_->setClipsToBounds(true);
        cardView_->setUserInteractionEnabled(false);
        content->addSubview(cardView_);

        iconContainer_ = std::make_shared<uiui::View>();
        iconContainer_->layer()->setCornerRadius(10.0);
        iconContainer_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        iconContainer_->setUserInteractionEnabled(false);
        cardView_->addSubview(iconContainer_);

        iconView_ = std::make_shared<uiui::ImageView>();
        iconView_->setContentGravity(ipr::ContentGravity::ResizeAspect);
        iconView_->setUserInteractionEnabled(false);
        iconContainer_->addSubview(iconView_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Semibold));
        titleLabel_->setNumberOfLines(1);
        titleLabel_->setAdjustsFontSizeToFitWidth(true);
        titleLabel_->setMinimumScaleFactor(0.85);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        titleLabel_->setUserInteractionEnabled(false);
        content->addSubview(titleLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::systemFont(12.5, uiui::FontWeight::Regular));
        subtitleLabel_->setNumberOfLines(2);
        subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        subtitleLabel_->setUserInteractionEnabled(false);
        content->addSubview(subtitleLabel_);

        openButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration openCfg;
        openCfg.style = uiui::ButtonConfiguration::Style::Tinted;
        openCfg.title = "Open";
        openCfg.fontSize = 13.0;
        openCfg.cornerRadius = 14.0;
        openCfg.contentInsets = {4.0, 8.0, 4.0, 8.0};
        openButton_->setConfiguration(openCfg);
        openButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onOpen_) {
                onOpen_();
            }
        });
        content->addSubview(openButton_);

        dismissButton_ = makePlainSymbolButton(
            IconName::Xmark,
            13.0,
            uiui::Color::tertiaryLabel(),
            [this]() {
                if (onDismiss_) {
                    onDismiss_();
                }
            }
        );
        content->addSubview(dismissButton_);

        flex_ = std::make_shared<uiui::FlexInteraction>();
        addInteraction(flex_);
        updateColors();
    }

    void updateColors() {
        if (!cardView_) {
            return;
        }
        cardView_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        iconContainer_->setBackgroundColor(uiui::Color::systemBlue().withAlphaComponent(0.14f));
        iconView_->setImage(
            systemIconTinted(IconName::GiftFill, uiui::Color::systemBlue(), 22.0, uiui::ImageSymbolWeight::Medium)
        );
        titleLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        dismissButton_->setTintColor(uiui::Color::tertiaryLabel());
    }

    std::shared_ptr<uiui::View> cardView_;
    std::shared_ptr<uiui::View> iconContainer_;
    std::shared_ptr<uiui::ImageView> iconView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> openButton_;
    std::shared_ptr<uiui::Button> dismissButton_;
    std::shared_ptr<uiui::FlexInteraction> flex_;
    std::function<void()> onOpen_;
    std::function<void()> onDismiss_;
};

// ============================================================================
// Native Grouped AI Hub Sign-In Card Cell
// ============================================================================

class SignInPromptCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.home.signInPrompt";

    SignInPromptCell() = default;

    void configure(std::function<void()> onSignIn) {
        ensureSubviews();
        onSignIn_ = std::move(onSignIn);
        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        onSignIn_ = {};
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const double width = size.width > 0.0 ? size.width : 358.0;
        return {width, width >= 620.0 ? 98.0 : 156.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double w = bounds.size.width;
        const double h = bounds.size.height;
        cardView_->setFrame({0.0, 0.0, w, h});

        const double pad = 16.0;
        const double iconBox = 44.0;
        if (w >= 620.0) {
            iconContainer_->setFrame({pad, std::floor((h - iconBox) * 0.5), iconBox, iconBox});
            iconView_->setFrame({10.0, 10.0, 24.0, 24.0});

            const double btnW = 112.0;
            const double btnH = 40.0;
            const double btnX = w - pad - btnW;
            signInButton_->setFrame({btnX, std::floor((h - btnH) * 0.5), btnW, btnH});

            const double textX = pad + iconBox + 14.0;
            const double textW = std::max(80.0, btnX - 16.0 - textX);
            const auto tSize = titleLabel_->sizeThatFits({textW, 26.0});
            const auto sSize = subtitleLabel_->sizeThatFits({textW, 44.0});
            const double blockH = tSize.height + 4.0 + sSize.height;
            const double textY = std::floor((h - blockH) * 0.5);
            titleLabel_->setFrame({textX, textY, textW, tSize.height});
            subtitleLabel_->setFrame({textX, textY + tSize.height + 4.0, textW, sSize.height});
        } else {
            iconContainer_->setFrame({pad, pad, iconBox, iconBox});
            iconView_->setFrame({10.0, 10.0, 24.0, 24.0});

            const double textX = pad + iconBox + 12.0;
            const double textW = std::max(80.0, w - pad - textX);
            const auto tSize = titleLabel_->sizeThatFits({textW, 28.0});
            const auto sSize = subtitleLabel_->sizeThatFits({textW, 56.0});
            titleLabel_->setFrame({textX, pad - 1.0, textW, tSize.height});
            subtitleLabel_->setFrame({textX, pad + tSize.height + 3.0, textW, std::min(sSize.height, 48.0)});

            const double btnH = 40.0;
            signInButton_->setFrame({pad, h - pad - btnH, std::max(80.0, w - pad * 2.0), btnH});
        }
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (cardView_) {
            return;
        }
        auto content = contentView();

        cardView_ = std::make_shared<uiui::View>();
        cardView_->layer()->setCornerRadius(16.0);
        cardView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        cardView_->setClipsToBounds(true);
        cardView_->setUserInteractionEnabled(false);
        content->addSubview(cardView_);

        iconContainer_ = std::make_shared<uiui::View>();
        iconContainer_->layer()->setCornerRadius(11.0);
        iconContainer_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        iconContainer_->setUserInteractionEnabled(false);
        cardView_->addSubview(iconContainer_);

        iconView_ = std::make_shared<uiui::ImageView>();
        iconView_->setContentGravity(ipr::ContentGravity::ResizeAspect);
        iconView_->setUserInteractionEnabled(false);
        iconContainer_->addSubview(iconView_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setText("Your Music, Tailored For You");
        titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
        titleLabel_->setNumberOfLines(1);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        titleLabel_->setUserInteractionEnabled(false);
        content->addSubview(titleLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setText(
            "Sign in with D'Verse to unlock daily mixes tuned to your listening history and liked tracks."
        );
        subtitleLabel_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
        subtitleLabel_->setNumberOfLines(3);
        subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        subtitleLabel_->setUserInteractionEnabled(false);
        content->addSubview(subtitleLabel_);

        signInButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration cfg;
        cfg.style = uiui::ButtonConfiguration::Style::Filled;
        cfg.title = "Sign In";
        cfg.fontSize = 15.0;
        cfg.cornerRadius = 10.0;
        cfg.contentInsets = {8.0, 18.0, 8.0, 18.0};
        signInButton_->setConfiguration(cfg);
        signInButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onSignIn_) {
                onSignIn_();
            }
        });
        content->addSubview(signInButton_);

        updateColors();
    }

    void updateColors() {
        if (!cardView_) {
            return;
        }
        cardView_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        iconContainer_->setBackgroundColor(uiui::Color::systemBlue().withAlphaComponent(0.12f));
        iconView_->setImage(
            systemIconTinted(IconName::Sparkles, uiui::Color::systemBlue(), 22.0, uiui::ImageSymbolWeight::Medium)
        );
        titleLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
    }

    std::shared_ptr<uiui::View> cardView_;
    std::shared_ptr<uiui::View> iconContainer_;
    std::shared_ptr<uiui::ImageView> iconView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> signInButton_;
    std::function<void()> onSignIn_;
};

// ============================================================================
// Native Grouped Loading / Empty Status Card Cell
// ============================================================================

class StatusCardCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.home.statusCard";

    StatusCardCell() = default;

    void configureLoading(const std::string &message) {
        ensureSubviews();
        onAction_ = {};
        spinner_->setHidden(false);
        spinner_->startAnimating();
        actionButton_->setHidden(true);
        messageLabel_->setText(message);
        updateColors();
        setNeedsLayout();
    }

    void configureEmpty(
        const std::string &message,
        const std::string &actionTitle,
        std::function<void()> onAction
    ) {
        ensureSubviews();
        spinner_->stopAnimating();
        spinner_->setHidden(true);
        messageLabel_->setText(message);
        onAction_ = std::move(onAction);
        if (!actionTitle.empty() && onAction_) {
            uiui::ButtonConfiguration cfg;
            cfg.style = uiui::ButtonConfiguration::Style::Tinted;
            cfg.title = actionTitle;
            cfg.fontSize = 14.0;
            cfg.cornerRadius = 10.0;
            cfg.contentInsets = {6.0, 14.0, 6.0, 14.0};
            actionButton_->setConfiguration(cfg);
            actionButton_->setHidden(false);
        } else {
            actionButton_->setHidden(true);
        }
        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        if (spinner_) {
            spinner_->stopAnimating();
        }
        onAction_ = {};
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const bool hasButton = actionButton_ && !actionButton_->isHidden();
        return {size.width > 0.0 ? size.width : 358.0, hasButton ? 112.0 : 88.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double w = bounds.size.width;
        const double h = bounds.size.height;
        cardView_->setFrame({0.0, 0.0, w, h});

        const double pad = 16.0;
        const double maxTextW = std::max(40.0, w - pad * 2.0);
        const auto msgSize = messageLabel_->sizeThatFits({maxTextW, 44.0});
        if (!spinner_->isHidden()) {
            const double sp = 22.0;
            const double blockH = sp + 10.0 + msgSize.height;
            const double top = std::floor((h - blockH) * 0.5);
            spinner_->setFrame({std::floor((w - sp) * 0.5), top, sp, sp});
            messageLabel_->setFrame({pad, top + sp + 10.0, maxTextW, msgSize.height});
        } else if (!actionButton_->isHidden()) {
            const double btnW = 148.0;
            const double btnH = 34.0;
            const double blockH = msgSize.height + 12.0 + btnH;
            const double top = std::floor((h - blockH) * 0.5);
            messageLabel_->setFrame({pad, top, maxTextW, msgSize.height});
            actionButton_->setFrame({std::floor((w - btnW) * 0.5), top + msgSize.height + 12.0, btnW, btnH});
        } else {
            messageLabel_->setFrame({pad, std::floor((h - msgSize.height) * 0.5), maxTextW, msgSize.height});
        }
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (cardView_) {
            return;
        }
        auto content = contentView();

        cardView_ = std::make_shared<uiui::View>();
        cardView_->layer()->setCornerRadius(16.0);
        cardView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        cardView_->setClipsToBounds(true);
        cardView_->setUserInteractionEnabled(false);
        content->addSubview(cardView_);

        spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Medium);
        spinner_->setHidesWhenStopped(true);
        content->addSubview(spinner_);

        messageLabel_ = std::make_shared<uiui::Label>();
        messageLabel_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Regular));
        messageLabel_->setTextAlignment(uiui::TextAlignment::Center);
        messageLabel_->setNumberOfLines(2);
        messageLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        messageLabel_->setUserInteractionEnabled(false);
        content->addSubview(messageLabel_);

        actionButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        actionButton_->setHidden(true);
        actionButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onAction_) {
                onAction_();
            }
        });
        content->addSubview(actionButton_);

        updateColors();
    }

    void updateColors() {
        if (!cardView_) {
            return;
        }
        cardView_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        messageLabel_->setTextColor(uiui::Color::secondaryLabel());
    }

    std::shared_ptr<uiui::View> cardView_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
    std::shared_ptr<uiui::Label> messageLabel_;
    std::shared_ptr<uiui::Button> actionButton_;
    std::function<void()> onAction_;
};

// ============================================================================
// Daily Mix Action Strip Cell (Refresh, Vibe Mix, Report AI Output)
// ============================================================================

class DailyMixToolbarCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.home.mixToolbar";

    DailyMixToolbarCell() = default;

    void configure(
        bool refreshing,
        std::function<void()> onRefresh,
        std::function<void()> onVibeMix,
        std::function<void()> onReportAi
    ) {
        ensureSubviews();
        refreshing_ = refreshing;
        onRefresh_ = std::move(onRefresh);
        onVibeMix_ = std::move(onVibeMix);
        onReportAi_ = std::move(onReportAi);

        refreshButton_->setEnabled(!refreshing);
        if (refreshing) {
            spinner_->setHidden(false);
            spinner_->startAnimating();
        } else {
            spinner_->stopAnimating();
            spinner_->setHidden(true);
        }

        uiui::ButtonConfiguration refreshCfg;
        refreshCfg.style = uiui::ButtonConfiguration::Style::Gray;
        refreshCfg.title = refreshing ? "Refreshing" : "Refresh";
        refreshCfg.image = refreshing
                               ? nullptr
                               : systemIcon(IconName::ArrowClockwise, 13.0, uiui::ImageSymbolWeight::Medium);
        refreshCfg.imagePadding = 5.0;
        refreshCfg.fontSize = 13.0;
        refreshCfg.cornerRadius = 15.0;
        refreshCfg.contentInsets = {5.0, 12.0, 5.0, 12.0};
        refreshButton_->setConfiguration(refreshCfg);

        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        if (spinner_) {
            spinner_->stopAnimating();
        }
        onRefresh_ = {};
        onVibeMix_ = {};
        onReportAi_ = {};
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {size.width > 0.0 ? size.width : 358.0, 34.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double w = bounds.size.width;
        const double h = bounds.size.height;
        const double btnH = 30.0;
        const double y = std::floor((h - btnH) * 0.5);

        const double refreshW = refreshing_ ? 106.0 : 96.0;
        refreshButton_->setFrame({0.0, y, refreshW, btnH});
        spinner_->setFrame({refreshW + 6.0, std::floor((h - 16.0) * 0.5), 16.0, 16.0});

        const double vibeX = refreshing_ ? (refreshW + 28.0) : (refreshW + 8.0);
        const double vibeW = 102.0;
        vibeButton_->setFrame({vibeX, y, vibeW, btnH});

        const double reportW = 86.0;
        if (w - reportW > vibeX + vibeW + 6.0) {
            reportButton_->setHidden(false);
            reportButton_->setFrame({w - reportW, y, reportW, btnH});
        } else {
            reportButton_->setHidden(true);
        }
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (refreshButton_) {
            return;
        }
        auto content = contentView();

        refreshButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        refreshButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onRefresh_) {
                onRefresh_();
            }
        });
        content->addSubview(refreshButton_);

        spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Medium);
        spinner_->setHidesWhenStopped(true);
        content->addSubview(spinner_);

        vibeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration vibeCfg;
        vibeCfg.style = uiui::ButtonConfiguration::Style::Tinted;
        vibeCfg.title = "Vibe Mix";
        vibeCfg.image = systemIcon(IconName::Sparkles, 13.0, uiui::ImageSymbolWeight::Medium);
        vibeCfg.imagePadding = 5.0;
        vibeCfg.fontSize = 13.0;
        vibeCfg.cornerRadius = 15.0;
        vibeCfg.contentInsets = {5.0, 12.0, 5.0, 12.0};
        vibeButton_->setConfiguration(vibeCfg);
        vibeButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onVibeMix_) {
                onVibeMix_();
            }
        });
        content->addSubview(vibeButton_);

        reportButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration reportCfg;
        reportCfg.style = uiui::ButtonConfiguration::Style::Plain;
        reportCfg.title = "Report AI";
        reportCfg.image = systemIcon(IconName::ExclamationmarkTriangle, 12.0, uiui::ImageSymbolWeight::Regular);
        reportCfg.imagePadding = 4.0;
        reportCfg.fontSize = 12.0;
        reportCfg.contentInsets = {4.0, 6.0, 4.0, 6.0};
        reportCfg.foregroundColor = uiui::Color::secondaryLabel();
        reportButton_->setConfiguration(reportCfg);
        reportButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onReportAi_) {
                onReportAi_();
            }
        });
        content->addSubview(reportButton_);

        updateColors();
    }

    void updateColors() {
        if (reportButton_) {
            reportButton_->setTintColor(uiui::Color::secondaryLabel());
        }
    }

    std::shared_ptr<uiui::Button> refreshButton_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
    std::shared_ptr<uiui::Button> vibeButton_;
    std::shared_ptr<uiui::Button> reportButton_;
    bool refreshing_ = false;
    std::function<void()> onRefresh_;
    std::function<void()> onVibeMix_;
    std::function<void()> onReportAi_;
};

// ============================================================================
// Daily Mix Shelf Card Cell (Artwork + Title/Subtitle + Play + ThumbsUp/Down)
// ============================================================================

class MixShelfCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.home.mixCard";

    MixShelfCell() = default;

    void configure(
        const MixCard &mix,
        std::function<void()> onPlay,
        std::function<void()> onThumbUp,
        std::function<void()> onThumbDown
    ) {
        ensureSubviews();
        onPlay_ = std::move(onPlay);
        onThumbUp_ = std::move(onThumbUp);
        onThumbDown_ = std::move(onThumbDown);
        userRating_ = mix.userRating;

        titleLabel_->setText(mix.title.empty() ? "Daily Mix" : mix.title);
        std::string sub = !mix.subtitle.empty() ? mix.subtitle : mix.reason;
        if (sub.empty() && mix.trackCount > 0) {
            sub = std::to_string(mix.trackCount) + " songs";
        }
        subtitleLabel_->setText(sub);

        std::string url = mix.artworkUrl;
        if (url.empty() && !mix.tracks.empty()) {
            url = mix.tracks.front().artworkUrl;
        }
        loadArtwork(url);
        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        ++imageGen_;
        currentUrl_.clear();
        if (artworkView_) {
            artworkView_->setImage(nullptr);
        }
        if (placeholderView_) {
            placeholderView_->setHidden(false);
        }
        onPlay_ = {};
        onThumbUp_ = {};
        onThumbDown_ = {};
        userRating_ = 0;
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const double w = size.width > 0.0 ? size.width : 168.0;
        return {w, w + 84.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double w = bounds.size.width;
        artworkContainer_->setFrame({0.0, 0.0, w, w});
        artworkView_->setFrame({0.0, 0.0, w, w});
        const double ph = 36.0;
        placeholderView_->setFrame({std::floor((w - ph) * 0.5), std::floor((w - ph) * 0.5), ph, ph});

        double y = w + 6.0;
        titleLabel_->setFrame({0.0, y, w, 19.0});
        y += 19.0;
        subtitleLabel_->setFrame({0.0, y, w, 16.0});
        y += 22.0;

        const double playW = 66.0;
        const double btnH = 28.0;
        playButton_->setFrame({0.0, y, playW, btnH});

        const double iconBtnSize = 28.0;
        thumbDownButton_->setFrame({w - iconBtnSize, y, iconBtnSize, btnH});
        thumbUpButton_->setFrame({w - iconBtnSize * 2.0 - 4.0, y, iconBtnSize, btnH});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (artworkContainer_) {
            return;
        }
        auto content = contentView();

        artworkContainer_ = std::make_shared<uiui::View>();
        artworkContainer_->layer()->setCornerRadius(12.0);
        artworkContainer_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        artworkContainer_->setClipsToBounds(true);
        artworkContainer_->setUserInteractionEnabled(false);
        content->addSubview(artworkContainer_);

        placeholderView_ = std::make_shared<uiui::ImageView>();
        placeholderView_->setContentGravity(ipr::ContentGravity::ResizeAspect);
        placeholderView_->setUserInteractionEnabled(false);
        artworkContainer_->addSubview(placeholderView_);

        artworkView_ = std::make_shared<uiui::ImageView>();
        artworkView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        artworkView_->setUserInteractionEnabled(false);
        artworkContainer_->addSubview(artworkView_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Semibold));
        titleLabel_->setNumberOfLines(1);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        titleLabel_->setUserInteractionEnabled(false);
        content->addSubview(titleLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Regular));
        subtitleLabel_->setNumberOfLines(1);
        subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        subtitleLabel_->setUserInteractionEnabled(false);
        content->addSubview(subtitleLabel_);

        playButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration playCfg;
        playCfg.style = uiui::ButtonConfiguration::Style::Tinted;
        playCfg.title = "Play";
        playCfg.image = systemIcon(IconName::PlayFill, 11.0, uiui::ImageSymbolWeight::Semibold);
        playCfg.imagePadding = 4.0;
        playCfg.fontSize = 12.0;
        playCfg.cornerRadius = 14.0;
        playCfg.contentInsets = {3.0, 10.0, 3.0, 10.0};
        playButton_->setConfiguration(playCfg);
        playButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onPlay_) {
                onPlay_();
            }
        });
        content->addSubview(playButton_);

        thumbUpButton_ = makePlainSymbolButton(
            IconName::HandThumbsUp,
            13.5,
            uiui::Color::secondaryLabel(),
            [this]() {
                if (onThumbUp_) {
                    onThumbUp_();
                }
            }
        );
        content->addSubview(thumbUpButton_);

        thumbDownButton_ = makePlainSymbolButton(
            IconName::HandThumbsDown,
            13.5,
            uiui::Color::secondaryLabel(),
            [this]() {
                if (onThumbDown_) {
                    onThumbDown_();
                }
            }
        );
        content->addSubview(thumbDownButton_);

        flex_ = std::make_shared<uiui::FlexInteraction>();
        addInteraction(flex_);
        updateColors();
    }

    void updateColors() {
        if (!artworkContainer_) {
            return;
        }
        artworkContainer_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        placeholderView_->setImage(
            systemIconTinted(IconName::Sparkles, uiui::Color::tertiaryLabel(), 32.0, uiui::ImageSymbolWeight::Regular)
        );
        titleLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        thumbUpButton_->setTintColor(
            userRating_ > 0 ? uiui::Color::systemBlue() : uiui::Color::secondaryLabel()
        );
        thumbDownButton_->setTintColor(
            userRating_ < 0 ? uiui::Color::systemRed() : uiui::Color::secondaryLabel()
        );
    }

    void loadArtwork(std::string_view url) {
        if (url == currentUrl_) {
            return;
        }
        currentUrl_ = std::string(url);
        const uint64_t gen = ++imageGen_;
        if (currentUrl_.empty()) {
            artworkView_->setImage(nullptr);
            placeholderView_->setHidden(false);
            return;
        }
        const auto weak = std::weak_ptr<MixShelfCell>(std::static_pointer_cast<MixShelfCell>(shared_from_this()));
        auto cached = ImageLoader::shared().load(
            currentUrl_,
            ArtworkBucket::Card,
            [weak, gen](std::shared_ptr<const uiui::Image> image) {
                auto self = weak.lock();
                if (!self || self->imageGen_ != gen) {
                    return;
                }
                if (image) {
                    self->artworkView_->setImage(std::move(image));
                    self->placeholderView_->setHidden(true);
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

    std::shared_ptr<uiui::View> artworkContainer_;
    std::shared_ptr<uiui::ImageView> placeholderView_;
    std::shared_ptr<uiui::ImageView> artworkView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> playButton_;
    std::shared_ptr<uiui::Button> thumbUpButton_;
    std::shared_ptr<uiui::Button> thumbDownButton_;
    std::shared_ptr<uiui::FlexInteraction> flex_;
    std::function<void()> onPlay_;
    std::function<void()> onThumbUp_;
    std::function<void()> onThumbDown_;
    std::string currentUrl_;
    uint64_t imageGen_ = 0;
    int userRating_ = 0;
};

} // namespace

// ============================================================================
// HomeViewController::Adapter
// ============================================================================

class HomeViewController::Adapter final : public uiui::CollectionViewDataSource,
                                          public uiui::CollectionViewDelegate {
    public:
    enum class SectionKind : uint8_t {
        WrappedBanner,
        DailyMixToolbar,
        DailyMixContent,
        ForYouShelf,
        QuickPicksShelf,
        TrendingShelf,
        RecentlyPlayedShelf,
    };

    explicit Adapter(std::weak_ptr<HomeViewController> owner) : owner_(std::move(owner)) {}

    void rebuild(const AppState &state) {
        wrapped_ = state.home.wrapped;
        signedIn_ = state.auth.signedIn;
        loading_ = state.home.loading;
        refreshingMixes_ = state.home.refreshingMixes;
        lastError_ = state.home.lastError;
        dailyMixes_ = state.home.dailyMixes;
        forYouSongs_ = state.home.forYouSongs;
        quickPicks_ = state.home.quickPicks;
        trending_ = state.home.trending;
        recentlyPlayed_ = !state.home.recentlyPlayed.empty()
                              ? state.home.recentlyPlayed
                              : state.playback.playHistory;

        sections_.clear();
        if (wrapped_.available && !wrappedDismissed_) {
            sections_.push_back(SectionKind::WrappedBanner);
        }
        if (signedIn_ && !dailyMixes_.empty()) {
            sections_.push_back(SectionKind::DailyMixToolbar);
        }
        sections_.push_back(SectionKind::DailyMixContent);
        if (!forYouSongs_.empty()) {
            sections_.push_back(SectionKind::ForYouShelf);
        }
        if (!quickPicks_.empty()) {
            sections_.push_back(SectionKind::QuickPicksShelf);
        }
        sections_.push_back(SectionKind::TrendingShelf);
        if (!recentlyPlayed_.empty()) {
            sections_.push_back(SectionKind::RecentlyPlayedShelf);
        }
    }

    const std::vector<SectionKind> &sections() const {
        return sections_;
    }

    bool wrappedDismissed() const {
        return wrappedDismissed_;
    }

    void dismissWrapped() {
        wrappedDismissed_ = true;
    }

    bool isDailyMixShelf(size_t sectionIndex) const {
        return sectionIndex < sections_.size() &&
               sections_[sectionIndex] == SectionKind::DailyMixContent &&
               signedIn_ && !dailyMixes_.empty();
    }

    bool isTrendingShelf(size_t sectionIndex) const {
        return sectionIndex < sections_.size() &&
               sections_[sectionIndex] == SectionKind::TrendingShelf &&
               !trending_.empty();
    }

    std::shared_ptr<uiui::CollectionLayoutSection>
    makeLayoutSection(size_t sectionIndex, const uiui::CollectionLayoutEnvironment &env) const {
        using Dimension = uiui::CollectionLayoutDimension;
        if (sectionIndex >= sections_.size()) {
            return nullptr;
        }
        const double w = env.container.effectiveContentSize().width;
        const double sideInset = horizontalInsetForWidth(w);
        const double cardContainerW = std::max(120.0, w - sideInset * 2.0);
        const auto kind = sections_[sectionIndex];

        auto makeHeader = [&](double height = 44.0) {
            auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
                {Dimension::fractionalWidth(1.0), Dimension::absolute(height)},
                SectionHeaderView::kElementKind,
                uiui::RectAlignment::Top
            );
            return header;
        };

        switch (kind) {
            case SectionKind::WrappedBanner: {
                const double h = cardContainerW >= 600.0 ? 84.0 : 88.0;
                auto item = uiui::CollectionLayoutItem::make({Dimension::fractionalWidth(1.0), Dimension::absolute(h)});
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(h)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setContentInsets({12.0, sideInset, 12.0, sideInset});
                return section;
            }
            case SectionKind::DailyMixToolbar: {
                auto item = uiui::CollectionLayoutItem::make({Dimension::fractionalWidth(1.0), Dimension::absolute(34.0)});
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(34.0)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setContentInsets({6.0, sideInset, 4.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(60.0)});
                return section;
            }
            case SectionKind::DailyMixContent: {
                if (signedIn_ && !dailyMixes_.empty()) {
                    const double cardW = mixCardWidthForWidth(w);
                    const double cardH = cardW + 84.0;
                    auto item = uiui::CollectionLayoutItem::make(
                        {Dimension::absolute(cardW), Dimension::absolute(cardH)}
                    );
                    auto group = uiui::CollectionLayoutGroup::horizontal(
                        {Dimension::absolute(cardW), Dimension::absolute(cardH)}, {item}
                    );
                    auto section = uiui::CollectionLayoutSection::make(group);
                    section->setOrthogonalScrollingBehavior(
                        uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::ContinuousGroupLeadingBoundary
                    );
                    section->setInterGroupSpacing(14.0);
                    section->setContentInsets({6.0, sideInset, 22.0, sideInset});
                    return section;
                }
                const double cardH = !signedIn_ ? (cardContainerW >= 620.0 ? 98.0 : 156.0)
                                                : ((loading_ || refreshingMixes_) ? 88.0 : 112.0);
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(cardH)}
                );
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(cardH)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setContentInsets({6.0, sideInset, 22.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(60.0)});
                return section;
            }
            case SectionKind::ForYouShelf:
            case SectionKind::QuickPicksShelf:
            case SectionKind::RecentlyPlayedShelf: {
                const double cardW = trackCardWidthForWidth(w);
                const double cardH = cardW + 48.0;
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::absolute(cardW), Dimension::absolute(cardH)}
                );
                auto group = uiui::CollectionLayoutGroup::horizontal(
                    {Dimension::absolute(cardW), Dimension::absolute(cardH)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setOrthogonalScrollingBehavior(
                    uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::ContinuousGroupLeadingBoundary
                );
                section->setInterGroupSpacing(14.0);
                section->setContentInsets({6.0, sideInset, 22.0, sideInset});
                section->setBoundarySupplementaryItems({
                    makeHeader(kind == SectionKind::ForYouShelf ? 60.0 : 44.0)
                });
                return section;
            }
            case SectionKind::TrendingShelf: {
                if (trending_.empty()) {
                    const double cardH = loading_ ? 88.0 : 112.0;
                    auto item = uiui::CollectionLayoutItem::make(
                        {Dimension::fractionalWidth(1.0), Dimension::absolute(cardH)}
                    );
                    auto group = uiui::CollectionLayoutGroup::vertical(
                        {Dimension::fractionalWidth(1.0), Dimension::absolute(cardH)}, {item}
                    );
                    auto section = uiui::CollectionLayoutSection::make(group);
                    section->setContentInsets({6.0, sideInset, 22.0, sideInset});
                    section->setBoundarySupplementaryItems({makeHeader(44.0)});
                    return section;
                }
                const double cardW = trackCardWidthForWidth(w);
                const double cardH = cardW + 48.0;
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::absolute(cardW), Dimension::absolute(cardH)}
                );
                auto group = uiui::CollectionLayoutGroup::horizontal(
                    {Dimension::absolute(cardW), Dimension::absolute(cardH)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setOrthogonalScrollingBehavior(
                    uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::ContinuousGroupLeadingBoundary
                );
                section->setInterGroupSpacing(14.0);
                section->setContentInsets({6.0, sideInset, 22.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(44.0)});
                return section;
            }
        }
        return nullptr;
    }

    // CollectionViewDataSource
    size_t numberOfSections(uiui::CollectionView &) override {
        return sections_.size();
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        if (section >= sections_.size()) {
            return 0;
        }
        switch (sections_[section]) {
            case SectionKind::WrappedBanner:
            case SectionKind::DailyMixToolbar:
                return 1;
            case SectionKind::DailyMixContent:
                return (signedIn_ && !dailyMixes_.empty()) ? dailyMixes_.size() : 1;
            case SectionKind::ForYouShelf:
                return forYouSongs_.size();
            case SectionKind::QuickPicksShelf:
                return quickPicks_.size();
            case SectionKind::TrendingShelf:
                return trending_.empty() ? 1 : trending_.size();
            case SectionKind::RecentlyPlayedShelf:
                return recentlyPlayed_.size();
        }
        return 0;
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &collectionView, const uiui::IndexPath &indexPath) override {
        const auto kind = sections_.at(indexPath.section);
        const auto weakOwner = owner_;

        switch (kind) {
            case SectionKind::WrappedBanner: {
                auto cell = collectionView.dequeueReusableCell<WrappedBannerCell>(
                    WrappedBannerCell::kReuseIdentifier, indexPath
                );
                const std::string route = wrapped_.route;
                cell->configure(
                    wrapped_,
                    [weakOwner, route]() {
                        JsBridge::shared().triggerHaptic("tap");
                        if (auto vc = weakOwner.lock(); vc && vc->handlers_.onOpenWrapped) {
                            vc->handlers_.onOpenWrapped();
                        } else {
                            JsBridge::shared().openExternal(route.empty() ? "/wrapped" : route);
                        }
                    },
                    [weakOwner]() {
                        JsBridge::shared().triggerHaptic("select");
                        if (auto vc = weakOwner.lock(); vc && vc->adapter_) {
                            vc->adapter_->dismissWrapped();
                            vc->adapter_->rebuild(AppState::shared());
                            vc->collectionView_->reloadData();
                        }
                    }
                );
                return cell;
            }
            case SectionKind::DailyMixToolbar: {
                auto cell = collectionView.dequeueReusableCell<DailyMixToolbarCell>(
                    DailyMixToolbarCell::kReuseIdentifier, indexPath
                );
                cell->configure(
                    refreshingMixes_,
                    []() {
                        JsBridge::shared().triggerHaptic("tap");
                        JsBridge::shared().refreshHome(true);
                    },
                    [weakOwner]() {
                        JsBridge::shared().triggerHaptic("tap");
                        if (auto vc = weakOwner.lock(); vc && vc->handlers_.onOpenVibeMix) {
                            vc->handlers_.onOpenVibeMix();
                        }
                    },
                    [weakOwner]() {
                        if (auto vc = weakOwner.lock(); vc && vc->handlers_.onReportAiIssue) {
                            vc->handlers_.onReportAiIssue("daily_mixes", "Daily Mixes");
                        }
                    }
                );
                return cell;
            }
            case SectionKind::DailyMixContent: {
                if (!signedIn_) {
                    auto cell = collectionView.dequeueReusableCell<SignInPromptCell>(
                        SignInPromptCell::kReuseIdentifier, indexPath
                    );
                    cell->configure([]() {
                        JsBridge::shared().triggerHaptic("select");
                        JsBridge::shared().signInWithGoogle();
                    });
                    return cell;
                }
                if (dailyMixes_.empty()) {
                    auto cell = collectionView.dequeueReusableCell<StatusCardCell>(
                        StatusCardCell::kReuseIdentifier, indexPath
                    );
                    if (loading_ || refreshingMixes_) {
                        cell->configureLoading("Curating your daily mixes...");
                    } else {
                        const std::string msg = lastError_.empty()
                                                    ? "No daily mixes yet. Tap refresh to generate today's mixes."
                                                    : lastError_;
                        cell->configureEmpty(msg, "Refresh Mixes", []() {
                            JsBridge::shared().triggerHaptic("tap");
                            JsBridge::shared().refreshHome(true);
                        });
                    }
                    return cell;
                }
                auto cell = collectionView.dequeueReusableCell<MixShelfCell>(
                    MixShelfCell::kReuseIdentifier, indexPath
                );
                const auto mix = dailyMixes_[indexPath.item];
                cell->configure(
                    mix,
                    [mix]() {
                        JsBridge::shared().triggerHaptic("impact");
                        JsBridge::shared().playMix(mix.id);
                    },
                    [mix]() {
                        JsBridge::shared().triggerHaptic("select");
                        const int next = mix.userRating > 0 ? 0 : 1;
                        JsBridge::shared().rateMix(mix.id, next);
                    },
                    [weakOwner, mix]() {
                        JsBridge::shared().triggerHaptic("select");
                        const int next = mix.userRating < 0 ? 0 : -1;
                        JsBridge::shared().rateMix(mix.id, next);
                        if (next < 0) {
                            if (auto vc = weakOwner.lock(); vc && vc->handlers_.onOpenMixFeedback) {
                                vc->handlers_.onOpenMixFeedback(mix);
                            }
                        }
                    }
                );
                return cell;
            }
            case SectionKind::ForYouShelf: {
                auto cell = collectionView.dequeueReusableCell<ArtworkCell>(
                    ArtworkCell::kReuseIdentifier, indexPath
                );
                cell->configure(forYouSongs_[indexPath.item]);
                return cell;
            }
            case SectionKind::QuickPicksShelf: {
                auto cell = collectionView.dequeueReusableCell<ArtworkCell>(
                    ArtworkCell::kReuseIdentifier, indexPath
                );
                cell->configure(quickPicks_[indexPath.item]);
                return cell;
            }
            case SectionKind::TrendingShelf: {
                if (trending_.empty()) {
                    auto cell = collectionView.dequeueReusableCell<StatusCardCell>(
                        StatusCardCell::kReuseIdentifier, indexPath
                    );
                    if (loading_) {
                        cell->configureLoading("Loading trending tracks...");
                    } else {
                        cell->configureEmpty("Trending tracks are unavailable right now.", "Retry", []() {
                            JsBridge::shared().triggerHaptic("tap");
                            JsBridge::shared().refreshHome(false);
                        });
                    }
                    return cell;
                }
                auto cell = collectionView.dequeueReusableCell<ArtworkCell>(
                    ArtworkCell::kReuseIdentifier, indexPath
                );
                cell->configure(trending_[indexPath.item]);
                return cell;
            }
            case SectionKind::RecentlyPlayedShelf: {
                auto cell = collectionView.dequeueReusableCell<ArtworkCell>(
                    ArtworkCell::kReuseIdentifier, indexPath
                );
                cell->configure(recentlyPlayed_[indexPath.item]);
                return cell;
            }
        }
        return collectionView.dequeueReusableCell<ArtworkCell>(ArtworkCell::kReuseIdentifier, indexPath);
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &collectionView, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        auto header = std::static_pointer_cast<SectionHeaderView>(
            collectionView.dequeueReusableSupplementaryView(
                kind, SectionHeaderView::kReuseIdentifier, indexPath
            )
        );
        if (indexPath.section >= sections_.size()) {
            return header;
        }
        const auto weakOwner = owner_;
        switch (sections_[indexPath.section]) {
            case SectionKind::DailyMixToolbar:
                header->configure("Daily Mixes", "Personalized for you");
                break;
            case SectionKind::DailyMixContent:
                if (!signedIn_) {
                    header->configure("Daily Mixes", "Sign in to personalize");
                } else {
                    header->configure(
                        "Daily Mixes",
                        "Personalized for you",
                        "Vibe Mix",
                        [weakOwner]() {
                            if (auto vc = weakOwner.lock(); vc && vc->handlers_.onOpenVibeMix) {
                                vc->handlers_.onOpenVibeMix();
                            }
                        }
                    );
                }
                break;
            case SectionKind::ForYouShelf:
                header->configure("For You", "Based on your listening");
                break;
            case SectionKind::QuickPicksShelf:
                header->configure("Quick Picks");
                break;
            case SectionKind::TrendingShelf:
                header->configure("Trending Right Now");
                break;
            case SectionKind::RecentlyPlayedShelf:
                header->configure("Recently Played");
                break;
            case SectionKind::WrappedBanner:
                break;
        }
        return header;
    }

    // CollectionViewDelegate
    void didSelectItemAtIndexPath(uiui::CollectionView &collectionView, const uiui::IndexPath &indexPath) override {
        collectionView.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section >= sections_.size()) {
            return;
        }
        const auto vc = owner_.lock();
        switch (sections_[indexPath.section]) {
            case SectionKind::WrappedBanner:
                JsBridge::shared().triggerHaptic("tap");
                if (vc && vc->handlers_.onOpenWrapped) {
                    vc->handlers_.onOpenWrapped();
                } else {
                    JsBridge::shared().openExternal(wrapped_.route.empty() ? "/wrapped" : wrapped_.route);
                }
                break;
            case SectionKind::DailyMixToolbar:
                break;
            case SectionKind::DailyMixContent:
                if (signedIn_ && indexPath.item < dailyMixes_.size()) {
                    JsBridge::shared().triggerHaptic("impact");
                    JsBridge::shared().playMix(dailyMixes_[indexPath.item].id);
                }
                break;
            case SectionKind::ForYouShelf:
                if (indexPath.item < forYouSongs_.size()) {
                    JsBridge::shared().triggerHaptic("tap");
                    JsBridge::shared().playTrack(forYouSongs_[indexPath.item]);
                }
                break;
            case SectionKind::QuickPicksShelf:
                if (indexPath.item < quickPicks_.size()) {
                    JsBridge::shared().triggerHaptic("tap");
                    JsBridge::shared().playTrack(quickPicks_[indexPath.item]);
                }
                break;
            case SectionKind::TrendingShelf:
                if (indexPath.item < trending_.size()) {
                    JsBridge::shared().triggerHaptic("tap");
                    JsBridge::shared().playTrack(trending_[indexPath.item]);
                }
                break;
            case SectionKind::RecentlyPlayedShelf:
                if (indexPath.item < recentlyPlayed_.size()) {
                    JsBridge::shared().triggerHaptic("tap");
                    JsBridge::shared().playTrack(recentlyPlayed_[indexPath.item]);
                }
                break;
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &paths, ipr::Point
    ) override {
        if (paths.empty()) {
            return nullptr;
        }
        const auto &path = paths.front();
        if (path.section >= sections_.size()) {
            return nullptr;
        }
        const auto vc = owner_.lock();
        const auto handlers = vc ? vc->menuHandlers() : ContextMenuHandlers{};

        switch (sections_[path.section]) {
            case SectionKind::DailyMixContent:
                if (signedIn_ && path.item < dailyMixes_.size()) {
                    return ContextMenus::buildMixConfiguration(dailyMixes_[path.item], handlers);
                }
                break;
            case SectionKind::ForYouShelf:
                if (path.item < forYouSongs_.size()) {
                    return ContextMenus::buildSongConfiguration(forYouSongs_[path.item], handlers);
                }
                break;
            case SectionKind::QuickPicksShelf:
                if (path.item < quickPicks_.size()) {
                    return ContextMenus::buildSongConfiguration(quickPicks_[path.item], handlers);
                }
                break;
            case SectionKind::TrendingShelf:
                if (path.item < trending_.size()) {
                    return ContextMenus::buildSongConfiguration(trending_[path.item], handlers);
                }
                break;
            case SectionKind::RecentlyPlayedShelf:
                if (path.item < recentlyPlayed_.size()) {
                    return ContextMenus::buildSongConfiguration(recentlyPlayed_[path.item], handlers);
                }
                break;
            case SectionKind::WrappedBanner:
            case SectionKind::DailyMixToolbar:
                break;
        }
        return nullptr;
    }

    bool consumeHasTrackChanged(bool hasTrack) {
        if (hasTrack == lastHasTrack_) {
            return false;
        }
        lastHasTrack_ = hasTrack;
        return true;
    }

    bool consumeHistoryFallbackChanged(const AppState &state) {
        if (!state.home.recentlyPlayed.empty()) {
            return false;
        }
        const size_t count = state.playback.playHistory.size();
        const std::string headId = count > 0 ? state.playback.playHistory.front().id : std::string{};
        if (count == lastHistoryCount_ && headId == lastHistoryHeadId_) {
            return false;
        }
        lastHistoryCount_ = count;
        lastHistoryHeadId_ = headId;
        return true;
    }

    private:
    std::weak_ptr<HomeViewController> owner_;
    WrappedCardState wrapped_;
    bool signedIn_ = false;
    bool loading_ = false;
    bool refreshingMixes_ = false;
    bool wrappedDismissed_ = false;
    bool lastHasTrack_ = false;
    size_t lastHistoryCount_ = 0;
    std::string lastHistoryHeadId_;
    std::string lastError_;
    std::vector<MixCard> dailyMixes_;
    std::vector<Track> forYouSongs_;
    std::vector<Track> quickPicks_;
    std::vector<Track> trending_;
    std::vector<Track> recentlyPlayed_;
    std::vector<SectionKind> sections_;
};

// ============================================================================
// HomeViewController
// ============================================================================

HomeViewController::HomeViewController() {
    setTitle("Home");
    navigationItem()->setTitle("Home");
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Always);
}

HomeViewController::~HomeViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void HomeViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void HomeViewController::viewDidLoad() {
    ViewController::viewDidLoad();

    const auto self = std::static_pointer_cast<HomeViewController>(shared_from_this());
    const auto weakSelf = std::weak_ptr<HomeViewController>(self);

    adapter_ = std::make_shared<Adapter>(weakSelf);
    adapter_->rebuild(AppState::shared());

    auto layout = std::make_shared<uiui::CollectionViewCompositionalLayout>(
        [weakAdapter = std::weak_ptr<Adapter>(adapter_)](
            size_t sectionIndex, const uiui::CollectionLayoutEnvironment &env
        ) -> std::shared_ptr<uiui::CollectionLayoutSection> {
            auto adapter = weakAdapter.lock();
            return adapter ? adapter->makeLayoutSection(sectionIndex, env) : nullptr;
        }
    );

    collectionView_ = std::make_shared<uiui::CollectionView>(layout);
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    collectionView_->setAlwaysBounceVertical(true);
    collectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Automatic
    );
    collectionView_->registerCellClass<WrappedBannerCell>(WrappedBannerCell::kReuseIdentifier);
    collectionView_->registerCellClass<SignInPromptCell>(SignInPromptCell::kReuseIdentifier);
    collectionView_->registerCellClass<StatusCardCell>(StatusCardCell::kReuseIdentifier);
    collectionView_->registerCellClass<DailyMixToolbarCell>(DailyMixToolbarCell::kReuseIdentifier);
    collectionView_->registerCellClass<MixShelfCell>(MixShelfCell::kReuseIdentifier);
    collectionView_->registerCellClass<ArtworkCell>(ArtworkCell::kReuseIdentifier);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);

    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    setupNavigationBar();
    updateColors();

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Home | StateDirty::Auth | StateDirty::Timer | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto vc = weakSelf.lock()) {
                vc->applyState(state, dirty);
            }
        }
    );
}

void HomeViewController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto nav = navigationController()) {
        nav->navigationBar()->setPrefersLargeTitles(true);
    }
    updateColors();
    applyState(AppState::shared(), StateDirty::Home | StateDirty::Auth | StateDirty::Timer | StateDirty::Environment);
    if (AppState::shared().home.trending.empty() && !AppState::shared().home.loading) {
        JsBridge::shared().refreshHome(false);
    }
}

void HomeViewController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    if (!collectionView_) {
        return;
    }
    collectionView_->setFrame(view()->bounds());
    const double safeBottom = view()->safeAreaInsets().bottom;
    const double desiredMinTotal =
        AppState::shared().playback.hasTrack
            ? (AppRootController::kTabBarHeight + AppRootController::kMiniPlayerGap + MiniPlayerView::kHeight + 24.0)
            : (AppRootController::kTabBarHeight + 24.0);
    const double extraBottom = std::max(24.0, desiredMinTotal - safeBottom);
    const uiui::ScrollViewInsets inset{0.0, 0.0, extraBottom, 0.0};
    if (collectionView_->contentInset() != inset) {
        collectionView_->setContentInset(inset);
    }
}

void HomeViewController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void HomeViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void HomeViewController::setupNavigationBar() {
    const auto self = std::static_pointer_cast<HomeViewController>(shared_from_this());
    const auto weakSelf = std::weak_ptr<HomeViewController>(self);

    auto vibeItem = std::make_shared<uiui::BarButtonItem>();
    vibeItem->setImage(barIcon(IconName::Sparkles));
    vibeItem->setIdentifier("home.vibe");
    vibeItem->setAction([weakSelf]() {
        JsBridge::shared().triggerHaptic("tap");
        if (auto vc = weakSelf.lock(); vc && vc->handlers_.onOpenVibeMix) {
            vc->handlers_.onOpenVibeMix();
        }
    });

    timerItem_ = std::make_shared<uiui::BarButtonItem>();
    timerItem_->setImage(barIcon(IconName::Clock));
    timerItem_->setIdentifier("home.timer");
    timerItem_->setAction([weakSelf]() {
        JsBridge::shared().triggerHaptic("tap");
        if (auto vc = weakSelf.lock(); vc && vc->handlers_.onOpenSleepTimer) {
            vc->handlers_.onOpenSleepTimer();
        }
    });

    refreshItem_ = std::make_shared<uiui::BarButtonItem>();
    refreshItem_->setImage(barIcon(IconName::ArrowClockwise));
    refreshItem_->setIdentifier("home.refresh");
    refreshItem_->setAction([]() {
        JsBridge::shared().triggerHaptic("tap");
        JsBridge::shared().refreshHome(true);
    });

    accountItem_ = std::make_shared<uiui::BarButtonItem>();
    accountItem_->setImage(barIcon(IconName::PersonCircle));
    accountItem_->setIdentifier("home.account");
    accountItem_->setSharesBackground(false);
    accountItem_->setAction([weakSelf]() {
        JsBridge::shared().triggerHaptic("tap");
        if (auto vc = weakSelf.lock(); vc && vc->handlers_.onOpenProfile) {
            vc->handlers_.onOpenProfile();
        }
    });

    // Rightmost item is index 0: circular profile button, then grouped timer / vibe / refresh platter.
    navigationItem()->setRightBarButtonItems({accountItem_, timerItem_, vibeItem, refreshItem_});
}

void HomeViewController::updateColors() {
    if (isViewLoaded()) {
        view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void HomeViewController::applyState(const AppState &state, StateDirty dirty) {
    if (refreshItem_ && hasDirty(dirty, StateDirty::Home)) {
        refreshItem_->setEnabled(!state.home.refreshingMixes);
    }

    if (timerItem_ && hasDirty(dirty, StateDirty::Timer)) {
        timerItem_->setImage(
            barIcon(state.settings.sleepTimer.active ? IconName::ClockFill : IconName::Clock)
        );
    }

    if (accountItem_ && hasDirty(dirty, StateDirty::Auth)) {
        if (state.auth.signedIn && !state.auth.avatarUrl.empty()) {
            const auto weakSelf = std::weak_ptr<HomeViewController>(
                std::static_pointer_cast<HomeViewController>(shared_from_this())
            );
            const std::string avatarUrl = state.auth.avatarUrl;
            auto applyAvatar = [weakSelf](const std::shared_ptr<const uiui::Image> &img) {
                auto vc = weakSelf.lock();
                if (!vc || !vc->accountItem_ || !img) {
                    return;
                }
                struct AvatarItemView final : public uiui::View {
                    std::shared_ptr<const uiui::Image> image;
                    std::function<void()> onTap;
                    std::shared_ptr<uiui::ImageView> imageView;
                    std::shared_ptr<uiui::Button> button;

                    AvatarItemView() = default;

                    void ensureSubviews() {
                        if (imageView) {
                            return;
                        }
                        imageView = std::make_shared<uiui::ImageView>();
                        imageView->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
                        imageView->layer()->setCornerRadius(16.0);
                        imageView->layer()->setCornerCurve(ipr::CornerCurve::Circular);
                        imageView->setClipsToBounds(true);
                        imageView->setUserInteractionEnabled(false);
                        imageView->setImage(image);
                        addSubview(imageView);

                        button = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
                        button->setBackgroundColor(uiui::Color::clear());
                        button->setAction([this](const std::shared_ptr<uiui::Control> &) {
                            if (onTap) {
                                onTap();
                            }
                        });
                        addSubview(button);
                    }

                    ipr::Size sizeThatFits(ipr::Size) const override {
                        return {32.0, 32.0};
                    }

                    void layoutSubviews() override {
                        View::layoutSubviews();
                        ensureSubviews();
                        const auto sz = bounds().size;
                        const double d = 32.0;
                        const double x = std::floor((sz.width - d) * 0.5);
                        const double y = std::floor((sz.height - d) * 0.5);
                        imageView->setFrame({x, y, d, d});
                        imageView->layer()->setCornerRadius(d * 0.5);
                        button->setFrame({x, y, d, d});
                    }
                };

                auto avatarView = std::make_shared<AvatarItemView>();
                avatarView->image = img;
                avatarView->onTap = [weakSelf]() {
                    JsBridge::shared().triggerHaptic("tap");
                    if (auto self = weakSelf.lock(); self && self->handlers_.onOpenProfile) {
                        self->handlers_.onOpenProfile();
                    }
                };
                avatarView->setFrame({0.0, 0.0, 32.0, 32.0});
                vc->accountItem_->setCustomView(avatarView);
            };
            auto cached = ImageLoader::shared().load(
                avatarUrl,
                ArtworkBucket::Avatar,
                [applyAvatar](std::shared_ptr<const uiui::Image> img) {
                    if (img) {
                        applyAvatar(img);
                    }
                }
            );
            if (cached) {
                applyAvatar(cached);
            } else {
                accountItem_->setCustomView(nullptr);
                accountItem_->setImage(barIcon(IconName::PersonCircleFill));
            }
        } else {
            accountItem_->setCustomView(nullptr);
            accountItem_->setImage(
                barIcon(state.auth.signedIn ? IconName::PersonCircleFill : IconName::PersonCircle)
            );
        }
    }

    const bool hasTrackChanged = adapter_ && adapter_->consumeHasTrackChanged(state.playback.hasTrack);
    if (hasDirty(dirty, StateDirty::Environment) ||
        (hasDirty(dirty, StateDirty::Playback) && hasTrackChanged)) {
        if (isViewLoaded()) {
            view()->setNeedsLayout();
        }
    }

    const bool historyFallbackChanged =
        hasDirty(dirty, StateDirty::Playback) && adapter_ && adapter_->consumeHistoryFallbackChanged(state);
    if (collectionView_ && adapter_ &&
        (hasDirty(dirty, StateDirty::Home | StateDirty::Auth) || historyFallbackChanged)) {
        adapter_->rebuild(state);
        collectionView_->reloadData();
    }
}

ContextMenuHandlers HomeViewController::menuHandlers() const {
    ContextMenuHandlers out;
    out.onOpenPlaylistSelector = handlers_.onOpenPlaylistSelector;
    out.onGoToAlbum = handlers_.onOpenAlbum;
    out.onGoToArtist = handlers_.onOpenArtist;
    out.onReportAiIssue = handlers_.onReportAiIssue;
    out.onOpenMixFeedback = handlers_.onOpenMixFeedback;
    return out;
}

} // namespace dtunes::ui

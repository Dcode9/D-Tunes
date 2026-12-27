#include "components/ToastHud.h"

#include "UiUi/Animation/Spring.h"
#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "core/Icons.h"
#include "core/AppState.h"
#include "core/JsBridge.h"
#include <algorithm>
#include <cmath>

namespace dtunes::ui {

namespace {
constexpr double kCapsuleMinHeight = 40.0;
constexpr double kCapsuleMaxWidth = 420.0;
constexpr double kHorizontalMargin = 16.0;
constexpr double kInnerPaddingX = 14.0;
constexpr double kInnerPaddingY = 10.0;
constexpr double kIconSize = 18.0;
constexpr double kIconGap = 8.0;
constexpr double kHiddenOffsetY = -56.0;
constexpr double kDismissDurationSec = 0.26;
} // namespace

ToastHudView::ToastHudView() = default;

void ToastHudView::ensureSubviews() {
    if (capsuleView_) {
        return;
    }

    setBackgroundColor(uiui::Color::clear());
    setUserInteractionEnabled(false);

    auto glass = uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular);
    capsuleView_ = std::make_shared<uiui::VisualEffectView>(glass);
    capsuleView_->setContinuousCornerRadius(kCapsuleMinHeight * 0.5);
    capsuleView_->setHidden(true);
    capsuleView_->setAlpha(0.0);
    capsuleView_->setUserInteractionEnabled(false);
    addSubview(capsuleView_);

    auto content = capsuleView_->contentView();
    content->setBackgroundColor(uiui::Color::clear());

    iconView_ = std::make_shared<uiui::ImageView>();
    iconView_->setContentGravity(ipr::ContentGravity::Center);
    iconView_->setUserInteractionEnabled(false);
    content->addSubview(iconView_);

    messageLabel_ = std::make_shared<uiui::Label>();
    messageLabel_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Medium));
    messageLabel_->setNumberOfLines(2);
    messageLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    messageLabel_->setTextAlignment(uiui::TextAlignment::Natural);
    messageLabel_->setUserInteractionEnabled(false);
    content->addSubview(messageLabel_);

    updateColors();
}

void ToastHudView::updateColors() {
    if (!capsuleView_) {
        return;
    }

    std::string_view iconName = IconName::InfoCircle;
    uiui::Color iconColor = uiui::Color::systemBlue();
    switch (currentKind_) {
        case ToastKind::Info:
            iconName = IconName::InfoCircle;
            iconColor = uiui::Color::systemBlue();
            break;
        case ToastKind::Success:
            iconName = IconName::CheckmarkCircleFill;
            iconColor = uiui::Color::systemGreen();
            break;
        case ToastKind::Warning:
            iconName = IconName::ExclamationmarkTriangleFill;
            iconColor = uiui::Color::systemOrange();
            break;
        case ToastKind::Error:
            iconName = IconName::ExclamationmarkTriangleFill;
            iconColor = uiui::Color::systemRed();
            break;
    }

    iconView_->setImage(
        systemIcon(iconName, 16.0, uiui::ImageSymbolWeight::Semibold, uiui::ImageSymbolScale::Medium)
    );
    iconView_->setTintColor(iconColor);
    messageLabel_->setTextColor(uiui::Color::label());
}

void ToastHudView::show(const std::string &message, ToastKind kind, double durationSec) {
    ensureSubviews();
    if (message.empty()) {
        return;
    }

    currentKind_ = kind;
    messageLabel_->setText(message);
    updateColors();

    ++toastSeq_;
    showing_ = true;
    showStartTime_ = 0.0; // Latched on next advanceAnimations timestamp.
    hideAfterSec_ = std::max(0.8, durationSec);
    slideProgress_ = 0.0;

    capsuleView_->setHidden(false);
    capsuleView_->setAlpha(0.0);
    capsuleView_->setTransform(ipr::Transform3D::translation(0.0, kHiddenOffsetY, 0.0));

    setNeedsLayout();
    setNeedsAnimationUpdate();
    requestHostWake();
}

void ToastHudView::dismiss(bool animated) {
    ensureSubviews();
    if (!animated) {
        showing_ = false;
        slideProgress_ = 0.0;
        showStartTime_ = 0.0;
        capsuleView_->setAlpha(0.0);
        capsuleView_->setHidden(true);
        capsuleView_->setTransform(ipr::Transform3D::translation(0.0, kHiddenOffsetY, 0.0));
        return;
    }
    if (showing_) {
        showing_ = false;
        showStartTime_ = 0.0;
        setNeedsAnimationUpdate();
        requestHostWake();
    }
}

std::shared_ptr<uiui::View> ToastHudView::hitTest(ipr::Point) {
    // Always pass-through so transient banners never intercept taps.
    return nullptr;
}

bool ToastHudView::advanceAnimations(double timestamp) {
    if (!capsuleView_) {
        return false;
    }

    if (showing_) {
        if (showStartTime_ <= 0.0) {
            showStartTime_ = timestamp;
        }
        const double elapsed = std::max(0.0, timestamp - showStartTime_);
        if (elapsed >= hideAfterSec_) {
            showing_ = false;
            showStartTime_ = timestamp;
        } else {
            const double val = uiui::Spring::snappy(0.38, 0.0).value(1.0, elapsed);
            slideProgress_ = std::clamp(val, 0.0, 1.08);
            const double alpha = std::clamp(elapsed / 0.14, 0.0, 1.0);
            capsuleView_->setAlpha(alpha);
            capsuleView_->setTransform(ipr::Transform3D::translation(0.0, (1.0 - slideProgress_) * kHiddenOffsetY, 0.0));
            return true;
        }
    }

    if (slideProgress_ > 0.001) {
        if (showStartTime_ <= 0.0) {
            showStartTime_ = timestamp;
        }
        const double elapsed = std::max(0.0, timestamp - showStartTime_);
        if (elapsed >= kDismissDurationSec) {
            slideProgress_ = 0.0;
            capsuleView_->setAlpha(0.0);
            capsuleView_->setHidden(true);
            capsuleView_->setTransform(ipr::Transform3D::translation(0.0, kHiddenOffsetY, 0.0));
            return false;
        }
        const double eased = uiui::Spring::smooth(0.24).value(1.0, elapsed);
        const double remaining = std::clamp(1.0 - eased, 0.0, 1.0);
        slideProgress_ = remaining;
        capsuleView_->setAlpha(remaining);
        capsuleView_->setTransform(ipr::Transform3D::translation(0.0, (1.0 - remaining) * kHiddenOffsetY, 0.0));
        return true;
    }

    return false;
}

void ToastHudView::layoutSubviews() {
    View::layoutSubviews();
    if (!capsuleView_) {
        return;
    }

    const auto size = bounds().size;
    const auto safe = safeAreaInsets();
    const auto &env = AppState::shared().env;
    const double topSafe = std::max(safe.top, env.safeTopPt);
    const double leftSafe = std::max(safe.left, env.safeLeftPt);
    const double rightSafe = std::max(safe.right, env.safeRightPt);
    const double maxWidth = std::max(120.0, std::min(kCapsuleMaxWidth, size.width - leftSafe - rightSafe - kHorizontalMargin * 2.0));
    const double maxTextWidth = std::max(40.0, maxWidth - kInnerPaddingX * 2.0 - kIconSize - kIconGap);

    const auto textFit = messageLabel_->sizeThatFits({maxTextWidth, 52.0});
    const double textWidth = std::min(maxTextWidth, std::max(24.0, std::ceil(textFit.width)));
    const double textHeight = std::min(48.0, std::max(18.0, std::ceil(textFit.height)));

    const double capsuleW = std::min(maxWidth, kInnerPaddingX * 2.0 + kIconSize + kIconGap + textWidth);
    const double capsuleH = std::max(kCapsuleMinHeight, textHeight + kInnerPaddingY * 2.0);
    const double capsuleX = std::floor(leftSafe + (size.width - leftSafe - rightSafe - capsuleW) * 0.5);
    const double capsuleY = topSafe + 8.0;

    const auto prevTransform = capsuleView_->transform();
    const bool hadTransform = !prevTransform.isIdentity();
    if (hadTransform) {
        capsuleView_->setTransform(ipr::Transform3D::identity);
    }
    capsuleView_->setFrame({capsuleX, capsuleY, capsuleW, capsuleH});
    if (hadTransform) {
        capsuleView_->setTransform(prevTransform);
    }
    capsuleView_->setContinuousCornerRadius(capsuleH * 0.5);

    iconView_->setFrame({kInnerPaddingX, std::floor((capsuleH - kIconSize) * 0.5), kIconSize, kIconSize});
    messageLabel_->setFrame({
        kInnerPaddingX + kIconSize + kIconGap,
        std::floor((capsuleH - textHeight) * 0.5),
        textWidth,
        textHeight
    });
}

void ToastHudView::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    View::traitCollectionDidChange(previous);
    if (previous.userInterfaceStyle != traitCollection().userInterfaceStyle) {
        updateColors();
    }
}

// ============================================================================
// ToastHudWindow
// ============================================================================

ToastHudWindow::ToastHudWindow() = default;

void ToastHudWindow::attachToScene(const std::shared_ptr<uiui::WindowScene> &scene) {
    if (!scene) {
        return;
    }
    setWindowLevel(kWindowLevel);
    setBackgroundColor(uiui::Color::clear());
    setUserInteractionEnabled(false);
    if (!hudView_) {
        hudView_ = std::make_shared<ToastHudView>();
        addSubview(hudView_);
    }
    scene->addWindow(std::static_pointer_cast<uiui::Window>(shared_from_this()));
    setFrame({0.0, 0.0, scene->layer() ? scene->layer()->bounds().size.width : 390.0, scene->layer() ? scene->layer()->bounds().size.height : 844.0});
    setHidden(false);
    setNeedsLayout();
}

void ToastHudWindow::showToast(const ToastMessage &toast) {
    if (hudView_) {
        hudView_->show(toast.text, toast.kind, toast.durationSec);
    }
}

std::shared_ptr<uiui::View> ToastHudWindow::hitTest(ipr::Point) {
    return nullptr;
}

void ToastHudWindow::layoutSubviews() {
    Window::layoutSubviews();
    if (hudView_) {
        hudView_->setFrame(bounds());
    }
}

} // namespace dtunes::ui

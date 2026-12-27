#pragma once

#include "UiUi/Application/Window.h"
#include "UiUi/Application/WindowScene.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/View/View.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "core/AppState.h"
#include <cstdint>
#include <memory>
#include <string>

namespace dtunes::ui {

// Pass-through overlay capsule view displaying transient toast messages at safeArea.top + 8pt.
// Slides in/out with native UiUi spring animation and auto-dismisses after durationSec.
class ToastHudView : public uiui::View {
    public:
    ToastHudView();
    ~ToastHudView() override = default;

    void show(const std::string &message, ToastKind kind = ToastKind::Info, double durationSec = 2.6);
    void dismiss(bool animated = true);

    std::shared_ptr<uiui::View> hitTest(ipr::Point point) override;

    protected:
    void layoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;
    bool advanceAnimations(double timestamp) override;

    private:
    void ensureSubviews();
    void updateColors();

    std::shared_ptr<uiui::VisualEffectView> capsuleView_;
    std::shared_ptr<uiui::ImageView> iconView_;
    std::shared_ptr<uiui::Label> messageLabel_;
    ToastKind currentKind_ = ToastKind::Info;
    bool showing_ = false;
    double showStartTime_ = 0.0;
    double hideAfterSec_ = 2.6;
    double slideProgress_ = 0.0; // 0=hidden, 1=visible
    uint64_t toastSeq_ = 0;
};

// Pass-through uiui::Window sitting above sheets and below the HomeIndicator window.
class ToastHudWindow : public uiui::Window {
    public:
    static constexpr double kWindowLevel = uiui::Window::AlertLevel + 100.0;

    ToastHudWindow();
    ~ToastHudWindow() override = default;

    void attachToScene(const std::shared_ptr<uiui::WindowScene> &scene);
    void showToast(const ToastMessage &toast);
    std::shared_ptr<uiui::View> hitTest(ipr::Point point) override;

    protected:
    void layoutSubviews() override;

    private:
    std::shared_ptr<ToastHudView> hudView_;
};

} // namespace dtunes::ui

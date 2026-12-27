#pragma once

#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/ActivityIndicatorView/ActivityIndicatorView.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/ScrollView/ScrollView.h"
#include "UiUi/Views/Switch/Switch.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace dtunes::ui {

// AI Vibe Mix generator sheet (Detent::medium(), Detent::large()).
// Pairs InputOverlay textarea prompt + quick vibe chips + uiui::Switch ("Tune to my musical taste").
class VibeMixSheetController : public uiui::ViewController {
    public:
    VibeMixSheetController();
    ~VibeMixSheetController() override;

    void setOnMixGenerated(std::function<void(const PlaylistSummary &playlist)> callback) {
        onMixGenerated_ = std::move(callback);
    }

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);
    void syncPromptOverlay(bool visible, bool focused = false);
    void submitPrompt();

    std::function<void(const PlaylistSummary &playlist)> onMixGenerated_;
    AppState::ListenerId stateSub_ = 0;

    std::shared_ptr<uiui::ScrollView> scrollView_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> closeButton_;
    std::shared_ptr<uiui::VisualEffectView> promptFieldBg_;
    std::shared_ptr<uiui::View> promptAnchor_;
    std::vector<std::shared_ptr<uiui::Button>> chipButtons_;
    std::shared_ptr<uiui::Label> tasteLabel_;
    std::shared_ptr<uiui::Label> tasteSubtitle_;
    std::shared_ptr<uiui::Switch> tasteSwitch_;
    std::shared_ptr<uiui::Button> generateButton_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
    std::shared_ptr<uiui::Label> statusLabel_;
    std::string promptText_;
};

} // namespace dtunes::ui

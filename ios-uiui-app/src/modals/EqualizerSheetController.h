#pragma once

#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/ScrollView/ScrollView.h"
#include "UiUi/Views/Slider/Slider.h"
#include "core/AppState.h"
#include <array>
#include <memory>
#include <vector>

namespace dtunes::ui {

// 10-band graphic Equalizer sheet (Detent::large()).
// Note: uiui::Slider is horizontal-only, so bands render as 10 stacked labeled horizontal rows.
class EqualizerSheetController : public uiui::ViewController {
    public:
    EqualizerSheetController();
    ~EqualizerSheetController() override;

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
    struct BandRow {
        std::shared_ptr<uiui::Label> freqLabel;
        std::shared_ptr<uiui::Label> roleLabel;
        std::shared_ptr<uiui::Slider> slider;
        std::shared_ptr<uiui::Label> dbLabel;
    };

    void updateColors();
    void applyEqualizerState(const EqualizerState &eq);
    void updatePresetChips(std::string_view activePresetId);
    static std::string formatDb(float db);

    AppState::ListenerId stateSub_ = 0;

    std::shared_ptr<uiui::Label> headerTitle_;
    std::shared_ptr<uiui::Button> resetButton_;
    std::shared_ptr<uiui::Button> doneButton_;
    std::shared_ptr<uiui::ScrollView> presetStrip_;
    std::vector<std::shared_ptr<uiui::Button>> presetButtons_;
    std::shared_ptr<uiui::ScrollView> bandsScrollView_;
    std::array<BandRow, kEqBandCount> bandRows_{};
    bool syncingFromState_ = false;
};

} // namespace dtunes::ui

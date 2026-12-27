#pragma once

#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "core/AppState.h"
#include <functional>
#include <memory>

namespace dtunes::ui {

// Settings / Profile tab: native InsetGrouped CollectionView covering:
// Account, Appearance (System/Light/Dark), Playback (Quality/Equalizer/Sleep Timer),
// Storage & Data (Downloads usage, Clear Downloads, Reset All Data alert), and
// More (Listening Stats, dev-only Reviews, Changelog, Submit Feedback, AI Report, Policies).
class SettingsViewController : public uiui::ViewController {
    public:
    struct Handlers {
        std::function<void()> onOpenProfileEdit;
        std::function<void()> onOpenQualityPicker;
        std::function<void()> onOpenEqualizer;
        std::function<void()> onOpenSleepTimer;
        std::function<void()> onOpenStats;
        std::function<void()> onOpenReviews;
        std::function<void()> onOpenChangelog;
        std::function<void()> onOpenReviewSubmit;
        std::function<void()> onOpenAiReport;
        std::function<void()> onConfirmClearDownloads;
        std::function<void()> onConfirmResetAllData;
    };

    SettingsViewController();
    ~SettingsViewController() override;

    void setHandlers(Handlers handlers) {
        handlers_ = std::move(handlers);
    }

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void viewSafeAreaInsetsDidChange() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;

    void updateColors();
    void applyState(const AppState &state, StateDirty dirty);

    Handlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
};

} // namespace dtunes::ui

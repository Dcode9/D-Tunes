#pragma once

#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/PickerView/PickerView.h"
#include "UiUi/Views/ScrollView/ScrollView.h"
#include "UiUi/Views/Stepper/Stepper.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace dtunes::ui {

// ============================================================================
// Sleep Timer Sheet (Detent::custom(380pt)) — avoids unimplemented ActionSheet
// ============================================================================
class SleepTimerSheetController : public uiui::ViewController {
    public:
    SleepTimerSheetController();
    ~SleepTimerSheetController() override;

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void updateColors();
    void applyTimerState(const SleepTimerState &timer);
    void syncCustomInput(bool visible);

    AppState::ListenerId stateSub_ = 0;
    int customMinutes_ = 30;
    std::string customMinutesText_ = "30";

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> closeButton_;
    std::shared_ptr<uiui::Label> countdownLabel_;
    std::shared_ptr<uiui::Button> extendButton_;
    std::shared_ptr<uiui::Button> cancelTimerButton_;
    std::vector<std::shared_ptr<uiui::Button>> presetButtons_; // 15m, 30m, 45m, 60m, 90m, End of Track
    std::shared_ptr<uiui::Label> customLabel_;
    std::shared_ptr<uiui::VisualEffectView> customInputBg_;
    std::shared_ptr<uiui::View> customInputAnchor_;
    std::shared_ptr<uiui::Stepper> customStepper_;
    std::shared_ptr<uiui::Button> startCustomButton_;
};

// ============================================================================
// Audio Quality Picker Sheet (Detent::custom(290pt))
// ============================================================================
class AudioQualitySheetController : public uiui::ViewController {
    public:
    AudioQualitySheetController();
    ~AudioQualitySheetController() override;

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class PickerAdapter;

    void updateColors();

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> doneButton_;
    std::shared_ptr<uiui::PickerView> pickerView_;
    std::shared_ptr<PickerAdapter> pickerAdapter_;
    AudioQuality pendingQuality_ = AudioQuality::High;
};

// ============================================================================
// Profile Edit Sheet (Detent::custom(240pt))
// ============================================================================
class ProfileEditSheetController : public uiui::ViewController {
    public:
    ProfileEditSheetController();
    ~ProfileEditSheetController() override;

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    void updateColors();
    void syncOverlay(bool visible);
    void save();

    std::string usernameText_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::Button> saveButton_;
    std::shared_ptr<uiui::VisualEffectView> inputBg_;
    std::shared_ptr<uiui::View> inputAnchor_;
};

// ============================================================================
// Changelog Sheet (Detent::large()) — InsetGrouped expandable release notes
// ============================================================================
class ChangelogSheetController : public uiui::ViewController {
    public:
    ChangelogSheetController();
    ~ChangelogSheetController() override;

    void configureSheet();

    protected:
    void loadView() override;
    void viewDidLoad() override;
    void viewWillAppear(bool animated) override;
    void viewWillDisappear(bool animated) override;
    void viewDidLayoutSubviews() override;
    void traitCollectionDidChange(const uiui::TraitCollection &previous) override;

    private:
    class Adapter;

    void updateColors();

    AppState::ListenerId stateSub_ = 0;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> doneButton_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
};

// ============================================================================
// AI Report Sheet (Detent::medium(), Detent::large())
// ============================================================================
class AiReportSheetController : public uiui::ViewController {
    public:
    AiReportSheetController(std::string contextId = {}, std::string contextLabel = {});
    ~AiReportSheetController() override;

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
    class PickerAdapter;

    void updateColors();
    void syncOverlay(bool visible);
    void submit();

    std::string contextId_;
    std::string contextLabel_;
    std::string detailsText_;
    std::vector<std::string> issueTypes_;
    int selectedIssueIndex_ = 0;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::Label> contextLabelView_;
    std::shared_ptr<uiui::PickerView> issuePicker_;
    std::shared_ptr<PickerAdapter> pickerAdapter_;
    std::shared_ptr<uiui::VisualEffectView> detailsBg_;
    std::shared_ptr<uiui::View> detailsAnchor_;
    std::shared_ptr<uiui::Button> submitButton_;
};

// ============================================================================
// Review / Feedback Submit Sheet (Detent::medium(), Detent::large())
// ============================================================================
class ReviewSubmitSheetController : public uiui::ViewController {
    public:
    ReviewSubmitSheetController();
    ~ReviewSubmitSheetController() override;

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
    class PickerAdapter;

    void updateColors();
    void updateStars();
    void syncOverlay(bool visible);
    void submit();

    int rating_ = 5;
    std::vector<std::string> categories_;
    int selectedCategoryIndex_ = 0;
    std::string messageText_;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::vector<std::shared_ptr<uiui::Button>> starButtons_;
    std::shared_ptr<uiui::PickerView> categoryPicker_;
    std::shared_ptr<PickerAdapter> pickerAdapter_;
    std::shared_ptr<uiui::VisualEffectView> messageBg_;
    std::shared_ptr<uiui::View> messageAnchor_;
    std::shared_ptr<uiui::Button> submitButton_;
};

// ============================================================================
// Mix Feedback Sheet (Detent::medium())
// ============================================================================
class MixFeedbackSheetController : public uiui::ViewController {
    public:
    explicit MixFeedbackSheetController(MixCard mix);
    ~MixFeedbackSheetController() override;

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
    class Adapter;

    void updateColors();
    void syncOverlay(bool visible);
    void submit();

    MixCard mix_;
    std::vector<std::string> reasons_;
    int selectedReasonIndex_ = -1;
    std::string noteText_;

    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::CollectionView> reasonsCollectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::VisualEffectView> noteBg_;
    std::shared_ptr<uiui::View> noteAnchor_;
    std::shared_ptr<uiui::Button> submitButton_;
};

} // namespace dtunes::ui

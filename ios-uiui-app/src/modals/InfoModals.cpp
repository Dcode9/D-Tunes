#include "modals/InfoModals.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/Views/CollectionViewListCell/CollectionViewListCell.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "core/Icons.h"
#include "core/InputOverlay.h"
#include "core/JsBridge.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <string>
#include <unordered_map>

namespace dtunes::ui {
namespace {

std::string trimWhitespace(std::string s) {
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) {
        s.erase(s.begin());
    }
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back()))) {
        s.pop_back();
    }
    return s;
}

std::shared_ptr<uiui::VisualEffectView> makeGlassCapsule(const std::shared_ptr<uiui::Button> &button) {
    auto glassView = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular)
    );
    glassView->setContinuousCornerRadius(18.0);
    if (auto glass = std::dynamic_pointer_cast<uiui::GlassEffect>(glassView->effect())) {
        glass->setInteractive(true);
        glassView->setEffect(glass);
    }
    glassView->contentView()->addSubview(button);
    return glassView;
}

std::string formatCountdown(double seconds) {
    const int total = std::max(0, static_cast<int>(std::ceil(seconds)));
    const int mins = total / 60;
    const int secs = total % 60;
    char buf[32];
    if (mins >= 60) {
        std::snprintf(buf, sizeof(buf), "%d:%02d:%02d", mins / 60, mins % 60, secs);
    } else {
        std::snprintf(buf, sizeof(buf), "%02d:%02d", mins, secs);
    }
    return std::string(buf);
}

struct SimplePickerOption {
    std::string label;
};

struct QualityOption {
    AudioQuality quality;
    const char *label;
};

constexpr std::array<QualityOption, 4> kQualityOptions = {{
    {AudioQuality::Low, "Standard (96 kbps)"},
    {AudioQuality::Medium, "Balanced (160 kbps)"},
    {AudioQuality::High, "High (320 kbps)"},
    {AudioQuality::Lossless, "Extreme (Lossless)"},
}};

struct SleepPresetSpec {
    const char *label;
    int minutes;
    bool endOfTrack;
};

constexpr std::array<SleepPresetSpec, 6> kSleepPresets = {{
    {"5 min", 5, false},
    {"15 min", 15, false},
    {"30 min", 30, false},
    {"45 min", 45, false},
    {"60 min", 60, false},
    {"End of Track", 0, true},
}};

// Per-controller sidecar extras (avoids editing frozen InfoModals.h).
struct SleepExtra {
    std::shared_ptr<uiui::VisualEffectView> closeGlass;
    std::shared_ptr<uiui::View> statusCard;
    std::shared_ptr<uiui::Label> statusTitle;
    std::shared_ptr<uiui::View> customCard;
    bool visible = false;
};
struct QualityExtra {
    std::shared_ptr<uiui::VisualEffectView> doneGlass;
    std::shared_ptr<uiui::Label> subtitle;
};
struct ProfileExtra {
    std::shared_ptr<uiui::VisualEffectView> cancelGlass;
    std::shared_ptr<uiui::VisualEffectView> saveGlass;
    std::shared_ptr<uiui::Label> fieldLabel;
    bool visible = false;
};
struct ChangelogExtra {
    std::shared_ptr<uiui::VisualEffectView> doneGlass;
};
struct AiReportExtra {
    std::shared_ptr<uiui::VisualEffectView> cancelGlass;
    std::shared_ptr<uiui::Label> typeHeading;
    std::shared_ptr<uiui::Label> detailsHeading;
    bool visible = false;
};
struct ReviewExtra {
    std::shared_ptr<uiui::VisualEffectView> cancelGlass;
    std::shared_ptr<uiui::Label> ratingHeading;
    std::shared_ptr<uiui::Label> categoryHeading;
    std::shared_ptr<uiui::Label> messageHeading;
    bool visible = false;
};
struct MixFeedbackExtra {
    std::shared_ptr<uiui::VisualEffectView> cancelGlass;
    std::shared_ptr<uiui::Label> subtitleLabel;
    std::shared_ptr<uiui::Label> noteHeading;
    bool visible = false;
};

std::unordered_map<const SleepTimerSheetController *, SleepExtra> &sleepExtras() {
    static std::unordered_map<const SleepTimerSheetController *, SleepExtra> m;
    return m;
}
std::unordered_map<const AudioQualitySheetController *, QualityExtra> &qualityExtras() {
    static std::unordered_map<const AudioQualitySheetController *, QualityExtra> m;
    return m;
}
std::unordered_map<const ProfileEditSheetController *, ProfileExtra> &profileExtras() {
    static std::unordered_map<const ProfileEditSheetController *, ProfileExtra> m;
    return m;
}
std::unordered_map<const ChangelogSheetController *, ChangelogExtra> &changelogExtras() {
    static std::unordered_map<const ChangelogSheetController *, ChangelogExtra> m;
    return m;
}
std::unordered_map<const AiReportSheetController *, AiReportExtra> &aiReportExtras() {
    static std::unordered_map<const AiReportSheetController *, AiReportExtra> m;
    return m;
}
std::unordered_map<const ReviewSubmitSheetController *, ReviewExtra> &reviewExtras() {
    static std::unordered_map<const ReviewSubmitSheetController *, ReviewExtra> m;
    return m;
}
std::unordered_map<const MixFeedbackSheetController *, MixFeedbackExtra> &mixFeedbackExtras() {
    static std::unordered_map<const MixFeedbackSheetController *, MixFeedbackExtra> m;
    return m;
}

} // namespace

// ============================================================================
// SleepTimerSheetController
// ============================================================================

SleepTimerSheetController::SleepTimerSheetController() = default;

SleepTimerSheetController::~SleepTimerSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    InputOverlayManager::shared().unregisterField(InputFieldId::SleepCustomMinutes);
    sleepExtras().erase(this);
}

void SleepTimerSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::custom(
            "dtunes.sleepTimer",
            [](const uiui::SheetPresentationController::DetentResolutionContext &ctx) {
                return std::min(430.0, ctx.maximumDetentValue);
            }
        )});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void SleepTimerSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void SleepTimerSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = sleepExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<SleepTimerSheetController>(
        std::static_pointer_cast<SleepTimerSheetController>(shared_from_this())
    );

    closeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    closeButton_->setTitle("Done");
    closeButton_->setTitleFontSize(15.0);
    closeButton_->setTitleFontWeight(uiui::FontWeight::Semibold);
    closeButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncCustomInput(false);
            self->dismiss(true);
        }
    });
    extra.closeGlass = makeGlassCapsule(closeButton_);
    root->addSubview(extra.closeGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Sleep Timer");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    // Status box
    extra.statusCard = std::make_shared<uiui::View>();
    extra.statusCard->layer()->setCornerRadius(14.0);
    extra.statusCard->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    root->addSubview(extra.statusCard);

    extra.statusTitle = std::make_shared<uiui::Label>();
    extra.statusTitle->setText("Timer Status");
    extra.statusTitle->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    extra.statusCard->addSubview(extra.statusTitle);

    countdownLabel_ = std::make_shared<uiui::Label>();
    countdownLabel_->setFont(uiui::Font::systemFont(24.0, uiui::FontWeight::Bold));
    countdownLabel_->setText("Off");
    extra.statusCard->addSubview(countdownLabel_);

    extendButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    extendButton_->setAction([](auto) {
        JsBridge::shared().sleepExtend(5);
        JsBridge::shared().triggerHaptic("select");
    });
    extra.statusCard->addSubview(extendButton_);

    cancelTimerButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    cancelTimerButton_->setAction([](auto) {
        JsBridge::shared().sleepCancel();
        auto &st = AppState::shared().settings.sleepTimer;
        st.active = false;
        st.endOfTrack = false;
        st.remainingSec = 0.0;
        AppState::shared().notify(StateDirty::Timer);
        JsBridge::shared().triggerHaptic("select");
    });
    extra.statusCard->addSubview(cancelTimerButton_);

    // 3x2 preset buttons (5m, 15m, 30m, 45m, 60m, End of Track)
    presetButtons_.clear();
    presetButtons_.reserve(kSleepPresets.size());
    for (const auto &spec : kSleepPresets) {
        auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        uiui::ButtonConfiguration cfg;
        cfg.style = uiui::ButtonConfiguration::Style::Gray;
        cfg.title = spec.label;
        cfg.fontSize = 15.0;
        cfg.cornerRadius = 12.0;
        cfg.titleFont = uiui::Font::systemFont(15.0, uiui::FontWeight::Semibold);
        btn->setConfiguration(cfg);
        const int mins = spec.minutes;
        const bool eot = spec.endOfTrack;
        btn->setAction([weak, mins, eot](auto) {
            JsBridge::shared().sleepStart(mins, eot);
            auto &st = AppState::shared().settings.sleepTimer;
            st.active = true;
            st.endOfTrack = eot;
            st.remainingSec = eot ? 0.0 : static_cast<double>(mins) * 60.0;
            AppState::shared().notify(StateDirty::Timer);
            JsBridge::shared().triggerHaptic("success");
            if (auto self = weak.lock()) {
                self->syncCustomInput(false);
                self->dismiss(true);
            }
        });
        root->addSubview(btn);
        presetButtons_.push_back(std::move(btn));
    }

    // Custom minutes row with InputOverlay + Stepper + Start
    extra.customCard = std::make_shared<uiui::View>();
    extra.customCard->layer()->setCornerRadius(14.0);
    extra.customCard->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    root->addSubview(extra.customCard);

    customLabel_ = std::make_shared<uiui::Label>();
    customLabel_->setText("Custom");
    customLabel_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Medium));
    extra.customCard->addSubview(customLabel_);

    customInputBg_ = std::make_shared<uiui::VisualEffectView>();
    customInputBg_->setContinuousCornerRadius(10.0);
    extra.customCard->addSubview(customInputBg_);

    customInputAnchor_ = std::make_shared<uiui::View>();
    customInputBg_->contentView()->addSubview(customInputAnchor_);

    customMinutes_ = std::clamp(AppState::shared().settings.sleepTimer.customMinutes, 1, 240);
    customMinutesText_ = std::to_string(customMinutes_);

    customStepper_ = std::make_shared<uiui::Stepper>();
    customStepper_->setMinimumValue(1.0);
    customStepper_->setMaximumValue(240.0);
    customStepper_->setStepValue(5.0);
    customStepper_->setValue(static_cast<double>(customMinutes_));
    customStepper_->addAction(
        [weak](const std::shared_ptr<uiui::Control> &sender) {
            if (auto self = weak.lock()) {
                const auto stepper = std::static_pointer_cast<uiui::Stepper>(sender);
                self->customMinutes_ = std::clamp(static_cast<int>(std::round(stepper->value())), 1, 240);
                self->customMinutesText_ = std::to_string(self->customMinutes_);
                InputOverlayManager::shared().setValue(InputFieldId::SleepCustomMinutes, self->customMinutesText_);
                JsBridge::shared().triggerHaptic("select");
            }
        },
        uiui::ControlEvent::ValueChanged
    );
    extra.customCard->addSubview(customStepper_);

    startCustomButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    startCustomButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            const int mins = std::clamp(self->customMinutes_, 1, 240);
            AppState::shared().settings.sleepTimer.customMinutes = mins;
            JsBridge::shared().sleepStart(mins, false);
            auto &st = AppState::shared().settings.sleepTimer;
            st.active = true;
            st.endOfTrack = false;
            st.remainingSec = static_cast<double>(mins) * 60.0;
            AppState::shared().notify(StateDirty::Timer);
            JsBridge::shared().triggerHaptic("success");
            self->syncCustomInput(false);
            self->dismiss(true);
        }
    });
    extra.customCard->addSubview(startCustomButton_);

    InputOverlayManager::shared().registerField(
        InputFieldId::SleepCustomMinutes,
        InputKind::Number,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->customMinutesText_.assign(text);
                        try {
                            const int val = std::stoi(self->customMinutesText_);
                            self->customMinutes_ = std::clamp(val, 1, 240);
                            self->customStepper_->setValue(static_cast<double>(self->customMinutes_));
                        } catch (...) {
                        }
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        try {
                            self->customMinutes_ = std::clamp(std::stoi(std::string(text)), 1, 240);
                        } catch (...) {
                        }
                        JsBridge::shared().sleepStart(self->customMinutes_, false);
                        self->syncCustomInput(false);
                        self->dismiss(true);
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
    applyTimerState(AppState::shared().settings.sleepTimer);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Timer | StateDirty::Settings,
        [weak](const AppState &state, StateDirty) {
            if (auto self = weak.lock()) {
                self->applyTimerState(state.settings.sleepTimer);
            }
        }
    );
}

void SleepTimerSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = sleepExtras().find(this); it != sleepExtras().end()) {
        it->second.visible = true;
    }
    applyTimerState(AppState::shared().settings.sleepTimer);
    view()->setNeedsLayout();
}

void SleepTimerSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = sleepExtras().find(this); it != sleepExtras().end()) {
        it->second.visible = false;
    }
    syncCustomInput(false);
}

void SleepTimerSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!sleepExtras().contains(this)) {
        return;
    }
    updateColors();
}

void SleepTimerSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = sleepExtras().find(this);
    if (it == sleepExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double doneW = 72.0;
    const double barH = 36.0;
    extra.closeGlass->setFrame({size.width - padX - doneW, y, doneW, barH});
    closeButton_->setFrame({0.0, 0.0, doneW, barH});
    titleLabel_->setFrame({padX + doneW + 8.0, y, std::max(0.0, contentW - 2.0 * (doneW + 8.0)), barH});
    y += barH + 16.0;

    // Status box
    const double cardH = 74.0;
    extra.statusCard->setFrame({padX, y, contentW, cardH});
    extra.statusTitle->setFrame({14.0, 12.0, contentW - 28.0, 16.0});
    countdownLabel_->setFrame({14.0, 30.0, std::max(80.0, contentW - 200.0), 32.0});
    cancelTimerButton_->setFrame({contentW - 102.0, 21.0, 90.0, 34.0});
    extendButton_->setFrame({contentW - 178.0, 21.0, 68.0, 34.0});
    y += cardH + 16.0;

    // 3x2 grid of preset buttons
    const double gap = 10.0;
    const double btnW = std::max(60.0, (contentW - 2.0 * gap) / 3.0);
    const double btnH = 44.0;
    for (size_t i = 0; i < presetButtons_.size(); ++i) {
        const int r = static_cast<int>(i / 3);
        const int c = static_cast<int>(i % 3);
        presetButtons_[i]->setFrame({padX + c * (btnW + gap), y + r * (btnH + gap), btnW, btnH});
    }
    y += 2.0 * btnH + gap + 18.0;

    // Custom minutes row
    const double customH = 58.0;
    extra.customCard->setFrame({padX, y, contentW, customH});
    customLabel_->setFrame({14.0, 19.0, 62.0, 20.0});
    customInputBg_->setFrame({78.0, 11.0, 64.0, 36.0});
    customInputAnchor_->setFrame({0.0, 0.0, 64.0, 36.0});
    const auto stSize = customStepper_->sizeThatFits({120.0, 40.0});
    const double startW = 68.0;
    startCustomButton_->setFrame({contentW - 12.0 - startW, 12.0, startW, 34.0});
    customStepper_->setFrame({
        std::max(148.0, contentW - 12.0 - startW - 8.0 - stSize.width),
        (customH - stSize.height) * 0.5,
        stSize.width,
        stSize.height,
    });

    if (extra.visible && !presentedViewController()) {
        syncCustomInput(true);
    }
}

void SleepTimerSheetController::updateColors() {
    auto it = sleepExtras().find(this);
    if (it == sleepExtras().end() || !titleLabel_ || !closeButton_ || !countdownLabel_ || !customLabel_ || !customInputBg_ || !extendButton_ || !cancelTimerButton_ || !startCustomButton_) {
        return;
    }
    auto &extra = it->second;

    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    closeButton_->setTitleColor(uiui::Color::systemBlue());
    extra.statusCard->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    extra.statusTitle->setTextColor(uiui::Color::secondaryLabel());
    countdownLabel_->setTextColor(uiui::Color::label());
    extra.customCard->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    customLabel_->setTextColor(uiui::Color::label());
    customInputBg_->setBackgroundColor(uiui::Color::tertiarySystemFill());

    uiui::ButtonConfiguration extendCfg;
    extendCfg.style = uiui::ButtonConfiguration::Style::Tinted;
    extendCfg.title = "+5m";
    extendCfg.fontSize = 14.0;
    extendCfg.cornerRadius = 17.0;
    extendCfg.contentInsets = {6.0, 10.0, 6.0, 10.0};
    extendButton_->setConfiguration(extendCfg);

    uiui::ButtonConfiguration stopCfg;
    stopCfg.style = uiui::ButtonConfiguration::Style::Tinted;
    stopCfg.title = "Stop Timer";
    stopCfg.fontSize = 13.0;
    stopCfg.cornerRadius = 17.0;
    stopCfg.contentInsets = {6.0, 10.0, 6.0, 10.0};
    stopCfg.foregroundColor = uiui::Color::systemRed();
    stopCfg.backgroundColor = uiui::Color::systemRed().withAlphaComponent(0.14f);
    cancelTimerButton_->setConfiguration(stopCfg);

    for (const auto &btn : presetButtons_) {
        if (auto cfg = btn->configuration()) {
            cfg->backgroundColor = uiui::Color::secondarySystemGroupedBackground();
            cfg->foregroundColor = uiui::Color::label();
            btn->setConfiguration(cfg);
        }
    }

    uiui::ButtonConfiguration startCfg;
    startCfg.style = uiui::ButtonConfiguration::Style::Filled;
    startCfg.title = "Start";
    startCfg.fontSize = 14.0;
    startCfg.cornerRadius = 17.0;
    startCfg.backgroundColor = uiui::Color::systemBlue();
    startCfg.foregroundColor = uiui::Color::white();
    startCustomButton_->setConfiguration(startCfg);
}

void SleepTimerSheetController::applyTimerState(const SleepTimerState &timer) {
    if (timer.active) {
        countdownLabel_->setText(timer.endOfTrack ? "End of Track" : formatCountdown(timer.remainingSec));
        countdownLabel_->setTextColor(uiui::Color::systemBlue());
        extendButton_->setHidden(timer.endOfTrack);
        cancelTimerButton_->setHidden(false);
    } else {
        countdownLabel_->setText("Off");
        countdownLabel_->setTextColor(uiui::Color::secondaryLabel());
        extendButton_->setHidden(true);
        cancelTimerButton_->setHidden(true);
    }
}

void SleepTimerSheetController::syncCustomInput(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::SleepCustomMinutes,
        customInputAnchor_,
        "30",
        customMinutesText_,
        visible,
        false,
        16.0,
        {4.0, 8.0, 4.0, 8.0},
        "done"
    );
}

// ============================================================================
// AudioQualitySheetController
// ============================================================================

class AudioQualitySheetController::PickerAdapter final : public uiui::PickerViewDataSource,
                                                         public uiui::PickerViewDelegate {
    public:
    explicit PickerAdapter(std::function<void(AudioQuality)> onSelect) : onSelect_(std::move(onSelect)) {}

    int numberOfComponents(uiui::PickerView &) override {
        return 1;
    }

    int numberOfRowsInComponent(uiui::PickerView &, int) override {
        return static_cast<int>(kQualityOptions.size());
    }

    std::string titleForRow(uiui::PickerView &, int row, int) override {
        if (row < 0 || static_cast<size_t>(row) >= kQualityOptions.size()) {
            return {};
        }
        return kQualityOptions[static_cast<size_t>(row)].label;
    }

    void didSelectRow(uiui::PickerView &, int row, int) override {
        if (row >= 0 && static_cast<size_t>(row) < kQualityOptions.size() && onSelect_) {
            onSelect_(kQualityOptions[static_cast<size_t>(row)].quality);
        }
    }

    private:
    std::function<void(AudioQuality)> onSelect_;
};

AudioQualitySheetController::AudioQualitySheetController() = default;

AudioQualitySheetController::~AudioQualitySheetController() {
    qualityExtras().erase(this);
}

void AudioQualitySheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::custom(
            "dtunes.audioQuality",
            [](const uiui::SheetPresentationController::DetentResolutionContext &ctx) {
                return std::min(290.0, ctx.maximumDetentValue);
            }
        )});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void AudioQualitySheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void AudioQualitySheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = qualityExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<AudioQualitySheetController>(
        std::static_pointer_cast<AudioQualitySheetController>(shared_from_this())
    );

    pendingQuality_ = AppState::shared().settings.quality;

    doneButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    doneButton_->setTitle("Done");
    doneButton_->setTitleFontSize(15.0);
    doneButton_->setTitleFontWeight(uiui::FontWeight::Semibold);
    doneButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            AppState::shared().settings.quality = self->pendingQuality_;
            JsBridge::shared().setAudioQuality(self->pendingQuality_);
            AppState::shared().notify(StateDirty::Settings);
            JsBridge::shared().triggerHaptic("select");
            self->dismiss(true);
        }
    });
    extra.doneGlass = makeGlassCapsule(doneButton_);
    root->addSubview(extra.doneGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Audio Quality");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    extra.subtitle = std::make_shared<uiui::Label>();
    extra.subtitle->setText("Select preferred streaming quality");
    extra.subtitle->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    extra.subtitle->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(extra.subtitle);

    pickerAdapter_ = std::make_shared<PickerAdapter>([weak](AudioQuality q) {
        if (auto self = weak.lock()) {
            self->pendingQuality_ = q;
        }
    });
    pickerView_ = std::make_shared<uiui::PickerView>();
    pickerView_->setDataSource(pickerAdapter_);
    pickerView_->setDelegate(pickerAdapter_);
    root->addSubview(pickerView_);

    updateColors();
}

void AudioQualitySheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    pendingQuality_ = AppState::shared().settings.quality;
    int initialRow = 2;
    for (size_t i = 0; i < kQualityOptions.size(); ++i) {
        if (kQualityOptions[i].quality == pendingQuality_) {
            initialRow = static_cast<int>(i);
            break;
        }
    }
    pickerView_->reloadAllComponents();
    pickerView_->selectRow(initialRow, 0, false);
}

void AudioQualitySheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!qualityExtras().contains(this)) {
        return;
    }
    updateColors();
}

void AudioQualitySheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = qualityExtras().find(this);
    if (it == qualityExtras().end()) {
        return;
    }
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double doneW = 72.0;
    const double barH = 36.0;
    it->second.doneGlass->setFrame({size.width - padX - doneW, y, doneW, barH});
    doneButton_->setFrame({0.0, 0.0, doneW, barH});
    titleLabel_->setFrame({padX + doneW + 8.0, y, std::max(0.0, contentW - 2.0 * (doneW + 8.0)), barH});
    y += barH + 4.0;

    it->second.subtitle->setFrame({padX, y, contentW, 18.0});
    y += 22.0;

    const double pickerH = std::max(120.0, size.height - y - safe.bottom - 12.0);
    pickerView_->setFrame({padX, y, contentW, std::min(196.0, pickerH)});
}

void AudioQualitySheetController::updateColors() {
    if (!qualityExtras().contains(this) || !titleLabel_ || !doneButton_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    doneButton_->setTitleColor(uiui::Color::systemBlue());
    if (auto it = qualityExtras().find(this); it != qualityExtras().end()) {
        it->second.subtitle->setTextColor(uiui::Color::secondaryLabel());
    }
}

// ============================================================================
// ProfileEditSheetController
// ============================================================================

ProfileEditSheetController::ProfileEditSheetController() = default;

ProfileEditSheetController::~ProfileEditSheetController() {
    InputOverlayManager::shared().unregisterField(InputFieldId::ProfileUsername);
    profileExtras().erase(this);
}

void ProfileEditSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::custom(
            "dtunes.profileEdit",
            [](const uiui::SheetPresentationController::DetentResolutionContext &ctx) {
                return std::min(240.0, ctx.maximumDetentValue);
            }
        )});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void ProfileEditSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void ProfileEditSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = profileExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<ProfileEditSheetController>(
        std::static_pointer_cast<ProfileEditSheetController>(shared_from_this())
    );

    usernameText_ = AppState::shared().auth.username;

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(15.0);
    cancelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncOverlay(false);
            self->dismiss(true);
        }
    });
    extra.cancelGlass = makeGlassCapsule(cancelButton_);
    root->addSubview(extra.cancelGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Edit Profile");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    saveButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    saveButton_->setTitle("Save");
    saveButton_->setTitleFontSize(15.0);
    saveButton_->setTitleFontWeight(uiui::FontWeight::Semibold);
    saveButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->save();
        }
    });
    extra.saveGlass = makeGlassCapsule(saveButton_);
    root->addSubview(extra.saveGlass);

    extra.fieldLabel = std::make_shared<uiui::Label>();
    extra.fieldLabel->setText("DISPLAY NAME");
    extra.fieldLabel->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.fieldLabel);

    inputBg_ = std::make_shared<uiui::VisualEffectView>();
    inputBg_->setContinuousCornerRadius(12.0);
    root->addSubview(inputBg_);

    inputAnchor_ = std::make_shared<uiui::View>();
    inputBg_->contentView()->addSubview(inputAnchor_);

    InputOverlayManager::shared().registerField(
        InputFieldId::ProfileUsername,
        InputKind::Text,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->usernameText_.assign(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->usernameText_.assign(text);
                        self->save();
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
}

void ProfileEditSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = profileExtras().find(this); it != profileExtras().end()) {
        it->second.visible = true;
    }
    usernameText_ = AppState::shared().auth.username;
    view()->setNeedsLayout();
}

void ProfileEditSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = profileExtras().find(this); it != profileExtras().end()) {
        it->second.visible = false;
    }
    syncOverlay(false);
}

void ProfileEditSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!profileExtras().contains(this)) {
        return;
    }
    updateColors();
}

void ProfileEditSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = profileExtras().find(this);
    if (it == profileExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double btnW = 76.0;
    const double barH = 36.0;
    extra.cancelGlass->setFrame({padX, y, btnW, barH});
    cancelButton_->setFrame({0.0, 0.0, btnW, barH});
    extra.saveGlass->setFrame({size.width - padX - btnW, y, btnW, barH});
    saveButton_->setFrame({0.0, 0.0, btnW, barH});
    titleLabel_->setFrame({padX + btnW + 8.0, y, std::max(0.0, contentW - 2.0 * (btnW + 8.0)), barH});
    y += barH + 26.0;

    extra.fieldLabel->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    inputBg_->setFrame({padX, y, contentW, 46.0});
    inputAnchor_->setFrame({0.0, 0.0, contentW, 46.0});

    if (extra.visible && !presentedViewController()) {
        syncOverlay(true);
    }
}

void ProfileEditSheetController::updateColors() {
    if (!profileExtras().contains(this) || !titleLabel_ || !cancelButton_ || !saveButton_ || !inputBg_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    cancelButton_->setTitleColor(uiui::Color::systemBlue());
    saveButton_->setTitleColor(uiui::Color::systemBlue());
    inputBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    if (auto it = profileExtras().find(this); it != profileExtras().end()) {
        it->second.fieldLabel->setTextColor(uiui::Color::secondaryLabel());
    }
}

void ProfileEditSheetController::syncOverlay(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::ProfileUsername,
        inputAnchor_,
        "Your display name",
        usernameText_,
        visible,
        visible,
        16.0,
        {6.0, 12.0, 6.0, 12.0},
        "done"
    );
}

void ProfileEditSheetController::save() {
    const std::string name = trimWhitespace(usernameText_);
    if (name.empty()) {
        AppState::shared().pushToast("Enter a display name", ToastKind::Warning);
        return;
    }
    syncOverlay(false);
    AppState::shared().auth.username = name;
    AppState::shared().notify(StateDirty::Auth);
    JsBridge::shared().updateProfile(name);
    JsBridge::shared().triggerHaptic("success");
    dismiss(true);
}

// ============================================================================
// ChangelogSheetController
// ============================================================================

class ChangelogSheetController::Adapter final : public uiui::CollectionViewDataSource,
                                                  public uiui::CollectionViewDelegate {
    public:
    size_t numberOfSections(uiui::CollectionView &) override {
        return std::max<size_t>(1, AppState::shared().changelog.size());
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        const auto &entries = AppState::shared().changelog;
        if (entries.empty()) {
            return 1;
        }
        const auto &entry = entries[section];
        return entry.expanded ? (1 + entry.highlights.size()) : 1;
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>("dtunes.changelog.cell", indexPath);
        auto content = cell->defaultContentConfiguration();
        const auto &entries = AppState::shared().changelog;
        if (entries.empty()) {
            content.text = "No release notes available yet";
            content.textProperties.color = uiui::Color::secondaryLabel();
            cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
            cell->setAccessories({});
            return cell;
        }

        const auto &entry = entries[indexPath.section];
        if (indexPath.item == 0) {
            content.text = "v" + entry.version + (entry.title.empty() ? "" : " — " + entry.title);
            content.textProperties.font = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
            content.textProperties.color = uiui::Color::label();
            content.secondaryText = entry.date;
            content.secondaryTextProperties.color = uiui::Color::secondaryLabel();
            cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
            cell->setAccessories({
                uiui::CellAccessory::label(entry.expanded ? "Hide" : "Notes"),
            });
        } else {
            const auto &line = entry.highlights[indexPath.item - 1];
            content.text = "• " + line;
            content.textProperties.font = uiui::Font::systemFont(14.0, uiui::FontWeight::Regular);
            content.textProperties.color = uiui::Color::secondaryLabel();
            content.textProperties.numberOfLines = 0;
            cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
            cell->setAccessories({});
        }
        return cell;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        auto &entries = AppState::shared().changelog;
        if (indexPath.section < entries.size() && indexPath.item == 0) {
            entries[indexPath.section].expanded = !entries[indexPath.section].expanded;
            cv.reloadData();
        }
    }
};

ChangelogSheetController::ChangelogSheetController() = default;

ChangelogSheetController::~ChangelogSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    changelogExtras().erase(this);
}

void ChangelogSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::large()});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void ChangelogSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void ChangelogSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = changelogExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<ChangelogSheetController>(
        std::static_pointer_cast<ChangelogSheetController>(shared_from_this())
    );

    doneButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    doneButton_->setTitle("Done");
    doneButton_->setTitleFontSize(15.0);
    doneButton_->setTitleFontWeight(uiui::FontWeight::Semibold);
    doneButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->dismiss(true);
        }
    });
    extra.doneGlass = makeGlassCapsule(doneButton_);
    root->addSubview(extra.doneGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("What's New");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    uiui::CollectionLayoutListConfiguration listCfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
    listCfg.showsSeparators = true;
    auto layout = uiui::CollectionViewCompositionalLayout::list(listCfg);

    adapter_ = std::make_shared<Adapter>();
    collectionView_ = std::make_shared<uiui::CollectionView>(layout);
    collectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.changelog.cell");
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    collectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(collectionView_);

    updateColors();

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Changelog,
        [weak](const AppState &, StateDirty) {
            if (auto self = weak.lock()) {
                self->collectionView_->reloadData();
            }
        }
    );
}

void ChangelogSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (AppState::shared().changelog.empty()) {
        JsBridge::shared().fetchChangelog();
    } else if (!AppState::shared().changelog.empty()) {
        AppState::shared().changelog[0].expanded = true;
    }
    collectionView_->reloadData();
}

void ChangelogSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
}

void ChangelogSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!changelogExtras().contains(this)) {
        return;
    }
    updateColors();
}

void ChangelogSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = changelogExtras().find(this);
    if (it == changelogExtras().end()) {
        return;
    }
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    const double topY = safe.top + 18.0;
    const double doneW = 72.0;
    const double barH = 36.0;

    it->second.doneGlass->setFrame({size.width - padX - doneW, topY, doneW, barH});
    doneButton_->setFrame({0.0, 0.0, doneW, barH});
    titleLabel_->setFrame({padX + doneW + 8.0, topY, std::max(0.0, contentW - 2.0 * (doneW + 8.0)), barH});

    const double listTop = topY + barH + 10.0;
    collectionView_->setFrame({0.0, listTop, size.width, std::max(0.0, size.height - listTop)});
}

void ChangelogSheetController::updateColors() {
    if (!changelogExtras().contains(this) || !titleLabel_ || !doneButton_ || !collectionView_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    doneButton_->setTitleColor(uiui::Color::systemBlue());
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
}

// ============================================================================
// AiReportSheetController
// ============================================================================

class AiReportSheetController::PickerAdapter final : public uiui::PickerViewDataSource,
                                                     public uiui::PickerViewDelegate {
    public:
    PickerAdapter(const std::vector<std::string> *items, std::function<void(int)> onSelect)
        : items_(items), onSelect_(std::move(onSelect)) {}

    int numberOfComponents(uiui::PickerView &) override {
        return 1;
    }

    int numberOfRowsInComponent(uiui::PickerView &, int) override {
        return items_ ? static_cast<int>(items_->size()) : 0;
    }

    std::string titleForRow(uiui::PickerView &, int row, int) override {
        if (!items_ || row < 0 || static_cast<size_t>(row) >= items_->size()) {
            return {};
        }
        return (*items_)[static_cast<size_t>(row)];
    }

    void didSelectRow(uiui::PickerView &, int row, int) override {
        if (onSelect_) {
            onSelect_(row);
        }
    }

    private:
    const std::vector<std::string> *items_ = nullptr;
    std::function<void(int)> onSelect_;
};

AiReportSheetController::AiReportSheetController(std::string contextId, std::string contextLabel)
    : contextId_(std::move(contextId)), contextLabel_(std::move(contextLabel)) {
    issueTypes_ = {
        "Inaccurate recommendation",
        "Offensive or inappropriate",
        "Wrong mood or vibe",
        "Playback or matching error",
        "Other",
    };
}

AiReportSheetController::~AiReportSheetController() {
    InputOverlayManager::shared().unregisterField(InputFieldId::AiReportDetails);
    aiReportExtras().erase(this);
}

void AiReportSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({
            uiui::SheetPresentationController::Detent::medium(),
            uiui::SheetPresentationController::Detent::large(),
        });
        sheet->setSelectedDetentIdentifier(uiui::SheetPresentationController::largeDetentIdentifier);
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void AiReportSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void AiReportSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = aiReportExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<AiReportSheetController>(
        std::static_pointer_cast<AiReportSheetController>(shared_from_this())
    );

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(15.0);
    cancelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncOverlay(false);
            self->dismiss(true);
        }
    });
    extra.cancelGlass = makeGlassCapsule(cancelButton_);
    root->addSubview(extra.cancelGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Report AI Output");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    contextLabelView_ = std::make_shared<uiui::Label>();
    contextLabelView_->setText(contextLabel_.empty() ? "Help improve AI mixes and recommendations." : "Context: " + contextLabel_);
    contextLabelView_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    contextLabelView_->setTextAlignment(uiui::TextAlignment::Center);
    contextLabelView_->setNumberOfLines(2);
    root->addSubview(contextLabelView_);

    extra.typeHeading = std::make_shared<uiui::Label>();
    extra.typeHeading->setText("ISSUE TYPE");
    extra.typeHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.typeHeading);

    pickerAdapter_ = std::make_shared<PickerAdapter>(&issueTypes_, [weak](int row) {
        if (auto self = weak.lock()) {
            self->selectedIssueIndex_ = row;
        }
    });
    issuePicker_ = std::make_shared<uiui::PickerView>();
    issuePicker_->setDataSource(pickerAdapter_);
    issuePicker_->setDelegate(pickerAdapter_);
    root->addSubview(issuePicker_);

    extra.detailsHeading = std::make_shared<uiui::Label>();
    extra.detailsHeading->setText("DETAILS (OPTIONAL)");
    extra.detailsHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.detailsHeading);

    detailsBg_ = std::make_shared<uiui::VisualEffectView>();
    detailsBg_->setContinuousCornerRadius(12.0);
    root->addSubview(detailsBg_);

    detailsAnchor_ = std::make_shared<uiui::View>();
    detailsBg_->contentView()->addSubview(detailsAnchor_);

    submitButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    submitButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->submit();
        }
    });
    root->addSubview(submitButton_);

    InputOverlayManager::shared().registerField(
        InputFieldId::AiReportDetails,
        InputKind::TextArea,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->detailsText_.assign(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->detailsText_.assign(text);
                        self->submit();
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
}

void AiReportSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = aiReportExtras().find(this); it != aiReportExtras().end()) {
        it->second.visible = true;
    }
    issuePicker_->reloadAllComponents();
    issuePicker_->selectRow(selectedIssueIndex_, 0, false);
    view()->setNeedsLayout();
}

void AiReportSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = aiReportExtras().find(this); it != aiReportExtras().end()) {
        it->second.visible = false;
    }
    syncOverlay(false);
}

void AiReportSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void AiReportSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!aiReportExtras().contains(this)) {
        return;
    }
    updateColors();
}

void AiReportSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = aiReportExtras().find(this);
    if (it == aiReportExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double cancelW = 76.0;
    const double barH = 36.0;
    extra.cancelGlass->setFrame({padX, y, cancelW, barH});
    cancelButton_->setFrame({0.0, 0.0, cancelW, barH});
    titleLabel_->setFrame({padX + cancelW + 8.0, y, std::max(0.0, contentW - 2.0 * (cancelW + 8.0)), barH});
    y += barH + 10.0;

    contextLabelView_->setFrame({padX, y, contentW, 28.0});
    y += 34.0;

    extra.typeHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 20.0;

    const double pickerH = 148.0;
    issuePicker_->setFrame({padX, y, contentW, pickerH});
    y += pickerH + 12.0;

    extra.detailsHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    const double detailsH = 92.0;
    detailsBg_->setFrame({padX, y, contentW, detailsH});
    detailsAnchor_->setFrame({0.0, 0.0, contentW, detailsH});
    y += detailsH + 18.0;

    submitButton_->setFrame({padX, y, contentW, 48.0});

    if (extra.visible && !presentedViewController()) {
        syncOverlay(true);
    }
}

void AiReportSheetController::updateColors() {
    if (!aiReportExtras().contains(this) || !titleLabel_ || !cancelButton_ || !contextLabelView_ || !detailsBg_ || !submitButton_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    cancelButton_->setTitleColor(uiui::Color::systemBlue());
    contextLabelView_->setTextColor(uiui::Color::secondaryLabel());
    detailsBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    if (auto it = aiReportExtras().find(this); it != aiReportExtras().end()) {
        it->second.typeHeading->setTextColor(uiui::Color::secondaryLabel());
        it->second.detailsHeading->setTextColor(uiui::Color::secondaryLabel());
    }

    uiui::ButtonConfiguration cfg;
    cfg.style = uiui::ButtonConfiguration::Style::Filled;
    cfg.title = "Submit Report";
    cfg.fontSize = 16.0;
    cfg.cornerRadius = 14.0;
    cfg.titleFont = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
    cfg.backgroundColor = uiui::Color::systemBlue();
    cfg.foregroundColor = uiui::Color::white();
    submitButton_->setConfiguration(cfg);
}

void AiReportSheetController::syncOverlay(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::AiReportDetails,
        detailsAnchor_,
        "Share any details that can help us improve…",
        detailsText_,
        visible,
        false,
        16.0,
        {10.0, 12.0, 10.0, 12.0},
        "done"
    );
}

void AiReportSheetController::submit() {
    const std::string issueType =
        (selectedIssueIndex_ >= 0 && static_cast<size_t>(selectedIssueIndex_) < issueTypes_.size())
            ? issueTypes_[static_cast<size_t>(selectedIssueIndex_)]
            : "Other";
    syncOverlay(false);
    JsBridge::shared().submitAiReport(issueType, trimWhitespace(detailsText_), contextId_);
    AppState::shared().pushToast("Report submitted. Thank you.", ToastKind::Success);
    JsBridge::shared().triggerHaptic("success");
    dismiss(true);
}

// ============================================================================
// ReviewSubmitSheetController
// ============================================================================

class ReviewSubmitSheetController::PickerAdapter final : public uiui::PickerViewDataSource,
                                                         public uiui::PickerViewDelegate {
    public:
    PickerAdapter(const std::vector<std::string> *items, std::function<void(int)> onSelect)
        : items_(items), onSelect_(std::move(onSelect)) {}

    int numberOfComponents(uiui::PickerView &) override {
        return 1;
    }

    int numberOfRowsInComponent(uiui::PickerView &, int) override {
        return items_ ? static_cast<int>(items_->size()) : 0;
    }

    std::string titleForRow(uiui::PickerView &, int row, int) override {
        if (!items_ || row < 0 || static_cast<size_t>(row) >= items_->size()) {
            return {};
        }
        return (*items_)[static_cast<size_t>(row)];
    }

    void didSelectRow(uiui::PickerView &, int row, int) override {
        if (onSelect_) {
            onSelect_(row);
        }
    }

    private:
    const std::vector<std::string> *items_ = nullptr;
    std::function<void(int)> onSelect_;
};

ReviewSubmitSheetController::ReviewSubmitSheetController() {
    categories_ = {"General", "Audio Quality", "Features", "UI / Design", "Bug Report"};
}

ReviewSubmitSheetController::~ReviewSubmitSheetController() {
    InputOverlayManager::shared().unregisterField(InputFieldId::ReviewMessage);
    reviewExtras().erase(this);
}

void ReviewSubmitSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({
            uiui::SheetPresentationController::Detent::medium(),
            uiui::SheetPresentationController::Detent::large(),
        });
        sheet->setSelectedDetentIdentifier(uiui::SheetPresentationController::largeDetentIdentifier);
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void ReviewSubmitSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void ReviewSubmitSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = reviewExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<ReviewSubmitSheetController>(
        std::static_pointer_cast<ReviewSubmitSheetController>(shared_from_this())
    );

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(15.0);
    cancelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncOverlay(false);
            self->dismiss(true);
        }
    });
    extra.cancelGlass = makeGlassCapsule(cancelButton_);
    root->addSubview(extra.cancelGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Write a Review");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    extra.ratingHeading = std::make_shared<uiui::Label>();
    extra.ratingHeading->setText("RATING");
    extra.ratingHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    extra.ratingHeading->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(extra.ratingHeading);

    starButtons_.clear();
    for (int i = 1; i <= 5; ++i) {
        auto starBtn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        starBtn->setAction([weak, i](auto) {
            if (auto self = weak.lock()) {
                self->rating_ = i;
                self->updateStars();
                JsBridge::shared().triggerHaptic("select");
            }
        });
        root->addSubview(starBtn);
        starButtons_.push_back(std::move(starBtn));
    }

    extra.categoryHeading = std::make_shared<uiui::Label>();
    extra.categoryHeading->setText("CATEGORY");
    extra.categoryHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.categoryHeading);

    pickerAdapter_ = std::make_shared<PickerAdapter>(&categories_, [weak](int row) {
        if (auto self = weak.lock()) {
            self->selectedCategoryIndex_ = row;
        }
    });
    categoryPicker_ = std::make_shared<uiui::PickerView>();
    categoryPicker_->setDataSource(pickerAdapter_);
    categoryPicker_->setDelegate(pickerAdapter_);
    root->addSubview(categoryPicker_);

    extra.messageHeading = std::make_shared<uiui::Label>();
    extra.messageHeading->setText("REVIEW");
    extra.messageHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.messageHeading);

    messageBg_ = std::make_shared<uiui::VisualEffectView>();
    messageBg_->setContinuousCornerRadius(12.0);
    root->addSubview(messageBg_);

    messageAnchor_ = std::make_shared<uiui::View>();
    messageBg_->contentView()->addSubview(messageAnchor_);

    submitButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    submitButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->submit();
        }
    });
    root->addSubview(submitButton_);

    InputOverlayManager::shared().registerField(
        InputFieldId::ReviewMessage,
        InputKind::TextArea,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->messageText_.assign(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->messageText_.assign(text);
                        self->submit();
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
    updateStars();
}

void ReviewSubmitSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = reviewExtras().find(this); it != reviewExtras().end()) {
        it->second.visible = true;
    }
    categoryPicker_->reloadAllComponents();
    categoryPicker_->selectRow(selectedCategoryIndex_, 0, false);
    view()->setNeedsLayout();
}

void ReviewSubmitSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = reviewExtras().find(this); it != reviewExtras().end()) {
        it->second.visible = false;
    }
    syncOverlay(false);
}

void ReviewSubmitSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void ReviewSubmitSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!reviewExtras().contains(this)) {
        return;
    }
    updateColors();
    updateStars();
}

void ReviewSubmitSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = reviewExtras().find(this);
    if (it == reviewExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double cancelW = 76.0;
    const double barH = 36.0;
    extra.cancelGlass->setFrame({padX, y, cancelW, barH});
    cancelButton_->setFrame({0.0, 0.0, cancelW, barH});
    titleLabel_->setFrame({padX + cancelW + 8.0, y, std::max(0.0, contentW - 2.0 * (cancelW + 8.0)), barH});
    y += barH + 16.0;

    extra.ratingHeading->setFrame({padX, y, contentW, 16.0});
    y += 22.0;

    const double starSize = 44.0;
    const double starGap = 8.0;
    const double starsTotalW = 5.0 * starSize + 4.0 * starGap;
    const double starStartX = (size.width - starsTotalW) * 0.5;
    for (size_t i = 0; i < starButtons_.size(); ++i) {
        starButtons_[i]->setFrame({starStartX + i * (starSize + starGap), y, starSize, starSize});
    }
    y += starSize + 14.0;

    extra.categoryHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 18.0;

    const double pickerH = 132.0;
    categoryPicker_->setFrame({padX, y, contentW, pickerH});
    y += pickerH + 12.0;

    extra.messageHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    const double msgH = 96.0;
    messageBg_->setFrame({padX, y, contentW, msgH});
    messageAnchor_->setFrame({0.0, 0.0, contentW, msgH});
    y += msgH + 18.0;

    submitButton_->setFrame({padX, y, contentW, 48.0});

    if (extra.visible && !presentedViewController()) {
        syncOverlay(true);
    }
}

void ReviewSubmitSheetController::updateColors() {
    if (!reviewExtras().contains(this) || !titleLabel_ || !cancelButton_ || !messageBg_ || !submitButton_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    cancelButton_->setTitleColor(uiui::Color::systemBlue());
    messageBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    if (auto it = reviewExtras().find(this); it != reviewExtras().end()) {
        it->second.ratingHeading->setTextColor(uiui::Color::secondaryLabel());
        it->second.categoryHeading->setTextColor(uiui::Color::secondaryLabel());
        it->second.messageHeading->setTextColor(uiui::Color::secondaryLabel());
    }

    uiui::ButtonConfiguration cfg;
    cfg.style = uiui::ButtonConfiguration::Style::Filled;
    cfg.title = "Submit Review";
    cfg.fontSize = 16.0;
    cfg.cornerRadius = 14.0;
    cfg.titleFont = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
    cfg.backgroundColor = uiui::Color::systemBlue();
    cfg.foregroundColor = uiui::Color::white();
    submitButton_->setConfiguration(cfg);
}

void ReviewSubmitSheetController::updateStars() {
    if (starButtons_.empty()) {
        return;
    }
    for (size_t i = 0; i < starButtons_.size(); ++i) {
        const bool filled = static_cast<int>(i + 1) <= rating_;
        const auto tint = filled ? uiui::Color::systemYellow() : uiui::Color::tertiaryLabel();
        starButtons_[i]->setImage(
            systemIconTinted(filled ? IconName::StarFill : IconName::Star, tint, 28.0)
        );
    }
}

void ReviewSubmitSheetController::syncOverlay(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::ReviewMessage,
        messageAnchor_,
        "Tell us what you think of D'Tunes…",
        messageText_,
        visible,
        false,
        16.0,
        {10.0, 12.0, 10.0, 12.0},
        "done"
    );
}

void ReviewSubmitSheetController::submit() {
    const std::string category =
        (selectedCategoryIndex_ >= 0 && static_cast<size_t>(selectedCategoryIndex_) < categories_.size())
            ? categories_[static_cast<size_t>(selectedCategoryIndex_)]
            : "General";
    const std::string msg = trimWhitespace(messageText_);
    if (msg.empty()) {
        AppState::shared().pushToast("Please enter a review message", ToastKind::Warning);
        return;
    }
    syncOverlay(false);
    JsBridge::shared().submitReview(rating_, category, msg);
    AppState::shared().pushToast("Review submitted. Thank you!", ToastKind::Success);
    JsBridge::shared().triggerHaptic("success");
    dismiss(true);
}

// ============================================================================
// MixFeedbackSheetController
// ============================================================================

class MixFeedbackSheetController::Adapter final : public uiui::CollectionViewDataSource,
                                                    public uiui::CollectionViewDelegate {
    public:
    Adapter(
        const std::vector<std::string> *reasons,
        int *selectedIndex,
        std::function<void()> onChanged
    )
        : reasons_(reasons), selectedIndex_(selectedIndex), onChanged_(std::move(onChanged)) {}

    size_t numberOfSections(uiui::CollectionView &) override {
        return 1;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t) override {
        return reasons_ ? reasons_->size() : 0;
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>("dtunes.mixFeedback.cell", indexPath);
        auto content = cell->defaultContentConfiguration();
        content.text = (*reasons_)[indexPath.item];
        content.textProperties.color = uiui::Color::label();
        cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
        if (selectedIndex_ && *selectedIndex_ == static_cast<int>(indexPath.item)) {
            cell->setAccessories({uiui::CellAccessory::checkmark()});
        } else {
            cell->setAccessories({});
        }
        return cell;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (selectedIndex_) {
            *selectedIndex_ = static_cast<int>(indexPath.item);
        }
        cv.reloadData();
        JsBridge::shared().triggerHaptic("select");
        if (onChanged_) {
            onChanged_();
        }
    }

    private:
    const std::vector<std::string> *reasons_ = nullptr;
    int *selectedIndex_ = nullptr;
    std::function<void()> onChanged_;
};

MixFeedbackSheetController::MixFeedbackSheetController(MixCard mix) : mix_(std::move(mix)) {
    reasons_ = {
        "Not my vibe",
        "Too repetitive",
        "Wrong mood",
        "Already know these",
    };
}

MixFeedbackSheetController::~MixFeedbackSheetController() {
    InputOverlayManager::shared().unregisterField(InputFieldId::MixFeedbackNote);
    mixFeedbackExtras().erase(this);
}

void MixFeedbackSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({
            uiui::SheetPresentationController::Detent::medium(),
            uiui::SheetPresentationController::Detent::large(),
        });
        sheet->setSelectedDetentIdentifier(uiui::SheetPresentationController::largeDetentIdentifier);
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void MixFeedbackSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void MixFeedbackSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = mixFeedbackExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<MixFeedbackSheetController>(
        std::static_pointer_cast<MixFeedbackSheetController>(shared_from_this())
    );

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(15.0);
    cancelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncOverlay(false);
            self->dismiss(true);
        }
    });
    extra.cancelGlass = makeGlassCapsule(cancelButton_);
    root->addSubview(extra.cancelGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Mix Feedback");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    extra.subtitleLabel = std::make_shared<uiui::Label>();
    extra.subtitleLabel->setText(mix_.title.empty() ? "What could we improve?" : "Tell us about “" + mix_.title + "”");
    extra.subtitleLabel->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Regular));
    extra.subtitleLabel->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(extra.subtitleLabel);

    uiui::CollectionLayoutListConfiguration listCfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
    listCfg.showsSeparators = true;
    auto layout = uiui::CollectionViewCompositionalLayout::list(listCfg);
    adapter_ = std::make_shared<Adapter>(&reasons_, &selectedReasonIndex_, std::function<void()>{});

    reasonsCollectionView_ = std::make_shared<uiui::CollectionView>(layout);
    reasonsCollectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.mixFeedback.cell");
    reasonsCollectionView_->setDataSource(adapter_);
    reasonsCollectionView_->setDelegate(adapter_);
    reasonsCollectionView_->setScrollEnabled(false);
    reasonsCollectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(reasonsCollectionView_);

    extra.noteHeading = std::make_shared<uiui::Label>();
    extra.noteHeading->setText("NOTE (OPTIONAL)");
    extra.noteHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.noteHeading);

    noteBg_ = std::make_shared<uiui::VisualEffectView>();
    noteBg_->setContinuousCornerRadius(12.0);
    root->addSubview(noteBg_);

    noteAnchor_ = std::make_shared<uiui::View>();
    noteBg_->contentView()->addSubview(noteAnchor_);

    submitButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    submitButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->submit();
        }
    });
    root->addSubview(submitButton_);

    InputOverlayManager::shared().registerField(
        InputFieldId::MixFeedbackNote,
        InputKind::TextArea,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->noteText_.assign(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->noteText_.assign(text);
                        self->submit();
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
}

void MixFeedbackSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = mixFeedbackExtras().find(this); it != mixFeedbackExtras().end()) {
        it->second.visible = true;
    }
    reasonsCollectionView_->reloadData();
    view()->setNeedsLayout();
}

void MixFeedbackSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = mixFeedbackExtras().find(this); it != mixFeedbackExtras().end()) {
        it->second.visible = false;
    }
    syncOverlay(false);
}

void MixFeedbackSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void MixFeedbackSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!mixFeedbackExtras().contains(this)) {
        return;
    }
    updateColors();
}

void MixFeedbackSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = mixFeedbackExtras().find(this);
    if (it == mixFeedbackExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double cancelW = 76.0;
    const double barH = 36.0;
    extra.cancelGlass->setFrame({padX, y, cancelW, barH});
    cancelButton_->setFrame({0.0, 0.0, cancelW, barH});
    titleLabel_->setFrame({padX + cancelW + 8.0, y, std::max(0.0, contentW - 2.0 * (cancelW + 8.0)), barH});
    y += barH + 8.0;

    extra.subtitleLabel->setFrame({padX, y, contentW, 20.0});
    y += 24.0;

    const double listH = 224.0;
    reasonsCollectionView_->setFrame({0.0, y, size.width, listH});
    y += listH + 8.0;

    extra.noteHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    const double noteH = 82.0;
    noteBg_->setFrame({padX, y, contentW, noteH});
    noteAnchor_->setFrame({0.0, 0.0, contentW, noteH});
    y += noteH + 18.0;

    submitButton_->setFrame({padX, y, contentW, 48.0});

    if (extra.visible && !presentedViewController()) {
        syncOverlay(true);
    }
}

void MixFeedbackSheetController::updateColors() {
    if (!mixFeedbackExtras().contains(this) || !titleLabel_ || !cancelButton_ || !reasonsCollectionView_ || !noteBg_ || !submitButton_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    cancelButton_->setTitleColor(uiui::Color::systemBlue());
    reasonsCollectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    noteBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    if (auto it = mixFeedbackExtras().find(this); it != mixFeedbackExtras().end()) {
        it->second.subtitleLabel->setTextColor(uiui::Color::secondaryLabel());
        it->second.noteHeading->setTextColor(uiui::Color::secondaryLabel());
    }

    uiui::ButtonConfiguration cfg;
    cfg.style = uiui::ButtonConfiguration::Style::Filled;
    cfg.title = "Submit Feedback";
    cfg.fontSize = 16.0;
    cfg.cornerRadius = 14.0;
    cfg.titleFont = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
    cfg.backgroundColor = uiui::Color::systemBlue();
    cfg.foregroundColor = uiui::Color::white();
    submitButton_->setConfiguration(cfg);
}

void MixFeedbackSheetController::syncOverlay(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::MixFeedbackNote,
        noteAnchor_,
        "Optional note…",
        noteText_,
        visible,
        false,
        16.0,
        {10.0, 12.0, 10.0, 12.0},
        "done"
    );
}

void MixFeedbackSheetController::submit() {
    if (selectedReasonIndex_ < 0 || static_cast<size_t>(selectedReasonIndex_) >= reasons_.size()) {
        AppState::shared().pushToast("Select a reason first", ToastKind::Warning);
        return;
    }
    syncOverlay(false);
    JsBridge::shared().submitMixFeedback(mix_.id, reasons_[static_cast<size_t>(selectedReasonIndex_)], trimWhitespace(noteText_));
    AppState::shared().pushToast("Feedback sent. We'll tune future mixes.", ToastKind::Success);
    JsBridge::shared().triggerHaptic("success");
    dismiss(true);
}

} // namespace dtunes::ui

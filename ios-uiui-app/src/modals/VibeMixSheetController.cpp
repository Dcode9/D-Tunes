#include "modals/VibeMixSheetController.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "core/Icons.h"
#include "core/InputOverlay.h"
#include "core/JsBridge.h"
#include "modals/InfoModals.h"

#include <algorithm>
#include <array>
#include <string>
#include <string_view>
#include <unordered_map>

namespace dtunes::ui {
namespace {

struct QuickVibePreset {
    std::string_view label;
    std::string_view prompt;
};

constexpr std::array<QuickVibePreset, 6> kQuickVibes = {{
    {"Cozy Chill", "Warm acoustic and mellow lo-fi beats for a relaxed afternoon"},
    {"High Energy", "Upbeat high-BPM anthems and driving rhythms to boost energy"},
    {"Late Night", "Dreamy atmospheric tracks and smooth vocals for late-night drives"},
    {"Deep Focus", "Minimal ambient electronics and instrumental grooves for deep focus"},
    {"Time Capsule", "Nostalgic throwbacks and timeless classics from past decades"},
    {"Road Trip", "Feel-good singalongs and open-highway indie rock essentials"},
}};

struct VibeMixExtra {
    std::shared_ptr<uiui::VisualEffectView> closeGlass;
    std::shared_ptr<uiui::Label> promptSectionLabel;
    std::shared_ptr<uiui::Label> quickVibeLabel;
    std::shared_ptr<uiui::View> tasteCard;
    std::shared_ptr<uiui::Button> reportLinkButton;
    bool visible = false;
    bool wasGenerating = false;
    size_t selectedChipIndex = kQuickVibes.size();
};

std::unordered_map<const VibeMixSheetController *, VibeMixExtra> &extrasMap() {
    static std::unordered_map<const VibeMixSheetController *, VibeMixExtra> map;
    return map;
}

} // namespace

VibeMixSheetController::VibeMixSheetController() = default;

VibeMixSheetController::~VibeMixSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    InputOverlayManager::shared().unregisterField(InputFieldId::VibePrompt);
    extrasMap().erase(this);
}

void VibeMixSheetController::configureSheet() {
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

void VibeMixSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void VibeMixSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = extrasMap()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<VibeMixSheetController>(
        std::static_pointer_cast<VibeMixSheetController>(shared_from_this())
    );

    promptText_ = AppState::shared().vibeMix.prompt;

    // Header: Cancel (glass capsule) | Vibe Mix title
    extra.closeGlass = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular)
    );
    extra.closeGlass->setContinuousCornerRadius(18.0);
    if (auto glass = std::dynamic_pointer_cast<uiui::GlassEffect>(extra.closeGlass->effect())) {
        glass->setInteractive(true);
        extra.closeGlass->setEffect(glass);
    }
    closeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    closeButton_->setTitle("Cancel");
    closeButton_->setTitleFontSize(15.0);
    closeButton_->setTitleFontWeight(uiui::FontWeight::Medium);
    closeButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncPromptOverlay(false, false);
            self->dismiss(true);
        }
    });
    extra.closeGlass->contentView()->addSubview(closeButton_);
    root->addSubview(extra.closeGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Vibe Mix");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    scrollView_ = std::make_shared<uiui::ScrollView>();
    scrollView_->setAlwaysBounceVertical(true);
    scrollView_->setShowsVerticalScrollIndicator(true);
    scrollView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(scrollView_);

    subtitleLabel_ = std::make_shared<uiui::Label>();
    subtitleLabel_->setText("Describe a mood, setting, or sound and D'Tunes will curate a playlist.");
    subtitleLabel_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Regular));
    subtitleLabel_->setNumberOfLines(0);
    subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::WordWrapping);
    scrollView_->addSubview(subtitleLabel_);

    extra.promptSectionLabel = std::make_shared<uiui::Label>();
    extra.promptSectionLabel->setText("PROMPT");
    extra.promptSectionLabel->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    scrollView_->addSubview(extra.promptSectionLabel);

    promptFieldBg_ = std::make_shared<uiui::VisualEffectView>();
    promptFieldBg_->setContinuousCornerRadius(14.0);
    promptFieldBg_->setClipsToBounds(true);
    scrollView_->addSubview(promptFieldBg_);

    promptAnchor_ = std::make_shared<uiui::View>();
    promptFieldBg_->contentView()->addSubview(promptAnchor_);

    extra.quickVibeLabel = std::make_shared<uiui::Label>();
    extra.quickVibeLabel->setText("QUICK VIBES");
    extra.quickVibeLabel->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    scrollView_->addSubview(extra.quickVibeLabel);

    chipButtons_.clear();
    chipButtons_.reserve(kQuickVibes.size());
    for (size_t i = 0; i < kQuickVibes.size(); ++i) {
        auto chip = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        const std::string vibePrompt(kQuickVibes[i].prompt);
        chip->setAction([weak, i, vibePrompt](auto) {
            auto self = weak.lock();
            if (!self) {
                return;
            }
            self->promptText_ = vibePrompt;
            AppState::shared().vibeMix.prompt = vibePrompt;
            auto it = extrasMap().find(self.get());
            if (it != extrasMap().end()) {
                it->second.selectedChipIndex = i;
            }
            InputOverlayManager::shared().setValue(InputFieldId::VibePrompt, vibePrompt);
            self->updateColors();
            JsBridge::shared().triggerHaptic("select");
        });
        scrollView_->addSubview(chip);
        chipButtons_.push_back(std::move(chip));
    }

    // InsetGrouped row for UiUi::Switch ("Tune to my musical taste")
    extra.tasteCard = std::make_shared<uiui::View>();
    extra.tasteCard->layer()->setCornerRadius(14.0);
    extra.tasteCard->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    extra.tasteCard->setClipsToBounds(true);
    scrollView_->addSubview(extra.tasteCard);

    tasteLabel_ = std::make_shared<uiui::Label>();
    tasteLabel_->setText("Tune to my musical taste");
    tasteLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Regular));
    extra.tasteCard->addSubview(tasteLabel_);

    tasteSubtitle_ = std::make_shared<uiui::Label>();
    tasteSubtitle_->setText("Blend with your listening history & likes");
    tasteSubtitle_->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Regular));
    extra.tasteCard->addSubview(tasteSubtitle_);

    tasteSwitch_ = std::make_shared<uiui::Switch>();
    tasteSwitch_->setOn(AppState::shared().vibeMix.infuseTaste, false);
    tasteSwitch_->addAction(
        [](const std::shared_ptr<uiui::Control> &sender) {
            const auto sw = std::static_pointer_cast<uiui::Switch>(sender);
            AppState::shared().vibeMix.infuseTaste = sw->isOn();
            JsBridge::shared().triggerHaptic("select");
        },
        uiui::ControlEvent::ValueChanged
    );
    extra.tasteCard->addSubview(tasteSwitch_);

    // Primary Curate Vibe button (Filled) + ActivityIndicatorView
    generateButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    generateButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->submitPrompt();
        }
    });
    scrollView_->addSubview(generateButton_);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Medium);
    spinner_->setHidesWhenStopped(true);
    spinner_->setColor(uiui::Color::white());
    scrollView_->addSubview(spinner_);

    statusLabel_ = std::make_shared<uiui::Label>();
    statusLabel_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    statusLabel_->setTextAlignment(uiui::TextAlignment::Center);
    statusLabel_->setNumberOfLines(0);
    statusLabel_->setLineBreakMode(uiui::LineBreakMode::WordWrapping);
    scrollView_->addSubview(statusLabel_);

    // Subtle "Report AI Output" link
    extra.reportLinkButton = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    extra.reportLinkButton->setTitle("Report AI Output");
    extra.reportLinkButton->setTitleFontSize(13.0);
    extra.reportLinkButton->setImage(systemIcon(IconName::ExclamationmarkTriangle, 12.0));
    extra.reportLinkButton->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncPromptOverlay(false, false);
            auto reportVC = std::make_shared<AiReportSheetController>("vibe-mix", "AI Vibe Mix");
            reportVC->configureSheet();
            self->present(reportVC, true);
        }
    });
    scrollView_->addSubview(extra.reportLinkButton);

    InputOverlayManager::shared().registerField(
        InputFieldId::VibePrompt,
        InputKind::TextArea,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->promptText_.assign(text);
                        AppState::shared().vibeMix.prompt = self->promptText_;
                        auto it = extrasMap().find(self.get());
                        if (it != extrasMap().end() && it->second.selectedChipIndex < kQuickVibes.size()) {
                            it->second.selectedChipIndex = kQuickVibes.size();
                            self->updateColors();
                        }
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->promptText_.assign(text);
                        self->submitPrompt();
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
    applyState(AppState::shared(), StateDirty::VibeMix);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::VibeMix | StateDirty::Environment,
        [weak](const AppState &state, StateDirty dirty) {
            if (auto self = weak.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
}

void VibeMixSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = extrasMap().find(this); it != extrasMap().end()) {
        it->second.visible = true;
    }
    view()->setNeedsLayout();
}

void VibeMixSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = extrasMap().find(this); it != extrasMap().end()) {
        it->second.visible = false;
    }
    syncPromptOverlay(false, false);
}

void VibeMixSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void VibeMixSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void VibeMixSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = extrasMap().find(this);
    if (it == extrasMap().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    const double topY = safe.top + 18.0;

    // Header
    const double closeW = 78.0;
    const double barH = 36.0;
    extra.closeGlass->setFrame({padX, topY, closeW, barH});
    closeButton_->setFrame({0.0, 0.0, closeW, barH});
    titleLabel_->setFrame({padX + closeW + 8.0, topY, std::max(0.0, contentW - 2.0 * (closeW + 8.0)), barH});

    const double scrollTop = topY + barH + 10.0;
    const double kbInset = AppState::shared().env.keyboardInsetPt;
    scrollView_->setFrame({0.0, scrollTop, size.width, std::max(0.0, size.height - scrollTop)});

    double y = 4.0;
    const auto subSize = subtitleLabel_->sizeThatFits({contentW, 80.0});
    const double subH = std::max(20.0, subSize.height);
    subtitleLabel_->setFrame({padX, y, contentW, subH});
    y += subH + 18.0;

    extra.promptSectionLabel->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    const double promptH = 104.0;
    promptFieldBg_->setFrame({padX, y, contentW, promptH});
    promptAnchor_->setFrame({0.0, 0.0, contentW, promptH});
    y += promptH + 18.0;

    extra.quickVibeLabel->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    // 2-column or wrapping capsule chips (3 rows x 2 cols fits cleanly on compact iOS widths)
    const double chipGap = 8.0;
    const double chipH = 34.0;
    const int cols = 2;
    const double chipW = std::max(80.0, (contentW - chipGap * (cols - 1)) / cols);
    for (size_t i = 0; i < chipButtons_.size(); ++i) {
        const int row = static_cast<int>(i / cols);
        const int col = static_cast<int>(i % cols);
        chipButtons_[i]->setFrame({
            padX + col * (chipW + chipGap),
            y + row * (chipH + chipGap),
            chipW,
            chipH,
        });
    }
    const int rows = static_cast<int>((chipButtons_.size() + cols - 1) / cols);
    y += rows * (chipH + chipGap) + 12.0;

    // Taste switch InsetGrouped row
    const double tasteH = 62.0;
    extra.tasteCard->setFrame({padX, y, contentW, tasteH});
    const auto swSize = tasteSwitch_->sizeThatFits({80.0, 40.0});
    tasteSwitch_->setFrame({contentW - 14.0 - swSize.width, (tasteH - swSize.height) * 0.5, swSize.width, swSize.height});
    const double labelW = std::max(0.0, contentW - swSize.width - 40.0);
    tasteLabel_->setFrame({14.0, 11.0, labelW, 21.0});
    tasteSubtitle_->setFrame({14.0, 33.0, labelW, 17.0});
    y += tasteH + 20.0;

    // Curate Vibe filled button
    const double btnH = 50.0;
    generateButton_->setFrame({padX, y, contentW, btnH});
    spinner_->setFrame({padX + contentW * 0.5 - 78.0, y + (btnH - 20.0) * 0.5, 20.0, 20.0});
    y += btnH + 10.0;

    if (!statusLabel_->text().empty()) {
        const auto sSize = statusLabel_->sizeThatFits({contentW, 60.0});
        const double sH = std::max(18.0, sSize.height);
        statusLabel_->setFrame({padX, y, contentW, sH});
        y += sH + 8.0;
    } else {
        statusLabel_->setFrame({padX, y, contentW, 0.0});
    }

    extra.reportLinkButton->setFrame({padX, y, contentW, 32.0});
    y += 32.0;

    scrollView_->setContentSize({size.width, y + safe.bottom + kbInset + 24.0});

    if (extra.visible && !presentedViewController() && !AppState::shared().vibeMix.generating) {
        syncPromptOverlay(true, false);
    }
}

void VibeMixSheetController::updateColors() {
    auto it = extrasMap().find(this);
    if (it == extrasMap().end()) {
        return;
    }
    auto &extra = it->second;

    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
    closeButton_->setTitleColor(uiui::Color::systemBlue());
    extra.promptSectionLabel->setTextColor(uiui::Color::secondaryLabel());
    extra.quickVibeLabel->setTextColor(uiui::Color::secondaryLabel());
    promptFieldBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    extra.tasteCard->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    tasteLabel_->setTextColor(uiui::Color::label());
    tasteSubtitle_->setTextColor(uiui::Color::secondaryLabel());
    extra.reportLinkButton->setTitleColor(uiui::Color::secondaryLabel());

    for (size_t i = 0; i < chipButtons_.size(); ++i) {
        const bool selected = (i == extra.selectedChipIndex);
        uiui::ButtonConfiguration cfg;
        cfg.style = selected ? uiui::ButtonConfiguration::Style::Filled
                             : uiui::ButtonConfiguration::Style::Gray;
        cfg.title = std::string(kQuickVibes[i].label);
        cfg.fontSize = 14.0;
        cfg.cornerRadius = 17.0;
        cfg.contentInsets = {6.0, 12.0, 6.0, 12.0};
        cfg.titleFont = uiui::Font::systemFont(14.0, selected ? uiui::FontWeight::Semibold
                                                              : uiui::FontWeight::Medium);
        if (selected) {
            cfg.backgroundColor = uiui::Color::systemBlue();
            cfg.foregroundColor = uiui::Color::white();
        } else {
            cfg.backgroundColor = uiui::Color::secondarySystemGroupedBackground();
            cfg.foregroundColor = uiui::Color::label();
        }
        chipButtons_[i]->setConfiguration(cfg);
    }

    const bool generating = AppState::shared().vibeMix.generating;
    uiui::ButtonConfiguration genCfg;
    genCfg.style = uiui::ButtonConfiguration::Style::Filled;
    genCfg.title = generating ? "Curating Vibe…" : "Curate Vibe";
    genCfg.image = generating ? nullptr : systemIcon(IconName::Sparkles, 16.0);
    genCfg.imagePadding = 6.0;
    genCfg.fontSize = 17.0;
    genCfg.cornerRadius = 14.0;
    genCfg.titleFont = uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold);
    genCfg.backgroundColor = uiui::Color::systemBlue();
    genCfg.foregroundColor = uiui::Color::white();
    generateButton_->setConfiguration(genCfg);
    generateButton_->setEnabled(!generating);

    if (!AppState::shared().vibeMix.errorMessage.empty()) {
        statusLabel_->setTextColor(uiui::Color::systemRed());
    } else {
        statusLabel_->setTextColor(uiui::Color::secondaryLabel());
    }
}

void VibeMixSheetController::applyState(const AppState &state, StateDirty dirty) {
    if (hasDirty(dirty, StateDirty::Environment)) {
        view()->setNeedsLayout();
    }
    if (!hasDirty(dirty, StateDirty::VibeMix)) {
        return;
    }

    const auto &vm = state.vibeMix;
    if (tasteSwitch_->isOn() != vm.infuseTaste) {
        tasteSwitch_->setOn(vm.infuseTaste, true);
    }

    if (vm.generating) {
        spinner_->startAnimating();
    } else {
        spinner_->stopAnimating();
    }

    if (!vm.errorMessage.empty()) {
        statusLabel_->setText(vm.errorMessage);
    } else {
        statusLabel_->setText(vm.statusMessage);
    }

    auto it = extrasMap().find(this);
    if (it != extrasMap().end()) {
        const bool justFinished = it->second.wasGenerating && !vm.generating;
        it->second.wasGenerating = vm.generating;
        if (justFinished && vm.errorMessage.empty() && !vm.lastGeneratedPlaylist.name.empty()) {
            const auto cb = onMixGenerated_;
            const auto playlist = vm.lastGeneratedPlaylist;
            syncPromptOverlay(false, false);
            dismiss(true, [cb, playlist](bool) {
                if (cb) {
                    cb(playlist);
                }
            });
            return;
        }
    }

    updateColors();
    view()->setNeedsLayout();
}

void VibeMixSheetController::syncPromptOverlay(bool visible, bool focused) {
    InputOverlayManager::shared().syncField(
        InputFieldId::VibePrompt,
        promptAnchor_,
        "Describe a mood, genre, activity, or era…",
        promptText_,
        visible,
        focused,
        16.0,
        {10.0, 12.0, 10.0, 12.0},
        "go"
    );
}

void VibeMixSheetController::submitPrompt() {
    auto trimmed = promptText_;
    while (!trimmed.empty() && std::isspace(static_cast<unsigned char>(trimmed.front()))) {
        trimmed.erase(trimmed.begin());
    }
    while (!trimmed.empty() && std::isspace(static_cast<unsigned char>(trimmed.back()))) {
        trimmed.pop_back();
    }
    if (trimmed.empty()) {
        AppState::shared().pushToast("Describe a vibe first", ToastKind::Warning);
        return;
    }

    syncPromptOverlay(false, false);
    auto &vm = AppState::shared().vibeMix;
    vm.prompt = trimmed;
    vm.errorMessage.clear();
    vm.statusMessage = "Matching tracks to your prompt…";
    vm.generating = true;
    AppState::shared().notify(StateDirty::VibeMix);

    const bool infuse = tasteSwitch_ ? tasteSwitch_->isOn() : vm.infuseTaste;
    const auto weak = std::weak_ptr<VibeMixSheetController>(
        std::static_pointer_cast<VibeMixSheetController>(shared_from_this())
    );
    JsBridge::shared().generateVibeMix(trimmed, infuse, [weak](bool ok, const JsonValue &result) {
        auto &vibe = AppState::shared().vibeMix;
        vibe.generating = false;
        if (!ok) {
            vibe.errorMessage = result.getString("error", "Could not generate vibe mix. Please try again.");
            vibe.statusMessage.clear();
            AppState::shared().notify(StateDirty::VibeMix);
            JsBridge::shared().triggerHaptic("error");
            return;
        }
        vibe.errorMessage.clear();
        vibe.statusMessage.clear();
        if (result.isObject()) {
            PlaylistSummary pl;
            pl.name = result.getString("name", result.getString("title", "Vibe Mix"));
            pl.id = result.getString("id");
            pl.subtitle = result.getString("subtitle", vibe.prompt);
            pl.artworkUrl = result.getString("artworkUrl", result.getString("image"));
            pl.trackCount = static_cast<int>(result.getInt("trackCount", 0));
            pl.isAiGenerated = true;
            vibe.lastGeneratedPlaylist = pl;
            JsBridge::shared().triggerHaptic("success");
            if (auto self = weak.lock()) {
                const auto cb = self->onMixGenerated_;
                self->syncPromptOverlay(false, false);
                self->dismiss(true, [cb, pl](bool) {
                    if (cb) {
                        cb(pl);
                    }
                });
                return;
            }
        }
        AppState::shared().notify(StateDirty::VibeMix);
    });
}

} // namespace dtunes::ui

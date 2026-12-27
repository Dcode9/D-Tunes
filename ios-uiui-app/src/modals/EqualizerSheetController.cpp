#include "modals/EqualizerSheetController.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "core/JsBridge.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <unordered_map>

namespace dtunes::ui {
namespace {

struct EqualizerExtra {
    std::shared_ptr<uiui::VisualEffectView> resetGlass;
    std::shared_ptr<uiui::VisualEffectView> doneGlass;
    std::shared_ptr<uiui::View> bandsCard;
    std::array<std::shared_ptr<uiui::View>, kEqBandCount> separators{};
    std::shared_ptr<uiui::Label> presetHintLabel;
    std::shared_ptr<uiui::Label> activePresetDescLabel;
    std::string activePresetId = "flat";
};

std::unordered_map<const EqualizerSheetController *, EqualizerExtra> &extrasMap() {
    static std::unordered_map<const EqualizerSheetController *, EqualizerExtra> map;
    return map;
}

std::string presetDescription(std::string_view presetId) {
    for (const auto &preset : kEqPresets) {
        if (preset.id == presetId) {
            return std::string(preset.description);
        }
    }
    return "Custom frequency curve";
}

bool bandsMatchPreset(const std::array<float, kEqBandCount> &bands, const EqPresetSpec &preset) {
    for (size_t i = 0; i < kEqBandCount; ++i) {
        if (std::abs(bands[i] - preset.gainsDb[i]) > 0.05f) {
            return false;
        }
    }
    return true;
}

std::string detectPresetId(const EqualizerState &eq) {
    if (!eq.presetId.empty() && eq.presetId != "custom") {
        for (const auto &preset : kEqPresets) {
            if (preset.id == eq.presetId) {
                return std::string(preset.id);
            }
        }
    }
    for (const auto &preset : kEqPresets) {
        if (bandsMatchPreset(eq.bandsDb, preset)) {
            return std::string(preset.id);
        }
    }
    return "custom";
}

} // namespace

EqualizerSheetController::EqualizerSheetController() = default;

EqualizerSheetController::~EqualizerSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    extrasMap().erase(this);
}

void EqualizerSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::large()});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void EqualizerSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void EqualizerSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = extrasMap()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<EqualizerSheetController>(
        std::static_pointer_cast<EqualizerSheetController>(shared_from_this())
    );

    // Top bar: Reset (glass) | Equalizer | Done (glass)
    extra.resetGlass = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular)
    );
    extra.resetGlass->setContinuousCornerRadius(18.0);
    if (auto glass = std::dynamic_pointer_cast<uiui::GlassEffect>(extra.resetGlass->effect())) {
        glass->setInteractive(true);
        extra.resetGlass->setEffect(glass);
    }
    resetButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    resetButton_->setTitle("Reset");
    resetButton_->setTitleFontSize(15.0);
    resetButton_->setTitleFontWeight(uiui::FontWeight::Medium);
    resetButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            JsBridge::shared().resetEq();
            auto &eq = AppState::shared().settings.equalizer;
            eq.presetId = "flat";
            eq.bandsDb.fill(0.0f);
            self->applyEqualizerState(eq);
            JsBridge::shared().triggerHaptic("select");
        }
    });
    extra.resetGlass->contentView()->addSubview(resetButton_);
    root->addSubview(extra.resetGlass);

    headerTitle_ = std::make_shared<uiui::Label>();
    headerTitle_->setText("Equalizer");
    headerTitle_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    headerTitle_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(headerTitle_);

    extra.doneGlass = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular)
    );
    extra.doneGlass->setContinuousCornerRadius(18.0);
    if (auto glass = std::dynamic_pointer_cast<uiui::GlassEffect>(extra.doneGlass->effect())) {
        glass->setInteractive(true);
        extra.doneGlass->setEffect(glass);
    }
    doneButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    doneButton_->setTitle("Done");
    doneButton_->setTitleFontSize(15.0);
    doneButton_->setTitleFontWeight(uiui::FontWeight::Semibold);
    doneButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->dismiss(true);
        }
    });
    extra.doneGlass->contentView()->addSubview(doneButton_);
    root->addSubview(extra.doneGlass);

    // Preset section label + description
    extra.presetHintLabel = std::make_shared<uiui::Label>();
    extra.presetHintLabel->setText("PRESETS");
    extra.presetHintLabel->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.presetHintLabel);

    // Horizontal preset strip (10 built-in presets + Custom)
    presetStrip_ = std::make_shared<uiui::ScrollView>();
    presetStrip_->setShowsHorizontalScrollIndicator(false);
    presetStrip_->setShowsVerticalScrollIndicator(false);
    presetStrip_->setAlwaysBounceHorizontal(true);
    presetStrip_->setContentInsetAdjustmentBehavior(uiui::ScrollViewContentInsetAdjustmentBehavior::Never);
    root->addSubview(presetStrip_);

    presetButtons_.clear();
    presetButtons_.reserve(kEqPresets.size() + 1);
    for (size_t i = 0; i < kEqPresets.size(); ++i) {
        const auto &preset = kEqPresets[i];
        auto chip = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        const std::string presetId(preset.id);
        chip->setAction([weak, presetId, i](auto) {
            if (auto self = weak.lock()) {
                JsBridge::shared().setEqPreset(presetId);
                auto &eq = AppState::shared().settings.equalizer;
                eq.presetId = presetId;
                eq.bandsDb = kEqPresets[i].gainsDb;
                self->applyEqualizerState(eq);
                JsBridge::shared().triggerHaptic("select");
            }
        });
        presetStrip_->addSubview(chip);
        presetButtons_.push_back(std::move(chip));
    }
    // Custom chip
    auto customChip = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    customChip->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            auto &eq = AppState::shared().settings.equalizer;
            eq.presetId = "custom";
            self->updatePresetChips("custom");
            JsBridge::shared().triggerHaptic("select");
        }
    });
    presetStrip_->addSubview(customChip);
    presetButtons_.push_back(std::move(customChip));

    extra.activePresetDescLabel = std::make_shared<uiui::Label>();
    extra.activePresetDescLabel->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    root->addSubview(extra.activePresetDescLabel);

    // Scrollable 10-band horizontal slider card (InsetGrouped style)
    bandsScrollView_ = std::make_shared<uiui::ScrollView>();
    bandsScrollView_->setAlwaysBounceVertical(true);
    bandsScrollView_->setShowsVerticalScrollIndicator(true);
    bandsScrollView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(bandsScrollView_);

    extra.bandsCard = std::make_shared<uiui::View>();
    extra.bandsCard->layer()->setCornerRadius(16.0);
    extra.bandsCard->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    extra.bandsCard->setClipsToBounds(true);
    bandsScrollView_->addSubview(extra.bandsCard);

    for (size_t i = 0; i < kEqBandCount; ++i) {
        auto &row = bandRows_[i];
        const auto &spec = kEqBands[i];

        row.freqLabel = std::make_shared<uiui::Label>();
        row.freqLabel->setText(std::string(spec.label));
        row.freqLabel->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Semibold));
        extra.bandsCard->addSubview(row.freqLabel);

        row.roleLabel = std::make_shared<uiui::Label>();
        row.roleLabel->setText(std::string(spec.subLabel));
        row.roleLabel->setFont(uiui::Font::systemFont(11.0, uiui::FontWeight::Regular));
        extra.bandsCard->addSubview(row.roleLabel);

        row.slider = std::make_shared<uiui::Slider>();
        row.slider->setMinimumValue(-12.0f);
        row.slider->setMaximumValue(12.0f);
        row.slider->setContinuous(true);
        row.slider->addAction(
            [weak, i](const std::shared_ptr<uiui::Control> &sender) {
                auto self = weak.lock();
                if (!self || self->syncingFromState_) {
                    return;
                }
                const auto slider = std::static_pointer_cast<uiui::Slider>(sender);
                const float raw = std::clamp(slider->value(), -12.0f, 12.0f);
                const float snapped = std::round(raw * 2.0f) * 0.5f;
                self->bandRows_[i].dbLabel->setText(formatDb(snapped));
                auto &eq = AppState::shared().settings.equalizer;
                eq.bandsDb[i] = snapped;
                eq.presetId = "custom";
                self->updatePresetChips("custom");
                JsBridge::shared().setEqBand(kEqBands[i].key, snapped);
            },
            uiui::ControlEvent::ValueChanged
        );
        extra.bandsCard->addSubview(row.slider);

        row.dbLabel = std::make_shared<uiui::Label>();
        row.dbLabel->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Medium));
        row.dbLabel->setTextAlignment(uiui::TextAlignment::Right);
        row.dbLabel->setText(formatDb(0.0f));
        extra.bandsCard->addSubview(row.dbLabel);

        if (i + 1 < kEqBandCount) {
            auto sep = std::make_shared<uiui::View>();
            extra.bandsCard->addSubview(sep);
            extra.separators[i] = std::move(sep);
        }
    }

    updateColors();
    applyEqualizerState(AppState::shared().settings.equalizer);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Settings | StateDirty::Equalizer,
        [weak](const AppState &state, StateDirty) {
            if (auto self = weak.lock()) {
                self->applyEqualizerState(state.settings.equalizer);
            }
        }
    );
}

void EqualizerSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    applyEqualizerState(AppState::shared().settings.equalizer);
}

void EqualizerSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
}

void EqualizerSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void EqualizerSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!extrasMap().contains(this)) {
        return;
    }
    updateColors();
}

void EqualizerSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = extrasMap().find(this);
    if (it == extrasMap().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double topY = safe.top + 18.0; // Clear sheet grabber bar

    // Header bar
    const double resetW = 72.0;
    const double doneW = 72.0;
    const double barH = 36.0;
    extra.resetGlass->setFrame({padX, topY, resetW, barH});
    resetButton_->setFrame({0.0, 0.0, resetW, barH});

    extra.doneGlass->setFrame({size.width - padX - doneW, topY, doneW, barH});
    doneButton_->setFrame({0.0, 0.0, doneW, barH});

    const double titleX = padX + resetW + 8.0;
    const double titleW = std::max(0.0, size.width - 2.0 * titleX);
    headerTitle_->setFrame({titleX, topY, titleW, barH});

    // Presets header + horizontal capsule strip
    double y = topY + barH + 18.0;
    extra.presetHintLabel->setFrame({padX + 4.0, y, std::max(0.0, size.width - 2.0 * padX - 8.0), 16.0});
    y += 22.0;

    const double stripH = 36.0;
    presetStrip_->setFrame({0.0, y, size.width, stripH});
    double chipX = padX;
    for (size_t i = 0; i < presetButtons_.size(); ++i) {
        const std::string title = i < kEqPresets.size() ? std::string(kEqPresets[i].name) : "Custom";
        const double chipW = std::max(64.0, static_cast<double>(title.size()) * 7.6 + 26.0);
        presetButtons_[i]->setFrame({chipX, 1.0, chipW, 34.0});
        chipX += chipW + 8.0;
    }
    presetStrip_->setContentSize({chipX - 8.0 + padX, stripH});
    y += stripH + 8.0;

    extra.activePresetDescLabel->setFrame({padX + 4.0, y, std::max(0.0, size.width - 2.0 * padX - 8.0), 18.0});
    y += 26.0;

    // Bands ScrollView
    const double scrollH = std::max(0.0, size.height - y);
    bandsScrollView_->setFrame({0.0, y, size.width, scrollH});

    const double cardW = std::max(0.0, size.width - 2.0 * padX);
    const double rowH = 56.0;
    const double cardH = rowH * static_cast<double>(kEqBandCount);
    extra.bandsCard->setFrame({padX, 0.0, cardW, cardH});

    const double labelColW = 64.0;
    const double dbColW = 58.0;
    const double rowPadX = 14.0;
    const double gap = 8.0;
    const double sliderW = std::max(80.0, cardW - 2.0 * rowPadX - labelColW - dbColW - 2.0 * gap);

    for (size_t i = 0; i < kEqBandCount; ++i) {
        const double ry = static_cast<double>(i) * rowH;
        auto &row = bandRows_[i];
        row.freqLabel->setFrame({rowPadX, ry + 11.0, labelColW, 18.0});
        row.roleLabel->setFrame({rowPadX, ry + 29.0, labelColW, 15.0});
        row.slider->setFrame({rowPadX + labelColW + gap, ry + 11.0, sliderW, 34.0});
        row.dbLabel->setFrame({cardW - rowPadX - dbColW, ry + 18.0, dbColW, 20.0});
        if (i + 1 < kEqBandCount && extra.separators[i]) {
            extra.separators[i]->setFrame({rowPadX, ry + rowH - 0.5, std::max(0.0, cardW - rowPadX), 0.5});
        }
    }

    bandsScrollView_->setContentSize({size.width, cardH + safe.bottom + 24.0});
}

void EqualizerSheetController::updateColors() {
    auto it = extrasMap().find(this);
    if (it == extrasMap().end() || !headerTitle_ || !resetButton_ || !doneButton_ || !it->second.bandsCard) {
        return;
    }
    auto &extra = it->second;

    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    headerTitle_->setTextColor(uiui::Color::label());
    resetButton_->setTitleColor(uiui::Color::systemBlue());
    doneButton_->setTitleColor(uiui::Color::systemBlue());
    extra.presetHintLabel->setTextColor(uiui::Color::secondaryLabel());
    extra.activePresetDescLabel->setTextColor(uiui::Color::secondaryLabel());
    extra.bandsCard->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());

    for (size_t i = 0; i < kEqBandCount; ++i) {
        bandRows_[i].freqLabel->setTextColor(uiui::Color::label());
        bandRows_[i].roleLabel->setTextColor(uiui::Color::secondaryLabel());
        bandRows_[i].dbLabel->setTextColor(uiui::Color::secondaryLabel());
        if (extra.separators[i]) {
            extra.separators[i]->setBackgroundColor(uiui::Color::separator());
        }
    }

    updatePresetChips(extra.activePresetId);
}

void EqualizerSheetController::applyEqualizerState(const EqualizerState &eq) {
    syncingFromState_ = true;
    for (size_t i = 0; i < kEqBandCount; ++i) {
        const float db = std::clamp(eq.bandsDb[i], -12.0f, 12.0f);
        if (!bandRows_[i].slider->isInteractivelyTracking() && !bandRows_[i].slider->isTracking()) {
            bandRows_[i].slider->setValue(db, false);
        }
        bandRows_[i].dbLabel->setText(formatDb(db));
    }
    syncingFromState_ = false;
    updatePresetChips(detectPresetId(eq));
}

void EqualizerSheetController::updatePresetChips(std::string_view activePresetId) {
    auto it = extrasMap().find(this);
    if (it != extrasMap().end()) {
        it->second.activePresetId = std::string(activePresetId);
        if (it->second.activePresetDescLabel) {
            it->second.activePresetDescLabel->setText(presetDescription(activePresetId));
        }
    }

    for (size_t i = 0; i < presetButtons_.size(); ++i) {
        const bool isCustom = (i == kEqPresets.size());
        const std::string_view id = isCustom ? std::string_view("custom") : kEqPresets[i].id;
        const std::string title = isCustom ? "Custom" : std::string(kEqPresets[i].name);
        const bool selected = (id == activePresetId);

        uiui::ButtonConfiguration cfg;
        cfg.style = selected ? uiui::ButtonConfiguration::Style::Filled
                             : uiui::ButtonConfiguration::Style::Gray;
        cfg.title = title;
        cfg.fontSize = 13.0;
        cfg.cornerRadius = 17.0;
        cfg.contentInsets = {6.0, 12.0, 6.0, 12.0};
        cfg.titleFont = uiui::Font::systemFont(13.0, selected ? uiui::FontWeight::Semibold
                                                              : uiui::FontWeight::Medium);
        if (selected) {
            cfg.backgroundColor = uiui::Color::systemBlue();
            cfg.foregroundColor = uiui::Color::white();
        } else {
            cfg.backgroundColor = uiui::Color::tertiarySystemFill();
            cfg.foregroundColor = uiui::Color::label();
        }
        presetButtons_[i]->setConfiguration(cfg);
    }
}

std::string EqualizerSheetController::formatDb(float db) {
    if (std::abs(db) < 0.05f) {
        return "0.0 dB";
    }
    char buf[24];
    std::snprintf(buf, sizeof(buf), "%+.1f dB", static_cast<double>(db));
    return std::string(buf);
}

} // namespace dtunes::ui

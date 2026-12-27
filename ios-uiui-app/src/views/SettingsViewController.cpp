#include "views/SettingsViewController.h"

#include "UiUi/Controllers/AlertController/AlertController.h"
#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/Views/CollectionViewList/CollectionLayoutListConfiguration.h"
#include "UiUi/Views/CollectionViewListCell/CellAccessory.h"
#include "UiUi/Views/CollectionViewListCell/CollectionViewListCell.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/ListContent/ListContentConfiguration.h"
#include "UiUi/Views/NavigationItem/NavigationItem.h"
#include "UiUi/Views/PickerView/PickerView.h"
#include "UiUi/Views/SegmentedControl/SegmentedControl.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include "core/JsBridge.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace dtunes::ui {

namespace {

constexpr double kTabBarHeight = 62.0;
constexpr double kMiniPlayerHeight = 54.0;
constexpr double kMiniPlayerGap = 8.0;

constexpr const char *kSettingsCellId = "dtunes.settings.cell";
constexpr const char *kSettingsHeaderId = "dtunes.settings.header";
constexpr const char *kSettingsFooterId = "dtunes.settings.footer";

// Hosted control configuration matching KitGalleryIOS/Gallery/GalleryListPage.cpp.
class EmbeddedControlConfiguration final : public uiui::ContentConfiguration {
    public:
    EmbeddedControlConfiguration(std::shared_ptr<uiui::View> control, double height)
        : control_(std::move(control)), height_(height) {}

    const std::shared_ptr<uiui::View> &control() const {
        return control_;
    }

    double height() const {
        return height_;
    }

    std::shared_ptr<uiui::View> makeContentView() const override;

    std::shared_ptr<const uiui::ContentConfiguration>
    updated(const uiui::CellConfigurationState &) const override {
        return std::make_shared<EmbeddedControlConfiguration>(*this);
    }

    private:
    std::shared_ptr<uiui::View> control_;
    double height_ = 32.0;
};

class EmbeddedControlView final : public uiui::View, public uiui::ContentView {
    public:
    EmbeddedControlView() {
        setPreservesSuperviewLayoutMargins(true);
    }

    std::shared_ptr<const uiui::ContentConfiguration> configuration() const override {
        return config_;
    }

    void setConfiguration(std::shared_ptr<const uiui::ContentConfiguration> configuration) override {
        auto cfg = std::dynamic_pointer_cast<const EmbeddedControlConfiguration>(configuration);
        if (!cfg) {
            return;
        }
        if (config_ && config_->control() != cfg->control() &&
            config_->control()->superview().get() == this) {
            config_->control()->removeFromSuperview();
        }
        config_ = std::move(cfg);
        if (config_->control() && config_->control()->superview().get() != this) {
            addSubview(config_->control());
        }
        setNeedsLayout();
    }

    bool supportsConfiguration(const uiui::ContentConfiguration &configuration) const override {
        return dynamic_cast<const EmbeddedControlConfiguration *>(&configuration) != nullptr;
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const double w = std::isfinite(size.width) && size.width > 0 ? size.width : bounds().size.width;
        const double h = config_ ? config_->height() : 32.0;
        return {w, h + 20.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::View::layoutSubviews();
        if (!config_ || !config_->control()) {
            return;
        }
        const auto sz = bounds().size;
        const auto m = layoutMargins();
        const double x = std::max(14.0, m.left);
        const double w = std::max(0.0, sz.width - x - std::max(14.0, m.right));
        const double h = config_->height();
        config_->control()->setFrame({x, (sz.height - h) * 0.5, w, h});
    }

    private:
    std::shared_ptr<const EmbeddedControlConfiguration> config_;
};

std::shared_ptr<uiui::View> EmbeddedControlConfiguration::makeContentView() const {
    auto v = std::make_shared<EmbeddedControlView>();
    v->setConfiguration(std::make_shared<EmbeddedControlConfiguration>(*this));
    return v;
}

std::string formatCountdown(const SleepTimerState &timer) {
    if (!timer.active) {
        return "Off";
    }
    if (timer.endOfTrack) {
        return "End of Track";
    }
    if (timer.remainingSec <= 0.0) {
        return timer.label.empty() ? "Active" : timer.label;
    }
    const int64_t total = static_cast<int64_t>(std::ceil(timer.remainingSec));
    const int64_t hours = total / 3600;
    const int64_t mins = (total % 3600) / 60;
    const int64_t secs = total % 60;
    char buf[32];
    if (hours > 0) {
        std::snprintf(buf, sizeof(buf), "%lld:%02lld:%02lld", static_cast<long long>(hours),
                      static_cast<long long>(mins), static_cast<long long>(secs));
    } else {
        std::snprintf(buf, sizeof(buf), "%02lld:%02lld", static_cast<long long>(mins),
                      static_cast<long long>(secs));
    }
    return buf;
}

std::string eqPresetDisplayName(std::string_view presetId) {
    for (const auto &p : kEqPresets) {
        if (p.id == presetId) {
            return std::string(p.name);
        }
    }
    return presetId.empty() ? "Flat" : "Custom";
}

std::string qualityDisplayLabel(AudioQuality q) {
    switch (q) {
        case AudioQuality::Low:
            return "Low (96 kbps)";
        case AudioQuality::Medium:
            return "Standard (160 kbps)";
        case AudioQuality::High:
            return "High (320 kbps)";
        case AudioQuality::Lossless:
            return "Extreme / Lossless";
    }
    return "High (320 kbps)";
}

std::string qualityShortLabel(AudioQuality q) {
    switch (q) {
        case AudioQuality::Low:
            return "Low";
        case AudioQuality::Medium:
            return "Standard";
        case AudioQuality::High:
            return "High";
        case AudioQuality::Lossless:
            return "Extreme";
    }
    return "High";
}

// ============================================================================
// Native PickerView Sheet for Audio Quality (fallback when host picker unset)
// ============================================================================
class QualityPickerSheet final : public uiui::ViewController,
                                 public uiui::PickerViewDataSource,
                                 public uiui::PickerViewDelegate {
    public:
    explicit QualityPickerSheet(AudioQuality initial) : selected_(initial) {
        setTitle("Audio Quality");
        setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
        if (auto sheet = sheetPresentationController()) {
            sheet->setDetents({uiui::SheetPresentationController::Detent::medium()});
            sheet->setPrefersGrabberVisible(true);
        }
    }

    int numberOfComponents(uiui::PickerView &) override {
        return 1;
    }

    int numberOfRowsInComponent(uiui::PickerView &, int) override {
        return 4;
    }

    std::string titleForRow(uiui::PickerView &, int row, int) override {
        return qualityDisplayLabel(static_cast<AudioQuality>(std::clamp(row, 0, 3)));
    }

    void didSelectRow(uiui::PickerView &, int row, int) override {
        selected_ = static_cast<AudioQuality>(std::clamp(row, 0, 3));
    }

    protected:
    void loadView() override {
        auto root = std::make_shared<uiui::View>();
        root->setBackgroundColor(uiui::Color::systemGroupedBackground());
        setView(root);
    }

    void viewDidLoad() override {
        uiui::ViewController::viewDidLoad();

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setText("Streaming Audio Quality");
        titleLabel_->setFont(uiui::Font::systemFont(18.0, uiui::FontWeight::Semibold));
        titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
        titleLabel_->setTextColor(uiui::Color::label());
        view()->addSubview(titleLabel_);

        picker_ = std::make_shared<uiui::PickerView>();
        auto self = std::static_pointer_cast<QualityPickerSheet>(shared_from_this());
        picker_->setDataSource(self);
        picker_->setDelegate(self);
        picker_->reloadAllComponents();
        picker_->selectRow(static_cast<int>(selected_), 0, false);
        view()->addSubview(picker_);

        cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        {
            uiui::ButtonConfiguration bc;
            bc.style = uiui::ButtonConfiguration::Style::Gray;
            bc.title = "Cancel";
            bc.cornerRadius = 12.0;
            bc.contentInsets = {10.0, 14.0, 10.0, 14.0};
            cancelButton_->setConfiguration(bc);
        }
        std::weak_ptr<QualityPickerSheet> weakSelf = self;
        cancelButton_->setAction([weakSelf](const std::shared_ptr<uiui::Control> &) {
            if (auto s = weakSelf.lock()) {
                s->dismiss(true);
            }
        });
        view()->addSubview(cancelButton_);

        doneButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        {
            uiui::ButtonConfiguration bc;
            bc.style = uiui::ButtonConfiguration::Style::Filled;
            bc.title = "Apply";
            bc.cornerRadius = 12.0;
            bc.contentInsets = {10.0, 14.0, 10.0, 14.0};
            doneButton_->setConfiguration(bc);
        }
        doneButton_->setAction([weakSelf](const std::shared_ptr<uiui::Control> &) {
            if (auto s = weakSelf.lock()) {
                const auto q = s->selected_;
                AppState::shared().settings.quality = q;
                JsBridge::shared().setAudioQuality(q);
                AppState::shared().notify(StateDirty::Settings);
                s->dismiss(true);
            }
        });
        view()->addSubview(doneButton_);
    }

    void viewDidLayoutSubviews() override {
        uiui::ViewController::viewDidLayoutSubviews();
        const auto sz = view()->bounds().size;
        const auto safe = view()->safeAreaInsets();
        const double pad = 20.0;
        const double contentW = std::max(0.0, sz.width - pad * 2.0);
        titleLabel_->setFrame({pad, safe.top + 22.0, contentW, 26.0});
        const double pickerH = std::min(196.0, std::max(120.0, sz.height - safe.top - safe.bottom - 140.0));
        picker_->setFrame({pad, safe.top + 56.0, contentW, pickerH});
        const double btnY = safe.top + 56.0 + pickerH + 14.0;
        const double gap = 12.0;
        const double btnW = (contentW - gap) * 0.5;
        cancelButton_->setFrame({pad, btnY, btnW, 44.0});
        doneButton_->setFrame({pad + btnW + gap, btnY, btnW, 44.0});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::ViewController::traitCollectionDidChange(previous);
        view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
        if (titleLabel_) {
            titleLabel_->setTextColor(uiui::Color::label());
        }
    }

    private:
    AudioQuality selected_ = AudioQuality::High;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::PickerView> picker_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::Button> doneButton_;
};

enum class RowId {
    AccountProfile,
    SignIn,
    EditProfile,
    SignOut,
    AppearanceSegment,
    AudioQuality,
    Equalizer,
    SleepTimer,
    ListeningStats,
    Wrapped2026,
    ReviewsDev,
    OfflineUsage,
    ClearDownloads,
    ResetCache,
    Changelog,
    ReportAi,
    SendFeedback,
    PrivacyPolicy,
    About,
};

struct RowSpec {
    RowId id = RowId::About;
    std::string title;
    std::string subtitle;
    std::string value;
    std::string icon;
    bool disclosure = false;
    bool destructive = false;
    bool accent = false;
};

struct SectionSpec {
    std::string header;
    std::string footer;
    std::vector<RowSpec> rows;
};

} // namespace

// ============================================================================
// SettingsViewController::Adapter (pure native iOS InsetGrouped Settings table)
// ============================================================================
class SettingsViewController::Adapter final : public uiui::CollectionViewDataSource,
                                              public uiui::CollectionViewDelegate {
    public:
    explicit Adapter(SettingsViewController &owner) : owner_(owner) {
        appearanceControl_ = std::make_shared<uiui::SegmentedControl>();
        appearanceControl_->setSegments({{"System", nullptr}, {"Light", nullptr}, {"Dark", nullptr}});
        appearanceControl_->setSelectedSegmentIndex(
            static_cast<size_t>(AppState::shared().settings.appearance), false
        );
        appearanceControl_->addAction(
            [](const std::shared_ptr<uiui::Control> &sender) {
                auto seg = std::static_pointer_cast<uiui::SegmentedControl>(sender);
                const size_t idx = seg->selectedSegmentIndex().value_or(0);
                const auto mode = static_cast<AppearanceMode>(std::min<size_t>(idx, 2));
                AppState::shared().settings.appearance = mode;
                JsBridge::shared().setAppearance(mode);
            },
            uiui::ControlEvent::ValueChanged
        );
    }

    void syncAppearanceSegment(AppearanceMode mode) {
        const size_t idx = static_cast<size_t>(std::clamp(static_cast<int>(mode), 0, 2));
        if (appearanceControl_->selectedSegmentIndex() != idx) {
            appearanceControl_->setSelectedSegmentIndex(idx, true);
        }
    }

    void rebuildSections(const AppState &state) {
        sections_.clear();
        maybeLoadAvatar(state.auth.avatarUrl);

        // 0. Account
        {
            SectionSpec sec;
            sec.header = "Account";
            const bool signedIn = state.auth.signedIn;
            RowSpec profile;
            profile.id = RowId::AccountProfile;
            profile.title = signedIn ? (state.auth.username.empty() ? "D'Verse User" : state.auth.username)
                                     : "Guest User";
            profile.subtitle = signedIn
                                   ? (state.auth.email.empty() ? "Signed in with D'Verse" : state.auth.email)
                                   : "Sign in to sync library & AI mixes";
            profile.icon = std::string(signedIn ? IconName::PersonCircleFill : IconName::PersonCircle);
            profile.disclosure = signedIn;
            sec.rows.push_back(std::move(profile));

            if (!signedIn) {
                RowSpec signIn;
                signIn.id = RowId::SignIn;
                signIn.title = "Sign In with D'Verse";
                signIn.accent = true;
                sec.rows.push_back(std::move(signIn));
            } else {
                RowSpec edit;
                edit.id = RowId::EditProfile;
                edit.title = "Edit Profile";
                edit.icon = std::string(IconName::Pencil);
                edit.disclosure = true;
                sec.rows.push_back(std::move(edit));

                RowSpec signOut;
                signOut.id = RowId::SignOut;
                signOut.title = "Sign Out";
                signOut.destructive = true;
                sec.rows.push_back(std::move(signOut));
            }
            sections_.push_back(std::move(sec));
        }

        // 1. Appearance
        {
            SectionSpec sec;
            sec.header = "Appearance";
            RowSpec seg;
            seg.id = RowId::AppearanceSegment;
            sec.rows.push_back(std::move(seg));
            sections_.push_back(std::move(sec));
        }

        // 2. Playback & Audio
        {
            SectionSpec sec;
            sec.header = "Playback & Audio";
            sec.rows.push_back({
                RowId::AudioQuality,
                "Audio Quality",
                {},
                qualityShortLabel(state.settings.quality),
                std::string(IconName::Headphones),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::Equalizer,
                "Equalizer",
                {},
                eqPresetDisplayName(state.settings.equalizer.presetId),
                std::string(IconName::SliderHorizontal3),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::SleepTimer,
                "Sleep Timer",
                {},
                formatCountdown(state.settings.sleepTimer),
                std::string(IconName::MoonStarsFill),
                true,
                false,
                false,
            });
            sections_.push_back(std::move(sec));
        }

        // 3. Library & Insights
        {
            SectionSpec sec;
            sec.header = "Library & Insights";
            sec.rows.push_back({
                RowId::ListeningStats,
                "Listening Stats",
                {},
                {},
                std::string(IconName::ChartBarFill),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::Wrapped2026,
                "Wrapped 2026",
                {},
                "Open",
                std::string(IconName::GiftFill),
                true,
                false,
                false,
            });
            if (state.auth.isAuthorizedDev) {
                sec.rows.push_back({
                    RowId::ReviewsDev,
                    "Reviews",
                    {},
                    "Dev",
                    std::string(IconName::StarFill),
                    true,
                    false,
                    false,
                });
            }
            sections_.push_back(std::move(sec));
        }

        // 4. Storage & Support
        {
            SectionSpec sec;
            sec.header = "Storage & Support";
            const std::string version = state.settings.appVersion.empty() ? "1.6.1" : state.settings.appVersion;
            sec.footer = "D'Tunes v" + version;

            std::string usage = state.library.downloads.usageText;
            if (usage.empty()) {
                const size_t n = state.library.downloads.items.size();
                usage = std::to_string(n) + (n == 1 ? " track" : " tracks");
            }
            sec.rows.push_back({
                RowId::OfflineUsage,
                "Downloads",
                {},
                usage,
                std::string(IconName::ArrowDownCircle),
                false,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::ClearDownloads,
                "Clear Downloads",
                {},
                {},
                {},
                false,
                true,
                false,
            });
            sec.rows.push_back({
                RowId::ResetCache,
                "Reset Cache & Data",
                {},
                {},
                {},
                false,
                true,
                false,
            });
            sec.rows.push_back({
                RowId::Changelog,
                "Changelog",
                {},
                {},
                std::string(IconName::DocText),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::ReportAi,
                "Report AI Output",
                {},
                {},
                std::string(IconName::ExclamationmarkTriangle),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::SendFeedback,
                "Send Feedback / Review",
                {},
                {},
                std::string(IconName::QuoteBubble),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::PrivacyPolicy,
                "Privacy Policy",
                {},
                {},
                std::string(IconName::DocText),
                true,
                false,
                false,
            });
            sec.rows.push_back({
                RowId::About,
                "About D'Tunes",
                {},
                "v" + version,
                std::string(IconName::InfoCircle),
                true,
                false,
                false,
            });
            sections_.push_back(std::move(sec));
        }

        syncAppearanceSegment(state.settings.appearance);
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return sections_.size();
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        return section < sections_.size() ? sections_[section].rows.size() : 0;
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>(kSettingsCellId, indexPath);
        const auto &row = sections_[indexPath.section].rows[indexPath.item];

        if (row.id == RowId::AppearanceSegment) {
            cell->setContentConfiguration(
                std::make_shared<EmbeddedControlConfiguration>(appearanceControl_, 32.0)
            );
            cell->setAccessories({});
            return cell;
        }

        if (row.id == RowId::AccountProfile) {
            auto cfg = uiui::ListContentConfiguration::subtitleCell();
            cfg.text = row.title;
            cfg.textProperties.font = uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold);
            cfg.secondaryText = row.subtitle;
            cfg.secondaryTextProperties.color = uiui::Color::secondaryLabel();
            if (avatarImage_) {
                cfg.image = avatarImage_;
                cfg.imageProperties.cornerRadius = 22.0;
                cfg.imageProperties.maximumSize = {44.0, 44.0};
                cfg.imageProperties.reservedLayoutSize = {44.0, 44.0};
            } else {
                cfg.image = systemIcon(row.icon, 36.0, uiui::ImageSymbolWeight::Regular);
                cfg.imageProperties.tintColor = uiui::Color::secondaryLabel();
                cfg.imageProperties.reservedLayoutSize = {44.0, 44.0};
            }
            cfg.imageToTextPadding = 12.0;
            cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
            cell->setAccessories(
                row.disclosure ? std::vector<uiui::CellAccessory>{uiui::CellAccessory::disclosureIndicator()}
                               : std::vector<uiui::CellAccessory>{}
            );
            return cell;
        }

        auto cfg = row.value.empty() ? cell->defaultContentConfiguration()
                                     : uiui::ListContentConfiguration::valueCell();
        cfg.text = row.title;
        if (row.destructive) {
            cfg.textProperties.color = uiui::Color::systemRed();
        } else if (row.accent) {
            cfg.textProperties.color = uiui::Color::tintColor();
        } else {
            cfg.textProperties.color = uiui::Color::label();
        }

        if (!row.value.empty()) {
            cfg.secondaryText = row.value;
            cfg.secondaryTextProperties.color = uiui::Color::secondaryLabel();
        }

        if (!row.icon.empty()) {
            cfg.image = systemIcon(row.icon, 18.0, uiui::ImageSymbolWeight::Medium);
            cfg.imageProperties.tintColor = uiui::Color::tintColor();
            cfg.imageProperties.reservedLayoutSize = {26.0, 0.0};
            cfg.imageToTextPadding = 12.0;
        }

        cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
        cell->setAccessories(
            row.disclosure ? std::vector<uiui::CellAccessory>{uiui::CellAccessory::disclosureIndicator()}
                           : std::vector<uiui::CellAccessory>{}
        );
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind == uiui::CollectionElementKindSectionHeader) {
            auto h = std::dynamic_pointer_cast<uiui::CollectionViewListCell>(
                cv.dequeueReusableSupplementaryView(kind, kSettingsHeaderId, indexPath)
            );
            if (h) {
                auto cfg = h->defaultContentConfiguration();
                cfg.text = sections_[indexPath.section].header;
                h->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
            }
            return h;
        }
        if (kind == uiui::CollectionElementKindSectionFooter) {
            auto f = std::dynamic_pointer_cast<uiui::CollectionViewListCell>(
                cv.dequeueReusableSupplementaryView(kind, kSettingsFooterId, indexPath)
            );
            if (f) {
                auto cfg = f->defaultContentConfiguration();
                cfg.text = sections_[indexPath.section].footer;
                f->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
            }
            return f;
        }
        return nullptr;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &indexPath) override {
        const auto id = sections_[indexPath.section].rows[indexPath.item].id;
        return id != RowId::AppearanceSegment && id != RowId::OfflineUsage;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        const auto id = sections_[indexPath.section].rows[indexPath.item].id;
        switch (id) {
            case RowId::AccountProfile:
                if (AppState::shared().auth.signedIn && owner_.handlers_.onOpenProfileEdit) {
                    owner_.handlers_.onOpenProfileEdit();
                }
                break;
            case RowId::SignIn:
                JsBridge::shared().signInWithGoogle();
                break;
            case RowId::EditProfile:
                if (owner_.handlers_.onOpenProfileEdit) {
                    owner_.handlers_.onOpenProfileEdit();
                }
                break;
            case RowId::SignOut:
                confirmSignOut();
                break;
            case RowId::AudioQuality:
                if (owner_.handlers_.onOpenQualityPicker) {
                    owner_.handlers_.onOpenQualityPicker();
                } else {
                    auto sheet = std::make_shared<QualityPickerSheet>(AppState::shared().settings.quality);
                    owner_.present(sheet, true);
                }
                break;
            case RowId::Equalizer:
                if (owner_.handlers_.onOpenEqualizer) {
                    owner_.handlers_.onOpenEqualizer();
                }
                break;
            case RowId::SleepTimer:
                if (owner_.handlers_.onOpenSleepTimer) {
                    owner_.handlers_.onOpenSleepTimer();
                }
                break;
            case RowId::ListeningStats:
                if (owner_.handlers_.onOpenStats) {
                    owner_.handlers_.onOpenStats();
                }
                break;
            case RowId::Wrapped2026:
                JsBridge::shared().openExternal("/wrapped");
                break;
            case RowId::ReviewsDev:
                if (owner_.handlers_.onOpenReviews) {
                    owner_.handlers_.onOpenReviews();
                }
                break;
            case RowId::ClearDownloads:
                if (owner_.handlers_.onConfirmClearDownloads) {
                    owner_.handlers_.onConfirmClearDownloads();
                } else {
                    confirmClearDownloads();
                }
                break;
            case RowId::ResetCache:
                if (owner_.handlers_.onConfirmResetAllData) {
                    owner_.handlers_.onConfirmResetAllData();
                } else {
                    confirmResetAllData();
                }
                break;
            case RowId::Changelog:
                if (owner_.handlers_.onOpenChangelog) {
                    owner_.handlers_.onOpenChangelog();
                }
                break;
            case RowId::ReportAi:
                if (owner_.handlers_.onOpenAiReport) {
                    owner_.handlers_.onOpenAiReport();
                }
                break;
            case RowId::SendFeedback:
                if (owner_.handlers_.onOpenReviewSubmit) {
                    owner_.handlers_.onOpenReviewSubmit();
                } else {
                    JsBridge::shared().openExternal("/feedback/");
                }
                break;
            case RowId::PrivacyPolicy:
                JsBridge::shared().openExternal("/privacy_policy/");
                break;
            case RowId::About:
                JsBridge::shared().openExternal("/about/");
                break;
            case RowId::AppearanceSegment:
            case RowId::OfflineUsage:
                break;
        }
    }

    private:
    void maybeLoadAvatar(std::string_view url) {
        if (url == avatarUrl_) {
            return;
        }
        avatarUrl_ = std::string(url);
        const uint64_t gen = ++avatarGen_;
        if (url.empty()) {
            avatarImage_.reset();
            return;
        }
        std::weak_ptr<SettingsViewController> weakOwner =
            std::static_pointer_cast<SettingsViewController>(owner_.shared_from_this());
        auto cached = ImageLoader::shared().load(
            url, ArtworkBucket::Avatar,
            [weakOwner, gen](std::shared_ptr<const uiui::Image> img) {
                if (auto owner = weakOwner.lock(); owner && owner->adapter_ && owner->adapter_->avatarGen_ == gen) {
                    owner->adapter_->avatarImage_ = std::move(img);
                    if (owner->collectionView_) {
                        owner->collectionView_->reloadData();
                    }
                }
            }
        );
        avatarImage_ = std::move(cached);
    }

    void confirmSignOut() {
        auto alert = uiui::AlertController::create(
            "Sign Out of D'Verse?",
            "Your local playback remains available, but cloud sync will pause until you sign back in.",
            uiui::AlertController::Style::Alert
        );
        alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
        alert->addAction(uiui::AlertAction::create(
            "Sign Out", uiui::AlertAction::Style::Destructive,
            [](uiui::AlertAction &) { JsBridge::shared().signOut(); }
        ));
        owner_.present(alert, true);
    }

    void confirmClearDownloads() {
        auto alert = uiui::AlertController::create(
            "Clear All Downloads?",
            "All offline songs stored on this device will be removed.",
            uiui::AlertController::Style::Alert
        );
        alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
        alert->addAction(uiui::AlertAction::create(
            "Clear Downloads", uiui::AlertAction::Style::Destructive,
            [](uiui::AlertAction &) { JsBridge::shared().clearDownloads(); }
        ));
        owner_.present(alert, true);
    }

    void confirmResetAllData() {
        auto alert = uiui::AlertController::create(
            "Reset Cache & Data?",
            "This clears cached artwork, settings, history, and local library data.",
            uiui::AlertController::Style::Alert
        );
        alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
        alert->addAction(uiui::AlertAction::create(
            "Reset Data", uiui::AlertAction::Style::Destructive,
            [](uiui::AlertAction &) {
                ImageLoader::shared().clearCache();
                JsBridge::shared().clearAllData();
            }
        ));
        owner_.present(alert, true);
    }

    SettingsViewController &owner_;
    std::vector<SectionSpec> sections_;
    std::shared_ptr<uiui::SegmentedControl> appearanceControl_;
    std::shared_ptr<const uiui::Image> avatarImage_;
    std::string avatarUrl_;
    uint64_t avatarGen_ = 0;
};

// ============================================================================
// SettingsViewController Implementation
// ============================================================================
SettingsViewController::SettingsViewController() {
    setTitle("Settings");
}

SettingsViewController::~SettingsViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void SettingsViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void SettingsViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    navigationItem()->setTitle("Settings");
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Automatic);

    uiui::CollectionLayoutListConfiguration listCfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
    listCfg.headerMode = uiui::CollectionLayoutListHeaderMode::Supplementary;
    listCfg.footerMode = uiui::CollectionLayoutListFooterMode::Supplementary;
    auto layout = uiui::CollectionViewCompositionalLayout::list(listCfg);

    collectionView_ = std::make_shared<uiui::CollectionView>(layout);
    collectionView_->setAlwaysBounceVertical(true);
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    collectionView_->registerCellClass<uiui::CollectionViewListCell>(kSettingsCellId);
    collectionView_->registerSupplementaryViewClass<uiui::CollectionViewListCell>(
        uiui::CollectionElementKindSectionHeader, kSettingsHeaderId
    );
    collectionView_->registerSupplementaryViewClass<uiui::CollectionViewListCell>(
        uiui::CollectionElementKindSectionFooter, kSettingsFooterId
    );

    adapter_ = std::make_shared<Adapter>(*this);
    adapter_->rebuildSections(AppState::shared());
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    std::weak_ptr<SettingsViewController> weakSelf =
        std::static_pointer_cast<SettingsViewController>(shared_from_this());
    stateSub_ = AppState::shared().subscribe(
        StateDirty::Settings | StateDirty::Auth | StateDirty::Downloads | StateDirty::Timer |
            StateDirty::Equalizer | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
    updateColors();
}

void SettingsViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
    if (adapter_ && collectionView_) {
        adapter_->rebuildSections(AppState::shared());
        collectionView_->reloadData();
    }
}

void SettingsViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    if (collectionView_) {
        collectionView_->setFrame(view()->bounds());
        auto inset = collectionView_->contentInset();
        const auto &env = AppState::shared().env;
        const double desiredBottom = env.safeBottomPt + kTabBarHeight + 16.0 +
                                     (AppState::shared().playback.hasTrack ? (kMiniPlayerHeight + kMiniPlayerGap) : 0.0);
        inset.bottom_ = std::max(16.0, desiredBottom - collectionView_->safeAreaInsets().bottom);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
}

void SettingsViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void SettingsViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void SettingsViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void SettingsViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Settings) || hasDirty(dirty, StateDirty::Auth) ||
        hasDirty(dirty, StateDirty::Downloads) || hasDirty(dirty, StateDirty::Timer) ||
        hasDirty(dirty, StateDirty::Equalizer)) {
        // Avoid tearing down the animating SegmentedControl on pure appearance changes.
        adapter_->rebuildSections(state);
        collectionView_->reloadData();
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback)) {
        view()->setNeedsLayout();
    }
}

} // namespace dtunes::ui

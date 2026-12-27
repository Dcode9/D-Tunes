#include "modals/LibraryModals.h"

#include "UiUi/Colors/Color.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutSection.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/Views/CollectionViewListCell/CollectionViewListCell.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "components/SectionHeaderView.h"
#include "components/SongRowCell.h"
#include "core/Icons.h"
#include "core/InputOverlay.h"
#include "core/JsBridge.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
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

uiui::Color parseHexColor(std::string_view hex, uiui::Color fallback) {
    if (hex.size() == 7 && hex[0] == '#') {
        unsigned int r = 0, g = 0, b = 0;
        if (std::sscanf(std::string(hex).c_str(), "#%02x%02x%02x", &r, &g, &b) == 3) {
            return uiui::Color(
                static_cast<float>(r) / 255.0f,
                static_cast<float>(g) / 255.0f,
                static_cast<float>(b) / 255.0f,
                1.0f
            );
        }
    }
    return fallback;
}

constexpr std::array<const char *, 6> kPlaylistColors = {
    "#007AFF", // System Blue
    "#FF3B30", // System Red
    "#34C759", // System Green
    "#FF9500", // System Orange
    "#AF52DE", // System Purple
    "#5856D6", // System Indigo
};

constexpr std::array<std::string_view, 6> kPlaylistIcons = {
    IconName::MusicNoteList,
    IconName::HeartFill,
    IconName::Sparkles,
    IconName::Headphones,
    IconName::StarFill,
    IconName::BoltFill,
};

struct ShapeOption {
    const char *id;
    const char *label;
};

constexpr std::array<ShapeOption, 4> kShapeOptions = {{
    {"rounded", "Rounded"},
    {"circle", "Circle"},
    {"square", "Square"},
    {"star", "Star"},
}};

std::shared_ptr<uiui::CollectionViewCompositionalLayout> makeRowListLayout(double rowHeight, bool withHeaders) {
    auto provider = [rowHeight, withHeaders](size_t, const uiui::CollectionLayoutEnvironment &) {
        const auto itemSize = uiui::CollectionLayoutSize{
            uiui::CollectionLayoutDimension::fractionalWidth(1.0),
            uiui::CollectionLayoutDimension::absolute(rowHeight),
        };
        auto item = uiui::CollectionLayoutItem::make(itemSize);
        auto group = uiui::CollectionLayoutGroup::vertical(itemSize, {item});
        auto section = uiui::CollectionLayoutSection::make(group);
        if (withHeaders) {
            auto headerSize = uiui::CollectionLayoutSize{
                uiui::CollectionLayoutDimension::fractionalWidth(1.0),
                uiui::CollectionLayoutDimension::absolute(36.0),
            };
            auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
                headerSize,
                SectionHeaderView::kElementKind,
                uiui::RectAlignment::Top
            );
            section->setBoundarySupplementaryItems({header});
        }
        return section;
    };
    return std::make_shared<uiui::CollectionViewCompositionalLayout>(provider);
}

// Reusable compact song row cell with trailing action button (+ or -).
class EditorTrackCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseId = "dtunes.editorTrack.cell";

    EditorTrackCell() = default;

    void configure(const Track &track, bool isAddAction, std::function<void()> onAction) {
        ensureSubviews();
        onAction_ = std::move(onAction);
        songRow_->configure(track, false, std::nullopt, true, false, false, {});
        songRow_->setShowSeparator(true);
        const auto icon = isAddAction ? IconName::PlusCircleFill : IconName::MinusCircleFill;
        const auto tint = isAddAction ? uiui::Color::systemBlue() : uiui::Color::systemRed();
        actionButton_->setImage(systemIconTinted(icon, tint, 22.0));
        actionButton_->setAction([this](auto) {
            if (onAction_) {
                onAction_();
            }
        });
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        onAction_ = {};
        if (songRow_) {
            songRow_->prepareForReuse();
        }
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto b = bounds().size;
        const double trailingW = 48.0;
        songRow_->setFrame({0.0, 0.0, std::max(0.0, b.width - trailingW), b.height});
        actionButton_->setFrame({b.width - trailingW, (b.height - 44.0) * 0.5, 44.0, 44.0});
    }

    private:
    void ensureSubviews() {
        if (songRow_) {
            return;
        }
        songRow_ = std::make_shared<SongRowCell>();
        contentView()->addSubview(songRow_);

        actionButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        contentView()->addSubview(actionButton_);
    }

    std::shared_ptr<SongRowCell> songRow_;
    std::shared_ptr<uiui::Button> actionButton_;
    std::function<void()> onAction_;
};

// Sidecar extras to avoid modifying frozen LibraryModals.h.
struct EditorExtra {
    std::shared_ptr<uiui::VisualEffectView> cancelGlass;
    std::shared_ptr<uiui::VisualEffectView> saveGlass;
    std::shared_ptr<uiui::Label> nameHeading;
    std::shared_ptr<uiui::Label> styleHeading;
    std::shared_ptr<uiui::Label> tracksHeading;
    bool visible = false;
};
struct SelectorExtra {
    std::shared_ptr<uiui::VisualEffectView> cancelGlass;
    std::shared_ptr<uiui::Label> trackSubtitle;
};
struct SpotifyExtra {
    std::shared_ptr<uiui::VisualEffectView> closeGlass;
    std::shared_ptr<uiui::Label> hintLabel;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner;
    bool visible = false;
};
struct YtExtra {
    std::shared_ptr<uiui::VisualEffectView> closeGlass;
    std::shared_ptr<uiui::View> optionsCard;
    std::shared_ptr<uiui::View> sep1;
    std::shared_ptr<uiui::View> sep2;
    std::shared_ptr<uiui::Label> playlistsHeading;
};

std::unordered_map<const PlaylistEditorSheetController *, EditorExtra> &editorExtras() {
    static std::unordered_map<const PlaylistEditorSheetController *, EditorExtra> m;
    return m;
}
std::unordered_map<const PlaylistSelectorSheetController *, SelectorExtra> &selectorExtras() {
    static std::unordered_map<const PlaylistSelectorSheetController *, SelectorExtra> m;
    return m;
}
std::unordered_map<const SpotifyImportSheetController *, SpotifyExtra> &spotifyExtras() {
    static std::unordered_map<const SpotifyImportSheetController *, SpotifyExtra> m;
    return m;
}
std::unordered_map<const YouTubeMusicImportSheetController *, YtExtra> &ytExtras() {
    static std::unordered_map<const YouTubeMusicImportSheetController *, YtExtra> m;
    return m;
}

} // namespace

// ============================================================================
// PlaylistEditorSheetController
// ============================================================================

class PlaylistEditorSheetController::TrackListAdapter final : public uiui::CollectionViewDataSource,
                                                              public uiui::CollectionViewDelegate {
    public:
    TrackListAdapter(
        std::vector<Track> *searchResults,
        std::vector<Track> *stagedTracks,
        std::function<void(const Track &)> onAdd,
        std::function<void(size_t)> onRemove
    )
        : searchResults_(searchResults), stagedTracks_(stagedTracks), onAdd_(std::move(onAdd)),
          onRemove_(std::move(onRemove)) {}

    size_t numberOfSections(uiui::CollectionView &) override {
        return 2;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        if (section == 0) {
            return searchResults_ ? searchResults_->size() : 0;
        }
        return stagedTracks_ ? stagedTracks_->size() : 0;
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<EditorTrackCell>(EditorTrackCell::kReuseId, indexPath);
        if (indexPath.section == 0) {
            const Track track = (*searchResults_)[indexPath.item];
            cell->configure(track, true, [onAdd = onAdd_, track] {
                if (onAdd) {
                    onAdd(track);
                }
            });
        } else {
            const Track &track = (*stagedTracks_)[indexPath.item];
            const size_t idx = indexPath.item;
            cell->configure(track, false, [onRemove = onRemove_, idx] {
                if (onRemove) {
                    onRemove(idx);
                }
            });
        }
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        auto header = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (indexPath.section == 0) {
            const size_t n = searchResults_ ? searchResults_->size() : 0;
            header->configure(n > 0 ? "Search Results" : "", n > 0 ? std::to_string(n) : "");
        } else {
            const size_t n = stagedTracks_ ? stagedTracks_->size() : 0;
            header->configure("Tracks", std::to_string(n) + (n == 1 ? " song" : " songs"));
        }
        return header;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 0 && searchResults_ && indexPath.item < searchResults_->size() && onAdd_) {
            onAdd_((*searchResults_)[indexPath.item]);
        }
    }

    private:
    std::vector<Track> *searchResults_ = nullptr;
    std::vector<Track> *stagedTracks_ = nullptr;
    std::function<void(const Track &)> onAdd_;
    std::function<void(size_t)> onRemove_;
};

PlaylistEditorSheetController::PlaylistEditorSheetController(Mode mode, PlaylistSummary existing)
    : mode_(mode), originalName_(existing.name), nameInput_(existing.name), style_(existing.style) {
    if (style_.colorHex.empty()) {
        style_.colorHex = kPlaylistColors[0];
    }
    if (style_.icon.empty()) {
        style_.icon = std::string(IconName::MusicNoteList);
    }
    if (style_.shape.empty()) {
        style_.shape = "rounded";
    }
    if (mode_ == Mode::Edit) {
        const auto &detail = AppState::shared().detail;
        if (detail.playlist.name == existing.name && !detail.playlistTracks.empty()) {
            stagedTracks_ = detail.playlistTracks;
        }
    }
}

PlaylistEditorSheetController::~PlaylistEditorSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    InputOverlayManager::shared().unregisterField(InputFieldId::PlaylistName);
    InputOverlayManager::shared().unregisterField(InputFieldId::PlaylistSongSearch);
    editorExtras().erase(this);
}

void PlaylistEditorSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::large()});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void PlaylistEditorSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void PlaylistEditorSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = editorExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<PlaylistEditorSheetController>(
        std::static_pointer_cast<PlaylistEditorSheetController>(shared_from_this())
    );

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(15.0);
    cancelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncOverlays(false);
            self->dismiss(true);
        }
    });
    extra.cancelGlass = makeGlassCapsule(cancelButton_);
    root->addSubview(extra.cancelGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText(mode_ == Mode::Create ? "New Playlist" : "Edit Playlist");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    saveButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    saveButton_->setTitle(mode_ == Mode::Create ? "Create" : "Save");
    saveButton_->setTitleFontSize(15.0);
    saveButton_->setTitleFontWeight(uiui::FontWeight::Semibold);
    saveButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->savePlaylist();
        }
    });
    extra.saveGlass = makeGlassCapsule(saveButton_);
    root->addSubview(extra.saveGlass);

    scrollView_ = std::make_shared<uiui::ScrollView>();
    scrollView_->setAlwaysBounceVertical(true);
    scrollView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(scrollView_);

    // Live cover preview
    coverPreview_ = std::make_shared<uiui::View>();
    coverPreview_->setClipsToBounds(true);
    scrollView_->addSubview(coverPreview_);

    coverIconView_ = std::make_shared<uiui::ImageView>();
    coverIconView_->setContentGravity(ipr::ContentGravity::ResizeAspect);
    coverPreview_->addSubview(coverIconView_);

    // Name input
    extra.nameHeading = std::make_shared<uiui::Label>();
    extra.nameHeading->setText("PLAYLIST NAME");
    extra.nameHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    scrollView_->addSubview(extra.nameHeading);

    nameFieldBg_ = std::make_shared<uiui::VisualEffectView>();
    nameFieldBg_->setContinuousCornerRadius(12.0);
    scrollView_->addSubview(nameFieldBg_);

    nameAnchor_ = std::make_shared<uiui::View>();
    nameFieldBg_->contentView()->addSubview(nameAnchor_);

    // Color, Icon, Shape pickers
    extra.styleHeading = std::make_shared<uiui::Label>();
    extra.styleHeading->setText("COVER STYLE");
    extra.styleHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    scrollView_->addSubview(extra.styleHeading);

    colorButtons_.clear();
    for (const char *hex : kPlaylistColors) {
        auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        btn->setBackgroundColor(parseHexColor(hex, uiui::Color::systemBlue()));
        btn->layer()->setCornerRadius(18.0);
        const std::string hexStr(hex);
        btn->setAction([weak, hexStr](auto) {
            if (auto self = weak.lock()) {
                self->style_.colorHex = hexStr;
                self->updateCoverPreview();
                JsBridge::shared().triggerHaptic("select");
            }
        });
        scrollView_->addSubview(btn);
        colorButtons_.push_back(std::move(btn));
    }

    iconButtons_.clear();
    for (const auto iconName : kPlaylistIcons) {
        auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        btn->layer()->setCornerRadius(12.0);
        btn->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        const std::string iconStr(iconName);
        btn->setAction([weak, iconStr](auto) {
            if (auto self = weak.lock()) {
                self->style_.icon = iconStr;
                self->updateCoverPreview();
                JsBridge::shared().triggerHaptic("select");
            }
        });
        scrollView_->addSubview(btn);
        iconButtons_.push_back(std::move(btn));
    }

    shapeButtons_.clear();
    for (const auto &shape : kShapeOptions) {
        auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        const std::string shapeId(shape.id);
        btn->setAction([weak, shapeId](auto) {
            if (auto self = weak.lock()) {
                self->style_.shape = shapeId;
                self->updateCoverPreview();
                self->view()->setNeedsLayout();
                JsBridge::shared().triggerHaptic("select");
            }
        });
        scrollView_->addSubview(btn);
        shapeButtons_.push_back(std::move(btn));
    }

    radiusLabel_ = std::make_shared<uiui::Label>();
    radiusLabel_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Medium));
    scrollView_->addSubview(radiusLabel_);

    radiusSlider_ = std::make_shared<uiui::Slider>();
    radiusSlider_->setMinimumValue(0.0f);
    radiusSlider_->setMaximumValue(48.0f);
    radiusSlider_->setValue(static_cast<float>(style_.cornerRadius), false);
    radiusSlider_->addAction(
        [weak](const std::shared_ptr<uiui::Control> &sender) {
            if (auto self = weak.lock()) {
                const auto sl = std::static_pointer_cast<uiui::Slider>(sender);
                self->style_.cornerRadius = static_cast<double>(sl->value());
                self->updateCoverPreview();
            }
        },
        uiui::ControlEvent::ValueChanged
    );
    scrollView_->addSubview(radiusSlider_);

    sidesLabel_ = std::make_shared<uiui::Label>();
    sidesLabel_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Medium));
    scrollView_->addSubview(sidesLabel_);

    sidesStepper_ = std::make_shared<uiui::Stepper>();
    sidesStepper_->setMinimumValue(3.0);
    sidesStepper_->setMaximumValue(12.0);
    sidesStepper_->setStepValue(1.0);
    sidesStepper_->setValue(static_cast<double>(std::clamp(style_.starSides, 3, 12)));
    sidesStepper_->addAction(
        [weak](const std::shared_ptr<uiui::Control> &sender) {
            if (auto self = weak.lock()) {
                const auto st = std::static_pointer_cast<uiui::Stepper>(sender);
                self->style_.starSides = static_cast<int>(std::round(st->value()));
                self->updateCoverPreview();
            }
        },
        uiui::ControlEvent::ValueChanged
    );
    scrollView_->addSubview(sidesStepper_);

    // Song search + staged tracks
    extra.tracksHeading = std::make_shared<uiui::Label>();
    extra.tracksHeading->setText("ADD / MANAGE SONGS");
    extra.tracksHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    scrollView_->addSubview(extra.tracksHeading);

    songSearchBg_ = std::make_shared<uiui::VisualEffectView>();
    songSearchBg_->setContinuousCornerRadius(12.0);
    scrollView_->addSubview(songSearchBg_);

    songSearchAnchor_ = std::make_shared<uiui::View>();
    songSearchBg_->contentView()->addSubview(songSearchAnchor_);

    tracksAdapter_ = std::make_shared<TrackListAdapter>(
        &searchResults_,
        &stagedTracks_,
        [weak](const Track &track) {
            auto self = weak.lock();
            if (!self) {
                return;
            }
            const bool exists = std::any_of(
                self->stagedTracks_.begin(),
                self->stagedTracks_.end(),
                [&](const Track &t) { return !track.id.empty() && t.id == track.id; }
            );
            if (!exists) {
                self->stagedTracks_.push_back(track);
                self->tracksCollectionView_->reloadData();
                self->view()->setNeedsLayout();
                JsBridge::shared().triggerHaptic("select");
            }
        },
        [weak](size_t idx) {
            auto self = weak.lock();
            if (!self || idx >= self->stagedTracks_.size()) {
                return;
            }
            self->stagedTracks_.erase(self->stagedTracks_.begin() + static_cast<std::ptrdiff_t>(idx));
            self->tracksCollectionView_->reloadData();
            self->view()->setNeedsLayout();
            JsBridge::shared().triggerHaptic("select");
        }
    );

    tracksCollectionView_ = std::make_shared<uiui::CollectionView>(makeRowListLayout(58.0, true));
    tracksCollectionView_->registerCellClass<EditorTrackCell>(EditorTrackCell::kReuseId);
    tracksCollectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    tracksCollectionView_->setDataSource(tracksAdapter_);
    tracksCollectionView_->setDelegate(tracksAdapter_);
    tracksCollectionView_->setScrollEnabled(false);
    tracksCollectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    scrollView_->addSubview(tracksCollectionView_);

    InputOverlayManager::shared().registerField(
        InputFieldId::PlaylistName,
        InputKind::Text,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->nameInput_.assign(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->nameInput_.assign(text);
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    InputOverlayManager::shared().registerField(
        InputFieldId::PlaylistSongSearch,
        InputKind::Search,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->runSongSearch(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->runSongSearch(text);
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
    updateCoverPreview();

    if (mode_ == Mode::Edit && stagedTracks_.empty() && !originalName_.empty()) {
        JsBridge::shared().fetchPlaylistDetail(originalName_);
        stateSub_ = AppState::shared().subscribe(
            StateDirty::Detail,
            [weak](const AppState &state, StateDirty) {
                auto self = weak.lock();
                if (!self) {
                    return;
                }
                if (state.detail.playlist.name == self->originalName_ && self->stagedTracks_.empty()) {
                    self->stagedTracks_ = state.detail.playlistTracks;
                    self->tracksCollectionView_->reloadData();
                    self->view()->setNeedsLayout();
                }
            }
        );
    }
}

void PlaylistEditorSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = editorExtras().find(this); it != editorExtras().end()) {
        it->second.visible = true;
    }
    tracksCollectionView_->reloadData();
    view()->setNeedsLayout();
}

void PlaylistEditorSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = editorExtras().find(this); it != editorExtras().end()) {
        it->second.visible = false;
    }
    syncOverlays(false);
}

void PlaylistEditorSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void PlaylistEditorSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!editorExtras().contains(this)) {
        return;
    }
    updateColors();
    updateCoverPreview();
}

void PlaylistEditorSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = editorExtras().find(this);
    if (it == editorExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    const double topY = safe.top + 18.0;

    const double btnW = 76.0;
    const double barH = 36.0;
    extra.cancelGlass->setFrame({padX, topY, btnW, barH});
    cancelButton_->setFrame({0.0, 0.0, btnW, barH});
    extra.saveGlass->setFrame({size.width - padX - btnW, topY, btnW, barH});
    saveButton_->setFrame({0.0, 0.0, btnW, barH});
    titleLabel_->setFrame({padX + btnW + 8.0, topY, std::max(0.0, contentW - 2.0 * (btnW + 8.0)), barH});

    const double scrollTop = topY + barH + 10.0;
    scrollView_->setFrame({0.0, scrollTop, size.width, std::max(0.0, size.height - scrollTop)});

    double y = 8.0;
    const double coverSize = 104.0;
    coverPreview_->setFrame({(size.width - coverSize) * 0.5, y, coverSize, coverSize});
    coverIconView_->setFrame({28.0, 28.0, 48.0, 48.0});
    y += coverSize + 18.0;

    extra.nameHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;
    nameFieldBg_->setFrame({padX, y, contentW, 44.0});
    nameAnchor_->setFrame({0.0, 0.0, contentW, 44.0});
    y += 58.0;

    extra.styleHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;

    // Color swatches row
    const double swatch = 36.0;
    const double swatchGap = (contentW - swatch * colorButtons_.size()) /
                             std::max<size_t>(1, colorButtons_.size() - 1);
    for (size_t i = 0; i < colorButtons_.size(); ++i) {
        colorButtons_[i]->setFrame({padX + i * (swatch + swatchGap), y, swatch, swatch});
    }
    y += swatch + 12.0;

    // Icon row
    const double iconBox = 40.0;
    const double iconGap = (contentW - iconBox * iconButtons_.size()) /
                           std::max<size_t>(1, iconButtons_.size() - 1);
    for (size_t i = 0; i < iconButtons_.size(); ++i) {
        iconButtons_[i]->setFrame({padX + i * (iconBox + iconGap), y, iconBox, iconBox});
    }
    y += iconBox + 12.0;

    // Shape row
    const double shapeGap = 8.0;
    const double shapeW = (contentW - shapeGap * (shapeButtons_.size() - 1)) /
                          static_cast<double>(shapeButtons_.size());
    for (size_t i = 0; i < shapeButtons_.size(); ++i) {
        shapeButtons_[i]->setFrame({padX + i * (shapeW + shapeGap), y, shapeW, 34.0});
    }
    y += 46.0;

    // Corner radius slider
    radiusLabel_->setFrame({padX, y, 128.0, 34.0});
    radiusSlider_->setFrame({padX + 132.0, y, std::max(80.0, contentW - 132.0), 34.0});
    y += 42.0;

    const bool isStar = (style_.shape == "star");
    sidesLabel_->setHidden(!isStar);
    sidesStepper_->setHidden(!isStar);
    if (isStar) {
        const auto stSize = sidesStepper_->sizeThatFits({120.0, 40.0});
        sidesLabel_->setFrame({padX, y, contentW - stSize.width - 12.0, 32.0});
        sidesStepper_->setFrame({padX + contentW - stSize.width, y, stSize.width, stSize.height});
        y += 42.0;
    }

    // Song search + staged list
    extra.tracksHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 22.0;
    songSearchBg_->setFrame({padX, y, contentW, 42.0});
    songSearchAnchor_->setFrame({0.0, 0.0, contentW, 42.0});
    y += 50.0;

    const double listH = (searchResults_.empty() ? 36.0 : 36.0 + searchResults_.size() * 58.0) +
                         36.0 + std::max<size_t>(1, stagedTracks_.size()) * 58.0 + 16.0;
    tracksCollectionView_->setFrame({0.0, y, size.width, listH});
    y += listH;

    scrollView_->setContentSize({size.width, y + safe.bottom + AppState::shared().env.keyboardInsetPt + 24.0});

    if (extra.visible && !presentedViewController()) {
        syncOverlays(true);
    }
}

void PlaylistEditorSheetController::updateColors() {
    if (!editorExtras().contains(this) || !titleLabel_ || !cancelButton_ || !saveButton_ || !nameFieldBg_ || !songSearchBg_ || !tracksCollectionView_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    cancelButton_->setTitleColor(uiui::Color::systemBlue());
    saveButton_->setTitleColor(uiui::Color::systemBlue());
    nameFieldBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    songSearchBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    radiusLabel_->setTextColor(uiui::Color::secondaryLabel());
    sidesLabel_->setTextColor(uiui::Color::secondaryLabel());
    tracksCollectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (auto it = editorExtras().find(this); it != editorExtras().end()) {
        it->second.nameHeading->setTextColor(uiui::Color::secondaryLabel());
        it->second.styleHeading->setTextColor(uiui::Color::secondaryLabel());
        it->second.tracksHeading->setTextColor(uiui::Color::secondaryLabel());
    }
}

void PlaylistEditorSheetController::updateCoverPreview() {
    if (!coverPreview_ || !coverIconView_ || !radiusLabel_ || !sidesLabel_) {
        return;
    }
    const uiui::Color coverColor = parseHexColor(style_.colorHex, uiui::Color::systemBlue());
    coverPreview_->setBackgroundColor(coverColor);
    const double radius =
        style_.shape == "circle" ? 52.0 : (style_.shape == "square" ? 0.0 : std::clamp(style_.cornerRadius, 0.0, 48.0));
    coverPreview_->layer()->setCornerRadius(radius);
    coverPreview_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    coverIconView_->setImage(systemIconTinted(style_.icon, uiui::Color::white(), 44.0));

    for (size_t i = 0; i < colorButtons_.size(); ++i) {
        const bool selected = (style_.colorHex == kPlaylistColors[i]);
        colorButtons_[i]->setImage(
            selected ? systemIconTinted(IconName::Checkmark, uiui::Color::white(), 16.0) : nullptr
        );
    }

    for (size_t i = 0; i < iconButtons_.size(); ++i) {
        const bool selected = (style_.icon == kPlaylistIcons[i]);
        iconButtons_[i]->setBackgroundColor(
            selected ? uiui::Color::systemBlue() : uiui::Color::secondarySystemGroupedBackground()
        );
        iconButtons_[i]->setImage(systemIconTinted(
            kPlaylistIcons[i], selected ? uiui::Color::white() : uiui::Color::label(), 19.0
        ));
    }

    for (size_t i = 0; i < shapeButtons_.size(); ++i) {
        const bool selected = (style_.shape == kShapeOptions[i].id);
        uiui::ButtonConfiguration cfg;
        cfg.style = selected ? uiui::ButtonConfiguration::Style::Filled
                             : uiui::ButtonConfiguration::Style::Gray;
        cfg.title = kShapeOptions[i].label;
        cfg.fontSize = 13.0;
        cfg.cornerRadius = 10.0;
        cfg.backgroundColor = selected ? uiui::Color::systemBlue() : uiui::Color::secondarySystemGroupedBackground();
        cfg.foregroundColor = selected ? uiui::Color::white() : uiui::Color::label();
        shapeButtons_[i]->setConfiguration(cfg);
    }

    radiusLabel_->setText("Corner Radius: " + std::to_string(static_cast<int>(std::round(style_.cornerRadius))));
    sidesLabel_->setText("Star Sides: " + std::to_string(style_.starSides));
}

void PlaylistEditorSheetController::syncOverlays(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::PlaylistName,
        nameAnchor_,
        "Playlist name",
        nameInput_,
        visible,
        false,
        16.0,
        {4.0, 12.0, 4.0, 12.0},
        "done"
    );
    InputOverlayManager::shared().syncField(
        InputFieldId::PlaylistSongSearch,
        songSearchAnchor_,
        "Search songs to add…",
        songSearchQuery_,
        visible,
        false,
        16.0,
        {4.0, 12.0, 4.0, 12.0},
        "search"
    );
}

void PlaylistEditorSheetController::savePlaylist() {
    const std::string name = trimWhitespace(nameInput_);
    if (name.empty()) {
        AppState::shared().pushToast("Enter a playlist name", ToastKind::Warning);
        return;
    }
    syncOverlays(false);
    if (mode_ == Mode::Create) {
        JsBridge::shared().createPlaylist(name, style_);
        for (const auto &t : stagedTracks_) {
            JsBridge::shared().addSongToPlaylist(name, t);
        }
        AppState::shared().pushToast("Created “" + name + "”", ToastKind::Success);
    } else {
        std::vector<std::string> ids;
        ids.reserve(stagedTracks_.size());
        for (const auto &t : stagedTracks_) {
            if (!t.id.empty()) {
                ids.push_back(t.id);
            }
        }
        JsBridge::shared().updatePlaylist(originalName_, name, style_, ids);
        AppState::shared().pushToast("Saved “" + name + "”", ToastKind::Success);
    }
    JsBridge::shared().triggerHaptic("success");
    const auto cb = onSaved_;
    dismiss(true, [cb, name](bool) {
        if (cb) {
            cb(name);
        }
    });
}

void PlaylistEditorSheetController::runSongSearch(std::string_view query) {
    songSearchQuery_.assign(query);
    const std::string trimmed = trimWhitespace(songSearchQuery_);
    if (trimmed.size() < 2) {
        searchResults_.clear();
        tracksCollectionView_->reloadData();
        view()->setNeedsLayout();
        return;
    }
    const auto weak = std::weak_ptr<PlaylistEditorSheetController>(
        std::static_pointer_cast<PlaylistEditorSheetController>(shared_from_this())
    );
    JsBridge::shared().search(trimmed, SearchFilter::Songs, [weak](bool ok, const JsonValue &result) {
        auto self = weak.lock();
        if (!self || !ok || !result.isObject()) {
            return;
        }
        self->searchResults_.clear();
        const JsonValue *songs = result.find("songs");
        if (songs && songs->isArray()) {
            const auto &arr = songs->asArray();
            for (size_t i = 0; i < std::min<size_t>(arr.size(), 8); ++i) {
                const auto &item = arr[i];
                if (!item.isObject()) {
                    continue;
                }
                Track t;
                t.id = item.getString("id");
                t.title = item.getString("title", item.getString("name"));
                t.artist = item.getString("artist", item.getString("primaryArtists"));
                t.artworkUrl = item.getString("artworkUrl", item.getString("image"));
                t.durationSec = item.getNumber("durationSec", item.getNumber("duration"));
                if (!t.title.empty()) {
                    self->searchResults_.push_back(std::move(t));
                }
            }
        }
        self->tracksCollectionView_->reloadData();
        self->view()->setNeedsLayout();
    });
}

// ============================================================================
// PlaylistSelectorSheetController
// ============================================================================

class PlaylistSelectorSheetController::Adapter final : public uiui::CollectionViewDataSource,
                                                         public uiui::CollectionViewDelegate {
    public:
    Adapter(
        std::function<void()> onCreateNew,
        std::function<void(const PlaylistSummary &)> onSelectPlaylist
    )
        : onCreateNew_(std::move(onCreateNew)), onSelectPlaylist_(std::move(onSelectPlaylist)) {}

    void setPlaylists(std::vector<PlaylistSummary> list) {
        playlists_ = std::move(list);
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 2;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        return section == 0 ? 1 : playlists_.size();
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>("dtunes.playlistSel.cell", indexPath);
        auto content = cell->defaultContentConfiguration();
        if (indexPath.section == 0) {
            content.text = "New Playlist";
            content.textProperties.color = uiui::Color::systemBlue();
            content.textProperties.font = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
            content.image = systemIconTinted(IconName::PlusCircleFill, uiui::Color::systemBlue(), 22.0);
            cell->setAccessories({});
        } else {
            const auto &pl = playlists_[indexPath.item];
            content.text = pl.name;
            content.textProperties.color = uiui::Color::label();
            content.secondaryText = std::to_string(pl.trackCount) + (pl.trackCount == 1 ? " song" : " songs");
            content.secondaryTextProperties.color = uiui::Color::secondaryLabel();
            content.image = systemIconTinted(
                pl.style.icon.empty() ? IconName::MusicNoteList : pl.style.icon,
                parseHexColor(pl.style.colorHex, uiui::Color::systemBlue()),
                20.0
            );
            cell->setAccessories({uiui::CellAccessory::disclosureIndicator()});
        }
        cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
        return cell;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 0) {
            if (onCreateNew_) {
                onCreateNew_();
            }
        } else if (indexPath.item < playlists_.size() && onSelectPlaylist_) {
            onSelectPlaylist_(playlists_[indexPath.item]);
        }
    }

    private:
    std::vector<PlaylistSummary> playlists_;
    std::function<void()> onCreateNew_;
    std::function<void(const PlaylistSummary &)> onSelectPlaylist_;
};

PlaylistSelectorSheetController::PlaylistSelectorSheetController(Track trackToAdd)
    : track_(std::move(trackToAdd)) {}

PlaylistSelectorSheetController::~PlaylistSelectorSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    selectorExtras().erase(this);
}

void PlaylistSelectorSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({
            uiui::SheetPresentationController::Detent::medium(),
            uiui::SheetPresentationController::Detent::large(),
        });
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void PlaylistSelectorSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void PlaylistSelectorSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = selectorExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<PlaylistSelectorSheetController>(
        std::static_pointer_cast<PlaylistSelectorSheetController>(shared_from_this())
    );

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(15.0);
    cancelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->dismiss(true);
        }
    });
    extra.cancelGlass = makeGlassCapsule(cancelButton_);
    root->addSubview(extra.cancelGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Add to Playlist");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    extra.trackSubtitle = std::make_shared<uiui::Label>();
    extra.trackSubtitle->setText(track_.title.empty() ? "" : (track_.title + " — " + track_.artist));
    extra.trackSubtitle->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    extra.trackSubtitle->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(extra.trackSubtitle);

    uiui::CollectionLayoutListConfiguration cfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
    cfg.showsSeparators = true;
    adapter_ = std::make_shared<Adapter>(
        [weak] {
            if (auto self = weak.lock()) {
                const auto cb = self->onCreateNewPlaylist_;
                const auto t = self->track_;
                self->dismiss(true, [cb, t](bool) {
                    if (cb) {
                        cb(t);
                    }
                });
            }
        },
        [weak](const PlaylistSummary &pl) {
            if (auto self = weak.lock()) {
                JsBridge::shared().addSongToPlaylist(pl.name, self->track_);
                AppState::shared().pushToast("Added to “" + pl.name + "”", ToastKind::Success);
                JsBridge::shared().triggerHaptic("success");
                self->dismiss(true);
            }
        }
    );

    collectionView_ = std::make_shared<uiui::CollectionView>(
        uiui::CollectionViewCompositionalLayout::list(cfg)
    );
    collectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.playlistSel.cell");
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    collectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(collectionView_);

    updateColors();
    applyLibrary(AppState::shared().library);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Library,
        [weak](const AppState &state, StateDirty) {
            if (auto self = weak.lock()) {
                self->applyLibrary(state.library);
            }
        }
    );
}

void PlaylistSelectorSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    applyLibrary(AppState::shared().library);
}

void PlaylistSelectorSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
}

void PlaylistSelectorSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!selectorExtras().contains(this)) {
        return;
    }
    updateColors();
}

void PlaylistSelectorSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = selectorExtras().find(this);
    if (it == selectorExtras().end()) {
        return;
    }
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double cancelW = 76.0;
    const double barH = 36.0;
    it->second.cancelGlass->setFrame({padX, y, cancelW, barH});
    cancelButton_->setFrame({0.0, 0.0, cancelW, barH});
    titleLabel_->setFrame({padX + cancelW + 8.0, y, std::max(0.0, contentW - 2.0 * (cancelW + 8.0)), barH});
    y += barH + 4.0;

    it->second.trackSubtitle->setFrame({padX, y, contentW, 18.0});
    y += 22.0;

    collectionView_->setFrame({0.0, y, size.width, std::max(0.0, size.height - y)});
}

void PlaylistSelectorSheetController::updateColors() {
    if (!selectorExtras().contains(this) || !titleLabel_ || !cancelButton_ || !collectionView_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    cancelButton_->setTitleColor(uiui::Color::systemBlue());
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (auto it = selectorExtras().find(this); it != selectorExtras().end()) {
        it->second.trackSubtitle->setTextColor(uiui::Color::secondaryLabel());
    }
}

void PlaylistSelectorSheetController::applyLibrary(const LibraryState &library) {
    adapter_->setPlaylists(library.playlists);
    collectionView_->reloadData();
}

// ============================================================================
// SpotifyImportSheetController
// ============================================================================

class SpotifyImportSheetController::Adapter final : public uiui::CollectionViewDataSource {
    public:
    void setSongs(std::vector<Track> songs) {
        songs_ = std::move(songs);
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 1;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t) override {
        return songs_.size();
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
        cell->configure(songs_[indexPath.item], false, static_cast<int>(indexPath.item + 1), true, false, false, {});
        return cell;
    }

    private:
    std::vector<Track> songs_;
};

SpotifyImportSheetController::SpotifyImportSheetController() = default;

SpotifyImportSheetController::~SpotifyImportSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    InputOverlayManager::shared().unregisterField(InputFieldId::SpotifyLink);
    spotifyExtras().erase(this);
}

void SpotifyImportSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::large()});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void SpotifyImportSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void SpotifyImportSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = spotifyExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<SpotifyImportSheetController>(
        std::static_pointer_cast<SpotifyImportSheetController>(shared_from_this())
    );

    linkText_ = AppState::shared().spotifyImport.linkInput;

    closeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    closeButton_->setTitle("Close");
    closeButton_->setTitleFontSize(15.0);
    closeButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->syncInputOverlay(false);
            self->dismiss(true);
        }
    });
    extra.closeGlass = makeGlassCapsule(closeButton_);
    root->addSubview(extra.closeGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("Spotify Import");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    extra.hintLabel = std::make_shared<uiui::Label>();
    extra.hintLabel->setText("Paste a public Spotify playlist link to match tracks.");
    extra.hintLabel->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    root->addSubview(extra.hintLabel);

    linkFieldBg_ = std::make_shared<uiui::VisualEffectView>();
    linkFieldBg_->setContinuousCornerRadius(12.0);
    root->addSubview(linkFieldBg_);

    linkAnchor_ = std::make_shared<uiui::View>();
    linkFieldBg_->contentView()->addSubview(linkAnchor_);

    pasteButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    pasteButton_->setAction([weak](auto) {
        JsBridge::shared().spotifyPasteClipboard([weak](bool ok, const JsonValue &result) {
            auto self = weak.lock();
            if (!self || !ok) {
                return;
            }
            const std::string pasted = result.getString("text");
            if (!pasted.empty()) {
                self->linkText_ = pasted;
                AppState::shared().spotifyImport.linkInput = pasted;
                InputOverlayManager::shared().setValue(InputFieldId::SpotifyLink, pasted);
            }
        });
    });
    root->addSubview(pasteButton_);

    startButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    startButton_->setAction([weak](auto) {
        auto self = weak.lock();
        if (!self) {
            return;
        }
        const std::string link = trimWhitespace(self->linkText_);
        if (link.empty()) {
            AppState::shared().pushToast("Paste a Spotify playlist URL first", ToastKind::Warning);
            return;
        }
        self->syncInputOverlay(false);
        AppState::shared().spotifyImport.linkInput = link;
        AppState::shared().spotifyImport.importing = true;
        AppState::shared().spotifyImport.statusMessage = "Matching tracks…";
        AppState::shared().notify(StateDirty::Imports);
        JsBridge::shared().spotifyStartImport(link);
    });
    root->addSubview(startButton_);

    extra.spinner = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Medium);
    extra.spinner->setHidesWhenStopped(true);
    root->addSubview(extra.spinner);

    progressView_ = std::make_shared<uiui::ProgressView>(uiui::ProgressViewStyle::Default);
    progressView_->setProgressTintColor(uiui::Color::systemGreen());
    root->addSubview(progressView_);

    statusLabel_ = std::make_shared<uiui::Label>();
    statusLabel_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    root->addSubview(statusLabel_);

    adapter_ = std::make_shared<Adapter>();
    matchedCollectionView_ = std::make_shared<uiui::CollectionView>(makeRowListLayout(58.0, false));
    matchedCollectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    matchedCollectionView_->setDataSource(adapter_);
    matchedCollectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(matchedCollectionView_);

    playButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    playButton_->setAction([weak](auto) {
        JsBridge::shared().spotifyPlayImported();
        if (auto self = weak.lock()) {
            self->syncInputOverlay(false);
            self->dismiss(true);
        }
    });
    root->addSubview(playButton_);

    saveButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    saveButton_->setAction([weak](auto) {
        const auto &imp = AppState::shared().spotifyImport;
        const std::string title = imp.playlistTitle.empty() ? "Imported from Spotify" : imp.playlistTitle;
        JsBridge::shared().spotifySaveAsPlaylist(title);
        AppState::shared().pushToast("Saved “" + title + "”", ToastKind::Success);
        JsBridge::shared().triggerHaptic("success");
        if (auto self = weak.lock()) {
            self->syncInputOverlay(false);
            self->dismiss(true);
        }
    });
    root->addSubview(saveButton_);

    InputOverlayManager::shared().registerField(
        InputFieldId::SpotifyLink,
        InputKind::Url,
        {
            .onChange =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->linkText_.assign(text);
                    }
                },
            .onSubmit =
                [weak](std::string_view text) {
                    if (auto self = weak.lock()) {
                        self->linkText_.assign(text);
                        JsBridge::shared().spotifyStartImport(trimWhitespace(self->linkText_));
                    }
                },
            .onCancel = {},
            .onFocusChange = {},
        }
    );

    updateColors();
    applyState(AppState::shared().spotifyImport);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Imports,
        [weak](const AppState &state, StateDirty) {
            if (auto self = weak.lock()) {
                self->applyState(state.spotifyImport);
            }
        }
    );
}

void SpotifyImportSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (auto it = spotifyExtras().find(this); it != spotifyExtras().end()) {
        it->second.visible = true;
    }
    view()->setNeedsLayout();
}

void SpotifyImportSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    if (auto it = spotifyExtras().find(this); it != spotifyExtras().end()) {
        it->second.visible = false;
    }
    syncInputOverlay(false);
}

void SpotifyImportSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void SpotifyImportSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!spotifyExtras().contains(this)) {
        return;
    }
    updateColors();
}

void SpotifyImportSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = spotifyExtras().find(this);
    if (it == spotifyExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double closeW = 72.0;
    const double barH = 36.0;
    extra.closeGlass->setFrame({padX, y, closeW, barH});
    closeButton_->setFrame({0.0, 0.0, closeW, barH});
    titleLabel_->setFrame({padX + closeW + 8.0, y, std::max(0.0, contentW - 2.0 * (closeW + 8.0)), barH});
    y += barH + 14.0;

    extra.hintLabel->setFrame({padX, y, contentW, 20.0});
    y += 26.0;

    const double pasteW = 68.0;
    linkFieldBg_->setFrame({padX, y, std::max(80.0, contentW - pasteW - 8.0), 44.0});
    linkAnchor_->setFrame({0.0, 0.0, std::max(80.0, contentW - pasteW - 8.0), 44.0});
    pasteButton_->setFrame({padX + contentW - pasteW, y, pasteW, 44.0});
    y += 56.0;

    startButton_->setFrame({padX, y, contentW, 46.0});
    y += 58.0;

    extra.spinner->setFrame({padX, y, 20.0, 20.0});
    progressView_->setFrame({padX + (extra.spinner->isAnimating() ? 28.0 : 0.0), y + 8.0, contentW - (extra.spinner->isAnimating() ? 28.0 : 0.0), 4.0});
    y += 22.0;

    statusLabel_->setFrame({padX, y, contentW, 20.0});
    y += 26.0;

    const double footerH = 58.0 + safe.bottom;
    matchedCollectionView_->setFrame({0.0, y, size.width, std::max(0.0, size.height - y - footerH)});

    const double btnY = size.height - safe.bottom - 52.0;
    const double halfW = (contentW - 10.0) * 0.5;
    playButton_->setFrame({padX, btnY, halfW, 44.0});
    saveButton_->setFrame({padX + halfW + 10.0, btnY, halfW, 44.0});

    if (extra.visible && !presentedViewController()) {
        syncInputOverlay(true);
    }
}

void SpotifyImportSheetController::updateColors() {
    if (!spotifyExtras().contains(this) || !titleLabel_ || !closeButton_ || !linkFieldBg_ || !statusLabel_ || !matchedCollectionView_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    closeButton_->setTitleColor(uiui::Color::systemBlue());
    linkFieldBg_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    statusLabel_->setTextColor(uiui::Color::secondaryLabel());
    matchedCollectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (auto it = spotifyExtras().find(this); it != spotifyExtras().end()) {
        it->second.hintLabel->setTextColor(uiui::Color::secondaryLabel());
    }

    uiui::ButtonConfiguration pasteCfg;
    pasteCfg.style = uiui::ButtonConfiguration::Style::Gray;
    pasteCfg.title = "Paste";
    pasteCfg.fontSize = 14.0;
    pasteCfg.cornerRadius = 12.0;
    pasteCfg.backgroundColor = uiui::Color::secondarySystemGroupedBackground();
    pasteCfg.foregroundColor = uiui::Color::label();
    pasteButton_->setConfiguration(pasteCfg);

    // Tasteful native green tint only on Spotify's primary import action
    uiui::ButtonConfiguration startCfg;
    startCfg.style = uiui::ButtonConfiguration::Style::Filled;
    startCfg.title = AppState::shared().spotifyImport.importing ? "Importing…" : "Import Playlist";
    startCfg.fontSize = 16.0;
    startCfg.cornerRadius = 14.0;
    startCfg.titleFont = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
    startCfg.backgroundColor = uiui::Color::systemGreen();
    startCfg.foregroundColor = uiui::Color::white();
    startButton_->setConfiguration(startCfg);

    uiui::ButtonConfiguration playCfg;
    playCfg.style = uiui::ButtonConfiguration::Style::Gray;
    playCfg.title = "Play";
    playCfg.fontSize = 15.0;
    playCfg.cornerRadius = 12.0;
    playCfg.backgroundColor = uiui::Color::secondarySystemGroupedBackground();
    playCfg.foregroundColor = uiui::Color::label();
    playButton_->setConfiguration(playCfg);

    uiui::ButtonConfiguration saveCfg;
    saveCfg.style = uiui::ButtonConfiguration::Style::Filled;
    saveCfg.title = "Save Playlist";
    saveCfg.fontSize = 15.0;
    saveCfg.cornerRadius = 12.0;
    saveCfg.backgroundColor = uiui::Color::systemGreen();
    saveCfg.foregroundColor = uiui::Color::white();
    saveButton_->setConfiguration(saveCfg);
}

void SpotifyImportSheetController::applyState(const SpotifyImportState &importState) {
    if (auto it = spotifyExtras().find(this); it != spotifyExtras().end()) {
        if (importState.importing) {
            it->second.spinner->startAnimating();
        } else {
            it->second.spinner->stopAnimating();
        }
    }
    const float pct = importState.totalCount > 0
                          ? std::clamp(
                                static_cast<float>(importState.matchedCount) /
                                    static_cast<float>(importState.totalCount),
                                0.0f,
                                1.0f
                            )
                          : (importState.importing ? 0.15f : 0.0f);
    progressView_->setProgress(pct, true);

    if (!importState.statusMessage.empty()) {
        statusLabel_->setText(importState.statusMessage);
    } else if (importState.totalCount > 0) {
        statusLabel_->setText(
            "Matched " + std::to_string(importState.matchedCount) + " of " +
            std::to_string(importState.totalCount) + " tracks"
        );
    } else {
        statusLabel_->setText("");
    }

    adapter_->setSongs(importState.matchedSongs);
    matchedCollectionView_->reloadData();
    const bool hasMatches = !importState.matchedSongs.empty();
    playButton_->setEnabled(hasMatches);
    saveButton_->setEnabled(hasMatches);
    startButton_->setEnabled(!importState.importing);
    updateColors();
    view()->setNeedsLayout();
}

void SpotifyImportSheetController::syncInputOverlay(bool visible) {
    InputOverlayManager::shared().syncField(
        InputFieldId::SpotifyLink,
        linkAnchor_,
        "https://open.spotify.com/playlist/...",
        linkText_,
        visible,
        false,
        16.0,
        {4.0, 12.0, 4.0, 12.0},
        "go"
    );
}

// ============================================================================
// YouTubeMusicImportSheetController
// ============================================================================

class YouTubeMusicImportSheetController::Adapter final : public uiui::CollectionViewDataSource,
                                                           public uiui::CollectionViewDelegate {
    public:
    void setPlaylists(std::vector<YouTubePlaylistOption> items) {
        playlists_ = std::move(items);
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 1;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t) override {
        return playlists_.size();
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>("dtunes.ytPlaylist.cell", indexPath);
        const auto &opt = playlists_[indexPath.item];
        auto content = cell->defaultContentConfiguration();
        content.text = opt.title;
        content.textProperties.color = uiui::Color::label();
        content.secondaryText = std::to_string(opt.itemCount) + (opt.itemCount == 1 ? " track" : " tracks");
        content.secondaryTextProperties.color = uiui::Color::secondaryLabel();
        cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
        if (opt.selected) {
            cell->setAccessories({uiui::CellAccessory::checkmark()});
        } else {
            cell->setAccessories({});
        }
        return cell;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.item >= playlists_.size()) {
            return;
        }
        auto &opt = playlists_[indexPath.item];
        opt.selected = !opt.selected;
        if (indexPath.item < AppState::shared().ytMusicImport.playlists.size()) {
            AppState::shared().ytMusicImport.playlists[indexPath.item].selected = opt.selected;
        }
        JsBridge::shared().ytMusicTogglePlaylist(opt.id, opt.selected);
        JsBridge::shared().triggerHaptic("select");
        cv.reloadItemsAtIndexPaths({indexPath});
    }

    private:
    std::vector<YouTubePlaylistOption> playlists_;
};

YouTubeMusicImportSheetController::YouTubeMusicImportSheetController() = default;

YouTubeMusicImportSheetController::~YouTubeMusicImportSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    ytExtras().erase(this);
}

void YouTubeMusicImportSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::large()});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void YouTubeMusicImportSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void YouTubeMusicImportSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = ytExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<YouTubeMusicImportSheetController>(
        std::static_pointer_cast<YouTubeMusicImportSheetController>(shared_from_this())
    );

    closeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    closeButton_->setTitle("Close");
    closeButton_->setTitleFontSize(15.0);
    closeButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->dismiss(true);
        }
    });
    extra.closeGlass = makeGlassCapsule(closeButton_);
    root->addSubview(extra.closeGlass);

    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setText("YouTube Music");
    titleLabel_->setFont(uiui::Font::systemFont(17.0, uiui::FontWeight::Semibold));
    titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
    root->addSubview(titleLabel_);

    connectButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    connectButton_->setAction([](auto) {
        if (AppState::shared().ytMusicImport.connected) {
            JsBridge::shared().ytMusicDisconnect();
        } else {
            JsBridge::shared().ytMusicConnect();
        }
    });
    root->addSubview(connectButton_);

    // 3 native UiUi::Switch toggles inside an InsetGrouped card
    extra.optionsCard = std::make_shared<uiui::View>();
    extra.optionsCard->layer()->setCornerRadius(14.0);
    extra.optionsCard->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
    extra.optionsCard->setClipsToBounds(true);
    root->addSubview(extra.optionsCard);

    auto pushOptions = [weak] {
        auto self = weak.lock();
        if (!self) {
            return;
        }
        auto &yt = AppState::shared().ytMusicImport;
        yt.importLikedMusic = self->likedMusicSwitch_->isOn();
        yt.includeNonMusic = self->nonMusicSwitch_->isOn();
        yt.importSubscriptions = self->subscriptionsSwitch_->isOn();
        JsBridge::shared().ytMusicSetOptions(yt.importLikedMusic, yt.includeNonMusic, yt.importSubscriptions);
    };

    likedMusicLabel_ = std::make_shared<uiui::Label>();
    likedMusicLabel_->setText("Liked Music");
    likedMusicLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Regular));
    extra.optionsCard->addSubview(likedMusicLabel_);

    likedMusicSwitch_ = std::make_shared<uiui::Switch>();
    likedMusicSwitch_->addAction([pushOptions](auto) { pushOptions(); }, uiui::ControlEvent::ValueChanged);
    extra.optionsCard->addSubview(likedMusicSwitch_);

    extra.sep1 = std::make_shared<uiui::View>();
    extra.optionsCard->addSubview(extra.sep1);

    nonMusicLabel_ = std::make_shared<uiui::Label>();
    nonMusicLabel_->setText("Include non-music");
    nonMusicLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Regular));
    extra.optionsCard->addSubview(nonMusicLabel_);

    nonMusicSwitch_ = std::make_shared<uiui::Switch>();
    nonMusicSwitch_->addAction([pushOptions](auto) { pushOptions(); }, uiui::ControlEvent::ValueChanged);
    extra.optionsCard->addSubview(nonMusicSwitch_);

    extra.sep2 = std::make_shared<uiui::View>();
    extra.optionsCard->addSubview(extra.sep2);

    subscriptionsLabel_ = std::make_shared<uiui::Label>();
    subscriptionsLabel_->setText("Subscriptions");
    subscriptionsLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Regular));
    extra.optionsCard->addSubview(subscriptionsLabel_);

    subscriptionsSwitch_ = std::make_shared<uiui::Switch>();
    subscriptionsSwitch_->addAction([pushOptions](auto) { pushOptions(); }, uiui::ControlEvent::ValueChanged);
    extra.optionsCard->addSubview(subscriptionsSwitch_);

    extra.playlistsHeading = std::make_shared<uiui::Label>();
    extra.playlistsHeading->setText("PLAYLISTS");
    extra.playlistsHeading->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Semibold));
    root->addSubview(extra.playlistsHeading);

    uiui::CollectionLayoutListConfiguration listCfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
    listCfg.showsSeparators = true;
    adapter_ = std::make_shared<Adapter>();
    playlistsCollectionView_ = std::make_shared<uiui::CollectionView>(
        uiui::CollectionViewCompositionalLayout::list(listCfg)
    );
    playlistsCollectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.ytPlaylist.cell");
    playlistsCollectionView_->setDataSource(adapter_);
    playlistsCollectionView_->setDelegate(adapter_);
    playlistsCollectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    root->addSubview(playlistsCollectionView_);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Medium);
    spinner_->setHidesWhenStopped(true);
    root->addSubview(spinner_);

    statusLabel_ = std::make_shared<uiui::Label>();
    statusLabel_->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
    root->addSubview(statusLabel_);

    startImportButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    startImportButton_->setAction([](auto) {
        AppState::shared().ytMusicImport.importing = true;
        AppState::shared().ytMusicImport.statusMessage = "Importing selected items…";
        AppState::shared().notify(StateDirty::Imports);
        JsBridge::shared().ytMusicStartImport();
    });
    root->addSubview(startImportButton_);

    updateColors();
    applyState(AppState::shared().ytMusicImport);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Imports,
        [weak](const AppState &state, StateDirty) {
            if (auto self = weak.lock()) {
                self->applyState(state.ytMusicImport);
            }
        }
    );
}

void YouTubeMusicImportSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    if (AppState::shared().ytMusicImport.connected && AppState::shared().ytMusicImport.playlists.empty()) {
        JsBridge::shared().ytMusicLoadData();
    }
    applyState(AppState::shared().ytMusicImport);
}

void YouTubeMusicImportSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
}

void YouTubeMusicImportSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void YouTubeMusicImportSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    if (!ytExtras().contains(this)) {
        return;
    }
    updateColors();
}

void YouTubeMusicImportSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    auto it = ytExtras().find(this);
    if (it == ytExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 16.0;
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = safe.top + 18.0;

    const double closeW = 72.0;
    const double barH = 36.0;
    extra.closeGlass->setFrame({padX, y, closeW, barH});
    closeButton_->setFrame({0.0, 0.0, closeW, barH});
    titleLabel_->setFrame({padX + closeW + 8.0, y, std::max(0.0, contentW - 2.0 * (closeW + 8.0)), barH});
    y += barH + 14.0;

    connectButton_->setFrame({padX, y, contentW, 44.0});
    y += 56.0;

    const double rowH = 48.0;
    extra.optionsCard->setFrame({padX, y, contentW, rowH * 3.0});
    const auto swSize = likedMusicSwitch_->sizeThatFits({80.0, 36.0});
    const double swX = contentW - 14.0 - swSize.width;
    const double lblW = std::max(0.0, swX - 24.0);

    likedMusicLabel_->setFrame({14.0, 0.0, lblW, rowH});
    likedMusicSwitch_->setFrame({swX, (rowH - swSize.height) * 0.5, swSize.width, swSize.height});
    extra.sep1->setFrame({14.0, rowH - 0.5, contentW - 14.0, 0.5});

    nonMusicLabel_->setFrame({14.0, rowH, lblW, rowH});
    nonMusicSwitch_->setFrame({swX, rowH + (rowH - swSize.height) * 0.5, swSize.width, swSize.height});
    extra.sep2->setFrame({14.0, rowH * 2.0 - 0.5, contentW - 14.0, 0.5});

    subscriptionsLabel_->setFrame({14.0, rowH * 2.0, lblW, rowH});
    subscriptionsSwitch_->setFrame({swX, rowH * 2.0 + (rowH - swSize.height) * 0.5, swSize.width, swSize.height});
    y += rowH * 3.0 + 18.0;

    extra.playlistsHeading->setFrame({padX + 4.0, y, contentW - 8.0, 16.0});
    y += 20.0;

    const double footerH = 88.0 + safe.bottom;
    playlistsCollectionView_->setFrame({0.0, y, size.width, std::max(0.0, size.height - y - footerH)});

    const double statusY = size.height - safe.bottom - 82.0;
    spinner_->setFrame({padX, statusY, 20.0, 20.0});
    statusLabel_->setFrame({padX + (spinner_->isAnimating() ? 28.0 : 0.0), statusY, contentW - 28.0, 20.0});
    startImportButton_->setFrame({padX, size.height - safe.bottom - 54.0, contentW, 46.0});
}

void YouTubeMusicImportSheetController::updateColors() {
    auto it = ytExtras().find(this);
    if (it == ytExtras().end() || !titleLabel_ || !closeButton_ || !likedMusicLabel_ || !nonMusicLabel_ || !subscriptionsLabel_ || !playlistsCollectionView_ || !statusLabel_) {
        return;
    }
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    closeButton_->setTitleColor(uiui::Color::systemBlue());
    likedMusicLabel_->setTextColor(uiui::Color::label());
    nonMusicLabel_->setTextColor(uiui::Color::label());
    subscriptionsLabel_->setTextColor(uiui::Color::label());
    playlistsCollectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    statusLabel_->setTextColor(uiui::Color::secondaryLabel());
    if (it != ytExtras().end()) {
        it->second.optionsCard->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        it->second.sep1->setBackgroundColor(uiui::Color::separator());
        it->second.sep2->setBackgroundColor(uiui::Color::separator());
        it->second.playlistsHeading->setTextColor(uiui::Color::secondaryLabel());
    }

    const auto &yt = AppState::shared().ytMusicImport;
    uiui::ButtonConfiguration connCfg;
    connCfg.style = uiui::ButtonConfiguration::Style::Gray;
    connCfg.title = yt.connected ? "Sign Out of Google" : "Connect Google Account";
    connCfg.fontSize = 15.0;
    connCfg.cornerRadius = 12.0;
    connCfg.backgroundColor = uiui::Color::secondarySystemGroupedBackground();
    connCfg.foregroundColor = yt.connected ? uiui::Color::systemRed() : uiui::Color::systemBlue();
    connectButton_->setConfiguration(connCfg);

    // Tasteful native red tint only on YouTube Music's primary import action
    uiui::ButtonConfiguration impCfg;
    impCfg.style = uiui::ButtonConfiguration::Style::Filled;
    impCfg.title = yt.importing ? "Importing…" : "Import Selected";
    impCfg.fontSize = 16.0;
    impCfg.cornerRadius = 14.0;
    impCfg.titleFont = uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold);
    impCfg.backgroundColor = uiui::Color::systemRed();
    impCfg.foregroundColor = uiui::Color::white();
    startImportButton_->setConfiguration(impCfg);
}

void YouTubeMusicImportSheetController::applyState(const YouTubeImportState &importState) {
    likedMusicSwitch_->setOn(importState.importLikedMusic, false);
    nonMusicSwitch_->setOn(importState.includeNonMusic, false);
    subscriptionsSwitch_->setOn(importState.importSubscriptions, false);
    if (importState.loading || importState.importing) {
        spinner_->startAnimating();
    } else {
        spinner_->stopAnimating();
    }
    statusLabel_->setText(importState.statusMessage);
    adapter_->setPlaylists(importState.playlists);
    playlistsCollectionView_->reloadData();
    startImportButton_->setEnabled(importState.connected && !importState.importing);
    updateColors();
    view()->setNeedsLayout();
}

} // namespace dtunes::ui

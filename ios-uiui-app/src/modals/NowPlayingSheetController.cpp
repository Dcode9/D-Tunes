#include "modals/NowPlayingSheetController.h"

#include "Source/Menus/ContextMenu/Internal/ContextMenuView.h"
#include "UiUi/Application/Window.h"
#include "UiUi/Colors/Color.h"
#include "UiUi/Gestures/TapGestureRecognizer/TapGestureRecognizer.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutSection.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "components/SectionHeaderView.h"
#include "components/SongRowCell.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include "core/JsBridge.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <unordered_map>

namespace dtunes::ui {
namespace {

std::shared_ptr<uiui::VisualEffectView> makeGlassCircle(
    const std::shared_ptr<uiui::Button> &button, double diameter = 36.0
) {
    auto view = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular)
    );
    view->setContinuousCornerRadius(diameter * 0.5);
    if (auto glass = std::dynamic_pointer_cast<uiui::GlassEffect>(view->effect())) {
        glass->setInteractive(true);
        view->setEffect(glass);
    }
    view->contentView()->addSubview(button);
    return view;
}

std::string formatRemaining(double currentSec, double durationSec) {
    if (durationSec <= 0.0 || !std::isfinite(durationSec)) {
        return "-0:00";
    }
    const double rem = std::max(0.0, durationSec - std::max(0.0, currentSec));
    return "-" + AppState::formatDuration(rem);
}

std::string qualityDisplayLabel(AudioQuality q) {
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

uiui::ButtonConfiguration makeUtilityButtonConfig(
    std::string title, std::string_view iconName, uiui::Color color
) {
    uiui::ButtonConfiguration cfg;
    cfg.style = uiui::ButtonConfiguration::Style::Plain;
    cfg.title = std::move(title);
    cfg.image = systemIconTinted(iconName, color, 14.0);
    cfg.imagePadding = 5.0;
    cfg.fontSize = 13.0;
    cfg.contentInsets = {6.0, 8.0, 6.0, 8.0};
    cfg.titleFont = uiui::Font::systemFont(13.0, uiui::FontWeight::Medium);
    cfg.foregroundColor = color;
    return cfg;
}

std::shared_ptr<uiui::CollectionViewCompositionalLayout> makeQueueListLayout() {
    auto provider = [](size_t, const uiui::CollectionLayoutEnvironment &) {
        const auto itemSize = uiui::CollectionLayoutSize{
            uiui::CollectionLayoutDimension::fractionalWidth(1.0),
            uiui::CollectionLayoutDimension::absolute(62.0),
        };
        auto item = uiui::CollectionLayoutItem::make(itemSize);
        auto group = uiui::CollectionLayoutGroup::vertical(itemSize, {item});
        auto section = uiui::CollectionLayoutSection::make(group);
        auto headerSize = uiui::CollectionLayoutSize{
            uiui::CollectionLayoutDimension::fractionalWidth(1.0),
            uiui::CollectionLayoutDimension::absolute(34.0),
        };
        auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
            headerSize,
            SectionHeaderView::kElementKind,
            uiui::RectAlignment::Top
        );
        section->setBoundarySupplementaryItems({header});
        return section;
    };
    return std::make_shared<uiui::CollectionViewCompositionalLayout>(provider);
}

// Reuses SongRowCell and optionally exposes trailing Up/Down/Remove reorder buttons when queueEditing is true.
class QueueRowCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseId = "dtunes.nowPlaying.queueRow";

    struct Actions {
        std::function<void()> onMoveUp;
        std::function<void()> onMoveDown;
        std::function<void()> onRemove;
        std::function<void()> onLike;
    };

    QueueRowCell() = default;

    void configure(
        const Track &track,
        bool isPlaying,
        bool editing,
        bool canMoveUp,
        bool canMoveDown,
        Actions actions
    ) {
        ensureSubviews();
        editing_ = editing;
        actions_ = std::move(actions);
        songRow_->configure(
            track,
            isPlaying,
            std::nullopt,
            true,
            !editing,
            false,
            {.onLikeTap = actions_.onLike, .onMoreTap = {}}
        );
        upButton_->setHidden(!editing);
        downButton_->setHidden(!editing);
        removeButton_->setHidden(!editing);
        if (editing) {
            upButton_->setEnabled(canMoveUp);
            downButton_->setEnabled(canMoveDown);
            upButton_->setImage(systemIconTinted(
                IconName::ChevronUp,
                canMoveUp ? uiui::Color::secondaryLabel() : uiui::Color::quaternaryLabel(),
                15.0
            ));
            downButton_->setImage(systemIconTinted(
                IconName::ChevronDown,
                canMoveDown ? uiui::Color::secondaryLabel() : uiui::Color::quaternaryLabel(),
                15.0
            ));
            removeButton_->setImage(systemIconTinted(IconName::MinusCircleFill, uiui::Color::systemRed(), 19.0));
            upButton_->setAction([this](auto) {
                if (actions_.onMoveUp) {
                    actions_.onMoveUp();
                }
            });
            downButton_->setAction([this](auto) {
                if (actions_.onMoveDown) {
                    actions_.onMoveDown();
                }
            });
            removeButton_->setAction([this](auto) {
                if (actions_.onRemove) {
                    actions_.onRemove();
                }
            });
        }
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        actions_ = {};
        if (songRow_) {
            songRow_->prepareForReuse();
        }
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto b = bounds().size;
        const double trailingW = editing_ ? 104.0 : 0.0;
        songRow_->setFrame({0.0, 0.0, std::max(0.0, b.width - trailingW), b.height});
        if (editing_) {
            const double btnW = 32.0;
            const double btnH = 38.0;
            const double y = (b.height - btnH) * 0.5;
            upButton_->setFrame({b.width - 102.0, y, btnW, btnH});
            downButton_->setFrame({b.width - 70.0, y, btnW, btnH});
            removeButton_->setFrame({b.width - 38.0, y, btnW, btnH});
        }
    }

    private:
    void ensureSubviews() {
        if (songRow_) {
            return;
        }
        songRow_ = std::make_shared<SongRowCell>();
        contentView()->addSubview(songRow_);

        upButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        downButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        removeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
        contentView()->addSubview(upButton_);
        contentView()->addSubview(downButton_);
        contentView()->addSubview(removeButton_);
    }

    std::shared_ptr<SongRowCell> songRow_;
    std::shared_ptr<uiui::Button> upButton_;
    std::shared_ptr<uiui::Button> downButton_;
    std::shared_ptr<uiui::Button> removeButton_;
    Actions actions_;
    bool editing_ = false;
};

struct NowPlayingExtra {
    std::shared_ptr<uiui::Button> collapseButton;
    std::shared_ptr<uiui::VisualEffectView> collapseGlass;
    std::shared_ptr<uiui::VisualEffectView> eqGlass;
    std::shared_ptr<uiui::VisualEffectView> likeGlass;
    std::shared_ptr<uiui::VisualEffectView> moreGlass;
    std::shared_ptr<uiui::ImageView> volumeMinIcon;
    std::shared_ptr<uiui::ImageView> volumeMaxIcon;
    std::shared_ptr<uiui::Label> queueCountLabel;
    std::shared_ptr<uiui::TapGestureRecognizer> artistTap;
    std::shared_ptr<uiui::TapGestureRecognizer> albumTap;
    std::shared_ptr<uiui::View> playCircleBg;
    std::weak_ptr<uiui::detail::contextMenu::ContextMenuView> activeMenu;
    std::string lastLyricsTrackId;
    bool lyricsUnavailable = false;
    bool isScrubbingLocal = false;
    double scrubTargetSec = 0.0;
    double durationSec = 0.0;
    double currentTimeSec = 0.0;
    double carouselPageW = 0.0;
    bool carouselRecentering = false;
};

std::unordered_map<const NowPlayingSheetController *, NowPlayingExtra> &npExtras() {
    static std::unordered_map<const NowPlayingSheetController *, NowPlayingExtra> m;
    return m;
}

} // namespace

// ============================================================================
// ArtworkCarouselDelegate
// ============================================================================

class NowPlayingSheetController::ArtworkCarouselDelegate final : public uiui::ScrollViewDelegate {
    public:
    explicit ArtworkCarouselDelegate(std::function<void(int)> onSwipeDirection)
        : onSwipeDirection_(std::move(onSwipeDirection)) {}

    void scrollViewDidEndDecelerating(uiui::ScrollView &sv) override {
        const double w = sv.bounds().size.width;
        if (w <= 1.0) {
            return;
        }
        const int page = static_cast<int>(std::round(sv.contentOffset().x / w));
        if (page == 0 && onSwipeDirection_) {
            onSwipeDirection_(-1);
        } else if (page == 2 && onSwipeDirection_) {
            onSwipeDirection_(1);
        }
    }

    private:
    std::function<void(int)> onSwipeDirection_;
};

// ============================================================================
// QueueAdapter (handles both Queue and History tabs)
// ============================================================================

class NowPlayingSheetController::QueueAdapter final : public uiui::CollectionViewDataSource,
                                                       public uiui::CollectionViewDelegate {
    public:
    QueueAdapter(
        std::function<NowPlayingTab()> tabProvider,
        std::function<bool()> editingProvider,
        std::function<ContextMenuHandlers()> menuHandlersProvider
    )
        : tabProvider_(std::move(tabProvider)), editingProvider_(std::move(editingProvider)),
          menuHandlersProvider_(std::move(menuHandlersProvider)) {}

    void updateData(
        std::vector<Track> userQueue,
        std::vector<Track> autoQueue,
        std::vector<Track> history,
        std::string currentTrackId
    ) {
        userQueue_ = std::move(userQueue);
        autoQueue_ = std::move(autoQueue);
        history_ = std::move(history);
        currentTrackId_ = std::move(currentTrackId);
    }

    bool isEmpty() const {
        if (tabProvider_() == NowPlayingTab::History) {
            return history_.empty();
        }
        return userQueue_.empty() && autoQueue_.empty();
    }

    size_t totalCount() const {
        if (tabProvider_() == NowPlayingTab::History) {
            return history_.size();
        }
        return userQueue_.size() + autoQueue_.size();
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        if (tabProvider_() == NowPlayingTab::History) {
            return history_.empty() ? 0 : 1;
        }
        return 2; // 0 = Up Next (userQueue), 1 = Playing Next (autoQueue)
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        if (tabProvider_() == NowPlayingTab::History) {
            return history_.size();
        }
        return section == 0 ? userQueue_.size() : autoQueue_.size();
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<QueueRowCell>(QueueRowCell::kReuseId, indexPath);
        const bool isHistory = (tabProvider_() == NowPlayingTab::History);
        const bool editing = !isHistory && editingProvider_();

        if (isHistory) {
            const Track &track = history_[indexPath.item];
            const std::string tid = track.id;
            cell->configure(
                track,
                !tid.empty() && tid == currentTrackId_,
                false,
                false,
                false,
                {
                    .onMoveUp = {},
                    .onMoveDown = {},
                    .onRemove = {},
                    .onLike = [tid] { JsBridge::shared().toggleLike(tid); },
                }
            );
            return cell;
        }

        const bool isUser = (indexPath.section == 0);
        const auto &vec = isUser ? userQueue_ : autoQueue_;
        const std::string sectionKey = isUser ? "user" : "queue";
        const size_t idx = indexPath.item;
        const Track &track = vec[idx];
        const std::string tid = track.id;

        cell->configure(
            track,
            !tid.empty() && tid == currentTrackId_,
            editing,
            idx > 0,
            idx + 1 < vec.size(),
            {
                .onMoveUp =
                    [sectionKey, idx] {
                        if (idx > 0) {
                            JsBridge::shared().reorderQueueItem(sectionKey, idx, idx - 1);
                            JsBridge::shared().triggerHaptic("select");
                        }
                    },
                .onMoveDown =
                    [sectionKey, idx, count = vec.size()] {
                        if (idx + 1 < count) {
                            JsBridge::shared().reorderQueueItem(sectionKey, idx, idx + 1);
                            JsBridge::shared().triggerHaptic("select");
                        }
                    },
                .onRemove =
                    [sectionKey, idx] {
                        JsBridge::shared().removeQueueItem(sectionKey, idx);
                        JsBridge::shared().triggerHaptic("select");
                    },
                .onLike = [tid] { JsBridge::shared().toggleLike(tid); },
            }
        );
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        auto header = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (tabProvider_() == NowPlayingTab::History) {
            header->configure("Recently Played", std::to_string(history_.size()));
        } else if (indexPath.section == 0) {
            header->configure(
                userQueue_.empty() ? "" : "Up Next",
                userQueue_.empty() ? "" : std::to_string(userQueue_.size())
            );
        } else {
            header->configure(
                autoQueue_.empty() ? "" : "Playing Next",
                autoQueue_.empty() ? "" : std::to_string(autoQueue_.size())
            );
        }
        return header;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (tabProvider_() == NowPlayingTab::History) {
            if (indexPath.item < history_.size()) {
                JsBridge::shared().playTrack(history_[indexPath.item]);
            }
            return;
        }
        const auto &vec = (indexPath.section == 0) ? userQueue_ : autoQueue_;
        if (indexPath.item < vec.size()) {
            JsBridge::shared().playTrack(vec[indexPath.item]);
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &paths, ipr::Point
    ) override {
        if (paths.empty()) {
            return nullptr;
        }
        const auto &ip = paths.front();
        const bool isHistory = (tabProvider_() == NowPlayingTab::History);
        const auto &vec = isHistory ? history_ : (ip.section == 0 ? userQueue_ : autoQueue_);
        if (ip.item >= vec.size()) {
            return nullptr;
        }
        auto h = menuHandlersProvider_ ? menuHandlersProvider_() : ContextMenuHandlers{};
        if (!isHistory) {
            const std::string sectionKey = (ip.section == 0) ? "user" : "queue";
            const size_t idx = ip.item;
            h.onRemoveFromQueue = [sectionKey, idx](const Track &) {
                JsBridge::shared().removeQueueItem(sectionKey, idx);
            };
        }
        return ContextMenus::buildSongConfiguration(vec[ip.item], h, false, !isHistory);
    }

    private:
    std::function<NowPlayingTab()> tabProvider_;
    std::function<bool()> editingProvider_;
    std::function<ContextMenuHandlers()> menuHandlersProvider_;
    std::vector<Track> userQueue_;
    std::vector<Track> autoQueue_;
    std::vector<Track> history_;
    std::string currentTrackId_;
};

// ============================================================================
// NowPlayingSheetController
// ============================================================================

NowPlayingSheetController::NowPlayingSheetController() = default;

NowPlayingSheetController::~NowPlayingSheetController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    npExtras().erase(this);
}

void NowPlayingSheetController::configureSheet() {
    setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
    if (auto sheet = sheetPresentationController()) {
        sheet->setDetents({uiui::SheetPresentationController::Detent::large()});
        sheet->setPrefersGrabberVisible(true);
        sheet->setPreferredCornerRadius(38.0);
        sheet->setPrefersPageSizing(true);
    }
}

void NowPlayingSheetController::selectTab(NowPlayingTab tab, bool animated) {
    activeTab_ = tab;
    if (modeSegment_) {
        modeSegment_->setSelectedSegmentIndex(static_cast<size_t>(tab), animated);
    }
    if (playingScrollView_) {
        playingScrollView_->setHidden(tab != NowPlayingTab::Playing);
    }
    if (queueContainer_) {
        queueContainer_->setHidden(tab != NowPlayingTab::Queue && tab != NowPlayingTab::History);
    }
    if (lyricsScrollView_) {
        lyricsScrollView_->setHidden(tab != NowPlayingTab::Lyrics);
    }
    if (tab == NowPlayingTab::Queue || tab == NowPlayingTab::History) {
        if (tab == NowPlayingTab::History) {
            queueEditing_ = false;
        }
        updateQueueList(AppState::shared().playback);
    } else if (tab == NowPlayingTab::Lyrics) {
        const auto &pb = AppState::shared().playback;
        if (pb.hasTrack && pb.lyrics.trackId != pb.currentTrack.id && !pb.lyrics.loading) {
            JsBridge::shared().fetchLyrics(pb.currentTrack.id);
        }
        updateLyricsView(pb.lyrics, pb.currentTimeSec);
    }
    view()->setNeedsLayout();
}

void NowPlayingSheetController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemBackground());
    setView(root);
}

void NowPlayingSheetController::viewDidLoad() {
    ViewController::viewDidLoad();
    configureSheet();

    auto &extra = npExtras()[this];
    const auto root = view();
    const auto weak = std::weak_ptr<NowPlayingSheetController>(
        std::static_pointer_cast<NowPlayingSheetController>(shared_from_this())
    );

    // Top bar: Collapse (chevron.down glass circle) | SegmentedControl | EQ (slider.horizontal.3 glass circle)
    extra.collapseButton = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    extra.collapseButton->setImage(systemIcon(IconName::ChevronDown, 17.0));
    extra.collapseButton->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->dismiss(true);
        }
    });
    extra.collapseGlass = makeGlassCircle(extra.collapseButton, 36.0);
    root->addSubview(extra.collapseGlass);

    modeSegment_ = std::make_shared<uiui::SegmentedControl>();
    modeSegment_->setSegments({
        {"Playing", nullptr, true, 0.0},
        {"Queue", nullptr, true, 0.0},
        {"History", nullptr, true, 0.0},
        {"Lyrics", nullptr, true, 0.0},
    });
    modeSegment_->setSelectedSegmentIndex(static_cast<size_t>(activeTab_), false);
    modeSegment_->addAction(
        [weak](auto) {
            if (auto self = weak.lock()) {
                self->handleSegmentChanged();
            }
        },
        uiui::ControlEvent::ValueChanged
    );
    root->addSubview(modeSegment_);

    eqButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    eqButton_->setImage(systemIcon(IconName::SliderHorizontal3, 16.0));
    eqButton_->setAction([weak](auto) {
        if (auto self = weak.lock(); self && self->handlers_.onOpenEqualizer) {
            self->handlers_.onOpenEqualizer();
        }
    });
    extra.eqGlass = makeGlassCircle(eqButton_, 36.0);
    root->addSubview(extra.eqGlass);

    buildPlayingPanel();
    buildQueuePanel();
    buildLyricsPanel();

    updateColors();
    applyState(AppState::shared(), StateDirty::All);
    selectTab(activeTab_, false);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Playback | StateDirty::Queue | StateDirty::Lyrics | StateDirty::Settings |
            StateDirty::Environment,
        [weak](const AppState &state, StateDirty dirty) {
            if (auto self = weak.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
}

void NowPlayingSheetController::buildPlayingPanel() {
    auto &extra = npExtras()[this];
    const auto weak = std::weak_ptr<NowPlayingSheetController>(
        std::static_pointer_cast<NowPlayingSheetController>(shared_from_this())
    );

    playingScrollView_ = std::make_shared<uiui::ScrollView>();
    playingScrollView_->setAlwaysBounceVertical(true);
    playingScrollView_->setShowsVerticalScrollIndicator(false);
    playingScrollView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    view()->addSubview(playingScrollView_);

    // 3-page artwork carousel (prev | curr | next)
    carouselDelegate_ = std::make_shared<ArtworkCarouselDelegate>([weak](int dir) {
        auto self = weak.lock();
        if (!self) {
            return;
        }
        auto it = npExtras().find(self.get());
        if (it == npExtras().end() || it->second.carouselRecentering) {
            return;
        }
        it->second.carouselRecentering = true;
        if (dir < 0) {
            JsBridge::shared().prev();
        } else {
            JsBridge::shared().next(true);
        }
        self->artworkCarousel_->setContentOffset({it->second.carouselPageW, 0.0}, false);
        it->second.carouselRecentering = false;
    });

    artworkCarousel_ = std::make_shared<uiui::ScrollView>();
    artworkCarousel_->setPagingEnabled(true);
    artworkCarousel_->setShowsHorizontalScrollIndicator(false);
    artworkCarousel_->setShowsVerticalScrollIndicator(false);
    artworkCarousel_->setBounces(true);
    artworkCarousel_->setDelegate(carouselDelegate_);
    artworkCarousel_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    playingScrollView_->addSubview(artworkCarousel_);

    auto makeArtView = [] {
        auto iv = std::make_shared<uiui::ImageView>();
        iv->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        iv->layer()->setCornerRadius(14.0);
        iv->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        iv->setClipsToBounds(true);
        return iv;
    };

    prevArtView_ = makeArtView();
    currArtView_ = makeArtView();
    nextArtView_ = makeArtView();
    artworkCarousel_->addSubview(prevArtView_);
    artworkCarousel_->addSubview(currArtView_);
    artworkCarousel_->addSubview(nextArtView_);

    currArtPlaceholder_ = std::make_shared<uiui::ImageView>();
    currArtPlaceholder_->setContentGravity(ipr::ContentGravity::ResizeAspect);
    currArtView_->addSubview(currArtPlaceholder_);

    // Track Title, Artist, Heart, Ellipsis
    titleLabel_ = std::make_shared<uiui::Label>();
    titleLabel_->setFont(uiui::Font::systemFont(21.0, uiui::FontWeight::Bold));
    titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    playingScrollView_->addSubview(titleLabel_);

    artistLabel_ = std::make_shared<uiui::Label>();
    artistLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Regular));
    artistLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
    artistLabel_->setUserInteractionEnabled(true);
    // Attach artist tap via lightweight transparent button overlay to stay strictly lambda-safe.
    auto artistTapBtn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    artistTapBtn->setAction([weak](auto) {
        auto self = weak.lock();
        if (!self || !self->handlers_.onGoToArtist) {
            return;
        }
        const auto &t = AppState::shared().playback.currentTrack;
        if (!t.artistId.empty() || !t.artist.empty()) {
            self->handlers_.onGoToArtist(t.artistId, t.artist);
        }
    });
    artistLabel_->addSubview(artistTapBtn);
    playingScrollView_->addSubview(artistLabel_);

    likeButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    likeButton_->setAction([](auto) {
        const auto &pb = AppState::shared().playback;
        if (pb.hasTrack) {
            JsBridge::shared().toggleLike(pb.currentTrack.id);
            JsBridge::shared().triggerHaptic("select");
        }
    });
    extra.likeGlass = makeGlassCircle(likeButton_, 36.0);
    playingScrollView_->addSubview(extra.likeGlass);

    moreButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    moreButton_->setImage(systemIcon(IconName::Ellipsis, 16.0));
    moreButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->openMoreMenu();
        }
    });
    extra.moreGlass = makeGlassCircle(moreButton_, 36.0);
    playingScrollView_->addSubview(extra.moreGlass);

    // Seekbar + elapsed / remaining labels
    seekSlider_ = std::make_shared<uiui::Slider>();
    seekSlider_->setMinimumValue(0.0f);
    seekSlider_->setMaximumValue(1.0f);
    seekSlider_->setContinuous(true);
    seekSlider_->addAction(
        [weak](auto) {
            if (auto self = weak.lock()) {
                self->handleSeekChanged(false);
            }
        },
        uiui::ControlEvent::ValueChanged
    );
    seekSlider_->addAction(
        [weak](auto) {
            if (auto self = weak.lock()) {
                self->handleSeekChanged(true);
            }
        },
        uiui::ControlEvent::TouchUpInside | uiui::ControlEvent::TouchUpOutside |
            uiui::ControlEvent::TouchCancel
    );
    playingScrollView_->addSubview(seekSlider_);

    elapsedLabel_ = std::make_shared<uiui::Label>();
    elapsedLabel_->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Medium));
    elapsedLabel_->setText("0:00");
    playingScrollView_->addSubview(elapsedLabel_);

    remainingLabel_ = std::make_shared<uiui::Label>();
    remainingLabel_->setFont(uiui::Font::systemFont(12.0, uiui::FontWeight::Medium));
    remainingLabel_->setTextAlignment(uiui::TextAlignment::Right);
    remainingLabel_->setText("-0:00");
    playingScrollView_->addSubview(remainingLabel_);

    // 5-button transport row
    shuffleButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    shuffleButton_->setAction([](auto) {
        JsBridge::shared().toggleShuffle();
        JsBridge::shared().triggerHaptic("select");
    });
    playingScrollView_->addSubview(shuffleButton_);

    prevButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    prevButton_->setAction([](auto) {
        JsBridge::shared().prev();
        JsBridge::shared().triggerHaptic("tap");
    });
    playingScrollView_->addSubview(prevButton_);

    extra.playCircleBg = std::make_shared<uiui::View>();
    extra.playCircleBg->layer()->setCornerRadius(32.0);
    playingScrollView_->addSubview(extra.playCircleBg);

    playPauseButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    playPauseButton_->setAction([](auto) {
        JsBridge::shared().togglePlay();
        JsBridge::shared().triggerHaptic("impact");
    });
    extra.playCircleBg->addSubview(playPauseButton_);

    nextButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    nextButton_->setAction([](auto) {
        JsBridge::shared().next(true);
        JsBridge::shared().triggerHaptic("tap");
    });
    playingScrollView_->addSubview(nextButton_);

    repeatButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    repeatButton_->setAction([](auto) {
        JsBridge::shared().toggleRepeat();
        JsBridge::shared().triggerHaptic("select");
    });
    playingScrollView_->addSubview(repeatButton_);

    // Optional Volume slider (desktop ?ios-glass preview only)
    extra.volumeMinIcon = std::make_shared<uiui::ImageView>();
    extra.volumeMinIcon->setContentGravity(ipr::ContentGravity::ResizeAspect);
    playingScrollView_->addSubview(extra.volumeMinIcon);

    extra.volumeMaxIcon = std::make_shared<uiui::ImageView>();
    extra.volumeMaxIcon->setContentGravity(ipr::ContentGravity::ResizeAspect);
    playingScrollView_->addSubview(extra.volumeMaxIcon);

    volumeSlider_ = std::make_shared<uiui::Slider>();
    volumeSlider_->setMinimumValue(0.0f);
    volumeSlider_->setMaximumValue(1.0f);
    volumeSlider_->setContinuous(true);
    volumeSlider_->addAction(
        [](const std::shared_ptr<uiui::Control> &sender) {
            const auto sl = std::static_pointer_cast<uiui::Slider>(sender);
            JsBridge::shared().setVolume(std::clamp(static_cast<double>(sl->value()), 0.0, 1.0));
        },
        uiui::ControlEvent::ValueChanged
    );
    playingScrollView_->addSubview(volumeSlider_);

    // Bottom utility actions (Song Intel, Sleep Timer, Quality)
    intelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    intelButton_->setConfiguration(
        makeUtilityButtonConfig("Song Info", IconName::InfoCircle, uiui::Color::secondaryLabel())
    );
    intelButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->toggleSongIntel();
        }
    });
    playingScrollView_->addSubview(intelButton_);

    timerButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    timerButton_->setConfiguration(
        makeUtilityButtonConfig("Timer", IconName::MoonStarsFill, uiui::Color::secondaryLabel())
    );
    timerButton_->setAction([weak](auto) {
        if (auto self = weak.lock(); self && self->handlers_.onOpenSleepTimer) {
            self->handlers_.onOpenSleepTimer();
        }
    });
    playingScrollView_->addSubview(timerButton_);

    qualityButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    qualityButton_->setConfiguration(makeUtilityButtonConfig(
        qualityDisplayLabel(AppState::shared().settings.quality),
        IconName::Waveform,
        uiui::Color::secondaryLabel()
    ));
    qualityButton_->setAction([weak](auto) {
        if (auto self = weak.lock(); self && self->handlers_.onOpenQualityPicker) {
            self->handlers_.onOpenQualityPicker();
        }
    });
    playingScrollView_->addSubview(qualityButton_);

    // Expandable Song Intel InsetGrouped card
    intelCard_ = std::make_shared<uiui::VisualEffectView>();
    intelCard_->setContinuousCornerRadius(14.0);
    intelCard_->setClipsToBounds(true);
    intelCard_->setHidden(true);
    playingScrollView_->addSubview(intelCard_);

    auto makeIntelLabel = [] {
        auto lbl = std::make_shared<uiui::Label>();
        lbl->setFont(uiui::Font::systemFont(13.0, uiui::FontWeight::Regular));
        lbl->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        return lbl;
    };
    intelAlbumLabel_ = makeIntelLabel();
    intelYearLabel_ = makeIntelLabel();
    intelLanguageLabel_ = makeIntelLabel();
    intelQualityLabel_ = makeIntelLabel();
    intelCard_->contentView()->addSubview(intelAlbumLabel_);
    intelCard_->contentView()->addSubview(intelYearLabel_);
    intelCard_->contentView()->addSubview(intelLanguageLabel_);
    intelCard_->contentView()->addSubview(intelQualityLabel_);
}

void NowPlayingSheetController::buildQueuePanel() {
    auto &extra = npExtras()[this];
    const auto weak = std::weak_ptr<NowPlayingSheetController>(
        std::static_pointer_cast<NowPlayingSheetController>(shared_from_this())
    );

    queueContainer_ = std::make_shared<uiui::View>();
    queueContainer_->setHidden(true);
    view()->addSubview(queueContainer_);

    extra.queueCountLabel = std::make_shared<uiui::Label>();
    extra.queueCountLabel->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Semibold));
    queueContainer_->addSubview(extra.queueCountLabel);

    queueEditButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    queueEditButton_->setTitle("Reorder");
    queueEditButton_->setTitleFontSize(14.0);
    queueEditButton_->setTitleFontWeight(uiui::FontWeight::Medium);
    queueEditButton_->setAction([weak](auto) {
        if (auto self = weak.lock()) {
            self->toggleEditQueue();
        }
    });
    queueContainer_->addSubview(queueEditButton_);

    queueClearButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    queueClearButton_->setTitle("Clear");
    queueClearButton_->setTitleFontSize(14.0);
    queueClearButton_->setTitleFontWeight(uiui::FontWeight::Medium);
    queueClearButton_->setAction([weak](auto) {
        auto self = weak.lock();
        if (!self) {
            return;
        }
        if (self->activeTab_ == NowPlayingTab::History) {
            JsBridge::shared().clearHistory();
        } else {
            JsBridge::shared().clearQueue();
        }
        JsBridge::shared().triggerHaptic("select");
    });
    queueContainer_->addSubview(queueClearButton_);

    queueAdapter_ = std::make_shared<QueueAdapter>(
        [weak] {
            auto self = weak.lock();
            return self ? self->activeTab_ : NowPlayingTab::Queue;
        },
        [weak] {
            auto self = weak.lock();
            return self ? self->queueEditing_ : false;
        },
        [weak] {
            ContextMenuHandlers h;
            if (auto self = weak.lock()) {
                h.onOpenPlaylistSelector = self->handlers_.onOpenPlaylistSelector;
                h.onGoToAlbum = self->handlers_.onGoToAlbum;
                h.onGoToArtist = self->handlers_.onGoToArtist;
                h.onReportAiIssue = self->handlers_.onReportAiIssue;
            }
            return h;
        }
    );

    queueCollectionView_ = std::make_shared<uiui::CollectionView>(makeQueueListLayout());
    queueCollectionView_->registerCellClass<QueueRowCell>(QueueRowCell::kReuseId);
    queueCollectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    queueCollectionView_->setDataSource(queueAdapter_);
    queueCollectionView_->setDelegate(queueAdapter_);
    queueCollectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    queueContainer_->addSubview(queueCollectionView_);

    queueEmptyLabel_ = std::make_shared<uiui::Label>();
    queueEmptyLabel_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Regular));
    queueEmptyLabel_->setTextAlignment(uiui::TextAlignment::Center);
    queueEmptyLabel_->setHidden(true);
    queueContainer_->addSubview(queueEmptyLabel_);
}

void NowPlayingSheetController::buildLyricsPanel() {
    lyricsScrollView_ = std::make_shared<uiui::ScrollView>();
    lyricsScrollView_->setAlwaysBounceVertical(true);
    lyricsScrollView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Never
    );
    lyricsScrollView_->setHidden(true);
    view()->addSubview(lyricsScrollView_);

    lyricsSpinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Large);
    lyricsSpinner_->setHidesWhenStopped(true);
    lyricsScrollView_->addSubview(lyricsSpinner_);

    lyricsStatusLabel_ = std::make_shared<uiui::Label>();
    lyricsStatusLabel_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Medium));
    lyricsStatusLabel_->setTextAlignment(uiui::TextAlignment::Center);
    lyricsStatusLabel_->setNumberOfLines(0);
    lyricsScrollView_->addSubview(lyricsStatusLabel_);
}

void NowPlayingSheetController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    applyState(AppState::shared(), StateDirty::All);
}

void NowPlayingSheetController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
}

void NowPlayingSheetController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void NowPlayingSheetController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void NowPlayingSheetController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    layoutPanels();
}

void NowPlayingSheetController::layoutPanels() {
    auto it = npExtras().find(this);
    if (it == npExtras().end()) {
        return;
    }
    auto &extra = it->second;
    const auto size = view()->bounds().size;
    const auto safe = view()->safeAreaInsets();
    const double padX = 20.0;
    const double topY = safe.top + 18.0; // Clear native sheet grabber

    // Top bar: Collapse | SegmentedControl | EQ
    const double circle = 36.0;
    extra.collapseGlass->setFrame({padX, topY, circle, circle});
    extra.collapseButton->setFrame({0.0, 0.0, circle, circle});

    extra.eqGlass->setFrame({size.width - padX - circle, topY, circle, circle});
    eqButton_->setFrame({0.0, 0.0, circle, circle});

    const double segX = padX + circle + 10.0;
    const double segW = std::max(120.0, size.width - 2.0 * segX);
    modeSegment_->setFrame({segX, topY + 2.0, segW, 32.0});

    const double bodyTop = topY + circle + 12.0;
    const double bodyH = std::max(0.0, size.height - bodyTop);

    // 1. Playing panel
    playingScrollView_->setFrame({0.0, bodyTop, size.width, bodyH});
    const double contentW = std::max(0.0, size.width - 2.0 * padX);
    double y = 4.0;

    // Large crisp rounded artwork carousel (scales cleanly on compact/Android phones)
    const double artRatio = (size.height < 700.0) ? 0.34 : 0.40;
    const double artSize = std::clamp(std::min(contentW, size.height * artRatio), 160.0, 330.0);
    const double artX = (size.width - artSize) * 0.5;
    extra.carouselPageW = artSize;
    artworkCarousel_->setFrame({artX, y, artSize, artSize});
    artworkCarousel_->setContentSize({artSize * 3.0, artSize});
    prevArtView_->setFrame({0.0, 0.0, artSize, artSize});
    currArtView_->setFrame({artSize, 0.0, artSize, artSize});
    nextArtView_->setFrame({artSize * 2.0, 0.0, artSize, artSize});
    currArtPlaceholder_->setFrame({artSize * 0.34, artSize * 0.34, artSize * 0.32, artSize * 0.32});
    if (!artworkCarousel_->isDragging() && !artworkCarousel_->isDecelerating()) {
        artworkCarousel_->setContentOffset({artSize, 0.0}, false);
    }
    y += artSize + 22.0;

    // Title + Artist + trailing Heart + Ellipsis
    const double trailingBtnsW = 36.0 + 8.0 + 36.0;
    const double textW = std::max(80.0, contentW - trailingBtnsW - 10.0);
    titleLabel_->setFrame({padX, y, textW, 27.0});
    artistLabel_->setFrame({padX, y + 27.0, textW, 22.0});
    if (!artistLabel_->subviews().empty()) {
        artistLabel_->subviews()[0]->setFrame({0.0, 0.0, textW, 22.0});
    }
    extra.likeGlass->setFrame({padX + contentW - trailingBtnsW, y + 6.0, 36.0, 36.0});
    likeButton_->setFrame({0.0, 0.0, 36.0, 36.0});
    extra.moreGlass->setFrame({padX + contentW - 36.0, y + 6.0, 36.0, 36.0});
    moreButton_->setFrame({0.0, 0.0, 36.0, 36.0});
    y += 58.0;

    // Seekbar + timestamps
    seekSlider_->setFrame({padX, y, contentW, 34.0});
    y += 34.0;
    elapsedLabel_->setFrame({padX, y, 64.0, 16.0});
    remainingLabel_->setFrame({padX + contentW - 64.0, y, 64.0, 16.0});
    y += 28.0;

    // 5-button transport row
    const double playSize = 64.0;
    const double centerX = size.width * 0.5;
    extra.playCircleBg->setFrame({centerX - playSize * 0.5, y, playSize, playSize});
    playPauseButton_->setFrame({0.0, 0.0, playSize, playSize});
    prevButton_->setFrame({centerX - playSize * 0.5 - 64.0, y + 10.0, 48.0, 44.0});
    nextButton_->setFrame({centerX + playSize * 0.5 + 16.0, y + 10.0, 48.0, 44.0});
    shuffleButton_->setFrame({padX, y + 12.0, 40.0, 40.0});
    repeatButton_->setFrame({padX + contentW - 40.0, y + 12.0, 40.0, 40.0});
    y += playSize + 18.0;

    // Optional Volume slider (desktop ?ios-glass only)
    const bool showVol = !volumeSlider_->isHidden();
    extra.volumeMinIcon->setHidden(!showVol);
    extra.volumeMaxIcon->setHidden(!showVol);
    if (showVol) {
        extra.volumeMinIcon->setFrame({padX, y + 8.0, 18.0, 18.0});
        extra.volumeMaxIcon->setFrame({padX + contentW - 18.0, y + 8.0, 18.0, 18.0});
        volumeSlider_->setFrame({padX + 26.0, y, std::max(60.0, contentW - 52.0), 34.0});
        y += 44.0;
    }

    // Bottom utility buttons row
    const double utilW = contentW / 3.0;
    intelButton_->setFrame({padX, y, utilW, 36.0});
    timerButton_->setFrame({padX + utilW, y, utilW, 36.0});
    qualityButton_->setFrame({padX + utilW * 2.0, y, utilW, 36.0});
    y += 44.0;

    // Expandable Song Intel InsetGrouped card
    if (songIntelExpanded_) {
        const double cardH = 112.0;
        intelCard_->setHidden(false);
        intelCard_->setFrame({padX, y, contentW, cardH});
        const double rowW = std::max(0.0, contentW - 28.0);
        intelAlbumLabel_->setFrame({14.0, 10.0, rowW, 20.0});
        intelYearLabel_->setFrame({14.0, 34.0, rowW, 20.0});
        intelLanguageLabel_->setFrame({14.0, 58.0, rowW, 20.0});
        intelQualityLabel_->setFrame({14.0, 82.0, rowW, 20.0});
        y += cardH + 16.0;
    } else {
        intelCard_->setHidden(true);
    }

    playingScrollView_->setContentSize({size.width, y + safe.bottom + 24.0});

    // 2. Queue / History panel
    queueContainer_->setFrame({0.0, bodyTop, size.width, bodyH});
    const double qHdrH = 36.0;
    extra.queueCountLabel->setFrame({padX, 4.0, std::max(80.0, contentW - 150.0), qHdrH});
    queueEditButton_->setHidden(activeTab_ != NowPlayingTab::Queue);
    queueEditButton_->setFrame({size.width - padX - 134.0, 4.0, 68.0, qHdrH});
    queueClearButton_->setFrame({size.width - padX - 58.0, 4.0, 58.0, qHdrH});
    queueCollectionView_->setFrame({0.0, qHdrH + 6.0, size.width, std::max(0.0, bodyH - qHdrH - 6.0)});
    queueEmptyLabel_->setFrame({padX, bodyH * 0.35, contentW, 28.0});

    // 3. Lyrics panel
    lyricsScrollView_->setFrame({0.0, bodyTop, size.width, bodyH});
    lyricsSpinner_->setFrame({(size.width - 36.0) * 0.5, bodyH * 0.32, 36.0, 36.0});
    lyricsStatusLabel_->setFrame({padX, bodyH * 0.42, contentW, 48.0});

    double ly = 16.0;
    for (size_t i = 0; i < lyricLineButtons_.size(); ++i) {
        const auto &btn = lyricLineButtons_[i];
        const auto title = btn->currentTitle().value_or("");
        const double estLines = std::max(1.0, std::ceil(static_cast<double>(title.size()) / std::max(24.0, contentW / 9.8)));
        const double lineH = estLines * 26.0 + 12.0;
        btn->setFrame({padX, ly, contentW, lineH});
        ly += lineH + 4.0;
    }
    lyricsScrollView_->setContentSize({size.width, ly + safe.bottom + 36.0});
}

void NowPlayingSheetController::updateColors() {
    auto it = npExtras().find(this);
    if (it == npExtras().end()) {
        return;
    }
    auto &extra = it->second;

    view()->setBackgroundColor(uiui::Color::systemBackground());
    titleLabel_->setTextColor(uiui::Color::label());
    artistLabel_->setTextColor(uiui::Color::secondaryLabel());
    elapsedLabel_->setTextColor(uiui::Color::secondaryLabel());
    remainingLabel_->setTextColor(uiui::Color::secondaryLabel());
    extra.collapseButton->setImage(systemIconTinted(IconName::ChevronDown, uiui::Color::label(), 17.0));
    eqButton_->setImage(systemIconTinted(IconName::SliderHorizontal3, uiui::Color::label(), 16.0));
    moreButton_->setImage(systemIconTinted(IconName::Ellipsis, uiui::Color::label(), 16.0));
    prevArtView_->setBackgroundColor(uiui::Color::secondarySystemBackground());
    currArtView_->setBackgroundColor(uiui::Color::secondarySystemBackground());
    nextArtView_->setBackgroundColor(uiui::Color::secondarySystemBackground());
    currArtPlaceholder_->setImage(systemIconTinted(IconName::MusicNote, uiui::Color::tertiaryLabel(), 48.0));
    extra.playCircleBg->setBackgroundColor(uiui::Color::secondarySystemFill());
    prevButton_->setImage(systemIconTinted(IconName::BackwardFill, uiui::Color::label(), 26.0));
    nextButton_->setImage(systemIconTinted(IconName::ForwardFill, uiui::Color::label(), 26.0));
    extra.volumeMinIcon->setImage(systemIconTinted(IconName::SpeakerSlashFill, uiui::Color::secondaryLabel(), 14.0));
    extra.volumeMaxIcon->setImage(systemIconTinted(IconName::SpeakerWave2Fill, uiui::Color::secondaryLabel(), 14.0));
    seekSlider_->setMinimumTrackTintColor(uiui::Color::label());
    seekSlider_->setMaximumTrackTintColor(uiui::Color::tertiarySystemFill());
    volumeSlider_->setMinimumTrackTintColor(uiui::Color::label());
    volumeSlider_->setMaximumTrackTintColor(uiui::Color::tertiarySystemFill());
    intelCard_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
    intelAlbumLabel_->setTextColor(uiui::Color::label());
    intelYearLabel_->setTextColor(uiui::Color::secondaryLabel());
    intelLanguageLabel_->setTextColor(uiui::Color::secondaryLabel());
    intelQualityLabel_->setTextColor(uiui::Color::secondaryLabel());
    extra.queueCountLabel->setTextColor(uiui::Color::label());
    queueCollectionView_->setBackgroundColor(uiui::Color::systemBackground());
    queueEmptyLabel_->setTextColor(uiui::Color::secondaryLabel());
    lyricsStatusLabel_->setTextColor(uiui::Color::secondaryLabel());

    const auto &settings = AppState::shared().settings;
    intelButton_->setConfiguration(
        makeUtilityButtonConfig("Song Info", IconName::InfoCircle, uiui::Color::secondaryLabel())
    );
    const uiui::Color timerColor =
        settings.sleepTimer.active ? uiui::Color::systemBlue() : uiui::Color::secondaryLabel();
    timerButton_->setConfiguration(
        makeUtilityButtonConfig("Timer", IconName::MoonStarsFill, timerColor)
    );
    qualityButton_->setConfiguration(makeUtilityButtonConfig(
        qualityDisplayLabel(settings.quality), IconName::Waveform, uiui::Color::secondaryLabel()
    ));

    updatePlayingControls(AppState::shared().playback);
}

void NowPlayingSheetController::applyState(const AppState &state, StateDirty dirty) {
    if (hasDirty(dirty, StateDirty::Playback) || hasDirty(dirty, StateDirty::Settings)) {
        updatePlayingControls(state.playback);
        if (state.playback.hasTrack && state.playback.currentTrack.id != currentTrackId_) {
            currentTrackId_ = state.playback.currentTrack.id;
            loadCarouselArtwork(state.playback);
            updateSongIntelCard(state.playback.currentTrack);
        } else if (!state.playback.hasTrack) {
            currentTrackId_.clear();
            loadCarouselArtwork(state.playback);
        }
        const bool timerActive = state.settings.sleepTimer.active;
        const uiui::Color timerColor =
            timerActive ? uiui::Color::systemBlue() : uiui::Color::secondaryLabel();
        timerButton_->setConfiguration(
            makeUtilityButtonConfig("Timer", IconName::MoonStarsFill, timerColor)
        );
        qualityButton_->setConfiguration(makeUtilityButtonConfig(
            qualityDisplayLabel(state.settings.quality),
            IconName::Waveform,
            uiui::Color::secondaryLabel()
        ));
    }

    if (hasDirty(dirty, StateDirty::Queue) || hasDirty(dirty, StateDirty::Playback)) {
        if (activeTab_ == NowPlayingTab::Queue || activeTab_ == NowPlayingTab::History) {
            updateQueueList(state.playback);
        }
    }

    if (hasDirty(dirty, StateDirty::Lyrics) || hasDirty(dirty, StateDirty::Playback)) {
        const bool lyricsDisabled = state.playback.lyrics.unavailable &&
                                    state.playback.lyrics.lines.empty() &&
                                    state.playback.lyrics.plainText.empty() &&
                                    !state.playback.lyrics.loading;
        modeSegment_->setSegmentEnabled(!lyricsDisabled, static_cast<size_t>(NowPlayingTab::Lyrics));
        if (activeTab_ == NowPlayingTab::Lyrics) {
            updateLyricsView(state.playback.lyrics, state.playback.currentTimeSec);
        }
    }
}

void NowPlayingSheetController::updatePlayingControls(const PlaybackState &pb) {
    auto it = npExtras().find(this);
    if (it != npExtras().end()) {
        it->second.durationSec = pb.durationSec;
        it->second.currentTimeSec = pb.currentTimeSec;
    }

    if (pb.hasTrack) {
        titleLabel_->setText(pb.currentTrack.title.empty() ? "Untitled Track" : pb.currentTrack.title);
        artistLabel_->setText(pb.currentTrack.artist.empty() ? "Unknown Artist" : pb.currentTrack.artist);
    } else {
        titleLabel_->setText("Nothing Playing");
        artistLabel_->setText("Choose a song to start listening");
    }

    const bool liked = pb.hasTrack && pb.currentTrack.liked;
    likeButton_->setImage(systemIconTinted(
        liked ? IconName::HeartFill : IconName::Heart,
        liked ? uiui::Color::systemPink() : uiui::Color::label(),
        17.0
    ));

    playPauseButton_->setImage(systemIconTinted(
        pb.playing ? IconName::PauseFill : IconName::PlayFill,
        uiui::Color::label(),
        26.0
    ));

    shuffleButton_->setImage(systemIconTinted(
        IconName::Shuffle,
        pb.shuffle ? uiui::Color::systemBlue() : uiui::Color::secondaryLabel(),
        19.0
    ));

    const auto repIcon = (pb.repeat == RepeatMode::One) ? IconName::Repeat1 : IconName::Repeat;
    const auto repTint =
        (pb.repeat != RepeatMode::Off) ? uiui::Color::systemBlue() : uiui::Color::secondaryLabel();
    repeatButton_->setImage(systemIconTinted(repIcon, repTint, 19.0));

    // Only update seekSlider when the user is NOT actively scrubbing
    const bool userScrubbing = isScrubbing_ || seekSlider_->isInteractivelyTracking() || seekSlider_->isTracking();
    if (!userScrubbing) {
        const float maxDur = static_cast<float>(std::max(1.0, pb.durationSec));
        seekSlider_->setMaximumValue(maxDur);
        seekSlider_->setValue(static_cast<float>(std::clamp(pb.currentTimeSec, 0.0, static_cast<double>(maxDur))), false);
        elapsedLabel_->setText(AppState::formatDuration(pb.currentTimeSec));
        remainingLabel_->setText(formatRemaining(pb.currentTimeSec, pb.durationSec));
    }

    // Volume slider shown ONLY on non-iOS wide/desktop viewports (phones have hardware volume buttons)
    const bool showVol = !pb.isIosUserAgent && !AppState::shared().env.isCompactWidth;
    if (volumeSlider_->isHidden() == showVol) {
        volumeSlider_->setHidden(!showVol);
        view()->setNeedsLayout();
    }
    if (showVol && !volumeSlider_->isInteractivelyTracking() && !volumeSlider_->isTracking()) {
        volumeSlider_->setValue(static_cast<float>(std::clamp(pb.volume, 0.0, 1.0)), false);
    }
}

void NowPlayingSheetController::updateQueueList(const PlaybackState &pb) {
    queueAdapter_->updateData(pb.userQueue, pb.queue, pb.playHistory, pb.hasTrack ? pb.currentTrack.id : "");
    queueCollectionView_->reloadData();
    const bool empty = queueAdapter_->isEmpty();
    queueEmptyLabel_->setHidden(!empty);
    queueCollectionView_->setHidden(empty);
    queueEmptyLabel_->setText(
        activeTab_ == NowPlayingTab::History ? "No listening history yet" : "Your queue is empty"
    );
    queueEditButton_->setTitle(queueEditing_ ? "Done" : "Reorder");
    if (auto it = npExtras().find(this); it != npExtras().end()) {
        const size_t n = queueAdapter_->totalCount();
        const std::string prefix = (activeTab_ == NowPlayingTab::History) ? "History" : "Queue";
        it->second.queueCountLabel->setText(prefix + " · " + std::to_string(n) + (n == 1 ? " song" : " songs"));
    }
}

void NowPlayingSheetController::updateLyricsView(const LyricsState &lyrics, double currentTimeSec) {
    auto it = npExtras().find(this);
    if (it == npExtras().end()) {
        return;
    }
    auto &extra = it->second;

    if (lyrics.loading) {
        lyricsSpinner_->startAnimating();
        lyricsStatusLabel_->setText("Loading lyrics…");
        lyricsStatusLabel_->setHidden(false);
        return;
    }
    lyricsSpinner_->stopAnimating();

    // Rebuild line buttons only when lyrics content changes
    if (extra.lastLyricsTrackId != lyrics.trackId ||
        (lyrics.lines.size() != lyricLineButtons_.size() && !lyrics.lines.empty())) {
        for (const auto &btn : lyricLineButtons_) {
            btn->removeFromSuperview();
        }
        lyricLineButtons_.clear();
        activeLyricIndex_ = -1;
        extra.lastLyricsTrackId = lyrics.trackId;

        if (!lyrics.lines.empty()) {
            lyricsStatusLabel_->setHidden(true);
            for (size_t i = 0; i < lyrics.lines.size(); ++i) {
                const auto &line = lyrics.lines[i];
                auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
                btn->setTitle(line.text.empty() ? "♪" : line.text);
                btn->setContentHorizontalAlignment(uiui::ButtonHorizontalAlignment::Leading);
                btn->setTitleFontSize(18.0);
                btn->setTitleFontWeight(uiui::FontWeight::Semibold);
                btn->titleLabel()->setNumberOfLines(0);
                btn->titleLabel()->setLineBreakMode(uiui::LineBreakMode::WordWrapping);
                btn->setTitleColor(lyrics.synced ? uiui::Color::secondaryLabel() : uiui::Color::label());
                if (lyrics.synced && line.timeSec >= 0.0) {
                    const double seekSec = line.timeSec;
                    btn->setAction([seekSec](auto) {
                        JsBridge::shared().seek(seekSec);
                        JsBridge::shared().triggerHaptic("select");
                    });
                }
                lyricsScrollView_->addSubview(btn);
                lyricLineButtons_.push_back(std::move(btn));
            }
            view()->setNeedsLayout();
        } else if (!lyrics.plainText.empty()) {
            lyricsStatusLabel_->setText(lyrics.plainText);
            lyricsStatusLabel_->setTextAlignment(uiui::TextAlignment::Left);
            lyricsStatusLabel_->setHidden(false);
            const double availW = std::max(120.0, lyricsScrollView_->bounds().size.width - 40.0);
            const auto fit = lyricsStatusLabel_->sizeThatFits({availW, 10000.0});
            const double textH = std::max(48.0, std::ceil(fit.height) + 16.0);
            lyricsStatusLabel_->setFrame({20.0, 20.0, availW, textH});
            lyricsScrollView_->setContentSize({lyricsScrollView_->bounds().size.width, textH + 64.0});
        } else {
            lyricsStatusLabel_->setText("Lyrics aren't available for this song.");
            lyricsStatusLabel_->setTextAlignment(uiui::TextAlignment::Center);
            lyricsStatusLabel_->setHidden(false);
        }
    }

    if (!lyrics.synced || lyricLineButtons_.empty()) {
        return;
    }

    int nextActive = -1;
    for (size_t i = 0; i < lyrics.lines.size(); ++i) {
        if (lyrics.lines[i].timeSec >= 0.0 && lyrics.lines[i].timeSec <= currentTimeSec + 0.15) {
            nextActive = static_cast<int>(i);
        }
    }
    if (nextActive == activeLyricIndex_) {
        return;
    }
    activeLyricIndex_ = nextActive;

    for (size_t i = 0; i < lyricLineButtons_.size(); ++i) {
        const bool isActive = (static_cast<int>(i) == activeLyricIndex_);
        auto &btn = lyricLineButtons_[i];
        btn->setTitleColor(isActive ? uiui::Color::label() : uiui::Color::secondaryLabel());
        btn->setTitleFontSize(isActive ? 20.0 : 18.0);
        btn->setTitleFontWeight(isActive ? uiui::FontWeight::Bold : uiui::FontWeight::Medium);
    }

    if (activeLyricIndex_ >= 0 && static_cast<size_t>(activeLyricIndex_) < lyricLineButtons_.size() &&
        !lyricsScrollView_->isDragging() && !lyricsScrollView_->isDecelerating()) {
        const auto layer = lyricLineButtons_[static_cast<size_t>(activeLyricIndex_)]->layer();
        const double lineTopY = layer->position().y - layer->anchorPoint().y * layer->bounds().size.height;
        const double svH = lyricsScrollView_->bounds().size.height;
        const double maxOff = std::max(0.0, lyricsScrollView_->contentSize().height - svH);
        const double targetY = std::clamp(lineTopY - svH * 0.34, 0.0, maxOff);
        lyricsScrollView_->setContentOffset({0.0, targetY}, true);
    }
}

void NowPlayingSheetController::updateSongIntelCard(const Track &track) {
    intelAlbumLabel_->setText("Album: " + (track.album.empty() ? "Single" : track.album));
    intelYearLabel_->setText("Year: " + (track.year.empty() ? "—" : track.year));
    intelLanguageLabel_->setText("Language: " + (track.language.empty() ? "—" : track.language));
    const std::string qText = !track.bitrate.empty() ? (track.quality + " · " + track.bitrate)
                                                     : (track.quality.empty() ? "Streaming" : track.quality);
    intelQualityLabel_->setText("Source / Quality: " + qText);
}

void NowPlayingSheetController::loadCarouselArtwork(const PlaybackState &pb) {
    const uint64_t gen = ++artworkGen_;
    const auto weak = std::weak_ptr<NowPlayingSheetController>(
        std::static_pointer_cast<NowPlayingSheetController>(shared_from_this())
    );

    auto loadInto = [weak, gen](
                        const std::string &url,
                        const std::shared_ptr<uiui::ImageView> &target,
                        bool hidePlaceholder
                    ) {
        if (url.empty()) {
            target->setImage(nullptr);
            if (hidePlaceholder) {
                if (auto self = weak.lock()) {
                    self->currArtPlaceholder_->setHidden(false);
                }
            }
            return;
        }
        auto cached = ImageLoader::shared().load(
            url,
            ArtworkBucket::Hero,
            [weak, gen, target, hidePlaceholder](std::shared_ptr<const uiui::Image> img) {
                auto self = weak.lock();
                if (!self || self->artworkGen_ != gen) {
                    return;
                }
                target->setImage(std::move(img));
                if (hidePlaceholder) {
                    self->currArtPlaceholder_->setHidden(target->image() != nullptr);
                }
            }
        );
        target->setImage(std::move(cached));
        if (hidePlaceholder) {
            if (auto self = weak.lock()) {
                self->currArtPlaceholder_->setHidden(target->image() != nullptr);
            }
        }
    };

    const std::string currUrl = pb.hasTrack ? pb.currentTrack.artworkUrl : "";
    const std::string prevUrl = !pb.playHistory.empty() ? pb.playHistory.front().artworkUrl : "";
    const std::string nextUrl = !pb.userQueue.empty()
                                    ? pb.userQueue.front().artworkUrl
                                    : (!pb.queue.empty() ? pb.queue.front().artworkUrl : "");

    loadInto(prevUrl, prevArtView_, false);
    loadInto(currUrl, currArtView_, true);
    loadInto(nextUrl, nextArtView_, false);
}

void NowPlayingSheetController::handleSegmentChanged() {
    if (const auto idx = modeSegment_->selectedSegmentIndex()) {
        selectTab(static_cast<NowPlayingTab>(*idx), true);
        JsBridge::shared().triggerHaptic("select");
    }
}

void NowPlayingSheetController::handleSeekChanged(bool commit) {
    const double val = std::max(0.0, static_cast<double>(seekSlider_->value()));
    const double dur = AppState::shared().playback.durationSec;
    if (!commit) {
        isScrubbing_ = true;
        elapsedLabel_->setText(AppState::formatDuration(val));
        remainingLabel_->setText(formatRemaining(val, dur));
    } else {
        isScrubbing_ = false;
        JsBridge::shared().seek(val);
        AppState::shared().playback.currentTimeSec = val;
        elapsedLabel_->setText(AppState::formatDuration(val));
        remainingLabel_->setText(formatRemaining(val, dur));
    }
}

void NowPlayingSheetController::toggleEditQueue() {
    queueEditing_ = !queueEditing_;
    updateQueueList(AppState::shared().playback);
    JsBridge::shared().triggerHaptic("select");
}

void NowPlayingSheetController::toggleSongIntel() {
    songIntelExpanded_ = !songIntelExpanded_;
    if (songIntelExpanded_ && AppState::shared().playback.hasTrack) {
        updateSongIntelCard(AppState::shared().playback.currentTrack);
    }
    view()->setNeedsLayout();
    JsBridge::shared().triggerHaptic("select");
}

void NowPlayingSheetController::openMoreMenu() {
    const auto &pb = AppState::shared().playback;
    if (!pb.hasTrack) {
        return;
    }
    const auto window = view()->window();
    if (!window) {
        return;
    }
    ContextMenuHandlers mh;
    mh.onOpenPlaylistSelector = handlers_.onOpenPlaylistSelector;
    mh.onGoToAlbum = handlers_.onGoToAlbum;
    mh.onGoToArtist = handlers_.onGoToArtist;
    mh.onReportAiIssue = handlers_.onReportAiIssue;

    auto menu = ContextMenus::buildSongMenu(pb.currentTrack, mh, false, false);
    if (!menu || menu->children().empty()) {
        return;
    }

    const auto b = moreButton_->bounds();
    const auto pt = moreButton_->convertPointToView({b.size.width * 0.5, b.size.height * 0.5}, window);
    if (!pt) {
        return;
    }

    uiui::detail::contextMenu::ContextMenuSource source;
    source.attachmentPoint = *pt;
    source.groupRect = {pt->x, pt->y, 0.0, 0.0};
    source.itemRect = source.groupRect;
    source.isRichPresentation = false;
    source.sender = moreButton_;
    source.rightToLeft =
        moreButton_->effectiveUserInterfaceLayoutDirection() == uiui::UserInterfaceLayoutDirection::RightToLeft;

    auto menuView = std::make_shared<uiui::detail::contextMenu::ContextMenuView>(menu, std::move(source));
    auto &extra = npExtras()[this];
    if (auto prev = extra.activeMenu.lock()) {
        prev->dismiss(uiui::detail::contextMenu::DismissalReason::Programmatic, false);
    }
    extra.activeMenu = menuView;
    window->addSubview(menuView);
    menuView->setFrame(window->bounds());
    menuView->present(true);
}

} // namespace dtunes::ui

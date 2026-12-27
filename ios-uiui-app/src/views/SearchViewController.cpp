#include "views/SearchViewController.h"

#include "UiUi/Application/Window.h"
#include "UiUi/Controllers/NavigationController/NavigationController.h"
#include "UiUi/Events/EventDispatcher.h"
#include "UiUi/Events/Timer/Timer.h"
#include "UiUi/Interactions/FlexInteraction/FlexInteraction.h"
#include "UiUi/Menus/ContextualAction/ContextualAction.h"
#include "UiUi/Menus/SwipeActionsConfiguration/SwipeActionsConfiguration.h"
#include "UiUi/Views/CollectionView/CollectionViewCell.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutItem.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutSection.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/Views/CollectionViewList/CollectionLayoutListConfiguration.h"
#include "UiUi/Views/CollectionViewListCell/CellAccessory.h"
#include "UiUi/Views/CollectionViewListCell/CollectionViewListCell.h"
#include "UiUi/Views/ListContent/ListContentConfiguration.h"
#include "UiUi/Views/NavigationBar/NavigationBar.h"
#include "UiUi/Views/NavigationItem/NavigationItem.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "components/ArtworkCell.h"
#include "components/MiniPlayerView.h"
#include "components/SectionHeaderView.h"
#include "components/SongRowCell.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include "core/InputOverlay.h"
#include "core/JsBridge.h"
#include "shell/AppRootController.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace dtunes::ui {

namespace {

constexpr double kMaxReadableColumnWidth = 1040.0;
constexpr double kWideBreakpointWidth = 640.0;
constexpr double kCompactSideInset = 16.0;
constexpr double kWideMinSideInset = 24.0;
constexpr double kSearchPillHeight = 40.0;
constexpr double kFilterSegmentHeight = 32.0;
constexpr double kChromeTopGap = 6.0;
constexpr double kPillToSegmentGap = 10.0;
constexpr double kChromeBottomGap = 10.0;
constexpr double kSearchChromeHeight =
    kChromeTopGap + kSearchPillHeight + kPillToSegmentGap + kFilterSegmentHeight + kChromeBottomGap;
constexpr size_t kAllSongsPreviewLimit = 6;
constexpr double kDebounceIntervalSec = 0.30;
constexpr const char *kSongsGroupBgKind = "dtunes.search.songsGroupBg";

double horizontalInsetForWidth(double width) {
    if (width <= kWideBreakpointWidth) {
        return kCompactSideInset;
    }
    return std::max(kWideMinSideInset, (width - kMaxReadableColumnWidth) * 0.5);
}

std::string trimWhitespace(std::string_view input) {
    size_t start = 0;
    while (start < input.size() && std::isspace(static_cast<unsigned char>(input[start]))) {
        ++start;
    }
    size_t end = input.size();
    while (end > start && std::isspace(static_cast<unsigned char>(input[end - 1]))) {
        --end;
    }
    return std::string(input.substr(start, end - start));
}

std::shared_ptr<uiui::Button> makeRecentDeleteButton(std::function<void()> onDelete) {
    auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    btn->setFrame({0.0, 0.0, 28.0, 28.0});
    btn->setImage(systemIcon(IconName::Xmark, 12.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Small));
    btn->setTintColor(uiui::Color::tertiaryLabel());
    btn->setAction([fn = std::move(onDelete)](const std::shared_ptr<uiui::Control> &) {
        if (fn) {
            fn();
        }
    });
    return btn;
}

// ============================================================================
// Top Result Native Grouped Card Cell
// ============================================================================

class TopResultCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.search.topResult";

    TopResultCell() = default;

    void configureSong(const Track &track, std::function<void()> onPlay) {
        ensureSubviews();
        isArtist_ = false;
        onPrimaryAction_ = std::move(onPlay);
        kindLabel_->setText("SONG");
        titleLabel_->setText(track.title.empty() ? "Untitled" : track.title);
        std::string sub = track.artist;
        if (!track.album.empty()) {
            sub = sub.empty() ? track.album : (sub + " · " + track.album);
        }
        subtitleLabel_->setText(sub);
        playButton_->setHidden(false);
        chevronView_->setHidden(true);
        artworkContainer_->layer()->setCornerRadius(10.0);
        loadArtwork(track.artworkUrl, IconName::MusicNote);
        updateColors();
        setNeedsLayout();
    }

    void configureAlbum(const AlbumSummary &album, std::function<void()> onOpen) {
        ensureSubviews();
        isArtist_ = false;
        onPrimaryAction_ = std::move(onOpen);
        kindLabel_->setText("ALBUM");
        titleLabel_->setText(album.title.empty() ? "Album" : album.title);
        std::string sub = album.artist;
        if (!album.year.empty()) {
            sub = sub.empty() ? album.year : (sub + " · " + album.year);
        }
        subtitleLabel_->setText(sub);
        playButton_->setHidden(false);
        chevronView_->setHidden(true);
        artworkContainer_->layer()->setCornerRadius(10.0);
        loadArtwork(album.artworkUrl, IconName::OpticalDisc);
        updateColors();
        setNeedsLayout();
    }

    void configureArtist(const ArtistSummary &artist) {
        ensureSubviews();
        isArtist_ = true;
        onPrimaryAction_ = {};
        kindLabel_->setText("ARTIST");
        titleLabel_->setText(artist.name.empty() ? "Artist" : artist.name);
        subtitleLabel_->setText(artist.subtitle.empty() ? "Artist" : artist.subtitle);
        playButton_->setHidden(true);
        chevronView_->setHidden(false);
        artworkContainer_->layer()->setCornerRadius(34.0);
        loadArtwork(artist.imageUrl, IconName::PersonCircle);
        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        ++imageGen_;
        currentUrl_.clear();
        if (artworkView_) {
            artworkView_->setImage(nullptr);
        }
        if (placeholderView_) {
            placeholderView_->setHidden(false);
        }
        onPrimaryAction_ = {};
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {size.width > 0.0 ? size.width : 358.0, 96.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double w = bounds.size.width;
        const double h = bounds.size.height;
        cardView_->setFrame({0.0, 0.0, w, h});

        const double pad = 14.0;
        const double artSize = 68.0;
        artworkContainer_->setFrame({pad, std::floor((h - artSize) * 0.5), artSize, artSize});
        artworkView_->setFrame({0.0, 0.0, artSize, artSize});
        const double ph = 28.0;
        placeholderView_->setFrame({std::floor((artSize - ph) * 0.5), std::floor((artSize - ph) * 0.5), ph, ph});
        if (isArtist_) {
            artworkContainer_->layer()->setCornerRadius(artSize * 0.5);
        } else {
            artworkContainer_->layer()->setCornerRadius(10.0);
        }

        double trailingEdge = w - pad;
        if (!playButton_->isHidden()) {
            const double btnSize = 38.0;
            const double btnX = w - pad - btnSize;
            playButton_->setFrame({btnX, std::floor((h - btnSize) * 0.5), btnSize, btnSize});
            trailingEdge = btnX - 10.0;
        } else {
            const double chevW = 14.0;
            const double chevH = 18.0;
            const double chevX = w - pad - chevW;
            chevronView_->setFrame({chevX, std::floor((h - chevH) * 0.5), chevW, chevH});
            trailingEdge = chevX - 10.0;
        }

        const double textX = pad + artSize + 14.0;
        const double textW = std::max(40.0, trailingEdge - textX);
        const double blockH = 14.0 + 2.0 + 24.0 + 2.0 + 18.0;
        const double textY = std::floor((h - blockH) * 0.5);
        kindLabel_->setFrame({textX, textY, textW, 14.0});
        titleLabel_->setFrame({textX, textY + 16.0, textW, 24.0});
        subtitleLabel_->setFrame({textX, textY + 42.0, textW, 18.0});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (cardView_) {
            return;
        }
        auto content = contentView();

        cardView_ = std::make_shared<uiui::View>();
        cardView_->layer()->setCornerRadius(16.0);
        cardView_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        cardView_->setClipsToBounds(true);
        cardView_->setUserInteractionEnabled(false);
        content->addSubview(cardView_);

        artworkContainer_ = std::make_shared<uiui::View>();
        artworkContainer_->layer()->setCornerRadius(10.0);
        artworkContainer_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        artworkContainer_->setClipsToBounds(true);
        artworkContainer_->setUserInteractionEnabled(false);
        cardView_->addSubview(artworkContainer_);

        placeholderView_ = std::make_shared<uiui::ImageView>();
        placeholderView_->setContentGravity(ipr::ContentGravity::ResizeAspect);
        placeholderView_->setUserInteractionEnabled(false);
        artworkContainer_->addSubview(placeholderView_);

        artworkView_ = std::make_shared<uiui::ImageView>();
        artworkView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        artworkView_->setUserInteractionEnabled(false);
        artworkContainer_->addSubview(artworkView_);

        kindLabel_ = std::make_shared<uiui::Label>();
        kindLabel_->setFont(uiui::Font::systemFont(11.0, uiui::FontWeight::Semibold));
        kindLabel_->setNumberOfLines(1);
        kindLabel_->setUserInteractionEnabled(false);
        content->addSubview(kindLabel_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setFont(uiui::Font::systemFont(19.0, uiui::FontWeight::Bold));
        titleLabel_->setNumberOfLines(1);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        titleLabel_->setUserInteractionEnabled(false);
        content->addSubview(titleLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Regular));
        subtitleLabel_->setNumberOfLines(1);
        subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        subtitleLabel_->setUserInteractionEnabled(false);
        content->addSubview(subtitleLabel_);

        playButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration playCfg;
        playCfg.style = uiui::ButtonConfiguration::Style::Filled;
        playCfg.image = systemIcon(IconName::PlayFill, 15.0, uiui::ImageSymbolWeight::Semibold);
        playCfg.cornerRadius = 19.0;
        playCfg.contentInsets = {0.0, 0.0, 0.0, 0.0};
        playButton_->setConfiguration(playCfg);
        playButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onPrimaryAction_) {
                onPrimaryAction_();
            }
        });
        content->addSubview(playButton_);

        chevronView_ = std::make_shared<uiui::ImageView>();
        chevronView_->setContentGravity(ipr::ContentGravity::ResizeAspect);
        chevronView_->setHidden(true);
        chevronView_->setUserInteractionEnabled(false);
        content->addSubview(chevronView_);

        flex_ = std::make_shared<uiui::FlexInteraction>();
        addInteraction(flex_);
        updateColors();
    }

    void updateColors() {
        if (!cardView_) {
            return;
        }
        cardView_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        artworkContainer_->setBackgroundColor(uiui::Color::tertiarySystemGroupedBackground());
        kindLabel_->setTextColor(uiui::Color::secondaryLabel());
        titleLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        chevronView_->setImage(
            systemIconTinted(IconName::ChevronRight, uiui::Color::tertiaryLabel(), 14.0, uiui::ImageSymbolWeight::Semibold)
        );
        if (!placeholderIcon_.empty()) {
            placeholderView_->setImage(
                systemIconTinted(placeholderIcon_, uiui::Color::tertiaryLabel(), 26.0, uiui::ImageSymbolWeight::Regular)
            );
        }
    }

    void loadArtwork(std::string_view url, std::string_view placeholderIcon) {
        placeholderIcon_ = placeholderIcon;
        placeholderView_->setImage(
            systemIconTinted(placeholderIcon_, uiui::Color::tertiaryLabel(), 26.0, uiui::ImageSymbolWeight::Regular)
        );
        if (url == currentUrl_) {
            return;
        }
        currentUrl_ = std::string(url);
        const uint64_t gen = ++imageGen_;
        if (currentUrl_.empty()) {
            artworkView_->setImage(nullptr);
            placeholderView_->setHidden(false);
            return;
        }
        const auto weak = std::weak_ptr<TopResultCell>(
            std::static_pointer_cast<TopResultCell>(shared_from_this())
        );
        auto cached = ImageLoader::shared().load(
            currentUrl_,
            ArtworkBucket::Avatar,
            [weak, gen](std::shared_ptr<const uiui::Image> image) {
                auto self = weak.lock();
                if (!self || self->imageGen_ != gen) {
                    return;
                }
                if (image) {
                    self->artworkView_->setImage(std::move(image));
                    self->placeholderView_->setHidden(true);
                }
            }
        );
        if (cached) {
            artworkView_->setImage(std::move(cached));
            placeholderView_->setHidden(true);
        } else {
            artworkView_->setImage(nullptr);
            placeholderView_->setHidden(false);
        }
    }

    std::shared_ptr<uiui::View> cardView_;
    std::shared_ptr<uiui::View> artworkContainer_;
    std::shared_ptr<uiui::ImageView> placeholderView_;
    std::shared_ptr<uiui::ImageView> artworkView_;
    std::shared_ptr<uiui::Label> kindLabel_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> playButton_;
    std::shared_ptr<uiui::ImageView> chevronView_;
    std::shared_ptr<uiui::FlexInteraction> flex_;
    std::function<void()> onPrimaryAction_;
    std::string currentUrl_;
    std::string_view placeholderIcon_ = IconName::MusicNote;
    uint64_t imageGen_ = 0;
    bool isArtist_ = false;
};

// ============================================================================
// Subtle Trailing "Report AI Output" Footer Cell
// ============================================================================

class ReportAiCell final : public uiui::CollectionViewCell {
    public:
    static inline constexpr const char *kReuseIdentifier = "dtunes.search.reportAi";

    ReportAiCell() = default;

    void configure(std::function<void()> onTap) {
        ensureSubviews();
        onTap_ = std::move(onTap);
        updateColors();
    }

    void prepareForReuse() override {
        CollectionViewCell::prepareForReuse();
        onTap_ = {};
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {size.width > 0.0 ? size.width : 358.0, 38.0};
    }

    protected:
    void layoutSubviews() override {
        CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto bounds = contentView()->bounds();
        const double btnW = 152.0;
        const double btnH = 30.0;
        button_->setFrame({
            std::max(0.0, bounds.size.width - btnW),
            std::floor((bounds.size.height - btnH) * 0.5),
            btnW,
            btnH
        });
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (button_) {
            return;
        }
        button_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        uiui::ButtonConfiguration cfg;
        cfg.style = uiui::ButtonConfiguration::Style::Plain;
        cfg.title = "Report AI Output";
        cfg.image = systemIcon(IconName::ExclamationmarkTriangle, 12.5, uiui::ImageSymbolWeight::Regular);
        cfg.imagePadding = 5.0;
        cfg.fontSize = 13.0;
        cfg.contentInsets = {4.0, 8.0, 4.0, 8.0};
        cfg.foregroundColor = uiui::Color::secondaryLabel();
        button_->setConfiguration(cfg);
        button_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onTap_) {
                onTap_();
            }
        });
        contentView()->addSubview(button_);
        updateColors();
    }

    void updateColors() {
        if (button_) {
            button_->setTintColor(uiui::Color::secondaryLabel());
        }
    }

    std::shared_ptr<uiui::Button> button_;
    std::function<void()> onTap_;
};

// Keep a single debounce timer outside the frozen SearchViewController header.
struct DebounceState {
    std::shared_ptr<uiui::Timer> timer;
};

DebounceState &searchDebounceFor(const SearchViewController *key) {
    static std::unordered_map<const SearchViewController *, DebounceState> map;
    return map[key];
}

void cancelDebounceFor(const SearchViewController *key) {
    auto &slot = searchDebounceFor(key);
    if (slot.timer) {
        slot.timer->invalidate();
        slot.timer.reset();
    }
}

} // namespace

// ============================================================================
// SearchViewController::Adapter
// ============================================================================

class SearchViewController::Adapter final : public uiui::CollectionViewDataSource,
                                            public uiui::CollectionViewDelegate {
    public:
    enum class SectionKind : uint8_t {
        RecentSearches,
        TopResult,
        Songs,
        Albums,
        Artists,
        ReportAi,
    };

    explicit Adapter(std::weak_ptr<SearchViewController> owner) : owner_(std::move(owner)) {}

    void rebuild(const AppState &state, const std::string &activeQueryText) {
        const std::string trimmed = trimWhitespace(activeQueryText);
        query_ = trimmed;
        filter_ = state.search.filter;
        loading_ = state.search.loading;
        hasSearched_ = state.search.hasSearched;
        errorMessage_ = state.search.errorMessage;
        history_ = state.search.history;
        hasTopResult_ = state.search.hasTopResult;
        topResultKind_ = state.search.topResultKind;
        topSong_ = state.search.topSong;
        topAlbum_ = state.search.topAlbum;
        topArtist_ = state.search.topArtist;
        songs_ = state.search.songs;
        albums_ = state.search.albums;
        artists_ = state.search.artists;
        playingTrackId_ = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};

        sections_.clear();
        if (query_.empty()) {
            if (!history_.empty()) {
                sections_.push_back(SectionKind::RecentSearches);
            }
            return;
        }

        const bool showAll = (filter_ == SearchFilter::All);
        if (showAll && hasTopResult_) {
            sections_.push_back(SectionKind::TopResult);
        }
        if ((showAll || filter_ == SearchFilter::Songs) && !songs_.empty()) {
            sections_.push_back(SectionKind::Songs);
        }
        if ((showAll || filter_ == SearchFilter::Albums) && !albums_.empty()) {
            sections_.push_back(SectionKind::Albums);
        }
        if ((showAll || filter_ == SearchFilter::Artists) && !artists_.empty()) {
            sections_.push_back(SectionKind::Artists);
        }
        if (!sections_.empty()) {
            sections_.push_back(SectionKind::ReportAi);
        }
    }

    bool hasVisibleContent() const {
        return !sections_.empty();
    }

    bool isEmptyQuery() const {
        return query_.empty();
    }

    bool isLoading() const {
        return loading_;
    }

    std::string emptyMessage() const {
        if (query_.empty()) {
            return "Search songs, albums, or artists";
        }
        if (!errorMessage_.empty()) {
            return errorMessage_;
        }
        if (!hasSearched_ || loading_) {
            return {};
        }
        switch (filter_) {
            case SearchFilter::All:
                return "No results for \"" + query_ + "\"";
            case SearchFilter::Songs:
                return "No songs found for \"" + query_ + "\"";
            case SearchFilter::Albums:
                return "No albums found for \"" + query_ + "\"";
            case SearchFilter::Artists:
                return "No artists found for \"" + query_ + "\"";
        }
        return {};
    }

    std::shared_ptr<uiui::CollectionLayoutSection>
    makeLayoutSection(size_t sectionIndex, const uiui::CollectionLayoutEnvironment &env) const {
        using Dimension = uiui::CollectionLayoutDimension;
        if (sectionIndex >= sections_.size()) {
            return nullptr;
        }
        const double w = env.container.effectiveContentSize().width;
        const double sideInset = horizontalInsetForWidth(w);
        const auto kind = sections_[sectionIndex];

        auto makeHeader = [](double height = 40.0) {
            return uiui::CollectionLayoutBoundarySupplementaryItem::make(
                {Dimension::fractionalWidth(1.0), Dimension::absolute(height)},
                SectionHeaderView::kElementKind,
                uiui::RectAlignment::Top
            );
        };

        switch (kind) {
            case SectionKind::RecentSearches: {
                uiui::CollectionLayoutListConfiguration listCfg(
                    uiui::CollectionLayoutListAppearance::InsetGrouped
                );
                listCfg.showsSeparators = true;
                listCfg.headerMode = uiui::CollectionLayoutListHeaderMode::Supplementary;
                listCfg.backgroundColor = uiui::Color::systemGroupedBackground();
                const auto weakOwner = owner_;
                const auto weakSelf = weakAdapter_;
                listCfg.trailingSwipeActionsConfigurationProvider =
                    [weakOwner, weakSelf](const uiui::IndexPath &path)
                    -> std::optional<uiui::SwipeActionsConfiguration> {
                    auto adapter = weakSelf.lock();
                    if (!adapter || path.item >= adapter->history_.size()) {
                        return std::nullopt;
                    }
                    const std::string entryId = adapter->history_[path.item].id;
                    auto del = std::make_shared<uiui::ContextualAction>(
                        uiui::ContextualActionStyle::Destructive,
                        "Delete",
                        [entryId](uiui::ContextualAction &, uiui::View &, uiui::ContextualAction::Completion done) {
                            JsBridge::shared().triggerHaptic("select");
                            JsBridge::shared().removeSearchHistory(entryId);
                            done(true);
                        }
                    );
                    del->image = systemIcon(IconName::Trash, 16.0, uiui::ImageSymbolWeight::Medium);
                    return uiui::SwipeActionsConfiguration{{del}, true};
                };
                auto section = uiui::CollectionLayoutSection::list(listCfg, env);
                section->setContentInsets({4.0, sideInset, 20.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(40.0)});
                return section;
            }
            case SectionKind::TopResult: {
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(96.0)}
                );
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(96.0)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setContentInsets({4.0, sideInset, 18.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(38.0)});
                return section;
            }
            case SectionKind::Songs: {
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(62.0)}
                );
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(62.0)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setContentInsets({2.0, sideInset, 18.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(40.0)});
                auto bg = uiui::CollectionLayoutDecorationItem::background(kSongsGroupBgKind);
                bg->setContentInsets({42.0, sideInset, 18.0, sideInset});
                section->setDecorationItems({bg});
                return section;
            }
            case SectionKind::Albums: {
                if (filter_ == SearchFilter::All) {
                    const double cardW = w >= 760.0 ? 168.0 : 148.0;
                    const double cardH = cardW + 46.0;
                    auto item = uiui::CollectionLayoutItem::make(
                        {Dimension::absolute(cardW), Dimension::absolute(cardH)}
                    );
                    auto group = uiui::CollectionLayoutGroup::horizontal(
                        {Dimension::absolute(cardW), Dimension::absolute(cardH)}, {item}
                    );
                    auto section = uiui::CollectionLayoutSection::make(group);
                    section->setOrthogonalScrollingBehavior(
                        uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::ContinuousGroupLeadingBoundary
                    );
                    section->setInterGroupSpacing(14.0);
                    section->setContentInsets({4.0, sideInset, 20.0, sideInset});
                    section->setBoundarySupplementaryItems({makeHeader(40.0)});
                    return section;
                }
                const double contentW = std::max(120.0, w - sideInset * 2.0);
                const size_t cols = contentW >= 920.0 ? 5 : (contentW >= 660.0 ? 4 : (contentW >= 460.0 ? 3 : 2));
                const double gap = 14.0;
                const double cellW = std::floor((contentW - gap * static_cast<double>(cols - 1)) / static_cast<double>(cols));
                const double cellH = cellW + 46.0;
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::absolute(cellW), Dimension::absolute(cellH)}
                );
                auto group = uiui::CollectionLayoutGroup::horizontal(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(cellH)}, item, cols
                );
                group->setInterItemSpacing(uiui::CollectionLayoutSpacing::fixed(gap));
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setInterGroupSpacing(16.0);
                section->setContentInsets({4.0, sideInset, 20.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(40.0)});
                return section;
            }
            case SectionKind::Artists: {
                if (filter_ == SearchFilter::All) {
                    const double cardW = w >= 760.0 ? 136.0 : 116.0;
                    const double cardH = cardW + 46.0;
                    auto item = uiui::CollectionLayoutItem::make(
                        {Dimension::absolute(cardW), Dimension::absolute(cardH)}
                    );
                    auto group = uiui::CollectionLayoutGroup::horizontal(
                        {Dimension::absolute(cardW), Dimension::absolute(cardH)}, {item}
                    );
                    auto section = uiui::CollectionLayoutSection::make(group);
                    section->setOrthogonalScrollingBehavior(
                        uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::ContinuousGroupLeadingBoundary
                    );
                    section->setInterGroupSpacing(14.0);
                    section->setContentInsets({4.0, sideInset, 20.0, sideInset});
                    section->setBoundarySupplementaryItems({makeHeader(40.0)});
                    return section;
                }
                const double contentW = std::max(120.0, w - sideInset * 2.0);
                const size_t cols = contentW >= 920.0 ? 6 : (contentW >= 660.0 ? 5 : (contentW >= 460.0 ? 4 : 3));
                const double gap = 14.0;
                const double cellW = std::floor((contentW - gap * static_cast<double>(cols - 1)) / static_cast<double>(cols));
                const double cellH = cellW + 46.0;
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::absolute(cellW), Dimension::absolute(cellH)}
                );
                auto group = uiui::CollectionLayoutGroup::horizontal(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(cellH)}, item, cols
                );
                group->setInterItemSpacing(uiui::CollectionLayoutSpacing::fixed(gap));
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setInterGroupSpacing(16.0);
                section->setContentInsets({4.0, sideInset, 20.0, sideInset});
                section->setBoundarySupplementaryItems({makeHeader(40.0)});
                return section;
            }
            case SectionKind::ReportAi: {
                auto item = uiui::CollectionLayoutItem::make(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(38.0)}
                );
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dimension::fractionalWidth(1.0), Dimension::absolute(38.0)}, {item}
                );
                auto section = uiui::CollectionLayoutSection::make(group);
                section->setContentInsets({0.0, sideInset, 12.0, sideInset});
                return section;
            }
        }
        return nullptr;
    }

    void setSelfWeak(std::weak_ptr<Adapter> selfWeak) {
        weakAdapter_ = std::move(selfWeak);
    }

    // CollectionViewDataSource
    size_t numberOfSections(uiui::CollectionView &) override {
        return sections_.size();
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        if (section >= sections_.size()) {
            return 0;
        }
        switch (sections_[section]) {
            case SectionKind::RecentSearches:
                return history_.size();
            case SectionKind::TopResult:
            case SectionKind::ReportAi:
                return 1;
            case SectionKind::Songs:
                return filter_ == SearchFilter::All ? std::min(songs_.size(), kAllSongsPreviewLimit)
                                                    : songs_.size();
            case SectionKind::Albums:
                return albums_.size();
            case SectionKind::Artists:
                return artists_.size();
        }
        return 0;
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &collectionView, const uiui::IndexPath &indexPath) override {
        const auto kind = sections_.at(indexPath.section);
        const auto weakOwner = owner_;

        switch (kind) {
            case SectionKind::RecentSearches: {
                auto cell = collectionView.dequeueReusableCell<uiui::CollectionViewListCell>(
                    "dtunes.search.recentRow", indexPath
                );
                const auto &entry = history_[indexPath.item];
                auto content = cell->defaultContentConfiguration();
                content.text = entry.query;
                if (!entry.subtitle.empty()) {
                    content.secondaryText = entry.subtitle;
                }
                content.image = systemIcon(
                    IconName::Clock, 16.0, uiui::ImageSymbolWeight::Regular, uiui::ImageSymbolScale::Medium
                );
                content.imageProperties.tintColor = uiui::Color::secondaryLabel();
                cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(content));
                const std::string entryId = entry.id;
                auto delBtn = makeRecentDeleteButton([entryId]() {
                    JsBridge::shared().triggerHaptic("select");
                    JsBridge::shared().removeSearchHistory(entryId);
                });
                cell->setAccessories({
                    uiui::CellAccessory::customView(delBtn, uiui::CellAccessoryPlacement::Trailing)
                });
                return cell;
            }
            case SectionKind::TopResult: {
                auto cell = collectionView.dequeueReusableCell<TopResultCell>(
                    TopResultCell::kReuseIdentifier, indexPath
                );
                if (topResultKind_ == "album") {
                    const AlbumSummary album = topAlbum_;
                    cell->configureAlbum(album, [weakOwner, album]() {
                        JsBridge::shared().triggerHaptic("tap");
                        if (auto vc = weakOwner.lock(); vc && vc->handlers_.onOpenAlbum) {
                            vc->handlers_.onOpenAlbum(album.id);
                        }
                    });
                } else if (topResultKind_ == "artist") {
                    cell->configureArtist(topArtist_);
                } else {
                    const Track song = topSong_;
                    cell->configureSong(song, [song]() {
                        JsBridge::shared().triggerHaptic("tap");
                        JsBridge::shared().playTrack(song);
                    });
                }
                return cell;
            }
            case SectionKind::Songs: {
                auto cell = collectionView.dequeueReusableCell<SongRowCell>(
                    SongRowCell::kReuseIdentifier, indexPath
                );
                const auto track = songs_[indexPath.item];
                const size_t total = filter_ == SearchFilter::All
                                         ? std::min(songs_.size(), kAllSongsPreviewLimit)
                                         : songs_.size();
                SongRowCell::Callbacks cb;
                cb.onLikeTap = [track]() {
                    JsBridge::shared().triggerHaptic("select");
                    JsBridge::shared().toggleLike(track.id);
                };
                cb.onMoreTap = [weakOwner, track]() {
                    if (auto vc = weakOwner.lock(); vc && vc->handlers_.onOpenPlaylistSelector) {
                        vc->handlers_.onOpenPlaylistSelector(track);
                    }
                };
                cell->configure(
                    track,
                    !playingTrackId_.empty() && track.id == playingTrackId_,
                    std::nullopt,
                    true,
                    true,
                    true,
                    std::move(cb)
                );
                cell->setShowSeparator(indexPath.item + 1 < total);
                return cell;
            }
            case SectionKind::Albums: {
                auto cell = collectionView.dequeueReusableCell<ArtworkCell>(
                    ArtworkCell::kReuseIdentifier, indexPath
                );
                cell->configure(albums_[indexPath.item]);
                return cell;
            }
            case SectionKind::Artists: {
                auto cell = collectionView.dequeueReusableCell<ArtworkCell>(
                    ArtworkCell::kReuseIdentifier, indexPath
                );
                cell->configure(artists_[indexPath.item]);
                return cell;
            }
            case SectionKind::ReportAi: {
                auto cell = collectionView.dequeueReusableCell<ReportAiCell>(
                    ReportAiCell::kReuseIdentifier, indexPath
                );
                const std::string contextId = "search:" + query_;
                cell->configure([weakOwner, contextId]() {
                    if (auto vc = weakOwner.lock(); vc && vc->handlers_.onReportAiIssue) {
                        vc->handlers_.onReportAiIssue(contextId, "Search Results");
                    }
                });
                return cell;
            }
        }
        return collectionView.dequeueReusableCell<ArtworkCell>(ArtworkCell::kReuseIdentifier, indexPath);
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &collectionView, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        auto header = std::static_pointer_cast<SectionHeaderView>(
            collectionView.dequeueReusableSupplementaryView(
                kind, SectionHeaderView::kReuseIdentifier, indexPath
            )
        );
        if (indexPath.section >= sections_.size()) {
            return header;
        }
        const auto weakOwner = owner_;
        switch (sections_[indexPath.section]) {
            case SectionKind::RecentSearches:
                header->configure("Recent Searches", {}, "Clear", []() {
                    JsBridge::shared().triggerHaptic("select");
                    JsBridge::shared().clearSearchHistory();
                });
                break;
            case SectionKind::TopResult:
                header->configure("Top Result");
                break;
            case SectionKind::Songs:
                if (filter_ == SearchFilter::All && songs_.size() > kAllSongsPreviewLimit) {
                    header->configure("Songs", {}, "See All", [weakOwner]() {
                        if (auto vc = weakOwner.lock(); vc && vc->filterSegment_) {
                            vc->filterSegment_->setSelectedSegmentIndex(1, true);
                            vc->updateFilterFromSegment();
                        }
                    });
                } else {
                    header->configure("Songs");
                }
                break;
            case SectionKind::Albums:
                if (filter_ == SearchFilter::All && albums_.size() > 3) {
                    header->configure("Albums", {}, "See All", [weakOwner]() {
                        if (auto vc = weakOwner.lock(); vc && vc->filterSegment_) {
                            vc->filterSegment_->setSelectedSegmentIndex(2, true);
                            vc->updateFilterFromSegment();
                        }
                    });
                } else {
                    header->configure("Albums");
                }
                break;
            case SectionKind::Artists:
                if (filter_ == SearchFilter::All && artists_.size() > 3) {
                    header->configure("Artists", {}, "See All", [weakOwner]() {
                        if (auto vc = weakOwner.lock(); vc && vc->filterSegment_) {
                            vc->filterSegment_->setSelectedSegmentIndex(3, true);
                            vc->updateFilterFromSegment();
                        }
                    });
                } else {
                    header->configure("Artists");
                }
                break;
            case SectionKind::ReportAi:
                break;
        }
        return header;
    }

    // CollectionViewDelegate
    void didSelectItemAtIndexPath(uiui::CollectionView &collectionView, const uiui::IndexPath &indexPath) override {
        collectionView.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section >= sections_.size()) {
            return;
        }
        const auto vc = owner_.lock();
        switch (sections_[indexPath.section]) {
            case SectionKind::RecentSearches:
                if (indexPath.item < history_.size() && vc) {
                    const std::string q = history_[indexPath.item].query;
                    vc->queryText_ = q;
                    vc->searchFocused_ = false;
                    InputOverlayManager::shared().setValue(InputFieldId::Search, q);
                    vc->submitQuery(q);
                    vc->syncSearchOverlay(vc->viewVisible_, false);
                    vc->layoutChrome();
                }
                break;
            case SectionKind::TopResult:
                if (topResultKind_ == "album") {
                    if (vc && vc->handlers_.onOpenAlbum) {
                        vc->handlers_.onOpenAlbum(topAlbum_.id);
                    }
                } else if (topResultKind_ == "artist") {
                    if (vc && vc->handlers_.onOpenArtist) {
                        vc->handlers_.onOpenArtist(topArtist_.id, topArtist_.name);
                    }
                } else {
                    JsBridge::shared().triggerHaptic("tap");
                    JsBridge::shared().playTrack(topSong_);
                }
                break;
            case SectionKind::Songs:
                if (indexPath.item < songs_.size()) {
                    JsBridge::shared().triggerHaptic("tap");
                    JsBridge::shared().playTrack(songs_[indexPath.item]);
                }
                break;
            case SectionKind::Albums:
                if (indexPath.item < albums_.size() && vc && vc->handlers_.onOpenAlbum) {
                    vc->handlers_.onOpenAlbum(albums_[indexPath.item].id);
                }
                break;
            case SectionKind::Artists:
                if (indexPath.item < artists_.size() && vc && vc->handlers_.onOpenArtist) {
                    vc->handlers_.onOpenArtist(artists_[indexPath.item].id, artists_[indexPath.item].name);
                }
                break;
            case SectionKind::ReportAi:
                break;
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
        const auto &path = paths.front();
        if (path.section >= sections_.size()) {
            return nullptr;
        }
        const auto vc = owner_.lock();
        const auto handlers = vc ? vc->menuHandlers() : ContextMenuHandlers{};
        switch (sections_[path.section]) {
            case SectionKind::TopResult:
                if (topResultKind_ == "album") {
                    return ContextMenus::buildAlbumConfiguration(topAlbum_, handlers);
                }
                if (topResultKind_ != "artist") {
                    return ContextMenus::buildSongConfiguration(topSong_, handlers);
                }
                break;
            case SectionKind::Songs:
                if (path.item < songs_.size()) {
                    return ContextMenus::buildSongConfiguration(songs_[path.item], handlers);
                }
                break;
            case SectionKind::Albums:
                if (path.item < albums_.size()) {
                    return ContextMenus::buildAlbumConfiguration(albums_[path.item], handlers);
                }
                break;
            case SectionKind::RecentSearches:
            case SectionKind::Artists:
            case SectionKind::ReportAi:
                break;
        }
        return nullptr;
    }

    bool consumeHasTrackChanged(bool hasTrack) {
        if (hasTrack == lastHasTrack_) {
            return false;
        }
        lastHasTrack_ = hasTrack;
        return true;
    }

    bool consumePlayingTrackChanged(const std::string &trackId) {
        if (trackId == lastNotifiedTrackId_) {
            return false;
        }
        lastNotifiedTrackId_ = trackId;
        return true;
    }

    private:
    std::weak_ptr<SearchViewController> owner_;
    std::weak_ptr<Adapter> weakAdapter_;
    std::string query_;
    SearchFilter filter_ = SearchFilter::All;
    bool loading_ = false;
    bool hasSearched_ = false;
    bool lastHasTrack_ = false;
    std::string errorMessage_;
    std::vector<SearchHistoryEntry> history_;
    bool hasTopResult_ = false;
    std::string topResultKind_;
    Track topSong_;
    AlbumSummary topAlbum_;
    ArtistSummary topArtist_;
    std::vector<Track> songs_;
    std::vector<AlbumSummary> albums_;
    std::vector<ArtistSummary> artists_;
    std::string playingTrackId_;
    std::string lastNotifiedTrackId_;
    std::vector<SectionKind> sections_;
};

// ============================================================================
// SearchViewController
// ============================================================================

SearchViewController::SearchViewController() {
    setTitle("Search");
    navigationItem()->setTitle("Search");
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Never);
}

SearchViewController::~SearchViewController() {
    cancelDebounceFor(this);
    InputOverlayManager::shared().unregisterField(InputFieldId::Search);
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void SearchViewController::focusSearchInput() {
    searchFocused_ = true;
    layoutChrome();
    syncSearchOverlay(viewVisible_, true);
}

void SearchViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void SearchViewController::viewDidLoad() {
    ViewController::viewDidLoad();

    const auto self = std::static_pointer_cast<SearchViewController>(shared_from_this());
    const auto weakSelf = std::weak_ptr<SearchViewController>(self);

    queryText_ = AppState::shared().search.query;

    adapter_ = std::make_shared<Adapter>(weakSelf);
    adapter_->setSelfWeak(adapter_);
    adapter_->rebuild(AppState::shared(), queryText_);

    auto layout = std::make_shared<uiui::CollectionViewCompositionalLayout>(
        [weakAdapter = std::weak_ptr<Adapter>(adapter_)](
            size_t sectionIndex, const uiui::CollectionLayoutEnvironment &env
        ) -> std::shared_ptr<uiui::CollectionLayoutSection> {
            auto adapter = weakAdapter.lock();
            return adapter ? adapter->makeLayoutSection(sectionIndex, env) : nullptr;
        }
    );
    layout->registerDecorationView(kSongsGroupBgKind, []() {
        auto v = std::make_shared<uiui::CollectionReusableView>();
        v->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        v->layer()->setCornerRadius(14.0);
        v->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        return v;
    });

    collectionView_ = std::make_shared<uiui::CollectionView>(layout);
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    collectionView_->setAlwaysBounceVertical(true);
    collectionView_->setContentInsetAdjustmentBehavior(
        uiui::ScrollViewContentInsetAdjustmentBehavior::Automatic
    );
    collectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.search.recentRow");
    collectionView_->registerCellClass<TopResultCell>(TopResultCell::kReuseIdentifier);
    collectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    collectionView_->registerCellClass<ArtworkCell>(ArtworkCell::kReuseIdentifier);
    collectionView_->registerCellClass<ReportAiCell>(ReportAiCell::kReuseIdentifier);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    // Glass search capsule
    auto glass = uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular);
    glass->setInteractive(true);
    searchPill_ = std::make_shared<uiui::VisualEffectView>(glass);
    searchPill_->setContinuousCornerRadius(kSearchPillHeight * 0.5);
    view()->addSubview(searchPill_);

    auto pillContent = searchPill_->contentView();

    searchIcon_ = std::make_shared<uiui::ImageView>();
    searchIcon_->setContentGravity(ipr::ContentGravity::ResizeAspect);
    searchIcon_->setUserInteractionEnabled(false);
    pillContent->addSubview(searchIcon_);

    searchInputAnchor_ = std::make_shared<uiui::View>();
    searchInputAnchor_->setBackgroundColor(uiui::Color::clear());
    pillContent->addSubview(searchInputAnchor_);

    auto tapFocusButton = std::make_shared<uiui::Button>(uiui::ButtonType::Custom);
    tapFocusButton->setBackgroundColor(uiui::Color::clear());
    tapFocusButton->setAction([weakSelf](const std::shared_ptr<uiui::Control> &) {
        if (auto vc = weakSelf.lock()) {
            vc->focusSearchInput();
        }
    });
    searchInputAnchor_->addSubview(tapFocusButton);

    clearButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    clearButton_->setImage(
        systemIcon(IconName::XmarkCircleFill, 16.0, uiui::ImageSymbolWeight::Regular, uiui::ImageSymbolScale::Medium)
    );
    clearButton_->setHidden(queryText_.empty());
    clearButton_->setAction([weakSelf](const std::shared_ptr<uiui::Control> &) {
        auto vc = weakSelf.lock();
        if (!vc) {
            return;
        }
        JsBridge::shared().triggerHaptic("select");
        cancelDebounceFor(vc.get());
        vc->queryText_.clear();
        InputOverlayManager::shared().setValue(InputFieldId::Search, "");
        vc->clearButton_->setHidden(true);
        auto &s = AppState::shared().search;
        s.query.clear();
        s.loading = false;
        s.hasSearched = false;
        s.errorMessage.clear();
        s.hasTopResult = false;
        s.songs.clear();
        s.albums.clear();
        s.artists.clear();
        AppState::shared().notify(StateDirty::Search);
        vc->syncSearchOverlay(vc->viewVisible_, true);
        vc->layoutChrome();
    });
    pillContent->addSubview(clearButton_);

    cancelButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    cancelButton_->setTitle("Cancel");
    cancelButton_->setTitleFontSize(16.0);
    cancelButton_->setHidden(true);
    cancelButton_->setAction([weakSelf](const std::shared_ptr<uiui::Control> &) {
        auto vc = weakSelf.lock();
        if (!vc) {
            return;
        }
        JsBridge::shared().triggerHaptic("select");
        cancelDebounceFor(vc.get());
        vc->queryText_.clear();
        vc->searchFocused_ = false;
        InputOverlayManager::shared().setValue(InputFieldId::Search, "");
        vc->clearButton_->setHidden(true);
        auto &s = AppState::shared().search;
        s.query.clear();
        s.loading = false;
        s.hasSearched = false;
        s.errorMessage.clear();
        s.hasTopResult = false;
        s.songs.clear();
        s.albums.clear();
        s.artists.clear();
        AppState::shared().notify(StateDirty::Search);
        InputOverlayManager::shared().setValue(InputFieldId::Search, "");
        vc->layoutChrome();
        vc->syncSearchOverlay(vc->viewVisible_, false);
    });
    view()->addSubview(cancelButton_);

    // 4-segment native UiUi::SegmentedControl
    filterSegment_ = std::make_shared<uiui::SegmentedControl>();
    filterSegment_->setSegments({
        uiui::Segment{"All", nullptr, true, 0.0},
        uiui::Segment{"Songs", nullptr, true, 0.0},
        uiui::Segment{"Albums", nullptr, true, 0.0},
        uiui::Segment{"Artists", nullptr, true, 0.0},
    });
    filterSegment_->setSelectedSegmentIndex(static_cast<size_t>(AppState::shared().search.filter), false);
    filterSegment_->addAction(
        [weakSelf](const std::shared_ptr<uiui::Control> &) {
            if (auto vc = weakSelf.lock()) {
                JsBridge::shared().triggerHaptic("select");
                vc->updateFilterFromSegment();
            }
        },
        uiui::ControlEvent::ValueChanged
    );
    view()->addSubview(filterSegment_);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Medium);
    spinner_->setHidesWhenStopped(true);
    view()->addSubview(spinner_);

    emptyLabel_ = std::make_shared<uiui::Label>();
    emptyLabel_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Regular));
    emptyLabel_->setTextAlignment(uiui::TextAlignment::Center);
    emptyLabel_->setNumberOfLines(3);
    emptyLabel_->setLineBreakMode(uiui::LineBreakMode::WordWrapping);
    emptyLabel_->setUserInteractionEnabled(false);
    view()->addSubview(emptyLabel_);

    // Register native DOM <input> overlay callbacks
    InputCallbacks callbacks;
    callbacks.onChange = [weakSelf](std::string_view text) {
        auto vc = weakSelf.lock();
        if (!vc) {
            return;
        }
        const bool wasEmpty = vc->queryText_.empty();
        vc->queryText_ = std::string(text);
        const bool isNowEmpty = vc->queryText_.empty();
        const std::string trimmed = trimWhitespace(vc->queryText_);
        if (vc->clearButton_) {
            vc->clearButton_->setHidden(isNowEmpty);
        }
        if (wasEmpty != isNowEmpty) {
            vc->layoutChrome();
            vc->syncSearchOverlay(vc->viewVisible_, vc->searchFocused_);
        }
        cancelDebounceFor(vc.get());
        if (trimmed.empty()) {
            auto &s = AppState::shared().search;
            s.query.clear();
            s.loading = false;
            s.hasSearched = false;
            s.errorMessage.clear();
            s.hasTopResult = false;
            s.songs.clear();
            s.albums.clear();
            s.artists.clear();
            AppState::shared().notify(StateDirty::Search);
            return;
        }
        if (auto win = vc->view()->window()) {
            if (auto dispatcher = win->eventDispatcher()) {
                auto timer = uiui::Timer::create(
                    kDebounceIntervalSec,
                    false,
                    [weakSelf, q = trimmed](uiui::Timer &) {
                        if (auto selfVc = weakSelf.lock()) {
                            if (trimWhitespace(selfVc->queryText_) == q) {
                                selfVc->submitQuery(q);
                            }
                        }
                    }
                );
                searchDebounceFor(vc.get()).timer = timer;
                dispatcher->addTimer(timer);
                return;
            }
        }
        vc->submitQuery(trimmed);
    };
    callbacks.onSubmit = [weakSelf](std::string_view text) {
        auto vc = weakSelf.lock();
        if (!vc) {
            return;
        }
        cancelDebounceFor(vc.get());
        vc->queryText_ = std::string(text);
        vc->searchFocused_ = false;
        vc->submitQuery(text);
        vc->syncSearchOverlay(vc->viewVisible_, false);
        vc->layoutChrome();
    };
    callbacks.onCancel = [weakSelf]() {
        auto vc = weakSelf.lock();
        if (!vc) {
            return;
        }
        cancelDebounceFor(vc.get());
        vc->queryText_.clear();
        vc->searchFocused_ = false;
        if (vc->clearButton_) {
            vc->clearButton_->setHidden(true);
        }
        auto &s = AppState::shared().search;
        s.query.clear();
        s.loading = false;
        s.hasSearched = false;
        s.errorMessage.clear();
        s.hasTopResult = false;
        s.songs.clear();
        s.albums.clear();
        s.artists.clear();
        AppState::shared().notify(StateDirty::Search);
        InputOverlayManager::shared().setValue(InputFieldId::Search, "");
        vc->layoutChrome();
        vc->syncSearchOverlay(vc->viewVisible_, false);
    };
    callbacks.onFocusChange = [weakSelf](bool focused) {
        auto vc = weakSelf.lock();
        if (!vc) {
            return;
        }
        if (vc->searchFocused_ != focused) {
            vc->searchFocused_ = focused;
            vc->layoutChrome();
            vc->syncSearchOverlay(vc->viewVisible_, focused);
        }
    };
    InputOverlayManager::shared().registerField(InputFieldId::Search, InputKind::Search, std::move(callbacks));

    updateColors();
    applyState(AppState::shared(), StateDirty::Search | StateDirty::Environment);

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Search | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto vc = weakSelf.lock()) {
                vc->applyState(state, dirty);
            }
        }
    );
}

void SearchViewController::viewWillAppear(bool animated) {
    ViewController::viewWillAppear(animated);
    viewVisible_ = true;
    if (auto nav = navigationController()) {
        nav->navigationBar()->setPrefersLargeTitles(false);
    }
    updateColors();
    layoutChrome();
    syncSearchOverlay(viewVisible_, searchFocused_);
}

void SearchViewController::viewWillDisappear(bool animated) {
    ViewController::viewWillDisappear(animated);
    viewVisible_ = false;
    cancelDebounceFor(this);
    syncSearchOverlay(false, false);
}

void SearchViewController::viewDidLayoutSubviews() {
    ViewController::viewDidLayoutSubviews();
    layoutChrome();
    syncSearchOverlay(viewVisible_, searchFocused_);
}

void SearchViewController::viewSafeAreaInsetsDidChange() {
    ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void SearchViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void SearchViewController::updateColors() {
    if (isViewLoaded()) {
        view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
    if (searchIcon_) {
        searchIcon_->setImage(
            systemIconTinted(IconName::MagnifyingGlass, uiui::Color::secondaryLabel(), 16.0, uiui::ImageSymbolWeight::Medium)
        );
    }
    if (clearButton_) {
        clearButton_->setTintColor(uiui::Color::tertiaryLabel());
    }
    if (cancelButton_) {
        cancelButton_->setTintColor(uiui::Color::systemBlue());
    }
    if (emptyLabel_) {
        emptyLabel_->setTextColor(uiui::Color::secondaryLabel());
    }
}

void SearchViewController::applyState(const AppState &state, StateDirty dirty) {
    if (hasDirty(dirty, StateDirty::Search)) {
        if (filterSegment_) {
            const size_t desired = static_cast<size_t>(state.search.filter);
            if (filterSegment_->selectedSegmentIndex() != desired) {
                filterSegment_->setSelectedSegmentIndex(desired, false);
            }
        }
        if (clearButton_) {
            clearButton_->setHidden(queryText_.empty());
        }
        if (adapter_ && collectionView_) {
            adapter_->rebuild(state, queryText_);
            collectionView_->reloadData();
        }
    }

    if (hasDirty(dirty, StateDirty::Playback) && adapter_ && collectionView_) {
        const std::string curTrackId = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};
        if (adapter_->consumePlayingTrackChanged(curTrackId)) {
            if (!adapter_->isEmptyQuery() && adapter_->hasVisibleContent()) {
                adapter_->rebuild(state, queryText_);
                collectionView_->reloadData();
            }
        }
    }

    const bool hasTrackChanged = adapter_ && adapter_->consumeHasTrackChanged(state.playback.hasTrack);
    if (hasDirty(dirty, StateDirty::Search | StateDirty::Environment) ||
        (hasDirty(dirty, StateDirty::Playback) && hasTrackChanged)) {
        if (isViewLoaded()) {
            view()->setNeedsLayout();
        }
    }

    if (spinner_ && emptyLabel_ && adapter_) {
        const bool showSpinner = adapter_->isLoading() && !adapter_->hasVisibleContent();
        if (showSpinner) {
            spinner_->setHidden(false);
            spinner_->startAnimating();
            emptyLabel_->setHidden(true);
        } else {
            spinner_->stopAnimating();
            spinner_->setHidden(true);
            const std::string msg = adapter_->emptyMessage();
            if (!adapter_->hasVisibleContent() && !msg.empty()) {
                emptyLabel_->setText(msg);
                emptyLabel_->setHidden(false);
            } else {
                emptyLabel_->setHidden(true);
            }
        }
    }
}

void SearchViewController::syncSearchOverlay(bool visible, bool focused) {
    if (!searchInputAnchor_) {
        return;
    }
    const bool effectiveVisible = visible && viewVisible_;
    const bool effectiveFocused = effectiveVisible && focused;
    InputOverlayManager::shared().syncField(
        InputFieldId::Search,
        searchInputAnchor_,
        "Songs, artists, albums",
        queryText_,
        effectiveVisible,
        effectiveFocused,
        16.0,
        {0.0, 4.0, 0.0, 4.0},
        "search"
    );
}

void SearchViewController::submitQuery(std::string_view query) {
    const std::string trimmed = trimWhitespace(query);
    queryText_ = trimmed;
    if (clearButton_) {
        clearButton_->setHidden(queryText_.empty());
    }
    auto &s = AppState::shared().search;
    if (trimmed.empty()) {
        s.query.clear();
        s.loading = false;
        s.hasSearched = false;
        s.errorMessage.clear();
        s.hasTopResult = false;
        s.songs.clear();
        s.albums.clear();
        s.artists.clear();
        AppState::shared().notify(StateDirty::Search);
        return;
    }
    s.query = trimmed;
    s.loading = true;
    s.errorMessage.clear();
    AppState::shared().notify(StateDirty::Search);
    JsBridge::shared().search(trimmed, s.filter);
}

void SearchViewController::updateFilterFromSegment() {
    if (!filterSegment_) {
        return;
    }
    const auto idx = filterSegment_->selectedSegmentIndex().value_or(0);
    const auto nextFilter = static_cast<SearchFilter>(std::min<size_t>(idx, 3));
    auto &s = AppState::shared().search;
    if (s.filter == nextFilter) {
        return;
    }
    s.filter = nextFilter;
    AppState::shared().notify(StateDirty::Search);
    const std::string trimmed = trimWhitespace(queryText_);
    if (!trimmed.empty()) {
        JsBridge::shared().search(trimmed, nextFilter);
    }
}

void SearchViewController::layoutChrome() {
    if (!isViewLoaded() || !collectionView_ || !searchPill_ || !filterSegment_) {
        return;
    }
    const auto bounds = view()->bounds();
    const double w = bounds.size.width;
    const double h = bounds.size.height;
    const auto safe = view()->safeAreaInsets();
    const double sideInset = horizontalInsetForWidth(w);
    const double contentW = std::max(120.0, w - sideInset * 2.0);

    collectionView_->setFrame(bounds);

    const double topY = safe.top + kChromeTopGap;
    const bool showCancel = searchFocused_;
    const double cancelW = showCancel ? 60.0 : 0.0;
    const double cancelGap = showCancel ? 8.0 : 0.0;
    const double pillW = std::max(80.0, contentW - cancelW - cancelGap);

    searchPill_->setFrame({sideInset, topY, pillW, kSearchPillHeight});
    if (searchIcon_) {
        searchIcon_->setFrame({13.0, std::floor((kSearchPillHeight - 17.0) * 0.5), 17.0, 17.0});
    }
    const double clearSize = 28.0;
    const double clearX = pillW - 6.0 - clearSize;
    if (clearButton_) {
        clearButton_->setFrame({clearX, std::floor((kSearchPillHeight - clearSize) * 0.5), clearSize, clearSize});
    }
    if (searchInputAnchor_) {
        const double anchorX = 36.0;
        const double anchorW = std::max(24.0, (queryText_.empty() ? (pillW - 12.0) : (clearX - 4.0)) - anchorX);
        searchInputAnchor_->setFrame({anchorX, 2.0, anchorW, kSearchPillHeight - 4.0});
        for (const auto &sub : searchInputAnchor_->subviews()) {
            sub->setFrame({0.0, 0.0, anchorW, kSearchPillHeight - 4.0});
        }
    }
    if (cancelButton_) {
        cancelButton_->setHidden(!showCancel);
        cancelButton_->setFrame({sideInset + pillW + cancelGap, topY, cancelW, kSearchPillHeight});
    }

    filterSegment_->setFrame({sideInset, topY + kSearchPillHeight + kPillToSegmentGap, contentW, kFilterSegmentHeight});

    const double keyboardInset = AppState::shared().env.keyboardInsetPt;
    double extraBottom = 24.0;
    if (keyboardInset > 1.0) {
        extraBottom = std::max(24.0, keyboardInset + 16.0 - safe.bottom);
    } else {
        const double desiredMinTotal =
            AppState::shared().playback.hasTrack
                ? (AppRootController::kTabBarHeight + AppRootController::kMiniPlayerGap + MiniPlayerView::kHeight + 24.0)
                : (AppRootController::kTabBarHeight + 24.0);
        extraBottom = std::max(24.0, desiredMinTotal - safe.bottom);
    }
    const uiui::ScrollViewInsets inset{kSearchChromeHeight, 0.0, extraBottom, 0.0};
    if (collectionView_->contentInset() != inset) {
        collectionView_->setContentInset(inset);
        collectionView_->setVerticalScrollIndicatorInsets({kSearchChromeHeight, 0.0, extraBottom, 0.0});
    }

    const double visibleTop = safe.top + kSearchChromeHeight;
    const double visibleBottom = h - std::max(safe.bottom, keyboardInset > 1.0 ? keyboardInset : 0.0);
    const double midY = visibleTop + std::max(60.0, (visibleBottom - visibleTop) * 0.42);

    if (spinner_) {
        const double sp = 24.0;
        spinner_->setFrame({std::floor((w - sp) * 0.5), std::floor(midY - sp * 0.5), sp, sp});
    }
    if (emptyLabel_) {
        const double labelW = std::min(340.0, contentW);
        const auto measured = emptyLabel_->sizeThatFits({labelW, 80.0});
        const double lh = std::max(22.0, measured.height);
        emptyLabel_->setFrame({std::floor((w - labelW) * 0.5), std::floor(midY - lh * 0.5), labelW, lh});
    }
}

ContextMenuHandlers SearchViewController::menuHandlers() const {
    ContextMenuHandlers out;
    out.onOpenPlaylistSelector = handlers_.onOpenPlaylistSelector;
    out.onGoToAlbum = handlers_.onOpenAlbum;
    out.onGoToArtist = handlers_.onOpenArtist;
    out.onReportAiIssue = handlers_.onReportAiIssue;
    return out;
}

} // namespace dtunes::ui

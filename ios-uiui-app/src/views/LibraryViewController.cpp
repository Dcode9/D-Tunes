#include "views/LibraryViewController.h"

#include "UiUi/Controllers/AlertController/AlertController.h"
#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Views/CollectionView/CollectionViewCell.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutAnchor.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutDimension.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutItem.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionLayoutSection.h"
#include "UiUi/Views/CollectionViewCompositionalLayout/CollectionViewCompositionalLayout.h"
#include "UiUi/Views/CollectionViewList/CollectionLayoutListConfiguration.h"
#include "UiUi/Views/CollectionViewListCell/CollectionViewListCell.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/ListContent/ListContentConfiguration.h"
#include "UiUi/Views/NavigationItem/NavigationItem.h"
#include "UiUi/VisualEffects/GlassEffect.h"
#include "components/ActionTileCell.h"
#include "components/ArtworkCell.h"
#include "components/SectionHeaderView.h"
#include "components/SongRowCell.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include "core/InputOverlay.h"
#include "core/JsBridge.h"
#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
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
constexpr double kFilterPillHeight = 40.0;
constexpr double kFilterBarTopGap = 6.0;
constexpr double kFilterBarBottomGap = 8.0;
constexpr double kHorizontalInset = 16.0;

constexpr const char *kSummaryCellId = "dtunes.library.summary";
constexpr const char *kFilterPillCellId = "dtunes.library.filterPill";
constexpr const char *kPlaylistRowCellId = "dtunes.library.playlistRow";
constexpr const char *kArtistRowCellId = "dtunes.library.artistRow";
constexpr const char *kDownloadRowCellId = "dtunes.library.downloadRow";
constexpr const char *kEmptyCellId = "dtunes.library.empty";

std::string toLowerCopy(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    for (unsigned char ch : input) {
        out.push_back(static_cast<char>(std::tolower(ch)));
    }
    return out;
}

bool containsIgnoreCase(std::string_view haystack, std::string_view needleLower) {
    if (needleLower.empty()) {
        return true;
    }
    return toLowerCopy(haystack).find(needleLower) != std::string::npos;
}

bool isLikedPlaylistName(std::string_view name) {
    const std::string lower = toLowerCopy(name);
    return lower == "liked songs" || lower == "liked music" || lower == "youtube music liked" ||
           lower == "yt music liked";
}

std::string formatBytesCompact(int64_t bytes) {
    if (bytes <= 0) {
        return "0 B";
    }
    constexpr double kKb = 1024.0;
    constexpr double kMb = kKb * 1024.0;
    constexpr double kGb = kMb * 1024.0;
    char buf[48];
    if (bytes >= static_cast<int64_t>(kGb)) {
        std::snprintf(buf, sizeof(buf), "%.1f GB", static_cast<double>(bytes) / kGb);
    } else if (bytes >= static_cast<int64_t>(kMb)) {
        std::snprintf(buf, sizeof(buf), "%.1f MB", static_cast<double>(bytes) / kMb);
    } else if (bytes >= static_cast<int64_t>(kKb)) {
        std::snprintf(buf, sizeof(buf), "%.0f KB", static_cast<double>(bytes) / kKb);
    } else {
        std::snprintf(buf, sizeof(buf), "%lld B", static_cast<long long>(bytes));
    }
    return buf;
}

std::string_view tabTitle(LibraryTab tab) {
    switch (tab) {
        case LibraryTab::Playlists:
            return "Playlists";
        case LibraryTab::LikedSongs:
            return "Liked Songs";
        case LibraryTab::Artists:
            return "Artists";
        case LibraryTab::Downloads:
            return "Downloads";
        case LibraryTab::History:
            return "History";
        case LibraryTab::Albums:
            return "Albums";
    }
    return "Playlists";
}

std::string makeCountLabel(std::string_view label, size_t count) {
    return std::string(label) + " (" + std::to_string(count) + ")";
}

// ============================================================================
// Lightweight Native Action Sheet (SheetPresentationController + InsetGrouped)
// Replaces unavailable AlertController::Style::ActionSheet for row "..." buttons.
// ============================================================================
struct SheetActionRow {
    std::string title;
    std::string iconName;
    bool destructive = false;
    std::function<void()> handler;
};

class QuickActionsSheetController final : public uiui::ViewController,
                                          public uiui::CollectionViewDataSource,
                                          public uiui::CollectionViewDelegate {
    public:
    QuickActionsSheetController(std::string heading, std::vector<SheetActionRow> actions)
        : heading_(std::move(heading)), actions_(std::move(actions)) {
        setTitle(heading_);
        setModalPresentationStyle(uiui::PresentationStyle::PageSheet);
        if (auto sheet = sheetPresentationController()) {
            sheet->setDetents({
                uiui::SheetPresentationController::Detent::medium(),
                uiui::SheetPresentationController::Detent::large(),
            });
            sheet->setPrefersGrabberVisible(true);
        }
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 1;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t) override {
        return actions_.size();
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>("dtunes.quickAction", indexPath);
        if (!cell) {
            return nullptr;
        }
        const auto &row = actions_[indexPath.item];
        auto cfg = cell->defaultContentConfiguration();
        cfg.text = row.title;
        cfg.textProperties.color = row.destructive ? uiui::Color::systemRed() : uiui::Color::label();
        if (!row.iconName.empty()) {
            cfg.image = systemIcon(row.iconName, 17.0);
            cfg.imageProperties.tintColor =
                row.destructive ? uiui::Color::systemRed() : uiui::Color::tintColor();
            cfg.imageProperties.reservedLayoutSize = {26.0, 0.0};
        }
        cell->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
        cell->setAccessories({});
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind == uiui::CollectionElementKindSectionHeader) {
            auto header = std::dynamic_pointer_cast<uiui::CollectionViewListCell>(
                cv.dequeueReusableSupplementaryView(kind, "dtunes.quickAction.header", indexPath)
            );
            if (header) {
                auto cfg = header->defaultContentConfiguration();
                cfg.text = heading_;
                header->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
            }
            return header;
        }
        return nullptr;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.item >= actions_.size()) {
            return;
        }
        auto fn = actions_[indexPath.item].handler;
        dismiss(true, [fn = std::move(fn)](bool) {
            if (fn) {
                fn();
            }
        });
    }

    protected:
    void loadView() override {
        auto root = std::make_shared<uiui::View>();
        root->setBackgroundColor(uiui::Color::systemGroupedBackground());
        setView(root);
    }

    void viewDidLoad() override {
        uiui::ViewController::viewDidLoad();
        uiui::CollectionLayoutListConfiguration listCfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
        listCfg.headerMode = uiui::CollectionLayoutListHeaderMode::Supplementary;
        auto layout = uiui::CollectionViewCompositionalLayout::list(listCfg);
        collectionView_ = std::make_shared<uiui::CollectionView>(layout);
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
        collectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.quickAction");
        collectionView_->registerSupplementaryViewClass<uiui::CollectionViewListCell>(
            uiui::CollectionElementKindSectionHeader, "dtunes.quickAction.header"
        );
        auto self = std::static_pointer_cast<QuickActionsSheetController>(shared_from_this());
        collectionView_->setDataSource(self);
        collectionView_->setDelegate(self);
        view()->addSubview(collectionView_);
    }

    void viewDidLayoutSubviews() override {
        uiui::ViewController::viewDidLayoutSubviews();
        if (collectionView_) {
            collectionView_->setFrame(view()->bounds());
        }
    }

    private:
    std::string heading_;
    std::vector<SheetActionRow> actions_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
};

void presentTrackActionSheet(
    uiui::ViewController &owner,
    const Track &track,
    const ContextMenuHandlers &handlers,
    bool isDownloadRow
) {
    std::vector<SheetActionRow> rows;
    rows.push_back({"Play Next", std::string(IconName::PlayFill), false, [track] {
                        JsBridge::shared().addNext(track);
                    }});
    rows.push_back({"Add to Queue", std::string(IconName::ListBullet), false, [track] {
                        JsBridge::shared().addToQueue(track);
                    }});
    rows.push_back({track.liked ? "Remove Like" : "Like Song",
                    std::string(track.liked ? IconName::HeartFill : IconName::Heart),
                    false,
                    [id = track.id] { JsBridge::shared().toggleLike(id); }});
    if (handlers.onOpenPlaylistSelector) {
        rows.push_back({"Add to Playlist…", std::string(IconName::PlusCircle), false,
                        [track, fn = handlers.onOpenPlaylistSelector] { fn(track); }});
    }
    if (!track.albumId.empty() && handlers.onGoToAlbum) {
        rows.push_back({"Go to Album", std::string(IconName::OpticalDisc), false,
                        [albumId = track.albumId, fn = handlers.onGoToAlbum] { fn(albumId); }});
    }
    if ((!track.artistId.empty() || !track.artist.empty()) && handlers.onGoToArtist) {
        rows.push_back({"Go to Artist", std::string(IconName::MusicMic), false,
                        [artistId = track.artistId, artistName = track.artist, fn = handlers.onGoToArtist] {
                            fn(artistId, artistName);
                        }});
    }
    rows.push_back({isDownloadRow || track.downloaded ? "Remove Download" : "Download Offline",
                    std::string(isDownloadRow || track.downloaded ? IconName::Trash : IconName::ArrowDownCircle),
                    isDownloadRow || track.downloaded,
                    [track, isDownloadRow] {
                        if (isDownloadRow) {
                            JsBridge::shared().cancelDownload(track.id);
                        } else {
                            JsBridge::shared().toggleOfflineDownload(track);
                        }
                    }});
    auto sheet = std::make_shared<QuickActionsSheetController>(track.title, std::move(rows));
    owner.present(sheet, true);
}

// ============================================================================
// Hero Summary Card Cell (InsetGrouped 4-column counts)
// ============================================================================
class LibrarySummaryCardCell final : public uiui::CollectionViewCell {
    public:
    LibrarySummaryCardCell() = default;

    void configure(size_t playlists, size_t liked, size_t artists, size_t downloads) {
        ensureSubviews();
        counts_[0]->setText(std::to_string(playlists));
        counts_[1]->setText(std::to_string(liked));
        counts_[2]->setText(std::to_string(artists));
        counts_[3]->setText(std::to_string(downloads));
        updateColors();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 78.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        const double colW = sz.width / 4.0;
        for (size_t i = 0; i < 4; ++i) {
            const double x = colW * static_cast<double>(i);
            counts_[i]->setFrame({x + 4.0, 16.0, std::max(0.0, colW - 8.0), 26.0});
            captions_[i]->setFrame({x + 4.0, 44.0, std::max(0.0, colW - 8.0), 18.0});
            if (i < 3) {
                dividers_[i]->setFrame({x + colW, 18.0, 0.5, std::max(0.0, sz.height - 36.0)});
            }
        }
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (card_) {
            return;
        }
        card_ = std::make_shared<uiui::View>();
        card_->layer()->setCornerRadius(14.0);
        card_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        card_->setClipsToBounds(true);
        contentView()->addSubview(card_);

        static constexpr std::array<const char *, 4> kCaptions = {
            "Playlists", "Liked", "Artists", "Downloads"
        };
        for (size_t i = 0; i < 4; ++i) {
            auto count = std::make_shared<uiui::Label>();
            count->setFont(uiui::Font::systemFont(21.0, uiui::FontWeight::Semibold));
            count->setTextAlignment(uiui::TextAlignment::Center);
            count->setAdjustsFontSizeToFitWidth(true);
            count->setMinimumScaleFactor(0.7);
            card_->addSubview(count);
            counts_[i] = count;

            auto cap = std::make_shared<uiui::Label>();
            cap->setText(kCaptions[i]);
            cap->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
            cap->setTextAlignment(uiui::TextAlignment::Center);
            card_->addSubview(cap);
            captions_[i] = cap;

            if (i < 3) {
                auto div = std::make_shared<uiui::View>();
                card_->addSubview(div);
                dividers_[i] = div;
            }
        }
        updateColors();
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        for (size_t i = 0; i < 4; ++i) {
            counts_[i]->setTextColor(uiui::Color::label());
            captions_[i]->setTextColor(uiui::Color::secondaryLabel());
            if (i < 3) {
                dividers_[i]->setBackgroundColor(uiui::Color::separator());
            }
        }
    }

    std::shared_ptr<uiui::View> card_;
    std::array<std::shared_ptr<uiui::Label>, 4> counts_{};
    std::array<std::shared_ptr<uiui::Label>, 4> captions_{};
    std::array<std::shared_ptr<uiui::View>, 3> dividers_{};
};

// ============================================================================
// Capsule Filter Pill Cell (for horizontally scrolling 6-tab strip)
// ============================================================================
class FilterPillCell final : public uiui::CollectionViewCell {
    public:
    FilterPillCell() = default;

    void configure(std::string text, bool active) {
        ensureSubviews();
        label_->setText(std::move(text));
        active_ = active;
        updateColors();
        setNeedsLayout();
    }

    ipr::Size sizeThatFits(ipr::Size) const override {
        if (!label_) {
            return {96.0, 34.0};
        }
        const auto measured = label_->sizeThatFits({320.0, 34.0});
        return {std::max(72.0, std::ceil(measured.width) + 28.0), 34.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        pill_->setFrame({0.0, 0.0, sz.width, sz.height});
        pill_->layer()->setCornerRadius(sz.height * 0.5);
        label_->setFrame({10.0, 0.0, std::max(0.0, sz.width - 20.0), sz.height});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (pill_) {
            return;
        }
        pill_ = std::make_shared<uiui::View>();
        pill_->layer()->setCornerRadius(17.0);
        pill_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        pill_->setClipsToBounds(true);
        contentView()->addSubview(pill_);

        label_ = std::make_shared<uiui::Label>();
        label_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Semibold));
        label_->setTextAlignment(uiui::TextAlignment::Center);
        label_->setNumberOfLines(1);
        pill_->addSubview(label_);
        updateColors();
    }

    void updateColors() {
        if (!pill_) {
            return;
        }
        if (active_) {
            pill_->setBackgroundColor(uiui::Color::tintColor());
            label_->setTextColor(uiui::Color::white());
        } else {
            pill_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
            label_->setTextColor(uiui::Color::label());
        }
    }

    std::shared_ptr<uiui::View> pill_;
    std::shared_ptr<uiui::Label> label_;
    bool active_ = false;
};

// ============================================================================
// Playlist Row Cell (cover / YT Music Liked native styling + chevron + AI tag)
// ============================================================================
class PlaylistRowCell final : public uiui::CollectionViewCell {
    public:
    PlaylistRowCell() = default;

    void configure(const PlaylistSummary &playlist) {
        ensureSubviews();
        likedStyle_ = isLikedPlaylistName(playlist.name);
        isAi_ = playlist.isAiGenerated;
        titleLabel_->setText(playlist.name);

        std::string sub = playlist.subtitle;
        if (sub.empty()) {
            sub = std::to_string(playlist.trackCount) + (playlist.trackCount == 1 ? " song" : " songs");
        } else if (
            playlist.trackCount > 0 && !containsIgnoreCase(sub, "song") && !containsIgnoreCase(sub, "track")
        ) {
            sub += " · " + std::to_string(playlist.trackCount) + (playlist.trackCount == 1 ? " song" : " songs");
        }
        subtitleLabel_->setText(std::move(sub));
        aiBadge_->setHidden(!isAi_);

        std::string url = playlist.artworkUrl;
        if (url.empty() && !playlist.mosaicUrls.empty()) {
            url = playlist.mosaicUrls.front();
        }
        const std::string_view fallbackIcon =
            likedStyle_ ? IconName::HeartFill
                        : (playlist.style.icon.empty() ? IconName::MusicNoteList : std::string_view(playlist.style.icon));
        placeholderIcon_->setImage(systemIcon(fallbackIcon, 22.0, uiui::ImageSymbolWeight::Medium));
        loadArtwork(url);
        updateColors();
        setNeedsLayout();
    }

    void prepareForReuse() override {
        uiui::CollectionViewCell::prepareForReuse();
        ++imageGen_;
        currentUrl_.clear();
        if (artworkView_) {
            artworkView_->setImage(nullptr);
            artworkView_->setHidden(true);
        }
        if (placeholderIcon_) {
            placeholderIcon_->setHidden(false);
        }
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 68.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        const double artSize = 52.0;
        const double artY = (sz.height - artSize) * 0.5;
        artContainer_->setFrame({10.0, artY, artSize, artSize});
        artworkView_->setFrame(artContainer_->bounds());
        placeholderIcon_->setFrame({12.0, 12.0, artSize - 24.0, artSize - 24.0});

        const double chevronX = sz.width - 26.0;
        chevron_->setFrame({chevronX, (sz.height - 16.0) * 0.5, 14.0, 16.0});

        double trailingEdge = chevronX - 8.0;
        if (isAi_) {
            const double badgeW = 28.0;
            aiBadge_->setFrame({trailingEdge - badgeW, (sz.height - 20.0) * 0.5, badgeW, 20.0});
            aiLabel_->setFrame(aiBadge_->bounds());
            trailingEdge -= (badgeW + 8.0);
        }
        const double textX = 10.0 + artSize + 12.0;
        const double textW = std::max(0.0, trailingEdge - textX);
        titleLabel_->setFrame({textX, 14.0, textW, 21.0});
        subtitleLabel_->setFrame({textX, 36.0, textW, 18.0});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (card_) {
            return;
        }
        card_ = std::make_shared<uiui::View>();
        card_->layer()->setCornerRadius(14.0);
        card_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        card_->setClipsToBounds(true);
        contentView()->addSubview(card_);

        artContainer_ = std::make_shared<uiui::View>();
        artContainer_->layer()->setCornerRadius(10.0);
        artContainer_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        artContainer_->setClipsToBounds(true);
        card_->addSubview(artContainer_);

        placeholderIcon_ = std::make_shared<uiui::ImageView>();
        placeholderIcon_->setContentGravity(ipr::ContentGravity::Center);
        artContainer_->addSubview(placeholderIcon_);

        artworkView_ = std::make_shared<uiui::ImageView>();
        artworkView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        artworkView_->setClipsToBounds(true);
        artContainer_->addSubview(artworkView_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold));
        titleLabel_->setNumberOfLines(1);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(titleLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline));
        subtitleLabel_->setNumberOfLines(1);
        subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(subtitleLabel_);

        aiBadge_ = std::make_shared<uiui::View>();
        aiBadge_->layer()->setCornerRadius(6.0);
        aiBadge_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        card_->addSubview(aiBadge_);

        aiLabel_ = std::make_shared<uiui::Label>();
        aiLabel_->setText("AI");
        aiLabel_->setFont(uiui::Font::systemFont(11.0, uiui::FontWeight::Semibold));
        aiLabel_->setTextAlignment(uiui::TextAlignment::Center);
        aiBadge_->addSubview(aiLabel_);

        chevron_ = std::make_shared<uiui::ImageView>(
            systemIcon(IconName::ChevronForward, 14.0, uiui::ImageSymbolWeight::Semibold)
        );
        chevron_->setContentGravity(ipr::ContentGravity::Center);
        card_->addSubview(chevron_);

        updateColors();
    }

    void loadArtwork(std::string_view url) {
        if (url == currentUrl_ && artworkView_->image()) {
            return;
        }
        currentUrl_ = std::string(url);
        const uint64_t gen = ++imageGen_;
        if (url.empty()) {
            artworkView_->setImage(nullptr);
            artworkView_->setHidden(true);
            placeholderIcon_->setHidden(false);
            return;
        }
        std::weak_ptr<PlaylistRowCell> weakSelf =
            std::static_pointer_cast<PlaylistRowCell>(shared_from_this());
        auto cached = ImageLoader::shared().load(
            url, ArtworkBucket::Thumbnail,
            [weakSelf, gen](std::shared_ptr<const uiui::Image> img) {
                if (auto self = weakSelf.lock(); self && self->imageGen_ == gen && self->artworkView_) {
                    if (img) {
                        self->artworkView_->setImage(std::move(img));
                        self->artworkView_->setHidden(false);
                        self->placeholderIcon_->setHidden(true);
                    }
                }
            }
        );
        if (cached) {
            artworkView_->setImage(std::move(cached));
            artworkView_->setHidden(false);
            placeholderIcon_->setHidden(true);
        } else {
            artworkView_->setImage(nullptr);
            artworkView_->setHidden(true);
            placeholderIcon_->setHidden(false);
        }
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        artContainer_->setBackgroundColor(
            likedStyle_ ? uiui::Color::systemRed().withAlphaComponent(0.14f)
                        : uiui::Color::tertiarySystemFill()
        );
        placeholderIcon_->setTintColor(likedStyle_ ? uiui::Color::systemRed() : uiui::Color::secondaryLabel());
        titleLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        aiBadge_->setBackgroundColor(uiui::Color::tertiarySystemFill());
        aiLabel_->setTextColor(uiui::Color::secondaryLabel());
        chevron_->setTintColor(uiui::Color::tertiaryLabel());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::View> artContainer_;
    std::shared_ptr<uiui::ImageView> artworkView_;
    std::shared_ptr<uiui::ImageView> placeholderIcon_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::View> aiBadge_;
    std::shared_ptr<uiui::Label> aiLabel_;
    std::shared_ptr<uiui::ImageView> chevron_;
    std::string currentUrl_;
    uint64_t imageGen_ = 0;
    bool likedStyle_ = false;
    bool isAi_ = false;
};

// ============================================================================
// Artist Row Cell (rounded avatar + name + subtitle + chevron)
// ============================================================================
class ArtistRowCell final : public uiui::CollectionViewCell {
    public:
    ArtistRowCell() = default;

    void configure(const ArtistSummary &artist) {
        ensureSubviews();
        nameLabel_->setText(artist.name);
        std::string sub = artist.subtitle;
        if (sub.empty()) {
            sub = artist.following ? "Following" : "Artist";
        }
        subtitleLabel_->setText(std::move(sub));
        loadAvatar(artist.imageUrl);
        updateColors();
    }

    void prepareForReuse() override {
        uiui::CollectionViewCell::prepareForReuse();
        ++imageGen_;
        currentUrl_.clear();
        if (avatarView_) {
            avatarView_->setImage(nullptr);
            avatarView_->setHidden(true);
        }
        if (placeholder_) {
            placeholder_->setHidden(false);
        }
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 64.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        avatarBg_->setFrame({10.0, (sz.height - 48.0) * 0.5, 48.0, 48.0});
        avatarBg_->layer()->setCornerRadius(24.0);
        avatarView_->setFrame(avatarBg_->bounds());
        placeholder_->setFrame({12.0, 12.0, 24.0, 24.0});
        const double chevX = sz.width - 26.0;
        chevron_->setFrame({chevX, (sz.height - 16.0) * 0.5, 14.0, 16.0});
        const double textX = 70.0;
        const double textW = std::max(0.0, chevX - 8.0 - textX);
        nameLabel_->setFrame({textX, 12.0, textW, 21.0});
        subtitleLabel_->setFrame({textX, 34.0, textW, 18.0});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (card_) {
            return;
        }
        card_ = std::make_shared<uiui::View>();
        card_->layer()->setCornerRadius(14.0);
        card_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        card_->setClipsToBounds(true);
        contentView()->addSubview(card_);

        avatarBg_ = std::make_shared<uiui::View>();
        avatarBg_->layer()->setCornerRadius(24.0);
        avatarBg_->layer()->setCornerCurve(ipr::CornerCurve::Circular);
        avatarBg_->setClipsToBounds(true);
        card_->addSubview(avatarBg_);

        placeholder_ = std::make_shared<uiui::ImageView>(systemIcon(IconName::MusicMic, 20.0));
        placeholder_->setContentGravity(ipr::ContentGravity::Center);
        avatarBg_->addSubview(placeholder_);

        avatarView_ = std::make_shared<uiui::ImageView>();
        avatarView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        avatarView_->setClipsToBounds(true);
        avatarBg_->addSubview(avatarView_);

        nameLabel_ = std::make_shared<uiui::Label>();
        nameLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold));
        nameLabel_->setNumberOfLines(1);
        nameLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(nameLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline));
        subtitleLabel_->setNumberOfLines(1);
        card_->addSubview(subtitleLabel_);

        chevron_ = std::make_shared<uiui::ImageView>(
            systemIcon(IconName::ChevronForward, 14.0, uiui::ImageSymbolWeight::Semibold)
        );
        chevron_->setContentGravity(ipr::ContentGravity::Center);
        card_->addSubview(chevron_);

        updateColors();
    }

    void loadAvatar(std::string_view url) {
        if (url == currentUrl_ && avatarView_->image()) {
            return;
        }
        currentUrl_ = std::string(url);
        const uint64_t gen = ++imageGen_;
        if (url.empty()) {
            avatarView_->setImage(nullptr);
            avatarView_->setHidden(true);
            placeholder_->setHidden(false);
            return;
        }
        std::weak_ptr<ArtistRowCell> weakSelf =
            std::static_pointer_cast<ArtistRowCell>(shared_from_this());
        auto cached = ImageLoader::shared().load(
            url, ArtworkBucket::Avatar,
            [weakSelf, gen](std::shared_ptr<const uiui::Image> img) {
                if (auto self = weakSelf.lock(); self && self->imageGen_ == gen && img && self->avatarView_) {
                    self->avatarView_->setImage(std::move(img));
                    self->avatarView_->setHidden(false);
                    self->placeholder_->setHidden(true);
                }
            }
        );
        if (cached) {
            avatarView_->setImage(std::move(cached));
            avatarView_->setHidden(false);
            placeholder_->setHidden(true);
        } else {
            avatarView_->setImage(nullptr);
            avatarView_->setHidden(true);
            placeholder_->setHidden(false);
        }
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        avatarBg_->setBackgroundColor(uiui::Color::tertiarySystemFill());
        placeholder_->setTintColor(uiui::Color::secondaryLabel());
        nameLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        chevron_->setTintColor(uiui::Color::tertiaryLabel());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::View> avatarBg_;
    std::shared_ptr<uiui::ImageView> avatarView_;
    std::shared_ptr<uiui::ImageView> placeholder_;
    std::shared_ptr<uiui::Label> nameLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::ImageView> chevron_;
    std::string currentUrl_;
    uint64_t imageGen_ = 0;
};

// ============================================================================
// Download Row Cell (offline badge + size/progress + trailing delete button)
// ============================================================================
class DownloadRowCell final : public uiui::CollectionViewCell {
    public:
    DownloadRowCell() = default;

    void configure(const DownloadItem &item, bool isPlaying, std::function<void()> onDelete) {
        ensureSubviews();
        onDelete_ = std::move(onDelete);
        isPlaying_ = isPlaying;
        isError_ = (item.status == "error");
        isDownloading_ = (item.status == "downloading" || item.status == "queued");
        titleLabel_->setText(item.track.title.empty() ? item.trackId : item.track.title);

        std::string meta = item.track.artist;
        if (!item.progressText.empty()) {
            meta = meta.empty() ? item.progressText : meta + " · " + item.progressText;
        } else if (item.bytes > 0) {
            const std::string sz = formatBytesCompact(item.bytes);
            meta = meta.empty() ? sz : meta + " · " + sz;
        } else if (isDownloading_) {
            const int pct = static_cast<int>(std::clamp(item.progress, 0.0, 1.0) * 100.0);
            meta = meta.empty() ? (std::to_string(pct) + "%") : (meta + " · " + std::to_string(pct) + "%");
        } else if (isError_) {
            meta = meta.empty() ? "Download failed" : (meta + " · Failed");
        } else {
            meta = meta.empty() ? "Offline" : (meta + " · Offline");
        }
        subtitleLabel_->setText(std::move(meta));
        badgeIcon_->setImage(systemIcon(
            isError_ ? IconName::ExclamationmarkTriangleFill : IconName::ArrowDownCircleFill, 13.0
        ));
        loadArt(item.track.artworkUrl);
        updateColors();
    }

    void prepareForReuse() override {
        uiui::CollectionViewCell::prepareForReuse();
        ++imageGen_;
        currentUrl_.clear();
        onDelete_ = {};
        if (artView_) {
            artView_->setImage(nullptr);
            artView_->setHidden(true);
        }
        if (placeholder_) {
            placeholder_->setHidden(false);
        }
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 64.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        artBg_->setFrame({10.0, (sz.height - 46.0) * 0.5, 46.0, 46.0});
        artView_->setFrame(artBg_->bounds());
        placeholder_->setFrame({12.0, 12.0, 22.0, 22.0});
        deleteButton_->setFrame({sz.width - 44.0, (sz.height - 36.0) * 0.5, 36.0, 36.0});
        const double textX = 68.0;
        const double textW = std::max(0.0, sz.width - 48.0 - textX);
        titleLabel_->setFrame({textX, 12.0, textW, 21.0});
        badgeIcon_->setFrame({textX, 36.0, 14.0, 14.0});
        subtitleLabel_->setFrame({textX + 18.0, 34.0, std::max(0.0, textW - 18.0), 18.0});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (card_) {
            return;
        }
        card_ = std::make_shared<uiui::View>();
        card_->layer()->setCornerRadius(14.0);
        card_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        card_->setClipsToBounds(true);
        contentView()->addSubview(card_);

        artBg_ = std::make_shared<uiui::View>();
        artBg_->layer()->setCornerRadius(8.0);
        artBg_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        artBg_->setClipsToBounds(true);
        card_->addSubview(artBg_);

        placeholder_ = std::make_shared<uiui::ImageView>(systemIcon(IconName::MusicNote, 18.0));
        placeholder_->setContentGravity(ipr::ContentGravity::Center);
        artBg_->addSubview(placeholder_);

        artView_ = std::make_shared<uiui::ImageView>();
        artView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        artView_->setClipsToBounds(true);
        artBg_->addSubview(artView_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Medium));
        titleLabel_->setNumberOfLines(1);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(titleLabel_);

        badgeIcon_ = std::make_shared<uiui::ImageView>(systemIcon(IconName::ArrowDownCircleFill, 13.0));
        badgeIcon_->setContentGravity(ipr::ContentGravity::Center);
        card_->addSubview(badgeIcon_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
        subtitleLabel_->setNumberOfLines(1);
        subtitleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(subtitleLabel_);

        deleteButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        deleteButton_->setImage(systemIcon(IconName::Trash, 16.0));
        deleteButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onDelete_) {
                onDelete_();
            }
        });
        card_->addSubview(deleteButton_);

        updateColors();
    }

    void loadArt(std::string_view url) {
        if (url == currentUrl_ && artView_->image()) {
            return;
        }
        currentUrl_ = std::string(url);
        const uint64_t gen = ++imageGen_;
        if (url.empty()) {
            artView_->setImage(nullptr);
            artView_->setHidden(true);
            placeholder_->setHidden(false);
            return;
        }
        std::weak_ptr<DownloadRowCell> weakSelf =
            std::static_pointer_cast<DownloadRowCell>(shared_from_this());
        auto cached = ImageLoader::shared().load(
            url, ArtworkBucket::Thumbnail,
            [weakSelf, gen](std::shared_ptr<const uiui::Image> img) {
                if (auto self = weakSelf.lock(); self && self->imageGen_ == gen && img && self->artView_) {
                    self->artView_->setImage(std::move(img));
                    self->artView_->setHidden(false);
                    self->placeholder_->setHidden(true);
                }
            }
        );
        if (cached) {
            artView_->setImage(std::move(cached));
            artView_->setHidden(false);
            placeholder_->setHidden(true);
        } else {
            artView_->setImage(nullptr);
            artView_->setHidden(true);
            placeholder_->setHidden(false);
        }
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        artBg_->setBackgroundColor(uiui::Color::tertiarySystemFill());
        placeholder_->setTintColor(uiui::Color::secondaryLabel());
        titleLabel_->setTextColor(isPlaying_ ? uiui::Color::tintColor() : uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        if (isError_) {
            badgeIcon_->setTintColor(uiui::Color::systemRed());
        } else if (isDownloading_) {
            badgeIcon_->setTintColor(uiui::Color::tintColor());
        } else {
            badgeIcon_->setTintColor(uiui::Color::systemGreen());
        }
        deleteButton_->setTintColor(uiui::Color::systemRed());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::View> artBg_;
    std::shared_ptr<uiui::ImageView> artView_;
    std::shared_ptr<uiui::ImageView> placeholder_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::ImageView> badgeIcon_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Button> deleteButton_;
    std::function<void()> onDelete_;
    std::string currentUrl_;
    uint64_t imageGen_ = 0;
    bool isPlaying_ = false;
    bool isError_ = false;
    bool isDownloading_ = false;
};

// ============================================================================
// Empty State Cell
// ============================================================================
class LibraryEmptyCell final : public uiui::CollectionViewCell {
    public:
    LibraryEmptyCell() = default;

    void configure(std::string_view symbol, std::string title, std::string subtitle) {
        ensureSubviews();
        icon_->setImage(systemIcon(symbol, 30.0, uiui::ImageSymbolWeight::Regular));
        title_->setText(std::move(title));
        subtitle_->setText(std::move(subtitle));
        updateColors();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 148.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        icon_->setFrame({(sz.width - 36.0) * 0.5, 24.0, 36.0, 36.0});
        title_->setFrame({16.0, 68.0, std::max(0.0, sz.width - 32.0), 22.0});
        subtitle_->setFrame({20.0, 94.0, std::max(0.0, sz.width - 40.0), 38.0});
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (card_) {
            return;
        }
        card_ = std::make_shared<uiui::View>();
        card_->layer()->setCornerRadius(14.0);
        card_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        contentView()->addSubview(card_);

        icon_ = std::make_shared<uiui::ImageView>();
        icon_->setContentGravity(ipr::ContentGravity::Center);
        card_->addSubview(icon_);

        title_ = std::make_shared<uiui::Label>();
        title_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Semibold));
        title_->setTextAlignment(uiui::TextAlignment::Center);
        card_->addSubview(title_);

        subtitle_ = std::make_shared<uiui::Label>();
        subtitle_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline));
        subtitle_->setTextAlignment(uiui::TextAlignment::Center);
        subtitle_->setNumberOfLines(2);
        card_->addSubview(subtitle_);

        updateColors();
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        icon_->setTintColor(uiui::Color::tertiaryLabel());
        title_->setTextColor(uiui::Color::label());
        subtitle_->setTextColor(uiui::Color::secondaryLabel());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::ImageView> icon_;
    std::shared_ptr<uiui::Label> title_;
    std::shared_ptr<uiui::Label> subtitle_;
};

} // namespace

// ============================================================================
// LibraryViewController::Adapter
// ============================================================================
class LibraryViewController::Adapter final : public uiui::CollectionViewDataSource,
                                             public uiui::CollectionViewDelegate {
    public:
    explicit Adapter(LibraryViewController &owner) : owner_(owner) {}

    void rebuildFilteredData(const AppState &state) {
        const std::string q = toLowerCopy(owner_.filterText_);
        playlists_.clear();
        for (const auto &p : state.library.playlists) {
            if (containsIgnoreCase(p.name, q) || containsIgnoreCase(p.subtitle, q)) {
                playlists_.push_back(p);
            }
        }
        likedSongs_.clear();
        for (const auto &t : state.library.likedSongs) {
            if (containsIgnoreCase(t.title, q) || containsIgnoreCase(t.artist, q) ||
                containsIgnoreCase(t.album, q)) {
                likedSongs_.push_back(t);
            }
        }
        artists_.clear();
        for (const auto &a : state.library.artists) {
            if (containsIgnoreCase(a.name, q) || containsIgnoreCase(a.subtitle, q)) {
                artists_.push_back(a);
            }
        }
        downloads_.clear();
        for (const auto &d : state.library.downloads.items) {
            if (containsIgnoreCase(d.track.title, q) || containsIgnoreCase(d.track.artist, q) ||
                containsIgnoreCase(d.trackId, q)) {
                downloads_.push_back(d);
            }
        }
        history_.clear();
        for (const auto &t : state.library.history) {
            if (containsIgnoreCase(t.title, q) || containsIgnoreCase(t.artist, q) ||
                containsIgnoreCase(t.album, q)) {
                history_.push_back(t);
            }
        }
        albums_.clear();
        for (const auto &al : state.library.albums) {
            if (containsIgnoreCase(al.title, q) || containsIgnoreCase(al.artist, q)) {
                albums_.push_back(al);
            }
        }

        totalPlaylists_ = state.library.playlists.size();
        totalLiked_ = state.library.likedSongs.size();
        totalArtists_ = state.library.artists.size();
        totalDownloads_ = state.library.downloads.items.size();
        totalHistory_ = state.library.history.size();
        totalAlbums_ = state.library.albums.size();
        downloadUsageText_ = state.library.downloads.usageText;
        downloadQuotaText_ = state.library.downloads.quotaText;
        currentTrackId_ = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};
    }

    size_t activeItemCount() const {
        switch (owner_.activeTab_) {
            case LibraryTab::Playlists:
                return playlists_.size();
            case LibraryTab::LikedSongs:
                return likedSongs_.size();
            case LibraryTab::Artists:
                return artists_.size();
            case LibraryTab::Downloads:
                return downloads_.size();
            case LibraryTab::History:
                return history_.size();
            case LibraryTab::Albums:
                return albums_.size();
        }
        return 0;
    }

    bool isActiveEmpty() const {
        return activeItemCount() == 0;
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 4;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        switch (section) {
            case 0:
                return 1; // Summary counts card
            case 1:
                return 4; // 2x2 action tiles
            case 2:
                return 6; // Horizontal 6-pill strip
            case 3:
                return std::max<size_t>(1, activeItemCount());
            default:
                return 0;
        }
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            auto cell = cv.dequeueReusableCell<LibrarySummaryCardCell>(kSummaryCellId, indexPath);
            cell->configure(totalPlaylists_, totalLiked_, totalArtists_, totalDownloads_);
            return cell;
        }
        if (indexPath.section == 1) {
            auto cell = cv.dequeueReusableCell<ActionTileCell>(ActionTileCell::kReuseIdentifier, indexPath);
            switch (indexPath.item) {
                case 0:
                    cell->configure(IconName::PlusCircleFill, "Create Playlist", "New collection", false);
                    break;
                case 1:
                    cell->configure(IconName::Sparkles, "Vibe Mix", "AI mood playlist", false);
                    break;
                case 2:
                    cell->configure(IconName::SquareAndArrowUp, "Spotify Import", "From link or text", false);
                    break;
                case 3:
                default:
                    cell->configure(IconName::PlayCircleFill, "YouTube Music", "Sync liked & lists", false);
                    break;
            }
            return cell;
        }
        if (indexPath.section == 2) {
            static constexpr std::array<LibraryTab, 6> kTabs = {
                LibraryTab::Playlists, LibraryTab::LikedSongs, LibraryTab::Artists,
                LibraryTab::Downloads, LibraryTab::History,    LibraryTab::Albums,
            };
            const auto tab = kTabs[std::min<size_t>(indexPath.item, 5)];
            const std::array<size_t, 6> counts = {
                totalPlaylists_, totalLiked_, totalArtists_, totalDownloads_, totalHistory_, totalAlbums_,
            };
            auto cell = cv.dequeueReusableCell<FilterPillCell>(kFilterPillCellId, indexPath);
            cell->configure(makeCountLabel(tabTitle(tab), counts[indexPath.item]), owner_.activeTab_ == tab);
            return cell;
        }

        if (isActiveEmpty()) {
            auto empty = cv.dequeueReusableCell<LibraryEmptyCell>(kEmptyCellId, indexPath);
            const bool filtering = !owner_.filterText_.empty();
            if (filtering) {
                empty->configure(
                    IconName::MagnifyingGlass,
                    "No Matches",
                    "Try a different filter keyword."
                );
            } else {
                switch (owner_.activeTab_) {
                    case LibraryTab::Playlists:
                        empty->configure(
                            IconName::MusicNoteList, "No Playlists Yet",
                            "Create a playlist or import from Spotify or YouTube Music."
                        );
                        break;
                    case LibraryTab::LikedSongs:
                        empty->configure(
                            IconName::Heart, "No Liked Songs",
                            "Tap the heart on any song to save it here."
                        );
                        break;
                    case LibraryTab::Artists:
                        empty->configure(
                            IconName::MusicMic, "No Followed Artists",
                            "Follow artists to see them in your library."
                        );
                        break;
                    case LibraryTab::Downloads:
                        empty->configure(
                            IconName::ArrowDownCircle, "No Downloads",
                            "Download tracks for offline listening."
                        );
                        break;
                    case LibraryTab::History:
                        empty->configure(
                            IconName::Clock, "No Listening History",
                            "Tracks you play will appear here."
                        );
                        break;
                    case LibraryTab::Albums:
                        empty->configure(
                            IconName::OpticalDisc, "No Saved Albums",
                            "Albums you play or save appear here."
                        );
                        break;
                }
            }
            return empty;
        }

        switch (owner_.activeTab_) {
            case LibraryTab::Playlists: {
                auto cell = cv.dequeueReusableCell<PlaylistRowCell>(kPlaylistRowCellId, indexPath);
                cell->configure(playlists_[indexPath.item]);
                return cell;
            }
            case LibraryTab::LikedSongs: {
                const auto &track = likedSongs_[indexPath.item];
                auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
                SongRowCell::Callbacks cb;
                cb.onLikeTap = [id = track.id] { JsBridge::shared().toggleLike(id); };
                cb.onMoreTap = [this, track] {
                    presentTrackActionSheet(owner_, track, owner_.menuHandlers(), false);
                };
                cell->configure(
                    track,
                    !currentTrackId_.empty() && track.id == currentTrackId_,
                    std::nullopt,
                    true,
                    true,
                    true,
                    std::move(cb)
                );
                cell->setShowSeparator(indexPath.item + 1 < likedSongs_.size());
                return cell;
            }
            case LibraryTab::Artists: {
                auto cell = cv.dequeueReusableCell<ArtistRowCell>(kArtistRowCellId, indexPath);
                cell->configure(artists_[indexPath.item]);
                return cell;
            }
            case LibraryTab::Downloads: {
                const auto &item = downloads_[indexPath.item];
                auto cell = cv.dequeueReusableCell<DownloadRowCell>(kDownloadRowCellId, indexPath);
                cell->configure(
                    item,
                    !currentTrackId_.empty() && item.track.id == currentTrackId_,
                    [id = item.trackId] { JsBridge::shared().cancelDownload(id); }
                );
                return cell;
            }
            case LibraryTab::History: {
                const auto &track = history_[indexPath.item];
                auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
                SongRowCell::Callbacks cb;
                cb.onLikeTap = [id = track.id] { JsBridge::shared().toggleLike(id); };
                cb.onMoreTap = [this, track] {
                    presentTrackActionSheet(owner_, track, owner_.menuHandlers(), false);
                };
                cell->configure(
                    track,
                    !currentTrackId_.empty() && track.id == currentTrackId_,
                    std::nullopt,
                    true,
                    true,
                    true,
                    std::move(cb)
                );
                cell->setShowSeparator(indexPath.item + 1 < history_.size());
                return cell;
            }
            case LibraryTab::Albums: {
                auto cell = cv.dequeueReusableCell<ArtworkCell>(ArtworkCell::kReuseIdentifier, indexPath);
                cell->configure(albums_[indexPath.item]);
                return cell;
            }
        }
        return cv.dequeueReusableCell<LibraryEmptyCell>(kEmptyCellId, indexPath);
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind != SectionHeaderView::kElementKind) {
            return nullptr;
        }
        auto view = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (!view) {
            return nullptr;
        }
        if (indexPath.section == 3) {
            std::string subtitle;
            std::string actionTitle;
            std::function<void()> onAction;
            if (owner_.activeTab_ == LibraryTab::Downloads) {
                if (!downloadUsageText_.empty() && !downloadQuotaText_.empty()) {
                    subtitle = downloadUsageText_ + " / " + downloadQuotaText_;
                } else if (!downloadUsageText_.empty()) {
                    subtitle = downloadUsageText_;
                }
                if (totalDownloads_ > 0) {
                    actionTitle = "Clear All";
                    onAction = [this] { confirmClearDownloads(); };
                }
            } else if (owner_.activeTab_ == LibraryTab::History && totalHistory_ > 0) {
                actionTitle = "Clear";
                onAction = [this] { confirmClearHistory(); };
            }
            view->configure(tabTitle(owner_.activeTab_), subtitle, actionTitle, std::move(onAction));
        } else {
            view->configure("");
        }
        return view;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            return false;
        }
        if (indexPath.section == 3 && isActiveEmpty()) {
            return false;
        }
        return true;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 1) {
            switch (indexPath.item) {
                case 0:
                    if (owner_.handlers_.onOpenCreatePlaylist) {
                        owner_.handlers_.onOpenCreatePlaylist();
                    }
                    break;
                case 1:
                    if (owner_.handlers_.onOpenVibeMix) {
                        owner_.handlers_.onOpenVibeMix();
                    }
                    break;
                case 2:
                    if (owner_.handlers_.onOpenSpotifyImport) {
                        owner_.handlers_.onOpenSpotifyImport();
                    }
                    break;
                case 3:
                    if (owner_.handlers_.onOpenYouTubeMusicImport) {
                        owner_.handlers_.onOpenYouTubeMusicImport();
                    }
                    break;
                default:
                    break;
            }
            return;
        }
        if (indexPath.section == 2) {
            static constexpr std::array<LibraryTab, 6> kTabs = {
                LibraryTab::Playlists, LibraryTab::LikedSongs, LibraryTab::Artists,
                LibraryTab::Downloads, LibraryTab::History,    LibraryTab::Albums,
            };
            if (indexPath.item < kTabs.size()) {
                JsBridge::shared().triggerHaptic("select");
                owner_.selectTab(kTabs[indexPath.item]);
            }
            return;
        }
        if (indexPath.section == 3 && !isActiveEmpty()) {
            switch (owner_.activeTab_) {
                case LibraryTab::Playlists:
                    if (indexPath.item < playlists_.size() && owner_.handlers_.onOpenPlaylist) {
                        owner_.handlers_.onOpenPlaylist(playlists_[indexPath.item].name);
                    }
                    break;
                case LibraryTab::LikedSongs:
                    if (indexPath.item < likedSongs_.size()) {
                        JsBridge::shared().playTrack(likedSongs_[indexPath.item]);
                    }
                    break;
                case LibraryTab::Artists:
                    if (indexPath.item < artists_.size() && owner_.handlers_.onOpenArtist) {
                        const auto &a = artists_[indexPath.item];
                        owner_.handlers_.onOpenArtist(a.id, a.name);
                    }
                    break;
                case LibraryTab::Downloads:
                    if (indexPath.item < downloads_.size()) {
                        JsBridge::shared().playTrack(downloads_[indexPath.item].track);
                    }
                    break;
                case LibraryTab::History:
                    if (indexPath.item < history_.size()) {
                        JsBridge::shared().playTrack(history_[indexPath.item]);
                    }
                    break;
                case LibraryTab::Albums:
                    if (indexPath.item < albums_.size() && owner_.handlers_.onOpenAlbum) {
                        owner_.handlers_.onOpenAlbum(albums_[indexPath.item].id);
                    }
                    break;
            }
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &indexPaths, ipr::Point
    ) override {
        if (indexPaths.empty() || indexPaths.front().section != 3 || isActiveEmpty()) {
            return nullptr;
        }
        const size_t item = indexPaths.front().item;
        const auto handlers = owner_.menuHandlers();
        switch (owner_.activeTab_) {
            case LibraryTab::Playlists:
                if (item < playlists_.size()) {
                    return ContextMenus::buildPlaylistConfiguration(playlists_[item], handlers);
                }
                break;
            case LibraryTab::LikedSongs:
                if (item < likedSongs_.size()) {
                    return ContextMenus::buildSongConfiguration(likedSongs_[item], handlers);
                }
                break;
            case LibraryTab::Downloads:
                if (item < downloads_.size()) {
                    return ContextMenus::buildSongConfiguration(downloads_[item].track, handlers);
                }
                break;
            case LibraryTab::History:
                if (item < history_.size()) {
                    return ContextMenus::buildSongConfiguration(history_[item], handlers);
                }
                break;
            case LibraryTab::Albums:
                if (item < albums_.size()) {
                    return ContextMenus::buildAlbumConfiguration(albums_[item], handlers);
                }
                break;
            case LibraryTab::Artists:
                break;
        }
        return nullptr;
    }

    std::shared_ptr<uiui::CollectionLayoutSection>
    makeSection(size_t section) const {
        using Dim = uiui::CollectionLayoutDimension;
        if (section == 0) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(78.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::absolute(78.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setContentInsets({8.0, kHorizontalInset, 10.0, kHorizontalInset});
            return sec;
        }
        if (section == 1) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(0.5), Dim::fractionalHeight(1.0)});
            auto rowGroup = uiui::CollectionLayoutGroup::horizontal(
                {Dim::fractionalWidth(1.0), Dim::absolute(90.0)}, item, 2
            );
            rowGroup->setInterItemSpacing(uiui::CollectionLayoutSpacing::fixed(10.0));
            auto sec = uiui::CollectionLayoutSection::make(rowGroup);
            sec->setInterGroupSpacing(10.0);
            sec->setContentInsets({2.0, kHorizontalInset, 12.0, kHorizontalInset});
            return sec;
        }
        if (section == 2) {
            auto item = uiui::CollectionLayoutItem::make({Dim::estimated(112.0), Dim::absolute(34.0)});
            auto group = uiui::CollectionLayoutGroup::horizontal(
                {Dim::estimated(112.0), Dim::absolute(34.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setOrthogonalScrollingBehavior(
                uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::Continuous
            );
            sec->setInterGroupSpacing(8.0);
            sec->setContentInsets({4.0, kHorizontalInset, 8.0, kHorizontalInset});
            return sec;
        }

        // Section 3: Active tab content
        const double headerH = (owner_.activeTab_ == LibraryTab::Downloads) ? 60.0 : 44.0;
        auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
            {Dim::fractionalWidth(1.0), Dim::absolute(headerH)},
            SectionHeaderView::kElementKind,
            uiui::RectAlignment::Top
        );
        if (isActiveEmpty()) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(148.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::absolute(148.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setContentInsets({6.0, kHorizontalInset, 16.0, kHorizontalInset});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        if (owner_.activeTab_ == LibraryTab::Albums) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(0.5), Dim::estimated(216.0)});
            auto rowGroup = uiui::CollectionLayoutGroup::horizontal(
                {Dim::fractionalWidth(1.0), Dim::estimated(216.0)}, item, 2
            );
            rowGroup->setInterItemSpacing(uiui::CollectionLayoutSpacing::fixed(12.0));
            auto sec = uiui::CollectionLayoutSection::make(rowGroup);
            sec->setInterGroupSpacing(12.0);
            sec->setContentInsets({6.0, kHorizontalInset, 16.0, kHorizontalInset});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        if (owner_.activeTab_ == LibraryTab::LikedSongs || owner_.activeTab_ == LibraryTab::History) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(60.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::absolute(60.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setInterGroupSpacing(2.0);
            sec->setContentInsets({4.0, 0.0, 16.0, 0.0});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        const double rowH = (owner_.activeTab_ == LibraryTab::Playlists) ? 68.0 : 64.0;
        auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(rowH)});
        auto group = uiui::CollectionLayoutGroup::vertical(
            {Dim::fractionalWidth(1.0), Dim::absolute(rowH)}, {item}
        );
        auto sec = uiui::CollectionLayoutSection::make(group);
        sec->setInterGroupSpacing(8.0);
        sec->setContentInsets({6.0, kHorizontalInset, 16.0, kHorizontalInset});
        sec->setBoundarySupplementaryItems({header});
        return sec;
    }

    private:
    void confirmClearDownloads() {
        auto alert = uiui::AlertController::create(
            "Clear All Downloads?",
            "This removes all offline tracks stored on this device.",
            uiui::AlertController::Style::Alert
        );
        alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
        alert->addAction(uiui::AlertAction::create(
            "Clear Downloads", uiui::AlertAction::Style::Destructive,
            [](uiui::AlertAction &) { JsBridge::shared().clearDownloads(); }
        ));
        owner_.present(alert, true);
    }

    void confirmClearHistory() {
        auto alert = uiui::AlertController::create(
            "Clear Listening History?",
            "This clears your recently played tracks from history.",
            uiui::AlertController::Style::Alert
        );
        alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
        alert->addAction(uiui::AlertAction::create(
            "Clear History", uiui::AlertAction::Style::Destructive,
            [](uiui::AlertAction &) { JsBridge::shared().clearHistory(); }
        ));
        owner_.present(alert, true);
    }

    LibraryViewController &owner_;
    std::vector<PlaylistSummary> playlists_;
    std::vector<Track> likedSongs_;
    std::vector<ArtistSummary> artists_;
    std::vector<DownloadItem> downloads_;
    std::vector<Track> history_;
    std::vector<AlbumSummary> albums_;
    size_t totalPlaylists_ = 0;
    size_t totalLiked_ = 0;
    size_t totalArtists_ = 0;
    size_t totalDownloads_ = 0;
    size_t totalHistory_ = 0;
    size_t totalAlbums_ = 0;
    std::string downloadUsageText_;
    std::string downloadQuotaText_;
    std::string currentTrackId_;
};

// ============================================================================
// LibraryViewController Implementation
// ============================================================================
LibraryViewController::LibraryViewController() {
    setTitle("Library");
}

LibraryViewController::~LibraryViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
    InputOverlayManager::shared().unregisterField(InputFieldId::LibraryFilter);
}

void LibraryViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void LibraryViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    setupNavigationBar();

    adapter_ = std::make_shared<Adapter>(*this);
    std::weak_ptr<LibraryViewController> weakSelf =
        std::static_pointer_cast<LibraryViewController>(shared_from_this());

    auto layout = std::make_shared<uiui::CollectionViewCompositionalLayout>(
        [weakSelf](size_t section, const uiui::CollectionLayoutEnvironment &)
            -> std::shared_ptr<uiui::CollectionLayoutSection> {
            if (auto self = weakSelf.lock(); self && self->adapter_) {
                return self->adapter_->makeSection(section);
            }
            return nullptr;
        }
    );

    collectionView_ = std::make_shared<uiui::CollectionView>(layout);
    collectionView_->setAlwaysBounceVertical(true);
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    collectionView_->registerCellClass<LibrarySummaryCardCell>(kSummaryCellId);
    collectionView_->registerCellClass<ActionTileCell>(ActionTileCell::kReuseIdentifier);
    collectionView_->registerCellClass<FilterPillCell>(kFilterPillCellId);
    collectionView_->registerCellClass<PlaylistRowCell>(kPlaylistRowCellId);
    collectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    collectionView_->registerCellClass<ArtistRowCell>(kArtistRowCellId);
    collectionView_->registerCellClass<DownloadRowCell>(kDownloadRowCellId);
    collectionView_->registerCellClass<ArtworkCell>(ArtworkCell::kReuseIdentifier);
    collectionView_->registerCellClass<LibraryEmptyCell>(kEmptyCellId);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    // Optional glass filter bar anchored under the navigation bar.
    filterPill_ = std::make_shared<uiui::VisualEffectView>(
        uiui::GlassEffect::effectWithStyle(uiui::GlassEffectStyle::Regular)
    );
    filterPill_->setContinuousCornerRadius(kFilterPillHeight * 0.5);
    filterPill_->setHidden(true);
    view()->addSubview(filterPill_);

    auto searchIcon = std::make_shared<uiui::ImageView>(
        systemIcon(IconName::MagnifyingGlass, 16.0, uiui::ImageSymbolWeight::Medium)
    );
    searchIcon->setContentGravity(ipr::ContentGravity::Center);
    searchIcon->setTintColor(uiui::Color::secondaryLabel());
    searchIcon->setFrame({12.0, 10.0, 20.0, 20.0});
    filterPill_->contentView()->addSubview(searchIcon);

    filterAnchor_ = std::make_shared<uiui::View>();
    filterAnchor_->setBackgroundColor(uiui::Color::clear());
    filterPill_->contentView()->addSubview(filterAnchor_);

    clearFilterButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
    clearFilterButton_->setImage(systemIcon(IconName::XmarkCircleFill, 17.0));
    clearFilterButton_->setAction([weakSelf](const std::shared_ptr<uiui::Control> &) {
        if (auto self = weakSelf.lock()) {
            self->filterText_.clear();
            InputOverlayManager::shared().setValue(InputFieldId::LibraryFilter, "");
            self->syncFilterOverlay(false);
            if (self->adapter_) {
                self->adapter_->rebuildFilteredData(AppState::shared());
                self->collectionView_->reloadData();
            }
            self->view()->setNeedsLayout();
        }
    });
    filterPill_->contentView()->addSubview(clearFilterButton_);

    InputCallbacks inputCb;
    inputCb.onChange = [weakSelf](std::string_view text) {
        if (auto self = weakSelf.lock(); self && self->adapter_) {
            self->filterText_ = std::string(text);
            self->adapter_->rebuildFilteredData(AppState::shared());
            self->collectionView_->reloadData();
        }
    };
    inputCb.onSubmit = [weakSelf](std::string_view text) {
        if (auto self = weakSelf.lock()) {
            self->filterText_ = std::string(text);
            InputOverlayManager::shared().setFocused(InputFieldId::LibraryFilter, false);
        }
    };
    inputCb.onCancel = [weakSelf] {
        if (auto self = weakSelf.lock()) {
            self->filterText_.clear();
            self->syncFilterOverlay(false);
            if (self->adapter_) {
                self->adapter_->rebuildFilteredData(AppState::shared());
                self->collectionView_->reloadData();
            }
            self->view()->setNeedsLayout();
        }
    };
    InputOverlayManager::shared().registerField(InputFieldId::LibraryFilter, InputKind::Search, std::move(inputCb));

    activeTab_ = AppState::shared().library.activeTab;
    adapter_->rebuildFilteredData(AppState::shared());
    collectionView_->reloadData();

    const StateDirty mask =
        StateDirty::Library | StateDirty::Downloads | StateDirty::Playback | StateDirty::Environment;
    stateSub_ = AppState::shared().subscribe(mask, [weakSelf](const AppState &state, StateDirty dirty) {
        if (auto self = weakSelf.lock()) {
            self->applyState(state, dirty);
        }
    });

    updateColors();
}

void LibraryViewController::setupNavigationBar() {
    auto nav = navigationItem();
    nav->setTitle("Library");
    nav->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Automatic);

    std::weak_ptr<LibraryViewController> weakSelf =
        std::static_pointer_cast<LibraryViewController>(shared_from_this());

    auto filterItem = std::make_shared<uiui::BarButtonItem>();
    filterItem->setIdentifier("library.filter");
    filterItem->setImage(systemIcon(IconName::MagnifyingGlass, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large));
    filterItem->setAction([weakSelf] {
        if (auto self = weakSelf.lock()) {
            const bool nextVisible = self->filterPill_ ? self->filterPill_->isHidden() : true;
            if (!nextVisible && !self->filterText_.empty()) {
                self->filterText_.clear();
                AppState::shared().library.filterQuery.clear();
                InputOverlayManager::shared().setValue(InputFieldId::LibraryFilter, "");
                if (self->adapter_ && self->collectionView_) {
                    self->adapter_->rebuildFilteredData(AppState::shared());
                    self->collectionView_->reloadData();
                }
            }
            self->syncFilterOverlay(nextVisible);
            if (nextVisible) {
                InputOverlayManager::shared().setFocused(InputFieldId::LibraryFilter, true);
            }
            self->view()->setNeedsLayout();
        }
    });

    addButtonItem_ = std::make_shared<uiui::BarButtonItem>();
    addButtonItem_->setIdentifier("library.addPlaylist");
    addButtonItem_->setImage(systemIcon(IconName::Plus, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large));
    addButtonItem_->setAction([weakSelf] {
        if (auto self = weakSelf.lock(); self && self->handlers_.onOpenCreatePlaylist) {
            self->handlers_.onOpenCreatePlaylist();
        }
    });

    nav->setRightBarButtonItems({filterItem, addButtonItem_});
}

void LibraryViewController::selectTab(LibraryTab tab) {
    activeTab_ = tab;
    AppState::shared().library.activeTab = tab;
    if (adapter_ && collectionView_) {
        adapter_->rebuildFilteredData(AppState::shared());
        collectionView_->reloadData();
    }
}

void LibraryViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
    viewVisible_ = true;
    if (adapter_ && collectionView_) {
        adapter_->rebuildFilteredData(AppState::shared());
        collectionView_->reloadData();
    }
    if (filterPill_ && !filterPill_->isHidden()) {
        syncFilterOverlay(true);
    }
}

void LibraryViewController::viewWillDisappear(bool animated) {
    uiui::ViewController::viewWillDisappear(animated);
    viewVisible_ = false;
    InputOverlayManager::shared().setVisible(InputFieldId::LibraryFilter, false);
}

void LibraryViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    const auto bounds = view()->bounds();
    const auto safe = view()->safeAreaInsets();

    if (collectionView_) {
        collectionView_->setFrame(bounds);
    }

    const bool showFilter = filterPill_ && !filterPill_->isHidden();
    if (showFilter) {
        const double pillY = safe.top + kFilterBarTopGap;
        const double pillW = std::max(0.0, bounds.size.width - kHorizontalInset * 2.0);
        filterPill_->setFrame({kHorizontalInset, pillY, pillW, kFilterPillHeight});
        if (filterAnchor_) {
            filterAnchor_->setFrame({36.0, 0.0, std::max(0.0, pillW - 76.0), kFilterPillHeight});
        }
        if (clearFilterButton_) {
            clearFilterButton_->setFrame({std::max(0.0, pillW - 36.0), 2.0, 32.0, 36.0});
        }
        if (viewVisible_) {
            InputOverlayManager::shared().syncField(
                InputFieldId::LibraryFilter, filterAnchor_, "Filter library…", filterText_, true, false, 16.0
            );
        }
    }

    if (collectionView_) {
        auto inset = collectionView_->contentInset();
        inset.top_ = showFilter ? (kFilterBarTopGap + kFilterPillHeight + kFilterBarBottomGap) : 0.0;
        const auto &env = AppState::shared().env;
        const double desiredBottom = env.safeBottomPt + kTabBarHeight + 16.0 +
                                     (AppState::shared().playback.hasTrack ? (kMiniPlayerHeight + kMiniPlayerGap) : 0.0);
        inset.bottom_ = std::max(16.0, desiredBottom - collectionView_->safeAreaInsets().bottom);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
}

void LibraryViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void LibraryViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void LibraryViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
    if (clearFilterButton_) {
        clearFilterButton_->setTintColor(uiui::Color::tertiaryLabel());
    }
}

void LibraryViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Library) || hasDirty(dirty, StateDirty::Downloads) ||
        hasDirty(dirty, StateDirty::Playback)) {
        adapter_->rebuildFilteredData(state);
        collectionView_->reloadData();
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback)) {
        view()->setNeedsLayout();
    }
}

void LibraryViewController::syncFilterOverlay(bool visible) {
    if (filterPill_) {
        filterPill_->setHidden(!visible);
    }
    if (visible && viewVisible_ && filterAnchor_) {
        InputOverlayManager::shared().syncField(
            InputFieldId::LibraryFilter, filterAnchor_, "Filter library…", filterText_, true, false, 16.0
        );
    } else {
        InputOverlayManager::shared().setVisible(InputFieldId::LibraryFilter, false);
    }
}

ContextMenuHandlers LibraryViewController::menuHandlers() const {
    ContextMenuHandlers m;
    m.onOpenPlaylistSelector = handlers_.onOpenPlaylistSelector;
    m.onGoToAlbum = handlers_.onOpenAlbum;
    m.onGoToArtist = handlers_.onOpenArtist;
    m.onReportAiIssue = handlers_.onReportAiIssue;
    m.onEditPlaylist = handlers_.onOpenEditPlaylist;
    m.onConfirmDeletePlaylist = handlers_.onConfirmDeletePlaylist;
    return m;
}

} // namespace dtunes::ui

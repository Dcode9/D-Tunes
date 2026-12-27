#include "views/DetailViewControllers.h"

#include "UiUi/Controllers/AlertController/AlertController.h"
#include "UiUi/Controllers/NavigationController/NavigationController.h"
#include "UiUi/Controllers/Presentation/SheetPresentationController.h"
#include "UiUi/Menus/Action/Action.h"
#include "UiUi/Menus/Menu/Menu.h"
#include "UiUi/Views/Button/Button.h"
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
#include "UiUi/Views/ProgressView/ProgressView.h"
#include "components/ArtworkCell.h"
#include "components/SectionHeaderView.h"
#include "components/SongRowCell.h"
#include "core/Icons.h"
#include "core/ImageLoader.h"
#include "core/JsBridge.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace dtunes::ui {

namespace {

constexpr double kHorizontalInset = 16.0;
constexpr double kTabBarHeight = 62.0;
constexpr double kMiniPlayerHeight = 54.0;
constexpr double kMiniPlayerGap = 8.0;

constexpr const char *kHeroCellId = "dtunes.detail.hero";
constexpr const char *kEmptyCellId = "dtunes.detail.empty";
constexpr const char *kStatMetricCellId = "dtunes.stats.metric";
constexpr const char *kTopArtistCellId = "dtunes.stats.topArtist";
constexpr const char *kDailyLogCellId = "dtunes.stats.dailyLog";
constexpr const char *kReviewCardCellId = "dtunes.reviews.card";

std::string formatMinutesLabel(int64_t totalMinutes) {
    if (totalMinutes <= 0) {
        return "0m";
    }
    const int64_t hours = totalMinutes / 60;
    const int64_t mins = totalMinutes % 60;
    if (hours > 0) {
        return std::to_string(hours) + "h " + std::to_string(mins) + "m";
    }
    return std::to_string(mins) + "m";
}

double computeExtraBottomInset(const std::shared_ptr<uiui::CollectionView> &cv) {
    const auto &env = AppState::shared().env;
    const double desired = env.safeBottomPt + kTabBarHeight + 16.0 +
                           (AppState::shared().playback.hasTrack ? (kMiniPlayerHeight + kMiniPlayerGap) : 0.0);
    return std::max(24.0, desired - (cv ? cv->safeAreaInsets().bottom : 0.0));
}

bool isSystemPlaylistName(std::string_view name) {
    return name == "Liked Songs" || name == "Liked Music" || name == "YouTube Music Liked";
}

ContextMenuHandlers makeMenuHandlers(
    const DetailHandlers &handlers,
    std::string playlistName = {},
    bool includeRemove = false
) {
    ContextMenuHandlers m;
    m.onOpenPlaylistSelector = handlers.onOpenPlaylistSelector;
    m.onGoToAlbum = handlers.onOpenAlbum;
    m.onGoToArtist = handlers.onOpenArtist;
    m.onReportAiIssue = handlers.onReportAiIssue;
    m.onEditPlaylist = handlers.onEditPlaylist;
    m.onConfirmDeletePlaylist = handlers.onConfirmDeletePlaylist;
    if (includeRemove && !playlistName.empty()) {
        m.onRemoveFromCurrentPlaylist = [playlistName = std::move(playlistName)](const Track &track) {
            JsBridge::shared().removeSongFromPlaylist(playlistName, track.id);
        };
    }
    return m;
}

// ============================================================================
// Lightweight Action Sheet for Song "..." buttons
// ============================================================================
struct DetailSheetAction {
    std::string title;
    std::string iconName;
    bool destructive = false;
    std::function<void()> handler;
};

class DetailActionSheet final : public uiui::ViewController,
                                public uiui::CollectionViewDataSource,
                                public uiui::CollectionViewDelegate {
    public:
    DetailActionSheet(std::string heading, std::vector<DetailSheetAction> actions)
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
        auto cell = cv.dequeueReusableCell<uiui::CollectionViewListCell>("dtunes.detail.sheetRow", indexPath);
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
            auto h = std::dynamic_pointer_cast<uiui::CollectionViewListCell>(
                cv.dequeueReusableSupplementaryView(kind, "dtunes.detail.sheetHeader", indexPath)
            );
            if (h) {
                auto cfg = h->defaultContentConfiguration();
                cfg.text = heading_;
                h->setContentConfiguration(std::make_shared<uiui::ListContentConfiguration>(cfg));
            }
            return h;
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
        uiui::CollectionLayoutListConfiguration cfg(uiui::CollectionLayoutListAppearance::InsetGrouped);
        cfg.headerMode = uiui::CollectionLayoutListHeaderMode::Supplementary;
        collectionView_ =
            std::make_shared<uiui::CollectionView>(uiui::CollectionViewCompositionalLayout::list(cfg));
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
        collectionView_->registerCellClass<uiui::CollectionViewListCell>("dtunes.detail.sheetRow");
        collectionView_->registerSupplementaryViewClass<uiui::CollectionViewListCell>(
            uiui::CollectionElementKindSectionHeader, "dtunes.detail.sheetHeader"
        );
        auto self = std::static_pointer_cast<DetailActionSheet>(shared_from_this());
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
    std::vector<DetailSheetAction> actions_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
};

void presentDetailTrackSheet(
    uiui::ViewController &owner,
    const Track &track,
    const DetailHandlers &handlers,
    const std::string &playlistName,
    bool includeRemoveFromPlaylist
) {
    std::vector<DetailSheetAction> rows;
    rows.push_back({"Play Next", std::string(IconName::PlayFill), false, [track] {
                        JsBridge::shared().addNext(track);
                    }});
    rows.push_back({"Add to Queue", std::string(IconName::ListBullet), false, [track] {
                        JsBridge::shared().addToQueue(track);
                    }});
    rows.push_back({track.liked ? "Unlike Song" : "Like Song",
                    std::string(track.liked ? IconName::HeartFill : IconName::Heart),
                    false,
                    [id = track.id] { JsBridge::shared().toggleLike(id); }});
    if (handlers.onOpenPlaylistSelector) {
        rows.push_back({"Add to Playlist…", std::string(IconName::PlusCircle), false,
                        [track, fn = handlers.onOpenPlaylistSelector] { fn(track); }});
    }
    if (!track.albumId.empty() && handlers.onOpenAlbum) {
        rows.push_back({"Go to Album", std::string(IconName::OpticalDisc), false,
                        [id = track.albumId, fn = handlers.onOpenAlbum] { fn(id); }});
    }
    if ((!track.artistId.empty() || !track.artist.empty()) && handlers.onOpenArtist) {
        rows.push_back({"Go to Artist", std::string(IconName::MusicMic), false,
                        [id = track.artistId, name = track.artist, fn = handlers.onOpenArtist] {
                            fn(id, name);
                        }});
    }
    rows.push_back({track.downloaded ? "Remove Download" : "Download Offline",
                    std::string(track.downloaded ? IconName::Trash : IconName::ArrowDownCircle),
                    track.downloaded,
                    [track] { JsBridge::shared().toggleOfflineDownload(track); }});
    if (includeRemoveFromPlaylist && !playlistName.empty()) {
        rows.push_back({"Remove from Playlist", std::string(IconName::MinusCircleFill), true,
                        [playlistName, id = track.id] {
                            JsBridge::shared().removeSongFromPlaylist(playlistName, id);
                        }});
    }
    auto sheet = std::make_shared<DetailActionSheet>(track.title, std::move(rows));
    owner.present(sheet, true);
}

void confirmDeletePlaylistAlert(
    uiui::ViewController &owner,
    const PlaylistSummary &playlist,
    const DetailHandlers &handlers
) {
    if (handlers.onConfirmDeletePlaylist) {
        handlers.onConfirmDeletePlaylist(playlist);
        return;
    }
    auto alert = uiui::AlertController::create(
        "Delete \"" + playlist.name + "\"?",
        "This playlist will be permanently deleted from your library.",
        uiui::AlertController::Style::Alert
    );
    alert->addAction(uiui::AlertAction::create("Cancel", uiui::AlertAction::Style::Cancel));
    std::weak_ptr<uiui::ViewController> weakOwner =
        std::static_pointer_cast<uiui::ViewController>(owner.shared_from_this());
    alert->addAction(uiui::AlertAction::create(
        "Delete", uiui::AlertAction::Style::Destructive,
        [name = playlist.name, weakOwner](uiui::AlertAction &) {
            JsBridge::shared().deletePlaylist(name);
            if (auto vc = weakOwner.lock(); vc && vc->navigationController()) {
                vc->navigationController()->popViewController(true);
            }
        }
    ));
    owner.present(alert, true);
}

// ============================================================================
// Reusable Hero Cell (Playlist, Album, Artist)
// ============================================================================
struct HeroConfig {
    std::string imageUrl;
    std::string_view fallbackIcon = IconName::MusicNote;
    bool circularArt = false;
    std::string title;
    std::string subtitle;
    std::string meta;

    std::string primaryTitle = "Play All";
    std::string_view primaryIcon = IconName::PlayFill;
    std::function<void()> onPrimary;

    std::string secondary1Title;
    std::string_view secondary1Icon;
    bool secondary1Tinted = true;
    std::function<void()> onSecondary1;

    std::string secondary2Title;
    std::string_view secondary2Icon;
    std::function<void()> onSecondary2;

    std::vector<DetailSheetAction> extraButtons;
};

class DetailHeroCell final : public uiui::CollectionViewCell {
    public:
    DetailHeroCell() = default;

    void configure(const HeroConfig &cfg) {
        ensureSubviews();
        circular_ = cfg.circularArt;
        titleLabel_->setText(cfg.title);
        subtitleLabel_->setText(cfg.subtitle);
        subtitleLabel_->setHidden(cfg.subtitle.empty());
        metaLabel_->setText(cfg.meta);
        metaLabel_->setHidden(cfg.meta.empty());

        placeholder_->setImage(systemIcon(cfg.fallbackIcon, 44.0, uiui::ImageSymbolWeight::Regular));
        loadArt(cfg.imageUrl);

        onPrimary_ = cfg.onPrimary;
        {
            uiui::ButtonConfiguration bc;
            bc.style = uiui::ButtonConfiguration::Style::Filled;
            bc.title = cfg.primaryTitle;
            bc.image = systemIcon(cfg.primaryIcon, 15.0, uiui::ImageSymbolWeight::Semibold);
            bc.imagePadding = 6.0;
            bc.cornerRadius = 12.0;
            bc.fontSize = 15.0;
            bc.contentInsets = {10.0, 14.0, 10.0, 14.0};
            primaryButton_->setConfiguration(bc);
        }

        onSecondary1_ = cfg.onSecondary1;
        hasSec1_ = !cfg.secondary1Title.empty();
        secondary1_->setHidden(!hasSec1_);
        if (hasSec1_) {
            uiui::ButtonConfiguration bc;
            bc.style = cfg.secondary1Tinted ? uiui::ButtonConfiguration::Style::Tinted
                                            : uiui::ButtonConfiguration::Style::Gray;
            bc.title = cfg.secondary1Title;
            if (!cfg.secondary1Icon.empty()) {
                bc.image = systemIcon(cfg.secondary1Icon, 15.0, uiui::ImageSymbolWeight::Medium);
                bc.imagePadding = 6.0;
            }
            bc.cornerRadius = 12.0;
            bc.fontSize = 15.0;
            bc.contentInsets = {10.0, 12.0, 10.0, 12.0};
            secondary1_->setConfiguration(bc);
        }

        onSecondary2_ = cfg.onSecondary2;
        hasSec2_ = !cfg.secondary2Title.empty();
        secondary2_->setHidden(!hasSec2_);
        if (hasSec2_) {
            uiui::ButtonConfiguration bc;
            bc.style = uiui::ButtonConfiguration::Style::Gray;
            bc.title = cfg.secondary2Title;
            if (!cfg.secondary2Icon.empty()) {
                bc.image = systemIcon(cfg.secondary2Icon, 15.0, uiui::ImageSymbolWeight::Medium);
                bc.imagePadding = 6.0;
            }
            bc.cornerRadius = 12.0;
            bc.fontSize = 15.0;
            bc.contentInsets = {10.0, 12.0, 10.0, 12.0};
            secondary2_->setConfiguration(bc);
        }

        for (auto &btn : extraButtons_) {
            btn->removeFromSuperview();
        }
        extraButtons_.clear();
        extraActions_ = cfg.extraButtons;
        for (size_t i = 0; i < extraActions_.size(); ++i) {
            auto btn = std::make_shared<uiui::Button>(uiui::ButtonType::System);
            uiui::ButtonConfiguration bc;
            bc.style = uiui::ButtonConfiguration::Style::Gray;
            bc.title = extraActions_[i].title;
            if (!extraActions_[i].iconName.empty()) {
                bc.image = systemIcon(extraActions_[i].iconName, 14.0);
                bc.imagePadding = 4.0;
            }
            if (extraActions_[i].destructive) {
                bc.foregroundColor = uiui::Color::systemRed();
            }
            bc.cornerRadius = 10.0;
            bc.fontSize = 13.0;
            bc.contentInsets = {7.0, 10.0, 7.0, 10.0};
            btn->setConfiguration(bc);
            btn->setAction([this, i](const std::shared_ptr<uiui::Control> &) {
                if (i < extraActions_.size() && extraActions_[i].handler) {
                    extraActions_[i].handler();
                }
            });
            contentView()->addSubview(btn);
            extraButtons_.push_back(btn);
        }

        updateColors();
        setNeedsLayout();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const double width = std::isfinite(size.width) && size.width > 0 ? size.width : 360.0;
        if (!titleLabel_) {
            return {width, 320.0};
        }
        double h = 14.0 + 176.0 + 14.0; // art + padding
        const double textW = std::max(120.0, width - 32.0);
        h += std::max(28.0, std::ceil(titleLabel_->sizeThatFits({textW, 64.0}).height)) + 4.0;
        if (!subtitleLabel_->isHidden()) {
            h += 22.0;
        }
        if (!metaLabel_->isHidden()) {
            h += 19.0;
        }
        h += 14.0 + 44.0; // primary + secondary row
        if (!extraButtons_.empty()) {
            h += 10.0 + 36.0;
        }
        return {width, h + 12.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        const double artSize = circular_ ? 168.0 : 176.0;
        artBg_->setFrame({(sz.width - artSize) * 0.5, 14.0, artSize, artSize});
        artBg_->layer()->setCornerRadius(circular_ ? artSize * 0.5 : 14.0);
        artBg_->layer()->setCornerCurve(
            circular_ ? ipr::CornerCurve::Circular : ipr::CornerCurve::Continuous
        );
        artView_->setFrame(artBg_->bounds());
        placeholder_->setFrame({(artSize - 56.0) * 0.5, (artSize - 56.0) * 0.5, 56.0, 56.0});

        double y = 14.0 + artSize + 14.0;
        const double textW = std::max(0.0, sz.width - 32.0);
        const double titleH = std::max(28.0, std::ceil(titleLabel_->sizeThatFits({textW, 64.0}).height));
        titleLabel_->setFrame({16.0, y, textW, titleH});
        y += titleH + 4.0;

        if (!subtitleLabel_->isHidden()) {
            subtitleLabel_->setFrame({16.0, y, textW, 20.0});
            y += 22.0;
        }
        if (!metaLabel_->isHidden()) {
            metaLabel_->setFrame({16.0, y, textW, 17.0});
            y += 19.0;
        }
        y += 14.0;

        const double gap = 10.0;
        const double rowW = std::max(0.0, sz.width - kHorizontalInset * 2.0);
        const int btnCount = 1 + (hasSec1_ ? 1 : 0) + (hasSec2_ ? 1 : 0);
        const double btnW = (rowW - gap * static_cast<double>(btnCount - 1)) / static_cast<double>(btnCount);
        double bx = kHorizontalInset;
        primaryButton_->setFrame({bx, y, btnW, 44.0});
        bx += btnW + gap;
        if (hasSec1_) {
            secondary1_->setFrame({bx, y, btnW, 44.0});
            bx += btnW + gap;
        }
        if (hasSec2_) {
            secondary2_->setFrame({bx, y, btnW, 44.0});
        }
        y += 44.0;

        if (!extraButtons_.empty()) {
            y += 10.0;
            const double exGap = 8.0;
            const size_t n = extraButtons_.size();
            const double exW = (rowW - exGap * static_cast<double>(n - 1)) / static_cast<double>(n);
            double ex = kHorizontalInset;
            for (const auto &btn : extraButtons_) {
                btn->setFrame({ex, y, exW, 34.0});
                ex += exW + exGap;
            }
        }
    }

    void traitCollectionDidChange(const uiui::TraitCollection &previous) override {
        uiui::CollectionViewCell::traitCollectionDidChange(previous);
        updateColors();
    }

    private:
    void ensureSubviews() {
        if (artBg_) {
            return;
        }
        artBg_ = std::make_shared<uiui::View>();
        artBg_->setClipsToBounds(true);
        contentView()->addSubview(artBg_);

        placeholder_ = std::make_shared<uiui::ImageView>();
        placeholder_->setContentGravity(ipr::ContentGravity::Center);
        artBg_->addSubview(placeholder_);

        artView_ = std::make_shared<uiui::ImageView>();
        artView_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        artView_->setClipsToBounds(true);
        artBg_->addSubview(artView_);

        titleLabel_ = std::make_shared<uiui::Label>();
        titleLabel_->setFont(uiui::Font::systemFont(22.0, uiui::FontWeight::Bold));
        titleLabel_->setTextAlignment(uiui::TextAlignment::Center);
        titleLabel_->setNumberOfLines(2);
        titleLabel_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        contentView()->addSubview(titleLabel_);

        subtitleLabel_ = std::make_shared<uiui::Label>();
        subtitleLabel_->setFont(uiui::Font::systemFont(16.0, uiui::FontWeight::Medium));
        subtitleLabel_->setTextAlignment(uiui::TextAlignment::Center);
        subtitleLabel_->setNumberOfLines(1);
        contentView()->addSubview(subtitleLabel_);

        metaLabel_ = std::make_shared<uiui::Label>();
        metaLabel_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Footnote));
        metaLabel_->setTextAlignment(uiui::TextAlignment::Center);
        metaLabel_->setNumberOfLines(1);
        contentView()->addSubview(metaLabel_);

        primaryButton_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        primaryButton_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onPrimary_) {
                onPrimary_();
            }
        });
        contentView()->addSubview(primaryButton_);

        secondary1_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        secondary1_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onSecondary1_) {
                onSecondary1_();
            }
        });
        contentView()->addSubview(secondary1_);

        secondary2_ = std::make_shared<uiui::Button>(uiui::ButtonType::System);
        secondary2_->setAction([this](const std::shared_ptr<uiui::Control> &) {
            if (onSecondary2_) {
                onSecondary2_();
            }
        });
        contentView()->addSubview(secondary2_);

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
        std::weak_ptr<DetailHeroCell> weakSelf =
            std::static_pointer_cast<DetailHeroCell>(shared_from_this());
        auto cached = ImageLoader::shared().load(
            url, ArtworkBucket::Hero,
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
        if (!artBg_) {
            return;
        }
        artBg_->setBackgroundColor(uiui::Color::tertiarySystemFill());
        placeholder_->setTintColor(uiui::Color::secondaryLabel());
        titleLabel_->setTextColor(uiui::Color::label());
        subtitleLabel_->setTextColor(uiui::Color::secondaryLabel());
        metaLabel_->setTextColor(uiui::Color::tertiaryLabel());
    }

    std::shared_ptr<uiui::View> artBg_;
    std::shared_ptr<uiui::ImageView> artView_;
    std::shared_ptr<uiui::ImageView> placeholder_;
    std::shared_ptr<uiui::Label> titleLabel_;
    std::shared_ptr<uiui::Label> subtitleLabel_;
    std::shared_ptr<uiui::Label> metaLabel_;
    std::shared_ptr<uiui::Button> primaryButton_;
    std::shared_ptr<uiui::Button> secondary1_;
    std::shared_ptr<uiui::Button> secondary2_;
    std::vector<std::shared_ptr<uiui::Button>> extraButtons_;
    std::vector<DetailSheetAction> extraActions_;
    std::function<void()> onPrimary_;
    std::function<void()> onSecondary1_;
    std::function<void()> onSecondary2_;
    std::string currentUrl_;
    uint64_t imageGen_ = 0;
    bool circular_ = false;
    bool hasSec1_ = false;
    bool hasSec2_ = false;
};

// ============================================================================
// Shared Empty / Message Cell
// ============================================================================
class DetailEmptyCell final : public uiui::CollectionViewCell {
    public:
    DetailEmptyCell() = default;

    void configure(std::string_view symbol, std::string title, std::string subtitle) {
        ensureSubviews();
        icon_->setImage(systemIcon(symbol, 28.0));
        title_->setText(std::move(title));
        subtitle_->setText(std::move(subtitle));
        updateColors();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 140.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        icon_->setFrame({(sz.width - 34.0) * 0.5, 22.0, 34.0, 34.0});
        title_->setFrame({16.0, 64.0, std::max(0.0, sz.width - 32.0), 22.0});
        subtitle_->setFrame({20.0, 90.0, std::max(0.0, sz.width - 40.0), 36.0});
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

// ============================================================================
// Stats Cells (Metric Card, Top Artist ProgressView Bar, Daily Activity Row)
// ============================================================================
class StatMetricCell final : public uiui::CollectionViewCell {
    public:
    StatMetricCell() = default;

    void configure(std::string_view iconName, std::string label, std::string value) {
        ensureSubviews();
        icon_->setImage(systemIcon(iconName, 17.0, uiui::ImageSymbolWeight::Medium));
        label_->setText(std::move(label));
        value_->setText(std::move(value));
        updateColors();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 164.0, 92.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        icon_->setFrame({14.0, 14.0, 22.0, 22.0});
        label_->setFrame({14.0, 42.0, std::max(0.0, sz.width - 28.0), 16.0});
        value_->setFrame({14.0, 58.0, std::max(0.0, sz.width - 28.0), 26.0});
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

        label_ = std::make_shared<uiui::Label>();
        label_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
        label_->setNumberOfLines(1);
        card_->addSubview(label_);

        value_ = std::make_shared<uiui::Label>();
        value_->setFont(uiui::Font::systemFont(22.0, uiui::FontWeight::Bold));
        value_->setNumberOfLines(1);
        value_->setAdjustsFontSizeToFitWidth(true);
        value_->setMinimumScaleFactor(0.65);
        value_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(value_);

        updateColors();
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        icon_->setTintColor(uiui::Color::tintColor());
        label_->setTextColor(uiui::Color::secondaryLabel());
        value_->setTextColor(uiui::Color::label());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::ImageView> icon_;
    std::shared_ptr<uiui::Label> label_;
    std::shared_ptr<uiui::Label> value_;
};

class TopArtistBarCell final : public uiui::CollectionViewCell {
    public:
    TopArtistBarCell() = default;

    void configure(size_t rank, const ArtistSummary &artist, int64_t maxPlays) {
        ensureSubviews();
        rank_->setText(std::to_string(rank));
        name_->setText(artist.name);
        plays_->setText(std::to_string(artist.playCount) + (artist.playCount == 1 ? " play" : " plays"));
        const float ratio =
            maxPlays > 0 ? static_cast<float>(std::clamp(static_cast<double>(artist.playCount) / maxPlays, 0.0, 1.0))
                         : 0.0f;
        progress_->setProgress(ratio, false);
        loadAvatar(artist.imageUrl);
        updateColors();
    }

    void prepareForReuse() override {
        uiui::CollectionViewCell::prepareForReuse();
        ++imageGen_;
        currentUrl_.clear();
        if (avatar_) {
            avatar_->setImage(nullptr);
            avatar_->setHidden(true);
        }
        if (placeholder_) {
            placeholder_->setHidden(false);
        }
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 62.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        rank_->setFrame({8.0, (sz.height - 20.0) * 0.5, 22.0, 20.0});
        avatarBg_->setFrame({34.0, (sz.height - 40.0) * 0.5, 40.0, 40.0});
        avatarBg_->layer()->setCornerRadius(20.0);
        avatar_->setFrame(avatarBg_->bounds());
        placeholder_->setFrame({10.0, 10.0, 20.0, 20.0});

        const double barX = 86.0;
        const double trailing = 14.0;
        const double countW = 72.0;
        name_->setFrame({barX, 13.0, std::max(0.0, sz.width - barX - trailing - countW - 6.0), 20.0});
        plays_->setFrame({sz.width - trailing - countW, 15.0, countW, 16.0});
        progress_->setFrame({barX, 40.0, std::max(0.0, sz.width - barX - trailing), 4.0});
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

        rank_ = std::make_shared<uiui::Label>();
        rank_->setFont(uiui::Font::systemFont(14.0, uiui::FontWeight::Semibold));
        rank_->setTextAlignment(uiui::TextAlignment::Center);
        card_->addSubview(rank_);

        avatarBg_ = std::make_shared<uiui::View>();
        avatarBg_->layer()->setCornerRadius(20.0);
        avatarBg_->layer()->setCornerCurve(ipr::CornerCurve::Circular);
        avatarBg_->setClipsToBounds(true);
        card_->addSubview(avatarBg_);

        placeholder_ = std::make_shared<uiui::ImageView>(systemIcon(IconName::MusicMic, 16.0));
        placeholder_->setContentGravity(ipr::ContentGravity::Center);
        avatarBg_->addSubview(placeholder_);

        avatar_ = std::make_shared<uiui::ImageView>();
        avatar_->setContentGravity(ipr::ContentGravity::ResizeAspectFill);
        avatar_->setClipsToBounds(true);
        avatarBg_->addSubview(avatar_);

        name_ = std::make_shared<uiui::Label>();
        name_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Semibold));
        name_->setNumberOfLines(1);
        name_->setLineBreakMode(uiui::LineBreakMode::TruncatingTail);
        card_->addSubview(name_);

        plays_ = std::make_shared<uiui::Label>();
        plays_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
        plays_->setTextAlignment(uiui::TextAlignment::Right);
        card_->addSubview(plays_);

        progress_ = std::make_shared<uiui::ProgressView>(uiui::ProgressViewStyle::Default);
        card_->addSubview(progress_);

        updateColors();
    }

    void loadAvatar(std::string_view url) {
        if (url == currentUrl_ && avatar_->image()) {
            return;
        }
        currentUrl_ = std::string(url);
        const uint64_t gen = ++imageGen_;
        if (url.empty()) {
            avatar_->setImage(nullptr);
            avatar_->setHidden(true);
            placeholder_->setHidden(false);
            return;
        }
        std::weak_ptr<TopArtistBarCell> weakSelf =
            std::static_pointer_cast<TopArtistBarCell>(shared_from_this());
        auto cached = ImageLoader::shared().load(
            url, ArtworkBucket::Avatar,
            [weakSelf, gen](std::shared_ptr<const uiui::Image> img) {
                if (auto self = weakSelf.lock(); self && self->imageGen_ == gen && img && self->avatar_) {
                    self->avatar_->setImage(std::move(img));
                    self->avatar_->setHidden(false);
                    self->placeholder_->setHidden(true);
                }
            }
        );
        if (cached) {
            avatar_->setImage(std::move(cached));
            avatar_->setHidden(false);
            placeholder_->setHidden(true);
        } else {
            avatar_->setImage(nullptr);
            avatar_->setHidden(true);
            placeholder_->setHidden(false);
        }
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        rank_->setTextColor(uiui::Color::secondaryLabel());
        avatarBg_->setBackgroundColor(uiui::Color::tertiarySystemFill());
        placeholder_->setTintColor(uiui::Color::secondaryLabel());
        name_->setTextColor(uiui::Color::label());
        plays_->setTextColor(uiui::Color::secondaryLabel());
        progress_->setProgressTintColor(uiui::Color::tintColor());
        progress_->setTrackTintColor(uiui::Color::tertiarySystemFill());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::Label> rank_;
    std::shared_ptr<uiui::View> avatarBg_;
    std::shared_ptr<uiui::ImageView> avatar_;
    std::shared_ptr<uiui::ImageView> placeholder_;
    std::shared_ptr<uiui::Label> name_;
    std::shared_ptr<uiui::Label> plays_;
    std::shared_ptr<uiui::ProgressView> progress_;
    std::string currentUrl_;
    uint64_t imageGen_ = 0;
};

class DailyLogRowCell final : public uiui::CollectionViewCell {
    public:
    DailyLogRowCell() = default;

    void configure(const ActivityDay &day, int64_t maxMinutes) {
        ensureSubviews();
        date_->setText(day.dateLabel);
        detail_->setText(
            std::to_string(day.plays) + (day.plays == 1 ? " play · " : " plays · ") +
            formatMinutesLabel(day.minutes)
        );
        const float ratio =
            maxMinutes > 0 ? static_cast<float>(std::clamp(static_cast<double>(day.minutes) / maxMinutes, 0.0, 1.0))
                           : 0.0f;
        bar_->setProgress(ratio, false);
        updateColors();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        return {std::isfinite(size.width) && size.width > 0 ? size.width : 340.0, 50.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        date_->setFrame({14.0, 9.0, 140.0, 20.0});
        detail_->setFrame({154.0, 11.0, std::max(0.0, sz.width - 168.0), 16.0});
        bar_->setFrame({14.0, 35.0, std::max(0.0, sz.width - 28.0), 4.0});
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
        card_->layer()->setCornerRadius(12.0);
        card_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        contentView()->addSubview(card_);

        date_ = std::make_shared<uiui::Label>();
        date_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Medium));
        card_->addSubview(date_);

        detail_ = std::make_shared<uiui::Label>();
        detail_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
        detail_->setTextAlignment(uiui::TextAlignment::Right);
        card_->addSubview(detail_);

        bar_ = std::make_shared<uiui::ProgressView>(uiui::ProgressViewStyle::Default);
        card_->addSubview(bar_);

        updateColors();
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        date_->setTextColor(uiui::Color::label());
        detail_->setTextColor(uiui::Color::secondaryLabel());
        bar_->setProgressTintColor(uiui::Color::tintColor());
        bar_->setTrackTintColor(uiui::Color::tertiarySystemFill());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::Label> date_;
    std::shared_ptr<uiui::Label> detail_;
    std::shared_ptr<uiui::ProgressView> bar_;
};

// ============================================================================
// Review Card Cell (InsetGrouped)
// ============================================================================
class ReviewCardCell final : public uiui::CollectionViewCell {
    public:
    ReviewCardCell() = default;

    void configure(const ReviewItem &item) {
        ensureSubviews();
        author_->setText(item.author.empty() ? "Anonymous" : item.author);
        const std::string cat = item.category.empty() ? "general" : item.category;
        badgeLabel_->setText(cat);
        rating_ = std::clamp(item.rating, 0, 5);
        for (int i = 0; i < 5; ++i) {
            const bool filled = i < rating_;
            stars_[static_cast<size_t>(i)]->setImage(
                systemIcon(filled ? IconName::StarFill : IconName::Star, 12.0)
            );
            stars_[static_cast<size_t>(i)]->setTintColor(
                filled ? uiui::Color::systemOrange() : uiui::Color::tertiaryLabel()
            );
        }
        message_->setText(item.message);
        std::string foot = item.createdAt;
        if (!item.status.empty()) {
            foot = foot.empty() ? item.status : (foot + " · " + item.status);
        }
        meta_->setText(std::move(foot));
        updateColors();
        setNeedsLayout();
    }

    ipr::Size sizeThatFits(ipr::Size size) const override {
        const double width = std::isfinite(size.width) && size.width > 0 ? size.width : 340.0;
        if (!message_) {
            return {width, 128.0};
        }
        const double msgW = std::max(80.0, width - 28.0);
        const double msgH = std::max(20.0, std::ceil(message_->sizeThatFits({msgW, 400.0}).height));
        return {width, 14.0 + 22.0 + 6.0 + 16.0 + 8.0 + msgH + 8.0 + 16.0 + 14.0};
    }

    protected:
    void layoutSubviews() override {
        uiui::CollectionViewCell::layoutSubviews();
        ensureSubviews();
        const auto sz = contentView()->bounds().size;
        card_->setFrame({0.0, 0.0, sz.width, sz.height});
        const double badgeW = 68.0;
        badge_->setFrame({sz.width - 14.0 - badgeW, 14.0, badgeW, 20.0});
        badgeLabel_->setFrame(badge_->bounds());
        author_->setFrame({14.0, 14.0, std::max(0.0, sz.width - 36.0 - badgeW), 20.0});

        double sx = 14.0;
        for (size_t i = 0; i < 5; ++i) {
            stars_[i]->setFrame({sx, 40.0, 14.0, 14.0});
            sx += 16.0;
        }
        const double msgW = std::max(0.0, sz.width - 28.0);
        const double msgH = std::max(20.0, std::ceil(message_->sizeThatFits({msgW, 400.0}).height));
        message_->setFrame({14.0, 62.0, msgW, msgH});
        meta_->setFrame({14.0, sz.height - 28.0, msgW, 16.0});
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

        author_ = std::make_shared<uiui::Label>();
        author_->setFont(uiui::Font::systemFont(15.0, uiui::FontWeight::Semibold));
        author_->setNumberOfLines(1);
        card_->addSubview(author_);

        badge_ = std::make_shared<uiui::View>();
        badge_->layer()->setCornerRadius(6.0);
        badge_->layer()->setCornerCurve(ipr::CornerCurve::Continuous);
        card_->addSubview(badge_);

        badgeLabel_ = std::make_shared<uiui::Label>();
        badgeLabel_->setFont(uiui::Font::systemFont(11.0, uiui::FontWeight::Semibold));
        badgeLabel_->setTextAlignment(uiui::TextAlignment::Center);
        badge_->addSubview(badgeLabel_);

        for (size_t i = 0; i < 5; ++i) {
            auto star = std::make_shared<uiui::ImageView>();
            star->setContentGravity(ipr::ContentGravity::Center);
            card_->addSubview(star);
            stars_[i] = star;
        }

        message_ = std::make_shared<uiui::Label>();
        message_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Subheadline));
        message_->setNumberOfLines(0);
        message_->setLineBreakMode(uiui::LineBreakMode::WordWrapping);
        card_->addSubview(message_);

        meta_ = std::make_shared<uiui::Label>();
        meta_->setFont(uiui::Font::preferredFont(uiui::FontTextStyle::Caption1));
        card_->addSubview(meta_);

        updateColors();
    }

    void updateColors() {
        if (!card_) {
            return;
        }
        card_->setBackgroundColor(uiui::Color::secondarySystemGroupedBackground());
        author_->setTextColor(uiui::Color::label());
        badge_->setBackgroundColor(uiui::Color::tertiarySystemFill());
        badgeLabel_->setTextColor(uiui::Color::secondaryLabel());
        message_->setTextColor(uiui::Color::label());
        meta_->setTextColor(uiui::Color::secondaryLabel());
    }

    std::shared_ptr<uiui::View> card_;
    std::shared_ptr<uiui::Label> author_;
    std::shared_ptr<uiui::View> badge_;
    std::shared_ptr<uiui::Label> badgeLabel_;
    std::array<std::shared_ptr<uiui::ImageView>, 5> stars_{};
    std::shared_ptr<uiui::Label> message_;
    std::shared_ptr<uiui::Label> meta_;
    int rating_ = 5;
};

} // namespace

// ============================================================================
// 1. PlaylistDetailViewController
// ============================================================================
class PlaylistDetailViewController::Adapter final : public uiui::CollectionViewDataSource,
                                                      public uiui::CollectionViewDelegate {
    public:
    explicit Adapter(PlaylistDetailViewController &owner) : owner_(owner) {}

    void update(const AppState &state) {
        currentTrackId_ = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};
        const bool matches = (state.detail.playlist.name == owner_.playlistName_);
        if (matches) {
            playlist_ = state.detail.playlist;
            tracks_ = state.detail.playlistTracks;
            hasData_ = true;
        } else {
            // Check Library summary fallback for immediate title/cover display while fetching.
            playlist_ = PlaylistSummary{};
            playlist_.name = owner_.playlistName_;
            for (const auto &p : state.library.playlists) {
                if (p.name == owner_.playlistName_) {
                    playlist_ = p;
                    break;
                }
            }
            if (owner_.playlistName_ == "Liked Songs") {
                tracks_ = state.library.likedSongs;
                hasData_ = true;
            } else {
                tracks_.clear();
                hasData_ = false;
            }
        }
        loading_ = state.detail.loading && !hasData_;
        error_ = matches ? state.detail.errorMessage : std::string{};
    }

    const PlaylistSummary &playlist() const {
        return playlist_;
    }

    const std::vector<Track> &tracks() const {
        return tracks_;
    }

    bool isLoading() const {
        return loading_;
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 2;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        if (section == 0) {
            return 1;
        }
        return std::max<size_t>(1, tracks_.size());
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            auto hero = cv.dequeueReusableCell<DetailHeroCell>(kHeroCellId, indexPath);
            HeroConfig cfg;
            cfg.imageUrl = playlist_.artworkUrl;
            if (cfg.imageUrl.empty() && !playlist_.mosaicUrls.empty()) {
                cfg.imageUrl = playlist_.mosaicUrls.front();
            }
            cfg.fallbackIcon = isSystemPlaylistName(playlist_.name) ? IconName::HeartFill : IconName::MusicNoteList;
            cfg.title = playlist_.name.empty() ? owner_.playlistName_ : playlist_.name;
            cfg.subtitle = playlist_.description.empty() ? playlist_.subtitle : playlist_.description;
            const size_t count = !tracks_.empty() ? tracks_.size() : static_cast<size_t>(std::max(0, playlist_.trackCount));
            cfg.meta = std::to_string(count) + (count == 1 ? " track" : " tracks");
            if (!playlist_.owner.empty()) {
                cfg.meta += " · " + playlist_.owner;
            }
            cfg.primaryTitle = "Play All";
            cfg.primaryIcon = IconName::PlayFill;
            cfg.onPrimary = [name = owner_.playlistName_, first = tracks_.empty() ? std::optional<Track>{} : tracks_.front()] {
                if (!name.empty()) {
                    JsBridge::shared().playPlaylist(name);
                } else if (first) {
                    JsBridge::shared().playTrack(*first);
                }
            };
            cfg.secondary1Title = "Play Next";
            cfg.secondary1Icon = IconName::PlayCircleFill;
            cfg.secondary1Tinted = true;
            cfg.onSecondary1 = [name = owner_.playlistName_] { JsBridge::shared().addPlaylistNext(name); };
            cfg.secondary2Title = "Queue";
            cfg.secondary2Icon = IconName::ListBullet;
            cfg.onSecondary2 = [name = owner_.playlistName_] { JsBridge::shared().addPlaylistToQueue(name); };

            if (!isSystemPlaylistName(playlist_.name)) {
                if (owner_.handlers_.onEditPlaylist) {
                    cfg.extraButtons.push_back(
                        {"Edit", std::string(IconName::Pencil), false,
                         [pl = playlist_, fn = owner_.handlers_.onEditPlaylist] { fn(pl); }}
                    );
                }
                if (owner_.handlers_.onReportAiIssue && playlist_.isAiGenerated) {
                    cfg.extraButtons.push_back(
                        {"Report AI", std::string(IconName::ExclamationmarkTriangle), false,
                         [pl = playlist_, fn = owner_.handlers_.onReportAiIssue] {
                             fn(pl.id.empty() ? pl.name : pl.id, pl.name);
                         }}
                    );
                }
                cfg.extraButtons.push_back(
                    {"Delete", std::string(IconName::Trash), true,
                     [this, pl = playlist_] { confirmDeletePlaylistAlert(owner_, pl, owner_.handlers_); }}
                );
            }
            hero->configure(cfg);
            return hero;
        }

        if (tracks_.empty()) {
            auto empty = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
            if (loading_) {
                empty->configure(IconName::MusicNoteList, "Loading Tracks…", "Please wait a moment.");
            } else if (!error_.empty()) {
                empty->configure(IconName::ExclamationmarkTriangle, "Unable to Load", error_);
            } else {
                empty->configure(
                    IconName::MusicNoteList, "No Tracks Yet",
                    "Add songs to this playlist to listen here."
                );
            }
            return empty;
        }

        const auto &track = tracks_[indexPath.item];
        auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
        const bool canRemove = !isSystemPlaylistName(owner_.playlistName_);
        SongRowCell::Callbacks cb;
        cb.onLikeTap = [id = track.id] { JsBridge::shared().toggleLike(id); };
        cb.onMoreTap = [this, track, canRemove] {
            presentDetailTrackSheet(owner_, track, owner_.handlers_, owner_.playlistName_, canRemove);
        };
        cell->configure(
            track, !currentTrackId_.empty() && track.id == currentTrackId_,
            std::nullopt, true, true, true, std::move(cb)
        );
        cell->setShowSeparator(indexPath.item + 1 < tracks_.size());
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind != SectionHeaderView::kElementKind) {
            return nullptr;
        }
        auto h = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (h) {
            h->configure("Tracks", tracks_.empty() ? "" : std::to_string(tracks_.size()));
        }
        return h;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &indexPath) override {
        return indexPath.section == 1 && !tracks_.empty();
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 1 && indexPath.item < tracks_.size()) {
            JsBridge::shared().playTrack(tracks_[indexPath.item]);
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &indexPaths, ipr::Point
    ) override {
        if (indexPaths.empty() || indexPaths.front().section != 1 || tracks_.empty()) {
            return nullptr;
        }
        const size_t idx = indexPaths.front().item;
        if (idx >= tracks_.size()) {
            return nullptr;
        }
        const bool canRemove = !isSystemPlaylistName(owner_.playlistName_);
        return ContextMenus::buildSongConfiguration(
            tracks_[idx], makeMenuHandlers(owner_.handlers_, owner_.playlistName_, canRemove), canRemove, false
        );
    }

    std::shared_ptr<uiui::CollectionLayoutSection> makeSection(size_t section) const {
        using Dim = uiui::CollectionLayoutDimension;
        if (section == 0) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::estimated(360.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::estimated(360.0)}, {item}
            );
            return uiui::CollectionLayoutSection::make(group);
        }
        auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
            {Dim::fractionalWidth(1.0), Dim::absolute(36.0)},
            SectionHeaderView::kElementKind, uiui::RectAlignment::Top
        );
        if (tracks_.empty()) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(140.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::absolute(140.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setContentInsets({8.0, kHorizontalInset, 16.0, kHorizontalInset});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(60.0)});
        auto group = uiui::CollectionLayoutGroup::vertical(
            {Dim::fractionalWidth(1.0), Dim::absolute(60.0)}, {item}
        );
        auto sec = uiui::CollectionLayoutSection::make(group);
        sec->setBoundarySupplementaryItems({header});
        return sec;
    }

    private:
    PlaylistDetailViewController &owner_;
    PlaylistSummary playlist_;
    std::vector<Track> tracks_;
    std::string currentTrackId_;
    std::string error_;
    bool hasData_ = false;
    bool loading_ = false;
};

PlaylistDetailViewController::PlaylistDetailViewController(std::string playlistName)
    : playlistName_(std::move(playlistName)) {
    setTitle(playlistName_);
}

PlaylistDetailViewController::~PlaylistDetailViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void PlaylistDetailViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void PlaylistDetailViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    navigationItem()->setTitle(playlistName_);
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Never);

    std::weak_ptr<PlaylistDetailViewController> weakSelf =
        std::static_pointer_cast<PlaylistDetailViewController>(shared_from_this());

    moreItem_ = std::make_shared<uiui::BarButtonItem>();
    moreItem_->setIdentifier("playlist.more");
    moreItem_->setImage(systemIcon(IconName::Ellipsis, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large));
    std::vector<std::shared_ptr<uiui::MenuElement>> items;
    items.push_back(uiui::Action::create(
        "Play All", systemIcon(IconName::PlayFill, 16.0), "pl.play",
        [name = playlistName_](uiui::Action &) { JsBridge::shared().playPlaylist(name); }
    ));
    items.push_back(uiui::Action::create(
        "Play Next", systemIcon(IconName::PlayCircleFill, 16.0), "pl.next",
        [name = playlistName_](uiui::Action &) { JsBridge::shared().addPlaylistNext(name); }
    ));
    items.push_back(uiui::Action::create(
        "Add to Queue", systemIcon(IconName::ListBullet, 16.0), "pl.queue",
        [name = playlistName_](uiui::Action &) { JsBridge::shared().addPlaylistToQueue(name); }
    ));
    if (!isSystemPlaylistName(playlistName_)) {
        items.push_back(uiui::Action::create(
            "Edit Playlist", systemIcon(IconName::Pencil, 16.0), "pl.edit",
            [weakSelf](uiui::Action &) {
                if (auto self = weakSelf.lock(); self && self->adapter_ && self->handlers_.onEditPlaylist) {
                    self->handlers_.onEditPlaylist(self->adapter_->playlist());
                }
            }
        ));
        if (adapter_ && adapter_->playlist().isAiGenerated && handlers_.onReportAiIssue) {
            items.push_back(uiui::Action::create(
                "Report AI Output", systemIcon(IconName::ExclamationmarkTriangle, 16.0), "pl.report",
                [weakSelf](uiui::Action &) {
                    if (auto self = weakSelf.lock(); self && self->adapter_ && self->handlers_.onReportAiIssue) {
                        const auto &pl = self->adapter_->playlist();
                        self->handlers_.onReportAiIssue(pl.id.empty() ? pl.name : pl.id, pl.name);
                    }
                }
            ));
        }
        auto del = uiui::Action::create(
            "Delete Playlist", systemIcon(IconName::Trash, 16.0), "pl.delete",
            [weakSelf](uiui::Action &) {
                if (auto self = weakSelf.lock(); self && self->adapter_) {
                    confirmDeletePlaylistAlert(*self, self->adapter_->playlist(), self->handlers_);
                }
            }
        );
        del->setAttributes(uiui::MenuElementAttributes::Destructive);
        items.push_back(del);
    }
    moreItem_->setMenu(uiui::Menu::create("", nullptr, "playlist.more.menu", uiui::MenuOptions::None, items));
    navigationItem()->setRightBarButtonItem(moreItem_);

    adapter_ = std::make_shared<Adapter>(*this);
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
    collectionView_->registerCellClass<DetailHeroCell>(kHeroCellId);
    collectionView_->registerCellClass<DetailEmptyCell>(kEmptyCellId);
    collectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Large);
    spinner_->setHidesWhenStopped(true);
    view()->addSubview(spinner_);

    adapter_->update(AppState::shared());
    collectionView_->reloadData();
    if (adapter_->isLoading()) {
        spinner_->startAnimating();
    }

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Detail | StateDirty::Library | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
    JsBridge::shared().fetchPlaylistDetail(playlistName_);
    updateColors();
}

void PlaylistDetailViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
    if (adapter_ && collectionView_) {
        adapter_->update(AppState::shared());
        collectionView_->reloadData();
    }
}

void PlaylistDetailViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    const auto bounds = view()->bounds();
    if (collectionView_) {
        collectionView_->setFrame(bounds);
        auto inset = collectionView_->contentInset();
        inset.bottom_ = computeExtraBottomInset(collectionView_);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
    if (spinner_) {
        spinner_->setFrame({(bounds.size.width - 36.0) * 0.5, (bounds.size.height - 36.0) * 0.5, 36.0, 36.0});
    }
}

void PlaylistDetailViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void PlaylistDetailViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void PlaylistDetailViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void PlaylistDetailViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Detail) || hasDirty(dirty, StateDirty::Library) ||
        hasDirty(dirty, StateDirty::Playback)) {
        adapter_->update(state);
        collectionView_->reloadData();
        if (spinner_) {
            if (adapter_->isLoading()) {
                spinner_->startAnimating();
            } else {
                spinner_->stopAnimating();
            }
        }
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback)) {
        view()->setNeedsLayout();
    }
}

// ============================================================================
// 2. AlbumDetailViewController
// ============================================================================
class AlbumDetailViewController::Adapter final : public uiui::CollectionViewDataSource,
                                                   public uiui::CollectionViewDelegate {
    public:
    explicit Adapter(AlbumDetailViewController &owner) : owner_(owner) {}

    void update(const AppState &state) {
        currentTrackId_ = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};
        const bool matches = (state.detail.album.id == owner_.albumId_);
        if (matches) {
            album_ = state.detail.album;
            tracks_ = state.detail.albumTracks;
            hasData_ = true;
            owner_.navigationItem()->setTitle(album_.title.empty() ? "Album" : album_.title);
        } else {
            album_ = AlbumSummary{};
            album_.id = owner_.albumId_;
            for (const auto &al : state.library.albums) {
                if (al.id == owner_.albumId_) {
                    album_ = al;
                    break;
                }
            }
            tracks_.clear();
            hasData_ = false;
        }
        loading_ = state.detail.loading && !hasData_;
        error_ = matches ? state.detail.errorMessage : std::string{};
    }

    const AlbumSummary &album() const {
        return album_;
    }

    bool isLoading() const {
        return loading_;
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 2;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        return section == 0 ? 1 : std::max<size_t>(1, tracks_.size());
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            auto hero = cv.dequeueReusableCell<DetailHeroCell>(kHeroCellId, indexPath);
            HeroConfig cfg;
            cfg.imageUrl = album_.artworkUrl;
            cfg.fallbackIcon = IconName::OpticalDisc;
            cfg.title = album_.title.empty() ? "Album" : album_.title;
            cfg.subtitle = album_.artist;
            std::string meta;
            if (!album_.year.empty()) {
                meta = album_.year;
            }
            const size_t n = !tracks_.empty() ? tracks_.size() : static_cast<size_t>(std::max(0, album_.trackCount));
            if (n > 0) {
                const std::string c = std::to_string(n) + (n == 1 ? " track" : " tracks");
                meta = meta.empty() ? c : (meta + " · " + c);
            }
            cfg.meta = std::move(meta);
            cfg.primaryTitle = "Play All";
            cfg.primaryIcon = IconName::PlayFill;
            cfg.onPrimary = [tracks = tracks_, id = owner_.albumId_] {
                if (!tracks.empty()) {
                    JsBridge::shared().playTrack(tracks.front());
                    for (size_t i = 1; i < tracks.size(); ++i) {
                        JsBridge::shared().addToQueue(tracks[i]);
                    }
                } else {
                    JsBridge::shared().addAlbumNext(id);
                }
            };
            cfg.secondary1Title = "Play Next";
            cfg.secondary1Icon = IconName::PlayCircleFill;
            cfg.onSecondary1 = [id = owner_.albumId_] { JsBridge::shared().addAlbumNext(id); };
            cfg.secondary2Title = "Queue";
            cfg.secondary2Icon = IconName::ListBullet;
            cfg.onSecondary2 = [id = owner_.albumId_] { JsBridge::shared().addAlbumToQueue(id); };
            hero->configure(cfg);
            return hero;
        }

        if (tracks_.empty()) {
            auto empty = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
            if (loading_) {
                empty->configure(IconName::OpticalDisc, "Loading Album…", "Fetching tracklist.");
            } else if (!error_.empty()) {
                empty->configure(IconName::ExclamationmarkTriangle, "Unable to Load", error_);
            } else {
                empty->configure(IconName::OpticalDisc, "No Tracks", "This album has no available tracks.");
            }
            return empty;
        }

        const auto &track = tracks_[indexPath.item];
        auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
        SongRowCell::Callbacks cb;
        cb.onLikeTap = [id = track.id] { JsBridge::shared().toggleLike(id); };
        cb.onMoreTap = [this, track] {
            presentDetailTrackSheet(owner_, track, owner_.handlers_, "", false);
        };
        cell->configure(
            track,
            !currentTrackId_.empty() && track.id == currentTrackId_,
            static_cast<int>(indexPath.item + 1),
            false, // numbered native album tracklist
            true,
            true,
            std::move(cb)
        );
        cell->setShowSeparator(indexPath.item + 1 < tracks_.size());
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind != SectionHeaderView::kElementKind) {
            return nullptr;
        }
        auto h = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (h) {
            h->configure("Tracks", tracks_.empty() ? "" : std::to_string(tracks_.size()));
        }
        return h;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &indexPath) override {
        return indexPath.section == 1 && !tracks_.empty();
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 1 && indexPath.item < tracks_.size()) {
            JsBridge::shared().playTrack(tracks_[indexPath.item]);
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &indexPaths, ipr::Point
    ) override {
        if (indexPaths.empty() || indexPaths.front().section != 1 || tracks_.empty()) {
            return nullptr;
        }
        const size_t idx = indexPaths.front().item;
        if (idx >= tracks_.size()) {
            return nullptr;
        }
        return ContextMenus::buildSongConfiguration(tracks_[idx], makeMenuHandlers(owner_.handlers_));
    }

    std::shared_ptr<uiui::CollectionLayoutSection> makeSection(size_t section) const {
        using Dim = uiui::CollectionLayoutDimension;
        if (section == 0) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::estimated(320.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::estimated(320.0)}, {item}
            );
            return uiui::CollectionLayoutSection::make(group);
        }
        auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
            {Dim::fractionalWidth(1.0), Dim::absolute(36.0)},
            SectionHeaderView::kElementKind, uiui::RectAlignment::Top
        );
        if (tracks_.empty()) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(140.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::absolute(140.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setContentInsets({8.0, kHorizontalInset, 16.0, kHorizontalInset});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(56.0)});
        auto group = uiui::CollectionLayoutGroup::vertical(
            {Dim::fractionalWidth(1.0), Dim::absolute(56.0)}, {item}
        );
        auto sec = uiui::CollectionLayoutSection::make(group);
        sec->setBoundarySupplementaryItems({header});
        return sec;
    }

    private:
    AlbumDetailViewController &owner_;
    AlbumSummary album_;
    std::vector<Track> tracks_;
    std::string currentTrackId_;
    std::string error_;
    bool hasData_ = false;
    bool loading_ = false;
};

AlbumDetailViewController::AlbumDetailViewController(std::string albumId)
    : albumId_(std::move(albumId)) {
    setTitle("Album");
}

AlbumDetailViewController::~AlbumDetailViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void AlbumDetailViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void AlbumDetailViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Never);

    std::weak_ptr<AlbumDetailViewController> weakSelf =
        std::static_pointer_cast<AlbumDetailViewController>(shared_from_this());

    moreItem_ = std::make_shared<uiui::BarButtonItem>();
    moreItem_->setIdentifier("album.more");
    moreItem_->setImage(systemIcon(IconName::Ellipsis, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large));
    moreItem_->setMenu(uiui::Menu::create(
        "", nullptr, "album.more.menu", uiui::MenuOptions::None,
        {
            uiui::Action::create(
                "Play Next", systemIcon(IconName::PlayCircleFill, 16.0), "alb.next",
                [id = albumId_](uiui::Action &) { JsBridge::shared().addAlbumNext(id); }
            ),
            uiui::Action::create(
                "Add to Queue", systemIcon(IconName::ListBullet, 16.0), "alb.queue",
                [id = albumId_](uiui::Action &) { JsBridge::shared().addAlbumToQueue(id); }
            ),
            uiui::Action::create(
                "Go to Artist", systemIcon(IconName::MusicMic, 16.0), "alb.artist",
                [weakSelf](uiui::Action &) {
                    if (auto self = weakSelf.lock(); self && self->adapter_ && self->handlers_.onOpenArtist) {
                        const auto &al = self->adapter_->album();
                        self->handlers_.onOpenArtist(al.artistId, al.artist);
                    }
                }
            ),
        }
    ));
    navigationItem()->setRightBarButtonItem(moreItem_);

    adapter_ = std::make_shared<Adapter>(*this);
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
    collectionView_->registerCellClass<DetailHeroCell>(kHeroCellId);
    collectionView_->registerCellClass<DetailEmptyCell>(kEmptyCellId);
    collectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Large);
    spinner_->setHidesWhenStopped(true);
    view()->addSubview(spinner_);

    adapter_->update(AppState::shared());
    collectionView_->reloadData();
    if (adapter_->isLoading()) {
        spinner_->startAnimating();
    }

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Detail | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
    JsBridge::shared().fetchAlbumDetail(albumId_);
    updateColors();
}

void AlbumDetailViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
}

void AlbumDetailViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    const auto bounds = view()->bounds();
    if (collectionView_) {
        collectionView_->setFrame(bounds);
        auto inset = collectionView_->contentInset();
        inset.bottom_ = computeExtraBottomInset(collectionView_);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
    if (spinner_) {
        spinner_->setFrame({(bounds.size.width - 36.0) * 0.5, (bounds.size.height - 36.0) * 0.5, 36.0, 36.0});
    }
}

void AlbumDetailViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void AlbumDetailViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void AlbumDetailViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void AlbumDetailViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Detail) || hasDirty(dirty, StateDirty::Playback)) {
        adapter_->update(state);
        collectionView_->reloadData();
        if (spinner_) {
            if (adapter_->isLoading()) {
                spinner_->startAnimating();
            } else {
                spinner_->stopAnimating();
            }
        }
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback)) {
        view()->setNeedsLayout();
    }
}

// ============================================================================
// 3. ArtistDetailViewController
// ============================================================================
class ArtistDetailViewController::Adapter final : public uiui::CollectionViewDataSource,
                                                    public uiui::CollectionViewDelegate {
    public:
    explicit Adapter(ArtistDetailViewController &owner) : owner_(owner) {}

    void update(const AppState &state) {
        currentTrackId_ = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};
        const bool matches =
            (!owner_.artistId_.empty() && state.detail.artist.id == owner_.artistId_) ||
            (!owner_.artistName_.empty() && state.detail.artist.name == owner_.artistName_);
        if (matches) {
            artist_ = state.detail.artist;
            topSongs_ = state.detail.artistTopSongs;
            albums_ = state.detail.artistAlbums;
            hasData_ = true;
            if (!artist_.name.empty()) {
                owner_.navigationItem()->setTitle(artist_.name);
            }
        } else {
            artist_ = ArtistSummary{};
            artist_.id = owner_.artistId_;
            artist_.name = owner_.artistName_;
            for (const auto &a : state.library.artists) {
                if ((!owner_.artistId_.empty() && a.id == owner_.artistId_) || a.name == owner_.artistName_) {
                    artist_ = a;
                    break;
                }
            }
            topSongs_.clear();
            albums_.clear();
            hasData_ = false;
        }
        loading_ = state.detail.loading && !hasData_;
        error_ = matches ? state.detail.errorMessage : std::string{};
    }

    bool isLoading() const {
        return loading_;
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return albums_.empty() ? 2 : 3;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        if (section == 0) {
            return 1;
        }
        if (section == 1) {
            return std::max<size_t>(1, topSongs_.size());
        }
        return albums_.size();
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            auto hero = cv.dequeueReusableCell<DetailHeroCell>(kHeroCellId, indexPath);
            HeroConfig cfg;
            cfg.imageUrl = artist_.imageUrl;
            cfg.fallbackIcon = IconName::MusicMic;
            cfg.circularArt = true;
            cfg.title = artist_.name.empty() ? owner_.artistName_ : artist_.name;
            cfg.subtitle = artist_.subtitle;
            cfg.meta = artist_.following ? "Following" : "Artist";
            cfg.primaryTitle = "Play All";
            cfg.primaryIcon = IconName::PlayFill;
            cfg.onPrimary = [songs = topSongs_] {
                if (!songs.empty()) {
                    JsBridge::shared().playTrack(songs.front());
                    for (size_t i = 1; i < songs.size(); ++i) {
                        JsBridge::shared().addToQueue(songs[i]);
                    }
                }
            };
            cfg.secondary1Title = artist_.following ? "Following" : "Follow";
            cfg.secondary1Icon = artist_.following ? IconName::Checkmark : IconName::Plus;
            cfg.secondary1Tinted = !artist_.following;
            cfg.onSecondary1 = [artist = artist_] { JsBridge::shared().toggleFollowArtist(artist); };
            cfg.secondary2Title = "Queue";
            cfg.secondary2Icon = IconName::ListBullet;
            cfg.onSecondary2 = [songs = topSongs_] {
                for (const auto &t : songs) {
                    JsBridge::shared().addToQueue(t);
                }
            };
            hero->configure(cfg);
            return hero;
        }

        if (indexPath.section == 1) {
            if (topSongs_.empty()) {
                auto empty = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
                if (loading_) {
                    empty->configure(IconName::MusicMic, "Loading Artist…", "Fetching top songs and albums.");
                } else if (!error_.empty()) {
                    empty->configure(IconName::ExclamationmarkTriangle, "Unable to Load", error_);
                } else {
                    empty->configure(IconName::MusicNote, "No Top Songs", "Check back later for releases.");
                }
                return empty;
            }
            const auto &track = topSongs_[indexPath.item];
            auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
            SongRowCell::Callbacks cb;
            cb.onLikeTap = [id = track.id] { JsBridge::shared().toggleLike(id); };
            cb.onMoreTap = [this, track] {
                presentDetailTrackSheet(owner_, track, owner_.handlers_, "", false);
            };
            cell->configure(
                track, !currentTrackId_.empty() && track.id == currentTrackId_,
                std::nullopt, true, true, true, std::move(cb)
            );
            cell->setShowSeparator(indexPath.item + 1 < topSongs_.size());
            return cell;
        }

        auto cell = cv.dequeueReusableCell<ArtworkCell>(ArtworkCell::kReuseIdentifier, indexPath);
        cell->configure(albums_[indexPath.item]);
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind != SectionHeaderView::kElementKind) {
            return nullptr;
        }
        auto h = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (h) {
            if (indexPath.section == 1) {
                h->configure("Top Songs", topSongs_.empty() ? "" : std::to_string(topSongs_.size()));
            } else {
                h->configure("Albums", std::to_string(albums_.size()));
            }
        }
        return h;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            return false;
        }
        if (indexPath.section == 1 && topSongs_.empty()) {
            return false;
        }
        return true;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 1 && indexPath.item < topSongs_.size()) {
            JsBridge::shared().playTrack(topSongs_[indexPath.item]);
        } else if (indexPath.section == 2 && indexPath.item < albums_.size() && owner_.handlers_.onOpenAlbum) {
            owner_.handlers_.onOpenAlbum(albums_[indexPath.item].id);
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &indexPaths, ipr::Point
    ) override {
        if (indexPaths.empty()) {
            return nullptr;
        }
        const auto &ip = indexPaths.front();
        const auto menu = makeMenuHandlers(owner_.handlers_);
        if (ip.section == 1 && ip.item < topSongs_.size()) {
            return ContextMenus::buildSongConfiguration(topSongs_[ip.item], menu);
        }
        if (ip.section == 2 && ip.item < albums_.size()) {
            return ContextMenus::buildAlbumConfiguration(albums_[ip.item], menu);
        }
        return nullptr;
    }

    std::shared_ptr<uiui::CollectionLayoutSection> makeSection(size_t section) const {
        using Dim = uiui::CollectionLayoutDimension;
        if (section == 0) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::estimated(320.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::estimated(320.0)}, {item}
            );
            return uiui::CollectionLayoutSection::make(group);
        }
        if (section == 1) {
            auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
                {Dim::fractionalWidth(1.0), Dim::absolute(36.0)},
                SectionHeaderView::kElementKind, uiui::RectAlignment::Top
            );
            if (topSongs_.empty()) {
                auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(140.0)});
                auto group = uiui::CollectionLayoutGroup::vertical(
                    {Dim::fractionalWidth(1.0), Dim::absolute(140.0)}, {item}
                );
                auto sec = uiui::CollectionLayoutSection::make(group);
                sec->setContentInsets({8.0, kHorizontalInset, 12.0, kHorizontalInset});
                sec->setBoundarySupplementaryItems({header});
                return sec;
            }
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(60.0)});
            auto group = uiui::CollectionLayoutGroup::vertical(
                {Dim::fractionalWidth(1.0), Dim::absolute(60.0)}, {item}
            );
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }

        // Section 2: Horizontal Albums shelf
        auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
            {Dim::fractionalWidth(1.0), Dim::absolute(38.0)},
            SectionHeaderView::kElementKind, uiui::RectAlignment::Top
        );
        auto item = uiui::CollectionLayoutItem::make({Dim::absolute(152.0), Dim::absolute(202.0)});
        auto group = uiui::CollectionLayoutGroup::horizontal(
            {Dim::absolute(152.0), Dim::absolute(202.0)}, {item}
        );
        auto sec = uiui::CollectionLayoutSection::make(group);
        sec->setOrthogonalScrollingBehavior(
            uiui::CollectionLayoutSectionOrthogonalScrollingBehavior::ContinuousGroupLeadingBoundary
        );
        sec->setInterGroupSpacing(12.0);
        sec->setContentInsets({4.0, kHorizontalInset, 18.0, kHorizontalInset});
        sec->setBoundarySupplementaryItems({header});
        return sec;
    }

    private:
    ArtistDetailViewController &owner_;
    ArtistSummary artist_;
    std::vector<Track> topSongs_;
    std::vector<AlbumSummary> albums_;
    std::string currentTrackId_;
    std::string error_;
    bool hasData_ = false;
    bool loading_ = false;
};

ArtistDetailViewController::ArtistDetailViewController(std::string artistId, std::string artistName)
    : artistId_(std::move(artistId)), artistName_(std::move(artistName)) {
    setTitle(artistName_.empty() ? "Artist" : artistName_);
}

ArtistDetailViewController::~ArtistDetailViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void ArtistDetailViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void ArtistDetailViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    navigationItem()->setTitle(artistName_.empty() ? "Artist" : artistName_);
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Never);

    adapter_ = std::make_shared<Adapter>(*this);
    std::weak_ptr<ArtistDetailViewController> weakSelf =
        std::static_pointer_cast<ArtistDetailViewController>(shared_from_this());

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
    collectionView_->registerCellClass<DetailHeroCell>(kHeroCellId);
    collectionView_->registerCellClass<DetailEmptyCell>(kEmptyCellId);
    collectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    collectionView_->registerCellClass<ArtworkCell>(ArtworkCell::kReuseIdentifier);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Large);
    spinner_->setHidesWhenStopped(true);
    view()->addSubview(spinner_);

    adapter_->update(AppState::shared());
    collectionView_->reloadData();
    if (adapter_->isLoading()) {
        spinner_->startAnimating();
    }

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Detail | StateDirty::Library | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
    JsBridge::shared().fetchArtistDetail(artistId_, artistName_);
    updateColors();
}

void ArtistDetailViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
}

void ArtistDetailViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    const auto bounds = view()->bounds();
    if (collectionView_) {
        collectionView_->setFrame(bounds);
        auto inset = collectionView_->contentInset();
        inset.bottom_ = computeExtraBottomInset(collectionView_);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
    if (spinner_) {
        spinner_->setFrame({(bounds.size.width - 36.0) * 0.5, (bounds.size.height - 36.0) * 0.5, 36.0, 36.0});
    }
}

void ArtistDetailViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void ArtistDetailViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void ArtistDetailViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void ArtistDetailViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Detail) || hasDirty(dirty, StateDirty::Library) ||
        hasDirty(dirty, StateDirty::Playback)) {
        adapter_->update(state);
        collectionView_->reloadData();
        if (spinner_) {
            if (adapter_->isLoading()) {
                spinner_->startAnimating();
            } else {
                spinner_->stopAnimating();
            }
        }
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback)) {
        view()->setNeedsLayout();
    }
}

// ============================================================================
// 4. StatsViewController (NO streak modals per repo policy — real stats only)
// ============================================================================
class StatsViewController::Adapter final : public uiui::CollectionViewDataSource,
                                             public uiui::CollectionViewDelegate {
    public:
    explicit Adapter(StatsViewController &owner) : owner_(owner) {}

    void update(const AppState &state) {
        stats_ = state.stats;
        currentTrackId_ = state.playback.hasTrack ? state.playback.currentTrack.id : std::string{};
        maxArtistPlays_ = 0;
        for (const auto &a : stats_.topArtists) {
            maxArtistPlays_ = std::max(maxArtistPlays_, a.playCount);
        }
        maxDayMinutes_ = 0;
        for (const auto &d : stats_.recentDays) {
            maxDayMinutes_ = std::max(maxDayMinutes_, d.minutes);
        }
    }

    bool isLoading() const {
        return stats_.loading && stats_.totalPlays == 0 && stats_.topArtists.empty();
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 4;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t section) override {
        switch (section) {
            case 0:
                return 4; // 2x2 metrics: Plays, Listening Time, Top Artist, Unique Tracks
            case 1:
                return stats_.topArtists.empty() ? 1 : stats_.topArtists.size();
            case 2:
                return stats_.topTracks.empty() ? 1 : stats_.topTracks.size();
            case 3:
                return stats_.recentDays.empty() ? 1 : stats_.recentDays.size();
            default:
                return 0;
        }
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 0) {
            auto cell = cv.dequeueReusableCell<StatMetricCell>(kStatMetricCellId, indexPath);
            switch (indexPath.item) {
                case 0:
                    cell->configure(IconName::PlayFill, "Plays", std::to_string(stats_.totalPlays));
                    break;
                case 1:
                    cell->configure(IconName::Clock, "Listening Time", formatMinutesLabel(stats_.totalMinutes));
                    break;
                case 2:
                    cell->configure(
                        IconName::MusicMic, "Top Artist",
                        stats_.topArtists.empty() ? "—" : stats_.topArtists.front().name
                    );
                    break;
                case 3:
                default:
                    cell->configure(IconName::MusicNote, "Unique Tracks", std::to_string(stats_.uniqueTracks));
                    break;
            }
            return cell;
        }
        if (indexPath.section == 1) {
            if (stats_.topArtists.empty()) {
                auto e = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
                e->configure(IconName::MusicMic, "No Artist Stats Yet", "Listen to tracks to populate top artists.");
                return e;
            }
            auto cell = cv.dequeueReusableCell<TopArtistBarCell>(kTopArtistCellId, indexPath);
            cell->configure(indexPath.item + 1, stats_.topArtists[indexPath.item], maxArtistPlays_);
            return cell;
        }
        if (indexPath.section == 2) {
            if (stats_.topTracks.empty()) {
                auto e = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
                e->configure(IconName::MusicNote, "No Top Tracks Yet", "Play music to track your favorites.");
                return e;
            }
            const auto &track = stats_.topTracks[indexPath.item];
            auto cell = cv.dequeueReusableCell<SongRowCell>(SongRowCell::kReuseIdentifier, indexPath);
            SongRowCell::Callbacks cb;
            cb.onLikeTap = [id = track.id] { JsBridge::shared().toggleLike(id); };
            cb.onMoreTap = [this, track] {
                presentDetailTrackSheet(owner_, track, owner_.handlers_, "", false);
            };
            cell->configure(
                track, !currentTrackId_.empty() && track.id == currentTrackId_,
                static_cast<int>(indexPath.item + 1), true, true, true, std::move(cb)
            );
            cell->setShowSeparator(indexPath.item + 1 < stats_.topTracks.size());
            return cell;
        }
        if (stats_.recentDays.empty()) {
            auto e = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
            e->configure(IconName::ChartBarFill, "No Daily Activity", "Your recent listening log appears here.");
            return e;
        }
        auto cell = cv.dequeueReusableCell<DailyLogRowCell>(kDailyLogCellId, indexPath);
        cell->configure(stats_.recentDays[indexPath.item], maxDayMinutes_);
        return cell;
    }

    std::shared_ptr<uiui::CollectionReusableView> viewForSupplementaryElementOfKind(
        uiui::CollectionView &cv, const std::string &kind, const uiui::IndexPath &indexPath
    ) override {
        if (kind != SectionHeaderView::kElementKind) {
            return nullptr;
        }
        auto h = std::dynamic_pointer_cast<SectionHeaderView>(
            cv.dequeueReusableSupplementaryView(kind, SectionHeaderView::kReuseIdentifier, indexPath)
        );
        if (!h) {
            return nullptr;
        }
        switch (indexPath.section) {
            case 1:
                h->configure("Top Artists");
                break;
            case 2:
                h->configure("Top Tracks");
                break;
            case 3:
                h->configure("Daily Log");
                break;
            default:
                h->configure("");
                break;
        }
        return h;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &indexPath) override {
        if (indexPath.section == 1) {
            return !stats_.topArtists.empty();
        }
        if (indexPath.section == 2) {
            return !stats_.topTracks.empty();
        }
        return false;
    }

    void didSelectItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        cv.deselectItemAtIndexPath(indexPath, true);
        if (indexPath.section == 1 && indexPath.item < stats_.topArtists.size() && owner_.handlers_.onOpenArtist) {
            const auto &a = stats_.topArtists[indexPath.item];
            owner_.handlers_.onOpenArtist(a.id, a.name);
        } else if (indexPath.section == 2 && indexPath.item < stats_.topTracks.size()) {
            JsBridge::shared().playTrack(stats_.topTracks[indexPath.item]);
        }
    }

    bool implementsContextMenuConfiguration() const override {
        return true;
    }

    std::shared_ptr<uiui::ContextMenuConfiguration> contextMenuConfigurationForItemsAtIndexPaths(
        uiui::CollectionView &, const std::vector<uiui::IndexPath> &indexPaths, ipr::Point
    ) override {
        if (indexPaths.empty() || indexPaths.front().section != 2 || stats_.topTracks.empty()) {
            return nullptr;
        }
        const size_t idx = indexPaths.front().item;
        if (idx >= stats_.topTracks.size()) {
            return nullptr;
        }
        return ContextMenus::buildSongConfiguration(stats_.topTracks[idx], makeMenuHandlers(owner_.handlers_));
    }

    std::shared_ptr<uiui::CollectionLayoutSection> makeSection(size_t section) const {
        using Dim = uiui::CollectionLayoutDimension;
        if (section == 0) {
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(0.5), Dim::fractionalHeight(1.0)});
            auto row = uiui::CollectionLayoutGroup::horizontal(
                {Dim::fractionalWidth(1.0), Dim::absolute(92.0)}, item, 2
            );
            row->setInterItemSpacing(uiui::CollectionLayoutSpacing::fixed(10.0));
            auto sec = uiui::CollectionLayoutSection::make(row);
            sec->setInterGroupSpacing(10.0);
            sec->setContentInsets({12.0, kHorizontalInset, 12.0, kHorizontalInset});
            return sec;
        }
        auto header = uiui::CollectionLayoutBoundarySupplementaryItem::make(
            {Dim::fractionalWidth(1.0), Dim::absolute(36.0)},
            SectionHeaderView::kElementKind, uiui::RectAlignment::Top
        );
        if (section == 1) {
            const bool empty = stats_.topArtists.empty();
            const double h = empty ? 140.0 : 62.0;
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(h)});
            auto group = uiui::CollectionLayoutGroup::vertical({Dim::fractionalWidth(1.0), Dim::absolute(h)}, {item});
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setInterGroupSpacing(8.0);
            sec->setContentInsets({4.0, kHorizontalInset, 12.0, kHorizontalInset});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        if (section == 2) {
            const bool empty = stats_.topTracks.empty();
            const double h = empty ? 140.0 : 60.0;
            auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(h)});
            auto group = uiui::CollectionLayoutGroup::vertical({Dim::fractionalWidth(1.0), Dim::absolute(h)}, {item});
            auto sec = uiui::CollectionLayoutSection::make(group);
            sec->setContentInsets({4.0, empty ? kHorizontalInset : 0.0, 12.0, empty ? kHorizontalInset : 0.0});
            sec->setBoundarySupplementaryItems({header});
            return sec;
        }
        const bool empty = stats_.recentDays.empty();
        const double h = empty ? 140.0 : 50.0;
        auto item = uiui::CollectionLayoutItem::make({Dim::fractionalWidth(1.0), Dim::absolute(h)});
        auto group = uiui::CollectionLayoutGroup::vertical({Dim::fractionalWidth(1.0), Dim::absolute(h)}, {item});
        auto sec = uiui::CollectionLayoutSection::make(group);
        sec->setInterGroupSpacing(6.0);
        sec->setContentInsets({4.0, kHorizontalInset, 16.0, kHorizontalInset});
        sec->setBoundarySupplementaryItems({header});
        return sec;
    }

    private:
    StatsViewController &owner_;
    StatsState stats_;
    std::string currentTrackId_;
    int64_t maxArtistPlays_ = 0;
    int64_t maxDayMinutes_ = 0;
};

StatsViewController::StatsViewController() {
    setTitle("Listening Stats");
}

StatsViewController::~StatsViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void StatsViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void StatsViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    navigationItem()->setTitle("Listening Stats");
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Never);

    adapter_ = std::make_shared<Adapter>(*this);
    std::weak_ptr<StatsViewController> weakSelf =
        std::static_pointer_cast<StatsViewController>(shared_from_this());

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
    collectionView_->registerCellClass<StatMetricCell>(kStatMetricCellId);
    collectionView_->registerCellClass<TopArtistBarCell>(kTopArtistCellId);
    collectionView_->registerCellClass<SongRowCell>(SongRowCell::kReuseIdentifier);
    collectionView_->registerCellClass<DailyLogRowCell>(kDailyLogCellId);
    collectionView_->registerCellClass<DetailEmptyCell>(kEmptyCellId);
    collectionView_->registerSupplementaryViewClass<SectionHeaderView>(
        SectionHeaderView::kElementKind, SectionHeaderView::kReuseIdentifier
    );
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Large);
    spinner_->setHidesWhenStopped(true);
    view()->addSubview(spinner_);

    adapter_->update(AppState::shared());
    collectionView_->reloadData();
    if (adapter_->isLoading()) {
        spinner_->startAnimating();
    }

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Stats | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
    JsBridge::shared().fetchStats();
    updateColors();
}

void StatsViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
}

void StatsViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    const auto bounds = view()->bounds();
    if (collectionView_) {
        collectionView_->setFrame(bounds);
        auto inset = collectionView_->contentInset();
        inset.bottom_ = computeExtraBottomInset(collectionView_);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
    if (spinner_) {
        spinner_->setFrame({(bounds.size.width - 36.0) * 0.5, (bounds.size.height - 36.0) * 0.5, 36.0, 36.0});
    }
}

void StatsViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void StatsViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void StatsViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void StatsViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Stats) || hasDirty(dirty, StateDirty::Playback)) {
        adapter_->update(state);
        collectionView_->reloadData();
        if (spinner_) {
            if (adapter_->isLoading()) {
                spinner_->startAnimating();
            } else {
                spinner_->stopAnimating();
            }
        }
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback)) {
        view()->setNeedsLayout();
    }
}

// ============================================================================
// 5. ReviewsViewController (dev-only via AppState::auth.isAuthorizedDev)
// ============================================================================
class ReviewsViewController::Adapter final : public uiui::CollectionViewDataSource,
                                               public uiui::CollectionViewDelegate {
    public:
    void update(const AppState &state) {
        allowed_ = state.auth.isAuthorizedDev;
        loading_ = state.reviews.loading;
        error_ = state.reviews.errorMessage;
        items_ = allowed_ ? state.reviews.items : std::vector<ReviewItem>{};
    }

    bool isLoading() const {
        return allowed_ && loading_ && items_.empty();
    }

    size_t numberOfSections(uiui::CollectionView &) override {
        return 1;
    }

    size_t numberOfItemsInSection(uiui::CollectionView &, size_t) override {
        return std::max<size_t>(1, items_.size());
    }

    std::shared_ptr<uiui::CollectionViewCell>
    cellForItemAtIndexPath(uiui::CollectionView &cv, const uiui::IndexPath &indexPath) override {
        if (!allowed_) {
            auto e = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
            e->configure(
                IconName::InfoCircle, "Developer Access Required",
                "Community reviews moderation is limited to authorized developers."
            );
            return e;
        }
        if (items_.empty()) {
            auto e = cv.dequeueReusableCell<DetailEmptyCell>(kEmptyCellId, indexPath);
            if (loading_) {
                e->configure(IconName::Star, "Loading Reviews…", "Fetching feedback submissions.");
            } else if (!error_.empty()) {
                e->configure(IconName::ExclamationmarkTriangle, "Error Loading Reviews", error_);
            } else {
                e->configure(IconName::QuoteBubble, "No Reviews", "No submissions match this filter.");
            }
            return e;
        }
        auto card = cv.dequeueReusableCell<ReviewCardCell>(kReviewCardCellId, indexPath);
        card->configure(items_[indexPath.item]);
        return card;
    }

    bool shouldHighlightItemAtIndexPath(uiui::CollectionView &, const uiui::IndexPath &) override {
        return false;
    }

    std::shared_ptr<uiui::CollectionLayoutSection> makeSection() const {
        using Dim = uiui::CollectionLayoutDimension;
        const bool empty = !allowed_ || items_.empty();
        auto item = uiui::CollectionLayoutItem::make(
            {Dim::fractionalWidth(1.0), empty ? Dim::absolute(140.0) : Dim::estimated(128.0)}
        );
        auto group = uiui::CollectionLayoutGroup::vertical(
            {Dim::fractionalWidth(1.0), empty ? Dim::absolute(140.0) : Dim::estimated(128.0)}, {item}
        );
        auto sec = uiui::CollectionLayoutSection::make(group);
        sec->setInterGroupSpacing(10.0);
        sec->setContentInsets({8.0, kHorizontalInset, 16.0, kHorizontalInset});
        return sec;
    }

    private:
    std::vector<ReviewItem> items_;
    std::string error_;
    bool allowed_ = false;
    bool loading_ = false;
};

ReviewsViewController::ReviewsViewController() {
    setTitle("Reviews");
}

ReviewsViewController::~ReviewsViewController() {
    if (stateSub_ != 0) {
        AppState::shared().unsubscribe(stateSub_);
        stateSub_ = 0;
    }
}

void ReviewsViewController::loadView() {
    auto root = std::make_shared<uiui::View>();
    root->setBackgroundColor(uiui::Color::systemGroupedBackground());
    setView(root);
}

void ReviewsViewController::viewDidLoad() {
    uiui::ViewController::viewDidLoad();
    navigationItem()->setTitle("Reviews");
    navigationItem()->setLargeTitleDisplayMode(uiui::LargeTitleDisplayMode::Never);

    std::weak_ptr<ReviewsViewController> weakSelf =
        std::static_pointer_cast<ReviewsViewController>(shared_from_this());

    if (AppState::shared().auth.isAuthorizedDev) {
        addItem_ = std::make_shared<uiui::BarButtonItem>();
        addItem_->setIdentifier("reviews.add");
        addItem_->setImage(
            systemIcon(IconName::Plus, 17.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Large)
        );
        addItem_->setAction([weakSelf] {
            if (auto self = weakSelf.lock(); self && self->handlers_.onOpenReviewSubmit) {
                self->handlers_.onOpenReviewSubmit();
            }
        });
        navigationItem()->setRightBarButtonItem(addItem_);
    }

    static constexpr std::array<const char *, 4> kFilterKeys = {"all", "5star", "ai", "general"};
    filterSegment_ = std::make_shared<uiui::SegmentedControl>();
    filterSegment_->setSegments({{"All", nullptr}, {"5-Star", nullptr}, {"AI", nullptr}, {"General", nullptr}});
    size_t initialIdx = 0;
    for (size_t i = 0; i < kFilterKeys.size(); ++i) {
        if (AppState::shared().reviews.filter == kFilterKeys[i]) {
            initialIdx = i;
            break;
        }
    }
    filterSegment_->setSelectedSegmentIndex(initialIdx, false);
    filterSegment_->setHidden(!AppState::shared().auth.isAuthorizedDev);
    filterSegment_->addAction(
        [weakSelf](const std::shared_ptr<uiui::Control> &sender) {
            if (auto self = weakSelf.lock()) {
                auto seg = std::static_pointer_cast<uiui::SegmentedControl>(sender);
                const size_t idx = seg->selectedSegmentIndex().value_or(0);
                if (idx < kFilterKeys.size()) {
                    AppState::shared().reviews.filter = kFilterKeys[idx];
                    JsBridge::shared().fetchReviews(kFilterKeys[idx]);
                }
            }
        },
        uiui::ControlEvent::ValueChanged
    );

    adapter_ = std::make_shared<Adapter>();
    auto layout = std::make_shared<uiui::CollectionViewCompositionalLayout>(
        [weakSelf](size_t, const uiui::CollectionLayoutEnvironment &)
            -> std::shared_ptr<uiui::CollectionLayoutSection> {
            if (auto self = weakSelf.lock(); self && self->adapter_) {
                return self->adapter_->makeSection();
            }
            return nullptr;
        }
    );
    collectionView_ = std::make_shared<uiui::CollectionView>(layout);
    collectionView_->setAlwaysBounceVertical(true);
    collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    collectionView_->registerCellClass<ReviewCardCell>(kReviewCardCellId);
    collectionView_->registerCellClass<DetailEmptyCell>(kEmptyCellId);
    collectionView_->setDataSource(adapter_);
    collectionView_->setDelegate(adapter_);
    view()->addSubview(collectionView_);
    view()->addSubview(filterSegment_);
    setContentScrollView(collectionView_, uiui::ScreenEdge::Top | uiui::ScreenEdge::Bottom);

    spinner_ = std::make_shared<uiui::ActivityIndicatorView>(uiui::ActivityIndicatorViewStyle::Large);
    spinner_->setHidesWhenStopped(true);
    view()->addSubview(spinner_);

    adapter_->update(AppState::shared());
    collectionView_->reloadData();
    if (adapter_->isLoading()) {
        spinner_->startAnimating();
    }

    stateSub_ = AppState::shared().subscribe(
        StateDirty::Reviews | StateDirty::Auth | StateDirty::Playback | StateDirty::Environment,
        [weakSelf](const AppState &state, StateDirty dirty) {
            if (auto self = weakSelf.lock()) {
                self->applyState(state, dirty);
            }
        }
    );
    if (AppState::shared().auth.isAuthorizedDev) {
        JsBridge::shared().fetchReviews(AppState::shared().reviews.filter);
    }
    updateColors();
}

void ReviewsViewController::viewWillAppear(bool animated) {
    uiui::ViewController::viewWillAppear(animated);
}

void ReviewsViewController::viewDidLayoutSubviews() {
    uiui::ViewController::viewDidLayoutSubviews();
    const auto bounds = view()->bounds();
    const auto safe = view()->safeAreaInsets();
    const bool showFilter = filterSegment_ && !filterSegment_->isHidden();
    if (showFilter) {
        filterSegment_->setFrame(
            {kHorizontalInset, safe.top + 8.0, std::max(0.0, bounds.size.width - kHorizontalInset * 2.0), 32.0}
        );
    }
    if (collectionView_) {
        collectionView_->setFrame(bounds);
        auto inset = collectionView_->contentInset();
        inset.top_ = showFilter ? 48.0 : 0.0;
        inset.bottom_ = computeExtraBottomInset(collectionView_);
        if (inset != collectionView_->contentInset()) {
            collectionView_->setContentInset(inset);
        }
    }
    if (spinner_) {
        spinner_->setFrame({(bounds.size.width - 36.0) * 0.5, (bounds.size.height - 36.0) * 0.5, 36.0, 36.0});
    }
}

void ReviewsViewController::viewSafeAreaInsetsDidChange() {
    uiui::ViewController::viewSafeAreaInsetsDidChange();
    view()->setNeedsLayout();
}

void ReviewsViewController::traitCollectionDidChange(const uiui::TraitCollection &previous) {
    uiui::ViewController::traitCollectionDidChange(previous);
    updateColors();
}

void ReviewsViewController::updateColors() {
    view()->setBackgroundColor(uiui::Color::systemGroupedBackground());
    if (collectionView_) {
        collectionView_->setBackgroundColor(uiui::Color::systemGroupedBackground());
    }
}

void ReviewsViewController::applyState(const AppState &state, StateDirty dirty) {
    if (!adapter_ || !collectionView_) {
        return;
    }
    if (hasDirty(dirty, StateDirty::Auth) && filterSegment_) {
        filterSegment_->setHidden(!state.auth.isAuthorizedDev);
    }
    if (hasDirty(dirty, StateDirty::Reviews) || hasDirty(dirty, StateDirty::Auth)) {
        adapter_->update(state);
        collectionView_->reloadData();
        if (spinner_) {
            if (adapter_->isLoading()) {
                spinner_->startAnimating();
            } else {
                spinner_->stopAnimating();
            }
        }
    }
    if (hasDirty(dirty, StateDirty::Environment) || hasDirty(dirty, StateDirty::Playback) ||
        hasDirty(dirty, StateDirty::Auth)) {
        view()->setNeedsLayout();
    }
}

} // namespace dtunes::ui

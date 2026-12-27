#pragma once

#include "UiUi/Controllers/ViewController.h"
#include "UiUi/Views/ActivityIndicatorView/ActivityIndicatorView.h"
#include "UiUi/Views/Button/Button.h"
#include "UiUi/Views/CollectionView/CollectionView.h"
#include "UiUi/Views/ImageView/ImageView.h"
#include "UiUi/Views/Label/Label.h"
#include "UiUi/Views/SegmentedControl/SegmentedControl.h"
#include "UiUi/Views/VisualEffectView/VisualEffectView.h"
#include "components/ContextMenus.h"
#include "core/AppState.h"
#include <functional>
#include <memory>
#include <string>

namespace dtunes::ui {

// Search tab: Glass search pill + InputOverlay, 4-segment filter bar (All/Songs/Albums/Artists),
// Recent Searches InsetGrouped list with Clear & swipe-to-delete, and Top Result / Songs / Albums / Artists.
class SearchViewController : public uiui::ViewController {
    public:
    struct Handlers {
        std::function<void(const std::string &albumId)> onOpenAlbum;
        std::function<void(const std::string &artistId, const std::string &artistName)> onOpenArtist;
        std::function<void(const Track &track)> onOpenPlaylistSelector;
        std::function<void(const std::string &contextId, const std::string &label)> onReportAiIssue;
    };

    SearchViewController();
    ~SearchViewController() override;

    void setHandlers(Handlers handlers) {
        handlers_ = std::move(handlers);
    }

    void focusSearchInput();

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
    void applyState(const AppState &state, StateDirty dirty);
    void syncSearchOverlay(bool visible, bool focused = false);
    void submitQuery(std::string_view query);
    void updateFilterFromSegment();
    void layoutChrome();
    ContextMenuHandlers menuHandlers() const;

    Handlers handlers_;
    AppState::ListenerId stateSub_ = 0;
    std::string queryText_;
    bool searchFocused_ = false;
    bool viewVisible_ = false;

    std::shared_ptr<uiui::VisualEffectView> searchPill_;
    std::shared_ptr<uiui::ImageView> searchIcon_;
    std::shared_ptr<uiui::View> searchInputAnchor_;
    std::shared_ptr<uiui::Button> clearButton_;
    std::shared_ptr<uiui::Button> cancelButton_;
    std::shared_ptr<uiui::SegmentedControl> filterSegment_;
    std::shared_ptr<uiui::CollectionView> collectionView_;
    std::shared_ptr<Adapter> adapter_;
    std::shared_ptr<uiui::ActivityIndicatorView> spinner_;
    std::shared_ptr<uiui::Label> emptyLabel_;
};

} // namespace dtunes::ui

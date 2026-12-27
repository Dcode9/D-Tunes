#include "components/ContextMenus.h"

#include "UiUi/Menus/Action/Action.h"
#include "core/Icons.h"
#include "core/JsBridge.h"
#include <vector>

namespace dtunes::ui::ContextMenus {

namespace {
std::shared_ptr<const uiui::Image> menuIcon(std::string_view name) {
    return systemIcon(name, 16.0, uiui::ImageSymbolWeight::Medium, uiui::ImageSymbolScale::Medium);
}
} // namespace

std::shared_ptr<uiui::Menu> buildSongMenu(
    const Track &track,
    const ContextMenuHandlers &handlers,
    bool includeRemoveFromPlaylist,
    bool includeRemoveFromQueue
) {
    // Queue & playlist actions (inline top group)
    auto playNext = uiui::Action::create(
        "Play Next",
        menuIcon(IconName::PlayCircleFill),
        "song.playNext",
        [track](uiui::Action &) { JsBridge::shared().addNext(track); }
    );
    auto addToQueue = uiui::Action::create(
        "Add to Queue",
        menuIcon(IconName::ListBullet),
        "song.addToQueue",
        [track](uiui::Action &) { JsBridge::shared().addToQueue(track); }
    );
    std::vector<std::shared_ptr<uiui::MenuElement>> queueElements{playNext, addToQueue};
    if (handlers.onOpenPlaylistSelector) {
        auto onSelect = handlers.onOpenPlaylistSelector;
        queueElements.push_back(uiui::Action::create(
            "Add to Playlist",
            menuIcon(IconName::PlusCircle),
            "song.addToPlaylist",
            [track, onSelect](uiui::Action &) { onSelect(track); }
        ));
    }

    // Library / Offline actions (inline middle group)
    auto likeAction = uiui::Action::create(
        track.liked ? "Unlike" : "Like",
        menuIcon(track.liked ? IconName::HeartFill : IconName::Heart),
        "song.toggleLike",
        [trackId = track.id](uiui::Action &) { JsBridge::shared().toggleLike(trackId); }
    );
    likeAction->setState(track.liked ? uiui::MenuElementState::On : uiui::MenuElementState::Off);

    auto downloadAction = uiui::Action::create(
        track.downloaded ? "Remove Offline" : "Download Offline",
        menuIcon(track.downloaded ? IconName::Trash : IconName::ArrowDownCircle),
        "song.toggleOffline",
        [track](uiui::Action &) { JsBridge::shared().toggleOfflineDownload(track); }
    );
    if (track.downloaded) {
        downloadAction->setAttributes(uiui::MenuElementAttributes::Destructive);
    }

    std::vector<std::shared_ptr<uiui::MenuElement>> sections;
    sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(queueElements)));
    sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, {likeAction, downloadAction}));

    // Navigation actions
    std::vector<std::shared_ptr<uiui::MenuElement>> navElements;
    if (handlers.onGoToAlbum && !track.albumId.empty()) {
        auto onAlbum = handlers.onGoToAlbum;
        navElements.push_back(uiui::Action::create(
            "Go to Album",
            menuIcon(IconName::OpticalDisc),
            "song.goToAlbum",
            [albumId = track.albumId, onAlbum](uiui::Action &) { onAlbum(albumId); }
        ));
    }
    if (handlers.onGoToArtist && (!track.artistId.empty() || !track.artist.empty())) {
        auto onArtist = handlers.onGoToArtist;
        navElements.push_back(uiui::Action::create(
            "Go to Artist",
            menuIcon(IconName::PersonCircle),
            "song.goToArtist",
            [artistId = track.artistId, artistName = track.artist, onArtist](uiui::Action &) {
                onArtist(artistId, artistName);
            }
        ));
    }
    if (!navElements.empty()) {
        sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(navElements)));
    }

    // Feedback & destructive actions
    std::vector<std::shared_ptr<uiui::MenuElement>> trailingElements;
    trailingElements.push_back(uiui::Action::create(
        track.disliked ? "Undo Don't Recommend" : "Don't Recommend",
        menuIcon(IconName::HandSlash),
        "song.toggleDislike",
        [trackId = track.id](uiui::Action &) { JsBridge::shared().toggleDislike(trackId); }
    ));

    if (handlers.onReportAiIssue) {
        auto onReport = handlers.onReportAiIssue;
        const std::string label = track.title.empty() ? "Song" : track.title;
        trailingElements.push_back(uiui::Action::create(
            "Report AI Output",
            menuIcon(IconName::ExclamationmarkTriangle),
            "song.reportAi",
            [id = track.id, label, onReport](uiui::Action &) { onReport(id, label); }
        ));
    }

    if (includeRemoveFromPlaylist && handlers.onRemoveFromCurrentPlaylist) {
        auto onRemove = handlers.onRemoveFromCurrentPlaylist;
        auto removeAction = uiui::Action::create(
            "Remove from Playlist",
            menuIcon(IconName::Trash),
            "song.removeFromPlaylist",
            [track, onRemove](uiui::Action &) { onRemove(track); }
        );
        removeAction->setAttributes(uiui::MenuElementAttributes::Destructive);
        trailingElements.push_back(removeAction);
    }

    if (includeRemoveFromQueue && handlers.onRemoveFromQueue) {
        auto onRemove = handlers.onRemoveFromQueue;
        auto removeAction = uiui::Action::create(
            "Remove from Queue",
            menuIcon(IconName::MinusCircleFill),
            "song.removeFromQueue",
            [track, onRemove](uiui::Action &) { onRemove(track); }
        );
        removeAction->setAttributes(uiui::MenuElementAttributes::Destructive);
        trailingElements.push_back(removeAction);
    }

    sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(trailingElements)));

    return uiui::Menu::create(track.title, std::move(sections));
}

std::shared_ptr<uiui::ContextMenuConfiguration> buildSongConfiguration(
    const Track &track,
    const ContextMenuHandlers &handlers,
    bool includeRemoveFromPlaylist,
    bool includeRemoveFromQueue
) {
    return uiui::ContextMenuConfiguration::create(
        "dtunes.menu.song." + track.id,
        [track, handlers, includeRemoveFromPlaylist, includeRemoveFromQueue](
            const std::vector<std::shared_ptr<uiui::MenuElement>> &
        ) {
            return buildSongMenu(track, handlers, includeRemoveFromPlaylist, includeRemoveFromQueue);
        }
    );
}

std::shared_ptr<uiui::Menu> buildPlaylistMenu(
    const PlaylistSummary &playlist,
    const ContextMenuHandlers &handlers
) {
    std::vector<std::shared_ptr<uiui::MenuElement>> playElements{
        uiui::Action::create(
            "Play All",
            menuIcon(IconName::PlayFill),
            "playlist.playAll",
            [name = playlist.name](uiui::Action &) { JsBridge::shared().playPlaylist(name); }
        ),
        uiui::Action::create(
            "Play Next",
            menuIcon(IconName::PlayCircleFill),
            "playlist.playNext",
            [name = playlist.name](uiui::Action &) { JsBridge::shared().addPlaylistNext(name); }
        ),
        uiui::Action::create(
            "Add to Queue",
            menuIcon(IconName::ListBullet),
            "playlist.addToQueue",
            [name = playlist.name](uiui::Action &) { JsBridge::shared().addPlaylistToQueue(name); }
        ),
    };

    std::vector<std::shared_ptr<uiui::MenuElement>> sections;
    sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(playElements)));

    const bool isSystemPlaylist =
        playlist.name == "Liked Songs" ||
        playlist.name == "Downloads" ||
        playlist.name == "History" ||
        playlist.name == "Recently Played";
    std::vector<std::shared_ptr<uiui::MenuElement>> manageElements;
    if (!isSystemPlaylist && handlers.onEditPlaylist) {
        auto onEdit = handlers.onEditPlaylist;
        manageElements.push_back(uiui::Action::create(
            "Edit Playlist",
            menuIcon(IconName::Pencil),
            "playlist.edit",
            [playlist, onEdit](uiui::Action &) { onEdit(playlist); }
        ));
    }
    if (!isSystemPlaylist && handlers.onConfirmDeletePlaylist) {
        auto onDelete = handlers.onConfirmDeletePlaylist;
        auto del = uiui::Action::create(
            "Delete Playlist",
            menuIcon(IconName::Trash),
            "playlist.delete",
            [playlist, onDelete](uiui::Action &) { onDelete(playlist); }
        );
        del->setAttributes(uiui::MenuElementAttributes::Destructive);
        manageElements.push_back(del);
    }
    if (!manageElements.empty()) {
        sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(manageElements)));
    }

    return uiui::Menu::create(playlist.name, std::move(sections));
}

std::shared_ptr<uiui::ContextMenuConfiguration> buildPlaylistConfiguration(
    const PlaylistSummary &playlist,
    const ContextMenuHandlers &handlers
) {
    return uiui::ContextMenuConfiguration::create(
        "dtunes.menu.playlist." + playlist.name,
        [playlist, handlers](const std::vector<std::shared_ptr<uiui::MenuElement>> &) {
            return buildPlaylistMenu(playlist, handlers);
        }
    );
}

std::shared_ptr<uiui::Menu> buildMixMenu(
    const MixCard &mix,
    const ContextMenuHandlers &handlers
) {
    std::vector<std::shared_ptr<uiui::MenuElement>> mainElements{
        uiui::Action::create(
            "Play Mix",
            menuIcon(IconName::PlayFill),
            "mix.play",
            [id = mix.id](uiui::Action &) { JsBridge::shared().playMix(id); }
        ),
        [&] {
            auto saveAct = uiui::Action::create(
                mix.saved ? "Saved in Library" : "Save to Library",
                menuIcon(mix.saved ? IconName::CheckmarkCircleFill : IconName::PlusCircle),
                "mix.save",
                [id = mix.id, saved = mix.saved](uiui::Action &) {
                    if (!saved) JsBridge::shared().saveMixToLibrary(id);
                }
            );
            if (mix.saved) {
                saveAct->setState(uiui::MenuElementState::On);
                saveAct->setAttributes(uiui::MenuElementAttributes::Disabled);
            }
            return saveAct;
        }(),
    };

    std::vector<std::shared_ptr<uiui::MenuElement>> sections;
    sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(mainElements)));

    std::vector<std::shared_ptr<uiui::MenuElement>> feedbackElements;
    if (handlers.onOpenMixFeedback) {
        auto onFeedback = handlers.onOpenMixFeedback;
        feedbackElements.push_back(uiui::Action::create(
            "Give Feedback",
            menuIcon(IconName::HandThumbsDown),
            "mix.feedback",
            [mix, onFeedback](uiui::Action &) { onFeedback(mix); }
        ));
    }
    if (handlers.onReportAiIssue) {
        auto onReport = handlers.onReportAiIssue;
        feedbackElements.push_back(uiui::Action::create(
            "Report AI Output",
            menuIcon(IconName::ExclamationmarkTriangle),
            "mix.reportAi",
            [id = mix.id, title = mix.title, onReport](uiui::Action &) { onReport(id, title); }
        ));
    }
    if (!feedbackElements.empty()) {
        sections.push_back(uiui::Menu::create({}, nullptr, {}, uiui::MenuOptions::DisplayInline, std::move(feedbackElements)));
    }

    return uiui::Menu::create(mix.title, std::move(sections));
}

std::shared_ptr<uiui::ContextMenuConfiguration> buildMixConfiguration(
    const MixCard &mix,
    const ContextMenuHandlers &handlers
) {
    return uiui::ContextMenuConfiguration::create(
        "dtunes.menu.mix." + mix.id,
        [mix, handlers](const std::vector<std::shared_ptr<uiui::MenuElement>> &) {
            return buildMixMenu(mix, handlers);
        }
    );
}

std::shared_ptr<uiui::Menu> buildAlbumMenu(
    const AlbumSummary &album,
    const ContextMenuHandlers &handlers
) {
    std::vector<std::shared_ptr<uiui::MenuElement>> elements{
        uiui::Action::create(
            "Play Next",
            menuIcon(IconName::PlayCircleFill),
            "album.playNext",
            [id = album.id](uiui::Action &) { JsBridge::shared().addAlbumNext(id); }
        ),
        uiui::Action::create(
            "Add to Queue",
            menuIcon(IconName::ListBullet),
            "album.addToQueue",
            [id = album.id](uiui::Action &) { JsBridge::shared().addAlbumToQueue(id); }
        ),
    };

    if (handlers.onGoToArtist && (!album.artistId.empty() || !album.artist.empty())) {
        auto onArtist = handlers.onGoToArtist;
        elements.push_back(uiui::Action::create(
            "Go to Artist",
            menuIcon(IconName::PersonCircle),
            "album.goToArtist",
            [artistId = album.artistId, artistName = album.artist, onArtist](uiui::Action &) {
                onArtist(artistId, artistName);
            }
        ));
    }

    return uiui::Menu::create(album.title, std::move(elements));
}

std::shared_ptr<uiui::ContextMenuConfiguration> buildAlbumConfiguration(
    const AlbumSummary &album,
    const ContextMenuHandlers &handlers
) {
    return uiui::ContextMenuConfiguration::create(
        "dtunes.menu.album." + album.id,
        [album, handlers](const std::vector<std::shared_ptr<uiui::MenuElement>> &) {
            return buildAlbumMenu(album, handlers);
        }
    );
}

} // namespace dtunes::ui::ContextMenus

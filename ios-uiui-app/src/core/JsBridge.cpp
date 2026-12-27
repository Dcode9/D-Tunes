#include "core/JsBridge.h"
#include "core/ImageLoader.h"
#include "core/InputOverlay.h"

#include <algorithm>
#include <cstdlib>
#include <utility>

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#define DTUNES_KEEPALIVE EMSCRIPTEN_KEEPALIVE
#else
#define DTUNES_KEEPALIVE
#endif

#if defined(__EMSCRIPTEN__)
// clang-format off
EM_JS(void, dtunes_js_action, (const char *cmdPtr, const char *argsJsonPtr), {
    var bridge = globalThis.dtunesUiUiBridge;
    if (!bridge || typeof bridge.action !== "function") {
        return;
    }
    var cmd = cmdPtr ? UTF8ToString(cmdPtr) : "";
    var argsJson = argsJsonPtr ? UTF8ToString(argsJsonPtr) : "{}";
    bridge.action(cmd, argsJson);
});

EM_JS(void, dtunes_js_rpc, (int32_t requestId, const char *cmdPtr, const char *argsJsonPtr), {
    var bridge = globalThis.dtunesUiUiBridge;
    if (!bridge || typeof bridge.rpc !== "function") {
        return;
    }
    var cmd = cmdPtr ? UTF8ToString(cmdPtr) : "";
    var argsJson = argsJsonPtr ? UTF8ToString(argsJsonPtr) : "{}";
    bridge.rpc(requestId, cmd, argsJson);
});

EM_JS(void, dtunes_js_request_image, (uint32_t requestId, const char *urlPtr, int32_t bucketPx), {
    var bridge = globalThis.dtunesUiUiBridge;
    if (bridge && typeof bridge.requestImage === "function") {
        bridge.requestImage(requestId, urlPtr ? UTF8ToString(urlPtr) : "", bucketPx);
    }
});

EM_JS(void, dtunes_js_cancel_image, (uint32_t requestId), {
    var bridge = globalThis.dtunesUiUiBridge;
    if (bridge && typeof bridge.cancelImage === "function") {
        bridge.cancelImage(requestId);
    }
});

EM_JS(void, dtunes_js_input_show, (
    int32_t fieldId,
    int32_t kind,
    double x,
    double y,
    double width,
    double height,
    double fontSize,
    int32_t visible,
    int32_t focused,
    const char *placeholderPtr,
    const char *valuePtr,
    int32_t darkMode,
    const char *enterKeyHintPtr
), {
    var bridge = globalThis.dtunesUiUiBridge;
    if (!bridge) {
        return;
    }
    if (!visible) {
        if (typeof bridge.inputHide === "function") {
            bridge.inputHide(fieldId);
        }
        return;
    }
    if (typeof bridge.inputShow === "function") {
        bridge.inputShow(
            fieldId,
            kind,
            x,
            y,
            width,
            height,
            fontSize,
            focused != 0,
            placeholderPtr ? UTF8ToString(placeholderPtr) : "",
            valuePtr ? UTF8ToString(valuePtr) : "",
            darkMode != 0,
            enterKeyHintPtr ? UTF8ToString(enterKeyHintPtr) : "done"
        );
    }
});

EM_JS(void, dtunes_js_open_url, (const char *urlPtr), {
    var url = urlPtr ? UTF8ToString(urlPtr) : "";
    var bridge = globalThis.dtunesUiUiBridge;
    if (bridge && typeof bridge.openUrl === "function") {
        bridge.openUrl(url);
        return;
    }
    if (url && globalThis.location) {
        if (url.charAt(0) === "/") {
            globalThis.location.assign(url);
        } else {
            globalThis.open(url, "_blank", "noopener,noreferrer");
        }
    }
});

EM_JS(void, dtunes_js_status_bar_style, (const char *stylePtr), {
    var style = stylePtr ? UTF8ToString(stylePtr) : "default";
    var bridge = globalThis.dtunesUiUiBridge;
    if (bridge && typeof bridge.setStatusBarStyle === "function") {
        bridge.setStatusBarStyle(style);
        return;
    }
    if (typeof globalThis.uiuiStatusBarStyle === "function") {
        globalThis.uiuiStatusBarStyle(style);
    }
});

EM_JS(void, dtunes_js_haptic, (const char *stylePtr), {
    var bridge = globalThis.dtunesUiUiBridge;
    if (bridge && typeof bridge.haptic === "function") {
        bridge.haptic(stylePtr ? UTF8ToString(stylePtr) : "tap");
    }
});

EM_JS(void, dtunes_js_set_appearance_global, (int32_t mode), {
    if (mode === 1) {
        globalThis.uiuiAppearance = "light";
        if (globalThis.document && globalThis.document.documentElement) {
            globalThis.document.documentElement.setAttribute("data-appearance", "light");
        }
    } else if (mode === 2) {
        globalThis.uiuiAppearance = "dark";
        if (globalThis.document && globalThis.document.documentElement) {
            globalThis.document.documentElement.setAttribute("data-appearance", "dark");
        }
    } else {
        try {
            delete globalThis.uiuiAppearance;
        } catch (err) {
            globalThis.uiuiAppearance = undefined;
        }
        if (globalThis.document && globalThis.document.documentElement) {
            globalThis.document.documentElement.removeAttribute("data-appearance");
        }
    }
});

EM_JS(int32_t, dtunes_js_prefers_dark, (), {
    var requested = globalThis.uiuiAppearance;
    if (requested === "dark") {
        return 1;
    }
    if (requested === "light") {
        return 0;
    }
    if (globalThis.matchMedia) {
        return globalThis.matchMedia("(prefers-color-scheme: dark)").matches ? 1 : 0;
    }
    return 0;
});

EM_JS(void, dtunes_js_set_safe_area_global, (double topPt, double leftPt, double bottomPt, double rightPt), {
    globalThis.uiuiSafeAreaInsets = {
        top: topPt > 0 ? topPt : 0,
        left: leftPt > 0 ? leftPt : 0,
        bottom: bottomPt > 0 ? bottomPt : 0,
        right: rightPt > 0 ? rightPt : 0
    };
});
// clang-format on
#else
static void dtunes_js_action(const char *, const char *) {}
static void dtunes_js_rpc(int32_t, const char *, const char *) {}
static void dtunes_js_request_image(uint32_t, const char *, int32_t) {}
static void dtunes_js_cancel_image(uint32_t) {}
static void dtunes_js_input_show(
    int32_t, int32_t, double, double, double, double, double, int32_t, int32_t, const char *, const char *, int32_t, const char *
) {}
static void dtunes_js_open_url(const char *) {}
static void dtunes_js_status_bar_style(const char *) {}
static void dtunes_js_haptic(const char *) {}
static void dtunes_js_set_appearance_global(int32_t) {}
static int32_t dtunes_js_prefers_dark() { return 0; }
static void dtunes_js_set_safe_area_global(double, double, double, double) {}
#endif

namespace dtunes::ui {
namespace {

std::function<void()> &wakeHandlerStorage() {
    static std::function<void()> handler;
    return handler;
}

std::function<void(std::string_view)> &openRouteHandlerStorage() {
    static std::function<void(std::string_view)> handler;
    return handler;
}

JsonValue trackToJson(const Track &t) {
    JsonObjectBuilder b;
    b.setString("id", t.id);
    if (!t.storeId.empty()) {
        b.setString("storeId", t.storeId);
    }
    b.setString("title", t.title);
    b.setString("name", t.title);
    b.setString("artist", t.artist);
    if (!t.artistId.empty()) {
        b.setString("artistId", t.artistId);
    }
    if (!t.album.empty()) {
        b.setString("album", t.album);
    }
    if (!t.albumId.empty()) {
        b.setString("albumId", t.albumId);
    }
    if (!t.artworkUrl.empty()) {
        b.setString("img", t.artworkUrl);
        b.setString("artworkUrl", t.artworkUrl);
    }
    if (!t.url.empty()) {
        b.setString("url", t.url);
    }
    if (t.durationSec > 0.0) {
        b.setNumber("duration", t.durationSec);
    }
    if (!t.year.empty()) {
        b.setString("year", t.year);
    }
    if (!t.language.empty()) {
        b.setString("language", t.language);
    }
    return b.build();
}

JsonValue playlistStyleToJson(const PlaylistStyle &style) {
    JsonObjectBuilder b;
    b.setString("colorHex", style.colorHex);
    b.setString("color", style.colorHex);
    b.setString("accentHex", style.accentHex);
    b.setString("icon", style.icon);
    b.setString("shape", style.shape);
    b.setNumber("cornerRadius", style.cornerRadius);
    b.setInt("starSides", style.starSides);
    return b.build();
}

const char *searchFilterToString(SearchFilter filter) {
    switch (filter) {
        case SearchFilter::Songs:
            return "songs";
        case SearchFilter::Albums:
            return "albums";
        case SearchFilter::Artists:
            return "artists";
        case SearchFilter::All:
        default:
            return "all";
    }
}

} // namespace

void setWakeHandler(std::function<void()> handler) {
    wakeHandlerStorage() = std::move(handler);
}

void requestHostWake() {
    if (auto &handler = wakeHandlerStorage()) {
        handler();
    }
}

void setOpenRouteHandler(std::function<void(std::string_view route)> handler) {
    openRouteHandlerStorage() = std::move(handler);
}

JsBridge &JsBridge::shared() {
    static JsBridge instance;
    return instance;
}

void JsBridge::sendAction(std::string_view cmd, const JsonValue &args) {
    const std::string cmdStr(cmd);
    const std::string argsJson = args.dump();
    dtunes_js_action(cmdStr.c_str(), argsJson.c_str());
}

int32_t JsBridge::sendRequest(std::string_view cmd, const JsonValue &args, RpcCallback callback) {
    const int32_t requestId = nextRequestId_++;
    if (nextRequestId_ <= 0) {
        nextRequestId_ = 1;
    }
    if (callback) {
        pending_.emplace_back(requestId, std::move(callback));
    }
    const std::string cmdStr(cmd);
    const std::string argsJson = args.dump();
    dtunes_js_rpc(requestId, cmdStr.c_str(), argsJson.c_str());
    return requestId;
}

void JsBridge::handleRpcResult(int32_t requestId, bool ok, std::string_view jsonUtf8) {
    RpcCallback cb;
    for (auto it = pending_.begin(); it != pending_.end(); ++it) {
        if (it->first == requestId) {
            cb = std::move(it->second);
            pending_.erase(it);
            break;
        }
    }
    if (!cb) {
        return;
    }
    JsonValue parsed = JsonValue(nullptr);
    if (!jsonUtf8.empty()) {
        if (auto value = JsonValue::parse(jsonUtf8)) {
            parsed = std::move(*value);
        }
    }
    cb(ok, parsed);
    requestHostWake();
}

// --- Playback ---

void JsBridge::playTrack(const Track &track) {
    JsonObjectBuilder b;
    b.set("track", trackToJson(track));
    sendAction("playTrack", b.build());
}

void JsBridge::playTrackById(std::string_view trackId) {
    sendAction("playTrackById", JsonObjectBuilder().setString("trackId", std::string(trackId)).build());
}

void JsBridge::togglePlay() {
    sendAction("togglePlay");
}

void JsBridge::seek(double seconds) {
    sendAction("seek", JsonObjectBuilder().setNumber("seconds", std::max(0.0, seconds)).build());
}

void JsBridge::next(bool force) {
    sendAction("next", JsonObjectBuilder().setBool("force", force).build());
}

void JsBridge::prev() {
    sendAction("prev");
}

void JsBridge::setVolume(double volume01) {
    sendAction("setVolume", JsonObjectBuilder().setNumber("volume", std::clamp(volume01, 0.0, 1.0)).build());
}

void JsBridge::toggleShuffle() {
    sendAction("toggleShuffle");
}

void JsBridge::toggleRepeat() {
    sendAction("toggleRepeat");
}

void JsBridge::setLike(std::string_view trackId, bool liked) {
    sendAction(
        "setLike",
        JsonObjectBuilder().setString("trackId", std::string(trackId)).setBool("liked", liked).build()
    );
}

void JsBridge::toggleLike(std::string_view trackId) {
    sendAction("toggleLike", JsonObjectBuilder().setString("trackId", std::string(trackId)).build());
}

void JsBridge::toggleDislike(std::string_view trackId) {
    sendAction("toggleDislike", JsonObjectBuilder().setString("trackId", std::string(trackId)).build());
}

void JsBridge::toggleLibrarySong(std::string_view trackId) {
    sendAction("toggleLibrarySong", JsonObjectBuilder().setString("trackId", std::string(trackId)).build());
}

void JsBridge::toggleFollowArtist(const ArtistSummary &artist) {
    sendAction(
        "toggleFollowArtist",
        JsonObjectBuilder()
            .setString("id", artist.id)
            .setString("name", artist.name)
            .setString("img", artist.imageUrl)
            .build()
    );
}

void JsBridge::addNext(const Track &track) {
    sendAction("addNext", JsonObjectBuilder().set("track", trackToJson(track)).build());
}

void JsBridge::addToQueue(const Track &track) {
    sendAction("addToQueue", JsonObjectBuilder().set("track", trackToJson(track)).build());
}

void JsBridge::addPlaylistNext(std::string_view name) {
    sendAction("addPlaylistNext", JsonObjectBuilder().setString("name", std::string(name)).build());
}

void JsBridge::addPlaylistToQueue(std::string_view name) {
    sendAction("addPlaylistToQueue", JsonObjectBuilder().setString("name", std::string(name)).build());
}

void JsBridge::addAlbumNext(std::string_view albumId) {
    sendAction("addAlbumNext", JsonObjectBuilder().setString("albumId", std::string(albumId)).build());
}

void JsBridge::addAlbumToQueue(std::string_view albumId) {
    sendAction("addAlbumToQueue", JsonObjectBuilder().setString("albumId", std::string(albumId)).build());
}

void JsBridge::removeQueueItem(std::string_view section, size_t index) {
    sendAction(
        "removeQueueItem",
        JsonObjectBuilder().setString("section", std::string(section)).setInt("index", static_cast<int64_t>(index)).build()
    );
}

void JsBridge::reorderQueueItem(std::string_view section, size_t fromIndex, size_t toIndex) {
    sendAction(
        "reorderQueueItem",
        JsonObjectBuilder()
            .setString("section", std::string(section))
            .setInt("fromIndex", static_cast<int64_t>(fromIndex))
            .setInt("toIndex", static_cast<int64_t>(toIndex))
            .build()
    );
}

void JsBridge::clearQueue() {
    sendAction("clearQueue");
}

void JsBridge::clearHistory() {
    sendAction("clearHistory");
}

void JsBridge::startRadioFromCurrent() {
    sendAction("startRadioFromCurrent");
}

void JsBridge::showSimilarSongs(std::string_view trackId) {
    sendAction("showSimilarSongs", JsonObjectBuilder().setString("trackId", std::string(trackId)).build());
}

// --- Home / AI / Mixes ---

void JsBridge::refreshHome(bool forceMixRefresh) {
    sendAction("refreshHome", JsonObjectBuilder().setBool("forceMixRefresh", forceMixRefresh).build());
}

void JsBridge::playMix(std::string_view mixId) {
    sendAction("playMix", JsonObjectBuilder().setString("mixId", std::string(mixId)).build());
}

void JsBridge::saveMixToLibrary(std::string_view mixId) {
    sendAction("saveMixToLibrary", JsonObjectBuilder().setString("mixId", std::string(mixId)).build());
}

void JsBridge::rateMix(std::string_view mixId, int rating) {
    sendAction(
        "rateMix",
        JsonObjectBuilder().setString("mixId", std::string(mixId)).setInt("rating", rating).build()
    );
}

void JsBridge::submitMixFeedback(std::string_view mixId, std::string_view reason, std::string_view note) {
    sendAction(
        "submitMixFeedback",
        JsonObjectBuilder()
            .setString("mixId", std::string(mixId))
            .setString("reason", std::string(reason))
            .setString("note", std::string(note))
            .build()
    );
}

void JsBridge::generateVibeMix(std::string_view prompt, bool infuseTaste, RpcCallback callback) {
    sendRequest(
        "generateVibeMix",
        JsonObjectBuilder().setString("prompt", std::string(prompt)).setBool("infuseTaste", infuseTaste).build(),
        std::move(callback)
    );
}

// --- Search ---

void JsBridge::search(std::string_view query, SearchFilter filter, RpcCallback callback) {
    sendRequest(
        "search",
        JsonObjectBuilder()
            .setString("query", std::string(query))
            .setString("filter", searchFilterToString(filter))
            .build(),
        std::move(callback)
    );
}

void JsBridge::removeSearchHistory(std::string_view entryId) {
    sendAction("removeSearchHistory", JsonObjectBuilder().setString("entryId", std::string(entryId)).build());
}

void JsBridge::clearSearchHistory() {
    sendAction("clearSearchHistory");
}

// --- Detail Loaders ---

void JsBridge::fetchPlaylistDetail(std::string_view name, RpcCallback callback) {
    sendRequest(
        "fetchPlaylistDetail",
        JsonObjectBuilder().setString("name", std::string(name)).build(),
        std::move(callback)
    );
}

void JsBridge::fetchAlbumDetail(std::string_view albumId, RpcCallback callback) {
    sendRequest(
        "fetchAlbumDetail",
        JsonObjectBuilder().setString("albumId", std::string(albumId)).build(),
        std::move(callback)
    );
}

void JsBridge::fetchArtistDetail(std::string_view artistId, std::string_view artistName, RpcCallback callback) {
    sendRequest(
        "fetchArtistDetail",
        JsonObjectBuilder()
            .setString("artistId", std::string(artistId))
            .setString("artistName", std::string(artistName))
            .build(),
        std::move(callback)
    );
}

void JsBridge::fetchLyrics(std::string_view trackId, RpcCallback callback) {
    sendRequest(
        "fetchLyrics",
        JsonObjectBuilder().setString("trackId", std::string(trackId)).build(),
        std::move(callback)
    );
}

void JsBridge::fetchSongDetails(std::string_view trackId, RpcCallback callback) {
    sendRequest(
        "fetchSongDetails",
        JsonObjectBuilder().setString("trackId", std::string(trackId)).build(),
        std::move(callback)
    );
}

// --- Library & Playlists ---

void JsBridge::createPlaylist(std::string_view name, const PlaylistStyle &style, RpcCallback callback) {
    sendRequest(
        "createPlaylist",
        JsonObjectBuilder().setString("name", std::string(name)).set("style", playlistStyleToJson(style)).build(),
        std::move(callback)
    );
}

void JsBridge::updatePlaylist(
    std::string_view oldName,
    std::string_view newName,
    const PlaylistStyle &style,
    const std::vector<std::string> &orderedTrackIds,
    RpcCallback callback
) {
    JsonValue ids = JsonValue::makeArray();
    for (const auto &id : orderedTrackIds) {
        ids.push(JsonValue(id));
    }
    sendRequest(
        "updatePlaylist",
        JsonObjectBuilder()
            .setString("oldName", std::string(oldName))
            .setString("newName", std::string(newName))
            .set("style", playlistStyleToJson(style))
            .set("orderedTrackIds", std::move(ids))
            .build(),
        std::move(callback)
    );
}

void JsBridge::deletePlaylist(std::string_view name) {
    sendAction("deletePlaylist", JsonObjectBuilder().setString("name", std::string(name)).build());
}

void JsBridge::playPlaylist(std::string_view name) {
    sendAction("playPlaylist", JsonObjectBuilder().setString("name", std::string(name)).build());
}

void JsBridge::addSongToPlaylist(std::string_view playlistName, const Track &track) {
    sendAction(
        "addSongToPlaylist",
        JsonObjectBuilder()
            .setString("playlistName", std::string(playlistName))
            .set("track", trackToJson(track))
            .build()
    );
}

void JsBridge::removeSongFromPlaylist(std::string_view playlistName, std::string_view trackId) {
    sendAction(
        "removeSongFromPlaylist",
        JsonObjectBuilder()
            .setString("playlistName", std::string(playlistName))
            .setString("trackId", std::string(trackId))
            .build()
    );
}

void JsBridge::toggleOfflineDownload(const Track &track) {
    sendAction("toggleOfflineDownload", JsonObjectBuilder().set("track", trackToJson(track)).build());
}

void JsBridge::cancelDownload(std::string_view trackId) {
    sendAction("cancelDownload", JsonObjectBuilder().setString("trackId", std::string(trackId)).build());
}

void JsBridge::clearDownloads() {
    sendAction("clearDownloads");
}

// --- Imports ---

void JsBridge::spotifyPasteClipboard(RpcCallback callback) {
    sendRequest("spotifyPasteClipboard", JsonValue::makeObject(), std::move(callback));
}

void JsBridge::spotifyStartImport(std::string_view linkOrText, RpcCallback callback) {
    sendRequest(
        "spotifyStartImport",
        JsonObjectBuilder().setString("linkOrText", std::string(linkOrText)).build(),
        std::move(callback)
    );
}

void JsBridge::spotifyPlayImported() {
    sendAction("spotifyPlayImported");
}

void JsBridge::spotifySaveAsPlaylist(std::string_view title, RpcCallback callback) {
    sendRequest(
        "spotifySaveAsPlaylist",
        JsonObjectBuilder().setString("title", std::string(title)).build(),
        std::move(callback)
    );
}

void JsBridge::ytMusicConnect(RpcCallback callback) {
    sendRequest("ytMusicConnect", JsonValue::makeObject(), std::move(callback));
}

void JsBridge::ytMusicDisconnect() {
    sendAction("ytMusicDisconnect");
}

void JsBridge::ytMusicLoadData(RpcCallback callback) {
    sendRequest("ytMusicLoadData", JsonValue::makeObject(), std::move(callback));
}

void JsBridge::ytMusicSetOptions(bool likedMusic, bool includeNonMusic, bool subscriptions) {
    sendAction(
        "ytMusicSetOptions",
        JsonObjectBuilder()
            .setBool("likedMusic", likedMusic)
            .setBool("includeNonMusic", includeNonMusic)
            .setBool("subscriptions", subscriptions)
            .build()
    );
}

void JsBridge::ytMusicTogglePlaylist(std::string_view playlistId, bool selected) {
    sendAction(
        "ytMusicTogglePlaylist",
        JsonObjectBuilder().setString("playlistId", std::string(playlistId)).setBool("selected", selected).build()
    );
}

void JsBridge::ytMusicStartImport(RpcCallback callback) {
    sendRequest("ytMusicStartImport", JsonValue::makeObject(), std::move(callback));
}

// --- Settings, Equalizer, Timer, Auth & Info ---

void JsBridge::setAppearance(AppearanceMode mode) {
    dtunes_js_set_appearance_global(static_cast<int32_t>(mode));
    sendAction(
        "setAppearance",
        JsonObjectBuilder().setString("mode", AppState::appearanceToString(mode)).build()
    );
}

void JsBridge::setAudioQuality(AudioQuality quality) {
    sendAction(
        "setAudioQuality",
        JsonObjectBuilder().setString("quality", AppState::qualityToString(quality)).build()
    );
}

void JsBridge::setEqBand(std::string_view key, float dbValue) {
    sendAction(
        "setEqBand",
        JsonObjectBuilder()
            .setString("key", std::string(key))
            .setNumber("db", std::clamp(static_cast<double>(dbValue), -12.0, 12.0))
            .build()
    );
}

void JsBridge::setEqPreset(std::string_view presetId) {
    sendAction("setEqPreset", JsonObjectBuilder().setString("presetId", std::string(presetId)).build());
}

void JsBridge::resetEq() {
    sendAction("resetEq");
}

void JsBridge::sleepStart(int minutes, bool endOfTrack) {
    sendAction(
        "sleepStart",
        JsonObjectBuilder().setInt("minutes", minutes).setBool("endOfTrack", endOfTrack).build()
    );
}

void JsBridge::sleepExtend(int minutes) {
    sendAction("sleepExtend", JsonObjectBuilder().setInt("minutes", minutes).build());
}

void JsBridge::sleepCancel() {
    sendAction("sleepCancel");
}

void JsBridge::signInWithGoogle() {
    sendAction("signInWithGoogle");
}

void JsBridge::signOut() {
    sendAction("signOut");
}

void JsBridge::updateProfile(std::string_view username, RpcCallback callback) {
    sendRequest(
        "updateProfile",
        JsonObjectBuilder().setString("username", std::string(username)).build(),
        std::move(callback)
    );
}

void JsBridge::clearAllData() {
    sendAction("clearAllData");
}

void JsBridge::fetchStats(RpcCallback callback) {
    sendRequest("fetchStats", JsonValue::makeObject(), std::move(callback));
}

void JsBridge::fetchReviews(std::string_view filter, RpcCallback callback) {
    sendRequest(
        "fetchReviews",
        JsonObjectBuilder().setString("filter", std::string(filter)).build(),
        std::move(callback)
    );
}

void JsBridge::submitReview(int rating, std::string_view category, std::string_view message, RpcCallback callback) {
    sendRequest(
        "submitReview",
        JsonObjectBuilder()
            .setInt("rating", std::clamp(rating, 1, 5))
            .setString("category", std::string(category))
            .setString("message", std::string(message))
            .build(),
        std::move(callback)
    );
}

void JsBridge::submitAiReport(
    std::string_view issueType, std::string_view details, std::string_view contextId, RpcCallback callback
) {
    sendRequest(
        "submitAiReport",
        JsonObjectBuilder()
            .setString("issueType", std::string(issueType))
            .setString("details", std::string(details))
            .setString("contextId", std::string(contextId))
            .build(),
        std::move(callback)
    );
}

void JsBridge::fetchChangelog(RpcCallback callback) {
    sendRequest("fetchChangelog", JsonValue::makeObject(), std::move(callback));
}

// --- Navigation / Platform ---

void JsBridge::openExternal(std::string_view urlOrRoute) {
    const std::string str(urlOrRoute);
    dtunes_js_open_url(str.c_str());
}

void JsBridge::shareText(std::string_view title, std::string_view text, std::string_view url) {
    sendAction(
        "shareText",
        JsonObjectBuilder()
            .setString("title", std::string(title))
            .setString("text", std::string(text))
            .setString("url", std::string(url))
            .build()
    );
}

void JsBridge::triggerHaptic(std::string_view style) {
    const std::string str(style);
    dtunes_js_haptic(str.c_str());
}

void JsBridge::requestImageLoad(uint32_t requestId, std::string_view url, int32_t bucketPx) {
    const std::string urlStr(url);
    dtunes_js_request_image(requestId, urlStr.c_str(), bucketPx);
}

void JsBridge::cancelImageLoad(uint32_t requestId) {
    dtunes_js_cancel_image(requestId);
}

void JsBridge::syncInputOverlay(
    int32_t fieldId,
    int32_t kind,
    double x,
    double y,
    double width,
    double height,
    double fontSize,
    bool visible,
    bool focused,
    std::string_view placeholderUtf8,
    std::string_view valueUtf8,
    bool darkMode,
    std::string_view enterKeyHint
) {
    const std::string ph(placeholderUtf8);
    const std::string val(valueUtf8);
    const std::string hint(enterKeyHint);
    dtunes_js_input_show(
        fieldId,
        kind,
        x,
        y,
        width,
        height,
        fontSize,
        visible ? 1 : 0,
        focused ? 1 : 0,
        ph.c_str(),
        val.c_str(),
        darkMode ? 1 : 0,
        hint.c_str()
    );
}

void JsBridge::setStatusBarAppearance(std::string_view style) {
    const std::string str(style);
    dtunes_js_status_bar_style(str.c_str());
}

} // namespace dtunes::ui

// ============================================================================
// extern "C" WASM ABI (19 exports matching JsBridge.h & CMakeLists.txt)
// ============================================================================
extern "C" {

DTUNES_KEEPALIVE uint8_t *dtunes_uiui_alloc(size_t byteLength) {
    const size_t size = byteLength > 0 ? byteLength : 1;
    return static_cast<uint8_t *>(std::malloc(size));
}

DTUNES_KEEPALIVE void dtunes_uiui_free(void *ptr) {
    if (ptr != nullptr) {
        std::free(ptr);
    }
}

DTUNES_KEEPALIVE void dtunes_uiui_set_state_json(const char *jsonUtf8) {
    if (jsonUtf8 == nullptr) {
        return;
    }
    if (auto root = dtunes::ui::JsonValue::parse(jsonUtf8)) {
        dtunes::ui::AppState::shared().applyStateJson(*root);
        dtunes::ui::requestHostWake();
    }
}

DTUNES_KEEPALIVE void dtunes_uiui_set_channel_json(const char *channelUtf8, const char *jsonUtf8) {
    if (channelUtf8 == nullptr || jsonUtf8 == nullptr) {
        return;
    }
    if (auto payload = dtunes::ui::JsonValue::parse(jsonUtf8)) {
        dtunes::ui::AppState::shared().applyChannelJson(channelUtf8, *payload);
        dtunes::ui::requestHostWake();
    }
}

DTUNES_KEEPALIVE void dtunes_uiui_set_lyrics_json(const char *jsonUtf8) {
    if (jsonUtf8 == nullptr) {
        return;
    }
    if (auto payload = dtunes::ui::JsonValue::parse(jsonUtf8)) {
        dtunes::ui::AppState::shared().applyLyricsJson(*payload);
        dtunes::ui::requestHostWake();
    }
}

DTUNES_KEEPALIVE void dtunes_uiui_rpc_result(int32_t requestId, int32_t ok, const char *jsonUtf8) {
    dtunes::ui::JsBridge::shared().handleRpcResult(requestId, ok != 0, jsonUtf8 ? jsonUtf8 : "");
}

DTUNES_KEEPALIVE void dtunes_uiui_set_progress(
    double currentTimeSec,
    double durationSec,
    double bufferedEndSec,
    int32_t playing,
    int32_t loading,
    int32_t shuffle,
    int32_t repeatMode
) {
    const int clampedRepeat = std::clamp(static_cast<int>(repeatMode), 0, 2);
    dtunes::ui::AppState::shared().applyPlaybackTick(
        currentTimeSec,
        durationSec,
        bufferedEndSec,
        playing != 0,
        loading != 0,
        shuffle != 0,
        static_cast<dtunes::ui::RepeatMode>(clampedRepeat)
    );
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_set_image_bgra(
    uint32_t requestId,
    int32_t width,
    int32_t height,
    int32_t opaque,
    const uint8_t *premulBgra,
    size_t byteLength
) {
    dtunes::ui::ImageLoader::shared().handleImageBgra(
        requestId, width, height, opaque != 0, premulBgra, byteLength
    );
}

DTUNES_KEEPALIVE void dtunes_uiui_set_image_failed(uint32_t requestId) {
    dtunes::ui::ImageLoader::shared().handleImageFailed(requestId);
}

DTUNES_KEEPALIVE void dtunes_uiui_set_input_text(int32_t fieldId, const char *utf8Text) {
    dtunes::ui::InputOverlayManager::shared().handleTextChange(fieldId, utf8Text ? utf8Text : "");
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_input_submit(int32_t fieldId, const char *utf8Text) {
    dtunes::ui::InputOverlayManager::shared().handleSubmit(fieldId, utf8Text ? utf8Text : "");
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_input_cancel(int32_t fieldId) {
    dtunes::ui::InputOverlayManager::shared().handleCancel(fieldId);
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_input_focus(int32_t fieldId, int32_t focused) {
    dtunes::ui::InputOverlayManager::shared().handleFocus(fieldId, focused != 0);
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_set_appearance(int32_t mode) {
    const int clamped = std::clamp(static_cast<int>(mode), 0, 2);
    const auto appearance = static_cast<dtunes::ui::AppearanceMode>(clamped);
    auto &state = dtunes::ui::AppState::shared();
    state.settings.appearance = appearance;
    dtunes_js_set_appearance_global(clamped);
    if (appearance == dtunes::ui::AppearanceMode::Dark) {
        state.env.resolvedAppearance = dtunes::ui::AppearanceMode::Dark;
    } else if (appearance == dtunes::ui::AppearanceMode::Light) {
        state.env.resolvedAppearance = dtunes::ui::AppearanceMode::Light;
    } else {
        state.env.resolvedAppearance = dtunes_js_prefers_dark() != 0
                                           ? dtunes::ui::AppearanceMode::Dark
                                           : dtunes::ui::AppearanceMode::Light;
    }
    state.notify(dtunes::ui::StateDirty::Settings | dtunes::ui::StateDirty::Environment);
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_set_keyboard_inset(double insetPt, double viewportOffsetTopPt) {
    auto &state = dtunes::ui::AppState::shared();
    state.env.keyboardInsetPt = insetPt > 0.0 ? insetPt : 0.0;
    state.env.viewportOffsetTopPt = viewportOffsetTopPt;
    state.notify(dtunes::ui::StateDirty::Environment);
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_set_safe_area(double topPt, double leftPt, double bottomPt, double rightPt) {
    const double t = topPt > 0.0 ? topPt : 0.0;
    const double l = leftPt > 0.0 ? leftPt : 0.0;
    const double b = bottomPt > 0.0 ? bottomPt : 0.0;
    const double r = rightPt > 0.0 ? rightPt : 0.0;
    dtunes_js_set_safe_area_global(t, l, b, r);
    auto &state = dtunes::ui::AppState::shared();
    state.env.safeTopPt = t;
    state.env.safeLeftPt = l;
    state.env.safeBottomPt = b;
    state.env.safeRightPt = r;
    state.notify(dtunes::ui::StateDirty::Environment);
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_push_toast(const char *messageUtf8, int32_t kind, double durationSec) {
    if (messageUtf8 == nullptr) {
        return;
    }
    const int clampedKind = std::clamp(static_cast<int>(kind), 0, 3);
    dtunes::ui::AppState::shared().pushToast(
        messageUtf8, static_cast<dtunes::ui::ToastKind>(clampedKind), durationSec
    );
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_wake(void) {
    dtunes::ui::requestHostWake();
}

DTUNES_KEEPALIVE void dtunes_uiui_open_route(const char *routeUtf8) {
    if (routeUtf8 == nullptr) {
        return;
    }
    if (auto &handler = dtunes::ui::openRouteHandlerStorage()) {
        handler(routeUtf8);
        dtunes::ui::requestHostWake();
    }
}

} // extern "C"

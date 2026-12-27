#pragma once

#include "core/AppState.h"
#include "core/JsonLite.h"
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <string_view>
#include <vector>

namespace dtunes::ui {

// ============================================================================
// C++ -> JS Bridge API (backed by EM_JS calls into globalThis.dtunesUiUiBridge)
// ============================================================================

class JsBridge {
    public:
    using RpcCallback = std::function<void(bool ok, const JsonValue &result)>;

    static JsBridge &shared();

    // Generic fire-and-forget action dispatched synchronously to JS (preserves iOS audio gesture token).
    void sendAction(std::string_view cmd, const JsonValue &args = JsonValue::makeObject());

    // Generic async RPC request dispatched to JS. Callback runs on the UI thread when JS calls dtunes_uiui_rpc_result.
    int32_t sendRequest(std::string_view cmd, const JsonValue &args, RpcCallback callback);

    // Called by extern "C" dtunes_uiui_rpc_result.
    void handleRpcResult(int32_t requestId, bool ok, std::string_view jsonUtf8);

    // --- Typed Playback Actions (synchronous gesture-safe) ---
    void playTrack(const Track &track);
    void playTrackById(std::string_view trackId);
    void togglePlay();
    void seek(double seconds);
    void next(bool force = true);
    void prev();
    void setVolume(double volume01);
    void toggleShuffle();
    void toggleRepeat();
    void setLike(std::string_view trackId, bool liked);
    void toggleLike(std::string_view trackId);
    void toggleDislike(std::string_view trackId);
    void toggleLibrarySong(std::string_view trackId);
    void toggleFollowArtist(const ArtistSummary &artist);
    void addNext(const Track &track);
    void addToQueue(const Track &track);
    void addPlaylistNext(std::string_view name);
    void addPlaylistToQueue(std::string_view name);
    void addAlbumNext(std::string_view albumId);
    void addAlbumToQueue(std::string_view albumId);
    void removeQueueItem(std::string_view section /*"user"|"queue"|"history"*/, size_t index);
    void reorderQueueItem(std::string_view section, size_t fromIndex, size_t toIndex);
    void clearQueue();
    void clearHistory();
    void startRadioFromCurrent();
    void showSimilarSongs(std::string_view trackId);

    // --- Home / AI / Mixes ---
    void refreshHome(bool forceMixRefresh = false);
    void playMix(std::string_view mixId);
    void saveMixToLibrary(std::string_view mixId);
    void rateMix(std::string_view mixId, int rating /*-1|0|1*/);
    void submitMixFeedback(std::string_view mixId, std::string_view reason, std::string_view note);
    void generateVibeMix(std::string_view prompt, bool infuseTaste, RpcCallback callback = {});

    // --- Search ---
    void search(std::string_view query, SearchFilter filter, RpcCallback callback = {});
    void removeSearchHistory(std::string_view entryId);
    void clearSearchHistory();

    // --- Detail Loaders ---
    void fetchPlaylistDetail(std::string_view name, RpcCallback callback = {});
    void fetchAlbumDetail(std::string_view albumId, RpcCallback callback = {});
    void fetchArtistDetail(std::string_view artistId, std::string_view artistName, RpcCallback callback = {});
    void fetchLyrics(std::string_view trackId, RpcCallback callback = {});
    void fetchSongDetails(std::string_view trackId, RpcCallback callback = {});

    // --- Library & Playlists ---
    void createPlaylist(std::string_view name, const PlaylistStyle &style, RpcCallback callback = {});
    void updatePlaylist(
        std::string_view oldName,
        std::string_view newName,
        const PlaylistStyle &style,
        const std::vector<std::string> &orderedTrackIds,
        RpcCallback callback = {}
    );
    void deletePlaylist(std::string_view name);
    void playPlaylist(std::string_view name);
    void addSongToPlaylist(std::string_view playlistName, const Track &track);
    void removeSongFromPlaylist(std::string_view playlistName, std::string_view trackId);
    void toggleOfflineDownload(const Track &track);
    void cancelDownload(std::string_view trackId);
    void clearDownloads();

    // --- Imports ---
    void spotifyPasteClipboard(RpcCallback callback = {});
    void spotifyStartImport(std::string_view linkOrText, RpcCallback callback = {});
    void spotifyPlayImported();
    void spotifySaveAsPlaylist(std::string_view title, RpcCallback callback = {});
    void ytMusicConnect(RpcCallback callback = {});
    void ytMusicDisconnect();
    void ytMusicLoadData(RpcCallback callback = {});
    void ytMusicSetOptions(bool likedMusic, bool includeNonMusic, bool subscriptions);
    void ytMusicTogglePlaylist(std::string_view playlistId, bool selected);
    void ytMusicStartImport(RpcCallback callback = {});

    // --- Settings, Equalizer, Timer, Auth & Info ---
    void setAppearance(AppearanceMode mode);
    void setAudioQuality(AudioQuality quality);
    void setEqBand(std::string_view key, float dbValue);
    void setEqPreset(std::string_view presetId);
    void resetEq();
    void sleepStart(int minutes, bool endOfTrack = false);
    void sleepExtend(int minutes);
    void sleepCancel();
    void signInWithGoogle();
    void signOut();
    void updateProfile(std::string_view username, RpcCallback callback = {});
    void clearAllData();
    void fetchStats(RpcCallback callback = {});
    void fetchReviews(std::string_view filter = "all", RpcCallback callback = {});
    void submitReview(int rating, std::string_view category, std::string_view message, RpcCallback callback = {});
    void submitAiReport(std::string_view issueType, std::string_view details, std::string_view contextId, RpcCallback callback = {});
    void fetchChangelog(RpcCallback callback = {});

    // --- Navigation / Platform ---
    void openExternal(std::string_view urlOrRoute);
    void shareText(std::string_view title, std::string_view text, std::string_view url);
    void triggerHaptic(std::string_view style /*"tap"|"select"|"success"|"error"|"impact"*/);
    void requestImageLoad(uint32_t requestId, std::string_view url, int32_t bucketPx);
    void cancelImageLoad(uint32_t requestId);
    void syncInputOverlay(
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
    );
    void setStatusBarAppearance(std::string_view style /*"default"|"light"|"dark"*/);

    private:
    int32_t nextRequestId_ = 1;
    std::vector<std::pair<int32_t, RpcCallback>> pending_;
};

// Optional UI-level wake callback registered by main.cpp to wake CanvasHost's idle-paused rAF loop.
void setWakeHandler(std::function<void()> handler);
void requestHostWake();

// Optional route-navigation callback registered by AppRootController for dtunes_uiui_open_route.
void setOpenRouteHandler(std::function<void(std::string_view route)> handler);

} // namespace dtunes::ui

// ============================================================================
// Frozen extern "C" WASM ABI (JS -> C++ entry points, EMSCRIPTEN_KEEPALIVE)
// Keep 100% synced with ios-uiui-app/CMakeLists.txt, ios-uiui-loader.js, and ios-uiui-bridge.js.
// ============================================================================
extern "C" {

// Memory helpers for passing UTF-8 strings or binary pixel buffers from JS.
uint8_t *dtunes_uiui_alloc(size_t byteLength);
void dtunes_uiui_free(void *ptr);

// State & data hydration.
void dtunes_uiui_set_state_json(const char *jsonUtf8);
void dtunes_uiui_set_channel_json(const char *channelUtf8, const char *jsonUtf8);
void dtunes_uiui_set_lyrics_json(const char *jsonUtf8);
void dtunes_uiui_rpc_result(int32_t requestId, int32_t ok, const char *jsonUtf8);

// High-frequency playback progress tick (flat C scalars — zero JSON allocation).
void dtunes_uiui_set_progress(
    double currentTimeSec,
    double durationSec,
    double bufferedEndSec,
    int32_t playing,
    int32_t loading,
    int32_t shuffle,
    int32_t repeatMode
);

// Async remote artwork delivery (top-down premultiplied BGRA8 bytes matching ipr::ImageSource).
void dtunes_uiui_set_image_bgra(
    uint32_t requestId,
    int32_t width,
    int32_t height,
    int32_t opaque,
    const uint8_t *premulBgra,
    size_t byteLength
);
void dtunes_uiui_set_image_failed(uint32_t requestId);

// Native HTML <input> / <textarea> overlay events.
void dtunes_uiui_set_input_text(int32_t fieldId, const char *utf8Text);
void dtunes_uiui_input_submit(int32_t fieldId, const char *utf8Text);
void dtunes_uiui_input_cancel(int32_t fieldId);
void dtunes_uiui_input_focus(int32_t fieldId, int32_t focused);

// Environment, appearance, safe area, keyboard inset, toast, and redraw wakeup.
void dtunes_uiui_set_appearance(int32_t mode /*0=system, 1=light, 2=dark*/);
void dtunes_uiui_set_keyboard_inset(double insetPt, double viewportOffsetTopPt);
void dtunes_uiui_set_safe_area(double topPt, double leftPt, double bottomPt, double rightPt);
void dtunes_uiui_push_toast(const char *messageUtf8, int32_t kind /*0=info,1=ok,2=warn,3=err*/, double durationSec);
void dtunes_uiui_wake(void);
void dtunes_uiui_open_route(const char *routeUtf8);

} // extern "C"

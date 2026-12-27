#pragma once

#include "core/JsonLite.h"
#include <array>
#include <cstdint>
#include <functional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace dtunes::ui {

// Appearance override matching Settings -> Appearance (System / Light / Dark).
enum class AppearanceMode : int32_t {
    System = 0,
    Light = 1,
    Dark = 2,
};

// Repeat mode matching D'Tunes state.repeat (0=off, 1=all, 2=one).
enum class RepeatMode : int32_t {
    Off = 0,
    All = 1,
    One = 2,
};

enum class AudioQuality : uint8_t {
    Low = 0,
    Medium,
    High,
    Lossless,
};

enum class ToastKind : int32_t {
    Info = 0,
    Success = 1,
    Warning = 2,
    Error = 3,
};

enum class SearchFilter : uint8_t {
    All = 0,
    Songs,
    Albums,
    Artists,
};

enum class LibraryTab : uint8_t {
    Playlists = 0,
    LikedSongs,
    Artists,
    Downloads,
    History,
    Albums,
};

enum class NowPlayingTab : uint8_t {
    Playing = 0,
    Queue,
    History,
    Lyrics,
};

// Bitmask describing which slices of AppState changed on a notification.
enum class StateDirty : uint32_t {
    None = 0,
    Playback = 1u << 0,
    Queue = 1u << 1,
    Lyrics = 1u << 2,
    Home = 1u << 3,
    Search = 1u << 4,
    Library = 1u << 5,
    Detail = 1u << 6,
    Settings = 1u << 7,
    Auth = 1u << 8,
    Downloads = 1u << 9,
    Timer = 1u << 10,
    Equalizer = 1u << 11,
    Stats = 1u << 12,
    Reviews = 1u << 13,
    Imports = 1u << 14,
    Changelog = 1u << 15,
    Environment = 1u << 16,
    Toast = 1u << 17,
    VibeMix = 1u << 18,
    All = 0xFFFFFFFFu,
};

inline constexpr StateDirty operator|(StateDirty a, StateDirty b) {
    return static_cast<StateDirty>(static_cast<uint32_t>(a) | static_cast<uint32_t>(b));
}

inline constexpr StateDirty &operator|=(StateDirty &a, StateDirty b) {
    a = a | b;
    return a;
}

inline constexpr bool hasDirty(StateDirty mask, StateDirty flag) {
    return (static_cast<uint32_t>(mask) & static_cast<uint32_t>(flag)) != 0;
}

// ============================================================================
// Domain Models (mirroring D'Tunes JS state.js / APIs)
// ============================================================================

struct Track {
    std::string id;
    std::string storeId;
    std::string title;
    std::string artist;
    std::string artistId;
    std::string album;
    std::string albumId;
    std::string artworkUrl;
    std::string year;
    std::string language;
    std::string label;
    std::string quality;
    std::string bitrate;
    std::string url;
    double durationSec = 0.0;
    int64_t playedAtMs = 0;
    bool explicitContent = false;
    bool liked = false;
    bool disliked = false;
    bool inLibrary = false;
    bool downloaded = false;
    double downloadProgress = 0.0;
};

struct AlbumSummary {
    std::string id;
    std::string title;
    std::string artist;
    std::string artistId;
    std::string artworkUrl;
    std::string year;
    std::string language;
    int trackCount = 0;
    bool inLibrary = false;
};

struct ArtistSummary {
    std::string id;
    std::string name;
    std::string imageUrl;
    std::string subtitle;
    int64_t playCount = 0;
    bool following = false;
};

struct PlaylistStyle {
    std::string colorHex;
    std::string accentHex;
    std::string icon = "music.note.list";
    std::string shape = "rounded";
    double cornerRadius = 16.0;
    int starSides = 5;
};

struct PlaylistSummary {
    std::string name;
    std::string id;
    std::string owner;
    std::string subtitle;
    std::string description;
    std::string artworkUrl;
    std::vector<std::string> mosaicUrls;
    PlaylistStyle style;
    int trackCount = 0;
    bool isAiGenerated = false;
    bool isSavedInLibrary = false;
    int userRating = 0; // -1=disliked, 0=none, 1=liked
};

struct MixCard {
    std::string id;
    std::string title;
    std::string subtitle;
    std::string reason;
    std::string artworkUrl;
    std::string kind; // "daily", "vibe", "capsule", "foryou", "quickpick"
    int trackCount = 0;
    int userRating = 0;
    bool saved = false;
    std::vector<Track> tracks;
};

struct LyricLine {
    double timeSec = -1.0; // <0 means plain unsynced lyric line
    std::string text;
};

struct LyricsState {
    std::string trackId;
    std::string plainText;
    std::string source;
    std::vector<LyricLine> lines;
    bool synced = false;
    bool loading = false;
    bool unavailable = false;
};

struct PlaybackState {
    bool hasTrack = false;
    Track currentTrack;
    double currentTimeSec = 0.0;
    double durationSec = 0.0;
    double bufferedEndSec = 0.0;
    bool playing = false;
    bool loading = false;
    bool shuffle = false;
    RepeatMode repeat = RepeatMode::Off;
    double volume = 1.0;
    bool isIosUserAgent = true;
    int64_t queueIndex = -1;
    std::vector<Track> userQueue;   // Up Next (manual)
    std::vector<Track> queue;       // Playing Next (auto/context)
    std::vector<Track> playHistory; // Recently played history
    LyricsState lyrics;
};

struct SearchHistoryEntry {
    std::string id;
    std::string query;
    std::string type; // "query", "song", "album", "artist"
    std::string subtitle;
    std::string artworkUrl;
    std::string targetId;
};

struct SearchState {
    std::string query;
    SearchFilter filter = SearchFilter::All;
    bool loading = false;
    bool hasSearched = false;
    std::string errorMessage;
    std::vector<SearchHistoryEntry> history;
    bool hasTopResult = false;
    std::string topResultKind; // "song", "album", "artist"
    Track topSong;
    AlbumSummary topAlbum;
    ArtistSummary topArtist;
    std::vector<Track> songs;
    std::vector<AlbumSummary> albums;
    std::vector<ArtistSummary> artists;
};

struct WrappedCardState {
    bool available = true;
    int year = 2026;
    std::string title = "2026 Wrapped";
    std::string subtitle = "See your top tracks, artists & listening milestones";
    std::string route = "/wrapped";
};

struct HomeState {
    bool loading = false;
    bool refreshingMixes = false;
    std::string lastError;
    WrappedCardState wrapped;
    std::vector<MixCard> dailyMixes;
    std::vector<Track> forYouSongs;
    std::vector<Track> quickPicks;
    std::vector<Track> trending;
    std::vector<Track> recentlyPlayed;
};

struct DownloadItem {
    std::string trackId;
    Track track;
    int64_t bytes = 0;
    double progress = 1.0; // 0..1
    std::string status;    // "downloaded", "downloading", "queued", "error"
    std::string progressText;
};

struct DownloadsState {
    bool supported = true;
    bool memoryOnly = false;
    int64_t usedBytes = 0;
    int64_t quotaBytes = 0;
    std::string usageText;
    std::string quotaText;
    std::vector<DownloadItem> items;
};

struct LibraryState {
    LibraryTab activeTab = LibraryTab::Playlists;
    std::string filterQuery;
    std::vector<PlaylistSummary> playlists;
    std::vector<Track> likedSongs;
    std::vector<ArtistSummary> artists;
    std::vector<AlbumSummary> albums;
    DownloadsState downloads;
    std::vector<Track> history;
};

struct DetailState {
    bool loading = false;
    std::string errorMessage;
    // Playlist detail
    PlaylistSummary playlist;
    std::vector<Track> playlistTracks;
    // Album detail
    AlbumSummary album;
    std::vector<Track> albumTracks;
    // Artist detail
    ArtistSummary artist;
    std::vector<Track> artistTopSongs;
    std::vector<AlbumSummary> artistAlbums;
};

struct EqBandSpec {
    std::string_view key;
    std::string_view label;
    std::string_view subLabel;
    int frequencyHz = 0;
};

struct EqPresetSpec {
    std::string_view id;
    std::string_view name;
    std::string_view description;
    std::array<float, 10> gainsDb{};
};

inline constexpr size_t kEqBandCount = 10;

// Exact 10-band EQ specs matching src/js/state.js:4-87.
inline constexpr std::array<EqBandSpec, kEqBandCount> kEqBands = {{
    {"eq32", "32Hz", "Sub-Bass", 32},
    {"eq64", "64Hz", "Punch", 64},
    {"eq125", "125Hz", "Warmth", 125},
    {"eq250", "250Hz", "Body", 250},
    {"eq500", "500Hz", "Mid", 500},
    {"eq1k", "1kHz", "Vocal", 1000},
    {"eq2k", "2kHz", "Presence", 2000},
    {"eq4k", "4kHz", "Detail", 4000},
    {"eq8k", "8kHz", "Brilliance", 8000},
    {"eq16k", "16kHz", "Air", 16000},
}};

inline constexpr std::array<EqPresetSpec, 10> kEqPresets = {{
    {"flat", "Flat", "True studio master reproduction", {0, 0, 0, 0, 0, 0, 0, 0, 0, 0}},
    {"bass_boost", "Bass Boost", "Deep sub-bass & punchy kick", {6, 5, 3, 1, 0, 0, 1, 2, 2, 1}},
    {"sub_heavy", "Sub-Bass Max", "Massive low-end rumble", {8, 7, 4, 1, -1, 0, 1, 2, 3, 2}},
    {"vocal", "Vocal Clarity", "Crisp upfront voices", {-3, -2, 0, 2, 4, 5, 4, 3, 2, 1}},
    {"hiphop", "Hip-Hop / R&B", "Deep 808 weight & hi-hats", {7, 6, 3, 0, -1, 1, 2, 3, 4, 3}},
    {"electronic", "Electronic / EDM", "Driving bass & synth presence", {6, 5, 2, -1, 0, 1, 3, 4, 5, 4}},
    {"rock", "Rock & Metal", "Punchy kick & roaring guitars", {5, 4, 2, -1, -2, 1, 3, 5, 5, 4}},
    {"pop", "Pop / Modern", "Tight bass & shimmering highs", {4, 3, 2, 0, 1, 2, 3, 4, 4, 3}},
    {"late_night", "Late Night", "Warm, fatigue-free evening audio", {3, 3, 2, 1, 0, -1, -2, -3, -4, -5}},
    {"treble", "Treble & Air", "Enhanced brilliance & sparkle", {-2, -1, 0, 0, 1, 2, 4, 6, 7, 8}},
}};

struct EqualizerState {
    std::string presetId = "flat";
    std::array<float, kEqBandCount> bandsDb{}; // -12.0 .. +12.0 dB
};

struct SleepTimerState {
    bool active = false;
    bool endOfTrack = false;
    double remainingSec = 0.0;
    int customMinutes = 30;
    std::string label;
};

struct AuthState {
    bool configured = false;
    bool signedIn = false;
    bool isAuthorizedDev = false;
    std::string userId;
    std::string username = "Guest User";
    std::string email;
    std::string avatarUrl;
};

struct SettingsState {
    AppearanceMode appearance = AppearanceMode::System;
    AudioQuality quality = AudioQuality::High;
    EqualizerState equalizer;
    SleepTimerState sleepTimer;
    bool offlineSupport = true;
    bool appCacheInfoReady = false;
    std::string appVersion = "1.6.1";
};

struct ActivityDay {
    std::string dateLabel;
    int64_t plays = 0;
    int64_t minutes = 0;
};

struct StatsState {
    bool loading = false;
    int64_t totalPlays = 0;
    int64_t totalMinutes = 0;
    int64_t uniqueTracks = 0;
    int64_t uniqueArtists = 0;
    int64_t likedCount = 0;
    std::vector<ArtistSummary> topArtists;
    std::vector<Track> topTracks;
    std::vector<ActivityDay> recentDays;
};

struct ReviewItem {
    std::string id;
    std::string author;
    std::string category;
    std::string message;
    std::string createdAt;
    int rating = 5;
    std::string status;
};

struct ReviewsState {
    bool loading = false;
    std::string filter = "all";
    std::string errorMessage;
    std::vector<ReviewItem> items;
};

struct ChangelogEntry {
    std::string version;
    std::string date;
    std::string title;
    std::vector<std::string> highlights;
    bool expanded = false;
};

struct SpotifyImportState {
    std::string linkInput;
    std::string playlistTitle;
    bool importing = false;
    int matchedCount = 0;
    int totalCount = 0;
    std::string statusMessage;
    std::vector<Track> matchedSongs;
};

struct YouTubePlaylistOption {
    std::string id;
    std::string title;
    int itemCount = 0;
    std::string thumbnailUrl;
    bool selected = false;
};

struct YouTubeImportState {
    bool configured = false;
    bool connected = false;
    bool loading = false;
    bool importing = false;
    bool importLikedMusic = true;
    bool includeNonMusic = false;
    bool importSubscriptions = false;
    int musicLikedCount = 0;
    int allLikedCount = 0;
    int subscriptionsCount = 0;
    std::string statusMessage;
    std::vector<YouTubePlaylistOption> playlists;
};

struct VibeMixState {
    std::string prompt;
    bool infuseTaste = true;
    bool generating = false;
    std::string statusMessage;
    std::string errorMessage;
    PlaylistSummary lastGeneratedPlaylist;
};

struct ToastMessage {
    uint64_t seq = 0;
    std::string text;
    ToastKind kind = ToastKind::Info;
    double durationSec = 2.6;
};

struct EnvironmentState {
    double safeTopPt = 0.0;
    double safeLeftPt = 0.0;
    double safeBottomPt = 0.0;
    double safeRightPt = 0.0;
    double keyboardInsetPt = 0.0;
    double viewportOffsetTopPt = 0.0;
    AppearanceMode resolvedAppearance = AppearanceMode::Light;
    bool isCompactWidth = true;
};

struct MixFeedbackState {
    std::string mixId;
    std::string mixTitle;
    std::vector<std::string> reasons;
    int selectedReasonIndex = -1;
    std::string note;
};

// ============================================================================
// Single Authoritative C++ State Mirror + Observer Pub/Sub
// ============================================================================

class AppState {
    public:
    using ListenerId = uint64_t;
    using Listener = std::function<void(const AppState &, StateDirty)>;

    static AppState &shared();

    AppState() = default;
    AppState(const AppState &) = delete;
    AppState &operator=(const AppState &) = delete;

    // Public slices read by views/modals/components (mutate via apply* helpers or notify()).
    PlaybackState playback;
    HomeState home;
    SearchState search;
    LibraryState library;
    DetailState detail;
    SettingsState settings;
    AuthState auth;
    StatsState stats;
    ReviewsState reviews;
    SpotifyImportState spotifyImport;
    YouTubeImportState ytMusicImport;
    VibeMixState vibeMix;
    MixFeedbackState mixFeedback;
    std::vector<ChangelogEntry> changelog;
    EnvironmentState env;
    ToastMessage lastToast;

    // Subscription management. Returns a token for unsubscribe().
    ListenerId subscribe(StateDirty mask, Listener listener);
    void unsubscribe(ListenerId id);

    // Emits a dirty notification synchronously to matching subscribers.
    void notify(StateDirty flags);

    // Hydrates full or partial JSON payloads delivered from JsBridge.
    void applyStateJson(const JsonValue &root);
    void applyChannelJson(std::string_view channel, const JsonValue &payload);
    void applyLyricsJson(const JsonValue &payload);
    void applyPlaybackTick(
        double currentTimeSec,
        double durationSec,
        double bufferedEndSec,
        bool playing,
        bool loading,
        bool shuffle,
        RepeatMode repeatMode
    );
    void pushToast(std::string message, ToastKind kind = ToastKind::Info, double durationSec = 2.6);

    // Convenience helpers used by multiple components/views.
    static std::string formatDuration(double seconds);
    static std::string qualityToString(AudioQuality q);
    static AudioQuality qualityFromString(std::string_view s);
    static std::string appearanceToString(AppearanceMode mode);
    static AppearanceMode appearanceFromString(std::string_view s);

    private:
    struct Entry {
        ListenerId id = 0;
        StateDirty mask = StateDirty::All;
        Listener callback;
    };

    ListenerId nextId_ = 1;
    uint64_t nextToastSeq_ = 1;
    std::vector<Entry> listeners_;
};

} // namespace dtunes::ui

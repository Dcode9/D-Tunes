#include "core/AppState.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>

namespace dtunes::ui {
namespace {

std::string toLowerCopy(std::string_view input) {
    std::string out;
    out.reserve(input.size());
    for (const char ch : input) {
        out.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(ch))));
    }
    return out;
}

std::string firstString(
    const JsonValue &obj, std::initializer_list<std::string_view> keys, std::string_view fallback = {}
) {
    for (const auto key : keys) {
        if (const auto *v = obj.find(key); v && v->isString() && !v->asString().empty()) {
            return v->asString();
        }
    }
    return std::string(fallback);
}

double firstNumber(const JsonValue &obj, std::initializer_list<std::string_view> keys, double fallback = 0.0) {
    for (const auto key : keys) {
        if (const auto *v = obj.find(key); v && v->isNumber() && std::isfinite(v->asNumber())) {
            return v->asNumber();
        }
    }
    return fallback;
}

int64_t firstInt(const JsonValue &obj, std::initializer_list<std::string_view> keys, int64_t fallback = 0) {
    for (const auto key : keys) {
        if (const auto *v = obj.find(key); v && v->isNumber() && std::isfinite(v->asNumber())) {
            return static_cast<int64_t>(v->asNumber());
        }
    }
    return fallback;
}

bool firstBool(const JsonValue &obj, std::initializer_list<std::string_view> keys, bool fallback = false) {
    for (const auto key : keys) {
        if (const auto *v = obj.find(key); v && v->isBool()) {
            return v->asBool();
        }
    }
    return fallback;
}

Track parseTrack(const JsonValue &v) {
    Track t;
    if (!v.isObject()) {
        return t;
    }
    t.id = firstString(v, {"id", "trackId", "track_id", "saavn_id", "saavnId"});
    t.storeId = firstString(v, {"storeId", "store_id"});
    t.title = firstString(v, {"title", "name"}, "Unknown Track");
    t.artist = firstString(v, {"artist", "primaryArtists", "primary_artists"}, "Unknown Artist");
    t.artistId = firstString(v, {"artistId", "artist_id"});
    t.album = firstString(v, {"album"});
    t.albumId = firstString(v, {"albumId", "album_id"});
    t.artworkUrl = firstString(v, {"artworkUrl", "artwork_url", "img", "image_url", "image"});
    t.year = firstString(v, {"year"});
    t.language = firstString(v, {"language"});
    t.label = firstString(v, {"label"});
    t.quality = firstString(v, {"quality"});
    t.bitrate = firstString(v, {"bitrate"});
    t.url = firstString(v, {"url", "play_url"});
    t.durationSec = std::max(0.0, firstNumber(v, {"durationSec", "duration", "duration_seconds"}, 0.0));
    if (t.durationSec == 0.0) {
        const double ms = firstNumber(v, {"durationMs", "duration_ms"}, 0.0);
        if (ms > 0.0) {
            t.durationSec = ms / 1000.0;
        }
    }
    t.playedAtMs = firstInt(v, {"playedAtMs", "playedAt", "played_at_ms"}, 0);
    t.explicitContent = firstBool(v, {"explicitContent", "explicit", "explicit_content"}, false);
    t.liked = firstBool(v, {"liked", "isLiked"}, false);
    t.disliked = firstBool(v, {"disliked", "isDisliked"}, false);
    t.inLibrary = firstBool(v, {"inLibrary", "in_library"}, false);
    t.downloaded = firstBool(v, {"downloaded", "isDownloaded"}, false);
    t.downloadProgress = std::clamp(firstNumber(v, {"downloadProgress", "progress"}, 0.0), 0.0, 1.0);
    return t;
}

std::vector<Track> parseTrackList(const JsonValue &arrVal) {
    std::vector<Track> out;
    if (!arrVal.isArray()) {
        return out;
    }
    const auto &arr = arrVal.asArray();
    out.reserve(arr.size());
    for (const auto &item : arr) {
        if (item.isObject()) {
            out.push_back(parseTrack(item));
        }
    }
    return out;
}

AlbumSummary parseAlbum(const JsonValue &v) {
    AlbumSummary a;
    if (!v.isObject()) {
        return a;
    }
    a.id = firstString(v, {"id", "albumId", "album_id"});
    a.title = firstString(v, {"title", "name"}, "Unknown Album");
    a.artist = firstString(v, {"artist", "subtitle", "primaryArtists"});
    a.artistId = firstString(v, {"artistId", "artist_id"});
    a.artworkUrl = firstString(v, {"artworkUrl", "artwork_url", "img", "image"});
    a.year = firstString(v, {"year"});
    a.language = firstString(v, {"language"});
    a.trackCount = static_cast<int>(firstInt(v, {"trackCount", "songCount", "count"}, 0));
    a.inLibrary = firstBool(v, {"inLibrary", "in_library"}, false);
    return a;
}

std::vector<AlbumSummary> parseAlbumList(const JsonValue &arrVal) {
    std::vector<AlbumSummary> out;
    if (!arrVal.isArray()) {
        return out;
    }
    const auto &arr = arrVal.asArray();
    out.reserve(arr.size());
    for (const auto &item : arr) {
        if (item.isObject()) {
            out.push_back(parseAlbum(item));
        }
    }
    return out;
}

ArtistSummary parseArtist(const JsonValue &v) {
    ArtistSummary a;
    if (!v.isObject()) {
        return a;
    }
    a.id = firstString(v, {"id", "artistId", "artist_id"});
    a.name = firstString(v, {"name", "title"}, "Unknown Artist");
    a.imageUrl = firstString(v, {"imageUrl", "image_url", "img", "artworkUrl", "image"});
    a.subtitle = firstString(v, {"subtitle", "description"});
    a.playCount = firstInt(v, {"playCount", "play_count", "plays"}, 0);
    a.following = firstBool(v, {"following", "liked", "isFollowing"}, false);
    return a;
}

std::vector<ArtistSummary> parseArtistList(const JsonValue &arrVal) {
    std::vector<ArtistSummary> out;
    if (!arrVal.isArray()) {
        return out;
    }
    const auto &arr = arrVal.asArray();
    out.reserve(arr.size());
    for (const auto &item : arr) {
        if (item.isObject()) {
            out.push_back(parseArtist(item));
        }
    }
    return out;
}

PlaylistStyle parsePlaylistStyle(const JsonValue &v) {
    PlaylistStyle s;
    if (!v.isObject()) {
        return s;
    }
    s.colorHex = firstString(v, {"colorHex", "color"});
    s.accentHex = firstString(v, {"accentHex", "accent"});
    s.icon = firstString(v, {"icon"}, "music.note.list");
    s.shape = firstString(v, {"shape"}, "rounded");
    s.cornerRadius = firstNumber(v, {"cornerRadius"}, 16.0);
    s.starSides = static_cast<int>(firstInt(v, {"starSides"}, 5));
    return s;
}

PlaylistSummary parsePlaylist(const JsonValue &v) {
    PlaylistSummary p;
    if (!v.isObject()) {
        return p;
    }
    p.name = firstString(v, {"name", "title"}, "Playlist");
    p.id = firstString(v, {"id"}, p.name);
    p.owner = firstString(v, {"owner"});
    p.subtitle = firstString(v, {"subtitle"});
    p.description = firstString(v, {"description"});
    p.artworkUrl = firstString(v, {"artworkUrl", "img", "image"});
    if (const auto *mosaic = v.getArray("mosaicUrls")) {
        for (const auto &u : *mosaic) {
            if (u.isString() && !u.asString().empty()) {
                p.mosaicUrls.push_back(u.asString());
            }
        }
    }
    if (const auto *style = v.find("style"); style && style->isObject()) {
        p.style = parsePlaylistStyle(*style);
    }
    p.trackCount = static_cast<int>(firstInt(v, {"trackCount", "songCount", "count"}, 0));
    p.isAiGenerated = firstBool(v, {"isAiGenerated", "isAi"}, false);
    p.isSavedInLibrary = firstBool(v, {"isSavedInLibrary", "saved"}, false);
    p.userRating = static_cast<int>(firstInt(v, {"userRating", "rating"}, 0));
    return p;
}

MixCard parseMixCard(const JsonValue &v) {
    MixCard m;
    if (!v.isObject()) {
        return m;
    }
    m.id = firstString(v, {"id", "mixKey", "playlistId"});
    m.title = firstString(v, {"title", "name"}, "Mix");
    m.subtitle = firstString(v, {"subtitle", "categoryTitle", "description"});
    m.reason = firstString(v, {"reason"});
    m.artworkUrl = firstString(v, {"artworkUrl", "img", "image"});
    m.kind = firstString(v, {"kind"}, "daily");
    m.userRating = static_cast<int>(firstInt(v, {"userRating", "rating"}, 0));
    m.saved = firstBool(v, {"saved"}, false);
    if (const auto *tracks = v.find("tracks")) {
        m.tracks = parseTrackList(*tracks);
    } else if (const auto *songs = v.find("songs")) {
        m.tracks = parseTrackList(*songs);
    }
    m.trackCount = static_cast<int>(firstInt(v, {"trackCount", "count"}, static_cast<int64_t>(m.tracks.size())));
    return m;
}

void applyLyricsObject(LyricsState &lyrics, const JsonValue &payload) {
    if (!payload.isObject()) {
        return;
    }
    if (const auto *id = payload.find("trackId"); id && id->isString()) {
        lyrics.trackId = id->asString();
    }
    if (const auto *plain = payload.find("plainText"); plain && plain->isString()) {
        lyrics.plainText = plain->asString();
    } else if (const auto *plainAlt = payload.find("plainLyrics"); plainAlt && plainAlt->isString()) {
        lyrics.plainText = plainAlt->asString();
    }
    if (const auto *src = payload.find("source"); src && src->isString()) {
        lyrics.source = src->asString();
    }
    if (const auto *loading = payload.find("loading"); loading && loading->isBool()) {
        lyrics.loading = loading->asBool();
    }
    if (const auto *unavailable = payload.find("unavailable"); unavailable && unavailable->isBool()) {
        lyrics.unavailable = unavailable->asBool();
    }
    if (const auto *synced = payload.find("synced"); synced && synced->isBool()) {
        lyrics.synced = synced->asBool();
    }
    if (const auto *lines = payload.getArray("lines")) {
        lyrics.lines.clear();
        lyrics.lines.reserve(lines->size());
        bool anyTimed = false;
        for (const auto &entry : *lines) {
            if (entry.isObject()) {
                LyricLine line;
                line.timeSec = firstNumber(entry, {"timeSec", "time"}, -1.0);
                line.text = firstString(entry, {"text", "line"});
                if (line.timeSec >= 0.0) {
                    anyTimed = true;
                }
                lyrics.lines.push_back(std::move(line));
            } else if (entry.isString()) {
                lyrics.lines.push_back({-1.0, entry.asString()});
            }
        }
        if (!payload.find("synced")) {
            lyrics.synced = anyTimed;
        }
    }
}

void applyPlaybackObject(PlaybackState &pb, const JsonValue &v, StateDirty &dirty) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *has = v.find("hasTrack"); has && has->isBool()) {
        pb.hasTrack = has->asBool();
        dirty |= StateDirty::Playback;
    }
    if (const auto *track = v.find("currentTrack")) {
        if (track->isObject()) {
            pb.currentTrack = parseTrack(*track);
            pb.hasTrack = !pb.currentTrack.id.empty() || !pb.currentTrack.title.empty();
            dirty |= StateDirty::Playback;
        } else if (track->isNull()) {
            pb.currentTrack = {};
            pb.hasTrack = false;
            dirty |= StateDirty::Playback;
        }
    }
    if (const auto *t = v.find("currentTimeSec"); t && t->isNumber()) {
        pb.currentTimeSec = std::max(0.0, t->asNumber());
        dirty |= StateDirty::Playback;
    }
    if (const auto *d = v.find("durationSec"); d && d->isNumber()) {
        pb.durationSec = std::max(0.0, d->asNumber());
        dirty |= StateDirty::Playback;
    }
    if (const auto *b = v.find("bufferedEndSec"); b && b->isNumber()) {
        pb.bufferedEndSec = std::max(0.0, b->asNumber());
        dirty |= StateDirty::Playback;
    }
    if (const auto *p = v.find("playing"); p && p->isBool()) {
        pb.playing = p->asBool();
        dirty |= StateDirty::Playback;
    }
    if (const auto *l = v.find("loading"); l && l->isBool()) {
        pb.loading = l->asBool();
        dirty |= StateDirty::Playback;
    }
    if (const auto *s = v.find("shuffle"); s && s->isBool()) {
        pb.shuffle = s->asBool();
        dirty |= StateDirty::Playback;
    }
    if (const auto *r = v.find("repeat"); r && r->isNumber()) {
        const int rv = std::clamp(static_cast<int>(r->asInt()), 0, 2);
        pb.repeat = static_cast<RepeatMode>(rv);
        dirty |= StateDirty::Playback;
    }
    if (const auto *vol = v.find("volume"); vol && vol->isNumber()) {
        pb.volume = std::clamp(vol->asNumber(), 0.0, 1.0);
        dirty |= StateDirty::Playback;
    }
    if (const auto *ios = v.find("isIosUserAgent"); ios && ios->isBool()) {
        pb.isIosUserAgent = ios->asBool();
        dirty |= StateDirty::Playback;
    }
    if (const auto *qi = v.find("queueIndex"); qi && qi->isNumber()) {
        pb.queueIndex = qi->asInt();
        dirty |= StateDirty::Queue;
    }
    if (const auto *uq = v.find("userQueue"); uq && uq->isArray()) {
        pb.userQueue = parseTrackList(*uq);
        dirty |= StateDirty::Queue;
    }
    if (const auto *q = v.find("queue"); q && q->isArray()) {
        pb.queue = parseTrackList(*q);
        dirty |= StateDirty::Queue;
    }
    if (const auto *h = v.find("playHistory"); h && h->isArray()) {
        pb.playHistory = parseTrackList(*h);
        dirty |= StateDirty::Queue;
    }
    if (const auto *lyrics = v.find("lyrics"); lyrics && lyrics->isObject()) {
        applyLyricsObject(pb.lyrics, *lyrics);
        dirty |= StateDirty::Lyrics;
    }
}

void applyHomeObject(HomeState &home, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *loading = v.find("loading"); loading && loading->isBool()) {
        home.loading = loading->asBool();
    }
    if (const auto *refreshing = v.find("refreshingMixes"); refreshing && refreshing->isBool()) {
        home.refreshingMixes = refreshing->asBool();
    }
    if (const auto *err = v.find("lastError"); err && err->isString()) {
        home.lastError = err->asString();
    }
    if (const auto *wrapped = v.find("wrapped"); wrapped && wrapped->isObject()) {
        if (const auto *avail = wrapped->find("available"); avail && avail->isBool()) {
            home.wrapped.available = avail->asBool();
        }
        if (const auto *yr = wrapped->find("year"); yr && yr->isNumber()) {
            home.wrapped.year = static_cast<int>(yr->asInt());
        }
        if (const auto *title = wrapped->find("title"); title && title->isString()) {
            home.wrapped.title = title->asString();
        }
        if (const auto *sub = wrapped->find("subtitle"); sub && sub->isString()) {
            home.wrapped.subtitle = sub->asString();
        }
        if (const auto *route = wrapped->find("route"); route && route->isString()) {
            home.wrapped.route = route->asString();
        }
    }
    if (const auto *mixes = v.getArray("dailyMixes")) {
        home.dailyMixes.clear();
        home.dailyMixes.reserve(mixes->size());
        for (const auto &item : *mixes) {
            if (item.isObject()) {
                home.dailyMixes.push_back(parseMixCard(item));
            }
        }
    }
    if (const auto *fy = v.find("forYouSongs"); fy && fy->isArray()) {
        home.forYouSongs = parseTrackList(*fy);
    }
    if (const auto *qp = v.find("quickPicks"); qp && qp->isArray()) {
        home.quickPicks = parseTrackList(*qp);
    }
    if (const auto *tr = v.find("trending"); tr && tr->isArray()) {
        home.trending = parseTrackList(*tr);
    }
    if (const auto *rp = v.find("recentlyPlayed"); rp && rp->isArray()) {
        home.recentlyPlayed = parseTrackList(*rp);
    }
}

void applySearchObject(SearchState &search, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *q = v.find("query"); q && q->isString()) {
        search.query = q->asString();
    }
    if (const auto *f = v.find("filter")) {
        if (f->isString()) {
            const std::string lower = toLowerCopy(f->asString());
            if (lower == "songs") {
                search.filter = SearchFilter::Songs;
            } else if (lower == "albums") {
                search.filter = SearchFilter::Albums;
            } else if (lower == "artists") {
                search.filter = SearchFilter::Artists;
            } else {
                search.filter = SearchFilter::All;
            }
        } else if (f->isNumber()) {
            search.filter = static_cast<SearchFilter>(std::clamp(static_cast<int>(f->asInt()), 0, 3));
        }
    }
    if (const auto *loading = v.find("loading"); loading && loading->isBool()) {
        search.loading = loading->asBool();
    }
    if (const auto *hs = v.find("hasSearched"); hs && hs->isBool()) {
        search.hasSearched = hs->asBool();
    }
    if (const auto *err = v.find("errorMessage"); err && err->isString()) {
        search.errorMessage = err->asString();
    }
    if (const auto *hist = v.getArray("history")) {
        search.history.clear();
        search.history.reserve(hist->size());
        for (const auto &item : *hist) {
            if (!item.isObject()) {
                continue;
            }
            SearchHistoryEntry e;
            e.id = firstString(item, {"id", "targetId", "query"});
            e.query = firstString(item, {"query", "name", "title"});
            e.type = firstString(item, {"type"}, "query");
            e.subtitle = firstString(item, {"subtitle", "artist"});
            e.artworkUrl = firstString(item, {"artworkUrl", "img", "image"});
            e.targetId = firstString(item, {"targetId", "id"});
            search.history.push_back(std::move(e));
        }
    }
    if (const auto *ht = v.find("hasTopResult"); ht && ht->isBool()) {
        search.hasTopResult = ht->asBool();
    }
    if (const auto *tk = v.find("topResultKind"); tk && tk->isString()) {
        search.topResultKind = tk->asString();
    }
    if (const auto *ts = v.find("topSong"); ts && ts->isObject()) {
        search.topSong = parseTrack(*ts);
    }
    if (const auto *ta = v.find("topAlbum"); ta && ta->isObject()) {
        search.topAlbum = parseAlbum(*ta);
    }
    if (const auto *tar = v.find("topArtist"); tar && tar->isObject()) {
        search.topArtist = parseArtist(*tar);
    }
    if (const auto *songs = v.find("songs"); songs && songs->isArray()) {
        search.songs = parseTrackList(*songs);
    }
    if (const auto *albums = v.find("albums"); albums && albums->isArray()) {
        search.albums = parseAlbumList(*albums);
    }
    if (const auto *artists = v.find("artists"); artists && artists->isArray()) {
        search.artists = parseArtistList(*artists);
    }
}

void applyDownloadsObject(DownloadsState &dl, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *s = v.find("supported"); s && s->isBool()) {
        dl.supported = s->asBool();
    }
    if (const auto *m = v.find("memoryOnly"); m && m->isBool()) {
        dl.memoryOnly = m->asBool();
    }
    if (const auto *u = v.find("usedBytes"); u && u->isNumber()) {
        dl.usedBytes = std::max<int64_t>(0, u->asInt());
    }
    if (const auto *q = v.find("quotaBytes"); q && q->isNumber()) {
        dl.quotaBytes = std::max<int64_t>(0, q->asInt());
    }
    if (const auto *ut = v.find("usageText"); ut && ut->isString()) {
        dl.usageText = ut->asString();
    }
    if (const auto *qt = v.find("quotaText"); qt && qt->isString()) {
        dl.quotaText = qt->asString();
    }
    if (const auto *items = v.getArray("items")) {
        dl.items.clear();
        dl.items.reserve(items->size());
        for (const auto &entry : *items) {
            if (!entry.isObject()) {
                continue;
            }
            DownloadItem item;
            if (const auto *tr = entry.find("track"); tr && tr->isObject()) {
                item.track = parseTrack(*tr);
            } else {
                item.track = parseTrack(entry);
            }
            item.trackId = firstString(entry, {"trackId", "id"}, item.track.id);
            item.bytes = std::max<int64_t>(0, firstInt(entry, {"bytes", "sizeBytes"}, 0));
            item.progress = std::clamp(firstNumber(entry, {"progress"}, 1.0), 0.0, 1.0);
            item.status = firstString(entry, {"status"}, "downloaded");
            item.progressText = firstString(entry, {"progressText"});
            dl.items.push_back(std::move(item));
        }
    }
}

void applyLibraryObject(LibraryState &lib, const JsonValue &v, StateDirty &dirty) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *tab = v.find("activeTab"); tab && tab->isNumber()) {
        lib.activeTab = static_cast<LibraryTab>(std::clamp(static_cast<int>(tab->asInt()), 0, 5));
        dirty |= StateDirty::Library;
    }
    if (const auto *fq = v.find("filterQuery"); fq && fq->isString()) {
        lib.filterQuery = fq->asString();
        dirty |= StateDirty::Library;
    }
    if (const auto *pls = v.getArray("playlists")) {
        lib.playlists.clear();
        lib.playlists.reserve(pls->size());
        for (const auto &item : *pls) {
            if (item.isObject()) {
                lib.playlists.push_back(parsePlaylist(item));
            }
        }
        dirty |= StateDirty::Library;
    }
    if (const auto *liked = v.find("likedSongs"); liked && liked->isArray()) {
        lib.likedSongs = parseTrackList(*liked);
        dirty |= StateDirty::Library;
    }
    if (const auto *artists = v.find("artists"); artists && artists->isArray()) {
        lib.artists = parseArtistList(*artists);
        dirty |= StateDirty::Library;
    }
    if (const auto *albums = v.find("albums"); albums && albums->isArray()) {
        lib.albums = parseAlbumList(*albums);
        dirty |= StateDirty::Library;
    }
    if (const auto *dl = v.find("downloads"); dl && dl->isObject()) {
        applyDownloadsObject(lib.downloads, *dl);
        dirty |= StateDirty::Downloads;
    }
    if (const auto *hist = v.find("history"); hist && hist->isArray()) {
        lib.history = parseTrackList(*hist);
        dirty |= StateDirty::Library;
    }
}

void applyDetailObject(DetailState &detail, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *loading = v.find("loading"); loading && loading->isBool()) {
        detail.loading = loading->asBool();
    }
    if (const auto *err = v.find("errorMessage"); err && err->isString()) {
        detail.errorMessage = err->asString();
    }
    if (const auto *pl = v.find("playlist"); pl && pl->isObject()) {
        detail.playlist = parsePlaylist(*pl);
    }
    if (const auto *plt = v.find("playlistTracks"); plt && plt->isArray()) {
        detail.playlistTracks = parseTrackList(*plt);
    }
    if (const auto *al = v.find("album"); al && al->isObject()) {
        detail.album = parseAlbum(*al);
    }
    if (const auto *alt = v.find("albumTracks"); alt && alt->isArray()) {
        detail.albumTracks = parseTrackList(*alt);
    }
    if (const auto *ar = v.find("artist"); ar && ar->isObject()) {
        detail.artist = parseArtist(*ar);
    }
    if (const auto *ats = v.find("artistTopSongs"); ats && ats->isArray()) {
        detail.artistTopSongs = parseTrackList(*ats);
    }
    if (const auto *aa = v.find("artistAlbums"); aa && aa->isArray()) {
        detail.artistAlbums = parseAlbumList(*aa);
    }
}

void applyEqualizerObject(EqualizerState &eq, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *pid = v.find("presetId"); pid && pid->isString()) {
        eq.presetId = pid->asString();
    }
    if (const auto *bands = v.getArray("bandsDb")) {
        for (size_t i = 0; i < std::min(kEqBandCount, bands->size()); ++i) {
            if ((*bands)[i].isNumber() && std::isfinite((*bands)[i].asNumber())) {
                eq.bandsDb[i] = static_cast<float>(std::clamp((*bands)[i].asNumber(), -12.0, 12.0));
            }
        }
    } else if (const auto *bandMap = v.getObject("bands")) {
        for (const auto &[k, val] : *bandMap) {
            if (!val.isNumber() || !std::isfinite(val.asNumber())) {
                continue;
            }
            for (size_t i = 0; i < kEqBandCount; ++i) {
                if (kEqBands[i].key == k) {
                    eq.bandsDb[i] = static_cast<float>(std::clamp(val.asNumber(), -12.0, 12.0));
                    break;
                }
            }
        }
    }
}

void applySleepTimerObject(SleepTimerState &timer, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *a = v.find("active"); a && a->isBool()) {
        timer.active = a->asBool();
    }
    if (const auto *eot = v.find("endOfTrack"); eot && eot->isBool()) {
        timer.endOfTrack = eot->asBool();
    }
    if (const auto *rem = v.find("remainingSec"); rem && rem->isNumber()) {
        timer.remainingSec = std::max(0.0, rem->asNumber());
    }
    if (const auto *cm = v.find("customMinutes"); cm && cm->isNumber()) {
        timer.customMinutes = std::max(1, static_cast<int>(cm->asInt()));
    }
    if (const auto *lbl = v.find("label"); lbl && lbl->isString()) {
        timer.label = lbl->asString();
    }
}

void applySettingsObject(SettingsState &settings, const JsonValue &v, StateDirty &dirty) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *app = v.find("appearance")) {
        if (app->isString()) {
            settings.appearance = AppState::appearanceFromString(app->asString());
        } else if (app->isNumber()) {
            settings.appearance =
                static_cast<AppearanceMode>(std::clamp(static_cast<int>(app->asInt()), 0, 2));
        }
        dirty |= StateDirty::Settings;
    }
    if (const auto *q = v.find("quality"); q && q->isString()) {
        settings.quality = AppState::qualityFromString(q->asString());
        dirty |= StateDirty::Settings;
    }
    if (const auto *eq = v.find("equalizer"); eq && eq->isObject()) {
        applyEqualizerObject(settings.equalizer, *eq);
        dirty |= StateDirty::Equalizer;
    }
    if (const auto *timer = v.find("sleepTimer"); timer && timer->isObject()) {
        applySleepTimerObject(settings.sleepTimer, *timer);
        dirty |= StateDirty::Timer;
    }
    if (const auto *os = v.find("offlineSupport"); os && os->isBool()) {
        settings.offlineSupport = os->asBool();
        dirty |= StateDirty::Settings;
    }
    if (const auto *cr = v.find("appCacheInfoReady"); cr && cr->isBool()) {
        settings.appCacheInfoReady = cr->asBool();
        dirty |= StateDirty::Settings;
    }
    if (const auto *ver = v.find("appVersion"); ver && ver->isString()) {
        settings.appVersion = ver->asString();
        dirty |= StateDirty::Settings;
    }
}

void applyAuthObject(AuthState &auth, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *c = v.find("configured"); c && c->isBool()) {
        auth.configured = c->asBool();
    }
    if (const auto *s = v.find("signedIn"); s && s->isBool()) {
        auth.signedIn = s->asBool();
    }
    if (const auto *dev = v.find("isAuthorizedDev"); dev && dev->isBool()) {
        auth.isAuthorizedDev = dev->asBool();
    }
    if (const auto *uid = v.find("userId"); uid && uid->isString()) {
        auth.userId = uid->asString();
    }
    if (const auto *u = v.find("username"); u && u->isString()) {
        auth.username = u->asString();
    }
    if (const auto *e = v.find("email"); e && e->isString()) {
        auth.email = e->asString();
    }
    if (const auto *a = v.find("avatarUrl"); a && a->isString()) {
        auth.avatarUrl = a->asString();
    }
}

void applyStatsObject(StatsState &stats, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *loading = v.find("loading"); loading && loading->isBool()) {
        stats.loading = loading->asBool();
    }
    stats.totalPlays = firstInt(v, {"totalPlays", "total_plays"}, stats.totalPlays);
    stats.totalMinutes = firstInt(v, {"totalMinutes", "total_minutes"}, stats.totalMinutes);
    stats.uniqueTracks = firstInt(v, {"uniqueTracks", "unique_tracks"}, stats.uniqueTracks);
    stats.uniqueArtists = firstInt(v, {"uniqueArtists", "unique_artists"}, stats.uniqueArtists);
    stats.likedCount = firstInt(v, {"likedCount", "liked_count"}, stats.likedCount);
    if (const auto *ta = v.find("topArtists"); ta && ta->isArray()) {
        stats.topArtists = parseArtistList(*ta);
    }
    if (const auto *tt = v.find("topTracks"); tt && tt->isArray()) {
        stats.topTracks = parseTrackList(*tt);
    }
    if (const auto *days = v.getArray("recentDays")) {
        stats.recentDays.clear();
        stats.recentDays.reserve(days->size());
        for (const auto &item : *days) {
            if (!item.isObject()) {
                continue;
            }
            ActivityDay d;
            d.dateLabel = firstString(item, {"dateLabel", "date", "day"});
            d.plays = firstInt(item, {"plays"}, 0);
            d.minutes = firstInt(item, {"minutes"}, 0);
            stats.recentDays.push_back(std::move(d));
        }
    }
}

void applyReviewsObject(ReviewsState &reviews, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *loading = v.find("loading"); loading && loading->isBool()) {
        reviews.loading = loading->asBool();
    }
    if (const auto *filter = v.find("filter"); filter && filter->isString()) {
        reviews.filter = filter->asString();
    }
    if (const auto *err = v.find("errorMessage"); err && err->isString()) {
        reviews.errorMessage = err->asString();
    }
    if (const auto *items = v.getArray("items")) {
        reviews.items.clear();
        reviews.items.reserve(items->size());
        for (const auto &entry : *items) {
            if (!entry.isObject()) {
                continue;
            }
            ReviewItem r;
            r.id = firstString(entry, {"id"});
            r.author = firstString(entry, {"author", "name"}, "Anonymous Listener");
            r.category = firstString(entry, {"category"}, "general");
            r.message = firstString(entry, {"message"});
            r.createdAt = firstString(entry, {"createdAt", "created_at"});
            r.rating = std::clamp(static_cast<int>(firstInt(entry, {"rating"}, 5)), 1, 5);
            r.status = firstString(entry, {"status"});
            reviews.items.push_back(std::move(r));
        }
    }
}

void applySpotifyImportObject(SpotifyImportState &sp, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *li = v.find("linkInput"); li && li->isString()) {
        sp.linkInput = li->asString();
    }
    if (const auto *pt = v.find("playlistTitle"); pt && pt->isString()) {
        sp.playlistTitle = pt->asString();
    }
    if (const auto *imp = v.find("importing"); imp && imp->isBool()) {
        sp.importing = imp->asBool();
    }
    sp.matchedCount = static_cast<int>(firstInt(v, {"matchedCount"}, sp.matchedCount));
    sp.totalCount = static_cast<int>(firstInt(v, {"totalCount"}, sp.totalCount));
    if (const auto *msg = v.find("statusMessage"); msg && msg->isString()) {
        sp.statusMessage = msg->asString();
    }
    if (const auto *songs = v.find("matchedSongs"); songs && songs->isArray()) {
        sp.matchedSongs = parseTrackList(*songs);
    }
}

void applyYtMusicImportObject(YouTubeImportState &yt, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *c = v.find("configured"); c && c->isBool()) {
        yt.configured = c->asBool();
    }
    if (const auto *cn = v.find("connected"); cn && cn->isBool()) {
        yt.connected = cn->asBool();
    }
    if (const auto *l = v.find("loading"); l && l->isBool()) {
        yt.loading = l->asBool();
    }
    if (const auto *i = v.find("importing"); i && i->isBool()) {
        yt.importing = i->asBool();
    }
    if (const auto *ilm = v.find("importLikedMusic"); ilm && ilm->isBool()) {
        yt.importLikedMusic = ilm->asBool();
    }
    if (const auto *inm = v.find("includeNonMusic"); inm && inm->isBool()) {
        yt.includeNonMusic = inm->asBool();
    }
    if (const auto *is = v.find("importSubscriptions"); is && is->isBool()) {
        yt.importSubscriptions = is->asBool();
    }
    yt.musicLikedCount = static_cast<int>(firstInt(v, {"musicLikedCount"}, yt.musicLikedCount));
    yt.allLikedCount = static_cast<int>(firstInt(v, {"allLikedCount"}, yt.allLikedCount));
    yt.subscriptionsCount = static_cast<int>(firstInt(v, {"subscriptionsCount"}, yt.subscriptionsCount));
    if (const auto *msg = v.find("statusMessage"); msg && msg->isString()) {
        yt.statusMessage = msg->asString();
    }
    if (const auto *pls = v.getArray("playlists")) {
        yt.playlists.clear();
        yt.playlists.reserve(pls->size());
        for (const auto &entry : *pls) {
            if (!entry.isObject()) {
                continue;
            }
            YouTubePlaylistOption opt;
            opt.id = firstString(entry, {"id"});
            opt.title = firstString(entry, {"title", "name"}, "Playlist");
            opt.itemCount = static_cast<int>(firstInt(entry, {"itemCount", "count"}, 0));
            opt.thumbnailUrl = firstString(entry, {"thumbnailUrl", "thumbnail", "img"});
            opt.selected = firstBool(entry, {"selected"}, false);
            yt.playlists.push_back(std::move(opt));
        }
    }
}

void applyVibeMixObject(VibeMixState &vm, const JsonValue &v) {
    if (!v.isObject()) {
        return;
    }
    if (const auto *p = v.find("prompt"); p && p->isString()) {
        vm.prompt = p->asString();
    }
    if (const auto *it = v.find("infuseTaste"); it && it->isBool()) {
        vm.infuseTaste = it->asBool();
    }
    if (const auto *g = v.find("generating"); g && g->isBool()) {
        vm.generating = g->asBool();
    }
    if (const auto *msg = v.find("statusMessage"); msg && msg->isString()) {
        vm.statusMessage = msg->asString();
    }
    if (const auto *err = v.find("errorMessage"); err && err->isString()) {
        vm.errorMessage = err->asString();
    }
    if (const auto *pl = v.find("lastGeneratedPlaylist"); pl && pl->isObject()) {
        vm.lastGeneratedPlaylist = parsePlaylist(*pl);
    }
}

void applyChangelogArray(std::vector<ChangelogEntry> &entries, const JsonValue &v) {
    const JsonValue::Array *arr = nullptr;
    if (v.isArray()) {
        arr = &v.asArray();
    } else if (v.isObject()) {
        arr = v.getArray("items");
    }
    if (!arr) {
        return;
    }
    entries.clear();
    entries.reserve(arr->size());
    for (const auto &item : *arr) {
        if (!item.isObject()) {
            continue;
        }
        ChangelogEntry e;
        e.version = firstString(item, {"version"});
        e.date = firstString(item, {"date"});
        e.title = firstString(item, {"title"});
        e.expanded = firstBool(item, {"expanded"}, false);
        if (const auto *highlights = item.getArray("highlights")) {
            for (const auto &h : *highlights) {
                if (h.isString()) {
                    e.highlights.push_back(h.asString());
                }
            }
        }
        entries.push_back(std::move(e));
    }
}

} // namespace

AppState &AppState::shared() {
    static AppState instance;
    return instance;
}

AppState::ListenerId AppState::subscribe(StateDirty mask, Listener listener) {
    if (!listener) {
        return 0;
    }
    const ListenerId id = nextId_++;
    listeners_.push_back(Entry{id, mask, std::move(listener)});
    return id;
}

void AppState::unsubscribe(ListenerId id) {
    if (id == 0) {
        return;
    }
    std::erase_if(listeners_, [id](const Entry &entry) { return entry.id == id; });
}

void AppState::notify(StateDirty flags) {
    if (flags == StateDirty::None || listeners_.empty()) {
        return;
    }
    // Snapshot IDs + callbacks so unsubscribing another listener mid-dispatch prevents invoking it.
    std::vector<std::pair<ListenerId, Listener>> matching;
    matching.reserve(listeners_.size());
    for (const auto &entry : listeners_) {
        if (hasDirty(flags, entry.mask) && entry.callback) {
            matching.emplace_back(entry.id, entry.callback);
        }
    }
    for (const auto &[id, cb] : matching) {
        const bool stillSubscribed = std::any_of(
            listeners_.begin(), listeners_.end(),
            [id](const Entry &entry) { return entry.id == id; }
        );
        if (stillSubscribed) {
            cb(*this, flags);
        }
    }
}

void AppState::applyStateJson(const JsonValue &root) {
    if (!root.isObject()) {
        return;
    }
    StateDirty dirty = StateDirty::None;
    if (const auto *pb = root.find("playback"); pb && pb->isObject()) {
        applyPlaybackObject(playback, *pb, dirty);
    }
    if (const auto *h = root.find("home"); h && h->isObject()) {
        applyHomeObject(home, *h);
        dirty |= StateDirty::Home;
    }
    if (const auto *s = root.find("search"); s && s->isObject()) {
        applySearchObject(search, *s);
        dirty |= StateDirty::Search;
    }
    if (const auto *lib = root.find("library"); lib && lib->isObject()) {
        applyLibraryObject(library, *lib, dirty);
    }
    if (const auto *d = root.find("detail"); d && d->isObject()) {
        applyDetailObject(detail, *d);
        dirty |= StateDirty::Detail;
    }
    if (const auto *st = root.find("settings"); st && st->isObject()) {
        applySettingsObject(settings, *st, dirty);
    }
    if (const auto *a = root.find("auth"); a && a->isObject()) {
        applyAuthObject(auth, *a);
        dirty |= StateDirty::Auth;
    }
    if (const auto *statsVal = root.find("stats"); statsVal && statsVal->isObject()) {
        applyStatsObject(stats, *statsVal);
        dirty |= StateDirty::Stats;
    }
    if (const auto *rev = root.find("reviews"); rev && rev->isObject()) {
        applyReviewsObject(reviews, *rev);
        dirty |= StateDirty::Reviews;
    }
    if (const auto *sp = root.find("spotifyImport"); sp && sp->isObject()) {
        applySpotifyImportObject(spotifyImport, *sp);
        dirty |= StateDirty::Imports;
    }
    if (const auto *yt = root.find("ytMusicImport"); yt && yt->isObject()) {
        applyYtMusicImportObject(ytMusicImport, *yt);
        dirty |= StateDirty::Imports;
    }
    if (const auto *vm = root.find("vibeMix"); vm && vm->isObject()) {
        applyVibeMixObject(vibeMix, *vm);
        dirty |= StateDirty::VibeMix;
    }
    if (const auto *cl = root.find("changelog")) {
        applyChangelogArray(changelog, *cl);
        dirty |= StateDirty::Changelog;
    }
    if (const auto *envVal = root.find("env"); envVal && envVal->isObject()) {
        if (const auto *t = envVal->find("safeTopPt"); t && t->isNumber()) {
            env.safeTopPt = std::max(0.0, t->asNumber());
        }
        if (const auto *l = envVal->find("safeLeftPt"); l && l->isNumber()) {
            env.safeLeftPt = std::max(0.0, l->asNumber());
        }
        if (const auto *b = envVal->find("safeBottomPt"); b && b->isNumber()) {
            env.safeBottomPt = std::max(0.0, b->asNumber());
        }
        if (const auto *r = envVal->find("safeRightPt"); r && r->isNumber()) {
            env.safeRightPt = std::max(0.0, r->asNumber());
        }
        if (const auto *kb = envVal->find("keyboardInsetPt"); kb && kb->isNumber()) {
            env.keyboardInsetPt = std::max(0.0, kb->asNumber());
        }
        if (const auto *off = envVal->find("viewportOffsetTopPt"); off && off->isNumber()) {
            env.viewportOffsetTopPt = off->asNumber();
        }
        if (const auto *ra = envVal->find("resolvedAppearance"); ra && ra->isString()) {
            env.resolvedAppearance = appearanceFromString(ra->asString());
        }
        if (const auto *cw = envVal->find("isCompactWidth"); cw && cw->isBool()) {
            env.isCompactWidth = cw->asBool();
        }
        dirty |= StateDirty::Environment;
    }
    notify(dirty);
}

void AppState::applyChannelJson(std::string_view channel, const JsonValue &payload) {
    StateDirty dirty = StateDirty::None;
    if (channel == "playback") {
        applyPlaybackObject(playback, payload, dirty);
    } else if (channel == "queue") {
        applyPlaybackObject(playback, payload, dirty);
        dirty |= StateDirty::Queue;
    } else if (channel == "lyrics") {
        applyLyricsObject(playback.lyrics, payload);
        dirty |= StateDirty::Lyrics;
    } else if (channel == "home") {
        applyHomeObject(home, payload);
        dirty |= StateDirty::Home;
    } else if (channel == "search") {
        applySearchObject(search, payload);
        dirty |= StateDirty::Search;
    } else if (channel == "library") {
        applyLibraryObject(library, payload, dirty);
    } else if (channel == "detail") {
        applyDetailObject(detail, payload);
        dirty |= StateDirty::Detail;
    } else if (channel == "settings") {
        applySettingsObject(settings, payload, dirty);
    } else if (channel == "equalizer") {
        applyEqualizerObject(settings.equalizer, payload);
        dirty |= StateDirty::Equalizer;
    } else if (channel == "timer") {
        applySleepTimerObject(settings.sleepTimer, payload);
        dirty |= StateDirty::Timer;
    } else if (channel == "auth") {
        applyAuthObject(auth, payload);
        dirty |= StateDirty::Auth;
    } else if (channel == "downloads") {
        applyDownloadsObject(library.downloads, payload);
        dirty |= StateDirty::Downloads;
    } else if (channel == "stats") {
        applyStatsObject(stats, payload);
        dirty |= StateDirty::Stats;
    } else if (channel == "reviews") {
        applyReviewsObject(reviews, payload);
        dirty |= StateDirty::Reviews;
    } else if (channel == "spotifyImport") {
        applySpotifyImportObject(spotifyImport, payload);
        dirty |= StateDirty::Imports;
    } else if (channel == "ytMusicImport") {
        applyYtMusicImportObject(ytMusicImport, payload);
        dirty |= StateDirty::Imports;
    } else if (channel == "vibeMix") {
        applyVibeMixObject(vibeMix, payload);
        dirty |= StateDirty::VibeMix;
    } else if (channel == "changelog") {
        applyChangelogArray(changelog, payload);
        dirty |= StateDirty::Changelog;
    } else if (channel == "imports") {
        if (const auto *sp = payload.find("spotifyImport"); sp && sp->isObject()) {
            applySpotifyImportObject(spotifyImport, *sp);
        }
        if (const auto *yt = payload.find("ytMusicImport"); yt && yt->isObject()) {
            applyYtMusicImportObject(ytMusicImport, *yt);
        }
        dirty |= StateDirty::Imports;
    }
    notify(dirty);
}

void AppState::applyLyricsJson(const JsonValue &payload) {
    applyLyricsObject(playback.lyrics, payload);
    notify(StateDirty::Lyrics);
}

void AppState::applyPlaybackTick(
    double currentTimeSec,
    double durationSec,
    double bufferedEndSec,
    bool playing,
    bool loading,
    bool shuffle,
    RepeatMode repeatMode
) {
    bool changed = false;
    const double safeTime = std::isfinite(currentTimeSec) ? std::max(0.0, currentTimeSec) : 0.0;
    const double safeDuration = std::isfinite(durationSec) ? std::max(0.0, durationSec) : 0.0;
    const double safeBuffered = std::isfinite(bufferedEndSec) ? std::max(0.0, bufferedEndSec) : 0.0;

    if (std::abs(playback.currentTimeSec - safeTime) > 1e-4) {
        playback.currentTimeSec = safeTime;
        changed = true;
    }
    if (std::abs(playback.durationSec - safeDuration) > 1e-4) {
        playback.durationSec = safeDuration;
        changed = true;
    }
    if (std::abs(playback.bufferedEndSec - safeBuffered) > 1e-4) {
        playback.bufferedEndSec = safeBuffered;
        changed = true;
    }
    if (playback.playing != playing) {
        playback.playing = playing;
        changed = true;
    }
    if (playback.loading != loading) {
        playback.loading = loading;
        changed = true;
    }
    if (playback.shuffle != shuffle) {
        playback.shuffle = shuffle;
        changed = true;
    }
    if (playback.repeat != repeatMode) {
        playback.repeat = repeatMode;
        changed = true;
    }
    if (changed) {
        notify(StateDirty::Playback);
    }
}

void AppState::pushToast(std::string message, ToastKind kind, double durationSec) {
    if (message.empty()) {
        return;
    }
    lastToast.seq = nextToastSeq_++;
    lastToast.text = std::move(message);
    lastToast.kind = kind;
    lastToast.durationSec = (std::isfinite(durationSec) && durationSec > 0.2) ? durationSec : 2.6;
    notify(StateDirty::Toast);
}

std::string AppState::formatDuration(double seconds) {
    if (!std::isfinite(seconds) || seconds < 0.0) {
        return "0:00";
    }
    const int64_t totalSec = static_cast<int64_t>(std::floor(seconds + 0.5));
    const int64_t hours = totalSec / 3600;
    const int64_t minutes = (totalSec % 3600) / 60;
    const int64_t secs = totalSec % 60;
    char buf[32];
    if (hours > 0) {
        std::snprintf(
            buf,
            sizeof(buf),
            "%lld:%02lld:%02lld",
            static_cast<long long>(hours),
            static_cast<long long>(minutes),
            static_cast<long long>(secs)
        );
    } else {
        std::snprintf(buf, sizeof(buf), "%lld:%02lld", static_cast<long long>(minutes), static_cast<long long>(secs));
    }
    return std::string(buf);
}

std::string AppState::qualityToString(AudioQuality q) {
    switch (q) {
        case AudioQuality::Low:
            return "low";
        case AudioQuality::Medium:
            return "medium";
        case AudioQuality::High:
            return "high";
        case AudioQuality::Lossless:
            return "lossless";
    }
    return "high";
}

AudioQuality AppState::qualityFromString(std::string_view s) {
    const std::string lower = toLowerCopy(s);
    if (lower == "low") {
        return AudioQuality::Low;
    }
    if (lower == "medium") {
        return AudioQuality::Medium;
    }
    if (lower == "lossless") {
        return AudioQuality::Lossless;
    }
    return AudioQuality::High;
}

std::string AppState::appearanceToString(AppearanceMode mode) {
    switch (mode) {
        case AppearanceMode::Light:
            return "light";
        case AppearanceMode::Dark:
            return "dark";
        case AppearanceMode::System:
        default:
            return "system";
    }
}

AppearanceMode AppState::appearanceFromString(std::string_view s) {
    const std::string lower = toLowerCopy(s);
    if (lower == "light") {
        return AppearanceMode::Light;
    }
    if (lower == "dark") {
        return AppearanceMode::Dark;
    }
    return AppearanceMode::System;
}

} // namespace dtunes::ui

#pragma once

#include "Scene/ImageContent.h"
#include "UiUi/Images/Image.h"
#include <cstddef>
#include <cstdint>
#include <functional>
#include <list>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace dtunes::ui {

// Quantized target pixel buckets for decoded remote artwork (keeps LRU cache small on iOS Safari).
namespace ArtworkBucket {
inline constexpr int32_t Thumbnail = 96; // List rows, mini-player, recent search thumbs
inline constexpr int32_t Avatar = 128;   // User/artist avatars
inline constexpr int32_t Card = 320;     // Shelf cards, library grids
inline constexpr int32_t Hero = 640;     // Detail headers, expanded Now Playing cover
} // namespace ArtworkBucket

// Immutable top-down premultiplied BGRA8 image source matching IPR's ImageSource contract.
class PixelImageSource final : public ipr::ImageSource {
    public:
    PixelImageSource(size_t width, size_t height, bool opaque, std::vector<uint8_t> premulBgra);

    ipr::Size pixelSize() const override;
    bool rasterize(
        size_t width, size_t height, ipr::Size contentSize, std::vector<uint8_t> &pixels
    ) const override;
    bool isOpaque() const override;

    size_t byteSize() const {
        return bgra_.size();
    }

    private:
    size_t width_ = 0;
    size_t height_ = 0;
    bool opaque_ = false;
    std::vector<uint8_t> bgra_;
};

// Async remote artwork loader delegating codec decoding (JPEG/PNG/WebP/AVIF + ICC) to JS Image/OffscreenCanvas
// with a bounded premultiplied BGRA8 LRU cache (default 32 MB for iOS Safari Jetsam safety).
class ImageLoader {
    public:
    using Completion = std::function<void(std::shared_ptr<const uiui::Image> image)>;

    static constexpr size_t kDefaultMaxCacheBytes = 32u * 1024u * 1024u;

    static ImageLoader &shared();

    void setMaxCacheBytes(size_t maxBytes) {
        maxCacheBytes_ = maxBytes;
        evictIfNeeded();
    }

    size_t cachedBytes() const {
        return currentCacheBytes_;
    }

    // Returns cached image synchronously if present; otherwise issues an async JS load and returns nullptr.
    // Callers should capture a generation token in `completion` so recycled cells ignore stale images.
    std::shared_ptr<const uiui::Image>
    load(std::string_view url, int32_t bucketPx, Completion completion);

    // Cancels an in-flight request by URL + bucket if no longer needed (best effort).
    void cancel(std::string_view url, int32_t bucketPx);

    // Clears decoded cache (e.g. on memory pressure or reset).
    void clearCache();

    // Called from extern "C" dtunes_uiui_set_image_bgra / dtunes_uiui_set_image_failed.
    void handleImageBgra(
        uint32_t requestId,
        int32_t width,
        int32_t height,
        bool opaque,
        const uint8_t *premulBgra,
        size_t byteLength
    );
    void handleImageFailed(uint32_t requestId);

    private:
    struct CacheEntry {
        std::string key;
        std::shared_ptr<const uiui::Image> image;
        size_t byteSize = 0;
    };

    struct InFlightRequest {
        uint32_t requestId = 0;
        std::string key;
        int32_t bucketPx = ArtworkBucket::Thumbnail;
        std::vector<Completion> waiters;
    };

    static std::string makeKey(std::string_view url, int32_t bucketPx);
    static int32_t quantizeBucket(int32_t bucketPx);
    void touch(const std::string &key);
    void insertCache(const std::string &key, std::shared_ptr<const uiui::Image> image, size_t byteSize);
    void evictIfNeeded();

    size_t maxCacheBytes_ = kDefaultMaxCacheBytes;
    size_t currentCacheBytes_ = 0;
    uint32_t nextRequestId_ = 1;
    std::list<CacheEntry> lru_;
    std::unordered_map<std::string, std::list<CacheEntry>::iterator> cacheIndex_;
    std::unordered_map<uint32_t, InFlightRequest> inFlightById_;
    std::unordered_map<std::string, uint32_t> inFlightIdByKey_;
};

} // namespace dtunes::ui

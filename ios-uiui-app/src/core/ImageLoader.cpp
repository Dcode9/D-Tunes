#include "core/ImageLoader.h"
#include "core/JsBridge.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <utility>

namespace dtunes::ui {
namespace {

constexpr int32_t kMaxImageDimension = 2048;

} // namespace

PixelImageSource::PixelImageSource(
    size_t width, size_t height, bool opaque, std::vector<uint8_t> premulBgra
)
    : width_(width), height_(height), opaque_(opaque), bgra_(std::move(premulBgra)) {}

ipr::Size PixelImageSource::pixelSize() const {
    return {static_cast<double>(width_), static_cast<double>(height_)};
}

bool PixelImageSource::rasterize(
    size_t width, size_t height, ipr::Size contentSize, std::vector<uint8_t> &pixels
) const {
    if (width_ == 0 || height_ == 0 || bgra_.size() < width_ * height_ * 4) {
        return false;
    }
    if (std::abs(contentSize.width - static_cast<double>(width_)) > 0.5 ||
        std::abs(contentSize.height - static_cast<double>(height_)) > 0.5) {
        return false;
    }
    if (width < width_ || height < height_) {
        return false;
    }
    const size_t totalBytes = width * height * 4;
    if (width == width_ && height == height_) {
        pixels.assign(bgra_.begin(), bgra_.begin() + static_cast<ptrdiff_t>(totalBytes));
        return true;
    }
    pixels.assign(totalBytes, 0);
    const size_t srcStride = width_ * 4;
    const size_t dstStride = width * 4;
    for (size_t row = 0; row < height_; ++row) {
        std::memcpy(pixels.data() + row * dstStride, bgra_.data() + row * srcStride, srcStride);
    }
    return true;
}

bool PixelImageSource::isOpaque() const {
    return opaque_;
}

ImageLoader &ImageLoader::shared() {
    static ImageLoader instance;
    return instance;
}

int32_t ImageLoader::quantizeBucket(int32_t bucketPx) {
    if (bucketPx <= ArtworkBucket::Thumbnail) {
        return ArtworkBucket::Thumbnail;
    }
    if (bucketPx <= ArtworkBucket::Avatar) {
        return ArtworkBucket::Avatar;
    }
    if (bucketPx <= ArtworkBucket::Card) {
        return ArtworkBucket::Card;
    }
    return ArtworkBucket::Hero;
}

std::string ImageLoader::makeKey(std::string_view url, int32_t bucketPx) {
    std::string key;
    key.reserve(url.size() + 8);
    key.append(url);
    key.push_back('#');
    key.append(std::to_string(bucketPx));
    return key;
}

void ImageLoader::touch(const std::string &key) {
    const auto it = cacheIndex_.find(key);
    if (it != cacheIndex_.end()) {
        lru_.splice(lru_.begin(), lru_, it->second);
    }
}

void ImageLoader::insertCache(
    const std::string &key, std::shared_ptr<const uiui::Image> image, size_t byteSize
) {
    if (!image || maxCacheBytes_ == 0 || byteSize > maxCacheBytes_) {
        return;
    }
    const auto existing = cacheIndex_.find(key);
    if (existing != cacheIndex_.end()) {
        currentCacheBytes_ -= existing->second->byteSize;
        lru_.erase(existing->second);
        cacheIndex_.erase(existing);
    }
    lru_.push_front(CacheEntry{key, std::move(image), byteSize});
    cacheIndex_[key] = lru_.begin();
    currentCacheBytes_ += byteSize;
    evictIfNeeded();
}

void ImageLoader::evictIfNeeded() {
    while (currentCacheBytes_ > maxCacheBytes_ && !lru_.empty()) {
        const auto &oldest = lru_.back();
        if (currentCacheBytes_ >= oldest.byteSize) {
            currentCacheBytes_ -= oldest.byteSize;
        } else {
            currentCacheBytes_ = 0;
        }
        cacheIndex_.erase(oldest.key);
        lru_.pop_back();
    }
}

std::shared_ptr<const uiui::Image>
ImageLoader::load(std::string_view url, int32_t bucketPx, Completion completion) {
    if (url.empty()) {
        return nullptr;
    }
    const int32_t bucket = quantizeBucket(bucketPx);
    const std::string key = makeKey(url, bucket);

    if (const auto hit = cacheIndex_.find(key); hit != cacheIndex_.end()) {
        touch(key);
        return hit->second->image;
    }

    if (const auto inflight = inFlightIdByKey_.find(key); inflight != inFlightIdByKey_.end()) {
        if (completion) {
            auto reqIt = inFlightById_.find(inflight->second);
            if (reqIt != inFlightById_.end()) {
                reqIt->second.waiters.push_back(std::move(completion));
            }
        }
        return nullptr;
    }

    uint32_t requestId = nextRequestId_++;
    if (requestId == 0) {
        requestId = nextRequestId_++;
    }

    InFlightRequest req;
    req.requestId = requestId;
    req.key = key;
    req.bucketPx = bucket;
    if (completion) {
        req.waiters.push_back(std::move(completion));
    }
    inFlightIdByKey_[key] = requestId;
    inFlightById_.emplace(requestId, std::move(req));

    JsBridge::shared().requestImageLoad(requestId, url, bucket);
    return nullptr;
}

void ImageLoader::cancel(std::string_view url, int32_t bucketPx) {
    if (url.empty()) {
        return;
    }
    const int32_t bucket = quantizeBucket(bucketPx);
    const std::string key = makeKey(url, bucket);
    const auto keyIt = inFlightIdByKey_.find(key);
    if (keyIt == inFlightIdByKey_.end()) {
        return;
    }
    const uint32_t requestId = keyIt->second;
    const auto reqIt = inFlightById_.find(requestId);
    if (reqIt != inFlightById_.end() && reqIt->second.waiters.size() > 1) {
        // Keep shared in-flight request alive for remaining waiters.
        return;
    }
    inFlightIdByKey_.erase(keyIt);
    inFlightById_.erase(requestId);
    JsBridge::shared().cancelImageLoad(requestId);
}

void ImageLoader::clearCache() {
    lru_.clear();
    cacheIndex_.clear();
    currentCacheBytes_ = 0;
}

void ImageLoader::handleImageBgra(
    uint32_t requestId,
    int32_t width,
    int32_t height,
    bool opaque,
    const uint8_t *premulBgra,
    size_t byteLength
) {
    const auto reqIt = inFlightById_.find(requestId);
    if (reqIt == inFlightById_.end()) {
        return;
    }
    InFlightRequest req = std::move(reqIt->second);
    inFlightById_.erase(reqIt);
    inFlightIdByKey_.erase(req.key);

    std::shared_ptr<const uiui::Image> image;
    if (premulBgra != nullptr && width > 0 && height > 0 && width <= kMaxImageDimension &&
        height <= kMaxImageDimension) {
        const size_t w = static_cast<size_t>(width);
        const size_t h = static_cast<size_t>(height);
        if (w <= std::numeric_limits<size_t>::max() / 4 &&
            h <= std::numeric_limits<size_t>::max() / (w * 4)) {
            const size_t expected = w * h * 4;
            if (byteLength == expected) {
                std::vector<uint8_t> pixels(premulBgra, premulBgra + expected);
                auto source = std::make_shared<PixelImageSource>(w, h, opaque, std::move(pixels));
                image = uiui::Image::fromSource(std::move(source), 1.0);
                if (image) {
                    insertCache(req.key, image, expected);
                }
            }
        }
    }

    for (auto &waiter : req.waiters) {
        if (waiter) {
            waiter(image);
        }
    }
    if (!req.waiters.empty()) {
        requestHostWake();
    }
}

void ImageLoader::handleImageFailed(uint32_t requestId) {
    const auto reqIt = inFlightById_.find(requestId);
    if (reqIt == inFlightById_.end()) {
        return;
    }
    InFlightRequest req = std::move(reqIt->second);
    inFlightById_.erase(reqIt);
    inFlightIdByKey_.erase(req.key);

    for (auto &waiter : req.waiters) {
        if (waiter) {
            waiter(nullptr);
        }
    }
    if (!req.waiters.empty()) {
        requestHostWake();
    }
}

} // namespace dtunes::ui

#include "core/Icons.h"
#include "Scene/ImageContent.h"
#include "Source/Resources/Internal/ResourceLocation.h"
#include "UiUi/Text/AttributedString/AttributedString.h"
#include "UiUi/Text/Font/Font.h"
#include "UiUi/Text/StringLayout/StringLayout.h"
#include "core/ImageLoader.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <span>
#include <string>
#include <vector>

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#endif

namespace uiui::detail {
std::span<const uint8_t> dtunesSystemResourceArchive();
} // namespace uiui::detail

#if defined(__EMSCRIPTEN__)
// clang-format off
EM_JS(void, dtunes_tab_canvas_begin, (int width, int height, double scale), {
    var state = globalThis.__dtunesTabCanvas;
    if (!state) {
        var canvas = typeof OffscreenCanvas === "function"
            ? new OffscreenCanvas(width, height)
            : document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        state = globalThis.__dtunesTabCanvas = {
            canvas: canvas,
            context: canvas.getContext("2d", { willReadFrequently: true })
        };
    }
    if (state.canvas.width !== width || state.canvas.height !== height) {
        state.canvas.width = width;
        state.canvas.height = height;
    }
    var ctx = state.context;
    if (!ctx) {
        return;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
});

EM_JS(void, dtunes_tab_canvas_draw_bgra, (
    const uint8_t *pixels,
    int pixelWidth,
    int pixelHeight,
    double x,
    double y,
    double width,
    double height
), {
    var state = globalThis.__dtunesTabCanvas;
    if (!state || !state.context || pixelWidth <= 0 || pixelHeight <= 0) {
        return;
    }
    var image = new ImageData(pixelWidth, pixelHeight);
    var data = image.data;
    var count = pixelWidth * pixelHeight * 4;
    for (var i = 0; i < count; i += 4) {
        var alpha = HEAPU8[pixels + i + 3];
        var inv = alpha > 0 ? 255 / alpha : 0;
        data[i] = Math.min(255, Math.round(HEAPU8[pixels + i + 2] * inv));
        data[i + 1] = Math.min(255, Math.round(HEAPU8[pixels + i + 1] * inv));
        data[i + 2] = Math.min(255, Math.round(HEAPU8[pixels + i] * inv));
        data[i + 3] = alpha;
    }
    var src = typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(pixelWidth, pixelHeight)
        : document.createElement("canvas");
    src.width = pixelWidth;
    src.height = pixelHeight;
    var srcCtx = src.getContext("2d");
    if (!srcCtx) {
        return;
    }
    srcCtx.putImageData(image, 0, 0);
    var ctx = state.context;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, x, y, width, height);
});

EM_JS(void, dtunes_tab_canvas_finish, (int width, int height, uint8_t *out), {
    var state = globalThis.__dtunesTabCanvas;
    if (!state || !state.context) {
        return;
    }
    var data = state.context.getImageData(0, 0, width, height).data;
    var count = width * height * 4;
    for (var i = 0; i < count; i += 4) {
        var alpha = data[i + 3];
        HEAPU8[out + i] = Math.round(data[i + 2] * alpha / 255);
        HEAPU8[out + i + 1] = Math.round(data[i + 1] * alpha / 255);
        HEAPU8[out + i + 2] = Math.round(data[i] * alpha / 255);
        HEAPU8[out + i + 3] = alpha;
    }
});
// clang-format on
#endif

namespace dtunes::ui {
namespace {

void drawImageOnTabCanvas(const std::shared_ptr<const uiui::Image> &image, ipr::Rect frame) {
#if defined(__EMSCRIPTEN__)
    if (!image || !image->source()) {
        return;
    }
    const auto size = image->pixelSize();
    if (!(size.width >= 1.0) || !(size.height >= 1.0)) {
        return;
    }
    const size_t pw = static_cast<size_t>(std::lround(size.width));
    const size_t ph = static_cast<size_t>(std::lround(size.height));
    std::vector<uint8_t> pixels;
    if (!image->source()->rasterize(pw, ph, size, pixels) || pixels.size() < pw * ph * 4) {
        return;
    }
    dtunes_tab_canvas_draw_bgra(
        pixels.data(),
        static_cast<int>(pw),
        static_cast<int>(ph),
        frame.origin.x,
        frame.origin.y,
        frame.size.width,
        frame.size.height
    );
#else
    (void)image;
    (void)frame;
#endif
}

} // namespace

void registerEmbeddedSymbols() {
    static bool registered = false;
    if (registered) {
        return;
    }
    registered = true;
    uiui::detail::registerEmbeddedResource("UiUi.resources", uiui::detail::dtunesSystemResourceArchive());
}

std::shared_ptr<const uiui::Image> systemIcon(
    std::string_view name,
    double pointSize,
    uiui::ImageSymbolWeight weight,
    uiui::ImageSymbolScale scale
) {
    if (name.empty()) {
        return nullptr;
    }
    const auto config = uiui::ImageSymbolConfiguration::withPointSize(pointSize, weight, scale);
    auto icon = uiui::Image::systemNamed(name, config);
#ifndef NDEBUG
    if (!icon) {
        std::fprintf(
            stderr,
            "[Icons] Missing system symbol: %.*s\n",
            static_cast<int>(name.size()),
            name.data()
        );
    }
#endif
    return icon;
}

std::shared_ptr<const uiui::Image> systemIconTinted(
    std::string_view name,
    uiui::Color tintColor,
    double pointSize,
    uiui::ImageSymbolWeight weight,
    uiui::ImageSymbolScale scale
) {
    auto icon = systemIcon(name, pointSize, weight, scale);
    if (!icon) {
        return nullptr;
    }
    return icon->withTintColor(tintColor, uiui::ImageRenderingMode::AlwaysOriginal);
}

std::shared_ptr<ipr::LayerContent> makeTabBarItemContent(
    std::string_view iconName, std::string_view title, bool selected, double displayScale
) {
    const double scale = std::clamp(std::isfinite(displayScale) ? std::ceil(displayScale) : 2.0, 1.0, 3.0);
    constexpr double kCellWidthPt = 86.0;
    constexpr double kCellHeightPt = 54.0;

    const auto pixelWidth = static_cast<size_t>(std::ceil(kCellWidthPt * scale));
    const auto pixelHeight = static_cast<size_t>(std::ceil(kCellHeightPt * scale));

    const auto symbol = systemIcon(
        iconName,
        18.0,
        selected ? uiui::ImageSymbolWeight::Semibold : uiui::ImageSymbolWeight::Medium,
        uiui::ImageSymbolScale::Large
    );
    const auto whiteIcon = symbol ? symbol->withTintColor(uiui::Color::white()) : nullptr;

    uiui::ParagraphStyle paragraph;
    paragraph.alignment = uiui::TextAlignment::Center;
    uiui::TextAttributes textStyle;
    textStyle.font = uiui::Font::systemFont(
        10.0, selected ? uiui::FontWeight::Semibold : uiui::FontWeight::Medium
    );
    textStyle.foregroundColor = uiui::Color::white();
    textStyle.paragraphStyle = paragraph;

    const uiui::AttributedString attributed(std::string(title), textStyle);
    const auto measured = uiui::StringLayout::create(attributed, {});
    const double textWidth =
        measured ? std::min(kCellWidthPt, std::ceil(measured->size().width * scale) / scale) : kCellWidthPt;
    const auto layout = uiui::StringLayout::create(attributed, {}, {{textWidth, 12.0}});
    const auto textImage = layout ? layout->image({textWidth, 12.0}, scale) : nullptr;

    std::vector<uint8_t> pixels(pixelWidth * pixelHeight * 4, 0);
#if defined(__EMSCRIPTEN__)
    dtunes_tab_canvas_begin(static_cast<int>(pixelWidth), static_cast<int>(pixelHeight), scale);
    if (whiteIcon) {
        const auto drawn = whiteIcon->size();
        const double iconX = std::round((kCellWidthPt - drawn.width) * 0.5 * scale) / scale;
        const double iconY = std::round((20.0 - drawn.height * 0.5) * scale) / scale;
        drawImageOnTabCanvas(whiteIcon, {iconX, iconY, drawn.width, drawn.height});
    }
    if (textImage) {
        const double textX = std::round((kCellWidthPt - textWidth) * 0.5 * scale) / scale;
        const double textY = whiteIcon ? 35.0 : 21.0;
        drawImageOnTabCanvas(textImage, {textX, textY, textWidth, 12.0});
    }
    dtunes_tab_canvas_finish(static_cast<int>(pixelWidth), static_cast<int>(pixelHeight), pixels.data());
#else
    (void)whiteIcon;
    (void)textImage;
    (void)textWidth;
#endif

    auto source = std::make_shared<PixelImageSource>(pixelWidth, pixelHeight, false, std::move(pixels));
    auto content = std::make_shared<ipr::ImageContent>(std::move(source));
    content->setScale(scale);
    return content;
}

uiui::TabBarItem makeTabBarItem(
    std::string identifier,
    std::string title,
    std::string_view iconName,
    std::string_view selectedIconName,
    double displayScale
) {
    uiui::TabBarItem item;
    item.identifier = std::move(identifier);
    item.content = makeTabBarItemContent(iconName, title, false, displayScale);
    item.selectedContent = makeTabBarItemContent(
        selectedIconName.empty() ? iconName : selectedIconName, title, true, displayScale
    );
    item.title = std::move(title);
    item.enabled = true;
    return item;
}

} // namespace dtunes::ui

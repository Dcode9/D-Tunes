#include "Platform/Web/include/UiUiCanvasHost.h"
#include "core/AppState.h"
#include "core/Icons.h"
#include "core/JsBridge.h"
#include "shell/AppRootController.h"

#include <memory>

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>

extern "C" void uiui_canvas_wake(int host);

// clang-format off
EM_JS(int, dtunes_read_initial_appearance, (), {
    var mode = 0;
    try {
        var search = (globalThis.location && globalThis.location.search) || "";
        var hash = (globalThis.location && globalThis.location.hash) || "";
        var param = null;
        if (search) {
            var sp = new URLSearchParams(search);
            if (sp.has("appearance")) {
                param = sp.get("appearance");
            }
        }
        if (!param && hash) {
            var rawHash = hash.charAt(0) === "#" ? hash.slice(1) : hash;
            var qIdx = rawHash.indexOf("?");
            var hq = qIdx >= 0 ? rawHash.slice(qIdx + 1) : rawHash;
            if (hq) {
                var hp = new URLSearchParams(hq);
                if (hp.has("appearance")) {
                    param = hp.get("appearance");
                }
            }
        }
        if (param === "system") {
            try { delete globalThis.uiuiAppearance; } catch (_) { globalThis.uiuiAppearance = undefined; }
            mode = (globalThis.matchMedia && globalThis.matchMedia("(prefers-color-scheme: dark)").matches) ? 2 : 1;
        } else if (param === "light") {
            globalThis.uiuiAppearance = "light";
            mode = 1;
        } else if (param === "dark") {
            globalThis.uiuiAppearance = "dark";
            mode = 2;
        } else if (globalThis.uiuiAppearance === "light") {
            mode = 1;
        } else if (globalThis.uiuiAppearance === "dark") {
            mode = 2;
        } else {
            mode = (globalThis.matchMedia && globalThis.matchMedia("(prefers-color-scheme: dark)").matches) ? 2 : 1;
        }
    } catch (err) {
        mode = 1;
    }
    return mode;
});

EM_JS(void, dtunes_read_initial_safe_area, (double *outInsets), {
    var top = 0;
    var left = 0;
    var bottom = 0;
    var right = 0;
    try {
        var el = globalThis.document ? globalThis.document.getElementById("uiui-safe-area") : null;
        if (el && typeof globalThis.getComputedStyle === "function") {
            var cs = globalThis.getComputedStyle(el);
            top = parseFloat(cs.paddingTop) || 0;
            left = parseFloat(cs.paddingLeft) || 0;
            bottom = parseFloat(cs.paddingBottom) || 0;
            right = parseFloat(cs.paddingRight) || 0;
        }
    } catch (err) {
    }
    globalThis.uiuiSafeAreaInsets = { top: top, left: left, bottom: bottom, right: right };
    var idx = outInsets >> 3;
    HEAPF64[idx] = top;
    HEAPF64[idx + 1] = left;
    HEAPF64[idx + 2] = bottom;
    HEAPF64[idx + 3] = right;
});

EM_JS(void, dtunes_notify_host_status, (const char *textPtr, int failure), {
    var text = textPtr ? UTF8ToString(textPtr) : "";
    var bridge = globalThis.dtunesUiUiBridge;
    if (bridge && typeof bridge.setHostStatus === "function") {
        bridge.setHostStatus(text, failure != 0);
        return;
    }
    if (typeof globalThis.uiuiHostStatus === "function") {
        globalThis.uiuiHostStatus(text, failure != 0);
    }
});

EM_JS(double, dtunes_initial_canvas_width, (), {
    var canvas = globalThis.document ? globalThis.document.getElementById("uiui-canvas") : null;
    if (!canvas || typeof globalThis.getComputedStyle !== "function") {
        return 390;
    }
    return parseFloat(globalThis.getComputedStyle(canvas).width) || 390;
});
// clang-format on
#else
static void uiui_canvas_wake(int) {}
static int dtunes_read_initial_appearance() { return 1; }
static void dtunes_read_initial_safe_area(double out[4]) { out[0] = out[1] = out[2] = out[3] = 0.0; }
static void dtunes_notify_host_status(const char *, int) {}
static double dtunes_initial_canvas_width() { return 390.0; }
#endif

int main() {
    // 1. Register embedded DTunes filled vector symbols BEFORE any UiUi views/controls are created.
    dtunes::ui::registerEmbeddedSymbols();

    // 2. Sync initial appearance (?appearance=light|dark, window.uiuiAppearance, or prefers-color-scheme).
    auto &appState = dtunes::ui::AppState::shared();
    const int initialMode = dtunes_read_initial_appearance();
    if (initialMode == 2) {
        appState.env.resolvedAppearance = dtunes::ui::AppearanceMode::Dark;
    } else {
        appState.env.resolvedAppearance = dtunes::ui::AppearanceMode::Light;
    }

    // 3. Read initial env(safe-area-inset-*) from #uiui-safe-area before mounting root chrome.
    double safeArea[4] = {0.0, 0.0, 0.0, 0.0};
    dtunes_read_initial_safe_area(safeArea);
    appState.env.safeTopPt = safeArea[0];
    appState.env.safeLeftPt = safeArea[1];
    appState.env.safeBottomPt = safeArea[2];
    appState.env.safeRightPt = safeArea[3];
    appState.env.isCompactWidth = dtunes_initial_canvas_width() < 700.0;

    // 4. Hook idle-pausing rAF wake handler directly into UiUi's CanvasHost index 0.
    dtunes::ui::setWakeHandler([] { uiui_canvas_wake(0); });

    // 5. Boot UiUi WebGL 2 CanvasHost with AppRootController.
    static std::shared_ptr<dtunes::ui::AppRootController> rootController;
    static const auto host = uiui::CanvasHost::start("#uiui-canvas", [] {
        rootController = std::make_shared<dtunes::ui::AppRootController>();
        return rootController;
    });

    if (!host) {
        dtunes_notify_host_status("Failed to initialize UiUi WebGL host.", 1);
        return 1;
    }

    if (rootController) {
        rootController->attachWindowScene(host->windowScene());
        std::weak_ptr<dtunes::ui::AppRootController> weakRoot = rootController;
        dtunes::ui::setOpenRouteHandler([weakRoot](std::string_view route) {
            if (auto root = weakRoot.lock()) {
                root->openRoute(route);
            }
        });
    }

    uiui_canvas_wake(0);
    return 0;
}

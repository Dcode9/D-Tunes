#include "core/InputOverlay.h"
#include "UiUi/Application/Window.h"
#include "core/AppState.h"
#include "core/JsBridge.h"

#include <algorithm>
#include <cmath>

namespace dtunes::ui {
namespace {

double clampFontSize(double requested) {
    // Prevent iOS Safari automatic viewport zoom on input focus.
    return std::max(16.0, std::isfinite(requested) ? requested : 16.0);
}

bool isCurrentDarkMode() {
    return AppState::shared().env.resolvedAppearance == AppearanceMode::Dark;
}

} // namespace

InputOverlayManager &InputOverlayManager::shared() {
    static InputOverlayManager instance;
    return instance;
}

void InputOverlayManager::registerField(InputFieldId id, InputKind kind, InputCallbacks callbacks) {
    const int32_t key = static_cast<int32_t>(id);
    if (key == 0) {
        return;
    }
    FieldState &state = fields_[key];
    state.kind = kind;
    state.callbacks = std::move(callbacks);
}

void InputOverlayManager::unregisterField(InputFieldId id) {
    const int32_t key = static_cast<int32_t>(id);
    const auto it = fields_.find(key);
    if (it == fields_.end()) {
        return;
    }
    const bool wasVisible = it->second.visible;
    const InputKind kind = it->second.kind;
    if (focusedField_ == id) {
        focusedField_ = InputFieldId::None;
    }
    fields_.erase(it);
    if (wasVisible) {
        JsBridge::shared().syncInputOverlay(
            key,
            static_cast<int32_t>(kind),
            0.0,
            0.0,
            0.0,
            0.0,
            16.0,
            false,
            false,
            "",
            "",
            isCurrentDarkMode(),
            "done"
        );
    }
}

void InputOverlayManager::syncField(
    InputFieldId id,
    const std::shared_ptr<uiui::View> &anchorView,
    const std::string &placeholder,
    const std::string &value,
    bool visible,
    bool focused,
    double fontSize,
    uiui::EdgeInsets padding,
    std::string_view enterKeyHint
) {
    const int32_t key = static_cast<int32_t>(id);
    if (key == 0) {
        return;
    }
    FieldState &state = fields_[key];
    const double safeFont = clampFontSize(fontSize);
    state.lastPlaceholder = placeholder;
    state.lastValue = value;
    state.lastEnterKeyHint = std::string(enterKeyHint.empty() ? "done" : enterKeyHint);
    state.lastFontSize = safeFont;

    double x = 0.0;
    double y = 0.0;
    double w = 0.0;
    double h = 0.0;
    bool effectiveVisible = visible;

    if (!anchorView || !visible) {
        effectiveVisible = false;
    } else {
        const auto window = anchorView->window();
        const auto bounds = anchorView->bounds();
        if (!window || window->isHidden() || bounds.size.width <= 0.0 || bounds.size.height <= 0.0) {
            effectiveVisible = false;
        } else {
            for (auto v = anchorView; v; v = v->superview()) {
                if (v->isHidden() || v->alpha() <= 0.001) {
                    effectiveVisible = false;
                    break;
                }
            }
        }
        if (effectiveVisible) {
            const auto topLeft = anchorView->convertDrawnPointToView({0.0, 0.0}, window);
            const auto bottomRight =
                anchorView->convertDrawnPointToView({bounds.size.width, bounds.size.height}, window);
            if (!topLeft || !bottomRight) {
                effectiveVisible = false;
            } else {
                // Account for any window offset within the scene if non-zero.
                const auto winLayer = window->outermostLayer();
                const auto winPos = winLayer->position();
                const auto winAnchor = winLayer->anchorPoint();
                const auto winBounds = winLayer->bounds();
                const double winOriginX = winPos.x - winAnchor.x * winBounds.size.width;
                const double winOriginY = winPos.y - winAnchor.y * winBounds.size.height;
                const double rawX = std::min(topLeft->x, bottomRight->x) + winOriginX;
                const double rawY = std::min(topLeft->y, bottomRight->y) + winOriginY;
                const double rawW = std::abs(bottomRight->x - topLeft->x);
                const double rawH = std::abs(bottomRight->y - topLeft->y);

                x = rawX + padding.left;
                y = rawY + padding.top;
                w = std::max(0.0, rawW - padding.left - padding.right);
                h = std::max(0.0, rawH - padding.top - padding.bottom);
                if (w < 4.0 || h < 4.0) {
                    effectiveVisible = false;
                }
            }
        }
    }

    if (effectiveVisible && w >= 4.0 && h >= 4.0) {
        state.lastX = x;
        state.lastY = y;
        state.lastWidth = w;
        state.lastHeight = h;
    }
    const bool effectiveFocused = effectiveVisible && focused;
    state.visible = effectiveVisible;
    state.focused = effectiveFocused;
    if (effectiveFocused) {
        focusedField_ = id;
    } else if (focusedField_ == id) {
        focusedField_ = InputFieldId::None;
    }

    JsBridge::shared().syncInputOverlay(
        key,
        static_cast<int32_t>(state.kind),
        x,
        y,
        w,
        h,
        safeFont,
        effectiveVisible,
        effectiveFocused,
        state.lastPlaceholder,
        state.lastValue,
        isCurrentDarkMode(),
        state.lastEnterKeyHint
    );
}

void InputOverlayManager::setVisible(InputFieldId id, bool visible) {
    const int32_t key = static_cast<int32_t>(id);
    const auto it = fields_.find(key);
    if (it == fields_.end()) {
        return;
    }
    it->second.visible = visible;
    if (!visible) {
        it->second.focused = false;
        if (focusedField_ == id) {
            focusedField_ = InputFieldId::None;
        }
    }
    JsBridge::shared().syncInputOverlay(
        key,
        static_cast<int32_t>(it->second.kind),
        visible ? it->second.lastX : 0.0,
        visible ? it->second.lastY : 0.0,
        visible ? it->second.lastWidth : 0.0,
        visible ? it->second.lastHeight : 0.0,
        it->second.lastFontSize,
        visible,
        visible && it->second.focused,
        it->second.lastPlaceholder,
        it->second.lastValue,
        isCurrentDarkMode(),
        it->second.lastEnterKeyHint
    );
}

void InputOverlayManager::setFocused(InputFieldId id, bool focused) {
    const int32_t key = static_cast<int32_t>(id);
    const auto it = fields_.find(key);
    if (it == fields_.end()) {
        return;
    }
    if (focused && !it->second.visible) {
        return;
    }
    it->second.focused = focused;
    if (focused) {
        focusedField_ = id;
    } else if (focusedField_ == id) {
        focusedField_ = InputFieldId::None;
    }
    JsBridge::shared().syncInputOverlay(
        key,
        static_cast<int32_t>(it->second.kind),
        it->second.lastX,
        it->second.lastY,
        it->second.lastWidth,
        it->second.lastHeight,
        it->second.lastFontSize,
        it->second.visible,
        focused,
        it->second.lastPlaceholder,
        it->second.lastValue,
        isCurrentDarkMode(),
        it->second.lastEnterKeyHint
    );
}

void InputOverlayManager::setValue(InputFieldId id, const std::string &value) {
    const int32_t key = static_cast<int32_t>(id);
    const auto it = fields_.find(key);
    if (it == fields_.end()) {
        return;
    }
    it->second.lastValue = value;
    JsBridge::shared().syncInputOverlay(
        key,
        static_cast<int32_t>(it->second.kind),
        it->second.lastX,
        it->second.lastY,
        it->second.lastWidth,
        it->second.lastHeight,
        it->second.lastFontSize,
        it->second.visible,
        it->second.focused,
        it->second.lastPlaceholder,
        it->second.lastValue,
        isCurrentDarkMode(),
        it->second.lastEnterKeyHint
    );
}

void InputOverlayManager::hideAll() {
    focusedField_ = InputFieldId::None;
    const bool dark = isCurrentDarkMode();
    for (auto &[key, state] : fields_) {
        if (state.visible || state.focused) {
            state.visible = false;
            state.focused = false;
            JsBridge::shared().syncInputOverlay(
                key,
                static_cast<int32_t>(state.kind),
                0.0,
                0.0,
                0.0,
                0.0,
                state.lastFontSize,
                false,
                false,
                state.lastPlaceholder,
                state.lastValue,
                dark,
                state.lastEnterKeyHint
            );
        }
    }
}

void InputOverlayManager::handleTextChange(int32_t fieldId, std::string_view text) {
    const auto it = fields_.find(fieldId);
    if (it == fields_.end()) {
        return;
    }
    it->second.lastValue.assign(text);
    const auto cb = it->second.callbacks.onChange;
    if (cb) {
        cb(text);
    }
}

void InputOverlayManager::handleSubmit(int32_t fieldId, std::string_view text) {
    const auto it = fields_.find(fieldId);
    if (it == fields_.end()) {
        return;
    }
    it->second.lastValue.assign(text);
    const auto cb = it->second.callbacks.onSubmit;
    if (cb) {
        cb(text);
    }
}

void InputOverlayManager::handleCancel(int32_t fieldId) {
    const auto it = fields_.find(fieldId);
    if (it == fields_.end()) {
        return;
    }
    const auto cb = it->second.callbacks.onCancel;
    if (cb) {
        cb();
    }
}

void InputOverlayManager::handleFocus(int32_t fieldId, bool focused) {
    const InputFieldId logicalId = static_cast<InputFieldId>(fieldId);
    const auto it = fields_.find(fieldId);
    if (it == fields_.end()) {
        if (!focused && focusedField_ == logicalId) {
            focusedField_ = InputFieldId::None;
        }
        return;
    }
    const bool changed = (it->second.focused != focused);
    it->second.focused = focused;
    if (focused) {
        focusedField_ = logicalId;
    } else if (focusedField_ == logicalId) {
        focusedField_ = InputFieldId::None;
    }
    if (changed) {
        const auto cb = it->second.callbacks.onFocusChange;
        if (cb) {
            cb(focused);
        }
    }
}

} // namespace dtunes::ui

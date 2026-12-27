#pragma once

#include "UiUi/Views/View/View.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>

namespace dtunes::ui {

// Stable logical field IDs shared between C++ controllers and #uiui-input-layer DOM overlays.
enum class InputFieldId : int32_t {
    None = 0,
    Search = 1,
    VibePrompt = 2,
    PlaylistName = 3,
    PlaylistSongSearch = 4,
    SpotifyLink = 5,
    ProfileUsername = 6,
    SleepCustomMinutes = 7,
    AiReportDetails = 8,
    ReviewMessage = 9,
    MixFeedbackNote = 10,
    LibraryFilter = 11,
};

enum class InputKind : int32_t {
    Search = 0,
    Text = 1,
    TextArea = 2,
    Url = 3,
    Number = 4,
};

struct InputCallbacks {
    std::function<void(std::string_view text)> onChange;
    std::function<void(std::string_view text)> onSubmit;
    std::function<void()> onCancel;
    std::function<void(bool focused)> onFocusChange;
};

// Synchronizes UiUi-drawn glass input containers with native HTML <input>/<textarea> overlays
// inside #uiui-input-layer (16px minimum font to prevent iOS Safari zoom, full IME & clipboard support).
class InputOverlayManager {
    public:
    static InputOverlayManager &shared();

    // Registers callbacks for a logical input field.
    void registerField(InputFieldId id, InputKind kind, InputCallbacks callbacks);
    void unregisterField(InputFieldId id);

    // Converts `anchorView`'s rect (inset by `padding`) to WindowScene root coordinates and syncs to JS.
    void syncField(
        InputFieldId id,
        const std::shared_ptr<uiui::View> &anchorView,
        const std::string &placeholder,
        const std::string &value,
        bool visible,
        bool focused,
        double fontSize = 16.0,
        uiui::EdgeInsets padding = {0.0, 10.0, 0.0, 10.0},
        std::string_view enterKeyHint = "done"
    );

    void setVisible(InputFieldId id, bool visible);
    void setFocused(InputFieldId id, bool focused);
    void setValue(InputFieldId id, const std::string &value);
    void hideAll();

    // Tracks which field currently holds DOM focus (for keyboard-inset scrolling).
    InputFieldId focusedField() const {
        return focusedField_;
    }

    // Called from extern "C" dtunes_uiui_set_input_text / submit / cancel / focus.
    void handleTextChange(int32_t fieldId, std::string_view text);
    void handleSubmit(int32_t fieldId, std::string_view text);
    void handleCancel(int32_t fieldId);
    void handleFocus(int32_t fieldId, bool focused);

    private:
    struct FieldState {
        InputKind kind = InputKind::Text;
        InputCallbacks callbacks;
        std::string lastPlaceholder;
        std::string lastValue;
        std::string lastEnterKeyHint = "done";
        double lastFontSize = 16.0;
        double lastX = 0.0;
        double lastY = 0.0;
        double lastWidth = 0.0;
        double lastHeight = 0.0;
        bool visible = false;
        bool focused = false;
    };

    InputFieldId focusedField_ = InputFieldId::None;
    std::unordered_map<int32_t, FieldState> fields_;
};

} // namespace dtunes::ui

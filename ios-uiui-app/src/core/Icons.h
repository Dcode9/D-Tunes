#pragma once

#include "UiUi/Colors/Color.h"
#include "UiUi/Images/Image.h"
#include "UiUi/Images/ImageConfiguration.h"
#include "UiUi/Views/TabBar/TabBar.h"
#include <array>
#include <memory>
#include <string_view>

namespace dtunes::ui {

// Canonical embedded vector symbol names compiled into UiUi.resources by tools/compile_symbols.py.
// Keep 100% synced with tools/DTunesSymbols.json.
namespace IconName {

// --- Required by ktiays/UiUi internal controls ---
inline constexpr std::string_view Checkmark = "checkmark";
inline constexpr std::string_view ChevronBackward = "chevron.backward";
inline constexpr std::string_view ChevronForward = "chevron.forward";
inline constexpr std::string_view ChevronUpChevronDown = "chevron.up.chevron.down";
inline constexpr std::string_view Circle = "circle";
inline constexpr std::string_view CircleFill = "circle.fill";
inline constexpr std::string_view CirclebadgeFill = "circlebadge.fill";
inline constexpr std::string_view Ellipsis = "ellipsis";
inline constexpr std::string_view InfoCircle = "info.circle";
inline constexpr std::string_view Line3Horizontal = "line.3.horizontal";
inline constexpr std::string_view Minus = "minus";
inline constexpr std::string_view MinusCircleFill = "minus.circle.fill";
inline constexpr std::string_view Plus = "plus";
inline constexpr std::string_view PlusCircleFill = "plus.circle.fill";

// --- Navigation & Tab Bar ---
inline constexpr std::string_view House = "house";
inline constexpr std::string_view HouseFill = "house.fill";
inline constexpr std::string_view MagnifyingGlass = "magnifyingglass";
inline constexpr std::string_view MagnifyingGlassCircle = "magnifyingglass.circle";
inline constexpr std::string_view MusicNoteList = "music.note.list";
inline constexpr std::string_view SquareStack = "square.stack";
inline constexpr std::string_view RectangleStack = "rectangle.stack";
inline constexpr std::string_view Gearshape = "gearshape";
inline constexpr std::string_view GearshapeFill = "gearshape.fill";
inline constexpr std::string_view PersonCircle = "person.circle";
inline constexpr std::string_view PersonCircleFill = "person.circle.fill";

// --- Playback & Now Playing ---
inline constexpr std::string_view PlayFill = "play.fill";
inline constexpr std::string_view PlayCircleFill = "play.circle.fill";
inline constexpr std::string_view PauseFill = "pause.fill";
inline constexpr std::string_view ForwardFill = "forward.fill";
inline constexpr std::string_view BackwardFill = "backward.fill";
inline constexpr std::string_view Shuffle = "shuffle";
inline constexpr std::string_view Repeat = "repeat";
inline constexpr std::string_view Repeat1 = "repeat.1";
inline constexpr std::string_view Heart = "heart";
inline constexpr std::string_view HeartFill = "heart.fill";
inline constexpr std::string_view QuoteBubble = "quote.bubble";
inline constexpr std::string_view TextQuote = "text.quote";
inline constexpr std::string_view ListBullet = "list.bullet";
inline constexpr std::string_view Clock = "clock";
inline constexpr std::string_view ClockFill = "clock.fill";
inline constexpr std::string_view MoonStarsFill = "moon.stars.fill";
inline constexpr std::string_view SliderHorizontal3 = "slider.horizontal.3";
inline constexpr std::string_view SpeakerWave2Fill = "speaker.wave.2.fill";
inline constexpr std::string_view SpeakerSlashFill = "speaker.slash.fill";
inline constexpr std::string_view Waveform = "waveform";
inline constexpr std::string_view WaveformPath = "waveform.path";
inline constexpr std::string_view Headphones = "headphones";

// --- Library, Actions & Status ---
inline constexpr std::string_view PlusCircle = "plus.circle";
inline constexpr std::string_view Xmark = "xmark";
inline constexpr std::string_view XmarkCircleFill = "xmark.circle.fill";
inline constexpr std::string_view ChevronLeft = "chevron.left";
inline constexpr std::string_view ChevronRight = "chevron.right";
inline constexpr std::string_view ChevronDown = "chevron.down";
inline constexpr std::string_view ChevronUp = "chevron.up";
inline constexpr std::string_view EllipsisCircle = "ellipsis.circle";
inline constexpr std::string_view CheckmarkCircleFill = "checkmark.circle.fill";
inline constexpr std::string_view Trash = "trash";
inline constexpr std::string_view ArrowDownCircle = "arrow.down.circle";
inline constexpr std::string_view ArrowDownCircleFill = "arrow.down.circle.fill";
inline constexpr std::string_view ArrowClockwise = "arrow.clockwise";
inline constexpr std::string_view ArrowUpArrowDown = "arrow.up.arrow.down";
inline constexpr std::string_view ArrowUpRight = "arrow.up.right";
inline constexpr std::string_view SquareAndArrowUp = "square.and.arrow.up";
inline constexpr std::string_view Sparkles = "sparkles";
inline constexpr std::string_view BoltFill = "bolt.fill";
inline constexpr std::string_view MusicNote = "music.note";
inline constexpr std::string_view MusicMic = "music.mic";
inline constexpr std::string_view Guitars = "guitars";
inline constexpr std::string_view OpticalDisc = "opticaldisc";
inline constexpr std::string_view ChartBarFill = "chart.bar.fill";
inline constexpr std::string_view ExclamationmarkTriangle = "exclamationmark.triangle";
inline constexpr std::string_view ExclamationmarkTriangleFill = "exclamationmark.triangle.fill";
inline constexpr std::string_view Star = "star";
inline constexpr std::string_view StarFill = "star.fill";
inline constexpr std::string_view HandThumbsUp = "hand.thumbsup";
inline constexpr std::string_view HandThumbsDown = "hand.thumbsdown";
inline constexpr std::string_view HandSlash = "hand.slash";
inline constexpr std::string_view WifiSlash = "wifi.slash";
inline constexpr std::string_view Globe = "globe";
inline constexpr std::string_view DocText = "doc.text";
inline constexpr std::string_view Pencil = "pencil";
inline constexpr std::string_view Safari = "safari";
inline constexpr std::string_view SunMaxFill = "sun.max.fill";
inline constexpr std::string_view CircleLeftHalfFilled = "circle.lefthalf.filled";
inline constexpr std::string_view GiftFill = "gift.fill";

// Complete canonical list for automated symbol-pack validation.
inline constexpr std::array<std::string_view, 85> kAllSymbols = {
    // UiUi internal
    Checkmark,
    ChevronBackward,
    ChevronForward,
    ChevronUpChevronDown,
    Circle,
    CircleFill,
    CirclebadgeFill,
    Ellipsis,
    InfoCircle,
    Line3Horizontal,
    Minus,
    MinusCircleFill,
    Plus,
    PlusCircleFill,
    // Navigation & Tab Bar
    House,
    HouseFill,
    MagnifyingGlass,
    MagnifyingGlassCircle,
    MusicNoteList,
    SquareStack,
    RectangleStack,
    Gearshape,
    GearshapeFill,
    PersonCircle,
    PersonCircleFill,
    // Playback & Now Playing
    PlayFill,
    PlayCircleFill,
    PauseFill,
    ForwardFill,
    BackwardFill,
    Shuffle,
    Repeat,
    Repeat1,
    Heart,
    HeartFill,
    QuoteBubble,
    TextQuote,
    ListBullet,
    Clock,
    ClockFill,
    MoonStarsFill,
    SliderHorizontal3,
    SpeakerWave2Fill,
    SpeakerSlashFill,
    Waveform,
    WaveformPath,
    Headphones,
    // Library, Actions & Status
    PlusCircle,
    Xmark,
    XmarkCircleFill,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    ChevronUp,
    EllipsisCircle,
    CheckmarkCircleFill,
    Trash,
    ArrowDownCircle,
    ArrowDownCircleFill,
    ArrowClockwise,
    ArrowUpArrowDown,
    ArrowUpRight,
    SquareAndArrowUp,
    Sparkles,
    BoltFill,
    MusicNote,
    MusicMic,
    Guitars,
    OpticalDisc,
    ChartBarFill,
    ExclamationmarkTriangle,
    ExclamationmarkTriangleFill,
    Star,
    StarFill,
    HandThumbsUp,
    HandThumbsDown,
    HandSlash,
    WifiSlash,
    Globe,
    DocText,
    Pencil,
    Safari,
    SunMaxFill,
    CircleLeftHalfFilled,
    GiftFill,
};

} // namespace IconName

// Typed helper over uiui::Image::systemNamed that logs missing symbols in debug builds.
std::shared_ptr<const uiui::Image> systemIcon(
    std::string_view name,
    double pointSize = 17.0,
    uiui::ImageSymbolWeight weight = uiui::ImageSymbolWeight::Regular,
    uiui::ImageSymbolScale scale = uiui::ImageSymbolScale::Medium
);

std::shared_ptr<const uiui::Image> systemIconTinted(
    std::string_view name,
    uiui::Color tintColor,
    double pointSize = 17.0,
    uiui::ImageSymbolWeight weight = uiui::ImageSymbolWeight::Regular,
    uiui::ImageSymbolScale scale = uiui::ImageSymbolScale::Medium
);

// Builds a template {94, 54} pt ipr::LayerContent containing icon + title for uiui::TabBarItem.
std::shared_ptr<ipr::LayerContent> makeTabBarItemContent(
    std::string_view iconName,
    std::string_view title,
    bool selected,
    double displayScale = 2.0
);

// Convenience builder producing both unselected and selected content for a uiui::TabBarItem.
uiui::TabBarItem makeTabBarItem(
    std::string identifier,
    std::string title,
    std::string_view iconName,
    std::string_view selectedIconName,
    double displayScale = 2.0
);

// Registers the embedded UiUi.resources archive (DTunesSymbols) prior to CanvasHost::start.
void registerEmbeddedSymbols();

} // namespace dtunes::ui

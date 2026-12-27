cmake_minimum_required(VERSION 3.20)
project(DTunesIosWeb LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type (Release or Debug)" FORCE)
endif()

set(_DTUNES_DEFAULT_UIUI_DIR
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7d5724ad-70f8-4d71-87f9-1bee9429102f/scratch/UiUi")
set(_DTUNES_DEFAULT_IPR_DIR
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7d5724ad-70f8-4d71-87f9-1bee9429102f/scratch/IPR")

if(DEFINED ENV{UIUI_SOURCE_DIR} AND NOT "$ENV{UIUI_SOURCE_DIR}" STREQUAL "")
    set(_DTUNES_DEFAULT_UIUI_DIR "$ENV{UIUI_SOURCE_DIR}")
endif()
if(DEFINED ENV{IPR_SOURCE_DIR} AND NOT "$ENV{IPR_SOURCE_DIR}" STREQUAL "")
    set(_DTUNES_DEFAULT_IPR_DIR "$ENV{IPR_SOURCE_DIR}")
endif()

set(UIUI_SOURCE_DIR "${_DTUNES_DEFAULT_UIUI_DIR}" CACHE PATH "Path to ktiays/UiUi checkout")
set(IPR_SOURCE_DIR "${_DTUNES_DEFAULT_IPR_DIR}" CACHE PATH "Path to ktiays/IPR checkout")
set(DTUNES_UIUI_OUTPUT_NAME "dtunes-uiui" CACHE STRING "Output base name for generated .js/.wasm artifacts")
set(DTUNES_UIUI_EXPORTED_FUNCTIONS
    "_main,_malloc,_free,_dtunes_uiui_alloc,_dtunes_uiui_free,_dtunes_uiui_set_state_json,_dtunes_uiui_set_channel_json,_dtunes_uiui_set_lyrics_json,_dtunes_uiui_rpc_result,_dtunes_uiui_set_progress,_dtunes_uiui_set_image_bgra,_dtunes_uiui_set_image_failed,_dtunes_uiui_set_input_text,_dtunes_uiui_input_submit,_dtunes_uiui_input_cancel,_dtunes_uiui_input_focus,_dtunes_uiui_set_appearance,_dtunes_uiui_set_keyboard_inset,_dtunes_uiui_set_safe_area,_dtunes_uiui_push_toast,_dtunes_uiui_wake,_dtunes_uiui_open_route"
    CACHE STRING
    "Comma-separated Emscripten EXPORTED_FUNCTIONS (matches src/core/JsBridge.h frozen ABI)")
set(DTUNES_UIUI_SYMBOL_WEIGHTS "regular" CACHE STRING
    "Comma-separated symbol weights compiled into DTunesSymbols.cpp")
option(DTUNES_UIUI_CLOSURE "Run Closure Compiler on Release WebGL JS glue" OFF)
set(DTUNES_UIUI_CLOSURE_EXTERNS "" CACHE FILEPATH "Optional extra Closure externs file for DTunes EM_JS globals")

if(NOT EXISTS "${UIUI_SOURCE_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "UIUI_SOURCE_DIR does not contain CMakeLists.txt: ${UIUI_SOURCE_DIR}")
endif()
if(NOT EXISTS "${IPR_SOURCE_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "IPR_SOURCE_DIR does not contain CMakeLists.txt: ${IPR_SOURCE_DIR}")
endif()
if(NOT EMSCRIPTEN)
    message(FATAL_ERROR
        "DTunesIosWeb must be configured with Emscripten toolchain: "
        "-DCMAKE_TOOLCHAIN_FILE=${IPR_SOURCE_DIR}/External/emsdk/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake")
endif()

# Configure UiUi strictly for standalone WebGL 2 consumption without cloning IPR or building KitGallery.
set(UIUI_BUILD_SYSTEM_RESOURCES OFF CACHE BOOL "Disable UiUi built-in system symbols; D'Tunes embeds its own" FORCE)
set(UIUI_BUILD_TESTS OFF CACHE BOOL "Disable UiUi tests" FORCE)
set(UIUI_BUILD_APPKIT OFF CACHE BOOL "Disable AppKit host" FORCE)
set(UIUI_BUILD_UIKIT OFF CACHE BOOL "Disable UIKit host" FORCE)
set(UIUI_BUILD_ANDROID OFF CACHE BOOL "Disable Android host" FORCE)
set(UIUI_BUILD_WEB ON CACHE BOOL "Enable UiUi::Web target" FORCE)
set(UIUI_FETCH_IPR OFF CACHE BOOL "Reuse pre-cloned IPR_SOURCE_DIR" FORCE)
set(UIUI_IPR_SOURCE_DIR "${IPR_SOURCE_DIR}" CACHE PATH "Local IPR checkout" FORCE)
set(IPR_WEBGL ON CACHE BOOL "Enable IPR WebGL 2 backend" FORCE)
set(IPR_WEBGPU OFF CACHE BOOL "Disable IPR WebGPU backend" FORCE)

add_subdirectory("${UIUI_SOURCE_DIR}" "${CMAKE_BINARY_DIR}/UiUi" EXCLUDE_FROM_ALL)

find_package(Python3 REQUIRED COMPONENTS Interpreter)

# Generate embedded UiUi.resources vector glyph archive directly into static WASM memory.
set(DTUNES_SYMBOL_MANIFEST "${CMAKE_CURRENT_SOURCE_DIR}/tools/DTunesSymbols.json")
set(DTUNES_SYMBOL_SVG_DIR "${CMAKE_CURRENT_SOURCE_DIR}/tools/svg-sources")
set(DTUNES_SYMBOL_COMPILER "${CMAKE_CURRENT_SOURCE_DIR}/tools/compile_symbols.py")
set(DTUNES_SYMBOLS_CPP "${CMAKE_BINARY_DIR}/DTunesSymbols.cpp")
file(GLOB DTUNES_SYMBOL_SVGS CONFIGURE_DEPENDS "${DTUNES_SYMBOL_SVG_DIR}/*.svg")

add_custom_command(
    OUTPUT "${DTUNES_SYMBOLS_CPP}"
    COMMAND "${Python3_EXECUTABLE}" "${DTUNES_SYMBOL_COMPILER}"
        --manifest "${DTUNES_SYMBOL_MANIFEST}"
        --svg-dir "${DTUNES_SYMBOL_SVG_DIR}"
        --uiui-dir "${UIUI_SOURCE_DIR}"
        --weights "${DTUNES_UIUI_SYMBOL_WEIGHTS}"
        --scales "small,medium,large"
        --symbol dtunesSystemResourceArchive
        --check-uiui-sources
        --icons-header "${CMAKE_CURRENT_SOURCE_DIR}/src/core/Icons.h"
        --embed "${DTUNES_SYMBOLS_CPP}"
    DEPENDS
        "${DTUNES_SYMBOL_MANIFEST}"
        "${DTUNES_SYMBOL_COMPILER}"
        "${CMAKE_CURRENT_SOURCE_DIR}/src/core/Icons.h"
        "${UIUI_SOURCE_DIR}/script/resources/build_resources.py"
        ${DTUNES_SYMBOL_SVGS}
    COMMENT "Compiling D'Tunes filled vector symbols into DTunesSymbols.cpp"
    VERBATIM
)

file(GLOB_RECURSE DTUNES_IOS_SOURCES CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp"
)

if(NOT DTUNES_IOS_SOURCES)
    message(FATAL_ERROR "No C++ sources found under ${CMAKE_CURRENT_SOURCE_DIR}/src/")
endif()

add_executable(DTunesIosWeb
    ${DTUNES_IOS_SOURCES}
    "${DTUNES_SYMBOLS_CPP}"
)

target_include_directories(DTunesIosWeb PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
    "${UIUI_SOURCE_DIR}"
    "${UIUI_SOURCE_DIR}/include"
)

target_link_libraries(DTunesIosWeb PRIVATE UiUi::Web)

set_target_properties(DTunesIosWeb PROPERTIES
    OUTPUT_NAME "${DTUNES_UIUI_OUTPUT_NAME}"
    SUFFIX ".js"
    CXX_STANDARD 20
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
    POSITION_INDEPENDENT_CODE OFF
)

# Match UiUi / IPR Release flags (-Os, -DNDEBUG, inherited -fwasm-exceptions -msimd128 -flto -fvisibility=hidden).
target_compile_options(DTunesIosWeb PRIVATE
    $<$<CONFIG:Debug>:-O0 -g>
    $<$<NOT:$<CONFIG:Debug>>:-Os -DNDEBUG>
)

# Keep Emscripten 7.0.0's default WASM_LEGACY_EXCEPTIONS=1 for iOS Safari 16.4+ compatibility.
# Do NOT pass -sWASM_LEGACY_EXCEPTIONS=0 (would raise minimum Safari to iOS 18.4+).
target_link_options(DTunesIosWeb PRIVATE
    -sENVIRONMENT=web
    -sALLOW_MEMORY_GROWTH=1
    -sFILESYSTEM=0
    -sSTACK_SIZE=4MB
    -sMODULARIZE=1
    -sEXPORT_NAME=createDTunesUiUi
    -sEXPORTED_RUNTIME_METHODS=UTF8ToString,stringToUTF8,HEAPU8,HEAPF32,HEAPF64,HEAPU16
    "-sEXPORTED_FUNCTIONS=${DTUNES_UIUI_EXPORTED_FUNCTIONS}"
    $<$<NOT:$<CONFIG:Debug>>:-flto>
    $<$<NOT:$<CONFIG:Debug>>:-Wl,--strip-all>
)

if(DTUNES_UIUI_CLOSURE)
    set(_DTUNES_UIUI_EXTERNS "${UIUI_SOURCE_DIR}/Platform/Web/closure-externs.js")
    target_link_options(DTunesIosWeb PRIVATE
        $<$<NOT:$<CONFIG:Debug>>:--closure=1>
        "$<$<NOT:$<CONFIG:Debug>>:--closure-args=--externs=${_DTUNES_UIUI_EXTERNS}>"
    )
    set_property(TARGET DTunesIosWeb APPEND PROPERTY LINK_DEPENDS "${_DTUNES_UIUI_EXTERNS}")
    if(DTUNES_UIUI_CLOSURE_EXTERNS AND EXISTS "${DTUNES_UIUI_CLOSURE_EXTERNS}")
        target_link_options(DTunesIosWeb PRIVATE
            "$<$<NOT:$<CONFIG:Debug>>:--closure-args=--externs=${DTUNES_UIUI_CLOSURE_EXTERNS}>"
        )
        set_property(TARGET DTunesIosWeb APPEND PROPERTY LINK_DEPENDS "${DTUNES_UIUI_CLOSURE_EXTERNS}")
    endif()
endif()

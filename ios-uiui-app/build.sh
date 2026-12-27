#!/usr/bin/env bash
set -euo pipefail

# Build D'Tunes native iOS UiUi frontend (C++20 -> WebAssembly / WebGL 2).
# Outputs content-hashed dtunes-uiui.<hash8>.{js,wasm} and manifest.json to dist/uiui/.
# Uses process-scoped Emscripten env from IPR/External/emsdk (zero global env mutation).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

DEFAULT_UIUI_DIR="/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7d5724ad-70f8-4d71-87f9-1bee9429102f/scratch/UiUi"
DEFAULT_IPR_DIR="/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7d5724ad-70f8-4d71-87f9-1bee9429102f/scratch/IPR"

UIUI_SOURCE_DIR="${UIUI_SOURCE_DIR:-${DEFAULT_UIUI_DIR}}"
IPR_SOURCE_DIR="${IPR_SOURCE_DIR:-${DEFAULT_IPR_DIR}}"
BUILD_TYPE="${BUILD_TYPE:-Release}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist/uiui}"
RECONFIGURE=0
SYMBOLS_ONLY=0
OUTPUT_NAME="dtunes-uiui"

usage() {
  cat <<'EOF'
Usage: ios-uiui-app/build.sh [options]

Options:
  --debug            Build Debug configuration (default: Release)
  --reconfigure      Force CMake reconfigure
  --symbols-only     Generate and verify DTunesSymbols.cpp without building WASM
  --out-dir DIR      Output directory (default: dist/uiui)
  --build-dir DIR    CMake build directory (default: ios-uiui-app/.build/webgl-<type>)
  -h, --help         Show this help

Environment variables:
  UIUI_SOURCE_DIR    Path to ktiays/UiUi checkout
  IPR_SOURCE_DIR     Path to ktiays/IPR checkout (with External/emsdk)
  BUILD_TYPE         Release or Debug (default: Release)
  OUT_DIR            Artifact output directory (default: dist/uiui)
EOF
}

BUILD_DIR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --debug) BUILD_TYPE="Debug"; shift ;;
    --reconfigure) RECONFIGURE=1; shift ;;
    --symbols-only) SYMBOLS_ONLY=1; shift ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --build-dir) BUILD_DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "build.sh: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

BUILD_TYPE_LOWER="$(printf '%s' "${BUILD_TYPE}" | tr '[:upper:]' '[:lower:]')"
BUILD_DIR="${BUILD_DIR:-${SCRIPT_DIR}/.build/webgl-${BUILD_TYPE_LOWER}}"

if [[ ! -f "${UIUI_SOURCE_DIR}/CMakeLists.txt" ]]; then
  echo "build.sh: UIUI_SOURCE_DIR invalid (missing CMakeLists.txt): ${UIUI_SOURCE_DIR}" >&2
  exit 1
fi
if [[ ! -f "${IPR_SOURCE_DIR}/CMakeLists.txt" ]]; then
  echo "build.sh: IPR_SOURCE_DIR invalid (missing CMakeLists.txt): ${IPR_SOURCE_DIR}" >&2
  exit 1
fi

if [[ "${SYMBOLS_ONLY}" -eq 1 ]]; then
  mkdir -p "${BUILD_DIR}"
  python3 "${SCRIPT_DIR}/tools/compile_symbols.py" \
    --manifest "${SCRIPT_DIR}/tools/DTunesSymbols.json" \
    --svg-dir "${SCRIPT_DIR}/tools/svg-sources" \
    --uiui-dir "${UIUI_SOURCE_DIR}" \
    --check-uiui-sources \
    --icons-header "${SCRIPT_DIR}/src/core/Icons.h" \
    --embed "${BUILD_DIR}/DTunesSymbols.cpp"
  exit 0
fi

# Process-scoped Emscripten SDK environment (mirrors UiUi/script/web/build.py:56-80).
EMSDK="${IPR_SOURCE_DIR}/External/emsdk"
EM_CONFIG="${EMSDK}/.emscripten"
EMSCRIPTEN_ROOT="${EMSDK}/upstream/emscripten"
TOOLCHAIN_FILE="${EMSCRIPTEN_ROOT}/cmake/Modules/Platform/Emscripten.cmake"

if [[ ! -f "${EM_CONFIG}" || ! -f "${EMSCRIPTEN_ROOT}/emcc.py" || ! -f "${TOOLCHAIN_FILE}" ]]; then
  echo "build.sh: Emscripten SDK missing under ${EMSDK}" >&2
  exit 1
fi

export EMSDK
export EM_CONFIG
unset EM_CACHE || true

SDK_PATH_PREFIX="${EMSDK}:${EMSCRIPTEN_ROOT}"
NODE_BIN=""
for candidate in "${EMSDK}"/node/*/bin/node; do
  if [[ -x "${candidate}" ]]; then
    NODE_BIN="${candidate}"
  fi
done
if [[ -n "${NODE_BIN}" ]]; then
  export EMSDK_NODE="${NODE_BIN}"
  SDK_PATH_PREFIX="${SDK_PATH_PREFIX}:$(dirname "${NODE_BIN}")"
fi
PY_BIN=""
for candidate in "${EMSDK}"/python/*/bin/python3; do
  if [[ -x "${candidate}" ]]; then
    PY_BIN="${candidate}"
  fi
done
if [[ -n "${PY_BIN}" ]]; then
  export EMSDK_PYTHON="${PY_BIN}"
  SDK_PATH_PREFIX="${SDK_PATH_PREFIX}:$(dirname "${PY_BIN}")"
  for cert in "${EMSDK}"/python/*/lib/python3*/site-packages/certifi/cacert.pem; do
    if [[ -f "${cert}" ]]; then
      export SSL_CERT_FILE="${cert}"
    fi
  done
fi
export PATH="${SDK_PATH_PREFIX}:${PATH}"

# Reconfigure only when cache is missing, forced, or key paths/build type changed.
need_configure="${RECONFIGURE}"
CACHE_FILE="${BUILD_DIR}/CMakeCache.txt"
if [[ ! -f "${CACHE_FILE}" || ! -f "${BUILD_DIR}/build.ninja" ]]; then
  need_configure=1
else
  cached_val() {
    grep -m1 "^${1}:" "${CACHE_FILE}" 2>/dev/null | cut -d= -f2- || true
  }
  if [[ "$(cached_val CMAKE_BUILD_TYPE)" != "${BUILD_TYPE}" ]] || \
     [[ "$(cached_val UIUI_SOURCE_DIR)" != "${UIUI_SOURCE_DIR}" ]] || \
     [[ "$(cached_val IPR_SOURCE_DIR)" != "${IPR_SOURCE_DIR}" ]] || \
     [[ "$(cached_val CMAKE_TOOLCHAIN_FILE)" != "${TOOLCHAIN_FILE}" ]]; then
    need_configure=1
  fi
fi

if [[ "${need_configure}" -eq 1 ]]; then
  echo "+ cmake -S ${SCRIPT_DIR} -B ${BUILD_DIR} -G Ninja (${BUILD_TYPE}, WebGL 2)"
  cmake -S "${SCRIPT_DIR}" -B "${BUILD_DIR}" -G Ninja \
    -DCMAKE_TOOLCHAIN_FILE="${TOOLCHAIN_FILE}" \
    -DCMAKE_BUILD_TYPE="${BUILD_TYPE}" \
    -DCMAKE_CXX_FLAGS_RELEASE="-Os -DNDEBUG" \
    -DCMAKE_CXX_FLAGS_DEBUG="-O0 -g" \
    -DUIUI_SOURCE_DIR="${UIUI_SOURCE_DIR}" \
    -DIPR_SOURCE_DIR="${IPR_SOURCE_DIR}" \
    -DUIUI_BUILD_SYSTEM_RESOURCES=OFF \
    -DUIUI_BUILD_TESTS=OFF \
    -DUIUI_BUILD_APPKIT=OFF \
    -DUIUI_BUILD_WEB=ON \
    -DUIUI_FETCH_IPR=OFF \
    -DUIUI_IPR_SOURCE_DIR="${IPR_SOURCE_DIR}" \
    -DIPR_WEBGL=ON \
    -DIPR_WEBGPU=OFF \
    -DDTUNES_UIUI_OUTPUT_NAME="${OUTPUT_NAME}"
fi

echo "+ cmake --build ${BUILD_DIR} --target DTunesIosWeb"
cmake --build "${BUILD_DIR}" --target DTunesIosWeb

JS_SRC="${BUILD_DIR}/${OUTPUT_NAME}.js"
WASM_SRC="${BUILD_DIR}/${OUTPUT_NAME}.wasm"
if [[ ! -f "${JS_SRC}" || ! -f "${WASM_SRC}" ]]; then
  echo "build.sh: expected build outputs missing: ${JS_SRC} / ${WASM_SRC}" >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"

# Hash, copy atomically, remove stale hashed files, write manifest.json, and report raw/gzip/brotli sizes.
node -e '
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const [jsSrc, wasmSrc, outDir, outputName, pkgPath, buildType] = process.argv.slice(1);
const jsBuf = fs.readFileSync(jsSrc);
const wasmBuf = fs.readFileSync(wasmSrc);

const jsHash = crypto.createHash("sha256").update(jsBuf).digest("hex").slice(0, 8);
const wasmHash = crypto.createHash("sha256").update(wasmBuf).digest("hex").slice(0, 8);
const jsName = `${outputName}.${jsHash}.js`;
const wasmName = `${outputName}.${wasmHash}.wasm`;

fs.writeFileSync(path.join(outDir, jsName), jsBuf);
fs.writeFileSync(path.join(outDir, wasmName), wasmBuf);

// Prune superseded hashed outputs and legacy KitGallery/DTunes artifacts in outDir.
for (const entry of fs.readdirSync(outDir)) {
  if (entry === jsName || entry === wasmName || entry === "manifest.json") continue;
  if (/^(dtunes-uiui|DTunesIosWebGL)\.[0-9a-f]+\.(js|wasm)$/i.test(entry)) {
    fs.unlinkSync(path.join(outDir, entry));
  }
}

let pkgVersion = "0.0.0";
try {
  pkgVersion = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version || pkgVersion;
} catch {}

const jsGz = zlib.gzipSync(jsBuf, { level: 9 }).length;
const wasmGz = zlib.gzipSync(wasmBuf, { level: 9 }).length;
const jsBr = zlib.brotliCompressSync(jsBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const wasmBr = zlib.brotliCompressSync(wasmBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length;

const manifest = {
  version: `${pkgVersion}-${wasmHash}`,
  backend: "webgl2",
  buildType,
  js: jsName,
  wasm: wasmName,
  jsSize: jsBuf.length,
  wasmSize: wasmBuf.length,
  jsGzipSize: jsGz,
  wasmGzipSize: wasmGz,
  jsBrotliSize: jsBr,
  wasmBrotliSize: wasmBr,
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const fmt = (n) => `${(n / 1024).toFixed(1)} KiB (${n.toLocaleString("en-US")} B)`;
console.log(`\nBuilt DTunesIosWeb (${buildType}, WebGL 2) -> ${outDir}`);
console.log(`  ${jsName.padEnd(28)} raw ${fmt(jsBuf.length)} | gz9 ${fmt(jsGz)} | br11 ${fmt(jsBr)}`);
console.log(`  ${wasmName.padEnd(28)} raw ${fmt(wasmBuf.length)} | gz9 ${fmt(wasmGz)} | br11 ${fmt(wasmBr)}`);
console.log(`  ${"TOTAL".padEnd(28)} raw ${fmt(jsBuf.length + wasmBuf.length)} | gz9 ${fmt(jsGz + wasmGz)} | br11 ${fmt(jsBr + wasmBr)}`);
console.log(`  manifest.json                version=${manifest.version}`);
' "${JS_SRC}" "${WASM_SRC}" "${OUT_DIR}" "${OUTPUT_NAME}" "${REPO_ROOT}/package.json" "${BUILD_TYPE}"

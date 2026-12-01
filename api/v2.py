"""FastAPI application – D'Tunes API v2 (yt-dlp Media Backend).

Byte-range audio proxy backed by yt-dlp. Streams audio directly
without storing files to disk. Supports HTTP Range requests (206 Partial Content).
"""
from __future__ import annotations

import asyncio
import base64
from collections import OrderedDict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, as_completed, wait as wait_futures
from contextlib import asynccontextmanager
import functools
import hashlib
import importlib.metadata
import importlib.util
import logging
import os
import re
import secrets
import shutil
import tempfile
import threading
import time
from typing import Any, Optional
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse
from pydantic import BaseModel, field_validator
import yt_dlp

logger = logging.getLogger("dtunes.api_v2")
if not logging.getLogger().handlers:
    # Under uvicorn the root logger has no handler; without this our INFO/WARNING lines never reach `docker logs`.
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO").upper(),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")

try:
    from ytmusicapi import YTMusic
    _ytmusic_local = threading.local()

    def get_ytmusic() -> YTMusic:
        proxy = YTDLP_PROXY
        client = getattr(_ytmusic_local, "client", None)
        cached_proxy = getattr(_ytmusic_local, "proxy", None)
        if client is None or cached_proxy != proxy:
            kwargs: dict[str, Any] = {}
            if proxy:
                kwargs["proxies"] = {"http": proxy, "https": proxy}
            client = YTMusic(**kwargs)
            _ytmusic_local.client = client
            _ytmusic_local.proxy = proxy
        return client
except Exception:
    get_ytmusic = None  # type: ignore

# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------

class Track(BaseModel):
    id: str
    title: str
    artist: str
    artwork: str
    duration: Optional[int] = None
    album: Optional[str] = None
    source: str = "youtube"

    @field_validator("id")
    @classmethod
    def id_must_be_nonempty(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("track id must not be empty")
        return v.strip()


class SearchResponse(BaseModel):
    results: list[Track]
    query: str
    cached: bool = False


class HealthResponse(BaseModel):
    status: str
    ytdlp_version: Optional[str] = None
    ytdlp_available: bool
    stream_base_url: Optional[str] = None
    stream_ready: bool = True
    cookies_configured: bool = False
    pot_configured: bool = False
    js_runtime: Optional[str] = None
    ejs_installed: bool = False
    problems: list[str] = []


class ResolveResponse(BaseModel):
    id: str
    title: str
    artist: str
    artwork: str
    duration: Optional[int]
    stream_url: str
    ext: str
    cached: bool = False


# ---------------------------------------------------------------------------
# Cache
# ---------------------------------------------------------------------------

class TTLCache:
    def __init__(self, max_size: int = 500) -> None:
        self._store: OrderedDict[str, tuple[Any, float]] = OrderedDict()
        self._max_size = max(1, max_size)
        self._lock = asyncio.Lock()

    def _prune_expired(self, now: float) -> None:
        expired = [k for k, (_, exp) in self._store.items() if now > exp]
        for k in expired:
            self._store.pop(k, None)

    def _get_sync(self, key: str) -> Optional[Any]:
        entry = self._store.get(key)
        if entry is None:
            return None
        value, expires_at = entry
        if time.monotonic() > expires_at:
            self._store.pop(key, None)
            return None
        self._store.move_to_end(key)
        return value

    def _set_sync(self, key: str, value: Any, ttl: float) -> None:
        now = time.monotonic()
        if len(self._store) >= self._max_size:
            self._prune_expired(now)
        while len(self._store) >= self._max_size and key not in self._store:
            self._store.popitem(last=False)
        self._store[key] = (value, now + ttl)
        self._store.move_to_end(key)

    async def get(self, key: str) -> Optional[Any]:
        async with self._lock:
            return self._get_sync(key)

    async def set(self, key: str, value: Any, ttl: float) -> None:
        async with self._lock:
            self._set_sync(key, value, ttl)

    async def delete(self, key: str) -> None:
        async with self._lock:
            self._store.pop(key, None)


search_cache = TTLCache(max_size=500)
stream_cache = TTLCache(max_size=300)

SEARCH_TTL = 5 * 60       # 5 minutes
STREAM_TTL = 55 * 60      # 55 minutes
STREAM_CHUNK = 65_536     # 64 KiB chunks
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_BROWSE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")

def is_valid_video_id(video_id: str) -> bool:
    return bool(_VIDEO_ID_RE.match(video_id))

def is_valid_browse_id(browse_id: str) -> bool:
    return bool(_BROWSE_ID_RE.match(browse_id))


# ---------------------------------------------------------------------------
# yt-dlp Service Layer & Dedicated Stream Host Config
# ---------------------------------------------------------------------------

def _normalize_stream_backend_url(raw: str) -> str:
    url = (raw or "").strip().rstrip("/")
    if url and "://" not in url:
        # "stream.example.com" would otherwise become a *relative* redirect target and silently go nowhere.
        url = "https://" + url.lstrip("/")
    for suffix in ("/api-v2", "/api/v2", "/api"):
        if url.endswith(suffix):
            url = url[: -len(suffix)].rstrip("/")
            break
    return url


STREAM_BACKEND_URL: str = _normalize_stream_backend_url(
    os.environ.get("STREAM_BACKEND_URL") or os.environ.get("YTDLP_STREAM_BACKEND_URL") or ""
)
YTDLP_COOKIES_FILE: Optional[str] = os.environ.get("YTDLP_COOKIES_FILE")
YTDLP_COOKIES_B64: Optional[str] = os.environ.get("YTDLP_COOKIES_B64")
YTDLP_PROXY: Optional[str] = os.environ.get("YTDLP_PROXY")
YTDLP_PO_TOKEN: Optional[str] = os.environ.get("YTDLP_PO_TOKEN")
YTDLP_POT_PROVIDER_URL: str = (
    os.environ.get("YTDLP_POT_PROVIDER_URL")
    or os.environ.get("BGUTIL_POT_URL")
    or ""
).strip().rstrip("/")
YTDLP_JS_RUNTIMES: Optional[str] = os.environ.get("YTDLP_JS_RUNTIMES")
YTDLP_FORMAT: str = os.environ.get(
    "YTDLP_FORMAT",
    # Progressive HTTPS audio only. The byte-range proxy cannot relay HLS/DASH manifests or SABR streams.
    "bestaudio[protocol=https][ext=m4a]"
    "/bestaudio[protocol=https][acodec^=mp4a]"
    "/bestaudio[protocol=https]"
    "/bestaudio[protocol=http]",
)
# Empty (default) = let yt-dlp use its own maintained client list (currently tv_samsung + visionos, or
# tv_samsung + web_embedded + web when cookies are loaded). Set e.g. "web_safari,mweb" to force the FIRST attempt.
YTDLP_PLAYER_CLIENT: str = os.environ.get("YTDLP_PLAYER_CLIENT", "").strip()

_DEFAULT_RANGE_MAX = 2 * 1024 * 1024 if os.environ.get("VERCEL") else 4 * 1024 * 1024
# Open-ended / oversized Range requests are capped to this many bytes. googlevideo throttles or rejects large
# un-chunked ranges (yt-dlp itself downloads YouTube in 10 MB chunks); browsers just ask for the next range.
# Set to 0 to disable capping.
STREAM_RANGE_MAX_BYTES = int(os.environ.get("STREAM_RANGE_MAX_BYTES", str(_DEFAULT_RANGE_MAX)))
# Upper bound for one full resolve() call across every fallback (seconds).
RESOLVE_BUDGET_SECONDS = float(os.environ.get("RESOLVE_BUDGET_SECONDS", "40"))
# Seconds to wait for the primary yt-dlp attempt before hedging InnerTube in parallel.
RESOLVE_HEDGE_SECONDS = float(os.environ.get("RESOLVE_HEDGE_SECONDS", "0.2"))
# Verify every resolved URL with a 2-byte ranged GET before trusting/caching it (STREAM_PROBE=0 disables).
PROBE_ENABLED = os.environ.get("STREAM_PROBE", "1").strip() != "0"
# Idle-only single-worker stream pre-warm queue (set STREAM_PREWARM=0 to disable).
STREAM_PREWARM_ENABLED = os.environ.get("STREAM_PREWARM", "1").strip() != "0"


def _has_pot_provider() -> bool:
    return bool(
        (os.environ.get("YTDLP_PO_TOKEN") or YTDLP_PO_TOKEN or "").strip()
        or (os.environ.get("YTDLP_POT_PROVIDER_URL") or os.environ.get("BGUTIL_POT_URL") or YTDLP_POT_PROVIDER_URL or "").strip()
    )


def _client_plan(
    has_pot: bool,
    *,
    has_cookies: Optional[bool] = None,
    has_js: Optional[bool] = None,
) -> list[Optional[list[str]]]:
    """Ordered yt-dlp player-client attempts. ``None``/``[]`` means "yt-dlp's own maintained defaults".

    * Unauthenticated ``tv`` fails with "The page needs to be reloaded." so it is omitted.
    * When a JS runtime is present, yt-dlp's default runs ``tv_samsung`` + ``visionos``, where ``tv_samsung``'s
      format 140 can overshadow ``visionos`` and fail with HTTP 403; adding ``["visionos"]`` and
      ``["ios_producer"]`` gives fast JSless/non-POT fallbacks.
    * Clients that need a GVS PO token (``web_safari``, ``mweb``, ``android_vr``, ``ios``) are only tried
      when a PO token or bgutil provider is configured.
    """
    cookies_active = bool(_resolve_cookies_path()) if has_cookies is None else has_cookies
    js_active = bool(_detect_js_runtimes()) if has_js is None else has_js
    plan: list[Optional[list[str]]] = []
    forced = [c.strip() for c in YTDLP_PLAYER_CLIENT.split(",") if c.strip()]
    if forced:
        plan.append(forced)
        plan.append([])  # Explicit yt-dlp defaults (avoid duplicating forced override when player_client=None)
    else:
        plan.append(None)
    if js_active or cookies_active:
        plan.append(["visionos"])
    if not cookies_active:
        plan.append(["ios_producer"])
    if has_pot:
        plan.append(["web_safari", "mweb"])
        plan.append(["android_vr", "ios"])
    return plan


_cookies_lock = threading.Lock()
_cookies_hash: Optional[str] = None
_COOKIES_TMP_PATH = "/tmp/ytdlp_cookies.txt"


def _ensure_cookies_file(cookies_text: str) -> Optional[str]:
    global _cookies_hash
    digest = hashlib.sha256(cookies_text.encode("utf-8")).hexdigest()
    with _cookies_lock:
        if _cookies_hash == digest and os.path.exists(_COOKIES_TMP_PATH):
            return _COOKIES_TMP_PATH
        tmp_path: Optional[str] = None
        try:
            fd, tmp_path = tempfile.mkstemp(prefix="ytdlp_cookies_", dir="/tmp")
            os.chmod(tmp_path, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(cookies_text)
            os.replace(tmp_path, _COOKIES_TMP_PATH)
            _cookies_hash = digest
            return _COOKIES_TMP_PATH
        except Exception as exc:
            logger.warning("Failed to write cookies file: %s", exc)
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
            return None


def _resolve_cookies_path() -> Optional[str]:
    if YTDLP_COOKIES_FILE and os.path.exists(YTDLP_COOKIES_FILE):
        return YTDLP_COOKIES_FILE
    cookies_text = os.environ.get("YTDLP_COOKIES")
    if cookies_text and cookies_text.strip():
        return _ensure_cookies_file(cookies_text)
    cookies_b64 = os.environ.get("YTDLP_COOKIES_B64") or YTDLP_COOKIES_B64
    if cookies_b64 and cookies_b64.strip():
        try:
            decoded = base64.b64decode(cookies_b64.strip()).decode("utf-8")
            if decoded.strip():
                return _ensure_cookies_file(decoded)
        except Exception as exc:
            logger.warning("Failed to decode YTDLP_COOKIES_B64: %s", exc)
    return None


_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
_RUNTIME_EXE = {"quickjs": "qjs"}
_JS_RUNTIME_PREFERENCE = ("deno", "node", "bun", "quickjs")


def _has_ejs() -> bool:
    """True when the yt-dlp-ejs challenge-solver package is installed (it ships with ``yt-dlp[default]``)."""
    try:
        return importlib.util.find_spec("yt_dlp_ejs") is not None
    except Exception:
        return False


def _runtime_check(name: str, path: Optional[str] = None) -> tuple[bool, str]:
    """(usable, detail) for a JS runtime according to yt-dlp's own minimum-version rules."""
    exe = path or shutil.which(_RUNTIME_EXE.get(name, name))
    if not exe:
        return False, "not installed"
    try:
        from yt_dlp.utils import _jsruntime as jsr
    except Exception:
        return True, f"{name} (version unverified)"
    cls = {
        "deno": getattr(jsr, "DenoJsRuntime", None),
        "node": getattr(jsr, "NodeJsRuntime", None),
        "bun": getattr(jsr, "BunJsRuntime", None),
        "quickjs": getattr(jsr, "QuickJsRuntime", None),
    }.get(name)
    if cls is None:
        return False, f"unknown runtime {name!r}"
    try:
        info = cls(path=exe).info
    except Exception:
        return True, f"{name} (version unverified)"
    if info is None:
        return False, "could not be executed"
    if not getattr(info, "supported", True):
        return False, f"{info.name} {info.version} is older than yt-dlp's minimum supported version"
    return True, f"{info.name} {info.version}"


@functools.lru_cache(maxsize=16)
def _select_js_runtime(raw: str, _path_env: str) -> tuple[Optional[tuple[str, str]], str, tuple[str, ...]]:
    """Pick the JS runtime yt-dlp uses to solve YouTube's signature / n-parameter challenges.

    Returns ((name, path-or-empty) | None, detail, notes). Runtimes older than yt-dlp's minimum (for example the
    apt ``nodejs`` 18/20 in Debian images vs yt-dlp's ``node>=22``) are rejected here, because yt-dlp silently
    ignores them and then cannot solve challenges (throttled/403 streams, missing formats).
    """
    notes: list[str] = []
    requested: list[tuple[str, str]] = []
    for part in raw.split(","):
        item = part.strip()
        if not item:
            continue
        name, _, path = item.partition(":")
        requested.append((name.strip().lower(), path.strip()))
    for name, path in requested:
        ok, detail = _runtime_check(name, path or None)
        if ok:
            return (name, path), detail, tuple(notes)
        notes.append(f"configured JS runtime {name!r} is unusable: {detail}")
    tried = {n for n, _ in requested}
    for name in _JS_RUNTIME_PREFERENCE:
        if name in tried:
            continue
        ok, detail = _runtime_check(name)
        if ok:
            if requested:
                notes.append(f"falling back to {detail}")
            for note in notes:
                logger.warning("JS runtime: %s", note)
            return (name, ""), detail, tuple(notes)
    notes.append("no supported JavaScript runtime found (install deno>=2.3 or node>=22)")
    for note in notes:
        logger.warning("JS runtime: %s", note)
    return None, "none", tuple(notes)


def _detect_js_runtimes() -> Optional[dict[str, dict[str, str]]]:
    raw = (os.environ.get("YTDLP_JS_RUNTIMES") or YTDLP_JS_RUNTIMES or "").strip()
    chosen, _detail, _notes = _select_js_runtime(raw, os.environ.get("PATH", ""))
    if not chosen:
        return None
    name, path = chosen
    return {name: ({"path": path} if path else {})}


def js_runtime_status() -> dict[str, Any]:
    raw = (os.environ.get("YTDLP_JS_RUNTIMES") or YTDLP_JS_RUNTIMES or "").strip()
    chosen, detail, notes = _select_js_runtime(raw, os.environ.get("PATH", ""))
    return {
        "selected": chosen[0] if chosen else None,
        "detail": detail,
        "notes": list(notes),
        "ejs_installed": _has_ejs(),
    }


class _YDLLogger:
    """Routes yt-dlp's messages into Python logging and keeps warnings/errors for failure reports.

    yt-dlp's warnings are where the real reason for a failure lives ("n challenge solving failed", "formats
    skipped as they are missing a GVS PO Token", "Sign in to confirm you're not a bot", ...).
    """

    def __init__(self) -> None:
        self.lines: list[str] = []

    def debug(self, msg: str) -> None:
        logger.debug("yt-dlp: %s", msg)

    def info(self, msg: str) -> None:
        logger.debug("yt-dlp: %s", msg)

    def warning(self, msg: str) -> None:
        clean = _ANSI_RE.sub("", str(msg)).strip()
        self.lines.append(clean)
        logger.warning("yt-dlp: %s", clean)

    def error(self, msg: str) -> None:
        clean = _ANSI_RE.sub("", str(msg)).strip()
        self.lines.append(clean)
        logger.warning("yt-dlp error: %s", clean)


def _base_opts(player_client: Optional[list[str]] = None, include_cookies: bool = True) -> dict:
    # None -> env override (default: empty); [] -> yt-dlp defaults; ["a", "b"] -> force those clients.
    if player_client is not None:
        clients = [c for c in player_client if c]
    else:
        clients = [c.strip() for c in YTDLP_PLAYER_CLIENT.split(",") if c.strip()]
    youtube_args: dict[str, Any] = {}
    if clients:
        youtube_args["player_client"] = clients
    po_token_raw = (os.environ.get("YTDLP_PO_TOKEN") or YTDLP_PO_TOKEN or "").strip()
    if po_token_raw:
        tokens = [t.strip() for t in re.split(r"[\s,]+", po_token_raw) if t.strip()]
        if tokens:
            youtube_args["po_token"] = tokens

    extractor_args: dict[str, Any] = {"youtube": youtube_args}
    pot_url = (
        os.environ.get("YTDLP_POT_PROVIDER_URL")
        or os.environ.get("BGUTIL_POT_URL")
        or YTDLP_POT_PROVIDER_URL
        or ""
    ).strip().rstrip("/")
    if pot_url:
        extractor_args["youtubepot-bgutilhttp"] = {"base_url": [pot_url]}

    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": False,  # warnings are routed through _YDLLogger when a logger is attached
        "skip_download": True,
        "noplaylist": True,
        "cachedir": "/tmp/ytdlp-cache",
        "socket_timeout": 20,
        "extractor_retries": 1,
        "extractor_args": extractor_args,
    }
    if include_cookies:
        cookies_path = _resolve_cookies_path()
        if cookies_path:
            opts["cookiefile"] = cookies_path
    js_runtimes = _detect_js_runtimes()
    if js_runtimes:
        opts["js_runtimes"] = js_runtimes
    if not _has_ejs():
        # Safety net: fetch the challenge-solver script from GitHub when the yt-dlp-ejs package is missing.
        opts["remote_components"] = ["ejs:github"]
    if os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE"):
        # yt-dlp defaults to certifi; honor explicit system/gateway CA bundles when configured.
        opts["compat_opts"] = ["no-certifi"]
    if YTDLP_PROXY:
        opts["proxy"] = YTDLP_PROXY
    return opts


def get_ytdlp_version() -> Optional[str]:
    try:
        return yt_dlp.version.__version__
    except Exception:
        return None


_GOOGLE_ARTWORK_HOST_RE = re.compile(r"(googleusercontent\.com|ggpht\.com)", re.IGNORECASE)
_GOOGLE_WH_PARAM_RE = re.compile(r"=w\d+-h\d+(?:-[^/?#]*)?", re.IGNORECASE)
_GOOGLE_S_PARAM_RE = re.compile(r"=s\d+(?:-[^/?#]*)?", re.IGNORECASE)
_YTIMG_WIDE_RE = re.compile(r"/(?:maxresdefault|hq720|mqdefault)\.(?:jpg|webp)", re.IGNORECASE)
_YTIMG_LETTERBOX_RE = re.compile(r"/(?:hqdefault|sddefault|default)\.(?:jpg|webp)", re.IGNORECASE)


def _normalize_artwork_url(url: str, size: int = 544) -> str:
    """Force 1:1 square center-crop on Google CDN URLs and normalize scheme."""
    clean = (url or "").strip()
    if not clean:
        return ""
    if clean.startswith("http://"):
        clean = "https://" + clean[7:]
    if _GOOGLE_ARTWORK_HOST_RE.search(clean):
        def _rewrite_wh(match: re.Match[str]) -> str:
            suffix = match.group(0)
            tail = re.sub(r"^=w\d+-h\d+", "", suffix, flags=re.IGNORECASE)
            parts = [p for p in tail.split("-") if p]
            if "c" not in parts:
                parts.insert(0, "c")
            return f"=w{size}-h{size}-" + "-".join(parts)

        if _GOOGLE_WH_PARAM_RE.search(clean):
            clean = _GOOGLE_WH_PARAM_RE.sub(_rewrite_wh, clean, count=1)
        elif _GOOGLE_S_PARAM_RE.search(clean):
            def _rewrite_s(match: re.Match[str]) -> str:
                suffix = match.group(0)
                tail = re.sub(r"^=s\d+", "", suffix, flags=re.IGNORECASE)
                parts = [p for p in tail.split("-") if p]
                if "c" not in parts:
                    parts.insert(0, "c")
                return f"=w{size}-h{size}-" + "-".join(parts)

            clean = _GOOGLE_S_PARAM_RE.sub(_rewrite_s, clean, count=1)
        elif "=" not in clean.rsplit("/", 1)[-1]:
            clean = f"{clean}=w{size}-h{size}-c-l90-rj"
    return clean


def _pick_best_thumbnail(thumbnails: Any, fallback_url: str = "", size: int = 544) -> str:
    """Select the cleanest thumbnail (preferring square Google CDN or letterbox-free 16:9)."""
    candidates: list[tuple[tuple[int, int], str]] = []
    if isinstance(thumbnails, list):
        for idx, item in enumerate(thumbnails):
            if not isinstance(item, dict):
                continue
            raw_url = str(item.get("url") or "").strip()
            if not raw_url:
                continue
            w = int(item.get("width") or 0)
            h = int(item.get("height") or 0)
            area = (w * h) if (w > 0 and h > 0) else (idx + 1)
            if _GOOGLE_ARTWORK_HOST_RE.search(raw_url) or (w > 0 and w == h):
                tier = 3
            elif _YTIMG_WIDE_RE.search(raw_url):
                tier = 2
            elif _YTIMG_LETTERBOX_RE.search(raw_url):
                tier = 0
            else:
                tier = 1
            candidates.append(((tier, area), raw_url))

    if candidates:
        candidates.sort(key=lambda pair: pair[0], reverse=True)
        return _normalize_artwork_url(candidates[0][1], size=size)
    return _normalize_artwork_url(fallback_url, size=size)


def _normalize_entry(entry: dict) -> Optional[Track]:
    video_id: str = entry.get("id", "")
    if not video_id or not is_valid_video_id(video_id):
        return None

    title: str = entry.get("title") or "Unknown"
    uploader: str = (
        entry.get("artist")
        or entry.get("creator")
        or entry.get("uploader")
        or "Unknown Artist"
    )
    duration: Optional[int] = entry.get("duration")
    artwork: str = _pick_best_thumbnail(entry.get("thumbnails"), str(entry.get("thumbnail") or ""))

    return Track(
        id=video_id,
        title=title,
        artist=uploader,
        artwork=artwork,
        duration=int(duration) if duration else None,
        source="youtube",
    )


def _normalize_ytm_track(item: dict, exclude_id: Optional[str] = None) -> Optional[Track]:
    video_id = item.get("videoId")
    if not video_id or not is_valid_video_id(video_id) or (exclude_id and video_id == exclude_id):
        return None
    title = item.get("title") or "Unknown"
    artists_list = item.get("artists") or []
    artist_names = [a.get("name") for a in artists_list if isinstance(a, dict) and a.get("name")]
    artist = ", ".join(artist_names) if artist_names else "Unknown Artist"

    album_info = item.get("album")
    album_name = album_info.get("name") if isinstance(album_info, dict) else None

    duration = item.get("duration_seconds")
    if duration is None:
        dur_str = item.get("duration")
        if dur_str and ":" in str(dur_str):
            parts = str(dur_str).split(":")
            try:
                if len(parts) == 2:
                    duration = int(parts[0]) * 60 + int(parts[1])
                elif len(parts) == 3:
                    duration = int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
            except ValueError:
                duration = None

    artwork = _pick_best_thumbnail(item.get("thumbnails"))

    return Track(
        id=video_id,
        title=title,
        artist=artist,
        artwork=artwork,
        duration=int(duration) if duration else None,
        album=album_name,
        source="youtube",
    )


def search_ytmusic(query: str, limit: int = 10) -> list[Track]:
    """Search YouTube Music songs using ytmusicapi, falling back to music videos if the songs shelf is empty."""
    if not get_ytmusic:
        return []
    try:
        ytm = get_ytmusic()
        tracks: list[Track] = []
        seen: set[str] = set()
        for filt, allowed_types in (("songs", ("song",)), ("videos", ("song", "video"))):
            raw = ytm.search(query, filter=filt) or []
            for item in raw:
                if not isinstance(item, dict) or item.get("resultType") not in allowed_types:
                    continue
                track = _normalize_ytm_track(item)
                if track and track.id not in seen:
                    seen.add(track.id)
                    tracks.append(track)
                if len(tracks) >= limit:
                    return tracks[:limit]
            if tracks:
                break
        return tracks
    except Exception as exc:
        logger.warning("YouTube Music search failed for %r: %s: %s", query, type(exc).__name__, exc)
        return []


_DERIVATIVE_RE = re.compile(
    r"\b(x|vs|mashup|remix|mix|flip|edit|slowed|reverb|lofi|cover|live|acoustic|bootleg|version|extended|bgm|theme)\b",
    re.IGNORECASE,
)

def _query_keyword_tokens(text: str) -> set[str]:
    """Extract significant lowercase keyword tokens from search query or title."""
    words = re.findall(r"[a-z0-9]+", str(text).lower())
    stop_words = {"the", "a", "an", "and", "by", "of", "in", "to", "for", "with", "feat", "ft", "official", "video", "audio"}
    return {w for w in words if len(w) > 1 and w not in stop_words}

def _calculate_token_coverage(query: str, title: str, artist: str = "") -> float:
    """Calculate the ratio of query keywords found in the candidate track title and artist."""
    q_tokens = _query_keyword_tokens(query)
    if not q_tokens:
        return 1.0
    candidate_tokens = _query_keyword_tokens(f"{title} {artist}")
    matched = q_tokens.intersection(candidate_tokens)
    return len(matched) / len(q_tokens)

def search_ytdlp(query: str, limit: int = 10) -> list[Track]:
    """Search the full YouTube catalog via yt-dlp.

    Flat extraction only: no player client, JS runtime or PO token is involved, so there is nothing to gain
    from retrying across clients (the old loop just multiplied latency when the first attempt failed).
    """
    log = _YDLLogger()
    try:
        opts = _base_opts(player_client=[], include_cookies=False)
        opts.update({
            "extract_flat": "in_playlist",
            "playlist_items": f"1-{limit}",
            "logger": log,
        })
        results: list[Track] = []
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"ytsearch{limit}:{query}", download=False)
            for entry in (info or {}).get("entries") or []:
                if not entry:
                    continue
                track = _normalize_entry(entry)
                if track:
                    results.append(track)
        return results
    except Exception as exc:
        logger.warning("yt-dlp search failed for %r: %s", query, _ydl_failure_text(exc, log))
        return []


def search_sync(query: str, limit: int = 10) -> list[Track]:
    """Intelligent hybrid search combining YouTube Music (API 1) and full YouTube yt-dlp (API 2).
    
    Detects crossover queries (e.g. 'Levitating X Woh ladki joh'), mashups, or low-coverage
    results from YouTube Music, seamlessly blending and ranking full YouTube results.
    """
    query_str = (query or "").strip()
    if not query_str:
        return []

    q_lower = query_str.lower()
    has_derivative_marker = (
        bool(_DERIVATIVE_RE.search(query_str))
        or " x " in q_lower
        or " vs " in q_lower
        or " + " in q_lower
    )

    # When a derivative/mashup marker is present, run both catalogs concurrently
    if has_derivative_marker:
        with ThreadPoolExecutor(max_workers=2) as pool:
            ytm_future = pool.submit(search_ytmusic, query_str, limit)
            ytdlp_future = pool.submit(search_ytdlp, query_str, limit)
            ytm_results = ytm_future.result()
            ytdlp_results = ytdlp_future.result()
    else:
        # 1. Primary: YouTube Music API
        ytm_results = search_ytmusic(query_str, limit=limit)

        top_coverage = 0.0
        if ytm_results:
            top_coverage = _calculate_token_coverage(query_str, ytm_results[0].title, ytm_results[0].artist)

        # If YouTube Music matched well, return fast without calling yt-dlp
        needs_api2 = (
            not ytm_results
            or top_coverage < 0.60
            or len(ytm_results) < min(3, limit)
        )

        if not needs_api2 and ytm_results:
            return ytm_results

        # 2. Secondary: Query Full YouTube (yt-dlp) for video/mashup catalog
        ytdlp_results = search_ytdlp(query_str, limit=limit)

    if not ytdlp_results:
        return ytm_results or []
    if not ytm_results:
        return ytdlp_results

    # 3. Hybrid Merge & Relevance Ranking
    seen_ids: set[str] = set()
    scored_candidates: list[tuple[float, Track]] = []

    # Score yt-dlp candidates (full YouTube)
    for track in ytdlp_results:
        if track.id not in seen_ids:
            seen_ids.add(track.id)
            cov = _calculate_token_coverage(query_str, track.title, track.artist)
            # Give boost to yt-dlp when user searched for a mashup/crossover
            boost = 0.35 if has_derivative_marker else 0.0
            scored_candidates.append((cov + boost, track))

    # Score YouTube Music candidates
    for track in ytm_results:
        if track.id not in seen_ids:
            seen_ids.add(track.id)
            cov = _calculate_token_coverage(query_str, track.title, track.artist)
            # Official songs get slight boost for standard searches, but not for mashups
            boost = 0.20 if not has_derivative_marker else -0.10
            scored_candidates.append((cov + boost, track))

    # Sort descending by composite relevance score
    scored_candidates.sort(key=lambda item: item[0], reverse=True)
    return [item[1] for item in scored_candidates[:limit]]


class StreamInfo:
    __slots__ = (
        "url",
        "ext",
        "content_type",
        "title",
        "artist",
        "artwork",
        "duration",
        "headers",
        "probed",
        "probe_detail",
    )

    def __init__(
        self,
        *,
        url: str,
        ext: str,
        content_type: str,
        title: str,
        artist: str,
        artwork: str,
        duration: Optional[int],
        headers: Optional[dict[str, str]] = None,
        probed: bool = False,
        probe_detail: str = "",
    ) -> None:
        self.url = url
        self.ext = ext
        self.content_type = content_type
        self.title = title
        self.artist = artist
        self.artwork = artwork
        self.duration = duration
        self.headers = dict(headers) if headers else {}
        self.probed = probed
        self.probe_detail = probe_detail


_EXT_TO_CONTENT_TYPE: dict[str, str] = {
    "m4a": "audio/mp4",
    "mp4": "video/mp4",
    "webm": "audio/webm",
    "ogg": "audio/ogg",
    "opus": "audio/ogg; codecs=opus",
    "mp3": "audio/mpeg",
    "aac": "audio/aac",
}


def _run_mirror_race(instances: list[str], fetch_one: Any) -> tuple[Optional[StreamInfo], Optional[str]]:
    """Query public API mirrors concurrently when multiple instances are configured."""
    if not instances:
        return None, "no instances configured"
    if len(instances) == 1:
        return fetch_one(instances[0])
    errs: list[str] = []
    pool = ThreadPoolExecutor(max_workers=len(instances))
    try:
        futures = [pool.submit(fetch_one, inst) for inst in instances]
        for fut in as_completed(futures):
            info, err = fut.result()
            if info is not None:
                return info, None
            if err:
                errs.append(err)
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return None, "; ".join(errs)


def _mirror_error_detail(res: httpx.Response) -> str:
    try:
        payload = res.json()
        if isinstance(payload, dict):
            msg = payload.get("error") or payload.get("message")
            if msg:
                return f"HTTP {res.status_code} ({str(msg)[:120]})"
    except Exception:
        pass
    return f"HTTP {res.status_code}"


_DEFAULT_INVIDIOUS_INSTANCES = [
    "https://yt.chocolatemoo53.com",
    "https://inv.tux.pizza",
]
INVIDIOUS_INSTANCES: list[str] = [
    u.strip().rstrip("/")
    for u in os.environ.get("INVIDIOUS_INSTANCES", "").split(",")
    if u.strip()
] or list(_DEFAULT_INVIDIOUS_INSTANCES)


def _resolve_invidious_sync(video_id: str) -> tuple[Optional[StreamInfo], Optional[str]]:
    client_kwargs: dict[str, Any] = {"timeout": 2.5, "follow_redirects": True}
    if YTDLP_PROXY:
        client_kwargs["proxy"] = YTDLP_PROXY

    def _one(inst: str) -> tuple[Optional[StreamInfo], Optional[str]]:
        try:
            with httpx.Client(**client_kwargs) as client:
                res = client.get(f"{inst}/api/v1/videos/{video_id}", headers={"User-Agent": _UPSTREAM_UA})
                if res.status_code != 200:
                    return None, f"{inst}: {_mirror_error_detail(res)}"
                data = res.json()
                if isinstance(data, dict) and data.get("error"):
                    return None, f"{inst}: {str(data['error'])[:120]}"
                formats = (data.get("adaptiveFormats") or []) + (data.get("formatStreams") or [])
                audio = [f for f in formats if "audio" in f.get("type", "").lower() and f.get("url")]
                if not audio:
                    return None, f"{inst}: no audio stream"
                m4a_audio = [a for a in audio if "mp4" in a.get("type", "").lower() or "m4a" in a.get("type", "").lower()]
                best = max(m4a_audio or audio, key=lambda a: int(a.get("bitrate") or 0))
                stream_url = str(best["url"])
                if not stream_url.startswith(("http://", "https://")):
                    stream_url = urljoin(inst + "/", stream_url)
                ext = "m4a" if "mp4" in best.get("type", "").lower() else "webm"
                content_type = _EXT_TO_CONTENT_TYPE.get(ext, "audio/mp4")
                title = data.get("title") or "Unknown"
                artist = data.get("author") or "Unknown Artist"
                artwork = _pick_best_thumbnail(data.get("videoThumbnails"))
                duration = data.get("lengthSeconds")
                return (StreamInfo(
                    url=stream_url,
                    ext=ext,
                    content_type=content_type,
                    title=title,
                    artist=artist,
                    artwork=artwork,
                    duration=int(duration) if duration else None,
                ), None)
        except Exception as e:
            return None, f"{inst}: {e}"

    return _run_mirror_race(INVIDIOUS_INSTANCES, _one)


_DEFAULT_PIPED_INSTANCES = [
    "https://pipedapi.kavin.rocks",
    "https://pipedapi.adminforge.de",
    "https://api.piped.private.coffee",
]
PIPED_INSTANCES: list[str] = [
    u.strip().rstrip("/")
    for u in os.environ.get("PIPED_INSTANCES", "").split(",")
    if u.strip()
] or list(_DEFAULT_PIPED_INSTANCES)


def _resolve_piped_sync(video_id: str) -> tuple[Optional[StreamInfo], Optional[str]]:
    client_kwargs: dict[str, Any] = {"timeout": 2.5, "follow_redirects": True}
    if YTDLP_PROXY:
        client_kwargs["proxy"] = YTDLP_PROXY

    def _one(inst: str) -> tuple[Optional[StreamInfo], Optional[str]]:
        try:
            with httpx.Client(**client_kwargs) as client:
                res = client.get(f"{inst}/streams/{video_id}", headers={"User-Agent": _UPSTREAM_UA})
                if res.status_code != 200:
                    return None, f"{inst}: {_mirror_error_detail(res)}"
                data = res.json()
                if isinstance(data, dict) and data.get("error"):
                    return None, f"{inst}: {str(data['error'])[:120]}"
                streams = [s for s in (data.get("audioStreams") or []) if isinstance(s, dict) and s.get("url")]
                if not streams:
                    return None, f"{inst}: no audio stream"
                m4a_streams = [s for s in streams if "mp4" in str(s.get("mimeType", "")).lower() or "m4a" in str(s.get("format", "")).lower()]
                best = max(m4a_streams or streams, key=lambda s: int(s.get("bitrate") or 0))
                stream_url = str(best["url"])
                if not stream_url.startswith(("http://", "https://")):
                    stream_url = urljoin(inst + "/", stream_url)
                mime = str(best.get("mimeType") or "").lower()
                ext = "m4a" if ("mp4" in mime or "m4a" in str(best.get("format") or "").lower()) else "webm"
                content_type = _EXT_TO_CONTENT_TYPE.get(ext, "audio/mp4")
                duration = data.get("duration")
                return (StreamInfo(
                    url=stream_url,
                    ext=ext,
                    content_type=content_type,
                    title=data.get("title") or "Unknown",
                    artist=data.get("uploader") or "Unknown Artist",
                    artwork=_normalize_artwork_url(data.get("thumbnailUrl") or ""),
                    duration=int(duration) if duration else None,
                ), None)
        except Exception as e:
            return None, f"{inst}: {e}"

    return _run_mirror_race(PIPED_INSTANCES, _one)


_INNERTUBE_CLIENTS = [
    {
        "clientName": "IOS",
        "clientVersion": "20.10.4",
        "deviceMake": "Apple",
        "deviceModel": "iPhone16,2",
        "osName": "iPhone",
        "osVersion": "18.3.2.22D82",
        "hl": "en",
        "gl": "US",
        "ua": "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    },
    {
        "clientName": "ANDROID_VR",
        "clientVersion": "1.61.48",
        "deviceMake": "Oculus",
        "deviceModel": "Quest 3",
        "osName": "Android",
        "osVersion": "12L",
        "androidSdkVersion": 32,
        "hl": "en",
        "gl": "US",
        "ua": "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    },
]

_VISITOR_DATA_TTL = 30 * 60
_visitor_data_lock = threading.Lock()
_visitor_data_cached: tuple[str, float] = ("", 0.0)


def _get_youtube_visitor_data() -> str:
    global _visitor_data_cached
    now = time.monotonic()
    with _visitor_data_lock:
        val, exp = _visitor_data_cached
        if val and now < exp:
            return val
    try:
        client_kwargs: dict[str, Any] = {"timeout": 1.2, "follow_redirects": True}
        if YTDLP_PROXY:
            client_kwargs["proxy"] = YTDLP_PROXY
        with httpx.Client(**client_kwargs) as client:
            res = client.get("https://www.youtube.com/sw.js_data", headers={"User-Agent": _UPSTREAM_UA})
            if res.status_code == 200:
                m = re.search(r'"(Cg[A-Za-z0-9%_-]{10,})"', res.text)
                if m:
                    vd = m.group(1)
                    with _visitor_data_lock:
                        _visitor_data_cached = (vd, time.monotonic() + _VISITOR_DATA_TTL)
                    return vd
    except Exception:
        pass
    return ""


def _resolve_innertube_sync(video_id: str) -> tuple[Optional[StreamInfo], Optional[str]]:
    errs = []
    visitor_data = _get_youtube_visitor_data()
    client_kwargs: dict[str, Any] = {"timeout": 2.5, "follow_redirects": True}
    if YTDLP_PROXY:
        client_kwargs["proxy"] = YTDLP_PROXY
    with httpx.Client(**client_kwargs) as client:
        for cfg in _INNERTUBE_CLIENTS:
            try:
                client_ctx = {k: v for k, v in cfg.items() if k != "ua"}
                if visitor_data:
                    client_ctx["visitorData"] = visitor_data
                payload = {
                    "videoId": video_id,
                    "context": {"client": client_ctx},
                    "contentCheckOk": True,
                    "racyCheckOk": True,
                }
                res = client.post(
                    "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                    json=payload,
                    headers={
                        "User-Agent": cfg["ua"],
                        "Content-Type": "application/json",
                        "Origin": "https://www.youtube.com",
                    },
                )
                if res.status_code != 200:
                    errs.append(f"{cfg['clientName']}: HTTP {res.status_code}")
                    continue
                data = res.json()
                ps = data.get("playabilityStatus") or {}
                status = ps.get("status")
                if status != "OK":
                    reason = str(ps.get("reason") or "").strip()
                    errs.append(f"{cfg['clientName']}: {status}" + (f" ({reason})" if reason else ""))
                    continue
                streaming = data.get("streamingData") or {}
                adaptive = streaming.get("adaptiveFormats") or []
                audio_fmts = [
                    f for f in adaptive
                    if isinstance(f, dict) and f.get("url") and str(f.get("mimeType", "")).startswith("audio/")
                ]
                if not audio_fmts:
                    errs.append(f"{cfg['clientName']}: no direct audio url")
                    continue
                m4a_fmts = [f for f in audio_fmts if "audio/mp4" in str(f.get("mimeType", "")).lower()]
                best = max(m4a_fmts or audio_fmts, key=lambda f: int(f.get("bitrate") or 0))
                # Probe 2 bytes so 403 PO-token-gated or HTML GVS links fail fast instead of getting cached
                probed_ok = False
                probe_detail = ""
                try:
                    probe = client.get(
                        best["url"],
                        headers={"User-Agent": cfg["ua"], "Range": "bytes=0-1"},
                    )
                    if probe.status_code not in (200, 206):
                        errs.append(f"{cfg['clientName']}: stream HTTP {probe.status_code}")
                        continue
                    probe_headers = getattr(probe, "headers", None)
                    if probe_headers is not None:
                        ctype = (probe_headers.get("content-type") or "").lower()
                        if ctype.startswith(("text/", "application/json", "application/vnd.apple", "application/x-mpegurl", "application/dash")):
                            errs.append(f"{cfg['clientName']}: non-audio content-type {ctype!r}")
                            continue
                        probe_content = getattr(probe, "content", b"")
                        if not probe_content:
                            errs.append(f"{cfg['clientName']}: empty body")
                            continue
                        probed_ok = True
                        probe_detail = f"HTTP {probe.status_code} {ctype or 'unknown-type'}"
                except Exception as probe_exc:
                    errs.append(f"{cfg['clientName']}: stream probe {probe_exc}")
                    continue
                mime = str(best.get("mimeType") or "").lower()
                ext = "m4a" if "mp4" in mime else "webm"
                content_type = _EXT_TO_CONTENT_TYPE.get(ext, "audio/mp4")
                vd = data.get("videoDetails") or {}
                thumbs = (vd.get("thumbnail") or {}).get("thumbnails") or []
                artwork = _pick_best_thumbnail(thumbs)
                dur_raw = vd.get("lengthSeconds")
                return (StreamInfo(
                    url=best["url"],
                    ext=ext,
                    content_type=content_type,
                    title=vd.get("title") or "Unknown",
                    artist=vd.get("author") or "Unknown Artist",
                    artwork=artwork,
                    duration=int(dur_raw) if dur_raw and str(dur_raw).isdigit() else None,
                    headers={"User-Agent": cfg["ua"]},
                    probed=probed_ok and PROBE_ENABLED,
                    probe_detail=probe_detail,
                ), None)
            except Exception as e:
                errs.append(f"{cfg['clientName']}: {e}")
    return (None, "; ".join(errs))


def _ydl_failure_text(exc: BaseException, log: Optional["_YDLLogger"] = None) -> str:
    """Readable failure text: the exception plus the yt-dlp warnings that explain it."""
    base = _ANSI_RE.sub("", str(exc)).strip().replace("\n", " ")
    seen: set[str] = set()
    extra: list[str] = []
    if log is not None:
        for line in log.lines:
            clean = line.replace("\n", " ").strip()
            # Skip retry chatter and anything that repeats the headline (yt-dlp prefixes it with "ERROR: ")
            # or an earlier warning.
            if not clean or "Retrying (" in clean or clean[:70] in base or clean[:70] in seen:
                continue
            seen.add(clean[:70])
            extra.append(clean)
    text = base[:300]
    if extra:
        text += " | " + " | ".join(item[:240] for item in extra[-3:])
    return text


def _is_progressive_http(fmt: dict) -> bool:
    """True for a plain byte-range-able HTTP(S) media URL (not HLS/DASH manifests, fragments or SABR)."""
    url = str(fmt.get("url") or "")
    if not url or fmt.get("fragments"):
        return False
    proto = str(fmt.get("protocol") or "").lower()
    if proto and proto not in ("https", "http"):
        return False
    return ".m3u8" not in url and "/manifest/" not in url


def _build_ytdlp_stream_info(fmt: dict, info: dict, *, probed: bool = False, probe_detail: str = "") -> StreamInfo:
    stream_url: str = fmt.get("url") or ""
    ext: str = fmt.get("ext") or info.get("ext") or "m4a"
    content_type: str = _EXT_TO_CONTENT_TYPE.get(ext, "audio/mp4")
    title: str = info.get("title") or "Unknown"
    artist: str = info.get("artist") or info.get("creator") or info.get("uploader") or "Unknown Artist"
    artwork: str = _pick_best_thumbnail(info.get("thumbnails"), str(info.get("thumbnail") or ""))
    duration: Optional[int] = info.get("duration")

    raw_headers = fmt.get("http_headers") or info.get("http_headers") or {}
    clean_headers = {str(k): str(v) for k, v in raw_headers.items() if k and v} if isinstance(raw_headers, dict) else {}

    return StreamInfo(
        url=stream_url,
        ext=ext,
        content_type=content_type,
        title=title,
        artist=artist,
        artwork=artwork,
        duration=int(duration) if duration else None,
        headers=clean_headers,
        probed=probed,
        probe_detail=probe_detail,
    )


def _extract_ytdlp_stream(video_id: str, client_list: Optional[list[str]], *, include_cookies: bool) -> StreamInfo:
    url = f"https://www.youtube.com/watch?v={video_id}"
    log = _YDLLogger()
    opts = _base_opts(player_client=client_list, include_cookies=include_cookies)
    opts["format"] = YTDLP_FORMAT
    opts["logger"] = log

    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as exc:
        raise RuntimeError(_ydl_failure_text(exc, log)) from exc

    if not info:
        raise RuntimeError("yt-dlp returned no info" + (" | " + " | ".join(log.lines[-3:]) if log.lines else ""))

    requested_formats = info.get("requested_formats") or []
    primary = requested_formats[0] if requested_formats else info

    all_audio = [
        f for f in (info.get("formats") or [])
        if isinstance(f, dict) and f.get("vcodec") == "none" and _is_progressive_http(f)
    ]

    def _is_m4a(f: dict) -> bool:
        return f.get("ext") == "m4a" or str(f.get("acodec") or "").startswith("mp4a")

    def _fmt_bitrate(f: dict) -> float:
        try:
            return float(f.get("tbr") or f.get("abr") or 0)
        except (TypeError, ValueError):
            return 0.0

    candidates: list[dict] = []
    seen_urls: set[str] = set()
    if _is_progressive_http(primary) and primary.get("url"):
        candidates.append(primary)
        seen_urls.add(str(primary["url"]))

    if all_audio:
        m4a_sorted = sorted((f for f in all_audio if _is_m4a(f)), key=_fmt_bitrate, reverse=True)
        other_sorted = sorted((f for f in all_audio if not _is_m4a(f)), key=_fmt_bitrate, reverse=True)
        # Prefer >= 64kbps m4a, then non-m4a (e.g. opus/webm), then ultralow m4a (e.g. itag 139)
        ordered = (
            [f for f in m4a_sorted if _fmt_bitrate(f) >= 64]
            + other_sorted
            + [f for f in m4a_sorted if _fmt_bitrate(f) < 64]
        )
        for f in ordered:
            u = str(f.get("url") or "")
            if u and u not in seen_urls:
                candidates.append(f)
                seen_urls.add(u)

    if not candidates:
        raise RuntimeError(
            "yt-dlp found no progressive HTTPS audio format (only HLS/DASH/SABR or none)"
            + (" | " + " | ".join(item[:240] for item in log.lines[-3:]) if log.lines else "")
        )

    if not PROBE_ENABLED:
        return _build_ytdlp_stream_info(candidates[0], info)

    last_why = "unknown"
    for cand in candidates[:3]:
        stream_info = _build_ytdlp_stream_info(cand, info)
        ok, why = _probe_stream(stream_info)
        if ok:
            stream_info.probed = True
            stream_info.probe_detail = why
            return stream_info
        last_why = why
    raise RuntimeError(f"stream rejected by upstream ({last_why})")


def _has_cookies_or_pot() -> bool:
    return bool(_resolve_cookies_path() or _has_pot_provider())


def _is_stream_ready() -> bool:
    return bool(STREAM_BACKEND_URL or _has_cookies_or_pot() or YTDLP_PROXY or not os.environ.get("VERCEL"))


def _probe_stream(info: StreamInfo) -> tuple[bool, str]:
    """Verify a resolved URL really serves audio (2-byte ranged GET, same headers/proxy as the byte proxy).

    Without this a resolver can "succeed" with a URL that googlevideo rejects (403 for a missing PO token,
    IP/UA mismatch, expired signature). The old chain returned the first URL it got, cached it for 55 minutes
    and never reached the working fallbacks.
    """
    if not PROBE_ENABLED:
        return True, "probe disabled"
    headers = _build_upstream_headers(info, range_header="bytes=0-1")
    try:
        with httpx.Client(
            timeout=httpx.Timeout(6.0, connect=4.0),
            follow_redirects=True,
            proxy=YTDLP_PROXY or None,  # googlevideo URLs are bound to the IP that resolved them
        ) as client:
            with client.stream("GET", info.url, headers=headers) as res:
                if res.status_code not in (200, 206):
                    return False, f"HTTP {res.status_code}"
                ctype = (res.headers.get("content-type") or "").lower()
                if ctype.startswith(("text/", "application/json", "application/vnd.apple", "application/x-mpegurl", "application/dash")):
                    return False, f"non-audio content-type {ctype!r}"
                first = next(res.iter_bytes(2), b"")
                if not first:
                    return False, "empty body"
                return True, f"HTTP {res.status_code} {ctype or 'unknown-type'}"
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"


def _try_resolver(label: str, fn: Any, *args: Any) -> tuple[Optional[StreamInfo], Optional[str]]:
    """Run one resolver and probe its result. Returns (info, None) on success or (None, error text)."""
    try:
        info, err = fn(*args)
    except Exception as exc:
        return None, f"{label}: {type(exc).__name__}: {exc}"
    if info is None:
        return None, f"{label}: {err or 'no result'}"
    if info.probed:
        logger.info("resolved via %s (%s)", label, info.probe_detail or "probed")
        return info, None
    ok, why = _probe_stream(info)
    if not ok:
        return None, f"{label}: stream rejected by upstream ({why})"
    info.probed = True
    info.probe_detail = why
    logger.info("resolved via %s (%s)", label, why)
    return info, None


def _run_resolvers(jobs: list[tuple[str, Any, tuple]], errors: list[str], parallel: bool = False) -> Optional[StreamInfo]:
    if parallel and len(jobs) > 1:
        pool = ThreadPoolExecutor(max_workers=len(jobs))
        try:
            futures = [pool.submit(_try_resolver, label, fn, *args) for label, fn, args in jobs]
            for fut in as_completed(futures):
                info, err = fut.result()
                if info:
                    return info
                errors.append(str(err))
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
        return None
    for label, fn, args in jobs:
        info, err = _try_resolver(label, fn, *args)
        if info:
            return info
        errors.append(str(err))
    return None


def _client_label(client_list: Optional[list[str]], use_cookies: bool) -> str:
    return f"yt-dlp[{','.join(client_list) if client_list else 'default'}{'+cookies' if use_cookies else ''}]"


def _extract_and_probe_ytdlp(
    video_id: str,
    client_list: Optional[list[str]],
    use_cookies: bool,
) -> tuple[Optional[StreamInfo], Optional[str]]:
    try:
        info = _extract_ytdlp_stream(video_id, client_list, include_cookies=use_cookies)
        return info, None
    except Exception as exc:
        return None, str(exc)


def _ytdlp_attempts(cookies: bool) -> list[tuple[Optional[list[str]], bool]]:
    attempts: list[tuple[Optional[list[str]], bool]] = [(c, cookies) for c in _client_plan(_has_pot_provider(), has_cookies=cookies)]
    if cookies:
        # Stale or burned cookies can make things worse than anonymous access: always keep a cookie-less retry.
        attempts.append((None, False))
    return attempts


def _run_ytdlp_attempts(
    video_id: str,
    attempts: list[tuple[Optional[list[str]], bool]],
    errors: list[str],
    deadline: float,
) -> Optional[StreamInfo]:
    for client_list, use_cookies in attempts:
        label = _client_label(client_list, use_cookies)
        if time.monotonic() > deadline:
            errors.append(f"{label}: skipped, resolve time budget exhausted")
            break
        info, err = _try_resolver(label, _extract_and_probe_ytdlp, video_id, client_list, use_cookies)
        if info:
            return info
        errors.append(str(err))
    return None


def _ytdlp_chain(
    video_id: str,
    errors: list[str],
    deadline: float,
    *,
    single_attempt: bool = False,
) -> Optional[StreamInfo]:
    """Try yt-dlp with the client plan; every candidate URL must pass the upstream probe."""
    cookies = bool(_resolve_cookies_path())
    attempts = [(None, False)] if single_attempt else _ytdlp_attempts(cookies)
    return _run_ytdlp_attempts(video_id, attempts, errors, deadline)


_PERMANENT_UNAVAILABLE_RE = re.compile(
    r"Private video|This video has been removed|members-only|copyright|Video unavailable|This video is not available|UNPLAYABLE",
    re.I,
)


def _is_definitive_unavailable(err_text: str) -> bool:
    return bool(_PERMANENT_UNAVAILABLE_RE.search(err_text)) and "country" not in err_text.lower()


class ResolveError(RuntimeError):
    """RuntimeError subclass carrying the primary machine-readable failure code from core resolvers."""

    def __init__(self, message: str, failure_code: str = "") -> None:
        super().__init__(message)
        self.failure_code = failure_code


def resolve_sync(video_id: str) -> StreamInfo:
    if not is_valid_video_id(video_id):
        raise ValueError(f"Invalid video ID: {video_id!r}")

    core_errors: list[str] = []
    mirror_errors: list[str] = []
    deadline = time.monotonic() + RESOLVE_BUDGET_SECONDS
    is_vercel_unauthed = bool(os.environ.get("VERCEL")) and not _has_cookies_or_pot() and not YTDLP_PROXY
    innertube_job = ("innertube", _resolve_innertube_sync, (video_id,))
    piped_job = ("piped", _resolve_piped_sync, (video_id,))
    invidious_job = ("invidious", _resolve_invidious_sync, (video_id,))

    if is_vercel_unauthed:
        # Unauthenticated serverless: fast InnerTube first, then yt-dlp + public mirrors in parallel.
        info = _run_resolvers([innertube_job], core_errors)
        if info:
            return info
        ytdlp_job = ("yt-dlp[default]", _extract_and_probe_ytdlp, (video_id, None, False))
        mixed_errors: list[str] = []
        info = _run_resolvers([ytdlp_job, piped_job, invidious_job], mixed_errors, parallel=True)
        for err in mixed_errors:
            if err.startswith(("piped:", "invidious:")):
                mirror_errors.append(err)
            else:
                core_errors.append(err)
        if info:
            return info
    else:
        # Dedicated host: start yt-dlp primary and hedge InnerTube concurrently if primary takes > RESOLVE_HEDGE_SECONDS.
        cookies = bool(_resolve_cookies_path())
        attempts = _ytdlp_attempts(cookies)
        first_client, first_cookies = attempts[0]
        first_label = _client_label(first_client, first_cookies)
        primary_err = ""
        innertube_err = ""

        pool = ThreadPoolExecutor(max_workers=2)
        try:
            yt_fut = pool.submit(_try_resolver, first_label, _extract_and_probe_ytdlp, video_id, first_client, first_cookies)
            hedge_delay = max(0.0, RESOLVE_HEDGE_SECONDS)
            done, _ = wait_futures([yt_fut], timeout=hedge_delay, return_when=FIRST_COMPLETED)
            if yt_fut in done:
                info, err = yt_fut.result()
                if info:
                    return info
                primary_err = str(err)
                core_errors.append(primary_err)
                if time.monotonic() <= deadline:
                    info = _run_resolvers([innertube_job], core_errors)
                    if info:
                        return info
                    innertube_err = core_errors[-1]
            else:
                in_fut = pool.submit(_try_resolver, "innertube", _resolve_innertube_sync, video_id)
                for fut in as_completed([yt_fut, in_fut]):
                    info, err = fut.result()
                    if info:
                        return info
                    err_str = str(err)
                    core_errors.append(err_str)
                    if fut is yt_fut:
                        primary_err = err_str
                    else:
                        innertube_err = err_str
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

        skip_extra_ytdlp = (
            not cookies
            and first_client is None
            and _is_definitive_unavailable(primary_err)
            and _is_definitive_unavailable(innertube_err)
        )
        if not skip_extra_ytdlp and len(attempts) > 1:
            info = _run_ytdlp_attempts(video_id, attempts[1:], core_errors, deadline)
            if info:
                return info

        if time.monotonic() <= deadline:
            info = _run_resolvers([piped_job, invidious_job], mirror_errors, parallel=True)
            if info:
                return info

    all_errors = core_errors + mirror_errors
    code = _failure_code(" ; ".join(core_errors), "") or _failure_code(" ; ".join(all_errors), "")
    raise ResolveError(
        f"Could not resolve YouTube stream URL for {video_id}: " + " ; ".join(e[:420] for e in all_errors),
        failure_code=code,
    )


# ---------------------------------------------------------------------------
# Diagnostics (health problems + per-stage self test)
# ---------------------------------------------------------------------------

def _plugin_version() -> Optional[str]:
    try:
        return importlib.metadata.version("bgutil-ytdlp-pot-provider")
    except Exception:
        return None


def _pot_provider_url() -> str:
    return (
        os.environ.get("YTDLP_POT_PROVIDER_URL")
        or os.environ.get("BGUTIL_POT_URL")
        or YTDLP_POT_PROVIDER_URL
        or ""
    ).strip().rstrip("/")


def _pot_provider_ping(timeout: float = 2.0) -> tuple[Optional[bool], str]:
    url = _pot_provider_url()
    if not url:
        return None, "not configured"
    try:
        res = httpx.get(f"{url}/ping", timeout=timeout)
        if res.status_code != 200:
            return False, f"HTTP {res.status_code}"
        try:
            data = res.json()
        except Exception:
            data = {}
        return True, str((data or {}).get("version") or "ok")
    except Exception as exc:
        return False, f"{type(exc).__name__}: {exc}"


def _config_problems(deep: bool = False) -> list[str]:
    """Human-readable misconfigurations that make YouTube streaming fail. ``deep`` also pings the POT provider."""
    problems: list[str] = []
    rt = js_runtime_status()
    if not rt["selected"]:
        problems.append(
            "No supported JavaScript runtime: yt-dlp needs deno>=2.3 (or node>=22) to solve YouTube's "
            "signature/n challenges. Streams will be throttled, 403 or missing."
        )
    problems.extend(str(n) for n in rt["notes"] if "unusable" in str(n))
    if not rt["ejs_installed"]:
        problems.append("yt-dlp-ejs is not installed (install yt-dlp[default]); yt-dlp has no challenge solver.")
    if _pot_provider_url() and _plugin_version() is None:
        problems.append("A POT provider URL is set but the bgutil-ytdlp-pot-provider plugin is not installed.")
    if deep:
        ok, detail = _pot_provider_ping()
        if ok is False:
            problems.append(f"POT provider at {_pot_provider_url()} is unreachable: {detail}")
        elif ok and _plugin_version() and detail not in ("ok", _plugin_version()):
            problems.append(
                f"POT provider server is {detail} but the yt-dlp plugin is {_plugin_version()}; pin both to the same version."
            )
    if STREAM_BACKEND_URL and os.environ.get("DTUNES_STREAM_HOST") == "1":
        problems.append("STREAM_BACKEND_URL is set on the stream host itself: /stream and /resolve would redirect to themselves.")
    return problems


def _environment_report() -> dict[str, Any]:
    pot_ok, pot_detail = _pot_provider_ping()
    return {
        "yt_dlp": get_ytdlp_version(),
        "ytmusicapi": bool(get_ytmusic),
        "js_runtime": js_runtime_status(),
        "cookies_configured": bool(_resolve_cookies_path()),
        "pot_plugin_version": _plugin_version(),
        "pot_provider": {"configured": _has_pot_provider(), "reachable": pot_ok, "detail": pot_detail},
        "proxy_configured": bool(YTDLP_PROXY),
        "stream_backend_redirect": STREAM_BACKEND_URL or None,
        "client_plan": ["default" if not c else ",".join(c) for c in _client_plan(_has_pot_provider())],
        "range_cap_bytes": STREAM_RANGE_MAX_BYTES,
        "probe_enabled": PROBE_ENABLED,
        "problems": _config_problems(),
    }


_HINT_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"confirm you.?re not a bot|sign in to confirm|HTTP Error 429|too many requests|SignInConfirmNotBotException", re.I),
     "YouTube is bot-blocking this server's IP. Add cookies (YTDLP_COOKIES_B64) and/or route yt-dlp through a "
     "residential proxy (YTDLP_PROXY)."),
    (re.compile(r"n challenge|challenge solving failed|signature solving failed|yt-dlp-ejs", re.I),
     "JavaScript challenge solving failed: check js_runtime / ejs_installed in the environment block "
     "(needs yt-dlp[default] and deno>=2.3 or node>=22)."),
    (re.compile(r"PO Token|po_token", re.I),
     "A client needs a GVS PO token: check that the bgutil POT provider is running, reachable and version-matched."),
    (re.compile(r"Video unavailable|This video is not available|Private video|members-only|confirm your age|age[- ]restricted|age[- ]gated|inappropriate for some users|UNPLAYABLE", re.I),
     "The video itself may be unavailable, private, region-locked or age-restricted (age-restricted needs cookies)."),
    (re.compile(r"stream rejected by upstream \(HTTP 40[13]\)|Upstream returned HTTP 40[13]", re.I),
     "googlevideo rejected the resolved URL (403): PO token missing/invalid, IP mismatch with the resolver (proxy?) "
     "or a stale client."),
    (re.compile(r"Requested format is not available|no progressive HTTPS", re.I),
     "The video has no progressive HTTPS audio for these clients (HLS/SABR only): update yt-dlp."),
    (re.compile(r"Name or service not known|Temporary failure in name resolution|timed out|Connection refused|Network is unreachable", re.I),
     "This server cannot reach YouTube/googlevideo at all (DNS or outbound network): check the host's DNS, firewall and proxy."),
]


# Machine-readable twin of _HINT_RULES (same order): lets /stream and /resolve say *why* they failed.
_FAILURE_CODES: list[str] = [
    "youtube_blocked",
    "js_challenge_failed",
    "po_token_required",
    "video_unavailable",
    "upstream_rejected",
    "no_audio_format",
    "network_unreachable",
]
assert len(_FAILURE_CODES) == len(_HINT_RULES)


def _failure_code(message: str, default: str) -> str:
    for (pattern, _hint), code in zip(_HINT_RULES, _FAILURE_CODES):
        if pattern.search(message or ""):
            return code
    return default


def diagnose_sync(video_id: str) -> dict[str, Any]:
    """Run every resolver independently (no short-circuit) and report exactly which stage fails and why."""
    if not is_valid_video_id(video_id):
        raise ValueError(f"Invalid video ID: {video_id!r}")
    steps: list[dict[str, Any]] = []

    def unwrap(result: tuple[Optional[StreamInfo], Optional[str]]) -> StreamInfo:
        info, err = result
        if info is None:
            raise RuntimeError(err or "no result")
        return info

    def run(label: str, fn: Any) -> None:
        t0 = time.monotonic()
        entry: dict[str, Any] = {"step": label, "ok": False}
        try:
            info = fn()
            if info.probed:
                ok, why = True, (info.probe_detail or "probed")
            else:
                ok, why = _probe_stream(info)
            entry.update(
                ok=ok,
                probe=why,
                host=urlparse(info.url).hostname or "?",
                ext=info.ext,
                content_type=info.content_type,
                duration=info.duration,
            )
            if not ok:
                entry["error"] = f"stream rejected by upstream ({why})"
        except Exception as exc:
            entry["error"] = f"{type(exc).__name__}: {exc}"[:900]
        entry["ms"] = int((time.monotonic() - t0) * 1000)
        steps.append(entry)

    cookies = bool(_resolve_cookies_path())
    for client_list in _client_plan(_has_pot_provider(), has_cookies=cookies):
        run(_client_label(client_list, cookies),
            lambda cl=client_list: _extract_ytdlp_stream(video_id, cl, include_cookies=cookies))
    if cookies:
        run(_client_label(None, False), lambda: _extract_ytdlp_stream(video_id, None, include_cookies=False))
    run("innertube", lambda: unwrap(_resolve_innertube_sync(video_id)))
    run("piped", lambda: unwrap(_resolve_piped_sync(video_id)))
    run("invidious", lambda: unwrap(_resolve_invidious_sync(video_id)))

    working = [s["step"] for s in steps if s["ok"]]
    hints: list[str] = []
    if not working:
        core_blob = " ".join(
            str(s.get("error", "")) for s in steps if s.get("step") not in ("piped", "invidious")
        )
        all_blob = " ".join(str(s.get("error", "")) for s in steps)
        for (pattern, hint), code in zip(_HINT_RULES, _FAILURE_CODES):
            # Shared Piped/Invidious mirrors can hit their own bot blocks or timeouts even when core resolvers reached YouTube.
            target = core_blob if (code in ("network_unreachable", "youtube_blocked") and core_blob) else all_blob
            if pattern.search(target) and hint not in hints:
                hints.append(hint)
    return {
        "video_id": video_id,
        "environment": _environment_report(),
        "steps": steps,
        "working": working,
        "verdict": (
            f"OK: first working resolver is {working[0]}" if working
            else "FAILED: no resolver produced a playable stream"
        ),
        "hints": hints,
    }


# ---------------------------------------------------------------------------
# Router & Endpoints
# ---------------------------------------------------------------------------

router = APIRouter()

def _effective_stream_backend_url() -> str:
    if os.environ.get("DTUNES_STREAM_HOST") == "1":
        return ""
    return STREAM_BACKEND_URL


@router.get("/health", response_model=HealthResponse)
async def health(deep: bool = False) -> HealthResponse:
    """Liveness + configuration report. ``?deep=1`` also pings the PO-token provider."""
    v = get_ytdlp_version()
    rt = js_runtime_status()
    problems = await asyncio.to_thread(_config_problems, deep)
    return HealthResponse(
        status="ok" if v else "degraded",
        ytdlp_version=v,
        ytdlp_available=bool(v),
        stream_base_url=_effective_stream_backend_url() or None,
        stream_ready=_is_stream_ready(),
        cookies_configured=bool(_resolve_cookies_path()),
        pot_configured=_has_pot_provider(),
        js_runtime=rt["detail"] if rt["selected"] else None,
        ejs_installed=bool(rt["ejs_installed"]),
        problems=problems,
    )


@router.get("/config")
async def stream_config() -> JSONResponse:
    ready = _is_stream_ready()
    body: dict[str, Any] = {
        "stream_base_url": _effective_stream_backend_url() or None,
        "stream_ready": ready,
    }
    if not ready:
        body["hint"] = (
            "This serverless deployment has no streaming backend. Set STREAM_BACKEND_URL to your dedicated "
            "stream host in the hosting provider's environment variables and redeploy (or configure cookies/proxy). "
            "This is a configuration gap: YouTube has not necessarily blocked anything yet."
        )
    return JSONResponse(content=body, headers={"Cache-Control": "no-store"})


@router.get("/search", response_model=SearchResponse)
async def search(q: str = "", limit: int = 10) -> SearchResponse:
    q_str = q.strip()
    if not q_str:
        raise HTTPException(status_code=400, detail={"error": "Query parameter 'q' is required", "code": "missing_query"})
    if len(q_str) > 200:
        raise HTTPException(status_code=400, detail={"error": "Query exceeds 200 characters", "code": "query_too_long"})

    limit_val = max(1, min(limit, 50))
    cache_key = f"search:{q_str.lower()}:{limit_val}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        if os.environ.get("DTUNES_STREAM_HOST") == "1" and STREAM_PREWARM_ENABLED:
            _schedule_prewarm([t.id for t in cached], limit=2)
        return SearchResponse(results=cached, query=q_str, cached=True)

    try:
        results: list[Track] = await asyncio.to_thread(search_sync, q_str, limit_val)
    except Exception as exc:
        logger.warning("Search failed for %r: %s", q_str, exc)
        raise HTTPException(
            status_code=502,
            detail={"error": "Search failed", "code": "search_error"},
        )

    await search_cache.set(cache_key, results, SEARCH_TTL)
    if os.environ.get("DTUNES_STREAM_HOST") == "1" and STREAM_PREWARM_ENABLED:
        _schedule_prewarm([t.id for t in results], limit=2)
    return SearchResponse(results=results, query=q_str, cached=False)


_http_client: Optional[httpx.AsyncClient] = None
_resolve_locks: dict[str, asyncio.Lock] = {}
_resolve_locks_guard = asyncio.Lock()
_live_resolve_count: int = 0
_prewarm_pending: list[str] = []
_prewarm_task: Optional[asyncio.Task] = None
_PREWARM_MAX_PENDING = 3

_UPSTREAM_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"


@asynccontextmanager
async def _live_resolve_scope():
    global _live_resolve_count
    _live_resolve_count += 1
    try:
        yield
    finally:
        _live_resolve_count = max(0, _live_resolve_count - 1)


async def _run_prewarm_worker() -> None:
    global _prewarm_task
    try:
        while _prewarm_pending:
            while _live_resolve_count > 0:
                await asyncio.sleep(0.35)
            if not _prewarm_pending:
                break
            vid = _prewarm_pending.pop(0)
            try:
                if await stream_cache.get(f"stream:{vid}") is not None:
                    continue
                lock = _resolve_locks.get(vid)
                if lock is not None and lock.locked():
                    continue
                await _resolve_with_retry(vid)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("Prewarm skipped for %s: %s", vid, exc)
    finally:
        _prewarm_task = None


def _schedule_prewarm(video_ids: list[str], limit: int = 2) -> list[str]:
    """Queue up to ``limit`` valid YouTube IDs for single-worker idle resolution."""
    global _prewarm_task
    if not STREAM_PREWARM_ENABLED:
        return []
    seen: set[str] = set()
    picked: list[str] = []
    for raw_id in video_ids:
        vid = str(raw_id or "").strip()
        if not is_valid_video_id(vid) or vid in seen:
            continue
        seen.add(vid)
        picked.append(vid)
        if len(picked) >= limit:
            break
    if not picked:
        return []

    # Prioritize newest requests while keeping queue bounded (avoids CPU backlog on 0.1 vCPU hosts).
    merged = picked + [v for v in _prewarm_pending if v not in seen]
    _prewarm_pending[:] = merged[:_PREWARM_MAX_PENDING]

    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return picked
    if _prewarm_task is None or _prewarm_task.done():
        _prewarm_task = loop.create_task(_run_prewarm_worker())
    return picked


async def _close_prewarm_worker() -> None:
    global _prewarm_task
    _prewarm_pending.clear()
    task = _prewarm_task
    _prewarm_task = None
    if task is not None and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass


def _get_http_client() -> httpx.AsyncClient:
    global _http_client
    if _http_client is None or _http_client.is_closed:
        kwargs: dict[str, Any] = {
            "timeout": httpx.Timeout(30.0, connect=10.0),
            "limits": httpx.Limits(max_connections=100, max_keepalive_connections=20),
            "follow_redirects": True,
        }
        if YTDLP_PROXY:
            kwargs["proxy"] = YTDLP_PROXY
        _http_client = httpx.AsyncClient(**kwargs)
    return _http_client


async def _close_http_client() -> None:
    global _http_client
    if _http_client is not None and not _http_client.is_closed:
        await _http_client.aclose()
    _http_client = None


async def _get_resolve_lock(video_id: str) -> asyncio.Lock:
    async with _resolve_locks_guard:
        if len(_resolve_locks) > 1000:
            stale = [k for k, lk in _resolve_locks.items() if k != video_id and not lk.locked()]
            for k in stale[:len(_resolve_locks) - 500]:
                _resolve_locks.pop(k, None)
        lock = _resolve_locks.get(video_id)
        if lock is None:
            lock = asyncio.Lock()
            _resolve_locks[video_id] = lock
        return lock


async def _resolve_with_retry(video_id: str, force_refresh: bool = False) -> tuple[StreamInfo, bool]:
    cache_key = f"stream:{video_id}"
    if not force_refresh:
        cached: Optional[StreamInfo] = await stream_cache.get(cache_key)
        if cached is not None:
            return cached, True

    # Single-flight lock so concurrent requests for the same track share one extraction
    lock = await _get_resolve_lock(video_id)
    async with lock:
        if not force_refresh:
            cached = await stream_cache.get(cache_key)
            if cached is not None:
                return cached, True

        info: StreamInfo = await asyncio.to_thread(resolve_sync, video_id)
        await stream_cache.set(cache_key, info, STREAM_TTL)
        return info, False


def _cap_range_header(range_header: Optional[str], max_bytes: Optional[int] = None) -> str:
    """Cap open-ended or oversized Range requests to max_bytes so serverless hosts and iOS Safari stream smoothly."""
    cap = STREAM_RANGE_MAX_BYTES if max_bytes is None else max_bytes
    if cap <= 0:
        return range_header or ""
    if not range_header:
        return f"bytes=0-{cap - 1}"
    m = re.match(r"^bytes=(\d+)-(\d*)$", range_header.strip(), re.IGNORECASE)
    if not m:
        return range_header
    start = int(m.group(1))
    end_str = m.group(2)
    if not end_str:
        return f"bytes={start}-{start + cap - 1}"
    end = int(end_str)
    if end - start + 1 > cap:
        end = start + cap - 1
    return f"bytes={start}-{end}"


def _build_upstream_headers(info: StreamInfo, range_header: Optional[str] = None, if_range: Optional[str] = None) -> dict[str, str]:
    headers_to_upstream: dict[str, str] = {"User-Agent": _UPSTREAM_UA}
    if getattr(info, "headers", None):
        for k, v in info.headers.items():
            if k and v and k.lower() not in ("host", "range", "if-range", "content-length"):
                headers_to_upstream[k] = v
    if range_header:
        headers_to_upstream["Range"] = range_header
    if if_range:
        headers_to_upstream["If-Range"] = if_range
    return headers_to_upstream


def _redirect_to_stream_backend(path: str, request: Request) -> RedirectResponse:
    base = _effective_stream_backend_url()
    qs = f"?{request.url.query}" if request.url.query else ""
    return RedirectResponse(
        url=f"{base}{path}{qs}",
        status_code=307,
        headers={"Cache-Control": "no-store"},
    )


async def _stream_proxy(
    video_id: str,
    request: Request,
    allow_re_resolve: bool = True,
    force_refresh: bool = False,
) -> StreamingResponse:
    info, was_cached = await _resolve_with_retry(video_id, force_refresh=force_refresh)

    raw_range = request.headers.get("range")
    # Always cap: googlevideo throttles/rejects big un-chunked ranges, and a missing Range header is
    # answered with the first chunk (browsers follow up with further ranges).
    range_header: Optional[str] = (_cap_range_header(raw_range) or None) if STREAM_RANGE_MAX_BYTES > 0 else raw_range
    if_range = request.headers.get("if-range")

    headers_to_upstream = _build_upstream_headers(info, range_header=range_header, if_range=if_range)

    client = _get_http_client()
    try:
        upstream = await client.send(
            client.build_request("GET", info.url, headers=headers_to_upstream),
            stream=True,
        )
    except Exception as exc:
        if was_cached and allow_re_resolve:
            await stream_cache.delete(f"stream:{video_id}")
            return await _stream_proxy(video_id, request, allow_re_resolve=False, force_refresh=True)
        raise RuntimeError(str(exc)) from exc

    if upstream.status_code in (403, 410) and allow_re_resolve:
        await upstream.aclose()
        await stream_cache.delete(f"stream:{video_id}")
        return await _stream_proxy(video_id, request, allow_re_resolve=False, force_refresh=True)

    if upstream.status_code == 416:
        unsatisfiable: dict[str, str] = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
        if "content-range" in upstream.headers:
            unsatisfiable["Content-Range"] = upstream.headers["content-range"]
        await upstream.aclose()
        return Response(status_code=416, headers=unsatisfiable)

    if upstream.status_code not in (200, 206):
        status_code = upstream.status_code
        await upstream.aclose()
        raise RuntimeError(f"Upstream returned HTTP {status_code}")

    upstream_ct = (upstream.headers.get("content-type") or "").strip()
    effective_ct = (
        info.content_type
        if not upstream_ct or "octet-stream" in upstream_ct.lower()
        else upstream_ct
    )
    resp_headers: dict[str, str] = {
        "Content-Type": effective_ct,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=300",
    }
    for h in ("content-length", "content-range"):
        if h in upstream.headers:
            resp_headers[h.replace("-", "_").title().replace("_", "-")] = upstream.headers[h]

    status = upstream.status_code

    async def _generate():
        try:
            async for chunk in upstream.aiter_bytes(STREAM_CHUNK):
                yield chunk
        finally:
            await upstream.aclose()

    return StreamingResponse(
        _generate(),
        status_code=status,
        headers=resp_headers,
    )


@router.get("/stream/{video_id}")
async def stream(video_id: str, request: Request, refresh: bool = False) -> Response:
    if not is_valid_video_id(video_id):
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid video ID format", "code": "invalid_id"},
            headers={"Cache-Control": "no-store"},
        )
    if _effective_stream_backend_url():
        return _redirect_to_stream_backend(f"/api-v2/stream/{video_id}", request)
    try:
        async with _live_resolve_scope():
            return await _stream_proxy(video_id, request, force_refresh=refresh)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "invalid_id"},
            headers={"Cache-Control": "no-store"},
        )
    except Exception as exc:
        logger.warning("Upstream proxy failed for %s: %s", video_id, exc)
        code = getattr(exc, "failure_code", "") or _failure_code(str(exc), "proxy_error")
        raise HTTPException(
            status_code=502,
            detail={"error": "Upstream audio stream unavailable", "code": code},
            headers={"Cache-Control": "no-store"},
        )


@router.head("/stream/{video_id}")
async def stream_head(video_id: str, request: Request, refresh: bool = False) -> Response:
    if not is_valid_video_id(video_id):
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid video ID format", "code": "invalid_id"},
            headers={"Cache-Control": "no-store"},
        )
    if _effective_stream_backend_url():
        return _redirect_to_stream_backend(f"/api-v2/stream/{video_id}", request)
    try:
        async with _live_resolve_scope():
            info, was_cached = await _resolve_with_retry(video_id, force_refresh=refresh)
        headers: dict[str, str] = {
            "Content-Type": info.content_type,
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=300",
        }
        try:
            client = _get_http_client()
            head_res = await client.head(info.url, headers=_build_upstream_headers(info), timeout=5.0)
            if head_res.status_code in (200, 206):
                if "content-length" in head_res.headers:
                    headers["Content-Length"] = head_res.headers["content-length"]
                upstream_ct = (head_res.headers.get("content-type") or "").strip()
                if upstream_ct and "octet-stream" not in upstream_ct.lower():
                    headers["Content-Type"] = upstream_ct
            else:
                # Some googlevideo clients (e.g. c=IOS, tv_samsung) reject HEAD with 403/405/500 even for playable URLs.
                def _apply_peek_headers(peek_res: httpx.Response) -> None:
                    if peek_res.status_code == 206:
                        m_cr = re.search(r"/(\d+)$", (peek_res.headers.get("content-range") or "").strip())
                        if m_cr:
                            headers["Content-Length"] = m_cr.group(1)
                        upstream_ct = (peek_res.headers.get("content-type") or "").strip()
                        if upstream_ct and "octet-stream" not in upstream_ct.lower():
                            headers["Content-Type"] = upstream_ct

                async with client.stream(
                    "GET",
                    info.url,
                    headers=_build_upstream_headers(info, range_header="bytes=0-0"),
                    timeout=5.0,
                ) as peek:
                    if peek.status_code in (403, 410) and was_cached and not refresh:
                        await stream_cache.delete(f"stream:{video_id}")
                        async with _live_resolve_scope():
                            info, _ = await _resolve_with_retry(video_id, force_refresh=True)
                        headers["Content-Type"] = info.content_type
                        async with client.stream(
                            "GET",
                            info.url,
                            headers=_build_upstream_headers(info, range_header="bytes=0-0"),
                            timeout=5.0,
                        ) as peek2:
                            _apply_peek_headers(peek2)
                    else:
                        _apply_peek_headers(peek)
        except Exception:
            pass
        return Response(status_code=200, headers=headers)
    except Exception as exc:
        logger.warning("HEAD stream failed for %s: %s", video_id, exc)
        code = getattr(exc, "failure_code", "") or _failure_code(str(exc), "proxy_error")
        raise HTTPException(
            status_code=502,
            detail={"error": "Unable to resolve stream metadata", "code": code},
            headers={"Cache-Control": "no-store"},
        )


@router.get("/resolve/{video_id}", response_model=ResolveResponse)
async def resolve(video_id: str, request: Request, response: Response, refresh: bool = False) -> Any:
    if not is_valid_video_id(video_id):
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid video ID format", "code": "invalid_id"},
            headers={"Cache-Control": "no-store"},
        )
    if _effective_stream_backend_url():
        return _redirect_to_stream_backend(f"/api-v2/resolve/{video_id}", request)
    try:
        async with _live_resolve_scope():
            info, was_cached = await _resolve_with_retry(video_id, force_refresh=refresh)
    except Exception as exc:
        logger.warning("Resolve failed for %s: %s", video_id, exc)
        code = getattr(exc, "failure_code", "") or _failure_code(str(exc), "resolve_error")
        raise HTTPException(
            status_code=502,
            detail={"error": "Unable to resolve audio stream", "code": code},
            headers={"Cache-Control": "no-store"},
        )

    response.headers["Cache-Control"] = "no-store"
    return ResolveResponse(
        id=video_id,
        title=info.title,
        artist=info.artist,
        artwork=info.artwork,
        duration=info.duration,
        stream_url=info.url,
        ext=info.ext,
        cached=was_cached,
    )


@router.get("/prewarm")
async def prewarm_endpoint(request: Request, ids: str = "") -> Response:
    """Queue up to 3 YouTube video IDs for low-priority idle pre-resolution."""
    if _effective_stream_backend_url():
        return _redirect_to_stream_backend("/api-v2/prewarm", request)
    raw_ids = [part.strip() for part in str(ids or "").split(",") if part.strip()]
    queued: list[str] = []
    if raw_ids and not os.environ.get("VERCEL"):
        queued = _schedule_prewarm(raw_ids, limit=3)
    return JSONResponse(
        content={"queued": queued},
        status_code=202,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/diag/{video_id}")
async def diag_endpoint(video_id: str, token: str = "") -> dict[str, Any]:
    """Per-stage streaming self test. Disabled unless DTUNES_DIAG_TOKEN is set; call with ?token=<that value>."""
    expected = (os.environ.get("DTUNES_DIAG_TOKEN") or "").strip()
    if not expected:
        raise HTTPException(status_code=404, detail={"error": "Not found", "code": "not_found"})
    if not secrets.compare_digest(token.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=403, detail={"error": "Forbidden", "code": "forbidden"})
    if not is_valid_video_id(video_id):
        raise HTTPException(status_code=400, detail={"error": "Invalid video ID format", "code": "invalid_id"})
    return await asyncio.to_thread(diagnose_sync, video_id)


def related_sync(video_id: str, limit: int = 20) -> list[Track]:
    """Get related / up next tracks via YouTube Music watch playlist."""
    if not get_ytmusic:
        return []
    try:
        ytm = get_ytmusic()
        watch = ytm.get_watch_playlist(videoId=video_id)
        raw_tracks = watch.get("tracks") or []
        tracks: list[Track] = []
        for item in raw_tracks:
            if not isinstance(item, dict):
                continue
            track = _normalize_ytm_track(item, exclude_id=video_id)
            if track:
                tracks.append(track)
            if len(tracks) >= limit:
                break
        return tracks
    except Exception:
        return []


def _format_timed_lyrics(lines: Any) -> Optional[str]:
    if not isinstance(lines, list) or not lines:
        return None
    formatted: list[str] = []
    for item in lines:
        text = getattr(item, "text", None) if not isinstance(item, dict) else item.get("text")
        start_ms = getattr(item, "start_time", None) if not isinstance(item, dict) else item.get("start_time")
        if text is None:
            continue
        clean_line = str(text).strip()
        if start_ms is not None:
            try:
                total_cs = max(0, int(round(float(start_ms) / 10.0)))
                mins = total_cs // 6000
                secs = (total_cs % 6000) // 100
                cs = total_cs % 100
                formatted.append(f"[{mins:02d}:{secs:02d}.{cs:02d}] {clean_line}")
                continue
            except (TypeError, ValueError):
                pass
        formatted.append(clean_line)
    return "\n".join(formatted) if formatted else None


def lyrics_sync(video_id: str) -> Optional[str]:
    """Get lyrics strictly for this video_id via YouTube Music (with synced timestamps when available)."""
    if not get_ytmusic:
        return None
    try:
        ytm = get_ytmusic()
        watch = ytm.get_watch_playlist(videoId=video_id)
        browse_id = watch.get("lyrics")
        if not browse_id:
            return None
        lyr = None
        try:
            lyr = ytm.get_lyrics(browse_id, timestamps=True)
        except TypeError:
            lyr = ytm.get_lyrics(browse_id)
        except Exception:
            lyr = ytm.get_lyrics(browse_id)
        if not isinstance(lyr, dict):
            return None
        raw = lyr.get("lyrics")
        if lyr.get("hasTimestamps") and isinstance(raw, list):
            return _format_timed_lyrics(raw)
        if isinstance(raw, str) and raw.strip():
            return raw
        return None
    except Exception:
        return None


@router.get("/related/{video_id}")
async def related(video_id: str, limit: int = 20) -> list[Track]:
    if not is_valid_video_id(video_id):
        raise HTTPException(status_code=400, detail={"error": "Invalid video ID format", "code": "invalid_id"})
    limit_val = max(1, min(limit, 50))
    cache_key = f"related:{video_id}:{limit_val}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        if os.environ.get("DTUNES_STREAM_HOST") == "1" and STREAM_PREWARM_ENABLED:
            _schedule_prewarm([t.id for t in cached], limit=2)
        return cached
    results: list[Track] = await asyncio.to_thread(related_sync, video_id, limit_val)
    await search_cache.set(cache_key, results, SEARCH_TTL)
    if os.environ.get("DTUNES_STREAM_HOST") == "1" and STREAM_PREWARM_ENABLED:
        _schedule_prewarm([t.id for t in results], limit=2)
    return results


@router.get("/lyrics/{video_id}")
async def lyrics_endpoint(video_id: str) -> dict[str, Any]:
    if not is_valid_video_id(video_id):
        raise HTTPException(status_code=400, detail={"error": "Invalid video ID format", "code": "invalid_id"})
    cache_key = f"lyrics:{video_id}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        return cached
    text = await asyncio.to_thread(lyrics_sync, video_id)
    if not text:
        raise HTTPException(status_code=404, detail={"error": "Lyrics not found", "code": "lyrics_not_found"})
    data = {"lyrics": text, "source": "YouTube Music"}
    await search_cache.set(cache_key, data, STREAM_TTL)
    return data


def _ytm_thumb(thumbnails: Any, size: int = 544) -> str:
    return _pick_best_thumbnail(thumbnails, size=size)


def _ytm_duration(item: dict) -> Optional[int]:
    duration = item.get("duration_seconds")
    if duration is None:
        dur_str = item.get("duration")
        if dur_str and ":" in str(dur_str):
            parts = str(dur_str).split(":")
            try:
                if len(parts) == 2:
                    duration = int(parts[0]) * 60 + int(parts[1])
                elif len(parts) == 3:
                    duration = int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
            except ValueError:
                duration = None
    return int(duration) if duration else None


def search_albums_sync(query: str, limit: int = 8) -> list[dict[str, Any]]:
    if not get_ytmusic:
        return []
    try:
        ytm = get_ytmusic()
        raw = ytm.search(query, filter="albums") or []
        results: list[dict[str, Any]] = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            browse_id = item.get("browseId") or ""
            if not browse_id or not is_valid_browse_id(browse_id):
                continue
            artists = item.get("artists") or []
            artist_names = [a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]
            results.append({
                "id": browse_id,
                "name": item.get("title") or "Unknown Album",
                "title": item.get("title") or "Unknown Album",
                "artist": ", ".join(artist_names) if artist_names else "Album",
                "year": str(item.get("year") or ""),
                "artwork": _ytm_thumb(item.get("thumbnails")),
                "img": _ytm_thumb(item.get("thumbnails")),
                "type": "album",
            })
            if len(results) >= limit:
                break
        return results
    except Exception:
        return []


def search_artists_sync(query: str, limit: int = 8) -> list[dict[str, Any]]:
    if not get_ytmusic:
        return []
    try:
        ytm = get_ytmusic()
        raw = ytm.search(query, filter="artists") or []
        results: list[dict[str, Any]] = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            browse_id = item.get("browseId") or ""
            if not browse_id or not is_valid_browse_id(browse_id):
                continue
            name = item.get("artist") or item.get("title") or "Unknown Artist"
            results.append({
                "id": browse_id,
                "name": name,
                "artist": "Artist",
                "artwork": _ytm_thumb(item.get("thumbnails")),
                "img": _ytm_thumb(item.get("thumbnails")),
                "type": "artist",
            })
            if len(results) >= limit:
                break
        return results
    except Exception:
        return []


def get_album_sync(album_id: str) -> Optional[dict[str, Any]]:
    if not get_ytmusic:
        return None
    try:
        ytm = get_ytmusic()
        data = ytm.get_album(album_id)
        if not isinstance(data, dict):
            return None
        artwork = _ytm_thumb(data.get("thumbnails"))
        artists = data.get("artists") or []
        artist_names = [a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]
        primary_artist_id = next((a.get("id") for a in artists if isinstance(a, dict) and a.get("id")), "")
        album_title = data.get("title") or "Album"
        songs: list[dict[str, Any]] = []
        for item in data.get("tracks") or []:
            if not isinstance(item, dict):
                continue
            vid = item.get("videoId") or ""
            if not vid or not is_valid_video_id(vid):
                continue
            t_artists = item.get("artists") or artists
            t_artist_names = [a.get("name") for a in t_artists if isinstance(a, dict) and a.get("name")]
            songs.append(Track(
                id=vid,
                title=item.get("title") or "Unknown",
                artist=", ".join(t_artist_names) if t_artist_names else (", ".join(artist_names) or "Unknown Artist"),
                artwork=_ytm_thumb(item.get("thumbnails")) or artwork,
                duration=_ytm_duration(item),
                album=album_title,
                source="youtube",
            ).model_dump())
        return {
            "id": album_id,
            "name": album_title,
            "title": album_title,
            "artist": ", ".join(artist_names) if artist_names else "Artist",
            "artistId": primary_artist_id,
            "year": str(data.get("year") or ""),
            "artwork": artwork,
            "img": artwork,
            "songs": songs,
        }
    except Exception:
        return None


def get_artist_sync(artist_id: str) -> Optional[dict[str, Any]]:
    if not get_ytmusic:
        return None
    try:
        ytm = get_ytmusic()
        data = ytm.get_artist(artist_id)
        if not isinstance(data, dict):
            return None
        name = data.get("name") or "Artist"
        artwork = _ytm_thumb(data.get("thumbnails"))
        top_songs: list[dict[str, Any]] = []
        songs_section = data.get("songs") or {}
        for item in (songs_section.get("results") or [])[:15]:
            if not isinstance(item, dict):
                continue
            vid = item.get("videoId") or ""
            if not vid or not is_valid_video_id(vid):
                continue
            t_artists = item.get("artists") or []
            t_artist_names = [a.get("name") for a in t_artists if isinstance(a, dict) and a.get("name")]
            album_info = item.get("album")
            album_name = album_info.get("name") if isinstance(album_info, dict) else None
            top_songs.append(Track(
                id=vid,
                title=item.get("title") or "Unknown",
                artist=", ".join(t_artist_names) if t_artist_names else name,
                artwork=_ytm_thumb(item.get("thumbnails")) or artwork,
                duration=_ytm_duration(item),
                album=album_name,
                source="youtube",
            ).model_dump())
        top_albums: list[dict[str, Any]] = []
        albums_section = data.get("albums") or {}
        for item in (albums_section.get("results") or [])[:12]:
            if not isinstance(item, dict):
                continue
            bid = item.get("browseId") or ""
            if not bid or not is_valid_browse_id(bid):
                continue
            top_albums.append({
                "id": bid,
                "name": item.get("title") or "Album",
                "title": item.get("title") or "Album",
                "year": str(item.get("year") or ""),
                "artwork": _ytm_thumb(item.get("thumbnails")),
                "img": _ytm_thumb(item.get("thumbnails")),
                "type": "album",
            })
        return {
            "id": artist_id,
            "name": name,
            "artwork": artwork,
            "img": artwork,
            "subscribers": str(data.get("subscribers") or ""),
            "topSongs": top_songs,
            "topAlbums": top_albums,
        }
    except Exception:
        return None


@router.get("/search/albums")
async def search_albums(q: str = "", limit: int = 8) -> dict[str, Any]:
    q_str = q.strip()
    if not q_str:
        raise HTTPException(status_code=400, detail={"error": "Query parameter 'q' is required", "code": "missing_query"})
    if len(q_str) > 200:
        raise HTTPException(status_code=400, detail={"error": "Query exceeds 200 characters", "code": "query_too_long"})
    limit_val = max(1, min(limit, 25))
    cache_key = f"search_albums:{q_str.lower()}:{limit_val}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        return {"results": cached, "query": q_str, "cached": True}
    results = await asyncio.to_thread(search_albums_sync, q_str, limit_val)
    await search_cache.set(cache_key, results, SEARCH_TTL)
    return {"results": results, "query": q_str, "cached": False}


@router.get("/search/artists")
async def search_artists(q: str = "", limit: int = 8) -> dict[str, Any]:
    q_str = q.strip()
    if not q_str:
        raise HTTPException(status_code=400, detail={"error": "Query parameter 'q' is required", "code": "missing_query"})
    if len(q_str) > 200:
        raise HTTPException(status_code=400, detail={"error": "Query exceeds 200 characters", "code": "query_too_long"})
    limit_val = max(1, min(limit, 25))
    cache_key = f"search_artists:{q_str.lower()}:{limit_val}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        return {"results": cached, "query": q_str, "cached": True}
    results = await asyncio.to_thread(search_artists_sync, q_str, limit_val)
    await search_cache.set(cache_key, results, SEARCH_TTL)
    return {"results": results, "query": q_str, "cached": False}


@router.get("/album/{album_id}")
async def album_endpoint(album_id: str) -> dict[str, Any]:
    if not is_valid_browse_id(album_id):
        raise HTTPException(status_code=400, detail={"error": "Invalid album ID format", "code": "invalid_id"})
    cache_key = f"album:{album_id}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        return cached
    data = await asyncio.to_thread(get_album_sync, album_id)
    if not data:
        raise HTTPException(status_code=404, detail={"error": "Album not found", "code": "album_not_found"})
    await search_cache.set(cache_key, data, SEARCH_TTL)
    return data


@router.get("/artist/{artist_id}")
async def artist_endpoint(artist_id: str) -> dict[str, Any]:
    if not is_valid_browse_id(artist_id):
        raise HTTPException(status_code=400, detail={"error": "Invalid artist ID format", "code": "invalid_id"})
    cache_key = f"artist:{artist_id}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        return cached
    data = await asyncio.to_thread(get_artist_sync, artist_id)
    if not data:
        raise HTTPException(status_code=404, detail={"error": "Artist not found", "code": "artist_not_found"})
    await search_cache.set(cache_key, data, SEARCH_TTL)
    return data


_LEGACY_SAAVN_API = os.environ.get("LEGACY_JIOSAAVN_API", "https://jiosaavn-api-taupe-phi.vercel.app/api").rstrip("/")
_SAAVN_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,32}$")


def migrate_saavn_id_sync(saavn_id: str) -> Optional[Track]:
    """Resolve a bare legacy JioSaavn song ID by fetching its metadata and matching on YouTube Music."""
    try:
        with httpx.Client(timeout=5.0, follow_redirects=True) as client:
            res = client.get(f"{_LEGACY_SAAVN_API}/songs/{saavn_id}")
            if res.status_code != 200:
                return None
            payload = res.json()
            items = payload.get("data") if isinstance(payload, dict) else None
            if not isinstance(items, list) or not items:
                return None
            song = items[0]
            title = (song.get("name") or song.get("title") or "").strip()
            artists_obj = song.get("artists") or {}
            primary = artists_obj.get("primary") if isinstance(artists_obj, dict) else None
            if isinstance(primary, list) and primary:
                artist = ", ".join(a.get("name", "") for a in primary if isinstance(a, dict) and a.get("name"))
            else:
                artist = str(song.get("primaryArtists") or "").strip()
            if not title:
                return None
            query = f"{title} {artist}".strip()
            candidates = search_sync(query, limit=5)
            if not candidates:
                return None
            target_dur = int(song.get("duration") or 0)
            if target_dur > 0:
                best = min(
                    candidates,
                    key=lambda c: abs((c.duration or target_dur) - target_dur) if c.duration else 9999,
                )
                return best
            return candidates[0]
    except Exception as exc:
        logger.warning("Legacy JioSaavn migration failed for %s: %s", saavn_id, exc)
        return None


_SPOTIFY_CHART_NOISE_RE = re.compile(r"\b(spotify|top\s*50|billboard\s*chart|playlist\s*mix|jukebox)\b", re.IGNORECASE)


def get_trending_sync(country: str = "IN", limit: int = 25) -> list[Track]:
    """Fetch real YouTube Music trending & top songs (avoiding Spotify chart compilations)."""
    tracks: list[Track] = []
    seen: set[str] = set()

    def _add(t: Optional[Track]) -> None:
        if not t or t.id in seen:
            return
        if _SPOTIFY_CHART_NOISE_RE.search(f"{t.title} {t.artist}"):
            return
        seen.add(t.id)
        tracks.append(t)

    if get_ytmusic:
        try:
            ytm = get_ytmusic()
            charts = ytm.get_charts(country=country) or {}
            for section_key in ("songs", "trending", "videos"):
                sec = charts.get(section_key)
                items = sec.get("items") if isinstance(sec, dict) else (sec if isinstance(sec, list) else [])
                for item in items or []:
                    if not isinstance(item, dict):
                        continue
                    _add(_normalize_ytm_track(item))
                    if len(tracks) >= limit:
                        return tracks[:limit]
        except Exception as exc:
            logger.warning("YTMusic get_charts(%s) failed: %s", country, exc)

        # Fallback: official YouTube Music songs across popular current queries (never 'trending music hits' -> Spotify charts)
        fallback_queries = [
            "Bollywood new songs 2026",
            "Arijit Singh latest songs",
            "Global pop hits official",
            "Punjabi hit songs",
        ]
        for q in fallback_queries:
            if len(tracks) >= limit:
                break
            for t in search_ytmusic(q, limit=10):
                _add(t)
                if len(tracks) >= limit:
                    break

    return tracks[:limit]


@router.get("/trending", response_model=SearchResponse)
async def trending_endpoint(country: str = "IN", limit: int = 25) -> SearchResponse:
    c_code = re.sub(r"[^A-Za-z]", "", country or "IN").upper()[:2] or "IN"
    limit_val = max(1, min(limit, 50))
    cache_key = f"trending:{c_code}:{limit_val}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        if os.environ.get("DTUNES_STREAM_HOST") == "1" and STREAM_PREWARM_ENABLED:
            _schedule_prewarm([t.id for t in cached], limit=2)
        return SearchResponse(results=cached, query=f"trending:{c_code}", cached=True)
    results = await asyncio.to_thread(get_trending_sync, c_code, limit_val)
    await search_cache.set(cache_key, results, SEARCH_TTL)
    if os.environ.get("DTUNES_STREAM_HOST") == "1" and STREAM_PREWARM_ENABLED:
        _schedule_prewarm([t.id for t in results], limit=2)
    return SearchResponse(results=results, query=f"trending:{c_code}", cached=False)


@router.get("/migrate/saavn/{saavn_id}", response_model=Track)
async def migrate_saavn_endpoint(saavn_id: str) -> Track:
    if not _SAAVN_ID_RE.match(saavn_id):
        raise HTTPException(status_code=400, detail={"error": "Invalid legacy song ID", "code": "invalid_id"})
    cache_key = f"migrate_saavn:{saavn_id}"
    cached = await search_cache.get(cache_key)
    if cached is not None:
        return cached
    track = await asyncio.to_thread(migrate_saavn_id_sync, saavn_id)
    if not track:
        raise HTTPException(status_code=404, detail={"error": "Legacy track could not be matched", "code": "migration_not_found"})
    await search_cache.set(cache_key, track, STREAM_TTL)
    return track


# ---------------------------------------------------------------------------
# App initialization & Multi-prefix mounting
# ---------------------------------------------------------------------------

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    try:
        yield
    finally:
        await _close_prewarm_worker()
        await _close_http_client()


app = FastAPI(
    title="D'Tunes API v2",
    description="yt-dlp Media Backend for D'Tunes",
    version="2.0.0",
    lifespan=_lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "HEAD", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length", "Content-Type"],
)

# Support /api-v2/*, /api/v2/*, /api/*, and direct /* routes seamlessly
app.include_router(router, prefix="/api-v2")
app.include_router(router, prefix="/api/v2")
app.include_router(router, prefix="/api")
app.include_router(router)

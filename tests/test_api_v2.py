"""Unit & integration tests for D'Tunes API v2 (api/v2.py)."""
from __future__ import annotations

import asyncio
import importlib.util
import os
import stat
import sys
import time
import types
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient


def _load_v2_module():
    if "yt_dlp" not in sys.modules:
        fake_ytdlp = types.ModuleType("yt_dlp")
        fake_ytdlp.version = types.SimpleNamespace(__version__="2026.11.0-test")
        fake_ytdlp.YoutubeDL = object
        sys.modules["yt_dlp"] = fake_ytdlp

    v2_path = Path(__file__).resolve().parent.parent / "api" / "v2.py"
    spec = importlib.util.spec_from_file_location("dtunes_api_v2", v2_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


v2 = _load_v2_module()


@pytest.fixture(autouse=True)
def _reset_caches():
    v2.search_cache._store.clear()
    v2.stream_cache._store.clear()
    v2._resolve_locks.clear()
    yield
    v2.search_cache._store.clear()
    v2.stream_cache._store.clear()
    v2._resolve_locks.clear()


def test_ttl_cache_lru_and_expiry():
    cache = v2.TTLCache(max_size=2)
    cache._set_sync("a", 1, ttl=60)
    cache._set_sync("b", 2, ttl=60)
    # Access "a" so "b" becomes least recently used
    assert cache._get_sync("a") == 1
    cache._set_sync("c", 3, ttl=60)
    assert cache._get_sync("b") is None
    assert cache._get_sync("a") == 1
    assert cache._get_sync("c") == 3

    cache._set_sync("short", 99, ttl=0.01)
    time.sleep(0.02)
    assert cache._get_sync("short") is None


def test_health_and_id_validation():
    with TestClient(v2.app) as client:
        res = client.get("/api-v2/health")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "ok"
        assert body["ytdlp_available"] is True

        assert client.get("/api-v2/stream/bad").status_code == 400
        assert client.get("/api-v2/resolve/too_short").status_code == 400
        assert client.get("/api-v2/album/!!invalid!!").status_code == 400
        assert client.get("/api-v2/artist/x").status_code == 400


def test_hybrid_search_runs_concurrent_for_mashups_and_caches():
    ytm_track = v2.Track(
        id="aaaaaaaaaaa",
        title="Levitating",
        artist="Dua Lipa",
        artwork="https://img.example/1.jpg",
        duration=203,
    )
    ytdlp_track = v2.Track(
        id="bbbbbbbbbbb",
        title="Levitating X Woh Ladki Jo Mashup",
        artist="DJ Mix",
        artwork="https://img.example/2.jpg",
        duration=210,
    )
    with patch.object(v2, "search_ytmusic", return_value=[ytm_track]) as mock_ytm, \
         patch.object(v2, "search_ytdlp", return_value=[ytdlp_track]) as mock_ytdlp:
        with TestClient(v2.app) as client:
            res = client.get("/api-v2/search", params={"q": "Levitating X Woh Ladki Jo", "limit": 5})
            assert res.status_code == 200
            data = res.json()
            assert data["cached"] is False
            assert data["results"][0]["id"] == "bbbbbbbbbbb"
            assert mock_ytm.call_count == 1
            assert mock_ytdlp.call_count == 1

            # Second identical request hits cache
            res2 = client.get("/api-v2/search", params={"q": "Levitating X Woh Ladki Jo", "limit": 5})
            assert res2.status_code == 200
            assert res2.json()["cached"] is True
            assert mock_ytm.call_count == 1


def test_single_flight_resolve_deduplicates_concurrent_extractions():
    calls = 0

    def slow_resolve(video_id: str):
        nonlocal calls
        calls += 1
        time.sleep(0.05)
        return v2.StreamInfo(
            url="https://cdn.example/audio.m4a",
            ext="m4a",
            content_type="audio/mp4",
            title="Test",
            artist="Artist",
            artwork="",
            duration=180,
        )

    async def _run():
        with patch.object(v2, "resolve_sync", side_effect=slow_resolve):
            r1, r2, r3 = await asyncio.gather(
                v2._resolve_with_retry("dQw4w9WgXcQ"),
                v2._resolve_with_retry("dQw4w9WgXcQ"),
                v2._resolve_with_retry("dQw4w9WgXcQ"),
            )
            return r1, r2, r3

    r1, r2, r3 = asyncio.run(_run())
    assert calls == 1
    assert r1[0].url == r2[0].url == r3[0].url
    assert [r1[1], r2[1], r3[1]].count(False) == 1
    assert [r1[1], r2[1], r3[1]].count(True) == 2


def test_stream_proxy_206_range_403_re_resolve_and_sanitized_502():
    info_expired = v2.StreamInfo(
        url="https://cdn.example/expired.m4a",
        ext="m4a",
        content_type="audio/mp4",
        title="Song",
        artist="Artist",
        artwork="",
        duration=200,
    )
    info_fresh = v2.StreamInfo(
        url="https://cdn.example/fresh.m4a",
        ext="m4a",
        content_type="audio/mp4",
        title="Song",
        artist="Artist",
        artwork="",
        duration=200,
    )

    resolve_calls = {"n": 0}

    def fake_resolve(video_id: str):
        resolve_calls["n"] += 1
        return info_expired if resolve_calls["n"] == 1 else info_fresh

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "HEAD":
            return httpx.Response(200, headers={"Content-Length": "123456", "Content-Type": "audio/mp4"})
        if str(request.url).endswith("expired.m4a"):
            return httpx.Response(403, content=b"Forbidden")
        if str(request.url).endswith("broken.m4a"):
            return httpx.Response(500, content=b"secret internal stack trace")
        return httpx.Response(
            206,
            content=b"AUDIO_BYTES",
            headers={
                "Content-Range": "bytes 0-10/123456",
                "Content-Length": "11",
                "Content-Type": "audio/mp4",
            },
        )

    mock_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

    with patch.object(v2, "resolve_sync", side_effect=fake_resolve), \
         patch.object(v2, "_get_http_client", return_value=mock_client):
        with TestClient(v2.app) as client:
            # First GET hits 403 on expired URL, invalidates cache, re-resolves, and streams 206
            res = client.get("/api-v2/stream/dQw4w9WgXcQ", headers={"Range": "bytes=0-10"})
            assert res.status_code == 206
            assert res.content == b"AUDIO_BYTES"
            assert res.headers["content-range"] == "bytes 0-10/123456"
            assert resolve_calls["n"] == 2

            # HEAD returns Content-Length from upstream
            head_res = client.head("/api-v2/stream/dQw4w9WgXcQ")
            assert head_res.status_code == 200
            assert head_res.headers["content-length"] == "123456"

    # Non-200/206 upstream returns sanitized 502 without leaking internal details
    broken_info = v2.StreamInfo(
        url="https://cdn.example/broken.m4a",
        ext="m4a",
        content_type="audio/mp4",
        title="Broken",
        artist="Artist",
        artwork="",
        duration=100,
    )
    mock_client2 = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(v2, "resolve_sync", return_value=broken_info), \
         patch.object(v2, "_get_http_client", return_value=mock_client2):
        with TestClient(v2.app) as client:
            res = client.get("/api-v2/stream/abcdefghijk")
            assert res.status_code == 502
            assert "secret internal" not in res.text
            assert res.json()["detail"]["code"] == "proxy_error"


def test_album_and_artist_routes():
    fake_album = {
        "id": "MPREb_12345",
        "name": "After Hours",
        "title": "After Hours",
        "artist": "The Weeknd",
        "artistId": "UC0WP5P-ufpRfjbNrmOWwLBQ",
        "year": "2020",
        "artwork": "https://img.example/album.jpg",
        "img": "https://img.example/album.jpg",
        "songs": [],
    }
    fake_artist = {
        "id": "UC0WP5P-ufpRfjbNrmOWwLBQ",
        "name": "The Weeknd",
        "artwork": "https://img.example/artist.jpg",
        "img": "https://img.example/artist.jpg",
        "subscribers": "35M",
        "topSongs": [],
        "topAlbums": [],
    }
    with patch.object(v2, "get_album_sync", return_value=fake_album), \
         patch.object(v2, "get_artist_sync", return_value=fake_artist):
        with TestClient(v2.app) as client:
            r_alb = client.get("/api-v2/album/MPREb_12345")
            assert r_alb.status_code == 200
            assert r_alb.json()["name"] == "After Hours"

            r_art = client.get("/api-v2/artist/UC0WP5P-ufpRfjbNrmOWwLBQ")
            assert r_art.status_code == 200
            assert r_art.json()["name"] == "The Weeknd"


def test_atomic_cookies_file_permissions():
    path = v2._ensure_cookies_file("# Netscape HTTP Cookie File\n")
    assert path is not None and os.path.exists(path)
    mode = stat.S_IMODE(os.stat(path).st_mode)
    assert mode == 0o600


def test_legacy_saavn_migration_route():
    matched = v2.Track(
        id="4NRXx6U8ABQ",
        title="Blinding Lights",
        artist="The Weeknd",
        artwork="https://img.example/blinding.jpg",
        duration=200,
    )
    with patch.object(v2, "migrate_saavn_id_sync", return_value=matched) as mock_mig:
        with TestClient(v2.app) as client:
            assert client.get("/api-v2/migrate/saavn/!!").status_code == 400
            r1 = client.get("/api-v2/migrate/saavn/8MT-L-7w")
            assert r1.status_code == 200
            assert r1.json()["id"] == "4NRXx6U8ABQ"
            assert mock_mig.call_count == 1
            # Second call is served from cache
            r2 = client.get("/api-v2/migrate/saavn/8MT-L-7w")
            assert r2.status_code == 200
            assert mock_mig.call_count == 1


def test_trending_filters_spotify_charts():
    fake_charts = {
        "songs": {
            "items": [
                {"videoId": "11111111111", "title": "Spotify Top 50 Global Chart", "artists": [{"name": "Chart Mix"}]},
                {"videoId": "4NRXx6U8ABQ", "title": "Blinding Lights", "artists": [{"name": "The Weeknd"}], "duration": "3:20"},
            ]
        }
    }
    fake_ytm = types.SimpleNamespace(get_charts=lambda country="IN": fake_charts)
    with patch.object(v2, "get_ytmusic", return_value=fake_ytm):
        with TestClient(v2.app) as client:
            res = client.get("/api-v2/trending?country=IN&limit=10")
            assert res.status_code == 200
            items = res.json()["results"]
            assert len(items) == 1
            assert items[0]["id"] == "4NRXx6U8ABQ"


def test_format_timed_lyrics_converts_ms_to_lrc():
    lines = [
        {"text": "First line", "start_time": 9200, "end_time": 11000},
        {"text": "Second line", "start_time": 65430, "end_time": 69000},
    ]
    out = v2._format_timed_lyrics(lines)
    assert out == "[00:09.20] First line\n[01:05.43] Second line"


def test_cap_range_header_supports_ios_and_vercel_chunks():
    assert v2._cap_range_header(None, max_bytes=1024) == "bytes=0-1023"
    assert v2._cap_range_header("bytes=0-", max_bytes=1024) == "bytes=0-1023"
    assert v2._cap_range_header("bytes=0-1", max_bytes=1024) == "bytes=0-1"
    assert v2._cap_range_header("bytes=1024-", max_bytes=1024) == "bytes=1024-2047"
    assert v2._cap_range_header("bytes=0-99999", max_bytes=1024) == "bytes=0-1023"


def test_artwork_normalization_forces_square_google_crop_and_prefers_letterbox_free_ytimg():
    assert (
        v2._normalize_artwork_url("http://lh3.googleusercontent.com/abc=w544-h544-l90-rj")
        == "https://lh3.googleusercontent.com/abc=w544-h544-c-l90-rj"
    )
    assert (
        v2._normalize_artwork_url("https://yt3.googleusercontent.com/xyz=w1280-h720-c-l90-rj")
        == "https://yt3.googleusercontent.com/xyz=w544-h544-c-l90-rj"
    )
    assert (
        v2._normalize_artwork_url("https://lh3.googleusercontent.com/bare")
        == "https://lh3.googleusercontent.com/bare=w544-h544-c-l90-rj"
    )

    thumbs = [
        {"url": "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg", "width": 480, "height": 360},
        {"url": "https://i.ytimg.com/vi/abc12345678/hq720.jpg", "width": 1280, "height": 720},
    ]
    assert v2._pick_best_thumbnail(thumbs) == "https://i.ytimg.com/vi/abc12345678/hq720.jpg"


def test_cookies_b64_and_pot_provider_opts(monkeypatch):
    import base64
    encoded = base64.b64encode(b"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\txyz\n").decode()
    monkeypatch.setenv("YTDLP_COOKIES_B64", encoded)
    monkeypatch.setenv("YTDLP_PO_TOKEN", "web.gvs+abc123")
    monkeypatch.setenv("YTDLP_POT_PROVIDER_URL", "http://127.0.0.1:4416")
    opts = v2._base_opts(player_client=["mweb"], include_cookies=True)
    assert opts["extractor_args"]["youtube"]["po_token"] == ["web.gvs+abc123"]
    assert opts["extractor_args"]["youtubepot-bgutilhttp"]["base_url"] == ["http://127.0.0.1:4416"]
    assert os.path.exists(opts["cookiefile"])


def test_stream_backend_redirect_and_config(monkeypatch):
    monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "https://stream.example.com")
    with TestClient(v2.app) as client:
        cfg = client.get("/api-v2/config")
        assert cfg.status_code == 200
        assert cfg.json()["stream_base_url"] == "https://stream.example.com"
        assert cfg.json()["stream_ready"] is True

        redir = client.get("/api-v2/stream/dQw4w9WgXcQ", follow_redirects=False)
        assert redir.status_code == 307
        assert redir.headers["location"] == "https://stream.example.com/api-v2/stream/dQw4w9WgXcQ"
        assert "no-store" in redir.headers["cache-control"]


def test_pure_youtube_resolver_has_no_third_party_audio_bridges():
    src = (Path(__file__).resolve().parent.parent / "api" / "v2.py").read_text(encoding="utf-8")
    assert "_resolve_saavn_bridge_sync" not in src
    assert "_resolve_audius_bridge_sync" not in src


def test_innertube_probes_stream_and_skips_403_urls():
    class FakeResp:
        def __init__(self, status_code, payload=None):
            self.status_code = status_code
            self._payload = payload or {}

        def json(self):
            return self._payload

    class FakeClient:
        def __init__(self, *a, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, json=None, headers=None):
            client_name = (json or {}).get("context", {}).get("client", {}).get("clientName")
            stream_url = "https://cdn.example/ios_403.m4a" if client_name == "IOS" else "https://cdn.example/vr_ok.m4a"
            return FakeResp(200, {
                "playabilityStatus": {"status": "OK"},
                "videoDetails": {"title": "Test Song", "author": "Test Artist", "lengthSeconds": "200", "thumbnail": {"thumbnails": []}},
                "streamingData": {"adaptiveFormats": [{"url": stream_url, "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "bitrate": 128000}]},
            })

        def get(self, url, headers=None):
            if "ios_403" in url:
                return FakeResp(403)
            return FakeResp(206)

    with patch.object(v2, "_get_youtube_visitor_data", return_value="Cgtest"), \
         patch.object(v2.httpx, "Client", FakeClient):
        info, err = v2._resolve_innertube_sync("dQw4w9WgXcQ")
        assert err is None
        assert info is not None
        assert info.url == "https://cdn.example/vr_ok.m4a"


def test_stream_ready_reflects_vercel_config(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "")
    monkeypatch.setattr(v2, "YTDLP_PROXY", None)
    monkeypatch.setattr(v2, "YTDLP_COOKIES_B64", None)
    monkeypatch.setattr(v2, "YTDLP_COOKIES_FILE", None)
    monkeypatch.setattr(v2, "YTDLP_PO_TOKEN", None)
    monkeypatch.setattr(v2, "YTDLP_POT_PROVIDER_URL", "")
    monkeypatch.delenv("YTDLP_COOKIES", raising=False)
    monkeypatch.delenv("YTDLP_COOKIES_B64", raising=False)
    monkeypatch.delenv("YTDLP_PO_TOKEN", raising=False)
    monkeypatch.delenv("YTDLP_POT_PROVIDER_URL", raising=False)
    monkeypatch.delenv("BGUTIL_POT_URL", raising=False)
    assert v2._is_stream_ready() is False

    monkeypatch.setattr(v2, "YTDLP_PROXY", "http://user:pass@proxy.example:8080")
    assert v2._is_stream_ready() is True


# ---------------------------------------------------------------------------
# Streaming-backend regression tests (resolver chain, probing, proxy behaviour)
# ---------------------------------------------------------------------------
import json  # noqa: E402
import threading  # noqa: E402
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402


class _FakeCDN(BaseHTTPRequestHandler):
    """Mimics googlevideo: /bad* -> 403 (missing PO token), /good* -> ranged audio, /html -> HTML page."""

    def log_message(self, *args):  # silence test output
        pass

    def do_GET(self):  # noqa: N802
        if self.path.startswith("/bad"):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path.startswith("/html"):
            body = b"<html>consent</html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = b"AB"
        self.send_response(206)
        self.send_header("Content-Type", "audio/mp4")
        self.send_header("Content-Range", "bytes 0-1/1000")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@pytest.fixture()
def fake_cdn():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _FakeCDN)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def _info(url: str):
    return v2.StreamInfo(url=url, ext="m4a", content_type="audio/mp4", title="T", artist="A", artwork="", duration=200)


def test_client_plan_never_uses_removed_clients_and_is_pot_aware():
    no_pot = v2._client_plan(False)
    with_pot = v2._client_plan(True)
    flat = [c for plan in (no_pot, with_pot) for entry in plan for c in (entry or [])]
    assert "tv_embedded" not in flat  # removed from yt-dlp; used to be silently skipped
    assert no_pot[0] is None  # yt-dlp's own maintained defaults come first
    assert not any(c in ("web", "web_safari", "mweb", "ios", "android", "android_vr") for e in no_pot for c in (e or []))
    assert ["web_safari", "mweb"] in with_pot and ["android_vr", "ios"] in with_pot


def test_is_progressive_http_rejects_manifests_and_fragments():
    assert v2._is_progressive_http({"url": "https://rr1.googlevideo.com/videoplayback?x=1", "protocol": "https"})
    assert not v2._is_progressive_http({"url": "https://manifest.googlevideo.com/api/manifest/hls_playlist/x", "protocol": "m3u8_native"})
    assert not v2._is_progressive_http({"url": "https://x/y.m3u8", "protocol": "https"})
    assert not v2._is_progressive_http({"url": "https://x/y", "protocol": "http_dash_segments", "fragments": [{}]})
    assert not v2._is_progressive_http({"protocol": "https"})


def test_probe_stream_accepts_audio_and_rejects_403_and_html(fake_cdn):
    ok, why = v2._probe_stream(_info(f"{fake_cdn}/good"))
    assert ok, why
    ok, why = v2._probe_stream(_info(f"{fake_cdn}/bad"))
    assert not ok and "403" in why
    ok, why = v2._probe_stream(_info(f"{fake_cdn}/html"))
    assert not ok and "content-type" in why


def test_resolve_skips_urls_googlevideo_rejects_and_uses_next_resolver(fake_cdn, monkeypatch):
    """Regression: the old chain returned the first URL it got (a 403 PO-token URL) and never reached the rest."""
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: None)
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)
    monkeypatch.setattr(v2, "_extract_ytdlp_stream", lambda *a, **k: _info(f"{fake_cdn}/bad-ytdlp"))
    monkeypatch.setattr(v2, "_resolve_innertube_sync", lambda vid: (_info(f"{fake_cdn}/bad-innertube"), None))
    monkeypatch.setattr(v2, "_resolve_piped_sync", lambda vid: (_info(f"{fake_cdn}/good-piped"), None))
    info = v2.resolve_sync("dQw4w9WgXcQ")
    assert info.url.endswith("/good-piped")


def test_resolve_error_names_every_failed_stage(fake_cdn, monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: None)
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)

    def boom(*a, **k):
        raise RuntimeError("Sign in to confirm you're not a bot")

    monkeypatch.setattr(v2, "_extract_ytdlp_stream", boom)
    monkeypatch.setattr(v2, "_resolve_innertube_sync", lambda vid: (None, "IOS: LOGIN_REQUIRED"))
    monkeypatch.setattr(v2, "_resolve_piped_sync", lambda vid: (None, "dead"))
    monkeypatch.setattr(v2, "_resolve_invidious_sync", lambda vid: (None, "dead"))
    with pytest.raises(RuntimeError) as err:
        v2.resolve_sync("dQw4w9WgXcQ")
    text = str(err.value)
    assert "yt-dlp[default]" in text and "not a bot" in text and "innertube" in text and "IOS: LOGIN_REQUIRED" in text


def test_cookie_retry_is_added_without_cookies(monkeypatch, fake_cdn):
    seen = []

    def fake_extract(video_id, client_list, *, include_cookies):
        seen.append((client_list, include_cookies))
        raise RuntimeError("nope")

    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: "/tmp/cookies.txt")
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)
    monkeypatch.setattr(v2, "_extract_ytdlp_stream", fake_extract)
    errors: list[str] = []
    assert v2._ytdlp_chain("dQw4w9WgXcQ", errors, time.monotonic() + 30) is None
    assert seen[-1] == (None, False) and all(c for _, c in seen[:-1])


def test_invidious_resolver_has_no_name_error(monkeypatch):
    """Regression: `thumbnails` was undefined, so every Invidious resolve died with a NameError (swallowed)."""
    real_client = httpx.Client

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={
            "title": "Song", "author": "Artist", "lengthSeconds": 200,
            "videoThumbnails": [{"url": "/vi/abc/maxres.jpg", "width": 1280, "height": 720}],
            "adaptiveFormats": [{"type": 'audio/mp4; codecs="mp4a.40.2"', "url": "https://cdn.example/a.m4a", "bitrate": 128000}],
        })

    monkeypatch.setattr(v2.httpx, "Client", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(v2, "INVIDIOUS_INSTANCES", ["https://inv.example"])
    info, err = v2._resolve_invidious_sync("dQw4w9WgXcQ")
    assert err is None and info is not None
    assert info.url == "https://cdn.example/a.m4a"


def test_ytdlp_failure_text_includes_the_warnings_that_explain_it():
    log = v2._YDLLogger()
    log.warning("\x1b[0;33mWARNING:\x1b[0m [youtube] n challenge solving failed: Some formats may be missing")
    text = v2._ydl_failure_text(RuntimeError("Requested format is not available"), log)
    assert "Requested format is not available" in text and "n challenge solving failed" in text and "\x1b" not in text


def test_stream_always_caps_range_even_on_dedicated_host(monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(v2, "STREAM_RANGE_MAX_BYTES", 4 * 1024 * 1024)
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("range"))
        return httpx.Response(206, content=b"AUDIO", headers={"Content-Range": "bytes 0-4/99", "Content-Length": "5", "Content-Type": "audio/mp4"})

    mock_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(v2, "resolve_sync", return_value=_info("https://cdn.example/a.m4a")), \
         patch.object(v2, "_get_http_client", return_value=mock_client):
        with TestClient(v2.app) as client:
            assert client.get("/api-v2/stream/dQw4w9WgXcQ", headers={"Range": "bytes=0-"}).status_code == 206
            assert client.get("/api-v2/stream/dQw4w9WgXcQ").status_code == 206
    assert seen == ["bytes=0-4194303", "bytes=0-4194303"]


def test_upstream_416_is_passed_through_not_502(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(416, headers={"Content-Range": "bytes */1000"})

    mock_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(v2, "resolve_sync", return_value=_info("https://cdn.example/a.m4a")), \
         patch.object(v2, "_get_http_client", return_value=mock_client):
        with TestClient(v2.app) as client:
            res = client.get("/api-v2/stream/dQw4w9WgXcQ", headers={"Range": "bytes=999999-"})
    assert res.status_code == 416 and res.headers["content-range"] == "bytes */1000"


def test_probe_goes_through_the_resolver_proxy(monkeypatch):
    """googlevideo URLs are bound to the IP that resolved them: when yt-dlp uses YTDLP_PROXY the probe must too."""
    captured: dict = {}
    real_client = httpx.Client

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(206, content=b"AB", headers={"Content-Type": "audio/mp4"})

    def fake_client(**kwargs):
        captured.update(kwargs)
        kwargs.pop("proxy", None)
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(v2, "YTDLP_PROXY", "http://user:pw@proxy.example:8080")
    monkeypatch.setattr(v2.httpx, "Client", fake_client)
    ok, why = v2._probe_stream(_info("https://rr1---sn-abc.googlevideo.com/videoplayback?x=1"))
    assert ok, why
    assert captured["proxy"] == "http://user:pw@proxy.example:8080"


def test_health_reports_config_problems_and_diag_is_gated(monkeypatch):
    with TestClient(v2.app) as client:
        body = client.get("/api-v2/health").json()
        assert isinstance(body["problems"], list) and "ejs_installed" in body and "js_runtime" in body

        monkeypatch.delenv("DTUNES_DIAG_TOKEN", raising=False)
        assert client.get("/api-v2/diag/dQw4w9WgXcQ").status_code == 404

        monkeypatch.setenv("DTUNES_DIAG_TOKEN", "s3cret")
        assert client.get("/api-v2/diag/dQw4w9WgXcQ?token=wrong").status_code == 403
        with patch.object(v2, "diagnose_sync", return_value={"verdict": "OK", "steps": []}):
            ok = client.get("/api-v2/diag/dQw4w9WgXcQ?token=s3cret")
        assert ok.status_code == 200 and ok.json()["verdict"] == "OK"


def test_diagnose_reports_each_stage_and_hints(fake_cdn, monkeypatch):
    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: None)
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)
    monkeypatch.setattr(v2, "_extract_ytdlp_stream", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("Sign in to confirm you're not a bot")))
    monkeypatch.setattr(v2, "_resolve_innertube_sync", lambda vid: (_info(f"{fake_cdn}/bad"), None))
    for name in ("_resolve_piped_sync", "_resolve_invidious_sync"):
        monkeypatch.setattr(v2, name, lambda vid: (None, "dead"))
    report = v2.diagnose_sync("dQw4w9WgXcQ")
    assert report["working"] == [] and report["verdict"].startswith("FAILED")
    steps = {s["step"]: s for s in report["steps"]}
    assert "not a bot" in steps["yt-dlp[default]"]["error"]
    assert "403" in steps["innertube"]["error"]
    assert any("bot-blocking" in h for h in report["hints"])
    assert "jiosaavn" not in json.dumps(report) and "audius" not in json.dumps(report)  # strictly YouTube


def test_failure_text_dedupes_and_hints_do_not_match_page_or_usage():
    log = v2._YDLLogger()
    msg = "[youtube] abc: Unable to download webpage: boom"
    log.warning(msg)
    log.warning("[youtube] Retrying (1/1)...")
    text = v2._ydl_failure_text(RuntimeError("ERROR: " + msg), log)
    assert text.count("Unable to download webpage") == 1 and "Retrying" not in text
    blob = "Unable to download API page: HTTPSConnection failed (usage limit)"
    assert not any(p.search(blob) for p, h in v2._HINT_RULES if "age-restricted" in h)
    assert any(p.search("Name or service not known") for p, h in v2._HINT_RULES if "cannot reach YouTube" in h)


# ---------------------------------------------------------------------------
# "YouTube blocked audio streaming from this cloud server" = deployment gap, not (yet) a YouTube block
# ---------------------------------------------------------------------------
def test_config_explains_a_serverless_deployment_without_stream_backend(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "")
    monkeypatch.setattr(v2, "YTDLP_PROXY", None)
    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: None)
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)
    with TestClient(v2.app) as client:
        cfg = client.get("/api-v2/config").json()
        assert cfg["stream_ready"] is False and cfg["stream_base_url"] is None
        assert "STREAM_BACKEND_URL" in cfg["hint"]

        monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "https://stream.example.com")
        cfg = client.get("/api-v2/config").json()
        assert cfg["stream_ready"] is True and "hint" not in cfg


def test_stream_backend_url_without_scheme_is_not_a_relative_redirect():
    assert v2._normalize_stream_backend_url("stream.d-verse.in") == "https://stream.d-verse.in"
    assert v2._normalize_stream_backend_url("stream.d-verse.in/api-v2/") == "https://stream.d-verse.in"
    assert v2._normalize_stream_backend_url("https://stream.d-verse.in/") == "https://stream.d-verse.in"
    assert v2._normalize_stream_backend_url("") == ""


def test_stream_and_resolve_errors_carry_a_machine_readable_reason():
    bot = RuntimeError("yt-dlp[default]: Sign in to confirm you're not a bot")
    with TestClient(v2.app) as client:
        with patch.object(v2, "resolve_sync", side_effect=bot):
            stream = client.get("/api-v2/stream/dQw4w9WgXcQ")
            resolve = client.get("/api-v2/resolve/dQw4w9WgXcQ")
        assert stream.status_code == 502 and stream.json()["detail"]["code"] == "youtube_blocked"
        assert resolve.status_code == 502 and resolve.json()["detail"]["code"] == "youtube_blocked"

        with patch.object(v2, "resolve_sync", side_effect=RuntimeError("something odd")):
            assert client.get("/api-v2/stream/dQw4w9WgXcQ").json()["detail"]["code"] == "proxy_error"
            assert client.get("/api-v2/resolve/dQw4w9WgXcQ").json()["detail"]["code"] == "resolve_error"

    assert v2._failure_code("Upstream returned HTTP 403", "x") == "upstream_rejected"
    assert v2._failure_code("n challenge solving failed", "x") == "js_challenge_failed"
    assert v2._failure_code("Name or service not known", "x") == "network_unreachable"


def test_client_plan_omits_unauthed_tv_and_avoids_duplicate_forced_client(monkeypatch):
    monkeypatch.setattr(v2, "YTDLP_PLAYER_CLIENT", "")
    plan_no_pot = v2._client_plan(False, has_cookies=False, has_js=True)
    assert ["tv"] not in plan_no_pot
    assert plan_no_pot == [None, ["visionos"], ["ios_producer"]]

    monkeypatch.setattr(v2, "YTDLP_PLAYER_CLIENT", "web_safari")
    plan_forced = v2._client_plan(False, has_cookies=False, has_js=False)
    assert plan_forced[0] == ["web_safari"]
    assert plan_forced[1] == []  # explicit yt-dlp defaults, not a duplicate of forced
    default_opts = v2._base_opts(player_client=plan_forced[1], include_cookies=False)
    assert "player_client" not in default_opts["extractor_args"]["youtube"]


def test_hedged_resolve_returns_innertube_before_slow_ytdlp_finishes(fake_cdn, monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: None)
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)
    monkeypatch.setattr(v2, "RESOLVE_HEDGE_SECONDS", 0.05)

    def slow_bad_ytdlp(*a, **k):
        time.sleep(0.8)
        return _info(f"{fake_cdn}/bad-ytdlp")

    monkeypatch.setattr(v2, "_extract_ytdlp_stream", slow_bad_ytdlp)
    monkeypatch.setattr(v2, "_resolve_innertube_sync", lambda vid: (_info(f"{fake_cdn}/good-it"), None))

    t0 = time.monotonic()
    info = v2.resolve_sync("dQw4w9WgXcQ")
    elapsed = time.monotonic() - t0
    assert info.url.endswith("/good-it")
    assert elapsed < 0.5


def test_resolve_prefers_core_video_unavailable_over_mirror_bot_or_timeout(monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(v2, "_resolve_cookies_path", lambda: None)
    monkeypatch.setattr(v2, "_has_pot_provider", lambda: False)
    monkeypatch.setattr(v2, "RESOLVE_HEDGE_SECONDS", 0.01)

    yt_calls = {"n": 0}

    def unavailable_yt(*a, **k):
        yt_calls["n"] += 1
        raise RuntimeError("ERROR: [youtube] i1o1p_DD6TU: Video unavailable. This video is not available")

    monkeypatch.setattr(v2, "_extract_ytdlp_stream", unavailable_yt)
    monkeypatch.setattr(v2, "_resolve_innertube_sync", lambda vid: (None, "IOS: UNPLAYABLE (This video is not available)"))
    monkeypatch.setattr(v2, "_resolve_piped_sync", lambda vid: (None, "https://piped.example: HTTP 500 (SignInConfirmNotBotException)"))
    monkeypatch.setattr(v2, "_resolve_invidious_sync", lambda vid: (None, "https://inv.example: The read operation timed out"))

    with TestClient(v2.app) as client:
        res = client.get("/api-v2/stream/i1o1p_DD6TU")
    assert res.status_code == 502
    assert res.json()["detail"]["code"] == "video_unavailable"
    assert yt_calls["n"] == 1  # skipped redundant visionos/ios_producer retries once core confirmed unavailable


def test_extract_ytdlp_stream_falls_back_within_formats_when_primary_403s(fake_cdn, monkeypatch):
    fake_info = {
        "title": "Test Track",
        "uploader": "Test Artist",
        "duration": 200,
        "thumbnails": [],
        "requested_formats": [
            {"url": f"{fake_cdn}/bad-140", "ext": "m4a", "acodec": "mp4a.40.2", "protocol": "https", "tbr": 128}
        ],
        "formats": [
            {"url": f"{fake_cdn}/bad-140", "ext": "m4a", "acodec": "mp4a.40.2", "protocol": "https", "vcodec": "none", "tbr": 128},
            {"url": f"{fake_cdn}/good-251", "ext": "webm", "acodec": "opus", "protocol": "https", "vcodec": "none", "tbr": 130},
        ],
    }

    class FakeYDL:
        def __init__(self, opts):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def extract_info(self, url, download=False):
            return fake_info

    monkeypatch.setattr(v2.yt_dlp, "YoutubeDL", FakeYDL)
    monkeypatch.setattr(v2, "PROBE_ENABLED", True)
    info = v2._extract_ytdlp_stream("dQw4w9WgXcQ", None, include_cookies=False)
    assert info.url.endswith("/good-251")
    assert info.probed is True


def test_search_ytmusic_falls_back_to_videos_when_songs_empty():
    calls = []

    class FakeYTM:
        def search(self, query, filter=None):
            calls.append(filter)
            if filter == "songs":
                return []
            return [
                {
                    "resultType": "video",
                    "videoId": "GX9x62kFsVU",
                    "title": "Gehra Hua",
                    "artists": [{"name": "Arijit Singh"}],
                    "duration": "3:51",
                    "thumbnails": [],
                }
            ]

    with patch.object(v2, "get_ytmusic", return_value=FakeYTM()):
        tracks = v2.search_ytmusic("Gehra Hua", limit=5)
    assert calls == ["songs", "videos"]
    assert len(tracks) == 1 and tracks[0].id == "GX9x62kFsVU"


def test_stream_head_falls_back_to_range_peek_when_upstream_head_403s():
    resolve_calls = {"n": 0}

    def fake_resolve(video_id: str):
        resolve_calls["n"] += 1
        return _info("https://cdn.example/ios_audio.m4a")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "HEAD":
            return httpx.Response(403)
        if request.method == "GET" and request.headers.get("range") == "bytes=0-0":
            return httpx.Response(206, content=b"\x00", headers={"Content-Range": "bytes 0-0/3740331", "Content-Type": "audio/mp4"})
        return httpx.Response(206, content=b"AB", headers={"Content-Range": "bytes 0-1/3740331", "Content-Type": "audio/mp4"})

    mock_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(v2, "resolve_sync", side_effect=fake_resolve), \
         patch.object(v2, "_get_http_client", return_value=mock_client):
        with TestClient(v2.app) as client:
            res = client.head("/api-v2/stream/GX9x62kFsVU")
            assert res.status_code == 200
            assert res.headers["content-length"] == "3740331"
            assert resolve_calls["n"] == 1


def test_stream_host_flag_prevents_self_redirect_and_config_is_no_store(monkeypatch):
    monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "https://stream.example.com")
    monkeypatch.setenv("DTUNES_STREAM_HOST", "1")
    with patch.object(v2, "resolve_sync", return_value=_info("https://cdn.example/a.m4a")):
        mock_client = httpx.AsyncClient(
            transport=httpx.MockTransport(lambda req: httpx.Response(206, content=b"AB", headers={"Content-Range": "bytes 0-1/10", "Content-Type": "audio/mp4"}))
        )
        with patch.object(v2, "_get_http_client", return_value=mock_client):
            with TestClient(v2.app) as client:
                cfg = client.get("/api-v2/config")
                assert cfg.status_code == 200
                assert "no-store" in cfg.headers["cache-control"]
                assert cfg.json()["stream_base_url"] is None

                st = client.get("/api-v2/stream/dQw4w9WgXcQ", follow_redirects=False)
                assert st.status_code == 206  # did NOT 307-redirect to itself

                monkeypatch.delenv("DTUNES_STREAM_HOST", raising=False)
                r_res = client.get("/api-v2/resolve/dQw4w9WgXcQ", headers={"Origin": "https://app.example"}, follow_redirects=False)
                assert r_res.status_code == 307
                assert "no-store" in r_res.headers["cache-control"]
                assert r_res.headers["access-control-allow-origin"] == "*"


def test_invidious_and_piped_resolve_relative_urls_and_send_browser_ua(monkeypatch):
    seen_uas = []
    real_client = httpx.Client

    def inv_handler(request: httpx.Request) -> httpx.Response:
        seen_uas.append(request.headers.get("user-agent"))
        return httpx.Response(200, json={
            "title": "Song", "author": "Artist", "lengthSeconds": 180,
            "videoThumbnails": [],
            "adaptiveFormats": [{"type": "audio/mp4", "url": "/videoplayback?id=rel1", "bitrate": 128000}],
        })

    monkeypatch.setattr(v2.httpx, "Client", lambda **kw: real_client(transport=httpx.MockTransport(inv_handler), **kw))
    monkeypatch.setattr(v2, "INVIDIOUS_INSTANCES", ["https://inv.example"])
    info, err = v2._resolve_invidious_sync("dQw4w9WgXcQ")
    assert err is None and info is not None
    assert info.url == "https://inv.example/videoplayback?id=rel1"
    assert seen_uas == [v2._UPSTREAM_UA]


def test_cap_range_header_respects_dynamic_stream_range_max_bytes(monkeypatch):
    seen: list[str | None] = []
    monkeypatch.setattr(v2, "STREAM_RANGE_MAX_BYTES", 1024)

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("range"))
        return httpx.Response(206, content=b"AUDIO", headers={"Content-Range": "bytes 0-4/99", "Content-Length": "5", "Content-Type": "audio/mp4"})

    mock_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch.object(v2, "resolve_sync", return_value=_info("https://cdn.example/a.m4a")), \
         patch.object(v2, "_get_http_client", return_value=mock_client):
        with TestClient(v2.app) as client:
            assert client.get("/api-v2/stream/dQw4w9WgXcQ", headers={"Range": "bytes=0-"}).status_code == 206
    assert seen == ["bytes=0-1023"]


def test_extract_ytdlp_stream_handles_missing_and_none_bitrates(fake_cdn, monkeypatch):
    fake_info = {
        "title": "Test Track",
        "uploader": "Test Artist",
        "duration": 200,
        "thumbnails": [],
        "requested_formats": [
            {"url": f"{fake_cdn}/bad-140", "ext": "m4a", "acodec": "mp4a.40.2", "protocol": "https", "tbr": None, "abr": None}
        ],
        "formats": [
            {"url": f"{fake_cdn}/bad-140", "ext": "m4a", "acodec": "mp4a.40.2", "protocol": "https", "vcodec": "none", "tbr": None, "abr": None},
            {"url": f"{fake_cdn}/good-m4a", "ext": "m4a", "acodec": "mp4a.40.2", "protocol": "https", "vcodec": "none"},
            {"url": f"{fake_cdn}/good-webm", "ext": "webm", "acodec": "opus", "protocol": "https", "vcodec": "none", "tbr": None},
        ],
    }

    class FakeYDL:
        def __init__(self, opts):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def extract_info(self, url, download=False):
            return fake_info

    monkeypatch.setattr(v2.yt_dlp, "YoutubeDL", FakeYDL)
    monkeypatch.setattr(v2, "PROBE_ENABLED", True)
    info = v2._extract_ytdlp_stream("dQw4w9WgXcQ", None, include_cookies=False)
    assert info.url.endswith("/good-webm")  # non-m4a beats unknown-bitrate (0 < 64) m4a fallback cleanly without TypeError
    assert info.probed is True


def test_prewarm_endpoint_queues_valid_ids_and_populates_stream_cache(monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "")
    monkeypatch.setattr(v2, "STREAM_PREWARM_ENABLED", True)

    resolved_ids: list[str] = []

    def fake_resolve(video_id: str):
        resolved_ids.append(video_id)
        return _info(f"https://cdn.example/{video_id}.m4a")

    with patch.object(v2, "resolve_sync", side_effect=fake_resolve):
        with TestClient(v2.app) as client:
            res = client.get("/api-v2/prewarm?ids=dQw4w9WgXcQ,bad-id,GX9x62kFsVU,JGwWNGJdvx8,Umqb9KENgmk")
            assert res.status_code == 202
            assert res.json()["queued"] == ["dQw4w9WgXcQ", "GX9x62kFsVU", "JGwWNGJdvx8"]

            # Poll briefly until background worker finishes
            deadline = time.monotonic() + 2.0
            while len(resolved_ids) < 3 and time.monotonic() < deadline:
                time.sleep(0.02)

            assert set(resolved_ids) == {"dQw4w9WgXcQ", "GX9x62kFsVU", "JGwWNGJdvx8"}
            cached_res = client.get("/api-v2/resolve/GX9x62kFsVU")
            assert cached_res.status_code == 200
            assert cached_res.json()["cached"] is True
            assert len(resolved_ids) == 3  # cache hit did not re-run resolve_sync

    # When STREAM_BACKEND_URL is set on a serverless host, /prewarm 307-redirects to it.
    monkeypatch.setattr(v2, "STREAM_BACKEND_URL", "https://stream.example.com")
    monkeypatch.delenv("DTUNES_STREAM_HOST", raising=False)
    with TestClient(v2.app) as client:
        redir = client.get("/api-v2/prewarm?ids=dQw4w9WgXcQ", follow_redirects=False)
        assert redir.status_code == 307
        assert redir.headers["location"] == "https://stream.example.com/api-v2/prewarm?ids=dQw4w9WgXcQ"

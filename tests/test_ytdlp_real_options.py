"""Checks that api/v2.py configures the REAL yt-dlp correctly.

test_api_v2.py stubs yt_dlp entirely, so it cannot notice option/runtime/plugin problems. These tests run in a
clean subprocess against the installed yt-dlp and are skipped when yt-dlp is not installed.
"""
from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

pytest.importorskip("yt_dlp")
ROOT = Path(__file__).resolve().parent.parent

_SCRIPT = textwrap.dedent(
    """
    import importlib.util, json, sys
    spec = importlib.util.spec_from_file_location("v2", "api/v2.py")
    v2 = importlib.util.module_from_spec(spec); sys.modules["v2"] = v2; spec.loader.exec_module(v2)
    import yt_dlp
    out = {"runtime": v2.js_runtime_status(), "problems": v2._config_problems(False), "plans": []}
    for plan in v2._client_plan(True):
        opts = v2._base_opts(player_client=plan, include_cookies=False)
        with yt_dlp.YoutubeDL(opts) as ydl:   # raises on invalid js_runtimes / remote_components / extractor_args
            out["plans"].append({"plan": plan, "runtimes": sorted(ydl._js_runtimes)})
    out["ejs"] = v2._has_ejs()
    out["remote_components"] = v2._base_opts().get("remote_components")
    print("RESULT" + json.dumps(out))
    """
)


def _run(env_extra: dict[str, str], path_prefix: str | None = None) -> dict:
    env = {**os.environ, **env_extra}
    if path_prefix:
        env["PATH"] = path_prefix + os.pathsep + env.get("PATH", "")
    proc = subprocess.run([sys.executable, "-c", _SCRIPT], cwd=ROOT, env=env, capture_output=True, text=True, timeout=120)
    assert proc.returncode == 0, proc.stderr
    line = next(l for l in proc.stdout.splitlines() if l.startswith("RESULT"))
    return json.loads(line[len("RESULT"):])


def test_every_client_plan_builds_a_valid_youtubedl_with_the_pot_plugin():
    out = _run({"YTDLP_POT_PROVIDER_URL": "http://127.0.0.1:4416"})
    assert len(out["plans"]) >= 4
    assert out["ejs"] is True and out["remote_components"] is None  # yt-dlp[default] ships the solver


@pytest.mark.skipif(not shutil.which("deno") and not shutil.which("node"), reason="needs deno or node>=22 for fallback")
def test_too_old_node_is_rejected_and_a_supported_runtime_is_used_instead(tmp_path):
    """Regression: Debian's apt nodejs (18/20) is below yt-dlp's node>=22 floor, so yt-dlp ignored it and could
    not solve JS challenges. The old code passed `node` through blindly."""
    fake = tmp_path / "node"
    fake.write_text("#!/bin/sh\necho v18.19.0\n")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    out = _run({"YTDLP_JS_RUNTIMES": "node"}, path_prefix=str(tmp_path))
    rt = out["runtime"]
    assert any("unusable" in n and "node" in n for n in rt["notes"])
    assert rt["selected"] != "node" or "18.19.0" not in rt["detail"]
    assert rt["selected"] in (None, "deno", "bun", "quickjs") or rt["detail"].startswith("node 2")


def test_missing_runtime_is_reported_as_a_problem(tmp_path):
    bare = tmp_path / "empty"
    bare.mkdir()
    # Minimal PATH: only the python interpreter's dir, so deno/node/bun/qjs cannot be found.
    out = _run({"YTDLP_JS_RUNTIMES": "", "PATH": str(Path(sys.executable).parent)})
    if out["runtime"]["selected"] is None:
        assert any("JavaScript runtime" in p for p in out["problems"])


def test_ssl_cert_file_enables_no_certifi_compat_opt():
    env = {**os.environ, "SSL_CERT_FILE": "/etc/ssl/certs/ca-certificates.crt"}
    code = textwrap.dedent(
        """
        import importlib.util, json, sys, yt_dlp
        spec = importlib.util.spec_from_file_location("v2", "api/v2.py")
        v2 = importlib.util.module_from_spec(spec); sys.modules["v2"] = v2; spec.loader.exec_module(v2)
        opts = v2._base_opts(include_cookies=False)
        with yt_dlp.YoutubeDL(opts) as ydl:
            print("COMPAT" + json.dumps(list(ydl.params.get("compat_opts") or [])))
        """
    )
    proc = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stderr
    line = next(l for l in proc.stdout.splitlines() if l.startswith("COMPAT"))
    assert "no-certifi" in json.loads(line[len("COMPAT"):])

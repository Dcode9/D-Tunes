#!/usr/bin/env python3
"""Streaming self test: runs every resolver stage independently and says which one fails and why.

    docker compose exec stream-api python tools/stream_selftest.py            # default test video
    docker compose exec stream-api python tools/stream_selftest.py <videoId>  # specific video
    ... --json                                                                # raw report
    ... --verbose                                                             # also stream yt-dlp's own log lines

Exit code 0 when at least one stage produced a playable stream, 1 otherwise.
"""
from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from api import v2  # noqa: E402

DEFAULT_VIDEO_ID = "dQw4w9WgXcQ"


def main(argv: list[str]) -> int:
    if "--verbose" not in argv:
        logging.getLogger("dtunes.api_v2").setLevel(logging.ERROR)  # yt-dlp chatter is already in the report
        logging.getLogger("httpx").setLevel(logging.WARNING)
        logging.getLogger("httpcore").setLevel(logging.WARNING)
    args = [a for a in argv[1:] if not a.startswith("--")]
    video_id = args[0] if args else DEFAULT_VIDEO_ID
    report = v2.diagnose_sync(video_id)
    if "--json" in argv:
        print(json.dumps(report, indent=2, default=str))
        return 0 if report["working"] else 1

    env = report["environment"]
    rt = env["js_runtime"]
    pot = env["pot_provider"]
    print(f"== D'Tunes stream self test for {video_id} ==")
    print(f"yt-dlp {env['yt_dlp']} | JS runtime: {rt['detail']} | yt-dlp-ejs: {rt['ejs_installed']} | cookies: {env['cookies_configured']}")
    print(f"POT provider: configured={pot['configured']} reachable={pot['reachable']} ({pot['detail']}) | plugin {env['pot_plugin_version']} | proxy: {env['proxy_configured']}")
    for problem in env["problems"]:
        print(f"!! CONFIG PROBLEM: {problem}")
    print()
    for step in report["steps"]:
        status = "OK  " if step["ok"] else "FAIL"
        detail = step.get("probe") if step["ok"] else step.get("error", "")
        print(f"[{status}] {step['step']:<34} {step['ms']:>5} ms  {detail}")
    print()
    print(report["verdict"])
    for hint in report["hints"]:
        print(f"-> {hint}")
    return 0 if report["working"] else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

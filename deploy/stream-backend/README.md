# D'Tunes Dedicated Streaming Backend

Deploy this service on a non-blocked host (VPS, Railway, Render, Fly.io) so `/api-v2/stream/{video_id}` and
`/api-v2/resolve/{video_id}` run with a real JS runtime, PO-token generation and full HTTP `206` byte-range
streaming (needed by iPhone Safari). YouTube Music (`ytmusicapi`) still does search / album art; yt-dlp only
resolves and proxies the audio bytes.

## Quick start (Docker Compose)

```bash
cd deploy/stream-backend
cp .env.example .env          # optional: add YTDLP_COOKIES_B64 / YTDLP_PROXY / DTUNES_DIAG_TOKEN
docker compose up -d --build
```

1. Put HTTPS in front of port `8000` (Caddy, Nginx, Cloudflare Tunnel or your host's domain, e.g. `https://stream.d-verse.in`).
2. In Vercel -> Environment Variables set `STREAM_BACKEND_URL=https://stream.d-verse.in`. D'Tunes advertises it via
   `/api-v2/config`, so browsers stream audio straight from this host.
3. **Never** set `STREAM_BACKEND_URL` on this host itself (the compose file pins it to empty).

## "No streaming server is connected" (older builds: "YouTube blocked audio streaming from this cloud server")

That toast does **not** mean YouTube blocked anything. The page shows it only when `/api-v2/config` answered
`stream_ready: false` with no `stream_base_url`, i.e. the site is served by a serverless deployment (Vercel) that has no
stream backend connected. Fix it in this order:

1. `curl -s https://<your-site>/api-v2/config` must show `"stream_base_url": "https://<stream host>"`.
   If it shows `null`: Vercel -> Project -> Settings -> Environment Variables -> add `STREAM_BACKEND_URL` for **Production**
   (a full `https://...` URL) and **redeploy**. Env vars only reach new deployments.
2. `curl -s "https://<stream host>/api-v2/health?deep=1"` must show `"problems": []`.
3. `curl -s -o /dev/null -w "%{http_code}\n" -H "Range: bytes=0-1" https://<stream host>/api-v2/stream/dQw4w9WgXcQ` must print `206`.
   Anything else returns JSON whose `detail.code` says why:

| `detail.code` | Meaning | Do this |
| --- | --- | --- |
| `youtube_blocked` | YouTube bot-checks this server's IP | host it from a residential IP (below), or add cookies / a residential proxy |
| `js_challenge_failed` | no usable JS runtime / solver | check `js_runtime` and `ejs_installed` in `/health` (rebuild the image) |
| `po_token_required` | PO-token client without a working provider | check the `pot-provider` container and `/health?deep=1` |
| `upstream_rejected` | googlevideo returned 403/401 for the resolved URL | usually IP mismatch (proxy) or stale yt-dlp: restart the container |
| `network_unreachable` | the server cannot reach YouTube at all | DNS / firewall / outbound network |
| `no_audio_format` | only HLS/SABR formats were offered | update yt-dlp (restart the container) |
| `video_unavailable` | private, removed, region-locked or age-restricted | try another track; age-restricted needs cookies |

## If YouTube really blocks your server: other ways, best first

1. **Run the stream backend from a home connection through a Cloudflare Tunnel (free).** Residential IPs are rarely
   bot-checked, and a tunnel needs no open router ports. Needs a Cloudflare account with the domain's DNS on Cloudflare.
   - Cloudflare Zero Trust -> Networks -> Tunnels -> Create tunnel (Cloudflared) -> copy the token.
   - Public hostname `stream.d-verse.in` -> Service `http://stream-api:8000`.
   - In `.env` set `TUNNEL_TOKEN=<token>`, then `docker compose --profile tunnel up -d --build`.
   - Vercel: `STREAM_BACKEND_URL=https://stream.d-verse.in`, redeploy. The PC (or a Raspberry Pi) must stay on.
   - Quick test without an account or domain: `cloudflared tunnel --url http://localhost:8000` prints a temporary
     `https://<random>.trycloudflare.com` URL you can put into `STREAM_BACKEND_URL` to prove the path works.
2. **Cookies** from a throwaway YouTube account (`YTDLP_COOKIES_B64`). Quick, but cookies expire and accounts used from
   datacenter IPs can get flagged.
3. **A residential proxy** (`YTDLP_PROXY`). Paid, but keeps the VPS. The byte proxy fetches audio through it too.
4. **Last resort: YouTube's own iframe player** plays from the listener's IP, so server blocks do not matter. The cost is
   no reliable iOS background playback, ads and no audio-only control, which is why it was removed. It could return
   as an automatic fallback only when `detail.code` is `youtube_blocked`.

## Verify it works (do this before debugging the app)

```bash
curl -s "http://localhost:8000/api-v2/health?deep=1"          # "problems": [] means the config is sane
docker compose exec stream-api python tools/stream_selftest.py # runs every resolver stage on a test video
curl -s -o /dev/null -D - -H "Range: bytes=0-1" http://localhost:8000/api-v2/stream/dQw4w9WgXcQ   # expect 206 + audio/mp4
```

`stream_selftest.py` prints one line per stage (each yt-dlp client set, InnerTube, Piped, Invidious)
with the exact error and a plain-English hint. Set `DTUNES_DIAG_TOKEN` to get the same report remotely at
`/api-v2/diag/<videoId>?token=<token>`.

## What commonly broke streaming (all fixed here)

| Symptom | Cause | Fix |
| --- | --- | --- |
| Streams throttled to a crawl / 403 / "n challenge solving failed" | apt `nodejs` is 18/20 but yt-dlp needs node >= 22 and ignores older runtimes; `yt-dlp-ejs` (solver) was not installed | Deno from PyPI + `yt-dlp[default]`; `/health` reports `js_runtime`, `ejs_installed`, `problems` |
| `/resolve` "succeeds" but audio never plays (403) | InnerTube iOS/Android-VR URLs need a GVS PO token; the first URL returned was cached for 55 min and the fallbacks never ran | every resolved URL is probed (2-byte ranged GET) before it is accepted/cached |
| `docker compose up` fails: `.env not found` | `env_file: .env` was mandatory and the README pointed to a missing `.env.example` | optional `env_file`, `.env.example` added |
| Wrong/missing clients | `tv_embedded` no longer exists in yt-dlp; `ios`/`android` were tried first without PO tokens | client plan = yt-dlp defaults, then `tv`, then PO-token clients only when the provider is configured |
| Invidious fallback always failed | `NameError: thumbnails` was swallowed | fixed |
| Plugin/server mismatch | provider image `:latest` vs plugin `>=1.0.0` | both pinned to 2.0.2 (keep them equal) |
| Works via `YTDLP_PROXY` for resolve, 403 for audio | the byte proxy fetched IP-bound URLs without the proxy | proxy is applied to googlevideo fetches |
| Stalls on big un-ranged reads | open-ended ranges were passed through on the dedicated host | ranges always capped (`STREAM_RANGE_MAX_BYTES`, default 4 MiB) |

## When YouTube blocks the server IP

Datacenter IPs are often bot-checked ("Sign in to confirm you're not a bot"). The self test prints that hint. Fix with
`YTDLP_COOKIES_B64` (a throwaway account's cookies) and/or `YTDLP_PROXY` (residential proxy). yt-dlp updates itself on
every container start (`YTDLP_AUTO_UPDATE=0` to pin); rebuild with `docker compose build --pull --no-cache` now and then.

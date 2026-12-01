FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    DTUNES_STREAM_HOST=1 \
    YTDLP_JS_RUNTIMES=deno \
    DENO_DIR=/tmp/deno

# No nodejs/ffmpeg here on purpose:
#  * Debian's apt nodejs (18/20) is older than yt-dlp's node>=22 floor, so yt-dlp ignored it and could not
#    solve YouTube's JS challenges. Deno (from PyPI below) is a supported runtime.
#  * The byte-range proxy never remuxes, so ffmpeg is unused.
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
# requirements.txt installs yt-dlp[default] (incl. yt-dlp-ejs). The bgutil plugin is pinned to the SAME version
# as the pot-provider image tag in docker-compose.yml: mismatched plugin/server versions break PO tokens.
RUN pip install --no-cache-dir -r /app/requirements.txt \
    && pip install --no-cache-dir "uvicorn[standard]>=0.30.0" "deno>=2.3.0" "bgutil-ytdlp-pot-provider==2.0.2"

COPY api /app/api
COPY tools/stream_selftest.py /app/tools/stream_selftest.py

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=45s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT:-8000}/api-v2/health" || exit 1

# YouTube breaks yt-dlp every few weeks: refresh it on every start (set YTDLP_AUTO_UPDATE=0 to pin).
# Inline CMD instead of an entrypoint script so Windows CRLF checkouts cannot break it.
# Trust forwarded headers from sidecar/reverse proxies (e.g., cloudflared) and align keep-alive above 60s.
CMD ["sh", "-c", "if [ \"${YTDLP_AUTO_UPDATE:-1}\" = \"1\" ]; then pip install --no-cache-dir --upgrade-strategy only-if-needed -q -U 'yt-dlp[default]' || echo 'yt-dlp update failed, continuing with the built-in version'; fi; exec uvicorn api.v2:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --proxy-headers --forwarded-allow-ips='*' --timeout-keep-alive 65"]

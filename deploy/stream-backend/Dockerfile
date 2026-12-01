FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000

# No apt nodejs: Debian ships Node 18/20, but yt-dlp needs Node>=22 or Deno>=2.3 to run
# YouTube's JS challenges. Deno is installed from PyPI below instead.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt \
    && pip install --no-cache-dir "uvicorn[standard]>=0.30.0" "bgutil-ytdlp-pot-provider>=1.0.0" "deno>=2.3.0" \
    && deno --version \
    && python -c "import yt_dlp_ejs, yt_dlp_plugins; print('ejs + pot plugin OK')"

COPY api /app/api

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD curl -fsS http://127.0.0.1:${PORT:-8000}/api-v2/health || exit 1

CMD ["sh", "-c", "uvicorn api.v2:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]

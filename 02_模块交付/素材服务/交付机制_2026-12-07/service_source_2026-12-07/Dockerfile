# asset-service — pixel asset execution layer (FastAPI + Uvicorn + Pillow + pixel-art-studio)
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
ARG PIP_TRUSTED_HOST=pypi.tuna.tsinghua.edu.cn

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    APP_HOME=/app \
    PIXEL_ART_STUDIO_ROOT=/opt/pixel-art-studio \
    ASSET_ROOT=/data/assets \
    TEMP_ROOT=/data/temp

WORKDIR /app

# 1) Python deps first (kept in one layer so source edits don't reinstall)
COPY requirements.txt /app/requirements.txt
RUN pip install --index-url "${PIP_INDEX_URL}" --trusted-host "${PIP_TRUSTED_HOST}" \
        -r /app/requirements.txt

# 2) Upstream Pixel Art Studio (MIT) — pinned at the commit recorded in VENDOR_VERSION.txt
COPY vendor/pixel-art-studio /opt/pixel-art-studio
COPY VENDOR_VERSION.txt /opt/pixel-art-studio/VENDOR_VERSION.txt

# 3) Service source
COPY app /app/app

# 4) Non-root runtime user. uid/gid 1000 keeps bind-mounted files usable on Windows/Docker Desktop.
RUN groupadd --gid 1000 app \
 && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin app \
 && mkdir -p /data/assets /data/temp /opt/pixel-art-studio/references/learned \
 && chown -R app:app /data /app /opt/pixel-art-studio

USER app
EXPOSE 8101

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8101/health', timeout=3).status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8101", "--no-server-header", "--proxy-headers"]

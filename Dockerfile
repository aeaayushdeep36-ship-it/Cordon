# Single-process backend: one uvicorn worker, SQLite on a writable volume.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CORDON_DATA_DIR=/data

WORKDIR /app

COPY pyproject.toml README.md LICENSE ./
COPY cordon ./cordon
COPY servers ./servers
RUN pip install --no-cache-dir . \
    && useradd --create-home --uid 10001 cordon \
    && mkdir -p /data \
    && chown cordon:cordon /data

ARG CORDON_GIT_SHA=unknown
ENV CORDON_GIT_SHA=${CORDON_GIT_SHA}

USER cordon
VOLUME ["/data"]
EXPOSE 8080

CMD ["uvicorn", "cordon.api.app:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]

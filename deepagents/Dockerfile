FROM python:3.11-slim-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends bash ca-certificates curl docker.io git gnupg ripgrep util-linux \
    && if ! command -v docker >/dev/null 2>&1; then apt-get install -y --no-install-recommends docker-cli; fi \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY deepagents /app/deepagents

RUN python -m pip install --no-cache-dir --upgrade pip \
    && python -m pip install --no-cache-dir "/app/deepagents" \
    && bash /app/deepagents/sandbox/setup-graphify.sh \
    && bash /app/deepagents/sandbox/setup-markitdown.sh \
    && mkdir -p /workspace/repository /workspace/runtime \
    && chmod -R 1777 /workspace

ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONPATH=/app/deepagents

WORKDIR /app/deepagents

ENTRYPOINT ["python", "entrypoint.py"]

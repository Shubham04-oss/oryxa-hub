# Per-person Cloudflare Container VM image: shell, Python, git, ripgrep, headful Chromium + Xvnc.
# Zero secrets are baked into this image.
FROM node:24-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    dbus-x11 \
    fonts-liberation \
    fonts-noto-color-emoji \
    git \
    jq \
    openbox \
    python3 \
    python3-pip \
    python3-venv \
    ripgrep \
    tar \
    tigervnc-standalone-server \
    util-linux \
    zstd \
    && rm -rf /var/lib/apt/lists/*

# Install the container daemon's pinned runtime dependencies and Playwright Chromium.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /opt/oryxa-daemon
RUN printf '{"name":"oryxa-vm-daemon","private":true,"type":"module","dependencies":{"playwright-core":"1.66.1","ws":"8.23.4"}}\n' > package.json \
    && npm install --omit=dev --no-audit --no-fund \
    && npx playwright-core install chromium --with-deps \
    && chmod -R a+rX /ms-playwright \
    && rm -rf /var/lib/apt/lists/* /root/.npm

COPY src/auth.ts /opt/oryxa-daemon/src/auth.ts
COPY daemon/server.ts /opt/oryxa-daemon/daemon/server.ts

# Dedicated non-root user that owns the workspace and browser profile.
RUN userdel -r node 2>/dev/null || true \
    && useradd -m -u 1000 -s /bin/bash agent \
    && mkdir -p /workspace /tmp/.eve /home/agent/.oryxa/browser-profile \
    && chown -R agent:agent /workspace /tmp/.eve /home/agent/.oryxa /opt/oryxa-daemon

USER agent
WORKDIR /workspace

ENV HOME=/home/agent
ENV AI_AGENT=eve
ENV PORT=8080
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

EXPOSE 8080

CMD ["node", "/opt/oryxa-daemon/daemon/server.ts"]

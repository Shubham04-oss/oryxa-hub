# Per-person Cloudflare Container VM image: shell, Python, git, ripgrep, and a desktop (Xvnc) with
# headful Chromium, a terminal and a file manager.
# Zero secrets are baked into this image.
# Runs daemon + Chromium + Xvnc as user `vm`; spawns /exec commands as unprivileged user `agent`.
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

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
    procps \
    python3 \
    python3-pip \
    python3-venv \
    ripgrep \
    sudo \
    tar \
    tigervnc-standalone-server \
    tini \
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

# The desktop: the bar and dock (tint2), and Terminal and Files, each in a small screen of its own
# (Xephyr, filled by matchbox). The agent sees it by `maim` and uses its mouse by `xdotool`;
# `xwininfo` says what is under it.
RUN apt-get update && apt-get install -y --no-install-recommends \
    adwaita-icon-theme \
    hsetroot \
    librsvg2-common \
    maim \
    matchbox-window-manager \
    thunar \
    tint2 \
    tzdata \
    wmctrl \
    x11-utils \
    xauth \
    xclip \
    xdotool \
    xfce4-terminal \
    xserver-xephyr \
    && rm -rf /var/lib/apt/lists/*

# What the agent makes and reads files with, offline: Excel, Word and pictures from Python, and
# reading PDFs and archives. A PDF is made by Chromium above (agent/lib/about.ts says how).
RUN apt-get update && apt-get install -y --no-install-recommends \
    poppler-utils \
    python3-docx \
    python3-openpyxl \
    python3-pil \
    unzip \
    && rm -rf /var/lib/apt/lists/*

COPY src/auth.ts /opt/oryxa-daemon/src/auth.ts
COPY daemon/rfb.ts /opt/oryxa-daemon/daemon/rfb.ts
COPY daemon/fs-helper.ts /opt/oryxa-daemon/daemon/fs-helper.ts
COPY daemon/desktop.ts /opt/oryxa-daemon/daemon/desktop.ts
COPY daemon/hands.ts /opt/oryxa-daemon/daemon/hands.ts
COPY daemon/server.ts /opt/oryxa-daemon/daemon/server.ts
COPY desktop /opt/oryxa-daemon/desktop
# The home of a networked command, root's as all here is: see ONLINE_HOME in daemon/server.ts.
COPY home /opt/oryxa-daemon/home

# Separate OS users:
# - `vm` (1001): runs the container daemon, Chromium (private debugging pipe), and Xvnc (0600 Unix
#   socket inside /home/vm/.oryxa); owns browser-profile (chmod 700).
# - `agent` (1000): runs /exec shell commands and /fs/* helper; owns /workspace and /tmp/.eve; zero
#   read access to `vm`.
# - `screen` (1002): runs the small screens that Terminal and Files show on, and holds nothing.
# The folder of the screens' sockets is root's, or `agent` could make it first and hold what is in it.
RUN userdel -r node 2>/dev/null || true \
    && useradd -m -u 1000 -s /bin/bash agent \
    && useradd -m -u 1001 -s /bin/bash vm \
    && useradd -u 1002 -s /usr/sbin/nologin screen \
    && usermod -aG agent,screen vm \
    && install -d -o vm -g screen -m 2755 /var/lib/oryxa-screens \
    && ln -s /opt/oryxa-daemon/desktop/theme /usr/share/themes/Oryxa \
    && install -d /etc/xdg/xfce4/terminal \
    && ln -s /opt/oryxa-daemon/desktop/terminal.accels.scm /etc/xdg/xfce4/terminal/accels.scm \
    && mkdir -p /workspace /tmp/.eve /home/vm/.oryxa/browser-profile \
    && chown -R agent:agent /workspace /tmp/.eve /home/agent \
    && chmod 2775 /workspace /tmp/.eve \
    && chmod 700 /home/agent \
    && chown -R vm:vm /home/vm \
    && chown -R root:root /opt/oryxa-daemon \
    && chmod 700 /home/vm /home/vm/.oryxa /home/vm/.oryxa/browser-profile \
    && chmod -R a+rX,go-w /opt/oryxa-daemon \
    && printf 'Defaults:vm !requiretty, env_reset, !env_keep\nvm ALL=(agent:agent) NOPASSWD: /usr/bin/env, /usr/bin/kill, /usr/bin/tar, /usr/local/bin/node /opt/oryxa-daemon/daemon/fs-helper.ts\nvm ALL=(screen:screen) NOPASSWD: /usr/bin/env\n' > /etc/sudoers.d/oryxa-vm \
    && chmod 0440 /etc/sudoers.d/oryxa-vm \
    && install -d -m 1777 /tmp/.X11-unix \
    && visudo -cf /etc/sudoers.d/oryxa-vm \
    && test -x /usr/bin/kill

USER vm
WORKDIR /workspace

ENV HOME=/home/vm
ENV AI_AGENT=eve
ENV PORT=8080
ENV ORYXA_BROWSER_PROFILE=/home/vm/.oryxa/browser-profile
ENV ORYXA_EXEC_USER=agent
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

EXPOSE 8080

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/oryxa-daemon/daemon/server.ts"]

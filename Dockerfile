# Linux amd64 image of the meet-ai-bot CLI.
# The node version follows the CI workflow (node 26).
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
WORKDIR /app
# Audio: PipeWire daemon, its PulseAudio socket (pipewire-pulse), WirePlumber
# session manager, the pipewire CLI tools (pw-cli, pw-link, pw-dump) and
# pactl. Video: Xvfb and ffmpeg (x11grab, pulse input, libx264).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      dbus-daemon \
      dumb-init \
      ffmpeg \
      fonts-noto-cjk \
      pipewire \
      pipewire-bin \
      pipewire-pulse \
      pulseaudio-utils \
      wireplumber \
      xauth \
      xvfb \
 && rm -rf /var/lib/apt/lists/*
COPY package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/bin ./bin
COPY docker ./docker
# Playwright's Chromium (used by the bot's default launch) and the Google
# Chrome channel (used by the GPT-Live browser transport) with their system
# libraries. Installed as root into a path every user can read.
RUN npx --no-install playwright install --with-deps chromium chrome \
 && chmod -R a+rX /opt/ms-playwright \
 && chmod 755 /app/docker/entrypoint.sh
USER node
ENV HOME=/home/node
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/app/docker/entrypoint.sh"]

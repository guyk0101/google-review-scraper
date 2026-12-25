# Keep this tag equal to the playwright version in package-lock.json.
FROM mcr.microsoft.com/playwright:v1.60.0-noble

RUN apt-get update \
  && apt-get install -y --no-install-recommends novnc websockify x11vnc xdotool \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && node -e 'require("fs").accessSync(require("playwright").chromium.executablePath())'

COPY *.js *.mjs ./
COPY cloud ./cloud
RUN mkdir -p mcp-jobs /data/chrome-profile \
  && chown -R pwuser:pwuser mcp-jobs /data/chrome-profile

ENV NODE_ENV=production \
  PROFILE_DIR=/data/chrome-profile \
  BROWSER_CHANNEL=chromium \
  LOCALE=zh-TW \
  TIMEZONE=Asia/Taipei \
  REQUIRE_SIGN_IN=true

USER pwuser
CMD ["node", "mcp-server.mjs"]

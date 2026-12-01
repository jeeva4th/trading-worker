FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY web ./web
COPY test ./test

RUN npm run build && npm prune --omit=dev && mkdir -p /app/data

ENV NODE_ENV=production \
    PORT=5555 \
    HOST=0.0.0.0 \
    AUTO_START_BOT=true \
    DATA_DIR=/app/data

EXPOSE 5555
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5555) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]

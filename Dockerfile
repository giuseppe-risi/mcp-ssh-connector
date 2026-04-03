# ============================================================
# Stage 1: Build
# ============================================================
FROM node:20-alpine AS builder

WORKDIR /build

COPY package*.json ./
RUN npm ci --include=dev

COPY tsconfig.json ./
COPY src/ ./src/

# Build TypeScript and strip runtime-unnecessary artifacts
# (.d.ts, .d.ts.map, .js.map) before copying to runtime stage
RUN npm run build && \
    find /build/dist -name "*.d.ts" -delete && \
    find /build/dist -name "*.d.ts.map" -delete && \
    find /build/dist -name "*.js.map" -delete

# ============================================================
# Stage 2: Runtime
# ============================================================
FROM node:20-alpine AS runtime

# tini as PID 1 for correct signal forwarding.
# curl intentionally excluded: healthcheck uses Node.js built-in http.
RUN npm install -g pm2 && \
    apk add --no-cache tini && \
    npm cache clean --force && \
    rm -rf /tmp/* /root/.npm

WORKDIR /app

# Production deps only
COPY package*.json ./
RUN npm ci --omit=dev && \
    npm cache clean --force && \
    rm -rf /tmp/* /root/.npm

# Copy compiled JS (maps and .d.ts already stripped in builder)
COPY --from=builder /build/dist ./dist

# Copy PM2 config
COPY ecosystem.config.js ./

# Create volume mount points — SSH keys/logs/config NEVER baked into image
RUN mkdir -p /app/keys /app/logs /app/config

# Node.js-based healthcheck — no curl required.
# SSE mode: HTTP GET /health (expects 200).
# stdio mode: pgrep checks if node process is alive.
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
  CMD node -e "\
    const http = require('http');\
    const port = process.env.MCP_PORT || 3001;\
    const req = http.get('http://localhost:' + port + '/health', (r) => {\
      process.exit(r.statusCode === 200 ? 0 : 1);\
    });\
    req.on('error', () => {\
      try { require('child_process').execSync('pgrep -f \"node dist/index.js\"'); process.exit(0); }\
      catch(e) { process.exit(1); }\
    });\
    req.setTimeout(5000, () => { req.destroy(); process.exit(1); });"

EXPOSE 3001

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["pm2-runtime", "ecosystem.config.js"]

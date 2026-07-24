# Multi-stage build for the LectureAI API (server/). No build step of its
# own (plain ESM Node, per server/CLAUDE.md) — the only reason for a
# separate stage is to install with dev dependencies excluded from the final
# image without needing a second `npm install` pass.
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./
COPY src ./src

# Runs as a non-root user — the default `node` user baked into the official
# image, not a manually created one.
USER node

EXPOSE 3000

# GET /api/health now verifies real Mongo connectivity (returns 503 on a
# dropped connection, not just a static {ok:true}) — see
# production_tasks.md's Backend category. A failing healthcheck here means
# the orchestrator should stop routing traffic to this container, not just
# that the process is alive.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]

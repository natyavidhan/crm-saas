# syntax=docker/dockerfile:1.7
#
# Multi-stage build for the CRM:
#   web    – Next.js standalone server (port 3000)
#   worker – BullMQ background worker (automations, messages, campaigns, webhooks, reminders)
#   tools  – full toolchain for `prisma migrate deploy` and seeding
#
#   docker build --target web    -t crm-web .
#   docker build --target worker -t crm-worker .
#   docker build --target tools  -t crm-tools .

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    TZ=Asia/Kolkata
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*

# ── Dependencies (including dev dependencies needed to build) ─────────────────────────────
FROM base AS deps
# Prisma's config reads DATABASE_URL; `prisma generate` does not connect, a placeholder suffices.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci

# ── Build: Next.js standalone output + bundled worker ─────────────────────────────────────
FROM deps AS build
ARG NEXT_PUBLIC_APP_NAME="Orbit CRM"
ENV NEXT_PUBLIC_APP_NAME=${NEXT_PUBLIC_APP_NAME}
COPY . .
RUN npx prisma generate \
 && npm run build \
 && npm run worker:build

# ── Production-only node_modules for the worker ───────────────────────────────────────────
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ── Runtime: web ──────────────────────────────────────────────────────────────────────────
FROM base AS web
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    UPLOAD_DIR=/app/.data/uploads
RUN groupadd --system app && useradd --system --gid app --home-dir /app app \
 && mkdir -p /app/.data/uploads /app/.data/outbox && chown -R app:app /app/.data
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

# ── Runtime: worker ───────────────────────────────────────────────────────────────────────
FROM base AS worker
ENV NODE_ENV=production \
    UPLOAD_DIR=/app/.data/uploads \
    WORKER_HEALTH_PORT=3001
RUN groupadd --system app && useradd --system --gid app --home-dir /app app \
 && mkdir -p /app/.data/uploads /app/.data/outbox && chown -R app:app /app/.data
COPY --from=prod-deps --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --chown=app:app package.json ./
USER app
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.WORKER_HEALTH_PORT).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/worker.mjs"]

# ── Tools: migrations and seeding ─────────────────────────────────────────────────────────
FROM build AS tools
ENV NODE_ENV=production
CMD ["npx", "prisma", "migrate", "deploy"]

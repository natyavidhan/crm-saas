# Deployment guide

The CRM runs as two processes that share PostgreSQL and Redis:

| Process | What it does | Scales |
| --- | --- | --- |
| **web** (`node server.js`, Next.js standalone) | UI, server actions, REST API, webhooks, public forms, PDFs, realtime (SSE) | horizontally (stateless; sessions are in the database) |
| **worker** (`node dist/worker.mjs`) | domain events → automations, message delivery, campaigns, webhooks, reminders, schedules, maintenance | horizontally (BullMQ distributes jobs; every job is idempotent) |

Automations, scheduled campaigns and reminders run in the worker, so they keep working when nobody
is signed in. At least one worker must always be running.

## 1. Requirements

- Docker 24+ with Compose v2 (or Node.js 20.19+ if you run without containers)
- PostgreSQL 14+ (16 recommended) and Redis 6.2+ (7 recommended, `maxmemory-policy noeviction`,
  persistence enabled – BullMQ keeps queued and delayed jobs there)
- A domain name and TLS certificate (terminate TLS at a reverse proxy or load balancer)
- Outbound HTTPS from web and worker to the providers you connect (Resend, Meta Graph API, Google,
  AI providers, customers' webhook endpoints)

## 2. Configure

```bash
cp .env.example .env.production
```

Set at least:

| Variable | Notes |
| --- | --- |
| `APP_URL` | Public https URL, e.g. `https://crm.example.com` (used in emails, webhooks, OAuth, tracking links) |
| `POSTGRES_PASSWORD` | Used by the bundled PostgreSQL service and in `DATABASE_URL` |
| `AUTH_SECRET` | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | `openssl rand -base64 32` – encrypts integration credentials. **Back it up separately**: without it stored credentials cannot be decrypted |
| `PLATFORM_MAIL_TRANSPORT` | `smtp` or `resend` for real verification/invitation/reset emails (`log` writes them to the log only) |
| `MAIL_FROM`, `SMTP_*` / `RESEND_API_KEY` | Platform sender |
| `TZ` | Time zone for dashboards, reports and date boundaries (default `Asia/Kolkata`) |
| `ALLOW_REGISTRATION` | `false` for invite-only deployments |
| `GOOGLE_CLIENT_ID/SECRET` | Optional, for Google Calendar (redirect URI `${APP_URL}/api/integrations/google/callback`) |

Organisation-level credentials (Resend, SMTP, WhatsApp, AI keys) are **not** environment variables:
admins enter them under **Integrations**, where they are stored encrypted.

## 3. Start

```bash
docker compose --env-file .env.production up -d --build
```

This builds three images from the multi-stage `Dockerfile`:

- `crm-tools` runs once as `migrate`: `prisma migrate deploy` and the RBAC sync (no demo data)
- `crm-web` starts after migrations succeed and listens on `${WEB_PORT:-3000}`
- `crm-worker` starts after migrations succeed

Optional demo data (never in a real tenant database):

```bash
docker compose --env-file .env.production --profile seed up seed
```

Create the first real account at `/register` (it creates the organisation and makes you its admin),
then add colleagues with **Team → Invite member**. For invite-only deployments set
`ALLOW_REGISTRATION=false` once your organisation exists (invitation links keep working).
To grant platform administration (all organisations), set `"isSuperAdmin" = true` on that user in
the database.

## 4. Reverse proxy and TLS

Point your proxy at the web service and forward the usual headers. Example (Caddy):

```
crm.example.com {
  reverse_proxy localhost:3000
}
```

nginx needs `proxy_buffering off` for `/api/realtime` (Server-Sent Events) and a body limit that
allows uploads (`client_max_body_size 12m` for the default 10 MB limit).

Security headers (CSP with per-request nonces, frame protection, HSTS in production, nosniff,
referrer and permissions policies) are set by the application. `/embed/*` intentionally allows
framing so lead-capture forms can be embedded on your websites.

## 5. Health checks and monitoring

- Web: `GET /api/health` → `200 {"ok":true,"database":true,"redis":true}` or `503`.
- Worker: HTTP health server on `WORKER_HEALTH_PORT` (3001 in the image) → `200` when all queue
  workers run and the database/Redis respond.
- Logs are written to stdout/stderr; the worker logs one JSON object per line.
- In the app: **Automations → Executions** (per-run steps and errors), **Integrations → Logs**
  (provider calls and webhooks), **Settings → Audit log**.

## 6. Scaling

- Run several web replicas behind the proxy; no sticky sessions are needed. SSE realtime events are
  fanned out through Redis pub/sub.
- Run several workers (`docker compose up -d --scale worker=3`); `WORKER_CONCURRENCY` controls jobs
  per queue per worker. Outbound messages are rate limited per organisation and channel
  (`OUTBOUND_MESSAGES_PER_MINUTE`).
- Each process opens up to `DATABASE_POOL_SIZE` PostgreSQL connections; size PostgreSQL's
  `max_connections` (or use PgBouncer in transaction mode) accordingly.
- Attachments live on the `uploads` volume shared by web and worker. With multiple hosts, use a
  shared filesystem (NFS/EFS) – object storage is not implemented yet.

## 7. Upgrades

```bash
git pull
docker compose --env-file .env.production build
docker compose --env-file .env.production up -d   # migrate runs first, then web and worker restart
```

Migrations are additive and run before the new web/worker containers start. Take a database backup
before upgrading (see [BACKUP.md](BACKUP.md)). Workers finish in-flight jobs on `SIGTERM` (30 s
grace period); interrupted jobs are retried and step-level idempotency prevents duplicates.

## 8. Running without Docker

```bash
npm ci
npm run build && npm run worker:build
npx prisma migrate deploy && npx tsx prisma/seed.ts     # SEED_DEMO=false for production
NODE_ENV=production node .next/standalone/server.js     # copy .next/static and public next to it
NODE_ENV=production node dist/worker.mjs
```

Run both under a process manager (systemd, PM2) with the same environment variables. The standalone
server needs `.next/static` copied to `.next/standalone/.next/static` and `public/` to
`.next/standalone/public`.

## 9. Production checklist

- [ ] `APP_URL` is the public https URL; TLS terminates at the proxy
- [ ] `AUTH_SECRET` and `ENCRYPTION_KEY` are unique, random and backed up securely
- [ ] Real platform mail transport configured and a test registration email received
- [ ] PostgreSQL backups scheduled and a restore tested; `uploads` volume backed up
- [ ] Redis persistence enabled with `noeviction`
- [ ] At least one worker running; health checks wired to your orchestrator/monitoring
- [ ] Demo data not seeded (`SEED_DEMO=false`), `ALLOW_PRIVATE_*` flags left `false`
- [ ] Provider webhooks (Resend, Meta) point at the URLs shown in Integrations

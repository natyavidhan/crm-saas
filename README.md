<img src="assets/icon.svg" width="64" height="64" alt="">

# Orbit CRM

A multi-tenant, automation-first CRM for sales and service teams: leads, contacts and companies,
deal pipelines, a shared email + WhatsApp inbox, a visual workflow builder with a persistent worker,
marketing campaigns, lead-capture forms, GST-ready quotations and invoices, reports, an integration
center, a REST API and optional AI assistance.

Built with Next.js 16 (App Router) and TypeScript, PostgreSQL + Prisma 7, Redis + BullMQ, Auth.js,
Tailwind CSS 4 + shadcn/ui and Recharts.

> **Status:** see [`PROGRESS.md`](PROGRESS.md) for what is implemented and verified, and the
> [known limitations](#known-limitations). Nothing is sent to real customers unless you connect a
> provider: without credentials, email and WhatsApp run in a clearly labelled **sandbox mode**.

## Features

| Area | Highlights |
| --- | --- |
| Accounts & security | Registration with email verification, password reset, invitations, 6 roles with server-side RBAC, strict tenant isolation, revocable sessions, lockout and rate limits, audit log, data export and erasure |
| Leads | Custom stages, duplicate detection & merge, transparent scoring, assignment rules (round robin, workload, location, source, custom), CSV import/export, custom fields, tags, notes, attachments, timeline |
| Customers | Contacts & companies (B2B/B2C), lifetime value, outstanding balance, purchase history, unified timeline |
| Deals | Multiple pipelines, Kanban drag & drop, probabilities, forecast, won/lost reasons, stage history |
| Inbox | Email + WhatsApp threads, assignment, internal notes, templates, scheduling, delivery status, consent & 24-hour-window rules |
| Automations | Visual node builder (trigger → condition → action → delay → branch), versioning, test runs, execution history, retries, idempotency, loop protection, rate limits, schedules |
| Marketing | Segments, one-time and drip campaigns, suppression list, click/open tracking, conversions |
| Lead capture | Form builder, hosted pages and JS embeds, UTM capture, spam protection, auto-assignment |
| Sales documents | Product catalogue, quotations, GST invoices (CGST/SGST/IGST), payments, PDFs |
| Reports & dashboard | Live KPIs and charts computed from stored data, CSV/PDF exports |
| Integrations | Resend, SMTP, WhatsApp Cloud API, Google Calendar, outgoing/incoming webhooks, REST API keys, AI providers |
| AI (optional) | Reply drafts (held for approval), conversation summaries & sentiment, record insights, natural-language search, performance summaries |

## Quick start (development)

Requirements: Node.js 20.19+ (24 recommended), npm, Docker (for PostgreSQL and Redis).

```bash
npm install                      # also generates the Prisma client
cp .env.example .env             # then set AUTH_SECRET and ENCRYPTION_KEY:
                                 #   openssl rand -base64 32   (run twice)
npm run services:up              # PostgreSQL :5544 and Redis :6390 via docker-compose.dev.yml
npm run db:deploy                # apply migrations
npm run db:seed                  # roles/permissions + demo organisation
npm run dev                      # web app on http://localhost:3000
npm run worker                   # background worker (second terminal)
```

### Demo accounts

`npm run db:seed` creates **Acme Industries** with sample leads, contacts, deals, tasks,
conversations, workflows, forms, quotations and invoices. Password for all demo users in
development: `Demo@12345` (set `SEED_DEMO_PASSWORD` in any other environment).

| Email | Role |
| --- | --- |
| `admin@demo.local` | Organization Admin |
| `superadmin@demo.local` | Organization Admin + Super Admin (platform administration) |
| `manager@demo.local` | Sales Manager |
| `sales@demo.local`, `sales2@demo.local` | Sales Executive |
| `marketing@demo.local` | Marketing Executive |
| `support@demo.local` | Customer Support Executive |

Platform emails (verification, invitations, password resets) are written to the server log and
`.data/outbox/` while `PLATFORM_MAIL_TRANSPORT=log`.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` / `npm run worker` | Web app / background worker in development |
| `npm run build` / `npm run start` | Production build (standalone output) / start |
| `npm run worker:build` / `npm run worker:start` | Bundle the worker to `dist/worker.mjs` / run it |
| `npm run db:deploy` / `npm run db:seed` | Apply migrations / sync RBAC and seed demo data |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |
| `npm run test:unit` / `npm run test:integration` | Vitest (integration tests use `crm_test` and Redis DB 15) |
| `npm run test:e2e` | Playwright end-to-end scenario against a running stack (see below) |

## Testing

- **Unit tests** cover security primitives, GST maths, RBAC, conditions/scoring, workflow graph
  validation, forms validation/spam rules, PDF rendering and AI redaction.
- **Integration tests** run against a real PostgreSQL and Redis (separate database), covering
  authentication, tenant isolation, authorization, leads, deals, automations (execution, delays,
  idempotency, loop protection, webhooks), communication (verified webhooks, inbound/outbound,
  approvals, consent), forms, commerce documents, the REST API, integrations, data privacy and AI.
- **End-to-end** (`tests/e2e/lead-to-revenue.spec.ts`) drives the complete business scenario through
  the browser: a new organisation, an invited sales executive and workflows from templates; a website
  form submission creates a lead that is auto-assigned, gets a (sandbox) welcome email and a
  follow-up task; the executive moves it to *Interested* (conditional automation creates a call
  task), converts it to a customer, wins the deal (onboarding automation), creates a quotation; the
  admin invoices it and records payment; the dashboard shows the revenue and conversion; finally the
  organisation is deleted. Run it with the web app and worker running:
  `E2E_BASE_URL=http://localhost:3000 npm run test:e2e`.

## Deployment

Docker images (web, worker, migrations) and a production Compose file are included:

```bash
cp .env.example .env.production   # set APP_URL, POSTGRES_PASSWORD, AUTH_SECRET, ENCRYPTION_KEY, mail…
docker compose --env-file .env.production up -d --build
```

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for TLS, scaling, upgrades and operations, and
[`docs/BACKUP.md`](docs/BACKUP.md) for backup and restore.

## Documentation

- [Architecture & implementation plan](docs/ARCHITECTURE.md) · [Conventions](docs/CONVENTIONS.md)
- [Deployment guide](docs/DEPLOYMENT.md) · [Backup & restore](docs/BACKUP.md) · [Security](docs/SECURITY.md)
- [Integration configuration](docs/INTEGRATIONS.md) (email, WhatsApp, Google Calendar, AI, webhooks)
- [REST API](docs/API.md) (OpenAPI document at `/api/v1/openapi.json`)
- [Progress & verification log](PROGRESS.md)

## Project structure

```
prisma/                schema, migrations, seed (RBAC + demo data)
src/app/(auth)/        sign-in, registration, verification, invitations
src/app/(app)/         the application (overview, leads, inbox, automations, …)
src/app/api/           route handlers: REST API v1, webhooks, exports, PDFs, realtime (SSE), health
src/app/f, src/app/embed  public hosted and embeddable forms
src/server/            domain services, actions, automation engine, messaging, integrations,
                       security, RBAC, reports, AI, PDF, queue and worker
src/components/        UI (shadcn/ui primitives, app shell, CRM components, charts)
tests/                 unit, integration and end-to-end tests
```

## Known limitations

- Attachments are stored on local disk (`UPLOAD_DIR`); mount a persistent, backed-up volume.
  Object storage (S3-compatible) is not implemented.
- Dates are rendered in the server time zone (`TZ`, default `Asia/Kolkata`); per-user time zones
  are stored but not yet applied to every view.
- Google Calendar sync pushes CRM meetings to each user's calendar; deleting a CRM meeting does not
  delete the Google event, and changes made in Google are not pulled back.
- Segments are evaluated in batches in application code (up to 50,000 records per evaluation).
- CSV imports are limited to 5,000 rows per file.
- Invoices are titled *Tax Invoice* only when the required GST details are present; e-invoicing
  (IRN/QR), credit notes and reverse charge are not implemented, and PDFs use the standard PDF
  fonts (non-Latin scripts are not rendered).
- WhatsApp message templates must be created and approved in Meta's WhatsApp Manager; the CRM syncs
  and sends them but does not submit new templates for approval.
- AI features depend on a configured provider; prompts are minimised and redacted, but message and
  note text is still sent to the provider when a feature is used.

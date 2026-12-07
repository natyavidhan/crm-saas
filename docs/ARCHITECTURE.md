# Architecture & Implementation Plan

This document describes the system architecture, key technical decisions, the data model and the
phased implementation plan. Live status is tracked in [`PROGRESS.md`](../PROGRESS.md).

## 1. Repository inspection (start of project)

- Repository contained only `README.md` and `assets/icon.svg` (no existing code to preserve).
- Tooling: Node 24, npm 11, Docker 29 + Compose v5. No local PostgreSQL/Redis binaries.
- Host ports 5432/5433/6379 are already used by other services on the dev machine, so the dev
  stack (`docker-compose.dev.yml`) maps PostgreSQL to **5544** and Redis to **6390**.
- No credentials exist for WhatsApp Cloud API, Resend, SMTP, Google or AI providers. Every
  integration therefore ships with a clearly-labelled **sandbox mode** (see §7).

## 2. Technology choices (pinned versions)

| Concern | Choice | Notes |
| --- | --- | --- |
| Framework | Next.js 16.4 (App Router, React 19.2, Turbopack) | Server Components + Server Actions for UI mutations, Route Handlers for public APIs/webhooks/SSE |
| Language | TypeScript 5.9 (strict) | TS 6/7 avoided: `eslint-config-next` requires `<6.1` |
| Styling | Tailwind CSS 4.3 + shadcn/ui (Radix) | CSS-variable theme tokens, light/dark |
| DB | PostgreSQL 16 | |
| ORM | Prisma 7.10 (`prisma-client` generator + `@prisma/adapter-pg`) | Migrations in `prisma/migrations` |
| Auth | Auth.js v5 (`next-auth@5.0.0-beta.32`) | Credentials provider, JWT strategy backed by a DB session table (revocable) |
| Queue | Redis 7 + BullMQ 5.81 (v5 LTS line) | Persistent worker process, delayed jobs, job schedulers |
| Realtime | Server-Sent Events + Redis pub/sub | |
| Charts | Recharts 3 | |
| Workflow canvas | React Flow (`@xyflow/react` 12) | |
| Drag & drop | dnd-kit | Kanban + form builder ordering |
| Email | SMTP (nodemailer 8) and Resend (REST API via `fetch`) | |
| WhatsApp | WhatsApp Business Cloud API (Graph API via `fetch`) | |
| PDF | pdfkit | Quotations, invoices, reports |
| CSV | papaparse | Import/export |
| Tests | Vitest 4 (unit + integration), Playwright 1.64 (E2E) | |

Deliberately **not** added: an SDK per provider (Resend/Meta/Google/OpenAI/Anthropic are called via
`fetch` with typed wrappers), a table library (server-side tables built on URL search params), a
theme library (tiny in-house provider), dotenv (Node's `process.loadEnvFile`).

## 3. High-level architecture

```
 Browser ──► Next.js app (src/app)
              ├─ Server Components  ─┐
              ├─ Server Actions      ├─► Domain services (src/server/services/*)
              ├─ Route Handlers      ┘        │   (tenant-scoped, permission-checked)
              │    • /api/auth/*  (Auth.js)   ├─► Prisma ─► PostgreSQL
              │    • /api/realtime (SSE) ◄────┼─── Redis pub/sub
              │    • /api/public/forms/*      └─► Outbox (DomainEvent rows, same tx)
              │    • /api/webhooks/*                     │
              │    • /api/v1/* (API keys)                ▼
              └─ public pages /f/[slug], /embed     BullMQ queues (Redis)
                                                         │
 Worker process (src/worker) ◄──────────────────────────┘
   • events       – fan-out domain events to matching workflows (idempotent executions)
   • workflows    – executes workflow graphs node-by-node; delays = delayed jobs
   • messages     – sends email / WhatsApp (sandbox when unconfigured), retries, rate limits
   • campaigns    – audience expansion, drip steps, scheduling
   • maintenance  – outbox sweeper, overdue follow-ups, reminders, inactivity, schedules
```

The worker is a separate long-running Node process (`npm run worker`), so automations keep running
with no browser open. Both processes share the same domain code in `src/server`.

### 3.1 Tenancy & authorization

- Every tenant-owned table has `organizationId` + composite indexes starting with it.
- `getTenantDb(orgId)` returns a Prisma client **extension** that injects `organizationId` into every
  read/write `where` and into every `create` for tenant models. Service code never passes raw
  organization ids from the client; the id comes from the authenticated session.
- Referenced ids coming from user input (e.g. `contactId` on a deal) are verified to belong to the
  same organization (`assertInOrg`) before being written.
- RBAC: system roles (`SUPER_ADMIN`, `ORG_ADMIN`, `SALES_MANAGER`, `SALES_EXECUTIVE`,
  `MARKETING_EXECUTIVE`, `SUPPORT_EXECUTIVE`) map to permission keys stored in `Role` /
  `Permission` / `RolePermission`. Every service entry point calls `authorize(ctx, permission)`.
  Record-level scope (`*.read.own` vs `*.read.all`) restricts sales executives to records they own.
- Server Actions are protected by Next's Origin check (CSRF); cookie-authenticated route handlers
  that mutate verify `Origin`. Public endpoints use signatures/tokens + rate limits.

### 3.2 Sessions

Auth.js Credentials provider with JWT strategy. On sign-in a `UserSession` row is created and its id
(`sid`) is embedded in the encrypted JWT. The `jwt` callback re-validates the row (revocation,
expiry, user disabled, membership still active) at most once per minute, so sessions can be listed
and revoked from Settings → Security ("sign out other sessions").

### 3.3 Events, outbox and idempotency

1. Services write business data **and** a `DomainEvent` row in one transaction.
2. After commit the event id is enqueued (`jobId = event id` → BullMQ de-duplicates).
3. A sweeper re-enqueues unprocessed events older than 30 s (crash recovery).
4. The `events` worker matches active workflows; each match inserts a `WorkflowExecution` with a
   unique `(workflowId, idempotencyKey)` → duplicate deliveries cannot start a second execution.
5. Each node execution is recorded in `WorkflowExecutionStep` with a unique
   `(executionId, nodeKey, iteration)`; a retried job skips steps already completed. Outbound
   messages carry an `idempotencyKey` (unique) so a retry never double-sends.

### 3.4 Workflow engine

- Graph = nodes (`trigger`, `condition`, `action`, `delay`, `branch`) + edges with handles
  (`true`/`false` for conditions, branch ids for branches).
- Publishing validates the graph: exactly one trigger, all nodes reachable, **no cycles**
  (DFS), required config present. Publishing creates an immutable `WorkflowVersion` with
  `WorkflowNode`/`WorkflowEdge` rows; executions pin a version.
- Runtime cycle protection: events caused by workflow actions carry `depth`; executions with
  `depth > 5` are not started, and a per-workflow-per-entity throttle (default 20/hour) stops
  ping-pong loops between workflows.
- Delays are BullMQ delayed jobs (persisted in Redis) – execution status `WAITING`.
- Retries: BullMQ attempts with exponential backoff; final failure marks the step and execution
  `FAILED` with the error; failed executions can be retried from the UI.
- Test runs execute against a chosen record in **dry-run** mode: conditions are evaluated for real,
  actions are recorded but not performed, delays are skipped.
- Rate limiting: outbound messages are limited per organization and channel (Redis token bucket);
  over-limit jobs are re-delayed, not dropped.

## 4. Data model (summary)

See `prisma/schema.prisma` for the authoritative definition. Main groups:

- **Identity & tenancy**: `User`, `Organization`, `Role`, `Permission`, `RolePermission`,
  `Membership`, `Invitation`, `AuthToken` (email verification / password reset, hashed),
  `UserSession`, `ApiKey`, `AuditLog`.
- **CRM**: `LeadStage`, `LeadSource`, `Lead`, `Tag`, `LeadTag`, `ContactTag`, `CustomFieldDefinition`,
  `Company`, `Contact`, `Pipeline`, `PipelineStage`, `Deal`, `LostReason`, `Activity` (unified
  timeline incl. notes), `Attachment`.
- **Work**: `Task` (to-dos, calls, follow-ups, meetings; recurrence + reminders), `Notification`,
  `AssignmentRule`, `AssignmentRuleMember`.
- **Communication**: `Conversation`, `Message`, `MessageTemplate`, `SuppressionEntry`, `TrackedLink`.
- **Automation**: `DomainEvent` (outbox), `Workflow`, `WorkflowVersion`, `WorkflowNode`,
  `WorkflowEdge`, `WorkflowExecution`, `WorkflowExecutionStep`.
- **Marketing & capture**: `Segment`, `Campaign`, `CampaignStep`, `CampaignRecipient`, `Form`,
  `FormSubmission`.
- **Commerce**: `ProductCategory`, `Product`, `TaxRate`, `Quotation`, `QuotationItem`, `Invoice`,
  `InvoiceItem`, `Payment`, `NumberSequence`.
- **Integrations**: `Integration` (encrypted credentials), `UserCalendarConnection`,
  `IntegrationLog`, `OutgoingWebhook`, `WebhookDelivery`, `IncomingWebhook`, `AiInteraction`.

Money is stored as `Decimal(14,2)`; quantities as `Decimal(12,3)`; tax rates `Decimal(5,2)`.

## 5. Folder structure

```
prisma/                 schema, migrations, seed (RBAC sync + demo data: seed-*.ts)
src/
  proxy.ts              per-request CSP nonce + frame policy (Next.js proxy)
  app/
    (auth)/             login, register, verify-email, forgot/reset password, invite acceptance
    (app)/              authenticated shell: overview, leads, contacts, companies, deals, inbox,
                        automations, campaigns, tasks, calendar, forms, products, quotations,
                        invoices, reports, integrations, team, settings, admin (super admin)
    api/                auth, realtime (SSE), health, v1 REST + OpenAPI, public forms, webhooks,
                        files, exports (CSV/JSON), quotation/invoice/report PDFs, tracking
    f/[slug]            hosted public form;  embed/[slug] iframe form;  u/[token] unsubscribe;
                        r/[token] click tracking
  components/ui         shadcn/ui primitives
  components/*          app components (shell, data controls, timeline, charts, AI panels,
                        commerce editor, forms, campaigns, reports)
  lib/                  formatters, merge tags, utils (client-safe)
  server/
    db.ts               Prisma client + tenant extension (tenantDb)
    env.ts, context.ts  lazy env validation; request context (Ctx), authorize(), ownership filters
    auth/               session resolution (Auth.js config in src/auth.ts)
    rbac/               roles, permissions, DB sync
    security/           crypto (AES-GCM, HMAC), passwords, rate limits, SSRF-safe fetch
    services/           domain services (leads, contacts, deals, tasks, inbox, templates,
                        integrations, campaigns, segments, forms, commerce, AI, data privacy…)
    actions/            server actions (thin wrappers around services)
    api/                REST API auth (API keys, scopes), serializers, OpenAPI document
    automation/         catalogue, conditions, graph validation, engine, actions, maintenance
    messaging/          provider adapters (Resend/SMTP/WhatsApp/sandbox), outbound pipeline
    marketing/          segment evaluation, campaign runner
    integrations/       credentials, integration logs, inbound webhook verification
    ai/                 provider layer (Anthropic SDK, OpenAI, OpenAI-compatible), PII redaction
    forms/, commerce/   form definitions/spam rules; GST maths, numbering, compliance
    queue/, events/     BullMQ queues; transactional outbox (DomainEvent)
    realtime/           Redis pub/sub publisher + SSE hub
    reports/            dashboard and report queries, CSV/PDF export
    pdf/                pdfkit renderers
  worker/               worker entry (queues, schedulers, health server); bundled to dist/worker.mjs
tests/                  unit/, integration/ (real PostgreSQL + Redis), e2e/ (Playwright)
docs/                   architecture, API, deployment, integrations, backup, security
Dockerfile, docker-compose.yml   production images (web, worker, tools) and stack
```

## 6. Implementation phases

| Phase | Scope |
| --- | --- |
| 1 | Project setup, Docker dev services, full schema + migrations + seed, Auth.js, registration/org creation, verification, password reset, invitations, RBAC, app shell (sidebar, command palette, theme) |
| 2 | Leads (CRUD, archive, import/export, duplicates, tags, scoring, assignment, sources, custom fields, notes, files, history), contacts, companies, deals Kanban + pipelines |
| 3 | Tasks (recurring, reminders), calendar, notifications, dashboard analytics |
| 4 | Outbox/events, BullMQ worker, workflow engine, React Flow builder, executions/versions, lead distribution rules |
| 5 | Inbox (email, WhatsApp, notes), templates, scheduled messages, provider integrations + webhooks, integration center, Google Calendar |
| 6 | Segments, campaigns (email/WhatsApp, drip, scheduled), suppression/unsubscribe, tracking; form builder + public/embedded forms |
| 7 | Products, tax rates, quotations, invoices (GST), payments, PDFs; reports with CSV/PDF export |
| 8 | AI provider layer + features (approval-gated), security hardening, unit/integration/E2E tests |
| 9 | Dockerfiles, compose, API + deployment + integration + backup docs, demo accounts, limitations |

## 7. Sandbox mode policy

When a provider has no credentials, messages are still created and processed through the same
pipeline but finish with status **`SANDBOX`** ("Sandbox – not delivered") and are rendered with a
distinct badge. Nothing in the UI reports a sandbox message as sent or delivered. Automated tests
always run in sandbox mode.

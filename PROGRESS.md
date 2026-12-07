# Implementation Progress

Persistent tracker for the CRM SaaS build. Architecture & plan: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
Status legend: ✅ done & verified · 🟡 partial · ⏳ not started · ⚠️ limitation (see notes)

## Environment

- Node 24 / npm 11, Docker Compose for PostgreSQL 16 (`127.0.0.1:5544`) and Redis 7 (`127.0.0.1:6390`).
- Dev services: `npm run services:up`. Integration tests use database `crm_test` and Redis DB 15.
- No external provider credentials available → sandbox modes are used and labelled in the UI.

## Phase 1 – Setup, database, authentication ✅

| Item | Status | Notes |
| --- | --- | --- |
| Dependencies pinned (Next 16.4, Prisma 7.10, Auth.js v5 beta.32, BullMQ 5, Tailwind 4, shadcn/ui) | ✅ | |
| Docker dev services | ✅ | `docker-compose.dev.yml` |
| Complete normalized schema (55 models) + initial migration | ✅ | `prisma/schema.prisma`, `prisma/migrations` |
| Tenant isolation via Prisma extension (`tenantDb`) | ✅ | integration-tested |
| RBAC: 6 roles, 48 permissions, DB-backed (`Role`/`Permission`/`RolePermission`) | ✅ | |
| Registration → organisation + defaults + admin membership | ✅ | |
| Email verification (hashed single-use tokens, 24h) | ✅ | sandbox mail writes `.data/outbox` |
| Password reset (1h tokens, revokes sessions) | ✅ | |
| Secure sessions: Auth.js JWT + revocable `UserSession` rows, list/revoke UI | ✅ | |
| Login rate limits (IP + email) and account lockout | ✅ | |
| Team invitations (email, role, accept/register, revoke) | ✅ | |
| Team management: roles, suspend, remove w/ reassignment, availability/territories | ✅ | |
| Organisation settings incl. GSTIN validation (checksum) | ✅ | |
| Platform admin (Super Admin): organisations, suspend/reactivate | ✅ | |
| App shell: collapsible sidebar, org switcher, command palette (⌘K + record search), theme, notifications bell, SSE realtime | ✅ | |
| Profile management, password change | ✅ | |
| Tests: unit (security, GST, RBAC, tenant registry) + integration (auth, isolation, team) | ✅ | 25 unit + 12 integration passing |

## Phase 2 – Leads, contacts, companies, pipeline ✅

| Item | Status | Notes |
| --- | --- | --- |
| Transactional outbox (`DomainEvent`) + BullMQ dispatch + realtime refresh hints | ✅ | `withEvents()` |
| Leads: CRUD, archive/restore, hard delete, bulk actions (stage/assign/tag/archive/delete) | ✅ | |
| Lead list: search, stage/source/owner/tag/status/duplicate filters, sort, pagination, stage strip | ✅ | URL-driven |
| Duplicate detection (normalised email/phone vs leads & contacts), merge, dismiss | ✅ | |
| Transparent rule-based lead scoring with factor breakdown | ✅ | |
| Lead assignment: manual, auto (rules engine: round robin, workload, location, source, rule-based, manual), availability & capacity | ✅ | row-locked RR pointer |
| Lead source tracking + UTM attribution fields | ✅ | |
| Custom fields (10 types) for leads/contacts/companies/deals | ✅ | |
| Notes, call/meeting logs, pin/edit/delete; unified timeline | ✅ | |
| File attachments (allow-listed types, size limit, auth download) | ✅ | local disk storage |
| CSV import wizard (mapping, duplicate strategy, per-row errors) & CSV export | ✅ | 5,000 rows/import |
| Lead conversion → contact (+company, +deal, customer flag) | ✅ | |
| Contacts & companies (B2B/B2C), LTV, outstanding, purchase history, deals, files, tasks | ✅ | |
| Deals: Kanban drag & drop (dnd-kit, keyboard + menu fallback), list view, won/lost with reasons, reopen, stage history, forecast | ✅ | |
| Settings: lead stages, pipelines & stages, custom fields, tags/sources/lost reasons | ✅ | |
| Tests: conditions, scoring, custom fields (unit); distribution, duplicates, scoping, conversion, import, deals (integration) | ✅ | 55 tests passing |
## Phase 3 – Tasks, calendar, dashboard ✅

| Item | Status | Notes |
| --- | --- | --- |
| Tasks: to-do/call/email/follow-up/meeting, priorities, due dates, recurrence, reminders, completion history | ✅ | reminders are delayed BullMQ jobs |
| Task views (mine/team/overdue/today/upcoming/completed), workload per member | ✅ | |
| Calendar (month/week/agenda) with drag-to-reschedule | ✅ | |
| Google Calendar push sync per user (OAuth, encrypted tokens) | ✅ | ⚠️ deleting a CRM meeting does not delete the Google event yet; needs `GOOGLE_CLIENT_ID/SECRET` |
| Overdue escalation (in-app notifications, optional workflow trigger) | ✅ | maintenance scheduler |
| Dashboard: KPIs, follow-ups, meetings, overdue, pipeline, sources, team, revenue trend, recent activity; date ranges; owner filter | ✅ | all computed from stored data |

## Phase 4 – Automation engine & workflow builder ✅

| Item | Status | Notes |
| --- | --- | --- |
| Visual builder (React Flow): trigger → condition → action → delay → branch, inspector, validation | ✅ | |
| Triggers: lead created/stage/assigned, customer created, deal won/lost/stage, form submitted, email/WhatsApp received, task overdue/completed, quotation accepted, invoice issued/paid, schedule, webhook, inactivity, manual | ✅ | |
| Actions: email, WhatsApp, campaign enrolment, assign, stage, convert, update record, tags, deal, lead, task, follow-up, notify, webhook | ✅ | |
| Immutable versions, activation, test (dry) runs, manual runs, execution history with step outputs and errors, retry/cancel | ✅ | |
| Persistent worker (BullMQ), idempotent steps, delays as delayed jobs, cycle protection (depth 5), per-record throttle | ✅ | |
| Outgoing webhooks (HMAC-signed, SSRF-safe, retries) and signed incoming webhooks | ✅ | |
| Tests: graph validation (unit) + 11 automation integration tests | ✅ | |

## Phase 5 – Communication center & integrations ✅

| Item | Status | Notes |
| --- | --- | --- |
| Inbox: email + WhatsApp threads, filters, unread counts, assignment, status, internal notes, templates, scheduling, delivery status | ✅ | |
| Providers: Resend → SMTP → sandbox (email); WhatsApp Cloud API → sandbox | ✅ | sandbox messages are labelled “Sandbox – not delivered” |
| Compliance: suppression list, marketing consent, WhatsApp 24-hour window + approved template + opt-in, STOP/START, unsubscribe links, List-Unsubscribe | ✅ | |
| Verified webhooks: Meta `X-Hub-Signature-256`, Resend/Svix (5-min tolerance), generic inbound email HMAC | ✅ | |
| Open/click tracking, delivery status that never downgrades | ✅ | |
| Integration Center: Resend, SMTP, WhatsApp, Anthropic, OpenAI, OpenAI-compatible; encrypted write-only secrets, live connection test on save, status, logs | ✅ | SMTP hosts/ports and AI base URLs are SSRF-checked |
| Message templates: email merge tags, WhatsApp templates with placeholder mapping, Meta template sync, preview | ✅ | unmapped placeholders block sending |
| Outgoing/incoming webhook management, delivery log, test ping, retry | ✅ | |
| REST API v1 (leads, contacts, deals, tasks, notes) with scoped, hashed, expiring API keys, per-key rate limit, OpenAPI 3.1 spec | ✅ | `/api/v1/openapi.json` |
| AI layer: configurable providers, PII redaction, usage log, approval of AI-written messages, drafts, summaries + sentiment, record insights, performance summary, natural-language search | ✅ | Anthropic via official SDK (default `claude-opus-5-5`, refusal fallback on); works fully without AI |
| Data & privacy: full JSON export (no secrets), right-to-erasure, organisation deletion; audit log viewer | ✅ | |
| Security headers: nonce CSP (`src/proxy.ts`), frame protection (except `/embed/*`), nosniff, referrer and permissions policies, HSTS in production | ✅ | |
| Tests: communication (13), API/integrations/data privacy (10), AI with fake providers (8) | ✅ | |

## Phase 6 – Marketing automation & lead capture 🟡

| Item | Status | Notes |
| --- | --- | --- |
| Lead capture forms: builder (drag & drop), hosted page, JS embed, UTM capture, allowed domains, honeypot + timing token, rate limits, auto-assignment, workflow trigger | ✅ | built by a delegated agent; 29 unit + 19 integration tests |
| Campaigns: segments (rule builder + live preview), one-time/drip/scheduled campaigns, step editor, pause/resume/cancel, analytics, suppression-list management | 🟡 | built by a delegated agent (UI, services, unit + integration tests); the agent was stopped during its final verification pass – whole-project `tsc` passes, but its browser checks and the full test suite were not re-run before publishing |

## Phase 7 – Products, quotations, invoices, reports 🟡

| Item | Status | Notes |
| --- | --- | --- |
| Products, categories, tax rates; quotations; GST invoices (CGST/SGST/IGST), numbering per FY, payments, PDFs | ✅ | built by a delegated agent; 35 unit + 10 integration tests; invoices are only titled “Tax Invoice” when required GST details are present |
| Reports: sales, revenue, conversion, marketing, employee performance, acquisition, retention, lead sources, automation, forecasting, follow-up effectiveness; filters; CSV and PDF export | 🟡 | built by a delegated agent (report modules, pages, export routes, unit + integration tests); stopped during its final verification pass – whole-project `tsc` passes, browser checks and full test suite not re-run before publishing |

## Phase 8 – AI, security hardening, testing ✅

| Item | Status | Notes |
| --- | --- | --- |
| AI features (drafts with approval, summaries/sentiment, record insights, NL search, performance summary) | ✅ | see Phase 5; tested against fake providers |
| Security headers, CSP nonces, frame policy, SSRF guards, rate limits, audit log, data export/erasure | ✅ | see [docs/SECURITY.md](docs/SECURITY.md) |
| Self-healing maintenance: re-queues delayed workflow steps and outbound messages whose jobs went missing | ✅ | integration-tested |
| Mobile layout: no horizontal overflow at 390 px on all pages | ✅ | measured with Playwright |
| End-to-end test of the full lead-to-revenue scenario (11 steps) through the UI with a running worker | ✅ | `tests/e2e/lead-to-revenue.spec.ts` |

## Phase 9 – Deployment & documentation 🟡

| Item | Status | Notes |
| --- | --- | --- |
| Multi-stage Dockerfile (web standalone, bundled worker, tools) + production Compose (migrate → web/worker) | 🟡 | all three images built successfully (commit 5800d31); compose config validated; running the full container stack end-to-end was not done |
| Health endpoints (`/api/health`, worker health server) | ✅ | |
| README, deployment, integrations, API, backup/restore, security docs; demo accounts; known limitations | ✅ | |

## Verification log

| Date | Phase | Checks |
| --- | --- | --- |
| 2026-12-07 | 1 | `tsc --noEmit` ✅ · `eslint .` ✅ · unit 25/25 ✅ · integration 12/12 ✅ · manual browser login → settings/profile ✅ |
| 2026-12-07 | 2 | `tsc` ✅ · `eslint` ✅ · vitest 55/55 ✅ · browser smoke: leads list/detail, contacts, companies, deals board/detail, settings ✅ |
| 2026-12-07 | 3–4 | `tsc` ✅ · vitest 72/72 ✅ · browser: tasks, calendar, dashboard, workflow builder, live run through worker ✅ |
| 2026-12-07 | 5 (+forms, commerce) | `tsc` ✅ · `eslint` on changed paths ✅ · vitest 196/196 ✅ · browser: integrations (all tabs), API key round trip, templates, data export, audit log, CSP check on 20+ pages without violations ✅ |

| 2026-12-07 | 8 | E2E lead-to-revenue scenario ✅ (1.0 min, real worker) · automation recovery tests 13/13 ✅ · mobile overflow check on all pages ✅ |
| 2026-12-07 | 9 | Docker images (web, worker, tools) built ✅ · `npm audit --omit=dev` 0 vulnerabilities ✅ · whole-project `tsc` ✅ (incl. campaigns + reports) |

## Known limitations / decisions

- Auth.js v5 is still published under the `beta` tag; it is the version that supports the App Router and is pinned exactly.
- Credentials provider requires the JWT strategy; revocation is implemented with a server-side `UserSession` table checked on every request.
- Dates are formatted in the server's time zone; set `TZ` (default `Asia/Kolkata`) on app and worker containers. Relative timestamps tolerate server/browser differences.
- `pg` logs a deprecation warning about concurrent queries inside Prisma's own transaction interpreter (`@prisma/adapter-pg`); application code runs transaction queries sequentially.
- AI: prompts and responses are not stored; only usage metadata. OpenAI-compatible endpoints on private networks need `ALLOW_PRIVATE_AI_BASE_URL=true`.

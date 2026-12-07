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
## Phase 3 – Tasks, calendar, dashboard ⏳
## Phase 4 – Automation engine & workflow builder ⏳
## Phase 5 – Communication center & integrations ⏳
## Phase 6 – Marketing automation & lead capture ⏳
## Phase 7 – Products, quotations, invoices, reports ⏳
## Phase 8 – AI, security hardening, testing ⏳
## Phase 9 – Deployment & documentation ⏳

## Verification log

| Date | Phase | Checks |
| --- | --- | --- |
| 2026-12-07 | 1 | `tsc --noEmit` ✅ · `eslint .` ✅ · unit 25/25 ✅ · integration 12/12 ✅ · manual browser login → settings/profile ✅ |
| 2026-12-07 | 2 | `tsc` ✅ · `eslint` ✅ · vitest 55/55 ✅ · browser smoke: leads list/detail, contacts, companies, deals board/detail, settings ✅ |

## Known limitations / decisions

- Auth.js v5 is still published under the `beta` tag; it is the version that supports the App Router and is pinned exactly.
- Credentials provider requires the JWT strategy; revocation is implemented with a server-side `UserSession` table checked on every request.

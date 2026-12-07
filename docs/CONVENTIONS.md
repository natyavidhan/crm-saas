# Code conventions

How modules are built in this codebase. Read alongside `docs/ARCHITECTURE.md`.

## Layers

| Layer | Location | Rules |
| --- | --- | --- |
| Domain services | `src/server/services/*.service.ts` | Pure server code: **no `next/*` imports** (the worker imports these too). First argument is always `ctx: Ctx` (`src/server/context.ts`). Validate input with zod + `parseInput()` (`src/server/validation.ts`). Authorize with `authorize(ctx, "<permission>")` and record scope with `ownershipFilter(ctx, area)`. Throw `AppError` subclasses from `src/server/errors.ts`. |
| Server actions | `src/server/actions/*.actions.ts` (`"use server"`) | Thin wrappers: `withCtx(async (ctx) => { …service…; revalidatePath(…); return data }, "Toast message")`. Always return `ActionResult`; never throw to the client. Coerce raw args with `String(x)`. |
| Route handlers | `src/app/api/**/route.ts` | For files, exports, PDFs, webhooks, public endpoints. Use `getAppSession()` for auth, `assertSameOrigin()` for cookie-authenticated mutations, `errorResponse()` for errors, `enforceRateLimit()` for public endpoints. |
| Pages | `src/app/(app)/**/page.tsx` (server components) | `const { ctx } = await requirePageSession()`, check permission → `notFound()`. Fetch via services, serialise (Dates → ISO strings, Decimal → string/number) before passing to client components. Pages may only export `default`, `metadata`, `generateMetadata`, etc. |
| Client components | colocated `*.tsx` with `"use client"` | Call actions through `useServerAction()` (`src/hooks/use-server-action.ts`) which shows toasts and exposes `fieldErrors`. Refresh with `router.refresh()` on success. Import server types with `import type` only. |

## Data access

- Use `tenantDb(ctx.organizationId)` for every tenant model; it injects `organizationId` into every query. Use scalar foreign keys (`stageId`), never `connect`, on tenant models. Passing `organizationId: ctx.organizationId` in `create` data is fine (keeps types happy; the extension enforces it anyway).
- Validate every referenced id from user input belongs to the organisation (`findFirst` through `tenantDb`) before writing it.
- Multi-step writes that should trigger automations use `withEvents(ctx, async (tx, emit) => { …; await emit({ type, entityType, entityId, payload }) })` from `src/server/events/events.ts` (transactional outbox). Event types are listed in `EVENT_TYPES`.
- Add timeline entries with `logActivity(tx, ctx, { type, title, leadId|contactId|companyId|dealId })`.
- Audit sensitive changes with `audit(ctx, "entity.action", { type, id }, metadata)`.
- Money: Prisma `Decimal` – convert with `toNumber()` (`src/lib/utils-shared.ts`) for display; format with `formatMoney()` (`src/lib/format.ts`, Indian grouping).

## UI

- shadcn/ui primitives in `src/components/ui` (Radix "nova" style). Use `NativeSelect` for simple selects in forms.
- Shared building blocks: `PageHeader`/`PageBody` (`components/shared/page-header`), `SectionCard`, `ConfirmButton`, `FormMessage`/`FieldErrorText`, list controls (`components/data/list-controls`: `SearchInput`, `FilterSelect`, `SortableHead`, `Pagination`, `BulkBar`), `EmptyState`, CRM pieces in `components/crm/*` (badges, `DetailList`/`DetailItem`/`Panel`/`Stat`, `RecordPicker`, `UserSelect`, `TagPicker`, `Timeline`, `Attachments`).
- Lists are server-rendered from URL search params (`useUrlParams()`), so filters are shareable.
- Every destructive action uses a confirmation dialog. Every async action shows pending state.
- Tokens: `text-muted-foreground`, `bg-card`, `border`, semantic `text-success|warning|info|destructive`, `bg-brand`. No gradients, minimal animation.

## Tests

- Unit: `tests/unit/*.test.ts` (no DB).
- Integration: `tests/integration/*.test.ts` against a real PostgreSQL/Redis (`tests/integration/test-env.ts`). Use `createOrgWithUsers([...roles])` from `tests/integration/factories.ts` to get `users.<ROLE>.ctx`. Override `TEST_DATABASE_URL` / `TEST_REDIS_URL` to isolate parallel runs.
- Run: `npx vitest run --project unit`, `npx vitest run --project integration`.

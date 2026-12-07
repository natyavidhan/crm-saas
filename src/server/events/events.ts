import type { Prisma } from "@/generated/prisma/client";
import { tenantDb, type TenantDb, type TenantTx } from "@/server/db";
import type { Ctx } from "@/server/context";
import { enqueue, jobId } from "@/server/queue/queues";
import { publishRealtime } from "@/server/realtime/publish";

/** Domain events consumed by the automation engine, outgoing webhooks and realtime updates. */
export const EVENT_TYPES = [
  "lead.created",
  "lead.updated",
  "lead.stage_changed",
  "lead.assigned",
  "lead.converted",
  "contact.created",
  "contact.updated",
  "customer.created",
  "company.created",
  "deal.created",
  "deal.stage_changed",
  "deal.won",
  "deal.lost",
  "task.created",
  "task.completed",
  "task.overdue",
  "form.submitted",
  "email.received",
  "whatsapp.received",
  "message.sent",
  "message.failed",
  "webhook.received",
  "customer.inactive",
  "invoice.issued",
  "invoice.paid",
  "quotation.accepted",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface EventInput {
  type: EventType;
  entityType?: string;
  entityId?: string;
  payload?: Record<string, unknown>;
}

/** Which app pages show data affected by an event (for live refresh). */
const REFRESH_PATHS: Partial<Record<string, string[]>> = {
  lead: ["/leads", "/overview"],
  contact: ["/contacts", "/overview"],
  company: ["/companies"],
  deal: ["/deals", "/overview"],
  task: ["/tasks", "/calendar", "/overview"],
  form: ["/forms", "/leads"],
  email: ["/inbox"],
  whatsapp: ["/inbox"],
  message: ["/inbox"],
  invoice: ["/invoices", "/overview"],
  quotation: ["/quotations"],
};

/** Writes an outbox row inside the caller's transaction. */
export async function recordEvent(tx: TenantTx | TenantDb, ctx: Ctx, event: EventInput): Promise<string> {
  const row = await tx.domainEvent.create({
    data: {
      type: event.type,
      entityType: event.entityType,
      entityId: event.entityId,
      payload: (event.payload ?? {}) as Prisma.InputJsonValue,
      depth: ctx.depth ?? 0,
      causationExecutionId: ctx.executionId ?? null,
      actorId: ctx.userId,
    } as Prisma.DomainEventUncheckedCreateInput,
  });
  return row.id;
}

/**
 * Enqueues outbox events after commit (BullMQ de-duplicates on jobId = event id) and pushes
 * realtime refresh hints. A failure here is logged; the maintenance sweeper re-enqueues any
 * event that stays unprocessed, so events are never lost.
 */
export async function dispatchEvents(organizationId: string, ids: string[], types: string[] = []) {
  for (const id of ids) {
    try {
      await enqueue("events", "process", { eventId: id }, { jobId: jobId("evt", id) });
    } catch (error) {
      console.error(`[events] enqueue failed for ${id} (sweeper will retry):`, (error as Error).message);
    }
  }
  const paths = new Set<string>();
  for (const t of types) for (const p of REFRESH_PATHS[t.split(".")[0]!] ?? []) paths.add(p);
  if (paths.size) await publishRealtime(organizationId, { type: "data.changed", paths: [...paths] });
}

type Emit = (event: EventInput) => Promise<void>;

/**
 * Runs `fn` in a tenant-scoped transaction; events emitted through `emit` are written to the
 * outbox atomically with the business data and dispatched once the transaction commits.
 */
export async function withEvents<T>(ctx: Ctx, fn: (tx: TenantTx, emit: Emit) => Promise<T>): Promise<T> {
  const db = tenantDb(ctx.organizationId);
  const ids: string[] = [];
  const types: string[] = [];
  const result = await db.$transaction(
    async (tx) =>
      fn(tx, async (event) => {
        ids.push(await recordEvent(tx, ctx, event));
        types.push(event.type);
      }),
    { timeout: 20_000 },
  );
  await dispatchEvents(ctx.organizationId, ids, types);
  return result;
}

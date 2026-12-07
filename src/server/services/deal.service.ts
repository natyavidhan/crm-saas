import { z } from "zod";
import { addMonths, format, startOfMonth } from "date-fns";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb, type TenantTx } from "@/server/db";
import { authorize, can, ownershipFilter, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit, diffFields } from "@/server/audit";
import { withEvents, type EventInput } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { getCustomFieldDefs, sanitizeCustomFields } from "@/server/services/custom-field.service";
import { notifyUsers } from "@/server/services/notification.service";
import { toNumber } from "@/lib/utils-shared";

const money = z
  .union([z.number(), z.string()])
  .transform((v) => (v === "" ? 0 : Number(v)))
  .refine((v) => Number.isFinite(v) && v >= 0, "Must be a positive amount.");

export const dealInputSchema = z.object({
  title: z.string({ error: "Title is required." }).trim().min(1, "Title is required.").max(200),
  value: money.default(0),
  currency: z.string().trim().length(3).default("INR"),
  pipelineId: z.string().optional(),
  stageId: z.string().optional(),
  probability: z.coerce.number().int().min(0).max(100).optional().nullable(),
  expectedCloseDate: z.coerce.date().optional().nullable(),
  ownerId: z.string().optional().nullable(),
  contactId: z.string().optional().nullable(),
  companyId: z.string().optional().nullable(),
  leadId: z.string().optional().nullable(),
  description: z.string().trim().max(5000).optional().nullable(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

export const dealListSchema = z.object({
  q: z.string().trim().max(200).optional(),
  pipelineId: z.string().optional(),
  stageId: z.string().optional(),
  ownerId: z.string().optional(),
  status: z.enum(["OPEN", "WON", "LOST", "ALL"]).default("ALL"),
  closeFrom: z.string().optional(),
  closeTo: z.string().optional(),
  sort: z.enum(["createdAt", "value", "expectedCloseDate", "title", "updatedAt"]).default("createdAt"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25),
});

async function refs(db: TenantDb | TenantTx, ctx: Ctx, d: { contactId?: string | null; companyId?: string | null; ownerId?: string | null; leadId?: string | null }) {
  if (d.contactId && !(await db.contact.findFirst({ where: { id: d.contactId }, select: { id: true } }))) throw new ValidationError("Unknown contact.", { contactId: ["Unknown contact"] });
  if (d.companyId && !(await db.company.findFirst({ where: { id: d.companyId }, select: { id: true } }))) throw new ValidationError("Unknown company.", { companyId: ["Unknown company"] });
  if (d.leadId && !(await db.lead.findFirst({ where: { id: d.leadId }, select: { id: true } }))) throw new ValidationError("Unknown lead.");
  if (d.ownerId) {
    const m = await prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: d.ownerId, status: "ACTIVE" } });
    if (!m) throw new ValidationError("Owner must be an active team member.", { ownerId: ["Not an active member"] });
  }
}

async function visibleDeal(db: TenantDb | TenantTx, ctx: Ctx, id: string) {
  const deal = await db.deal.findFirst({ where: { id, ...ownershipFilter(ctx, "deals") }, include: { stage: true } });
  if (!deal) throw new NotFoundError("Deal");
  return deal;
}

// ───────────────────────────── Queries ─────────────────────────────

export async function listPipelines(ctx: Ctx) {
  return tenantDb(ctx.organizationId).pipeline.findMany({
    include: { stages: { orderBy: { position: "asc" } } },
    orderBy: [{ isDefault: "desc" }, { position: "asc" }, { name: "asc" }],
  });
}

export async function getBoard(ctx: Ctx, opts: { pipelineId?: string; ownerId?: string; q?: string; closedDays?: number }) {
  authorize(ctx, ["deals.read.all", "deals.read.own"]);
  const db = tenantDb(ctx.organizationId);
  const pipelines = await listPipelines(ctx);
  const pipeline = pipelines.find((p) => p.id === opts.pipelineId) ?? pipelines[0];
  if (!pipeline) return { pipelines, pipeline: null, columns: [] };
  const closedSince = new Date(Date.now() - (opts.closedDays ?? 90) * 86_400_000);
  const where: Prisma.DealWhereInput = {
    pipelineId: pipeline.id,
    archivedAt: null,
    ...ownershipFilter(ctx, "deals"),
    OR: [{ status: "OPEN" }, { closedAt: { gte: closedSince } }],
  };
  if (opts.ownerId === "me") where.ownerId = ctx.userId;
  else if (opts.ownerId) where.AND = [{ ownerId: opts.ownerId }];
  if (opts.q) where.title = { contains: opts.q, mode: "insensitive" };
  const deals = await db.deal.findMany({
    where,
    orderBy: [{ position: "asc" }, { createdAt: "desc" }],
    include: {
      owner: { select: { id: true, name: true } },
      contact: { select: { id: true, firstName: true, lastName: true } },
      company: { select: { id: true, name: true } },
    },
  });
  const columns = pipeline.stages.map((stage) => {
    const items = deals.filter((d) => d.stageId === stage.id);
    const total = items.reduce((s, d) => s + toNumber(d.value), 0);
    const probability = (d: (typeof items)[number]) => (d.probability ?? stage.probability) / 100;
    return {
      stage,
      deals: items,
      total,
      weighted: items.reduce((s, d) => s + toNumber(d.value) * probability(d), 0),
    };
  });
  return { pipelines, pipeline, columns };
}

export async function listDeals(ctx: Ctx, params: z.input<typeof dealListSchema>) {
  authorize(ctx, ["deals.read.all", "deals.read.own"]);
  const p = dealListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.DealWhereInput = { archivedAt: null, ...ownershipFilter(ctx, "deals") };
  if (p.pipelineId) where.pipelineId = p.pipelineId;
  if (p.stageId) where.stageId = p.stageId;
  if (p.status !== "ALL") where.status = p.status;
  if (p.ownerId === "me") where.ownerId = ctx.userId;
  else if (p.ownerId) where.AND = [{ ownerId: p.ownerId }];
  if (p.closeFrom || p.closeTo) {
    where.expectedCloseDate = { ...(p.closeFrom ? { gte: new Date(p.closeFrom) } : {}), ...(p.closeTo ? { lte: new Date(p.closeTo) } : {}) };
  }
  if (p.q) {
    where.OR = [
      { title: { contains: p.q, mode: "insensitive" } },
      { company: { name: { contains: p.q, mode: "insensitive" } } },
      { contact: { firstName: { contains: p.q, mode: "insensitive" } } },
    ];
  }
  const [rows, total, sums] = await Promise.all([
    db.deal.findMany({
      where,
      orderBy: [{ [p.sort]: p.sort === "expectedCloseDate" ? { sort: p.dir, nulls: "last" } : p.dir }, { id: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        stage: { select: { id: true, name: true, color: true, probability: true } },
        pipeline: { select: { id: true, name: true } },
        owner: { select: { id: true, name: true } },
        contact: { select: { id: true, firstName: true, lastName: true } },
        company: { select: { id: true, name: true } },
      },
    }),
    db.deal.count({ where }),
    db.deal.aggregate({ where, _sum: { value: true } }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize, params: p, totalValue: toNumber(sums._sum.value) };
}

export async function getDeal(ctx: Ctx, id: string) {
  authorize(ctx, ["deals.read.all", "deals.read.own"]);
  const db = tenantDb(ctx.organizationId);
  const deal = await db.deal.findFirst({
    where: { id, ...ownershipFilter(ctx, "deals") },
    include: {
      stage: true,
      pipeline: { include: { stages: { orderBy: { position: "asc" } } } },
      owner: { select: { id: true, name: true, email: true } },
      contact: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
      company: { select: { id: true, name: true } },
      lead: { select: { id: true, firstName: true, lastName: true } },
      lostReason: true,
      createdBy: { select: { name: true } },
      stageHistory: {
        include: { fromStage: { select: { name: true } }, toStage: { select: { name: true } }, changedBy: { select: { name: true } } },
        orderBy: { changedAt: "desc" },
      },
      quotations: { orderBy: { createdAt: "desc" } },
      invoices: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!deal) throw new NotFoundError("Deal");
  return deal;
}

// ───────────────────────────── Mutations ─────────────────────────────

export async function createDeal(ctx: Ctx, input: unknown) {
  authorize(ctx, "deals.write");
  const data = parseInput(dealInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const pipeline = await db.pipeline.findFirst({
    where: data.pipelineId ? { id: data.pipelineId } : { isDefault: true },
    include: { stages: { orderBy: { position: "asc" } } },
  });
  if (!pipeline) throw new ValidationError("Choose a pipeline.", { pipelineId: ["Required"] });
  const stage = data.stageId ? pipeline.stages.find((s) => s.id === data.stageId) : pipeline.stages.find((s) => s.type === "OPEN");
  if (!stage) throw new ValidationError("Choose a stage in this pipeline.", { stageId: ["Invalid stage"] });
  if (stage.type !== "OPEN") throw new ValidationError("New deals must start in an open stage.");
  // Users who can only see their own deals must own the deals they create.
  const ownerId = can(ctx, "deals.read.all") ? (data.ownerId === undefined ? ctx.userId : data.ownerId) : ctx.userId;
  await refs(db, ctx, { ...data, ownerId });
  const defs = await getCustomFieldDefs(ctx, "DEAL");
  const customFields = sanitizeCustomFields(defs, data.customFields);
  const minPos = await db.deal.aggregate({ where: { stageId: stage.id }, _min: { position: true } });

  const deal = await withEvents(ctx, async (tx, emit) => {
    const d = await tx.deal.create({
      data: {
        organizationId: ctx.organizationId,
        title: data.title,
        value: data.value,
        currency: data.currency,
        probability: data.probability ?? null,
        expectedCloseDate: data.expectedCloseDate ?? null,
        pipelineId: pipeline.id,
        stageId: stage.id,
        ownerId,
        contactId: data.contactId ?? null,
        companyId: data.companyId ?? null,
        leadId: data.leadId ?? null,
        description: data.description ?? null,
        customFields: customFields as Prisma.InputJsonValue,
        position: (minPos._min.position ?? 1000) - 1,
        stageChangedAt: new Date(),
        createdById: ctx.userId,
      },
    });
    await tx.dealStageHistory.create({ data: { organizationId: ctx.organizationId, dealId: d.id, toStageId: stage.id, changedById: ctx.userId } });
    await logActivity(tx, ctx, { type: "CREATED", title: `Deal created in ${stage.name}`, dealId: d.id, contactId: d.contactId, companyId: d.companyId });
    await emit({ type: "deal.created", entityType: "deal", entityId: d.id, payload: { dealId: d.id, value: data.value, stageId: stage.id } });
    return d;
  });
  if (ownerId && ownerId !== ctx.userId) {
    await notifyUsers(ctx.organizationId, [ownerId], { type: "deal.assigned", title: "Deal assigned to you", body: deal.title, link: `/deals/${deal.id}` });
  }
  return deal;
}

const DEAL_FIELDS = ["title", "value", "currency", "probability", "expectedCloseDate", "ownerId", "contactId", "companyId", "description"] as const;

export async function updateDeal(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "deals.write");
  const data = parseInput(dealInputSchema.partial(), input);
  const db = tenantDb(ctx.organizationId);
  const before = await visibleDeal(db, ctx, id);
  if (data.ownerId !== undefined && !can(ctx, "deals.read.all") && data.ownerId !== ctx.userId) {
    throw new ValidationError("You can only own deals assigned to you.");
  }
  await refs(db, ctx, data);
  const patch: Record<string, unknown> = {};
  for (const k of DEAL_FIELDS) if (k in data) patch[k] = (data as Record<string, unknown>)[k];
  if (data.customFields) {
    const defs = await getCustomFieldDefs(ctx, "DEAL");
    patch.customFields = sanitizeCustomFields(defs, data.customFields, { partial: true, existing: before.customFields as Record<string, unknown> });
  }
  const updated = await withEvents(ctx, async (tx) => {
    const d = await tx.deal.update({ where: { id }, data: patch as Prisma.DealUncheckedUpdateInput });
    const changes = diffFields(before as unknown as Record<string, unknown>, d as unknown as Record<string, unknown>, [...DEAL_FIELDS]);
    if (Object.keys(changes).length) {
      await logActivity(tx, ctx, {
        type: "UPDATED",
        title: `Updated ${Object.keys(changes).map((k) => k.replace(/([A-Z])/g, " $1").toLowerCase()).join(", ")}`,
        dealId: id,
        metadata: { changes },
      });
    }
    return d;
  });
  if (data.stageId && data.stageId !== before.stageId) await moveDeal(ctx, id, { stageId: data.stageId });
  if (data.ownerId && data.ownerId !== before.ownerId && data.ownerId !== ctx.userId) {
    await notifyUsers(ctx.organizationId, [data.ownerId], { type: "deal.assigned", title: "Deal assigned to you", body: updated.title, link: `/deals/${id}` });
  }
  return updated;
}

/** Marks related contact/company as customers the first time a deal is won. */
async function markCustomers(tx: TenantTx, deal: { contactId: string | null; companyId: string | null }, emit: (e: EventInput) => Promise<void>) {
  const now = new Date();
  if (deal.contactId) {
    const res = await tx.contact.updateMany({
      where: { id: deal.contactId, lifecycleStage: { not: "CUSTOMER" } },
      data: { lifecycleStage: "CUSTOMER", customerSince: now },
    });
    if (res.count) await emit({ type: "customer.created", entityType: "contact", entityId: deal.contactId, payload: { contactId: deal.contactId, companyId: deal.companyId } });
  }
  if (deal.companyId) {
    await tx.company.updateMany({ where: { id: deal.companyId, lifecycleStage: { not: "CUSTOMER" } }, data: { lifecycleStage: "CUSTOMER", customerSince: now } });
  }
}

export const moveSchema = z.object({
  stageId: z.string(),
  /** Id of the deal that should come directly after the moved deal (null = end of column). */
  beforeDealId: z.string().nullable().optional(),
  lostReasonId: z.string().nullable().optional(),
  lostReasonNote: z.string().trim().max(1000).nullable().optional(),
});

/** Moves a deal between/within Kanban columns. Entering a WON/LOST stage closes the deal. */
export async function moveDeal(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "deals.write");
  const data = parseInput(moveSchema, input);
  const db = tenantDb(ctx.organizationId);
  const deal = await visibleDeal(db, ctx, id);
  const target = await db.pipelineStage.findFirst({ where: { id: data.stageId, pipelineId: deal.pipelineId } });
  if (!target) throw new ValidationError("That stage belongs to a different pipeline.");
  if (target.type === "LOST" && !data.lostReasonId && deal.stage.type !== "LOST") {
    throw new ValidationError("Choose a reason for losing this deal.", { lostReasonId: ["Required"] });
  }
  if (data.lostReasonId && !(await db.lostReason.findFirst({ where: { id: data.lostReasonId } }))) throw new ValidationError("Unknown lost reason.");

  // Compute a fractional position so a single row update reorders the column.
  let position: number;
  if (data.beforeDealId) {
    const next = await db.deal.findFirst({ where: { id: data.beforeDealId, stageId: target.id }, select: { position: true } });
    const prev = next
      ? await db.deal.findFirst({ where: { stageId: target.id, position: { lt: next.position }, id: { not: id } }, orderBy: { position: "desc" }, select: { position: true } })
      : null;
    position = next ? (prev ? (prev.position + next.position) / 2 : next.position - 1) : 0;
  } else {
    const last = await db.deal.findFirst({ where: { stageId: target.id, id: { not: id } }, orderBy: { position: "desc" }, select: { position: true } });
    position = (last?.position ?? 0) + 1;
  }

  const stageChanged = target.id !== deal.stageId;
  const result = await withEvents(ctx, async (tx, emit) => {
    const now = new Date();
    const patch: Prisma.DealUncheckedUpdateInput = { stageId: target.id, position };
    if (stageChanged) {
      patch.stageChangedAt = now;
      if (target.type === "WON") Object.assign(patch, { status: "WON", wonAt: now, closedAt: now, lostAt: null, lostReasonId: null, lostReasonNote: null });
      else if (target.type === "LOST")
        Object.assign(patch, { status: "LOST", lostAt: now, closedAt: now, wonAt: null, lostReasonId: data.lostReasonId ?? deal.lostReasonId, lostReasonNote: data.lostReasonNote ?? null });
      else if (deal.status !== "OPEN") Object.assign(patch, { status: "OPEN", wonAt: null, lostAt: null, closedAt: null, lostReasonId: null, lostReasonNote: null });
    }
    const updated = await tx.deal.update({ where: { id }, data: patch });
    if (stageChanged) {
      await tx.dealStageHistory.create({
        data: { organizationId: ctx.organizationId, dealId: id, fromStageId: deal.stageId, toStageId: target.id, changedById: ctx.userId },
      });
      const base = { dealId: id, contactId: deal.contactId, companyId: deal.companyId };
      if (target.type === "WON") {
        await logActivity(tx, ctx, { type: "DEAL_WON", title: `Deal won · ${deal.currency} ${toNumber(deal.value).toLocaleString("en-IN")}`, ...base });
        await emit({ type: "deal.won", entityType: "deal", entityId: id, payload: { dealId: id, value: toNumber(deal.value), ownerId: deal.ownerId } });
        await markCustomers(tx, deal, emit);
      } else if (target.type === "LOST") {
        const reason = data.lostReasonId ? await tx.lostReason.findFirst({ where: { id: data.lostReasonId } }) : null;
        await logActivity(tx, ctx, { type: "DEAL_LOST", title: `Deal lost${reason ? ` · ${reason.name}` : ""}`, body: data.lostReasonNote, ...base });
        await emit({ type: "deal.lost", entityType: "deal", entityId: id, payload: { dealId: id, lostReason: reason?.name ?? null } });
      } else {
        await logActivity(tx, ctx, { type: "STAGE_CHANGED", title: `Moved from ${deal.stage.name} to ${target.name}`, ...base });
      }
      await emit({
        type: "deal.stage_changed",
        entityType: "deal",
        entityId: id,
        payload: { dealId: id, fromStageId: deal.stageId, toStageId: target.id, toStage: target.name, toStageType: target.type },
      });
    }
    return updated;
  });
  return result;
}

export async function markDealWon(ctx: Ctx, id: string) {
  const db = tenantDb(ctx.organizationId);
  const deal = await visibleDeal(db, ctx, id);
  const won = await db.pipelineStage.findFirst({ where: { pipelineId: deal.pipelineId, type: "WON" }, orderBy: { position: "asc" } });
  if (!won) throw new ConflictError("This pipeline has no Won stage. Add one in Settings → Pipelines.");
  return moveDeal(ctx, id, { stageId: won.id });
}

export async function markDealLost(ctx: Ctx, id: string, lostReasonId: string, note?: string | null) {
  const db = tenantDb(ctx.organizationId);
  const deal = await visibleDeal(db, ctx, id);
  const lost = await db.pipelineStage.findFirst({ where: { pipelineId: deal.pipelineId, type: "LOST" }, orderBy: { position: "asc" } });
  if (!lost) throw new ConflictError("This pipeline has no Lost stage. Add one in Settings → Pipelines.");
  return moveDeal(ctx, id, { stageId: lost.id, lostReasonId, lostReasonNote: note ?? null });
}

export async function reopenDeal(ctx: Ctx, id: string) {
  const db = tenantDb(ctx.organizationId);
  const deal = await visibleDeal(db, ctx, id);
  const open = await db.pipelineStage.findFirst({ where: { pipelineId: deal.pipelineId, type: "OPEN" }, orderBy: { position: "desc" } });
  if (!open) throw new ConflictError("This pipeline has no open stage.");
  return moveDeal(ctx, id, { stageId: open.id });
}

export async function deleteDeal(ctx: Ctx, id: string) {
  authorize(ctx, "deals.delete");
  const db = tenantDb(ctx.organizationId);
  const deal = await visibleDeal(db, ctx, id);
  await db.deal.delete({ where: { id } });
  await audit(ctx, "deal.deleted", { type: "Deal", id }, { title: deal.title, value: deal.value.toString() });
}

/** Weighted revenue forecast by expected close month for open deals. */
export async function dealForecast(ctx: Ctx, opts: { pipelineId?: string; months?: number } = {}) {
  authorize(ctx, ["deals.read.all", "deals.read.own"]);
  const db = tenantDb(ctx.organizationId);
  const months = opts.months ?? 6;
  const start = startOfMonth(new Date());
  const end = addMonths(start, months);
  const deals = await db.deal.findMany({
    where: {
      status: "OPEN",
      archivedAt: null,
      ...ownershipFilter(ctx, "deals"),
      ...(opts.pipelineId ? { pipelineId: opts.pipelineId } : {}),
      expectedCloseDate: { lt: end },
    },
    select: { value: true, probability: true, expectedCloseDate: true, stage: { select: { probability: true } } },
  });
  const buckets = Array.from({ length: months }, (_, i) => {
    const m = addMonths(start, i);
    return { month: format(m, "yyyy-MM"), label: format(m, "MMM yyyy"), pipeline: 0, weighted: 0, count: 0 };
  });
  let overdue = { pipeline: 0, weighted: 0, count: 0 };
  for (const d of deals) {
    const value = toNumber(d.value);
    const weighted = (value * (d.probability ?? d.stage.probability)) / 100;
    const key = d.expectedCloseDate ? format(d.expectedCloseDate, "yyyy-MM") : null;
    const bucket = buckets.find((b) => b.month === key);
    if (bucket) {
      bucket.pipeline += value;
      bucket.weighted += weighted;
      bucket.count += 1;
    } else if (d.expectedCloseDate && d.expectedCloseDate < start) {
      overdue = { pipeline: overdue.pipeline + value, weighted: overdue.weighted + weighted, count: overdue.count + 1 };
    }
  }
  return { buckets, overdue };
}

export async function getDealFormOptions(ctx: Ctx) {
  const db = tenantDb(ctx.organizationId);
  const [pipelines, lostReasons, customFields] = await Promise.all([
    listPipelines(ctx),
    db.lostReason.findMany({ orderBy: { name: "asc" } }),
    getCustomFieldDefs(ctx, "DEAL"),
  ]);
  return { pipelines, lostReasons, customFields };
}

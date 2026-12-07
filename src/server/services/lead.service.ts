import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb, type TenantTx } from "@/server/db";
import { authorize, can, ownershipFilter, type Ctx } from "@/server/context";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit, diffFields } from "@/server/audit";
import { withEvents, type EventInput } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { getCustomFieldDefs, sanitizeCustomFields } from "@/server/services/custom-field.service";
import { computeLeadScore, leadSignals, refreshLeadScore } from "@/server/services/lead-scoring";
import { decideAssignee } from "@/server/services/assignment.service";
import { notifyRoles, notifyUsers } from "@/server/services/notification.service";
import { fullName, normalizeEmail, normalizePhone, toNumber } from "@/lib/utils-shared";

// ───────────────────────────── Schemas ─────────────────────────────

const str = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

export const leadInputSchema = z.object({
  firstName: z.string({ error: "First name is required." }).trim().min(1, "First name is required.").max(100),
  lastName: str(100),
  email: z
    .string()
    .trim()
    .max(320)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null))
    .refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email."),
  phone: str(32),
  companyName: str(200),
  jobTitle: str(120),
  website: str(300),
  city: str(100),
  state: str(100),
  country: str(100),
  postalCode: str(20),
  stageId: z.string().optional().nullable(),
  sourceId: z.string().optional().nullable(),
  /** user id, null (unassigned) or "auto" (assignment rules) */
  ownerId: z.string().optional().nullable(),
  estimatedValue: z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === "" || v === null || v === undefined ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "Must be a positive number."),
  description: str(5000),
  customFields: z.record(z.string(), z.unknown()).optional(),
  tagIds: z.array(z.string()).max(50).optional(),
  emailOptIn: z.boolean().optional(),
  whatsappOptIn: z.boolean().optional(),
  utmSource: str(200),
  utmMedium: str(200),
  utmCampaign: str(200),
  utmTerm: str(200),
  utmContent: str(200),
  referrer: str(1000),
  landingPage: str(1000),
});
export type LeadInput = z.input<typeof leadInputSchema>;

export const leadListSchema = z.object({
  q: z.string().trim().max(200).optional(),
  stageId: z.string().optional(),
  sourceId: z.string().optional(),
  ownerId: z.string().optional(),
  tagId: z.string().optional(),
  status: z.enum(["ACTIVE", "ARCHIVED", "CONVERTED", "ALL"]).default("ACTIVE"),
  scoreMin: z.coerce.number().int().min(0).max(100).optional(),
  scoreMax: z.coerce.number().int().min(0).max(100).optional(),
  createdFrom: z.string().optional(),
  createdTo: z.string().optional(),
  duplicates: z.enum(["1"]).optional(),
  cfKey: z.string().max(60).optional(),
  cfValue: z.string().max(200).optional(),
  sort: z.enum(["createdAt", "updatedAt", "score", "firstName", "lastActivityAt", "estimatedValue"]).default("createdAt"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25),
});
export type LeadListParams = z.input<typeof leadListSchema>;

// ───────────────────────────── Helpers ─────────────────────────────

async function assertRefs(db: TenantDb | TenantTx, ctx: Ctx, refs: { stageId?: string | null; sourceId?: string | null; ownerId?: string | null; tagIds?: string[] }) {
  if (refs.stageId && !(await db.leadStage.findFirst({ where: { id: refs.stageId }, select: { id: true } }))) {
    throw new ValidationError("Unknown stage.", { stageId: ["Unknown stage"] });
  }
  if (refs.sourceId && !(await db.leadSource.findFirst({ where: { id: refs.sourceId }, select: { id: true } }))) {
    throw new ValidationError("Unknown source.", { sourceId: ["Unknown source"] });
  }
  if (refs.ownerId && refs.ownerId !== "auto") {
    const m = await prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: refs.ownerId, status: "ACTIVE" } });
    if (!m) throw new ValidationError("Owner must be an active team member.", { ownerId: ["Not an active member"] });
  }
  if (refs.tagIds?.length) {
    const count = await db.tag.count({ where: { id: { in: refs.tagIds } } });
    if (count !== new Set(refs.tagIds).size) throw new ValidationError("Unknown tag.");
  }
}

async function getVisibleLead(db: TenantDb | TenantTx, ctx: Ctx, id: string) {
  const lead = await db.lead.findFirst({ where: { id, ...ownershipFilter(ctx, "leads") } });
  if (!lead) throw new NotFoundError("Lead");
  return lead;
}

export async function findDuplicateCandidates(
  db: TenantDb | TenantTx,
  input: { email?: string | null; phone?: string | null },
  excludeLeadId?: string,
) {
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  if (!email && !phone) return { leads: [], contacts: [] };
  const or = [...(email ? [{ emailNormalized: email }] : []), ...(phone ? [{ phoneNormalized: phone }] : [])];
  const [leads, contacts] = await Promise.all([
    db.lead.findMany({
      where: { OR: or, ...(excludeLeadId ? { id: { not: excludeLeadId } } : {}), status: { not: "ARCHIVED" } },
      select: { id: true, firstName: true, lastName: true, email: true, phone: true, status: true, ownerId: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: 10,
    }),
    db.contact.findMany({
      where: { OR: or, archivedAt: null },
      select: { id: true, firstName: true, lastName: true, email: true, phone: true },
      take: 10,
    }),
  ]);
  return { leads, contacts };
}

/** Applies the assignment decision for a lead inside a transaction. */
async function applyAssignment(tx: TenantTx, ctx: Ctx, leadId: string, ownerId: string | null, reason: string, emit: (e: EventInput) => Promise<void>) {
  await tx.lead.update({ where: { id: leadId }, data: { ownerId, assignedAt: ownerId ? new Date() : null } });
  await logActivity(tx, ctx, { type: "ASSIGNED", title: reason, leadId, metadata: { ownerId } });
  if (ownerId) await emit({ type: "lead.assigned", entityType: "lead", entityId: leadId, payload: { leadId, ownerId } });
}

// ───────────────────────────── Queries ─────────────────────────────

export function buildLeadWhere(ctx: Ctx, p: z.infer<typeof leadListSchema>): Prisma.LeadWhereInput {
  const where: Prisma.LeadWhereInput = { ...ownershipFilter(ctx, "leads") };
  if (p.status !== "ALL") where.status = p.status;
  if (p.stageId) where.stageId = p.stageId;
  if (p.sourceId) where.sourceId = p.sourceId;
  if (p.ownerId === "me") where.ownerId = ctx.userId;
  else if (p.ownerId === "unassigned") where.ownerId = null;
  else if (p.ownerId) where.AND = [{ ownerId: p.ownerId }];
  if (p.tagId) where.tags = { some: { tagId: p.tagId } };
  if (p.scoreMin !== undefined || p.scoreMax !== undefined) where.score = { gte: p.scoreMin, lte: p.scoreMax };
  if (p.createdFrom || p.createdTo) {
    where.createdAt = {
      ...(p.createdFrom ? { gte: new Date(p.createdFrom) } : {}),
      ...(p.createdTo ? { lte: new Date(`${p.createdTo}T23:59:59.999Z`) } : {}),
    };
  }
  if (p.duplicates) where.duplicateOfId = { not: null };
  if (p.cfKey && p.cfValue) where.customFields = { path: [p.cfKey], string_contains: p.cfValue };
  if (p.q) {
    const q = p.q;
    const digits = q.replace(/\D/g, "");
    where.OR = [
      { firstName: { contains: q, mode: "insensitive" } },
      { lastName: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      { companyName: { contains: q, mode: "insensitive" } },
      { city: { contains: q, mode: "insensitive" } },
      ...(digits.length >= 4 ? [{ phoneNormalized: { contains: digits } }] : []),
    ];
  }
  return where;
}

export async function listLeads(ctx: Ctx, params: LeadListParams) {
  authorize(ctx, ["leads.read.all", "leads.read.own"]);
  const p = leadListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where = buildLeadWhere(ctx, p);
  const orderBy: Prisma.LeadOrderByWithRelationInput[] = [
    { [p.sort]: p.sort === "lastActivityAt" || p.sort === "estimatedValue" ? { sort: p.dir, nulls: "last" } : p.dir },
    { id: "asc" },
  ];
  const [rows, total] = await Promise.all([
    db.lead.findMany({
      where,
      orderBy,
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        stage: { select: { id: true, name: true, color: true, type: true } },
        source: { select: { id: true, name: true } },
        owner: { select: { id: true, name: true } },
        tags: { include: { tag: { select: { id: true, name: true, color: true } } } },
      },
    }),
    db.lead.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize, params: p };
}

export async function getLead(ctx: Ctx, id: string) {
  authorize(ctx, ["leads.read.all", "leads.read.own"]);
  const db = tenantDb(ctx.organizationId);
  const lead = await db.lead.findFirst({
    where: { id, ...ownershipFilter(ctx, "leads") },
    include: {
      stage: true,
      source: true,
      owner: { select: { id: true, name: true, email: true } },
      createdBy: { select: { id: true, name: true } },
      tags: { include: { tag: true } },
      duplicateOf: { select: { id: true, firstName: true, lastName: true } },
      convertedContact: { select: { id: true, firstName: true, lastName: true } },
      convertedDeal: { select: { id: true, title: true } },
      stageHistory: { include: { fromStage: { select: { name: true } }, toStage: { select: { name: true } }, changedBy: { select: { name: true } } }, orderBy: { changedAt: "desc" }, take: 20 },
    },
  });
  if (!lead) throw new NotFoundError("Lead");
  const [duplicates, signals] = await Promise.all([findDuplicateCandidates(db, lead, lead.id), leadSignals(db, lead.id)]);
  const scoring = signals ? computeLeadScore(signals) : { score: lead.score, factors: [] };
  return { lead, duplicates, scoring };
}

// ───────────────────────────── Mutations ─────────────────────────────

export interface CreateLeadOptions {
  origin?: "manual" | "form" | "import" | "api" | "automation";
  formId?: string;
  /** Override actor-based owner restrictions (public form submissions). */
  trusted?: boolean;
}

export async function createLead(ctx: Ctx, input: unknown, opts: CreateLeadOptions = {}) {
  if (!opts.trusted) authorize(ctx, "leads.create");
  const data = parseInput(leadInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const defs = await getCustomFieldDefs(ctx, "LEAD");
  const customFields = sanitizeCustomFields(defs, data.customFields);

  // Owner rules: without leads.assign a user can only create leads for themselves.
  let ownerRequest = data.ownerId === undefined ? (ctx.actorType === "USER" && !can(ctx, "leads.read.all") ? ctx.userId : "auto") : data.ownerId;
  if (ctx.actorType === "USER" && !opts.trusted && !can(ctx, "leads.assign")) ownerRequest = ctx.userId;
  await assertRefs(db, ctx, { stageId: data.stageId, sourceId: data.sourceId, ownerId: ownerRequest, tagIds: data.tagIds });

  const stageId =
    data.stageId ??
    (await db.leadStage.findFirst({ where: { isDefault: true }, select: { id: true } }))?.id ??
    (await db.leadStage.findFirst({ where: { type: "OPEN" }, orderBy: { position: "asc" }, select: { id: true } }))?.id;
  if (!stageId) throw new ConflictError("Configure at least one lead stage first.");

  const duplicates = await findDuplicateCandidates(db, data);
  const { tagIds, ownerId: _ignored, customFields: _cf, ...fields } = data;

  const result = await withEvents(ctx, async (tx, emit) => {
    const lead = await tx.lead.create({
      data: {
        ...fields,
        estimatedValue: fields.estimatedValue,
        emailNormalized: normalizeEmail(fields.email),
        phoneNormalized: normalizePhone(fields.phone),
        stageId,
        customFields: customFields as Prisma.InputJsonValue,
        duplicateOfId: duplicates.leads[0]?.id ?? null,
        createdById: ctx.actorType === "USER" ? ctx.userId : null,
        stageChangedAt: new Date(),
        emailOptIn: fields.emailOptIn ?? false,
        whatsappOptIn: fields.whatsappOptIn ?? false,
        tags: tagIds?.length ? { create: [...new Set(tagIds)].map((tagId) => ({ tagId })) } : undefined,
      } as Prisma.LeadUncheckedCreateInput,
    });
    await tx.leadStageHistory.create({ data: { leadId: lead.id, toStageId: stageId, changedById: ctx.userId } as never });
    const originLabel = { manual: "Lead created", form: "Lead captured from form", import: "Lead imported", api: "Lead created via API", automation: "Lead created by automation" };
    await logActivity(tx, ctx, {
      type: "CREATED",
      title: originLabel[opts.origin ?? "manual"],
      leadId: lead.id,
      metadata: { origin: opts.origin ?? "manual", formId: opts.formId, duplicateOf: lead.duplicateOfId },
    });
    await emit({
      type: "lead.created",
      entityType: "lead",
      entityId: lead.id,
      payload: { leadId: lead.id, origin: opts.origin ?? "manual", formId: opts.formId ?? null, sourceId: lead.sourceId },
    });

    let assignedTo: string | null = null;
    if (ownerRequest === "auto") {
      const decision = await decideAssignee(tx, ctx, lead.id);
      assignedTo = decision.userId;
      await applyAssignment(tx, ctx, lead.id, decision.userId, decision.reason, emit);
    } else if (ownerRequest) {
      assignedTo = ownerRequest;
      await applyAssignment(tx, ctx, lead.id, ownerRequest, "Assigned on creation", emit);
    }
    await refreshLeadScore(tx, lead.id);
    // Return the persisted state (owner and score are set after the initial insert).
    return { lead: await tx.lead.findFirstOrThrow({ where: { id: lead.id } }), assignedTo };
  });

  if (result.assignedTo && result.assignedTo !== ctx.userId) {
    await notifyUsers(ctx.organizationId, [result.assignedTo], {
      type: "lead.assigned",
      title: "New lead assigned to you",
      body: `${fullName(result.lead.firstName, result.lead.lastName)}${result.lead.companyName ? ` · ${result.lead.companyName}` : ""}`,
      link: `/leads/${result.lead.id}`,
    });
  } else if (!result.assignedTo && ownerRequest === "auto") {
    await notifyRoles(ctx.organizationId, ["SALES_MANAGER", "ORG_ADMIN"], {
      type: "lead.unassigned",
      title: "New unassigned lead",
      body: `${fullName(result.lead.firstName, result.lead.lastName)} needs an owner.`,
      link: `/leads/${result.lead.id}`,
    });
  }
  return { lead: result.lead, duplicates, assignedTo: result.assignedTo };
}

const UPDATABLE = [
  "firstName", "lastName", "email", "phone", "companyName", "jobTitle", "website", "city", "state", "country", "postalCode",
  "sourceId", "estimatedValue", "description", "emailOptIn", "whatsappOptIn",
] as const;

export async function updateLead(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "leads.update");
  const data = parseInput(leadInputSchema.partial(), input);
  const db = tenantDb(ctx.organizationId);
  const before = await getVisibleLead(db, ctx, id);
  await assertRefs(db, ctx, { stageId: data.stageId, sourceId: data.sourceId, tagIds: data.tagIds });
  const defs = data.customFields ? await getCustomFieldDefs(ctx, "LEAD") : [];
  const customFields = data.customFields
    ? sanitizeCustomFields(defs, data.customFields, { partial: true, existing: before.customFields as Record<string, unknown> })
    : undefined;

  const patch: Record<string, unknown> = {};
  for (const key of UPDATABLE) if (key in data) patch[key] = (data as Record<string, unknown>)[key];
  if ("email" in patch) patch.emailNormalized = normalizeEmail(patch.email as string | null);
  if ("phone" in patch) patch.phoneNormalized = normalizePhone(patch.phone as string | null);
  if (customFields) patch.customFields = customFields;

  const updated = await withEvents(ctx, async (tx, emit) => {
    const lead = await tx.lead.update({ where: { id }, data: patch as Prisma.LeadUncheckedUpdateInput });
    const changes = diffFields(before as unknown as Record<string, unknown>, lead as unknown as Record<string, unknown>, [...UPDATABLE, "customFields"]);
    if (Object.keys(changes).length) {
      await logActivity(tx, ctx, {
        type: "UPDATED",
        title: `Updated ${Object.keys(changes).map((k) => k.replace(/([A-Z])/g, " $1").toLowerCase()).join(", ")}`,
        leadId: id,
        metadata: { changes },
      });
      await emit({ type: "lead.updated", entityType: "lead", entityId: id, payload: { leadId: id, changes: Object.keys(changes) } });
    }
    if (data.tagIds) await setTagsTx(tx, id, data.tagIds);
    if (data.stageId && data.stageId !== before.stageId) await changeStageTx(tx, ctx, before, data.stageId, emit);
    await refreshLeadScore(tx, id);
    return lead;
  });
  if (data.ownerId !== undefined && data.ownerId !== before.ownerId) await assignLead(ctx, id, data.ownerId);
  return updated;
}

async function changeStageTx(tx: TenantTx, ctx: Ctx, lead: { id: string; stageId: string }, stageId: string, emit: (e: EventInput) => Promise<void>) {
  const from = await tx.leadStage.findFirst({ where: { id: lead.stageId } });
  const to = await tx.leadStage.findFirst({ where: { id: stageId } });
  if (!to) throw new ValidationError("Unknown stage.");
  await tx.lead.update({ where: { id: lead.id }, data: { stageId, stageChangedAt: new Date() } });
  await tx.leadStageHistory.create({ data: { leadId: lead.id, fromStageId: lead.stageId, toStageId: stageId, changedById: ctx.userId } as never });
  await logActivity(tx, ctx, {
    type: "STAGE_CHANGED",
    title: `Stage changed from ${from?.name ?? "—"} to ${to.name}`,
    leadId: lead.id,
    metadata: { fromStageId: lead.stageId, toStageId: stageId },
  });
  await emit({
    type: "lead.stage_changed",
    entityType: "lead",
    entityId: lead.id,
    payload: { leadId: lead.id, fromStageId: lead.stageId, toStageId: stageId, fromStage: from?.name, toStage: to.name, toStageType: to.type },
  });
}

export async function changeLeadStage(ctx: Ctx, id: string, stageId: string) {
  authorize(ctx, "leads.update");
  const db = tenantDb(ctx.organizationId);
  const lead = await getVisibleLead(db, ctx, id);
  if (lead.stageId === stageId) return lead;
  await withEvents(ctx, async (tx, emit) => {
    await changeStageTx(tx, ctx, lead, stageId, emit);
    await refreshLeadScore(tx, id);
  });
  return db.lead.findFirstOrThrow({ where: { id } });
}

/** Assigns a lead to a member, to nobody (null) or via the distribution rules ("auto"). */
export async function assignLead(ctx: Ctx, id: string, ownerId: string | null | "auto") {
  authorize(ctx, "leads.assign");
  const db = tenantDb(ctx.organizationId);
  const lead = await getVisibleLead(db, ctx, id);
  await assertRefs(db, ctx, { ownerId: ownerId === "auto" ? null : ownerId });
  const res = await withEvents(ctx, async (tx, emit) => {
    if (ownerId === "auto") {
      const d = await decideAssignee(tx, ctx, id);
      await applyAssignment(tx, ctx, id, d.userId, d.reason, emit);
      return d.userId;
    }
    const name = ownerId ? (await prisma.user.findUnique({ where: { id: ownerId }, select: { name: true } }))?.name : null;
    await applyAssignment(tx, ctx, id, ownerId, ownerId ? `Assigned to ${name}` : "Unassigned", emit);
    return ownerId;
  });
  if (res && res !== ctx.userId && res !== lead.ownerId) {
    await notifyUsers(ctx.organizationId, [res], {
      type: "lead.assigned",
      title: "Lead assigned to you",
      body: fullName(lead.firstName, lead.lastName),
      link: `/leads/${id}`,
    });
  }
  return res;
}

async function setTagsTx(tx: TenantTx, leadId: string, tagIds: string[]) {
  const unique = [...new Set(tagIds)];
  await tx.leadTag.deleteMany({ where: { leadId, tagId: { notIn: unique } } });
  if (unique.length) await tx.leadTag.createMany({ data: unique.map((tagId) => ({ leadId, tagId })), skipDuplicates: true });
}

export async function setLeadTags(ctx: Ctx, id: string, tagIds: string[]) {
  authorize(ctx, "leads.update");
  const db = tenantDb(ctx.organizationId);
  await getVisibleLead(db, ctx, id);
  await assertRefs(db, ctx, { tagIds });
  await db.$transaction(async (tx) => setTagsTx(tx, id, tagIds));
}

const bulkSchema = z.object({
  ids: z.array(z.string()).min(1).max(500),
  action: z.enum(["stage", "assign", "addTag", "removeTag", "archive", "restore", "delete"]),
  value: z.string().nullable().optional(),
});

export async function bulkLeadAction(ctx: Ctx, input: unknown) {
  const { ids, action, value } = parseInput(bulkSchema, input);
  const db = tenantDb(ctx.organizationId);
  const visible = await db.lead.findMany({ where: { id: { in: ids }, ...ownershipFilter(ctx, "leads") }, select: { id: true } });
  const visibleIds = visible.map((l) => l.id);
  if (!visibleIds.length) throw new NotFoundError("Leads");
  switch (action) {
    case "stage":
      authorize(ctx, "leads.update");
      if (!value) throw new ValidationError("Choose a stage.");
      for (const id of visibleIds) await changeLeadStage(ctx, id, value);
      break;
    case "assign":
      authorize(ctx, "leads.assign");
      for (const id of visibleIds) await assignLead(ctx, id, value === "auto" ? "auto" : value || null);
      break;
    case "addTag":
    case "removeTag":
      authorize(ctx, "leads.update");
      if (!value) throw new ValidationError("Choose a tag.");
      await assertRefs(db, ctx, { tagIds: [value] });
      if (action === "addTag") await db.leadTag.createMany({ data: visibleIds.map((leadId) => ({ leadId, tagId: value })), skipDuplicates: true });
      else await db.leadTag.deleteMany({ where: { leadId: { in: visibleIds }, tagId: value } });
      break;
    case "archive":
      authorize(ctx, "leads.delete");
      await db.lead.updateMany({ where: { id: { in: visibleIds }, status: "ACTIVE" }, data: { status: "ARCHIVED", archivedAt: new Date() } });
      break;
    case "restore":
      authorize(ctx, "leads.delete");
      await db.lead.updateMany({ where: { id: { in: visibleIds }, status: "ARCHIVED" }, data: { status: "ACTIVE", archivedAt: null } });
      break;
    case "delete":
      authorize(ctx, "leads.delete");
      await db.lead.deleteMany({ where: { id: { in: visibleIds } } });
      break;
  }
  await audit(ctx, `lead.bulk_${action}`, { type: "Lead" }, { count: visibleIds.length, value });
  return { affected: visibleIds.length };
}

export async function archiveLead(ctx: Ctx, id: string, archived: boolean) {
  return bulkLeadAction(ctx, { ids: [id], action: archived ? "archive" : "restore" });
}

export async function deleteLead(ctx: Ctx, id: string) {
  authorize(ctx, "leads.delete");
  const db = tenantDb(ctx.organizationId);
  const lead = await getVisibleLead(db, ctx, id);
  await db.lead.delete({ where: { id } });
  await audit(ctx, "lead.deleted", { type: "Lead", id }, { name: fullName(lead.firstName, lead.lastName), email: lead.email });
}

// ───────────────────────────── Conversion & merge ─────────────────────────────

export const convertSchema = z.object({
  createCompany: z.boolean().default(true),
  createDeal: z.boolean().default(true),
  dealTitle: z.string().trim().max(200).optional(),
  dealValue: z.coerce.number().min(0).optional(),
  pipelineId: z.string().optional(),
  markAsCustomer: z.boolean().default(false),
  existingContactId: z.string().optional(),
});

export async function convertLead(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "leads.update");
  authorize(ctx, "contacts.write");
  const opts = parseInput(convertSchema, input ?? {});
  if (opts.createDeal) authorize(ctx, "deals.write");
  const db = tenantDb(ctx.organizationId);
  const lead = await db.lead.findFirst({
    where: { id, ...ownershipFilter(ctx, "leads") },
    include: { tags: true },
  });
  if (!lead) throw new NotFoundError("Lead");
  if (lead.status === "CONVERTED") throw new ConflictError("This lead has already been converted.");

  const pipeline = opts.createDeal
    ? await db.pipeline.findFirst({
        where: opts.pipelineId ? { id: opts.pipelineId } : { isDefault: true },
        include: { stages: { where: { type: "OPEN" }, orderBy: { position: "asc" }, take: 1 } },
      })
    : null;
  if (opts.createDeal && (!pipeline || !pipeline.stages[0])) throw new ValidationError("Choose a pipeline with at least one open stage.");

  const contactDefs = await getCustomFieldDefs(ctx, "CONTACT");
  const contactCustom = Object.fromEntries(
    Object.entries((lead.customFields as Record<string, unknown>) ?? {}).filter(([k]) => contactDefs.some((d) => d.key === k)),
  );

  const result = await withEvents(ctx, async (tx, emit) => {
    let companyId: string | null = null;
    if (opts.createCompany && lead.companyName) {
      const existing = await tx.company.findFirst({ where: { name: { equals: lead.companyName, mode: "insensitive" }, archivedAt: null } });
      if (existing) companyId = existing.id;
      else {
        const company = await tx.company.create({
          data: {
            name: lead.companyName,
            website: lead.website,
            city: lead.city,
            state: lead.state,
            country: lead.country,
            ownerId: lead.ownerId,
            createdById: ctx.userId,
          } as Prisma.CompanyUncheckedCreateInput,
        });
        companyId = company.id;
        await logActivity(tx, ctx, { type: "CREATED", title: "Company created from lead conversion", companyId });
        await emit({ type: "company.created", entityType: "company", entityId: companyId, payload: { companyId, leadId: id } });
      }
    }

    let contactId = opts.existingContactId ?? null;
    if (contactId) {
      const existing = await tx.contact.findFirst({ where: { id: contactId } });
      if (!existing) throw new ValidationError("Contact not found.");
    } else {
      const contact = await tx.contact.create({
        data: {
          firstName: lead.firstName,
          lastName: lead.lastName,
          email: lead.email,
          emailNormalized: lead.emailNormalized,
          phone: lead.phone,
          phoneNormalized: lead.phoneNormalized,
          jobTitle: lead.jobTitle,
          city: lead.city,
          state: lead.state,
          country: lead.country,
          postalCode: lead.postalCode,
          companyId,
          ownerId: lead.ownerId,
          sourceId: lead.sourceId,
          emailOptIn: lead.emailOptIn,
          emailOptInAt: lead.emailOptIn ? new Date() : null,
          whatsappOptIn: lead.whatsappOptIn,
          whatsappOptInAt: lead.whatsappOptIn ? new Date() : null,
          customFields: contactCustom as Prisma.InputJsonValue,
          lifecycleStage: opts.markAsCustomer ? "CUSTOMER" : "PROSPECT",
          customerSince: opts.markAsCustomer ? new Date() : null,
          createdById: ctx.userId,
          tags: lead.tags.length ? { create: lead.tags.map((t) => ({ tagId: t.tagId })) } : undefined,
        } as Prisma.ContactUncheckedCreateInput,
      });
      contactId = contact.id;
      await emit({ type: "contact.created", entityType: "contact", entityId: contactId, payload: { contactId, leadId: id } });
    }
    if (opts.markAsCustomer) {
      if (companyId) await tx.company.updateMany({ where: { id: companyId, lifecycleStage: { not: "CUSTOMER" } }, data: { lifecycleStage: "CUSTOMER", customerSince: new Date() } });
      await emit({ type: "customer.created", entityType: "contact", entityId: contactId, payload: { contactId, companyId, leadId: id } });
    }

    let dealId: string | null = null;
    if (opts.createDeal && pipeline) {
      const stage = pipeline.stages[0]!;
      const deal = await tx.deal.create({
        data: {
          title: opts.dealTitle || `${lead.companyName || fullName(lead.firstName, lead.lastName)} – new deal`,
          value: opts.dealValue ?? (lead.estimatedValue ? toNumber(lead.estimatedValue) : 0),
          pipelineId: pipeline.id,
          stageId: stage.id,
          ownerId: lead.ownerId ?? ctx.userId,
          contactId,
          companyId,
          leadId: id,
          stageChangedAt: new Date(),
          createdById: ctx.userId,
        } as Prisma.DealUncheckedCreateInput,
      });
      dealId = deal.id;
      await tx.dealStageHistory.create({ data: { dealId, toStageId: stage.id, changedById: ctx.userId } as never });
      await logActivity(tx, ctx, { type: "CREATED", title: "Deal created from lead conversion", dealId, contactId });
      await emit({ type: "deal.created", entityType: "deal", entityId: dealId, payload: { dealId, leadId: id, contactId } });
    }

    await tx.lead.update({
      where: { id },
      data: { status: "CONVERTED", convertedAt: new Date(), convertedContactId: opts.existingContactId ? null : contactId, convertedDealId: dealId },
    });
    await tx.conversation.updateMany({ where: { leadId: id, contactId: null }, data: { contactId } });
    await tx.task.updateMany({ where: { leadId: id, contactId: null }, data: { contactId } });
    await logActivity(tx, ctx, { type: "CONVERTED", title: "Lead converted to contact", leadId: id, contactId, metadata: { contactId, companyId, dealId } });
    await emit({ type: "lead.converted", entityType: "lead", entityId: id, payload: { leadId: id, contactId, companyId, dealId } });
    return { contactId: contactId!, companyId, dealId };
  });
  await audit(ctx, "lead.converted", { type: "Lead", id }, result);
  return result;
}

const MERGE_FIELDS = ["lastName", "email", "phone", "companyName", "jobTitle", "website", "city", "state", "country", "postalCode", "sourceId", "estimatedValue", "description"] as const;

/** Merges `duplicateId` into `primaryId`: fills blanks, moves related records, deletes the duplicate. */
export async function mergeLeads(ctx: Ctx, primaryId: string, duplicateId: string) {
  authorize(ctx, "leads.update");
  authorize(ctx, "leads.delete");
  if (primaryId === duplicateId) throw new ValidationError("Choose two different leads.");
  const db = tenantDb(ctx.organizationId);
  const [primary, dup] = await Promise.all([getVisibleLead(db, ctx, primaryId), getVisibleLead(db, ctx, duplicateId)]);
  await withEvents(ctx, async (tx) => {
    const patch: Record<string, unknown> = {};
    for (const f of MERGE_FIELDS) if (!primary[f] && dup[f]) patch[f] = dup[f];
    if (patch.email) patch.emailNormalized = normalizeEmail(patch.email as string);
    if (patch.phone) patch.phoneNormalized = normalizePhone(patch.phone as string);
    patch.customFields = { ...(dup.customFields as object), ...(primary.customFields as object) };
    patch.duplicateOfId = null;
    await tx.lead.update({ where: { id: primaryId }, data: patch as Prisma.LeadUncheckedUpdateInput });
    await tx.activity.updateMany({ where: { leadId: duplicateId }, data: { leadId: primaryId } });
    await tx.task.updateMany({ where: { leadId: duplicateId }, data: { leadId: primaryId } });
    await tx.attachment.updateMany({ where: { leadId: duplicateId }, data: { leadId: primaryId } });
    await tx.formSubmission.updateMany({ where: { leadId: duplicateId }, data: { leadId: primaryId } });
    await tx.conversation.updateMany({ where: { leadId: duplicateId }, data: { leadId: primaryId } });
    const dupTags = await tx.leadTag.findMany({ where: { leadId: duplicateId } });
    if (dupTags.length) await tx.leadTag.createMany({ data: dupTags.map((t) => ({ leadId: primaryId, tagId: t.tagId })), skipDuplicates: true });
    await tx.lead.updateMany({ where: { duplicateOfId: duplicateId }, data: { duplicateOfId: primaryId } });
    await tx.lead.delete({ where: { id: duplicateId } });
    await logActivity(tx, ctx, {
      type: "UPDATED",
      title: `Merged duplicate lead ${fullName(dup.firstName, dup.lastName)}`,
      leadId: primaryId,
      metadata: { mergedLeadId: duplicateId },
    });
    await refreshLeadScore(tx, primaryId);
  });
  await audit(ctx, "lead.merged", { type: "Lead", id: primaryId }, { duplicateId });
}

export async function dismissDuplicate(ctx: Ctx, id: string) {
  authorize(ctx, "leads.update");
  const db = tenantDb(ctx.organizationId);
  await getVisibleLead(db, ctx, id);
  await db.lead.update({ where: { id }, data: { duplicateOfId: null } });
}

// ───────────────────────────── Import / export ─────────────────────────────

export const IMPORT_FIELDS = [
  { key: "firstName", label: "First name" },
  { key: "lastName", label: "Last name" },
  { key: "fullName", label: "Full name (split automatically)" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "companyName", label: "Company" },
  { key: "jobTitle", label: "Job title" },
  { key: "website", label: "Website" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "country", label: "Country" },
  { key: "postalCode", label: "Postal code" },
  { key: "estimatedValue", label: "Estimated value" },
  { key: "description", label: "Description / notes" },
  { key: "source", label: "Source (name)" },
  { key: "stage", label: "Stage (name)" },
  { key: "tags", label: "Tags (comma separated)" },
] as const;

export const importSchema = z.object({
  rows: z.array(z.record(z.string(), z.string().nullable().optional())).min(1).max(5000),
  mapping: z.record(z.string(), z.string()),
  duplicateStrategy: z.enum(["skip", "update", "create"]).default("skip"),
  ownerId: z.string().nullable().optional(),
  sourceId: z.string().nullable().optional(),
  tagIds: z.array(z.string()).default([]),
});

export interface ImportSummary {
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: { row: number; error: string }[];
}

export async function importLeads(ctx: Ctx, input: unknown): Promise<ImportSummary> {
  authorize(ctx, "leads.import");
  authorize(ctx, "leads.create");
  const data = parseInput(importSchema, input);
  const db = tenantDb(ctx.organizationId);
  const [stages, sources, tags, importSource] = await Promise.all([
    db.leadStage.findMany(),
    db.leadSource.findMany(),
    db.tag.findMany(),
    db.leadSource.findFirst({ where: { name: "Import" } }),
  ]);
  const customDefs = await getCustomFieldDefs(ctx, "LEAD");
  const summary: ImportSummary = { total: data.rows.length, created: 0, updated: 0, skipped: 0, failed: [] };

  for (let i = 0; i < data.rows.length; i++) {
    const raw = data.rows[i]!;
    const rec: Record<string, string> = {};
    for (const [header, target] of Object.entries(data.mapping)) {
      const v = raw[header];
      if (target && v !== undefined && v !== null && String(v).trim() !== "") rec[target] = String(v).trim();
    }
    try {
      if (rec.fullName && !rec.firstName) {
        const parts = rec.fullName.split(/\s+/);
        rec.firstName = parts.shift()!;
        if (!rec.lastName && parts.length) rec.lastName = parts.join(" ");
      }
      if (!rec.firstName && rec.email) rec.firstName = rec.email.split("@")[0]!;
      if (!rec.firstName) throw new Error("Missing first name (or full name / email)");
      const stage = rec.stage ? stages.find((s) => s.name.toLowerCase() === rec.stage!.toLowerCase()) : undefined;
      if (rec.stage && !stage) throw new Error(`Unknown stage "${rec.stage}"`);
      let sourceId = data.sourceId ?? importSource?.id ?? null;
      if (rec.source) {
        let source = sources.find((s) => s.name.toLowerCase() === rec.source!.toLowerCase());
        if (!source) {
          source = await db.leadSource.create({ data: { name: rec.source.slice(0, 80) } as never });
          sources.push(source);
        }
        sourceId = source.id;
      }
      const rowTagIds = [...data.tagIds];
      if (rec.tags) {
        for (const name of rec.tags.split(",").map((t) => t.trim()).filter(Boolean)) {
          let tag = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
          if (!tag) {
            tag = await db.tag.create({ data: { name: name.slice(0, 50) } as never });
            tags.push(tag);
          }
          rowTagIds.push(tag.id);
        }
      }
      const custom: Record<string, unknown> = {};
      for (const def of customDefs) if (rec[`cf:${def.key}`]) custom[def.key] = rec[`cf:${def.key}`];

      const payload = {
        firstName: rec.firstName,
        lastName: rec.lastName,
        email: rec.email,
        phone: rec.phone,
        companyName: rec.companyName,
        jobTitle: rec.jobTitle,
        website: rec.website,
        city: rec.city,
        state: rec.state,
        country: rec.country,
        postalCode: rec.postalCode,
        estimatedValue: rec.estimatedValue ? Number(rec.estimatedValue.replace(/[^\d.]/g, "")) : null,
        description: rec.description,
        stageId: stage?.id,
        sourceId,
        tagIds: rowTagIds,
        customFields: custom,
      };

      if (data.duplicateStrategy !== "create" && (rec.email || rec.phone)) {
        const dups = await findDuplicateCandidates(db, { email: rec.email, phone: rec.phone });
        const existing = dups.leads.find((l) => l.status === "ACTIVE");
        if (existing || dups.contacts.length) {
          if (data.duplicateStrategy === "skip" || !existing) {
            summary.skipped++;
            continue;
          }
          const { firstName: _f, tagIds, ...rest } = payload;
          const filtered = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && v !== ""));
          await updateLead(ctx, existing.id, { ...filtered, tagIds: [...new Set([...tagIds])] });
          summary.updated++;
          continue;
        }
      }
      await createLead(ctx, { ...payload, ownerId: data.ownerId === undefined ? "auto" : data.ownerId }, { origin: "import" });
      summary.created++;
    } catch (error) {
      const message = error instanceof ValidationError ? error.message : error instanceof Error ? error.message : "Unknown error";
      summary.failed.push({ row: i + 2, error: message });
    }
  }
  await audit(ctx, "lead.imported", { type: "Lead" }, { ...summary, failed: summary.failed.length });
  return summary;
}

export async function exportLeadRows(ctx: Ctx, params: LeadListParams) {
  authorize(ctx, "leads.export");
  const p = leadListSchema.parse({ ...params, page: 1, pageSize: 200 });
  const db = tenantDb(ctx.organizationId);
  const where = buildLeadWhere(ctx, p);
  const defs = await getCustomFieldDefs(ctx, "LEAD");
  const rows: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  for (;;) {
    const batch = await db.lead.findMany({
      where,
      orderBy: { id: "asc" },
      take: 1000,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      include: { stage: true, source: true, owner: { select: { name: true, email: true } }, tags: { include: { tag: true } } },
    });
    for (const l of batch) {
      const cf = (l.customFields as Record<string, unknown>) ?? {};
      rows.push({
        id: l.id,
        firstName: l.firstName,
        lastName: l.lastName ?? "",
        email: l.email ?? "",
        phone: l.phone ?? "",
        company: l.companyName ?? "",
        jobTitle: l.jobTitle ?? "",
        city: l.city ?? "",
        state: l.state ?? "",
        country: l.country ?? "",
        stage: l.stage.name,
        source: l.source?.name ?? "",
        owner: l.owner?.name ?? "",
        score: l.score,
        status: l.status,
        estimatedValue: l.estimatedValue?.toString() ?? "",
        tags: l.tags.map((t) => t.tag.name).join(", "),
        utmSource: l.utmSource ?? "",
        utmMedium: l.utmMedium ?? "",
        utmCampaign: l.utmCampaign ?? "",
        createdAt: l.createdAt.toISOString(),
        ...Object.fromEntries(defs.map((d) => [`cf_${d.key}`, Array.isArray(cf[d.key]) ? (cf[d.key] as unknown[]).join(", ") : (cf[d.key] ?? "")])),
      });
    }
    if (batch.length < 1000) break;
    cursor = batch[batch.length - 1]!.id;
  }
  await audit(ctx, "lead.exported", { type: "Lead" }, { count: rows.length });
  return rows;
}

export async function getLeadFormOptions(ctx: Ctx) {
  const db = tenantDb(ctx.organizationId);
  const [stages, sources, tags, customFields] = await Promise.all([
    db.leadStage.findMany({ orderBy: { position: "asc" } }),
    db.leadSource.findMany({ orderBy: { name: "asc" } }),
    db.tag.findMany({ orderBy: { name: "asc" } }),
    getCustomFieldDefs(ctx, "LEAD"),
  ]);
  return { stages, sources, tags, customFields };
}

export function assertCanWriteLead(ctx: Ctx) {
  if (!can(ctx, "leads.update")) throw new ForbiddenError();
}

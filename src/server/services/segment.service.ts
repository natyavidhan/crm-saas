/**
 * Dynamic audience segments for campaigns. Rules use the shared condition model
 * (src/server/automation/conditions.ts), restricted to the SEGMENT_FIELDS of the segment's entity,
 * and are evaluated when a campaign launches, so a segment is always current.
 * `campaigns.read` to view and preview, `campaigns.manage` to change. No next/* imports.
 */
import { z } from "zod";
import type { Prisma, SegmentEntity } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { OPERATORS, VALUELESS_OPERATORS, type Condition, type ConditionGroup, type Operator } from "@/server/automation/conditions";
import { evaluateSegment, parseRules, SEGMENT_FIELDS } from "@/server/marketing/segments";
import { participantFor } from "@/server/messaging/outbound";
import { memberOptions } from "@/server/services/options.service";
import type { FieldGroup, FieldSpec } from "@/components/automation/condition-builder";

type SegmentFieldType = (typeof SEGMENT_FIELDS)["CONTACT"][number]["type"];

/** Operators allowed per field type (mirrors the condition builder). */
const OPS_BY_TYPE: Record<SegmentFieldType, Operator[]> = {
  text: ["equals", "not_equals", "contains", "not_contains", "starts_with", "in", "not_in", "is_empty", "is_not_empty"],
  number: ["equals", "not_equals", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"],
  date: ["within_last_days", "older_than_days", "before", "after", "is_empty", "is_not_empty"],
  boolean: ["is_true", "is_false"],
  tags: ["equals", "not_equals", "in", "not_in", "is_empty", "is_not_empty"],
  select: ["equals", "not_equals", "in", "not_in"],
};

export const MAX_SEGMENT_CONDITIONS = 20;
const ENTITY_LABEL: Record<SegmentEntity, string> = { CONTACT: "contact", LEAD: "lead" };

const rulesShape = z.object({
  match: z.enum(["all", "any"]).catch("all"),
  conditions: z
    .array(z.object({ field: z.string().max(100).catch(""), operator: z.string().max(40).catch(""), value: z.unknown().optional() }))
    .max(MAX_SEGMENT_CONDITIONS, `A segment can have at most ${MAX_SEGMENT_CONDITIONS} conditions.`),
});

const segmentInput = z.object({
  name: z.string({ error: "Name is required." }).trim().min(2, "Name must be at least 2 characters.").max(100, "Name must be at most 100 characters."),
  description: z
    .string()
    .trim()
    .max(500, "Description must be at most 500 characters.")
    .optional()
    .nullable()
    .transform((v) => v || null),
  entity: z.enum(["CONTACT", "LEAD"], { error: "Choose contacts or leads." }),
  rules: z.unknown(),
});

const previewInput = z.object({
  segmentId: z.string().max(64).optional(),
  entity: z.enum(["CONTACT", "LEAD"]).optional(),
  rules: z.unknown().optional(),
});

function invalid(index: number, message: string): never {
  throw new ValidationError(`Condition ${index + 1}: ${message}`, { [`rules.conditions.${index}`]: [message] });
}

/**
 * Validates and normalises segment rules for an entity: known fields only, operators that fit the
 * field type, and well-formed values (numbers, day counts, dates, option lists).
 */
export function validateSegmentRules(entity: SegmentEntity, raw: unknown): ConditionGroup {
  const parsed = rulesShape.safeParse(raw ?? { match: "all", conditions: [] });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "The segment rules are not valid.", { rules: ["Invalid rules"] });
  const fields = SEGMENT_FIELDS[entity];
  const conditions: Condition[] = parsed.data.conditions.map((c, i) => {
    if (!c.field) invalid(i, "choose a field.");
    const spec = fields.find((f) => f.path === c.field);
    if (!spec) invalid(i, `this field isn't available for ${ENTITY_LABEL[entity]} segments.`);
    const op = c.operator as Operator;
    if (!(op in OPERATORS) || !OPS_BY_TYPE[spec.type].includes(op)) invalid(i, `“${OPERATORS[op] ?? c.operator}” can't be used with ${spec.label}.`);
    if (VALUELESS_OPERATORS.includes(op)) return { field: spec.path, operator: op };

    if (op === "in" || op === "not_in") {
      const list = (Array.isArray(c.value) ? c.value : String(c.value ?? "").split(","))
        .map((v) => String(v).trim())
        .filter(Boolean);
      const unique = [...new Set(list)];
      if (!unique.length) invalid(i, `pick at least one value for ${spec.label}.`);
      if (unique.length > 50 || unique.some((v) => v.length > 200)) invalid(i, "use at most 50 values of up to 200 characters.");
      if (spec.type === "select" && spec.options && unique.some((v) => !spec.options!.includes(v))) invalid(i, `choose values from the ${spec.label} list.`);
      return { field: spec.path, operator: op, value: unique };
    }
    if (op === "within_last_days" || op === "older_than_days") {
      const n = Number(String(c.value ?? "").trim());
      if (String(c.value ?? "").trim() === "" || !Number.isInteger(n) || n < 0 || n > 36_500) invalid(i, "enter a whole number of days.");
      return { field: spec.path, operator: op, value: n };
    }
    if (op === "before" || op === "after") {
      const s = String(c.value ?? "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) invalid(i, "pick a date.");
      return { field: spec.path, operator: op, value: s };
    }
    if (spec.type === "number") {
      const s = String(c.value ?? "").trim();
      const n = Number(s);
      if (s === "" || !Number.isFinite(n)) invalid(i, `enter a number for ${spec.label}.`);
      return { field: spec.path, operator: op, value: n };
    }
    const s = String(c.value ?? "").trim();
    if (!s) invalid(i, `enter a value for ${spec.label}.`);
    if (s.length > 200) invalid(i, "values can be at most 200 characters.");
    if (spec.type === "select" && spec.options && !spec.options.includes(s)) invalid(i, `choose a value from the ${spec.label} list.`);
    return { field: spec.path, operator: op, value: s };
  });
  return { match: parsed.data.match, conditions };
}

// ───────────────────────────── Queries ─────────────────────────────

export async function listSegments(ctx: Ctx, params: { q?: string } = {}) {
  authorize(ctx, "campaigns.read");
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 200) : "";
  const rows = await tenantDb(ctx.organizationId).segment.findMany({
    where: q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }] } : {},
    orderBy: [{ name: "asc" }, { id: "asc" }],
    include: {
      createdBy: { select: { name: true } },
      campaigns: { select: { id: true, name: true, status: true }, orderBy: { updatedAt: "desc" }, take: 50 },
    },
    take: 500,
  });
  return rows.map((s) => ({ ...s, rules: parseRules(s.rules) }));
}

export async function getSegment(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.read");
  const segment = await tenantDb(ctx.organizationId).segment.findFirst({ where: { id }, include: { campaigns: { select: { id: true, name: true, status: true } } } });
  if (!segment) throw new NotFoundError("Segment");
  return { ...segment, rules: parseRules(segment.rules) };
}

/** Field catalogue for the segment builder, with option lists from the organisation's data. */
export async function segmentBuilderFields(ctx: Ctx): Promise<Record<SegmentEntity, FieldGroup[]>> {
  authorize(ctx, "campaigns.read");
  const db = tenantDb(ctx.organizationId);
  const [tags, stages, sources, members] = await Promise.all([
    db.tag.findMany({ orderBy: { name: "asc" }, select: { name: true } }),
    db.leadStage.findMany({ orderBy: { position: "asc" }, select: { name: true } }),
    db.leadSource.findMany({ orderBy: { name: "asc" }, select: { name: true } }),
    memberOptions(ctx),
  ]);
  const opts = (names: string[]) => names.map((n) => ({ value: n, label: n }));
  const lifecycleLabel: Record<string, string> = { PROSPECT: "Prospect", CUSTOMER: "Customer", CHURNED: "Churned" };
  const build = (entity: SegmentEntity): FieldSpec[] =>
    SEGMENT_FIELDS[entity].map((f) => {
      const key = f.path.split(".")[1];
      if (f.type === "tags") return { path: f.path, label: f.label, type: "tags", options: opts(tags.map((t) => t.name)) };
      if (f.type === "select") return { path: f.path, label: f.label, type: "select", options: (f.options ?? []).map((o) => ({ value: o, label: lifecycleLabel[o] ?? o })) };
      if (key === "stage") return { path: f.path, label: f.label, type: "stage", options: opts(stages.map((s) => s.name)) };
      if (key === "source") return { path: f.path, label: f.label, type: "source", options: opts(sources.map((s) => s.name)) };
      if (key === "ownerName") return { path: f.path, label: f.label, type: "user", options: opts(members.map((m) => m.name)) };
      return { path: f.path, label: f.label, type: f.type };
    });
  return {
    CONTACT: [{ group: "Contact", fields: build("CONTACT") }],
    LEAD: [{ group: "Lead", fields: build("LEAD") }],
  };
}

export interface ChannelEligibility {
  eligible: number;
  noAddress: number;
  noConsent: number;
  suppressed: number;
}

/**
 * Live preview of a segment (saved, or unsaved rules from the builder): member count, the first 25
 * members by name and how many would actually be messaged on each channel – the same checks the
 * campaign runner applies at launch (address → consent → suppression list).
 */
export async function previewSegment(ctx: Ctx, input: unknown) {
  authorize(ctx, "campaigns.read");
  const p = parseInput(previewInput, input);
  let entity: SegmentEntity;
  let rules: ConditionGroup;
  if (p.segmentId) {
    const seg = await tenantDb(ctx.organizationId).segment.findFirst({ where: { id: p.segmentId } });
    if (!seg) throw new NotFoundError("Segment");
    entity = seg.entity;
    rules = parseRules(seg.rules);
  } else {
    entity = p.entity ?? "CONTACT";
    rules = validateSegmentRules(entity, p.rules);
  }
  const [members, suppression] = await Promise.all([
    evaluateSegment(ctx.organizationId, entity, rules),
    prisma.suppressionEntry.findMany({ where: { organizationId: ctx.organizationId }, select: { channel: true, value: true } }),
  ]);
  const suppressed = { EMAIL: new Set<string>(), WHATSAPP: new Set<string>() };
  for (const s of suppression) suppressed[s.channel].add(s.value);
  const channels: Record<"EMAIL" | "WHATSAPP", ChannelEligibility> = {
    EMAIL: { eligible: 0, noAddress: 0, noConsent: 0, suppressed: 0 },
    WHATSAPP: { eligible: 0, noAddress: 0, noConsent: 0, suppressed: 0 },
  };
  for (const m of members) {
    for (const channel of ["EMAIL", "WHATSAPP"] as const) {
      const raw = channel === "EMAIL" ? m.email : m.phone;
      const address = raw ? participantFor(channel, raw) : null;
      const c = channels[channel];
      if (!address) c.noAddress++;
      else if (!(channel === "EMAIL" ? m.emailOptIn : m.whatsappOptIn)) c.noConsent++;
      else if (suppressed[channel].has(address)) c.suppressed++;
      else c.eligible++;
    }
  }
  const sample = [...members]
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
    .slice(0, 25)
    .map((m) => ({ contactId: m.contactId, leadId: m.leadId, name: m.name || "(no name)", email: m.email, phone: m.phone, emailOptIn: m.emailOptIn, whatsappOptIn: m.whatsappOptIn }));
  return { entity, rules, total: members.length, channels, sample };
}

// ───────────────────────────── Mutations ─────────────────────────────

async function assertNameFree(ctx: Ctx, name: string, exceptId: string | null) {
  const clash = await tenantDb(ctx.organizationId).segment.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw new ConflictError(`A segment named “${name}” already exists. Choose a different name.`);
}

export async function saveSegment(ctx: Ctx, id: string | null, input: unknown) {
  authorize(ctx, "campaigns.manage");
  const d = parseInput(segmentInput, input);
  const rules = validateSegmentRules(d.entity, d.rules);
  const db = tenantDb(ctx.organizationId);
  await assertNameFree(ctx, d.name, id);
  const data = { name: d.name, description: d.description, entity: d.entity, rules: rules as unknown as Prisma.InputJsonValue };
  try {
    if (id) {
      const existing = await db.segment.findFirst({ where: { id } });
      if (!existing) throw new NotFoundError("Segment");
      const updated = await db.segment.update({ where: { id }, data });
      await audit(ctx, "segment.updated", { type: "Segment", id }, { name: d.name, entity: d.entity, conditions: rules.conditions.length, renamedFrom: existing.name !== d.name ? existing.name : undefined });
      return updated;
    }
    const created = await db.segment.create({ data: { organizationId: ctx.organizationId, createdById: ctx.userId, ...data } });
    await audit(ctx, "segment.created", { type: "Segment", id: created.id }, { name: d.name, entity: d.entity, conditions: rules.conditions.length });
    return created;
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") throw new ConflictError(`A segment named “${d.name}” already exists. Choose a different name.`);
    throw error;
  }
}

/** Deletes a segment unless a campaign that was scheduled or sent depends on it (drafts are detached). */
export async function deleteSegment(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const segment = await db.segment.findFirst({ where: { id }, include: { campaigns: { select: { name: true, status: true } } } });
  if (!segment) throw new NotFoundError("Segment");
  const locked = segment.campaigns.filter((c) => c.status !== "DRAFT");
  if (locked.length) {
    const names = locked.slice(0, 3).map((c) => `“${c.name}”`).join(", ");
    throw new ConflictError(`“${segment.name}” is the audience of ${locked.length} campaign${locked.length === 1 ? "" : "s"} that ${locked.length === 1 ? "has" : "have"} been scheduled or sent (${names}${locked.length > 3 ? "…" : ""}), so it can't be deleted.`);
  }
  await db.segment.delete({ where: { id } });
  await audit(ctx, "segment.deleted", { type: "Segment", id }, { name: segment.name, detachedDrafts: segment.campaigns.length });
  return { detachedDrafts: segment.campaigns.length };
}

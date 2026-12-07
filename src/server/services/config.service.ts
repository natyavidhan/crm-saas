import { z } from "zod";
import { tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";

/** Organisation configuration: lead stages, pipelines & stages, tags, lead sources, lost reasons. */

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour like #6366f1.").default("#64748b");

// ───────────────────────────── Lead stages ─────────────────────────────

const leadStagesSchema = z.object({
  stages: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(50),
        color,
        type: z.enum(["OPEN", "WON", "LOST"]),
        isDefault: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(30),
  /** Where leads in deleted stages should move. */
  reassignToName: z.string().optional(),
});

export async function saveLeadStages(ctx: Ctx, input: unknown) {
  authorize(ctx, "settings.manage");
  const { stages } = parseInput(leadStagesSchema, input);
  const names = stages.map((s) => s.name.toLowerCase());
  if (new Set(names).size !== names.length) throw new ValidationError("Stage names must be unique.");
  if (!stages.some((s) => s.type === "OPEN")) throw new ValidationError("Keep at least one open stage.");
  const defaults = stages.filter((s) => s.isDefault);
  if (defaults.length !== 1 || defaults[0]!.type !== "OPEN") throw new ValidationError("Choose exactly one open stage as the default for new leads.");
  const db = tenantDb(ctx.organizationId);
  const existing = await db.leadStage.findMany();
  const keepIds = new Set(stages.filter((s) => s.id).map((s) => s.id!));
  const removed = existing.filter((s) => !keepIds.has(s.id));
  for (const r of removed) {
    const inUse = await db.lead.count({ where: { stageId: r.id } });
    if (inUse) throw new ConflictError(`Stage "${r.name}" still has ${inUse} lead(s). Move them to another stage before deleting it.`);
  }
  await db.$transaction(async (tx) => {
    // Temporarily rename to avoid unique-name collisions while reordering/renaming.
    for (const s of existing) await tx.leadStage.update({ where: { id: s.id }, data: { name: `__tmp_${s.id}` } });
    for (const r of removed) await tx.leadStage.delete({ where: { id: r.id } });
    for (const [position, s] of stages.entries()) {
      if (s.id && existing.some((e) => e.id === s.id)) {
        await tx.leadStage.update({ where: { id: s.id }, data: { name: s.name, color: s.color, type: s.type, isDefault: s.isDefault, position } });
      } else {
        await tx.leadStage.create({ data: { organizationId: ctx.organizationId, name: s.name, color: s.color, type: s.type, isDefault: s.isDefault, position } });
      }
    }
  });
  await audit(ctx, "lead_stages.updated", { type: "LeadStage" }, { count: stages.length, removed: removed.length });
}

// ───────────────────────────── Pipelines ─────────────────────────────

const pipelineSchema = z.object({
  name: z.string().trim().min(1).max(80),
  isDefault: z.boolean().default(false),
  stages: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().trim().min(1).max(50),
        probability: z.coerce.number().int().min(0).max(100),
        type: z.enum(["OPEN", "WON", "LOST"]),
        color,
      }),
    )
    .min(3)
    .max(30),
});

function validatePipelineStages(stages: z.infer<typeof pipelineSchema>["stages"]) {
  const names = stages.map((s) => s.name.toLowerCase());
  if (new Set(names).size !== names.length) throw new ValidationError("Stage names must be unique within a pipeline.");
  if (!stages.some((s) => s.type === "OPEN")) throw new ValidationError("A pipeline needs at least one open stage.");
  if (stages.filter((s) => s.type === "WON").length !== 1) throw new ValidationError("A pipeline needs exactly one Won stage.");
  if (stages.filter((s) => s.type === "LOST").length !== 1) throw new ValidationError("A pipeline needs exactly one Lost stage.");
}

export async function savePipeline(ctx: Ctx, id: string | null, input: unknown) {
  authorize(ctx, "settings.manage");
  const data = parseInput(pipelineSchema, input);
  validatePipelineStages(data.stages);
  const db = tenantDb(ctx.organizationId);
  const dupName = await db.pipeline.findFirst({ where: { name: { equals: data.name, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } });
  if (dupName) throw new ConflictError("A pipeline with this name already exists.");

  const pipeline = await db.$transaction(async (tx) => {
    if (data.isDefault) await tx.pipeline.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    let pipelineId = id;
    if (id) {
      const existing = await tx.pipeline.findFirst({ where: { id }, include: { stages: true } });
      if (!existing) throw new NotFoundError("Pipeline");
      await tx.pipeline.update({ where: { id }, data: { name: data.name, ...(data.isDefault ? { isDefault: true } : {}) } });
      const keep = new Set(data.stages.filter((s) => s.id).map((s) => s.id));
      for (const s of existing.stages.filter((s) => !keep.has(s.id))) {
        const inUse = await tx.deal.count({ where: { stageId: s.id } });
        if (inUse) throw new ConflictError(`Stage "${s.name}" still has ${inUse} deal(s). Move them before deleting the stage.`);
        await tx.pipelineStage.delete({ where: { id: s.id } });
      }
      for (const s of existing.stages) {
        if (keep.has(s.id)) await tx.pipelineStage.update({ where: { id: s.id }, data: { name: `__tmp_${s.id}` } });
      }
    } else {
      const count = await tx.pipeline.count();
      const created = await tx.pipeline.create({
        data: { organizationId: ctx.organizationId, name: data.name, isDefault: data.isDefault || count === 0, position: count },
      });
      pipelineId = created.id;
    }
    for (const [position, s] of data.stages.entries()) {
      if (s.id) {
        await tx.pipelineStage.updateMany({
          where: { id: s.id, pipelineId: pipelineId! },
          data: { name: s.name, probability: s.probability, type: s.type, color: s.color, position },
        });
      } else {
        await tx.pipelineStage.create({
          data: { organizationId: ctx.organizationId, pipelineId: pipelineId!, name: s.name, probability: s.probability, type: s.type, color: s.color, position },
        });
      }
    }
    if (!(await tx.pipeline.findFirst({ where: { isDefault: true } }))) await tx.pipeline.update({ where: { id: pipelineId! }, data: { isDefault: true } });
    return tx.pipeline.findFirstOrThrow({ where: { id: pipelineId! }, include: { stages: { orderBy: { position: "asc" } } } });
  });
  await audit(ctx, id ? "pipeline.updated" : "pipeline.created", { type: "Pipeline", id: pipeline.id }, { name: data.name });
  return pipeline;
}

export async function deletePipeline(ctx: Ctx, id: string) {
  authorize(ctx, "settings.manage");
  const db = tenantDb(ctx.organizationId);
  const pipeline = await db.pipeline.findFirst({ where: { id } });
  if (!pipeline) throw new NotFoundError("Pipeline");
  const deals = await db.deal.count({ where: { pipelineId: id } });
  if (deals) throw new ConflictError(`This pipeline still has ${deals} deal(s). Move or delete them first.`);
  if ((await db.pipeline.count()) <= 1) throw new ConflictError("You need at least one pipeline.");
  await db.pipeline.delete({ where: { id } });
  if (pipeline.isDefault) {
    const next = await db.pipeline.findFirst({ orderBy: { position: "asc" } });
    if (next) await db.pipeline.update({ where: { id: next.id }, data: { isDefault: true } });
  }
  await audit(ctx, "pipeline.deleted", { type: "Pipeline", id }, { name: pipeline.name });
}

// ───────────────────────────── Simple taxonomies ─────────────────────────────

type Taxonomy = "tag" | "leadSource" | "lostReason";
const nameSchema = z.object({ name: z.string().trim().min(1).max(60), color: color.optional() });

export async function listTaxonomies(ctx: Ctx) {
  const db = tenantDb(ctx.organizationId);
  const [tags, sources, lostReasons] = await Promise.all([
    db.tag.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { leads: true, contacts: true } } } }),
    db.leadSource.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { leads: true } } } }),
    db.lostReason.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { deals: true } } } }),
  ]);
  return { tags, sources, lostReasons };
}

export async function upsertTaxonomy(ctx: Ctx, kind: Taxonomy, id: string | null, input: unknown) {
  // Tags may be created by anyone who edits records; sources and reasons are configuration.
  authorize(ctx, kind === "tag" ? ["settings.manage", "leads.update", "contacts.write", "campaigns.manage"] : ["settings.manage"]);
  const data = parseInput(nameSchema, input);
  const db = tenantDb(ctx.organizationId);
  const delegate = (kind === "tag" ? db.tag : kind === "leadSource" ? db.leadSource : db.lostReason) as unknown as {
    findFirst: (a: object) => Promise<{ id: string } | null>;
    create: (a: object) => Promise<{ id: string; name: string }>;
    update: (a: object) => Promise<{ id: string; name: string }>;
  };
  const dup = await delegate.findFirst({ where: { name: { equals: data.name, mode: "insensitive" }, ...(id ? { id: { not: id } } : {}) } });
  if (dup) throw new ConflictError(`"${data.name}" already exists.`);
  const payload = kind === "tag" ? { name: data.name, color: data.color ?? "#64748b" } : { name: data.name };
  if (id) {
    if (!(await delegate.findFirst({ where: { id } }))) throw new NotFoundError();
    return delegate.update({ where: { id }, data: payload });
  }
  return delegate.create({ data: { organizationId: ctx.organizationId, ...payload } });
}

export async function deleteTaxonomy(ctx: Ctx, kind: Taxonomy, id: string) {
  authorize(ctx, "settings.manage");
  const db = tenantDb(ctx.organizationId);
  if (kind === "tag") await db.tag.deleteMany({ where: { id } });
  else if (kind === "leadSource") await db.leadSource.deleteMany({ where: { id } });
  else await db.lostReason.deleteMany({ where: { id } });
  await audit(ctx, `${kind}.deleted`, { type: kind, id });
}

import { z } from "zod";
import { subDays } from "date-fns";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { validateWorkflowGraph, type WorkflowDefinition } from "@/server/automation/graph";
import { cancelExecution, retryExecution, runTestExecution, startExecution } from "@/server/automation/engine";
import { syncWorkflowSchedule } from "@/server/automation/maintenance";
import { WORKFLOW_TEMPLATES } from "@/server/automation/templates";

const definitionSchema = z.object({
  nodes: z
    .array(
      z.object({
        key: z.string().min(1).max(64),
        type: z.enum(["TRIGGER", "CONDITION", "ACTION", "DELAY", "BRANCH"]),
        kind: z.string().min(1).max(64),
        label: z.string().max(120).optional(),
        config: z.record(z.string(), z.unknown()).default({}),
        position: z.object({ x: z.number(), y: z.number() }),
      }),
    )
    .max(100, "Workflows are limited to 100 steps."),
  edges: z
    .array(z.object({ key: z.string().min(1).max(100), source: z.string(), target: z.string(), sourceHandle: z.string().nullable().optional() }))
    .max(200),
});

export async function listWorkflows(ctx: Ctx) {
  authorize(ctx, "automations.read");
  const db = tenantDb(ctx.organizationId);
  const workflows = await db.workflow.findMany({
    orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    include: { activeVersion: { select: { version: true } }, createdBy: { select: { name: true } } },
  });
  const since = subDays(new Date(), 7);
  const stats = await db.workflowExecution.groupBy({
    by: ["workflowId", "status"],
    where: { createdAt: { gte: since }, isTest: false },
    _count: { _all: true },
  });
  return workflows.map((w) => {
    const rows = stats.filter((s) => s.workflowId === w.id);
    const total = rows.reduce((s, r) => s + r._count._all, 0);
    const failed = rows.filter((r) => r.status === "FAILED").reduce((s, r) => s + r._count._all, 0);
    const completed = rows.filter((r) => r.status === "COMPLETED").reduce((s, r) => s + r._count._all, 0);
    return { ...w, runs7d: total, failed7d: failed, completed7d: completed };
  });
}

export async function getWorkflow(ctx: Ctx, id: string) {
  authorize(ctx, "automations.read");
  const db = tenantDb(ctx.organizationId);
  const workflow = await db.workflow.findFirst({
    where: { id },
    include: {
      versions: { orderBy: { version: "desc" }, include: { createdBy: { select: { name: true } } } },
      activeVersion: { select: { id: true, version: true, definition: true } },
    },
  });
  if (!workflow) throw new NotFoundError("Workflow");
  const definition = (workflow.draftDefinition ?? workflow.activeVersion?.definition ?? { nodes: [], edges: [] }) as unknown as WorkflowDefinition;
  return { workflow, definition };
}

export async function createWorkflow(ctx: Ctx, input: unknown) {
  authorize(ctx, "automations.manage");
  const data = parseInput(z.object({ name: z.string().trim().min(2).max(120), description: z.string().trim().max(500).optional(), template: z.string().optional() }), input);
  const template = data.template ? WORKFLOW_TEMPLATES.find((t) => t.key === data.template) : null;
  if (data.template && !template) throw new ValidationError("Unknown template.");
  const definition: WorkflowDefinition = template
    ? await template.build(ctx.organizationId)
    : { nodes: [{ key: "trigger", type: "TRIGGER", kind: "lead.created", label: "New lead created", config: {}, position: { x: 0, y: 0 } }], edges: [] };
  const wf = await tenantDb(ctx.organizationId).workflow.create({
    data: {
      organizationId: ctx.organizationId,
      name: data.name,
      description: data.description ?? template?.description ?? null,
      status: "DRAFT",
      draftDefinition: definition as unknown as Prisma.InputJsonValue,
      createdById: ctx.userId,
    },
  });
  await audit(ctx, "workflow.created", { type: "Workflow", id: wf.id }, { template: data.template });
  return wf;
}

export async function saveDraft(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "automations.manage");
  const data = parseInput(z.object({ name: z.string().trim().min(2).max(120).optional(), description: z.string().trim().max(500).nullable().optional(), definition: definitionSchema }), input);
  const db = tenantDb(ctx.organizationId);
  const wf = await db.workflow.findFirst({ where: { id } });
  if (!wf) throw new NotFoundError("Workflow");
  const updated = await db.workflow.update({
    where: { id },
    data: {
      ...(data.name ? { name: data.name } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      draftDefinition: data.definition as unknown as Prisma.InputJsonValue,
    },
  });
  return { updatedAt: updated.updatedAt, issues: validateWorkflowGraph(data.definition as WorkflowDefinition) };
}

/** Validates the draft and publishes it as a new immutable version (optionally activating it). */
export async function publishWorkflow(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "automations.manage");
  const data = parseInput(z.object({ note: z.string().trim().max(300).optional(), activate: z.boolean().default(true) }), input ?? {});
  const db = tenantDb(ctx.organizationId);
  const wf = await db.workflow.findFirst({ where: { id }, include: { activeVersion: true } });
  if (!wf) throw new NotFoundError("Workflow");
  const def = (wf.draftDefinition ?? wf.activeVersion?.definition) as unknown as WorkflowDefinition | null;
  if (!def) throw new ValidationError("Nothing to publish yet.");
  const parsed = parseInput(definitionSchema, def) as WorkflowDefinition;
  const issues = validateWorkflowGraph(parsed);
  if (issues.length) {
    throw new ValidationError(`Fix ${issues.length} problem(s) before publishing: ${issues.map((i) => i.message).join(" · ")}`, { graph: issues.map((i) => i.message) });
  }
  await assertReferences(ctx, parsed);
  const trigger = parsed.nodes.find((n) => n.type === "TRIGGER")!;
  const result = await db.$transaction(async (tx) => {
    const last = await tx.workflowVersion.aggregate({ where: { workflowId: id }, _max: { version: true } });
    const version = await tx.workflowVersion.create({
      data: {
        organizationId: ctx.organizationId,
        workflowId: id,
        version: (last._max.version ?? 0) + 1,
        definition: parsed as unknown as Prisma.InputJsonValue,
        note: data.note ?? null,
        createdById: ctx.userId,
        nodes: {
          create: parsed.nodes.map((n) => ({ nodeKey: n.key, type: n.type, kind: n.kind, label: n.label ?? null, config: n.config as Prisma.InputJsonValue, positionX: n.position.x, positionY: n.position.y })),
        },
        edges: { create: parsed.edges.map((e) => ({ edgeKey: e.key, sourceKey: e.source, targetKey: e.target, sourceHandle: e.sourceHandle ?? null })) },
      },
    });
    const updated = await tx.workflow.update({
      where: { id },
      data: {
        activeVersionId: version.id,
        triggerType: trigger.kind,
        triggerConfig: trigger.config as Prisma.InputJsonValue,
        status: data.activate ? "ACTIVE" : wf.status === "ACTIVE" ? "ACTIVE" : "INACTIVE",
      },
    });
    return { version, workflow: updated };
  });
  await syncWorkflowSchedule(result.workflow);
  await audit(ctx, "workflow.published", { type: "Workflow", id }, { version: result.version.version, activated: data.activate });
  return { version: result.version.version, status: result.workflow.status };
}

/** Ensures ids referenced in node configs belong to this organisation. */
async function assertReferences(ctx: Ctx, def: WorkflowDefinition) {
  const db = tenantDb(ctx.organizationId);
  const ids = (key: string) => def.nodes.map((n) => n.config[key]).filter((v): v is string => typeof v === "string" && v.length > 0);
  const checks: [string, string[], (ids: string[]) => Promise<number>][] = [
    ["stage", ids("stageId").concat(ids("toStageId"), ids("fromStageId")), (x) => Promise.all([db.leadStage.count({ where: { id: { in: x } } }), db.pipelineStage.count({ where: { id: { in: x } } })]).then(([a, b]) => a + b)],
    ["template", ids("templateId"), (x) => db.messageTemplate.count({ where: { id: { in: x } } })],
    ["tag", ids("tagId"), (x) => db.tag.count({ where: { id: { in: x } } })],
    ["campaign", ids("campaignId"), (x) => db.campaign.count({ where: { id: { in: x } } })],
    ["form", ids("formId"), (x) => db.form.count({ where: { id: { in: x } } })],
    ["pipeline", ids("pipelineId"), (x) => db.pipeline.count({ where: { id: { in: x } } })],
    ["incoming webhook", ids("incomingWebhookId"), (x) => db.incomingWebhook.count({ where: { id: { in: x } } })],
  ];
  for (const [label, list, count] of checks) {
    const unique = [...new Set(list)];
    if (unique.length && (await count(unique)) < unique.length) throw new ValidationError(`A step references a ${label} that no longer exists.`);
  }
  const users = [...new Set(def.nodes.flatMap((n) => [n.config.userId, n.config.assignTo, n.config.to]).filter((v): v is string => typeof v === "string" && v.length > 10 && !v.startsWith("role:") && v !== "owner"))];
  if (users.length) {
    const count = await prisma.membership.count({ where: { organizationId: ctx.organizationId, userId: { in: users } } });
    if (count < users.length) throw new ValidationError("A step references a user who is not a member of this organisation.");
  }
}

export async function setWorkflowStatus(ctx: Ctx, id: string, status: "ACTIVE" | "INACTIVE") {
  authorize(ctx, "automations.manage");
  const db = tenantDb(ctx.organizationId);
  const wf = await db.workflow.findFirst({ where: { id } });
  if (!wf) throw new NotFoundError("Workflow");
  if (status === "ACTIVE" && !wf.activeVersionId) throw new ConflictError("Publish the workflow before activating it.");
  const updated = await db.workflow.update({ where: { id }, data: { status } });
  await syncWorkflowSchedule(updated);
  await audit(ctx, status === "ACTIVE" ? "workflow.activated" : "workflow.deactivated", { type: "Workflow", id });
  return updated;
}

export async function restoreVersion(ctx: Ctx, id: string, versionId: string) {
  authorize(ctx, "automations.manage");
  const db = tenantDb(ctx.organizationId);
  const version = await db.workflowVersion.findFirst({ where: { id: versionId, workflowId: id } });
  if (!version) throw new NotFoundError("Version");
  await db.workflow.update({ where: { id }, data: { draftDefinition: version.definition as Prisma.InputJsonValue } });
  await audit(ctx, "workflow.version_restored", { type: "Workflow", id }, { version: version.version });
  return version.version;
}

export async function duplicateWorkflow(ctx: Ctx, id: string) {
  authorize(ctx, "automations.manage");
  const { workflow, definition } = await getWorkflow(ctx, id);
  return tenantDb(ctx.organizationId).workflow.create({
    data: {
      organizationId: ctx.organizationId,
      name: `${workflow.name} (copy)`.slice(0, 120),
      description: workflow.description,
      status: "DRAFT",
      draftDefinition: definition as unknown as Prisma.InputJsonValue,
      createdById: ctx.userId,
    },
  });
}

export async function deleteWorkflow(ctx: Ctx, id: string) {
  authorize(ctx, "automations.manage");
  const db = tenantDb(ctx.organizationId);
  const wf = await db.workflow.findFirst({ where: { id } });
  if (!wf) throw new NotFoundError("Workflow");
  await syncWorkflowSchedule({ ...wf, status: "INACTIVE" });
  await db.workflow.delete({ where: { id } });
  await audit(ctx, "workflow.deleted", { type: "Workflow", id }, { name: wf.name });
}

// ───────────────────────────── Executions ─────────────────────────────

export async function listExecutions(ctx: Ctx, workflowId: string, opts: { status?: string; page?: number } = {}) {
  authorize(ctx, "automations.read");
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.WorkflowExecutionWhereInput = { workflowId, ...(opts.status ? { status: opts.status as never } : {}) };
  const page = Math.max(1, opts.page ?? 1);
  const [rows, total] = await Promise.all([
    db.workflowExecution.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50, include: { version: { select: { version: true } } } }),
    db.workflowExecution.count({ where }),
  ]);
  return { rows, total, page, pageSize: 50 };
}

export async function getExecution(ctx: Ctx, id: string) {
  authorize(ctx, "automations.read");
  const exec = await tenantDb(ctx.organizationId).workflowExecution.findFirst({
    where: { id },
    include: { steps: { orderBy: { startedAt: "asc" } }, version: { select: { version: true, definition: true } }, workflow: { select: { id: true, name: true } } },
  });
  if (!exec) throw new NotFoundError("Execution");
  return exec;
}

export async function retryWorkflowExecution(ctx: Ctx, id: string) {
  authorize(ctx, "automations.manage");
  await retryExecution(ctx.organizationId, id);
  await audit(ctx, "workflow.execution_retried", { type: "WorkflowExecution", id });
}

export async function cancelWorkflowExecution(ctx: Ctx, id: string) {
  authorize(ctx, "automations.manage");
  await cancelExecution(ctx.organizationId, id);
  await audit(ctx, "workflow.execution_cancelled", { type: "WorkflowExecution", id });
}

const recordSchema = z.object({ entityType: z.enum(["lead", "contact", "deal", "none"]), entityId: z.string().optional() });

async function resolveRecord(ctx: Ctx, input: z.infer<typeof recordSchema>) {
  if (input.entityType === "none") return null;
  if (!input.entityId) throw new ValidationError("Choose a record.");
  const db = tenantDb(ctx.organizationId);
  const found =
    input.entityType === "lead"
      ? await db.lead.findFirst({ where: { id: input.entityId }, select: { id: true } })
      : input.entityType === "contact"
        ? await db.contact.findFirst({ where: { id: input.entityId }, select: { id: true } })
        : await db.deal.findFirst({ where: { id: input.entityId }, select: { id: true } });
  if (!found) throw new ValidationError("Record not found.");
  return { type: input.entityType, id: found.id } as const;
}

/** Dry run of the current draft against a real record (no side effects). */
export async function testWorkflow(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "automations.manage");
  const data = parseInput(recordSchema, input);
  const { workflow, definition } = await getWorkflow(ctx, id);
  const entity = await resolveRecord(ctx, data);
  const result = await runTestExecution(ctx.organizationId, { id: workflow.id, name: workflow.name }, definition, entity, { manual: true, testedBy: ctx.userId });
  await audit(ctx, "workflow.tested", { type: "Workflow", id }, { entity, ok: result.ok });
  return result;
}

/** Live run of the published version for one record (recorded in execution history). */
export async function runWorkflowNow(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "automations.manage");
  const data = parseInput(recordSchema, input);
  const wf = await tenantDb(ctx.organizationId).workflow.findFirst({ where: { id } });
  if (!wf) throw new NotFoundError("Workflow");
  if (!wf.activeVersionId) throw new ConflictError("Publish the workflow first.");
  const entity = await resolveRecord(ctx, data);
  const exec = await startExecution(wf, {
    triggerType: "manual",
    triggerData: { manual: true, startedBy: ctx.userId },
    entity,
    depth: 0,
    idempotencyKey: `manual:${ctx.userId}:${Date.now()}`,
  });
  await audit(ctx, "workflow.run_manually", { type: "Workflow", id }, { entity, executionId: exec?.id });
  return { executionId: exec?.id ?? null, status: exec?.status ?? null };
}

export async function workflowBuilderOptions(ctx: Ctx) {
  const db = tenantDb(ctx.organizationId);
  const [leadStages, pipelines, templates, tags, campaigns, forms, incoming, members] = await Promise.all([
    db.leadStage.findMany({ orderBy: { position: "asc" }, select: { id: true, name: true } }),
    db.pipeline.findMany({ include: { stages: { orderBy: { position: "asc" }, select: { id: true, name: true } } }, orderBy: { position: "asc" } }),
    db.messageTemplate.findMany({ where: { archivedAt: null }, select: { id: true, name: true, channel: true, whatsappStatus: true }, orderBy: { name: "asc" } }),
    db.tag.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.campaign.findMany({ where: { type: "DRIP" }, select: { id: true, name: true, status: true }, orderBy: { name: "asc" } }),
    db.form.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.incomingWebhook.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.membership.findMany({ where: { organizationId: ctx.organizationId, status: "ACTIVE" }, select: { userId: true, user: { select: { name: true } } } }),
  ]);
  const sources = await db.leadSource.findMany({ select: { name: true }, orderBy: { name: "asc" } });
  return {
    leadStages,
    pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages })),
    templates,
    tags,
    campaigns,
    forms,
    incomingWebhooks: incoming,
    users: members.map((m) => ({ id: m.userId, name: m.user.name })),
    sources: sources.map((s) => s.name),
  };
}

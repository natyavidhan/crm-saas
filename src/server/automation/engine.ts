import { addDays, addHours, addMinutes } from "date-fns";
import { UnrecoverableError, type Job } from "bullmq";
import type { Prisma, Workflow, WorkflowExecution } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { systemContext } from "@/server/context";
import { AppError, IntegrationError } from "@/server/errors";
import { enqueue, jobId, type WorkflowJob } from "@/server/queue/queues";
import { evaluateGroup, type ConditionGroup } from "@/server/automation/conditions";
import { buildContext, entityForEvent, type EntityRef, type ExecContext } from "@/server/automation/context";
import { nextNodes, validateWorkflowGraph, type WorkflowDefinition, type WorkflowNodeDef } from "@/server/automation/graph";
import { runAction } from "@/server/automation/actions";
import { TRIGGERS } from "@/server/automation/catalog";
import { publishRealtime } from "@/server/realtime/publish";

export const MAX_DEPTH = 5;

// ───────────────────────────── Definitions ─────────────────────────────

const defCache = new Map<string, WorkflowDefinition>();

/** Loads a published version's graph from the normalised node/edge tables (cached; versions are immutable). */
export async function loadVersionDefinition(versionId: string): Promise<WorkflowDefinition> {
  const cached = defCache.get(versionId);
  if (cached) return cached;
  const version = await prisma.workflowVersion.findUniqueOrThrow({ where: { id: versionId }, include: { nodes: true, edges: true } });
  const def: WorkflowDefinition = {
    nodes: version.nodes.map((n) => ({ key: n.nodeKey, type: n.type, kind: n.kind, label: n.label ?? undefined, config: (n.config as Record<string, unknown>) ?? {}, position: { x: n.positionX, y: n.positionY } })),
    edges: version.edges.map((e) => ({ key: e.edgeKey, source: e.sourceKey, target: e.targetKey, sourceHandle: e.sourceHandle })),
  };
  if (defCache.size > 500) defCache.clear();
  defCache.set(versionId, def);
  return def;
}

// ───────────────────────────── Trigger matching ─────────────────────────────

export function triggerMatches(kind: string, config: Record<string, unknown> | null | undefined, payload: Record<string, unknown>): boolean {
  const c = config ?? {};
  const eq = (a: unknown, b: unknown) => !a || a === b;
  switch (kind) {
    case "lead.stage_changed":
      return eq(c.toStageId, payload.toStageId) && eq(c.fromStageId, payload.fromStageId);
    case "deal.stage_changed":
      return eq(c.toStageId, payload.toStageId);
    case "form.submitted":
      return eq(c.formId, payload.formId);
    case "whatsapp.received":
      return !c.keyword || String(payload.body ?? "").toLowerCase().includes(String(c.keyword).toLowerCase());
    case "task.overdue": {
      const want = (c.taskType as string | undefined) || "FOLLOW_UP";
      return want === "ANY" || payload.type === want;
    }
    case "task.completed":
      return eq(c.taskType, payload.type);
    case "webhook.received":
      return Boolean(c.incomingWebhookId) && c.incomingWebhookId === payload.incomingWebhookId;
    default:
      return true;
  }
}

// ───────────────────────────── Starting executions ─────────────────────────────

export interface StartInput {
  triggerType: string;
  triggerEventId?: string | null;
  triggerData: Record<string, unknown>;
  entity: EntityRef;
  depth: number;
  parentExecutionId?: string | null;
  idempotencyKey: string;
}

async function triggerNodeKey(versionId: string) {
  const def = await loadVersionDefinition(versionId);
  return def.nodes.find((n) => n.type === "TRIGGER")?.key ?? null;
}

/**
 * Creates an execution for a workflow (unique per workflow + idempotency key, so duplicate event
 * deliveries never start a second run) and queues its trigger step. Applies cycle protection
 * (max causation depth) and a per-record hourly throttle.
 */
export async function startExecution(workflow: Pick<Workflow, "id" | "organizationId" | "activeVersionId" | "maxRunsPerEntityPerHour" | "name">, input: StartInput): Promise<WorkflowExecution | null> {
  if (!workflow.activeVersionId) return null;
  let status: "PENDING" | "SKIPPED" = "PENDING";
  let error: string | null = null;
  if (input.depth > MAX_DEPTH) {
    status = "SKIPPED";
    error = `Skipped: automation chain depth exceeded ${MAX_DEPTH} (possible loop between workflows).`;
  } else if (input.entity) {
    const recent = await prisma.workflowExecution.count({
      where: { workflowId: workflow.id, entityId: input.entity.id, createdAt: { gte: addHours(new Date(), -1) }, status: { not: "SKIPPED" }, isTest: false },
    });
    if (recent >= workflow.maxRunsPerEntityPerHour) {
      status = "SKIPPED";
      error = `Skipped: more than ${workflow.maxRunsPerEntityPerHour} runs for this record in the last hour (throttle).`;
    }
  }
  let execution: WorkflowExecution;
  try {
    execution = await prisma.workflowExecution.create({
      data: {
        organizationId: workflow.organizationId,
        workflowId: workflow.id,
        versionId: workflow.activeVersionId,
        status,
        triggerType: input.triggerType,
        triggerEventId: input.triggerEventId ?? null,
        triggerData: input.triggerData as Prisma.InputJsonValue,
        entityType: input.entity?.type ?? null,
        entityId: input.entity?.id ?? null,
        idempotencyKey: input.idempotencyKey,
        depth: input.depth,
        parentExecutionId: input.parentExecutionId ?? null,
        pendingPaths: status === "PENDING" ? 1 : 0,
        error,
        finishedAt: status === "SKIPPED" ? new Date() : null,
      },
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return null; // duplicate delivery – already started
    throw e;
  }
  await prisma.workflow.update({ where: { id: workflow.id }, data: { lastRunAt: new Date() } });
  if (status === "SKIPPED") return execution;
  const key = await triggerNodeKey(workflow.activeVersionId);
  if (!key) {
    await prisma.workflowExecution.update({ where: { id: execution.id }, data: { status: "FAILED", error: "Version has no trigger node.", finishedAt: new Date(), pendingPaths: 0 } });
    return execution;
  }
  await enqueue<WorkflowJob>("workflows", "node", { executionId: execution.id, nodeKey: key }, { jobId: jobId("wfx", execution.id, key) });
  return execution;
}

/** Fans a domain event out to every active workflow whose trigger matches. Idempotent. */
export async function processDomainEvent(eventId: string) {
  const event = await prisma.domainEvent.findUnique({ where: { id: eventId } });
  if (!event || event.processedAt) return { matched: 0 };
  const org = await prisma.organization.findUnique({ where: { id: event.organizationId }, select: { status: true } });
  let matched = 0;
  if (org?.status === "ACTIVE") {
    const kinds = TRIGGERS.filter((t) => t.event === event.type).map((t) => t.kind);
    if (kinds.length) {
      const workflows = await prisma.workflow.findMany({
        where: { organizationId: event.organizationId, status: "ACTIVE", triggerType: { in: kinds }, activeVersionId: { not: null } },
      });
      const payload = (event.payload as Record<string, unknown>) ?? {};
      const parent = event.causationExecutionId ? await prisma.workflowExecution.findUnique({ where: { id: event.causationExecutionId }, select: { depth: true, workflowId: true } }) : null;
      for (const wf of workflows) {
        if (!triggerMatches(wf.triggerType!, wf.triggerConfig as Record<string, unknown>, payload)) continue;
        // A workflow's own actions never re-trigger the same workflow directly.
        if (parent && parent.workflowId === wf.id) continue;
        const exec = await startExecution(wf, {
          triggerType: wf.triggerType!,
          triggerEventId: event.id,
          triggerData: { ...payload, eventType: event.type },
          entity: entityForEvent(event.type, event.entityType, event.entityId, payload),
          depth: event.depth,
          parentExecutionId: event.causationExecutionId,
          idempotencyKey: `evt:${event.id}`,
        });
        if (exec) matched++;
      }
    }
    const [{ deliverOutgoingWebhooks }, { attributeConversions }] = await Promise.all([
      import("@/server/services/webhook.service"),
      import("@/server/marketing/campaign-runner"),
    ]);
    await deliverOutgoingWebhooks(event);
    await attributeConversions(event);
  }
  await prisma.domainEvent.update({ where: { id: eventId }, data: { processedAt: new Date(), attempts: { increment: 1 } } });
  return { matched };
}

// ───────────────────────────── Node execution ─────────────────────────────

interface NodeOutcome {
  output: Record<string, unknown>;
  handle?: string | null;
  delayUntil?: Date;
  skipped?: boolean;
}

function delayTarget(config: Record<string, unknown>): Date {
  if (config.mode === "until" && config.until) {
    const d = new Date(String(config.until));
    return Number.isNaN(d.getTime()) ? new Date() : d;
  }
  const amount = Number(config.amount ?? 0);
  const now = new Date();
  return config.unit === "minutes" ? addMinutes(now, amount) : config.unit === "hours" ? addHours(now, amount) : addDays(now, amount);
}

export async function runNode(
  node: WorkflowNodeDef,
  args: { context: ExecContext; organizationId: string; executionId: string; depth: number; workflow: { id: string; name: string }; dryRun: boolean },
): Promise<NodeOutcome> {
  switch (node.type) {
    case "TRIGGER":
      return { output: { trigger: node.kind } };
    case "CONDITION": {
      const passed = evaluateGroup(node.config as unknown as ConditionGroup, args.context);
      return { output: { result: passed }, handle: passed ? "true" : "false" };
    }
    case "BRANCH": {
      const branches = (node.config.branches as ({ id: string; label: string } & ConditionGroup)[]) ?? [];
      const hit = branches.find((b) => evaluateGroup(b, args.context));
      return { output: { branch: hit?.label ?? "Default" }, handle: hit?.id ?? "default" };
    }
    case "DELAY": {
      const until = delayTarget(node.config);
      return { output: { waitUntil: until.toISOString() }, delayUntil: until };
    }
    case "ACTION": {
      const ctx = systemContext(args.organizationId, { actorType: "WORKFLOW", executionId: args.executionId, depth: args.depth + 1 });
      const res = await runAction({ node, ctx, context: args.context, executionId: args.executionId, workflow: args.workflow, dryRun: args.dryRun });
      return { output: res.output, skipped: res.outcome === "skipped" };
    }
  }
}

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED", "SKIPPED"]);

async function enqueueNext(executionId: string, keys: string[], delayUntil?: Date) {
  const delay = delayUntil ? Math.max(0, delayUntil.getTime() - Date.now()) : 0;
  for (const key of keys) {
    await enqueue<WorkflowJob>("workflows", "node", { executionId, nodeKey: key }, { jobId: jobId("wfx", executionId, key), delay });
  }
}

/** BullMQ processor for one workflow step. */
export async function executeNodeJob(job: Pick<Job<WorkflowJob>, "data" | "attemptsMade" | "opts">) {
  const { executionId, nodeKey } = job.data;
  const exec = await prisma.workflowExecution.findUnique({ where: { id: executionId }, include: { workflow: { select: { id: true, name: true, status: true } } } });
  if (!exec || TERMINAL.has(exec.status)) return { skipped: "execution finished" };
  const def = await loadVersionDefinition(exec.versionId);
  const node = def.nodes.find((n) => n.key === nodeKey);
  if (!node) {
    await prisma.workflowExecution.update({ where: { id: executionId }, data: { status: "FAILED", error: `Step ${nodeKey} not found in version`, finishedAt: new Date() } });
    return { failed: true };
  }
  if (exec.status !== "RUNNING") {
    await prisma.workflowExecution.update({ where: { id: executionId }, data: { status: "RUNNING", startedAt: exec.startedAt ?? new Date(), nextResumeAt: null } });
  }

  const existing = await prisma.workflowExecutionStep.findUnique({ where: { executionId_nodeKey_iteration: { executionId, nodeKey, iteration: 0 } } });
  if (existing?.status === "COMPLETED" || existing?.status === "SKIPPED") {
    // Retried job after the step already completed: just make sure successors are queued.
    const out = (existing.output as { __handle?: string | null; __next?: string[]; __delayUntil?: string } | null) ?? {};
    await enqueueNext(executionId, out.__next ?? [], out.__delayUntil ? new Date(out.__delayUntil) : undefined);
    return { replayed: true };
  }
  const attempt = job.attemptsMade + 1;
  await prisma.workflowExecutionStep.upsert({
    where: { executionId_nodeKey_iteration: { executionId, nodeKey, iteration: 0 } },
    update: { status: "RUNNING", attempt, error: null, startedAt: new Date() },
    create: { organizationId: exec.organizationId, executionId, nodeKey, nodeType: node.type, kind: node.kind, status: "RUNNING", attempt },
  });

  let outcome: NodeOutcome;
  try {
    const context = await buildContext(exec.organizationId, exec.entityType && exec.entityId ? { type: exec.entityType as "lead", id: exec.entityId } : null, (exec.triggerData as Record<string, unknown>) ?? {}, exec.startedAt ?? exec.createdAt);
    outcome = await runNode(node, { context, organizationId: exec.organizationId, executionId, depth: exec.depth, workflow: exec.workflow, dryRun: false });
  } catch (error) {
    // Integration errors carry their own retry flag; validation/permission/not-found errors are permanent;
    // anything else (database or network hiccups) is retried with backoff.
    const retryable = error instanceof IntegrationError ? error.retryable : !(error instanceof AppError);
    const final = !retryable || attempt >= (job.opts.attempts ?? 1);
    const message = (error as Error).message?.slice(0, 2000) ?? "Unknown error";
    await prisma.workflowExecutionStep.update({
      where: { executionId_nodeKey_iteration: { executionId, nodeKey, iteration: 0 } },
      data: { status: "FAILED", error: message, finishedAt: new Date() },
    });
    if (final) {
      await prisma.workflowExecution.update({ where: { id: executionId }, data: { status: "FAILED", error: `${node.label ?? node.kind}: ${message}`, finishedAt: new Date() } });
      await publishRealtime(exec.organizationId, { type: "workflow.failed", paths: ["/automations"] });
      throw new UnrecoverableError(message);
    }
    throw error;
  }

  const next = node.type === "CONDITION" || node.type === "BRANCH" ? nextNodes(def, nodeKey, outcome.handle ?? null) : nextNodes(def, nodeKey);
  const done = await prisma.$transaction(async (tx) => {
    await tx.workflowExecutionStep.update({
      where: { executionId_nodeKey_iteration: { executionId, nodeKey, iteration: 0 } },
      data: {
        status: outcome.skipped ? "SKIPPED" : "COMPLETED",
        output: { ...outcome.output, __handle: outcome.handle ?? null, __next: next, __delayUntil: outcome.delayUntil?.toISOString() } as Prisma.InputJsonValue,
        finishedAt: new Date(),
      },
    });
    const updated = await tx.workflowExecution.update({
      where: { id: executionId },
      data: {
        pendingPaths: { increment: next.length - 1 },
        ...(outcome.delayUntil && next.length ? { status: "WAITING", nextResumeAt: outcome.delayUntil } : {}),
      },
    });
    if (updated.pendingPaths <= 0 && updated.status !== "CANCELLED") {
      await tx.workflowExecution.update({ where: { id: executionId }, data: { status: "COMPLETED", finishedAt: new Date(), pendingPaths: 0 } });
      return true;
    }
    return false;
  });
  await enqueueNext(executionId, next, outcome.delayUntil);
  if (done) await publishRealtime(exec.organizationId, { type: "workflow.completed", paths: ["/automations"] });
  return { node: nodeKey, next };
}

/** Re-queues the failed step of a failed execution (manual retry from the UI). */
export async function retryExecution(organizationId: string, executionId: string) {
  const exec = await prisma.workflowExecution.findFirst({ where: { id: executionId, organizationId } });
  if (!exec || exec.status !== "FAILED") throw new IntegrationError("Only failed executions can be retried.", false);
  const failed = await prisma.workflowExecutionStep.findFirst({ where: { executionId, status: "FAILED" }, orderBy: { startedAt: "desc" } });
  if (!failed) throw new IntegrationError("No failed step to retry.", false);
  await prisma.$transaction([
    prisma.workflowExecutionStep.update({ where: { id: failed.id }, data: { status: "RUNNING", error: null } }),
    prisma.workflowExecution.update({ where: { id: executionId }, data: { status: "RUNNING", error: null, finishedAt: null } }),
  ]);
  await enqueue<WorkflowJob>("workflows", "node", { executionId, nodeKey: failed.nodeKey }, { jobId: jobId("wfx", executionId, failed.nodeKey, "retry", Date.now()) });
}

export async function cancelExecution(organizationId: string, executionId: string) {
  const res = await prisma.workflowExecution.updateMany({
    where: { id: executionId, organizationId, status: { in: ["PENDING", "RUNNING", "WAITING"] } },
    data: { status: "CANCELLED", finishedAt: new Date(), error: "Cancelled by user" },
  });
  if (!res.count) throw new IntegrationError("Only running or waiting executions can be cancelled.", false);
}

// ───────────────────────────── Test runs (dry run) ─────────────────────────────

export interface TestStep {
  nodeKey: string;
  label: string;
  type: string;
  kind: string;
  status: "completed" | "skipped" | "failed";
  output: Record<string, unknown>;
  error?: string;
}

/**
 * Walks the (draft) graph synchronously against a real record without side effects:
 * conditions are evaluated for real, actions describe what they would do, delays are noted.
 */
export async function runTestExecution(organizationId: string, workflow: { id: string; name: string }, def: WorkflowDefinition, entity: EntityRef, triggerData: Record<string, unknown> = {}) {
  const issues = validateWorkflowGraph(def);
  if (issues.length) return { ok: false as const, issues, steps: [] as TestStep[] };
  const context = await buildContext(organizationId, entity, triggerData, new Date());
  const steps: TestStep[] = [];
  const trigger = def.nodes.find((n) => n.type === "TRIGGER")!;
  const queue = [trigger.key];
  while (queue.length && steps.length < 200) {
    const key = queue.shift()!;
    const node = def.nodes.find((n) => n.key === key)!;
    try {
      const outcome = await runNode(node, { context, organizationId, executionId: `test-${workflow.id}`, depth: 0, workflow, dryRun: true });
      steps.push({ nodeKey: key, label: node.label ?? node.kind, type: node.type, kind: node.kind, status: outcome.skipped ? "skipped" : "completed", output: outcome.output });
      queue.push(...(node.type === "CONDITION" || node.type === "BRANCH" ? nextNodes(def, key, outcome.handle ?? null) : nextNodes(def, key)));
    } catch (e) {
      steps.push({ nodeKey: key, label: node.label ?? node.kind, type: node.type, kind: node.kind, status: "failed", output: {}, error: (e as Error).message });
    }
  }
  return { ok: true as const, issues: [], steps };
}

import { addDays } from "date-fns";
import type { Workflow } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { systemContext } from "@/server/context";
import { getQueue, enqueue, jobId } from "@/server/queue/queues";
import { withEvents } from "@/server/events/events";
import { notifyUsers } from "@/server/services/notification.service";
import { startExecution } from "@/server/automation/engine";
import { scheduleDelivery } from "@/server/messaging/outbound";
import { evaluateGroup, type ConditionGroup } from "@/server/automation/conditions";
import { formatDue } from "@/lib/format";

/** Re-enqueues outbox events that were not processed (e.g. enqueue failed or worker crashed). */
export async function sweepOutbox() {
  const stale = await prisma.domainEvent.findMany({
    where: { processedAt: null, createdAt: { lt: new Date(Date.now() - 30_000) } },
    orderBy: { createdAt: "asc" },
    take: 500,
    select: { id: true },
  });
  const queue = getQueue("events");
  let requeued = 0;
  for (const e of stale) {
    const id = jobId("evt", e.id);
    const job = await queue.getJob(id);
    if (!job) {
      await queue.add("process", { eventId: e.id }, { jobId: id });
      requeued++;
    } else if (await job.isFailed()) {
      await job.retry();
      requeued++;
    }
  }
  return { checked: stale.length, requeued };
}

/**
 * Self-healing for delayed workflow steps: if a WAITING execution is more than 5 minutes past its
 * resume time and the delayed job is no longer in Redis (e.g. Redis data was lost or the database was
 * restored from a backup), the steps after the delay are queued again. Job ids are deterministic and
 * steps are idempotent, so this never runs a step twice.
 */
export async function sweepStalledExecutions() {
  const stalled = await prisma.workflowExecution.findMany({
    where: { status: "WAITING", nextResumeAt: { lt: new Date(Date.now() - 5 * 60_000) } },
    orderBy: { nextResumeAt: "asc" },
    take: 200,
    select: { id: true, version: { select: { definition: true } }, steps: { select: { nodeKey: true, nodeType: true, status: true } } },
  });
  const queue = getQueue("workflows");
  let requeued = 0;
  for (const exec of stalled) {
    const def = exec.version.definition as unknown as { edges?: { source: string; target: string }[] } | null;
    const done = new Set(exec.steps.map((s) => s.nodeKey));
    const delays = exec.steps.filter((s) => s.nodeType === "DELAY" && s.status === "COMPLETED").map((s) => s.nodeKey);
    const pending = (def?.edges ?? []).filter((e) => delays.includes(e.source) && !done.has(e.target)).map((e) => e.target);
    for (const nodeKey of pending) {
      const id = jobId("wfx", exec.id, nodeKey);
      const job = await queue.getJob(id);
      if (!job) {
        await queue.add("node", { executionId: exec.id, nodeKey }, { jobId: id });
        requeued++;
      } else if (await job.isFailed()) {
        await job.retry();
        requeued++;
      }
    }
  }
  return { checked: stalled.length, requeued };
}

/**
 * Re-queues outbound messages that are still QUEUED/SCHEDULED more than 10 minutes after they were
 * due but have no job in Redis. Delivery is status-guarded, so a message is never sent twice.
 */
export async function sweepStalledMessages() {
  const cutoff = new Date(Date.now() - 10 * 60_000);
  const stale = await prisma.message.findMany({
    where: { OR: [{ status: "QUEUED", queuedAt: { lt: cutoff } }, { status: "SCHEDULED", scheduledAt: { lt: cutoff } }] },
    orderBy: { createdAt: "asc" },
    take: 500,
    select: { id: true, scheduledAt: true },
  });
  const queue = getQueue("messages");
  let requeued = 0;
  for (const m of stale) {
    const job = await queue.getJob(jobId("msg", m.id, m.scheduledAt?.getTime() ?? 0));
    if (!job) {
      await scheduleDelivery(m);
      requeued++;
    } else if (await job.isFailed()) {
      await job.retry();
      requeued++;
    }
  }
  return { checked: stale.length, requeued };
}

/** Flags newly overdue tasks once: notifies the assignee and emits `task.overdue` for automations. */
export async function processOverdueTasks() {
  const now = new Date();
  const tasks = await prisma.task.findMany({
    where: { status: { in: ["OPEN", "IN_PROGRESS"] }, dueAt: { lt: now }, overdueNotifiedAt: null, organization: { status: "ACTIVE" } },
    take: 500,
    orderBy: { dueAt: "asc" },
  });
  let flagged = 0;
  for (const t of tasks) {
    const claimed = await prisma.task.updateMany({ where: { id: t.id, overdueNotifiedAt: null }, data: { overdueNotifiedAt: now } });
    if (!claimed.count) continue; // another worker took it
    const ctx = systemContext(t.organizationId);
    await withEvents(ctx, async (_tx, emit) => {
      await emit({
        type: "task.overdue",
        entityType: "task",
        entityId: t.id,
        payload: { taskId: t.id, type: t.type, leadId: t.leadId, contactId: t.contactId, dealId: t.dealId, assigneeId: t.assigneeId, dueAt: t.dueAt?.toISOString() },
      });
    });
    if (t.assigneeId) {
      await notifyUsers(t.organizationId, [t.assigneeId], {
        type: "task.overdue",
        title: t.type === "FOLLOW_UP" ? "Follow-up overdue" : "Task overdue",
        body: `${t.title} was due ${formatDue(t.dueAt)}.`,
        link: `/tasks?task=${t.id}`,
      });
    }
    flagged++;
  }
  return { flagged };
}

/** Delivers one task reminder (delayed job). Stale jobs (task rescheduled) are ignored. */
export async function sendTaskReminder(taskId: string, at?: string) {
  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task || !task.reminderAt || task.reminderSentAt) return { skipped: true };
  if (task.status === "COMPLETED" || task.status === "CANCELLED") return { skipped: true };
  if (at && Math.abs(new Date(at).getTime() - task.reminderAt.getTime()) > 1000) return { stale: true };
  if (task.reminderAt.getTime() > Date.now() + 5000) return { early: true };
  const claimed = await prisma.task.updateMany({ where: { id: taskId, reminderSentAt: null }, data: { reminderSentAt: new Date() } });
  if (!claimed.count) return { skipped: true };
  if (task.assigneeId) {
    const when = task.type === "MEETING" ? task.startAt : task.dueAt;
    await notifyUsers(task.organizationId, [task.assigneeId], {
      type: "task.reminder",
      title: task.type === "MEETING" ? `Upcoming meeting: ${task.title}` : `Reminder: ${task.title}`,
      body: when ? `${task.type === "MEETING" ? "Starts" : "Due"} ${formatDue(when)}` : undefined,
      link: `/tasks?task=${task.id}`,
      email: true,
    });
  }
  return { sent: true };
}

export async function sweepTaskReminders() {
  const now = new Date();
  const due = await prisma.task.findMany({
    where: { reminderSentAt: null, reminderAt: { lte: now, gte: addDays(now, -1) }, status: { in: ["OPEN", "IN_PROGRESS"] } },
    select: { id: true },
    take: 500,
  });
  for (const t of due) await sendTaskReminder(t.id);
  return { sent: due.length };
}

/** Starts "Customer inactivity" workflows for customers without activity for N days (once per inactivity period). */
export async function processCustomerInactivity() {
  const workflows = await prisma.workflow.findMany({ where: { status: "ACTIVE", triggerType: "customer.inactive", activeVersionId: { not: null }, organization: { status: "ACTIVE" } } });
  let started = 0;
  for (const wf of workflows) {
    const days = Number((wf.triggerConfig as { days?: number } | null)?.days ?? 30);
    const cutoff = addDays(new Date(), -days);
    const contacts = await prisma.contact.findMany({
      where: {
        organizationId: wf.organizationId,
        lifecycleStage: "CUSTOMER",
        archivedAt: null,
        OR: [{ lastActivityAt: { lt: cutoff } }, { lastActivityAt: null, createdAt: { lt: cutoff } }],
      },
      select: { id: true, lastActivityAt: true },
      take: 500,
    });
    for (const c of contacts) {
      const exec = await startExecution(wf, {
        triggerType: "customer.inactive",
        triggerData: { contactId: c.id, inactiveDays: days, lastActivityAt: c.lastActivityAt?.toISOString() ?? null },
        entity: { type: "contact", id: c.id },
        depth: 0,
        idempotencyKey: `inactive:${c.id}:${c.lastActivityAt?.toISOString() ?? "never"}`,
      });
      if (exec) started++;
    }
  }
  return { started };
}

/** Restores availability for members whose "unavailable until" date has passed. */
export async function resetAvailability() {
  const res = await prisma.membership.updateMany({ where: { isAvailable: false, unavailableUntil: { lt: new Date() } }, data: { isAvailable: true, unavailableUntil: null } });
  return { restored: res.count };
}

// ───────────────────────────── Scheduled workflows ─────────────────────────────

interface ScheduleConfig {
  mode: "cron" | "once";
  cron?: string | null;
  at?: string | null;
  timezone?: string;
  target?: "none" | "lead" | "contact";
  filter?: ConditionGroup;
  limit?: number;
}

/** Registers or removes the BullMQ scheduler for a workflow with a "schedule" trigger. */
export async function syncWorkflowSchedule(workflow: Pick<Workflow, "id" | "status" | "triggerType" | "triggerConfig">) {
  const queue = getQueue("maintenance");
  const schedulerId = `wf-schedule-${workflow.id}`;
  await queue.removeJobScheduler(schedulerId).catch(() => undefined);
  if (workflow.status !== "ACTIVE" || workflow.triggerType !== "schedule") return;
  const c = (workflow.triggerConfig ?? {}) as unknown as ScheduleConfig;
  if (c.mode === "cron" && c.cron) {
    await queue.upsertJobScheduler(schedulerId, { pattern: c.cron, tz: c.timezone || "Asia/Kolkata" }, { name: "scheduled-workflow", data: { kind: "scheduled-workflow", workflowId: workflow.id } });
  } else if (c.mode === "once" && c.at) {
    const at = new Date(c.at);
    if (at.getTime() > Date.now()) {
      await enqueue("maintenance", "scheduled-workflow", { kind: "scheduled-workflow", workflowId: workflow.id }, { delay: at.getTime() - Date.now(), jobId: jobId("wf-once", workflow.id, at.getTime()) });
    }
  }
}

export async function runScheduledWorkflow(workflowId: string, fireTime: number) {
  const wf = await prisma.workflow.findUnique({ where: { id: workflowId } });
  if (!wf || wf.status !== "ACTIVE" || wf.triggerType !== "schedule" || !wf.activeVersionId) return { skipped: true };
  const c = (wf.triggerConfig ?? {}) as unknown as ScheduleConfig;
  const key = Math.floor(fireTime / 60_000); // one run per minute slot
  if (!c.target || c.target === "none") {
    await startExecution(wf, { triggerType: "schedule", triggerData: { firedAt: new Date(fireTime).toISOString() }, entity: null, depth: 0, idempotencyKey: `sched:${key}` });
    return { started: 1 };
  }
  const limit = Math.min(c.limit ?? 500, 5000);
  const filter = c.filter ?? { match: "all", conditions: [] };
  let started = 0;
  if (c.target === "lead") {
    const leads = await prisma.lead.findMany({
      where: { organizationId: wf.organizationId, status: "ACTIVE" },
      include: { stage: true, source: true, tags: { include: { tag: true } } },
      take: 20_000,
    });
    for (const l of leads) {
      if (started >= limit) break;
      const ctx = { lead: { ...l, stage: l.stage.name, source: l.source?.name ?? null, tags: l.tags.map((t) => t.tag.name), estimatedValue: l.estimatedValue ? Number(l.estimatedValue) : null } };
      if (!evaluateGroup(filter, ctx)) continue;
      if (await startExecution(wf, { triggerType: "schedule", triggerData: { firedAt: new Date(fireTime).toISOString() }, entity: { type: "lead", id: l.id }, depth: 0, idempotencyKey: `sched:${key}:${l.id}` })) started++;
    }
  } else {
    const contacts = await prisma.contact.findMany({ where: { organizationId: wf.organizationId, archivedAt: null }, include: { tags: { include: { tag: true } } }, take: 20_000 });
    for (const ct of contacts) {
      if (started >= limit) break;
      if (!evaluateGroup(filter, { contact: { ...ct, tags: ct.tags.map((t) => t.tag.name) } })) continue;
      if (await startExecution(wf, { triggerType: "schedule", triggerData: { firedAt: new Date(fireTime).toISOString() }, entity: { type: "contact", id: ct.id }, depth: 0, idempotencyKey: `sched:${key}:${ct.id}` })) started++;
    }
  }
  return { started };
}

/** Ensures every active scheduled workflow has its scheduler registered (worker start-up). */
export async function resyncAllSchedules() {
  const wfs = await prisma.workflow.findMany({ where: { status: "ACTIVE", triggerType: "schedule" } });
  for (const wf of wfs) await syncWorkflowSchedule(wf);
  return { scheduled: wfs.length };
}

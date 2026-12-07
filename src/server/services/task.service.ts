import { z } from "zod";
import { addDays, addMinutes, addMonths, addWeeks, addYears, endOfDay, startOfDay } from "date-fns";
import type { Prisma, RecurrenceFrequency, Task } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb, type TenantTx } from "@/server/db";
import { authorize, can, ownershipFilter, type Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { withEvents } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { notifyUsers } from "@/server/services/notification.service";
import { enqueue, jobId } from "@/server/queue/queues";

const optDate = z
  .union([z.coerce.date(), z.literal(""), z.null()])
  .optional()
  .transform((v) => (v === "" || v === undefined ? (v === "" ? null : undefined) : v));

export const taskInputSchema = z.object({
  title: z.string({ error: "Title is required." }).trim().min(1, "Title is required.").max(200),
  description: z.string().trim().max(5000).optional().nullable(),
  type: z.enum(["TODO", "CALL", "EMAIL", "FOLLOW_UP", "MEETING"]).default("TODO"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
  status: z.enum(["OPEN", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
  dueAt: optDate,
  startAt: optDate,
  endAt: optDate,
  allDay: z.boolean().optional(),
  location: z.string().trim().max(300).optional().nullable(),
  meetingUrl: z.string().trim().max(500).optional().nullable(),
  attendees: z.array(z.string().trim().email()).max(50).optional(),
  assigneeId: z.string().optional().nullable(),
  leadId: z.string().optional().nullable(),
  contactId: z.string().optional().nullable(),
  companyId: z.string().optional().nullable(),
  dealId: z.string().optional().nullable(),
  recurrence: z.enum(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]).optional().nullable(),
  recurrenceInterval: z.coerce.number().int().min(1).max(365).optional(),
  recurrenceEndsAt: optDate,
  reminderMinutesBefore: z.coerce.number().int().min(0).max(60 * 24 * 14).optional().nullable(),
});

export const taskListSchema = z.object({
  view: z.enum(["mine", "team", "overdue", "today", "upcoming", "completed", "all"]).default("mine"),
  assigneeId: z.string().optional(),
  type: z.enum(["TODO", "CALL", "EMAIL", "FOLLOW_UP", "MEETING"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(["dueAt", "priority", "createdAt", "completedAt"]).default("dueAt"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
});

const OPEN: Prisma.TaskWhereInput = { status: { in: ["OPEN", "IN_PROGRESS"] } };

const taskInclude = {
  assignee: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  completedBy: { select: { id: true, name: true } },
  lead: { select: { id: true, firstName: true, lastName: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
  company: { select: { id: true, name: true } },
  deal: { select: { id: true, title: true } },
} satisfies Prisma.TaskInclude;

export type TaskWithRelations = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

async function assertRefs(db: TenantDb | TenantTx, ctx: Ctx, d: { assigneeId?: string | null; leadId?: string | null; contactId?: string | null; companyId?: string | null; dealId?: string | null }) {
  if (d.assigneeId) {
    const m = await prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: d.assigneeId, status: "ACTIVE" } });
    if (!m) throw new ValidationError("Assignee must be an active team member.", { assigneeId: ["Not an active member"] });
  }
  if (d.leadId && !(await db.lead.findFirst({ where: { id: d.leadId, ...ownershipFilter(ctx, "leads") }, select: { id: true } }))) throw new ValidationError("Unknown lead.");
  if (d.contactId && !(await db.contact.findFirst({ where: { id: d.contactId }, select: { id: true } }))) throw new ValidationError("Unknown contact.");
  if (d.companyId && !(await db.company.findFirst({ where: { id: d.companyId }, select: { id: true } }))) throw new ValidationError("Unknown company.");
  if (d.dealId && !(await db.deal.findFirst({ where: { id: d.dealId, ...ownershipFilter(ctx, "deals") }, select: { id: true } }))) throw new ValidationError("Unknown deal.");
}

function reminderTime(t: { type: string; dueAt: Date | null; startAt: Date | null; reminderMinutesBefore: number | null }) {
  const anchor = t.type === "MEETING" ? (t.startAt ?? t.dueAt) : t.dueAt;
  if (!anchor || t.reminderMinutesBefore === null || t.reminderMinutesBefore === undefined) return null;
  return addMinutes(anchor, -t.reminderMinutesBefore);
}

/** Schedules a delayed reminder job. Stale jobs are ignored by comparing the stored reminder time. */
export async function scheduleReminder(task: Pick<Task, "id" | "organizationId" | "reminderAt" | "status">) {
  if (!task.reminderAt || task.status === "COMPLETED" || task.status === "CANCELLED") return;
  const delay = Math.max(0, task.reminderAt.getTime() - Date.now());
  try {
    await enqueue(
      "maintenance",
      "task-reminder",
      { kind: "task-reminder", taskId: task.id, organizationId: task.organizationId, at: task.reminderAt.toISOString() },
      { delay, jobId: jobId("reminder", task.id, task.reminderAt.getTime()) },
    );
  } catch (error) {
    // The periodic reminder sweep will still deliver it.
    console.error(`[tasks] could not schedule reminder for ${task.id}:`, (error as Error).message);
  }
}

/** Queues a Google Calendar sync for meetings (no-op when the integration is not configured). */
async function queueCalendarSync(task: Pick<Task, "id" | "organizationId" | "type" | "googleEventId">) {
  if (task.type !== "MEETING" && !task.googleEventId) return;
  if (!process.env.GOOGLE_CLIENT_ID) return;
  try {
    await enqueue("maintenance", "calendar-sync", { kind: "calendar-sync", taskId: task.id, organizationId: task.organizationId }, { jobId: jobId("gcal", task.id, Date.now()) });
  } catch (error) {
    console.error(`[tasks] could not queue calendar sync for ${task.id}:`, (error as Error).message);
  }
}

function relatedTarget(t: { leadId: string | null; contactId: string | null; companyId: string | null; dealId: string | null }) {
  return { leadId: t.leadId, contactId: t.contactId, companyId: t.companyId, dealId: t.dealId };
}

// ───────────────────────────── Queries ─────────────────────────────

export function buildTaskWhere(ctx: Ctx, p: z.infer<typeof taskListSchema>): Prisma.TaskWhereInput {
  const now = new Date();
  const where: Prisma.TaskWhereInput = { ...ownershipFilter(ctx, "tasks") };
  const and: Prisma.TaskWhereInput[] = [];
  switch (p.view) {
    case "mine":
      and.push({ assigneeId: ctx.userId }, OPEN);
      break;
    case "team":
      and.push(OPEN);
      break;
    case "overdue":
      and.push(OPEN, { dueAt: { lt: now } });
      break;
    case "today":
      and.push(OPEN, { OR: [{ dueAt: { gte: startOfDay(now), lte: endOfDay(now) } }, { startAt: { gte: startOfDay(now), lte: endOfDay(now) } }] });
      break;
    case "upcoming":
      and.push(OPEN, { dueAt: { gt: endOfDay(now) } });
      break;
    case "completed":
      and.push({ status: "COMPLETED" });
      break;
  }
  if (p.assigneeId === "unassigned") and.push({ assigneeId: null });
  else if (p.assigneeId) and.push({ assigneeId: p.assigneeId });
  if (p.type) and.push({ type: p.type });
  if (p.priority) and.push({ priority: p.priority });
  if (p.q) and.push({ OR: [{ title: { contains: p.q, mode: "insensitive" } }, { description: { contains: p.q, mode: "insensitive" } }] });
  if (and.length) where.AND = and;
  return where;
}

export async function listTasks(ctx: Ctx, params: z.input<typeof taskListSchema>) {
  const p = taskListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where = buildTaskWhere(ctx, p);
  const sortField = p.view === "completed" && p.sort === "dueAt" ? "completedAt" : p.sort;
  const dir = p.view === "completed" && p.sort === "dueAt" ? "desc" : p.dir;
  const [rows, total] = await Promise.all([
    db.task.findMany({
      where,
      include: taskInclude,
      orderBy: [{ [sortField]: { sort: dir, nulls: "last" } }, { createdAt: "desc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
    }),
    db.task.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize, params: p };
}

export async function taskCounts(ctx: Ctx) {
  const db = tenantDb(ctx.organizationId);
  const now = new Date();
  const scope = ownershipFilter(ctx, "tasks");
  const [mine, overdue, today, team] = await Promise.all([
    db.task.count({ where: { ...scope, ...OPEN, assigneeId: ctx.userId } }),
    db.task.count({ where: { ...scope, ...OPEN, dueAt: { lt: now } } }),
    db.task.count({ where: { ...scope, ...OPEN, dueAt: { gte: startOfDay(now), lte: endOfDay(now) } } }),
    db.task.count({ where: { ...scope, ...OPEN } }),
  ]);
  return { mine, overdue, today, team };
}

export async function listTasksForRecord(ctx: Ctx, target: { leadId: string } | { contactId: string } | { companyId: string } | { dealId: string }) {
  const db = tenantDb(ctx.organizationId);
  const rows = await db.task.findMany({
    where: target,
    include: taskInclude,
    orderBy: [{ status: "asc" }, { dueAt: { sort: "asc", nulls: "last" } }],
    take: 100,
  });
  return rows.map(serializeTask);
}

export async function listCalendarItems(ctx: Ctx, opts: { from: Date; to: Date; assigneeId?: string; types?: string[] }) {
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.TaskWhereInput = {
    ...ownershipFilter(ctx, "tasks"),
    status: { not: "CANCELLED" },
    OR: [
      { startAt: { gte: opts.from, lt: opts.to } },
      { AND: [{ startAt: null }, { dueAt: { gte: opts.from, lt: opts.to } }] },
    ],
  };
  if (opts.assigneeId === "me") where.assigneeId = ctx.userId;
  else if (opts.assigneeId) where.assigneeId = opts.assigneeId;
  if (opts.types?.length) where.type = { in: opts.types as Task["type"][] };
  const rows = await db.task.findMany({ where, include: taskInclude, orderBy: [{ startAt: "asc" }, { dueAt: "asc" }], take: 2000 });
  return rows.map(serializeTask);
}

export async function getTask(ctx: Ctx, id: string) {
  const task = await tenantDb(ctx.organizationId).task.findFirst({ where: { id, ...ownershipFilter(ctx, "tasks") }, include: taskInclude });
  if (!task) throw new NotFoundError("Task");
  return task;
}

/** Open/overdue/due-this-week per member – workload tracking. */
export async function taskWorkload(ctx: Ctx) {
  authorize(ctx, ["tasks.read.all", "team.read"]);
  const db = tenantDb(ctx.organizationId);
  const now = new Date();
  const [open, overdue, week, completed30] = await Promise.all([
    db.task.groupBy({ by: ["assigneeId"], where: { ...OPEN }, _count: { _all: true } }),
    db.task.groupBy({ by: ["assigneeId"], where: { ...OPEN, dueAt: { lt: now } }, _count: { _all: true } }),
    db.task.groupBy({ by: ["assigneeId"], where: { ...OPEN, dueAt: { gte: now, lte: addDays(now, 7) } }, _count: { _all: true } }),
    db.task.groupBy({ by: ["assigneeId"], where: { status: "COMPLETED", completedAt: { gte: addDays(now, -30) } }, _count: { _all: true } }),
  ]);
  const members = await prisma.membership.findMany({
    where: { organizationId: ctx.organizationId, status: "ACTIVE" },
    select: { userId: true, user: { select: { name: true } } },
  });
  const get = (rows: { assigneeId: string | null; _count: { _all: number } }[], id: string) => rows.find((r) => r.assigneeId === id)?._count._all ?? 0;
  return members
    .map((m) => ({
      userId: m.userId,
      name: m.user.name,
      open: get(open, m.userId),
      overdue: get(overdue, m.userId),
      dueThisWeek: get(week, m.userId),
      completed30d: get(completed30, m.userId),
    }))
    .sort((a, b) => b.open - a.open);
}

// ───────────────────────────── Mutations ─────────────────────────────

export interface CreateTaskOptions {
  /** Used by automations: skip the "assignee must be visible" checks performed for users. */
  system?: boolean;
  executionId?: string;
}

export async function createTask(ctx: Ctx, input: unknown, opts: CreateTaskOptions = {}) {
  if (!opts.system) authorize(ctx, "tasks.write");
  const data = parseInput(taskInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const assigneeId = data.assigneeId === undefined ? ctx.userId : data.assigneeId;
  await assertRefs(db, ctx, { ...data, assigneeId });
  if (data.type === "MEETING" && !data.startAt) throw new ValidationError("Meetings need a start time.", { startAt: ["Required for meetings"] });
  if (data.startAt && data.endAt && data.endAt < data.startAt) throw new ValidationError("End time must be after the start time.", { endAt: ["Must be after start"] });
  const dueAt = data.dueAt ?? (data.type === "MEETING" ? data.startAt : null) ?? null;
  const reminderMinutesBefore = data.reminderMinutesBefore ?? null;
  const reminderAt = reminderTime({ type: data.type, dueAt, startAt: data.startAt ?? null, reminderMinutesBefore });

  const task = await withEvents(ctx, async (tx, emit) => {
    const t = await tx.task.create({
      data: {
        organizationId: ctx.organizationId,
        title: data.title,
        description: data.description ?? null,
        type: data.type,
        priority: data.priority,
        status: data.status ?? "OPEN",
        dueAt,
        startAt: data.startAt ?? null,
        endAt: data.endAt ?? null,
        allDay: data.allDay ?? false,
        location: data.location ?? null,
        meetingUrl: data.meetingUrl ?? null,
        attendees: data.attendees ?? [],
        assigneeId,
        createdById: ctx.userId,
        leadId: data.leadId ?? null,
        contactId: data.contactId ?? null,
        companyId: data.companyId ?? null,
        dealId: data.dealId ?? null,
        recurrence: data.recurrence ?? null,
        recurrenceInterval: data.recurrenceInterval ?? 1,
        recurrenceEndsAt: data.recurrenceEndsAt ?? null,
        reminderMinutesBefore,
        reminderAt,
        workflowExecutionId: opts.executionId ?? null,
      },
    });
    if (t.leadId || t.contactId || t.companyId || t.dealId) {
      await logActivity(tx, ctx, {
        type: "TASK_CREATED",
        title: `${t.type === "MEETING" ? "Meeting scheduled" : t.type === "FOLLOW_UP" ? "Follow-up scheduled" : "Task created"}: ${t.title}`,
        metadata: { taskId: t.id, dueAt: t.dueAt },
        ...relatedTarget(t),
      });
    }
    await emit({ type: "task.created", entityType: "task", entityId: t.id, payload: { taskId: t.id, type: t.type, ...relatedTarget(t) } });
    return t;
  });
  await scheduleReminder(task);
  await queueCalendarSync(task);
  if (task.assigneeId && task.assigneeId !== ctx.userId) {
    await notifyUsers(ctx.organizationId, [task.assigneeId], {
      type: "task.assigned",
      title: task.type === "MEETING" ? "Meeting added to your calendar" : "New task assigned to you",
      body: task.title,
      link: `/tasks?task=${task.id}`,
    });
  }
  return task;
}

export async function updateTask(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "tasks.write");
  const data = parseInput(taskInputSchema.partial(), input);
  const db = tenantDb(ctx.organizationId);
  const before = await getTask(ctx, id);
  await assertRefs(db, ctx, data);
  const patch: Prisma.TaskUncheckedUpdateInput = {};
  const keys = [
    "title", "description", "type", "priority", "dueAt", "startAt", "endAt", "allDay", "location", "meetingUrl", "attendees", "assigneeId",
    "leadId", "contactId", "companyId", "dealId", "recurrence", "recurrenceInterval", "recurrenceEndsAt", "reminderMinutesBefore",
  ] as const;
  for (const k of keys) if (k in data) (patch as Record<string, unknown>)[k] = (data as Record<string, unknown>)[k] ?? null;
  if ("attendees" in data) patch.attendees = data.attendees ?? [];
  if ("recurrenceInterval" in data) patch.recurrenceInterval = data.recurrenceInterval ?? 1;
  const merged = { ...before, ...patch } as Task;
  patch.reminderAt = reminderTime({ type: merged.type, dueAt: merged.dueAt, startAt: merged.startAt, reminderMinutesBefore: merged.reminderMinutesBefore });
  if (patch.reminderAt?.getTime() !== before.reminderAt?.getTime()) patch.reminderSentAt = null;
  if (merged.dueAt?.getTime() !== before.dueAt?.getTime()) patch.overdueNotifiedAt = null;
  if (data.status && data.status !== before.status) {
    if (data.status === "COMPLETED") return completeTask(ctx, id);
    patch.status = data.status;
  }
  const updated = await db.task.update({ where: { id }, data: patch });
  await scheduleReminder(updated);
  await queueCalendarSync(updated);
  if (data.assigneeId && data.assigneeId !== before.assigneeId && data.assigneeId !== ctx.userId) {
    await notifyUsers(ctx.organizationId, [data.assigneeId], { type: "task.assigned", title: "Task assigned to you", body: updated.title, link: `/tasks?task=${id}` });
  }
  return updated;
}

export function nextOccurrence(date: Date, freq: RecurrenceFrequency, interval: number) {
  switch (freq) {
    case "DAILY":
      return addDays(date, interval);
    case "WEEKLY":
      return addWeeks(date, interval);
    case "MONTHLY":
      return addMonths(date, interval);
    case "YEARLY":
      return addYears(date, interval);
  }
}

/** Completes a task; recurring tasks spawn their next occurrence. */
export async function completeTask(ctx: Ctx, id: string) {
  const db = tenantDb(ctx.organizationId);
  const task = ctx.actorType === "USER" ? await getTask(ctx, id) : await db.task.findFirst({ where: { id } });
  if (!task) throw new NotFoundError("Task");
  if (ctx.actorType === "USER") authorize(ctx, "tasks.write");
  if (task.status === "COMPLETED") return task;
  const result = await withEvents(ctx, async (tx, emit) => {
    const done = await tx.task.update({
      where: { id },
      data: { status: "COMPLETED", completedAt: new Date(), completedById: ctx.userId },
    });
    let next: Task | null = null;
    if (task.recurrence && (task.dueAt || task.startAt)) {
      const anchor = task.dueAt ?? task.startAt!;
      const nextDue = nextOccurrence(anchor, task.recurrence, task.recurrenceInterval);
      if (!task.recurrenceEndsAt || nextDue <= task.recurrenceEndsAt) {
        const shift = nextDue.getTime() - anchor.getTime();
        const nextStart = task.startAt ? new Date(task.startAt.getTime() + shift) : null;
        next = await tx.task.create({
          data: {
            organizationId: ctx.organizationId,
            title: task.title,
            description: task.description,
            type: task.type,
            priority: task.priority,
            dueAt: task.dueAt ? nextDue : null,
            startAt: nextStart,
            endAt: task.endAt ? new Date(task.endAt.getTime() + shift) : null,
            allDay: task.allDay,
            location: task.location,
            meetingUrl: task.meetingUrl,
            attendees: task.attendees,
            assigneeId: task.assigneeId,
            createdById: task.createdById,
            leadId: task.leadId,
            contactId: task.contactId,
            companyId: task.companyId,
            dealId: task.dealId,
            recurrence: task.recurrence,
            recurrenceInterval: task.recurrenceInterval,
            recurrenceEndsAt: task.recurrenceEndsAt,
            seriesId: task.seriesId ?? task.id,
            reminderMinutesBefore: task.reminderMinutesBefore,
            reminderAt: reminderTime({ type: task.type, dueAt: task.dueAt ? nextDue : null, startAt: nextStart, reminderMinutesBefore: task.reminderMinutesBefore }),
          },
        });
      }
    }
    if (task.leadId || task.contactId || task.companyId || task.dealId) {
      await logActivity(tx, ctx, { type: "TASK_COMPLETED", title: `Completed: ${task.title}`, metadata: { taskId: id, type: task.type }, ...relatedTarget(task) });
    }
    await emit({
      type: "task.completed",
      entityType: "task",
      entityId: id,
      payload: { taskId: id, type: task.type, ...relatedTarget(task), completedById: ctx.userId },
    });
    return { done, next };
  });
  if (result.next) await scheduleReminder(result.next);
  return result.done;
}

export async function reopenTask(ctx: Ctx, id: string) {
  authorize(ctx, "tasks.write");
  await getTask(ctx, id);
  return tenantDb(ctx.organizationId).task.update({ where: { id }, data: { status: "OPEN", completedAt: null, completedById: null } });
}

export async function deleteTask(ctx: Ctx, id: string) {
  const task = await getTask(ctx, id);
  if (!can(ctx, "tasks.delete") && task.createdById !== ctx.userId) throw new ForbiddenError("Only the creator or a manager can delete this task.");
  await tenantDb(ctx.organizationId).task.delete({ where: { id } });
  await audit(ctx, "task.deleted", { type: "Task", id }, { title: task.title });
}

export function serializeTask(t: TaskWithRelations) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    type: t.type,
    priority: t.priority,
    status: t.status,
    dueAt: t.dueAt?.toISOString() ?? null,
    startAt: t.startAt?.toISOString() ?? null,
    endAt: t.endAt?.toISOString() ?? null,
    allDay: t.allDay,
    location: t.location,
    meetingUrl: t.meetingUrl,
    attendees: t.attendees,
    recurrence: t.recurrence,
    recurrenceInterval: t.recurrenceInterval,
    reminderMinutesBefore: t.reminderMinutesBefore,
    completedAt: t.completedAt?.toISOString() ?? null,
    completedBy: t.completedBy?.name ?? null,
    assignee: t.assignee,
    createdBy: t.createdBy?.name ?? null,
    createdAt: t.createdAt.toISOString(),
    related: t.lead
      ? { type: "lead" as const, id: t.lead.id, label: [t.lead.firstName, t.lead.lastName].filter(Boolean).join(" ") }
      : t.deal
        ? { type: "deal" as const, id: t.deal.id, label: t.deal.title }
        : t.contact
          ? { type: "contact" as const, id: t.contact.id, label: [t.contact.firstName, t.contact.lastName].filter(Boolean).join(" ") }
          : t.company
            ? { type: "company" as const, id: t.company.id, label: t.company.name }
            : null,
    leadId: t.leadId,
    contactId: t.contactId,
    companyId: t.companyId,
    dealId: t.dealId,
  };
}
export type SerializedTask = ReturnType<typeof serializeTask>;

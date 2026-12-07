import { apiRoute, jsonBody, paged, query } from "@/server/api/v1";
import { taskOut } from "@/server/api/serializers";
import { createTask, getTask, listTasks } from "@/server/services/task.service";

const pageSize = (v: string | undefined) => Math.min(100, Math.max(10, Number(v ?? 50) || 50));

/** GET /api/v1/tasks – list tasks (view: all|overdue|today|upcoming|completed; type, priority, assigneeId, q, sort, dir, page, pageSize). */
export const GET = apiRoute("tasks:read", async ({ ctx }, request) => {
  const q = query(request);
  const view = ["all", "overdue", "today", "upcoming", "completed", "team"].includes(q.view ?? "") ? q.view : "all";
  const res = await listTasks(ctx, { ...q, view, pageSize: pageSize(q.pageSize) } as Parameters<typeof listTasks>[1]);
  return paged(res.rows.map(taskOut), res.total, res.page, res.pageSize);
});

/** POST /api/v1/tasks – create a task (optionally linked to a lead, contact, company or deal). */
export const POST = apiRoute(
  "tasks:write",
  async ({ ctx }, request) => {
    const created = await createTask(ctx, await jsonBody(request));
    return { data: taskOut(await getTask(ctx, created.id)) };
  },
  { status: 201 },
);

import { apiRoute, jsonBody } from "@/server/api/v1";
import { taskOut } from "@/server/api/serializers";
import { completeTask, getTask, reopenTask, updateTask } from "@/server/services/task.service";

type Params = { id: string };

export const GET = apiRoute<Params>("tasks:read", async ({ ctx }, _request, { id }) => ({ data: taskOut(await getTask(ctx, id)) }));

/** PATCH /api/v1/tasks/{id} – partial update; `status: "COMPLETED"` completes it, `status: "OPEN"` reopens it. */
export const PATCH = apiRoute<Params>("tasks:write", async ({ ctx }, request, { id }) => {
  const { status, ...rest } = await jsonBody(request);
  if (Object.keys(rest).length) await updateTask(ctx, id, rest);
  if (status === "COMPLETED") await completeTask(ctx, id);
  else if (status === "OPEN") await reopenTask(ctx, id);
  return { data: taskOut(await getTask(ctx, id)) };
});

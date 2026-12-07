"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { completeTask, createTask, deleteTask, reopenTask, updateTask } from "@/server/services/task.service";

function refresh() {
  revalidatePath("/tasks");
  revalidatePath("/calendar");
  revalidatePath("/overview");
}

export async function createTaskAction(input: unknown, path?: string) {
  return withCtx(async (ctx) => {
    const t = await createTask(ctx, input);
    refresh();
    if (path) revalidatePath(String(path));
    return { id: t.id };
  }, "Task created.");
}

export async function updateTaskAction(id: string, input: unknown, path?: string) {
  return withCtx(async (ctx) => {
    await updateTask(ctx, String(id), input);
    refresh();
    if (path) revalidatePath(String(path));
    return null;
  }, "Task updated.");
}

export async function completeTaskAction(id: string, path?: string) {
  return withCtx(async (ctx) => {
    await completeTask(ctx, String(id));
    refresh();
    if (path) revalidatePath(String(path));
    return null;
  }, "Task completed.");
}

export async function reopenTaskAction(id: string, path?: string) {
  return withCtx(async (ctx) => {
    await reopenTask(ctx, String(id));
    refresh();
    if (path) revalidatePath(String(path));
    return null;
  }, "Task reopened.");
}

export async function deleteTaskAction(id: string, path?: string) {
  return withCtx(async (ctx) => {
    await deleteTask(ctx, String(id));
    refresh();
    if (path) revalidatePath(String(path));
    return null;
  }, "Task deleted.");
}

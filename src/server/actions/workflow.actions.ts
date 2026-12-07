"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  cancelWorkflowExecution,
  createWorkflow,
  deleteWorkflow,
  duplicateWorkflow,
  publishWorkflow,
  restoreVersion,
  retryWorkflowExecution,
  runWorkflowNow,
  saveDraft,
  setWorkflowStatus,
  testWorkflow,
} from "@/server/services/workflow.service";
import { createIncomingWebhook } from "@/server/services/webhook.service";

const refresh = (id?: string) => {
  revalidatePath("/automations");
  if (id) revalidatePath(`/automations/${id}`);
};

export async function createWorkflowAction(input: unknown) {
  return withCtx(async (ctx) => {
    const wf = await createWorkflow(ctx, input);
    refresh();
    return { id: wf.id };
  });
}

export async function saveDraftAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const res = await saveDraft(ctx, String(id), input);
    return { updatedAt: res.updatedAt.toISOString(), issues: res.issues };
  });
}

export async function publishWorkflowAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const res = await publishWorkflow(ctx, String(id), input);
    refresh(id);
    return res;
  });
}

export async function setWorkflowStatusAction(id: string, status: "ACTIVE" | "INACTIVE") {
  return withCtx(async (ctx) => {
    await setWorkflowStatus(ctx, String(id), status === "ACTIVE" ? "ACTIVE" : "INACTIVE");
    refresh(id);
    return null;
  }, status === "ACTIVE" ? "Workflow activated." : "Workflow deactivated.");
}

export async function restoreVersionAction(id: string, versionId: string) {
  return withCtx(async (ctx) => {
    const v = await restoreVersion(ctx, String(id), String(versionId));
    refresh(id);
    return v;
  });
}

export async function duplicateWorkflowAction(id: string) {
  return withCtx(async (ctx) => {
    const wf = await duplicateWorkflow(ctx, String(id));
    refresh();
    return { id: wf.id };
  }, "Workflow duplicated.");
}

export async function deleteWorkflowAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteWorkflow(ctx, String(id));
    refresh();
    return null;
  }, "Workflow deleted.");
}

export async function testWorkflowAction(id: string, input: unknown) {
  return withCtx((ctx) => testWorkflow(ctx, String(id), input));
}

export async function runWorkflowNowAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const res = await runWorkflowNow(ctx, String(id), input);
    revalidatePath(`/automations/${id}/executions`);
    return res;
  });
}

export async function retryExecutionAction(workflowId: string, executionId: string) {
  return withCtx(async (ctx) => {
    await retryWorkflowExecution(ctx, String(executionId));
    revalidatePath(`/automations/${workflowId}/executions`);
    return null;
  }, "Retry queued.");
}

export async function cancelExecutionAction(workflowId: string, executionId: string) {
  return withCtx(async (ctx) => {
    await cancelWorkflowExecution(ctx, String(executionId));
    revalidatePath(`/automations/${workflowId}/executions`);
    return null;
  }, "Execution cancelled.");
}

export async function createIncomingWebhookAction(name: string, signed: boolean) {
  return withCtx(async (ctx) => {
    const res = await createIncomingWebhook(ctx, String(name ?? ""), Boolean(signed));
    revalidatePath("/integrations");
    return res;
  });
}

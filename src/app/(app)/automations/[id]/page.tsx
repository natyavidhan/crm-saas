import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getWorkflow, workflowBuilderOptions } from "@/server/services/workflow.service";
import { WorkflowBuilder } from "./builder";

export const metadata: Metadata = { title: "Workflow builder" };

export default async function WorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requirePageSession();
  if (!can(ctx, "automations.read")) notFound();
  let data;
  try {
    data = await getWorkflow(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const options = await workflowBuilderOptions(ctx);
  const { workflow, definition } = data;
  return (
    <WorkflowBuilder
      workflow={{
        id: workflow.id,
        name: workflow.name,
        status: workflow.status,
        activeVersion: workflow.activeVersion?.version ?? null,
        versions: workflow.versions.map((v) => ({ id: v.id, version: v.version, createdAt: v.createdAt.toISOString(), createdBy: v.createdBy?.name ?? null, note: v.note })),
      }}
      definition={definition}
      options={options}
      canManage={can(ctx, "automations.manage")}
    />
  );
}

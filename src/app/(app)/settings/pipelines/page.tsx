import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { tenantDb } from "@/server/db";
import { PipelinesEditor } from "./pipelines-editor";

export const metadata: Metadata = { title: "Pipelines" };

export default async function PipelinesPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "settings.manage")) notFound();
  const pipelines = await tenantDb(ctx.organizationId).pipeline.findMany({
    orderBy: [{ isDefault: "desc" }, { position: "asc" }],
    include: { stages: { orderBy: { position: "asc" }, include: { _count: { select: { deals: true } } } }, _count: { select: { deals: true } } },
  });
  return (
    <PipelinesEditor
      pipelines={pipelines.map((p) => ({
        id: p.id,
        name: p.name,
        isDefault: p.isDefault,
        dealCount: p._count.deals,
        stages: p.stages.map((s) => ({ key: s.id, id: s.id, name: s.name, color: s.color, type: s.type, probability: s.probability })),
      }))}
    />
  );
}

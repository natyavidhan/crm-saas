import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { tenantDb } from "@/server/db";
import { LeadStagesForm } from "./lead-stages-form";

export const metadata: Metadata = { title: "Lead stages" };

export default async function LeadStagesPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "settings.manage")) notFound();
  const db = tenantDb(ctx.organizationId);
  const stages = await db.leadStage.findMany({ orderBy: { position: "asc" }, include: { _count: { select: { leads: true } } } });
  return (
    <LeadStagesForm
      stages={stages.map((s) => ({ key: s.id, id: s.id, name: s.name, color: s.color, type: s.type, isDefault: s.isDefault, count: s._count.leads }))}
    />
  );
}

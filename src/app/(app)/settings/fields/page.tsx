import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { tenantDb } from "@/server/db";
import { FieldsManager } from "./fields-manager";

export const metadata: Metadata = { title: "Custom fields" };

export default async function FieldsPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "settings.manage")) notFound();
  const fields = await tenantDb(ctx.organizationId).customFieldDefinition.findMany({ orderBy: [{ entity: "asc" }, { position: "asc" }] });
  return <FieldsManager fields={fields.map((f) => ({ id: f.id, entity: f.entity, key: f.key, label: f.label, type: f.type, options: f.options, required: f.required }))} />;
}

import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";

export const auditListSchema = z.object({
  action: z.string().trim().max(80).optional(),
  actorId: z.string().max(40).optional(),
  entityType: z.string().trim().max(40).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
});

/** Organisation audit trail, newest first. */
export async function listAuditLogs(ctx: Ctx, params: z.input<typeof auditListSchema>) {
  authorize(ctx, "audit.read");
  const p = auditListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.AuditLogWhereInput = {
    ...(p.action ? (p.action.endsWith(".") ? { action: { startsWith: p.action } } : { action: p.action }) : {}),
    ...(p.actorId ? { actorId: p.actorId } : {}),
    ...(p.entityType ? { entityType: p.entityType } : {}),
  };
  const from = p.from ? new Date(`${p.from}T00:00:00`) : null;
  const to = p.to ? new Date(`${p.to}T23:59:59.999`) : null;
  if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
    where.createdAt = { ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}), ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}) };
  }
  const pageSize = 50;
  const [rows, total] = await Promise.all([
    db.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (p.page - 1) * pageSize, take: pageSize, include: { actor: { select: { id: true, name: true, email: true } } } }),
    db.auditLog.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize };
}

/** Distinct action groups and entity types for the filters. */
export async function auditFacets(ctx: Ctx) {
  authorize(ctx, "audit.read");
  const db = tenantDb(ctx.organizationId);
  const [actions, entities] = await Promise.all([
    db.auditLog.groupBy({ by: ["action"], _count: { _all: true }, orderBy: { action: "asc" } }),
    db.auditLog.groupBy({ by: ["entityType"], where: { entityType: { not: null } }, orderBy: { entityType: "asc" } }),
  ]);
  const groups = [...new Set(actions.map((a) => `${a.action.split(".")[0]}.`))];
  return { groups, actions: actions.map((a) => a.action), entityTypes: entities.map((e) => e.entityType!).filter(Boolean) };
}

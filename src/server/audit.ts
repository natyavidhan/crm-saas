import { prisma } from "@/server/db";
import type { Ctx } from "@/server/context";
import type { Prisma } from "@/generated/prisma/client";

type AuditActor = Pick<Ctx, "organizationId" | "userId" | "actorType" | "ip" | "userAgent"> | {
  organizationId: string | null;
  userId: string | null;
  actorType?: string;
  ip?: string;
  userAgent?: string;
};

type Writer = { auditLog: { create: (args: { data: Prisma.AuditLogUncheckedCreateInput }) => Promise<unknown> } };

/**
 * Appends an audit record. Pass a transaction client to make the audit entry atomic with the
 * change it describes. Failures outside a transaction are logged (never swallowed silently) but do
 * not abort the user's operation.
 */
export async function audit(
  actor: AuditActor,
  action: string,
  entity?: { type: string; id?: string | null },
  metadata?: Record<string, unknown>,
  tx?: Writer,
): Promise<void> {
  const data: Prisma.AuditLogUncheckedCreateInput = {
    organizationId: actor.organizationId ?? null,
    actorId: actor.userId ?? null,
    actorType: actor.actorType ?? "USER",
    action,
    entityType: entity?.type ?? null,
    entityId: entity?.id ?? null,
    metadata: (metadata ?? undefined) as Prisma.InputJsonValue | undefined,
    ipAddress: actor.ip ?? null,
    userAgent: actor.userAgent?.slice(0, 500) ?? null,
  };
  if (tx) {
    await tx.auditLog.create({ data });
    return;
  }
  try {
    await prisma.auditLog.create({ data });
  } catch (error) {
    console.error(`[audit] failed to record ${action}:`, (error as Error).message);
  }
}

/** Shallow diff of changed scalar fields, for audit metadata. */
export function diffFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  keys: string[],
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of keys) {
    if (!(key in after)) continue;
    const a = normalize(before[key]);
    const b = normalize(after[key]);
    if (JSON.stringify(a) !== JSON.stringify(b)) changes[key] = { from: a, to: b };
  }
  return changes;
}

function normalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object" && "toFixed" in value && typeof (value as { toString: () => string }).toString === "function") {
    return (value as { toString: () => string }).toString();
  }
  return value ?? null;
}

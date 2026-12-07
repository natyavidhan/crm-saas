import { prisma } from "@/server/db";
import type { Ctx } from "@/server/context";

/** Lightweight option lists used by forms and filters across modules. */
export async function memberOptions(ctx: Ctx) {
  const rows = await prisma.membership.findMany({
    where: { organizationId: ctx.organizationId, status: "ACTIVE" },
    select: { userId: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return rows.map((r) => ({ id: r.userId, name: r.user.name }));
}

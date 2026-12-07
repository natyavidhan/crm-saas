import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { can, type Ctx } from "@/server/context";

function requireSuperAdmin(ctx: Ctx) {
  if (!ctx.isSuperAdmin || !can(ctx, "platform.admin")) throw new ForbiddenError("Platform administrators only.");
}

export async function listOrganizationsForPlatform(ctx: Ctx) {
  requireSuperAdmin(ctx);
  const orgs = await prisma.organization.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      createdAt: true,
      _count: { select: { memberships: true, leads: true, deals: true, contacts: true } },
    },
  });
  const [users, activeSessions] = await Promise.all([
    prisma.user.count(),
    prisma.userSession.count({ where: { revokedAt: null, expiresAt: { gt: new Date() } } }),
  ]);
  return { orgs, users, activeSessions };
}

export async function setOrganizationStatus(ctx: Ctx, organizationId: string, status: "ACTIVE" | "SUSPENDED") {
  requireSuperAdmin(ctx);
  if (organizationId === ctx.organizationId && status === "SUSPENDED") {
    throw new ForbiddenError("Switch to another organisation before suspending your current one.");
  }
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) throw new NotFoundError("Organisation");
  await prisma.organization.update({ where: { id: organizationId }, data: { status } });
  await audit({ ...ctx, organizationId }, status === "SUSPENDED" ? "platform.organization_suspended" : "platform.organization_reactivated", {
    type: "Organization",
    id: organizationId,
  });
}

import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { createOrganizationDefaults } from "@/server/services/org-defaults";
import { ROLE_DEFINITIONS, type RoleKey } from "@/server/rbac/permissions";
import type { Ctx } from "@/server/context";

export function uid(prefix = "t") {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

export function ctxFor(organizationId: string, userId: string, role: RoleKey): Ctx {
  return {
    organizationId,
    userId,
    role,
    permissions: new Set(ROLE_DEFINITIONS[role].permissions),
    actorType: "USER",
    isSuperAdmin: role === "SUPER_ADMIN",
  };
}

/** Creates an organisation (with default stages/pipeline/etc.) and one user per requested role. */
export async function createOrgWithUsers<R extends RoleKey>(roles: R[], name = uid("org")) {
  const org = await prisma.$transaction(async (tx) => {
    const created = await tx.organization.create({ data: { name, slug: uid("slug") } });
    await createOrganizationDefaults(tx, created.id);
    return created;
  });
  const roleRows = await prisma.role.findMany();
  const users = {} as Record<R, { id: string; email: string; ctx: Ctx }>;
  for (const role of roles) {
    const email = `${uid(role.toLowerCase())}@test.local`;
    const user = await prisma.user.create({
      data: { email, name: `${role} user`, emailVerifiedAt: new Date(), passwordHash: null },
    });
    await prisma.membership.create({
      data: { userId: user.id, organizationId: org.id, roleId: roleRows.find((r) => r.key === role)!.id },
    });
    users[role] = { id: user.id, email, ctx: ctxFor(org.id, user.id, role) };
  }
  return { org, users };
}

import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/server/db";
import { permissionsForRole } from "@/server/rbac/roles";
import { UnauthorizedError } from "@/server/errors";
import type { Ctx } from "@/server/context";
import type { Permission, RoleKey } from "@/server/rbac/permissions";
import { clientIp } from "@/server/security/rate-limit";

export interface AppSession {
  sessionId: string;
  user: { id: string; name: string; email: string; image: string | null; isSuperAdmin: boolean; timezone: string };
  memberships: { organizationId: string; organizationName: string; roleKey: string; roleName: string }[];
  /** null when the user has no active organisation (onboarding required). */
  ctx: Ctx | null;
  organization: { id: string; name: string; slug: string; currency: string; timezone: string } | null;
}

/** Resolves the signed-in user, active organisation, role and permissions once per request. */
export const getAppSession = cache(async (): Promise<AppSession | null> => {
  const session = await auth();
  if (!session?.user?.id) return null;

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, name: true, email: true, image: true, isSuperAdmin: true, timezone: true, status: true },
  });
  if (!user || user.status !== "ACTIVE") return null;

  const memberships = await prisma.membership.findMany({
    where: { userId: user.id, status: "ACTIVE", organization: { status: "ACTIVE" } },
    select: {
      organizationId: true,
      organization: { select: { id: true, name: true, slug: true, currency: true, timezone: true } },
      role: { select: { key: true, name: true } },
    },
    orderBy: { joinedAt: "asc" },
  });

  const active = memberships.find((m) => m.organizationId === session.orgId) ?? memberships[0] ?? null;
  const h = await headers();

  let ctx: Ctx | null = null;
  if (active) {
    const roleKey = (user.isSuperAdmin ? "SUPER_ADMIN" : active.role.key) as RoleKey;
    const permissions = await permissionsForRole(roleKey);
    ctx = {
      organizationId: active.organizationId,
      userId: user.id,
      role: roleKey,
      permissions: permissions as ReadonlySet<Permission>,
      actorType: "USER",
      isSuperAdmin: user.isSuperAdmin,
      ip: clientIp(h),
      userAgent: h.get("user-agent") ?? undefined,
    };
  }

  return {
    sessionId: session.sid,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      isSuperAdmin: user.isSuperAdmin,
      timezone: user.timezone,
    },
    memberships: memberships.map((m) => ({
      organizationId: m.organizationId,
      organizationName: m.organization.name,
      roleKey: m.role.key,
      roleName: m.role.name,
    })),
    ctx,
    organization: active?.organization ?? null,
  };
});

/** For pages: redirects to /login (or onboarding) when there is no usable session. */
export async function requirePageSession(): Promise<AppSession & { ctx: Ctx; organization: NonNullable<AppSession["organization"]> }> {
  const s = await getAppSession();
  if (!s) redirect("/login");
  if (!s.ctx || !s.organization) redirect("/onboarding");
  return s as AppSession & { ctx: Ctx; organization: NonNullable<AppSession["organization"]> };
}

/** For pages that need only an authenticated user (e.g. onboarding). */
export async function requireUserSession(): Promise<AppSession> {
  const s = await getAppSession();
  if (!s) redirect("/login");
  return s;
}

/** For server actions / route handlers: throws instead of redirecting. */
export async function requireCtx(): Promise<Ctx> {
  const s = await getAppSession();
  if (!s?.ctx) throw new UnauthorizedError();
  return s.ctx;
}

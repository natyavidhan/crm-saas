import { ALL_PERMISSIONS, type Permission, type RoleKey } from "@/server/rbac/permissions";
import { ForbiddenError } from "@/server/errors";

export type ActorType = "USER" | "SYSTEM" | "WORKFLOW" | "API" | "PUBLIC";

/**
 * Request/job context passed to every domain service. The organization id always comes from the
 * authenticated session (or a verified token/API key), never from user input.
 */
export interface Ctx {
  organizationId: string;
  userId: string | null;
  role: RoleKey | "SYSTEM";
  permissions: ReadonlySet<Permission>;
  actorType: ActorType;
  isSuperAdmin: boolean;
  ip?: string;
  userAgent?: string;
  /** Set when a workflow execution performs the action (cycle protection & audit). */
  executionId?: string;
  depth?: number;
}

export function can(ctx: Ctx, permission: Permission): boolean {
  return ctx.permissions.has(permission);
}

export function canAny(ctx: Ctx, permissions: Permission[]): boolean {
  return permissions.some((p) => ctx.permissions.has(p));
}

export function authorize(ctx: Ctx, permission: Permission | Permission[], message?: string): void {
  const list = Array.isArray(permission) ? permission : [permission];
  if (!canAny(ctx, list)) throw new ForbiddenError(message);
}

/** Context for background jobs and automations acting on behalf of an organization. */
export function systemContext(
  organizationId: string,
  opts: { actorType?: ActorType; executionId?: string; depth?: number; userId?: string | null } = {},
): Ctx {
  return {
    organizationId,
    userId: opts.userId ?? null,
    role: "SYSTEM",
    permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== "platform.admin")),
    actorType: opts.actorType ?? "SYSTEM",
    isSuperAdmin: false,
    executionId: opts.executionId,
    depth: opts.depth,
  };
}

type Scoped = "leads" | "deals" | "tasks" | "inbox";

/**
 * Record-level visibility. Users with `<area>.read.all` see everything; otherwise only records
 * they own / are assigned. Returns a Prisma `where` fragment.
 */
export function ownershipFilter(ctx: Ctx, area: Scoped): Record<string, unknown> {
  if (ctx.actorType !== "USER") return {};
  switch (area) {
    case "leads":
      if (can(ctx, "leads.read.all")) return {};
      if (can(ctx, "leads.read.own")) return { ownerId: ctx.userId };
      throw new ForbiddenError();
    case "deals":
      if (can(ctx, "deals.read.all")) return {};
      if (can(ctx, "deals.read.own")) return { ownerId: ctx.userId };
      throw new ForbiddenError();
    case "tasks":
      if (can(ctx, "tasks.read.all")) return {};
      return { OR: [{ assigneeId: ctx.userId }, { createdById: ctx.userId }] };
    case "inbox":
      if (can(ctx, "inbox.read.all")) return {};
      if (can(ctx, "inbox.read.own")) return { assigneeId: ctx.userId };
      throw new ForbiddenError();
  }
}

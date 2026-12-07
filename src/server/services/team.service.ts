import { z } from "zod";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { authorize, can, type Ctx } from "@/server/context";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { ASSIGNABLE_ROLES, type RoleKey } from "@/server/rbac/permissions";
import { getRoleByKey } from "@/server/rbac/roles";

export async function listMembers(ctx: Ctx) {
  authorize(ctx, "team.read");
  const members = await prisma.membership.findMany({
    where: { organizationId: ctx.organizationId },
    include: {
      user: { select: { id: true, name: true, email: true, image: true, lastLoginAt: true, jobTitle: true } },
      role: { select: { key: true, name: true } },
    },
    orderBy: [{ status: "asc" }, { joinedAt: "asc" }],
  });
  const userIds = members.map((m) => m.userId);
  const [openLeads, openTasks, openDeals] = await Promise.all([
    prisma.lead.groupBy({
      by: ["ownerId"],
      where: { organizationId: ctx.organizationId, ownerId: { in: userIds }, status: "ACTIVE" },
      _count: { _all: true },
    }),
    prisma.task.groupBy({
      by: ["assigneeId"],
      where: { organizationId: ctx.organizationId, assigneeId: { in: userIds }, status: { in: ["OPEN", "IN_PROGRESS"] } },
      _count: { _all: true },
    }),
    prisma.deal.groupBy({
      by: ["ownerId"],
      where: { organizationId: ctx.organizationId, ownerId: { in: userIds }, status: "OPEN" },
      _count: { _all: true },
    }),
  ]);
  const leadMap = new Map(openLeads.map((r) => [r.ownerId, r._count._all]));
  const taskMap = new Map(openTasks.map((r) => [r.assigneeId, r._count._all]));
  const dealMap = new Map(openDeals.map((r) => [r.ownerId, r._count._all]));
  return members.map((m) => ({
    id: m.id,
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    jobTitle: m.user.jobTitle,
    roleKey: m.role.key,
    roleName: m.role.name,
    status: m.status,
    isAvailable: m.isAvailable,
    unavailableUntil: m.unavailableUntil,
    maxOpenLeads: m.maxOpenLeads,
    territories: m.territories,
    lastLoginAt: m.user.lastLoginAt,
    joinedAt: m.joinedAt,
    openLeads: leadMap.get(m.userId) ?? 0,
    openTasks: taskMap.get(m.userId) ?? 0,
    openDeals: dealMap.get(m.userId) ?? 0,
  }));
}

/** Active members for pickers (owner/assignee selects). */
export async function listAssignableUsers(ctx: Ctx) {
  const members = await prisma.membership.findMany({
    where: { organizationId: ctx.organizationId, status: "ACTIVE" },
    select: { userId: true, user: { select: { name: true, email: true } }, role: { select: { key: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return members.map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, roleKey: m.role.key }));
}

export async function assertActiveMember(organizationId: string, userId: string | null | undefined) {
  if (!userId) return;
  const m = await prisma.membership.findFirst({ where: { organizationId, userId, status: "ACTIVE" }, select: { id: true } });
  if (!m) throw new ValidationError("The selected user is not an active member of this organisation.");
}

export async function listPendingInvitations(ctx: Ctx) {
  authorize(ctx, "team.read");
  return prisma.invitation.findMany({
    where: { organizationId: ctx.organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    include: { role: { select: { name: true } }, invitedBy: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
}

async function getMembership(ctx: Ctx, membershipId: string) {
  const m = await prisma.membership.findFirst({
    where: { id: membershipId, organizationId: ctx.organizationId },
    include: { role: true },
  });
  if (!m) throw new NotFoundError("Member");
  return m;
}

async function assertNotLastAdmin(ctx: Ctx, membershipId: string) {
  const admins = await prisma.membership.count({
    where: { organizationId: ctx.organizationId, status: "ACTIVE", role: { key: "ORG_ADMIN" }, id: { not: membershipId } },
  });
  if (admins === 0) throw new ConflictError("An organisation needs at least one active Organization Admin.");
}

export async function changeMemberRole(ctx: Ctx, membershipId: string, roleKey: RoleKey) {
  authorize(ctx, "team.manage");
  if (!ASSIGNABLE_ROLES.includes(roleKey)) throw new ValidationError("Choose a valid role.");
  const m = await getMembership(ctx, membershipId);
  if (m.userId === ctx.userId) throw new ForbiddenError("You can't change your own role.");
  const isAdminActor = ctx.role === "ORG_ADMIN" || ctx.role === "SUPER_ADMIN";
  if ((roleKey === "ORG_ADMIN" || m.role.key === "ORG_ADMIN") && !isAdminActor) {
    throw new ForbiddenError("Only organisation admins can grant or remove the admin role.");
  }
  if (m.role.key === "ORG_ADMIN" && roleKey !== "ORG_ADMIN") await assertNotLastAdmin(ctx, membershipId);
  const role = await getRoleByKey(roleKey);
  await prisma.membership.update({ where: { id: m.id }, data: { roleId: role.id } });
  await audit(ctx, "member.role_changed", { type: "Membership", id: m.id }, { from: m.role.key, to: roleKey, userId: m.userId });
}

export async function setMemberStatus(ctx: Ctx, membershipId: string, status: "ACTIVE" | "SUSPENDED") {
  authorize(ctx, "team.manage");
  const m = await getMembership(ctx, membershipId);
  if (m.userId === ctx.userId) throw new ForbiddenError("You can't suspend yourself.");
  if (m.role.key === "ORG_ADMIN" && ctx.role !== "ORG_ADMIN" && ctx.role !== "SUPER_ADMIN") {
    throw new ForbiddenError("Only organisation admins can suspend admins.");
  }
  if (status === "SUSPENDED" && m.role.key === "ORG_ADMIN") await assertNotLastAdmin(ctx, membershipId);
  await prisma.membership.update({ where: { id: m.id }, data: { status } });
  await audit(ctx, status === "SUSPENDED" ? "member.suspended" : "member.reactivated", { type: "Membership", id: m.id }, { userId: m.userId });
}

export async function removeMember(ctx: Ctx, membershipId: string, reassignToUserId?: string | null) {
  authorize(ctx, "team.manage");
  const m = await getMembership(ctx, membershipId);
  if (m.userId === ctx.userId) throw new ForbiddenError("You can't remove yourself.");
  if (m.role.key === "ORG_ADMIN") {
    if (ctx.role !== "ORG_ADMIN" && ctx.role !== "SUPER_ADMIN") throw new ForbiddenError("Only organisation admins can remove admins.");
    await assertNotLastAdmin(ctx, membershipId);
  }
  if (reassignToUserId) {
    if (reassignToUserId === m.userId) throw new ValidationError("Choose a different member to reassign records to.");
    const target = await prisma.membership.findFirst({
      where: { organizationId: ctx.organizationId, userId: reassignToUserId, status: "ACTIVE" },
    });
    if (!target) throw new ValidationError("The reassignment target must be an active member.");
  }
  const org = ctx.organizationId;
  await prisma.$transaction(async (tx) => {
    const to = reassignToUserId ?? null;
    await tx.lead.updateMany({ where: { organizationId: org, ownerId: m.userId, status: "ACTIVE" }, data: { ownerId: to } });
    await tx.deal.updateMany({ where: { organizationId: org, ownerId: m.userId, status: "OPEN" }, data: { ownerId: to } });
    await tx.task.updateMany({
      where: { organizationId: org, assigneeId: m.userId, status: { in: ["OPEN", "IN_PROGRESS"] } },
      data: { assigneeId: to },
    });
    await tx.conversation.updateMany({ where: { organizationId: org, assigneeId: m.userId }, data: { assigneeId: to } });
    await tx.assignmentRuleMember.deleteMany({ where: { userId: m.userId, rule: { organizationId: org } } });
    await tx.membership.delete({ where: { id: m.id } });
    await audit(ctx, "member.removed", { type: "Membership", id: m.id }, { userId: m.userId, reassignedTo: to }, tx);
  });
}

export const distributionSchema = z.object({
  isAvailable: z.boolean(),
  unavailableUntil: z.coerce.date().nullable().optional(),
  maxOpenLeads: z.coerce.number().int().min(0).max(100000).nullable().optional(),
  territories: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
});

/** Availability & territory settings used by automated lead distribution. Members may edit their own availability. */
export async function updateMemberDistribution(ctx: Ctx, membershipId: string, input: unknown) {
  const data = parseInput(distributionSchema, input);
  const m = await getMembership(ctx, membershipId);
  const self = m.userId === ctx.userId;
  if (!can(ctx, "distribution.manage") && !can(ctx, "team.manage")) {
    if (!self) throw new ForbiddenError();
    // Members can only toggle their own availability.
    await prisma.membership.update({
      where: { id: m.id },
      data: { isAvailable: data.isAvailable, unavailableUntil: data.unavailableUntil ?? null },
    });
  } else {
    await prisma.membership.update({
      where: { id: m.id },
      data: {
        isAvailable: data.isAvailable,
        unavailableUntil: data.unavailableUntil ?? null,
        maxOpenLeads: data.maxOpenLeads ?? null,
        territories: [...new Set(data.territories.map((t) => t.toLowerCase()))],
      },
    });
  }
  await audit(ctx, "member.distribution_updated", { type: "Membership", id: m.id }, { isAvailable: data.isAvailable });
}

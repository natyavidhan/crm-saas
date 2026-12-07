import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { changeMemberRole, listMembers, removeMember, setMemberStatus, updateMemberDistribution } from "@/server/services/team.service";
import { ConflictError, ForbiddenError } from "@/server/errors";
import { createOrgWithUsers } from "./factories";

describe("team management authorization", () => {
  it("enforces permissions and protects the last admin", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER", "SALES_EXECUTIVE"]);
    const members = await listMembers(users.ORG_ADMIN.ctx);
    const exec = members.find((m) => m.userId === users.SALES_EXECUTIVE.id)!;
    const admin = members.find((m) => m.userId === users.ORG_ADMIN.id)!;

    await expect(changeMemberRole(users.SALES_EXECUTIVE.ctx, exec.id, "ORG_ADMIN")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(changeMemberRole(users.SALES_MANAGER.ctx, exec.id, "SALES_MANAGER")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(changeMemberRole(users.ORG_ADMIN.ctx, admin.id, "SALES_EXECUTIVE")).rejects.toBeInstanceOf(ForbiddenError); // self

    await changeMemberRole(users.ORG_ADMIN.ctx, exec.id, "SALES_MANAGER");
    const updated = await prisma.membership.findUniqueOrThrow({ where: { id: exec.id }, include: { role: true } });
    expect(updated.role.key).toBe("SALES_MANAGER");

    // Promote the manager to admin, then demoting the original admin by the new admin works,
    // but demoting the last remaining admin does not.
    const manager = members.find((m) => m.userId === users.SALES_MANAGER.id)!;
    await changeMemberRole(users.ORG_ADMIN.ctx, manager.id, "ORG_ADMIN");
    const newAdminCtx = { ...users.SALES_MANAGER.ctx, role: "ORG_ADMIN" as const, permissions: users.ORG_ADMIN.ctx.permissions };
    await changeMemberRole(newAdminCtx, admin.id, "SALES_EXECUTIVE");
    await expect(changeMemberRole(users.ORG_ADMIN.ctx /* now not admin in DB, but ctx still says admin */, manager.id, "SALES_EXECUTIVE")).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.membership.count({ where: { organizationId: org.id, role: { key: "ORG_ADMIN" } } })).toBe(1);
  });

  it("suspends members and reassigns work on removal", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE", "SALES_MANAGER"]);
    const stage = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: org.id, isDefault: true } });
    await prisma.lead.create({ data: { organizationId: org.id, firstName: "Owned", stageId: stage.id, ownerId: users.SALES_EXECUTIVE.id } });
    const members = await listMembers(users.ORG_ADMIN.ctx);
    const exec = members.find((m) => m.userId === users.SALES_EXECUTIVE.id)!;
    expect(exec.openLeads).toBe(1);

    await setMemberStatus(users.ORG_ADMIN.ctx, exec.id, "SUSPENDED");
    expect((await prisma.membership.findUniqueOrThrow({ where: { id: exec.id } })).status).toBe("SUSPENDED");

    await removeMember(users.ORG_ADMIN.ctx, exec.id, users.SALES_MANAGER.id);
    expect(await prisma.membership.findUnique({ where: { id: exec.id } })).toBeNull();
    const lead = await prisma.lead.findFirstOrThrow({ where: { organizationId: org.id, firstName: "Owned" } });
    expect(lead.ownerId).toBe(users.SALES_MANAGER.id);
  });

  it("lets members change only their own availability", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE", "SUPPORT_EXECUTIVE"]);
    const members = await listMembers(users.ORG_ADMIN.ctx);
    const exec = members.find((m) => m.userId === users.SALES_EXECUTIVE.id)!;
    await updateMemberDistribution(users.SALES_EXECUTIVE.ctx, exec.id, { isAvailable: false, territories: ["ignored"] });
    const row = await prisma.membership.findUniqueOrThrow({ where: { id: exec.id } });
    expect(row.isAvailable).toBe(false);
    expect(row.territories).toEqual([]); // territories require distribution.manage
    await expect(updateMemberDistribution(users.SUPPORT_EXECUTIVE.ctx, exec.id, { isAvailable: true })).rejects.toBeInstanceOf(ForbiddenError);
    await updateMemberDistribution(users.ORG_ADMIN.ctx, exec.id, { isAvailable: true, territories: ["Maharashtra"], maxOpenLeads: 25 });
    expect((await prisma.membership.findUniqueOrThrow({ where: { id: exec.id } })).territories).toEqual(["maharashtra"]);
  });
});

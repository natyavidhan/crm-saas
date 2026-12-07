import { describe, expect, it } from "vitest";
import { prisma, tenantDb } from "@/server/db";
import { createOrgWithUsers } from "./factories";

describe("tenant isolation (Prisma extension)", () => {
  it("scopes reads, writes and aggregates to the organisation", async () => {
    const a = await createOrgWithUsers(["ORG_ADMIN"]);
    const b = await createOrgWithUsers(["ORG_ADMIN"]);
    const dbA = tenantDb(a.org.id);
    const dbB = tenantDb(b.org.id);
    const stageB = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: b.org.id, isDefault: true } });
    const stageA = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: a.org.id, isDefault: true } });

    // create() injects organizationId automatically
    const leadA = await dbA.lead.create({ data: { firstName: "Alice", stageId: stageA.id } as never });
    expect(leadA.organizationId).toBe(a.org.id);
    const leadB = await dbB.lead.create({ data: { firstName: "Bob", stageId: stageB.id } as never });

    // Reads cannot cross tenants
    expect(await dbA.lead.findUnique({ where: { id: leadB.id } })).toBeNull();
    expect(await dbA.lead.findFirst({ where: { id: leadB.id } })).toBeNull();
    expect((await dbA.lead.findMany()).map((l) => l.id)).toEqual([leadA.id]);
    expect(await dbA.lead.count()).toBe(1);

    // Writes cannot cross tenants
    await expect(dbA.lead.update({ where: { id: leadB.id }, data: { firstName: "Hacked" } })).rejects.toThrow();
    expect((await dbA.lead.updateMany({ where: { id: leadB.id }, data: { firstName: "Hacked" } })).count).toBe(0);
    expect((await dbA.lead.deleteMany({ where: { id: leadB.id } })).count).toBe(0);
    await expect(dbA.lead.delete({ where: { id: leadB.id } })).rejects.toThrow();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadB.id } })).firstName).toBe("Bob");

    // Explicit organizationId in where/data is overridden, never trusted
    expect(await dbA.lead.findMany({ where: { organizationId: b.org.id } })).toHaveLength(1);
    const sneaky = await dbA.lead.create({ data: { firstName: "Sneaky", stageId: stageA.id, organizationId: b.org.id } as never });
    expect(sneaky.organizationId).toBe(a.org.id);

    // Transactions keep the scope
    await dbA.$transaction(async (tx) => {
      expect(await tx.lead.findUnique({ where: { id: leadB.id } })).toBeNull();
    });
  });
});

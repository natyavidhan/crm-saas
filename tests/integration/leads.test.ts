import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { assignLead, bulkLeadAction, changeLeadStage, convertLead, createLead, getLead, importLeads, listLeads, mergeLeads } from "@/server/services/lead.service";
import { saveAssignmentRule } from "@/server/services/assignment.service";
import { NotFoundError, ValidationError } from "@/server/errors";
import { createOrgWithUsers } from "./factories";

async function setupOrg() {
  const res = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER", "SALES_EXECUTIVE", "MARKETING_EXECUTIVE"]);
  // A second sales executive for distribution tests.
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "SALES_EXECUTIVE" } });
  const second = await prisma.user.create({ data: { email: `exec2-${res.org.id}@test.local`, name: "Second Exec", emailVerifiedAt: new Date() } });
  await prisma.membership.create({ data: { userId: second.id, organizationId: res.org.id, roleId: role.id } });
  return { ...res, secondExecId: second.id };
}

describe("lead lifecycle", () => {
  it("auto-assigns with round robin, skipping unavailable and full members", async () => {
    const { org, users, secondExecId } = await setupOrg();
    const admin = users.ORG_ADMIN.ctx;
    const owners: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await createLead(admin, { firstName: `RR ${i}`, ownerId: "auto" });
      owners.push(res.assignedTo);
    }
    // Default rule: sales executives + managers, rotating.
    expect(new Set(owners).size).toBe(3);
    expect(owners[0]).not.toBe(owners[1]);
    // Every assignment is recorded on the timeline and as an outbox event.
    const events = await prisma.domainEvent.count({ where: { organizationId: org.id, type: "lead.assigned" } });
    expect(events).toBe(4);

    // Unavailable members are skipped.
    await prisma.membership.updateMany({ where: { organizationId: org.id, userId: { in: [users.SALES_MANAGER.id, users.SALES_EXECUTIVE.id] } }, data: { isAvailable: false } });
    for (let i = 0; i < 2; i++) {
      const res = await createLead(admin, { firstName: `Only ${i}`, ownerId: "auto" });
      expect(res.assignedTo).toBe(secondExecId);
    }
    // Capacity: once full, nobody is eligible → unassigned.
    await prisma.membership.updateMany({ where: { organizationId: org.id, userId: secondExecId }, data: { maxOpenLeads: 1 } });
    const res = await createLead(admin, { firstName: "Overflow", ownerId: "auto" });
    expect(res.assignedTo).toBeNull();
  });

  it("applies location and source rules before the fallback", async () => {
    const { org, users, secondExecId } = await setupOrg();
    const admin = users.ORG_ADMIN.ctx;
    await prisma.membership.updateMany({ where: { organizationId: org.id, userId: secondExecId }, data: { territories: ["maharashtra"] } });
    const loc = await saveAssignmentRule(admin, null, { name: "West", strategy: "LOCATION", conditions: { match: "all", conditions: [] } });
    await prisma.assignmentRule.update({ where: { id: loc.id }, data: { priority: 1 } });
    const referral = await prisma.leadSource.findFirstOrThrow({ where: { organizationId: org.id, name: "Referral" } });
    const src = await saveAssignmentRule(admin, null, {
      name: "Referrals to manager",
      strategy: "SOURCE",
      sourceMappings: [{ sourceId: referral.id, userIds: [users.SALES_MANAGER.id] }],
    });
    await prisma.assignmentRule.update({ where: { id: src.id }, data: { priority: 0 } });

    expect((await createLead(admin, { firstName: "Mumbai", state: "Maharashtra", ownerId: "auto" })).assignedTo).toBe(secondExecId);
    expect((await createLead(admin, { firstName: "Ref", sourceId: referral.id, state: "Maharashtra", ownerId: "auto" })).assignedTo).toBe(users.SALES_MANAGER.id);
    // No territory match and not a referral → default round robin rule.
    const other = await createLead(admin, { firstName: "Delhi", state: "Delhi", ownerId: "auto" });
    expect(other.assignedTo).not.toBeNull();
  });

  it("detects duplicates by normalised email and phone", async () => {
    const { users } = await setupOrg();
    const admin = users.ORG_ADMIN.ctx;
    const first = await createLead(admin, { firstName: "Asha", email: "Asha@Example.com", phone: "98765 43210", ownerId: null });
    const second = await createLead(admin, { firstName: "Asha", email: "asha@example.com", ownerId: null });
    expect(second.duplicates.leads.map((l) => l.id)).toContain(first.lead.id);
    expect(second.lead.duplicateOfId).toBe(first.lead.id);
    const third = await createLead(admin, { firstName: "Different", phone: "+91 9876543210", ownerId: null });
    expect(third.duplicates.leads.map((l) => l.id)).toContain(first.lead.id);

    await mergeLeads(admin, first.lead.id, second.lead.id);
    expect(await prisma.lead.findUnique({ where: { id: second.lead.id } })).toBeNull();
    const merged = await getLead(admin, first.lead.id);
    expect(merged.lead.duplicateOfId).toBeNull();
  });

  it("records stage history, activities and outbox events", async () => {
    const { org, users } = await setupOrg();
    const admin = users.ORG_ADMIN.ctx;
    const { lead } = await createLead(admin, { firstName: "Stagey", ownerId: null });
    const qualified = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: org.id, name: "Qualified" } });
    await changeLeadStage(admin, lead.id, qualified.id);
    const history = await prisma.leadStageHistory.findMany({ where: { leadId: lead.id }, orderBy: { changedAt: "asc" } });
    expect(history.map((h) => h.toStageId).at(-1)).toBe(qualified.id);
    const event = await prisma.domainEvent.findFirstOrThrow({ where: { organizationId: org.id, type: "lead.stage_changed", entityId: lead.id } });
    expect(event.payload).toMatchObject({ toStage: "Qualified" });
    expect(await prisma.activity.count({ where: { leadId: lead.id, type: "STAGE_CHANGED" } })).toBe(1);
  });

  it("restricts sales executives to their own leads", async () => {
    const { users } = await setupOrg();
    const exec = users.SALES_EXECUTIVE.ctx;
    const mine = await createLead(exec, { firstName: "Mine" });
    expect(mine.lead.ownerId).toBe(exec.userId); // executives always own what they create
    const theirs = await createLead(users.ORG_ADMIN.ctx, { firstName: "Theirs", ownerId: users.SALES_MANAGER.id });
    await expect(getLead(exec, theirs.lead.id)).rejects.toBeInstanceOf(NotFoundError);
    const list = await listLeads(exec, {});
    expect(list.rows.every((r) => r.ownerId === exec.userId)).toBe(true);
    await expect(assignLead(exec, mine.lead.id, users.SALES_MANAGER.id)).rejects.toThrow(/permission/);
    // Executives cannot archive (no leads.delete); managers can, across owners.
    await expect(bulkLeadAction(exec, { ids: [mine.lead.id], action: "archive" })).rejects.toThrow(/permission/);
    expect((await bulkLeadAction(users.SALES_MANAGER.ctx, { ids: [mine.lead.id, theirs.lead.id], action: "archive" })).affected).toBe(2);
  });

  it("converts a lead into contact, company and deal", async () => {
    const { org, users } = await setupOrg();
    const admin = users.ORG_ADMIN.ctx;
    const { lead } = await createLead(admin, { firstName: "Convert", lastName: "Me", email: "convert@example.com", companyName: "Convert Co", estimatedValue: 50000, ownerId: users.SALES_EXECUTIVE.id });
    const res = await convertLead(admin, lead.id, { createDeal: true, createCompany: true });
    const [contact, company, deal, updated] = await Promise.all([
      prisma.contact.findUniqueOrThrow({ where: { id: res.contactId } }),
      prisma.company.findUniqueOrThrow({ where: { id: res.companyId! } }),
      prisma.deal.findUniqueOrThrow({ where: { id: res.dealId! } }),
      prisma.lead.findUniqueOrThrow({ where: { id: lead.id } }),
    ]);
    expect(contact.companyId).toBe(company.id);
    expect(contact.ownerId).toBe(users.SALES_EXECUTIVE.id);
    expect(Number(deal.value)).toBe(50000);
    expect(updated.status).toBe("CONVERTED");
    expect(updated.convertedContactId).toBe(contact.id);
    const types = (await prisma.domainEvent.findMany({ where: { organizationId: org.id, entityId: { in: [lead.id, contact.id, deal.id] } } })).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["lead.converted", "contact.created", "deal.created"]));
    await expect(convertLead(admin, lead.id, {})).rejects.toThrow(/already been converted/);
  });

  it("imports CSV rows with duplicate handling and per-row errors", async () => {
    const { users } = await setupOrg();
    const admin = users.ORG_ADMIN.ctx;
    await createLead(admin, { firstName: "Existing", email: "dup@example.com", ownerId: null });
    const summary = await importLeads(admin, {
      rows: [
        { Name: "Ravi Kumar", Email: "ravi@example.com", Stage: "Contacted", Tags: "Imported, Hot" },
        { Name: "Dup Person", Email: "DUP@example.com" },
        { Name: "", Email: "" },
        { Name: "Bad Stage", Email: "bad@example.com", Stage: "Nope" },
      ],
      mapping: { Name: "fullName", Email: "email", Stage: "stage", Tags: "tags" },
      duplicateStrategy: "skip",
      ownerId: null,
    });
    expect(summary).toMatchObject({ total: 4, created: 1, skipped: 1 });
    expect(summary.failed.map((f) => f.row)).toEqual([4, 5]);
    const ravi = await prisma.lead.findFirstOrThrow({ where: { organizationId: admin.organizationId, emailNormalized: "ravi@example.com" }, include: { stage: true, tags: { include: { tag: true } } } });
    expect(ravi.lastName).toBe("Kumar");
    expect(ravi.stage.name).toBe("Contacted");
    expect(ravi.tags.map((t) => t.tag.name).sort()).toEqual(["Hot", "Imported"]);

    const update = await importLeads(admin, { rows: [{ Email: "dup@example.com", City: "Pune" }], mapping: { Email: "email", City: "city" }, duplicateStrategy: "update" });
    expect(update.updated).toBe(1);
    await expect(importLeads(users.SALES_EXECUTIVE.ctx, { rows: [{ a: "b" }], mapping: {} })).rejects.toThrow();
    await expect(createLead(admin, { firstName: "", email: "x" })).rejects.toBeInstanceOf(ValidationError);
  });
});

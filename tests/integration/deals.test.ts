import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createDeal, getBoard, markDealWon, moveDeal } from "@/server/services/deal.service";
import { createContact } from "@/server/services/contact.service";
import { NotFoundError, ValidationError } from "@/server/errors";
import { createOrgWithUsers } from "./factories";

describe("deal pipeline", () => {
  it("closes deals as won and promotes the contact to customer", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const admin = users.ORG_ADMIN.ctx;
    const contact = await createContact(admin, { firstName: "Buyer" });
    const deal = await createDeal(admin, { title: "Big one", value: 120000, contactId: contact.id });
    await markDealWon(admin, deal.id);
    const [d, c] = await Promise.all([prisma.deal.findUniqueOrThrow({ where: { id: deal.id }, include: { stage: true } }), prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })]);
    expect(d.status).toBe("WON");
    expect(d.stage.type).toBe("WON");
    expect(d.wonAt).not.toBeNull();
    expect(c.lifecycleStage).toBe("CUSTOMER");
    const events = await prisma.domainEvent.findMany({ where: { organizationId: org.id, entityId: { in: [deal.id, contact.id] } } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["deal.created", "deal.won", "deal.stage_changed", "customer.created"]));
  });

  it("requires a lost reason and keeps column order with fractional positions", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const stages = await prisma.pipelineStage.findMany({ where: { organizationId: org.id }, orderBy: { position: "asc" } });
    const lost = stages.find((s) => s.type === "LOST")!;
    const a = await createDeal(admin, { title: "A" });
    const b = await createDeal(admin, { title: "B" });
    const c = await createDeal(admin, { title: "C" });
    await expect(moveDeal(admin, a.id, { stageId: lost.id })).rejects.toBeInstanceOf(ValidationError);

    const target = stages[1]!;
    await moveDeal(admin, a.id, { stageId: target.id });
    await moveDeal(admin, b.id, { stageId: target.id });
    await moveDeal(admin, c.id, { stageId: target.id, beforeDealId: b.id });
    const board = await getBoard(admin, {});
    const column = board.columns.find((col) => col.stage.id === target.id)!;
    expect(column.deals.map((d) => d.title)).toEqual(["A", "C", "B"]);

    const reason = await prisma.lostReason.findFirstOrThrow({ where: { organizationId: org.id } });
    await moveDeal(admin, a.id, { stageId: lost.id, lostReasonId: reason.id, lostReasonNote: "Budget cut" });
    const lostDeal = await prisma.deal.findUniqueOrThrow({ where: { id: a.id } });
    expect(lostDeal).toMatchObject({ status: "LOST", lostReasonId: reason.id, lostReasonNote: "Budget cut" });
    // Reopening by moving back to an open stage clears the outcome.
    await moveDeal(admin, a.id, { stageId: stages[0]!.id });
    expect(await prisma.deal.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: "OPEN", lostReasonId: null, closedAt: null });
  });

  it("prevents moving deals across pipelines or owned by others", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const other = await createOrgWithUsers(["ORG_ADMIN"]);
    const deal = await createDeal(users.ORG_ADMIN.ctx, { title: "Admin's", ownerId: users.ORG_ADMIN.id });
    await expect(moveDeal(users.SALES_EXECUTIVE.ctx, deal.id, { stageId: deal.stageId })).rejects.toBeInstanceOf(NotFoundError);
    const foreignStage = await prisma.pipelineStage.findFirstOrThrow({ where: { organizationId: other.org.id } });
    await expect(moveDeal(users.ORG_ADMIN.ctx, deal.id, { stageId: foreignStage.id })).rejects.toBeInstanceOf(ValidationError);
    // Executives own the deals they create even if they pick someone else.
    const own = await createDeal(users.SALES_EXECUTIVE.ctx, { title: "Exec deal", ownerId: users.ORG_ADMIN.id });
    expect(own.ownerId).toBe(users.SALES_EXECUTIVE.id);
  });
});

/**
 * Reports: every report computed against a fixture with known values (June 2026), own-vs-all
 * scoping, tenant isolation (a second organisation's data is never counted) and the CSV/PDF route.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import Papa from "papaparse";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { getRedis } from "@/server/redis";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { runReport } from "@/server/reports/registry";
import type { ReportData } from "@/server/reports/types";
import type { Ctx } from "@/server/context";
import { createOrgWithUsers, uid } from "./factories";

vi.mock("@/server/auth/session", () => ({ getAppSession: vi.fn() }));
const { getAppSession } = await import("@/server/auth/session");
const { GET } = await import("@/app/api/reports/[report]/route");

/** Local wall-clock time in June 2026 (process time zone). */
const at = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month - 1, day, hour, minute);
/** Calendar date stored as UTC midnight (invoice/payment/due/close dates). */
const date = (month: number, day: number, year = 2026) => new Date(Date.UTC(year, month - 1, day));
const NOW = at(6, 30, 6, 0);
const JUNE = { range: "custom", from: "2026-06-01", to: "2026-06-30" };

type Setup = Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN" | "SALES_MANAGER" | "SALES_EXECUTIVE">>>;
let A: Setup;
let admin: Ctx;
let manager: Ctx;
let exec: Ctx;
let B: Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN">>>;
const ids: Record<string, string> = {};

const kpi = (d: ReportData, id: string) => d.kpis.find((k) => k.id === id)?.value;
const section = (d: ReportData, id: string) => {
  const s = d.sections.find((x) => x.id === id);
  if (!s) throw new Error(`No section ${id}`);
  return s.table;
};
const row = (d: ReportData, sectionId: string, key: string, value: string) => section(d, sectionId).rows.find((r) => r[key] === value);
const report = async (ctx: Ctx, key: string, params: Record<string, string> = JUNE) => (await runReport(ctx, key, params, NOW)).data;

async function seedOrgA() {
  const org = A.org.id;
  const [stages, sources, pipeline, reasons] = await Promise.all([
    prisma.leadStage.findMany({ where: { organizationId: org } }),
    prisma.leadSource.findMany({ where: { organizationId: org } }),
    prisma.pipeline.findFirstOrThrow({ where: { organizationId: org, isDefault: true }, include: { stages: true } }),
    prisma.lostReason.findMany({ where: { organizationId: org } }),
  ]);
  const stage = (name: string) => stages.find((s) => s.name === name)!.id;
  const source = (name: string) => sources.find((s) => s.name === name)!.id;
  const pStage = (name: string) => pipeline.stages.find((s) => s.name === name)!.id;
  const E = exec.userId!;
  const M = manager.userId!;

  // Second pipeline
  const partners = await prisma.pipeline.create({ data: { organizationId: org, name: "Partners", position: 1 } });
  const partnersWon = await prisma.pipelineStage.create({ data: { organizationId: org, pipelineId: partners.id, name: "Signed", position: 0, probability: 100, type: "WON" } });
  ids.partners = partners.id;
  const formulaReason = await prisma.lostReason.create({ data: { organizationId: org, name: "=cmd|' /C calc'!A0" } });

  // Contacts & company
  const contact = (data: Partial<Prisma.ContactUncheckedCreateInput>) => prisma.contact.create({ data: { organizationId: org, firstName: uid("c"), ...data } });
  const [C1, C2, C3, C4, C5, globex] = await Promise.all([
    contact({ firstName: "Chitra", ownerId: E, sourceId: source("Referral"), lifecycleStage: "CUSTOMER", customerSince: at(6, 10) }),
    contact({ firstName: "Dev", ownerId: M, sourceId: source("Website"), lifecycleStage: "CUSTOMER", customerSince: at(5, 15) }),
    contact({ firstName: "Esha", ownerId: E, lifecycleStage: "CHURNED", customerSince: at(4, 5) }),
    contact({ firstName: "Farhan", ownerId: M, lifecycleStage: "PROSPECT" }),
    contact({ firstName: "Gita", ownerId: E, sourceId: source("Website"), lifecycleStage: "CUSTOMER", customerSince: at(6, 13) }),
    prisma.company.create({ data: { organizationId: org, name: "Globex" } }),
  ]);
  Object.assign(ids, { C1: C1.id, C4: C4.id });

  // Leads (+ stage history)
  const lead = async (data: Partial<Prisma.LeadUncheckedCreateInput>, history: string[]) => {
    const l = await prisma.lead.create({ data: { organizationId: org, firstName: uid("l"), stageId: stage(history[history.length - 1]!), ...data } as Prisma.LeadUncheckedCreateInput });
    await prisma.leadStageHistory.createMany({
      data: history.map((name, i) => ({ organizationId: org, leadId: l.id, fromStageId: i ? stage(history[i - 1]!) : null, toStageId: stage(name), changedAt: new Date(l.createdAt.getTime() + i * 3600_000) })),
    });
    return l;
  };
  const [L1, L2, L3, L4, L5, L6] = await Promise.all([
    lead({ createdAt: at(6, 2), ownerId: E, assignedAt: at(6, 2), sourceId: source("Website"), utmCampaign: "summer", utmSource: "google", utmMedium: "cpc" }, ["New", "Contacted"]),
    lead({ createdAt: at(6, 3), ownerId: E, assignedAt: at(6, 3), sourceId: source("Website"), status: "CONVERTED", convertedAt: at(6, 13), convertedContactId: C5.id, utmMedium: "email" }, ["New", "Contacted", "Qualified"]),
    lead({ createdAt: at(6, 4), ownerId: M, assignedAt: at(6, 4), sourceId: source("Referral"), stageChangedAt: at(6, 9) }, ["New", "Won"]),
    lead({ createdAt: at(6, 5), ownerId: M, assignedAt: at(6, 5), sourceId: source("Referral") }, ["New", "Interested", "Lost"]),
    lead({ createdAt: at(6, 6), utmCampaign: "Summer", utmSource: "Google", utmMedium: "CPC" }, ["New"]),
    lead({ createdAt: at(5, 20), ownerId: E, assignedAt: at(5, 20), sourceId: source("Website"), status: "CONVERTED", convertedAt: at(6, 20) }, ["New"]),
  ]);
  Object.assign(ids, { L1: L1.id, L2: L2.id, L5: L5.id });

  // Activities
  const activity = (data: Partial<Prisma.ActivityUncheckedCreateInput>) => prisma.activity.create({ data: { organizationId: org, title: "x", type: "NOTE", ...data } as Prisma.ActivityUncheckedCreateInput });
  await Promise.all([
    activity({ type: "CALL", actorId: E, leadId: L1.id, occurredAt: at(6, 2, 14) }), // +2 h
    activity({ type: "EMAIL", actorId: E, leadId: L2.id, occurredAt: at(6, 5, 12) }), // +48 h
    activity({ type: "MEETING", actorId: M, leadId: L3.id, occurredAt: at(6, 4, 18) }), // +6 h
    activity({ type: "NOTE", actorId: M, leadId: L4.id, occurredAt: at(6, 5, 15) }), // note: an activity, not a follow-up
    activity({ type: "EMAIL", actorType: "WORKFLOW", leadId: L5.id, occurredAt: at(6, 6, 13) }), // automated: not a follow-up
    activity({ type: "UPDATED", actorId: admin.userId, contactId: C3.id, occurredAt: at(6, 20), metadata: { changes: { lifecycleStage: { from: "CUSTOMER", to: "CHURNED" } } } }),
  ]);

  // Deals
  const deal = (data: Partial<Prisma.DealUncheckedCreateInput>) =>
    prisma.deal.create({ data: { organizationId: org, pipelineId: pipeline.id, stageId: pStage("Qualification"), title: uid("d"), ...data } as Prisma.DealUncheckedCreateInput });
  const won = (wonAt: Date) => ({ status: "WON" as const, stageId: pStage("Closed Won"), wonAt, closedAt: wonAt });
  const lost = (lostAt: Date, lostReasonId: string | null) => ({ status: "LOST" as const, stageId: pStage("Closed Lost"), lostAt, closedAt: lostAt, lostReasonId });
  const [D1, , D3] = await Promise.all([
    deal({ ownerId: E, value: 100000, createdAt: at(5, 20), leadId: L6.id, ...won(at(6, 10)) }),
    deal({ ownerId: E, value: 50000, createdAt: at(6, 5), leadId: L1.id, ...won(at(6, 15)) }),
    deal({ ownerId: M, value: 200000, createdAt: at(6, 1), contactId: C1.id, pipelineId: partners.id, ...won(at(6, 20)), stageId: partnersWon.id }),
    deal({ ownerId: E, value: 80000, createdAt: at(5, 1), ...lost(at(6, 12), reasons.find((r) => r.name === "Price too high")!.id) }),
    deal({ ownerId: M, value: 30000, createdAt: at(5, 1), ...lost(at(6, 25), formulaReason.id) }),
    deal({ ownerId: M, value: 10000, createdAt: at(5, 1), ...lost(at(6, 26), null) }),
    deal({ ownerId: E, value: 70000, createdAt: at(5, 1), ...won(at(5, 25)) }), // previous period
    deal({ ownerId: E, value: 999999, createdAt: at(6, 1), ...won(at(7, 2)) }), // after the period
    // Open pipeline (forecast)
    deal({ ownerId: E, value: 100000, stageId: pStage("Proposal"), expectedCloseDate: date(7, 15) }),
    deal({ ownerId: M, value: 200000, stageId: pStage("Negotiation"), probability: 20, expectedCloseDate: date(6, 30) }),
    deal({ ownerId: E, value: 60000, stageId: pStage("Qualification"), expectedCloseDate: date(6, 10) }),
    deal({ ownerId: M, value: 40000, stageId: pStage("Qualification"), expectedCloseDate: null }),
    deal({ ownerId: E, value: 5_000_000, stageId: pStage("Proposal"), expectedCloseDate: date(7, 20), archivedAt: at(6, 1) }),
    deal({ ownerId: E, value: 120000, stageId: pStage("Needs Analysis"), expectedCloseDate: date(12, 31) }),
  ]);

  // Invoices & payments
  const invoice = (data: Partial<Prisma.InvoiceUncheckedCreateInput>) =>
    prisma.invoice.create({ data: { organizationId: org, number: uid("INV"), customerName: "Customer", ...data } as Prisma.InvoiceUncheckedCreateInput });
  const [I1, I2, , , I5, , I7, I8] = await Promise.all([
    invoice({ status: "PAID", issueDate: date(6, 5), dueDate: date(6, 20), taxableAmount: 100000, cgstTotal: 9000, sgstTotal: 9000, taxTotal: 18000, total: 118000, amountPaid: 118000, balanceDue: 0, contactId: C1.id, dealId: D1!.id, createdById: admin.userId }),
    invoice({ status: "PARTIALLY_PAID", issueDate: date(6, 10), dueDate: date(6, 25), taxableAmount: 50000, igstTotal: 9000, taxTotal: 9000, total: 59000, amountPaid: 20000, balanceDue: 39000, companyId: globex.id, dealId: D3!.id, createdById: M }),
    invoice({ status: "ISSUED", issueDate: date(4, 1), dueDate: date(4, 16), taxableAmount: 20000, cgstTotal: 1800, sgstTotal: 1800, total: 23600, balanceDue: 23600, contactId: C1.id, createdById: E }),
    invoice({ status: "DRAFT", number: null, issueDate: date(6, 12), total: 1_000_000, balanceDue: 1_000_000, createdById: E }),
    invoice({ status: "VOID", issueDate: date(6, 15), total: 500000, taxableAmount: 500000, createdById: E }),
    invoice({ status: "ISSUED", issueDate: date(6, 28), dueDate: date(7, 13), taxableAmount: 10000, cgstTotal: 900, sgstTotal: 900, total: 11800, balanceDue: 11800, contactId: C4.id, createdById: E }),
    invoice({ status: "PAID", issueDate: date(5, 20), dueDate: date(6, 4), taxableAmount: 50000, total: 50000, amountPaid: 50000, contactId: C2.id, createdById: admin.userId }),
    invoice({ status: "PAID", issueDate: date(4, 3), dueDate: date(4, 18), taxableAmount: 10000, total: 10000, amountPaid: 10000, contactId: C3.id, createdById: admin.userId }),
  ]);
  const payment = (invoiceId: string, amount: number, paidAt: Date) => ({ organizationId: org, invoiceId, amount, method: "UPI" as const, paidAt });
  await prisma.payment.createMany({
    data: [
      payment(I1!.id, 118000, date(6, 8)),
      payment(I2!.id, 20000, date(6, 12)),
      payment(I5!.id, 100000, date(6, 16)), // on a void invoice → excluded
      payment(I7!.id, 50000, date(5, 22)),
      payment(I8!.id, 10000, date(5, 10)),
    ],
  });

  // Tasks
  const task = (data: Partial<Prisma.TaskCreateManyInput>) => ({ organizationId: org, title: uid("t"), ...data }) as Prisma.TaskCreateManyInput;
  await prisma.task.createMany({
    data: [
      task({ type: "FOLLOW_UP", assigneeId: E, dueAt: at(6, 10), status: "COMPLETED", completedAt: at(6, 10, 10), completedById: E }),
      task({ type: "FOLLOW_UP", assigneeId: E, dueAt: at(6, 12), status: "COMPLETED", completedAt: at(6, 13), completedById: E }),
      task({ type: "FOLLOW_UP", assigneeId: M, dueAt: at(6, 20), status: "OPEN" }),
      task({ type: "FOLLOW_UP", assigneeId: M, dueAt: at(6, 30, 12), status: "OPEN" }),
      task({ type: "FOLLOW_UP", assigneeId: E, dueAt: at(6, 15), status: "CANCELLED" }),
      task({ type: "TODO", assigneeId: E, dueAt: at(6, 1), status: "OPEN" }),
      task({ type: "CALL", assigneeId: M, status: "COMPLETED", completedAt: at(6, 18), completedById: M }),
    ],
  });

  // Workflows & executions
  const workflow = async (name: string) => {
    const wf = await prisma.workflow.create({ data: { organizationId: org, name, status: "ACTIVE" } });
    const v = await prisma.workflowVersion.create({ data: { organizationId: org, workflowId: wf.id, version: 1, definition: {} } });
    return { wf, v };
  };
  const [W1, W2] = await Promise.all([workflow("Welcome"), workflow("Nurture")]);
  const run = (w: { wf: { id: string }; v: { id: string } }, data: Partial<Prisma.WorkflowExecutionUncheckedCreateInput>) =>
    prisma.workflowExecution.create({ data: { organizationId: org, workflowId: w.wf.id, versionId: w.v.id, triggerType: "lead.created", triggerData: {}, idempotencyKey: uid("k"), ...data } as Prisma.WorkflowExecutionUncheckedCreateInput });
  const [E1, E2, E3] = await Promise.all([
    run(W1, { status: "COMPLETED", createdAt: at(6, 2), startedAt: at(6, 2), finishedAt: new Date(at(6, 2).getTime() + 10_000), entityType: "lead", entityId: L1.id }),
    run(W1, { status: "COMPLETED", createdAt: at(6, 3), startedAt: at(6, 3), finishedAt: new Date(at(6, 3).getTime() + 30_000), entityType: "lead", entityId: L5.id }),
    run(W1, { status: "FAILED", createdAt: at(6, 4), error: "Send email: Template missing", finishedAt: at(6, 4, 12, 1), entityType: "lead", entityId: L1.id }),
    run(W2, { status: "FAILED", createdAt: at(6, 5), error: "Send email: Template missing", finishedAt: at(6, 5, 12, 1), entityType: "deal", entityId: D3!.id }),
    run(W2, { status: "FAILED", createdAt: at(6, 6), error: "Webhook: timeout", finishedAt: at(6, 6, 12, 1), entityType: "contact", entityId: C1.id }),
    run(W2, { status: "WAITING", createdAt: at(6, 7), entityType: "lead", entityId: L2.id }),
    run(W1, { status: "COMPLETED", isTest: true, createdAt: at(6, 8), startedAt: at(6, 8), finishedAt: at(6, 8, 13) }),
    run(W1, { status: "COMPLETED", createdAt: at(5, 20), startedAt: at(5, 20), finishedAt: at(5, 20, 13) }),
  ]);

  // Conversations & messages (automation + campaigns)
  const convo = (channel: "EMAIL" | "WHATSAPP", data: { leadId?: string; contactId?: string }) => prisma.conversation.create({ data: { organizationId: org, channel, participant: uid("p"), ...data } });
  const message = (conversationId: string, channel: "EMAIL" | "WHATSAPP", status: Prisma.MessageUncheckedCreateInput["status"], data: Partial<Prisma.MessageUncheckedCreateInput>) =>
    prisma.message.create({ data: { organizationId: org, conversationId, channel, direction: "OUTBOUND", status, body: "hi", ...data } as Prisma.MessageUncheckedCreateInput });
  const cvL1 = await convo("EMAIL", { leadId: L1.id });
  const cvL5 = await convo("EMAIL", { leadId: L5.id });
  const cvL1w = await convo("WHATSAPP", { leadId: L1.id });
  await message(cvL1.id, "EMAIL", "SANDBOX", { workflowExecutionId: E1.id, createdAt: at(6, 2) });
  await message(cvL5.id, "EMAIL", "SENT", { workflowExecutionId: E2.id, createdAt: at(6, 3) });
  await message(cvL1w.id, "WHATSAPP", "FAILED", { workflowExecutionId: E3.id, createdAt: at(6, 4) });

  const CA1 = await prisma.campaign.create({ data: { organizationId: org, name: "June newsletter", channel: "EMAIL", status: "COMPLETED" } });
  const CA2 = await prisma.campaign.create({ data: { organizationId: org, name: "WhatsApp promo", channel: "WHATSAPP", status: "RUNNING" } });
  const recipient = (campaignId: string, data: Partial<Prisma.CampaignRecipientUncheckedCreateInput>) =>
    prisma.campaignRecipient.create({ data: { organizationId: org, campaignId, address: uid("a"), status: "COMPLETED", createdAt: at(6, 3), ...data } as Prisma.CampaignRecipientUncheckedCreateInput });
  const R1 = await recipient(CA1.id, { leadId: L1.id, deliveredAt: at(6, 3, 13), openedAt: at(6, 3, 14), clickedAt: at(6, 3, 15), repliedAt: at(6, 4), convertedAt: at(6, 10) });
  const R2 = await recipient(CA1.id, { leadId: L5.id, convertedAt: at(6, 10) }); // sandbox only → not reached
  await recipient(CA1.id, { contactId: C1.id, status: "SKIPPED" });
  const R4 = await recipient(CA1.id, { leadId: L2.id, status: "FAILED" });
  const R5 = await recipient(CA2.id, { contactId: C4.id, deliveredAt: at(6, 3, 13), openedAt: at(6, 3, 14) });
  const cvR1 = await convo("EMAIL", { leadId: L1.id });
  const cvR2 = await convo("EMAIL", { leadId: L5.id });
  const cvR4 = await convo("EMAIL", { leadId: L2.id });
  const cvR5 = await convo("WHATSAPP", { contactId: C4.id });
  await message(cvR1.id, "EMAIL", "DELIVERED", { campaignId: CA1.id, campaignRecipientId: R1.id });
  await message(cvR2.id, "EMAIL", "SANDBOX", { campaignId: CA1.id, campaignRecipientId: R2.id });
  await message(cvR4.id, "EMAIL", "FAILED", { campaignId: CA1.id, campaignRecipientId: R4.id });
  await message(cvR5.id, "WHATSAPP", "READ", { campaignId: CA2.id, campaignRecipientId: R5.id });

  // Form submissions
  const form = await prisma.form.create({ data: { organizationId: org, name: "Contact us", slug: uid("form") } });
  const submission = (status: "ACCEPTED" | "DUPLICATE" | "SPAM" | "REJECTED", leadId: string | null) =>
    prisma.formSubmission.create({ data: { organizationId: org, formId: form.id, leadId, status, data: {}, createdAt: at(6, 7) } });
  await submission("ACCEPTED", L1.id);
  await submission("ACCEPTED", L3.id);
  await submission("DUPLICATE", L1.id);
  await submission("SPAM", null);
  await submission("REJECTED", null);
}

/** A second organisation with large, distinctive numbers that must never appear in A's reports. */
async function seedOrgB() {
  const org = B.org.id;
  const owner = B.users.ORG_ADMIN.id;
  const [stage, source, pipeline] = await Promise.all([
    prisma.leadStage.findFirstOrThrow({ where: { organizationId: org, name: "New" } }),
    prisma.leadSource.findFirstOrThrow({ where: { organizationId: org, name: "Website" } }),
    prisma.pipeline.findFirstOrThrow({ where: { organizationId: org, isDefault: true }, include: { stages: true } }),
  ]);
  const wonStage = pipeline.stages.find((s) => s.type === "WON")!;
  const lead = await prisma.lead.create({ data: { organizationId: org, firstName: "B", stageId: stage.id, sourceId: source.id, ownerId: owner, assignedAt: at(6, 10), createdAt: at(6, 10), utmCampaign: "summer" } });
  await prisma.deal.create({ data: { organizationId: org, pipelineId: pipeline.id, stageId: wonStage.id, title: "B deal", value: 777777, status: "WON", wonAt: at(6, 10), ownerId: owner, leadId: lead.id } });
  const contact = await prisma.contact.create({ data: { organizationId: org, firstName: "B", lifecycleStage: "CUSTOMER", customerSince: at(6, 10), ownerId: owner } });
  const inv = await prisma.invoice.create({ data: { organizationId: org, number: "B-1", status: "PAID", issueDate: date(6, 10), dueDate: date(6, 20), customerName: "B", taxableAmount: 847457.63, cgstTotal: 76271.19, sgstTotal: 76271.18, total: 999999, amountPaid: 999999, contactId: contact.id } });
  await prisma.payment.create({ data: { organizationId: org, invoiceId: inv.id, amount: 999999, method: "CASH", paidAt: date(6, 11) } });
  await prisma.task.create({ data: { organizationId: org, title: "B", type: "FOLLOW_UP", dueAt: at(6, 10), assigneeId: owner, status: "OPEN" } });
  const wf = await prisma.workflow.create({ data: { organizationId: org, name: "B flow", status: "ACTIVE" } });
  const v = await prisma.workflowVersion.create({ data: { organizationId: org, workflowId: wf.id, version: 1, definition: {} } });
  await prisma.workflowExecution.create({ data: { organizationId: org, workflowId: wf.id, versionId: v.id, status: "FAILED", error: "B error", triggerType: "x", triggerData: {}, idempotencyKey: "b", createdAt: at(6, 10), entityType: "lead", entityId: lead.id } });
  const campaign = await prisma.campaign.create({ data: { organizationId: org, name: "B campaign", channel: "EMAIL", status: "COMPLETED" } });
  const r = await prisma.campaignRecipient.create({ data: { organizationId: org, campaignId: campaign.id, leadId: lead.id, address: "b@x", createdAt: at(6, 10), deliveredAt: at(6, 10), convertedAt: at(6, 11) } });
  const cv = await prisma.conversation.create({ data: { organizationId: org, channel: "EMAIL", participant: "b@x", leadId: lead.id } });
  await prisma.message.create({ data: { organizationId: org, conversationId: cv.id, channel: "EMAIL", direction: "OUTBOUND", status: "SENT", body: "b", campaignId: campaign.id, campaignRecipientId: r.id } });
  const form = await prisma.form.create({ data: { organizationId: org, name: "B form", slug: uid("bform") } });
  await prisma.formSubmission.create({ data: { organizationId: org, formId: form.id, leadId: lead.id, status: "ACCEPTED", data: {}, createdAt: at(6, 10) } });
}

beforeAll(async () => {
  A = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER", "SALES_EXECUTIVE"]);
  B = await createOrgWithUsers(["ORG_ADMIN"]);
  admin = A.users.ORG_ADMIN.ctx;
  manager = A.users.SALES_MANAGER.ctx;
  exec = A.users.SALES_EXECUTIVE.ctx;
  await Promise.all([seedOrgA(), seedOrgB()]);
}, 300_000);

describe("sales report", () => {
  it("computes wins, value, deal size, cycle, win rate and lost deals for the organisation", async () => {
    const d = await report(admin, "sales");
    expect(d.scope.kind).toBe("organization");
    expect(kpi(d, "won")).toBe(3);
    expect(kpi(d, "won_value")).toBe(350000);
    expect(kpi(d, "avg_size")).toBe(116666.67);
    expect(kpi(d, "cycle")).toBe(16.7); // (21 + 10 + 19) / 3 days
    expect(kpi(d, "win_rate")).toBe(50); // 3 won / 6 closed
    expect(kpi(d, "lost")).toBe(3);
    expect(d.kpis.find((k) => k.id === "won")!.change).toBe(200); // 1 win in the previous period
    expect(d.kpis.find((k) => k.id === "won_value")!.change).toBe(400);
    expect(section(d, "by-period").total).toMatchObject({ won: 3, won_value: 350000, lost: 3 });
    expect(row(d, "by-owner", "owner", "SALES_EXECUTIVE user")).toMatchObject({ won: 2, won_value: 150000, lost: 1, win_rate: 66.7, cycle_days: 15.5 });
    expect(row(d, "by-owner", "owner", "SALES_MANAGER user")).toMatchObject({ won: 1, won_value: 200000, lost: 2, win_rate: 33.3 });
    expect(row(d, "by-pipeline", "pipeline", "Partners")).toMatchObject({ won: 1, won_value: 200000, lost: 0, win_rate: 100 });
    expect(row(d, "by-pipeline", "pipeline", "Sales Pipeline")).toMatchObject({ won: 2, won_value: 150000, lost: 3, win_rate: 40 });
    expect(section(d, "lost-reasons").rows).toEqual([
      { reason: "Price too high", lost: 1, lost_value: 80000 },
      { reason: "=cmd|' /C calc'!A0", lost: 1, lost_value: 30000 },
      { reason: "No reason recorded", lost: 1, lost_value: 10000 },
    ]);
  });

  it("filters by pipeline and owner, and restricts own-scope users to their deals", async () => {
    expect(kpi(await report(admin, "sales", { ...JUNE, pipeline: ids.partners! }), "won_value")).toBe(200000);
    const member = await report(admin, "sales", { ...JUNE, owner: exec.userId! });
    expect(member.scope).toEqual({ kind: "member", label: "SALES_EXECUTIVE user" });
    expect(kpi(member, "won_value")).toBe(150000);
    // A sales executive (reports.read.own) only sees their own records, whatever owner they ask for.
    const own = await report(exec, "sales", { ...JUNE, owner: manager.userId! });
    expect(own.scope.kind).toBe("own");
    expect(own.callouts[0]!.text).toMatch(/own records only/);
    expect(kpi(own, "won")).toBe(2);
    expect(kpi(own, "won_value")).toBe(150000);
    expect(kpi(own, "lost")).toBe(1);
    expect(section(own, "by-owner").rows.map((r) => r.owner)).toEqual(["SALES_EXECUTIVE user"]);
  });

  it("ignores filter values from another organisation", async () => {
    const otherPipeline = await prisma.pipeline.findFirstOrThrow({ where: { organizationId: B.org.id } });
    const d = await report(admin, "sales", { ...JUNE, pipeline: otherPipeline.id, owner: B.users.ORG_ADMIN.id });
    expect(d.scope.kind).toBe("organization");
    expect(d.filters.map((f) => f.label)).not.toContain("Pipeline");
    expect(kpi(d, "won_value")).toBe(350000);
  });
});

describe("revenue report", () => {
  it("uses issued invoices and payments only, with aging, GST and top customers", async () => {
    const d = await report(admin, "revenue");
    expect(kpi(d, "invoiced")).toBe(188800);
    expect(kpi(d, "collected")).toBe(138000);
    expect(kpi(d, "gst")).toBe(28800);
    expect(kpi(d, "outstanding")).toBe(74400);
    expect(kpi(d, "overdue")).toBe(62600);
    expect(d.kpis.find((k) => k.id === "invoiced")!.change).toBe(277.6); // 50,000 invoiced in May
    expect(d.kpis.find((k) => k.id === "collected")!.change).toBe(130); // 60,000 collected in May
    expect(section(d, "invoiced-collected").rows).toEqual([{ month: "Jun 2026", invoiced: 188800, collected: 138000, invoices: 3 }]);
    expect(section(d, "aging").rows).toEqual([
      { bucket: "Not yet due", invoices: 1, balance: 11800 },
      { bucket: "1–30 days overdue", invoices: 1, balance: 39000 },
      { bucket: "31–60 days overdue", invoices: 0, balance: 0 },
      { bucket: "61–90 days overdue", invoices: 1, balance: 23600 },
      { bucket: "90+ days overdue", invoices: 0, balance: 0 },
    ]);
    expect(section(d, "gst").rows[0]).toEqual({ month: "Jun 2026", taxable: 160000, cgst: 9900, sgst: 9900, igst: 9000, other: 0, gst: 28800 });
    expect(section(d, "top-customers").rows).toEqual([
      { customer: "Chitra", invoices: 1, invoiced: 118000, paid: 118000, balance: 0 },
      { customer: "Globex", invoices: 1, invoiced: 59000, paid: 20000, balance: 39000 },
      { customer: "Farhan", invoices: 1, invoiced: 11800, paid: 0, balance: 11800 },
    ]);
  });

  it("limits own-scope users to invoices on their deals or created by them", async () => {
    const d = await report(exec, "revenue");
    expect(kpi(d, "invoiced")).toBe(129800);
    expect(kpi(d, "collected")).toBe(118000);
    expect(kpi(d, "outstanding")).toBe(35400);
    expect(kpi(d, "overdue")).toBe(23600);
  });
});

describe("conversion report", () => {
  it("builds the funnel, stage-to-stage rates and conversion by source/owner", async () => {
    const d = await report(admin, "conversion");
    expect(kpi(d, "leads")).toBe(5);
    expect(kpi(d, "converted")).toBe(2);
    expect(kpi(d, "rate")).toBe(40);
    expect(kpi(d, "lost")).toBe(1);
    expect(kpi(d, "time")).toBe(15.3); // L2 10 d, L3 5 d, L6 31 d – converted in June
    expect(section(d, "funnel").rows).toEqual([
      { stage: "New", reached: 5, of_first: 100, from_previous: null },
      { stage: "Contacted", reached: 4, of_first: 80, from_previous: 80 },
      { stage: "Qualified", reached: 3, of_first: 60, from_previous: 75 },
      { stage: "Interested", reached: 3, of_first: 60, from_previous: 100 },
      { stage: "Negotiation", reached: 2, of_first: 40, from_previous: 66.7 },
      { stage: "Won / converted", reached: 2, of_first: 40, from_previous: 100 },
    ]);
    expect(row(d, "by-source", "name", "Website")).toEqual({ name: "Website", leads: 2, converted: 1, rate: 50, days: 10 });
    expect(row(d, "by-source", "name", "Referral")).toEqual({ name: "Referral", leads: 2, converted: 1, rate: 50, days: 5 });
    expect(row(d, "by-source", "name", "No source")).toEqual({ name: "No source", leads: 1, converted: 0, rate: 0, days: null });
    expect(row(d, "by-owner", "name", "Unassigned")).toMatchObject({ leads: 1, converted: 0 });
    expect(section(d, "by-period").total).toEqual({ period: "Total", leads: 5, converted: 2, rate: 40 });
  });

  it("filters by source", async () => {
    const src = await prisma.leadSource.findFirstOrThrow({ where: { organizationId: A.org.id, name: "Referral" } });
    const d = await report(admin, "conversion", { ...JUNE, source: src.id });
    expect(kpi(d, "leads")).toBe(2);
    expect(kpi(d, "converted")).toBe(1);
  });
});

describe("lead sources report", () => {
  it("attributes won revenue through the deal's lead, else its contact", async () => {
    const d = await report(admin, "lead-sources");
    expect(kpi(d, "leads")).toBe(5);
    expect(kpi(d, "won_value")).toBe(350000);
    expect(kpi(d, "unattributed")).toBe(0);
    expect(row(d, "all", "source", "Website")).toEqual({ source: "Website", leads: 2, converted: 1, rate: 50, won: 2, won_value: 150000, avg_deal: 75000 });
    expect(row(d, "all", "source", "Referral")).toEqual({ source: "Referral", leads: 2, converted: 1, rate: 50, won: 1, won_value: 200000, avg_deal: 200000 });
    expect(row(d, "all", "source", "No source")).toMatchObject({ leads: 1, won: 0 });
  });
});

describe("marketing report", () => {
  it("separates sandbox sends and only credits engagement to recipients reached live", async () => {
    const d = await report(admin, "marketing");
    expect(row(d, "campaigns", "campaign", "June newsletter")).toEqual({
      campaign: "June newsletter",
      channel: "Email",
      status: "Completed",
      recipients: 4,
      sent: 1,
      sandbox: 1,
      failed: 1,
      reached: 1,
      delivered: 1,
      opened: 1,
      clicked: 1,
      replied: 1,
      converted: 1,
      conversion: 100,
    });
    expect(row(d, "campaigns", "campaign", "WhatsApp promo")).toMatchObject({ recipients: 1, sent: 1, sandbox: 0, reached: 1, delivered: 1, opened: 1, converted: 0 });
    expect(kpi(d, "sent")).toBe(2);
    expect(kpi(d, "sandbox")).toBe(1);
    expect(kpi(d, "reached")).toBe(2);
    expect(kpi(d, "converted")).toBe(1);
    expect(d.callouts.some((c) => c.tone === "warning" && /sandbox/.test(c.text))).toBe(true);
    expect(section(d, "forms").rows).toEqual([{ form: "Contact us", submissions: 5, accepted: 2, duplicates: 1, spam: 2, leads: 2, converted: 1, conversion: 50 }]);
    expect(section(d, "utm-campaigns").rows).toEqual([
      { value: "summer", leads: 2, converted: 0, conversion: 0, won_value: 50000 },
      { value: "(no UTM value)", leads: 3, converted: 2, conversion: 66.7, won_value: 0 },
    ]);
  });

  it("filters by channel and scopes to the user's own leads and contacts", async () => {
    const wa = await report(admin, "marketing", { ...JUNE, channel: "WHATSAPP" });
    expect(section(wa, "campaigns").rows.map((r) => r.campaign)).toEqual(["WhatsApp promo"]);
    const own = await report(exec, "marketing");
    expect(section(own, "campaigns").rows).toHaveLength(1);
    expect(row(own, "campaigns", "campaign", "June newsletter")).toMatchObject({ recipients: 3, sent: 1, sandbox: 0, failed: 1, reached: 1, converted: 1 });
    expect(section(own, "forms").rows[0]).toMatchObject({ submissions: 2, accepted: 1, duplicates: 1, leads: 1, converted: 0 });
  });
});

describe("employee performance report", () => {
  it("reports per member, including the median time from assignment to first activity", async () => {
    const d = await report(admin, "employees");
    expect(kpi(d, "members")).toBe(3);
    expect(kpi(d, "response")).toBe(4.5); // median of 2 h, 48 h, 6 h, 3 h
    expect(row(d, "members", "member", "SALES_EXECUTIVE user")).toMatchObject({
      assigned: 2,
      converted: 2,
      won: 2,
      won_value: 150000,
      tasks_done: 2,
      tasks_on_time: 1,
      overdue: 1,
      activities: 2,
      response_hours: 25,
      untouched: 0,
    });
    expect(row(d, "members", "member", "SALES_MANAGER user")).toMatchObject({
      assigned: 2,
      converted: 1,
      won: 1,
      won_value: 200000,
      tasks_done: 1,
      tasks_on_time: 1,
      overdue: 1,
      activities: 2,
      response_hours: 4.5,
      untouched: 0,
    });
    expect(row(d, "members", "member", "ORG_ADMIN user")).toMatchObject({ assigned: 0, won: 0, activities: 0, response_hours: null });
  });

  it("shows only the user's own row for own-scope users", async () => {
    const d = await report(exec, "employees");
    expect(section(d, "members").rows.map((r) => r.member)).toEqual(["SALES_EXECUTIVE user"]);
  });
});

describe("customer acquisition report", () => {
  it("counts new leads and customers by source and channel, and states CAC is unavailable", async () => {
    const d = await report(admin, "acquisition");
    expect(kpi(d, "leads")).toBe(5);
    expect(kpi(d, "customers")).toBe(2);
    expect(kpi(d, "cac")).toBeNull();
    expect(d.callouts.some((c) => /not available/.test(c.text))).toBe(true);
    expect(d.kpis.find((k) => k.id === "customers")!.change).toBe(100); // 1 customer in May
    expect(row(d, "by-source", "source", "Referral")).toMatchObject({ leads: 2, customers: 1 });
    expect(row(d, "by-source", "source", "Website")).toMatchObject({ leads: 2, customers: 1 });
    expect(section(d, "by-channel").rows).toEqual([
      { channel: "cpc", leads: 2, customers: 0, share: 40 },
      { channel: "email", leads: 1, customers: 1, share: 20 },
      { channel: "(no UTM medium)", leads: 2, customers: 1, share: 40 },
    ]);
  });
});

describe("retention report", () => {
  it("computes repeat purchases, churn and monthly cohorts with later payments", async () => {
    const d = await report(admin, "retention", { range: "12m" });
    expect(kpi(d, "repeat")).toBe(25); // 1 of 4 buying contacts has 2+ invoices
    expect(kpi(d, "new")).toBe(4);
    expect(kpi(d, "later")).toBe(25);
    expect(kpi(d, "next")).toBe(50);
    expect(kpi(d, "churned")).toBe(1);
    expect(d.kpis.find((k) => k.id === "churned")!.hint).toMatch(/^1 marked churned in the period · 3 active customers$/);
    expect(section(d, "cohorts").columns.map((c) => c.key)).toEqual(["cohort", "customers", "later_pct", "m0", "m1", "m2"]);
    expect(section(d, "cohorts").rows).toEqual([
      { cohort: "Apr 2026", customers: 1, later_pct: 100, m0: 0, m1: 100, m2: 0 },
      { cohort: "May 2026", customers: 1, later_pct: 0, m0: 100, m1: 0, m2: null },
      { cohort: "Jun 2026", customers: 2, later_pct: 0, m0: 50, m1: null, m2: null },
    ]);
  });
});

describe("automation report", () => {
  it("summarises runs, success rate, run time, errors, workflows and automated messages", async () => {
    const d = await report(admin, "automation");
    expect(kpi(d, "runs")).toBe(6);
    expect(kpi(d, "success")).toBe(40);
    expect(kpi(d, "failed")).toBe(3);
    expect(kpi(d, "avg")).toBe(20);
    expect(kpi(d, "messages")).toBe(1);
    expect(section(d, "status").rows).toEqual([
      { status: "Completed", runs: 2, share: 33.3 },
      { status: "Failed", runs: 3, share: 50 },
      { status: "Waiting (delay)", runs: 1, share: 16.7 },
    ]);
    expect(section(d, "workflows").rows.map((r) => [r.workflow, r.runs, r.completed, r.failed, r.success, r.avg_seconds, r.sent, r.sandbox])).toEqual([
      ["Nurture", 3, 0, 2, 0, null, 0, 0],
      ["Welcome", 3, 2, 1, 66.7, 20, 1, 1],
    ]);
    expect(section(d, "errors").rows.map((r) => [r.error, r.failures, r.workflows])).toEqual([
      ["Send email: Template missing", 2, 2],
      ["Webhook: timeout", 1, 1],
    ]);
    expect(section(d, "messages").rows).toEqual([
      { channel: "Email", sent: 1, sandbox: 1, failed: 0, pending: 0, total: 2 },
      { channel: "WhatsApp", sent: 0, sandbox: 0, failed: 1, pending: 0, total: 1 },
    ]);
  });

  it("scopes runs and messages to the user's records", async () => {
    const d = await report(exec, "automation");
    expect(kpi(d, "runs")).toBe(4);
    expect(section(d, "messages").rows).toEqual([
      { channel: "Email", sent: 0, sandbox: 1, failed: 0, pending: 0, total: 1 },
      { channel: "WhatsApp", sent: 0, sandbox: 0, failed: 1, pending: 0, total: 1 },
    ]);
  });
});

describe("forecast report", () => {
  it("weights open deals by probability per expected close month and labels it a projection", async () => {
    const d = await report(admin, "forecast");
    expect(kpi(d, "weighted")).toBe(90000);
    expect(kpi(d, "pipeline")).toBe(300000);
    expect(kpi(d, "overdue")).toBe(1);
    expect(kpi(d, "no_date")).toBe(1);
    expect(kpi(d, "win_rate")).toBe(50);
    expect(d.callouts[0]!.text).toMatch(/^Projection/);
    const rows = section(d, "by-month").rows;
    expect(rows[0]).toEqual({ month: "Jun 2026 (from today)", deals: 1, value: 200000, weighted: 40000 });
    expect(rows[1]).toEqual({ month: "Jul 2026", deals: 1, value: 100000, weighted: 50000 });
    expect(rows.slice(6)).toEqual([
      { month: "Later than Nov 2026", deals: 1, value: 120000, weighted: 30000 },
      { month: "Past expected close date", deals: 1, value: 60000, weighted: 6000 },
      { month: "No expected close date", deals: 1, value: 40000, weighted: 4000 },
    ]);
    expect(section(d, "by-month").total).toEqual({ month: "All open deals", deals: 5, value: 520000, weighted: 130000 });
    expect(section(d, "by-stage").rows.map((r) => [r.stage, r.deals, r.weighted])).toEqual([
      ["Proposal", 1, 50000],
      ["Negotiation", 1, 40000],
    ]);
  });

  it("only includes the user's deals for own scope", async () => {
    const d = await report(exec, "forecast");
    expect(kpi(d, "weighted")).toBe(50000);
    expect(section(d, "by-owner").rows).toEqual([{ owner: "SALES_EXECUTIVE user", deals: 1, value: 100000, weighted: 50000 }]);
  });
});

describe("follow-up effectiveness report", () => {
  it("measures on-time follow-ups, time to first follow-up and conversion by response time", async () => {
    const d = await report(admin, "follow-up");
    expect(kpi(d, "due")).toBe(4);
    expect(kpi(d, "on_time")).toBe(33.3);
    expect(kpi(d, "overdue")).toBe(1);
    expect(kpi(d, "median")).toBe(6);
    expect(kpi(d, "within24")).toBe(40);
    expect(kpi(d, "conv24")).toBe(50);
    expect(section(d, "tasks").rows.map((r) => r.tasks)).toEqual([1, 1, 1, 1]);
    expect(row(d, "assignees", "member", "SALES_EXECUTIVE user")).toMatchObject({ due: 2, on_time: 1, late: 1, overdue: 0, rate: 50 });
    expect(row(d, "assignees", "member", "SALES_MANAGER user")).toMatchObject({ due: 2, overdue: 1, upcoming: 1, rate: 0 });
    expect(section(d, "response").rows.map((r) => r.leads)).toEqual([0, 1, 1, 1, 0, 2]);
    expect(section(d, "conversion").rows).toEqual([
      { group: "Within 24 hours", leads: 2, converted: 1, rate: 50 },
      { group: "After 24 hours", leads: 1, converted: 1, rate: 100 },
      { group: "Not followed up yet", leads: 2, converted: 0, rate: 0 },
    ]);
  });
});

describe("tenant isolation and access", () => {
  it("never counts another organisation's records", async () => {
    const b = B.users.ORG_ADMIN.ctx;
    expect(kpi(await report(b, "sales"), "won_value")).toBe(777777);
    expect(kpi(await report(b, "revenue"), "invoiced")).toBe(999999);
    expect(kpi(await report(b, "conversion"), "leads")).toBe(1);
    expect(kpi(await report(b, "automation"), "runs")).toBe(1);
    expect(kpi(await report(b, "marketing"), "sent")).toBe(1);
    // and A's figures above (e.g. sales 350,000, invoiced 188,800) exclude B's 777,777 / 999,999.
    expect(kpi(await report(admin, "sales"), "won_value")).toBe(350000);
  });

  it("rejects users without report permissions and unknown reports", async () => {
    const noReports: Ctx = { ...admin, permissions: new Set(["leads.read.all"]) };
    await expect(runReport(noReports, "sales", JUNE, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(runReport(admin, "nope", JUNE, NOW)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("export route", () => {
  const call = (key: string, qs: string) => GET(new Request(`http://localhost:3999/api/reports/${key}?${qs}`), { params: Promise.resolve({ report: key }) });
  const session = (ctx: Ctx) => vi.mocked(getAppSession).mockResolvedValue({ user: { id: ctx.userId }, ctx } as never);
  const june = "range=custom&from=2026-06-01&to=2026-06-30";

  it("requires a session (401), report permission (403), a known report (404) and a valid format (400)", async () => {
    vi.mocked(getAppSession).mockResolvedValue(null);
    expect((await call("sales", "format=csv")).status).toBe(401);
    session({ ...admin, permissions: new Set(["leads.read.all"]) });
    expect((await call("sales", "format=csv")).status).toBe(403);
    session(admin);
    expect((await call("nope", "format=csv")).status).toBe(404);
    const bad = await call("sales", "format=xml");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/csv or format=pdf/);
  });

  it("returns a CSV with a BOM, the filters, the KPIs and formula-escaped tables", async () => {
    session(admin);
    const res = await call("sales", `format=csv&${june}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="sales-report-\d{4}-\d{2}-\d{2}\.csv"$/);
    const buf = new Uint8Array(await res.arrayBuffer());
    expect([...buf.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = Papa.parse<string[]>(new TextDecoder().decode(buf.slice(3))).data;
    expect(rows[0]).toEqual(["Sales report"]);
    expect(rows).toContainEqual(["Period", expect.stringContaining("1 Jun 2026 – 30 Jun 2026")]);
    expect(rows).toContainEqual(["Won value", "350000", "INR", expect.any(String)]);
    expect(rows).toContainEqual(["'=cmd|' /C calc'!A0", "1", "30000"]);
  });

  it("returns the user's own records for own-scope users", async () => {
    session(exec);
    const res = await call("sales", `format=csv&${june}&owner=${manager.userId}`);
    const rows = Papa.parse<string[]>((await res.text()).replace(/^﻿/, "")).data;
    expect(rows).toContainEqual(["Records", "Only your records (SALES_EXECUTIVE user)"]);
    expect(rows).toContainEqual(["Won value", "150000", "INR", expect.any(String)]);
  });

  it("returns a PDF", async () => {
    session(admin);
    const res = await call("revenue", `format=pdf&${june}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="revenue-report-.+\.pdf"$/);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(Number(res.headers.get("content-length"))).toBe(buf.length);
  });

  it("rate-limits downloads per user (429)", async () => {
    session(manager);
    await getRedis().set(`rl:report-export:${manager.userId}`, "30", "PX", 60_000);
    const res = await call("sales", "format=csv");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

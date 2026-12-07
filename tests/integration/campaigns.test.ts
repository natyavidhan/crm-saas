import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getQueue } from "@/server/queue/queues";
import { attributeConversions, launchJobId, scheduleDueCampaigns } from "@/server/marketing/campaign-runner";
import { deleteSegment, listSegments, previewSegment, saveSegment } from "@/server/services/segment.service";
import {
  addSuppression,
  cancelCampaign,
  deleteCampaign,
  duplicateCampaign,
  getCampaign,
  getCampaignReport,
  launchCampaignNow,
  listCampaignRecipients,
  listCampaigns,
  listSuppressions,
  pauseCampaign,
  removeSuppression,
  resumeCampaign,
  saveCampaignDraft,
  scheduleCampaign,
  unscheduleCampaign,
} from "@/server/services/campaign.service";
import { saveTemplate } from "@/server/services/template.service";
import { normalizeEmail, normalizePhone } from "@/lib/utils-shared";
import type { DomainEvent } from "@/generated/prisma/client";
import { createOrgWithUsers } from "./factories";
import { clearQueues, drainQueues } from "./queue-helpers";

/**
 * Campaigns module: segments, the campaign lifecycle on the real runner/queues (processed
 * in-process with drainQueues, always in sandbox mode – no provider is connected), compliance,
 * analytics computed from stored rows, permissions and tenant isolation.
 */

type Org = Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN" | "MARKETING_EXECUTIVE" | "SALES_MANAGER" | "SALES_EXECUTIVE">>>;
let org: Org;
let orgId: string;
const tags: Record<string, string> = {};

async function contact(data: { firstName: string; email?: string | null; phone?: string | null; emailOptIn?: boolean; whatsappOptIn?: boolean; city?: string; tags?: string[]; lifecycleStage?: "PROSPECT" | "CUSTOMER" }) {
  return prisma.contact.create({
    data: {
      organizationId: orgId,
      firstName: data.firstName,
      lastName: "Tester",
      email: data.email ?? null,
      emailNormalized: normalizeEmail(data.email),
      phone: data.phone ?? null,
      phoneNormalized: normalizePhone(data.phone),
      emailOptIn: data.emailOptIn ?? false,
      whatsappOptIn: data.whatsappOptIn ?? false,
      city: data.city ?? null,
      lifecycleStage: data.lifecycleStage ?? "PROSPECT",
      tags: { create: (data.tags ?? []).map((t) => ({ tagId: tags[t]! })) },
    },
  });
}

const byTag = (tag: string) => ({ match: "all", conditions: [{ field: "contact.tags", operator: "equals", value: tag }] });

async function segment(name: string, tag: string) {
  return saveSegment(org.users.MARKETING_EXECUTIVE.ctx, null, { name, entity: "CONTACT", rules: byTag(tag) });
}

async function emailCampaign(name: string, segmentId: string, opts: { type?: "ONE_TIME" | "DRIP"; steps?: { delayMinutes: number; subject: string; body: string }[] } = {}) {
  return saveCampaignDraft(org.users.MARKETING_EXECUTIVE.ctx, null, {
    name,
    channel: "EMAIL",
    type: opts.type ?? "ONE_TIME",
    segmentId,
    steps: opts.steps ?? [{ delayMinutes: 0, subject: "Hello {{contact.firstName}}", body: "Hi {{contact.firstName | there}}, news from {{organization.name}}. – {{user.name}}" }],
  });
}

const messagesOf = (campaignId: string) => prisma.message.findMany({ where: { campaignId }, include: { campaignRecipient: true }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  await clearQueues();
  org = await createOrgWithUsers(["ORG_ADMIN", "MARKETING_EXECUTIVE", "SALES_MANAGER", "SALES_EXECUTIVE"]);
  orgId = org.org.id;
  for (const name of ["Newsletter", "VIP", "Drip", "Hold", "Stats", "Cancel"]) {
    tags[name] = (await prisma.tag.create({ data: { organizationId: orgId, name } })).id;
  }
  await contact({ firstName: "Asha", email: "asha@example.com", phone: "+91 98200 00001", emailOptIn: true, whatsappOptIn: true, city: "Pune", tags: ["Newsletter"], lifecycleStage: "CUSTOMER" });
  await contact({ firstName: "Bala", email: "bala@example.com", phone: "+91 98200 00002", tags: ["Newsletter"] });
  await contact({ firstName: "Chitra", phone: "+91 98200 00003", whatsappOptIn: true, tags: ["Newsletter"] });
  await contact({ firstName: "Dev", email: "dev@example.com", emailOptIn: true, tags: ["Newsletter"] });
  await contact({ firstName: "Esha", email: "esha@example.com", emailOptIn: true, city: "Mumbai", tags: ["VIP"] });
  // Suppression wins over consent (e.g. consent re-given on a form after an earlier opt-out).
  await prisma.suppressionEntry.create({ data: { organizationId: orgId, channel: "EMAIL", value: "dev@example.com", reason: "MANUAL" } });
});

describe("Segments", () => {
  it("validates rules against the entity's fields and previews eligibility per channel", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const seg = await segment("Newsletter readers", "Newsletter");
    const preview = await previewSegment(mkt, { segmentId: seg.id });
    expect(preview.total).toBe(4);
    expect(preview.sample.map((m) => m.name)).toEqual(["Asha Tester", "Bala Tester", "Chitra Tester", "Dev Tester"]);
    // address → consent → suppression, the same order the runner applies at launch
    expect(preview.channels.EMAIL).toEqual({ eligible: 1, noAddress: 1, noConsent: 1, suppressed: 1 });
    expect(preview.channels.WHATSAPP).toEqual({ eligible: 2, noAddress: 1, noConsent: 1, suppressed: 0 });

    const unsaved = await previewSegment(mkt, {
      entity: "CONTACT",
      rules: { match: "any", conditions: [{ field: "contact.city", operator: "equals", value: "Mumbai" }, { field: "contact.tags", operator: "in", value: ["VIP"] }] },
    });
    expect(unsaved.total).toBe(1);
    expect(unsaved.sample[0]!.name).toBe("Esha Tester");

    const bad = (rules: unknown, entity = "CONTACT") => saveSegment(mkt, null, { name: `Bad ${Math.random()}`, entity, rules });
    await expect(bad({ match: "all", conditions: [{ field: "lead.score", operator: "gte", value: 10 }] })).rejects.toThrow(/isn't available for contact segments/);
    await expect(bad({ match: "all", conditions: [{ field: "contact.tags", operator: "gt", value: 1 }] })).rejects.toThrow(/can't be used with Tags/);
    await expect(bad({ match: "all", conditions: [{ field: "contact.city", operator: "equals", value: " " }] })).rejects.toThrow(/enter a value/);
    await expect(bad({ match: "all", conditions: [{ field: "contact.lifecycleStage", operator: "equals", value: "VIP" }] })).rejects.toThrow(/choose a value/);
    await expect(bad({ match: "all", conditions: [{ field: "contact.createdAt", operator: "within_last_days", value: "soon" }] })).rejects.toThrow(/whole number of days/);
    await expect(saveSegment(mkt, null, { name: "newsletter READERS", entity: "CONTACT", rules: byTag("VIP") })).rejects.toThrow(/already exists/);

    const stage = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: orgId } });
    await prisma.lead.createMany({
      data: [
        { organizationId: orgId, firstName: "Hot", stageId: stage.id, score: 80, email: "hot@example.com", emailNormalized: "hot@example.com", emailOptIn: true },
        { organizationId: orgId, firstName: "Cold", stageId: stage.id, score: 10, email: "cold@example.com", emailNormalized: "cold@example.com", emailOptIn: true },
      ],
    });
    const leads = await previewSegment(mkt, { entity: "LEAD", rules: { match: "all", conditions: [{ field: "lead.score", operator: "gte", value: 50 }] } });
    expect(leads.total).toBe(1);
    expect(leads.channels.EMAIL.eligible).toBe(1);
  });
});

describe("Campaign lifecycle", () => {
  it("launches a one-time email campaign in sandbox, honouring consent and the suppression list", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const seg = (await listSegments(mkt)).find((s) => s.name === "Newsletter readers")!;
    const draft = await emailCampaign("November newsletter", seg.id);
    expect((await getCampaign(mkt, draft.id)).issues).toEqual([]);

    const launched = await launchCampaignNow(mkt, draft.id);
    expect(launched.status).toBe("SCHEDULED");
    expect(await getQueue("campaigns").getJob(launchJobId(draft.id))).toBeTruthy();

    const drained = await drainQueues();
    expect(drained.errors).toEqual([]);

    const recipients = await prisma.campaignRecipient.findMany({ where: { campaignId: draft.id }, orderBy: { address: "asc" } });
    expect(recipients.map((r) => [r.address, r.status, r.error])).toEqual([
      ["asha@example.com", "COMPLETED", null],
      ["bala@example.com", "SKIPPED", "No marketing email consent"],
      ["dev@example.com", "SKIPPED", "Suppressed"],
    ]); // Chitra has no email address, so she is not a recipient

    const messages = await messagesOf(draft.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.status).toBe("SANDBOX"); // no provider connected: recorded, never delivered
    expect(messages[0]!.sentAt).toBeNull();
    expect(messages[0]!.subject).toBe("Hello Asha");
    expect(messages[0]!.body).toContain("Hi Asha, news from");
    expect(messages[0]!.body).toContain("– MARKETING_EXECUTIVE user");

    // One-time campaigns complete once delivery has finished; the worker's scheduler does this.
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("RUNNING");
    await scheduleDueCampaigns();
    const done = await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } });
    expect(done.status).toBe("COMPLETED");
    expect(done.completedAt).toBeTruthy();

    const report = await getCampaignReport(mkt, draft.id);
    expect(report.mode.mode).toBe("sandbox");
    expect(report.messages).toMatchObject({ total: 1, sandbox: 1, sent: 0, delivered: 0, opened: 0, blocked: 0, queued: 0 });
    expect(report.recipients).toMatchObject({ total: 3, reached: 0, opened: 0, clicked: 0, converted: 0 });
    expect(report.recipientsByStatus).toMatchObject({ COMPLETED: 1, SKIPPED: 2, PENDING: 0, ACTIVE: 0 });
    expect(report.steps).toEqual([expect.objectContaining({ step: 0, total: 1, sandbox: 1, sent: 0 })]);
    expect(report.daily.reduce((n, d) => n + d.sandbox, 0)).toBe(1);

    await expect(saveCampaignDraft(mkt, draft.id, { name: "Edited", channel: "EMAIL", type: "ONE_TIME", steps: [] })).rejects.toThrow(/Only drafts can be edited/);
    await expect(deleteCampaign(mkt, draft.id)).rejects.toThrow(/Only drafts can be deleted/);
    await expect(pauseCampaign(mkt, draft.id)).rejects.toThrow(/Only running campaigns/);
  });

  it("drip: requires increasing step delays, pauses, resumes and enforces consent changes between steps", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const d1 = await contact({ firstName: "Dina", email: "dina@example.com", emailOptIn: true, tags: ["Drip"] });
    const d2 = await contact({ firstName: "Dhruv", email: "dhruv@example.com", emailOptIn: true, tags: ["Drip"] });
    await contact({ firstName: "Divya", email: "divya@example.com", emailOptIn: true, tags: ["Drip"] });
    const seg = await segment("Drip audience", "Drip");
    const steps = [
      { delayMinutes: 0, subject: "Welcome", body: "Step one for {{contact.firstName}}" },
      { delayMinutes: 0, subject: "Tips", body: "Step two" },
      { delayMinutes: 1440, subject: "Offer", body: "Step three" },
    ];
    const draft = await emailCampaign("Onboarding drip", seg.id, { type: "DRIP", steps });
    expect((await getCampaign(mkt, draft.id)).issues.map((i) => i.path)).toEqual(["steps.1.delayMinutes"]);
    await expect(launchCampaignNow(mkt, draft.id)).rejects.toThrow(/Not ready to launch: Message 2: set a wait/);

    steps[1]!.delayMinutes = 60;
    await saveCampaignDraft(mkt, draft.id, { name: "Onboarding drip", channel: "EMAIL", type: "DRIP", segmentId: seg.id, steps });
    await launchCampaignNow(mkt, draft.id);
    expect((await drainQueues()).errors).toEqual([]);
    let recipients = await prisma.campaignRecipient.findMany({ where: { campaignId: draft.id } });
    expect(recipients.every((r) => r.status === "ACTIVE" && r.currentStep === 1)).toBe(true);
    expect((await messagesOf(draft.id)).map((m) => m.status)).toEqual(["SANDBOX", "SANDBOX", "SANDBOX"]);

    // Between steps: Dhruv's consent is withdrawn on his record; Divya is added to the suppression list.
    await prisma.contact.update({ where: { id: d2.id }, data: { emailOptIn: false } });
    const added = await addSuppression(mkt, { channel: "EMAIL", value: "Divya@Example.com", reason: "MANUAL", note: "Asked to stop on a call" });
    expect(added.effects).toEqual({ contacts: 1, leads: 0, enrolments: 1 });

    const paused = await pauseCampaign(mkt, draft.id);
    expect(paused.heldMessages).toBe(0);
    await drainQueues({ promoteDelayed: true, only: ["campaigns"] }); // jobs fire while paused
    expect(await prisma.message.count({ where: { campaignId: draft.id } })).toBe(3);
    await expect(resumeCampaign(org.users.SALES_MANAGER.ctx, draft.id)).rejects.toThrow(/permission/);

    const resumed = await resumeCampaign(mkt, draft.id);
    expect(resumed.requeuedRecipients).toBe(2); // Dina and Dhruv; Divya left the sequence
    expect((await drainQueues({ promoteDelayed: true })).errors).toEqual([]);

    recipients = await prisma.campaignRecipient.findMany({ where: { campaignId: draft.id } });
    const status = (id: string) => recipients.find((r) => r.contactId === id)!;
    expect(status(d1.id)).toMatchObject({ status: "COMPLETED", currentStep: 3 });
    expect(status(d2.id).status).toBe("SKIPPED");
    expect(status(d2.id).error).toMatch(/consent/);
    const divya = recipients.find((r) => r.address === "divya@example.com")!;
    expect(divya.status).toBe("EXITED");

    const messages = await messagesOf(draft.id);
    expect(messages.filter((m) => m.campaignRecipient?.contactId === d1.id).map((m) => m.subject)).toEqual(["Welcome", "Tips", "Offer"]);
    expect(messages.filter((m) => m.campaignRecipient?.contactId === d2.id).map((m) => m.status)).toEqual(["SANDBOX", "BLOCKED"]);
    expect(messages.filter((m) => m.campaignRecipient?.address === "divya@example.com")).toHaveLength(1);
    const report = await getCampaignReport(mkt, draft.id);
    expect(report.messages).toMatchObject({ total: 6, sandbox: 5, blocked: 1, sent: 0 });
    expect(report.steps.map((s) => [s.step, s.total])).toEqual([
      [0, 3],
      [1, 2],
      [2, 1],
    ]);
  });

  it("pausing holds messages waiting for delivery and resuming releases them", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    await contact({ firstName: "Hari", email: "hari@example.com", emailOptIn: true, tags: ["Hold"] });
    await contact({ firstName: "Hema", email: "hema@example.com", emailOptIn: true, tags: ["Hold"] });
    const seg = await segment("Hold audience", "Hold");
    const draft = await emailCampaign("Flash sale", seg.id);
    await launchCampaignNow(mkt, draft.id);
    await drainQueues({ only: ["campaigns"] }); // launch ran; delivery jobs still waiting
    expect((await messagesOf(draft.id)).map((m) => m.status)).toEqual(["QUEUED", "QUEUED"]);

    expect((await pauseCampaign(mkt, draft.id)).heldMessages).toBe(2);
    await drainQueues({ only: ["messages"] });
    expect((await messagesOf(draft.id)).map((m) => m.status)).toEqual(["QUEUED", "QUEUED"]); // held, not delivered
    expect((await getCampaignReport(mkt, draft.id)).messages).toMatchObject({ queued: 2, held: 2 });
    await scheduleDueCampaigns();
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("PAUSED");

    // The pause lasted a few minutes, so held messages are released straight away.
    await prisma.campaign.update({ where: { id: draft.id }, data: { updatedAt: new Date(Date.now() - 5 * 60_000) } });
    const resumed = await resumeCampaign(mkt, draft.id);
    expect(resumed.releasedMessages).toBe(2);
    expect((await drainQueues({ only: ["messages"] })).errors).toEqual([]);
    expect((await messagesOf(draft.id)).map((m) => m.status)).toEqual(["SANDBOX", "SANDBOX"]);
    await scheduleDueCampaigns();
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("COMPLETED");
  });

  it("cancelling stops remaining steps and undelivered messages", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    await contact({ firstName: "Kiran", email: "kiran@example.com", emailOptIn: true, tags: ["Cancel"] });
    await contact({ firstName: "Kavya", email: "kavya@example.com", emailOptIn: true, tags: ["Cancel"] });
    const seg = await segment("Cancel audience", "Cancel");
    const draft = await emailCampaign("Webinar series", seg.id, {
      type: "DRIP",
      steps: [
        { delayMinutes: 0, subject: "Invite", body: "Join us" },
        { delayMinutes: 120, subject: "Reminder", body: "Starting soon" },
      ],
    });
    await launchCampaignNow(mkt, draft.id);
    await drainQueues({ only: ["campaigns"] });
    const res = await cancelCampaign(mkt, draft.id);
    expect(res).toEqual({ exitedRecipients: 2, cancelledMessages: 2 });
    expect((await drainQueues({ promoteDelayed: true })).errors).toEqual([]);
    expect((await messagesOf(draft.id)).map((m) => [m.status, m.error])).toEqual([
      ["CANCELLED", "Campaign cancelled before delivery"],
      ["CANCELLED", "Campaign cancelled before delivery"],
    ]);
    const recipients = await prisma.campaignRecipient.findMany({ where: { campaignId: draft.id } });
    expect(recipients.map((r) => [r.status, r.error])).toEqual([
      ["EXITED", "Campaign cancelled"],
      ["EXITED", "Campaign cancelled"],
    ]);
    await expect(resumeCampaign(mkt, draft.id)).rejects.toThrow(/Only paused campaigns/);
    await expect(cancelCampaign(mkt, draft.id)).rejects.toThrow(/can't be cancelled/);
  });

  it("schedules, unschedules and launches due campaigns from the worker's scheduler", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const seg = (await listSegments(mkt)).find((s) => s.name === "Hold audience")!;
    const draft = await emailCampaign("Scheduled digest", seg.id);
    await expect(scheduleCampaign(mkt, draft.id, { scheduledAt: new Date(Date.now() - 60_000).toISOString() })).rejects.toThrow(/at least a minute from now/);
    const at = new Date(Date.now() + 2 * 3600_000);
    await scheduleCampaign(mkt, draft.id, { scheduledAt: at.toISOString() });
    const job = await getQueue("campaigns").getJob(launchJobId(draft.id));
    expect(await job?.getState()).toBe("delayed");

    await unscheduleCampaign(mkt, draft.id);
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
    expect(await getQueue("campaigns").getJob(launchJobId(draft.id))).toBeFalsy();

    // Scheduled again; the delayed job is then lost (e.g. Redis restored from an old snapshot) and the time passes.
    await scheduleCampaign(mkt, draft.id, { scheduledAt: at.toISOString() });
    await (await getQueue("campaigns").getJob(launchJobId(draft.id)))!.remove();
    await prisma.campaign.update({ where: { id: draft.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
    expect((await scheduleDueCampaigns()).launched).toBeGreaterThanOrEqual(1);
    expect((await drainQueues()).errors).toEqual([]);
    expect(await prisma.message.count({ where: { campaignId: draft.id, status: "SANDBOX" } })).toBe(2);

    const copy = await duplicateCampaign(mkt, draft.id);
    const loaded = await getCampaign(mkt, copy.id);
    expect(loaded.campaign).toMatchObject({ name: "Copy of Scheduled digest", status: "DRAFT", segmentId: seg.id, scheduledAt: null });
    expect(loaded.campaign.steps.map((s) => s.subject)).toEqual(["Hello {{contact.firstName}}"]);
    await deleteCampaign(mkt, copy.id);
    expect(await prisma.campaign.findUnique({ where: { id: copy.id } })).toBeNull();
  });
});

describe("WhatsApp campaigns", () => {
  it("require an approved template with every placeholder mapped", async () => {
    const admin = org.users.ORG_ADMIN.ctx;
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const seg = (await listSegments(mkt)).find((s) => s.name === "Newsletter readers")!;
    const emailTpl = await saveTemplate(admin, null, { name: "Plain email", channel: "EMAIL", subject: "Hi", body: "Hello" });
    const pending = await saveTemplate(admin, null, { name: "Sale pending", channel: "WHATSAPP", category: "MARKETING", body: "Hi {{1}}, the sale at {{2}} is on!", whatsappTemplateName: "sale_pending", whatsappLanguage: "en", whatsappStatus: "PENDING", variables: ["contact.firstName", "organization.name"] });
    const unmapped = await prisma.messageTemplate.create({ data: { organizationId: orgId, name: "Synced unmapped", channel: "WHATSAPP", category: "MARKETING", body: "Hi {{1}}", whatsappTemplateName: "synced_unmapped", whatsappLanguage: "en", whatsappStatus: "APPROVED", variables: [] } });
    const approved = await saveTemplate(admin, null, { name: "Sale approved", channel: "WHATSAPP", category: "MARKETING", body: "Hi {{1}}, the sale at {{2}} is on!", whatsappTemplateName: "sale_live", whatsappLanguage: "en", whatsappStatus: "APPROVED", variables: ["contact.firstName", "organization.name"] });

    const base = { name: "WhatsApp sale", channel: "WHATSAPP", type: "ONE_TIME", segmentId: seg.id };
    await expect(saveCampaignDraft(mkt, null, { ...base, steps: [{ delayMinutes: 0, templateId: emailTpl.id }] })).rejects.toThrow(/choose a WhatsApp template/);
    const draft = await saveCampaignDraft(mkt, null, { ...base, steps: [{ delayMinutes: 0, body: "free text" }] });
    expect((await getCampaign(mkt, draft.id)).issues[0]!.message).toMatch(/approved WhatsApp template/);
    await expect(launchCampaignNow(mkt, draft.id)).rejects.toThrow(/Not ready to launch/);

    await saveCampaignDraft(mkt, draft.id, { ...base, steps: [{ delayMinutes: 0, templateId: pending.id }] });
    expect((await getCampaign(mkt, draft.id)).issues[0]!.message).toMatch(/not approved by Meta yet/);
    await saveCampaignDraft(mkt, draft.id, { ...base, steps: [{ delayMinutes: 0, templateId: unmapped.id }] });
    expect((await getCampaign(mkt, draft.id)).issues[0]!.message).toMatch(/map every placeholder/);

    await saveCampaignDraft(mkt, draft.id, { ...base, steps: [{ delayMinutes: 0, templateId: approved.id }] });
    expect((await getCampaign(mkt, draft.id)).issues).toEqual([]);
    const saved = await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } });
    expect([saved.trackClicks, saved.trackOpens]).toEqual([false, false]);
    await launchCampaignNow(mkt, draft.id);
    expect((await drainQueues()).errors).toEqual([]);

    const messages = await messagesOf(draft.id);
    expect(messages.map((m) => [m.toAddress, m.status]).sort()).toEqual([
      ["919820000001", "SANDBOX"],
      ["919820000003", "SANDBOX"],
    ]);
    expect(messages.find((m) => m.toAddress === "919820000001")!.body).toBe(`Hi Asha, the sale at ${org.org.name} is on!`);
    const bala = await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId: draft.id, address: "919820000002" } });
    expect([bala.status, bala.error]).toEqual(["SKIPPED", "No WhatsApp opt-in"]);
  });
});

describe("Campaign analytics", () => {
  it("are computed from stored rows; sandbox and stray events never count as sent or engaged", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const a1 = await contact({ firstName: "Anil", email: "anil@example.com", emailOptIn: true, tags: ["Stats"] });
    const a2 = await contact({ firstName: "Amit", email: "amit@example.com", emailOptIn: true, tags: ["Stats"] });
    const a3 = await contact({ firstName: "Anu", email: "anu@example.com", emailOptIn: true, tags: ["Stats"] });
    const seg = await segment("Stats audience", "Stats");
    const draft = await emailCampaign("Stats campaign", seg.id);
    await launchCampaignNow(mkt, draft.id);
    expect((await drainQueues()).errors).toEqual([]);
    await scheduleDueCampaigns();

    // Fixture: what a live provider's webhooks would have recorded for two recipients.
    const rows = await messagesOf(draft.id);
    const msg = (c: { id: string }) => rows.find((m) => m.campaignRecipient?.contactId === c.id)!;
    const now = new Date();
    await prisma.message.update({ where: { id: msg(a1).id }, data: { status: "DELIVERED", provider: "resend", sentAt: now, deliveredAt: now, openedAt: now, clickedAt: now } });
    await prisma.campaignRecipient.update({ where: { id: msg(a1).campaignRecipientId! }, data: { deliveredAt: now, openedAt: now, clickedAt: now, repliedAt: now } });
    await prisma.message.update({ where: { id: msg(a2).id }, data: { status: "SENT", provider: "resend", sentAt: now } });
    // A stray open on a sandbox message (nothing was delivered) must not count.
    await prisma.campaignRecipient.update({ where: { id: msg(a3).campaignRecipientId! }, data: { openedAt: now } });

    const event = (contactId: string) => ({ id: "evt", organizationId: orgId, type: "customer.created", payload: { contactId }, createdAt: new Date() }) as unknown as DomainEvent;
    await attributeConversions(event(a1.id));
    await attributeConversions(event(a3.id)); // sandbox-only recipient: no attribution
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: msg(a3).campaignRecipientId! } })).convertedAt).toBeNull();

    const report = await getCampaignReport(mkt, draft.id);
    const count = (where: object) => prisma.message.count({ where: { campaignId: draft.id, ...where } });
    expect(report.messages).toMatchObject({
      total: await count({}),
      sent: await count({ sentAt: { not: null } }),
      delivered: await count({ deliveredAt: { not: null } }),
      sandbox: await count({ status: "SANDBOX" }),
      opened: 1,
      clicked: 1,
    });
    expect(report.messages).toMatchObject({ total: 3, sent: 2, delivered: 1, sandbox: 1 });
    expect(report.recipients).toMatchObject({ total: 3, reached: 2, delivered: 1, opened: 1, clicked: 1, replied: 1, converted: 1 });
    expect(report.daily.reduce((n, d) => n + d.sent + d.sandbox + d.blocked + d.failed + d.queued + d.cancelled, 0)).toBe(report.messages.total);
    expect(report.daily.reduce((n, d) => n + d.opened, 0)).toBe(1);

    const opened = await listCampaignRecipients(mkt, draft.id, { engagement: "opened" });
    expect(opened.rows.map((r) => r.contactId)).toEqual([a1.id]);
    const notReached = await listCampaignRecipients(mkt, draft.id, { engagement: "not_reached" });
    expect(notReached.rows.map((r) => r.contactId)).toEqual([a3.id]);
    expect((await listCampaignRecipients(mkt, draft.id, { q: "amit" })).total).toBe(1);

    const list = await listCampaigns(mkt, { q: "Stats campaign" });
    expect(list.rows[0]!.stats).toMatchObject({ recipients: 3, reached: 2, sent: 2, sandbox: 1, opened: 1, clicked: 1, converted: 1 });
    expect(list.counts.COMPLETED).toBe(1);
  });
});

describe("Suppression list", () => {
  it("adds entries with side effects, rejects duplicates and requires consent confirmation to remove opt-outs", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    await expect(addSuppression(mkt, { channel: "EMAIL", value: "not-an-email" })).rejects.toThrow(/valid email/);
    await expect(addSuppression(mkt, { channel: "WHATSAPP", value: "12" })).rejects.toThrow(/country code/);

    const wa = await addSuppression(mkt, { channel: "WHATSAPP", value: "+91 98200 00003", reason: "MANUAL" });
    expect(wa.entry.value).toBe("919820000003");
    expect((await prisma.contact.findFirstOrThrow({ where: { organizationId: orgId, firstName: "Chitra" } })).whatsappOptIn).toBe(false);
    await expect(addSuppression(mkt, { channel: "WHATSAPP", value: "919820000003" })).rejects.toThrow(/already on the WhatsApp suppression list/);

    const optOut = await addSuppression(mkt, { channel: "EMAIL", value: "optout@example.com", reason: "UNSUBSCRIBED", note: "Asked by phone" });
    await expect(removeSuppression(mkt, optOut.entry.id, { consentReobtained: false })).rejects.toThrow(/obtained their consent again/);
    await removeSuppression(mkt, optOut.entry.id, { consentReobtained: true });
    await removeSuppression(mkt, wa.entry.id); // manual entries need no confirmation

    const filtered = await listSuppressions(mkt, { channel: "EMAIL", reason: "MANUAL" });
    expect(filtered.rows.map((r) => r.value).sort()).toEqual(["dev@example.com", "divya@example.com"]);
    expect((await listSuppressions(mkt, { q: "DIVYA" })).total).toBe(1);

    const logs = await prisma.auditLog.findMany({ where: { organizationId: orgId, action: { startsWith: "suppression." } }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["suppression.added", "suppression.added", "suppression.added", "suppression.removed", "suppression.removed"]);
    const removed = logs.find((l) => l.action === "suppression.removed" && (l.metadata as Record<string, unknown>).reason === "UNSUBSCRIBED")!;
    expect(removed.metadata).toMatchObject({ channel: "EMAIL", consentReobtained: true });
    expect(JSON.stringify(removed.metadata)).not.toContain("optout@example.com"); // addresses are masked in the audit log
  });
});

describe("Segment deletion", () => {
  it("is blocked for segments of scheduled or sent campaigns and detaches drafts", async () => {
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const used = (await listSegments(mkt)).find((s) => s.name === "Newsletter readers")!;
    await expect(deleteSegment(mkt, used.id)).rejects.toThrow(/can't be deleted/);
    const spare = await saveSegment(mkt, null, { name: "Spare", entity: "CONTACT", rules: byTag("VIP") });
    const draft = await emailCampaign("Uses spare", spare.id);
    expect(await deleteSegment(mkt, spare.id)).toEqual({ detachedDrafts: 1 });
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: draft.id } })).segmentId).toBeNull();
    expect((await getCampaign(mkt, draft.id)).issues[0]).toMatchObject({ path: "segmentId" });
  });
});

describe("Permissions and tenant isolation", () => {
  it("lets managers view but not manage, and hides campaigns from sales executives", async () => {
    const exec = org.users.SALES_EXECUTIVE.ctx;
    const manager = org.users.SALES_MANAGER.ctx;
    const campaign = (await listCampaigns(org.users.MARKETING_EXECUTIVE.ctx, { q: "Stats campaign" })).rows[0]!;
    const seg = (await listSegments(manager))[0]!;
    for (const call of [
      () => listCampaigns(exec),
      () => listSegments(exec),
      () => listSuppressions(exec),
      () => getCampaignReport(exec, campaign.id),
      () => saveCampaignDraft(exec, null, { name: "Nope", channel: "EMAIL", type: "ONE_TIME" }),
    ]) {
      await expect(call()).rejects.toThrow(/permission/);
    }
    expect((await listCampaigns(manager)).total).toBeGreaterThan(0);
    expect((await getCampaignReport(manager, campaign.id)).messages.total).toBe(3);
    expect((await previewSegment(manager, { segmentId: seg.id })).total).toBeGreaterThan(0);
    for (const call of [
      () => saveCampaignDraft(manager, null, { name: "Nope", channel: "EMAIL", type: "ONE_TIME" }),
      () => saveSegment(manager, null, { name: "Nope", entity: "CONTACT", rules: byTag("VIP") }),
      () => deleteSegment(manager, seg.id),
      () => pauseCampaign(manager, campaign.id),
      () => cancelCampaign(manager, campaign.id),
      () => duplicateCampaign(manager, campaign.id),
      () => addSuppression(manager, { channel: "EMAIL", value: "x@example.com" }),
    ]) {
      await expect(call()).rejects.toThrow(/permission/);
    }
  });

  it("never exposes or accepts another organisation's campaigns, segments, templates or entries", async () => {
    const other = await createOrgWithUsers(["ORG_ADMIN"]);
    const b = other.users.ORG_ADMIN.ctx;
    const mkt = org.users.MARKETING_EXECUTIVE.ctx;
    const campaign = (await listCampaigns(mkt, { q: "Stats campaign" })).rows[0]!;
    const seg = (await listSegments(mkt))[0]!;
    const template = await prisma.messageTemplate.findFirstOrThrow({ where: { organizationId: orgId, channel: "EMAIL" } });
    const entry = (await listSuppressions(mkt)).rows[0]!;

    expect((await listCampaigns(b)).total).toBe(0);
    expect((await listSegments(b)).length).toBe(0);
    expect((await listSuppressions(b)).total).toBe(0);
    for (const call of [
      () => getCampaign(b, campaign.id),
      () => getCampaignReport(b, campaign.id),
      () => listCampaignRecipients(b, campaign.id),
      () => pauseCampaign(b, campaign.id),
      () => cancelCampaign(b, campaign.id),
      () => duplicateCampaign(b, campaign.id),
      () => launchCampaignNow(b, campaign.id),
      () => previewSegment(b, { segmentId: seg.id }),
      () => deleteSegment(b, seg.id),
      () => removeSuppression(b, entry.id),
    ]) {
      await expect(call()).rejects.toThrow(/not found/i);
    }
    await expect(saveCampaignDraft(b, null, { name: "Steal", channel: "EMAIL", type: "ONE_TIME", segmentId: seg.id })).rejects.toThrow(/segment no longer exists/);
    await expect(saveCampaignDraft(b, null, { name: "Steal", channel: "EMAIL", type: "ONE_TIME", steps: [{ delayMinutes: 0, templateId: template.id }] })).rejects.toThrow(/template no longer exists/);
    await expect(saveCampaignDraft(b, campaign.id, { name: "Steal", channel: "EMAIL", type: "ONE_TIME" })).rejects.toThrow(/not found/i);
    expect(await prisma.campaign.count({ where: { organizationId: other.org.id } })).toBe(0);
  });
});

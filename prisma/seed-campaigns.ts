/**
 * Demo segments and campaigns for the demo organisation. The data is what the campaign runner
 * records when no email provider is connected (the demo has none):
 *
 * - "November product update" – a completed one-time email to the "Customers" segment. Customers
 *   with marketing consent got a message with status SANDBOX ("Sandbox – not delivered"); the rest
 *   were skipped with the reason the runner records. Nothing was delivered, so there are no opens,
 *   clicks, replies or conversions.
 * - "Website lead nurture" – a 3-message drip to "Website leads – last 90 days", running for four
 *   days: messages 1 and 2 are recorded in sandbox, message 3 is due tomorrow (the worker's campaign
 *   scheduler picks it up, still in sandbox). One lead asked to stop after the first email and was
 *   suppressed, which ends their enrolment.
 * - "Year-end AMC offer" – a draft one-time email to the "Hot leads" segment.
 *
 * Merge tags are rendered with the runner's own context builder; no jobs are queued and no
 * provider is called. Idempotent: skipped when the demo campaigns already exist.
 */
import { addDays, addMinutes, addSeconds, setHours, setMinutes, subDays } from "date-fns";
import type { Prisma, SegmentEntity } from "../src/generated/prisma/client";
import { prisma } from "../src/server/db";
import { evaluateSegment, parseRules, type SegmentMember } from "../src/server/marketing/segments";
import { recipientMergeContext } from "../src/server/marketing/campaign-runner";
import { participantFor, suppressAddress } from "../src/server/messaging/outbound";
import { renderTemplate } from "../src/server/automation/template";
import { truncate } from "../src/lib/utils-shared";

const NURTURE = "Website lead nurture";

const at = (day: Date, hours: number, minutes = 0) => setMinutes(setHours(day, hours), minutes);

export async function seedCampaignsData(organizationId: string, users: Record<string, string>) {
  if (await prisma.campaign.findFirst({ where: { organizationId, name: NURTURE }, select: { id: true } })) {
    console.info("Demo campaigns already exist – skipping campaigns data.");
    return;
  }
  console.info("→ Creating demo segments and campaigns");
  const marketing = users["marketing@demo.local"] ?? null;
  const now = new Date();
  const organization = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });

  const segment = (name: string, description: string, entity: SegmentEntity, rules: Prisma.InputJsonValue) =>
    prisma.segment.upsert({
      where: { organizationId_name: { organizationId, name } },
      update: {},
      create: { organizationId, name, description, entity, rules, createdById: marketing, createdAt: subDays(now, 35), updatedAt: subDays(now, 35) },
    });
  const customers = await segment("Customers", "Contacts who have bought from us.", "CONTACT", { match: "all", conditions: [{ field: "contact.lifecycleStage", operator: "equals", value: "CUSTOMER" }] });
  const websiteLeads = await segment("Website leads – last 90 days", "Leads that came in through the website contact form in the last 90 days.", "LEAD", {
    match: "all",
    conditions: [
      { field: "lead.source", operator: "equals", value: "Website Form" },
      { field: "lead.createdAt", operator: "within_last_days", value: 90 },
    ],
  });
  const hotLeads = await segment("Hot leads", "Leads tagged Hot by the sales team.", "LEAD", { match: "all", conditions: [{ field: "lead.tags", operator: "equals", value: "Hot" }] });

  /** Records one step the way processRecipientStep + deliverMessage do in sandbox mode. */
  async function recordSandboxEmail(
    campaign: { id: string; organizationId: string; createdById: string | null; organization: { name: string } },
    recipient: { id: string; contactId: string | null; leadId: string | null; address: string },
    step: { index: number; subject: string; body: string },
    when: Date,
    ownerId: string | null,
  ) {
    const context = await recipientMergeContext(campaign, recipient);
    const subject = renderTemplate(step.subject, context);
    const body = renderTemplate(step.body, context);
    const conversation = await prisma.conversation.upsert({
      where: { organizationId_channel_participant: { organizationId, channel: "EMAIL", participant: recipient.address } },
      update: {},
      create: { organizationId, channel: "EMAIL", participant: recipient.address, contactId: recipient.contactId, leadId: recipient.contactId ? null : recipient.leadId, subject, assigneeId: ownerId, createdAt: when },
    });
    const message = await prisma.message.create({
      data: {
        organizationId,
        conversationId: conversation.id,
        channel: "EMAIL",
        direction: "OUTBOUND",
        status: "SANDBOX",
        provider: "sandbox",
        toAddress: recipient.address,
        subject,
        body,
        idempotencyKey: `cmp:${recipient.id}:${step.index}`,
        queuedAt: when,
        campaignId: campaign.id,
        campaignRecipientId: recipient.id,
        createdAt: when,
        updatedAt: addSeconds(when, 2),
      },
    });
    if (!conversation.lastMessageAt || conversation.lastMessageAt < when) {
      await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: when, lastMessagePreview: truncate(`${subject} – ${body}`, 140) } });
    }
    await prisma.activity.create({
      data: {
        organizationId,
        type: "EMAIL",
        title: `Email: ${subject} (sandbox – not delivered)`.slice(0, 300),
        body: truncate(body, 1000),
        metadata: { messageId: message.id, status: "SANDBOX" },
        actorType: "SYSTEM",
        contactId: recipient.contactId,
        leadId: recipient.contactId ? null : recipient.leadId,
        occurredAt: when,
        createdAt: when,
      },
    });
  }

  /** Eligibility exactly as launchCampaign applies it: address → consent → suppression list. */
  async function classify(members: SegmentMember[]) {
    const suppressed = new Set((await prisma.suppressionEntry.findMany({ where: { organizationId, channel: "EMAIL" }, select: { value: true } })).map((s) => s.value));
    return members.flatMap((m) => {
      const address = m.email ? participantFor("EMAIL", m.email) : null;
      if (!address) return [];
      const reason = !m.emailOptIn ? "No marketing email consent" : suppressed.has(address) ? "Suppressed" : null;
      const ownerId = ((m.context.contact ?? m.context.lead) as { ownerId?: string | null } | undefined)?.ownerId ?? null;
      return [{ member: m, address, reason, ownerId }];
    });
  }

  // An address suppressed before the newsletter went out (the customer asked by phone).
  const customerMembers = await evaluateSegment(organizationId, "CONTACT", parseRules(customers.rules));
  const optedOut = customerMembers.find((m) => m.email && m.emailOptIn);
  if (optedOut?.email) {
    await suppressAddress(organizationId, "EMAIL", optedOut.email, "MANUAL", "Asked on a call not to receive newsletters");
    await prisma.suppressionEntry.updateMany({ where: { organizationId, channel: "EMAIL", value: participantFor("EMAIL", optedOut.email)! }, data: { createdAt: subDays(now, 40) } });
  }

  // ── 1. Completed one-time newsletter ──
  const newsletterStart = at(subDays(now, 18), 10, 30);
  const newsletterStep = {
    index: 0,
    subject: "{{contact.firstName}}, what's new at {{organization.name}} this November",
    body: [
      "Hi {{contact.firstName | there}},",
      "",
      "Thank you for being a customer. This month we added same-week installation in Pune and Bengaluru, and annual maintenance contracts now include two free filter changes.",
      "",
      "Reply to this email if you'd like {{owner.name | your account manager}} to call you.",
      "",
      "Warm regards,",
      "{{user.name | The team}}, {{organization.name}}",
    ].join("\n"),
  };
  const newsletter = await prisma.campaign.create({
    data: {
      organizationId,
      name: "November product update",
      description: "Monthly customer newsletter.",
      goal: "Keep customers informed and generate AMC renewals",
      channel: "EMAIL",
      type: "ONE_TIME",
      status: "RUNNING",
      segmentId: customers.id,
      scheduledAt: newsletterStart,
      startedAt: newsletterStart,
      trackClicks: true,
      trackOpens: true,
      conversionWindowDays: 30,
      createdById: marketing,
      createdAt: subDays(now, 21),
      steps: { create: [{ position: 0, delayMinutes: 0, subject: newsletterStep.subject, body: newsletterStep.body }] },
    },
    include: { organization: { select: { name: true } } },
  });
  const refreshedCustomers = await evaluateSegment(organizationId, "CONTACT", parseRules(customers.rules));
  for (const [i, r] of (await classify(refreshedCustomers)).entries()) {
    const when = addSeconds(newsletterStart, 20 + i * 3);
    const recipient = await prisma.campaignRecipient.create({
      data: {
        organizationId,
        campaignId: newsletter.id,
        contactId: r.member.contactId,
        leadId: r.member.leadId,
        address: r.address,
        status: r.reason ? "SKIPPED" : "COMPLETED",
        error: r.reason,
        currentStep: r.reason ? 0 : 1,
        lastSentAt: r.reason ? null : when,
        createdAt: when,
      },
    });
    if (!r.reason) await recordSandboxEmail(newsletter, recipient, newsletterStep, when, r.ownerId);
  }
  await prisma.campaign.update({ where: { id: newsletter.id }, data: { status: "COMPLETED", completedAt: addMinutes(newsletterStart, 4) } });

  // ── 2. Running drip for website leads ──
  const dripStart = at(subDays(now, 4), 11);
  const dripSteps = [
    {
      index: 0,
      delayMinutes: 0,
      subject: "Thanks for contacting {{organization.name}}, {{contact.firstName}}",
      body: "Hi {{contact.firstName | there}},\n\nThanks for your enquiry on our website. {{owner.name | Our team}} will get in touch shortly. Meanwhile, here is how our site survey works: we visit, measure and send a written quote within two working days.\n\nRegards,\n{{organization.name}}",
    },
    {
      index: 1,
      delayMinutes: 2 * 1440,
      subject: "How {{organization.name}} customers cut maintenance costs",
      body: "Hi {{contact.firstName | there}},\n\nMost of our customers choose an annual maintenance contract: scheduled servicing, priority call-outs and no surprise bills.\n\nWould you like a quote? Just reply to this email.\n\n{{organization.name}}",
    },
    {
      index: 2,
      delayMinutes: 3 * 1440,
      subject: "Shall we book your free site survey, {{contact.firstName}}?",
      body: "Hi {{contact.firstName | there}},\n\nOur engineers have slots next week for a free site survey. Reply with a day that suits you and we will confirm the time.\n\n{{organization.name}}",
    },
  ];
  const drip = await prisma.campaign.create({
    data: {
      organizationId,
      name: NURTURE,
      description: "Three emails over five days for new website enquiries.",
      goal: "Book site surveys with new website leads",
      channel: "EMAIL",
      type: "DRIP",
      status: "RUNNING",
      segmentId: websiteLeads.id,
      scheduledAt: dripStart,
      startedAt: dripStart,
      trackClicks: true,
      trackOpens: false,
      conversionWindowDays: 45,
      createdById: marketing,
      createdAt: subDays(now, 6),
      steps: { create: dripSteps.map((s) => ({ position: s.index, delayMinutes: s.delayMinutes, subject: s.subject, body: s.body })) },
    },
    include: { organization: { select: { name: true } } },
  });
  const leadMembers = await evaluateSegment(organizationId, "LEAD", parseRules(websiteLeads.rules));
  let stopped = false;
  for (const [i, r] of (await classify(leadMembers)).entries()) {
    const first = addSeconds(dripStart, 15 + i * 3);
    if (r.reason) {
      await prisma.campaignRecipient.create({ data: { organizationId, campaignId: drip.id, leadId: r.member.leadId, contactId: r.member.contactId, address: r.address, status: "SKIPPED", error: r.reason, createdAt: first } });
      continue;
    }
    if (!stopped) {
      // Asked to stop after the first email: suppressing the address ends the enrolment (status EXITED).
      stopped = true;
      const recipient = await prisma.campaignRecipient.create({
        data: { organizationId, campaignId: drip.id, leadId: r.member.leadId, contactId: r.member.contactId, address: r.address, status: "ACTIVE", currentStep: 1, lastSentAt: first, nextRunAt: addDays(first, 2), createdAt: first },
      });
      await recordSandboxEmail(drip, recipient, dripSteps[0]!, first, r.ownerId);
      await suppressAddress(organizationId, "EMAIL", r.address, "MANUAL", "Asked to stop marketing emails during a sales call");
      await prisma.suppressionEntry.updateMany({ where: { organizationId, channel: "EMAIL", value: r.address }, data: { createdAt: addDays(first, 1) } });
      continue;
    }
    const second = addMinutes(first, dripSteps[1]!.delayMinutes);
    const recipient = await prisma.campaignRecipient.create({
      data: {
        organizationId,
        campaignId: drip.id,
        leadId: r.member.leadId,
        contactId: r.member.contactId,
        address: r.address,
        status: "ACTIVE",
        currentStep: 2,
        lastSentAt: second,
        nextRunAt: addMinutes(second, dripSteps[2]!.delayMinutes),
        createdAt: first,
      },
    });
    await recordSandboxEmail(drip, recipient, dripSteps[0]!, first, r.ownerId);
    await recordSandboxEmail(drip, recipient, dripSteps[1]!, second, r.ownerId);
  }

  // ── 3. Draft ──
  await prisma.campaign.create({
    data: {
      organizationId,
      name: "Year-end AMC offer",
      description: "Draft – waiting for pricing sign-off.",
      goal: "Close 15 AMC deals before 31 December",
      channel: "EMAIL",
      type: "ONE_TIME",
      status: "DRAFT",
      segmentId: hotLeads.id,
      trackClicks: true,
      trackOpens: false,
      conversionWindowDays: 30,
      createdById: marketing,
      createdAt: subDays(now, 2),
      steps: {
        create: [
          {
            position: 0,
            delayMinutes: 0,
            subject: "{{contact.firstName}}, 10% off annual maintenance until 31 December",
            body: "Hi {{contact.firstName | there}},\n\nSign an annual maintenance contract before 31 December and get 10% off the first year.\n\n{{owner.name | Our team}} can share a quote today – just reply to this email.\n\n{{organization.name}}",
          },
        ],
      },
    },
  });
  console.info(`✓ Demo campaigns ready for ${organization.name} (sandbox mode – nothing was delivered).`);
}

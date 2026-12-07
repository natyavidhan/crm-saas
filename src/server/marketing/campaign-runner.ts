import type { Campaign, CampaignStep, Channel, DomainEvent } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { enqueue, jobId } from "@/server/queue/queues";
import { evaluateSegment, parseRules, type SegmentMember } from "@/server/marketing/segments";
import { participantFor, queueMessage, RecipientMissingError, scheduleDelivery } from "@/server/messaging/outbound";
import { renderTemplate } from "@/server/automation/template";
import { randomToken, signPayload } from "@/server/security/crypto";
import { appUrl } from "@/server/env";
import { publishRealtime } from "@/server/realtime/publish";
import { fullName } from "@/lib/utils-shared";

/**
 * Background campaign execution (runs in the worker):
 * - launch: expand the segment, apply consent/suppression, create recipients, send step 1
 * - recipient-step: send the next drip step for one recipient and schedule the following one
 */

/** BullMQ job ids for campaign jobs (shared with the campaign service for pause/resume/cancel). */
export const launchJobId = (campaignId: string) => jobId("cmp-launch", campaignId);
export const recipientJobId = (recipientId: string, step: number) => jobId("cr", recipientId, step);

async function stepContent(campaign: Campaign & { steps: CampaignStep[] }, stepIndex: number) {
  const step = campaign.steps[stepIndex];
  if (!step) return null;
  const tpl = step.templateId ? await prisma.messageTemplate.findUnique({ where: { id: step.templateId } }) : null;
  return { step, template: tpl, subject: step.subject ?? tpl?.subject ?? "", body: step.body || tpl?.body || "", bodyHtml: step.bodyHtml ?? tpl?.bodyHtml ?? null };
}

/**
 * Merge-tag context for one recipient, built the same way for every step (launch and later drip
 * steps): `contact` and `lead` both point at the recipient's record (so templates written for either
 * work, including `companyName`), plus the record owner, the campaign creator (`user`) and the
 * organisation. Keep in sync with CAMPAIGN_MERGE_ROOTS (src/components/campaigns/campaign-logic.ts).
 */
export async function recipientMergeContext(
  campaign: { organizationId: string; createdById: string | null; organization: { name: string } },
  recipient: { contactId: string | null; leadId: string | null },
): Promise<Record<string, unknown>> {
  const owner = { select: { name: true, email: true } } as const;
  const [contact, lead, sender] = await Promise.all([
    recipient.contactId ? prisma.contact.findFirst({ where: { id: recipient.contactId, organizationId: campaign.organizationId }, include: { company: true, owner } }) : null,
    recipient.leadId ? prisma.lead.findFirst({ where: { id: recipient.leadId, organizationId: campaign.organizationId }, include: { owner, stage: { select: { name: true } }, source: { select: { name: true } } } }) : null,
    campaign.createdById ? prisma.user.findUnique({ where: { id: campaign.createdById }, select: { name: true, email: true } }) : null,
  ]);
  const record: Record<string, unknown> = contact
    ? { ...contact, companyName: contact.company?.name ?? null, fullName: fullName(contact.firstName, contact.lastName) }
    : lead
      ? { ...lead, stage: lead.stage.name, source: lead.source?.name ?? null, fullName: fullName(lead.firstName, lead.lastName) }
      : {};
  return {
    contact: record,
    lead: record,
    company: contact?.company ?? (lead?.companyName ? { name: lead.companyName } : null),
    owner: contact?.owner ?? lead?.owner ?? null,
    user: sender,
    organization: campaign.organization,
  };
}

async function sendStep(campaign: Campaign & { steps: CampaignStep[] }, recipientId: string, stepIndex: number, context: Record<string, unknown>) {
  const content = await stepContent(campaign, stepIndex);
  if (!content) return null;
  const recipient = await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipientId } });
  const params = (content.template?.variables ?? []).map((v) => renderTemplate(`{{${v}}}`, context) || "-");
  const body =
    campaign.channel === "WHATSAPP" && content.template?.whatsappTemplateName
      ? content.template.body.replace(/\{\{(\d+)\}\}/g, (_m, i: string) => params[Number(i) - 1] ?? "")
      : renderTemplate(content.body, context);
  return queueMessage(campaign.organizationId, {
    channel: campaign.channel,
    to: recipient.address,
    contactId: recipient.contactId,
    leadId: recipient.leadId,
    subject: campaign.channel === "EMAIL" ? renderTemplate(content.subject, context) : null,
    body,
    bodyHtml: content.bodyHtml ? renderTemplate(content.bodyHtml, context, { html: true }) : null,
    templateId: content.template?.id ?? null,
    templateParams: params,
    purpose: "marketing",
    idempotencyKey: `cmp:${recipientId}:${stepIndex}`,
    campaignId: campaign.id,
    campaignRecipientId: recipientId,
  });
}

function eligible(channel: Channel, m: SegmentMember): { address: string | null; reason?: string } {
  const raw = channel === "EMAIL" ? m.email : m.phone;
  const address = raw ? participantFor(channel, raw) : null;
  if (!address) return { address: null, reason: channel === "EMAIL" ? "No email address" : "No phone number" };
  if (channel === "EMAIL" && !m.emailOptIn) return { address, reason: "No marketing email consent" };
  if (channel === "WHATSAPP" && !m.whatsappOptIn) return { address, reason: "No WhatsApp opt-in" };
  return { address };
}

export async function launchCampaign(campaignId: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { steps: { orderBy: { position: "asc" } }, segment: true, organization: { select: { name: true, status: true } } } });
  if (!campaign || !["SCHEDULED", "RUNNING"].includes(campaign.status)) return { skipped: true };
  if (campaign.organization.status !== "ACTIVE") return { skipped: true };
  if (!campaign.segment) {
    await prisma.campaign.updateMany({ where: { id: campaignId, status: { in: ["SCHEDULED", "RUNNING"] } }, data: { status: "CANCELLED" } });
    return { error: "No segment" };
  }
  // Guarded transition: a pause, cancel or unschedule that landed after the read above wins.
  const started = await prisma.campaign.updateMany({
    where: { id: campaignId, status: { in: ["SCHEDULED", "RUNNING"] } },
    data: { status: "RUNNING", startedAt: campaign.startedAt ?? new Date() },
  });
  if (!started.count) return { skipped: true };
  const members = await evaluateSegment(campaign.organizationId, campaign.segment.entity, parseRules(campaign.segment.rules));
  const suppressed = new Set(
    (await prisma.suppressionEntry.findMany({ where: { organizationId: campaign.organizationId, channel: campaign.channel }, select: { value: true } })).map((s) => s.value),
  );
  let queued = 0;
  let skipped = 0;
  const firstDelay = campaign.steps[0]?.delayMinutes ?? 0;
  for (const [index, m] of members.entries()) {
    if (index > 0 && index % 25 === 0) {
      // Stop expanding the audience as soon as the campaign is cancelled.
      const current = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { status: true } });
      if (!current || current.status === "CANCELLED") break;
    }
    const { address, reason } = eligible(campaign.channel, m);
    if (!address) {
      skipped++;
      continue;
    }
    const skipReason = reason ?? (suppressed.has(address) ? "Suppressed" : undefined);
    const recipient = await prisma.campaignRecipient.upsert({
      where: { campaignId_address: { campaignId, address } },
      update: {},
      create: {
        organizationId: campaign.organizationId,
        campaignId,
        contactId: m.contactId,
        leadId: m.leadId,
        address,
        status: skipReason ? "SKIPPED" : campaign.type === "DRIP" ? "ACTIVE" : "PENDING",
        error: skipReason ?? null,
        nextRunAt: skipReason ? null : new Date(Date.now() + firstDelay * 60_000),
      },
    });
    if (skipReason || recipient.status === "SKIPPED" || recipient.currentStep > 0) {
      skipped++;
      continue;
    }
    if (campaign.type === "DRIP" && firstDelay > 0) {
      await enqueue("campaigns", "recipient-step", { kind: "recipient-step", campaignId, recipientId: recipient.id }, { delay: firstDelay * 60_000, jobId: recipientJobId(recipient.id, 0) });
    } else {
      await processRecipientStep(recipient.id);
    }
    queued++;
  }
  // One-time campaigns complete once every message has left the delivery queue (see completeCampaignIfDone).
  if (campaign.type === "ONE_TIME") await completeCampaignIfDone(campaignId);
  await publishRealtime(campaign.organizationId, { type: "campaign.launched", paths: ["/campaigns"] });
  return { queued, skipped, audience: members.length };
}

/** Sends the current step for one recipient and schedules the next one (drip). Idempotent per step. */
export async function processRecipientStep(recipientId: string, prebuiltContext?: Record<string, unknown>) {
  const recipient = await prisma.campaignRecipient.findUnique({ where: { id: recipientId } });
  if (!recipient || !["PENDING", "ACTIVE"].includes(recipient.status)) return { skipped: true };
  const campaign = await prisma.campaign.findUnique({ where: { id: recipient.campaignId }, include: { steps: { orderBy: { position: "asc" } }, organization: { select: { name: true } } } });
  if (!campaign) return { skipped: true };
  if (campaign.status === "CANCELLED") {
    // Close the enrolment so a cancelled campaign never reports recipients as still pending.
    await prisma.campaignRecipient.updateMany({ where: { id: recipientId, status: { in: ["PENDING", "ACTIVE"] } }, data: { status: "EXITED", error: "Campaign cancelled", nextRunAt: null } });
    return { skipped: true };
  }
  if (campaign.status === "PAUSED") return { paused: true }; // resumed jobs are re-queued on resume
  if (recipient.repliedAt && campaign.type === "DRIP") {
    await prisma.campaignRecipient.update({ where: { id: recipientId }, data: { status: "EXITED", error: "Replied – removed from sequence" } });
    return { exited: true };
  }
  const context = prebuiltContext ?? (await recipientMergeContext(campaign, recipient));
  const index = recipient.currentStep;
  try {
    const msg = await sendStep(campaign, recipientId, index, context);
    if (msg?.status === "BLOCKED") {
      await prisma.campaignRecipient.update({ where: { id: recipientId }, data: { status: "SKIPPED", error: msg.error } });
      return { blocked: true };
    }
    // queueMessage is idempotent per step; when a retried job finds the message already created
    // (e.g. Redis was unavailable the first time) make sure its delivery job exists. De-duplicated by job id.
    if (msg?.status === "QUEUED" && !msg.scheduledAt) await scheduleDelivery(msg);
  } catch (e) {
    if (e instanceof RecipientMissingError) {
      await prisma.campaignRecipient.update({ where: { id: recipientId }, data: { status: "SKIPPED", error: e.message } });
      return { skipped: true };
    }
    throw e;
  }
  const nextIndex = index + 1;
  const next = campaign.steps[nextIndex];
  if (next) {
    const nextRunAt = new Date(Date.now() + next.delayMinutes * 60_000);
    await prisma.campaignRecipient.update({ where: { id: recipientId }, data: { currentStep: nextIndex, nextRunAt, status: "ACTIVE" } });
    await enqueue("campaigns", "recipient-step", { kind: "recipient-step", campaignId: campaign.id, recipientId }, { delay: next.delayMinutes * 60_000, jobId: recipientJobId(recipientId, nextIndex) });
  } else {
    await prisma.campaignRecipient.update({ where: { id: recipientId }, data: { currentStep: nextIndex, nextRunAt: null, status: "COMPLETED" } });
  }
  return { sentStep: index };
}

/**
 * Marks a running one-time campaign completed once every recipient has been processed and none of
 * its messages is still waiting in the delivery queue (so it can be paused or cancelled while
 * delivery is in progress). Drip campaigns keep running so automations can enrol new contacts.
 */
export async function completeCampaignIfDone(campaignId: string) {
  const [open, undelivered] = await Promise.all([
    prisma.campaignRecipient.count({ where: { campaignId, status: { in: ["PENDING", "ACTIVE"] } } }),
    prisma.message.count({ where: { campaignId, direction: "OUTBOUND", status: { in: ["QUEUED", "SENDING", "SCHEDULED"] } } }),
  ]);
  if (open || undelivered) return false;
  const done = await prisma.campaign.updateMany({ where: { id: campaignId, type: "ONE_TIME", status: "RUNNING" }, data: { status: "COMPLETED", completedAt: new Date() } });
  if (done.count) {
    const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { organizationId: true } });
    if (c) await publishRealtime(c.organizationId, { type: "campaign.completed", paths: ["/campaigns"] });
  }
  return done.count > 0;
}

/**
 * Runs every minute in the worker: launches scheduled campaigns that are due, completes one-time
 * campaigns whose delivery finished and re-queues drip recipients whose jobs were lost.
 */
export async function scheduleDueCampaigns() {
  const due = await prisma.campaign.findMany({ where: { status: "SCHEDULED", scheduledAt: { lte: new Date() } }, select: { id: true } });
  for (const c of due) await enqueue("campaigns", "launch", { kind: "launch", campaignId: c.id }, { jobId: launchJobId(c.id) });
  const sending = await prisma.campaign.findMany({ where: { status: "RUNNING", type: "ONE_TIME" }, select: { id: true }, take: 200 });
  let completed = 0;
  for (const c of sending) if (await completeCampaignIfDone(c.id)) completed++;
  const stale = await prisma.campaignRecipient.findMany({
    where: { status: "ACTIVE", nextRunAt: { lte: new Date(Date.now() - 10 * 60_000) }, campaign: { status: "RUNNING" } },
    select: { id: true, campaignId: true, currentStep: true },
    take: 500,
  });
  for (const r of stale) await enqueue("campaigns", "recipient-step", { kind: "recipient-step", campaignId: r.campaignId, recipientId: r.id }, { jobId: jobId("cr", r.id, r.currentStep, "sweep") });
  return { launched: due.length, completed, requeued: stale.length };
}

// ───────────────────────────── Tracking ─────────────────────────────

/** Rewrites links for click tracking and appends an open pixel (if enabled) for campaign emails. */
export async function decorateCampaignHtml(message: { id: string; organizationId: string; campaignId: string | null; campaignRecipientId: string | null }, html: string) {
  if (!message.campaignId) return html;
  const campaign = await prisma.campaign.findUnique({ where: { id: message.campaignId }, select: { trackClicks: true, trackOpens: true } });
  if (!campaign) return html;
  let out = html;
  if (campaign.trackClicks) {
    const links: { token: string; url: string }[] = [];
    out = out.replace(/href="(https?:\/\/[^"]+)"/g, (match, url: string) => {
      if (url.includes("/u/")) return match; // keep unsubscribe links direct
      const token = randomToken(12);
      links.push({ token, url: url.replace(/&amp;/g, "&") });
      return `href="${appUrl(`/r/${token}`)}"`;
    });
    if (links.length) {
      await prisma.trackedLink.createMany({
        data: links.map((l) => ({ organizationId: message.organizationId, token: l.token, url: l.url, messageId: message.id, campaignId: message.campaignId, campaignRecipientId: message.campaignRecipientId })),
      });
    }
  }
  if (campaign.trackOpens) {
    const pixel = `<img src="${appUrl(`/api/t/o/${encodeURIComponent(signPayload(message.id))}`)}" width="1" height="1" alt="" style="display:none">`;
    out = out.includes("</body>") ? out.replace("</body>", `${pixel}</body>`) : `${out}${pixel}`;
  }
  return out;
}

/** Marks recipients converted when their lead converts / contact becomes a customer / deal is won. */
export async function attributeConversions(event: DomainEvent) {
  if (!["lead.converted", "customer.created", "deal.won"].includes(event.type)) return;
  const p = (event.payload as Record<string, string | null>) ?? {};
  const or = [p.contactId ? { contactId: p.contactId } : null, p.leadId ? { leadId: p.leadId } : null].filter(Boolean) as object[];
  if (event.type === "deal.won" && p.dealId) {
    const deal = await prisma.deal.findUnique({ where: { id: p.dealId }, select: { contactId: true, leadId: true } });
    if (deal?.contactId) or.push({ contactId: deal.contactId });
    if (deal?.leadId) or.push({ leadId: deal.leadId });
  }
  if (!or.length) return;
  const recipients = await prisma.campaignRecipient.findMany({
    // Only recipients that were actually sent a message (sentAt is never set in sandbox mode):
    // an undelivered sandbox message cannot have caused a conversion.
    where: { organizationId: event.organizationId, OR: or, convertedAt: null, lastSentAt: { not: null }, messages: { some: { sentAt: { not: null } } } },
    include: { campaign: { select: { conversionWindowDays: true } } },
  });
  for (const r of recipients) {
    if (r.lastSentAt && event.createdAt.getTime() - r.lastSentAt.getTime() <= r.campaign.conversionWindowDays * 86_400_000) {
      await prisma.campaignRecipient.update({ where: { id: r.id }, data: { convertedAt: event.createdAt } });
    }
  }
}

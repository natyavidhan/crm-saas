import type { Channel, Message, MessageStatus, Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { systemContext, type Ctx } from "@/server/context";
import { AppError, IntegrationError, ValidationError } from "@/server/errors";
import { appUrl, getEnv } from "@/server/env";
import { enqueue, jobId } from "@/server/queue/queues";
import { recordEvent, dispatchEvents } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { publishRealtime } from "@/server/realtime/publish";
import { rateLimit } from "@/server/security/rate-limit";
import { signPayload, verifySignedPayload } from "@/server/security/crypto";
import { logIntegration } from "@/server/integrations/log";
import { sendEmail, sendWhatsApp, type SendResult } from "@/server/messaging/providers";
import { escapeHtml, textToHtml } from "@/server/automation/template";
import { normalizeEmail, normalizePhone, truncate } from "@/lib/utils-shared";
import { getConnectedCredentials } from "@/server/integrations/credentials";
import { whatsappPlaceholderCount } from "@/lib/merge-tags";

export class RecipientMissingError extends AppError {
  constructor(message: string) {
    super(message, "RECIPIENT_MISSING", 422);
  }
}

/** Raised by the worker when the per-organisation outbound rate limit is hit. */
export class OutboundRateLimited extends Error {
  constructor(public readonly retryAfterSeconds: number) {
    super(`Outbound rate limit reached; retry in ${retryAfterSeconds}s`);
  }
}

export interface QueueMessageInput {
  channel: Channel;
  to?: string | null;
  leadId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  subject?: string | null;
  body: string;
  bodyHtml?: string | null;
  templateId?: string | null;
  templateParams?: string[];
  /** transactional: service messages; marketing: requires consent; conversation: replies in an open thread. */
  purpose: "transactional" | "marketing" | "conversation";
  scheduledAt?: Date | null;
  idempotencyKey?: string | null;
  sentById?: string | null;
  workflowExecutionId?: string | null;
  campaignId?: string | null;
  campaignRecipientId?: string | null;
  isAiGenerated?: boolean;
  requireApproval?: boolean;
  inReplyTo?: string | null;
}

export function participantFor(channel: Channel, address: string): string | null {
  return channel === "EMAIL" ? normalizeEmail(address) : normalizePhone(address);
}

export function unsubscribeUrl(organizationId: string, channel: Channel, address: string) {
  const token = signPayload(JSON.stringify({ o: organizationId, c: channel, a: address }));
  return appUrl(`/u/${token}`);
}

export function parseUnsubscribeToken(token: string): { organizationId: string; channel: Channel; address: string } | null {
  const raw = verifySignedPayload(token);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as { o: string; c: Channel; a: string };
    return { organizationId: p.o, channel: p.c, address: p.a };
  } catch {
    return null;
  }
}

/**
 * Creates an outbound message (and conversation) after compliance checks, then queues it for the
 * worker. Idempotent on `idempotencyKey`. Returns the message, which may be BLOCKED with a reason.
 */
export async function queueMessage(organizationId: string, input: QueueMessageInput): Promise<Message> {
  if (input.idempotencyKey) {
    const existing = await prisma.message.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return existing;
  }
  const [lead, contact, conversation] = await Promise.all([
    input.leadId ? prisma.lead.findFirst({ where: { id: input.leadId, organizationId } }) : null,
    input.contactId ? prisma.contact.findFirst({ where: { id: input.contactId, organizationId } }) : null,
    input.conversationId ? prisma.conversation.findFirst({ where: { id: input.conversationId, organizationId } }) : null,
  ]);
  if (input.conversationId && !conversation) throw new ValidationError("Conversation not found.");
  const rawAddress =
    input.to ??
    conversation?.participant ??
    (input.channel === "EMAIL" ? (contact?.email ?? lead?.email) : (contact?.phone ?? lead?.phone)) ??
    null;
  if (!rawAddress) {
    throw new RecipientMissingError(input.channel === "EMAIL" ? "The record has no email address." : "The record has no phone number for WhatsApp.");
  }
  const participant = participantFor(input.channel, rawAddress);
  if (!participant) throw new RecipientMissingError(`"${rawAddress}" is not a valid ${input.channel === "EMAIL" ? "email address" : "phone number"}.`);

  const template = input.templateId ? await prisma.messageTemplate.findFirst({ where: { id: input.templateId, organizationId } }) : null;
  if (input.templateId && !template) throw new ValidationError("Template not found.");

  const convo =
    conversation ??
    (await prisma.conversation.upsert({
      where: { organizationId_channel_participant: { organizationId, channel: input.channel, participant } },
      update: {
        ...(contact ? { contactId: contact.id } : {}),
        ...(lead && !contact ? { leadId: lead.id } : {}),
      },
      create: {
        organizationId,
        channel: input.channel,
        participant,
        contactId: contact?.id ?? null,
        leadId: lead?.id ?? null,
        subject: input.channel === "EMAIL" ? (input.subject ?? null) : null,
        assigneeId: contact?.ownerId ?? lead?.ownerId ?? input.sentById ?? null,
      },
    }));

  // ── Compliance checks ──
  let blockedReason: string | null = null;
  const suppressed = await prisma.suppressionEntry.findUnique({
    where: { organizationId_channel_value: { organizationId, channel: input.channel, value: participant } },
  });
  if (suppressed) blockedReason = `Recipient is on the suppression list (${suppressed.reason.toLowerCase()}).`;
  const optedInEmail = contact?.emailOptIn ?? lead?.emailOptIn ?? false;
  const optedInWhatsApp = contact?.whatsappOptIn ?? lead?.whatsappOptIn ?? false;
  if (!blockedReason && input.channel === "EMAIL" && input.purpose === "marketing" && !optedInEmail) {
    blockedReason = "No marketing email consent recorded for this recipient.";
  }
  if (!blockedReason && input.channel === "WHATSAPP") {
    const inWindow = convo.lastInboundAt && convo.lastInboundAt.getTime() > Date.now() - 24 * 3600_000;
    if (!inWindow) {
      if (!template?.whatsappTemplateName) blockedReason = "Outside the 24-hour customer service window: an approved WhatsApp template is required.";
      else if (!optedInWhatsApp) blockedReason = "No WhatsApp opt-in recorded for this recipient.";
    }
    if (!blockedReason && template?.whatsappTemplateName && template.whatsappStatus !== "APPROVED") {
      const live = await getConnectedCredentials(organizationId, "WHATSAPP");
      if (live) blockedReason = `WhatsApp template "${template.whatsappTemplateName}" is not approved by Meta yet.`;
    }
    if (!blockedReason && template?.whatsappTemplateName && template.variables.length < whatsappPlaceholderCount(template.body)) {
      blockedReason = `WhatsApp template "${template.whatsappTemplateName}" has placeholders that are not mapped to CRM fields (Settings → Message templates).`;
    }
  }

  const status: MessageStatus = blockedReason
    ? "BLOCKED"
    : input.requireApproval
      ? "PENDING_APPROVAL"
      : input.scheduledAt && input.scheduledAt.getTime() > Date.now() + 5000
        ? "SCHEDULED"
        : "QUEUED";

  const message = await prisma.message.create({
    data: {
      organizationId,
      conversationId: convo.id,
      channel: input.channel,
      direction: "OUTBOUND",
      status,
      toAddress: participant,
      subject: input.channel === "EMAIL" ? (input.subject ?? template?.subject ?? null) : null,
      body: input.body,
      bodyHtml: input.bodyHtml ?? null,
      templateId: template?.id ?? null,
      templateParams: input.templateParams ? (input.templateParams as Prisma.InputJsonValue) : undefined,
      error: blockedReason,
      idempotencyKey: input.idempotencyKey ?? null,
      scheduledAt: input.scheduledAt ?? null,
      queuedAt: status === "QUEUED" ? new Date() : null,
      sentById: input.sentById ?? null,
      isAiGenerated: input.isAiGenerated ?? false,
      campaignId: input.campaignId ?? null,
      campaignRecipientId: input.campaignRecipientId ?? null,
      workflowExecutionId: input.workflowExecutionId ?? null,
      inReplyTo: input.inReplyTo ?? null,
    },
  });
  if (status === "QUEUED" || status === "SCHEDULED") await scheduleDelivery(message);
  await publishRealtime(organizationId, { type: "message.queued", paths: ["/inbox"] });
  return message;
}

export async function scheduleDelivery(message: Pick<Message, "id" | "scheduledAt">) {
  const delay = message.scheduledAt ? Math.max(0, message.scheduledAt.getTime() - Date.now()) : 0;
  await enqueue("messages", "deliver", { messageId: message.id }, { delay, jobId: jobId("msg", message.id, message.scheduledAt?.getTime() ?? 0), attempts: 6, backoff: { type: "exponential", delay: 10_000 } });
}

function buildEmail(orgName: string, organizationId: string, message: Message) {
  const unsub = unsubscribeUrl(organizationId, "EMAIL", message.toAddress!);
  const bodyHtml = message.bodyHtml ?? textToHtml(message.body);
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.6;color:#18181b">${bodyHtml}<hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0 12px"><p style="font-size:12px;color:#71717a">Sent by ${escapeHtml(orgName)} · <a href="${unsub}" style="color:#71717a">Unsubscribe</a></p></body></html>`;
  const text = `${message.body}\n\n—\nSent by ${orgName}. Unsubscribe: ${unsub}`;
  return {
    html,
    text,
    headers: { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click", "X-CRM-Message-Id": message.id },
  };
}

/**
 * Worker entry point: sends one queued message. Safe to call repeatedly (status-guarded).
 * Throws OutboundRateLimited (re-delay) or IntegrationError (retry when retryable).
 */
export async function deliverMessage(messageId: string, opts: { finalAttempt?: boolean } = {}): Promise<MessageStatus> {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: true, template: true, organization: { select: { name: true, status: true } } },
  });
  if (!message) return "CANCELLED";
  if (message.status !== "QUEUED" && message.status !== "SCHEDULED" && message.status !== "SENDING") return message.status;
  if (message.scheduledAt && message.scheduledAt.getTime() > Date.now() + 5000) return message.status; // stale job after reschedule
  const organizationId = message.organizationId;
  if (message.organization.status !== "ACTIVE") {
    await prisma.message.update({ where: { id: messageId }, data: { status: "CANCELLED", error: "Organisation suspended" } });
    return "CANCELLED";
  }
  const suppressed = await prisma.suppressionEntry.findUnique({
    where: { organizationId_channel_value: { organizationId, channel: message.channel, value: message.toAddress! } },
  });
  if (suppressed) {
    await prisma.message.update({ where: { id: messageId }, data: { status: "BLOCKED", error: `Recipient suppressed (${suppressed.reason.toLowerCase()})` } });
    return "BLOCKED";
  }
  const limit = await rateLimit(`out:${organizationId}:${message.channel}`, getEnv().OUTBOUND_MESSAGES_PER_MINUTE, 60);
  if (!limit.allowed) throw new OutboundRateLimited(limit.retryAfterSeconds);

  await prisma.message.update({ where: { id: messageId }, data: { status: "SENDING", attempts: { increment: 1 } } });
  const started = Date.now();
  let result: SendResult;
  try {
    if (message.channel === "EMAIL") {
      const email = buildEmail(message.organization.name, organizationId, message);
      const { decorateCampaignHtml } = await import("@/server/marketing/campaign-runner");
      result = await sendEmail(organizationId, {
        to: message.toAddress!,
        subject: message.subject ?? "(no subject)",
        text: email.text,
        html: await decorateCampaignHtml(message, email.html),
        headers: email.headers,
        inReplyTo: message.inReplyTo,
      });
    } else {
      const tpl = message.template;
      const params = (message.templateParams as string[] | null) ?? [];
      result = await sendWhatsApp(
        organizationId,
        tpl?.whatsappTemplateName
          ? { kind: "template", to: message.toAddress!, name: tpl.whatsappTemplateName, language: tpl.whatsappLanguage ?? "en", bodyParams: params }
          : { kind: "text", to: message.toAddress!, body: message.body },
      );
    }
  } catch (error) {
    const retryable = error instanceof IntegrationError ? error.retryable : true;
    const msg = (error as Error).message;
    await logIntegration(organizationId, {
      provider: message.channel === "EMAIL" ? "EMAIL" : "WHATSAPP",
      direction: "OUTBOUND",
      event: "message.send",
      status: "ERROR",
      message: msg,
      durationMs: Date.now() - started,
      details: { messageId },
    });
    if (retryable && !opts.finalAttempt) {
      await prisma.message.update({ where: { id: messageId }, data: { status: "QUEUED", error: msg.slice(0, 1000) } });
      throw error;
    }
    await finalizeFailure(message, msg);
    return "FAILED";
  }

  const live = result.mode === "live";
  const providerMessageId = result.mode === "live" ? result.providerMessageId : null;
  const now = new Date();
  const updated = await prisma.message.update({
    where: { id: messageId },
    data: {
      status: live ? "SENT" : "SANDBOX",
      provider: live ? result.provider : "sandbox",
      providerMessageId,
      sentAt: live ? now : null,
      error: null,
    },
  });
  await prisma.conversation.update({
    where: { id: message.conversationId },
    data: { lastMessageAt: now, lastMessagePreview: truncate(message.subject ? `${message.subject} – ${message.body}` : message.body, 140), status: "OPEN" },
  });
  if (live) {
    await logIntegration(organizationId, {
      provider: message.channel === "EMAIL" ? (result.provider === "resend" ? "RESEND" : "SMTP") : "WHATSAPP",
      direction: "OUTBOUND",
      event: "message.sent",
      status: "SUCCESS",
      durationMs: Date.now() - started,
      details: { messageId, providerMessageId },
    });
  }
  // Timeline + events
  const ctx: Ctx = message.sentById
    ? { ...systemContext(organizationId), userId: message.sentById, actorType: "USER" }
    : systemContext(organizationId, { actorType: message.workflowExecutionId ? "WORKFLOW" : "SYSTEM" });
  const what = message.channel === "EMAIL" ? `Email${message.subject ? `: ${message.subject}` : ""}` : "WhatsApp message";
  const tdb = tenantDb(organizationId);
  await logActivity(tdb, ctx, {
    type: message.channel === "EMAIL" ? "EMAIL" : "WHATSAPP",
    title: live ? `${what} sent` : `${what} (sandbox – not delivered)`,
    body: truncate(message.body, 1000),
    metadata: { messageId, status: updated.status },
    contactId: message.conversation.contactId,
    leadId: message.conversation.contactId ? null : message.conversation.leadId,
  });
  const eventId = await recordEvent(tdb, ctx, {
    type: "message.sent",
    entityType: "message",
    entityId: messageId,
    payload: { messageId, channel: message.channel, status: updated.status, contactId: message.conversation.contactId, leadId: message.conversation.leadId, campaignId: message.campaignId },
  });
  await dispatchEvents(organizationId, [eventId], ["message.sent"]);
  if (message.campaignRecipientId) {
    await prisma.campaignRecipient.update({ where: { id: message.campaignRecipientId }, data: { lastSentAt: now } }).catch(() => undefined);
  }
  return updated.status;
}

async function finalizeFailure(message: Message & { conversation: { contactId: string | null; leadId: string | null } }, error: string) {
  await prisma.message.update({ where: { id: message.id }, data: { status: "FAILED", error: error.slice(0, 1000), failedAt: new Date() } });
  const ctx = systemContext(message.organizationId);
  const id = await recordEvent(tenantDb(message.organizationId), ctx, {
    type: "message.failed",
    entityType: "message",
    entityId: message.id,
    payload: { messageId: message.id, channel: message.channel, error, contactId: message.conversation.contactId, leadId: message.conversation.leadId },
  });
  await dispatchEvents(message.organizationId, [id], ["message.failed"]);
}

export async function markFinalFailure(messageId: string, error: string) {
  const message = await prisma.message.findUnique({ where: { id: messageId }, include: { conversation: true } });
  if (!message || (message.status !== "QUEUED" && message.status !== "SENDING")) return;
  await finalizeFailure(message, error);
}

/** Adds an address to the suppression list and clears consent flags on matching records. */
export async function suppressAddress(organizationId: string, channel: Channel, address: string, reason: "UNSUBSCRIBED" | "BOUNCED" | "COMPLAINED" | "MANUAL" | "INVALID", note?: string) {
  const value = participantFor(channel, address);
  if (!value) return;
  await prisma.suppressionEntry.upsert({
    where: { organizationId_channel_value: { organizationId, channel, value } },
    update: { reason, note },
    create: { organizationId, channel, value, reason, note },
  });
  const field = channel === "EMAIL" ? "emailNormalized" : "phoneNormalized";
  const flag = channel === "EMAIL" ? { emailOptIn: false } : { whatsappOptIn: false };
  await prisma.contact.updateMany({ where: { organizationId, [field]: value }, data: flag });
  await prisma.lead.updateMany({ where: { organizationId, [field]: value }, data: flag });
  await prisma.campaignRecipient.updateMany({
    where: { organizationId, address: value, status: { in: ["PENDING", "ACTIVE"] } },
    data: reason === "UNSUBSCRIBED" ? { status: "UNSUBSCRIBED", unsubscribedAt: new Date() } : { status: "EXITED", bouncedAt: reason === "BOUNCED" ? new Date() : undefined },
  });
}

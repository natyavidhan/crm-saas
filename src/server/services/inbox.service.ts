import { z } from "zod";
import type { Channel, Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { authorize, can, ownershipFilter, systemContext, type Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { participantFor, queueMessage, scheduleDelivery, suppressAddress } from "@/server/messaging/outbound";
import { renderTemplate } from "@/server/automation/template";
import { buildContext } from "@/server/automation/context";
import { recordEvent, dispatchEvents } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { notifyUsers } from "@/server/services/notification.service";
import { publishRealtime } from "@/server/realtime/publish";
import { truncate } from "@/lib/utils-shared";

/** Conversations linked to a contact or lead (used on record pages). */
export async function listConversationsForRecord(ctx: Ctx, target: { contactId: string } | { leadId: string }) {
  if (!can(ctx, "inbox.read.all") && !can(ctx, "inbox.read.own")) return [];
  const rows = await tenantDb(ctx.organizationId).conversation.findMany({
    where: { ...target, ...ownershipFilter(ctx, "inbox") },
    orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
    include: { assignee: { select: { name: true } }, _count: { select: { messages: true } } },
  });
  return rows.map((c) => ({
    id: c.id,
    channel: c.channel,
    participant: c.participant,
    subject: c.subject,
    status: c.status,
    unreadCount: c.unreadCount,
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    lastMessagePreview: c.lastMessagePreview,
    assignee: c.assignee?.name ?? null,
    messageCount: c._count.messages,
  }));
}

export const inboxListSchema = z.object({
  channel: z.enum(["EMAIL", "WHATSAPP"]).optional(),
  status: z.enum(["OPEN", "PENDING", "CLOSED", "ALL"]).default("OPEN"),
  assigned: z.enum(["me", "unassigned", "all"]).default("all"),
  unread: z.enum(["1"]).optional(),
  q: z.string().trim().max(200).optional(),
});

function inboxScope(ctx: Ctx): Prisma.ConversationWhereInput {
  authorize(ctx, ["inbox.read.all", "inbox.read.own"]);
  if (can(ctx, "inbox.read.all")) return {};
  // Own scope: conversations assigned to me or about records I own.
  return { OR: [{ assigneeId: ctx.userId }, { contact: { ownerId: ctx.userId } }, { lead: { ownerId: ctx.userId } }] };
}

export async function listConversations(ctx: Ctx, params: z.input<typeof inboxListSchema>) {
  const p = inboxListSchema.parse(params);
  const where: Prisma.ConversationWhereInput = { AND: [inboxScope(ctx)] };
  const and = where.AND as Prisma.ConversationWhereInput[];
  if (p.channel) and.push({ channel: p.channel });
  if (p.status !== "ALL") and.push({ status: p.status });
  if (p.assigned === "me") and.push({ assigneeId: ctx.userId });
  else if (p.assigned === "unassigned") and.push({ assigneeId: null });
  if (p.unread) and.push({ unreadCount: { gt: 0 } });
  if (p.q) {
    and.push({
      OR: [
        { participant: { contains: p.q, mode: "insensitive" } },
        { subject: { contains: p.q, mode: "insensitive" } },
        { lastMessagePreview: { contains: p.q, mode: "insensitive" } },
        { contact: { OR: [{ firstName: { contains: p.q, mode: "insensitive" } }, { lastName: { contains: p.q, mode: "insensitive" } }] } },
        { lead: { OR: [{ firstName: { contains: p.q, mode: "insensitive" } }, { lastName: { contains: p.q, mode: "insensitive" } }] } },
      ],
    });
  }
  const db = tenantDb(ctx.organizationId);
  const [rows, unreadTotal] = await Promise.all([
    db.conversation.findMany({
      where,
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      take: 100,
      include: {
        assignee: { select: { id: true, name: true } },
        contact: { select: { id: true, firstName: true, lastName: true } },
        lead: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
    db.conversation.aggregate({ where: { AND: [inboxScope(ctx)], status: { not: "CLOSED" } }, _sum: { unreadCount: true } }),
  ]);
  return { rows, unreadTotal: unreadTotal._sum.unreadCount ?? 0, params: p };
}

export async function getConversation(ctx: Ctx, id: string) {
  const db = tenantDb(ctx.organizationId);
  const convo = await db.conversation.findFirst({
    where: { AND: [{ id }, inboxScope(ctx)] },
    include: {
      assignee: { select: { id: true, name: true } },
      contact: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, whatsappOptIn: true, emailOptIn: true, companyId: true, ownerId: true } },
      lead: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, whatsappOptIn: true, emailOptIn: true, ownerId: true } },
      messages: {
        orderBy: { createdAt: "asc" },
        take: 500,
        include: { sentBy: { select: { name: true } }, approvedBy: { select: { name: true } }, template: { select: { name: true } } },
      },
    },
  });
  if (!convo) throw new NotFoundError("Conversation");
  return convo;
}

export async function markConversationRead(ctx: Ctx, id: string) {
  await getConversation(ctx, id);
  await tenantDb(ctx.organizationId).conversation.update({ where: { id }, data: { unreadCount: 0 } });
}

export async function assignConversation(ctx: Ctx, id: string, assigneeId: string | null) {
  authorize(ctx, "inbox.send");
  const convo = await getConversation(ctx, id);
  if (assigneeId) {
    const m = await prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: assigneeId, status: "ACTIVE" } });
    if (!m) throw new ValidationError("Assignee must be an active member.");
    if (!can(ctx, "inbox.read.all") && assigneeId !== ctx.userId) throw new ForbiddenError("You can only assign conversations to yourself.");
  }
  await tenantDb(ctx.organizationId).conversation.update({ where: { id }, data: { assigneeId } });
  if (assigneeId && assigneeId !== ctx.userId) {
    await notifyUsers(ctx.organizationId, [assigneeId], { type: "conversation.assigned", title: "Conversation assigned to you", body: convo.subject ?? convo.participant, link: `/inbox?c=${id}` });
  }
  await publishRealtime(ctx.organizationId, { type: "conversation.updated", paths: ["/inbox"] });
}

export async function setConversationStatus(ctx: Ctx, id: string, status: "OPEN" | "PENDING" | "CLOSED") {
  authorize(ctx, "inbox.send");
  await getConversation(ctx, id);
  await tenantDb(ctx.organizationId).conversation.update({ where: { id }, data: { status, ...(status === "CLOSED" ? { unreadCount: 0 } : {}) } });
  await publishRealtime(ctx.organizationId, { type: "conversation.updated", paths: ["/inbox"] });
}

const sendSchema = z.object({
  conversationId: z.string().optional(),
  channel: z.enum(["EMAIL", "WHATSAPP"]).optional(),
  contactId: z.string().optional().nullable(),
  leadId: z.string().optional().nullable(),
  subject: z.string().trim().max(300).optional().nullable(),
  body: z.string().trim().max(20000).optional().default(""),
  templateId: z.string().optional().nullable(),
  scheduledAt: z.coerce.date().optional().nullable(),
  isAiGenerated: z.boolean().optional(),
});

/** Sends (or schedules) a reply or a new outbound message from the inbox. */
export async function sendFromInbox(ctx: Ctx, input: unknown) {
  authorize(ctx, "inbox.send");
  const data = parseInput(sendSchema, input);
  let channel: Channel;
  let contactId = data.contactId ?? null;
  let leadId = data.leadId ?? null;
  let inReplyTo: string | null = null;
  if (data.conversationId) {
    const convo = await getConversation(ctx, data.conversationId);
    channel = convo.channel;
    contactId = convo.contactId;
    leadId = convo.leadId;
    inReplyTo = [...convo.messages].reverse().find((m) => m.direction === "INBOUND" && m.externalMessageId)?.externalMessageId ?? null;
  } else {
    if (!data.channel) throw new ValidationError("Choose a channel.");
    channel = data.channel;
    const db = tenantDb(ctx.organizationId);
    if (contactId && !(await db.contact.findFirst({ where: { id: contactId } }))) throw new ValidationError("Unknown contact.");
    if (leadId && !(await db.lead.findFirst({ where: { id: leadId, ...ownershipFilter(ctx, "leads") } }))) throw new ValidationError("Unknown lead.");
    if (!contactId && !leadId) throw new ValidationError("Choose a contact or lead.");
  }
  if (data.scheduledAt && data.scheduledAt.getTime() < Date.now() - 60_000) throw new ValidationError("The scheduled time is in the past.");

  let subject = data.subject ?? null;
  let body = data.body;
  let params: string[] | undefined;
  if (data.templateId) {
    const template = await tenantDb(ctx.organizationId).messageTemplate.findFirst({ where: { id: data.templateId, channel } });
    if (!template) throw new ValidationError("Template not found for this channel.");
    const context = await buildContext(ctx.organizationId, contactId ? { type: "contact", id: contactId } : leadId ? { type: "lead", id: leadId } : null, {}, new Date(), ctx.userId);
    if (channel === "WHATSAPP" && template.whatsappTemplateName) {
      params = template.variables.map((v) => renderTemplate(`{{${v}}}`, context) || "-");
      body = template.body.replace(/\{\{(\d+)\}\}/g, (_m, i: string) => params![Number(i) - 1] ?? "");
    } else {
      subject = subject || renderTemplate(template.subject, context);
      body = body || renderTemplate(template.body, context);
    }
  }
  if (!body.trim()) throw new ValidationError("Write a message.", { body: ["Required"] });
  if (channel === "EMAIL" && !subject?.trim()) throw new ValidationError("Add a subject.", { subject: ["Required"] });

  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { aiRequireApproval: true } });
  const msg = await queueMessage(ctx.organizationId, {
    channel,
    conversationId: data.conversationId ?? null,
    contactId,
    leadId,
    subject,
    body,
    templateId: data.templateId ?? null,
    templateParams: params,
    purpose: "conversation",
    scheduledAt: data.scheduledAt ?? null,
    sentById: ctx.userId,
    isAiGenerated: data.isAiGenerated ?? false,
    // AI-written external messages need explicit approval by default (org setting).
    requireApproval: Boolean(data.isAiGenerated && org.aiRequireApproval),
    inReplyTo,
  });
  await audit(ctx, "message.queued", { type: "Message", id: msg.id }, { channel, status: msg.status, scheduled: Boolean(data.scheduledAt) });
  return msg;
}

/** Approves an AI-drafted message awaiting review and queues it for delivery. */
export async function approveMessage(ctx: Ctx, messageId: string, editedBody?: string) {
  authorize(ctx, "inbox.send");
  const db = tenantDb(ctx.organizationId);
  const msg = await db.message.findFirst({ where: { id: messageId, status: "PENDING_APPROVAL" } });
  if (!msg) throw new NotFoundError("Draft");
  await getConversation(ctx, msg.conversationId);
  const updated = await db.message.update({
    where: { id: messageId },
    data: { status: msg.scheduledAt && msg.scheduledAt > new Date() ? "SCHEDULED" : "QUEUED", body: editedBody?.trim() || msg.body, approvedById: ctx.userId, approvedAt: new Date(), queuedAt: new Date() },
  });
  await scheduleDelivery(updated);
  await audit(ctx, "message.approved", { type: "Message", id: messageId }, { aiGenerated: msg.isAiGenerated });
  return updated;
}

export async function discardOrCancelMessage(ctx: Ctx, messageId: string) {
  authorize(ctx, "inbox.send");
  const db = tenantDb(ctx.organizationId);
  const msg = await db.message.findFirst({ where: { id: messageId, status: { in: ["PENDING_APPROVAL", "SCHEDULED", "DRAFT"] } } });
  if (!msg) throw new NotFoundError("Message");
  await getConversation(ctx, msg.conversationId);
  await db.message.update({ where: { id: messageId }, data: { status: "CANCELLED" } });
  await audit(ctx, "message.cancelled", { type: "Message", id: messageId });
}

export async function addInternalNote(ctx: Ctx, conversationId: string, body: string) {
  authorize(ctx, ["inbox.read.all", "inbox.read.own"]);
  const convo = await getConversation(ctx, conversationId);
  if (!body.trim()) throw new ValidationError("Write a note.");
  const msg = await tenantDb(ctx.organizationId).message.create({
    data: { organizationId: ctx.organizationId, conversationId, channel: convo.channel, direction: "INTERNAL", status: "SENT", body: body.trim().slice(0, 10_000), sentById: ctx.userId },
  });
  await publishRealtime(ctx.organizationId, { type: "conversation.updated", paths: ["/inbox"] });
  return msg;
}

// ───────────────────────────── Inbound processing ─────────────────────────────

const STOP_WORDS = new Set(["stop", "unsubscribe", "stop all", "opt out", "optout", "cancel"]);
const START_WORDS = new Set(["start", "unstop", "subscribe"]);

export interface InboundMessage {
  organizationId: string;
  channel: Channel;
  from: string;
  fromName?: string | null;
  to?: string | null;
  subject?: string | null;
  body: string;
  bodyHtml?: string | null;
  provider: string;
  providerMessageId?: string | null;
  externalMessageId?: string | null;
  inReplyTo?: string | null;
  receivedAt?: Date;
}

/**
 * Stores an inbound email/WhatsApp message: links the sender to an existing contact or lead,
 * bumps unread counts, honours STOP/START keywords, records replies on campaign recipients,
 * logs the timeline, notifies the assignee and emits email.received / whatsapp.received.
 * Idempotent on the provider message id.
 */
export async function receiveInboundMessage(input: InboundMessage) {
  const participant = participantFor(input.channel, input.from);
  if (!participant) throw new ValidationError(`Invalid sender ${input.from}`);
  if (input.providerMessageId) {
    const dup = await prisma.message.findFirst({ where: { organizationId: input.organizationId, provider: input.provider, providerMessageId: input.providerMessageId } });
    if (dup) return { messageId: dup.id, duplicate: true };
  }
  const field = input.channel === "EMAIL" ? "emailNormalized" : "phoneNormalized";
  const [contact, lead] = await Promise.all([
    prisma.contact.findFirst({ where: { organizationId: input.organizationId, [field]: participant, archivedAt: null }, orderBy: { updatedAt: "desc" } }),
    prisma.lead.findFirst({ where: { organizationId: input.organizationId, [field]: participant, status: { not: "ARCHIVED" } }, orderBy: { updatedAt: "desc" } }),
  ]);
  const receivedAt = input.receivedAt ?? new Date();
  const convo = await prisma.conversation.upsert({
    where: { organizationId_channel_participant: { organizationId: input.organizationId, channel: input.channel, participant } },
    update: {
      unreadCount: { increment: 1 },
      lastMessageAt: receivedAt,
      lastInboundAt: receivedAt,
      lastMessagePreview: truncate(input.subject ? `${input.subject} – ${input.body}` : input.body, 140),
      status: "OPEN",
      ...(contact ? { contactId: contact.id } : {}),
      ...(!contact && lead ? { leadId: lead.id } : {}),
    },
    create: {
      organizationId: input.organizationId,
      channel: input.channel,
      participant,
      contactId: contact?.id ?? null,
      leadId: contact ? null : (lead?.id ?? null),
      subject: input.subject ?? null,
      assigneeId: contact?.ownerId ?? lead?.ownerId ?? null,
      unreadCount: 1,
      lastMessageAt: receivedAt,
      lastInboundAt: receivedAt,
      lastMessagePreview: truncate(input.body, 140),
    },
  });
  const message = await prisma.message.create({
    data: {
      organizationId: input.organizationId,
      conversationId: convo.id,
      channel: input.channel,
      direction: "INBOUND",
      status: "RECEIVED",
      fromAddress: participant,
      toAddress: input.to ?? null,
      subject: input.subject ?? null,
      body: input.body.slice(0, 50_000),
      bodyHtml: input.bodyHtml?.slice(0, 200_000) ?? null,
      provider: input.provider,
      providerMessageId: input.providerMessageId ?? null,
      externalMessageId: input.externalMessageId ?? null,
      inReplyTo: input.inReplyTo ?? null,
      createdAt: receivedAt,
    },
  });

  const keyword = input.body.trim().toLowerCase();
  if (input.channel === "WHATSAPP" && STOP_WORDS.has(keyword)) await suppressAddress(input.organizationId, "WHATSAPP", participant, "UNSUBSCRIBED", "Customer replied STOP");
  if (input.channel === "WHATSAPP" && START_WORDS.has(keyword)) {
    await prisma.suppressionEntry.deleteMany({ where: { organizationId: input.organizationId, channel: "WHATSAPP", value: participant } });
    await prisma.contact.updateMany({ where: { organizationId: input.organizationId, phoneNormalized: participant }, data: { whatsappOptIn: true, whatsappOptInAt: new Date() } });
    await prisma.lead.updateMany({ where: { organizationId: input.organizationId, phoneNormalized: participant }, data: { whatsappOptIn: true } });
  }
  await prisma.campaignRecipient.updateMany({
    where: { organizationId: input.organizationId, address: participant, repliedAt: null, lastSentAt: { not: null } },
    data: { repliedAt: receivedAt },
  });

  const ctx = systemContext(input.organizationId, { actorType: "SYSTEM" });
  const db = tenantDb(input.organizationId);
  await logActivity(db, ctx, {
    type: input.channel === "EMAIL" ? "EMAIL" : "WHATSAPP",
    title: input.channel === "EMAIL" ? `Email received${input.subject ? `: ${input.subject}` : ""}` : "WhatsApp message received",
    body: truncate(input.body, 1000),
    metadata: { messageId: message.id, inbound: true },
    contactId: convo.contactId,
    leadId: convo.contactId ? null : convo.leadId,
  });
  const eventId = await recordEvent(db, ctx, {
    type: input.channel === "EMAIL" ? "email.received" : "whatsapp.received",
    entityType: "message",
    entityId: message.id,
    payload: { messageId: message.id, conversationId: convo.id, contactId: convo.contactId, leadId: convo.leadId, from: participant, subject: input.subject ?? null, body: truncate(input.body, 2000) },
  });
  await dispatchEvents(input.organizationId, [eventId], [input.channel === "EMAIL" ? "email.received" : "whatsapp.received"]);
  if (convo.assigneeId) {
    await notifyUsers(input.organizationId, [convo.assigneeId], {
      type: "message.received",
      title: `New ${input.channel === "EMAIL" ? "email" : "WhatsApp message"} from ${input.fromName || participant}`,
      body: truncate(input.body, 160),
      link: `/inbox?c=${convo.id}`,
    });
  }
  return { messageId: message.id, conversationId: convo.id, duplicate: false };
}

const STATUS_RANK: Record<string, number> = { QUEUED: 0, SENDING: 1, SENT: 2, DELIVERED: 3, READ: 4 };

/** Applies a provider delivery receipt to an outbound message (never downgrades). */
export async function applyDeliveryStatus(organizationId: string, provider: string, providerMessageId: string, status: "SENT" | "DELIVERED" | "READ" | "FAILED", opts: { error?: string; at?: Date; opened?: boolean; clicked?: boolean } = {}) {
  const msg = await prisma.message.findFirst({ where: { organizationId, provider, providerMessageId } });
  if (!msg) return { updated: false };
  const at = opts.at ?? new Date();
  const data: Prisma.MessageUncheckedUpdateInput = {};
  if (status === "FAILED") Object.assign(data, { status: "FAILED", failedAt: at, error: opts.error?.slice(0, 1000) ?? "Delivery failed" });
  else if ((STATUS_RANK[status] ?? 0) > (STATUS_RANK[msg.status] ?? -1)) data.status = status;
  if (status === "DELIVERED" && !msg.deliveredAt) data.deliveredAt = at;
  if (status === "READ" && !msg.readAt) data.readAt = at;
  if (opts.opened && !msg.openedAt) data.openedAt = at;
  if (opts.clicked && !msg.clickedAt) data.clickedAt = at;
  if (Object.keys(data).length) await prisma.message.update({ where: { id: msg.id }, data });
  if (msg.campaignRecipientId) {
    const r: Prisma.CampaignRecipientUncheckedUpdateInput = {};
    if (status === "DELIVERED" || status === "READ") r.deliveredAt = at;
    if (opts.opened || status === "READ") r.openedAt = at;
    if (opts.clicked) r.clickedAt = at;
    if (status === "FAILED") r.error = opts.error ?? "Delivery failed";
    if (Object.keys(r).length) await prisma.campaignRecipient.update({ where: { id: msg.campaignRecipientId }, data: r });
  }
  await publishRealtime(organizationId, { type: "message.status", paths: ["/inbox"] });
  return { updated: true, messageId: msg.id };
}

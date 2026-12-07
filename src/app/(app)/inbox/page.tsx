import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { canAny, can } from "@/server/context";
import { getConversation, listConversations } from "@/server/services/inbox.service";
import { memberOptions } from "@/server/services/options.service";
import { emailProviderStatus, whatsappStatus } from "@/server/messaging/providers";
import { tenantDb } from "@/server/db";
import { aiAvailability } from "@/server/ai/provider";
import { InboxView } from "./inbox-view";

export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx, user } = await requirePageSession();
  if (!canAny(ctx, ["inbox.read.all", "inbox.read.own"])) notFound();
  const sp = await searchParams;
  const [list, users, email, wa, templates, ai] = await Promise.all([
    listConversations(ctx, sp),
    memberOptions(ctx),
    emailProviderStatus(ctx.organizationId),
    whatsappStatus(ctx.organizationId),
    tenantDb(ctx.organizationId).messageTemplate.findMany({ where: { archivedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, channel: true, subject: true, body: true, whatsappStatus: true, whatsappTemplateName: true } }),
    aiAvailability(ctx.organizationId),
  ]);
  const selectedId = sp.c ?? null;
  const selected = selectedId ? await getConversation(ctx, selectedId).catch(() => null) : null;

  return (
    <InboxView
      currentUserId={user.id}
      canSend={can(ctx, "inbox.send")}
      aiEnabled={ai.enabled && can(ctx, "ai.use")}
      providers={{ email: email.mode, whatsapp: wa.mode }}
      users={users}
      templates={templates}
      unreadTotal={list.unreadTotal}
      conversations={list.rows.map((c) => ({
        id: c.id,
        channel: c.channel,
        participant: c.participant,
        subject: c.subject,
        status: c.status,
        unreadCount: c.unreadCount,
        lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
        lastMessagePreview: c.lastMessagePreview,
        assignee: c.assignee,
        name: c.contact ? [c.contact.firstName, c.contact.lastName].filter(Boolean).join(" ") : c.lead ? [c.lead.firstName, c.lead.lastName].filter(Boolean).join(" ") : null,
      }))}
      selected={
        selected
          ? {
              id: selected.id,
              channel: selected.channel,
              participant: selected.participant,
              subject: selected.subject,
              status: selected.status,
              unreadCount: selected.unreadCount,
              assigneeId: selected.assigneeId,
              lastInboundAt: selected.lastInboundAt?.toISOString() ?? null,
              // WhatsApp's customer-service window: 24 hours after the customer's last message.
              inWindow: selected.lastInboundAt ? selected.lastInboundAt.getTime() > new Date().getTime() - 24 * 3600_000 : false,
              contact: selected.contact,
              lead: selected.lead,
              messages: selected.messages.map((m) => ({
                id: m.id,
                direction: m.direction,
                status: m.status,
                subject: m.subject,
                body: m.body,
                bodyHtml: m.direction === "INBOUND" ? m.bodyHtml : null,
                error: m.error,
                createdAt: m.createdAt.toISOString(),
                sentAt: m.sentAt?.toISOString() ?? null,
                scheduledAt: m.scheduledAt?.toISOString() ?? null,
                deliveredAt: m.deliveredAt?.toISOString() ?? null,
                readAt: m.readAt?.toISOString() ?? null,
                sentBy: m.sentBy?.name ?? null,
                approvedBy: m.approvedBy?.name ?? null,
                isAiGenerated: m.isAiGenerated,
                template: m.template?.name ?? null,
                campaignId: m.campaignId,
                workflowExecutionId: m.workflowExecutionId,
              })),
            }
          : null
      }
    />
  );
}

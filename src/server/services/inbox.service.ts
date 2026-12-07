import { tenantDb } from "@/server/db";
import { can, ownershipFilter, type Ctx } from "@/server/context";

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

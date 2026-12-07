import { prisma, tenantDb } from "@/server/db";
import type { Ctx } from "@/server/context";
import { publishRealtime } from "@/server/realtime/publish";
import { sendPlatformEmail, staffNotificationEmail } from "@/server/mail/platform-mailer";
import { appUrl } from "@/server/env";

export interface NotifyInput {
  type: string;
  title: string;
  body?: string;
  link?: string;
  /** Also email the recipients (platform transactional mail). */
  email?: boolean;
}

/** Creates in-app notifications for users of an organisation and pushes them in real time. */
export async function notifyUsers(organizationId: string, userIds: (string | null | undefined)[], input: NotifyInput) {
  const ids = [...new Set(userIds.filter((u): u is string => Boolean(u)))];
  if (!ids.length) return;
  // Only notify active members of this organisation.
  const members = await prisma.membership.findMany({
    where: { organizationId, userId: { in: ids }, status: "ACTIVE" },
    select: { userId: true, user: { select: { email: true } } },
  });
  if (!members.length) return;
  await prisma.notification.createMany({
    data: members.map((m) => ({
      organizationId,
      userId: m.userId,
      type: input.type,
      title: input.title.slice(0, 200),
      body: input.body?.slice(0, 1000),
      link: input.link,
    })),
  });
  await Promise.all(
    members.map((m) =>
      publishRealtime(organizationId, {
        type: "notification",
        userId: m.userId,
        payload: { title: input.title, body: input.body, link: input.link },
      }),
    ),
  );
  if (input.email) {
    for (const m of members) {
      try {
        await sendPlatformEmail({
          to: m.user.email,
          ...staffNotificationEmail(input.title, input.body ?? "", input.link ? appUrl(input.link) : undefined),
        });
      } catch (error) {
        console.error(`[notify] email to ${m.userId} failed:`, (error as Error).message);
      }
    }
  }
}

/** Notifies members holding any of the given roles (e.g. managers when a lead is unassigned). */
export async function notifyRoles(organizationId: string, roleKeys: string[], input: NotifyInput) {
  const members = await prisma.membership.findMany({
    where: { organizationId, status: "ACTIVE", role: { key: { in: roleKeys } } },
    select: { userId: true },
  });
  await notifyUsers(organizationId, members.map((m) => m.userId), input);
}

export async function listNotifications(ctx: Ctx, opts: { limit?: number; unreadOnly?: boolean } = {}) {
  const db = tenantDb(ctx.organizationId);
  const [items, unread] = await Promise.all([
    db.notification.findMany({
      where: { userId: ctx.userId!, ...(opts.unreadOnly ? { readAt: null } : {}) },
      orderBy: { createdAt: "desc" },
      take: Math.min(opts.limit ?? 30, 100),
    }),
    db.notification.count({ where: { userId: ctx.userId!, readAt: null } }),
  ]);
  return { items, unread };
}

export async function unreadNotificationCount(ctx: Ctx) {
  return tenantDb(ctx.organizationId).notification.count({ where: { userId: ctx.userId!, readAt: null } });
}

export async function markNotificationsRead(ctx: Ctx, ids?: string[]) {
  await tenantDb(ctx.organizationId).notification.updateMany({
    where: { userId: ctx.userId!, readAt: null, ...(ids?.length ? { id: { in: ids } } : {}) },
    data: { readAt: new Date() },
  });
}

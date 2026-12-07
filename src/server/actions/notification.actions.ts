"use server";

import { withCtx } from "@/server/actions/action";
import { listNotifications, markNotificationsRead, unreadNotificationCount } from "@/server/services/notification.service";

export async function listNotificationsAction() {
  return withCtx(async (ctx) => {
    const { items, unread } = await listNotifications(ctx, { limit: 30 });
    return {
      unread,
      items: items.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        body: n.body,
        link: n.link,
        readAt: n.readAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
      })),
    };
  });
}

export async function unreadNotificationCountAction() {
  return withCtx((ctx) => unreadNotificationCount(ctx));
}

export async function markNotificationsReadAction(ids?: string[]) {
  return withCtx(async (ctx) => {
    await markNotificationsRead(ctx, Array.isArray(ids) ? ids.map(String) : undefined);
    return null;
  });
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { formatDistanceToNow } from "date-fns";
import { BellIcon, CheckCheckIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import {
  listNotificationsAction,
  markNotificationsReadAction,
  unreadNotificationCountAction,
} from "@/server/actions/notification.actions";
import { cn } from "@/lib/utils";

type Item = { id: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string };

export function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<Item[] | null>(null);
  const [, start] = useTransition();

  const refreshCount = useCallback(() => {
    start(async () => {
      const res = await unreadNotificationCountAction();
      if (res.ok) setUnread(res.data);
    });
  }, []);

  const load = useCallback(() => {
    start(async () => {
      const res = await listNotificationsAction();
      if (res.ok) {
        setItems(res.data.items);
        setUnread(res.data.unread);
      } else toast.error(res.error);
    });
  }, []);

  useEffect(() => {
    refreshCount();
    const onChange = () => (open ? load() : refreshCount());
    window.addEventListener("notifications:changed", onChange);
    return () => window.removeEventListener("notifications:changed", onChange);
  }, [open, load, refreshCount]);

  function markAll() {
    start(async () => {
      const res = await markNotificationsReadAction();
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setUnread(0);
      setItems((prev) => prev?.map((i) => ({ ...i, readAt: i.readAt ?? new Date().toISOString() })) ?? null);
    });
  }

  function markOne(id: string) {
    start(async () => {
      await markNotificationsReadAction([id]);
      refreshCount();
    });
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) load();
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}>
          <BellIcon />
          {unread > 0 ? (
            <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] leading-4 font-semibold text-brand-foreground tabular">
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[360px] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">Notifications</span>
          <Button variant="ghost" size="xs" onClick={markAll} disabled={!unread}>
            <CheckCheckIcon />
            Mark all read
          </Button>
        </div>
        <ScrollArea className="max-h-[420px]">
          {items === null ? (
            <div className="grid gap-2 p-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <p className="px-3 py-10 text-center text-sm text-muted-foreground">You&apos;re all caught up.</p>
          ) : (
            <ul className="divide-y">
              {items.map((n) => {
                const content = (
                  <div className="flex gap-2 px-3 py-2.5">
                    <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-brand")} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{n.title}</p>
                      {n.body ? <p className="line-clamp-2 text-xs text-muted-foreground">{n.body}</p> : null}
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}
                      </p>
                    </div>
                  </div>
                );
                return (
                  <li key={n.id} className="hover:bg-accent/50">
                    {n.link ? (
                      <Link
                        href={n.link}
                        onClick={() => {
                          if (!n.readAt) markOne(n.id);
                          setOpen(false);
                        }}
                      >
                        {content}
                      </Link>
                    ) : (
                      <button type="button" className="w-full text-left" onClick={() => !n.readAt && markOne(n.id)}>
                        {content}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

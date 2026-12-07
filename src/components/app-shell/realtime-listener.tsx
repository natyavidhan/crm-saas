"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

interface IncomingEvent {
  type: string;
  paths?: string[];
  payload?: { title?: string; body?: string; link?: string };
}

/**
 * Subscribes to /api/realtime (SSE). Notifications raise a toast and update the bell; data change
 * events refresh the current route when it is affected (throttled).
 */
export function RealtimeListener() {
  const router = useRouter();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  const lastRefresh = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    pathRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;

    const scheduleRefresh = () => {
      const wait = Math.max(0, 1500 - (Date.now() - lastRefresh.current));
      if (pending.current) return;
      pending.current = setTimeout(() => {
        pending.current = null;
        lastRefresh.current = Date.now();
        router.refresh();
      }, wait);
    };

    const connect = () => {
      source = new EventSource("/api/realtime");
      source.onopen = () => {
        attempts = 0;
      };
      source.onmessage = (e) => {
        let event: IncomingEvent;
        try {
          event = JSON.parse(e.data) as IncomingEvent;
        } catch {
          return;
        }
        if (event.type === "notification") {
          window.dispatchEvent(new Event("notifications:changed"));
          if (event.payload?.title) {
            toast(event.payload.title, {
              description: event.payload.body,
              action: event.payload.link
                ? { label: "Open", onClick: () => router.push(event.payload!.link!) }
                : undefined,
            });
          }
        }
        if (event.paths?.some((p) => pathRef.current === p || pathRef.current.startsWith(`${p}/`))) {
          scheduleRefresh();
        }
      };
      source.onerror = () => {
        source?.close();
        attempts += 1;
        // Exponential backoff up to 30s; the browser may also be offline.
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts));
      };
    };
    connect();
    return () => {
      source?.close();
      if (retry) clearTimeout(retry);
      if (pending.current) clearTimeout(pending.current);
    };
  }, [router]);

  return null;
}

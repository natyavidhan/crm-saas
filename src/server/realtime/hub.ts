import type IORedis from "ioredis";
import { createRedisConnection } from "@/server/redis";
import type { RealtimeEvent } from "@/server/realtime/publish";

type Listener = (event: RealtimeEvent) => void;

interface Hub {
  subscriber: IORedis;
  listeners: Map<string, Set<Listener>>;
}

const g = globalThis as unknown as { __crmRealtimeHub?: Hub };

/**
 * One Redis subscriber per server process fans out organisation events to all SSE connections
 * held by that process.
 */
function getHub(): Hub {
  if (g.__crmRealtimeHub) return g.__crmRealtimeHub;
  const subscriber = createRedisConnection();
  const listeners = new Map<string, Set<Listener>>();
  subscriber.psubscribe("rt:org:*").catch((e: Error) => console.error("[realtime] psubscribe failed:", e.message));
  subscriber.on("pmessage", (_pattern, channel, message) => {
    const orgId = channel.slice("rt:org:".length);
    const set = listeners.get(orgId);
    if (!set?.size) return;
    let event: RealtimeEvent;
    try {
      event = JSON.parse(message) as RealtimeEvent;
    } catch {
      console.error("[realtime] dropped malformed message on", channel);
      return;
    }
    for (const listener of set) listener(event);
  });
  g.__crmRealtimeHub = { subscriber, listeners };
  return g.__crmRealtimeHub;
}

export function subscribeOrg(organizationId: string, listener: Listener): () => void {
  const hub = getHub();
  let set = hub.listeners.get(organizationId);
  if (!set) {
    set = new Set();
    hub.listeners.set(organizationId, set);
  }
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) hub.listeners.delete(organizationId);
  };
}

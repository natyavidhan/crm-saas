import { getRedis } from "@/server/redis";

export interface RealtimeEvent {
  type: string;
  /** Deliver only to this user (otherwise to every member of the organisation). */
  userId?: string;
  /** App paths whose server data changed; open pages under them refresh. */
  paths?: string[];
  payload?: Record<string, unknown>;
}

export function orgChannel(organizationId: string) {
  return `rt:org:${organizationId}`;
}

/** Publishes an event to connected browsers (via Redis pub/sub → SSE). Never throws. */
export async function publishRealtime(organizationId: string, event: RealtimeEvent): Promise<void> {
  try {
    await getRedis().publish(orgChannel(organizationId), JSON.stringify(event));
  } catch (error) {
    console.error(`[realtime] publish failed (${event.type}):`, (error as Error).message);
  }
}

import type { TimelineItem } from "@/components/crm/timeline";

/** Serialises Prisma activities for the client component. */
export function toTimelineItems(
  rows: { id: string; type: string; title: string; body: string | null; actor: { id: string; name: string } | null; actorType: string; occurredAt: Date; isPinned: boolean; metadata: unknown }[],
): TimelineItem[] {
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    title: r.title,
    body: r.body,
    actorId: r.actor?.id ?? null,
    actorName: r.actor?.name ?? null,
    actorType: r.actorType,
    occurredAt: r.occurredAt.toISOString(),
    isPinned: r.isPinned,
    edited: Boolean((r.metadata as { edited?: boolean } | null)?.edited),
  }));
}


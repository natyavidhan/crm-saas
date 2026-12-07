import type { TenantDb, TenantTx } from "@/server/db";
import { toNumber } from "@/lib/utils-shared";

export interface ScoreFactor {
  label: string;
  points: number;
}

export interface LeadSignals {
  email?: string | null;
  phone?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
  website?: string | null;
  estimatedValue?: number | null;
  sourceName?: string | null;
  stageType?: "OPEN" | "WON" | "LOST" | null;
  /** 0..1 position of the stage among open stages (later = further along). */
  stageProgress?: number | null;
  activityCount?: number;
  inboundMessages?: number;
  lastActivityAt?: Date | null;
  emailOptIn?: boolean;
  whatsappOptIn?: boolean;
}

const SOURCE_POINTS: Record<string, number> = {
  referral: 20,
  partner: 15,
  "website form": 15,
  event: 12,
  website: 10,
  whatsapp: 10,
  "email campaign": 8,
  "social media": 6,
  advertisement: 6,
  "cold call": 3,
  import: 2,
};

/**
 * Transparent rule-based lead score (0–100). Each factor is returned so the UI can explain the
 * score. AI recommendations (optional) are layered on top and never overwrite this silently.
 */
export function computeLeadScore(s: LeadSignals, now = new Date()): { score: number; factors: ScoreFactor[] } {
  const factors: ScoreFactor[] = [];
  const add = (label: string, points: number) => points !== 0 && factors.push({ label, points });

  if (s.email) add("Has email", 10);
  if (s.phone) add("Has phone", 10);
  if (s.companyName) add("Company known", 8);
  if (s.jobTitle) add("Job title known", 5);
  if (s.website) add("Website known", 4);

  const src = s.sourceName?.trim().toLowerCase();
  if (src && SOURCE_POINTS[src]) add(`Source: ${s.sourceName}`, SOURCE_POINTS[src]);

  if (s.stageType === "WON") add("Stage: won", 25);
  else if (s.stageType === "LOST") add("Stage: lost", -30);
  else if (s.stageProgress && s.stageProgress > 0) add("Pipeline progress", Math.round(s.stageProgress * 25));

  const value = s.estimatedValue ?? 0;
  if (value >= 1_000_000) add("Estimated value ≥ ₹10L", 15);
  else if (value >= 100_000) add("Estimated value ≥ ₹1L", 10);
  else if (value >= 25_000) add("Estimated value ≥ ₹25k", 5);

  if (s.activityCount) add("Engagement (activities)", Math.min(s.activityCount * 2, 12));
  if (s.inboundMessages) add("Replied / messaged us", Math.min(s.inboundMessages * 5, 15));

  if (s.lastActivityAt) {
    const days = (now.getTime() - s.lastActivityAt.getTime()) / 86_400_000;
    if (days <= 7) add("Recent activity (7 days)", 5);
    else if (days > 30) add("No activity for 30+ days", -10);
  }
  if (s.emailOptIn || s.whatsappOptIn) add("Marketing consent", 3);

  const total = factors.reduce((sum, f) => sum + f.points, 0);
  return { score: Math.max(0, Math.min(100, total)), factors };
}

/** Loads the signals for a lead from the database. */
export async function leadSignals(db: TenantDb | TenantTx, leadId: string): Promise<LeadSignals | null> {
  const lead = await db.lead.findFirst({
    where: { id: leadId },
    include: { source: { select: { name: true } }, stage: { select: { type: true, position: true } } },
  });
  if (!lead) return null;
  // Sequential: `db` may be a transaction client (one query at a time).
  const openStages = await db.leadStage.findMany({ where: { type: "OPEN" }, select: { position: true }, orderBy: { position: "asc" } });
  const activityCount = await db.activity.count({ where: { leadId, type: { in: ["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"] } } });
  const inbound = await db.message.count({ where: { direction: "INBOUND", conversation: { leadId } } });
  const idx = openStages.findIndex((s) => s.position === lead.stage.position);
  const stageProgress = lead.stage.type === "OPEN" && openStages.length > 1 && idx >= 0 ? idx / (openStages.length - 1) : 0;
  return {
    email: lead.email,
    phone: lead.phone,
    companyName: lead.companyName,
    jobTitle: lead.jobTitle,
    website: lead.website,
    estimatedValue: lead.estimatedValue ? toNumber(lead.estimatedValue) : null,
    sourceName: lead.source?.name,
    stageType: lead.stage.type,
    stageProgress,
    activityCount,
    inboundMessages: inbound,
    lastActivityAt: lead.lastActivityAt,
    emailOptIn: lead.emailOptIn,
    whatsappOptIn: lead.whatsappOptIn,
  };
}

/** Recomputes and stores a lead's score. Returns the new score (or null if the lead is gone). */
export async function refreshLeadScore(db: TenantDb | TenantTx, leadId: string): Promise<number | null> {
  const signals = await leadSignals(db, leadId);
  if (!signals) return null;
  const { score } = computeLeadScore(signals);
  await db.lead.updateMany({ where: { id: leadId, NOT: { score } }, data: { score } });
  return score;
}

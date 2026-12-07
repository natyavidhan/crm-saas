/**
 * Campaigns: drafts, the launch lifecycle, analytics and the suppression list.
 *
 * Execution happens in the worker through src/server/marketing/campaign-runner.ts (launch job,
 * drip steps as delayed jobs, a per-minute scheduler for due campaigns). This service only changes
 * state and queues jobs, so campaigns keep running with no user online. Every message goes through
 * queueMessage/deliverMessage (src/server/messaging/outbound.ts), which alone decides whether it is
 * BLOCKED (consent, suppression, WhatsApp rules) or recorded as SANDBOX when no provider is live.
 *
 * `campaigns.read` to view, `campaigns.manage` to change. No next/* imports.
 */
import { z } from "zod";
import { Prisma, type CampaignStatus, type Channel, type MessageTemplate } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { enqueue, getQueue } from "@/server/queue/queues";
import { launchJobId, recipientJobId } from "@/server/marketing/campaign-runner";
import { scheduleDelivery, suppressAddress } from "@/server/messaging/outbound";
import { emailProviderStatus, whatsappStatus } from "@/server/messaging/providers";
import { normalizeEmail, normalizePhone } from "@/lib/utils-shared";
import {
  CAMPAIGN_STATUS_LABEL,
  campaignIssues,
  MAX_DELAY_MINUTES,
  MAX_STEPS,
  SUPPRESSION_REASON_LABEL,
  type CampaignIssue,
  type CampaignTemplateRef,
} from "@/components/campaigns/campaign-logic";

const CAMPAIGN_STATUSES = ["DRAFT", "SCHEDULED", "RUNNING", "PAUSED", "COMPLETED", "CANCELLED"] as const;
const RECIPIENT_STATUSES = ["PENDING", "ACTIVE", "COMPLETED", "SKIPPED", "FAILED", "UNSUBSCRIBED", "EXITED"] as const;
const SUPPRESSION_REASONS = ["UNSUBSCRIBED", "COMPLAINED", "BOUNCED", "INVALID", "MANUAL"] as const;

/** Queued messages of a paused campaign are held by pushing `scheduledAt` far into the future. */
const HOLD_UNTIL = new Date("9999-12-31T00:00:00.000Z");
const HOLD_THRESHOLD = new Date("9000-01-01T00:00:00.000Z");
/**
 * Delivery jobs that were already queued when a campaign was paused re-run within about a minute
 * (rate-limit re-delays) and skip held messages. Released messages get a fresh job no earlier than
 * this long after the pause, so an old job and a new one never deliver the same message.
 */
const RELEASE_GRACE_MS = 90_000;
const PENDING_JOB_STATES = new Set(["waiting", "delayed", "active", "prioritized", "waiting-children"]);

// ───────────────────────────── Validation ─────────────────────────────

const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be at most ${max.toLocaleString("en-IN")} characters.`)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

const stepInput = z.object({
  delayMinutes: z.coerce
    .number({ error: "Enter how long to wait." })
    .int("Use whole minutes.")
    .min(0, "Delays can't be negative.")
    .max(MAX_DELAY_MINUTES, "Delays can be at most 365 days.")
    .catch(0),
  subject: optionalText(300, "The subject"),
  body: z
    .string()
    .max(50_000, "Messages can be at most 50,000 characters.")
    .optional()
    .nullable()
    .transform((v) => (v ?? "").replace(/\s+$/, "")),
  bodyHtml: optionalText(200_000, "The HTML body"),
  templateId: z
    .string()
    .max(64)
    .optional()
    .nullable()
    .transform((v) => v || null),
});

const draftInput = z.object({
  name: z.string({ error: "Name is required." }).trim().min(2, "Name must be at least 2 characters.").max(120, "Name must be at most 120 characters."),
  description: optionalText(1000, "The description"),
  goal: optionalText(300, "The goal"),
  channel: z.enum(["EMAIL", "WHATSAPP"], { error: "Choose a channel." }),
  type: z.enum(["ONE_TIME", "DRIP"], { error: "Choose the campaign type." }),
  segmentId: z
    .string()
    .max(64)
    .optional()
    .nullable()
    .transform((v) => v || null),
  steps: z.array(stepInput).max(MAX_STEPS, `A sequence can have at most ${MAX_STEPS} messages.`).default([]),
  trackClicks: z.boolean().default(true),
  trackOpens: z.boolean().default(false),
  conversionWindowDays: z.coerce.number({ error: "Enter a number of days." }).int("Use whole days.").min(1, "Use at least 1 day.").max(365, "Use at most 365 days.").default(30),
});
export type CampaignDraftInput = z.input<typeof draftInput>;

const listSchema = z.object({
  status: z.enum(CAMPAIGN_STATUSES).optional().catch(undefined),
  q: z.string().trim().max(200).optional().catch(undefined),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(100).catch(25),
});

const recipientListSchema = z.object({
  status: z.enum(RECIPIENT_STATUSES).optional().catch(undefined),
  engagement: z.enum(["reached", "not_reached", "opened", "clicked", "replied", "converted", "unsubscribed", "bounced"]).optional().catch(undefined),
  q: z.string().trim().max(200).optional().catch(undefined),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(100).catch(25),
});

// ───────────────────────────── Helpers ─────────────────────────────

function templateRef(t: Pick<MessageTemplate, "id" | "name" | "channel" | "subject" | "body" | "bodyHtml" | "whatsappTemplateName" | "whatsappStatus" | "variables" | "archivedAt">): CampaignTemplateRef {
  return {
    id: t.id,
    name: t.name,
    channel: t.channel,
    subject: t.subject,
    body: t.body,
    bodyHtml: t.bodyHtml,
    whatsappTemplateName: t.whatsappTemplateName,
    whatsappStatus: t.whatsappStatus,
    variables: t.variables,
    archived: Boolean(t.archivedAt),
  };
}

type CampaignWithSteps = Prisma.CampaignGetPayload<{ include: { steps: { include: { template: true } } } }>;

function issuesFor(c: CampaignWithSteps): CampaignIssue[] {
  const templates = new Map(c.steps.filter((s) => s.template).map((s) => [s.template!.id, templateRef(s.template!)]));
  return campaignIssues(
    {
      channel: c.channel,
      type: c.type,
      segmentId: c.segmentId,
      steps: c.steps.map((s) => ({ delayMinutes: s.delayMinutes, subject: s.subject, body: s.body, bodyHtml: s.bodyHtml, templateId: s.templateId })),
    },
    templates,
  );
}

function assertReady(c: CampaignWithSteps) {
  const issues = issuesFor(c);
  if (!issues.length) return;
  const fieldErrors: Record<string, string[]> = {};
  for (const i of issues) (fieldErrors[i.path] ??= []).push(i.message);
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more issue${issues.length > 2 ? "s" : ""})` : "";
  throw new ValidationError(`Not ready to launch: ${issues[0]!.message}${more}`, fieldErrors);
}

async function loadCampaign(db: TenantDb, id: string): Promise<CampaignWithSteps> {
  const c = await db.campaign.findFirst({ where: { id }, include: { steps: { orderBy: { position: "asc" }, include: { template: true } } } });
  if (!c) throw new NotFoundError("Campaign");
  return c;
}

function statusLabel(status: CampaignStatus) {
  return CAMPAIGN_STATUS_LABEL[status].toLowerCase();
}

/** Plain-text alternative for HTML emails (used for the text part and inbox previews). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function maskAddress(channel: Channel, value: string): string {
  if (channel === "EMAIL") return value.replace(/^(.{1,2})[^@]*(@.*)$/, "$1•••$2");
  return value.length > 6 ? `${value.slice(0, 2)}${"•".repeat(value.length - 6)}${value.slice(-4)}` : "•••";
}

/** Queues the launch job (delay 0 = now), replacing a stale or differently-timed one. */
async function ensureLaunchJob(campaignId: string, delayMs: number) {
  const queue = getQueue("campaigns");
  const id = launchJobId(campaignId);
  const existing = await queue.getJob(id);
  if (existing) {
    const state = await existing.getState();
    if (state === "active") return; // launching right now
    await existing.remove();
  }
  await enqueue("campaigns", "launch", { kind: "launch", campaignId }, { jobId: id, delay: Math.max(0, delayMs) });
}

async function removeLaunchJob(campaignId: string) {
  const job = await getQueue("campaigns").getJob(launchJobId(campaignId));
  if (job && (await job.getState()) !== "active") await job.remove().catch(() => undefined);
}

/**
 * After a pause, makes sure every recipient still in the campaign has its step job. A job that is
 * still waiting/delayed keeps its id (so a step is never processed twice); finished jobs – the
 * ones that ran while paused – are replaced.
 */
async function requeueOpenRecipients(db: TenantDb, campaignId: string) {
  const queue = getQueue("campaigns");
  let requeued = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = await db.campaignRecipient.findMany({
      where: { campaignId, status: { in: ["PENDING", "ACTIVE"] } },
      select: { id: true, currentStep: true, nextRunAt: true },
      orderBy: { id: "asc" },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!batch.length) break;
    await Promise.all(
      batch.map(async (r) => {
        const id = recipientJobId(r.id, r.currentStep);
        const job = await queue.getJob(id);
        if (job) {
          if (PENDING_JOB_STATES.has(await job.getState())) return;
          await job.remove().catch(() => undefined);
        }
        const delay = Math.max(0, (r.nextRunAt?.getTime() ?? Date.now()) - Date.now());
        await enqueue("campaigns", "recipient-step", { kind: "recipient-step", campaignId, recipientId: r.id }, { delay, jobId: id });
        requeued++;
      }),
    );
    cursor = batch[batch.length - 1]!.id;
    if (batch.length < 200) break;
  }
  return requeued;
}

function safeTimeZone(tz: string | null | undefined): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return tz;
    } catch {
      // fall through to the default
    }
  }
  return "Asia/Kolkata";
}

function dayInZone(date: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function daysBetween(from: string, to: string, max = 120): string[] {
  const out: string[] = [];
  const end = new Date(`${to}T00:00:00Z`).getTime();
  let t = Math.max(new Date(`${from}T00:00:00Z`).getTime(), end - (max - 1) * 86_400_000);
  for (; t <= end; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

// ───────────────────────────── Queries ─────────────────────────────

export async function listCampaigns(ctx: Ctx, params: Record<string, unknown> = {}) {
  authorize(ctx, "campaigns.read");
  const p = listSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const search: Prisma.CampaignWhereInput = p.q
    ? { OR: [{ name: { contains: p.q, mode: "insensitive" } }, { description: { contains: p.q, mode: "insensitive" } }, { goal: { contains: p.q, mode: "insensitive" } }] }
    : {};
  const where: Prisma.CampaignWhereInput = { ...search, ...(p.status ? { status: p.status } : {}) };
  const [rows, total, byStatus] = await Promise.all([
    db.campaign.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: { segment: { select: { id: true, name: true, entity: true } }, createdBy: { select: { name: true } }, _count: { select: { steps: true } } },
    }),
    db.campaign.count({ where }),
    db.campaign.groupBy({ by: ["status"], where: search, _count: { _all: true } }),
  ]);
  const stats = await campaignListStats(ctx.organizationId, rows.map((r) => r.id));
  const counts = Object.fromEntries(CAMPAIGN_STATUSES.map((s) => [s, byStatus.find((b) => b.status === s)?._count._all ?? 0])) as Record<CampaignStatus, number>;
  return {
    rows: rows.map((r) => ({ ...r, stats: stats.get(r.id) ?? emptyListStats() })),
    total,
    page: p.page,
    pageSize: p.pageSize,
    counts,
    all: Object.values(counts).reduce((a, b) => a + b, 0),
  };
}

function emptyListStats() {
  return { recipients: 0, reached: 0, opened: 0, clicked: 0, converted: 0, sent: 0, sandbox: 0, blocked: 0, queued: 0 };
}

async function campaignListStats(organizationId: string, ids: string[]) {
  const out = new Map<string, ReturnType<typeof emptyListStats>>();
  if (!ids.length) return out;
  const [recipients, messages] = await Promise.all([
    prisma.$queryRaw<{ id: string; recipients: number; reached: number; opened: number; clicked: number; converted: number }[]>(Prisma.sql`
      SELECT r."campaignId" AS id,
        count(*)::int AS recipients,
        count(*) FILTER (WHERE r.reached)::int AS reached,
        count(*) FILTER (WHERE r.reached AND r."openedAt" IS NOT NULL)::int AS opened,
        count(*) FILTER (WHERE r.reached AND r."clickedAt" IS NOT NULL)::int AS clicked,
        count(*) FILTER (WHERE r.reached AND r."convertedAt" IS NOT NULL)::int AS converted
      FROM (
        SELECT cr."campaignId", cr."openedAt", cr."clickedAt", cr."convertedAt",
          EXISTS (SELECT 1 FROM "Message" m WHERE m."campaignRecipientId" = cr.id AND m."sentAt" IS NOT NULL) AS reached
        FROM "CampaignRecipient" cr
        WHERE cr."organizationId" = ${organizationId} AND cr."campaignId" IN (${Prisma.join(ids)})
      ) r
      GROUP BY r."campaignId"`),
    prisma.$queryRaw<{ id: string; sent: number; sandbox: number; blocked: number; queued: number }[]>(Prisma.sql`
      SELECT m."campaignId" AS id,
        count(*) FILTER (WHERE m."sentAt" IS NOT NULL)::int AS sent,
        count(*) FILTER (WHERE m.status = 'SANDBOX')::int AS sandbox,
        count(*) FILTER (WHERE m.status = 'BLOCKED')::int AS blocked,
        count(*) FILTER (WHERE m.status IN ('QUEUED', 'SENDING', 'SCHEDULED'))::int AS queued
      FROM "Message" m
      WHERE m."organizationId" = ${organizationId} AND m."campaignId" IN (${Prisma.join(ids)}) AND m.direction = 'OUTBOUND'
      GROUP BY m."campaignId"`),
  ]);
  for (const id of ids) {
    const r = recipients.find((x) => x.id === id);
    const m = messages.find((x) => x.id === id);
    out.set(id, {
      recipients: r?.recipients ?? 0,
      reached: r?.reached ?? 0,
      opened: r?.opened ?? 0,
      clicked: r?.clicked ?? 0,
      converted: r?.converted ?? 0,
      sent: m?.sent ?? 0,
      sandbox: m?.sandbox ?? 0,
      blocked: m?.blocked ?? 0,
      queued: m?.queued ?? 0,
    });
  }
  return out;
}

/** Campaign with steps, audience and launch-readiness issues (for the editor and the detail page). */
export async function getCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.read");
  const db = tenantDb(ctx.organizationId);
  const campaign = await db.campaign.findFirst({
    where: { id },
    include: {
      steps: { orderBy: { position: "asc" }, include: { template: true } },
      segment: { select: { id: true, name: true, entity: true, description: true } },
      createdBy: { select: { name: true } },
    },
  });
  if (!campaign) throw new NotFoundError("Campaign");
  return { campaign, issues: issuesFor(campaign) };
}

/** Options for the campaign editor: segments, usable templates and whether each channel is live. */
export async function campaignEditorOptions(ctx: Ctx) {
  authorize(ctx, "campaigns.read");
  const db = tenantDb(ctx.organizationId);
  const [segments, templates, email, wa] = await Promise.all([
    db.segment.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, entity: true, description: true } }),
    db.messageTemplate.findMany({ where: { archivedAt: null }, orderBy: [{ channel: "asc" }, { name: "asc" }] }),
    emailProviderStatus(ctx.organizationId),
    whatsappStatus(ctx.organizationId),
  ]);
  return {
    segments,
    templates: templates.map((t) => ({ ...templateRef(t), category: t.category, whatsappLanguage: t.whatsappLanguage })),
    providers: { EMAIL: email.mode, WHATSAPP: wa.mode } as Record<Channel, "live" | "sandbox">,
  };
}

/** Whether messages on this channel are really transmitted (live) or only recorded (sandbox). */
export async function channelMode(organizationId: string, channel: Channel): Promise<{ mode: "live" | "sandbox"; provider: string }> {
  if (channel === "EMAIL") {
    const s = await emailProviderStatus(organizationId);
    return { mode: s.mode, provider: s.provider };
  }
  const s = await whatsappStatus(organizationId);
  return { mode: s.mode, provider: s.mode === "live" ? "whatsapp" : "sandbox" };
}

// ───────────────────────────── Drafts ─────────────────────────────

/** Creates (id = null) or updates a draft. Incomplete drafts are allowed; launching checks readiness. */
export async function saveCampaignDraft(ctx: Ctx, id: string | null, input: unknown) {
  authorize(ctx, "campaigns.manage");
  const d = parseInput(draftInput, input);
  const db = tenantDb(ctx.organizationId);
  if (d.type === "ONE_TIME" && d.steps.length > 1) {
    throw new ValidationError("One-time campaigns send a single message – remove the extra messages or switch to a drip sequence.", { steps: ["Only one message"] });
  }
  if (d.segmentId && !(await db.segment.findFirst({ where: { id: d.segmentId }, select: { id: true } }))) {
    throw new ValidationError("The selected segment no longer exists – choose another one.", { segmentId: ["Segment not found"] });
  }
  const templateIds = [...new Set(d.steps.map((s) => s.templateId).filter((t): t is string => Boolean(t)))];
  const templates = templateIds.length ? await db.messageTemplate.findMany({ where: { id: { in: templateIds } }, select: { id: true, channel: true } }) : [];
  d.steps.forEach((s, i) => {
    if (!s.templateId) return;
    const t = templates.find((x) => x.id === s.templateId);
    if (!t) throw new ValidationError(`Message ${i + 1}: the selected template no longer exists.`, { [`steps.${i}.templateId`]: ["Template not found"] });
    if (t.channel !== d.channel) {
      throw new ValidationError(`Message ${i + 1}: choose ${d.channel === "EMAIL" ? "an email" : "a WhatsApp"} template for a ${d.channel === "EMAIL" ? "email" : "WhatsApp"} campaign.`, { [`steps.${i}.templateId`]: ["Wrong channel"] });
    }
  });
  const steps = d.steps.map((s, i) => {
    const delayMinutes = d.type === "ONE_TIME" ? 0 : s.delayMinutes;
    if (d.channel === "WHATSAPP") return { position: i, delayMinutes, subject: null, body: "", bodyHtml: null, templateId: s.templateId };
    if (s.templateId) return { position: i, delayMinutes, subject: s.subject, body: "", bodyHtml: null, templateId: s.templateId };
    const body = s.body || (s.bodyHtml ? htmlToText(s.bodyHtml) : "");
    return { position: i, delayMinutes, subject: s.subject, body, bodyHtml: s.bodyHtml, templateId: null };
  });
  const email = d.channel === "EMAIL";
  const data = {
    name: d.name,
    description: d.description,
    goal: d.goal,
    channel: d.channel,
    type: d.type,
    segmentId: d.segmentId,
    trackClicks: email ? d.trackClicks : false,
    trackOpens: email ? d.trackOpens : false,
    conversionWindowDays: d.conversionWindowDays,
  };

  if (!id) {
    const created = await db.$transaction(async (tx) => {
      const c = await tx.campaign.create({ data: { organizationId: ctx.organizationId, createdById: ctx.userId, status: "DRAFT", ...data } });
      if (steps.length) await tx.campaignStep.createMany({ data: steps.map((s) => ({ campaignId: c.id, ...s })) });
      return c;
    });
    await audit(ctx, "campaign.created", { type: "Campaign", id: created.id }, { name: d.name, channel: d.channel, type: d.type, steps: steps.length });
    return created;
  }

  const updated = await db.$transaction(async (tx) => {
    const res = await tx.campaign.updateMany({ where: { id, status: "DRAFT" }, data });
    if (!res.count) {
      const existing = await tx.campaign.findFirst({ where: { id }, select: { status: true } });
      if (!existing) throw new NotFoundError("Campaign");
      throw new ConflictError(`Only drafts can be edited – this campaign is ${statusLabel(existing.status)}.`);
    }
    await tx.campaignStep.deleteMany({ where: { campaignId: id } });
    if (steps.length) await tx.campaignStep.createMany({ data: steps.map((s) => ({ campaignId: id, ...s })) });
    return tx.campaign.findFirstOrThrow({ where: { id } });
  });
  await audit(ctx, "campaign.updated", { type: "Campaign", id }, { name: d.name, channel: d.channel, type: d.type, steps: steps.length });
  return updated;
}

export async function duplicateCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const source = await loadCampaign(db, id);
  const name = `Copy of ${source.name}`.slice(0, 120);
  const copy = await db.$transaction(async (tx) => {
    const c = await tx.campaign.create({
      data: {
        organizationId: ctx.organizationId,
        createdById: ctx.userId,
        status: "DRAFT",
        name,
        description: source.description,
        goal: source.goal,
        channel: source.channel,
        type: source.type,
        segmentId: source.segmentId,
        trackClicks: source.trackClicks,
        trackOpens: source.trackOpens,
        conversionWindowDays: source.conversionWindowDays,
      },
    });
    if (source.steps.length) {
      await tx.campaignStep.createMany({
        data: source.steps.map((s) => ({ campaignId: c.id, position: s.position, delayMinutes: s.delayMinutes, subject: s.subject, body: s.body, bodyHtml: s.bodyHtml, templateId: s.templateId })),
      });
    }
    return c;
  });
  await audit(ctx, "campaign.duplicated", { type: "Campaign", id: copy.id }, { from: id, name });
  return copy;
}

export async function deleteCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const existing = await db.campaign.findFirst({ where: { id }, select: { name: true, status: true } });
  if (!existing) throw new NotFoundError("Campaign");
  if (existing.status !== "DRAFT") throw new ConflictError(`Only drafts can be deleted – this campaign is ${statusLabel(existing.status)}. Its results stay available; cancel it to stop sending.`);
  const res = await db.campaign.deleteMany({ where: { id, status: "DRAFT" } });
  if (!res.count) throw new ConflictError("The campaign is no longer a draft – reload the page.");
  await audit(ctx, "campaign.deleted", { type: "Campaign", id }, { name: existing.name });
}

// ───────────────────────────── Lifecycle ─────────────────────────────

/** DRAFT (or not-yet-started SCHEDULED) → SCHEDULED for now; the worker launches it immediately. */
export async function launchCampaignNow(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const c = await loadCampaign(db, id);
  if (!(c.status === "DRAFT" || (c.status === "SCHEDULED" && !c.startedAt))) {
    throw new ConflictError(`This campaign is ${statusLabel(c.status)} – only drafts and scheduled campaigns can be launched.`);
  }
  assertReady(c);
  const now = new Date();
  const res = await db.campaign.updateMany({ where: { id, status: c.status, startedAt: null }, data: { status: "SCHEDULED", scheduledAt: now } });
  if (!res.count) throw new ConflictError("The campaign changed in the meantime – reload the page and try again.");
  await ensureLaunchJob(id, 0);
  await audit(ctx, "campaign.launched", { type: "Campaign", id }, { name: c.name, channel: c.channel, type: c.type, segmentId: c.segmentId });
  return { status: "SCHEDULED" as const, scheduledAt: now };
}

/** DRAFT → SCHEDULED at a future time (also reschedules a scheduled campaign that has not started). */
export async function scheduleCampaign(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "campaigns.manage");
  const { scheduledAt } = parseInput(z.object({ scheduledAt: z.coerce.date({ error: "Pick a date and time." }) }), input);
  if (Number.isNaN(scheduledAt.getTime())) throw new ValidationError("Pick a date and time.", { scheduledAt: ["Required"] });
  if (scheduledAt.getTime() < Date.now() + 60_000) throw new ValidationError("Pick a time at least a minute from now, or use “Launch now”.", { scheduledAt: ["Must be in the future"] });
  if (scheduledAt.getTime() > Date.now() + 365 * 86_400_000) throw new ValidationError("Campaigns can be scheduled at most a year ahead.", { scheduledAt: ["Too far ahead"] });
  const db = tenantDb(ctx.organizationId);
  const c = await loadCampaign(db, id);
  if (!(c.status === "DRAFT" || (c.status === "SCHEDULED" && !c.startedAt))) {
    throw new ConflictError(`This campaign is ${statusLabel(c.status)} – only drafts and scheduled campaigns can be scheduled.`);
  }
  assertReady(c);
  const res = await db.campaign.updateMany({ where: { id, status: c.status, startedAt: null }, data: { status: "SCHEDULED", scheduledAt } });
  if (!res.count) throw new ConflictError("The campaign changed in the meantime – reload the page and try again.");
  // The worker's per-minute scheduler also launches due campaigns, so a lost job cannot strand it.
  await ensureLaunchJob(id, scheduledAt.getTime() - Date.now());
  await audit(ctx, "campaign.scheduled", { type: "Campaign", id }, { name: c.name, scheduledAt: scheduledAt.toISOString(), rescheduled: c.status === "SCHEDULED" });
  return { status: "SCHEDULED" as const, scheduledAt };
}

/** SCHEDULED (not started) → DRAFT so it can be edited again. */
export async function unscheduleCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const c = await db.campaign.findFirst({ where: { id }, select: { name: true, status: true } });
  if (!c) throw new NotFoundError("Campaign");
  const res = await db.campaign.updateMany({ where: { id, status: "SCHEDULED", startedAt: null }, data: { status: "DRAFT", scheduledAt: null } });
  if (!res.count) throw new ConflictError(c.status === "SCHEDULED" ? "The campaign has already started sending." : `This campaign is ${statusLabel(c.status)}, not scheduled.`);
  await removeLaunchJob(id);
  await audit(ctx, "campaign.unscheduled", { type: "Campaign", id }, { name: c.name });
}

/** RUNNING → PAUSED: no further steps start and messages still waiting in the delivery queue are held. */
export async function pauseCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const c = await db.campaign.findFirst({ where: { id }, select: { name: true, status: true } });
  if (!c) throw new NotFoundError("Campaign");
  const res = await db.campaign.updateMany({ where: { id, status: "RUNNING" }, data: { status: "PAUSED" } });
  if (!res.count) throw new ConflictError(`Only running campaigns can be paused – this campaign is ${statusLabel(c.status)}.`);
  const held = await db.message.updateMany({ where: { campaignId: id, direction: "OUTBOUND", status: "QUEUED" }, data: { scheduledAt: HOLD_UNTIL } });
  await audit(ctx, "campaign.paused", { type: "Campaign", id }, { name: c.name, heldMessages: held.count });
  return { heldMessages: held.count };
}

/** PAUSED → RUNNING: held messages are released and every open recipient gets its step job back. */
export async function resumeCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const c = await db.campaign.findFirst({ where: { id }, select: { name: true, status: true, updatedAt: true } });
  if (!c) throw new NotFoundError("Campaign");
  const res = await db.campaign.updateMany({ where: { id, status: "PAUSED" }, data: { status: "RUNNING" } });
  if (!res.count) throw new ConflictError(`Only paused campaigns can be resumed – this campaign is ${statusLabel(c.status)}.`);
  const releaseAt = new Date(Math.max(Date.now(), c.updatedAt.getTime() + RELEASE_GRACE_MS));
  const held = await db.message.findMany({ where: { campaignId: id, direction: "OUTBOUND", status: "QUEUED", scheduledAt: { gte: HOLD_THRESHOLD } }, select: { id: true } });
  if (held.length) {
    await db.message.updateMany({ where: { id: { in: held.map((m) => m.id) }, status: "QUEUED" }, data: { scheduledAt: releaseAt } });
    for (const m of held) await scheduleDelivery({ id: m.id, scheduledAt: releaseAt });
  }
  const requeued = await requeueOpenRecipients(db, id);
  await audit(ctx, "campaign.resumed", { type: "Campaign", id }, { name: c.name, releasedMessages: held.length, requeuedRecipients: requeued });
  return { releasedMessages: held.length, releaseAt, requeuedRecipients: requeued };
}

/** SCHEDULED / RUNNING / PAUSED → CANCELLED: stops every remaining step and undelivered message. */
export async function cancelCampaign(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.manage");
  const db = tenantDb(ctx.organizationId);
  const c = await db.campaign.findFirst({ where: { id }, select: { name: true, status: true } });
  if (!c) throw new NotFoundError("Campaign");
  const res = await db.campaign.updateMany({ where: { id, status: { in: ["SCHEDULED", "RUNNING", "PAUSED"] } }, data: { status: "CANCELLED" } });
  if (!res.count) throw new ConflictError(`This campaign is ${statusLabel(c.status)} and can't be cancelled.`);
  const [recipients, messages] = await Promise.all([
    db.campaignRecipient.updateMany({ where: { campaignId: id, status: { in: ["PENDING", "ACTIVE"] } }, data: { status: "EXITED", error: "Campaign cancelled", nextRunAt: null } }),
    db.message.updateMany({ where: { campaignId: id, direction: "OUTBOUND", status: "QUEUED" }, data: { status: "CANCELLED", error: "Campaign cancelled before delivery" } }),
  ]);
  await removeLaunchJob(id);
  await audit(ctx, "campaign.cancelled", { type: "Campaign", id }, { name: c.name, previousStatus: c.status, exitedRecipients: recipients.count, cancelledMessages: messages.count });
  return { exitedRecipients: recipients.count, cancelledMessages: messages.count };
}

// ───────────────────────────── Analytics ─────────────────────────────

type MessageTotals = { total: number; sent: number; delivered: number; read: number; opened: number; clicked: number; sandbox: number; blocked: number; failed: number; queued: number; held: number; cancelled: number };
type RecipientTotals = { total: number; reached: number; delivered: number; opened: number; clicked: number; replied: number; converted: number; unsubscribed: number; unsubscribedReached: number; bounced: number };
type StepRow = { step: number; total: number; sent: number; delivered: number; opened: number; clicked: number; sandbox: number; blocked: number; failed: number; queued: number };
type DayRow = { day: string; sent: number; sandbox: number; blocked: number; failed: number; queued: number; cancelled: number };

/**
 * Campaign report computed from stored rows only (recipients, messages, tracked events).
 * "Sent" means handed to a live provider (`sentAt` is set) – sandbox messages are counted
 * separately as "Sandbox – not delivered" and engagement only counts recipients who were sent.
 */
export async function getCampaignReport(ctx: Ctx, id: string) {
  authorize(ctx, "campaigns.read");
  const orgId = ctx.organizationId;
  const db = tenantDb(orgId);
  const campaign = await db.campaign.findFirst({ where: { id }, select: { id: true, status: true, channel: true, startedAt: true, completedAt: true, createdAt: true } });
  if (!campaign) throw new NotFoundError("Campaign");
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { timezone: true } });
  const tz = safeTimeZone(org?.timezone);

  const reachedRecipients = Prisma.sql`
    SELECT cr.*, EXISTS (SELECT 1 FROM "Message" m WHERE m."campaignRecipientId" = cr.id AND m."sentAt" IS NOT NULL) AS reached
    FROM "CampaignRecipient" cr WHERE cr."organizationId" = ${orgId} AND cr."campaignId" = ${id}`;
  const outbound = Prisma.sql`m."organizationId" = ${orgId} AND m."campaignId" = ${id} AND m.direction = 'OUTBOUND'`;

  const [byStatus, waiting, messageRows, recipientRows, stepRows, dayRows, engagementRows, mode] = await Promise.all([
    db.campaignRecipient.groupBy({ by: ["status"], where: { campaignId: id }, _count: { _all: true } }),
    db.campaignRecipient.groupBy({ by: ["currentStep"], where: { campaignId: id, status: { in: ["PENDING", "ACTIVE"] } }, _count: { _all: true } }),
    prisma.$queryRaw<MessageTotals[]>(Prisma.sql`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE m."sentAt" IS NOT NULL)::int AS sent,
        count(*) FILTER (WHERE m."deliveredAt" IS NOT NULL OR m.status IN ('DELIVERED', 'READ'))::int AS delivered,
        count(*) FILTER (WHERE m."readAt" IS NOT NULL OR m.status = 'READ')::int AS read,
        count(*) FILTER (WHERE m."openedAt" IS NOT NULL)::int AS opened,
        count(*) FILTER (WHERE m."clickedAt" IS NOT NULL)::int AS clicked,
        count(*) FILTER (WHERE m.status = 'SANDBOX')::int AS sandbox,
        count(*) FILTER (WHERE m.status = 'BLOCKED')::int AS blocked,
        count(*) FILTER (WHERE m.status = 'FAILED')::int AS failed,
        count(*) FILTER (WHERE m.status IN ('QUEUED', 'SENDING', 'SCHEDULED'))::int AS queued,
        count(*) FILTER (WHERE m.status = 'QUEUED' AND m."scheduledAt" >= ${HOLD_THRESHOLD})::int AS held,
        count(*) FILTER (WHERE m.status = 'CANCELLED')::int AS cancelled
      FROM "Message" m WHERE ${outbound}`),
    prisma.$queryRaw<RecipientTotals[]>(Prisma.sql`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE r.reached)::int AS reached,
        count(*) FILTER (WHERE r.reached AND r."deliveredAt" IS NOT NULL)::int AS delivered,
        count(*) FILTER (WHERE r.reached AND r."openedAt" IS NOT NULL)::int AS opened,
        count(*) FILTER (WHERE r.reached AND r."clickedAt" IS NOT NULL)::int AS clicked,
        count(*) FILTER (WHERE r.reached AND r."repliedAt" IS NOT NULL)::int AS replied,
        count(*) FILTER (WHERE r.reached AND r."convertedAt" IS NOT NULL)::int AS converted,
        count(*) FILTER (WHERE r.status = 'UNSUBSCRIBED' OR r."unsubscribedAt" IS NOT NULL)::int AS unsubscribed,
        count(*) FILTER (WHERE r.reached AND (r.status = 'UNSUBSCRIBED' OR r."unsubscribedAt" IS NOT NULL))::int AS "unsubscribedReached",
        count(*) FILTER (WHERE r."bouncedAt" IS NOT NULL)::int AS bounced
      FROM (${reachedRecipients}) r`),
    prisma.$queryRaw<StepRow[]>(Prisma.sql`
      SELECT split_part(m."idempotencyKey", ':', 3)::int AS step,
        count(*)::int AS total,
        count(*) FILTER (WHERE m."sentAt" IS NOT NULL)::int AS sent,
        count(*) FILTER (WHERE m."deliveredAt" IS NOT NULL OR m.status IN ('DELIVERED', 'READ'))::int AS delivered,
        count(*) FILTER (WHERE m."openedAt" IS NOT NULL)::int AS opened,
        count(*) FILTER (WHERE m."clickedAt" IS NOT NULL)::int AS clicked,
        count(*) FILTER (WHERE m.status = 'SANDBOX')::int AS sandbox,
        count(*) FILTER (WHERE m.status = 'BLOCKED')::int AS blocked,
        count(*) FILTER (WHERE m.status = 'FAILED')::int AS failed,
        count(*) FILTER (WHERE m.status IN ('QUEUED', 'SENDING', 'SCHEDULED'))::int AS queued
      FROM "Message" m
      WHERE ${outbound} AND m."idempotencyKey" ~ '^cmp:[^:]+:[0-9]+$'
      GROUP BY 1 ORDER BY 1`),
    prisma.$queryRaw<DayRow[]>(Prisma.sql`
      SELECT to_char((m."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text, 'YYYY-MM-DD') AS day,
        count(*) FILTER (WHERE m."sentAt" IS NOT NULL)::int AS sent,
        count(*) FILTER (WHERE m.status = 'SANDBOX')::int AS sandbox,
        count(*) FILTER (WHERE m.status = 'BLOCKED')::int AS blocked,
        count(*) FILTER (WHERE m.status = 'FAILED' AND m."sentAt" IS NULL)::int AS failed,
        count(*) FILTER (WHERE m.status IN ('QUEUED', 'SENDING', 'SCHEDULED'))::int AS queued,
        count(*) FILTER (WHERE m.status = 'CANCELLED')::int AS cancelled
      FROM "Message" m WHERE ${outbound}
      GROUP BY 1 ORDER BY 1`),
    prisma.$queryRaw<{ day: string; metric: "opened" | "clicked" | "replied" | "converted"; n: number }[]>(Prisma.sql`
      SELECT x.day, x.metric, count(*)::int AS n FROM (
        SELECT to_char((r."openedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text, 'YYYY-MM-DD') AS day, 'opened' AS metric FROM (${reachedRecipients}) r WHERE r.reached AND r."openedAt" IS NOT NULL
        UNION ALL SELECT to_char((r."clickedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text, 'YYYY-MM-DD'), 'clicked' FROM (${reachedRecipients}) r WHERE r.reached AND r."clickedAt" IS NOT NULL
        UNION ALL SELECT to_char((r."repliedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text, 'YYYY-MM-DD'), 'replied' FROM (${reachedRecipients}) r WHERE r.reached AND r."repliedAt" IS NOT NULL
        UNION ALL SELECT to_char((r."convertedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}::text, 'YYYY-MM-DD'), 'converted' FROM (${reachedRecipients}) r WHERE r.reached AND r."convertedAt" IS NOT NULL
      ) x GROUP BY 1, 2`),
    channelMode(orgId, campaign.channel),
  ]);

  const recipientsByStatus = Object.fromEntries(RECIPIENT_STATUSES.map((s) => [s, byStatus.find((b) => b.status === s)?._count._all ?? 0])) as Record<(typeof RECIPIENT_STATUSES)[number], number>;
  const messages = messageRows[0]!;
  const recipients = recipientRows[0]!;

  // Daily series: every day from the first activity (or launch) to today/the end, zero-filled.
  const dataDays = [...dayRows.map((d) => d.day), ...engagementRows.map((e) => e.day)].sort();
  const start = [campaign.startedAt ? dayInZone(campaign.startedAt, tz) : null, dataDays[0] ?? null].filter(Boolean).sort()[0] ?? null;
  const live = campaign.status === "RUNNING" || campaign.status === "PAUSED" || campaign.status === "SCHEDULED";
  const endCandidates = [dataDays[dataDays.length - 1] ?? null, live ? dayInZone(new Date(), tz) : campaign.completedAt ? dayInZone(campaign.completedAt, tz) : null].filter(Boolean).sort();
  const end = endCandidates[endCandidates.length - 1] ?? null;
  const days = start && end ? daysBetween(start, end) : [];
  const daily = days.map((day) => {
    const d = dayRows.find((r) => r.day === day);
    const e = (metric: string) => engagementRows.find((r) => r.day === day && r.metric === metric)?.n ?? 0;
    return {
      day,
      sent: d?.sent ?? 0,
      sandbox: d?.sandbox ?? 0,
      blocked: d?.blocked ?? 0,
      failed: d?.failed ?? 0,
      queued: d?.queued ?? 0,
      cancelled: d?.cancelled ?? 0,
      opened: e("opened"),
      clicked: e("clicked"),
      replied: e("replied"),
      converted: e("converted"),
    };
  });

  return {
    mode,
    timezone: tz,
    recipientsByStatus,
    messages,
    recipients,
    steps: stepRows.map((s) => ({ ...s, waiting: waiting.find((w) => w.currentStep === s.step)?._count._all ?? 0 })),
    waitingByStep: Object.fromEntries(waiting.map((w) => [w.currentStep, w._count._all])) as Record<number, number>,
    daily,
  };
}

/** Paginated recipients of a campaign with status / engagement filters and search. */
export async function listCampaignRecipients(ctx: Ctx, id: string, params: Record<string, unknown> = {}) {
  authorize(ctx, "campaigns.read");
  const p = recipientListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  if (!(await db.campaign.findFirst({ where: { id }, select: { id: true } }))) throw new NotFoundError("Campaign");
  const sent = { messages: { some: { sentAt: { not: null } } } } satisfies Prisma.CampaignRecipientWhereInput;
  const engagement: Record<string, Prisma.CampaignRecipientWhereInput> = {
    reached: sent,
    not_reached: { messages: { none: { sentAt: { not: null } } } },
    opened: { ...sent, openedAt: { not: null } },
    clicked: { ...sent, clickedAt: { not: null } },
    replied: { ...sent, repliedAt: { not: null } },
    converted: { ...sent, convertedAt: { not: null } },
    unsubscribed: { OR: [{ status: "UNSUBSCRIBED" }, { unsubscribedAt: { not: null } }] },
    bounced: { bouncedAt: { not: null } },
  };
  const and: Prisma.CampaignRecipientWhereInput[] = [];
  if (p.engagement) and.push(engagement[p.engagement]!);
  if (p.q) {
    const contains = { contains: p.q, mode: "insensitive" as const };
    and.push({
      OR: [
        { address: contains },
        { contact: { OR: [{ firstName: contains }, { lastName: contains }] } },
        { lead: { OR: [{ firstName: contains }, { lastName: contains }] } },
      ],
    });
  }
  const where: Prisma.CampaignRecipientWhereInput = { campaignId: id, ...(p.status ? { status: p.status } : {}), ...(and.length ? { AND: and } : {}) };
  const [rows, total] = await Promise.all([
    db.campaignRecipient.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        contact: { select: { id: true, firstName: true, lastName: true } },
        lead: { select: { id: true, firstName: true, lastName: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, error: true, createdAt: true, sentAt: true } },
        _count: { select: { messages: { where: { sentAt: { not: null } } } } },
      },
    }),
    db.campaignRecipient.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize };
}

// ───────────────────────────── Suppression list ─────────────────────────────

const suppressionListSchema = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  channel: z.enum(["EMAIL", "WHATSAPP"]).optional().catch(undefined),
  reason: z.enum(SUPPRESSION_REASONS).optional().catch(undefined),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(100).catch(25),
});

const addSuppressionInput = z.object({
  channel: z.enum(["EMAIL", "WHATSAPP"], { error: "Choose email or WhatsApp." }),
  value: z.string({ error: "Enter the address." }).trim().min(1, "Enter the address.").max(320, "The address is too long."),
  reason: z.enum(SUPPRESSION_REASONS).default("MANUAL"),
  note: optionalText(500, "The note"),
});

export async function listSuppressions(ctx: Ctx, params: Record<string, unknown> = {}) {
  authorize(ctx, "campaigns.read");
  const p = suppressionListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const digits = p.q?.replace(/\D/g, "") ?? "";
  const where: Prisma.SuppressionEntryWhereInput = {
    ...(p.channel ? { channel: p.channel } : {}),
    ...(p.reason ? { reason: p.reason } : {}),
    ...(p.q
      ? { OR: [{ value: { contains: p.q.toLowerCase() } }, ...(digits.length >= 3 ? [{ value: { contains: digits } }] : []), { note: { contains: p.q, mode: "insensitive" as const } }] }
      : {}),
  };
  const [rows, total, byReason] = await Promise.all([
    db.suppressionEntry.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (p.page - 1) * p.pageSize, take: p.pageSize }),
    db.suppressionEntry.count({ where }),
    db.suppressionEntry.groupBy({ by: ["channel", "reason"], _count: { _all: true } }),
  ]);
  return {
    rows,
    total,
    page: p.page,
    pageSize: p.pageSize,
    summary: byReason.map((r) => ({ channel: r.channel, reason: r.reason, count: r._count._all })),
  };
}

/**
 * Adds an address to the suppression list. Uses the same routine as unsubscribe links and bounce
 * webhooks: consent flags on matching contacts/leads are cleared and open campaign enrolments end.
 */
export async function addSuppression(ctx: Ctx, input: unknown) {
  authorize(ctx, "campaigns.manage");
  const d = parseInput(addSuppressionInput, input);
  let value: string | null;
  if (d.channel === "EMAIL") {
    if (!z.email().safeParse(d.value).success) throw new ValidationError("Enter a valid email address.", { value: ["Invalid email address"] });
    value = normalizeEmail(d.value);
  } else {
    value = normalizePhone(d.value);
    if (!value || value.length < 8 || value.length > 15) throw new ValidationError("Enter a mobile number with country code, e.g. +91 98765 43210.", { value: ["Invalid phone number"] });
  }
  if (!value) throw new ValidationError("Enter the address.", { value: ["Required"] });
  const db = tenantDb(ctx.organizationId);
  const existing = await db.suppressionEntry.findFirst({ where: { channel: d.channel, value } });
  if (existing) {
    throw new ConflictError(`${value} is already on the ${d.channel === "EMAIL" ? "email" : "WhatsApp"} suppression list (${SUPPRESSION_REASON_LABEL[existing.reason]?.toLowerCase() ?? existing.reason.toLowerCase()}).`);
  }
  const match = d.channel === "EMAIL" ? { emailNormalized: value, emailOptIn: true } : { phoneNormalized: value, whatsappOptIn: true };
  const [contacts, leads, enrolments] = await Promise.all([
    db.contact.count({ where: match }),
    db.lead.count({ where: match }),
    db.campaignRecipient.count({ where: { address: value, status: { in: ["PENDING", "ACTIVE"] } } }),
  ]);
  await suppressAddress(ctx.organizationId, d.channel, value, d.reason, d.note ?? undefined);
  const entry = await db.suppressionEntry.findFirst({ where: { channel: d.channel, value } });
  if (!entry) throw new Error("Suppression entry was not created");
  await audit(ctx, "suppression.added", { type: "SuppressionEntry", id: entry.id }, { channel: d.channel, reason: d.reason, address: maskAddress(d.channel, value), consentWithdrawnOn: { contacts, leads }, stoppedEnrolments: enrolments });
  return { entry, effects: { contacts, leads, enrolments } };
}

/**
 * Removes an entry. Opt-outs (unsubscribed, spam complaint) can only be removed when the user
 * confirms consent was re-obtained; removal never re-enables consent flags on records.
 */
export async function removeSuppression(ctx: Ctx, id: string, input: unknown = {}) {
  authorize(ctx, "campaigns.manage");
  const { consentReobtained } = parseInput(z.object({ consentReobtained: z.boolean().default(false) }), input ?? {});
  const db = tenantDb(ctx.organizationId);
  const entry = await db.suppressionEntry.findFirst({ where: { id } });
  if (!entry) throw new NotFoundError("Suppression entry");
  const optOut = entry.reason === "UNSUBSCRIBED" || entry.reason === "COMPLAINED";
  if (optOut && !consentReobtained) {
    throw new ValidationError(
      `${entry.reason === "UNSUBSCRIBED" ? "This person unsubscribed" : "This person reported your messages as spam"}. Confirm that you have obtained their consent again before removing the entry.`,
      { consentReobtained: ["Confirmation required"] },
    );
  }
  await db.suppressionEntry.delete({ where: { id } });
  await audit(ctx, "suppression.removed", { type: "SuppressionEntry", id }, { channel: entry.channel, reason: entry.reason, address: maskAddress(entry.channel, entry.value), consentReobtained: optOut ? true : undefined });
}

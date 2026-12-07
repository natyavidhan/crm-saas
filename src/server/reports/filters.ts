/**
 * Report filters: parses URL/query params into a validated, tenant-checked filter set and decides
 * whose records a report covers. Users with `reports.read.all` see the organisation (optionally
 * one member); users with only `reports.read.own` always see their own records.
 */
import { differenceInCalendarDays, endOfDay, format, startOfDay, startOfMonth, subDays, subMonths } from "date-fns";
import { prisma, tenantDb } from "@/server/db";
import { can, type Ctx } from "@/server/context";
import { ForbiddenError } from "@/server/errors";
import { calendarDateInTimeZone } from "@/server/commerce/numbering";
import { resolveRange } from "./dashboard";
import { buildBuckets, pickGranularity, type Granularity, type TimeBucket } from "./math";
import { REPORTS, type RangePresetKey, type ReportKey } from "./types";

export const RANGE_PRESETS: { value: RangePresetKey; label: string; title: string }[] = [
  { value: "7d", label: "7D", title: "Last 7 days" },
  { value: "30d", label: "30D", title: "Last 30 days" },
  { value: "90d", label: "90D", title: "Last 90 days" },
  { value: "mtd", label: "MTD", title: "Month to date" },
  { value: "qtd", label: "QTD", title: "Quarter to date" },
  { value: "ytd", label: "YTD", title: "Year to date" },
  { value: "12m", label: "12M", title: "Last 12 months" },
];

/** Longest custom range accepted (keeps bucket lists and scans bounded). */
const MAX_RANGE_DAYS = 3660;

export interface ReportRange {
  preset: RangePresetKey;
  from: Date;
  to: Date;
  prevFrom: Date;
  prevTo: Date;
  label: string;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "yyyy-mm-dd" → local midnight (null when malformed or a roll-over like 2026-02-31). */
function parseLocalDate(value: string | undefined): Date | null {
  const m = value ? DATE_RE.exec(value.trim()) : null;
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d;
}

function withPrevious(preset: RangePresetKey, from: Date, to: Date, label: string): ReportRange {
  const days = differenceInCalendarDays(to, from) + 1;
  const prevTo = endOfDay(subDays(from, 1));
  const prevFrom = startOfDay(subDays(from, days));
  return { preset, from, to, prevFrom, prevTo, label };
}

/** Date range for a report: the overview presets plus "last 12 months" and validated custom dates. */
export function resolveReportRange(preset: string | undefined, fromRaw: string | undefined, toRaw: string | undefined, fallback: RangePresetKey, now = new Date()): ReportRange {
  const valid = ["7d", "30d", "90d", "mtd", "qtd", "ytd", "12m", "custom"].includes(preset ?? "");
  const p = (valid ? preset : fallback) as RangePresetKey;
  if (p === "custom") {
    const f = parseLocalDate(fromRaw);
    const t = parseLocalDate(toRaw);
    if (f && t) {
      let from = startOfDay(f < t ? f : t);
      const to = endOfDay(f < t ? t : f);
      let clamped = false;
      if (differenceInCalendarDays(to, from) + 1 > MAX_RANGE_DAYS) {
        from = startOfDay(subDays(to, MAX_RANGE_DAYS - 1));
        clamped = true;
      }
      return withPrevious("custom", from, to, `${format(from, "d MMM yyyy")} – ${format(to, "d MMM yyyy")}${clamped ? " (limited to 10 years)" : ""}`);
    }
    return resolveReportRange(fallback, undefined, undefined, fallback === "custom" ? "30d" : fallback, now);
  }
  if (p === "12m") return withPrevious("12m", startOfMonth(subMonths(now, 11)), endOfDay(now), "Last 12 months");
  const r = resolveRange(p, undefined, undefined, now);
  return { preset: p, from: r.from, to: r.to, prevFrom: r.prevFrom, prevTo: r.prevTo, label: r.label };
}

/** Calendar date (UTC midnight) of a local instant – for date-only columns such as invoice dates. */
export function toDateOnly(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

export type ScopeKind = "organization" | "member" | "own";

export interface ResolvedFilters {
  range: ReportRange;
  granularity: Granularity;
  buckets: TimeBucket[];
  /** Calendar-date bounds of the range for date-only columns (invoice/payment dates). */
  dateFrom: Date;
  dateTo: Date;
  /** Record owner the report is restricted to (own scope or member filter); null = whole organisation. */
  ownerId: string | null;
  scope: { kind: ScopeKind; label: string };
  pipeline: { id: string; name: string } | null;
  source: { id: string; name: string } | null;
  channel: "EMAIL" | "WHATSAPP" | null;
  /** Normalised query params (only valid ones) – used for export links. */
  params: Record<string, string>;
  summary: { label: string; value: string }[];
}

export interface ReportContext {
  ctx: Ctx;
  org: { id: string; name: string; currency: string; timezone: string };
  f: ResolvedFilters;
  now: Date;
  /** Organisation's calendar date today (UTC midnight), as used by the invoices module. */
  today: Date;
  /** Process time zone used for bucketing timestamps in SQL (same zone as the date presets). */
  tz: string;
}

/** Throws unless the user may open reports at all. */
export function assertReportAccess(ctx: Ctx) {
  if (!can(ctx, "reports.read.all") && !can(ctx, "reports.read.own")) throw new ForbiddenError("You don't have access to reports.");
}

export function hasOrgWideReports(ctx: Ctx): boolean {
  return can(ctx, "reports.read.all");
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

/** Validates filters against the organisation and resolves the scope. */
export async function resolveReportContext(ctx: Ctx, key: ReportKey, raw: Record<string, string | string[] | undefined>, now = new Date()): Promise<ReportContext> {
  assertReportAccess(ctx);
  const meta = REPORTS[key];
  const orgWide = hasOrgWideReports(ctx);
  if (!orgWide && !ctx.userId) throw new ForbiddenError("Personal reports need a signed-in user.");
  const db = tenantDb(ctx.organizationId);

  const range = resolveReportRange(one(raw.range), one(raw.from), one(raw.to), meta.defaultRange, now);
  const ownerParam = orgWide && meta.filters.includes("owner") ? one(raw.owner) : undefined;
  const pipelineParam = meta.filters.includes("pipeline") ? one(raw.pipeline) : undefined;
  const sourceParam = meta.filters.includes("source") ? one(raw.source) : undefined;
  const channelParam = meta.filters.includes("channel") ? one(raw.channel) : undefined;

  const [org, owner, self, pipeline, source] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { id: true, name: true, currency: true, timezone: true } }),
    ownerParam
      ? prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: ownerParam }, select: { userId: true, user: { select: { name: true } } } })
      : null,
    !orgWide && ctx.userId ? prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }) : null,
    pipelineParam ? db.pipeline.findFirst({ where: { id: pipelineParam }, select: { id: true, name: true } }) : null,
    sourceParam ? db.leadSource.findFirst({ where: { id: sourceParam }, select: { id: true, name: true } }) : null,
  ]);
  const channel = channelParam === "EMAIL" || channelParam === "WHATSAPP" ? channelParam : null;

  let ownerId: string | null = null;
  let scope: ResolvedFilters["scope"] = { kind: "organization", label: "Whole organisation" };
  if (!orgWide) {
    ownerId = ctx.userId;
    scope = { kind: "own", label: `Only your records (${self?.name ?? "you"})` };
  } else if (owner) {
    ownerId = owner.userId;
    scope = { kind: "member", label: owner.user.name };
  }

  const params: Record<string, string> = { range: range.preset };
  if (range.preset === "custom") {
    params.from = format(range.from, "yyyy-MM-dd");
    params.to = format(range.to, "yyyy-MM-dd");
  }
  if (owner) params.owner = owner.userId;
  if (pipeline) params.pipeline = pipeline.id;
  if (source) params.source = source.id;
  if (channel) params.channel = channel;

  const granularity = pickGranularity(range.from, range.to);
  const summary = [
    { label: "Period", value: `${range.label} (${format(range.from, "d MMM yyyy")} – ${format(range.to, "d MMM yyyy")})` },
    { label: "Records", value: scope.label },
    ...(pipeline ? [{ label: "Pipeline", value: pipeline.name }] : []),
    ...(source ? [{ label: "Lead source", value: source.name }] : []),
    ...(channel ? [{ label: "Channel", value: channel === "EMAIL" ? "Email" : "WhatsApp" }] : []),
  ];

  return {
    ctx,
    org,
    now,
    today: calendarDateInTimeZone(org.timezone, now),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    f: {
      range,
      granularity,
      buckets: buildBuckets(range.from, range.to, granularity),
      dateFrom: toDateOnly(range.from),
      dateTo: toDateOnly(range.to),
      ownerId,
      scope,
      pipeline,
      source,
      channel,
      params,
      summary,
    },
  };
}

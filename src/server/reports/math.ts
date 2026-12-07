/**
 * Pure helpers behind the report calculations (no database, no server imports) – rates, time
 * buckets, aging buckets, cohort and funnel arithmetic. Unit-tested in tests/unit/report-math.test.ts.
 * Calendar maths uses the process time zone (`TZ`), the same zone the date-range presets use.
 */
import {
  addDays,
  addMonths,
  addWeeks,
  differenceInCalendarDays,
  endOfDay,
  endOfMonth,
  endOfWeek,
  format,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";

export function round(value: number, decimals = 2): number {
  const f = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * f) / f;
}

/** `part / whole` as a percentage, or null when the whole is zero (no basis for a rate). */
export function ratePct(part: number, whole: number): number | null {
  if (!whole) return null;
  return round((part / whole) * 100, 1);
}

/** % change from `prev` to `curr`; 0 when both are zero, null when there is nothing to compare with. */
export function pctChange(curr: number, prev: number): number | null {
  if (prev === 0) return curr === 0 ? 0 : null;
  return round(((curr - prev) / Math.abs(prev)) * 100, 1);
}

/** Average of `total / count`, or null when count is zero. */
export function avg(total: number, count: number, decimals = 2): number | null {
  return count ? round(total / count, decimals) : null;
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/** Deal value weighted by its win probability (0–100, clamped). */
export function weightedValue(value: number, probability: number | null | undefined): number {
  const p = Math.min(100, Math.max(0, probability ?? 0));
  return round((value * p) / 100, 2);
}

// ───────────────────────────── Time buckets ─────────────────────────────

export type Granularity = "day" | "week" | "month";

/** Day buckets up to a month, weeks up to ~6 months, months beyond. */
export function pickGranularity(from: Date, to: Date): Granularity {
  const days = differenceInCalendarDays(to, from) + 1;
  if (days <= 31) return "day";
  if (days <= 184) return "week";
  return "month";
}

export interface TimeBucket {
  /** yyyy-MM-dd of the bucket start (weeks start on Monday, like PostgreSQL `date_trunc('week')`). */
  key: string;
  label: string;
  start: Date;
  end: Date;
  /** The bucket extends beyond the selected period, so only part of it is counted. */
  partial: boolean;
}

/** Every bucket overlapping [from, to], in order, flagged when only partly inside the range. */
export function buildBuckets(from: Date, to: Date, granularity: Granularity): TimeBucket[] {
  const buckets: TimeBucket[] = [];
  const first = granularity === "day" ? startOfDay(from) : granularity === "week" ? startOfWeek(from, { weekStartsOn: 1 }) : startOfMonth(from);
  for (let start = first, i = 0; start <= to && i < 1000; i++) {
    const end = granularity === "day" ? endOfDay(start) : granularity === "week" ? endOfWeek(start, { weekStartsOn: 1 }) : endOfMonth(start);
    const label = granularity === "month" ? format(start, "MMM yyyy") : granularity === "week" ? `Week of ${format(start, "d MMM")}` : format(start, "d MMM");
    buckets.push({ key: format(start, "yyyy-MM-dd"), label, start, end, partial: start < startOfDay(from) || end > endOfDay(to) });
    start = granularity === "day" ? addDays(start, 1) : granularity === "week" ? addWeeks(start, 1) : addMonths(start, 1);
  }
  return buckets;
}

/** Label used in tables/charts: partial buckets get an asterisk explained in the notes. */
export function bucketLabel(b: TimeBucket): string {
  return b.partial ? `${b.label}*` : b.label;
}

// ───────────────────────────── Months & cohorts ─────────────────────────────

/** "yyyy-MM" → months since year 0 (for differences). */
function monthIndex(key: string): number {
  const [y, m] = key.split("-").map(Number);
  return y! * 12 + (m! - 1);
}

/** Whole months from `fromKey` to `toKey` ("yyyy-MM"). */
export function monthsBetween(fromKey: string, toKey: string): number {
  return monthIndex(toKey) - monthIndex(fromKey);
}

/** "yyyy-MM" shifted by `n` months. */
export function addMonthsToKey(key: string, n: number): string {
  const idx = monthIndex(key) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** "yyyy-MM" of a calendar date stored as UTC midnight. */
export function utcMonthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return format(new Date(y!, m! - 1, 1), "MMM yyyy");
}

export interface CohortRow {
  cohort: string;
  size: number;
  /** Share (%) of the cohort with a payment in month offset k (index = k). null = month not reached yet. */
  offsets: (number | null)[];
  /** Customers with at least one payment in a month after the cohort month. */
  laterAny: number;
}

/**
 * Builds the cohort matrix.
 * @param sizes      cohort month ("yyyy-MM") → customers in the cohort
 * @param actives    rows of (cohort, payment month, distinct paying customers)
 * @param laterAny   cohort → customers with any payment after the cohort month
 * @param currentKey the current month ("yyyy-MM"); later offsets are null (not reached yet)
 * @param maxOffset  number of month offsets after the cohort month to include
 */
export function cohortMatrix(
  sizes: Map<string, number>,
  actives: { cohort: string; month: string; customers: number }[],
  laterAny: Map<string, number>,
  currentKey: string,
  maxOffset: number,
): CohortRow[] {
  return [...sizes.keys()].sort().map((cohort) => {
    const size = sizes.get(cohort) ?? 0;
    const offsets: (number | null)[] = [];
    for (let k = 0; k <= maxOffset; k++) {
      if (monthsBetween(cohort, currentKey) < k) {
        offsets.push(null);
        continue;
      }
      const active = actives.filter((a) => a.cohort === cohort && monthsBetween(cohort, a.month) === k).reduce((s, a) => s + a.customers, 0);
      offsets.push(size ? round((active / size) * 100, 1) : null);
    }
    return { cohort, size, offsets, laterAny: laterAny.get(cohort) ?? 0 };
  });
}

// ───────────────────────────── Aging & response buckets ─────────────────────────────

export const AGING_BUCKETS = ["Not yet due", "1–30 days overdue", "31–60 days overdue", "61–90 days overdue", "90+ days overdue"] as const;

/** Index into AGING_BUCKETS for an open invoice that is `daysOverdue` days past its due date. */
export function agingBucketIndex(daysOverdue: number | null): number {
  if (daysOverdue === null || daysOverdue <= 0) return 0;
  if (daysOverdue <= 30) return 1;
  if (daysOverdue <= 60) return 2;
  if (daysOverdue <= 90) return 3;
  return 4;
}

export const RESPONSE_BUCKETS = ["Within 1 hour", "1–4 hours", "4–24 hours", "1–3 days", "More than 3 days", "Not followed up yet"] as const;

/** Index into RESPONSE_BUCKETS for a lead first followed up after `hours` (null = not yet). */
export function responseBucketIndex(hours: number | null): number {
  if (hours === null) return 5;
  if (hours <= 1) return 0;
  if (hours <= 4) return 1;
  if (hours <= 24) return 2;
  if (hours <= 72) return 3;
  return 4;
}

// ───────────────────────────── Funnel ─────────────────────────────

export interface FunnelStep {
  label: string;
  reached: number;
  /** Share of the first step (%). */
  ofFirst: number | null;
  /** Share of the previous step (%) – stage-to-stage conversion. */
  fromPrevious: number | null;
}

/**
 * Turns "furthest step reached" counts into a cumulative funnel: a lead whose furthest step is i
 * counts as having reached every step ≤ i.
 * @param labels   step labels in funnel order
 * @param furthest furthest step index → number of leads
 */
export function funnelSteps(labels: string[], furthest: Map<number, number>): FunnelStep[] {
  const reached = labels.map((_, i) => [...furthest.entries()].filter(([idx]) => idx >= i).reduce((s, [, n]) => s + n, 0));
  return labels.map((label, i) => ({
    label,
    reached: reached[i]!,
    ofFirst: ratePct(reached[i]!, reached[0] ?? 0),
    fromPrevious: i === 0 ? null : ratePct(reached[i]!, reached[i - 1]!),
  }));
}

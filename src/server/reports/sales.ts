import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { avg, bucketLabel, pctChange, ratePct, round } from "./math";
import { andEq, query, sql, tsBucket, userNames } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";
import { formatValue } from "./format";

type Summary = {
  won: number;
  won_value: number;
  cycle_seconds: number | null;
  lost: number;
  lost_value: number;
  prev_won: number;
  prev_won_value: number;
  prev_lost: number;
};

/** Sales: deals won (count/value) by period, owner and pipeline; deal size; sales cycle; win rate; lost reasons. */
export async function salesReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, tz } = rc;
  const org = ctx.organizationId;
  const { from, to, prevFrom, prevTo } = f.range;
  const scope = sql`${andEq(sql`d."ownerId"`, f.ownerId)} ${andEq(sql`d."pipelineId"`, f.pipeline?.id)}`;
  const won = sql`d.status = 'WON' AND d."wonAt" BETWEEN ${from} AND ${to}`;
  const lost = sql`d.status = 'LOST' AND d."lostAt" BETWEEN ${from} AND ${to}`;
  const closedInRange = sql`((${won}) OR (${lost}))`;

  const [summary, byPeriod, byOwner, byPipeline, byReason, pipelines, reasons] = await Promise.all([
    query<Summary>(sql`
      SELECT
        count(*) FILTER (WHERE ${won})::int AS won,
        COALESCE(sum(d.value) FILTER (WHERE ${won}), 0)::float8 AS won_value,
        avg(EXTRACT(EPOCH FROM (d."wonAt" - d."createdAt"))) FILTER (WHERE ${won})::float8 AS cycle_seconds,
        count(*) FILTER (WHERE ${lost})::int AS lost,
        COALESCE(sum(d.value) FILTER (WHERE ${lost}), 0)::float8 AS lost_value,
        count(*) FILTER (WHERE d.status = 'WON' AND d."wonAt" BETWEEN ${prevFrom} AND ${prevTo})::int AS prev_won,
        COALESCE(sum(d.value) FILTER (WHERE d.status = 'WON' AND d."wonAt" BETWEEN ${prevFrom} AND ${prevTo}), 0)::float8 AS prev_won_value,
        count(*) FILTER (WHERE d.status = 'LOST' AND d."lostAt" BETWEEN ${prevFrom} AND ${prevTo})::int AS prev_lost
      FROM "Deal" d
      WHERE d."organizationId" = ${org} AND d.status IN ('WON', 'LOST') ${scope}
        AND (d."wonAt" BETWEEN ${prevFrom} AND ${to} OR d."lostAt" BETWEEN ${prevFrom} AND ${to})`),
    query<{ bucket: string; won: number; won_value: number; lost: number }>(sql`
      SELECT ${tsBucket(sql`COALESCE(d."wonAt", d."lostAt")`, f.granularity, tz)} AS bucket,
        count(*) FILTER (WHERE d.status = 'WON')::int AS won,
        COALESCE(sum(d.value) FILTER (WHERE d.status = 'WON'), 0)::float8 AS won_value,
        count(*) FILTER (WHERE d.status = 'LOST')::int AS lost
      FROM "Deal" d
      WHERE d."organizationId" = ${org} ${scope} AND ${closedInRange}
      GROUP BY 1`),
    query<{ owner_id: string | null; won: number; won_value: number; lost: number; cycle_seconds: number | null }>(sql`
      SELECT d."ownerId" AS owner_id,
        count(*) FILTER (WHERE d.status = 'WON')::int AS won,
        COALESCE(sum(d.value) FILTER (WHERE d.status = 'WON'), 0)::float8 AS won_value,
        count(*) FILTER (WHERE d.status = 'LOST')::int AS lost,
        avg(EXTRACT(EPOCH FROM (d."wonAt" - d."createdAt"))) FILTER (WHERE d.status = 'WON')::float8 AS cycle_seconds
      FROM "Deal" d
      WHERE d."organizationId" = ${org} ${scope} AND ${closedInRange}
      GROUP BY 1`),
    query<{ pipeline_id: string; won: number; won_value: number; lost: number }>(sql`
      SELECT d."pipelineId" AS pipeline_id,
        count(*) FILTER (WHERE d.status = 'WON')::int AS won,
        COALESCE(sum(d.value) FILTER (WHERE d.status = 'WON'), 0)::float8 AS won_value,
        count(*) FILTER (WHERE d.status = 'LOST')::int AS lost
      FROM "Deal" d
      WHERE d."organizationId" = ${org} ${scope} AND ${closedInRange}
      GROUP BY 1`),
    query<{ reason_id: string | null; lost: number; lost_value: number }>(sql`
      SELECT d."lostReasonId" AS reason_id, count(*)::int AS lost, COALESCE(sum(d.value), 0)::float8 AS lost_value
      FROM "Deal" d
      WHERE d."organizationId" = ${org} ${scope} AND ${lost}
      GROUP BY 1`),
    tenantDb(org).pipeline.findMany({ select: { id: true, name: true } }),
    tenantDb(org).lostReason.findMany({ select: { id: true, name: true } }),
  ]);

  const s = summary[0]!;
  const names = await userNames(byOwner.map((r) => r.owner_id));
  const cycleDays = s.cycle_seconds === null ? null : round(s.cycle_seconds / 86_400, 1);

  const periodRows = f.buckets.map((b) => {
    const r = byPeriod.find((x) => x.bucket === b.key);
    return { period: bucketLabel(b), won: r?.won ?? 0, won_value: round(r?.won_value ?? 0), lost: r?.lost ?? 0 };
  });

  const ownerRows = byOwner
    .map((r) => ({
      owner: r.owner_id ? (names.get(r.owner_id) ?? "Former member") : "Unassigned",
      won: r.won,
      won_value: round(r.won_value),
      avg_size: avg(r.won_value, r.won),
      lost: r.lost,
      win_rate: ratePct(r.won, r.won + r.lost),
      cycle_days: r.cycle_seconds === null ? null : round(r.cycle_seconds / 86_400, 1),
    }))
    .sort((a, b) => b.won_value - a.won_value || b.won - a.won || a.owner.localeCompare(b.owner));

  const pipelineRows = byPipeline
    .map((r) => ({
      pipeline: pipelines.find((p) => p.id === r.pipeline_id)?.name ?? "Deleted pipeline",
      won: r.won,
      won_value: round(r.won_value),
      avg_size: avg(r.won_value, r.won),
      lost: r.lost,
      win_rate: ratePct(r.won, r.won + r.lost),
    }))
    .sort((a, b) => b.won_value - a.won_value || b.won - a.won);

  const reasonRows = byReason
    .map((r) => ({ reason: r.reason_id ? (reasons.find((x) => x.id === r.reason_id)?.name ?? "Deleted reason") : "No reason recorded", lost: r.lost, lost_value: round(r.lost_value) }))
    .sort((a, b) => b.lost - a.lost || b.lost_value - a.lost_value);

  const partial = f.buckets.some((b) => b.partial);
  return baseReport(rc, "sales", {
    empty: s.won + s.lost === 0,
    kpis: [
      { id: "won", label: "Deals won", value: s.won, format: "count", change: pctChange(s.won, s.prev_won), upIsGood: true, hint: `${s.prev_won} in the previous period` },
      { id: "won_value", label: "Won value", value: round(s.won_value), format: "money", change: pctChange(s.won_value, s.prev_won_value), upIsGood: true },
      { id: "avg_size", label: "Average deal size", value: avg(s.won_value, s.won), format: "money", hint: "Won value ÷ deals won" },
      { id: "cycle", label: "Average sales cycle", value: cycleDays, format: "days", hint: "Deal created → won" },
      { id: "win_rate", label: "Win rate", value: ratePct(s.won, s.won + s.lost), format: "percent", hint: `${s.won} won of ${s.won + s.lost} closed` },
      { id: "lost", label: "Deals lost", value: s.lost, format: "count", hint: `${formatValue(round(s.lost_value), "money", rc.org.currency)} in value`, change: pctChange(s.lost, s.prev_lost), upIsGood: false },
    ],
    sections: [
      {
        id: "by-period",
        title: `Deals won by ${f.granularity}`,
        description: "Value of deals won in each period, with won and lost counts.",
        width: "full",
        chart: { kind: "columns", xKey: "period", series: [{ key: "won_value", label: "Won value" }], format: "money" },
        table: {
          columns: [
            { key: "period", label: "Period", format: "text" },
            { key: "won", label: "Deals won", format: "count" },
            { key: "won_value", label: "Won value", format: "money" },
            { key: "lost", label: "Deals lost", format: "count" },
          ],
          rows: periodRows,
          total: { period: "Total", won: s.won, won_value: round(s.won_value), lost: s.lost },
          emptyText: "No deals were won or lost in this period.",
        },
      },
      {
        id: "by-owner",
        title: "By owner",
        description: "Deals closed in the period, grouped by deal owner.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "owner", valueKey: "won_value", format: "money", valueLabel: "Won value" },
        table: {
          columns: [
            { key: "owner", label: "Owner", format: "text" },
            { key: "won", label: "Won", format: "count" },
            { key: "won_value", label: "Won value", format: "money" },
            { key: "avg_size", label: "Avg. deal size", format: "money" },
            { key: "lost", label: "Lost", format: "count" },
            { key: "win_rate", label: "Win rate", format: "percent" },
            { key: "cycle_days", label: "Avg. cycle", format: "days" },
          ],
          rows: ownerRows,
          emptyText: "No closed deals in this period.",
        },
      },
      {
        id: "by-pipeline",
        title: "By pipeline",
        description: "Deals closed in the period, grouped by pipeline.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "pipeline", valueKey: "won_value", format: "money", valueLabel: "Won value" },
        table: {
          columns: [
            { key: "pipeline", label: "Pipeline", format: "text" },
            { key: "won", label: "Won", format: "count" },
            { key: "won_value", label: "Won value", format: "money" },
            { key: "avg_size", label: "Avg. deal size", format: "money" },
            { key: "lost", label: "Lost", format: "count" },
            { key: "win_rate", label: "Win rate", format: "percent" },
          ],
          rows: pipelineRows,
          emptyText: "No closed deals in this period.",
        },
      },
      {
        id: "lost-reasons",
        title: "Lost deals by reason",
        description: "Deals marked lost in the period and the reason recorded.",
        width: "full",
        chart: { kind: "bar-list", labelKey: "reason", valueKey: "lost", format: "count", valueLabel: "Deals lost" },
        table: {
          columns: [
            { key: "reason", label: "Reason", format: "text" },
            { key: "lost", label: "Deals lost", format: "count" },
            { key: "lost_value", label: "Value lost", format: "money" },
          ],
          rows: reasonRows,
          total: reasonRows.length ? { reason: "Total", lost: s.lost, lost_value: round(s.lost_value) } : null,
          emptyText: "No deals were lost in this period.",
        },
      },
    ],
    notes: [
      "Won and lost deals are counted on the date they were marked won or lost (archived deals included).",
      "Win rate = deals won ÷ (deals won + deals lost) in the period. Sales cycle = time from deal creation to the win.",
      "Changes compare with the previous period of the same length.",
      ...(partial ? ["* The first or last period is only partly inside the selected dates; only days inside the range are counted."] : []),
    ],
  });
}

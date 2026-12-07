import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { addMonthsToKey, monthLabel, ratePct, round, utcMonthKey } from "./math";
import { andEq, query, sql, userNames } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";
import { formatValue } from "./format";

const MONTHS = 6;
/** SQL: win probability used for weighting – the deal's own override, else its stage's probability. */
const PROBABILITY = sql`LEAST(100, GREATEST(0, COALESCE(d.probability, ps.probability)))`;

/** Forecasting: probability-weighted open pipeline by expected close month (next 6 months) – a projection. */
export async function forecastReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, today } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;
  const scope = sql`${andEq(sql`d."ownerId"`, f.ownerId)} ${andEq(sql`d."pipelineId"`, f.pipeline?.id)}`;
  const open = sql`
    FROM "Deal" d JOIN "PipelineStage" ps ON ps.id = d."stageId" AND ps."organizationId" = ${org}
    WHERE d."organizationId" = ${org} AND d.status = 'OPEN' AND d."archivedAt" IS NULL ${scope}`;
  const firstKey = utcMonthKey(today);
  const keys = Array.from({ length: MONTHS }, (_, i) => addMonthsToKey(firstKey, i));
  const windowEnd = addMonthsToKey(firstKey, MONTHS); // exclusive
  const windowEndDate = new Date(Date.UTC(Number(windowEnd.slice(0, 4)), Number(windowEnd.slice(5, 7)) - 1, 1));
  const inWindow = sql`d."expectedCloseDate"::date >= ${today}::date AND d."expectedCloseDate" < ${windowEndDate}`;

  const [byBucket, byOwner, byStage, history, pipelines] = await Promise.all([
    query<{ bucket: string; deals: number; value: number; weighted: number }>(sql`
      SELECT CASE
          WHEN d."expectedCloseDate" IS NULL THEN 'none'
          WHEN d."expectedCloseDate"::date < ${today}::date THEN 'overdue'
          ELSE to_char(d."expectedCloseDate", 'YYYY-MM') END AS bucket,
        count(*)::int AS deals, COALESCE(sum(d.value), 0)::float8 AS value,
        COALESCE(sum(d.value * ${PROBABILITY} / 100.0), 0)::float8 AS weighted
      ${open}
      GROUP BY 1`),
    query<{ owner_id: string | null; deals: number; value: number; weighted: number }>(sql`
      SELECT d."ownerId" AS owner_id, count(*)::int AS deals, COALESCE(sum(d.value), 0)::float8 AS value,
        COALESCE(sum(d.value * ${PROBABILITY} / 100.0), 0)::float8 AS weighted
      ${open} AND ${inWindow}
      GROUP BY 1`),
    query<{ pipeline_id: string; stage: string; position: number; probability: number; deals: number; value: number; weighted: number }>(sql`
      SELECT d."pipelineId" AS pipeline_id, ps.name AS stage, ps.position, ps.probability, count(*)::int AS deals,
        COALESCE(sum(d.value), 0)::float8 AS value, COALESCE(sum(d.value * ${PROBABILITY} / 100.0), 0)::float8 AS weighted
      ${open} AND ${inWindow}
      GROUP BY 1, 2, 3, 4`),
    query<{ won: number; lost: number }>(sql`
      SELECT count(*) FILTER (WHERE d.status = 'WON' AND d."wonAt" BETWEEN ${from} AND ${to})::int AS won,
        count(*) FILTER (WHERE d.status = 'LOST' AND d."lostAt" BETWEEN ${from} AND ${to})::int AS lost
      FROM "Deal" d
      WHERE d."organizationId" = ${org} AND d.status IN ('WON', 'LOST') ${scope}`),
    tenantDb(org).pipeline.findMany({ select: { id: true, name: true } }),
  ]);

  const get = (bucket: string) => byBucket.find((b) => b.bucket === bucket);
  const monthRows = keys.map((k, i) => {
    const b = get(k);
    return { month: i === 0 ? `${monthLabel(k)} (from today)` : monthLabel(k), deals: b?.deals ?? 0, value: round(b?.value ?? 0), weighted: round(b?.weighted ?? 0) };
  });
  const later = byBucket.filter((b) => /^\d{4}-\d{2}$/.test(b.bucket) && b.bucket >= windowEnd);
  const sumOf = (rows: { deals: number; value: number; weighted: number }[]) => ({
    deals: rows.reduce((s, r) => s + r.deals, 0),
    value: round(rows.reduce((s, r) => s + r.value, 0)),
    weighted: round(rows.reduce((s, r) => s + r.weighted, 0)),
  });
  const windowTotal = sumOf(monthRows);
  const overdue = get("overdue");
  const none = get("none");
  const laterTotal = sumOf(later);
  const allOpen = sumOf(byBucket);
  const h = history[0]!;
  const names = await userNames(byOwner.map((r) => r.owner_id));
  const multiplePipelines = new Set(byStage.map((s) => s.pipeline_id)).size > 1;

  return baseReport(rc, "forecast", {
    empty: allOpen.deals === 0,
    callouts: [
      {
        tone: "info",
        text: "Projection, not a commitment: each open deal's value is weighted by its win probability (the deal's own probability when set, otherwise its stage's probability) and placed in its expected close month.",
      },
    ],
    kpis: [
      { id: "weighted", label: `Weighted forecast (next ${MONTHS} months)`, value: windowTotal.weighted, format: "money", hint: "Projection" },
      { id: "pipeline", label: "Pipeline closing in window", value: windowTotal.value, format: "money", hint: `${windowTotal.deals} open deal(s), unweighted` },
      { id: "overdue", label: "Past expected close date", value: overdue?.deals ?? 0, format: "count", hint: `${formatValue(round(overdue?.value ?? 0), "money", rc.org.currency)} open – needs a new date or an outcome` },
      { id: "no_date", label: "Open deals without a close date", value: none?.deals ?? 0, format: "count", hint: "Not included in the forecast" },
      { id: "win_rate", label: "Historical win rate", value: ratePct(h.won, h.won + h.lost), format: "percent", hint: `${h.won} won of ${h.won + h.lost} closed in the selected period` },
    ],
    sections: [
      {
        id: "by-month",
        title: "Weighted pipeline by expected close month",
        description: `Open deals expected to close in the next ${MONTHS} months – total value and probability-weighted value.`,
        width: "full",
        chart: {
          kind: "columns",
          xKey: "month",
          series: [
            { key: "value", label: "Pipeline value" },
            { key: "weighted", label: "Weighted value" },
          ],
          format: "money",
        },
        table: {
          columns: [
            { key: "month", label: "Expected close", format: "text" },
            { key: "deals", label: "Open deals", format: "count" },
            { key: "value", label: "Pipeline value", format: "money" },
            { key: "weighted", label: "Weighted value", format: "money" },
          ],
          rows: [
            ...monthRows,
            { month: `Later than ${monthLabel(keys[MONTHS - 1]!)}`, ...laterTotal },
            { month: "Past expected close date", deals: overdue?.deals ?? 0, value: round(overdue?.value ?? 0), weighted: round(overdue?.weighted ?? 0) },
            { month: "No expected close date", deals: none?.deals ?? 0, value: round(none?.value ?? 0), weighted: round(none?.weighted ?? 0) },
          ],
          total: { month: "All open deals", ...allOpen },
          emptyText: "No open deals.",
        },
      },
      {
        id: "by-owner",
        title: `By owner (next ${MONTHS} months)`,
        width: "half",
        chart: { kind: "bar-list", labelKey: "owner", valueKey: "weighted", format: "money", valueLabel: "Weighted value" },
        table: {
          columns: [
            { key: "owner", label: "Owner", format: "text" },
            { key: "deals", label: "Open deals", format: "count" },
            { key: "value", label: "Pipeline value", format: "money" },
            { key: "weighted", label: "Weighted value", format: "money" },
          ],
          rows: byOwner
            .map((r) => ({ owner: r.owner_id ? (names.get(r.owner_id) ?? "Former member") : "Unassigned", deals: r.deals, value: round(r.value), weighted: round(r.weighted) }))
            .sort((a, b) => b.weighted - a.weighted || a.owner.localeCompare(b.owner)),
          emptyText: `No open deals expected to close in the next ${MONTHS} months.`,
        },
      },
      {
        id: "by-stage",
        title: `By stage (next ${MONTHS} months)`,
        width: "half",
        chart: { kind: "bar-list", labelKey: "stage", valueKey: "weighted", format: "money", valueLabel: "Weighted value" },
        table: {
          columns: [
            { key: "stage", label: "Stage", format: "text" },
            { key: "probability", label: "Stage probability", format: "percent" },
            { key: "deals", label: "Open deals", format: "count" },
            { key: "value", label: "Pipeline value", format: "money" },
            { key: "weighted", label: "Weighted value", format: "money" },
          ],
          rows: byStage
            .sort((a, b) => a.pipeline_id.localeCompare(b.pipeline_id) || a.position - b.position)
            .map((s) => ({
              stage: multiplePipelines ? `${pipelines.find((p) => p.id === s.pipeline_id)?.name ?? "Pipeline"} · ${s.stage}` : s.stage,
              probability: s.probability,
              deals: s.deals,
              value: round(s.value),
              weighted: round(s.weighted),
            })),
          emptyText: `No open deals expected to close in the next ${MONTHS} months.`,
        },
      },
    ],
    notes: [
      `Window: from today to the end of ${monthLabel(keys[MONTHS - 1]!)}, using each open (not archived) deal's expected close date.`,
      "Weighted value = deal value × win probability. A probability set on the deal overrides its stage's probability.",
      "Historical win rate (for context) = deals won ÷ deals closed (won + lost) in the selected period; it is not applied to the forecast.",
      "Deals whose expected close date is before today are listed as past their expected close date and are not part of the forecast window.",
    ],
  });
}

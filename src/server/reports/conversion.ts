import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { bucketLabel, funnelSteps, pctChange, ratePct, round } from "./math";
import { andEq, query, sql, tsBucket, userNames } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

/** SQL: a lead counts as converted when it was converted to a contact or sits in a won stage (same rule as the dashboard). */
const CONVERTED = sql`(l.status = 'CONVERTED' OR s.type = 'WON')`;
/** SQL: when the lead converted – conversion time, or entering its won stage. */
const CONVERTED_AT = sql`COALESCE(l."convertedAt", CASE WHEN s.type = 'WON' THEN l."stageChangedAt" END)`;

/** Conversion: lead funnel, stage-to-stage conversion, conversion by source/owner/period and time to convert. */
export async function conversionReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, tz } = rc;
  const org = ctx.organizationId;
  const { from, to, prevFrom, prevTo } = f.range;
  const scope = sql`${andEq(sql`l."ownerId"`, f.ownerId)} ${andEq(sql`l."sourceId"`, f.source?.id)}`;
  const stageJoin = sql`JOIN "LeadStage" s ON s.id = l."stageId" AND s."organizationId" = ${org}`;
  const cohort = sql`l."organizationId" = ${org} AND l."createdAt" BETWEEN ${from} AND ${to} ${scope}`;

  const [summary, timing, funnel, bySource, byOwner, byPeriod, stages, sources] = await Promise.all([
    query<{ leads: number; converted: number; lost: number; prev_leads: number; prev_converted: number }>(sql`
      SELECT
        count(*) FILTER (WHERE l."createdAt" BETWEEN ${from} AND ${to})::int AS leads,
        count(*) FILTER (WHERE l."createdAt" BETWEEN ${from} AND ${to} AND ${CONVERTED})::int AS converted,
        count(*) FILTER (WHERE l."createdAt" BETWEEN ${from} AND ${to} AND s.type = 'LOST')::int AS lost,
        count(*) FILTER (WHERE l."createdAt" BETWEEN ${prevFrom} AND ${prevTo})::int AS prev_leads,
        count(*) FILTER (WHERE l."createdAt" BETWEEN ${prevFrom} AND ${prevTo} AND ${CONVERTED})::int AS prev_converted
      FROM "Lead" l ${stageJoin}
      WHERE l."organizationId" = ${org} AND l."createdAt" BETWEEN ${prevFrom} AND ${to} ${scope}`),
    query<{ converted: number; avg_seconds: number | null }>(sql`
      SELECT count(*)::int AS converted, avg(EXTRACT(EPOCH FROM (${CONVERTED_AT} - l."createdAt")))::float8 AS avg_seconds
      FROM "Lead" l ${stageJoin}
      WHERE l."organizationId" = ${org} AND ${CONVERTED} AND ${CONVERTED_AT} BETWEEN ${from} AND ${to} ${scope}`),
    query<{ max_open: number | null; reached_won: boolean; leads: number }>(sql`
      WITH cohort AS (
        SELECT l.id, l."stageId", l.status FROM "Lead" l WHERE ${cohort}
      ), visits AS (
        SELECT c.id, c.status, st.position, st.type
        FROM cohort c JOIN "LeadStage" st ON st.id = c."stageId" AND st."organizationId" = ${org}
        UNION ALL
        SELECT c.id, c.status, st.position, st.type
        FROM cohort c
        JOIN "LeadStageHistory" h ON h."leadId" = c.id AND h."organizationId" = ${org}
        JOIN "LeadStage" st ON st.id = h."toStageId" AND st."organizationId" = ${org}
      )
      SELECT max_open, reached_won, count(*)::int AS leads FROM (
        SELECT id, max(position) FILTER (WHERE type = 'OPEN') AS max_open, (bool_or(type = 'WON') OR bool_or(status = 'CONVERTED')) AS reached_won
        FROM visits GROUP BY id
      ) x
      GROUP BY 1, 2`),
    query<{ source_id: string | null; leads: number; converted: number; avg_seconds: number | null }>(sql`
      SELECT l."sourceId" AS source_id, count(*)::int AS leads, count(*) FILTER (WHERE ${CONVERTED})::int AS converted,
        avg(EXTRACT(EPOCH FROM (${CONVERTED_AT} - l."createdAt"))) FILTER (WHERE ${CONVERTED})::float8 AS avg_seconds
      FROM "Lead" l ${stageJoin}
      WHERE ${cohort}
      GROUP BY 1`),
    query<{ owner_id: string | null; leads: number; converted: number; avg_seconds: number | null }>(sql`
      SELECT l."ownerId" AS owner_id, count(*)::int AS leads, count(*) FILTER (WHERE ${CONVERTED})::int AS converted,
        avg(EXTRACT(EPOCH FROM (${CONVERTED_AT} - l."createdAt"))) FILTER (WHERE ${CONVERTED})::float8 AS avg_seconds
      FROM "Lead" l ${stageJoin}
      WHERE ${cohort}
      GROUP BY 1`),
    query<{ bucket: string; leads: number; converted: number }>(sql`
      SELECT ${tsBucket(sql`l."createdAt"`, f.granularity, tz)} AS bucket, count(*)::int AS leads, count(*) FILTER (WHERE ${CONVERTED})::int AS converted
      FROM "Lead" l ${stageJoin}
      WHERE ${cohort}
      GROUP BY 1`),
    tenantDb(org).leadStage.findMany({ orderBy: { position: "asc" }, select: { name: true, position: true, type: true } }),
    tenantDb(org).leadSource.findMany({ select: { id: true, name: true } }),
  ]);

  const s = summary[0]!;
  const t = timing[0]!;
  const days = (seconds: number | null) => (seconds === null ? null : round(seconds / 86_400, 1));

  // Funnel: open stages in order, then "Won / converted".
  const openStages = stages.filter((x) => x.type === "OPEN");
  const labels = [...openStages.map((x) => x.name), "Won / converted"];
  const furthest = new Map<number, number>();
  for (const r of funnel) {
    let idx = 0;
    if (r.reached_won) idx = labels.length - 1;
    else if (r.max_open !== null) idx = Math.max(0, openStages.findLastIndex((x) => x.position <= r.max_open!));
    furthest.set(idx, (furthest.get(idx) ?? 0) + r.leads);
  }
  const steps = funnelSteps(labels, furthest);

  const ownerNames = await userNames(byOwner.map((r) => r.owner_id));
  const row = (name: string, r: { leads: number; converted: number; avg_seconds: number | null }) => ({
    name,
    leads: r.leads,
    converted: r.converted,
    rate: ratePct(r.converted, r.leads),
    days: days(r.avg_seconds),
  });
  const sourceRows = bySource
    .map((r) => row(r.source_id ? (sources.find((x) => x.id === r.source_id)?.name ?? "Deleted source") : "No source", r))
    .sort((a, b) => b.leads - a.leads || a.name.localeCompare(b.name));
  const ownerRows = byOwner
    .map((r) => row(r.owner_id ? (ownerNames.get(r.owner_id) ?? "Former member") : "Unassigned", r))
    .sort((a, b) => b.leads - a.leads || a.name.localeCompare(b.name));
  const periodRows = f.buckets.map((b) => {
    const r = byPeriod.find((x) => x.bucket === b.key);
    return { period: bucketLabel(b), leads: r?.leads ?? 0, converted: r?.converted ?? 0, rate: ratePct(r?.converted ?? 0, r?.leads ?? 0) };
  });
  const groupColumns = (label: string) => [
    { key: "name", label, format: "text" as const },
    { key: "leads", label: "New leads", format: "count" as const },
    { key: "converted", label: "Converted", format: "count" as const },
    { key: "rate", label: "Conversion rate", format: "percent" as const },
    { key: "days", label: "Avg. time to convert", format: "days" as const },
  ];
  const partial = f.buckets.some((b) => b.partial);
  const rate = ratePct(s.converted, s.leads);
  const prevRate = ratePct(s.prev_converted, s.prev_leads);

  return baseReport(rc, "conversion", {
    empty: s.leads === 0 && t.converted === 0,
    kpis: [
      { id: "leads", label: "New leads", value: s.leads, format: "count", change: pctChange(s.leads, s.prev_leads), upIsGood: true },
      { id: "converted", label: "Converted", value: s.converted, format: "count", hint: "Of the new leads in the period" },
      {
        id: "rate",
        label: "Lead → customer conversion",
        value: rate,
        format: "percent",
        hint: prevRate === null ? "No leads in the previous period" : `${prevRate.toFixed(1)}% in the previous period`,
      },
      { id: "time", label: "Average time to convert", value: days(t.avg_seconds), format: "days", hint: `${t.converted} lead(s) converted in the period` },
      { id: "lost", label: "Lost", value: s.lost, format: "count", hint: "New leads now in a lost stage" },
    ],
    sections: [
      {
        id: "funnel",
        title: "Lead funnel by stage",
        description: "New leads in the period that reached each stage (or a later one), with stage-to-stage conversion.",
        width: "half",
        chart: { kind: "funnel", labelKey: "stage", valueKey: "reached", format: "count" },
        table: {
          columns: [
            { key: "stage", label: "Stage", format: "text" },
            { key: "reached", label: "Leads reached", format: "count" },
            { key: "of_first", label: "% of new leads", format: "percent" },
            { key: "from_previous", label: "From previous stage", format: "percent" },
          ],
          rows: s.leads ? steps.map((x) => ({ stage: x.label, reached: x.reached, of_first: x.ofFirst, from_previous: x.fromPrevious })) : [],
          emptyText: "No new leads in this period.",
        },
      },
      {
        id: "by-period",
        title: `Conversion by ${f.granularity} created`,
        description: "New leads per period and how many of them have converted so far.",
        width: "half",
        chart: {
          kind: "columns",
          xKey: "period",
          series: [
            { key: "leads", label: "New leads" },
            { key: "converted", label: "Converted" },
          ],
          format: "count",
        },
        table: {
          columns: [
            { key: "period", label: "Period", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "converted", label: "Converted", format: "count" },
            { key: "rate", label: "Conversion rate", format: "percent" },
          ],
          rows: periodRows,
          total: { period: "Total", leads: s.leads, converted: s.converted, rate },
          emptyText: "No new leads in this period.",
        },
      },
      {
        id: "by-source",
        title: "Conversion by source",
        width: "half",
        chart: { kind: "bar-list", labelKey: "name", valueKey: "rate", format: "percent", valueLabel: "Conversion rate" },
        table: { columns: groupColumns("Source"), rows: sourceRows, emptyText: "No new leads in this period." },
      },
      {
        id: "by-owner",
        title: "Conversion by owner",
        width: "half",
        chart: { kind: "bar-list", labelKey: "name", valueKey: "rate", format: "percent", valueLabel: "Conversion rate" },
        table: { columns: groupColumns("Owner"), rows: ownerRows, emptyText: "No new leads in this period." },
      },
    ],
    notes: [
      "Cohort: leads created in the period (archived leads included). A lead counts as converted when it was converted to a contact/customer or is in a won stage.",
      "Funnel: a lead counts for every stage up to the furthest open stage it has been in (from the stage history); converted or won leads count for every stage. Lost stages are not part of the funnel.",
      "Average time to convert: leads converted in the period, from lead creation to conversion (or to entering a won stage). Per-source and per-owner averages use the converted leads of the cohort.",
      ...(partial ? ["* The first or last period is only partly inside the selected dates; only days inside the range are counted."] : []),
    ],
  });
}

import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { avg, ratePct, round } from "./math";
import { andEq, query, sql } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

/** Lead sources: volume, conversion rate and won revenue for every source. */
export async function leadSourcesReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;

  const [leads, deals, sources] = await Promise.all([
    query<{ source_id: string | null; leads: number; converted: number }>(sql`
      SELECT l."sourceId" AS source_id, count(*)::int AS leads, count(*) FILTER (WHERE l.status = 'CONVERTED' OR s.type = 'WON')::int AS converted
      FROM "Lead" l JOIN "LeadStage" s ON s.id = l."stageId" AND s."organizationId" = ${org}
      WHERE l."organizationId" = ${org} AND l."createdAt" BETWEEN ${from} AND ${to} ${andEq(sql`l."ownerId"`, f.ownerId)}
      GROUP BY 1`),
    query<{ source_id: string | null; won: number; won_value: number }>(sql`
      SELECT COALESCE(l."sourceId", c."sourceId") AS source_id, count(*)::int AS won, COALESCE(sum(d.value), 0)::float8 AS won_value
      FROM "Deal" d
      LEFT JOIN "Lead" l ON l.id = d."leadId" AND l."organizationId" = ${org}
      LEFT JOIN "Contact" c ON c.id = d."contactId" AND c."organizationId" = ${org}
      WHERE d."organizationId" = ${org} AND d.status = 'WON' AND d."wonAt" BETWEEN ${from} AND ${to} ${andEq(sql`d."ownerId"`, f.ownerId)}
      GROUP BY 1`),
    tenantDb(org).leadSource.findMany({ select: { id: true, name: true } }),
  ]);

  const ids = new Set<string | null>([...leads.map((r) => r.source_id), ...deals.map((r) => r.source_id)]);
  const rows = [...ids]
    .map((id) => {
      const l = leads.find((r) => r.source_id === id);
      const d = deals.find((r) => r.source_id === id);
      return {
        source: id ? (sources.find((s) => s.id === id)?.name ?? "Deleted source") : "No source",
        leads: l?.leads ?? 0,
        converted: l?.converted ?? 0,
        rate: ratePct(l?.converted ?? 0, l?.leads ?? 0),
        won: d?.won ?? 0,
        won_value: round(d?.won_value ?? 0),
        avg_deal: avg(d?.won_value ?? 0, d?.won ?? 0),
      };
    })
    .sort((a, b) => Number(a.source === "No source") - Number(b.source === "No source") || b.leads - a.leads || b.won_value - a.won_value || a.source.localeCompare(b.source));

  const total = { leads: rows.reduce((s, r) => s + r.leads, 0), converted: rows.reduce((s, r) => s + r.converted, 0), won: rows.reduce((s, r) => s + r.won, 0), won_value: round(rows.reduce((s, r) => s + r.won_value, 0)) };
  const unattributed = rows.find((r) => r.source === "No source");

  return baseReport(rc, "lead-sources", {
    empty: total.leads === 0 && total.won === 0,
    kpis: [
      { id: "leads", label: "New leads", value: total.leads, format: "count", hint: `${rows.filter((r) => r.leads > 0 && r.source !== "No source").length} source(s) produced leads` },
      { id: "converted", label: "Converted", value: total.converted, format: "count" },
      { id: "rate", label: "Conversion rate", value: ratePct(total.converted, total.leads), format: "percent" },
      { id: "won_value", label: "Won revenue", value: total.won_value, format: "money", hint: `${total.won} deal(s) won in the period` },
      { id: "unattributed", label: "Won revenue without a source", value: unattributed?.won_value ?? 0, format: "money", hint: "Deals whose lead/contact has no source" },
    ],
    sections: [
      {
        id: "volume",
        title: "Lead volume by source",
        width: "half",
        chart: { kind: "bar-list", labelKey: "source", valueKey: "leads", format: "count", valueLabel: "New leads" },
        table: {
          columns: [
            { key: "source", label: "Source", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "converted", label: "Converted", format: "count" },
            { key: "rate", label: "Conversion rate", format: "percent" },
          ],
          rows: rows.filter((r) => r.leads > 0),
          emptyText: "No new leads in this period.",
        },
      },
      {
        id: "revenue",
        title: "Won revenue by source",
        width: "half",
        chart: { kind: "bar-list", labelKey: "source", valueKey: "won_value", format: "money", valueLabel: "Won revenue" },
        table: {
          columns: [
            { key: "source", label: "Source", format: "text" },
            { key: "won", label: "Deals won", format: "count" },
            { key: "won_value", label: "Won revenue", format: "money" },
            { key: "avg_deal", label: "Avg. deal size", format: "money" },
          ],
          rows: rows.filter((r) => r.won > 0).sort((a, b) => b.won_value - a.won_value),
          emptyText: "No deals were won in this period.",
        },
      },
      {
        id: "all",
        title: "All sources",
        width: "full",
        table: {
          columns: [
            { key: "source", label: "Source", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "converted", label: "Converted", format: "count" },
            { key: "rate", label: "Conversion rate", format: "percent" },
            { key: "won", label: "Deals won", format: "count" },
            { key: "won_value", label: "Won revenue", format: "money" },
            { key: "avg_deal", label: "Avg. deal size", format: "money" },
          ],
          rows,
          total: rows.length ? { source: "Total", ...total, rate: ratePct(total.converted, total.leads), avg_deal: avg(total.won_value, total.won) } : null,
          emptyText: "No leads or won deals in this period.",
        },
      },
    ],
    notes: [
      "Lead volume and conversion: leads created in the period (converted = converted to a contact or in a won stage).",
      "Won revenue: deals won in the period, attributed to the source of the deal's originating lead, or of its contact when the deal has no lead.",
      ...(f.ownerId ? ["For one person, leads they own and deals they own are included."] : []),
    ],
  });
}

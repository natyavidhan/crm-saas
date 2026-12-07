import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { bucketLabel, pctChange, ratePct } from "./math";
import { andEq, query, sql, tsBucket } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

const UNTAGGED = "(no UTM medium)";

/** Customer acquisition: new leads and new customers over time, by source and channel. No cost data → no CAC. */
export async function acquisitionReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, tz } = rc;
  const org = ctx.organizationId;
  const { from, to, prevFrom, prevTo } = f.range;
  const leadScope = sql`${andEq(sql`l."ownerId"`, f.ownerId)} ${andEq(sql`l."sourceId"`, f.source?.id)}`;
  const contactScope = sql`${andEq(sql`c."ownerId"`, f.ownerId)} ${andEq(sql`c."sourceId"`, f.source?.id)}`;
  const leadCohort = sql`l."organizationId" = ${org} AND l."createdAt" BETWEEN ${from} AND ${to} ${leadScope}`;
  const customerCohort = sql`c."organizationId" = ${org} AND c."customerSince" BETWEEN ${from} AND ${to} ${contactScope}`;

  const [totals, leadsByPeriod, customersByPeriod, leadsBySource, customersBySource, leadsByChannel, customersByChannel, sources] = await Promise.all([
    query<{ leads: number; prev_leads: number; customers: number; prev_customers: number }>(sql`
      SELECT
        (SELECT count(*) FROM "Lead" l WHERE l."organizationId" = ${org} AND l."createdAt" BETWEEN ${from} AND ${to} ${leadScope})::int AS leads,
        (SELECT count(*) FROM "Lead" l WHERE l."organizationId" = ${org} AND l."createdAt" BETWEEN ${prevFrom} AND ${prevTo} ${leadScope})::int AS prev_leads,
        (SELECT count(*) FROM "Contact" c WHERE c."organizationId" = ${org} AND c."customerSince" BETWEEN ${from} AND ${to} ${contactScope})::int AS customers,
        (SELECT count(*) FROM "Contact" c WHERE c."organizationId" = ${org} AND c."customerSince" BETWEEN ${prevFrom} AND ${prevTo} ${contactScope})::int AS prev_customers`),
    query<{ bucket: string; n: number }>(sql`SELECT ${tsBucket(sql`l."createdAt"`, f.granularity, tz)} AS bucket, count(*)::int AS n FROM "Lead" l WHERE ${leadCohort} GROUP BY 1`),
    query<{ bucket: string; n: number }>(sql`SELECT ${tsBucket(sql`c."customerSince"`, f.granularity, tz)} AS bucket, count(*)::int AS n FROM "Contact" c WHERE ${customerCohort} GROUP BY 1`),
    query<{ source_id: string | null; n: number }>(sql`SELECT l."sourceId" AS source_id, count(*)::int AS n FROM "Lead" l WHERE ${leadCohort} GROUP BY 1`),
    query<{ source_id: string | null; n: number }>(sql`SELECT c."sourceId" AS source_id, count(*)::int AS n FROM "Contact" c WHERE ${customerCohort} GROUP BY 1`),
    query<{ channel: string | null; n: number }>(sql`SELECT NULLIF(lower(trim(l."utmMedium")), '') AS channel, count(*)::int AS n FROM "Lead" l WHERE ${leadCohort} GROUP BY 1`),
    query<{ channel: string | null; n: number }>(sql`
      SELECT NULLIF(lower(trim(ol."utmMedium")), '') AS channel, count(*)::int AS n
      FROM "Contact" c
      LEFT JOIN "Lead" ol ON ol."convertedContactId" = c.id AND ol."organizationId" = ${org}
      WHERE ${customerCohort}
      GROUP BY 1`),
    tenantDb(org).leadSource.findMany({ select: { id: true, name: true } }),
  ]);

  const t = totals[0]!;
  const periodRows = f.buckets.map((b) => ({
    period: bucketLabel(b),
    leads: leadsByPeriod.find((x) => x.bucket === b.key)?.n ?? 0,
    customers: customersByPeriod.find((x) => x.bucket === b.key)?.n ?? 0,
  }));

  const sourceIds = new Set<string | null>([...leadsBySource.map((r) => r.source_id), ...customersBySource.map((r) => r.source_id)]);
  const sourceRows = [...sourceIds]
    .map((id) => {
      const leads = leadsBySource.find((r) => r.source_id === id)?.n ?? 0;
      const customers = customersBySource.find((r) => r.source_id === id)?.n ?? 0;
      return { source: id ? (sources.find((s) => s.id === id)?.name ?? "Deleted source") : "No source", leads, customers, share: ratePct(leads, t.leads) };
    })
    .sort((a, b) => b.leads - a.leads || b.customers - a.customers || a.source.localeCompare(b.source));

  const channels = new Set<string | null>([...leadsByChannel.map((r) => r.channel), ...customersByChannel.map((r) => r.channel)]);
  const channelRows = [...channels]
    .map((ch) => {
      const leads = leadsByChannel.find((r) => r.channel === ch)?.n ?? 0;
      return { channel: ch ?? UNTAGGED, leads, customers: customersByChannel.find((r) => r.channel === ch)?.n ?? 0, share: ratePct(leads, t.leads) };
    })
    .sort((a, b) => Number(a.channel === UNTAGGED) - Number(b.channel === UNTAGGED) || b.leads - a.leads || a.channel.localeCompare(b.channel));

  const partial = f.buckets.some((b) => b.partial);
  return baseReport(rc, "acquisition", {
    empty: t.leads === 0 && t.customers === 0,
    callouts: [{ tone: "info", text: "Customer acquisition cost (CAC) is not available: the CRM does not record marketing or sales spend, so no cost per lead or per customer is calculated." }],
    kpis: [
      { id: "leads", label: "New leads", value: t.leads, format: "count", change: pctChange(t.leads, t.prev_leads), upIsGood: true },
      { id: "customers", label: "New customers", value: t.customers, format: "count", change: pctChange(t.customers, t.prev_customers), upIsGood: true, hint: "Contacts who became customers" },
      { id: "sources", label: "Active sources", value: sourceRows.filter((r) => r.leads > 0 && r.source !== "No source").length, format: "count", hint: "Sources that produced leads" },
      { id: "cac", label: "Acquisition cost", value: null, emptyText: "Not available", format: "money", hint: "No marketing or sales spend is recorded in the CRM" },
    ],
    sections: [
      {
        id: "over-time",
        title: `New leads and customers by ${f.granularity}`,
        description: "Leads created and contacts who became customers in each period.",
        width: "full",
        chart: {
          kind: "columns",
          xKey: "period",
          series: [
            { key: "leads", label: "New leads" },
            { key: "customers", label: "New customers" },
          ],
          format: "count",
        },
        table: {
          columns: [
            { key: "period", label: "Period", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "customers", label: "New customers", format: "count" },
          ],
          rows: periodRows,
          total: { period: "Total", leads: t.leads, customers: t.customers },
          emptyText: "No new leads or customers in this period.",
        },
      },
      {
        id: "by-source",
        title: "By source",
        description: "Lead source recorded on the lead / customer contact.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "source", valueKey: "leads", format: "count", valueLabel: "New leads" },
        table: {
          columns: [
            { key: "source", label: "Source", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "share", label: "% of new leads", format: "percent" },
            { key: "customers", label: "New customers", format: "count" },
          ],
          rows: sourceRows,
          emptyText: "No new leads or customers in this period.",
        },
      },
      {
        id: "by-channel",
        title: "By channel",
        description: "Channel = UTM medium captured on the lead (for customers: on the lead they were converted from).",
        width: "half",
        chart: { kind: "bar-list", labelKey: "channel", valueKey: "leads", format: "count", valueLabel: "New leads" },
        table: {
          columns: [
            { key: "channel", label: "Channel (utm_medium)", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "share", label: "% of new leads", format: "percent" },
            { key: "customers", label: "New customers", format: "count" },
          ],
          rows: channelRows,
          emptyText: "No new leads or customers in this period.",
        },
      },
    ],
    notes: [
      "New leads: leads created in the period. New customers: contacts whose 'customer since' date is in the period (set when a lead is converted as a customer, a deal is won or the contact is marked a customer).",
      "Customers without an originating lead have no UTM medium and are listed under “(no UTM medium)”.",
      "Acquisition cost cannot be computed because no spend data exists in the CRM.",
      ...(partial ? ["* The first or last period is only partly inside the selected dates; only days inside the range are counted."] : []),
    ],
  });
}

import { format } from "date-fns";
import type { ReportContext } from "./filters";
import { cohortMatrix, monthLabel, monthsBetween, ratePct } from "./math";
import { andEq, query, sql, tsMonth } from "./sql";
import type { ReportColumn, ReportData } from "./types";
import { baseReport } from "./base";

const ISSUED = sql`('ISSUED', 'PARTIALLY_PAID', 'PAID')`;
const MAX_OFFSET = 11;

/** Retention: repeat-purchase rate, churned contacts and monthly customer cohorts with later payments. */
export async function retentionReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, tz, now } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;
  const { dateFrom, dateTo } = f;
  const owner = andEq(sql`c."ownerId"`, f.ownerId);
  const cohortSql = sql`
    SELECT c.id, ${tsMonth(sql`c."customerSince"`, tz)} AS cohort
    FROM "Contact" c
    WHERE c."organizationId" = ${org} AND c."customerSince" BETWEEN ${from} AND ${to} ${owner}`;
  const paySql = sql`
    SELECT DISTINCT i."contactId" AS id, to_char(p."paidAt", 'YYYY-MM') AS month
    FROM "Payment" p
    JOIN "Invoice" i ON i.id = p."invoiceId" AND i."organizationId" = ${org}
    WHERE p."organizationId" = ${org} AND i.status IN ${ISSUED} AND i."contactId" IN (SELECT id FROM cohort)`;

  const [repeat, churn, sizes, actives, later] = await Promise.all([
    query<{ buyers: number; repeat: number }>(sql`
      WITH buyers AS (
        SELECT DISTINCT i."contactId" AS id
        FROM "Invoice" i JOIN "Contact" c ON c.id = i."contactId" AND c."organizationId" = ${org}
        WHERE i."organizationId" = ${org} AND i.status IN ${ISSUED} AND i."issueDate" BETWEEN ${dateFrom} AND ${dateTo} ${owner}
      )
      SELECT count(*)::int AS buyers,
        count(*) FILTER (WHERE (
          SELECT count(*) FROM "Invoice" j
          WHERE j."organizationId" = ${org} AND j."contactId" = b.id AND j.status IN ${ISSUED} AND j."issueDate" <= ${dateTo}
        ) >= 2)::int AS repeat
      FROM buyers b`),
    query<{ churned_now: number; churned_in_period: number; customers_now: number }>(sql`
      SELECT
        (SELECT count(*) FROM "Contact" c WHERE c."organizationId" = ${org} AND c."lifecycleStage" = 'CHURNED' AND c."archivedAt" IS NULL ${owner})::int AS churned_now,
        (SELECT count(*) FROM "Contact" c WHERE c."organizationId" = ${org} AND c."lifecycleStage" = 'CUSTOMER' AND c."archivedAt" IS NULL ${owner})::int AS customers_now,
        (SELECT count(DISTINCT a."contactId") FROM "Activity" a
          JOIN "Contact" c ON c.id = a."contactId" AND c."organizationId" = ${org}
          WHERE a."organizationId" = ${org} AND a.type = 'UPDATED' AND a."occurredAt" BETWEEN ${from} AND ${to}
            AND a.metadata -> 'changes' -> 'lifecycleStage' ->> 'to' = 'CHURNED' ${owner})::int AS churned_in_period`),
    query<{ cohort: string; size: number }>(sql`WITH cohort AS (${cohortSql}) SELECT cohort, count(*)::int AS size FROM cohort GROUP BY 1`),
    query<{ cohort: string; month: string; customers: number }>(sql`
      WITH cohort AS (${cohortSql}), pay AS (${paySql})
      SELECT c.cohort, p.month, count(DISTINCT c.id)::int AS customers
      FROM cohort c JOIN pay p ON p.id = c.id
      GROUP BY 1, 2`),
    query<{ cohort: string; customers: number }>(sql`
      WITH cohort AS (${cohortSql}), pay AS (${paySql})
      SELECT c.cohort, count(DISTINCT c.id)::int AS customers
      FROM cohort c JOIN pay p ON p.id = c.id
      WHERE p.month > c.cohort
      GROUP BY 1`),
  ]);

  const r = repeat[0]!;
  const ch = churn[0]!;
  const currentKey = format(now, "yyyy-MM");
  const sizeMap = new Map(sizes.map((s) => [s.cohort, s.size]));
  const laterMap = new Map(later.map((l) => [l.cohort, l.customers]));
  const firstCohort = [...sizeMap.keys()].sort()[0];
  const maxOffset = firstCohort ? Math.min(MAX_OFFSET, Math.max(0, monthsBetween(firstCohort, currentKey))) : 0;
  const matrix = cohortMatrix(sizeMap, actives, laterMap, currentKey, maxOffset);
  const totalCustomers = matrix.reduce((s, m) => s + m.size, 0);
  const totalLater = matrix.reduce((s, m) => s + m.laterAny, 0);

  // Weighted next-month retention across cohorts whose next month has started.
  const withNext = new Set(matrix.filter((m) => monthsBetween(m.cohort, currentKey) >= 1).map((m) => m.cohort));
  const nextMonthPayers = actives.filter((a) => withNext.has(a.cohort) && monthsBetween(a.cohort, a.month) === 1).reduce((s, a) => s + a.customers, 0);
  const nextMonthBase = matrix.filter((m) => withNext.has(m.cohort)).reduce((s, m) => s + m.size, 0);

  const offsetColumns: ReportColumn[] = Array.from({ length: maxOffset + 1 }, (_, k) => ({ key: `m${k}`, label: k === 0 ? "Month 0" : `Month ${k}`, format: "percent" }));
  const cohortRows = matrix.map((m) => ({
    cohort: monthLabel(m.cohort),
    customers: m.size,
    later_pct: ratePct(m.laterAny, m.size),
    ...Object.fromEntries(m.offsets.map((v, k) => [`m${k}`, v])),
  }));

  return baseReport(rc, "retention", {
    empty: totalCustomers === 0 && r.buyers === 0 && ch.churned_now === 0,
    kpis: [
      { id: "repeat", label: "Repeat-purchase rate", value: ratePct(r.repeat, r.buyers), format: "percent", hint: `${r.repeat} of ${r.buyers} buying customer(s) have bought before or more than once` },
      { id: "new", label: "New customers", value: totalCustomers, format: "count", hint: "Became customers in the period" },
      { id: "later", label: "Paid again in a later month", value: ratePct(totalLater, totalCustomers), format: "percent", hint: `${totalLater} of ${totalCustomers} new customer(s)` },
      { id: "next", label: "Paid in the following month", value: ratePct(nextMonthPayers, nextMonthBase), format: "percent", hint: "Weighted across cohorts whose next month has started" },
      { id: "churned", label: "Churned contacts", value: ch.churned_now, format: "count", hint: `${ch.churned_in_period} marked churned in the period · ${ch.customers_now} active customers` },
    ],
    sections: [
      {
        id: "cohorts",
        title: "Monthly customer cohorts",
        description: "Contacts grouped by the month they became customers; each month column shows the share of the cohort with a payment in that month (Month 0 = the cohort month).",
        width: "full",
        chart: { kind: "columns", xKey: "cohort", series: [{ key: "later_pct", label: "Paid in a later month" }], format: "percent" },
        table: {
          columns: [
            { key: "cohort", label: "Cohort", format: "text" },
            { key: "customers", label: "Customers", format: "count" },
            { key: "later_pct", label: "Paid in a later month", format: "percent" },
            ...offsetColumns,
          ],
          rows: cohortRows,
          emptyText: "No contacts became customers in this period.",
        },
      },
    ],
    notes: [
      "Customer = a contact with a 'customer since' date. Purchases and payments are matched to contacts through the invoice's contact; only issued (non-draft, non-void) invoices count.",
      "Repeat-purchase rate: of the contacts invoiced in the period, the share with two or more issued invoices up to the end of the period.",
      "Cohort months use the 'customer since' date; month columns that have not started yet are shown as “—”. Cohort month columns are capped at 11 months after the cohort month.",
      `Churned contacts: contacts currently marked churned. “Marked churned in the period” counts lifecycle changes to churned recorded in the activity log (changes made before the log existed are not included).`,
    ],
  });
}

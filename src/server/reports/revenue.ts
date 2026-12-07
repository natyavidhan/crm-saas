import type { Prisma } from "@/generated/prisma/client";
import type { ReportContext } from "./filters";
import { toDateOnly } from "./filters";
import { AGING_BUCKETS, agingBucketIndex, bucketLabel, buildBuckets, pctChange, round } from "./math";
import { dateBucket, empty, query, sql } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

/** Statuses of invoices that count as issued revenue (drafts and void invoices are excluded). */
const ISSUED = sql`('ISSUED', 'PARTIALLY_PAID', 'PAID')`;

/** Invoice scope for one owner: invoices on their deals or created by them. Expects aliases `i` (Invoice) and `d` (Deal). */
function ownerScope(ownerId: string | null): Prisma.Sql {
  return ownerId ? sql`AND (d."ownerId" = ${ownerId} OR i."createdById" = ${ownerId})` : empty;
}

/** Revenue: invoiced vs collected by month, aging of open balances, GST per month, top customers. */
export async function revenueReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, today } = rc;
  const org = ctx.organizationId;
  const { dateFrom, dateTo } = f;
  const prevFrom = toDateOnly(f.range.prevFrom);
  const prevTo = toDateOnly(f.range.prevTo);
  const dealJoin = sql`LEFT JOIN "Deal" d ON d.id = i."dealId" AND d."organizationId" = ${org}`;
  const scope = ownerScope(f.ownerId);
  const months = buildBuckets(f.range.from, f.range.to, "month");

  const [invoiced, collected, invoicedByMonth, collectedByMonth, aging, customers] = await Promise.all([
    query<{ count: number; total: number; taxable: number; cgst: number; sgst: number; igst: number; other: number; prev_total: number; prev_count: number }>(sql`
      SELECT
        count(*) FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo})::int AS count,
        COALESCE(sum(i.total) FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS total,
        COALESCE(sum(i."taxableAmount") FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS taxable,
        COALESCE(sum(i."cgstTotal") FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS cgst,
        COALESCE(sum(i."sgstTotal") FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS sgst,
        COALESCE(sum(i."igstTotal") FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS igst,
        COALESCE(sum(i."otherTaxTotal") FILTER (WHERE i."issueDate" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS other,
        COALESCE(sum(i.total) FILTER (WHERE i."issueDate" BETWEEN ${prevFrom} AND ${prevTo}), 0)::float8 AS prev_total,
        count(*) FILTER (WHERE i."issueDate" BETWEEN ${prevFrom} AND ${prevTo})::int AS prev_count
      FROM "Invoice" i ${dealJoin}
      WHERE i."organizationId" = ${org} AND i.status IN ${ISSUED} AND i."issueDate" BETWEEN ${prevFrom} AND ${dateTo} ${scope}`),
    query<{ count: number; total: number; prev_total: number }>(sql`
      SELECT
        count(*) FILTER (WHERE p."paidAt" BETWEEN ${dateFrom} AND ${dateTo})::int AS count,
        COALESCE(sum(p.amount) FILTER (WHERE p."paidAt" BETWEEN ${dateFrom} AND ${dateTo}), 0)::float8 AS total,
        COALESCE(sum(p.amount) FILTER (WHERE p."paidAt" BETWEEN ${prevFrom} AND ${prevTo}), 0)::float8 AS prev_total
      FROM "Payment" p
      JOIN "Invoice" i ON i.id = p."invoiceId" AND i."organizationId" = ${org}
      ${dealJoin}
      WHERE p."organizationId" = ${org} AND i.status IN ${ISSUED} AND p."paidAt" BETWEEN ${prevFrom} AND ${dateTo} ${scope}`),
    query<{ bucket: string; count: number; total: number; taxable: number; cgst: number; sgst: number; igst: number; other: number }>(sql`
      SELECT ${dateBucket(sql`i."issueDate"`, "month")} AS bucket,
        count(*)::int AS count,
        COALESCE(sum(i.total), 0)::float8 AS total,
        COALESCE(sum(i."taxableAmount"), 0)::float8 AS taxable,
        COALESCE(sum(i."cgstTotal"), 0)::float8 AS cgst,
        COALESCE(sum(i."sgstTotal"), 0)::float8 AS sgst,
        COALESCE(sum(i."igstTotal"), 0)::float8 AS igst,
        COALESCE(sum(i."otherTaxTotal"), 0)::float8 AS other
      FROM "Invoice" i ${dealJoin}
      WHERE i."organizationId" = ${org} AND i.status IN ${ISSUED} AND i."issueDate" BETWEEN ${dateFrom} AND ${dateTo} ${scope}
      GROUP BY 1`),
    query<{ bucket: string; total: number }>(sql`
      SELECT ${dateBucket(sql`p."paidAt"`, "month")} AS bucket, COALESCE(sum(p.amount), 0)::float8 AS total
      FROM "Payment" p
      JOIN "Invoice" i ON i.id = p."invoiceId" AND i."organizationId" = ${org}
      ${dealJoin}
      WHERE p."organizationId" = ${org} AND i.status IN ${ISSUED} AND p."paidAt" BETWEEN ${dateFrom} AND ${dateTo} ${scope}
      GROUP BY 1`),
    query<{ days_overdue: number | null; invoices: number; balance: number }>(sql`
      SELECT CASE WHEN i."dueDate" IS NULL THEN NULL ELSE (${today}::date - i."dueDate"::date) END AS days_overdue,
        count(*)::int AS invoices, COALESCE(sum(i."balanceDue"), 0)::float8 AS balance
      FROM "Invoice" i ${dealJoin}
      WHERE i."organizationId" = ${org} AND i.status IN ('ISSUED', 'PARTIALLY_PAID') ${scope}
      GROUP BY 1`),
    query<{ customer_key: string; name: string; invoices: number; invoiced: number; paid: number; balance: number }>(sql`
      SELECT
        COALESCE('company:' || i."companyId", 'contact:' || i."contactId", 'name:' || lower(i."customerName")) AS customer_key,
        max(COALESCE(co.name, NULLIF(trim(concat_ws(' ', ct."firstName", ct."lastName")), ''), i."customerName")) AS name,
        count(*)::int AS invoices,
        COALESCE(sum(i.total), 0)::float8 AS invoiced,
        COALESCE(sum(i."amountPaid"), 0)::float8 AS paid,
        COALESCE(sum(i."balanceDue"), 0)::float8 AS balance
      FROM "Invoice" i
      LEFT JOIN "Company" co ON co.id = i."companyId" AND co."organizationId" = ${org}
      LEFT JOIN "Contact" ct ON ct.id = i."contactId" AND ct."organizationId" = ${org}
      ${dealJoin}
      WHERE i."organizationId" = ${org} AND i.status IN ${ISSUED} AND i."issueDate" BETWEEN ${dateFrom} AND ${dateTo} ${scope}
      GROUP BY 1
      ORDER BY invoiced DESC, name ASC
      LIMIT 10`),
  ]);

  const inv = invoiced[0]!;
  const col = collected[0]!;
  const gst = inv.cgst + inv.sgst + inv.igst;

  // Aging (open balances as of today)
  const agingRows = AGING_BUCKETS.map((label) => ({ bucket: label, invoices: 0, balance: 0 }));
  for (const r of aging) {
    const row = agingRows[agingBucketIndex(r.days_overdue)]!;
    row.invoices += r.invoices;
    row.balance = round(row.balance + r.balance);
  }
  const outstanding = round(agingRows.reduce((s, r) => s + r.balance, 0));
  const overdueRows = agingRows.slice(1);
  const overdue = round(overdueRows.reduce((s, r) => s + r.balance, 0));
  const overdueCount = overdueRows.reduce((s, r) => s + r.invoices, 0);

  const monthRows = months.map((m) => {
    const i = invoicedByMonth.find((x) => x.bucket === m.key);
    const p = collectedByMonth.find((x) => x.bucket === m.key);
    return { month: bucketLabel(m), invoiced: round(i?.total ?? 0), collected: round(p?.total ?? 0), invoices: i?.count ?? 0 };
  });
  const gstRows = months.map((m) => {
    const i = invoicedByMonth.find((x) => x.bucket === m.key);
    const cgst = round(i?.cgst ?? 0);
    const sgst = round(i?.sgst ?? 0);
    const igst = round(i?.igst ?? 0);
    return { month: bucketLabel(m), taxable: round(i?.taxable ?? 0), cgst, sgst, igst, other: round(i?.other ?? 0), gst: round(cgst + sgst + igst) };
  });
  const showOther = inv.other > 0;
  const partial = months.some((m) => m.partial);

  return baseReport(rc, "revenue", {
    empty: inv.count === 0 && col.count === 0 && outstanding === 0,
    kpis: [
      { id: "invoiced", label: "Invoiced", value: round(inv.total), format: "money", change: pctChange(inv.total, inv.prev_total), upIsGood: true, hint: `${inv.count} invoice(s) issued` },
      { id: "collected", label: "Collected", value: round(col.total), format: "money", change: pctChange(col.total, col.prev_total), upIsGood: true, hint: `${col.count} payment(s) received` },
      { id: "gst", label: "GST on invoices", value: round(gst), format: "money", hint: "CGST + SGST + IGST charged" },
      { id: "outstanding", label: "Outstanding today", value: outstanding, format: "money", hint: "Balance due on open invoices" },
      { id: "overdue", label: "Overdue today", value: overdue, format: "money", hint: `${overdueCount} invoice(s) past due date` },
    ],
    sections: [
      {
        id: "invoiced-collected",
        title: "Invoiced vs collected by month",
        description: "Totals of invoices issued (by invoice date) and payments received (by payment date).",
        width: "full",
        chart: {
          kind: "columns",
          xKey: "month",
          series: [
            { key: "invoiced", label: "Invoiced" },
            { key: "collected", label: "Collected" },
          ],
          format: "money",
        },
        table: {
          columns: [
            { key: "month", label: "Month", format: "text" },
            { key: "invoices", label: "Invoices issued", format: "count" },
            { key: "invoiced", label: "Invoiced", format: "money" },
            { key: "collected", label: "Collected", format: "money" },
          ],
          rows: monthRows,
          total: { month: "Total", invoices: inv.count, invoiced: round(inv.total), collected: round(col.total) },
          emptyText: "No invoices or payments in this period.",
        },
      },
      {
        id: "aging",
        title: "Outstanding and overdue aging",
        description: "Open invoices today, by days past the due date.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "bucket", valueKey: "balance", format: "money", valueLabel: "Balance due" },
        table: {
          columns: [
            { key: "bucket", label: "Age", format: "text" },
            { key: "invoices", label: "Invoices", format: "count" },
            { key: "balance", label: "Balance due", format: "money" },
          ],
          rows: agingRows,
          total: { bucket: "Total outstanding", invoices: agingRows.reduce((s, r) => s + r.invoices, 0), balance: outstanding },
          emptyText: "No open invoices.",
        },
      },
      {
        id: "top-customers",
        title: "Top customers by revenue",
        description: "Customers with the highest invoiced value in the period (top 10).",
        width: "half",
        chart: { kind: "bar-list", labelKey: "customer", valueKey: "invoiced", format: "money", valueLabel: "Invoiced" },
        table: {
          columns: [
            { key: "customer", label: "Customer", format: "text" },
            { key: "invoices", label: "Invoices", format: "count" },
            { key: "invoiced", label: "Invoiced", format: "money" },
            { key: "paid", label: "Paid to date", format: "money" },
            { key: "balance", label: "Balance due", format: "money" },
          ],
          rows: customers.map((c) => ({ customer: c.name, invoices: c.invoices, invoiced: round(c.invoiced), paid: round(c.paid), balance: round(c.balance) })),
          emptyText: "No invoices issued in this period.",
        },
      },
      {
        id: "gst",
        title: "GST by month",
        description: "Tax charged on invoices issued, split into CGST, SGST and IGST.",
        width: "full",
        chart: {
          kind: "columns",
          xKey: "month",
          stacked: true,
          series: [
            { key: "cgst", label: "CGST" },
            { key: "sgst", label: "SGST" },
            { key: "igst", label: "IGST" },
          ],
          format: "money",
        },
        table: {
          columns: [
            { key: "month", label: "Month", format: "text" },
            { key: "taxable", label: "Taxable value", format: "money" },
            { key: "cgst", label: "CGST", format: "money" },
            { key: "sgst", label: "SGST", format: "money" },
            { key: "igst", label: "IGST", format: "money" },
            { key: "gst", label: "Total GST", format: "money" },
            ...(showOther ? [{ key: "other", label: "Other tax", format: "money" as const }] : []),
          ],
          rows: gstRows,
          total: { month: "Total", taxable: round(inv.taxable), cgst: round(inv.cgst), sgst: round(inv.sgst), igst: round(inv.igst), gst: round(gst), other: round(inv.other) },
          emptyText: "No invoices issued in this period.",
        },
      },
    ],
    notes: [
      "Only issued invoices count (issued, partially paid and paid). Drafts and void invoices – and payments on void invoices – are excluded.",
      "Invoiced amounts use the invoice date; collections use the payment date. Outstanding and overdue balances are as of today, whatever the period.",
      "Overdue = an open invoice whose due date has passed. GST is the CGST/SGST/IGST charged on invoices issued in each month.",
      ...(f.ownerId ? ["For one person, invoices linked to their deals or created by them are included."] : []),
      ...(partial ? ["* The first or last month is only partly inside the selected dates; only days inside the range are counted."] : []),
    ],
  });
}

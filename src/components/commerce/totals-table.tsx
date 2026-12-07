import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Formats integer paise as currency with Indian grouping (₹1,23,456.00). */
export function money(paise: number, currency = "INR") {
  return formatMoney(paise / 100, currency, { decimals: 2 });
}

/** Totals table shared by the editor preview and the document views (amounts in paise). */
export function TotalsTable({
  currency,
  supplyType,
  totals,
  extra,
}: {
  currency: string;
  supplyType: "INTRA_STATE" | "INTER_STATE";
  totals: { subtotal: number; discountTotal: number; taxableAmount: number; cgstTotal: number; sgstTotal: number; igstTotal: number; otherTaxTotal: number; total: number };
  extra?: { label: string; value: number; strong?: boolean; tone?: "success" | "destructive" }[];
}) {
  const rows: { label: string; value: number; strong?: boolean; negative?: boolean; tone?: string }[] = [];
  if (totals.discountTotal > 0) {
    rows.push({ label: "Gross amount", value: totals.subtotal });
    rows.push({ label: "Discount", value: totals.discountTotal, negative: true });
  }
  rows.push({ label: "Taxable value", value: totals.taxableAmount });
  if (supplyType === "INTER_STATE" || totals.igstTotal > 0) rows.push({ label: "IGST", value: totals.igstTotal });
  if (supplyType === "INTRA_STATE" || totals.cgstTotal > 0) {
    rows.push({ label: "CGST", value: totals.cgstTotal });
    rows.push({ label: "SGST", value: totals.sgstTotal });
  }
  if (totals.otherTaxTotal > 0) rows.push({ label: "Other taxes", value: totals.otherTaxTotal });
  rows.push({ label: "Total", value: totals.total, strong: true });
  for (const e of extra ?? []) rows.push({ label: e.label, value: e.value, strong: e.strong, tone: e.tone });
  return (
    <dl className="grid gap-1.5 text-sm">
      {rows.map((r) => (
        <div key={r.label} className={cn("flex items-baseline justify-between gap-4", r.strong && "border-t pt-1.5 text-base font-semibold")}>
          <dt className={cn(!r.strong && "text-muted-foreground")}>{r.label}</dt>
          <dd className={cn("tabular", r.tone === "success" && "text-success", r.tone === "destructive" && "text-destructive")}>
            {r.negative ? "− " : ""}
            {money(r.value, currency)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

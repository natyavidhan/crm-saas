import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { amountInWords } from "@/server/commerce/amount-in-words";
import { toPaise } from "@/server/commerce/money";
import { normalizeStateCode } from "@/server/commerce/gst";
import { stateName } from "@/lib/gst";
import { cn } from "@/lib/utils";
import { money, TotalsTable } from "./totals-table";

type Dec = unknown;

export interface ViewItem {
  description: string;
  hsnSac: string | null;
  quantity: Dec;
  unit: string | null;
  unitPrice: Dec;
  discountPercent: Dec;
  taxRate: Dec;
  isGst: boolean;
  taxableAmount: Dec;
  cgstAmount: Dec;
  sgstAmount: Dec;
  igstAmount: Dec;
  otherTaxAmount: Dec;
  taxAmount: Dec;
  lineTotal: Dec;
}

export interface ViewDocument {
  currency: string;
  customerName: string;
  customerEmail: string | null;
  customerGstin: string | null;
  customerStateCode: string | null;
  billingAddress: string | null;
  subtotal: Dec;
  discountTotal: Dec;
  taxableAmount: Dec;
  cgstTotal: Dec;
  sgstTotal: Dec;
  igstTotal: Dec;
  otherTaxTotal: Dec;
  total: Dec;
  notes: string | null;
  terms: string | null;
  items: ViewItem[];
}

export interface ViewSupplier {
  name: string;
  tradeName?: string | null;
  address: string | null;
  gstin: string | null;
  stateCode: string | null;
  email?: string | null;
  phone?: string | null;
}

const num = (v: Dec) => {
  const s = v && typeof v === "object" && "toFixed" in v ? (v as { toFixed: () => string }).toFixed() : String(v ?? "0");
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
};

function stateLabel(code: string | null | undefined) {
  const c = normalizeStateCode(code);
  return c ? `${stateName(c)} (${c})` : null;
}

/** Read-only rendering of a quotation or invoice (server component). */
export function DocumentView({
  title,
  number,
  doc,
  supplier,
  meta,
  supplyType,
  extraTotals,
  banner,
}: {
  title: string;
  number: string;
  doc: ViewDocument;
  supplier: ViewSupplier;
  meta: { label: string; value: React.ReactNode }[];
  supplyType: "INTRA_STATE" | "INTER_STATE";
  extraTotals?: { label: string; value: number; strong?: boolean; tone?: "success" | "destructive" }[];
  banner?: React.ReactNode;
}) {
  const hasDiscount = doc.items.some((i) => toPaise(i.discountPercent) > 0);
  const currency = doc.currency;
  return (
    <article className="overflow-hidden rounded-lg border bg-card" aria-label={`${title} ${number}`}>
      {banner}
      <div className="grid gap-6 p-4 sm:p-6 md:grid-cols-2">
        <div className="min-w-0 text-sm">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">From</p>
          <p className="mt-1 font-semibold">{supplier.name}</p>
          {supplier.tradeName ? <p className="text-muted-foreground">Trade name: {supplier.tradeName}</p> : null}
          {supplier.address ? <p className="whitespace-pre-line text-muted-foreground">{supplier.address}</p> : null}
          <p className="mt-1">
            <span className="text-muted-foreground">GSTIN </span>
            {supplier.gstin ? <span className="font-mono">{supplier.gstin}</span> : <span className="text-warning">not set</span>}
          </p>
          {stateLabel(supplier.stateCode) ? <p className="text-muted-foreground">State: {stateLabel(supplier.stateCode)}</p> : null}
        </div>
        <div className="min-w-0 md:text-right">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</p>
          <p className="mt-1 text-lg font-semibold tabular">{number}</p>
          <dl className="mt-2 grid gap-1 text-sm md:justify-end">
            {meta.map((m) => (
              <div key={m.label} className="flex justify-between gap-4 md:justify-end">
                <dt className="text-muted-foreground">{m.label}</dt>
                <dd className="font-medium">{m.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      <div className="border-t p-4 text-sm sm:px-6">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Bill to</p>
        <p className="mt-1 font-semibold">{doc.customerName}</p>
        {doc.billingAddress ? <p className="whitespace-pre-line text-muted-foreground">{doc.billingAddress}</p> : <p className="text-warning">No billing address</p>}
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          <span>
            <span className="text-muted-foreground">GSTIN </span>
            {doc.customerGstin ? <span className="font-mono">{doc.customerGstin}</span> : <span className="text-muted-foreground">—</span>}
          </span>
          <span>
            <span className="text-muted-foreground">Place of supply </span>
            {stateLabel(doc.customerStateCode) ?? <span className="text-warning">not determined</span>}
          </span>
          {doc.customerEmail ? <span className="text-muted-foreground">{doc.customerEmail}</span> : null}
        </div>
      </div>
      <div className="border-t">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-8 pl-4 sm:pl-6">#</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              {hasDiscount ? <TableHead className="text-right">Disc.</TableHead> : null}
              <TableHead className="text-right">Taxable value</TableHead>
              <TableHead className="text-right">Tax</TableHead>
              <TableHead className="pr-4 text-right sm:pr-6">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {doc.items.map((item, i) => {
              const rate = num(item.taxRate);
              const half = (Number(rate) / 2).toString();
              const taxLabel = !item.isGst
                ? `Other ${rate}%`
                : toPaise(item.igstAmount) > 0 || (supplyType === "INTER_STATE" && toPaise(item.cgstAmount) === 0)
                  ? `IGST ${rate}%`
                  : `CGST ${half}% + SGST ${half}%`;
              return (
                <TableRow key={i} className="align-top hover:bg-transparent">
                  <TableCell className="pl-4 text-muted-foreground tabular sm:pl-6">{i + 1}</TableCell>
                  <TableCell className="min-w-56 whitespace-normal">
                    <p className="whitespace-pre-line">{item.description}</p>
                    <p className={cn("text-xs", item.hsnSac ? "text-muted-foreground" : "text-warning")}>{item.hsnSac ? `HSN/SAC ${item.hsnSac}` : "No HSN/SAC code"}</p>
                  </TableCell>
                  <TableCell className="text-right tabular">
                    {num(item.quantity)}
                    {item.unit ? <span className="block text-xs text-muted-foreground">{item.unit}</span> : null}
                  </TableCell>
                  <TableCell className="text-right tabular">{money(toPaise(item.unitPrice), currency)}</TableCell>
                  {hasDiscount ? <TableCell className="text-right tabular">{toPaise(item.discountPercent) > 0 ? `${num(item.discountPercent)}%` : "—"}</TableCell> : null}
                  <TableCell className="text-right tabular">{money(toPaise(item.taxableAmount), currency)}</TableCell>
                  <TableCell className="text-right tabular">
                    {money(toPaise(item.taxAmount), currency)}
                    <span className="block text-xs text-muted-foreground">{taxLabel}</span>
                  </TableCell>
                  <TableCell className="pr-4 text-right font-medium tabular sm:pr-6">{money(toPaise(item.lineTotal), currency)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <div className="grid gap-6 border-t p-4 sm:p-6 md:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid content-start gap-4 text-sm">
          <div>
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Amount in words</p>
            <p className="mt-1">{amountInWords(toPaise(doc.total))}</p>
          </div>
          {doc.notes ? (
            <div>
              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Notes</p>
              <p className="mt-1 whitespace-pre-line">{doc.notes}</p>
            </div>
          ) : null}
          {doc.terms ? (
            <div>
              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Terms & conditions</p>
              <p className="mt-1 whitespace-pre-line text-muted-foreground">{doc.terms}</p>
            </div>
          ) : null}
        </div>
        <TotalsTable
          currency={currency}
          supplyType={supplyType}
          totals={{
            subtotal: toPaise(doc.subtotal),
            discountTotal: toPaise(doc.discountTotal),
            taxableAmount: toPaise(doc.taxableAmount),
            cgstTotal: toPaise(doc.cgstTotal),
            sgstTotal: toPaise(doc.sgstTotal),
            igstTotal: toPaise(doc.igstTotal),
            otherTaxTotal: toPaise(doc.otherTaxTotal),
            total: toPaise(doc.total),
          }}
          extra={extraTotals}
        />
      </div>
    </article>
  );
}

/** Which tax columns a stored document used (IGST if any, else CGST/SGST, else by states). */
export function storedSupplyType(doc: { igstTotal: Dec; cgstTotal: Dec; customerStateCode: string | null }, supplierStateCode: string | null): "INTRA_STATE" | "INTER_STATE" {
  if (toPaise(doc.igstTotal) > 0) return "INTER_STATE";
  if (toPaise(doc.cgstTotal) > 0) return "INTRA_STATE";
  const s = normalizeStateCode(supplierStateCode);
  const c = normalizeStateCode(doc.customerStateCode);
  return s && c && s !== c ? "INTER_STATE" : "INTRA_STATE";
}

/**
 * Builds a print model for quotation / invoice PDFs (pure, no pdfkit). Amounts are formatted with
 * Indian grouping; pdfkit's built-in fonts have no ₹ glyph, so currency is written as "Rs.".
 */
import { amountInWords } from "@/server/commerce/amount-in-words";
import { determineSupplyType, normalizeStateCode } from "@/server/commerce/gst";
import { formatPaiseIndian, formatScaled, parseScaled, toPaise } from "@/server/commerce/money";
import { stateName } from "@/lib/gst";

export interface PdfParty {
  name: string;
  lines: string[];
}

export interface PdfItemRow {
  index: number;
  description: string;
  hsnSac: string;
  quantity: string;
  unit: string;
  rate: string;
  discount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  other: string;
  cgstRate: string;
  sgstRate: string;
  igstRate: string;
  otherRate: string;
  total: string;
}

export interface PdfDocumentModel {
  kind: "INVOICE" | "QUOTATION";
  title: string;
  number: string;
  watermark: "DRAFT" | "VOID" | null;
  notices: { tone: "warning" | "info"; text: string }[];
  meta: { label: string; value: string }[];
  supplier: PdfParty;
  customer: PdfParty & { heading: string };
  taxColumns: "CGST_SGST" | "IGST";
  showDiscount: boolean;
  showOtherTax: boolean;
  items: PdfItemRow[];
  totals: { label: string; value: string; strong?: boolean }[];
  amountInWords: string;
  notes: string | null;
  terms: string | null;
  signatory: string;
  footer: string;
}

type Dec = unknown;

export interface ModelItem {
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
  lineTotal: Dec;
}

export interface ModelDocument {
  currency: string;
  issueDate: Date;
  customerName: string;
  customerEmail: string | null;
  customerGstin: string | null;
  customerStateCode: string | null;
  billingAddress: string | null;
  placeOfSupply: string | null;
  subtotal: Dec;
  discountTotal: Dec;
  taxableAmount: Dec;
  cgstTotal: Dec;
  sgstTotal: Dec;
  igstTotal: Dec;
  otherTaxTotal: Dec;
  taxTotal: Dec;
  total: Dec;
  notes: string | null;
  terms: string | null;
  items: ModelItem[];
}

export interface ModelSupplier {
  name: string;
  tradeName?: string | null;
  address: string | null;
  gstin: string | null;
  pan?: string | null;
  stateCode: string | null;
  email?: string | null;
  phone?: string | null;
}

const money = (v: Dec) => formatPaiseIndian(toPaise(v));
const pct = (v: Dec) => {
  try {
    return `${formatScaled(parseScaled(v, 3), 3, { trim: true })}%`;
  } catch {
    return "";
  }
};
const qty = (v: Dec) => {
  try {
    return formatScaled(parseScaled(v, 3), 3, { trim: true });
  } catch {
    return String(v);
  }
};

export function formatDateIndian(d: Date | null | undefined): string {
  if (!d) return "-";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${String(d.getUTCDate()).padStart(2, "0")} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function stateLine(code: string | null | undefined): string | null {
  const c = normalizeStateCode(code);
  return c ? `State: ${stateName(c)} (Code ${c})` : null;
}

function supplierParty(s: ModelSupplier): PdfParty {
  return {
    name: s.name,
    lines: [
      ...(s.tradeName ? [`Trade name: ${s.tradeName}`] : []),
      ...(s.address ? s.address.split("\n") : []),
      s.gstin ? `GSTIN: ${s.gstin}` : "GSTIN: not provided",
      stateLine(s.stateCode),
      s.pan ? `PAN: ${s.pan}` : null,
      [s.phone, s.email].filter(Boolean).join("  |  ") || null,
    ].filter((l): l is string => Boolean(l)),
  };
}

function customerParty(d: ModelDocument): PdfParty & { heading: string } {
  return {
    heading: "Bill to",
    name: d.customerName,
    lines: [
      ...(d.billingAddress ? d.billingAddress.split("\n") : []),
      d.customerGstin ? `GSTIN: ${d.customerGstin}` : null,
      stateLine(d.customerStateCode),
      d.customerEmail,
    ].filter((l): l is string => Boolean(l)),
  };
}

/** IGST columns when the document charged IGST, CGST/SGST when it charged those, else by states. */
function taxColumns(d: ModelDocument, supplierStateCode: string | null): "CGST_SGST" | "IGST" {
  if (toPaise(d.igstTotal) > 0) return "IGST";
  if (toPaise(d.cgstTotal) > 0 || toPaise(d.sgstTotal) > 0) return "CGST_SGST";
  return determineSupplyType(supplierStateCode, d.customerStateCode).supplyType === "INTER_STATE" ? "IGST" : "CGST_SGST";
}

function rows(d: ModelDocument): PdfItemRow[] {
  return d.items.map((item, i) => {
    const rate = item.taxRate;
    const half = (() => {
      try {
        return `${formatScaled(parseScaled(rate, 2) * 5n, 3, { trim: true })}%`;
      } catch {
        return "";
      }
    })();
    return {
      index: i + 1,
      description: item.description,
      hsnSac: item.hsnSac ?? "",
      quantity: qty(item.quantity),
      unit: item.unit ?? "",
      rate: money(item.unitPrice),
      discount: toPaise(item.discountPercent) > 0 ? pct(item.discountPercent) : "",
      taxable: money(item.taxableAmount),
      cgst: money(item.cgstAmount),
      sgst: money(item.sgstAmount),
      igst: money(item.igstAmount),
      other: money(item.otherTaxAmount),
      cgstRate: item.isGst ? half : "",
      sgstRate: item.isGst ? half : "",
      igstRate: item.isGst ? pct(rate) : "",
      otherRate: item.isGst ? "" : pct(rate),
      total: money(item.lineTotal),
    };
  });
}

function totals(d: ModelDocument, columns: "CGST_SGST" | "IGST", currency: string) {
  const out: { label: string; value: string; strong?: boolean }[] = [];
  const discount = toPaise(d.discountTotal);
  if (discount > 0) {
    out.push({ label: "Gross amount", value: money(d.subtotal) });
    out.push({ label: "Discount", value: `- ${money(d.discountTotal)}` });
  }
  out.push({ label: "Taxable value", value: money(d.taxableAmount) });
  if (columns === "CGST_SGST") {
    out.push({ label: "CGST", value: money(d.cgstTotal) });
    out.push({ label: "SGST", value: money(d.sgstTotal) });
  } else {
    out.push({ label: "IGST", value: money(d.igstTotal) });
  }
  if (toPaise(d.otherTaxTotal) > 0) out.push({ label: "Other taxes", value: money(d.otherTaxTotal) });
  out.push({ label: `Total (${currencyLabel(currency)})`, value: money(d.total), strong: true });
  return out;
}

export function currencyLabel(currency: string) {
  return currency === "INR" ? "Rs." : currency;
}

function amountWords(d: ModelDocument) {
  return amountInWords(toPaise(d.total), { currencyWord: d.currency === "INR" ? "Rupees" : d.currency });
}

export function buildInvoiceModel(input: {
  invoice: ModelDocument & {
    number: string | null;
    status: string;
    dueDate: Date | null;
    isTaxInvoice: boolean;
    amountPaid: Dec;
    balanceDue: Dec;
    quotation?: { number: string } | null;
  };
  supplier: ModelSupplier;
  complianceIssues: string[];
}): PdfDocumentModel {
  const { invoice: inv, supplier } = input;
  const isDraft = inv.status === "DRAFT";
  const isVoid = inv.status === "VOID";
  const isTax = !isDraft && inv.isTaxInvoice;
  const columns = taxColumns(inv, supplier.stateCode);
  const notices: PdfDocumentModel["notices"] = [];
  if (isDraft) notices.push({ tone: "info", text: "Draft - this invoice has not been issued and has no invoice number yet." });
  if (isVoid) notices.push({ tone: "warning", text: "This invoice has been voided and is no longer payable." });
  if (!isTax && input.complianceIssues.length) {
    notices.push({ tone: "warning", text: `Not a tax invoice - missing GST details: ${input.complianceIssues.join("; ")}.` });
  }
  const meta = [
    { label: "Invoice no.", value: inv.number ?? "Draft" },
    { label: "Invoice date", value: formatDateIndian(inv.issueDate) },
    { label: "Due date", value: inv.dueDate ? formatDateIndian(inv.dueDate) : isDraft ? "Set when issued" : "-" },
    { label: "Place of supply", value: inv.placeOfSupply ?? "Not determined" },
    { label: "Supply type", value: columns === "IGST" ? "Inter-state (IGST)" : "Intra-state (CGST + SGST)" },
    ...(inv.quotation ? [{ label: "Quotation ref.", value: inv.quotation.number }] : []),
  ];
  const t = totals(inv, columns, inv.currency);
  const paid = toPaise(inv.amountPaid);
  if (!isDraft && !isVoid && paid > 0) {
    t.push({ label: "Amount paid", value: `- ${money(inv.amountPaid)}` });
    t.push({ label: `Balance due (${currencyLabel(inv.currency)})`, value: money(inv.balanceDue), strong: true });
  }
  return {
    kind: "INVOICE",
    title: isTax ? "Tax Invoice" : "Invoice",
    number: inv.number ?? "DRAFT",
    watermark: isDraft ? "DRAFT" : isVoid ? "VOID" : null,
    notices,
    meta,
    supplier: supplierParty(supplier),
    customer: customerParty(inv),
    taxColumns: columns,
    showDiscount: inv.items.some((i) => toPaise(i.discountPercent) > 0),
    showOtherTax: toPaise(inv.otherTaxTotal) > 0,
    items: rows(inv),
    totals: t,
    amountInWords: amountWords(inv),
    notes: inv.notes,
    terms: inv.terms,
    signatory: supplier.name,
    footer: "This is a computer-generated document.",
  };
}

export function buildQuotationModel(input: {
  quotation: ModelDocument & { number: string; status: string; validUntil: Date | null };
  supplier: ModelSupplier;
  expired: boolean;
}): PdfDocumentModel {
  const { quotation: q, supplier } = input;
  const columns = taxColumns(q, supplier.stateCode);
  const notices: PdfDocumentModel["notices"] = [];
  if (input.expired && q.validUntil) notices.push({ tone: "warning", text: `This quotation expired on ${formatDateIndian(q.validUntil)}.` });
  if (q.status === "REJECTED") notices.push({ tone: "info", text: "This quotation was declined." });
  return {
    kind: "QUOTATION",
    title: "Quotation",
    number: q.number,
    watermark: null,
    notices,
    meta: [
      { label: "Quotation no.", value: q.number },
      { label: "Date", value: formatDateIndian(q.issueDate) },
      { label: "Valid until", value: q.validUntil ? formatDateIndian(q.validUntil) : "-" },
      { label: "Place of supply", value: q.placeOfSupply ?? "Not determined" },
      { label: "Supply type", value: columns === "IGST" ? "Inter-state (IGST)" : "Intra-state (CGST + SGST)" },
    ],
    supplier: supplierParty(supplier),
    customer: { ...customerParty(q), heading: "Quotation for" },
    taxColumns: columns,
    showDiscount: q.items.some((i) => toPaise(i.discountPercent) > 0),
    showOtherTax: toPaise(q.otherTaxTotal) > 0,
    items: rows(q),
    totals: totals(q, columns, q.currency),
    amountInWords: amountWords(q),
    notes: q.notes,
    terms: q.terms,
    signatory: supplier.name,
    footer: "This is a computer-generated quotation and not an invoice.",
  };
}

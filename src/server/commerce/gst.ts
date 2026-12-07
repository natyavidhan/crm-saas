/**
 * GST calculation for quotations and invoices.
 *
 * Pure and isomorphic (no server imports): the line-item editor uses it for live totals and the
 * services use it for the stored amounts, so what the user sees is exactly what is saved.
 *
 * Rules
 * - Per line: gross = qty × unit price; taxable = qty × unit price × (1 − discount% / 100);
 *   discount = gross − taxable. Every monetary amount is rounded to the paisa (half-up) using
 *   integer arithmetic – never floating point.
 * - Intra-state supply (place of supply state == supplier state): CGST = SGST = rate / 2, each
 *   rounded separately. Inter-state: IGST = full rate.
 * - Non-GST tax rates (isGst = false, e.g. a cess or a foreign tax) go to `otherTax`.
 * - If either state code is unknown the supply is computed as intra-state and the issue
 *   "Place of supply could not be determined" is reported.
 * - Document totals are the sums of the line amounts.
 */
import { INDIAN_STATES } from "@/lib/gst";
import { DecimalInputError, formatScaled, paiseToDecimal, parseScaled, roundDiv } from "./money";

export type SupplyType = "INTRA_STATE" | "INTER_STATE";

export const PLACE_OF_SUPPLY_UNKNOWN = "Place of supply could not be determined";

/** Scales used for parsing: quantity Decimal(12,3), money Decimal(14,2), percentages Decimal(5,2). */
export const QTY_SCALE = 3;
export const MONEY_SCALE = 2;
export const PERCENT_SCALE = 2;

export interface GstLineInput {
  quantity: unknown;
  unitPrice: unknown;
  discountPercent?: unknown;
  /** Tax rate in percent (e.g. 18). Missing → no tax on the line. */
  taxRate?: unknown;
  /** Defaults to true. */
  isGst?: boolean | null;
}

/** All amounts in integer paise. */
export interface GstLineAmounts {
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  otherTax: number;
  tax: number;
  total: number;
  /** Rates actually applied (percent strings, e.g. "9" / "18"), for display. */
  cgstRate: string;
  sgstRate: string;
  igstRate: string;
  otherTaxRate: string;
}

export interface GstTotals {
  subtotal: number;
  discountTotal: number;
  taxableAmount: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  otherTaxTotal: number;
  taxTotal: number;
  total: number;
}

export interface GstCalculation {
  supplyType: SupplyType;
  placeOfSupplyKnown: boolean;
  issues: string[];
  lines: GstLineAmounts[];
  totals: GstTotals;
}

const KNOWN_STATE_CODES = new Set(INDIAN_STATES.map((s) => s.code));

/** Returns the 2-digit state code if it is a known GST state code, otherwise null. */
export function normalizeStateCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const c = code.trim().padStart(2, "0");
  return KNOWN_STATE_CODES.has(c) ? c : null;
}

export function determineSupplyType(supplierStateCode: string | null | undefined, placeOfSupplyStateCode: string | null | undefined) {
  const supplier = normalizeStateCode(supplierStateCode);
  const customer = normalizeStateCode(placeOfSupplyStateCode);
  const known = Boolean(supplier && customer);
  const supplyType: SupplyType = known && supplier !== customer ? "INTER_STATE" : "INTRA_STATE";
  return { supplyType, placeOfSupplyKnown: known };
}

const pct = (scaled: bigint) => formatScaled(scaled, PERCENT_SCALE, { trim: true });

/** Calculates one line. Throws DecimalInputError for invalid numbers. */
export function calculateLine(line: GstLineInput, supplyType: SupplyType): GstLineAmounts {
  const qty = parseScaled(line.quantity, QTY_SCALE, "Quantity"); // milli-units
  const price = parseScaled(line.unitPrice, MONEY_SCALE, "Unit price"); // paise
  const discount = parseScaled(line.discountPercent ?? 0, PERCENT_SCALE, "Discount"); // basis points (1% = 100)
  const rate = parseScaled(line.taxRate ?? 0, PERCENT_SCALE, "Tax rate"); // basis points
  if (discount > 10_000n) throw new DecimalInputError("Discount cannot exceed 100%.");

  const grossExact = qty * price; // paise × 1000
  const gross = roundDiv(grossExact, 1000n);
  const taxable = roundDiv(grossExact * (10_000n - discount), 1000n * 10_000n);
  const disc = gross - taxable;

  let cgst = 0n;
  let sgst = 0n;
  let igst = 0n;
  let other = 0n;
  const isGst = line.isGst !== false;
  if (isGst) {
    if (supplyType === "INTRA_STATE") {
      cgst = roundDiv(taxable * rate, 2n * 10_000n);
      sgst = cgst;
    } else {
      igst = roundDiv(taxable * rate, 10_000n);
    }
  } else {
    other = roundDiv(taxable * rate, 10_000n);
  }
  const tax = cgst + sgst + igst + other;
  const half = formatScaled(rate * 5n, PERCENT_SCALE + 1, { trim: true }); // rate / 2 with one extra decimal
  return {
    gross: Number(gross),
    discount: Number(disc),
    taxable: Number(taxable),
    cgst: Number(cgst),
    sgst: Number(sgst),
    igst: Number(igst),
    otherTax: Number(other),
    tax: Number(tax),
    total: Number(taxable + tax),
    cgstRate: isGst && supplyType === "INTRA_STATE" ? half : "0",
    sgstRate: isGst && supplyType === "INTRA_STATE" ? half : "0",
    igstRate: isGst && supplyType === "INTER_STATE" ? pct(rate) : "0",
    otherTaxRate: isGst ? "0" : pct(rate),
  };
}

export function emptyTotals(): GstTotals {
  return { subtotal: 0, discountTotal: 0, taxableAmount: 0, cgstTotal: 0, sgstTotal: 0, igstTotal: 0, otherTaxTotal: 0, taxTotal: 0, total: 0 };
}

export function sumLines(lines: GstLineAmounts[]): GstTotals {
  const t = emptyTotals();
  for (const l of lines) {
    t.subtotal += l.gross;
    t.discountTotal += l.discount;
    t.taxableAmount += l.taxable;
    t.cgstTotal += l.cgst;
    t.sgstTotal += l.sgst;
    t.igstTotal += l.igst;
    t.otherTaxTotal += l.otherTax;
    t.taxTotal += l.tax;
    t.total += l.total;
  }
  return t;
}

export function calculateGst(input: {
  supplierStateCode: string | null | undefined;
  placeOfSupplyStateCode: string | null | undefined;
  lines: GstLineInput[];
}): GstCalculation {
  const { supplyType, placeOfSupplyKnown } = determineSupplyType(input.supplierStateCode, input.placeOfSupplyStateCode);
  const lines = input.lines.map((l) => calculateLine(l, supplyType));
  return {
    supplyType,
    placeOfSupplyKnown,
    issues: placeOfSupplyKnown ? [] : [PLACE_OF_SUPPLY_UNKNOWN],
    lines,
    totals: sumLines(lines),
  };
}

/** Line amounts as decimal strings, keyed by the Prisma item column names. */
export function lineColumns(l: GstLineAmounts) {
  return {
    taxableAmount: paiseToDecimal(l.taxable),
    cgstAmount: paiseToDecimal(l.cgst),
    sgstAmount: paiseToDecimal(l.sgst),
    igstAmount: paiseToDecimal(l.igst),
    otherTaxAmount: paiseToDecimal(l.otherTax),
    taxAmount: paiseToDecimal(l.tax),
    lineTotal: paiseToDecimal(l.total),
  };
}

/** Document totals as decimal strings, keyed by the Prisma document column names. */
export function totalColumns(t: GstTotals) {
  return {
    subtotal: paiseToDecimal(t.subtotal),
    discountTotal: paiseToDecimal(t.discountTotal),
    taxableAmount: paiseToDecimal(t.taxableAmount),
    cgstTotal: paiseToDecimal(t.cgstTotal),
    sgstTotal: paiseToDecimal(t.sgstTotal),
    igstTotal: paiseToDecimal(t.igstTotal),
    otherTaxTotal: paiseToDecimal(t.otherTaxTotal),
    taxTotal: paiseToDecimal(t.taxTotal),
    total: paiseToDecimal(t.total),
  };
}

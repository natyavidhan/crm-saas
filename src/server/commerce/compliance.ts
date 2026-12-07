/**
 * Checks that the details a GST tax invoice needs are present (pure).
 *
 * This is a completeness check, not a legal opinion: the UI reports "Required GST fields
 * present" or lists what is missing, and never claims that a document is legally compliant.
 */
import { validateGstin } from "@/lib/gst";
import { normalizeStateCode, PLACE_OF_SUPPLY_UNKNOWN } from "./gst";
import { invoiceNumberIssues } from "./numbering";

export const HSN_SAC_PATTERN = /^(\d{4}|\d{6}|\d{8})$/;

export interface ComplianceInput {
  /** Allocated invoice number (omit for drafts). */
  number?: string | null;
  supplier: {
    legalName?: string | null;
    address?: string | null;
    gstin?: string | null;
    stateCode?: string | null;
  };
  customer: {
    name?: string | null;
    billingAddress?: string | null;
    gstin?: string | null;
    /** B2B = billed to a company or to a customer who quoted a GSTIN. */
    isBusiness: boolean;
  };
  placeOfSupplyKnown: boolean;
  items: {
    description?: string | null;
    hsnSac?: string | null;
    quantity?: unknown;
    unitPrice?: unknown;
    /** Whether a tax rate was chosen for the line (GST 0% counts as chosen). */
    hasTaxRate: boolean;
  }[];
}

const blank = (v: string | null | undefined) => !v || !v.trim();

function positive(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  const n = Number(typeof value === "object" && value && "toString" in value ? String(value) : value);
  return Number.isFinite(n) && n > 0;
}

function present(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  const n = Number(typeof value === "object" && value && "toString" in value ? String(value) : value);
  return Number.isFinite(n) && n >= 0;
}

export function invoiceComplianceIssues(input: ComplianceInput): string[] {
  const issues: string[] = [];
  const { supplier, customer } = input;

  // Supplier
  if (blank(supplier.legalName)) issues.push("Supplier legal name is missing (Settings → Organisation)");
  if (blank(supplier.address)) issues.push("Supplier address is missing (Settings → Organisation)");
  const supplierState = normalizeStateCode(supplier.stateCode);
  if (blank(supplier.gstin)) {
    issues.push("Supplier GSTIN is missing (Settings → Organisation)");
  } else {
    const check = validateGstin(supplier.gstin);
    if (!check.valid) issues.push(`Supplier GSTIN is invalid: ${check.reason}`);
    else if (supplierState && check.stateCode !== supplierState) issues.push(`Supplier GSTIN state (${check.stateCode}) does not match the supplier state code (${supplierState})`);
  }
  if (!supplierState) issues.push("Supplier state code is missing or invalid (Settings → Organisation)");

  // Customer
  if (blank(customer.name)) issues.push("Customer name is missing");
  if (blank(customer.billingAddress)) issues.push("Customer billing address is missing");
  if (!input.placeOfSupplyKnown) issues.push(PLACE_OF_SUPPLY_UNKNOWN);
  if (customer.isBusiness) {
    if (blank(customer.gstin)) {
      issues.push("Customer GSTIN is missing (required for B2B invoices)");
    } else {
      const check = validateGstin(customer.gstin);
      if (!check.valid) issues.push(`Customer GSTIN is invalid: ${check.reason}`);
    }
  } else if (!blank(customer.gstin) && !validateGstin(customer.gstin).valid) {
    issues.push("Customer GSTIN is invalid");
  }

  // Items
  if (!input.items.length) issues.push("The invoice has no line items");
  input.items.forEach((item, i) => {
    const line = `Line ${i + 1}`;
    if (blank(item.description)) issues.push(`${line}: description is missing`);
    if (blank(item.hsnSac)) issues.push(`${line}: HSN/SAC code is missing`);
    else if (!HSN_SAC_PATTERN.test(item.hsnSac!.trim())) issues.push(`${line}: HSN/SAC code must be 4, 6 or 8 digits`);
    if (!positive(item.quantity)) issues.push(`${line}: quantity is missing`);
    if (!present(item.unitPrice)) issues.push(`${line}: unit price is missing`);
    if (!item.hasTaxRate) issues.push(`${line}: tax rate is missing`);
  });

  if (input.number) issues.push(...invoiceNumberIssues(input.number));
  return issues;
}

/** Multi-line postal address from structured parts (empty parts are skipped). */
export function formatAddress(a: {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}): string {
  const cityLine = [a.city?.trim(), a.postalCode?.trim()].filter(Boolean).join(" - ");
  const lines = [a.addressLine1, a.addressLine2, cityLine, a.state, a.country]
    .map((l) => l?.trim())
    .filter((l): l is string => Boolean(l));
  return lines.join("\n");
}

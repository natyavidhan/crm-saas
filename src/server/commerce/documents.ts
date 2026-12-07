/**
 * Server-side building blocks shared by quotations and invoices: input schemas, customer
 * resolution (billing snapshot from contact/company), line pricing and supplier details.
 * No `next/*` imports – used by services, the PDF renderer and seed scripts.
 */
import { z } from "zod";
import type { Organization } from "@/generated/prisma/client";
import { prisma, type TenantDb, type TenantTx } from "@/server/db";
import { can, type Ctx } from "@/server/context";
import { ValidationError } from "@/server/errors";
import { logActivity } from "@/server/services/activity.service";
import { stateCodeFromName, stateName, validateGstin } from "@/lib/gst";
import { formatMoney } from "@/lib/format";
import { fullName } from "@/lib/utils-shared";
import { calculateGst, lineColumns, normalizeStateCode, totalColumns, type GstCalculation } from "./gst";
import { DecimalInputError, formatScaled, paiseToNumber, parseScaled } from "./money";
import { formatAddress, HSN_SAC_PATTERN } from "./compliance";
import { calendarDateInTimeZone, parseDateOnly } from "./numbering";

// ───────────────────────────── Input schemas ─────────────────────────────

/** Validates a decimal with exact scale and returns its canonical string ("2.5"). */
export function decimalField(
  scale: number,
  label: string,
  opts: { fallback?: string; minExclusive?: bigint; max?: bigint; maxLabel?: string } = {},
) {
  // `.optional()` before the transform: zod 4 rejects missing keys otherwise.
  return z.unknown().optional().transform((value, ctx) => {
    if (value === null || value === undefined || (typeof value === "string" && !value.trim())) {
      if (opts.fallback !== undefined) return opts.fallback;
      ctx.addIssue(`${label} is required.`);
      return z.NEVER;
    }
    try {
      const scaled = parseScaled(value, scale, label);
      if (opts.minExclusive !== undefined && scaled <= opts.minExclusive) {
        ctx.addIssue(`${label} must be greater than ${formatScaled(opts.minExclusive, scale, { trim: true })}.`);
        return z.NEVER;
      }
      if (opts.max !== undefined && scaled > opts.max) {
        ctx.addIssue(opts.maxLabel ?? `${label} is too large.`);
        return z.NEVER;
      }
      return formatScaled(scaled, scale, { trim: true });
    } catch (error) {
      ctx.addIssue(error instanceof DecimalInputError ? error.message : `${label} is invalid.`);
      return z.NEVER;
    }
  });
}

/** Money with 2 decimals, below the Decimal(14,2) limit. */
export const moneyField = (label: string, opts: { fallback?: string; positive?: boolean } = {}) =>
  decimalField(2, label, { fallback: opts.fallback, minExclusive: opts.positive ? 0n : undefined, max: 99_999_999_999_99n });

export const percentField = (label: string, fallback?: string) => decimalField(2, label, { fallback, max: 100_00n, maxLabel: `${label} cannot exceed 100%.` });

const idField = z
  .string()
  .trim()
  .max(64)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

/** Optional text: `undefined` = not provided (derive a default), `""`/`null` = explicitly blank. */
const maybeText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);

/** Calendar date: `undefined` = not provided, `null`/"" = cleared. */
export const dateField = (label = "Date") =>
  z.unknown().optional().transform((value, ctx): Date | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    const d = parseDateOnly(value);
    if (!d) {
      ctx.addIssue(`${label} is not a valid date.`);
      return z.NEVER;
    }
    return d;
  });

export const lineItemSchema = z.object({
  productId: idField,
  description: z.string().trim().min(1, "Description is required.").max(2000),
  hsnSac: z
    .string()
    .trim()
    .max(8, "HSN/SAC must be 4, 6 or 8 digits.")
    .nullable()
    .optional()
    .transform((v) => v || null)
    .refine((v) => !v || HSN_SAC_PATTERN.test(v), "HSN/SAC must be 4, 6 or 8 digits."),
  quantity: decimalField(3, "Quantity", { minExclusive: 0n, max: 999_999_999_999n }),
  unit: text(20),
  unitPrice: moneyField("Unit price"),
  discountPercent: percentField("Discount", "0"),
  taxRateId: idField,
});
export type LineItemInput = z.infer<typeof lineItemSchema>;

export const documentBaseSchema = z.object({
  contactId: idField,
  companyId: idField,
  dealId: idField,
  customerName: maybeText(200),
  customerEmail: maybeText(320).refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email."),
  customerGstin: maybeText(15)
    .transform((v) => (v ? v.toUpperCase() : v))
    .refine((v) => !v || validateGstin(v).valid, "Invalid GSTIN."),
  customerStateCode: maybeText(2).refine((v) => !v || normalizeStateCode(v) !== null, "Choose a valid state."),
  billingAddress: maybeText(1000),
  issueDate: dateField("Issue date"),
  notes: maybeText(5000),
  terms: maybeText(5000),
  items: z.array(lineItemSchema).min(1, "Add at least one line item.").max(200, "A document can have at most 200 lines."),
});
export type DocumentBaseInput = z.infer<typeof documentBaseSchema>;

// ───────────────────────────── Organisation (supplier) ─────────────────────────────

export async function getOrganization(ctx: Ctx): Promise<Organization> {
  return prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } });
}

/** Today's calendar date in the organisation's time zone (UTC midnight). */
export function orgToday(org: Pick<Organization, "timezone">, at: Date = new Date()): Date {
  return calendarDateInTimeZone(org.timezone || "Asia/Kolkata", at);
}

export function supplierAddress(org: Organization): string {
  return formatAddress({
    addressLine1: org.addressLine1,
    addressLine2: org.addressLine2,
    city: org.city,
    state: org.state ?? stateName(org.stateCode) ?? null,
    postalCode: org.postalCode,
  });
}

/** Current supplier details (drafts/quotations); issued invoices use their snapshot instead. */
export function supplierDetails(org: Organization) {
  return {
    name: org.legalName?.trim() || org.name,
    legalName: org.legalName?.trim() || null,
    tradeName: org.legalName?.trim() && org.legalName.trim() !== org.name ? org.name : null,
    gstin: org.gstin?.trim() || null,
    pan: org.pan?.trim() || null,
    stateCode: normalizeStateCode(org.stateCode),
    address: supplierAddress(org) || null,
    // Compliance needs a street line, not just a city.
    hasStreetAddress: Boolean(org.addressLine1?.trim()),
    email: org.email,
    phone: org.phone,
    website: org.website,
  };
}

/** "27-Maharashtra" style place-of-supply label. */
export function placeOfSupplyLabel(stateCode: string | null | undefined): string | null {
  const code = normalizeStateCode(stateCode);
  return code ? `${code}-${stateName(code)}` : null;
}

export function moneyLabel(paise: number, currency = "INR") {
  return formatMoney(paiseToNumber(paise), currency, { decimals: 2 });
}

// ───────────────────────────── Customer ─────────────────────────────

type ContactRow = {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  gstin: string | null;
  stateCode: string | null;
  companyId: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
};
type CompanyRow = Omit<ContactRow, "firstName" | "lastName" | "companyId"> & { name: string };

export interface BillingProfile {
  name: string | null;
  email: string | null;
  gstin: string | null;
  stateCode: string | null;
  address: string | null;
}

function stateOf(r: { stateCode: string | null; gstin: string | null; state: string | null }): string | null {
  const gstinCheck = r.gstin ? validateGstin(r.gstin) : null;
  return normalizeStateCode(r.stateCode) ?? (gstinCheck?.valid ? gstinCheck.stateCode : null) ?? normalizeStateCode(stateCodeFromName(r.state)) ?? null;
}

/** Billing details for a customer: the company's (B2B) when there is one, otherwise the contact's. */
export function billingProfile(contact: ContactRow | null, company: CompanyRow | null): BillingProfile {
  if (company) {
    return {
      name: company.name,
      email: company.email ?? contact?.email ?? null,
      gstin: company.gstin ?? null,
      stateCode: stateOf(company) ?? (contact ? stateOf(contact) : null),
      address: formatAddress(company) || (contact ? formatAddress(contact) : "") || null,
    };
  }
  if (contact) {
    return {
      name: fullName(contact.firstName, contact.lastName) || null,
      email: contact.email,
      gstin: contact.gstin,
      stateCode: stateOf(contact),
      address: formatAddress(contact) || null,
    };
  }
  return { name: null, email: null, gstin: null, stateCode: null, address: null };
}

const CUSTOMER_SELECT = {
  id: true,
  email: true,
  gstin: true,
  stateCode: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  country: true,
  postalCode: true,
} as const;

/** Where-fragment limiting deals to the ones the user may see (null = may not link deals). */
export function dealScope(ctx: Ctx): Record<string, unknown> | null {
  if (ctx.actorType !== "USER") return {};
  if (can(ctx, "deals.read.all")) return {};
  if (can(ctx, "deals.read.own")) return { ownerId: ctx.userId };
  return null;
}

export async function loadCustomerRefs(
  db: TenantDb | TenantTx,
  ctx: Ctx,
  ids: { contactId: string | null; companyId: string | null; dealId: string | null },
  opts: { trustedDealId?: string | null } = {},
) {
  const scope = ids.dealId && ids.dealId === opts.trustedDealId ? {} : dealScope(ctx);
  // Sequential: `db` may be an interactive transaction (one query at a time).
  const contact = ids.contactId ? await db.contact.findFirst({ where: { id: ids.contactId }, select: { ...CUSTOMER_SELECT, firstName: true, lastName: true, companyId: true } }) : null;
  const company = ids.companyId ? await db.company.findFirst({ where: { id: ids.companyId }, select: { ...CUSTOMER_SELECT, name: true } }) : null;
  const deal =
    ids.dealId && scope
      ? await db.deal.findFirst({ where: { id: ids.dealId, ...scope }, select: { id: true, title: true, value: true, contactId: true, companyId: true, ownerId: true } })
      : null;
  if (ids.contactId && !contact) throw new ValidationError("Unknown contact.", { contactId: ["Unknown contact"] });
  if (ids.companyId && !company) throw new ValidationError("Unknown company.", { companyId: ["Unknown company"] });
  if (ids.dealId && !deal) throw new ValidationError("Unknown deal.", { dealId: ["Unknown deal"] });
  return { contact, company, deal };
}

export interface ResolvedCustomer {
  contactId: string | null;
  companyId: string | null;
  dealId: string | null;
  customerName: string;
  customerEmail: string | null;
  customerGstin: string | null;
  customerStateCode: string | null;
  billingAddress: string | null;
  placeOfSupply: string | null;
}

/**
 * Resolves the customer snapshot for a document. Fields that were not provided (`undefined`) are
 * filled from the company/contact; explicitly blank fields stay blank.
 */
export async function resolveCustomer(
  db: TenantDb | TenantTx,
  ctx: Ctx,
  data: Pick<DocumentBaseInput, "contactId" | "companyId" | "dealId" | "customerName" | "customerEmail" | "customerGstin" | "customerStateCode" | "billingAddress">,
  opts: { trustedDealId?: string | null } = {},
): Promise<ResolvedCustomer> {
  let { contactId, companyId } = data;
  const firstPass = await loadCustomerRefs(db, ctx, { contactId, companyId, dealId: data.dealId }, opts);
  // A deal without an explicit customer brings its own contact/company.
  if (firstPass.deal && !contactId && !companyId) {
    contactId = firstPass.deal.contactId;
    companyId = firstPass.deal.companyId;
  }
  const refs =
    contactId !== data.contactId || companyId !== data.companyId ? await loadCustomerRefs(db, ctx, { contactId, companyId, dealId: data.dealId }, { trustedDealId: data.dealId }) : firstPass;
  const profile = billingProfile(refs.contact, refs.company);
  const pick = <T,>(given: T | undefined, fallback: T) => (given === undefined ? fallback : given);
  const customerName = (data.customerName || profile.name || "").trim();
  if (!customerName) throw new ValidationError("Enter the customer's name or pick a contact/company.", { customerName: ["Customer name is required."] });
  let gstin = pick(data.customerGstin, profile.gstin ? profile.gstin.toUpperCase() : null);
  if (gstin && !validateGstin(gstin).valid) gstin = data.customerGstin === undefined ? null : gstin; // ignore an invalid GSTIN stored on the record
  const gstinState = gstin ? validateGstin(gstin) : null;
  // The GSTIN's state is the fallback place of supply when no state was chosen.
  const stateCode = normalizeStateCode(pick(data.customerStateCode, profile.stateCode)) ?? (gstinState?.valid ? gstinState.stateCode : null);
  return {
    contactId: refs.contact?.id ?? null,
    companyId: refs.company?.id ?? null,
    dealId: refs.deal?.id ?? null,
    customerName,
    customerEmail: pick(data.customerEmail, profile.email),
    customerGstin: gstin,
    customerStateCode: stateCode,
    billingAddress: pick(data.billingAddress, profile.address),
    placeOfSupply: placeOfSupplyLabel(stateCode),
  };
}

// ───────────────────────────── Lines ─────────────────────────────

export interface PricedLines {
  rows: {
    productId: string | null;
    position: number;
    description: string;
    hsnSac: string | null;
    quantity: string;
    unit: string | null;
    unitPrice: string;
    discountPercent: string;
    taxRateId: string | null;
    taxRate: string;
    isGst: boolean;
    taxableAmount: string;
    cgstAmount: string;
    sgstAmount: string;
    igstAmount: string;
    otherTaxAmount: string;
    taxAmount: string;
    lineTotal: string;
  }[];
  totals: ReturnType<typeof totalColumns>;
  calc: GstCalculation;
}

/** Validates product/tax-rate references, snapshots the tax rates and prices every line. */
export async function priceLines(
  db: TenantDb | TenantTx,
  items: LineItemInput[],
  supplierStateCode: string | null,
  placeOfSupplyStateCode: string | null,
): Promise<PricedLines> {
  const taxRateIds = [...new Set(items.map((i) => i.taxRateId).filter((v): v is string => Boolean(v)))];
  const productIds = [...new Set(items.map((i) => i.productId).filter((v): v is string => Boolean(v)))];
  const rates = taxRateIds.length ? await db.taxRate.findMany({ where: { id: { in: taxRateIds } } }) : [];
  const products = productIds.length ? await db.product.findMany({ where: { id: { in: productIds } }, select: { id: true } }) : [];
  const rateById = new Map(rates.map((r) => [r.id, r]));
  const productIdsFound = new Set(products.map((p) => p.id));
  items.forEach((item, i) => {
    if (item.taxRateId && !rateById.has(item.taxRateId)) throw new ValidationError(`Line ${i + 1}: unknown tax rate.`, { [`items.${i}.taxRateId`]: ["Unknown tax rate"] });
    if (item.productId && !productIdsFound.has(item.productId)) throw new ValidationError(`Line ${i + 1}: unknown product.`, { [`items.${i}.productId`]: ["Unknown product"] });
  });
  const snapshot = items.map((item) => {
    const rate = item.taxRateId ? rateById.get(item.taxRateId)! : null;
    return { rate: rate ? decimalString(rate.rate) : "0", isGst: rate ? rate.isGst : true, taxRateId: rate?.id ?? null };
  });
  const calc = calculateGst({
    supplierStateCode,
    placeOfSupplyStateCode,
    lines: items.map((item, i) => ({ quantity: item.quantity, unitPrice: item.unitPrice, discountPercent: item.discountPercent, taxRate: snapshot[i]!.rate, isGst: snapshot[i]!.isGst })),
  });
  const rows = items.map((item, i) => ({
    productId: item.productId,
    position: i,
    description: item.description,
    hsnSac: item.hsnSac,
    quantity: item.quantity,
    unit: item.unit,
    unitPrice: item.unitPrice,
    discountPercent: item.discountPercent,
    taxRateId: snapshot[i]!.taxRateId,
    taxRate: snapshot[i]!.rate,
    isGst: snapshot[i]!.isGst,
    ...lineColumns(calc.lines[i]!),
  }));
  return { rows, totals: totalColumns(calc.totals), calc };
}

/** Re-prices stored items (e.g. when the supplier state changed between draft and issue). */
export function repriceStoredItems(
  items: { quantity: unknown; unitPrice: unknown; discountPercent: unknown; taxRate: unknown; isGst: boolean }[],
  supplierStateCode: string | null,
  placeOfSupplyStateCode: string | null,
) {
  const calc = calculateGst({
    supplierStateCode,
    placeOfSupplyStateCode,
    lines: items.map((i) => ({ quantity: i.quantity, unitPrice: i.unitPrice, discountPercent: i.discountPercent, taxRate: i.taxRate, isGst: i.isGst })),
  });
  return { calc, lineColumns: calc.lines.map(lineColumns), totals: totalColumns(calc.totals) };
}

/**
 * Adds a QUOTATION / INVOICE / PAYMENT entry to the timelines of the document's contact, company
 * and deal. Documents without any related record have no timeline to write to.
 */
export async function logDocumentActivity(
  tx: TenantTx,
  ctx: Ctx,
  doc: { contactId: string | null; companyId: string | null; dealId: string | null },
  input: { type: "QUOTATION" | "INVOICE" | "PAYMENT"; title: string; body?: string | null; metadata?: Record<string, unknown>; occurredAt?: Date },
) {
  if (!doc.contactId && !doc.companyId && !doc.dealId) return;
  await logActivity(tx, ctx, { ...input, contactId: doc.contactId, companyId: doc.companyId, dealId: doc.dealId });
}

/** Prisma Decimal / number → plain decimal string (never exponent notation). */
export function decimalString(value: unknown): string {
  if (value && typeof value === "object" && typeof (value as { toFixed?: unknown }).toFixed === "function") return (value as { toFixed: () => string }).toFixed();
  return String(value ?? "0");
}

/** Copies stored item rows into line inputs (quotation → invoice, duplicate). */
export function itemsToLineInputs(
  items: { productId: string | null; description: string; hsnSac: string | null; quantity: unknown; unit: string | null; unitPrice: unknown; discountPercent: unknown; taxRateId: string | null }[],
): LineItemInput[] {
  return items.map((i) => ({
    productId: i.productId,
    description: i.description,
    hsnSac: i.hsnSac,
    quantity: decimalString(i.quantity),
    unit: i.unit,
    unitPrice: decimalString(i.unitPrice),
    discountPercent: decimalString(i.discountPercent),
    taxRateId: i.taxRateId,
  }));
}

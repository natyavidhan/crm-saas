import { z } from "zod";
import type { Prisma, QuotationStatus } from "@/generated/prisma/client";
import { tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { withEvents } from "@/server/events/events";
import {
  billingProfile,
  dateField,
  dealScope,
  decimalString,
  documentBaseSchema,
  getOrganization,
  loadCustomerRefs,
  logDocumentActivity,
  moneyLabel,
  orgToday,
  priceLines,
  resolveCustomer,
  supplierDetails,
} from "@/server/commerce/documents";
import { lockRow, nextSequenceValue } from "@/server/commerce/sequence";
import { addDaysUtc, dateOnlyString, fiscalYearOf, formatQuotationNumber } from "@/server/commerce/numbering";
import { toPaise } from "@/server/commerce/money";
import { stateName } from "@/lib/gst";
import { fullName } from "@/lib/utils-shared";

/** Default validity of a new quotation. */
export const QUOTATION_VALIDITY_DAYS = 30;

export const quotationInputSchema = documentBaseSchema.extend({ validUntil: dateField("Valid until") });

export const QUOTATION_STATUS_FILTERS = ["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED", "CONVERTED"] as const;

export const quotationListSchema = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  status: z.enum(QUOTATION_STATUS_FILTERS).optional().catch(undefined),
  contactId: z.string().max(64).optional().catch(undefined),
  companyId: z.string().max(64).optional().catch(undefined),
  dealId: z.string().max(64).optional().catch(undefined),
  sort: z.enum(["issueDate", "number", "total", "validUntil", "customerName"]).default("issueDate").catch("issueDate"),
  dir: z.enum(["asc", "desc"]).default("desc").catch("desc"),
  page: z.coerce.number().int().min(1).default(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25).catch(25),
});

const EDITABLE: QuotationStatus[] = ["DRAFT", "SENT"];

/** DRAFT/SENT quotations past their validity date are shown as expired. */
export function isQuotationExpired(q: { status: string; validUntil: Date | null }, today: Date): boolean {
  return (q.status === "DRAFT" || q.status === "SENT") && q.validUntil !== null && q.validUntil < today;
}

export function quotationDisplayStatus(q: { status: string; validUntil: Date | null }, today: Date): QuotationStatus {
  return (isQuotationExpired(q, today) ? "EXPIRED" : q.status) as QuotationStatus;
}

function statusWhere(status: (typeof QUOTATION_STATUS_FILTERS)[number], today: Date): Prisma.QuotationWhereInput {
  switch (status) {
    case "EXPIRED":
      return { OR: [{ status: "EXPIRED" }, { status: { in: EDITABLE }, validUntil: { lt: today } }] };
    case "DRAFT":
    case "SENT":
      return { status, OR: [{ validUntil: null }, { validUntil: { gte: today } }] };
    default:
      return { status };
  }
}

// ───────────────────────────── Queries ─────────────────────────────

export async function listQuotations(ctx: Ctx, params: z.input<typeof quotationListSchema>) {
  authorize(ctx, "quotations.read");
  const p = quotationListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const org = await getOrganization(ctx);
  const today = orgToday(org);
  const and: Prisma.QuotationWhereInput[] = [];
  if (p.status) and.push(statusWhere(p.status, today));
  if (p.contactId) and.push({ contactId: p.contactId });
  if (p.companyId) and.push({ companyId: p.companyId });
  if (p.dealId) and.push({ dealId: p.dealId });
  if (p.q) {
    and.push({
      OR: [
        { number: { contains: p.q, mode: "insensitive" } },
        { customerName: { contains: p.q, mode: "insensitive" } },
        { customerGstin: { contains: p.q.toUpperCase() } },
        { company: { name: { contains: p.q, mode: "insensitive" } } },
      ],
    });
  }
  const where: Prisma.QuotationWhereInput = and.length ? { AND: and } : {};
  const open: Prisma.QuotationWhereInput = { status: { in: EDITABLE }, OR: [{ validUntil: null }, { validUntil: { gte: today } }] };
  const [rows, total, filteredSum, openSum, acceptedSum, convertedSum] = await Promise.all([
    db.quotation.findMany({
      where,
      orderBy: [{ [p.sort]: p.sort === "validUntil" ? { sort: p.dir, nulls: "last" } : p.dir }, { number: "desc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        contact: { select: { id: true, firstName: true, lastName: true } },
        company: { select: { id: true, name: true } },
        deal: { select: { id: true, title: true } },
        invoice: { select: { id: true, number: true, status: true } },
      },
    }),
    db.quotation.count({ where }),
    db.quotation.aggregate({ where, _sum: { total: true } }),
    db.quotation.aggregate({ where: open, _sum: { total: true }, _count: { _all: true } }),
    db.quotation.aggregate({ where: { status: "ACCEPTED" }, _sum: { total: true }, _count: { _all: true } }),
    db.quotation.aggregate({ where: { status: "CONVERTED" }, _sum: { total: true }, _count: { _all: true } }),
  ]);
  return {
    rows: rows.map((r) => ({ ...r, displayStatus: quotationDisplayStatus(r, today) })),
    total,
    page: p.page,
    pageSize: p.pageSize,
    params: p,
    today,
    summary: {
      filteredTotal: toPaise(filteredSum._sum.total),
      open: { count: openSum._count._all, total: toPaise(openSum._sum.total) },
      accepted: { count: acceptedSum._count._all, total: toPaise(acceptedSum._sum.total) },
      converted: { count: convertedSum._count._all, total: toPaise(convertedSum._sum.total) },
    },
  };
}

export async function getQuotation(ctx: Ctx, id: string) {
  authorize(ctx, "quotations.read");
  const db = tenantDb(ctx.organizationId);
  const quotation = await db.quotation.findFirst({
    where: { id },
    include: {
      items: { orderBy: { position: "asc" } },
      contact: { select: { id: true, firstName: true, lastName: true, email: true } },
      company: { select: { id: true, name: true } },
      deal: { select: { id: true, title: true } },
      createdBy: { select: { id: true, name: true } },
      invoice: { select: { id: true, number: true, status: true, total: true } },
    },
  });
  if (!quotation) throw new NotFoundError("Quotation");
  const org = await getOrganization(ctx);
  const today = orgToday(org);
  return {
    quotation,
    org,
    supplier: supplierDetails(org),
    today,
    displayStatus: quotationDisplayStatus(quotation, today),
    expired: isQuotationExpired(quotation, today),
  };
}

// ───────────────────────────── Mutations ─────────────────────────────

function checkValidity(issueDate: Date, validUntil: Date | null) {
  if (validUntil && validUntil < issueDate) throw new ValidationError("“Valid until” must be on or after the quotation date.", { validUntil: ["Must be on or after the quotation date"] });
}

export async function createQuotation(ctx: Ctx, input: unknown) {
  authorize(ctx, "quotations.manage");
  const data = parseInput(quotationInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const org = await getOrganization(ctx);
  const customer = await resolveCustomer(db, ctx, data);
  const issueDate = data.issueDate ?? orgToday(org);
  const validUntil = data.validUntil === undefined ? addDaysUtc(issueDate, QUOTATION_VALIDITY_DAYS) : data.validUntil;
  checkValidity(issueDate, validUntil);
  const priced = await priceLines(db, data.items, org.stateCode, customer.customerStateCode);
  const fy = fiscalYearOf(issueDate);

  return withEvents(ctx, async (tx) => {
    const seq = await nextSequenceValue(tx, ctx.organizationId, "QUOTATION", fy);
    const number = formatQuotationNumber(org.quotationPrefix, fy, seq);
    const quotation = await tx.quotation.create({
      data: {
        organizationId: ctx.organizationId,
        number,
        status: "DRAFT",
        ...customer,
        issueDate,
        validUntil,
        currency: org.currency,
        ...priced.totals,
        notes: data.notes ?? null,
        terms: data.terms === undefined ? org.invoiceTerms : data.terms,
        createdById: ctx.userId,
        items: { create: priced.rows },
      },
    });
    await logDocumentActivity(tx, ctx, quotation, {
      type: "QUOTATION",
      title: `Quotation ${number} created · ${moneyLabel(priced.calc.totals.total, quotation.currency)}`,
      metadata: { quotationId: quotation.id, number },
    });
    return quotation;
  });
}

export async function updateQuotation(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "quotations.manage");
  const data = parseInput(quotationInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const existing = await db.quotation.findFirst({ where: { id } });
  if (!existing) throw new NotFoundError("Quotation");
  if (!EDITABLE.includes(existing.status)) throw new ConflictError("Only draft or sent quotations can be edited.");
  const org = await getOrganization(ctx);
  const customer = await resolveCustomer(db, ctx, data, { trustedDealId: existing.dealId });
  const issueDate = data.issueDate ?? existing.issueDate;
  const validUntil = data.validUntil === undefined ? existing.validUntil : data.validUntil;
  checkValidity(issueDate, validUntil);
  const priced = await priceLines(db, data.items, org.stateCode, customer.customerStateCode);

  return withEvents(ctx, async (tx) => {
    await lockRow(tx, "Quotation", id, ctx.organizationId);
    const res = await tx.quotation.updateMany({
      where: { id, status: { in: EDITABLE } },
      data: {
        ...customer,
        issueDate,
        validUntil,
        ...priced.totals,
        notes: data.notes === undefined ? existing.notes : data.notes,
        terms: data.terms === undefined ? existing.terms : data.terms,
      },
    });
    if (!res.count) throw new ConflictError("This quotation changed status meanwhile and can no longer be edited.");
    await tx.quotationItem.deleteMany({ where: { quotationId: id } });
    await tx.quotationItem.createMany({ data: priced.rows.map((r) => ({ ...r, quotationId: id })) });
    const before = toPaise(existing.total);
    if (before !== priced.calc.totals.total) {
      await logDocumentActivity(tx, ctx, customer, {
        type: "QUOTATION",
        title: `Quotation ${existing.number} revised · ${moneyLabel(priced.calc.totals.total, existing.currency)}`,
        metadata: { quotationId: id, previousTotal: decimalString(existing.total) },
      });
    }
    return tx.quotation.findFirstOrThrow({ where: { id } });
  });
}

async function transition(
  ctx: Ctx,
  id: string,
  opts: { from: QuotationStatus[]; to: QuotationStatus; verb: string; data?: Prisma.QuotationUncheckedUpdateManyInput; rejectExpired?: boolean },
) {
  authorize(ctx, "quotations.manage");
  const org = await getOrganization(ctx);
  return withEvents(ctx, async (tx, emit) => {
    await lockRow(tx, "Quotation", id, ctx.organizationId);
    const q = await tx.quotation.findFirst({ where: { id } });
    if (!q) throw new NotFoundError("Quotation");
    if (q.status === opts.to) return q;
    if (!opts.from.includes(q.status)) throw new ConflictError(`This quotation is ${q.status.toLowerCase()} and cannot be ${opts.verb}.`);
    if (opts.rejectExpired && isQuotationExpired(q, orgToday(org))) {
      throw new ConflictError(`This quotation expired on ${dateOnlyString(q.validUntil!)}. Extend “Valid until” before marking it ${opts.verb}.`);
    }
    await tx.quotation.updateMany({ where: { id }, data: { status: opts.to, ...opts.data } });
    await logDocumentActivity(tx, ctx, q, {
      type: "QUOTATION",
      title: `Quotation ${q.number} ${opts.verb} · ${moneyLabel(toPaise(q.total), q.currency)}`,
      metadata: { quotationId: id, number: q.number, status: opts.to },
    });
    if (opts.to === "ACCEPTED") {
      await emit({
        type: "quotation.accepted",
        entityType: "quotation",
        entityId: id,
        payload: { quotationId: id, number: q.number, total: Number(decimalString(q.total)), contactId: q.contactId, companyId: q.companyId, dealId: q.dealId },
      });
    }
    return tx.quotation.findFirstOrThrow({ where: { id } });
  });
}

export function markQuotationSent(ctx: Ctx, id: string) {
  return transition(ctx, id, { from: ["DRAFT"], to: "SENT", verb: "sent", data: { sentAt: new Date() }, rejectExpired: true });
}

export function acceptQuotation(ctx: Ctx, id: string) {
  return transition(ctx, id, { from: ["DRAFT", "SENT"], to: "ACCEPTED", verb: "accepted", data: { acceptedAt: new Date() }, rejectExpired: true });
}

export function rejectQuotation(ctx: Ctx, id: string) {
  return transition(ctx, id, { from: ["DRAFT", "SENT", "ACCEPTED"], to: "REJECTED", verb: "rejected" });
}

export async function deleteQuotation(ctx: Ctx, id: string) {
  authorize(ctx, "quotations.manage");
  const db = tenantDb(ctx.organizationId);
  const q = await db.quotation.findFirst({ where: { id }, include: { invoice: { select: { id: true } } } });
  if (!q) throw new NotFoundError("Quotation");
  if (q.status === "CONVERTED" || q.invoice) throw new ConflictError("This quotation has been converted to an invoice and cannot be deleted.");
  await withEvents(ctx, async (tx) => {
    await tx.quotation.delete({ where: { id } });
    await audit(ctx, "quotation.deleted", { type: "Quotation", id }, { number: q.number, status: q.status, total: decimalString(q.total), customer: q.customerName }, tx);
  });
}

// ─────────────────── Editor support (shared with invoices) ───────────────────

/** Tax rates, supplier state and defaults for the quotation/invoice editor. */
export async function getEditorOptions(ctx: Ctx, opts: { includeTaxRateIds?: string[] } = {}) {
  authorize(ctx, ["quotations.manage", "invoices.manage"]);
  const db = tenantDb(ctx.organizationId);
  const org = await getOrganization(ctx);
  const taxRates = await db.taxRate.findMany({
    where: { OR: [{ isActive: true }, ...(opts.includeTaxRateIds?.length ? [{ id: { in: opts.includeTaxRateIds } }] : [])] },
    orderBy: [{ isGst: "desc" }, { rate: "asc" }, { name: "asc" }],
  });
  const supplierStateCode = supplierDetails(org).stateCode;
  return {
    supplierStateCode,
    supplierStateName: stateName(supplierStateCode) ?? null,
    taxRates: taxRates.map((t) => ({ id: t.id, name: t.name, rate: decimalString(t.rate), isGst: t.isGst, isActive: t.isActive })),
    defaultTaxRateId: taxRates.find((t) => t.isDefault && t.isActive)?.id ?? null,
    defaultTerms: org.invoiceTerms ?? "",
    invoiceDueDays: org.invoiceDueDays,
    validityDays: QUOTATION_VALIDITY_DAYS,
    today: dateOnlyString(orgToday(org)),
    currency: org.currency,
  };
}

/** Billing details (and open deals) for a picked contact/company – used to prefill the editor. */
export async function getCustomerProfile(ctx: Ctx, input: { contactId?: string | null; companyId?: string | null; suggestCompany?: boolean }) {
  authorize(ctx, ["quotations.manage", "invoices.manage"]);
  const db = tenantDb(ctx.organizationId);
  const { contact, company } = await loadCustomerRefs(db, ctx, { contactId: input.contactId || null, companyId: input.companyId || null, dealId: null });
  // When only a contact is picked, bill their company (B2B) unless the user removed it on purpose.
  const suggestedCompany =
    input.suggestCompany !== false && !company && contact?.companyId
      ? await db.company.findFirst({
          where: { id: contact.companyId },
          select: { id: true, name: true, email: true, gstin: true, stateCode: true, addressLine1: true, addressLine2: true, city: true, state: true, country: true, postalCode: true },
        })
      : null;
  const effectiveCompany = company ?? suggestedCompany;
  const scope = dealScope(ctx);
  const or: Prisma.DealWhereInput[] = [];
  if (contact) or.push({ contactId: contact.id });
  if (effectiveCompany) or.push({ companyId: effectiveCompany.id });
  const deals =
    scope && or.length
      ? await db.deal.findMany({
          where: { ...scope, archivedAt: null, status: { not: "LOST" }, OR: or },
          orderBy: { createdAt: "desc" },
          take: 25,
          select: { id: true, title: true, status: true, value: true },
        })
      : [];
  return {
    profile: billingProfile(contact, effectiveCompany),
    suggestedCompany: suggestedCompany ? { id: suggestedCompany.id, label: suggestedCompany.name } : null,
    deals: deals.map((d) => ({ id: d.id, title: d.title, status: d.status, value: decimalString(d.value) })),
  };
}

/** Prefill for /quotations/new and /invoices/new (?dealId=, ?contactId=, ?companyId=). */
export async function getDocumentPrefill(ctx: Ctx, params: { dealId?: string | null; contactId?: string | null; companyId?: string | null }) {
  authorize(ctx, ["quotations.manage", "invoices.manage"]);
  const db = tenantDb(ctx.organizationId);
  let contactId = params.contactId || null;
  let companyId = params.companyId || null;
  let deal: { id: string; title: string; value: string } | null = null;
  if (params.dealId) {
    const scope = dealScope(ctx);
    const d = scope ? await db.deal.findFirst({ where: { id: params.dealId, ...scope }, select: { id: true, title: true, value: true, contactId: true, companyId: true } }) : null;
    if (d) {
      deal = { id: d.id, title: d.title, value: decimalString(d.value) };
      contactId = contactId ?? d.contactId;
      companyId = companyId ?? d.companyId;
    }
  }
  const [contact, company] = await Promise.all([
    contactId ? db.contact.findFirst({ where: { id: contactId }, select: { id: true, firstName: true, lastName: true } }) : null,
    companyId ? db.company.findFirst({ where: { id: companyId }, select: { id: true, name: true } }) : null,
  ]);
  const customer = contact || company ? await getCustomerProfile(ctx, { contactId: contact?.id, companyId: company?.id }) : null;
  return {
    deal,
    contact: contact ? { id: contact.id, label: fullName(contact.firstName, contact.lastName) } : null,
    company: company ? { id: company.id, label: company.name } : (customer?.suggestedCompany ?? null),
    profile: customer?.profile ?? billingProfile(null, null),
  };
}

import { z } from "zod";
import type { InvoiceStatus, Organization, Prisma } from "@/generated/prisma/client";
import { tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { withEvents } from "@/server/events/events";
import {
  dateField,
  decimalString,
  documentBaseSchema,
  getOrganization,
  itemsToLineInputs,
  logDocumentActivity,
  moneyField,
  moneyLabel,
  orgToday,
  placeOfSupplyLabel,
  priceLines,
  repriceStoredItems,
  resolveCustomer,
  supplierDetails,
} from "@/server/commerce/documents";
import { invoiceComplianceIssues } from "@/server/commerce/compliance";
import { determineSupplyType } from "@/server/commerce/gst";
import { lockRow, nextSequenceValue } from "@/server/commerce/sequence";
import { addDaysUtc, daysBetween, fiscalYearOf, formatInvoiceNumber } from "@/server/commerce/numbering";
import { paiseToDecimal, toPaise } from "@/server/commerce/money";
import { isQuotationExpired } from "@/server/services/quotation.service";

export const invoiceInputSchema = documentBaseSchema.extend({ dueDate: dateField("Due date") });

export const issueInvoiceSchema = z.object({
  issueDate: dateField("Invoice date"),
  dueDate: dateField("Due date"),
});

export const PAYMENT_METHODS = ["BANK_TRANSFER", "UPI", "CASH", "CHEQUE", "CARD", "OTHER"] as const;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);

export const paymentInputSchema = z.object({
  amount: moneyField("Amount", { positive: true }),
  method: z.enum(PAYMENT_METHODS, { message: "Choose a payment method." }),
  paidAt: dateField("Payment date"),
  reference: optionalText(120),
  notes: optionalText(1000),
});

export const INVOICE_STATUS_FILTERS = ["DRAFT", "UNPAID", "OVERDUE", "ISSUED", "PARTIALLY_PAID", "PAID", "VOID"] as const;

export const invoiceListSchema = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  status: z.enum(INVOICE_STATUS_FILTERS).optional().catch(undefined),
  contactId: z.string().max(64).optional().catch(undefined),
  companyId: z.string().max(64).optional().catch(undefined),
  dealId: z.string().max(64).optional().catch(undefined),
  sort: z.enum(["issueDate", "number", "dueDate", "total", "balanceDue", "customerName"]).default("issueDate").catch("issueDate"),
  dir: z.enum(["asc", "desc"]).default("desc").catch("desc"),
  page: z.coerce.number().int().min(1).default(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25).catch(25),
});

const OPEN: InvoiceStatus[] = ["ISSUED", "PARTIALLY_PAID"];

/** Overdue = an issued, not fully paid invoice whose due date is before today. */
export function isInvoiceOverdue(inv: { status: string; dueDate: Date | null }, today: Date): boolean {
  return (inv.status === "ISSUED" || inv.status === "PARTIALLY_PAID") && inv.dueDate !== null && inv.dueDate < today;
}

function statusWhere(status: (typeof INVOICE_STATUS_FILTERS)[number], today: Date): Prisma.InvoiceWhereInput {
  switch (status) {
    case "OVERDUE":
      return { status: { in: OPEN }, dueDate: { lt: today } };
    case "UNPAID":
      return { status: { in: OPEN } };
    default:
      return { status };
  }
}

type ComplianceItem = { description: string; hsnSac: string | null; quantity: unknown; unitPrice: unknown; taxRateId: string | null };

/** Runs the tax-invoice completeness check against the organisation's current details. */
export function checkInvoiceCompliance(
  org: Organization,
  inv: { number?: string | null; customerName: string; billingAddress: string | null; customerGstin: string | null; customerStateCode: string | null; companyId: string | null },
  items: ComplianceItem[],
) {
  const supplier = supplierDetails(org);
  return invoiceComplianceIssues({
    number: inv.number,
    supplier: { legalName: supplier.legalName, address: supplier.hasStreetAddress ? supplier.address : null, gstin: supplier.gstin, stateCode: supplier.stateCode },
    customer: { name: inv.customerName, billingAddress: inv.billingAddress, gstin: inv.customerGstin, isBusiness: Boolean(inv.companyId || inv.customerGstin) },
    placeOfSupplyKnown: determineSupplyType(supplier.stateCode, inv.customerStateCode).placeOfSupplyKnown,
    items: items.map((i) => ({ description: i.description, hsnSac: i.hsnSac, quantity: i.quantity, unitPrice: i.unitPrice, hasTaxRate: Boolean(i.taxRateId) })),
  });
}

// ───────────────────────────── Queries ─────────────────────────────

export async function listInvoices(ctx: Ctx, params: z.input<typeof invoiceListSchema>) {
  authorize(ctx, "invoices.read");
  const p = invoiceListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const org = await getOrganization(ctx);
  const today = orgToday(org);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const and: Prisma.InvoiceWhereInput[] = [];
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
        { quotation: { number: { contains: p.q, mode: "insensitive" } } },
      ],
    });
  }
  const where: Prisma.InvoiceWhereInput = and.length ? { AND: and } : {};
  const sortKey = p.sort === "number" || p.sort === "dueDate" ? { [p.sort]: { sort: p.dir, nulls: "last" as const } } : { [p.sort]: p.dir };
  const [rows, total, filtered, filteredOpen, outstanding, overdue, paidThisMonth, drafts] = await Promise.all([
    db.invoice.findMany({
      where,
      orderBy: [sortKey, { createdAt: "desc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        contact: { select: { id: true, firstName: true, lastName: true } },
        company: { select: { id: true, name: true } },
        quotation: { select: { id: true, number: true } },
      },
    }),
    db.invoice.count({ where }),
    db.invoice.aggregate({ where: { AND: [where, { status: { not: "DRAFT" } }] }, _sum: { total: true } }),
    db.invoice.aggregate({ where: { AND: [where, { status: { in: OPEN } }] }, _sum: { balanceDue: true } }),
    db.invoice.aggregate({ where: { status: { in: OPEN } }, _sum: { balanceDue: true }, _count: { _all: true } }),
    db.invoice.aggregate({ where: { status: { in: OPEN }, dueDate: { lt: today } }, _sum: { balanceDue: true }, _count: { _all: true } }),
    db.payment.aggregate({ where: { paidAt: { gte: monthStart } }, _sum: { amount: true }, _count: { _all: true } }),
    db.invoice.count({ where: { status: "DRAFT" } }),
  ]);
  return {
    rows: rows.map((r) => ({ ...r, overdue: isInvoiceOverdue(r, today), daysOverdue: r.dueDate && isInvoiceOverdue(r, today) ? daysBetween(r.dueDate, today) : 0 })),
    total,
    page: p.page,
    pageSize: p.pageSize,
    params: p,
    today,
    summary: {
      /** Invoiced value of the matching non-draft invoices (void included at face value). */
      filteredTotal: toPaise(filtered._sum.total),
      /** Balance still due on the matching issued / partially paid invoices. */
      filteredBalance: toPaise(filteredOpen._sum.balanceDue),
      outstanding: { count: outstanding._count._all, total: toPaise(outstanding._sum.balanceDue) },
      overdue: { count: overdue._count._all, total: toPaise(overdue._sum.balanceDue) },
      paidThisMonth: { count: paidThisMonth._count._all, total: toPaise(paidThisMonth._sum.amount) },
      drafts,
    },
  };
}

export async function getInvoice(ctx: Ctx, id: string) {
  authorize(ctx, "invoices.read");
  const db = tenantDb(ctx.organizationId);
  const invoice = await db.invoice.findFirst({
    where: { id },
    include: {
      items: { orderBy: { position: "asc" } },
      payments: { orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }], include: { recordedBy: { select: { id: true, name: true } } } },
      contact: { select: { id: true, firstName: true, lastName: true, email: true } },
      company: { select: { id: true, name: true } },
      deal: { select: { id: true, title: true } },
      quotation: { select: { id: true, number: true } },
      createdBy: { select: { id: true, name: true } },
    },
  });
  if (!invoice) throw new NotFoundError("Invoice");
  const org = await getOrganization(ctx);
  const today = orgToday(org);
  const current = supplierDetails(org);
  const isDraft = invoice.status === "DRAFT";
  // Issued invoices show the supplier snapshot taken when they were issued.
  const supplier = isDraft
    ? current
    : { ...current, name: invoice.supplierName ?? current.name, gstin: invoice.supplierGstin, address: invoice.supplierAddress, stateCode: invoice.supplierStateCode };
  const complianceIssues = isDraft
    ? checkInvoiceCompliance(org, { ...invoice, number: formatInvoiceNumber(org.invoicePrefix, fiscalYearOf(invoice.issueDate), 1) }, invoice.items)
    : invoice.complianceIssues;
  const overdue = isInvoiceOverdue(invoice, today);
  return {
    invoice,
    org,
    supplier,
    today,
    overdue,
    daysOverdue: overdue && invoice.dueDate ? daysBetween(invoice.dueDate, today) : 0,
    compliance: { issues: complianceIssues, preview: isDraft, isTaxInvoice: isDraft ? complianceIssues.length === 0 : invoice.isTaxInvoice },
  };
}

// ───────────────────────────── Drafts ─────────────────────────────

function checkDates(issueDate: Date, dueDate: Date | null) {
  if (dueDate && dueDate < issueDate) throw new ValidationError("The due date must be on or after the invoice date.", { dueDate: ["Must be on or after the invoice date"] });
}

export async function createInvoice(ctx: Ctx, input: unknown) {
  authorize(ctx, "invoices.manage");
  const data = parseInput(invoiceInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const org = await getOrganization(ctx);
  const customer = await resolveCustomer(db, ctx, data);
  const issueDate = data.issueDate ?? orgToday(org);
  const dueDate = data.dueDate ?? null;
  checkDates(issueDate, dueDate);
  const priced = await priceLines(db, data.items, org.stateCode, customer.customerStateCode);
  return withEvents(ctx, async (tx) => {
    const invoice = await tx.invoice.create({
      data: {
        organizationId: ctx.organizationId,
        status: "DRAFT",
        ...customer,
        issueDate,
        dueDate,
        currency: org.currency,
        ...priced.totals,
        amountPaid: "0",
        balanceDue: priced.totals.total,
        notes: data.notes ?? null,
        terms: data.terms === undefined ? org.invoiceTerms : data.terms,
        createdById: ctx.userId,
        items: { create: priced.rows },
      },
    });
    await logDocumentActivity(tx, ctx, invoice, {
      type: "INVOICE",
      title: `Draft invoice created · ${moneyLabel(priced.calc.totals.total, invoice.currency)}`,
      metadata: { invoiceId: invoice.id },
    });
    return invoice;
  });
}

export async function updateInvoice(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "invoices.manage");
  const data = parseInput(invoiceInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  const existing = await db.invoice.findFirst({ where: { id } });
  if (!existing) throw new NotFoundError("Invoice");
  if (existing.status !== "DRAFT") throw new ConflictError("Issued invoices cannot be edited. Void it and create a new invoice instead.");
  const org = await getOrganization(ctx);
  const customer = await resolveCustomer(db, ctx, data, { trustedDealId: existing.dealId });
  const issueDate = data.issueDate ?? existing.issueDate;
  const dueDate = data.dueDate === undefined ? existing.dueDate : data.dueDate;
  checkDates(issueDate, dueDate);
  const priced = await priceLines(db, data.items, org.stateCode, customer.customerStateCode);
  return withEvents(ctx, async (tx) => {
    await lockRow(tx, "Invoice", id, ctx.organizationId);
    const res = await tx.invoice.updateMany({
      where: { id, status: "DRAFT" },
      data: {
        ...customer,
        issueDate,
        dueDate,
        ...priced.totals,
        amountPaid: "0",
        balanceDue: priced.totals.total,
        notes: data.notes === undefined ? existing.notes : data.notes,
        terms: data.terms === undefined ? existing.terms : data.terms,
      },
    });
    if (!res.count) throw new ConflictError("This invoice was issued meanwhile and can no longer be edited.");
    await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
    await tx.invoiceItem.createMany({ data: priced.rows.map((r) => ({ ...r, invoiceId: id })) });
    return tx.invoice.findFirstOrThrow({ where: { id } });
  });
}

/** Deletes a draft. A draft converted from a quotation hands the quotation back (status ACCEPTED). */
export async function deleteInvoice(ctx: Ctx, id: string) {
  authorize(ctx, "invoices.manage");
  await withEvents(ctx, async (tx) => {
    if (!(await lockRow(tx, "Invoice", id, ctx.organizationId))) throw new NotFoundError("Invoice");
    const inv = await tx.invoice.findFirstOrThrow({ where: { id } });
    if (inv.status !== "DRAFT") throw new ConflictError("Only draft invoices can be deleted. Issued invoices keep their number – void them instead.");
    await tx.invoice.delete({ where: { id } });
    if (inv.quotationId) await tx.quotation.updateMany({ where: { id: inv.quotationId, status: "CONVERTED" }, data: { status: "ACCEPTED" } });
    await audit(ctx, "invoice.draft_deleted", { type: "Invoice", id }, { customer: inv.customerName, total: decimalString(inv.total), quotationId: inv.quotationId }, tx);
  });
}

/** Copies any invoice (e.g. a voided one) into a new draft with the same customer and lines. */
export async function duplicateInvoice(ctx: Ctx, id: string) {
  authorize(ctx, "invoices.manage");
  const db = tenantDb(ctx.organizationId);
  const source = await db.invoice.findFirst({ where: { id }, include: { items: { orderBy: { position: "asc" } } } });
  if (!source) throw new NotFoundError("Invoice");
  return createInvoice(ctx, {
    contactId: source.contactId,
    companyId: source.companyId,
    dealId: source.dealId,
    customerName: source.customerName,
    customerEmail: source.customerEmail,
    customerGstin: source.customerGstin,
    customerStateCode: source.customerStateCode,
    billingAddress: source.billingAddress,
    notes: source.notes,
    terms: source.terms,
    items: itemsToLineInputs(source.items),
  });
}

/** Converts a sent or accepted quotation into a draft invoice (the quotation becomes CONVERTED). */
export async function createInvoiceFromQuotation(ctx: Ctx, quotationId: string) {
  authorize(ctx, "invoices.manage");
  authorize(ctx, "quotations.read");
  const org = await getOrganization(ctx);
  const today = orgToday(org);
  return withEvents(ctx, async (tx, emit) => {
    if (!(await lockRow(tx, "Quotation", quotationId, ctx.organizationId))) throw new NotFoundError("Quotation");
    const q = await tx.quotation.findFirstOrThrow({ where: { id: quotationId }, include: { items: { orderBy: { position: "asc" } }, invoice: { select: { id: true } } } });
    if (q.invoice || q.status === "CONVERTED") throw new ConflictError("This quotation has already been converted to an invoice.");
    if (q.status !== "ACCEPTED" && q.status !== "SENT") throw new ConflictError("Only sent or accepted quotations can be converted to an invoice.");
    if (q.status === "SENT" && isQuotationExpired(q, today)) throw new ConflictError("This quotation has expired. Extend “Valid until” or create a new quotation.");
    const priced = await priceLines(tx, itemsToLineInputs(q.items), org.stateCode, q.customerStateCode);
    const invoice = await tx.invoice.create({
      data: {
        organizationId: ctx.organizationId,
        status: "DRAFT",
        quotationId: q.id,
        contactId: q.contactId,
        companyId: q.companyId,
        dealId: q.dealId,
        issueDate: today,
        dueDate: null,
        currency: q.currency,
        customerName: q.customerName,
        customerEmail: q.customerEmail,
        customerGstin: q.customerGstin,
        customerStateCode: q.customerStateCode,
        billingAddress: q.billingAddress,
        placeOfSupply: placeOfSupplyLabel(q.customerStateCode),
        ...priced.totals,
        amountPaid: "0",
        balanceDue: priced.totals.total,
        notes: q.notes,
        terms: q.terms ?? org.invoiceTerms,
        createdById: ctx.userId,
        items: { create: priced.rows },
      },
    });
    await tx.quotation.update({ where: { id: q.id }, data: { status: "CONVERTED", acceptedAt: q.acceptedAt ?? new Date() } });
    if (q.status === "SENT") {
      // Converting a sent quotation means the customer accepted it.
      await emit({
        type: "quotation.accepted",
        entityType: "quotation",
        entityId: q.id,
        payload: { quotationId: q.id, number: q.number, total: Number(decimalString(q.total)), contactId: q.contactId, companyId: q.companyId, dealId: q.dealId, via: "conversion" },
      });
    }
    await logDocumentActivity(tx, ctx, q, {
      type: "QUOTATION",
      title: `Quotation ${q.number} converted to an invoice`,
      metadata: { quotationId: q.id, invoiceId: invoice.id },
    });
    return invoice;
  });
}

// ───────────────────────────── Issue & void ─────────────────────────────

/**
 * Issues a draft: allocates the next gapless number for the financial year of the invoice date,
 * snapshots the supplier details, re-prices the lines with the current supplier state and records
 * which GST details are missing (isTaxInvoice is true only when none are).
 */
export async function issueInvoice(ctx: Ctx, id: string, input: unknown = {}) {
  authorize(ctx, "invoices.manage");
  const data = parseInput(issueInvoiceSchema, input ?? {});
  const org = await getOrganization(ctx);
  const supplier = supplierDetails(org);
  return withEvents(ctx, async (tx, emit) => {
    if (!(await lockRow(tx, "Invoice", id, ctx.organizationId))) throw new NotFoundError("Invoice");
    const inv = await tx.invoice.findFirstOrThrow({ where: { id }, include: { items: { orderBy: { position: "asc" } } } });
    if (inv.status !== "DRAFT") throw new ConflictError(`This invoice has already been issued${inv.number ? ` as ${inv.number}` : ""}.`);
    if (!inv.items.length) throw new ValidationError("Add at least one line item before issuing.");
    const issueDate = data.issueDate ?? inv.issueDate;
    const dueDate = data.dueDate ?? inv.dueDate ?? addDaysUtc(issueDate, org.invoiceDueDays);
    checkDates(issueDate, dueDate);

    const repriced = repriceStoredItems(inv.items, supplier.stateCode, inv.customerStateCode);
    for (const [i, item] of inv.items.entries()) {
      await tx.invoiceItem.update({ where: { id: item.id }, data: repriced.lineColumns[i]! });
    }
    const fy = fiscalYearOf(issueDate);
    const seq = await nextSequenceValue(tx, ctx.organizationId, "INVOICE", fy);
    const number = formatInvoiceNumber(org.invoicePrefix, fy, seq);
    const issues = [...new Set(checkInvoiceCompliance(org, { ...inv, number }, inv.items))];
    const updated = await tx.invoice.update({
      where: { id },
      data: {
        number,
        status: "ISSUED",
        issueDate,
        dueDate,
        issuedAt: new Date(),
        supplierName: supplier.name,
        supplierGstin: supplier.gstin,
        supplierAddress: supplier.address,
        supplierStateCode: supplier.stateCode,
        placeOfSupply: placeOfSupplyLabel(inv.customerStateCode),
        ...repriced.totals,
        amountPaid: "0",
        balanceDue: repriced.totals.total,
        isTaxInvoice: issues.length === 0,
        complianceIssues: issues,
      },
    });
    await logDocumentActivity(tx, ctx, inv, {
      type: "INVOICE",
      title: `Invoice ${number} issued · ${moneyLabel(repriced.calc.totals.total, inv.currency)}`,
      body: issues.length ? `Missing GST details: ${issues.join("; ")}` : null,
      metadata: { invoiceId: id, number, isTaxInvoice: issues.length === 0 },
    });
    await emit({
      type: "invoice.issued",
      entityType: "invoice",
      entityId: id,
      payload: {
        invoiceId: id,
        number,
        total: Number(repriced.totals.total),
        dueDate: dueDate.toISOString(),
        isTaxInvoice: issues.length === 0,
        contactId: inv.contactId,
        companyId: inv.companyId,
        dealId: inv.dealId,
      },
    });
    return updated;
  });
}

const voidInputSchema = z.object({ reason: optionalText(500) });

export async function voidInvoice(ctx: Ctx, id: string, input: unknown = {}) {
  authorize(ctx, "invoices.manage");
  const { reason } = parseInput(voidInputSchema, input ?? {});
  return withEvents(ctx, async (tx) => {
    if (!(await lockRow(tx, "Invoice", id, ctx.organizationId))) throw new NotFoundError("Invoice");
    const inv = await tx.invoice.findFirstOrThrow({ where: { id } });
    if (inv.status === "VOID") return inv;
    if (inv.status === "DRAFT") throw new ConflictError("Drafts have no invoice number – delete the draft instead.");
    if (toPaise(inv.amountPaid) > 0) throw new ConflictError("Delete the recorded payments before voiding this invoice.");
    const updated = await tx.invoice.update({ where: { id }, data: { status: "VOID", voidedAt: new Date(), balanceDue: "0" } });
    await logDocumentActivity(tx, ctx, inv, { type: "INVOICE", title: `Invoice ${inv.number} voided`, body: reason, metadata: { invoiceId: id, number: inv.number } });
    await audit(ctx, "invoice.voided", { type: "Invoice", id }, { number: inv.number, total: decimalString(inv.total), reason }, tx);
    return updated;
  });
}

// ───────────────────────────── Payments ─────────────────────────────

export async function recordPayment(ctx: Ctx, invoiceId: string, input: unknown) {
  authorize(ctx, "payments.record");
  const data = parseInput(paymentInputSchema, input);
  if (!data.paidAt) throw new ValidationError("Enter the payment date.", { paidAt: ["Required"] });
  const org = await getOrganization(ctx);
  if (data.paidAt > orgToday(org)) throw new ValidationError("The payment date cannot be in the future.", { paidAt: ["Cannot be in the future"] });
  const paidAt = data.paidAt;
  return withEvents(ctx, async (tx, emit) => {
    if (!(await lockRow(tx, "Invoice", invoiceId, ctx.organizationId))) throw new NotFoundError("Invoice");
    const inv = await tx.invoice.findFirstOrThrow({ where: { id: invoiceId } });
    if (inv.status === "DRAFT") throw new ConflictError("Issue the invoice before recording payments.");
    if (inv.status === "VOID") throw new ConflictError("Payments cannot be recorded on a void invoice.");
    if (inv.status === "PAID") throw new ConflictError("This invoice is already fully paid.");
    const amount = toPaise(data.amount);
    const balance = toPaise(inv.balanceDue);
    if (amount > balance) throw new ValidationError(`The amount exceeds the balance due (${moneyLabel(balance, inv.currency)}).`, { amount: [`At most ${moneyLabel(balance, inv.currency)}`] });

    const payment = await tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        invoiceId,
        amount: data.amount,
        method: data.method,
        reference: data.reference,
        notes: data.notes,
        paidAt,
        recordedById: ctx.userId,
      },
    });
    const paid = toPaise(inv.amountPaid) + amount;
    const due = toPaise(inv.total) - paid;
    const fullyPaid = due <= 0;
    const latest = fullyPaid ? (await tx.payment.aggregate({ where: { invoiceId }, _max: { paidAt: true } }))._max.paidAt : null;
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { amountPaid: paiseToDecimal(paid), balanceDue: paiseToDecimal(Math.max(due, 0)), status: fullyPaid ? "PAID" : "PARTIALLY_PAID", paidAt: latest ?? null },
    });
    const methodLabel = data.method.replace("_", " ").toLowerCase();
    await logDocumentActivity(tx, ctx, inv, {
      type: "PAYMENT",
      title: `Payment received · ${moneyLabel(amount, inv.currency)} for ${inv.number}${fullyPaid ? " (paid in full)" : ""}`,
      body: [`Method: ${methodLabel}`, data.reference ? `Reference: ${data.reference}` : null].filter(Boolean).join(" · "),
      metadata: { invoiceId, paymentId: payment.id, amount: data.amount, method: data.method },
    });
    await audit(ctx, "payment.recorded", { type: "Payment", id: payment.id }, { invoiceId, number: inv.number, amount: data.amount, method: data.method, reference: data.reference }, tx);
    if (fullyPaid) {
      await emit({
        type: "invoice.paid",
        entityType: "invoice",
        entityId: invoiceId,
        payload: { invoiceId, number: inv.number, total: Number(decimalString(inv.total)), paidAt: latest?.toISOString() ?? null, contactId: inv.contactId, companyId: inv.companyId, dealId: inv.dealId },
      });
    }
    return payment;
  });
}

/** Removes a payment and recomputes the invoice balance from the remaining payments (audited). */
export async function deletePayment(ctx: Ctx, paymentId: string) {
  authorize(ctx, "payments.record");
  authorize(ctx, "invoices.manage");
  const db = tenantDb(ctx.organizationId);
  const payment = await db.payment.findFirst({ where: { id: paymentId } });
  if (!payment) throw new NotFoundError("Payment");
  return withEvents(ctx, async (tx) => {
    await lockRow(tx, "Invoice", payment.invoiceId, ctx.organizationId);
    const inv = await tx.invoice.findFirstOrThrow({ where: { id: payment.invoiceId } });
    const removed = await tx.payment.deleteMany({ where: { id: paymentId } });
    if (!removed.count) throw new NotFoundError("Payment");
    const agg = await tx.payment.aggregate({ where: { invoiceId: inv.id }, _sum: { amount: true }, _max: { paidAt: true } });
    const paid = toPaise(agg._sum.amount);
    const due = toPaise(inv.total) - paid;
    const status: InvoiceStatus = paid === 0 ? "ISSUED" : due <= 0 ? "PAID" : "PARTIALLY_PAID";
    const updated = await tx.invoice.update({
      where: { id: inv.id },
      data: { amountPaid: paiseToDecimal(paid), balanceDue: paiseToDecimal(Math.max(due, 0)), status, paidAt: status === "PAID" ? agg._max.paidAt : null },
    });
    await logDocumentActivity(tx, ctx, inv, {
      type: "PAYMENT",
      title: `Payment of ${moneyLabel(toPaise(payment.amount), inv.currency)} removed from ${inv.number}`,
      metadata: { invoiceId: inv.id, paymentId, amount: decimalString(payment.amount) },
    });
    await audit(
      ctx,
      "payment.deleted",
      { type: "Payment", id: paymentId },
      {
        invoiceId: inv.id,
        number: inv.number,
        amount: decimalString(payment.amount),
        method: payment.method,
        reference: payment.reference,
        paidAt: payment.paidAt.toISOString(),
        statusAfter: status,
      },
      tx,
    );
    return updated;
  });
}

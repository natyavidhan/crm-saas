import { describe, expect, it } from "vitest";
import { prisma, tenantDb } from "@/server/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { createProduct, createTaxRate, deleteProduct, listTaxRates, updateProduct } from "@/server/services/product.service";
import {
  acceptQuotation,
  createQuotation,
  deleteQuotation,
  getCustomerProfile,
  getDocumentPrefill,
  getQuotation,
  listQuotations,
  markQuotationSent,
  rejectQuotation,
  updateQuotation,
} from "@/server/services/quotation.service";
import {
  createInvoice,
  createInvoiceFromQuotation,
  deleteInvoice,
  deletePayment,
  duplicateInvoice,
  getInvoice,
  issueInvoice,
  listInvoices,
  recordPayment,
  updateInvoice,
  voidInvoice,
} from "@/server/services/invoice.service";
import { listTimeline } from "@/server/services/activity.service";
import { nextSequenceValue } from "@/server/commerce/sequence";
import { calendarDateInTimeZone, dateOnlyString, fiscalYearOf } from "@/server/commerce/numbering";
import { gstinCheckChar } from "@/lib/gst";
import { createOrgWithUsers } from "./factories";

const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckChar(first14);
};
const today = () => calendarDateInTimeZone("Asia/Kolkata");
const fy = () => fiscalYearOf(today());
const daysFromToday = (n: number) => dateOnlyString(new Date(today().getTime() + n * 86_400_000));

/** Organisation with complete supplier details (Maharashtra). */
async function supplierOrg(roles: Parameters<typeof createOrgWithUsers>[0] = ["ORG_ADMIN"]) {
  const setup = await createOrgWithUsers(roles);
  await prisma.organization.update({
    where: { id: setup.org.id },
    data: {
      legalName: "Test Supplies Private Limited",
      gstin: gstin("27", "AAPCT1234B"),
      stateCode: "27",
      addressLine1: "12 Industrial Estate",
      city: "Pune",
      state: "Maharashtra",
      postalCode: "411001",
      invoiceTerms: "Payment due within 15 days.",
    },
  });
  const rates = await prisma.taxRate.findMany({ where: { organizationId: setup.org.id } });
  const rate = (r: number) => rates.find((t) => Number(t.rate) === r)!.id;
  return { ...setup, rate };
}

async function karnatakaCompany(organizationId: string) {
  return prisma.company.create({
    data: {
      organizationId,
      name: "Nimbus Software Pvt Ltd",
      email: "accounts@nimbus.example",
      gstin: gstin("29", "AAHCN6789N"),
      stateCode: "29",
      addressLine1: "80 MG Road",
      city: "Bengaluru",
      state: "Karnataka",
      postalCode: "560001",
      country: "India",
    },
  });
}

async function events(organizationId: string, entityId: string) {
  return (await prisma.domainEvent.findMany({ where: { organizationId, entityId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);
}

describe("quotation → invoice → payments", () => {
  it("runs the full flow with inter-state GST, numbering, events and timeline entries", async () => {
    const { org, users, rate } = await supplierOrg();
    const admin = users.ORG_ADMIN.ctx;
    const company = await karnatakaCompany(org.id);
    const contact = await prisma.contact.create({ data: { organizationId: org.id, firstName: "Kavya", lastName: "Iyer", email: "kavya@nimbus.example", companyId: company.id } });
    const pipeline = await prisma.pipeline.findFirstOrThrow({ where: { organizationId: org.id }, include: { stages: true } });
    const deal = await prisma.deal.create({
      data: { organizationId: org.id, title: "Nimbus rollout", value: 100000, pipelineId: pipeline.id, stageId: pipeline.stages[0]!.id, contactId: contact.id, companyId: company.id, ownerId: users.ORG_ADMIN.id },
    });
    const product = await createProduct(admin, { name: "Implementation package", sku: "IMPL-01", unitPrice: "50000", unit: "pcs", hsnSac: "998313", taxRateId: rate(18) });

    // Prefill from the deal: customer comes from the deal's company.
    const prefill = await getDocumentPrefill(admin, { dealId: deal.id });
    expect(prefill.company?.label).toBe("Nimbus Software Pvt Ltd");
    expect(prefill.profile).toMatchObject({ name: "Nimbus Software Pvt Ltd", stateCode: "29", gstin: company.gstin });

    const quotation = await createQuotation(admin, {
      dealId: deal.id,
      items: [
        { productId: product.id, description: "Implementation package", hsnSac: "998313", quantity: "2", unit: "pcs", unitPrice: "50000", taxRateId: rate(18) },
        { description: "On-site training (free text)", hsnSac: "999293", quantity: "1", unitPrice: "10000", discountPercent: "10", taxRateId: rate(5) },
      ],
    });
    expect(quotation.number).toBe(`QT-${fy()}-0001`);
    expect(quotation).toMatchObject({ status: "DRAFT", contactId: contact.id, companyId: company.id, customerName: "Nimbus Software Pvt Ltd", customerStateCode: "29", placeOfSupply: "29-Karnataka" });
    expect(quotation.billingAddress).toContain("80 MG Road");
    expect(quotation.terms).toBe("Payment due within 15 days.");
    expect(quotation.validUntil?.toISOString().slice(0, 10)).toBe(daysFromToday(30));
    expect({
      subtotal: quotation.subtotal.toFixed(2),
      discountTotal: quotation.discountTotal.toFixed(2),
      taxableAmount: quotation.taxableAmount.toFixed(2),
      cgst: quotation.cgstTotal.toFixed(2),
      igst: quotation.igstTotal.toFixed(2),
      taxTotal: quotation.taxTotal.toFixed(2),
      total: quotation.total.toFixed(2),
    }).toEqual({ subtotal: "110000.00", discountTotal: "1000.00", taxableAmount: "109000.00", cgst: "0.00", igst: "18450.00", taxTotal: "18450.00", total: "127450.00" });
    const items = await prisma.quotationItem.findMany({ where: { quotationId: quotation.id }, orderBy: { position: "asc" } });
    expect(items.map((i) => [i.taxableAmount.toFixed(2), i.igstAmount.toFixed(2), i.lineTotal.toFixed(2), i.taxRate.toFixed(2)])).toEqual([
      ["100000.00", "18000.00", "118000.00", "18.00"],
      ["9000.00", "450.00", "9450.00", "5.00"],
    ]);
    // Second quotation gets the next number.
    const second = await createQuotation(admin, { contactId: contact.id, items: [{ description: "Extra", quantity: 1, unitPrice: 100, taxRateId: rate(18) }] });
    expect(second.number).toBe(`QT-${fy()}-0002`);

    await markQuotationSent(admin, quotation.id);
    await acceptQuotation(admin, quotation.id);
    expect(await events(org.id, quotation.id)).toEqual(["quotation.accepted"]);

    const draft = await createInvoiceFromQuotation(admin, quotation.id);
    expect(draft).toMatchObject({ status: "DRAFT", number: null, quotationId: quotation.id, dealId: deal.id, companyId: company.id });
    expect(draft.total.toFixed(2)).toBe("127450.00");
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quotation.id } })).status).toBe("CONVERTED");
    await expect(createInvoiceFromQuotation(admin, quotation.id)).rejects.toBeInstanceOf(ConflictError);
    // Drafts never consume invoice numbers.
    expect(await prisma.numberSequence.count({ where: { organizationId: org.id, type: "INVOICE" } })).toBe(0);

    const issued = await issueInvoice(admin, draft.id, {});
    expect(issued).toMatchObject({
      number: `INV/${fy()}/0001`,
      status: "ISSUED",
      isTaxInvoice: true,
      complianceIssues: [],
      supplierName: "Test Supplies Private Limited",
      supplierStateCode: "27",
      placeOfSupply: "29-Karnataka",
    });
    expect(issued.supplierAddress).toContain("12 Industrial Estate");
    expect(issued.dueDate?.toISOString().slice(0, 10)).toBe(dateOnlyString(new Date(issued.issueDate.getTime() + 15 * 86_400_000)));
    expect(issued.balanceDue.toFixed(2)).toBe("127450.00");
    await expect(issueInvoice(admin, draft.id, {})).rejects.toBeInstanceOf(ConflictError);
    await expect(updateInvoice(admin, draft.id, { customerName: "X", items: [{ description: "x", quantity: 1, unitPrice: 1 }] })).rejects.toBeInstanceOf(ConflictError);

    // Payments: partial, overpayment rejected, then full.
    const paidOn = dateOnlyString(today());
    await expect(recordPayment(admin, draft.id, { amount: "127450.01", method: "UPI", paidAt: paidOn })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordPayment(admin, draft.id, { amount: "10", method: "UPI", paidAt: daysFromToday(1) })).rejects.toThrow(/future/);
    const p1 = await recordPayment(admin, draft.id, { amount: "50000", method: "BANK_TRANSFER", paidAt: paidOn, reference: "NEFT-123" });
    let inv = await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(inv).toMatchObject({ status: "PARTIALLY_PAID", paidAt: null });
    expect([inv.amountPaid.toFixed(2), inv.balanceDue.toFixed(2)]).toEqual(["50000.00", "77450.00"]);
    await recordPayment(admin, draft.id, { amount: "77450", method: "UPI", paidAt: paidOn, reference: "UPI-9" });
    inv = await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(inv.status).toBe("PAID");
    expect(inv.balanceDue.toFixed(2)).toBe("0.00");
    expect(inv.paidAt?.toISOString().slice(0, 10)).toBe(paidOn);
    await expect(recordPayment(admin, draft.id, { amount: "1", method: "CASH", paidAt: paidOn })).rejects.toBeInstanceOf(ConflictError);
    expect(await events(org.id, draft.id)).toEqual(["invoice.issued", "invoice.paid"]);

    // Deleting a payment re-opens the balance and is audited.
    await deletePayment(admin, p1.id);
    inv = await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(inv).toMatchObject({ status: "PARTIALLY_PAID", paidAt: null });
    expect(inv.balanceDue.toFixed(2)).toBe("50000.00");
    expect(await prisma.auditLog.count({ where: { organizationId: org.id, action: "payment.deleted", entityId: p1.id } })).toBe(1);

    // Timelines of the company, contact and deal show the documents.
    const timeline = await listTimeline(admin, { dealId: deal.id });
    const titles = timeline.map((a) => `${a.type}: ${a.title}`);
    expect(titles).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^QUOTATION: Quotation QT-.*-0001 created/),
        expect.stringMatching(/^QUOTATION: Quotation QT-.*-0001 accepted/),
        expect.stringMatching(/^QUOTATION: Quotation QT-.*-0001 converted/),
        expect.stringMatching(/^INVOICE: Invoice INV\/.*\/0001 issued/),
        expect.stringMatching(/^PAYMENT: Payment received · ₹77,450.00 .*\(paid in full\)/),
        expect.stringMatching(/^PAYMENT: Payment of ₹50,000.00 removed/),
      ]),
    );
    expect((await listTimeline(admin, { companyId: company.id })).some((a) => a.type === "PAYMENT")).toBe(true);

    const view = await getInvoice(admin, draft.id);
    expect(view.compliance).toEqual({ issues: [], preview: false, isTaxInvoice: true });
    expect(view.invoice.payments).toHaveLength(1);
  });

  it("splits CGST/SGST for intra-state customers and edits drafts", async () => {
    const { org, users, rate } = await supplierOrg();
    const admin = users.ORG_ADMIN.ctx;
    const contact = await prisma.contact.create({
      data: { organizationId: org.id, firstName: "Rohit", lastName: "Kulkarni", email: "rohit@mail.example", addressLine1: "5 FC Road", city: "Pune", state: "Maharashtra", stateCode: "27", country: "India" },
    });
    const draft = await createInvoice(admin, { contactId: contact.id, items: [{ description: "Consulting", hsnSac: "998311", quantity: "3", unitPrice: "1999.99", taxRateId: rate(18) }] });
    expect(draft).toMatchObject({ status: "DRAFT", number: null, customerName: "Rohit Kulkarni", customerStateCode: "27", placeOfSupply: "27-Maharashtra" });
    // 5999.97 × 9% = 539.9973 → 540.00 per half
    expect([draft.cgstTotal.toFixed(2), draft.sgstTotal.toFixed(2), draft.igstTotal.toFixed(2), draft.total.toFixed(2)]).toEqual(["540.00", "540.00", "0.00", "7079.97"]);

    // Editing the draft re-prices it; changing the place of supply switches to IGST.
    const edited = await updateInvoice(admin, draft.id, {
      contactId: contact.id,
      customerName: "Rohit Kulkarni",
      customerStateCode: "07",
      billingAddress: "Connaught Place, New Delhi",
      dueDate: daysFromToday(10),
      items: [{ description: "Consulting", hsnSac: "998311", quantity: "3", unitPrice: "1999.99", taxRateId: rate(18) }],
    });
    expect([edited.cgstTotal.toFixed(2), edited.igstTotal.toFixed(2), edited.total.toFixed(2), edited.placeOfSupply]).toEqual(["0.00", "1079.99", "7079.96", "07-Delhi"]);

    // B2C invoice without GSTIN is complete; due date chosen on the draft is kept.
    const issued = await issueInvoice(admin, draft.id);
    expect(issued.isTaxInvoice).toBe(true);
    expect(issued.dueDate?.toISOString().slice(0, 10)).toBe(daysFromToday(10));
  });
});

describe("invoice numbering", () => {
  it("allocates gapless numbers per financial year, also under concurrency", async () => {
    const { org, users, rate } = await supplierOrg();
    const admin = users.ORG_ADMIN.ctx;
    const line = [{ description: "Widget", hsnSac: "8471", quantity: 1, unitPrice: "100", taxRateId: rate(18) }];
    const drafts = [];
    for (let i = 0; i < 6; i++) drafts.push(await createInvoice(admin, { customerName: `Customer ${i}`, billingAddress: "Pune", customerStateCode: "27", items: line }));
    const untouched = await createInvoice(admin, { customerName: "Never issued", items: line });

    const issued = await Promise.all(drafts.map((d) => issueInvoice(admin, d.id)));
    const numbers = issued.map((i) => i.number!).sort();
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6].map((n) => `INV/${fy()}/${String(n).padStart(4, "0")}`));

    // Issuing the same draft twice concurrently: exactly one wins, no number is skipped.
    const racer = await createInvoice(admin, { customerName: "Racer", billingAddress: "Pune", customerStateCode: "27", items: line });
    const results = await Promise.allSettled([issueInvoice(admin, racer.id), issueInvoice(admin, racer.id), issueInvoice(admin, racer.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof ConflictError)).toBe(true);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: racer.id } })).number).toBe(`INV/${fy()}/0007`);

    // A rolled-back allocation releases its number.
    await expect(
      tenantDb(org.id).$transaction(async (tx) => {
        expect(await nextSequenceValue(tx, org.id, "INVOICE", fy())).toBe(8);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const next = await createInvoice(admin, { customerName: "After rollback", items: line });
    expect((await issueInvoice(admin, next.id)).number).toBe(`INV/${fy()}/0008`);

    // Drafts did not consume numbers; previous financial years have their own sequence.
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: untouched.id } })).number).toBeNull();
    const old = await createInvoice(admin, { customerName: "Last year", items: line, issueDate: "2025-03-31" });
    expect((await issueInvoice(admin, old.id)).number).toBe("INV/2024-25/0001");
    const seq = await prisma.numberSequence.findMany({ where: { organizationId: org.id, type: "INVOICE" }, orderBy: { fiscalYear: "asc" } });
    expect(seq.map((s) => [s.fiscalYear, s.nextValue])).toEqual([
      ["2024-25", 2],
      [fy(), 9],
    ]);
  });
});

describe("tax invoice completeness", () => {
  it("flags missing GST details when the organisation profile is incomplete", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const company = await prisma.company.create({ data: { organizationId: org.id, name: "Unregistered Traders", city: "Chennai", stateCode: "33" } });
    const draft = await createInvoice(admin, { companyId: company.id, items: [{ description: "Goods", quantity: 2, unitPrice: "250" }] });
    // Place of supply is unknown (no supplier state) → computed as intra-state.
    expect(draft.cgstTotal.toFixed(2)).toBe("0.00");
    const preview = await getInvoice(admin, draft.id);
    expect(preview.compliance.preview).toBe(true);
    expect(preview.compliance.isTaxInvoice).toBe(false);

    const issued = await issueInvoice(admin, draft.id);
    expect(issued.isTaxInvoice).toBe(false);
    expect(issued.complianceIssues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Supplier legal name is missing/),
        expect.stringMatching(/Supplier address is missing/),
        expect.stringMatching(/Supplier GSTIN is missing/),
        expect.stringMatching(/Supplier state code is missing/),
        "Place of supply could not be determined",
        "Customer GSTIN is missing (required for B2B invoices)",
        "Line 1: HSN/SAC code is missing",
        "Line 1: tax rate is missing",
      ]),
    );
    expect(issued.number).toBe(`INV/${fy()}/0001`);
    expect(await events(org.id, draft.id)).toEqual(["invoice.issued"]);
  });
});

describe("quotation lifecycle", () => {
  it("shows expired quotations, blocks accepting them and supports edit/reject/delete", async () => {
    const { org, users, rate } = await supplierOrg();
    const admin = users.ORG_ADMIN.ctx;
    const items = [{ description: "Service", hsnSac: "9983", quantity: 1, unitPrice: 1000, taxRateId: rate(18) }];
    const old = await createQuotation(admin, { customerName: "Old Co", customerStateCode: "27", issueDate: daysFromToday(-40), validUntil: daysFromToday(-10), items });
    const fresh = await createQuotation(admin, { customerName: "Fresh Co", customerStateCode: "29", items });
    await expect(createQuotation(admin, { customerName: "Bad dates", issueDate: daysFromToday(0), validUntil: daysFromToday(-1), items })).rejects.toBeInstanceOf(ValidationError);
    await expect(createQuotation(admin, { items })).rejects.toBeInstanceOf(ValidationError); // no customer

    const expired = await listQuotations(admin, { status: "EXPIRED" });
    expect(expired.rows.map((r) => r.id)).toEqual([old.id]);
    expect(expired.rows[0]!.displayStatus).toBe("EXPIRED");
    expect((await listQuotations(admin, { status: "DRAFT" })).rows.map((r) => r.id)).toEqual([fresh.id]);
    expect((await listQuotations(admin, { q: "fresh" })).rows).toHaveLength(1);
    expect((await getQuotation(admin, old.id)).expired).toBe(true);
    await expect(acceptQuotation(admin, old.id)).rejects.toThrow(/expired/);

    // Editing an expired quotation to extend validity makes it acceptable again.
    await updateQuotation(admin, old.id, { customerName: "Old Co", customerStateCode: "27", issueDate: daysFromToday(-40), validUntil: daysFromToday(5), items: [{ ...items[0], quantity: 2 }] });
    const updated = await prisma.quotation.findUniqueOrThrow({ where: { id: old.id }, include: { items: true } });
    expect([updated.total.toFixed(2), updated.items.length]).toEqual(["2360.00", 1]);
    await acceptQuotation(admin, old.id);
    await expect(updateQuotation(admin, old.id, { customerName: "Old Co", items })).rejects.toBeInstanceOf(ConflictError);

    await rejectQuotation(admin, fresh.id);
    await expect(createInvoiceFromQuotation(admin, fresh.id)).rejects.toBeInstanceOf(ConflictError);
    await deleteQuotation(admin, fresh.id);
    expect(await prisma.quotation.count({ where: { id: fresh.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { organizationId: org.id, action: "quotation.deleted" } })).toBe(1);

    // Deleting a converted draft hands the quotation back; void keeps the number.
    const draft = await createInvoiceFromQuotation(admin, old.id);
    await deleteInvoice(admin, draft.id);
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: old.id } })).status).toBe("ACCEPTED");
    const again = await createInvoiceFromQuotation(admin, old.id);
    const issued = await issueInvoice(admin, again.id);
    await expect(deleteInvoice(admin, again.id)).rejects.toBeInstanceOf(ConflictError);
    await recordPayment(admin, again.id, { amount: "100", method: "CASH", paidAt: dateOnlyString(today()) });
    await expect(voidInvoice(admin, again.id)).rejects.toThrow(/payments/);
    const pay = await prisma.payment.findFirstOrThrow({ where: { invoiceId: again.id } });
    await deletePayment(admin, pay.id);
    const voided = await voidInvoice(admin, again.id, { reason: "Wrong billing entity" });
    expect(voided).toMatchObject({ status: "VOID", number: issued.number });
    expect(voided.balanceDue.toFixed(2)).toBe("0.00");
    await expect(recordPayment(admin, again.id, { amount: "1", method: "CASH", paidAt: dateOnlyString(today()) })).rejects.toBeInstanceOf(ConflictError);
    const copy = await duplicateInvoice(admin, again.id);
    expect(copy).toMatchObject({ status: "DRAFT", number: null, quotationId: null, customerName: "Old Co" });
    expect(copy.total.toFixed(2)).toBe("2360.00");
  });
});

describe("overdue invoices", () => {
  it("filters and summarises overdue balances", async () => {
    const { users, rate } = await supplierOrg();
    const admin = users.ORG_ADMIN.ctx;
    const items = [{ description: "Service", hsnSac: "9983", quantity: 1, unitPrice: 1000, taxRateId: rate(18) }];
    const late = await createInvoice(admin, { customerName: "Late payer", customerStateCode: "27", issueDate: daysFromToday(-30), dueDate: daysFromToday(-5), items });
    await issueInvoice(admin, late.id);
    const current = await createInvoice(admin, { customerName: "On time", customerStateCode: "27", items });
    await issueInvoice(admin, current.id);
    const list = await listInvoices(admin, { status: "OVERDUE" });
    expect(list.rows.map((r) => r.id)).toEqual([late.id]);
    expect(list.rows[0]).toMatchObject({ overdue: true, daysOverdue: 5 });
    expect(list.summary.overdue).toEqual({ count: 1, total: 118_000 });
    expect(list.summary.outstanding).toEqual({ count: 2, total: 236_000 });
    expect((await getInvoice(admin, late.id)).overdue).toBe(true);
  });
});

describe("commerce permissions and tenancy", () => {
  it("enforces role permissions", async () => {
    const { org, users, rate } = await supplierOrg(["ORG_ADMIN", "SALES_EXECUTIVE", "SUPPORT_EXECUTIVE", "MARKETING_EXECUTIVE"]);
    const items = [{ description: "Service", quantity: 1, unitPrice: 1000, taxRateId: rate(18) }];
    const support = users.SUPPORT_EXECUTIVE.ctx;
    const sales = users.SALES_EXECUTIVE.ctx;
    await expect(createInvoice(support, { customerName: "X", items })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createQuotation(support, { customerName: "X", items })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createProduct(support, { name: "P", sku: "P1", unitPrice: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listInvoices(support, {})).resolves.toMatchObject({ total: 0 });

    // Sales executives quote but cannot invoice, convert or take payments.
    const q = await createQuotation(sales, { customerName: "Sales lead", items });
    await acceptQuotation(sales, q.id);
    await expect(createInvoiceFromQuotation(sales, q.id)).rejects.toBeInstanceOf(ForbiddenError);
    const inv = await createInvoice(users.ORG_ADMIN.ctx, { customerName: "Y", items });
    await issueInvoice(users.ORG_ADMIN.ctx, inv.id);
    await expect(issueInvoice(sales, inv.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recordPayment(sales, inv.id, { amount: "1", method: "CASH", paidAt: dateOnlyString(today()) })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recordPayment(support, inv.id, { amount: "1", method: "CASH", paidAt: dateOnlyString(today()) })).rejects.toBeInstanceOf(ForbiddenError);

    // Marketing cannot see quotations or invoices at all.
    await expect(listQuotations(users.MARKETING_EXECUTIVE.ctx, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getInvoice(users.MARKETING_EXECUTIVE.ctx, inv.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(org.id).toBeTruthy();
  });

  it("isolates tenants", async () => {
    const a = await supplierOrg();
    const b = await supplierOrg();
    const adminA = a.users.ORG_ADMIN.ctx;
    const adminB = b.users.ORG_ADMIN.ctx;
    const companyA = await karnatakaCompany(a.org.id);
    const productA = await createProduct(adminA, { name: "A's product", sku: "A-1", unitPrice: "10" });
    const invA = await createInvoice(adminA, { companyId: companyA.id, items: [{ description: "x", quantity: 1, unitPrice: 10, taxRateId: a.rate(18) }] });
    await issueInvoice(adminA, invA.id);
    const quoteA = await createQuotation(adminA, { companyId: companyA.id, items: [{ description: "x", quantity: 1, unitPrice: 10 }] });

    await expect(getInvoice(adminB, invA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getQuotation(adminB, quoteA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(issueInvoice(adminB, invA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(recordPayment(adminB, invA.id, { amount: "1", method: "CASH", paidAt: dateOnlyString(today()) })).rejects.toBeInstanceOf(NotFoundError);
    await expect(voidInvoice(adminB, invA.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(createInvoiceFromQuotation(adminB, quoteA.id)).rejects.toBeInstanceOf(NotFoundError);
    // Foreign references are rejected.
    await expect(createInvoice(adminB, { companyId: companyA.id, items: [{ description: "x", quantity: 1, unitPrice: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createQuotation(adminB, { customerName: "B", items: [{ description: "x", quantity: 1, unitPrice: 1, taxRateId: a.rate(18) }] })).rejects.toThrow(/unknown tax rate/);
    await expect(createQuotation(adminB, { customerName: "B", items: [{ productId: productA.id, description: "x", quantity: 1, unitPrice: 1 }] })).rejects.toThrow(/unknown product/);
    await expect(getCustomerProfile(adminB, { companyId: companyA.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(updateProduct(adminB, productA.id, { name: "Hijack", sku: "A-1", unitPrice: 1 })).rejects.toBeInstanceOf(NotFoundError);
    // Each tenant has its own number sequence.
    const invB = await createInvoice(adminB, { customerName: "B customer", items: [{ description: "x", quantity: 1, unitPrice: 10 }] });
    expect((await issueInvoice(adminB, invB.id)).number).toBe(`INV/${fy()}/0001`);
    expect((await listInvoices(adminB, {})).rows.map((r) => r.id)).toEqual([invB.id]);
  });
});

describe("product catalogue", () => {
  it("validates SKUs, protects used products and keeps a single default tax rate", async () => {
    const { users, rate } = await supplierOrg();
    const admin = users.ORG_ADMIN.ctx;
    const p = await createProduct(admin, { name: "Laptop stand", sku: "LS-01", unitPrice: "1499.50", hsnSac: "84733099" });
    expect(p.unit).toBe("unit");
    await expect(createProduct(admin, { name: "Dup", sku: "ls-01", unitPrice: "1" })).rejects.toMatchObject({ fieldErrors: { sku: ["SKU already in use"] } });
    await expect(createProduct(admin, { name: "Bad", sku: "B 1", unitPrice: "1" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createProduct(admin, { name: "Bad", sku: "B1", unitPrice: "1.999" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createProduct(admin, { name: "Bad", sku: "B2", unitPrice: "1", hsnSac: "12345" })).rejects.toBeInstanceOf(ValidationError);

    await createQuotation(admin, { customerName: "C", items: [{ productId: p.id, description: "Laptop stand", quantity: 1, unitPrice: "1499.50", taxRateId: rate(18) }] });
    await expect(deleteProduct(admin, p.id)).rejects.toBeInstanceOf(ConflictError);
    const unused = await createProduct(admin, { name: "Unused", sku: "UN-1", unitPrice: "1" });
    await deleteProduct(admin, unused.id);

    const cess = await createTaxRate(admin, { name: "Cess 1%", rate: "1", isGst: false, isDefault: true });
    const rates = await listTaxRates(admin);
    expect(rates.filter((r) => r.isDefault).map((r) => r.id)).toEqual([cess.id]);
    await expect(createTaxRate(admin, { name: "Too high", rate: "150" })).rejects.toBeInstanceOf(ValidationError);
  });
});

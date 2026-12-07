import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { calculateGst, totalColumns } from "@/server/commerce/gst";
import { toPaise } from "@/server/commerce/money";
import { calendarDateInTimeZone, fiscalYearOf } from "@/server/commerce/numbering";
import { renderInvoicePdf, renderQuotationPdf } from "@/server/pdf/commerce-pdf";
import { getInvoice, listInvoices } from "@/server/services/invoice.service";
import { gstinCheckChar } from "@/lib/gst";
import { seedCommerceData } from "../../prisma/seed-commerce";
import { createOrgWithUsers } from "./factories";

const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckChar(first14);
};

describe("commerce demo seed", () => {
  it("creates consistent quotations, invoices and payments for won deals", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER"]);
    await prisma.organization.update({
      where: { id: org.id },
      data: { legalName: "Acme Industries Private Limited", gstin: "27AAPCA1234A1Z5", stateCode: "27", addressLine1: "Lotus Business Park", city: "Mumbai", postalCode: "400069", state: "Maharashtra" },
    });
    const pipeline = await prisma.pipeline.findFirstOrThrow({ where: { organizationId: org.id }, include: { stages: true } });
    const won = pipeline.stages.find((s) => s.type === "WON")!;
    const open = pipeline.stages.find((s) => s.type === "OPEN")!;
    const places = [
      ["Mumbai", "27", "AAFCS1234K"],
      ["Bengaluru", "29", "AAGCG2345M"],
      ["New Delhi", "07", "AAJCK3456P"],
    ] as const;
    const today = calendarDateInTimeZone("Asia/Kolkata");
    for (let i = 0; i < 8; i++) {
      const [city, code, pan] = places[i % places.length]!;
      const company = await prisma.company.create({ data: { organizationId: org.id, name: `Customer ${i}`, city, stateCode: code, gstin: gstin(code, pan), country: "India" } });
      const contact = await prisma.contact.create({ data: { organizationId: org.id, firstName: `Buyer${i}`, companyId: company.id } });
      const wonAt = new Date(today.getTime() - (10 + i * 17) * 86_400_000);
      await prisma.deal.create({
        data: { organizationId: org.id, pipelineId: pipeline.id, stageId: won.id, title: `Deal ${i}`, value: (i + 2) * 75_000, status: "WON", wonAt, closedAt: wonAt, contactId: contact.id, companyId: company.id },
      });
    }
    const company = await prisma.company.findFirstOrThrow({ where: { organizationId: org.id } });
    for (let i = 0; i < 4; i++) {
      await prisma.deal.create({ data: { organizationId: org.id, pipelineId: pipeline.id, stageId: open.id, title: `Open ${i}`, value: 120_000, companyId: company.id } });
    }
    const userMap = { "admin@demo.local": users.ORG_ADMIN.id, "manager@demo.local": users.SALES_MANAGER.id };

    await seedCommerceData(org.id, userMap);
    await seedCommerceData(org.id, userMap); // second run is skipped

    expect(await prisma.product.count({ where: { organizationId: org.id } })).toBe(14);
    const invoices = await prisma.invoice.findMany({ where: { organizationId: org.id }, include: { items: true, payments: true } });
    const quotations = await prisma.quotation.findMany({ where: { organizationId: org.id }, include: { items: true } });
    expect(quotations).toHaveLength(8 + 4);
    expect(invoices).toHaveLength(9); // one per won deal + one voided and re-issued
    const byStatus = (s: string) => invoices.filter((i) => i.status === s).length;
    expect({ draft: byStatus("DRAFT"), void: byStatus("VOID"), partial: byStatus("PARTIALLY_PAID"), issued: byStatus("ISSUED") }).toEqual({ draft: 1, void: 1, partial: 2, issued: 1 });
    expect(byStatus("PAID")).toBe(4);
    expect(invoices.filter((i) => (i.status === "ISSUED" || i.status === "PARTIALLY_PAID") && i.dueDate! < today)).toHaveLength(2);

    for (const doc of [...invoices, ...quotations]) {
      const calc = calculateGst({
        supplierStateCode: "27",
        placeOfSupplyStateCode: doc.customerStateCode,
        lines: [...doc.items].sort((a, b) => a.position - b.position).map((i) => ({ quantity: i.quantity, unitPrice: i.unitPrice, discountPercent: i.discountPercent, taxRate: i.taxRate, isGst: i.isGst })),
      });
      expect(doc.total.toFixed(2)).toBe(totalColumns(calc.totals).total);
      expect(doc.taxTotal.toFixed(2)).toBe(totalColumns(calc.totals).taxTotal);
    }
    for (const inv of invoices) {
      const paid = inv.payments.reduce((s, p) => s + toPaise(p.amount), 0);
      expect(toPaise(inv.amountPaid)).toBe(paid);
      if (inv.status !== "VOID" && inv.status !== "DRAFT") {
        expect(toPaise(inv.balanceDue)).toBe(toPaise(inv.total) - paid);
        expect(inv.isTaxInvoice).toBe(true);
      }
    }
    // Gapless numbering in date order, and the sequence continues after the seeded numbers.
    const numbered = invoices.filter((i) => i.number).sort((a, b) => a.issueDate.getTime() - b.issueDate.getTime() || a.number!.localeCompare(b.number!));
    const years = [...new Set(numbered.map((i) => fiscalYearOf(i.issueDate)))];
    for (const fy of years) {
      const inYear = numbered.filter((i) => fiscalYearOf(i.issueDate) === fy);
      expect(inYear.map((i) => i.number)).toEqual(inYear.map((_, n) => `INV/${fy}/${String(n + 1).padStart(4, "0")}`));
      expect((await prisma.numberSequence.findFirstOrThrow({ where: { organizationId: org.id, type: "INVOICE", fiscalYear: fy } })).nextValue).toBe(inYear.length + 1);
    }

    // The app reads the seeded data: summaries, detail view and PDFs.
    const admin = users.ORG_ADMIN.ctx;
    const list = await listInvoices(admin, { status: "OVERDUE" });
    expect(list.total).toBe(2);
    const paidInvoice = invoices.find((i) => i.status === "PAID")!;
    expect((await getInvoice(admin, paidInvoice.id)).compliance).toEqual({ issues: [], preview: false, isTaxInvoice: true });
    const invPdf = await renderInvoicePdf(admin, paidInvoice.id);
    expect(invPdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(invPdf.fileName).toMatch(/^Invoice-INV-\d{4}-\d{2}-\d{4}\.pdf$/);
    const quotePdf = await renderQuotationPdf(admin, quotations[0]!.id);
    expect(quotePdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    const draft = invoices.find((i) => i.status === "DRAFT")!;
    expect((await renderInvoicePdf(admin, draft.id)).fileName).toMatch(/^Invoice-draft-/);
  });
});

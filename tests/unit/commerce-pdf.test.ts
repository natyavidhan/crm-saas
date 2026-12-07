import { describe, expect, it } from "vitest";
import { buildInvoiceModel, buildQuotationModel, type ModelDocument } from "@/server/pdf/document-model";
import { pdfSafe, renderDocumentPdf } from "@/server/pdf/render-document";
import { calculateGst, lineColumns, totalColumns } from "@/server/commerce/gst";

function doc(customerState: string, overrides: Partial<ModelDocument> = {}): ModelDocument {
  const lines = [
    { description: "Compressor", hsnSac: "84148011", quantity: "2", unit: "pcs", unitPrice: "48500", discountPercent: "0", taxRate: "18", isGst: true },
    { description: "Installation", hsnSac: "998732", quantity: "1", unit: "job", unitPrice: "7500", discountPercent: "10", taxRate: "18", isGst: true },
  ];
  const calc = calculateGst({ supplierStateCode: "27", placeOfSupplyStateCode: customerState, lines });
  return {
    currency: "INR",
    issueDate: new Date("2026-12-07T00:00:00Z"),
    customerName: "Sharma Textiles",
    customerEmail: null,
    customerGstin: null,
    customerStateCode: customerState,
    billingAddress: "Plot 14, MIDC\nMumbai",
    placeOfSupply: `${customerState}-State`,
    ...totalColumns(calc.totals),
    notes: null,
    terms: "Net 15",
    items: lines.map((l, i) => ({ ...l, ...lineColumns(calc.lines[i]!) })),
    ...overrides,
  };
}

const supplier = { name: "Acme Industries Private Limited", address: "Lotus Park\nMumbai", gstin: "27AAPCA1234A1Z5", stateCode: "27" };

describe("PDF document model", () => {
  it("titles an issued complete invoice 'Tax Invoice' with CGST/SGST columns for intra-state supply", () => {
    const m = buildInvoiceModel({
      invoice: { ...doc("27"), number: "INV/2026-27/0001", status: "ISSUED", dueDate: new Date("2026-12-22T00:00:00Z"), isTaxInvoice: true, amountPaid: "0", balanceDue: "122425" },
      supplier,
      complianceIssues: [],
    });
    expect(m.title).toBe("Tax Invoice");
    expect(m.watermark).toBeNull();
    expect(m.notices).toEqual([]);
    expect(m.taxColumns).toBe("CGST_SGST");
    expect(m.showDiscount).toBe(true);
    expect(m.items[0]).toMatchObject({ taxable: "97,000.00", cgst: "8,730.00", sgst: "8,730.00", cgstRate: "9%", total: "1,14,460.00" });
    expect(m.totals.map((t) => t.label)).toEqual(["Gross amount", "Discount", "Taxable value", "CGST", "SGST", "Total (Rs.)"]);
    expect(m.totals.at(-1)).toMatchObject({ value: "1,22,425.00", strong: true });
    expect(m.amountInWords).toBe("Rupees One Lakh Twenty Two Thousand Four Hundred Twenty Five Only");
    expect(m.meta).toContainEqual({ label: "Supply type", value: "Intra-state (CGST + SGST)" });
  });

  it("uses IGST for inter-state supplies and shows payments", () => {
    const m = buildInvoiceModel({
      invoice: { ...doc("29"), number: "INV/2026-27/0002", status: "PARTIALLY_PAID", dueDate: null, isTaxInvoice: true, amountPaid: "20000", balanceDue: "102425" },
      supplier,
      complianceIssues: [],
    });
    expect(m.taxColumns).toBe("IGST");
    expect(m.items[0]).toMatchObject({ igst: "17,460.00", igstRate: "18%" });
    expect(m.totals.slice(-2)).toEqual([
      { label: "Amount paid", value: "- 20,000.00" },
      { label: "Balance due (Rs.)", value: "1,02,425.00", strong: true },
    ]);
  });

  it("never calls an incomplete or draft invoice a tax invoice and lists what is missing", () => {
    const incomplete = buildInvoiceModel({
      invoice: { ...doc("27"), number: "INV/2026-27/0003", status: "ISSUED", dueDate: null, isTaxInvoice: false, amountPaid: "0", balanceDue: "1" },
      supplier,
      complianceIssues: ["Supplier GSTIN is missing (Settings → Organisation)", "Line 1: HSN/SAC code is missing"],
    });
    expect(incomplete.title).toBe("Invoice");
    expect(incomplete.notices).toEqual([{ tone: "warning", text: expect.stringContaining("Not a tax invoice - missing GST details: Supplier GSTIN is missing") }]);

    const draft = buildInvoiceModel({
      invoice: { ...doc("27"), number: null, status: "DRAFT", dueDate: null, isTaxInvoice: true, amountPaid: "0", balanceDue: "1" },
      supplier,
      complianceIssues: [],
    });
    expect(draft).toMatchObject({ title: "Invoice", number: "DRAFT", watermark: "DRAFT" });
    expect(draft.meta[0]).toEqual({ label: "Invoice no.", value: "Draft" });

    const voided = buildInvoiceModel({
      invoice: { ...doc("27"), number: "INV/2026-27/0004", status: "VOID", dueDate: null, isTaxInvoice: true, amountPaid: "0", balanceDue: "0" },
      supplier,
      complianceIssues: [],
    });
    expect(voided).toMatchObject({ title: "Tax Invoice", watermark: "VOID" });
  });

  it("builds quotations with validity notices", () => {
    const m = buildQuotationModel({ quotation: { ...doc("07"), number: "QT-2026-27-0001", status: "SENT", validUntil: new Date("2026-11-30T00:00:00Z") }, supplier, expired: true });
    expect(m).toMatchObject({ title: "Quotation", kind: "QUOTATION", taxColumns: "IGST" });
    expect(m.customer.heading).toBe("Quotation for");
    expect(m.notices[0]!.text).toBe("This quotation expired on 30 Nov 2026.");
  });

  it("sanitises text the built-in PDF fonts cannot draw", () => {
    expect(pdfSafe("₹1,000 → Settings – “quotes” café")).toBe("Rs.1,000 > Settings – “quotes” café");
    expect(pdfSafe("नमस्ते Ltd")).toBe("?????? Ltd");
    expect(pdfSafe(null)).toBe("");
  });

  it("renders a valid multi-page A4 PDF", async () => {
    const many = doc("27");
    many.items = Array.from({ length: 60 }, () => many.items[0]!);
    const m = buildInvoiceModel({
      invoice: { ...many, number: "INV/2026-27/0005", status: "ISSUED", dueDate: null, isTaxInvoice: true, amountPaid: "0", balanceDue: "1" },
      supplier,
      complianceIssues: [],
    });
    const pdf = await renderDocumentPdf(m, { compress: false });
    const text = pdf.toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 595.28 841.89]");
    expect((text.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(text).toContain("(Tax Invoice INV/2026-27/0005)");
  });
});

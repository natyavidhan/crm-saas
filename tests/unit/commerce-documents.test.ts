import { describe, expect, it } from "vitest";
import { amountInWords, numberToIndianWords } from "@/server/commerce/amount-in-words";
import {
  addDaysUtc,
  calendarDateInTimeZone,
  daysBetween,
  fiscalYearOf,
  formatInvoiceNumber,
  formatQuotationNumber,
  invoiceNumberIssues,
  parseDateOnly,
} from "@/server/commerce/numbering";
import { formatAddress, invoiceComplianceIssues, type ComplianceInput } from "@/server/commerce/compliance";
import { PLACE_OF_SUPPLY_UNKNOWN } from "@/server/commerce/gst";
import { gstinCheckChar } from "@/lib/gst";

describe("amount in words (Indian numbering)", () => {
  it("writes small numbers", () => {
    expect(numberToIndianWords(0)).toBe("Zero");
    expect(numberToIndianWords(7)).toBe("Seven");
    expect(numberToIndianWords(19)).toBe("Nineteen");
    expect(numberToIndianWords(40)).toBe("Forty");
    expect(numberToIndianWords(99)).toBe("Ninety Nine");
    expect(numberToIndianWords(100)).toBe("One Hundred");
    expect(numberToIndianWords(305)).toBe("Three Hundred Five");
    expect(numberToIndianWords(1000)).toBe("One Thousand");
    expect(numberToIndianWords(99_999)).toBe("Ninety Nine Thousand Nine Hundred Ninety Nine");
  });

  it("uses lakh and crore groups", () => {
    expect(numberToIndianWords(100_000)).toBe("One Lakh");
    expect(numberToIndianWords(123_456)).toBe("One Lakh Twenty Three Thousand Four Hundred Fifty Six");
    expect(numberToIndianWords(1_000_000)).toBe("Ten Lakh");
    expect(numberToIndianWords(10_000_000)).toBe("One Crore");
    expect(numberToIndianWords(12_34_56_789)).toBe("Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine");
    expect(numberToIndianWords(20_00_05_000)).toBe("Twenty Crore Five Thousand");
  });

  it("recurses for amounts of a hundred crore and more", () => {
    expect(numberToIndianWords(1_00_00_00_000)).toBe("One Hundred Crore");
    expect(numberToIndianWords(12_345_67_89_012n)).toBe("Twelve Thousand Three Hundred Forty Five Crore Sixty Seven Lakh Eighty Nine Thousand Twelve");
  });

  it("formats rupees and paise", () => {
    expect(amountInWords(12_345_678)).toBe("Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only");
    expect(amountInWords(11_800_000)).toBe("Rupees One Lakh Eighteen Thousand Only");
    expect(amountInWords(5)).toBe("Rupees Zero and Five Paise Only");
    expect(amountInWords(0)).toBe("Rupees Zero Only");
    expect(amountInWords(150, { currencyWord: "INR" })).toBe("INR One and Fifty Paise Only");
    expect(() => amountInWords(-1)).toThrow(RangeError);
  });
});

describe("document numbering & dates", () => {
  it("derives the Indian financial year from a calendar date", () => {
    expect(fiscalYearOf(new Date("2026-03-31T00:00:00Z"))).toBe("2025-26");
    expect(fiscalYearOf(new Date("2026-04-01T00:00:00Z"))).toBe("2026-27");
    expect(fiscalYearOf(new Date("2099-12-31T00:00:00Z"))).toBe("2099-00");
  });

  it("formats invoice and quotation numbers with 4-digit sequences", () => {
    expect(formatInvoiceNumber("INV", "2026-27", 1)).toBe("INV/2026-27/0001");
    expect(formatInvoiceNumber(" INV ", "2026-27", 12345)).toBe("INV/2026-27/12345");
    expect(formatQuotationNumber("QT", "2026-27", 42)).toBe("QT-2026-27-0042");
    expect(() => formatInvoiceNumber("INV", "2026-27", 0)).toThrow(RangeError);
  });

  it("checks the 16-character GST serial number rule", () => {
    expect(invoiceNumberIssues("INV/2026-27/0001")).toEqual([]);
    expect(invoiceNumberIssues("INVOICE/2026-27/0001")[0]).toMatch(/longer than 16/);
    expect(invoiceNumberIssues("IN V/26/1")[0]).toMatch(/may only contain/);
  });

  it("resolves today in the organisation time zone", () => {
    // 31 Mar 2027 20:00 UTC is already 1 Apr 2027 in India → new financial year.
    const at = new Date("2027-03-31T20:00:00Z");
    expect(calendarDateInTimeZone("Asia/Kolkata", at).toISOString()).toBe("2027-04-01T00:00:00.000Z");
    expect(fiscalYearOf(calendarDateInTimeZone("Asia/Kolkata", at))).toBe("2027-28");
    expect(calendarDateInTimeZone("UTC", at).toISOString()).toBe("2027-03-31T00:00:00.000Z");
    // Unknown zones fall back to India.
    expect(calendarDateInTimeZone("Not/AZone", at).toISOString()).toBe("2027-04-01T00:00:00.000Z");
  });

  it("parses and adds calendar dates", () => {
    expect(parseDateOnly("2026-12-07")?.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(parseDateOnly("2026-02-31")).toBeNull();
    expect(parseDateOnly("07/12/2026")).toBeNull();
    expect(addDaysUtc(new Date("2026-12-25T00:00:00Z"), 15).toISOString()).toBe("2027-01-09T00:00:00.000Z");
    expect(daysBetween(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-07T00:00:00Z"))).toBe(6);
  });
});

const gstin = (state: string, pan = "AAPCA1234A") => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckChar(first14);
};

function completeInput(overrides: Partial<ComplianceInput> = {}): ComplianceInput {
  return {
    number: "INV/2026-27/0001",
    supplier: { legalName: "Acme Industries Pvt Ltd", address: "4th Floor, Lotus Park\nMumbai - 400069", gstin: gstin("27"), stateCode: "27" },
    customer: { name: "Nimbus Software", billingAddress: "MG Road\nBengaluru", gstin: gstin("29", "AAHCN6789N"), isBusiness: true },
    placeOfSupplyKnown: true,
    items: [{ description: "Annual support", hsnSac: "998313", quantity: "1", unitPrice: "1000", hasTaxRate: true }],
    ...overrides,
  };
}

describe("tax invoice completeness check", () => {
  it("passes when every required field is present", () => {
    expect(invoiceComplianceIssues(completeInput())).toEqual([]);
    // B2C customers do not need a GSTIN.
    expect(invoiceComplianceIssues(completeInput({ customer: { name: "Riya Nair", billingAddress: "Kochi", gstin: null, isBusiness: false } }))).toEqual([]);
  });

  it("lists missing supplier details", () => {
    const issues = invoiceComplianceIssues(completeInput({ supplier: { legalName: "", address: null, gstin: null, stateCode: null }, placeOfSupplyKnown: false }));
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Supplier legal name is missing/),
        expect.stringMatching(/Supplier address is missing/),
        expect.stringMatching(/Supplier GSTIN is missing/),
        expect.stringMatching(/Supplier state code is missing/),
        PLACE_OF_SUPPLY_UNKNOWN,
      ]),
    );
  });

  it("flags invalid or mismatching GSTINs", () => {
    expect(invoiceComplianceIssues(completeInput({ supplier: { ...completeInput().supplier, gstin: "27AAPCA1234A1ZX" } }))).toEqual([expect.stringMatching(/Supplier GSTIN is invalid: .*checksum/)]);
    expect(invoiceComplianceIssues(completeInput({ supplier: { ...completeInput().supplier, stateCode: "29" } }))).toEqual([expect.stringMatching(/does not match the supplier state code/)]);
  });

  it("requires a valid GSTIN for B2B customers only", () => {
    const b2bMissing = invoiceComplianceIssues(completeInput({ customer: { name: "Nimbus", billingAddress: "Bengaluru", gstin: "", isBusiness: true } }));
    expect(b2bMissing).toEqual(["Customer GSTIN is missing (required for B2B invoices)"]);
    const b2bInvalid = invoiceComplianceIssues(completeInput({ customer: { name: "Nimbus", billingAddress: "Bengaluru", gstin: "29ABCDE1234F1Z0", isBusiness: true } }));
    expect(b2bInvalid[0]).toMatch(/Customer GSTIN is invalid/);
  });

  it("checks the customer and every line item", () => {
    const issues = invoiceComplianceIssues(
      completeInput({
        customer: { name: " ", billingAddress: "", gstin: null, isBusiness: false },
        items: [
          { description: "", hsnSac: null, quantity: "0", unitPrice: null, hasTaxRate: false },
          { description: "Ok", hsnSac: "12345", quantity: 2, unitPrice: 0, hasTaxRate: true },
        ],
      }),
    );
    expect(issues).toEqual([
      "Customer name is missing",
      "Customer billing address is missing",
      "Line 1: description is missing",
      "Line 1: HSN/SAC code is missing",
      "Line 1: quantity is missing",
      "Line 1: unit price is missing",
      "Line 1: tax rate is missing",
      "Line 2: HSN/SAC code must be 4, 6 or 8 digits",
    ]);
    expect(invoiceComplianceIssues(completeInput({ items: [] }))).toEqual(["The invoice has no line items"]);
  });

  it("checks the invoice number format", () => {
    expect(invoiceComplianceIssues(completeInput({ number: "TAXINVOICE/2026-27/0001" }))).toEqual([expect.stringMatching(/longer than 16/)]);
  });

  it("formats multi-line addresses", () => {
    expect(formatAddress({ addressLine1: "4th Floor, Lotus Park", addressLine2: " ", city: "Mumbai", postalCode: "400069", state: "Maharashtra", country: "India" })).toBe(
      "4th Floor, Lotus Park\nMumbai - 400069\nMaharashtra\nIndia",
    );
    expect(formatAddress({})).toBe("");
  });
});

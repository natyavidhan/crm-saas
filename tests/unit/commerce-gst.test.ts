import { describe, expect, it } from "vitest";
import { calculateGst, calculateLine, determineSupplyType, PLACE_OF_SUPPLY_UNKNOWN, totalColumns } from "@/server/commerce/gst";
import { DecimalInputError, formatPaiseIndian, groupIndian, paiseToDecimal, parseScaled, roundDiv, toPaise } from "@/server/commerce/money";

describe("exact decimal helpers", () => {
  it("parses numbers, strings and Decimal-like values into scaled integers", () => {
    expect(parseScaled("12.5", 2)).toBe(1250n);
    expect(parseScaled(0.1 + 0.2, 2)).toBe(30n); // float noise below the scale is ignored
    expect(parseScaled("1,23,456.78", 2)).toBe(12345678n);
    expect(parseScaled({ toFixed: () => "7.250" }, 3)).toBe(7250n);
    expect(parseScaled("2.50000", 2)).toBe(250n);
    expect(parseScaled(".5", 2)).toBe(50n);
  });

  it("rejects negatives, garbage and extra precision instead of rounding silently", () => {
    expect(() => parseScaled("-1", 2)).toThrow(DecimalInputError);
    expect(() => parseScaled("abc", 2)).toThrow(DecimalInputError);
    expect(() => parseScaled("1.005", 2)).toThrow(/at most 2 decimal/);
    expect(() => parseScaled(1.005, 2)).toThrow(DecimalInputError);
    expect(() => parseScaled(Number.NaN, 2)).toThrow(DecimalInputError);
  });

  it("rounds half away from zero", () => {
    expect(roundDiv(5n, 2n)).toBe(3n);
    expect(roundDiv(4n, 3n)).toBe(1n);
    expect(roundDiv(-5n, 2n)).toBe(-3n);
    expect(roundDiv(149n, 100n)).toBe(1n);
    expect(roundDiv(150n, 100n)).toBe(2n);
  });

  it("converts between paise, decimal strings and Indian grouping", () => {
    expect(paiseToDecimal(123456)).toBe("1234.56");
    expect(paiseToDecimal(5)).toBe("0.05");
    expect(toPaise("1234.5")).toBe(123450);
    expect(toPaise({ toFixed: () => "99.99" })).toBe(9999);
    expect(toPaise(null)).toBe(0);
    expect(groupIndian("12345678")).toBe("1,23,45,678");
    expect(groupIndian("999")).toBe("999");
    expect(formatPaiseIndian(1234567890)).toBe("1,23,45,678.90");
    expect(formatPaiseIndian(-150)).toBe("-1.50");
  });
});

describe("GST calculation", () => {
  it("splits tax into CGST + SGST for intra-state supplies", () => {
    const res = calculateGst({
      supplierStateCode: "27",
      placeOfSupplyStateCode: "27",
      lines: [{ quantity: 2, unitPrice: "50000", taxRate: 18 }],
    });
    expect(res.supplyType).toBe("INTRA_STATE");
    expect(res.issues).toEqual([]);
    expect(res.lines[0]).toMatchObject({ gross: 10_000_000, discount: 0, taxable: 10_000_000, cgst: 900_000, sgst: 900_000, igst: 0, tax: 1_800_000, total: 11_800_000, cgstRate: "9", sgstRate: "9" });
    expect(totalColumns(res.totals)).toEqual({
      subtotal: "100000.00",
      discountTotal: "0.00",
      taxableAmount: "100000.00",
      cgstTotal: "9000.00",
      sgstTotal: "9000.00",
      igstTotal: "0.00",
      otherTaxTotal: "0.00",
      taxTotal: "18000.00",
      total: "118000.00",
    });
  });

  it("charges IGST at the full rate for inter-state supplies", () => {
    const res = calculateGst({ supplierStateCode: "27", placeOfSupplyStateCode: "29", lines: [{ quantity: "3", unitPrice: "1999.99", taxRate: "18" }] });
    expect(res.supplyType).toBe("INTER_STATE");
    // 3 × 1999.99 = 5999.97; 18% = 1079.9946 → 1079.99
    expect(res.lines[0]).toMatchObject({ taxable: 599_997, igst: 107_999, cgst: 0, sgst: 0, total: 707_996, igstRate: "18" });
    expect(res.totals.igstTotal).toBe(107_999);
  });

  it("applies line discounts before tax and keeps gross − discount = taxable", () => {
    const line = calculateLine({ quantity: "1.5", unitPrice: "999.99", discountPercent: "12.5", taxRate: 18 }, "INTRA_STATE");
    // gross 1499.985 → 1499.99; taxable 1499.985 × 0.875 = 1312.486875 → 1312.49; discount = 187.50
    expect(line.gross).toBe(149_999);
    expect(line.taxable).toBe(131_249);
    expect(line.discount).toBe(18_750);
    expect(line.gross - line.discount).toBe(line.taxable);
    // 9% of 1312.49 = 118.1241 → 118.12 each
    expect(line).toMatchObject({ cgst: 11_812, sgst: 11_812, tax: 23_624, total: 154_873 });
  });

  it("rounds every amount half-up to the paisa with integer maths", () => {
    // 0.5 paisa cases: 1 × 0.05 at 50% discount = 0.025 → 0.03 taxable
    expect(calculateLine({ quantity: 1, unitPrice: "0.05", discountPercent: 50, taxRate: 0 }, "INTRA_STATE")).toMatchObject({ gross: 5, taxable: 3, discount: 2 });
    // 5% on 0.10 = 0.005 → 0.01 IGST; 2.5% halves → 0.0025 → 0.00 each
    expect(calculateLine({ quantity: 1, unitPrice: "0.10", taxRate: 5 }, "INTER_STATE").igst).toBe(1);
    expect(calculateLine({ quantity: 1, unitPrice: "0.10", taxRate: 5 }, "INTRA_STATE")).toMatchObject({ cgst: 0, sgst: 0 });
    // Values where float maths drifts (0.1 + 0.2, 1.15 × 100) stay exact.
    expect(calculateLine({ quantity: "0.3", unitPrice: "0.10", taxRate: 0 }, "INTRA_STATE").taxable).toBe(3);
    expect(calculateLine({ quantity: 100, unitPrice: "1.15", taxRate: 18 }, "INTER_STATE")).toMatchObject({ taxable: 11_500, igst: 2_070, total: 13_570 });
    // Large values do not lose precision.
    expect(calculateLine({ quantity: "123456.789", unitPrice: "98765.43", taxRate: 28 }, "INTER_STATE")).toMatchObject({ taxable: 1_219_326_285_200, igst: 341_411_359_856 });
  });

  it("supports odd rates whose half has three decimals", () => {
    const line = calculateLine({ quantity: 1, unitPrice: "100000", taxRate: "0.25" }, "INTRA_STATE");
    expect(line).toMatchObject({ cgstRate: "0.125", sgstRate: "0.125", cgst: 12_500, sgst: 12_500 });
  });

  it("puts non-GST taxes into other tax", () => {
    const res = calculateGst({
      supplierStateCode: "27",
      placeOfSupplyStateCode: "27",
      lines: [
        { quantity: 1, unitPrice: 1000, taxRate: 18, isGst: true },
        { quantity: 1, unitPrice: 500, taxRate: 1, isGst: false },
      ],
    });
    expect(res.lines[1]).toMatchObject({ cgst: 0, sgst: 0, igst: 0, otherTax: 500, otherTaxRate: "1" });
    expect(res.totals).toMatchObject({ taxableAmount: 150_000, cgstTotal: 9_000, sgstTotal: 9_000, otherTaxTotal: 500, taxTotal: 18_500, total: 168_500 });
  });

  it("treats missing tax rates as untaxed lines and sums totals from lines", () => {
    const res = calculateGst({
      supplierStateCode: "07",
      placeOfSupplyStateCode: "07",
      lines: [
        { quantity: 1, unitPrice: "333.33", taxRate: 5 },
        { quantity: 1, unitPrice: "333.33", taxRate: 5 },
        { quantity: 1, unitPrice: "333.34" },
      ],
    });
    // Each 2.5% of 333.33 = 8.33325 → 8.33 (line-level rounding, then summed)
    expect(res.totals.cgstTotal).toBe(1_666);
    expect(res.totals.sgstTotal).toBe(1_666);
    expect(res.totals.total).toBe(100_000 + 3_332);
    expect(res.totals.total).toBe(res.lines.reduce((s, l) => s + l.total, 0));
  });

  it("computes as intra-state and reports an issue when a state code is unknown", () => {
    for (const [supplier, customer] of [
      [null, "27"],
      ["27", null],
      ["27", "99"],
      ["", ""],
    ] as const) {
      const res = calculateGst({ supplierStateCode: supplier, placeOfSupplyStateCode: customer, lines: [{ quantity: 1, unitPrice: 100, taxRate: 18 }] });
      expect(res.supplyType).toBe("INTRA_STATE");
      expect(res.placeOfSupplyKnown).toBe(false);
      expect(res.issues).toEqual([PLACE_OF_SUPPLY_UNKNOWN]);
      expect(res.lines[0]).toMatchObject({ cgst: 900, sgst: 900, igst: 0 });
    }
    expect(determineSupplyType("7", "07")).toEqual({ supplyType: "INTRA_STATE", placeOfSupplyKnown: true });
  });

  it("validates line inputs", () => {
    expect(() => calculateLine({ quantity: 1, unitPrice: 100, discountPercent: 101 }, "INTRA_STATE")).toThrow(/exceed 100/);
    expect(() => calculateLine({ quantity: "1.0005", unitPrice: 100 }, "INTRA_STATE")).toThrow(/Quantity can have at most 3/);
    expect(() => calculateLine({ quantity: 1, unitPrice: -5 }, "INTRA_STATE")).toThrow(/cannot be negative/);
  });
});

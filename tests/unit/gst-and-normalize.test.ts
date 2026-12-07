import { describe, expect, it } from "vitest";
import { fiscalYear, gstinCheckChar, validateGstin } from "@/lib/gst";
import { normalizeEmail, normalizePhone, slugify, initials, fullName } from "@/lib/utils-shared";

describe("GSTIN validation", () => {
  it("accepts valid GSTINs (including the official example)", () => {
    expect(validateGstin("27AAPFU0939F1ZV")).toEqual({ valid: true, stateCode: "27", pan: "AAPFU0939F" });
    expect(validateGstin("29aabct1332l1za").valid).toBe(true);
  });

  it("rejects bad checksums, formats and states", () => {
    expect(validateGstin("27AAPFU0939F1ZX")).toMatchObject({ valid: false, reason: expect.stringMatching(/checksum/) });
    expect(validateGstin("27AAPFU0939F1Z")).toMatchObject({ valid: false });
    expect(validateGstin("ABAAPFU0939F1ZV")).toMatchObject({ valid: false, reason: expect.stringMatching(/format/) });
    const first14 = "98AAPFU0939F1Z";
    expect(validateGstin(first14 + gstinCheckChar(first14))).toMatchObject({ valid: false, reason: expect.stringMatching(/state/) });
  });

  it("computes the Indian financial year", () => {
    expect(fiscalYear(new Date("2026-03-31T10:00:00Z"))).toBe("2025-26");
    expect(fiscalYear(new Date("2026-04-01T10:00:00Z"))).toBe("2026-27");
  });
});

describe("normalisation", () => {
  it("normalises emails", () => {
    expect(normalizeEmail("  Priya@Example.COM ")).toBe("priya@example.com");
    expect(normalizeEmail("")).toBeNull();
  });

  it("normalises Indian and international phone numbers", () => {
    expect(normalizePhone("98765 43210")).toBe("919876543210");
    expect(normalizePhone("09876543210")).toBe("919876543210");
    expect(normalizePhone("+91 98765-43210")).toBe("919876543210");
    expect(normalizePhone("+1 (415) 555-0100")).toBe("14155550100");
    expect(normalizePhone("0044 20 7946 0958")).toBe("442079460958");
    expect(normalizePhone("n/a")).toBeNull();
  });

  it("slugifies and formats names", () => {
    expect(slugify("Acme Industries Pvt. Ltd.")).toBe("acme-industries-pvt-ltd");
    expect(initials("Priya Sharma")).toBe("PS");
    expect(fullName("Priya", null)).toBe("Priya");
  });
});

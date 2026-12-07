import { describe, expect, it } from "vitest";
import Papa from "papaparse";
import { csvHeader, csvValue, formatDuration, formatValue } from "@/server/reports/format";
import { reportToCsv } from "@/server/reports/export-csv";
import { reportToPdf } from "@/server/reports/export-pdf";
import { resolveReportRange, toDateOnly } from "@/server/reports/filters";
import type { ReportData } from "@/server/reports/types";

function sample(rows = 3): ReportData {
  return {
    key: "sales",
    title: "Sales report",
    organizationName: "Test Org",
    currency: "INR",
    scope: { kind: "organization", label: "Whole organisation" },
    filters: [
      { label: "Period", value: "Last 30 days (1 Jun 2026 – 30 Jun 2026)" },
      { label: "Records", value: "Whole organisation" },
    ],
    kpis: [
      { id: "won", label: "Deals won", value: 3, format: "count", change: 200, upIsGood: true },
      { id: "value", label: "Won value", value: 350000, format: "money" },
      { id: "cac", label: "Acquisition cost", value: null, emptyText: "Not available", format: "money", hint: "No spend recorded" },
      { id: "avg", label: "Average deal size", value: null, format: "money" },
    ],
    sections: [
      {
        id: "by-owner",
        title: "By owner",
        table: {
          columns: [
            { key: "owner", label: "Owner", format: "text" },
            { key: "won_value", label: "Won value", format: "money" },
            { key: "rate", label: "Win rate", format: "percent" },
          ],
          rows: Array.from({ length: rows }, (_, i) => ({ owner: i === 0 ? "=HYPERLINK(\"http://x\")" : `Member ${i}`, won_value: 1000.5 * (i + 1), rate: i === 1 ? null : 66.666 })),
          total: { owner: "Total", won_value: 999, rate: 50 },
          emptyText: "No deals.",
        },
      },
      { id: "empty", title: "Empty section", table: { columns: [{ key: "a", label: "A", format: "text" }], rows: [], emptyText: "Nothing here." } },
    ],
    callouts: [{ tone: "info", text: "Projection only." }],
    notes: ["Win rate = won ÷ closed."],
    generatedAt: new Date(2026, 5, 30, 6, 0).toISOString(),
    empty: false,
  };
}

describe("value formatting", () => {
  it("formats every value kind", () => {
    expect(formatValue(1234567, "money")).toBe("₹12,34,567");
    expect(formatValue(1234.5, "money")).toBe("₹1,234.50");
    expect(formatValue(1500000, "money", "INR", { compact: true })).toBe("₹15L");
    expect(formatValue(12345, "count")).toBe("12,345");
    expect(formatValue(66.66, "percent")).toBe("66.7%");
    expect(formatValue(1, "days")).toBe("1.0 day");
    expect(formatValue(16.7, "days")).toBe("16.7 days");
    expect(formatValue(4.5, "hours")).toBe("4.5 h");
    expect(formatValue(null, "money")).toBe("—");
    expect(formatValue("Text", "text")).toBe("Text");
    expect(formatDuration(0.25)).toBe("250 ms");
    expect(formatDuration(20)).toBe("20.0 s");
    expect(formatDuration(5400)).toBe("1.5 h");
  });
  it("exports raw numbers with units in the header", () => {
    expect(csvHeader({ key: "v", label: "Won value", format: "money" }, "INR")).toBe("Won value (INR)");
    expect(csvHeader({ key: "r", label: "Win rate", format: "percent" }, "INR")).toBe("Win rate (%)");
    expect(csvValue(1000.555, "money")).toBe(1000.56);
    expect(csvValue(66.666, "percent")).toBe(66.7);
    expect(csvValue(null, "count")).toBe("");
    expect(csvValue(0.1234, "duration")).toBe(0.123);
  });
});

describe("CSV export", () => {
  it("has a BOM, a header block, the KPI summary and every table, with formulas escaped", () => {
    const csv = reportToCsv(sample(), "Asia/Kolkata");
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const rows = Papa.parse<string[]>(csv.slice(1), { skipEmptyLines: false }).data;
    expect(rows[0]).toEqual(["Sales report"]);
    expect(rows[1]).toEqual(["Organisation", "Test Org"]);
    expect(rows).toContainEqual(["Period", "Last 30 days (1 Jun 2026 – 30 Jun 2026)"]);
    expect(rows).toContainEqual(["Generated at", expect.stringMatching(/^2026-06-30 06:00 \(Asia\/Kolkata\)$/)]);
    expect(rows).toContainEqual(["Deals won", "3", "count", ""]);
    expect(rows).toContainEqual(["Acquisition cost", "Not available", "INR", "No spend recorded"]);
    expect(rows).toContainEqual(["Average deal size", "", "INR", ""]);
    expect(rows).toContainEqual(["Owner", "Won value (INR)", "Win rate (%)"]);
    expect(rows).toContainEqual(["'=HYPERLINK(\"http://x\")", "1000.5", "66.7"]);
    expect(rows).toContainEqual(["Member 1", "2001", ""]);
    expect(rows).toContainEqual(["Total", "999", "50"]);
    expect(rows).toContainEqual(["Nothing here."]);
    expect(rows).toContainEqual(["Definitions"]);
  });
});

describe("PDF export", () => {
  it("renders a valid PDF and paginates long tables", async () => {
    const short = await reportToPdf(sample(3), "UTC");
    expect(short.subarray(0, 5).toString()).toBe("%PDF-");
    expect(short.subarray(-6).toString()).toContain("%%EOF");
    const pages = (buf: Buffer) => (buf.toString("latin1").match(/\/Type \/Page[^s]/g) ?? []).length;
    expect(pages(short)).toBe(1);
    const long = await reportToPdf(sample(120), "UTC");
    expect(pages(long)).toBeGreaterThan(2);
  });
});

describe("report date ranges", () => {
  const now = new Date(2026, 5, 30, 6, 0);
  it("accepts custom yyyy-mm-dd dates as local calendar days (swapping reversed input)", () => {
    const r = resolveReportRange("custom", "2026-06-30", "2026-06-01", "30d", now);
    expect(r.preset).toBe("custom");
    expect(r.from).toEqual(new Date(2026, 5, 1));
    expect(r.to).toEqual(new Date(2026, 5, 30, 23, 59, 59, 999));
    expect(r.prevFrom).toEqual(new Date(2026, 4, 2));
    expect(r.prevTo).toEqual(new Date(2026, 4, 31, 23, 59, 59, 999));
    expect(toDateOnly(r.from)).toEqual(new Date(Date.UTC(2026, 5, 1)));
  });
  it("falls back to the report's default preset for malformed custom dates", () => {
    expect(resolveReportRange("custom", "2026-02-31", "2026-03-01", "90d", now).preset).toBe("90d");
    expect(resolveReportRange("bogus", undefined, undefined, "ytd", now).preset).toBe("ytd");
  });
  it("supports the last-12-months preset and caps custom ranges at 10 years", () => {
    const r = resolveReportRange("12m", undefined, undefined, "30d", now);
    expect(r.from).toEqual(new Date(2025, 6, 1));
    const long = resolveReportRange("custom", "1990-01-01", "2026-06-30", "30d", now);
    expect(long.label).toContain("limited to 10 years");
    expect(long.from.getFullYear()).toBe(2016);
  });
});

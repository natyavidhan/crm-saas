/**
 * Display and export formatting for report values. Client-safe (no server imports): used by the
 * report pages, the PDF renderer and the CSV export so every surface shows the same figures.
 */
import { formatMoney } from "@/lib/format";
import type { CellValue, ReportColumn, ValueFormat } from "./types";

const nf = (decimals: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

/** Human-readable value ("—" for missing values). */
export function formatValue(value: CellValue | undefined, format: ValueFormat, currency = "INR", opts: { compact?: boolean } = {}): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "—";
  switch (format) {
    case "money":
      return formatMoney(value, currency, { compact: opts.compact, decimals: opts.compact ? undefined : Number.isInteger(value) ? 0 : 2 });
    case "count":
      return nf(0).format(value);
    case "percent":
      return `${nf1.format(value)}%`;
    case "days":
      return `${nf1.format(value)} ${value === 1 ? "day" : "days"}`;
    case "hours":
      return `${nf1.format(value)} h`;
    case "duration":
      return formatDuration(value);
    case "decimal":
      return nf(2).format(value);
    case "text":
      return String(value);
  }
}

/** Seconds → "850 ms", "12.5 s", "4.2 min", "3.1 h", "2.4 days". */
export function formatDuration(seconds: number): string {
  const abs = Math.abs(seconds);
  if (abs < 1) return `${Math.round(seconds * 1000)} ms`;
  if (abs < 60) return `${nf1.format(seconds)} s`;
  if (abs < 3600) return `${nf1.format(seconds / 60)} min`;
  if (abs < 86_400) return `${nf1.format(seconds / 3600)} h`;
  return `${nf1.format(seconds / 86_400)} days`;
}

/** Short axis-tick formatting (compact money, plain counts). */
export function formatTick(value: number, format: ValueFormat, currency = "INR"): string {
  if (format === "money") return formatMoney(value, currency, { compact: true });
  if (format === "percent") return `${Math.round(value)}%`;
  if (format === "days") return `${Math.round(value)}d`;
  if (format === "hours") return `${Math.round(value)}h`;
  if (format === "duration") return formatDuration(value);
  if (Math.abs(value) >= 10_000) return `${nf(1).format(value / 1000)}K`;
  return nf(0).format(value);
}

/** CSV header with its unit so the raw numbers below it are unambiguous. */
export function csvHeader(column: ReportColumn, currency: string): string {
  switch (column.format) {
    case "money":
      return `${column.label} (${currency})`;
    case "percent":
      return `${column.label} (%)`;
    case "days":
      return `${column.label} (days)`;
    case "hours":
      return `${column.label} (hours)`;
    case "duration":
      return `${column.label} (seconds)`;
    default:
      return column.label;
  }
}

/** Raw (machine-readable) CSV cell: numbers stay numbers, missing values are empty. */
export function csvValue(value: CellValue | undefined, format: ValueFormat): string | number {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "";
  if (format === "money") return Math.round(value * 100) / 100;
  if (format === "duration") return Math.round(value * 1000) / 1000;
  if (format === "percent" || format === "days" || format === "hours" || format === "decimal") return Math.round(value * 10) / 10;
  return value;
}

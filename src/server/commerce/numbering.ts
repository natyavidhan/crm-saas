/**
 * Document numbering and date helpers (pure).
 *
 * Document dates (issue date, due date, valid until) are calendar dates stored as UTC midnight,
 * the same way `<input type="date">` values are parsed elsewhere in the app. "Today" is resolved
 * in the organisation's time zone so an invoice issued at 00:30 IST on 1 April belongs to the
 * new financial year even though the server clock (UTC) still says 31 March.
 */

const DAY_MS = 86_400_000;

/** Indian financial year label (April–March) of a calendar date, e.g. 2026-27. */
export function fiscalYearOf(date: Date): string {
  const y = date.getUTCFullYear();
  const start = date.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export function padSequence(seq: number, width = 4): string {
  if (!Number.isInteger(seq) || seq < 1) throw new RangeError("Sequence numbers start at 1.");
  return String(seq).padStart(width, "0");
}

/** `${prefix}/${fiscalYear}/${seq}` – e.g. INV/2026-27/0001 (16 characters). */
export function formatInvoiceNumber(prefix: string, fiscalYear: string, seq: number): string {
  return `${prefix.trim()}/${fiscalYear}/${padSequence(seq)}`;
}

/** `${prefix}-${fiscalYear}-${seq}` – e.g. QT-2026-27-0001. */
export function formatQuotationNumber(prefix: string, fiscalYear: string, seq: number): string {
  return `${prefix.trim()}-${fiscalYear}-${padSequence(seq)}`;
}

/**
 * Checks the GST rule for invoice serial numbers: at most 16 characters made of letters, digits,
 * hyphen and slash.
 */
export function invoiceNumberIssues(number: string): string[] {
  const issues: string[] = [];
  if (number.length > 16) issues.push(`Invoice number "${number}" is longer than 16 characters (shorten the invoice prefix in Settings → Organisation)`);
  if (!/^[A-Za-z0-9/-]+$/.test(number)) issues.push(`Invoice number "${number}" may only contain letters, digits, "-" and "/"`);
  return issues;
}

/** The current calendar date in `timeZone`, as a UTC-midnight Date. */
export function calendarDateInTimeZone(timeZone: string, at: Date = new Date()): Date {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  }
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

/** Truncates a Date to its UTC calendar date. */
export function toDateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Parses "yyyy-mm-dd" (or an ISO timestamp / Date) into a UTC-midnight Date. Returns null for invalid input. */
export function parseDateOnly(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : toDateOnly(value);
  if (typeof value !== "string" || !value.trim()) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  // Reject roll-overs such as 2026-02-31.
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return d;
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(toDateOnly(date).getTime() + days * DAY_MS);
}

/** Whole days from `from` to `to` (both calendar dates). */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((toDateOnly(to).getTime() - toDateOnly(from).getTime()) / DAY_MS);
}

/** "yyyy-mm-dd" for a calendar date. */
export function dateOnlyString(date: Date): string {
  return toDateOnly(date).toISOString().slice(0, 10);
}

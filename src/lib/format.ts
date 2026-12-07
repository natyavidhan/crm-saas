import { format, formatDistanceToNowStrict, isToday, isTomorrow, isYesterday } from "date-fns";

/** Indian-grouped currency formatting (₹1,23,456). */
export function formatMoney(value: number | string | null | undefined, currency = "INR", opts: { compact?: boolean; decimals?: number } = {}) {
  const n = typeof value === "string" ? Number(value) : (value ?? 0);
  if (opts.compact && Math.abs(n) >= 100_000) {
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    const symbol = currency === "INR" ? "₹" : `${currency} `;
    if (currency === "INR") {
      if (abs >= 10_000_000) return `${sign}${symbol}${(abs / 10_000_000).toFixed(abs >= 100_000_000 ? 0 : 1)}Cr`;
      return `${sign}${symbol}${(abs / 100_000).toFixed(abs >= 1_000_000 ? 0 : 1)}L`;
    }
    return new Intl.NumberFormat("en", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(n);
  }
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", {
    style: "currency",
    currency,
    maximumFractionDigits: opts.decimals ?? (Number.isInteger(n) ? 0 : 2),
    minimumFractionDigits: opts.decimals ?? 0,
  }).format(n);
}

export function formatNumber(value: number | null | undefined, decimals = 0) {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: decimals }).format(value ?? 0);
}

export function formatPercent(value: number | null | undefined, decimals = 1) {
  return `${(value ?? 0).toFixed(decimals)}%`;
}

type DateLike = Date | string | null | undefined;
const toDate = (d: DateLike) => (d ? (d instanceof Date ? d : new Date(d)) : null);

export function formatDate(d: DateLike, pattern = "d MMM yyyy") {
  const date = toDate(d);
  return date ? format(date, pattern) : "—";
}

export function formatDateTime(d: DateLike) {
  const date = toDate(d);
  return date ? format(date, "d MMM yyyy, h:mm a") : "—";
}

export function formatRelative(d: DateLike) {
  const date = toDate(d);
  if (!date) return "—";
  return formatDistanceToNowStrict(date, { addSuffix: true });
}

/** "Today 3:00 PM", "Tomorrow", "12 Mar" – compact due-date label. */
export function formatDue(d: DateLike, withTime = true) {
  const date = toDate(d);
  if (!date) return "No due date";
  const time = withTime ? ` ${format(date, "h:mm a")}` : "";
  if (isToday(date)) return `Today${time}`;
  if (isTomorrow(date)) return `Tomorrow${time}`;
  if (isYesterday(date)) return `Yesterday${time}`;
  return format(date, date.getFullYear() === new Date().getFullYear() ? "d MMM" : "d MMM yyyy") + time;
}

export function toDateInput(d: DateLike) {
  const date = toDate(d);
  return date ? format(date, "yyyy-MM-dd") : "";
}

export function toDateTimeInput(d: DateLike) {
  const date = toDate(d);
  return date ? format(date, "yyyy-MM-dd'T'HH:mm") : "";
}

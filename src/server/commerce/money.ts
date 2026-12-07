/**
 * Exact decimal helpers for money, quantities and percentages (isomorphic: no server imports).
 *
 * Amounts are handled as integer paise and other decimals as scaled BigInts so that no
 * floating-point arithmetic is ever involved in a stored value.
 */

export class DecimalInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecimalInputError";
  }
}

const DECIMAL_RE = /^(\d+)(?:\.(\d*))?$|^\.(\d+)$/;

/**
 * Parses a non-negative decimal (number, string or Prisma `Decimal`) into an integer scaled by
 * 10^scale, e.g. `parseScaled("12.5", 2) === 1250n`. Rejects values with more than `scale`
 * significant decimals instead of silently rounding them.
 */
export function parseScaled(value: unknown, scale: number, label = "Value"): bigint {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new DecimalInputError(`${label} must be a number.`);
    if (value < 0) throw new DecimalInputError(`${label} cannot be negative.`);
    // toFixed avoids exponent notation; extra digits are checked below.
    text = value.toFixed(Math.min(scale + 6, 20));
  } else if (typeof value === "string") {
    text = value.trim().replace(/,/g, "");
  } else if (typeof value === "bigint") {
    text = value.toString();
  } else if (value && typeof value === "object" && typeof (value as { toFixed?: unknown }).toFixed === "function") {
    // Prisma Decimal (decimal.js) – toFixed() never uses exponent notation.
    text = (value as { toFixed: () => string }).toFixed();
  } else {
    throw new DecimalInputError(`${label} is required.`);
  }
  if (text.startsWith("-")) throw new DecimalInputError(`${label} cannot be negative.`);
  if (text.startsWith("+")) text = text.slice(1);
  const m = DECIMAL_RE.exec(text);
  if (!m) throw new DecimalInputError(`${label} must be a number.`);
  const intPart = m[1] ?? "0";
  let frac = m[2] ?? m[3] ?? "";
  if (frac.length > scale) {
    if (/[^0]/.test(frac.slice(scale))) {
      throw new DecimalInputError(scale === 0 ? `${label} must be a whole number.` : `${label} can have at most ${scale} decimal places.`);
    }
    frac = frac.slice(0, scale);
  }
  return BigInt(intPart) * 10n ** BigInt(scale) + BigInt(frac.padEnd(scale, "0") || "0");
}

/** Formats a scaled integer back into a canonical decimal string ("12.50" for 1250n, scale 2). */
export function formatScaled(value: bigint, scale: number, opts: { trim?: boolean } = {}): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(scale);
  const int = (abs / base).toString();
  let frac = scale > 0 ? (abs % base).toString().padStart(scale, "0") : "";
  if (opts.trim) frac = frac.replace(/0+$/, "");
  return `${negative ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

/** Rounds n / d to the nearest integer, halves away from zero (d must be positive). */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("Divisor must be positive.");
  if (n >= 0n) return (2n * n + d) / (2n * d);
  return -((-2n * n + d) / (2n * d));
}

/** Converts a stored decimal amount (Decimal/string/number) to integer paise. */
export function toPaise(value: unknown): number {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value === "number") return Math.round(value * 100);
  const text = typeof value === "string" ? value.trim() : typeof (value as { toFixed?: unknown }).toFixed === "function" ? (value as { toFixed: () => string }).toFixed() : String(value);
  const negative = text.startsWith("-");
  const abs = parseScaled(negative ? text.slice(1) : text, 2, "Amount");
  return Number(negative ? -abs : abs);
}

/** Integer paise → decimal string suitable for Prisma `Decimal` columns ("1234.50"). */
export function paiseToDecimal(paise: number | bigint): string {
  return formatScaled(BigInt(paise), 2);
}

/** Integer paise → rupees as a JS number (display/charts only). */
export function paiseToNumber(paise: number): number {
  return paise / 100;
}

/** Groups an integer string the Indian way: 12345678 → "1,23,45,678". */
export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
}

/** Formats paise with Indian digit grouping and 2 decimals, without a currency symbol ("1,23,456.78"). */
export function formatPaiseIndian(paise: number | bigint): string {
  const value = BigInt(paise);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? "-" : ""}${groupIndian((abs / 100n).toString())}.${(abs % 100n).toString().padStart(2, "0")}`;
}

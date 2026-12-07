/**
 * Amounts in words using the Indian numbering system (thousand, lakh, crore). Pure.
 *
 *   amountInWords(12345678) → "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only"
 */

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n]!;
  const unit = n % 10;
  return unit ? `${TENS[Math.floor(n / 10)]} ${ONES[unit]}` : TENS[Math.floor(n / 10)]!;
}

function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : "", rest ? belowHundred(rest) : ""].filter(Boolean).join(" ");
}

/** Converts a non-negative integer to words with Indian grouping. Crores recurse for very large values. */
export function numberToIndianWords(value: number | bigint): string {
  let n = BigInt(value);
  if (n < 0n) throw new RangeError("Only non-negative amounts can be written in words.");
  if (n === 0n) return "Zero";
  const parts: string[] = [];
  const crore = n / 10_000_000n;
  n %= 10_000_000n;
  if (crore > 0n) parts.push(`${numberToIndianWords(crore)} Crore`);
  const lakh = Number(n / 100_000n);
  n %= 100_000n;
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  const thousand = Number(n / 1000n);
  n %= 1000n;
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (n > 0n) parts.push(belowThousand(Number(n)));
  return parts.join(" ");
}

/** Rupees and paise in words, e.g. "Rupees Five Thousand and Fifty Paise Only". */
export function amountInWords(paise: number | bigint, opts: { currencyWord?: string } = {}): string {
  const total = BigInt(paise);
  if (total < 0n) throw new RangeError("Only non-negative amounts can be written in words.");
  const rupees = total / 100n;
  const p = Number(total % 100n);
  const word = opts.currencyWord ?? "Rupees";
  return `${word} ${numberToIndianWords(rupees)}${p ? ` and ${belowHundred(p)} Paise` : ""} Only`;
}

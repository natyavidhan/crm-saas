/**
 * Data minimisation for AI prompts. Customer text sent to an AI provider has direct identifiers
 * replaced with placeholders: email addresses, phone-like numbers, card-like numbers, GSTIN/PAN
 * tax identifiers and URL query strings (which often carry tokens). Names are never added by the
 * prompt builders beyond a first name, and record IDs are never sent.
 */
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_QUERY = /\b(https?:\/\/[^\s?#]+)[?#][^\s]*/gi;
const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
// Sequences of digits with common separators. Classified by digit count in the callback so
// dates ("2026-12-07"), amounts and short numbers survive.
const NUMBERISH = /\+?\d[\d\s().-]{6,}\d/g;

export function redactPII(text: string): string {
  return text
    .replace(EMAIL, "[email]")
    .replace(URL_QUERY, "$1")
    .replace(GSTIN, "[gstin]")
    .replace(PAN, "[pan]")
    .replace(NUMBERISH, (match) => {
      const digits = match.replace(/\D/g, "").length;
      if (digits >= 16 && digits <= 19) return "[card number]";
      if (digits >= 10 && digits <= 15) return "[phone]";
      return match;
    });
}

/** Redacts and trims a block of text to a maximum length (keeps the most recent part when cut). */
export function promptText(text: string | null | undefined, max = 2000): string {
  const clean = redactPII((text ?? "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim());
  return clean.length > max ? `…${clean.slice(clean.length - max)}` : clean;
}

/** First name only, for greetings. */
export function firstNameOnly(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first ? first.replace(/[^\p{L}\p{M}'-]/gu, "").slice(0, 40) || null : null;
}

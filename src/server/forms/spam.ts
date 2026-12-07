/**
 * Spam protection for public form submissions: a signed render-time timing token (`_t`) and an
 * optional honeypot input (`_hp`). Server-only (uses the HMAC helpers).
 */
import { signPayload, verifySignedPayload } from "@/server/security/crypto";

/** Submissions sent sooner than this after the form rendered are treated as bots. */
export const MIN_FILL_TIME_MS = 2_000;
/** Timing tokens older than this are rejected (stale or replayed pages). */
export const TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Tolerated clock skew for tokens "from the future" (multi-instance deployments). */
const MAX_CLOCK_SKEW_MS = 60_000;

/** Token rendered into every form: signPayload(`${formId}:${Date.now()}`). */
export function createTimingToken(formId: string, now = Date.now()): string {
  return signPayload(`${formId}:${now}`);
}

export function readTimingToken(token: string): { formId: string; issuedAt: number } | null {
  const payload = verifySignedPayload(token);
  if (!payload) return null;
  const sep = payload.lastIndexOf(":");
  if (sep <= 0) return null;
  const issuedAt = Number(payload.slice(sep + 1));
  if (!Number.isSafeInteger(issuedAt)) return null;
  return { formId: payload.slice(0, sep), issuedAt };
}

export type SpamVerdict = { spam: false } | { spam: true; reason: string };

export interface SpamCheckInput {
  formId: string;
  enableHoneypot: boolean;
  honeypot: unknown;
  token: unknown;
  now?: number;
}

function str(v: unknown): string {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" ? x : x === undefined || x === null ? "" : String(x);
}

/** Classifies a submission as spam (honeypot filled, missing/invalid/expired token, too fast). */
export function detectSpam(input: SpamCheckInput): SpamVerdict {
  const now = input.now ?? Date.now();
  if (input.enableHoneypot && str(input.honeypot).trim() !== "") {
    return { spam: true, reason: "Honeypot field was filled in" };
  }
  const token = str(input.token).trim();
  if (!token) return { spam: true, reason: "Missing timing token" };
  if (token.length > 512) return { spam: true, reason: "Invalid timing token" };
  const parsed = readTimingToken(token);
  if (!parsed) return { spam: true, reason: "Invalid timing token" };
  if (parsed.formId !== input.formId) return { spam: true, reason: "Timing token was issued for another form" };
  const age = now - parsed.issuedAt;
  if (age < -MAX_CLOCK_SKEW_MS) return { spam: true, reason: "Invalid timing token (issued in the future)" };
  if (age > TOKEN_MAX_AGE_MS) return { spam: true, reason: "Timing token expired (form loaded more than 24 h earlier)" };
  if (age < MIN_FILL_TIME_MS) {
    return { spam: true, reason: `Submitted too quickly (${(Math.max(0, age) / 1000).toFixed(1)} s after the form loaded)` };
  }
  return { spam: false };
}

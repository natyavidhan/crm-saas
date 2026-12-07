/**
 * Request helpers for the public form endpoints (Web Request API only – no next/* imports).
 */
import { AppError } from "@/server/errors";

/** Upper bound for a submission body; forms are small, anything bigger is abuse. */
export const MAX_SUBMISSION_BYTES = 64 * 1024;
const MAX_KEYS = 200;

export class PayloadError extends AppError {
  constructor(message: string, status: 400 | 413 | 415) {
    super(message, status === 413 ? "PAYLOAD_TOO_LARGE" : status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "BAD_REQUEST", status);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Reads a submission body: JSON objects, `application/x-www-form-urlencoded` and
 * `multipart/form-data` (files are ignored). Repeated keys become arrays.
 */
export async function readSubmissionPayload(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_SUBMISSION_BYTES) throw new PayloadError("Submission is too large.", 413);
  const type = (request.headers.get("content-type") ?? "").toLowerCase();

  if (type.includes("application/json") || type.includes("text/plain")) {
    const text = await request.text();
    if (text.length > MAX_SUBMISSION_BYTES) throw new PayloadError("Submission is too large.", 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new PayloadError("Body must be a JSON object.", 400);
    }
    if (!isPlainObject(parsed)) throw new PayloadError("Body must be a JSON object.", 400);
    if (Object.keys(parsed).length > MAX_KEYS) throw new PayloadError("Too many fields.", 400);
    return parsed;
  }

  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new PayloadError("Could not read the submitted form.", 400);
    }
    const out: Record<string, unknown> = {};
    let size = 0;
    for (const key of new Set(form.keys())) {
      if (Object.keys(out).length >= MAX_KEYS) throw new PayloadError("Too many fields.", 400);
      const values = form.getAll(key).filter((v): v is string => typeof v === "string");
      size += key.length + values.reduce((n, v) => n + v.length, 0);
      if (size > MAX_SUBMISSION_BYTES) throw new PayloadError("Submission is too large.", 413);
      out[key] = values.length > 1 ? values : (values[0] ?? "");
    }
    return out;
  }

  throw new PayloadError("Send JSON or form data.", 415);
}

/** Plain HTML form posts (no JavaScript) expect a redirect instead of JSON. */
export function prefersHtml(request: Request): boolean {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/json")) return false;
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("text/html") && !accept.includes("application/json");
}

/** host:port values that identify this app (canonical APP_URL host + the request's own host). */
export function firstPartyHosts(headers: Pick<Headers, "get">, appUrl: string): string[] {
  const hosts = new Set<string>();
  try {
    hosts.add(new URL(appUrl).host.toLowerCase());
  } catch {
    /* ignore malformed APP_URL */
  }
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (host) hosts.add(host.split(",")[0]!.trim().toLowerCase());
  return [...hosts];
}

/** Extra headers for CORS preflight answers (credentials are never allowed). */
export const PREFLIGHT_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Max-Age": "600",
};

/** Copies extra headers onto a response (e.g. CORS headers onto an error response). */
export function withHeaders<T extends Response>(response: T, headers: Record<string, string>): T {
  for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
  return response;
}

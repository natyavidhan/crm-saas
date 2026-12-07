import { NextResponse } from "next/server";
import { AppError, RateLimitError, ValidationError } from "@/server/errors";

/** Rejects cross-site requests to cookie-authenticated mutation endpoints (CSRF defence). */
export function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return; // non-browser clients (no ambient cookies via CSRF) or same-origin GET
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new AppError("Invalid origin", "FORBIDDEN", 403);
  }
  const allowed = new Set([host, process.env.APP_URL ? new URL(process.env.APP_URL).host : null].filter(Boolean));
  if (!allowed.has(originHost)) throw new AppError("Cross-site request blocked", "FORBIDDEN", 403);
}

/** Maps thrown errors to JSON responses for route handlers (never leaks internals). */
export function errorResponse(error: unknown) {
  if (error instanceof RateLimitError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
  }
  if (error instanceof ValidationError) {
    return NextResponse.json({ error: error.message, code: error.code, fieldErrors: error.fieldErrors }, { status: 400 });
  }
  if (error instanceof AppError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  const ref = Math.random().toString(36).slice(2, 10);
  console.error(`[api] unexpected error (ref ${ref}):`, error);
  return NextResponse.json({ error: `Internal error (ref ${ref})`, code: "INTERNAL" }, { status: 500 });
}

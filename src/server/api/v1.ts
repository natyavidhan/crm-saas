import { unstable_rethrow } from "next/navigation";
import { prisma } from "@/server/db";
import { AppError, ForbiddenError, RateLimitError, UnauthorizedError, ValidationError } from "@/server/errors";
import type { Ctx } from "@/server/context";
import type { Permission } from "@/server/rbac/permissions";
import { sha256 } from "@/server/security/crypto";
import { rateLimit } from "@/server/security/rate-limit";
import type { ApiScope } from "@/server/services/integration.service";

/**
 * Public REST API (v1). Requests authenticate with an organisation API key
 * (`Authorization: Bearer crm_…`). Each key carries scopes that map onto the same RBAC
 * permissions the UI uses, and every call runs through the regular domain services, so tenant
 * isolation, validation, events and automations behave exactly as in the app.
 */

const SCOPE_PERMISSIONS: Record<ApiScope, Permission[]> = {
  "leads:read": ["leads.read.all"],
  "leads:write": ["leads.read.all", "leads.create", "leads.update", "leads.assign"],
  "contacts:read": ["contacts.read"],
  "contacts:write": ["contacts.read", "contacts.write"],
  "deals:read": ["deals.read.all"],
  "deals:write": ["deals.read.all", "deals.write"],
  "tasks:read": ["tasks.read.all"],
  "tasks:write": ["tasks.read.all", "tasks.write"],
  "activities:write": [],
};

const PER_MINUTE = Number(process.env.API_RATE_LIMIT_PER_MINUTE ?? 120);

export interface ApiAuth {
  ctx: Ctx;
  keyId: string;
  scopes: Set<string>;
  rate: { limit: number; remaining: number };
}

export async function authenticateApiKey(request: Request): Promise<ApiAuth> {
  const header = request.headers.get("authorization") ?? "";
  const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : (request.headers.get("x-api-key") ?? "").trim();
  if (!key || !key.startsWith("crm_")) throw new UnauthorizedError("Missing API key. Send it as `Authorization: Bearer <key>`.");
  const row = await prisma.apiKey.findUnique({ where: { keyHash: sha256(key) } });
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date())) throw new UnauthorizedError("Invalid, revoked or expired API key.");
  const org = await prisma.organization.findUnique({ where: { id: row.organizationId }, select: { status: true } });
  if (!org || org.status !== "ACTIVE") throw new UnauthorizedError("This organisation is not active.");

  const rl = await rateLimit(`api:${row.id}`, PER_MINUTE, 60);
  if (!rl.allowed) throw new RateLimitError(rl.retryAfterSeconds, "API rate limit exceeded.");

  // Touch lastUsedAt at most once a minute.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  const permissions = new Set<Permission>(row.scopes.flatMap((s) => SCOPE_PERMISSIONS[s as ApiScope] ?? []));
  return {
    ctx: {
      organizationId: row.organizationId,
      userId: null,
      role: "SYSTEM",
      permissions,
      actorType: "API",
      isSuperAdmin: false,
      ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
      userAgent: request.headers.get("user-agent") ?? undefined,
    },
    keyId: row.id,
    scopes: new Set(row.scopes),
    rate: { limit: PER_MINUTE, remaining: rl.remaining },
  };
}

function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message, ...extra } };
}

/** Wraps a v1 route handler: authentication, scope check, JSON errors and rate-limit headers. */
export function apiRoute<P>(scope: ApiScope, handler: (auth: ApiAuth, request: Request, params: P) => Promise<unknown>, opts: { status?: number } = {}) {
  return async (request: Request, context: { params: Promise<P> }) => {
    let auth: ApiAuth | null = null;
    try {
      auth = await authenticateApiKey(request);
      if (!auth.scopes.has(scope)) throw new ForbiddenError(`This API key lacks the "${scope}" scope.`);
      const data = await handler(auth, request, await context.params);
      return Response.json(data, { status: opts.status ?? 200, headers: rateHeaders(auth) });
    } catch (error) {
      unstable_rethrow(error);
      const headers = auth ? rateHeaders(auth) : new Headers();
      if (error instanceof RateLimitError) {
        headers.set("Retry-After", String(error.retryAfterSeconds));
        return Response.json(errorBody(error.code, error.message), { status: 429, headers });
      }
      if (error instanceof ValidationError) return Response.json(errorBody(error.code, error.message, { fields: error.fieldErrors }), { status: 422, headers });
      if (error instanceof AppError) return Response.json(errorBody(error.code, error.message), { status: error.status, headers });
      if (error instanceof SyntaxError) return Response.json(errorBody("INVALID_JSON", "The request body is not valid JSON."), { status: 400, headers });
      const ref = Math.random().toString(36).slice(2, 10);
      console.error(`[api/v1] unexpected error (ref ${ref}):`, error);
      return Response.json(errorBody("INTERNAL", `Internal error (ref ${ref}).`), { status: 500, headers });
    }
  };
}

function rateHeaders(auth: ApiAuth) {
  const h = new Headers();
  h.set("X-RateLimit-Limit", String(auth.rate.limit));
  h.set("X-RateLimit-Remaining", String(auth.rate.remaining));
  return h;
}

export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 256 * 1024) throw new ValidationError("Request body too large (max 256 KB).");
  if (!text.trim()) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ValidationError("The request body must be a JSON object.");
  return parsed as Record<string, unknown>;
}

export function query(request: Request) {
  return Object.fromEntries(new URL(request.url).searchParams.entries());
}

export function pick<T extends Record<string, unknown>>(obj: T, keys: readonly string[]) {
  return Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
}

export function paged<T>(rows: T[], total: number, page: number, pageSize: number) {
  return { data: rows, meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } };
}

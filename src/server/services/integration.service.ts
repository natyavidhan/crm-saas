import dns from "node:dns/promises";
import { z } from "zod";
import nodemailer from "nodemailer";
import type { Integration, IntegrationProvider, Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { decryptJson, encryptJson, maskSecret, randomToken, sha256 } from "@/server/security/crypto";
import { assertSafeUrl, isBlockedAddress } from "@/server/security/safe-fetch";
import { logIntegration } from "@/server/integrations/log";
import {
  WHATSAPP_DEFAULT_API_VERSION,
  type AiCredentials,
  type ResendCredentials,
  type SmtpCredentials,
  type WhatsAppCredentials,
} from "@/server/integrations/credentials";
import { AI_DEFAULT_MODEL, AI_PROVIDERS, isAiProvider, testAiConnection, toResolvedAi, type AiProvider } from "@/server/ai/provider";
import { appUrl, env } from "@/server/env";

/**
 * Integration Center. Credentials are validated, encrypted (AES-256-GCM) and never returned to
 * the browser: the UI only sees masked hints. Saving runs a live connection test; an integration
 * is only used for real sending when its last test succeeded (status CONNECTED). Until then the
 * channel stays in clearly-labelled sandbox mode.
 */

export type ConfigurableProvider = "SMTP" | "RESEND" | "WHATSAPP" | AiProvider;
export const CONFIGURABLE: readonly ConfigurableProvider[] = ["RESEND", "SMTP", "WHATSAPP", ...AI_PROVIDERS];

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => v || undefined);
/** Secret inputs are write-only: an empty value keeps the stored secret. */
const secret = optionalText(4000);

const smtpInput = z.object({
  host: z.string().trim().min(1, "Enter the SMTP host").max(255),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.boolean().default(false),
  user: optionalText(255),
  password: secret,
  fromEmail: z.string().trim().email("Enter a valid sender address"),
  fromName: optionalText(100),
  inboundEnabled: z.boolean().default(false),
});
const resendInput = z.object({
  apiKey: secret,
  fromEmail: z.string().trim().email("Enter a valid sender address"),
  fromName: optionalText(100),
  webhookSecret: secret,
});
const whatsappInput = z.object({
  accessToken: secret,
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, "The phone number ID is the numeric ID from Meta's WhatsApp Manager."),
  wabaId: z
    .string()
    .trim()
    .regex(/^\d*$/, "Numeric ID")
    .optional()
    .nullable()
    .transform((v) => v || undefined),
  appSecret: secret,
  apiVersion: z
    .string()
    .trim()
    .regex(/^v\d{2,3}\.\d$/, "Use the form v26.0")
    .optional()
    .nullable()
    .transform((v) => v || undefined),
});
const aiInput = z.object({
  apiKey: secret,
  model: optionalText(100),
  baseUrl: optionalText(300),
  effort: z.enum(["", "low", "medium", "high"]).optional().nullable(),
});

// ───────────────────────────── Read model ─────────────────────────────

export interface IntegrationView {
  provider: ConfigurableProvider;
  id: string | null;
  status: Integration["status"];
  lastTestedAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  config: Record<string, unknown>;
  /** Masked hints for stored secrets, e.g. { apiKey: "••••a1b2" }. */
  secrets: Record<string, string>;
  webhookUrl: string | null;
}

const SECRET_FIELDS: Record<ConfigurableProvider, string[]> = {
  SMTP: ["password", "inboundSecret"],
  RESEND: ["apiKey", "webhookSecret"],
  WHATSAPP: ["accessToken", "appSecret"],
  ANTHROPIC: ["apiKey"],
  OPENAI: ["apiKey"],
  OPENAI_COMPATIBLE: ["apiKey"],
};

function webhookUrlFor(provider: ConfigurableProvider, row: Integration | undefined) {
  if (!row) return null;
  if (provider === "WHATSAPP") return appUrl(`/api/webhooks/whatsapp/${row.id}`);
  if (provider === "RESEND") return appUrl(`/api/webhooks/resend/${row.id}`);
  if (provider === "SMTP" && (row.config as Record<string, unknown>)?.inboundEnabled) return appUrl(`/api/webhooks/email/inbound/${row.id}`);
  return null;
}

function toView(provider: ConfigurableProvider, row: Integration | undefined): IntegrationView {
  let secrets: Record<string, string> = {};
  if (row?.encryptedCredentials) {
    try {
      const creds = decryptJson<Record<string, unknown>>(row.encryptedCredentials);
      secrets = Object.fromEntries(SECRET_FIELDS[provider].filter((k) => typeof creds[k] === "string" && creds[k]).map((k) => [k, maskSecret(creds[k] as string)]));
    } catch {
      secrets = {};
    }
  }
  return {
    provider,
    id: row?.id ?? null,
    status: row?.status ?? "NOT_CONFIGURED",
    lastTestedAt: row?.lastTestedAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
    connectedAt: row?.connectedAt?.toISOString() ?? null,
    config: (row?.config as Record<string, unknown>) ?? {},
    secrets,
    webhookUrl: webhookUrlFor(provider, row),
  };
}

export async function getIntegrationCenter(ctx: Ctx) {
  authorize(ctx, "integrations.manage");
  const db = tenantDb(ctx.organizationId);
  const [rows, org, calendarConnections, myCalendar] = await Promise.all([
    db.integration.findMany(),
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { aiEnabled: true, aiProvider: true, aiRequireApproval: true } }),
    db.userCalendarConnection.count({ where: { status: "CONNECTED" } }),
    ctx.userId ? db.userCalendarConnection.findFirst({ where: { userId: ctx.userId }, select: { status: true, accountEmail: true, lastSyncAt: true, lastError: true } }) : null,
  ]);
  const byProvider = new Map(rows.map((r) => [r.provider, r]));
  const integrations = Object.fromEntries(CONFIGURABLE.map((p) => [p, toView(p, byProvider.get(p))])) as Record<ConfigurableProvider, IntegrationView>;
  return {
    integrations,
    ai: { enabled: org.aiEnabled, provider: isAiProvider(org.aiProvider) ? org.aiProvider : null, requireApproval: org.aiRequireApproval, defaultModels: AI_DEFAULT_MODEL },
    googleCalendar: {
      platformConfigured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      redirectUri: appUrl("/api/integrations/google/callback"),
      connectedUsers: calendarConnections,
      mine: myCalendar ? { status: myCalendar.status, accountEmail: myCalendar.accountEmail, lastSyncAt: myCalendar.lastSyncAt?.toISOString() ?? null, lastError: myCalendar.lastError } : null,
    },
    whatsappDefaultApiVersion: WHATSAPP_DEFAULT_API_VERSION,
  };
}

// ───────────────────────────── Save / test / disconnect ─────────────────────────────

function allowPrivateSmtp() {
  return process.env.ALLOW_PRIVATE_SMTP_HOSTS === "true" || process.env.ALLOW_PRIVATE_SMTP_HOSTS === "1";
}

const SMTP_PORTS = new Set([25, 465, 587, 2525]);

/** Refuses SMTP hosts on private/reserved networks and unusual ports (SSRF protection). */
async function assertSafeSmtpHost(host: string, port: number) {
  if (allowPrivateSmtp()) return;
  if (!SMTP_PORTS.has(port)) throw new ValidationError("Use a standard SMTP port (25, 465, 587 or 2525).", { port: ["Unsupported port"] });
  let addresses: { address: string }[];
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new ValidationError("This SMTP host could not be resolved.", { host: ["Host not found"] });
  }
  if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address))) {
    throw new ValidationError("This SMTP host points to a private or reserved network address.", { host: ["Not allowed"] });
  }
}

function existingCredentials<T>(row: Integration | null | undefined): Partial<T> {
  if (!row?.encryptedCredentials) return {};
  try {
    return decryptJson<T>(row.encryptedCredentials);
  } catch {
    return {};
  }
}

type Built = { credentials: Record<string, unknown>; config: Record<string, unknown>; revealed: Record<string, string> };

async function buildCredentials(provider: ConfigurableProvider, input: unknown, row: Integration | null): Promise<Built> {
  switch (provider) {
    case "SMTP": {
      const d = parseInput(smtpInput, input);
      await assertSafeSmtpHost(d.host, d.port);
      const prev = existingCredentials<SmtpCredentials>(row);
      const revealed: Record<string, string> = {};
      let inboundSecret = d.inboundEnabled ? prev.inboundSecret : undefined;
      if (d.inboundEnabled && !inboundSecret) {
        inboundSecret = `whsec_${randomToken(24)}`;
        revealed.inboundSecret = inboundSecret;
      }
      const credentials: SmtpCredentials = {
        host: d.host,
        port: d.port,
        secure: d.secure,
        user: d.user,
        password: d.password ?? (d.user && d.user === prev.user ? prev.password : d.user ? prev.password : undefined),
        fromEmail: d.fromEmail,
        fromName: d.fromName,
        inboundSecret,
      };
      if (d.user && !credentials.password) throw new ValidationError("Enter the SMTP password.", { password: ["Required when a username is set"] });
      return { credentials: { ...credentials }, config: { host: d.host, port: d.port, secure: d.secure, user: d.user ?? null, fromEmail: d.fromEmail, fromName: d.fromName ?? null, inboundEnabled: d.inboundEnabled }, revealed };
    }
    case "RESEND": {
      const d = parseInput(resendInput, input);
      const prev = existingCredentials<ResendCredentials>(row);
      const apiKey = d.apiKey ?? prev.apiKey;
      if (!apiKey) throw new ValidationError("Enter your Resend API key.", { apiKey: ["Required"] });
      const credentials: ResendCredentials = { apiKey, fromEmail: d.fromEmail, fromName: d.fromName, webhookSecret: d.webhookSecret ?? prev.webhookSecret };
      if (credentials.webhookSecret && !credentials.webhookSecret.startsWith("whsec_")) throw new ValidationError("The Resend signing secret starts with whsec_.", { webhookSecret: ["Invalid format"] });
      return { credentials: { ...credentials }, config: { fromEmail: d.fromEmail, fromName: d.fromName ?? null, webhookSigning: Boolean(credentials.webhookSecret) }, revealed: {} };
    }
    case "WHATSAPP": {
      const d = parseInput(whatsappInput, input);
      const prev = existingCredentials<WhatsAppCredentials>(row);
      const accessToken = d.accessToken ?? prev.accessToken;
      const appSecret = d.appSecret ?? prev.appSecret;
      if (!accessToken) throw new ValidationError("Enter the access token.", { accessToken: ["Required"] });
      if (!appSecret) throw new ValidationError("Enter the app secret (used to verify webhook signatures).", { appSecret: ["Required"] });
      const verifyToken = prev.verifyToken ?? randomToken(18);
      const credentials: WhatsAppCredentials = { accessToken, appSecret, phoneNumberId: d.phoneNumberId, wabaId: d.wabaId, verifyToken, apiVersion: d.apiVersion ?? WHATSAPP_DEFAULT_API_VERSION };
      const prevConfig = (row?.config as Record<string, unknown>) ?? {};
      return {
        credentials: { ...credentials },
        config: { phoneNumberId: d.phoneNumberId, wabaId: d.wabaId ?? null, apiVersion: credentials.apiVersion, verifyToken, displayPhoneNumber: prevConfig.displayPhoneNumber ?? null, verifiedName: prevConfig.verifiedName ?? null },
        revealed: {},
      };
    }
    default: {
      const d = parseInput(aiInput, input);
      const prev = existingCredentials<AiCredentials>(row);
      const apiKey = d.apiKey ?? prev.apiKey ?? "";
      if (!apiKey && provider !== "OPENAI_COMPATIBLE") throw new ValidationError("Enter the API key.", { apiKey: ["Required"] });
      const model = d.model ?? AI_DEFAULT_MODEL[provider] ?? undefined;
      if (!model) throw new ValidationError("Enter the model name to use.", { model: ["Required"] });
      if (provider === "OPENAI_COMPATIBLE") {
        if (!d.baseUrl) throw new ValidationError("Enter the endpoint base URL.", { baseUrl: ["Required"] });
        const allowPrivate = process.env.ALLOW_PRIVATE_AI_BASE_URL === "true" || process.env.ALLOW_PRIVATE_AI_BASE_URL === "1";
        const url = assertSafeUrl(d.baseUrl, { allowPrivate });
        if (url.protocol !== "https:" && !allowPrivate) throw new ValidationError("Use an https:// endpoint.", { baseUrl: ["HTTPS required"] });
      }
      const effort = provider === "ANTHROPIC" && d.effort ? d.effort : null;
      return {
        credentials: { apiKey, model, baseUrl: provider === "OPENAI_COMPATIBLE" ? d.baseUrl : undefined },
        config: { model, baseUrl: provider === "OPENAI_COMPATIBLE" ? d.baseUrl : null, effort },
        revealed: {},
      };
    }
  }
}

interface TestOutcome {
  ok: boolean;
  message: string;
  config?: Record<string, unknown>;
}

async function runTest(provider: ConfigurableProvider, credentials: Record<string, unknown>, config: Record<string, unknown>): Promise<TestOutcome> {
  try {
    switch (provider) {
      case "SMTP": {
        const c = credentials as unknown as SmtpCredentials;
        await assertSafeSmtpHost(c.host, Number(c.port));
        const transport = nodemailer.createTransport({
          host: c.host,
          port: Number(c.port),
          secure: Boolean(c.secure),
          auth: c.user ? { user: c.user, pass: c.password } : undefined,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
        });
        try {
          await transport.verify();
        } finally {
          transport.close();
        }
        return { ok: true, message: `Connected to ${c.host}:${c.port}${c.user ? " and authenticated" : ""}.` };
      }
      case "RESEND": {
        const c = credentials as unknown as ResendCredentials;
        const res = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${c.apiKey}` }, signal: AbortSignal.timeout(15_000) });
        const body = (await res.json().catch(() => ({}))) as { data?: { name: string; status: string }[]; name?: string; message?: string };
        if (res.ok) {
          const domain = c.fromEmail.split("@")[1]?.toLowerCase();
          const match = body.data?.find((d) => d.name.toLowerCase() === domain);
          if (!match) return { ok: true, message: `API key accepted. Note: ${domain} is not among this account's domains, so Resend will reject sends from ${c.fromEmail} until it is verified.` };
          return { ok: true, message: `API key accepted. Sending domain ${match.name} is ${match.status}.`, config: { domainStatus: match.status } };
        }
        // Sending-only keys cannot list domains but are valid for sending.
        if (res.status === 401 && body.name === "restricted_api_key") return { ok: true, message: "Sending-only API key accepted (domain status cannot be checked with this key)." };
        return { ok: false, message: `Resend rejected the request (${res.status}): ${body.message ?? res.statusText}` };
      }
      case "WHATSAPP": {
        const c = credentials as unknown as WhatsAppCredentials;
        const url = `https://graph.facebook.com/${c.apiVersion || WHATSAPP_DEFAULT_API_VERSION}/${encodeURIComponent(c.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`;
        const res = await fetch(url, { headers: { Authorization: `Bearer ${c.accessToken}` }, signal: AbortSignal.timeout(15_000) });
        const body = (await res.json().catch(() => ({}))) as { display_phone_number?: string; verified_name?: string; quality_rating?: string; error?: { message?: string; code?: number } };
        if (!res.ok) return { ok: false, message: `Meta rejected the request (${res.status}): ${body.error?.message ?? res.statusText}` };
        return {
          ok: true,
          message: `Connected to ${body.verified_name ?? "WhatsApp number"} (${body.display_phone_number ?? c.phoneNumberId})${body.quality_rating ? `, quality ${body.quality_rating.toLowerCase()}` : ""}.`,
          config: { displayPhoneNumber: body.display_phone_number ?? null, verifiedName: body.verified_name ?? null, qualityRating: body.quality_rating ?? null },
        };
      }
      default: {
        const ai = toResolvedAi(provider, credentials as unknown as AiCredentials, config);
        if (!ai) return { ok: false, message: "Incomplete configuration." };
        const res = await testAiConnection(ai);
        return { ok: true, message: `Model ${res.model} responded in ${(res.latencyMs / 1000).toFixed(1)}s.` };
      }
    }
  } catch (error) {
    return { ok: false, message: (error as Error).message.slice(0, 500) };
  }
}

export async function saveIntegration(ctx: Ctx, provider: string, input: unknown) {
  authorize(ctx, "integrations.manage");
  if (!(CONFIGURABLE as readonly string[]).includes(provider)) throw new ValidationError("Unknown integration.");
  const p = provider as ConfigurableProvider;
  const db = tenantDb(ctx.organizationId);
  const row = await db.integration.findFirst({ where: { provider: p } });
  const built = await buildCredentials(p, input, row);
  const started = Date.now();
  const test = await runTest(p, built.credentials, built.config);
  const config = { ...built.config, ...(test.config ?? {}) } as Prisma.InputJsonValue;
  const data = {
    config,
    encryptedCredentials: encryptJson(built.credentials),
    status: test.ok ? ("CONNECTED" as const) : ("ERROR" as const),
    lastTestedAt: new Date(),
    lastError: test.ok ? null : test.message,
    connectedAt: test.ok ? (row?.connectedAt ?? new Date()) : (row?.connectedAt ?? null),
  };
  const saved = row
    ? await db.integration.update({ where: { id: row.id }, data })
    : await db.integration.create({ data: { organizationId: ctx.organizationId, provider: p as IntegrationProvider, ...data } });
  await logIntegration(ctx.organizationId, { provider: p, direction: "OUTBOUND", event: "connection.test", status: test.ok ? "SUCCESS" : "ERROR", message: test.message, durationMs: Date.now() - started });
  await audit(ctx, "integration.saved", { type: "Integration", id: saved.id }, { provider: p, status: saved.status });
  return { view: toView(p, saved), test: { ok: test.ok, message: test.message }, revealed: built.revealed };
}

export async function testIntegration(ctx: Ctx, provider: string) {
  authorize(ctx, "integrations.manage");
  if (!(CONFIGURABLE as readonly string[]).includes(provider)) throw new ValidationError("Unknown integration.");
  const p = provider as ConfigurableProvider;
  const db = tenantDb(ctx.organizationId);
  const row = await db.integration.findFirst({ where: { provider: p } });
  if (!row?.encryptedCredentials) throw new NotFoundError("Integration");
  const credentials = existingCredentials<Record<string, unknown>>(row);
  const started = Date.now();
  const test = await runTest(p, credentials, (row.config as Record<string, unknown>) ?? {});
  const saved = await db.integration.update({
    where: { id: row.id },
    data: {
      status: test.ok ? "CONNECTED" : "ERROR",
      lastTestedAt: new Date(),
      lastError: test.ok ? null : test.message,
      connectedAt: test.ok ? (row.connectedAt ?? new Date()) : row.connectedAt,
      ...(test.config ? { config: { ...((row.config as Record<string, unknown>) ?? {}), ...test.config } as Prisma.InputJsonValue } : {}),
    },
  });
  await logIntegration(ctx.organizationId, { provider: p, direction: "OUTBOUND", event: "connection.test", status: test.ok ? "SUCCESS" : "ERROR", message: test.message, durationMs: Date.now() - started });
  return { view: toView(p, saved), test };
}

export async function disconnectIntegration(ctx: Ctx, provider: string) {
  authorize(ctx, "integrations.manage");
  if (!(CONFIGURABLE as readonly string[]).includes(provider)) throw new ValidationError("Unknown integration.");
  const p = provider as ConfigurableProvider;
  const db = tenantDb(ctx.organizationId);
  const row = await db.integration.findFirst({ where: { provider: p } });
  if (!row) throw new NotFoundError("Integration");
  await db.integration.update({ where: { id: row.id }, data: { status: "NOT_CONFIGURED", encryptedCredentials: null, config: {}, lastError: null, connectedAt: null } });
  if (isAiProvider(p)) {
    await prisma.organization.updateMany({ where: { id: ctx.organizationId, aiProvider: p }, data: { aiEnabled: false } });
  }
  await logIntegration(ctx.organizationId, { provider: p, direction: "OUTBOUND", event: "disconnected", status: "INFO", message: "Credentials removed" });
  await audit(ctx, "integration.disconnected", { type: "Integration", id: row.id }, { provider: p });
}

/** Generates a new inbound-email signing secret (shown once). */
export async function rotateSmtpInboundSecret(ctx: Ctx) {
  authorize(ctx, "integrations.manage");
  const db = tenantDb(ctx.organizationId);
  const row = await db.integration.findFirst({ where: { provider: "SMTP" } });
  if (!row?.encryptedCredentials) throw new NotFoundError("SMTP integration");
  const creds = existingCredentials<SmtpCredentials>(row) as SmtpCredentials;
  const inboundSecret = `whsec_${randomToken(24)}`;
  await db.integration.update({ where: { id: row.id }, data: { encryptedCredentials: encryptJson({ ...creds, inboundSecret }), config: { ...((row.config as Record<string, unknown>) ?? {}), inboundEnabled: true } } });
  await audit(ctx, "integration.secret_rotated", { type: "Integration", id: row.id }, { provider: "SMTP", secret: "inboundSecret" });
  return inboundSecret;
}

// ───────────────────────────── AI settings ─────────────────────────────

const aiSettingsInput = z.object({
  enabled: z.boolean(),
  provider: z.enum(["ANTHROPIC", "OPENAI", "OPENAI_COMPATIBLE"]).nullable(),
  requireApproval: z.boolean(),
});

export async function saveAiSettings(ctx: Ctx, input: unknown) {
  authorize(ctx, "integrations.manage");
  const d = parseInput(aiSettingsInput, input);
  if (d.enabled) {
    if (!d.provider) throw new ValidationError("Choose an AI provider.", { provider: ["Required"] });
    const row = await tenantDb(ctx.organizationId).integration.findFirst({ where: { provider: d.provider } });
    if (row?.status !== "CONNECTED") throw new ValidationError("Connect and test this provider before enabling AI features.", { provider: ["Not connected"] });
  }
  await prisma.organization.update({ where: { id: ctx.organizationId }, data: { aiEnabled: d.enabled, aiProvider: d.provider, aiRequireApproval: d.requireApproval } });
  await audit(ctx, "ai.settings_updated", { type: "Organization", id: ctx.organizationId }, d);
}

/** AI usage for the last 30 days (metadata only; prompts and responses are never stored). */
export async function aiUsage(ctx: Ctx) {
  authorize(ctx, "integrations.manage");
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await tenantDb(ctx.organizationId).aiInteraction.groupBy({
    by: ["feature", "status"],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
    _sum: { inputTokens: true, outputTokens: true },
  });
  const features = new Map<string, { feature: string; success: number; failed: number; inputTokens: number; outputTokens: number }>();
  for (const r of rows) {
    const f = features.get(r.feature) ?? { feature: r.feature, success: 0, failed: 0, inputTokens: 0, outputTokens: 0 };
    if (r.status === "SUCCESS") f.success += r._count._all;
    else f.failed += r._count._all;
    f.inputTokens += r._sum.inputTokens ?? 0;
    f.outputTokens += r._sum.outputTokens ?? 0;
    features.set(r.feature, f);
  }
  return [...features.values()].sort((a, b) => b.success + b.failed - (a.success + a.failed));
}

// ───────────────────────────── Logs ─────────────────────────────

export async function listIntegrationLogs(ctx: Ctx, opts: { provider?: string; status?: string; page?: number }) {
  authorize(ctx, "integrations.manage");
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.IntegrationLogWhereInput = {
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.status && ["SUCCESS", "ERROR", "INFO"].includes(opts.status) ? { status: opts.status } : {}),
  };
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 50;
  const [rows, total] = await Promise.all([db.integrationLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }), db.integrationLog.count({ where })]);
  return { rows, total, page, pageSize };
}

// ───────────────────────────── API keys ─────────────────────────────

export const API_SCOPES = {
  "leads:read": "Read leads",
  "leads:write": "Create and update leads",
  "contacts:read": "Read contacts and companies",
  "contacts:write": "Create and update contacts",
  "deals:read": "Read deals",
  "deals:write": "Create and update deals",
  "tasks:read": "Read tasks",
  "tasks:write": "Create and update tasks",
  "activities:write": "Add notes and log activities",
} as const;
export type ApiScope = keyof typeof API_SCOPES;

const apiKeyInput = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  scopes: z.array(z.enum(Object.keys(API_SCOPES) as [ApiScope, ...ApiScope[]])).min(1, "Choose at least one scope"),
  expiresInDays: z.coerce.number().int().min(0).max(730).default(365),
});

export async function listApiKeys(ctx: Ctx) {
  authorize(ctx, "integrations.manage");
  const rows = await tenantDb(ctx.organizationId).apiKey.findMany({ orderBy: { createdAt: "desc" }, include: { createdBy: { select: { name: true } } } });
  return rows.map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes,
    createdBy: k.createdBy?.name ?? null,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    expiresAt: k.expiresAt?.toISOString() ?? null,
    expired: k.expiresAt ? k.expiresAt < new Date() : false,
    revokedAt: k.revokedAt?.toISOString() ?? null,
  }));
}

/** Creates an API key. The full key is returned once; only its SHA-256 hash is stored. */
export async function createApiKey(ctx: Ctx, input: unknown) {
  authorize(ctx, "integrations.manage");
  const d = parseInput(apiKeyInput, input);
  const prefix = randomToken(6).replace(/[-_]/g, "x").slice(0, 8);
  const key = `crm_${prefix}_${randomToken(32)}`;
  const row = await tenantDb(ctx.organizationId).apiKey.create({
    data: {
      organizationId: ctx.organizationId,
      name: d.name,
      prefix: `crm_${prefix}`,
      keyHash: sha256(key),
      scopes: d.scopes,
      createdById: ctx.userId,
      expiresAt: d.expiresInDays ? new Date(Date.now() + d.expiresInDays * 86_400_000) : null,
    },
  });
  await audit(ctx, "api_key.created", { type: "ApiKey", id: row.id }, { name: d.name, scopes: d.scopes, expiresInDays: d.expiresInDays });
  return { id: row.id, key };
}

export async function revokeApiKey(ctx: Ctx, id: string) {
  authorize(ctx, "integrations.manage");
  const res = await tenantDb(ctx.organizationId).apiKey.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!res.count) throw new NotFoundError("API key");
  await audit(ctx, "api_key.revoked", { type: "ApiKey", id });
}

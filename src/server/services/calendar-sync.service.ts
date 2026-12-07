import { prisma, tenantDb } from "@/server/db";
import type { Ctx } from "@/server/context";
import { getEnv, appUrl } from "@/server/env";
import { decryptJson, encryptJson, randomToken, signPayload, verifySignedPayload } from "@/server/security/crypto";
import { IntegrationError, ValidationError } from "@/server/errors";
import { audit } from "@/server/audit";
import { logIntegration } from "@/server/integrations/log";

/**
 * Optional Google Calendar integration. Each user connects their own Google account (OAuth 2.0,
 * offline access); meetings assigned to them are pushed to their calendar by the worker.
 * Requires GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; otherwise the integration reports
 * "not configured" and nothing is sent.
 */
const SCOPE = "https://www.googleapis.com/auth/calendar.events openid email";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const EVENTS_URL = (calendarId: string) => `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;

interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
}

export function googleConfigured() {
  const env = getEnv();
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function googleRedirectUri() {
  return appUrl("/api/integrations/google/callback");
}

export async function getCalendarConnectionStatus(ctx: Ctx) {
  const configured = googleConfigured();
  const conn = ctx.userId
    ? await tenantDb(ctx.organizationId).userCalendarConnection.findFirst({ where: { userId: ctx.userId, provider: "google" } })
    : null;
  return {
    configured,
    connected: Boolean(conn && conn.status === "CONNECTED"),
    accountEmail: conn?.accountEmail ?? null,
    lastSyncAt: conn?.lastSyncAt?.toISOString() ?? null,
    lastError: conn?.lastError ?? null,
  };
}

export function buildGoogleAuthUrl(ctx: Ctx) {
  if (!googleConfigured()) throw new ValidationError("Google Calendar is not configured on this server (GOOGLE_CLIENT_ID/SECRET).");
  const state = signPayload(JSON.stringify({ u: ctx.userId, o: ctx.organizationId, n: randomToken(8), t: Date.now() }));
  const params = new URLSearchParams({
    client_id: getEnv().GOOGLE_CLIENT_ID!,
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export function verifyGoogleState(state: string, ctx: Ctx) {
  const raw = verifySignedPayload(state);
  if (!raw) throw new ValidationError("Invalid OAuth state.");
  const parsed = JSON.parse(raw) as { u: string; o: string; t: number };
  if (parsed.u !== ctx.userId || parsed.o !== ctx.organizationId) throw new ValidationError("OAuth state does not match this session.");
  if (Date.now() - parsed.t > 15 * 60_000) throw new ValidationError("OAuth request expired. Try connecting again.");
}

async function tokenRequest(body: Record<string, string>) {
  const env = getEnv();
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, ...body }),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new IntegrationError(`Google token request failed: ${String(json.error_description ?? json.error ?? res.status)}`, res.status >= 500);
  return json as { access_token: string; refresh_token?: string; expires_in: number; id_token?: string };
}

export async function completeGoogleConnection(ctx: Ctx, code: string) {
  const json = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: googleRedirectUri() });
  let accountEmail: string | null = null;
  if (json.id_token) {
    try {
      const payload = JSON.parse(Buffer.from(json.id_token.split(".")[1]!, "base64url").toString("utf8")) as { email?: string };
      accountEmail = payload.email ?? null;
    } catch {
      accountEmail = null;
    }
  }
  if (!json.refresh_token) throw new IntegrationError("Google did not return a refresh token. Remove the app's access in your Google account and connect again.", false);
  const tokens: Tokens = { access_token: json.access_token, refresh_token: json.refresh_token, expires_at: Date.now() + json.expires_in * 1000 };
  await prisma.userCalendarConnection.upsert({
    where: { userId_organizationId_provider: { userId: ctx.userId!, organizationId: ctx.organizationId, provider: "google" } },
    update: { encryptedTokens: encryptJson(tokens), accountEmail, status: "CONNECTED", lastError: null },
    create: { organizationId: ctx.organizationId, userId: ctx.userId!, provider: "google", encryptedTokens: encryptJson(tokens), accountEmail },
  });
  await audit(ctx, "integration.google_calendar_connected", { type: "UserCalendarConnection" }, { accountEmail });
}

export async function disconnectGoogle(ctx: Ctx) {
  const conn = await tenantDb(ctx.organizationId).userCalendarConnection.findFirst({ where: { userId: ctx.userId!, provider: "google" } });
  if (!conn) return;
  try {
    const tokens = decryptJson<Tokens>(conn.encryptedTokens);
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tokens.refresh_token ?? tokens.access_token)}`, { method: "POST" });
  } catch (error) {
    console.error("[google] token revoke failed (connection removed anyway):", (error as Error).message);
  }
  await prisma.userCalendarConnection.delete({ where: { id: conn.id } });
  await audit(ctx, "integration.google_calendar_disconnected", { type: "UserCalendarConnection", id: conn.id });
}

async function accessToken(connId: string, encrypted: string): Promise<string> {
  const tokens = decryptJson<Tokens>(encrypted);
  if (tokens.expires_at - 60_000 > Date.now()) return tokens.access_token;
  if (!tokens.refresh_token) throw new IntegrationError("Google connection has no refresh token; reconnect.", false);
  const json = await tokenRequest({ refresh_token: tokens.refresh_token, grant_type: "refresh_token" });
  const next: Tokens = { access_token: json.access_token, refresh_token: tokens.refresh_token, expires_at: Date.now() + json.expires_in * 1000 };
  await prisma.userCalendarConnection.update({ where: { id: connId }, data: { encryptedTokens: encryptJson(next) } });
  return next.access_token;
}

/**
 * Creates, updates or deletes the Google event for a meeting task. Called by the worker.
 * Returns a short description of what happened.
 */
export async function syncTaskToGoogle(organizationId: string, taskId: string): Promise<string> {
  if (!googleConfigured()) return "skipped: Google not configured";
  const task = await prisma.task.findFirst({ where: { id: taskId, organizationId } });
  if (!task) return "skipped: task deleted";
  if (!task.assigneeId || task.type !== "MEETING") return "skipped: not a meeting with an assignee";
  const conn = await prisma.userCalendarConnection.findFirst({ where: { organizationId, userId: task.assigneeId, provider: "google", status: "CONNECTED" } });
  if (!conn) return "skipped: assignee has no Google connection";
  const started = Date.now();
  try {
    const token = await accessToken(conn.id, conn.encryptedTokens);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const cancelled = task.status === "CANCELLED";
    if (cancelled && task.googleEventId) {
      const res = await fetch(`${EVENTS_URL(conn.calendarId)}/${encodeURIComponent(task.googleEventId)}`, { method: "DELETE", headers });
      if (!res.ok && res.status !== 404 && res.status !== 410) throw new IntegrationError(`Google delete failed (${res.status})`);
      await prisma.task.update({ where: { id: task.id }, data: { googleEventId: null } });
      return "deleted";
    }
    if (cancelled || !task.startAt) return "skipped: no start time";
    const end = task.endAt ?? new Date(task.startAt.getTime() + 30 * 60_000);
    const body = JSON.stringify({
      summary: task.title,
      description: [task.description, task.meetingUrl ? `Join: ${task.meetingUrl}` : null].filter(Boolean).join("\n\n") || undefined,
      location: task.location ?? undefined,
      start: { dateTime: task.startAt.toISOString() },
      end: { dateTime: end.toISOString() },
      attendees: task.attendees.map((email) => ({ email })),
      source: { title: "CRM", url: appUrl(`/tasks?task=${task.id}`) },
    });
    const url = task.googleEventId ? `${EVENTS_URL(conn.calendarId)}/${encodeURIComponent(task.googleEventId)}` : EVENTS_URL(conn.calendarId);
    let res = await fetch(url, { method: task.googleEventId ? "PATCH" : "POST", headers, body });
    if (task.googleEventId && (res.status === 404 || res.status === 410)) {
      res = await fetch(EVENTS_URL(conn.calendarId), { method: "POST", headers, body });
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (!res.ok) throw new IntegrationError(`Google Calendar error: ${json.error?.message ?? res.status}`, res.status >= 500 || res.status === 429);
    await prisma.$transaction([
      prisma.task.update({ where: { id: task.id }, data: { googleEventId: json.id ?? task.googleEventId } }),
      prisma.userCalendarConnection.update({ where: { id: conn.id }, data: { lastSyncAt: new Date(), lastError: null } }),
    ]);
    await logIntegration(organizationId, { provider: "GOOGLE_CALENDAR", direction: "OUTBOUND", event: "event.upsert", status: "SUCCESS", durationMs: Date.now() - started, details: { taskId } });
    return task.googleEventId ? "updated" : "created";
  } catch (error) {
    const message = (error as Error).message;
    await prisma.userCalendarConnection.update({ where: { id: conn.id }, data: { lastError: message.slice(0, 500) } });
    await logIntegration(organizationId, { provider: "GOOGLE_CALENDAR", direction: "OUTBOUND", event: "event.upsert", status: "ERROR", message, durationMs: Date.now() - started, details: { taskId } });
    throw error;
  }
}

import { z } from "zod";
import type { DomainEvent, Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { authorize, systemContext, type Ctx } from "@/server/context";
import { IntegrationError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { decrypt, encrypt, hmacSha256Hex, randomToken, safeEqual } from "@/server/security/crypto";
import { assertSafeUrl, safeFetch } from "@/server/security/safe-fetch";
import { enqueue, jobId } from "@/server/queue/queues";
import { EVENT_TYPES, dispatchEvents, recordEvent } from "@/server/events/events";
import { appUrl } from "@/server/env";

// ───────────────────────────── Outgoing webhooks ─────────────────────────────

export const outgoingSchema = z.object({
  name: z.string().trim().min(2).max(80),
  url: z.string().trim().url("Enter a valid URL"),
  events: z.array(z.string()).min(1, "Choose at least one event").max(EVENT_TYPES.length + 1),
  isActive: z.boolean().default(true),
});

export async function listOutgoingWebhooks(ctx: Ctx) {
  authorize(ctx, "integrations.manage");
  return tenantDb(ctx.organizationId).outgoingWebhook.findMany({ orderBy: { createdAt: "desc" } });
}

export async function saveOutgoingWebhook(ctx: Ctx, id: string | null, input: unknown) {
  authorize(ctx, "integrations.manage");
  const data = parseInput(outgoingSchema, input);
  assertSafeUrl(data.url);
  const invalid = data.events.filter((e) => e !== "*" && !(EVENT_TYPES as readonly string[]).includes(e));
  if (invalid.length) throw new ValidationError(`Unknown event ${invalid[0]}`);
  const db = tenantDb(ctx.organizationId);
  if (id) {
    const existing = await db.outgoingWebhook.findFirst({ where: { id } });
    if (!existing) throw new NotFoundError("Webhook");
    const updated = await db.outgoingWebhook.update({ where: { id }, data: { ...data, failureCount: data.isActive && !existing.isActive ? 0 : existing.failureCount } });
    await audit(ctx, "webhook.updated", { type: "OutgoingWebhook", id });
    return { webhook: updated, secret: null as string | null };
  }
  const secret = `whsec_${randomToken(24)}`;
  const created = await db.outgoingWebhook.create({ data: { organizationId: ctx.organizationId, ...data, encryptedSecret: encrypt(secret) } });
  await audit(ctx, "webhook.created", { type: "OutgoingWebhook", id: created.id }, { url: data.url, events: data.events });
  // The signing secret is shown once, at creation.
  return { webhook: created, secret };
}

export async function rotateOutgoingSecret(ctx: Ctx, id: string) {
  authorize(ctx, "integrations.manage");
  const db = tenantDb(ctx.organizationId);
  if (!(await db.outgoingWebhook.findFirst({ where: { id } }))) throw new NotFoundError("Webhook");
  const secret = `whsec_${randomToken(24)}`;
  await db.outgoingWebhook.update({ where: { id }, data: { encryptedSecret: encrypt(secret) } });
  await audit(ctx, "webhook.secret_rotated", { type: "OutgoingWebhook", id });
  return secret;
}

export async function deleteOutgoingWebhook(ctx: Ctx, id: string) {
  authorize(ctx, "integrations.manage");
  const res = await tenantDb(ctx.organizationId).outgoingWebhook.deleteMany({ where: { id } });
  if (!res.count) throw new NotFoundError("Webhook");
  await audit(ctx, "webhook.deleted", { type: "OutgoingWebhook", id });
}

export async function listWebhookDeliveries(ctx: Ctx, opts: { webhookId?: string; limit?: number } = {}) {
  authorize(ctx, "integrations.manage");
  return tenantDb(ctx.organizationId).webhookDelivery.findMany({
    where: opts.webhookId ? { webhookId: opts.webhookId } : {},
    orderBy: { createdAt: "desc" },
    take: Math.min(opts.limit ?? 50, 200),
  });
}

/** Re-queues a failed (or still pending) delivery for another attempt. */
export async function retryWebhookDelivery(ctx: Ctx, deliveryId: string) {
  authorize(ctx, "integrations.manage");
  const db = tenantDb(ctx.organizationId);
  const delivery = await db.webhookDelivery.findFirst({ where: { id: deliveryId, status: { in: ["FAILED", "PENDING"] } } });
  if (!delivery) throw new NotFoundError("Failed delivery");
  await db.webhookDelivery.update({ where: { id: deliveryId }, data: { status: "PENDING", error: null } });
  await enqueue("webhooks", "deliver", { deliveryId }, { jobId: jobId("whd", deliveryId, "retry", Date.now()), attempts: 3, backoff: { type: "exponential", delay: 15_000 } });
  await audit(ctx, "webhook.delivery_retried", { type: "WebhookDelivery", id: deliveryId });
}

/** Sends a signed `ping` event to an endpoint so the receiver can be tested. */
export async function sendTestWebhook(ctx: Ctx, webhookId: string) {
  authorize(ctx, "integrations.manage");
  const db = tenantDb(ctx.organizationId);
  const hook = await db.outgoingWebhook.findFirst({ where: { id: webhookId } });
  if (!hook) throw new NotFoundError("Webhook");
  const payload = { id: `ping_${randomToken(8)}`, type: "ping", createdAt: new Date().toISOString(), organizationId: ctx.organizationId, data: { message: "Test delivery from the CRM" } };
  const delivery = await db.webhookDelivery.create({ data: { organizationId: ctx.organizationId, webhookId: hook.id, url: hook.url, event: "ping", payload: payload as Prisma.InputJsonValue } });
  try {
    await performWebhookDelivery(delivery.id, { finalAttempt: true });
  } catch {
    // The delivery row records the failure; the caller reads it below.
  }
  return db.webhookDelivery.findFirstOrThrow({ where: { id: delivery.id } });
}

/** Called by the event processor: creates one delivery per subscribed endpoint (idempotent). */
export async function deliverOutgoingWebhooks(event: DomainEvent) {
  const hooks = await prisma.outgoingWebhook.findMany({
    where: { organizationId: event.organizationId, isActive: true, OR: [{ events: { has: event.type } }, { events: { has: "*" } }] },
  });
  for (const hook of hooks) {
    const idempotencyKey = `evt:${event.id}:${hook.id}`;
    const payload = {
      id: event.id,
      type: event.type,
      createdAt: event.createdAt.toISOString(),
      organizationId: event.organizationId,
      data: { entityType: event.entityType, entityId: event.entityId, ...((event.payload as Record<string, unknown>) ?? {}) },
    };
    const delivery = await prisma.webhookDelivery.upsert({
      where: { idempotencyKey },
      update: {},
      create: { organizationId: event.organizationId, webhookId: hook.id, url: hook.url, event: event.type, payload: payload as Prisma.InputJsonValue, idempotencyKey },
    });
    if (delivery.status === "PENDING") {
      await enqueue("webhooks", "deliver", { deliveryId: delivery.id }, { jobId: jobId("whd", delivery.id), attempts: 8, backoff: { type: "exponential", delay: 15_000 } });
    }
  }
}

/** Worker: performs one webhook delivery attempt. Throws to trigger BullMQ retries. */
export async function performWebhookDelivery(deliveryId: string, opts: { finalAttempt?: boolean } = {}) {
  const delivery = await prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { webhook: true } });
  if (!delivery || delivery.status === "SUCCESS") return "skipped";
  if (delivery.webhook && !delivery.webhook.isActive) {
    await prisma.webhookDelivery.update({ where: { id: deliveryId }, data: { status: "FAILED", error: "Webhook disabled" } });
    return "disabled";
  }
  const body = JSON.stringify(delivery.payload);
  const ts = Math.floor(Date.now() / 1000).toString();
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-CRM-Event": delivery.event, "X-CRM-Delivery": delivery.id, "X-CRM-Timestamp": ts };
  if (delivery.webhook) headers["X-CRM-Signature"] = `sha256=${hmacSha256Hex(decrypt(delivery.webhook.encryptedSecret), `${ts}.${body}`)}`;
  const started = Date.now();
  try {
    const res = await safeFetch(delivery.url, { method: "POST", headers, body, timeoutMs: 10_000 });
    const ok = res.status >= 200 && res.status < 300;
    await prisma.webhookDelivery.update({
      where: { id: deliveryId },
      data: { status: ok ? "SUCCESS" : opts.finalAttempt ? "FAILED" : "PENDING", responseStatus: res.status, responseBody: res.body.slice(0, 2000), attempts: { increment: 1 }, durationMs: Date.now() - started, deliveredAt: ok ? new Date() : null, error: ok ? null : `HTTP ${res.status}` },
    });
    if (delivery.webhookId) {
      await prisma.outgoingWebhook.update({ where: { id: delivery.webhookId }, data: ok ? { lastDeliveryAt: new Date(), failureCount: 0 } : { failureCount: { increment: 1 } } });
    }
    if (!ok) throw new IntegrationError(`Endpoint returned HTTP ${res.status}`, res.status >= 500 || res.status === 429 || res.status === 408);
    return "delivered";
  } catch (error) {
    if (!(error instanceof IntegrationError)) {
      await prisma.webhookDelivery.update({ where: { id: deliveryId }, data: { status: opts.finalAttempt ? "FAILED" : "PENDING", attempts: { increment: 1 }, error: (error as Error).message.slice(0, 500), durationMs: Date.now() - started } });
    } else if (!error.retryable) {
      await prisma.webhookDelivery.update({ where: { id: deliveryId }, data: { status: "FAILED" } });
    }
    throw error;
  }
}

// ───────────────────────────── Incoming webhooks ─────────────────────────────

export async function listIncomingWebhooks(ctx: Ctx) {
  authorize(ctx, ["integrations.manage", "automations.manage"]);
  const rows = await tenantDb(ctx.organizationId).incomingWebhook.findMany({ orderBy: { createdAt: "desc" } });
  return rows.map((r) => ({ ...r, url: appUrl(`/api/webhooks/incoming/${r.token}`), signed: Boolean(r.encryptedSecret) }));
}

export async function createIncomingWebhook(ctx: Ctx, name: string, signed: boolean) {
  authorize(ctx, ["integrations.manage", "automations.manage"]);
  if (!name.trim()) throw new ValidationError("Enter a name.");
  const secret = signed ? `whsec_${randomToken(24)}` : null;
  const row = await tenantDb(ctx.organizationId).incomingWebhook.create({
    data: { organizationId: ctx.organizationId, name: name.trim().slice(0, 80), token: randomToken(24), encryptedSecret: secret ? encrypt(secret) : null },
  });
  await audit(ctx, "incoming_webhook.created", { type: "IncomingWebhook", id: row.id });
  return { id: row.id, url: appUrl(`/api/webhooks/incoming/${row.token}`), secret };
}

export async function deleteIncomingWebhook(ctx: Ctx, id: string) {
  authorize(ctx, ["integrations.manage", "automations.manage"]);
  const res = await tenantDb(ctx.organizationId).incomingWebhook.deleteMany({ where: { id } });
  if (!res.count) throw new NotFoundError("Incoming webhook");
  await audit(ctx, "incoming_webhook.deleted", { type: "IncomingWebhook", id });
}

/**
 * Public endpoint logic: verifies the optional HMAC signature (`X-Signature-256: sha256=<hex>` over
 * the raw body) and records a `webhook.received` event that can trigger workflows.
 */
export async function receiveIncomingWebhook(token: string, rawBody: string, signatureHeader: string | null, contentType: string | null) {
  const hook = await prisma.incomingWebhook.findUnique({ where: { token } });
  if (!hook || !hook.isActive) throw new NotFoundError("Webhook");
  if (hook.encryptedSecret) {
    const expected = `sha256=${hmacSha256Hex(decrypt(hook.encryptedSecret), rawBody)}`;
    if (!signatureHeader || !safeEqual(signatureHeader.trim(), expected)) throw new ValidationError("Invalid signature.");
  }
  let body: unknown = rawBody;
  if (contentType?.includes("json")) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new ValidationError("Body is not valid JSON.");
    }
  } else if (contentType?.includes("x-www-form-urlencoded")) {
    body = Object.fromEntries(new URLSearchParams(rawBody));
  }
  const ctx = systemContext(hook.organizationId, { actorType: "API" });
  const eventId = await recordEvent(tenantDb(hook.organizationId), ctx, {
    type: "webhook.received",
    entityType: "incoming_webhook",
    entityId: hook.id,
    payload: { incomingWebhookId: hook.id, webhookName: hook.name, body: body as Record<string, unknown> },
  });
  await prisma.incomingWebhook.update({ where: { id: hook.id }, data: { receivedCount: { increment: 1 }, lastReceivedAt: new Date() } });
  await dispatchEvents(hook.organizationId, [eventId], ["webhook.received"]);
  return { eventId };
}

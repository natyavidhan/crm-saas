import { prisma } from "@/server/db";
import { decryptJson, hmacSha256Base64, hmacSha256Hex, safeEqual } from "@/server/security/crypto";
import { ValidationError, NotFoundError } from "@/server/errors";
import { applyDeliveryStatus, receiveInboundMessage } from "@/server/services/inbox.service";
import { suppressAddress } from "@/server/messaging/outbound";
import { logIntegration } from "@/server/integrations/log";
import type { ResendCredentials, SmtpCredentials, WhatsAppCredentials } from "@/server/integrations/credentials";

async function loadIntegration<T>(integrationId: string, provider: "WHATSAPP" | "RESEND" | "SMTP") {
  const row = await prisma.integration.findUnique({ where: { id: integrationId } });
  if (!row || row.provider !== provider || !row.encryptedCredentials) throw new NotFoundError("Integration");
  return { row, credentials: decryptJson<T>(row.encryptedCredentials) };
}

// ───────────────────────────── WhatsApp Cloud API ─────────────────────────────

/** GET verification handshake (hub.challenge). */
export async function verifyWhatsAppSubscription(integrationId: string, params: URLSearchParams) {
  const { credentials } = await loadIntegration<WhatsAppCredentials>(integrationId, "WHATSAPP");
  if (params.get("hub.mode") !== "subscribe" || !safeEqual(params.get("hub.verify_token") ?? "", credentials.verifyToken)) {
    throw new ValidationError("Verification token mismatch");
  }
  return params.get("hub.challenge") ?? "";
}

/** Verifies X-Hub-Signature-256 with the app secret, then stores messages and status updates. */
export async function handleWhatsAppWebhook(integrationId: string, rawBody: string, signature: string | null) {
  const { row, credentials } = await loadIntegration<WhatsAppCredentials>(integrationId, "WHATSAPP");
  const expected = `sha256=${hmacSha256Hex(credentials.appSecret, rawBody)}`;
  if (!signature || !safeEqual(signature, expected)) {
    await logIntegration(row.organizationId, { provider: "WHATSAPP", direction: "INBOUND", event: "webhook.rejected", status: "ERROR", message: "Invalid X-Hub-Signature-256" });
    throw new ValidationError("Invalid signature");
  }
  const payload = JSON.parse(rawBody) as {
    entry?: {
      changes?: {
        value?: {
          contacts?: { profile?: { name?: string }; wa_id?: string }[];
          messages?: { id: string; from: string; timestamp: string; type: string; text?: { body: string }; button?: { text: string }; interactive?: { button_reply?: { title: string }; list_reply?: { title: string } } }[];
          statuses?: { id: string; status: "sent" | "delivered" | "read" | "failed"; timestamp: string; errors?: { title?: string; message?: string; code?: number }[] }[];
        };
      }[];
    }[];
  };
  let messages = 0;
  let statuses = 0;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      for (const m of value.messages ?? []) {
        const name = value.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? null;
        const body = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type} message]`;
        await receiveInboundMessage({
          organizationId: row.organizationId,
          channel: "WHATSAPP",
          from: `+${m.from}`,
          fromName: name,
          body,
          provider: "whatsapp",
          providerMessageId: m.id,
          externalMessageId: m.id,
          receivedAt: new Date(Number(m.timestamp) * 1000),
        });
        messages++;
      }
      for (const s of value.statuses ?? []) {
        const map = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" } as const;
        await applyDeliveryStatus(row.organizationId, "whatsapp", s.id, map[s.status], {
          at: new Date(Number(s.timestamp) * 1000),
          error: s.errors?.map((e) => `${e.title ?? e.message} (${e.code})`).join("; "),
        });
        statuses++;
      }
    }
  }
  await logIntegration(row.organizationId, { provider: "WHATSAPP", direction: "INBOUND", event: "webhook", status: "SUCCESS", details: { messages, statuses } });
  return { messages, statuses };
}

// ───────────────────────────── Resend (Svix-signed) ─────────────────────────────

/** Verifies a Svix signature: HMAC-SHA256(secret, `${id}.${timestamp}.${body}`), 5 minute tolerance. */
export function verifySvixSignature(secret: string, headers: { id: string | null; timestamp: string | null; signature: string | null }, body: string, now = Date.now()) {
  if (!headers.id || !headers.timestamp || !headers.signature) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const expected = hmacSha256Base64(key, `${headers.id}.${headers.timestamp}.${body}`);
  return headers.signature.split(" ").some((part) => {
    const [, sig] = part.split(",");
    return sig ? safeEqual(sig, expected) : false;
  });
}

export async function handleResendWebhook(integrationId: string, rawBody: string, headers: { id: string | null; timestamp: string | null; signature: string | null }) {
  const { row, credentials } = await loadIntegration<ResendCredentials>(integrationId, "RESEND");
  if (!credentials.webhookSecret || !verifySvixSignature(credentials.webhookSecret, headers, rawBody)) {
    await logIntegration(row.organizationId, { provider: "RESEND", direction: "INBOUND", event: "webhook.rejected", status: "ERROR", message: "Invalid Svix signature" });
    throw new ValidationError("Invalid signature");
  }
  const event = JSON.parse(rawBody) as {
    type: string;
    created_at?: string;
    data: { email_id?: string; from?: string; to?: string[]; subject?: string; text?: string; html?: string; message_id?: string; bounce?: { message?: string }; click?: { link?: string } };
  };
  const at = event.created_at ? new Date(event.created_at) : new Date();
  const id = event.data.email_id;
  switch (event.type) {
    case "email.sent":
      if (id) await applyDeliveryStatus(row.organizationId, "resend", id, "SENT", { at });
      break;
    case "email.delivered":
      if (id) await applyDeliveryStatus(row.organizationId, "resend", id, "DELIVERED", { at });
      break;
    case "email.opened":
      if (id) await applyDeliveryStatus(row.organizationId, "resend", id, "DELIVERED", { at, opened: true });
      break;
    case "email.clicked":
      if (id) await applyDeliveryStatus(row.organizationId, "resend", id, "DELIVERED", { at, clicked: true });
      break;
    case "email.bounced":
    case "email.complained": {
      if (id) await applyDeliveryStatus(row.organizationId, "resend", id, "FAILED", { at, error: event.type === "email.bounced" ? `Bounced: ${event.data.bounce?.message ?? ""}` : "Marked as spam" });
      for (const to of event.data.to ?? []) await suppressAddress(row.organizationId, "EMAIL", to, event.type === "email.bounced" ? "BOUNCED" : "COMPLAINED");
      break;
    }
    case "email.received":
      await receiveInboundMessage({
        organizationId: row.organizationId,
        channel: "EMAIL",
        from: extractAddress(event.data.from ?? ""),
        fromName: extractName(event.data.from ?? ""),
        to: event.data.to?.[0] ?? null,
        subject: event.data.subject ?? null,
        body: event.data.text ?? stripHtml(event.data.html ?? ""),
        bodyHtml: event.data.html ?? null,
        provider: "resend",
        providerMessageId: id ?? null,
        externalMessageId: event.data.message_id ?? null,
        receivedAt: at,
      });
      break;
    default:
      break;
  }
  await logIntegration(row.organizationId, { provider: "RESEND", direction: "INBOUND", event: event.type, status: "SUCCESS" });
  return { type: event.type };
}

// ───────────────────────────── Generic inbound email ─────────────────────────────

/**
 * Generic inbound-email webhook for SMTP setups (e.g. an email-routing service that POSTs JSON).
 * Body: { from, to, subject, text, html, messageId, inReplyTo }. Header X-Signature-256:
 * sha256=HMAC(inboundSecret, rawBody).
 */
export async function handleGenericInboundEmail(integrationId: string, rawBody: string, signature: string | null) {
  const { row, credentials } = await loadIntegration<SmtpCredentials>(integrationId, "SMTP");
  if (!credentials.inboundSecret) throw new ValidationError("Inbound email is not enabled for this integration.");
  const expected = `sha256=${hmacSha256Hex(credentials.inboundSecret, rawBody)}`;
  if (!signature || !safeEqual(signature, expected)) {
    await logIntegration(row.organizationId, { provider: "SMTP", direction: "INBOUND", event: "webhook.rejected", status: "ERROR", message: "Invalid signature" });
    throw new ValidationError("Invalid signature");
  }
  const mail = JSON.parse(rawBody) as { from?: string; to?: string; subject?: string; text?: string; html?: string; messageId?: string; inReplyTo?: string };
  if (!mail.from) throw new ValidationError("Missing sender.");
  const res = await receiveInboundMessage({
    organizationId: row.organizationId,
    channel: "EMAIL",
    from: extractAddress(mail.from),
    fromName: extractName(mail.from),
    to: mail.to ?? null,
    subject: mail.subject ?? null,
    body: mail.text ?? stripHtml(mail.html ?? ""),
    bodyHtml: mail.html ?? null,
    provider: "smtp-inbound",
    providerMessageId: mail.messageId ?? null,
    externalMessageId: mail.messageId ?? null,
    inReplyTo: mail.inReplyTo ?? null,
  });
  await logIntegration(row.organizationId, { provider: "SMTP", direction: "INBOUND", event: "email.received", status: "SUCCESS" });
  return res;
}

function extractAddress(from: string) {
  const m = from.match(/<([^>]+)>/);
  return (m?.[1] ?? from).trim();
}

function extractName(from: string) {
  const m = from.match(/^\s*"?([^"<]+?)"?\s*</);
  return m?.[1]?.trim() ?? null;
}

function stripHtml(html: string) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

import nodemailer, { type Transporter } from "nodemailer";
import { getConnectedCredentials, WHATSAPP_DEFAULT_API_VERSION, type SmtpCredentials } from "@/server/integrations/credentials";
import { IntegrationError } from "@/server/errors";

/**
 * Provider adapters. Each returns `{ mode: "live" }` with the provider id, or `{ mode: "sandbox" }`
 * when the organisation has no connected provider: nothing is transmitted and the message is
 * recorded with status SANDBOX ("Sandbox – not delivered").
 */
export type SendResult = { mode: "live"; provider: string; providerMessageId: string | null } | { mode: "sandbox"; provider: "sandbox" };

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  headers?: Record<string, string>;
  messageId?: string;
  inReplyTo?: string | null;
}

const smtpCache = new Map<string, { key: string; transport: Transporter }>();

function smtpTransport(integrationId: string, c: SmtpCredentials) {
  const key = JSON.stringify([c.host, c.port, c.secure, c.user, c.password]);
  const cached = smtpCache.get(integrationId);
  if (cached && cached.key === key) return cached.transport;
  const transport = nodemailer.createTransport({
    host: c.host,
    port: Number(c.port),
    secure: Boolean(c.secure),
    auth: c.user ? { user: c.user, pass: c.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  smtpCache.set(integrationId, { key, transport });
  return transport;
}

export async function emailProviderStatus(organizationId: string) {
  const resend = await getConnectedCredentials(organizationId, "RESEND");
  if (resend) return { mode: "live" as const, provider: "resend", from: resend.credentials.fromEmail };
  const smtp = await getConnectedCredentials(organizationId, "SMTP");
  if (smtp) return { mode: "live" as const, provider: "smtp", from: smtp.credentials.fromEmail };
  return { mode: "sandbox" as const, provider: "sandbox", from: null };
}

export async function sendEmail(organizationId: string, payload: EmailPayload): Promise<SendResult> {
  const resend = await getConnectedCredentials(organizationId, "RESEND");
  if (resend) {
    const c = resend.credentials;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: c.fromName ? `${c.fromName} <${c.fromEmail}>` : c.fromEmail,
        to: [payload.to],
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
        reply_to: payload.replyTo,
        headers: payload.headers,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (!res.ok) throw new IntegrationError(`Resend: ${body.message ?? res.statusText}`, res.status >= 500 || res.status === 429);
    return { mode: "live", provider: "resend", providerMessageId: body.id ?? null };
  }
  const smtp = await getConnectedCredentials(organizationId, "SMTP");
  if (smtp) {
    const c = smtp.credentials;
    try {
      const info = await smtpTransport(smtp.id, c).sendMail({
        from: c.fromName ? `"${c.fromName.replace(/"/g, "")}" <${c.fromEmail}>` : c.fromEmail,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
        replyTo: payload.replyTo,
        headers: payload.headers,
        messageId: payload.messageId,
        inReplyTo: payload.inReplyTo ?? undefined,
        references: payload.inReplyTo ?? undefined,
      });
      return { mode: "live", provider: "smtp", providerMessageId: info.messageId ?? null };
    } catch (error) {
      const err = error as Error & { responseCode?: number; code?: string };
      const permanent = err.responseCode !== undefined && err.responseCode >= 500 && err.responseCode < 600;
      throw new IntegrationError(`SMTP: ${err.message}`, !permanent);
    }
  }
  return { mode: "sandbox", provider: "sandbox" };
}

export async function verifySmtp(c: SmtpCredentials) {
  const transport = nodemailer.createTransport({
    host: c.host,
    port: Number(c.port),
    secure: Boolean(c.secure),
    auth: c.user ? { user: c.user, pass: c.password } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
  });
  await transport.verify();
}

// ───────────────────────────── WhatsApp Cloud API ─────────────────────────────

export type WhatsAppPayload =
  | { kind: "text"; to: string; body: string }
  | { kind: "template"; to: string; name: string; language: string; bodyParams: string[] };

export async function whatsappStatus(organizationId: string) {
  const wa = await getConnectedCredentials(organizationId, "WHATSAPP");
  return wa ? { mode: "live" as const, phoneNumberId: wa.credentials.phoneNumberId } : { mode: "sandbox" as const, phoneNumberId: null };
}

export async function sendWhatsApp(organizationId: string, payload: WhatsAppPayload): Promise<SendResult> {
  const wa = await getConnectedCredentials(organizationId, "WHATSAPP");
  if (!wa) return { mode: "sandbox", provider: "sandbox" };
  const c = wa.credentials;
  const version = c.apiVersion || WHATSAPP_DEFAULT_API_VERSION;
  const body =
    payload.kind === "text"
      ? { messaging_product: "whatsapp", recipient_type: "individual", to: payload.to, type: "text", text: { preview_url: false, body: payload.body } }
      : {
          messaging_product: "whatsapp",
          to: payload.to,
          type: "template",
          template: {
            name: payload.name,
            language: { code: payload.language },
            components: payload.bodyParams.length ? [{ type: "body", parameters: payload.bodyParams.map((text) => ({ type: "text", text })) }] : [],
          },
        };
  const res = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(c.phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
  if (!res.ok) {
    // 131047: re-engagement (outside 24h window); 131026: undeliverable; 130429/80007: rate limits.
    const code = json.error?.code;
    const retryable = res.status >= 500 || res.status === 429 || code === 130429 || code === 80007;
    throw new IntegrationError(`WhatsApp: ${json.error?.message ?? res.statusText}${code ? ` (code ${code})` : ""}`, retryable);
  }
  return { mode: "live", provider: "whatsapp", providerMessageId: json.messages?.[0]?.id ?? null };
}

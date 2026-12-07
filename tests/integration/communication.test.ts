import { describe, expect, it, beforeAll } from "vitest";
import { prisma } from "@/server/db";
import { encryptJson, hmacSha256Base64, hmacSha256Hex } from "@/server/security/crypto";
import { createLead } from "@/server/services/lead.service";
import { approveMessage, getConversation, receiveInboundMessage, sendFromInbox } from "@/server/services/inbox.service";
import { handleGenericInboundEmail, handleResendWebhook, handleWhatsAppWebhook, verifySvixSignature, verifyWhatsAppSubscription } from "@/server/integrations/webhooks-inbound";
import { unsubscribeByToken } from "@/server/services/unsubscribe.service";
import { unsubscribeUrl, queueMessage } from "@/server/messaging/outbound";
import { saveTemplate } from "@/server/services/template.service";
import { createOrgWithUsers } from "./factories";
import { drainQueues } from "./queue-helpers";

/**
 * Communication centre: verified webhooks (WhatsApp, Resend/Svix, generic inbound email),
 * inbound linking to records, delivery status updates, STOP/opt-out handling, AI approval and
 * WhatsApp template rules. No real provider is contacted: integrations used for webhook
 * verification are stored in ERROR state, so outbound sending stays in sandbox mode.
 */

let org: Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN" | "SALES_EXECUTIVE">>>;
let waIntegrationId: string;
let resendIntegrationId: string;
let smtpIntegrationId: string;
const APP_SECRET = "meta-app-secret";
const VERIFY = "verify-me";
const SVIX_SECRET = `whsec_${Buffer.from("resend-signing-key-123456").toString("base64")}`;
const INBOUND_SECRET = "whsec_inbound_test";

beforeAll(async () => {
  org = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
  const orgId = org.org.id;
  const wa = await prisma.integration.create({
    data: { organizationId: orgId, provider: "WHATSAPP", status: "ERROR", encryptedCredentials: encryptJson({ accessToken: "x", phoneNumberId: "123456", appSecret: APP_SECRET, verifyToken: VERIFY }) },
  });
  const rs = await prisma.integration.create({
    data: { organizationId: orgId, provider: "RESEND", status: "ERROR", encryptedCredentials: encryptJson({ apiKey: "re_x", fromEmail: "a@example.com", webhookSecret: SVIX_SECRET }) },
  });
  const smtp = await prisma.integration.create({
    data: { organizationId: orgId, provider: "SMTP", status: "ERROR", encryptedCredentials: encryptJson({ host: "smtp.example.com", port: 587, secure: false, fromEmail: "a@example.com", inboundSecret: INBOUND_SECRET }) },
  });
  waIntegrationId = wa.id;
  resendIntegrationId = rs.id;
  smtpIntegrationId = smtp.id;
});

function waPayload(from: string, text: string, id: string) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: "Ravi K" } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }],
  });
}

describe("WhatsApp Cloud API webhook", () => {
  it("answers the verification handshake only with the right token", async () => {
    const ok = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "12345" });
    expect(await verifyWhatsAppSubscription(waIntegrationId, ok)).toBe("12345");
    const bad = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "12345" });
    await expect(verifyWhatsAppSubscription(waIntegrationId, bad)).rejects.toThrow(/mismatch/);
  });

  it("rejects payloads with a missing or wrong X-Hub-Signature-256", async () => {
    const body = waPayload("919811122233", "hello", "wamid.REJECT");
    await expect(handleWhatsAppWebhook(waIntegrationId, body, null)).rejects.toThrow(/signature/i);
    await expect(handleWhatsAppWebhook(waIntegrationId, body, `sha256=${hmacSha256Hex("wrong", body)}`)).rejects.toThrow(/signature/i);
    expect(await prisma.message.count({ where: { providerMessageId: "wamid.REJECT" } })).toBe(0);
  });

  it("stores a signed inbound message, links it to the lead by phone and is idempotent", async () => {
    const { lead } = await createLead(org.users.ORG_ADMIN.ctx, { firstName: "Ravi", phone: "+91 98111 22233", whatsappOptIn: true });
    const body = waPayload("919811122233", "Is the AC still available?", "wamid.ONE");
    const sig = `sha256=${hmacSha256Hex(APP_SECRET, body)}`;
    expect(await handleWhatsAppWebhook(waIntegrationId, body, sig)).toEqual({ messages: 1, statuses: 0 });
    await handleWhatsAppWebhook(waIntegrationId, body, sig); // webhook retries must not duplicate
    const msgs = await prisma.message.findMany({ where: { providerMessageId: "wamid.ONE" }, include: { conversation: true } });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.direction).toBe("INBOUND");
    expect(msgs[0]!.conversation.leadId).toBe(lead.id);
    expect(msgs[0]!.conversation.unreadCount).toBeGreaterThan(0);
    const events = await prisma.domainEvent.count({ where: { organizationId: org.org.id, type: "whatsapp.received" } });
    expect(events).toBe(1);
  });

  it("applies delivery status updates to the matching outbound message without downgrading", async () => {
    const convo = await prisma.conversation.findFirstOrThrow({ where: { organizationId: org.org.id, channel: "WHATSAPP" } });
    const out = await prisma.message.create({
      data: { organizationId: org.org.id, conversationId: convo.id, channel: "WHATSAPP", direction: "OUTBOUND", status: "SENT", body: "Yes it is", provider: "whatsapp", providerMessageId: "wamid.OUT1", toAddress: "+919811122233" },
    });
    const status = (s: string) =>
      JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.OUT1", status: s, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
    for (const s of ["read", "delivered"]) {
      const b = status(s);
      await handleWhatsAppWebhook(waIntegrationId, b, `sha256=${hmacSha256Hex(APP_SECRET, b)}`);
    }
    const after = await prisma.message.findUniqueOrThrow({ where: { id: out.id } });
    expect(after.status).toBe("READ"); // "delivered" arriving late must not overwrite "read"
  });

  it("STOP opts the sender out and suppresses the number; START opts back in", async () => {
    const stop = waPayload("919811122233", "STOP", "wamid.STOP");
    await handleWhatsAppWebhook(waIntegrationId, stop, `sha256=${hmacSha256Hex(APP_SECRET, stop)}`);
    const lead = await prisma.lead.findFirstOrThrow({ where: { organizationId: org.org.id, phoneNormalized: "919811122233" } });
    expect(lead.whatsappOptIn).toBe(false);
    expect(await prisma.suppressionEntry.count({ where: { organizationId: org.org.id, channel: "WHATSAPP" } })).toBe(1);
    const start = waPayload("919811122233", "START", "wamid.START");
    await handleWhatsAppWebhook(waIntegrationId, start, `sha256=${hmacSha256Hex(APP_SECRET, start)}`);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).whatsappOptIn).toBe(true);
    expect(await prisma.suppressionEntry.count({ where: { organizationId: org.org.id, channel: "WHATSAPP" } })).toBe(0);
  });
});

describe("Resend (Svix) and generic inbound email webhooks", () => {
  function svixHeaders(body: string, ts = Math.floor(Date.now() / 1000)) {
    const id = `msg_${ts}`;
    const key = Buffer.from(SVIX_SECRET.slice(6), "base64");
    return { id, timestamp: String(ts), signature: `v1,${hmacSha256Base64(key, `${id}.${ts}.${body}`)}` };
  }

  it("verifies Svix signatures with timestamp tolerance", () => {
    const body = '{"type":"email.sent"}';
    expect(verifySvixSignature(SVIX_SECRET, svixHeaders(body), body)).toBe(true);
    expect(verifySvixSignature(SVIX_SECRET, svixHeaders(body), `${body} `)).toBe(false);
    expect(verifySvixSignature(SVIX_SECRET, svixHeaders(body, Math.floor(Date.now() / 1000) - 3600), body)).toBe(false);
    expect(verifySvixSignature(SVIX_SECRET, { id: null, timestamp: null, signature: null }, body)).toBe(false);
  });

  it("suppresses bounced addresses and records inbound replies", async () => {
    const bounced = JSON.stringify({ type: "email.bounced", created_at: new Date().toISOString(), data: { email_id: "re_1", to: ["Bounce@Example.com"], bounce: { message: "mailbox full" } } });
    await handleResendWebhook(resendIntegrationId, bounced, svixHeaders(bounced));
    const sup = await prisma.suppressionEntry.findFirst({ where: { organizationId: org.org.id, channel: "EMAIL" } });
    expect(sup?.value).toBe("bounce@example.com");
    expect(sup?.reason).toBe("BOUNCED");

    await expect(handleResendWebhook(resendIntegrationId, bounced, { id: "x", timestamp: String(Math.floor(Date.now() / 1000)), signature: "v1,bad" })).rejects.toThrow(/signature/i);

    const received = JSON.stringify({ type: "email.received", created_at: new Date().toISOString(), data: { email_id: "re_in_1", from: "Meera Iyer <meera@example.com>", to: ["sales@example.com"], subject: "Quote request", text: "Please send a quote" } });
    await handleResendWebhook(resendIntegrationId, received, svixHeaders(received));
    const inbound = await prisma.message.findFirstOrThrow({ where: { organizationId: org.org.id, providerMessageId: "re_in_1" } });
    expect(inbound.fromAddress).toBe("meera@example.com");
    expect(inbound.subject).toBe("Quote request");
  });

  it("requires the HMAC signature on the generic inbound email webhook", async () => {
    const body = JSON.stringify({ from: "Anil <anil@example.com>", subject: "Hello", text: "Hi there", messageId: "<m1@example.com>" });
    await expect(handleGenericInboundEmail(smtpIntegrationId, body, "sha256=00")).rejects.toThrow(/signature/i);
    await handleGenericInboundEmail(smtpIntegrationId, body, `sha256=${hmacSha256Hex(INBOUND_SECRET, body)}`);
    expect(await prisma.message.count({ where: { organizationId: org.org.id, providerMessageId: "<m1@example.com>" } })).toBe(1);
  });
});

describe("Sending from the inbox", () => {
  it("records sandbox sends honestly and holds AI-written messages for approval", async () => {
    const admin = org.users.ORG_ADMIN.ctx;
    const res = await receiveInboundMessage({ organizationId: org.org.id, channel: "EMAIL", from: "kiran@example.com", fromName: "Kiran", subject: "Pricing", body: "What is the price?", provider: "test", providerMessageId: "in-k-1" });
    const conversationId = (res as { conversationId: string }).conversationId;

    const human = await sendFromInbox(admin, { conversationId, subject: "Re: Pricing", body: "It is ₹45,000." });
    expect(human.status).toBe("QUEUED");
    await drainQueues({ only: ["messages"] });
    const delivered = await prisma.message.findUniqueOrThrow({ where: { id: human.id } });
    expect(delivered.status).toBe("SANDBOX"); // no provider connected: never shown as delivered

    const ai = await sendFromInbox(admin, { conversationId, subject: "Re: Pricing", body: "AI drafted reply", isAiGenerated: true });
    expect(ai.status).toBe("PENDING_APPROVAL");
    await drainQueues({ only: ["messages"] });
    expect((await prisma.message.findUniqueOrThrow({ where: { id: ai.id } })).status).toBe("PENDING_APPROVAL");
    await approveMessage(admin, ai.id, "Edited and approved reply");
    await drainQueues({ only: ["messages"] });
    const approved = await prisma.message.findUniqueOrThrow({ where: { id: ai.id } });
    expect(approved.status).toBe("SANDBOX");
    expect(approved.body).toBe("Edited and approved reply");
    expect(approved.approvedById).toBe(org.users.ORG_ADMIN.id);
  });

  it("limits sales executives to conversations they can see", async () => {
    const res = await receiveInboundMessage({ organizationId: org.org.id, channel: "EMAIL", from: "other@example.com", body: "Hi", provider: "test", providerMessageId: "in-o-1" });
    await expect(getConversation(org.users.SALES_EXECUTIVE.ctx, (res as { conversationId: string }).conversationId)).rejects.toThrow(/not found/i);
  });

  it("unsubscribe links opt the recipient out of marketing", async () => {
    const url = unsubscribeUrl(org.org.id, "EMAIL", "kiran@example.com");
    const token = decodeURIComponent(url.split("/").pop()!);
    await unsubscribeByToken(token);
    const sup = await prisma.suppressionEntry.findFirst({ where: { organizationId: org.org.id, channel: "EMAIL", value: "kiran@example.com" } });
    expect(sup?.reason).toBe("UNSUBSCRIBED");
    const blocked = await queueMessage(org.org.id, { channel: "EMAIL", to: "kiran@example.com", subject: "Offer", body: "Sale!", purpose: "marketing" } as never);
    expect(blocked.status).toBe("BLOCKED");
  });
});

describe("WhatsApp templates", () => {
  it("validates placeholders and their mapping", async () => {
    const admin = org.users.ORG_ADMIN.ctx;
    await expect(saveTemplate(admin, null, { name: "Bad gap", channel: "WHATSAPP", body: "Hi {{1}}, your order {{3}}", whatsappTemplateName: "bad_gap", whatsappLanguage: "en", variables: ["lead.firstName", "deal.title"] })).rejects.toThrow(/missing/);
    await expect(saveTemplate(admin, null, { name: "Unmapped", channel: "WHATSAPP", body: "Hi {{1}}", whatsappTemplateName: "unmapped", whatsappLanguage: "en", variables: [] })).rejects.toThrow(/Map all/);
    await expect(saveTemplate(admin, null, { name: "Bad tag", channel: "EMAIL", subject: "Hi", body: "Hello {{secret.value}}" })).rejects.toThrow(/Unknown merge tag/);
    const ok = await saveTemplate(admin, null, { name: "Order update", channel: "WHATSAPP", category: "UTILITY", body: "Hi {{1}}, your order for {{2}} is confirmed.", whatsappTemplateName: "order_update", whatsappLanguage: "en", whatsappStatus: "APPROVED", variables: ["lead.firstName", "organization.name"] });
    expect(ok.variables).toEqual(["lead.firstName", "organization.name"]);
  });

  it("blocks sending a template whose placeholders are not mapped (e.g. freshly synced)", async () => {
    const t = await prisma.messageTemplate.create({ data: { organizationId: org.org.id, name: "synced", channel: "WHATSAPP", body: "Hello {{1}}", whatsappTemplateName: "synced", whatsappLanguage: "en", whatsappStatus: "APPROVED", variables: [] } });
    const lead = await prisma.lead.findFirstOrThrow({ where: { organizationId: org.org.id, phoneNormalized: "919811122233" } });
    const msg = await queueMessage(org.org.id, { channel: "WHATSAPP", leadId: lead.id, body: "Hello", templateId: t.id, templateParams: [], purpose: "conversation" } as never);
    expect(msg.status).toBe("BLOCKED");
    expect(msg.error).toMatch(/not mapped/);
  });
});

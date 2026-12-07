import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { encryptJson } from "@/server/security/crypto";
import { createLead } from "@/server/services/lead.service";
import { receiveInboundMessage, sendFromInbox } from "@/server/services/inbox.service";
import { draftReply, naturalLanguageSearch, recordInsights, summarizeConversation } from "@/server/services/ai.service";
import { aiAvailability } from "@/server/ai/provider";
import { redactPII } from "@/server/ai/redact";
import { createOrgWithUsers } from "./factories";

/**
 * AI layer against local fake provider endpoints (no real AI provider is called). Verifies data
 * minimisation, structured output handling, usage logging, approval of AI-written messages and
 * the Anthropic request shape (model, refusal fallback, structured output).
 */

type Captured = { path: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> };

function fakeServer(reply: (req: Captured) => { status?: number; json: unknown }) {
  const requests: Captured[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const captured = { path: req.url ?? "", headers: req.headers, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} };
      requests.push(captured);
      const r = reply(captured);
      res.writeHead(r.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(r.json));
    });
  });
  return new Promise<{ url: string; requests: Captured[]; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => server.close(() => r())) });
    }),
  );
}

const chat = (content: string) => ({ json: { model: "local-model", choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 40 } } });

describe("AI provider layer", () => {
  let org: Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN">>>;
  let openai: Awaited<ReturnType<typeof fakeServer>>;
  let anthropic: Awaited<ReturnType<typeof fakeServer>>;
  let nextOpenAi: (req: Captured) => { status?: number; json: unknown } = () => chat("Hi Asha, thanks for writing. Our team will confirm the details shortly.");
  let nextAnthropic: (req: Captured) => { status?: number; json: unknown } = () => ({ json: {} });
  let conversationId: string;
  let leadId: string;

  beforeAll(async () => {
    process.env.ALLOW_PRIVATE_AI_BASE_URL = "true";
    openai = await fakeServer((r) => nextOpenAi(r));
    anthropic = await fakeServer((r) => nextAnthropic(r));
    process.env.ANTHROPIC_BASE_URL = anthropic.url;
    org = await createOrgWithUsers(["ORG_ADMIN"]);
    const { lead } = await createLead(org.users.ORG_ADMIN.ctx, { firstName: "Asha", lastName: "Rao", email: "asha.rao@example.com", phone: "+919876543210" });
    leadId = lead.id;
    const res = await receiveInboundMessage({
      organizationId: org.org.id,
      channel: "EMAIL",
      from: "asha.rao@example.com",
      subject: "AMC quote",
      body: "Hi, please call me on +91 98765 43210 or mail asha.rao@example.com about the AMC for 12 ACs. Our GSTIN is 27AAPFU0939F1ZV.",
      provider: "test",
      providerMessageId: "ai-in-1",
    });
    conversationId = (res as { conversationId: string }).conversationId;
  });

  afterAll(async () => {
    delete process.env.ANTHROPIC_BASE_URL;
    await openai.close();
    await anthropic.close();
  });

  it("is unavailable (and says so) until a provider is connected and enabled", async () => {
    expect((await aiAvailability(org.org.id)).enabled).toBe(false);
    await expect(draftReply(org.users.ORG_ADMIN.ctx, conversationId)).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });
  });

  it("drafts replies without sending contact details to the provider", async () => {
    await prisma.integration.create({
      data: {
        organizationId: org.org.id,
        provider: "OPENAI_COMPATIBLE",
        status: "CONNECTED",
        encryptedCredentials: encryptJson({ apiKey: "sk-local-test", model: "local-model", baseUrl: `${openai.url}/v1` }),
        config: { model: "local-model", baseUrl: `${openai.url}/v1` },
      },
    });
    await prisma.organization.update({ where: { id: org.org.id }, data: { aiEnabled: true, aiProvider: "OPENAI_COMPATIBLE" } });
    const { draft } = await draftReply(org.users.ORG_ADMIN.ctx, conversationId);
    expect(draft).toContain("Asha");
    const sent = openai.requests.at(-1)!;
    expect(sent.path).toBe("/v1/chat/completions");
    expect(sent.headers.authorization).toBe("Bearer sk-local-test");
    const payload = JSON.stringify(sent.body);
    expect(payload).not.toContain("asha.rao@example.com");
    expect(payload).not.toContain("98765 43210");
    expect(payload).not.toContain("27AAPFU0939F1ZV");
    expect(payload).toContain("[email]");
    expect(payload).toContain("[phone]");
    const usage = await prisma.aiInteraction.findFirstOrThrow({ where: { organizationId: org.org.id, feature: "inbox.draft" } });
    expect(usage).toMatchObject({ status: "SUCCESS", provider: "OPENAI_COMPATIBLE", inputTokens: 120, outputTokens: 40 });
  });

  it("holds a message sent from an AI draft until a person approves it", async () => {
    const msg = await sendFromInbox(org.users.ORG_ADMIN.ctx, { conversationId, subject: "Re: AMC quote", body: "Hi Asha, …", isAiGenerated: true });
    expect(msg.status).toBe("PENDING_APPROVAL");
    expect(msg.isAiGenerated).toBe(true);
  });

  it("parses structured summaries and rejects malformed output", async () => {
    nextOpenAi = () => chat(JSON.stringify({ summary: "Customer wants an AMC quote for 12 ACs.", sentiment: "positive", sentimentReason: "Polite and interested.", customerIntent: "Get an AMC quotation", suggestedNextStep: "Send the AMC quotation" }));
    const s = await summarizeConversation(org.users.ORG_ADMIN.ctx, conversationId);
    expect(s.sentiment).toBe("positive");
    expect(s.suggestedNextStep).toMatch(/quotation/);
    nextOpenAi = () => chat("Sorry, I cannot produce JSON");
    await expect(summarizeConversation(org.users.ORG_ADMIN.ctx, conversationId)).rejects.toThrow(/expected format/);
  });

  it("turns natural-language search into list filters scoped to the user", async () => {
    nextOpenAi = () =>
      chat(JSON.stringify({ entity: "leads", searchText: "", stage: "Qualified", source: "Website", tag: "", onlyMine: true, leadStatus: "ACTIVE", dealStatus: "ALL", lifecycle: "ANY", taskView: "all", minScore: 70, createdWithinDays: 30, closingWithinDays: 0, sort: "highest_score", explanation: "Hot qualified website leads you own from the last 30 days" }));
    const res = await naturalLanguageSearch(org.users.ORG_ADMIN.ctx, { query: "my hot qualified leads from the website this month" });
    const stage = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: org.org.id, name: "Qualified" } });
    const url = new URL(res.href, "http://x");
    expect(url.pathname).toBe("/leads");
    expect(url.searchParams.get("stageId")).toBe(stage.id);
    expect(url.searchParams.get("ownerId")).toBe(org.users.ORG_ADMIN.id);
    expect(url.searchParams.get("scoreMin")).toBe("70");
    expect(url.searchParams.get("sort")).toBe("score");
  });

  it("calls Claude through the Anthropic SDK with the refusal fallback and structured output", async () => {
    await prisma.integration.create({
      data: { organizationId: org.org.id, provider: "ANTHROPIC", status: "CONNECTED", encryptedCredentials: encryptJson({ apiKey: "sk-ant-test", model: "claude-opus-5-5" }), config: { model: "claude-opus-5-5", effort: "medium" } },
    });
    await prisma.organization.update({ where: { id: org.org.id }, data: { aiProvider: "ANTHROPIC" } });
    nextAnthropic = () => ({
      json: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: JSON.stringify({ summary: "New lead from the website.", priority: "high", priorityReason: "Recent enquiry with clear intent.", nextSteps: ["Call today", "Send AMC options"], risks: [], followUpInDays: 0 }) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 300, output_tokens: 90 },
      },
    });
    const insight = await recordInsights(org.users.ORG_ADMIN.ctx, "lead", leadId);
    expect(insight.priority).toBe("high");
    expect(insight.nextSteps).toEqual(["Call today", "Send AMC options"]);
    const sent = anthropic.requests.at(-1)!;
    expect(sent.path).toBe("/v1/messages");
    // SDK 1.x authenticates with a bearer header (older majors used x-api-key).
    expect(String(sent.headers.authorization ?? sent.headers["x-api-key"])).toContain("sk-ant-test");
    expect(String(sent.headers["anthropic-beta"])).toContain("server-side-fallback-2026-07-01");
    expect(sent.body).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", output_config: { effort: "medium", format: { type: "json_schema" } } });
    expect(JSON.stringify(sent.body)).not.toContain("asha.rao@example.com");
  });

  it("reports a refusal instead of returning partial output", async () => {
    nextAnthropic = () => ({ json: { id: "msg_r", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: "refusal", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    await expect(draftReply(org.users.ORG_ADMIN.ctx, conversationId)).rejects.toThrow(/declined/);
    const last = await prisma.aiInteraction.findFirstOrThrow({ where: { organizationId: org.org.id }, orderBy: { createdAt: "desc" } });
    expect(last.status).toBe("REFUSED");
  });
});

describe("redaction", () => {
  it("removes direct identifiers but keeps dates and amounts", () => {
    const out = redactPII("Mail a.b@x.co or call +91 98765-43210 by 2026-12-07 for ₹1,50,000; card 4111 1111 1111 1111; PAN ABCDE1234F; https://x.com/reset?token=abc");
    expect(out).toBe("Mail [email] or call [phone] by 2026-12-07 for ₹1,50,000; card [card number]; PAN [pan]; https://x.com/reset");
  });
});

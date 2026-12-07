import { describe, expect, it, beforeAll } from "vitest";
import { prisma } from "@/server/db";
import { encryptJson } from "@/server/security/crypto";
import { hashPassword } from "@/server/security/password";
import { createLead } from "@/server/services/lead.service";
import { createApiKey, disconnectIntegration, getIntegrationCenter, revokeApiKey, saveAiSettings, saveIntegration } from "@/server/services/integration.service";
import { deleteOrganization, eraseDataSubject, exportOrganizationStream, findDataSubject } from "@/server/services/data.service";
import { receiveInboundMessage } from "@/server/services/inbox.service";
import { GET as listLeadsRoute, POST as createLeadRoute } from "@/app/api/v1/leads/route";
import { GET as getLeadRoute, PATCH as patchLeadRoute } from "@/app/api/v1/leads/[id]/route";
import { GET as listDealsRoute } from "@/app/api/v1/deals/route";
import { POST as notesRoute } from "@/app/api/v1/notes/route";
import { createOrgWithUsers } from "./factories";

const req = (url: string, key: string | null, init: RequestInit = {}) =>
  new Request(`http://localhost:3999${url}`, { ...init, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json", ...(init.headers as Record<string, string>) } });
const noParams = { params: Promise.resolve({}) };
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

describe("REST API v1", () => {
  let a: Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN">>>;
  let b: Awaited<ReturnType<typeof createOrgWithUsers<"ORG_ADMIN">>>;
  let key: string;
  let readOnlyKey: string;
  let otherOrgLeadId: string;

  beforeAll(async () => {
    a = await createOrgWithUsers(["ORG_ADMIN"]);
    b = await createOrgWithUsers(["ORG_ADMIN"]);
    key = (await createApiKey(a.users.ORG_ADMIN.ctx, { name: "Website", scopes: ["leads:read", "leads:write", "activities:write"], expiresInDays: 30 })).key;
    readOnlyKey = (await createApiKey(a.users.ORG_ADMIN.ctx, { name: "Reporting", scopes: ["leads:read"], expiresInDays: 0 })).key;
    otherOrgLeadId = (await createLead(b.users.ORG_ADMIN.ctx, { firstName: "Other", email: "other-org@example.com" })).lead.id;
  });

  it("stores only a hash of the key", async () => {
    const row = await prisma.apiKey.findFirstOrThrow({ where: { organizationId: a.org.id, name: "Website" } });
    expect(row.keyHash).not.toContain(key);
    expect(key.startsWith(row.prefix)).toBe(true);
  });

  it("rejects missing, unknown and malformed keys", async () => {
    expect((await listLeadsRoute(req("/api/v1/leads", null), noParams)).status).toBe(401);
    expect((await listLeadsRoute(req("/api/v1/leads", "crm_nope_nope"), noParams)).status).toBe(401);
  });

  it("creates, reads and updates leads through the normal services", async () => {
    const created = await createLeadRoute(req("/api/v1/leads", key, { method: "POST", body: JSON.stringify({ firstName: "Nisha", lastName: "Verma", email: "nisha@example.com", phone: "+919800011122" }) }), noParams);
    expect(created.status).toBe(201);
    const body = (await created.json()) as { data: { id: string; stage: { name: string }; owner: unknown } };
    expect(body.data.stage.name).toBeTruthy();
    // lead.created event recorded → automations and assignment run as in the app
    expect(await prisma.domainEvent.count({ where: { organizationId: a.org.id, type: "lead.created", entityId: body.data.id } })).toBe(1);

    const list = await listLeadsRoute(req("/api/v1/leads?q=Nisha", key), noParams);
    const listBody = (await list.json()) as { data: { id: string }[]; meta: { total: number } };
    expect(list.headers.get("X-RateLimit-Limit")).toBeTruthy();
    expect(listBody.data.map((l) => l.id)).toContain(body.data.id);

    const stage = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: a.org.id, name: "Qualified" } });
    const patched = await patchLeadRoute(req(`/api/v1/leads/${body.data.id}`, key, { method: "PATCH", body: JSON.stringify({ jobTitle: "Founder", stageId: stage.id }) }), idParams(body.data.id));
    expect(patched.status).toBe(200);
    const p = (await patched.json()) as { data: { jobTitle: string; stage: { id: string } } };
    expect(p.data.jobTitle).toBe("Founder");
    expect(p.data.stage.id).toBe(stage.id);

    const note = await notesRoute(req("/api/v1/notes", key, { method: "POST", body: JSON.stringify({ leadId: body.data.id, type: "CALL", body: "Discussed requirements" }) }), noParams);
    expect(note.status).toBe(201);
  });

  it("returns field errors as 422 and enforces scopes with 403", async () => {
    const bad = await createLeadRoute(req("/api/v1/leads", key, { method: "POST", body: JSON.stringify({ email: "not-an-email" }) }), noParams);
    expect(bad.status).toBe(422);
    const err = (await bad.json()) as { error: { fields: Record<string, string[]> } };
    expect(err.error.fields.firstName?.[0]).toMatch(/required/i);
    expect((await listDealsRoute(req("/api/v1/deals", key), noParams)).status).toBe(403);
    expect((await createLeadRoute(req("/api/v1/leads", readOnlyKey, { method: "POST", body: JSON.stringify({ firstName: "X" }) }), noParams)).status).toBe(403);
    expect((await createLeadRoute(req("/api/v1/leads", key, { method: "POST", body: "{not json" }), noParams)).status).toBe(400);
  });

  it("never exposes another organisation's records", async () => {
    const res = await getLeadRoute(req(`/api/v1/leads/${otherOrgLeadId}`, key), idParams(otherOrgLeadId));
    expect(res.status).toBe(404);
    const list = (await (await listLeadsRoute(req("/api/v1/leads?q=other-org", key), noParams)).json()) as { meta: { total: number } };
    expect(list.meta.total).toBe(0);
  });

  it("stops accepting a key as soon as it is revoked", async () => {
    const row = await prisma.apiKey.findFirstOrThrow({ where: { organizationId: a.org.id, name: "Reporting" } });
    await revokeApiKey(a.users.ORG_ADMIN.ctx, row.id);
    expect((await listLeadsRoute(req("/api/v1/leads", readOnlyKey), noParams)).status).toBe(401);
  });
});

describe("Integration Center", () => {
  it("refuses SMTP hosts on private networks and never returns secrets", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER"]);
    const admin = users.ORG_ADMIN.ctx;
    await expect(saveIntegration(admin, "SMTP", { host: "127.0.0.1", port: 587, fromEmail: "a@example.com" })).rejects.toThrow(/private or reserved/);
    await expect(saveIntegration(admin, "SMTP", { host: "smtp.example.com", port: 6379, fromEmail: "a@example.com" })).rejects.toThrow(/standard SMTP port/);
    await expect(saveIntegration(users.SALES_MANAGER.ctx, "RESEND", { apiKey: "re_x", fromEmail: "a@example.com" })).rejects.toThrow(/permission/i);

    // Store credentials directly (a live test would contact the provider) and read them back masked.
    await prisma.integration.create({ data: { organizationId: admin.organizationId, provider: "RESEND", status: "ERROR", encryptedCredentials: encryptJson({ apiKey: "re_supersecretvalue1234", fromEmail: "a@example.com" }), config: { fromEmail: "a@example.com" } } });
    const center = await getIntegrationCenter(admin);
    expect(center.integrations.RESEND.secrets.apiKey).toBe("••••1234");
    expect(JSON.stringify(center)).not.toContain("supersecretvalue");

    // AI cannot be enabled before a provider is connected.
    await expect(saveAiSettings(admin, { enabled: true, provider: "ANTHROPIC", requireApproval: true })).rejects.toThrow(/Connect and test/);

    await disconnectIntegration(admin, "RESEND");
    const row = await prisma.integration.findFirstOrThrow({ where: { organizationId: admin.organizationId, provider: "RESEND" } });
    expect(row.encryptedCredentials).toBeNull();
    expect(row.status).toBe("NOT_CONFIGURED");
  });
});

describe("Data & privacy", () => {
  it("exports all business data without secrets", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    await createLead(users.ORG_ADMIN.ctx, { firstName: "Export", email: "export@example.com" });
    await prisma.integration.create({ data: { organizationId: org.id, provider: "WHATSAPP", status: "ERROR", encryptedCredentials: encryptJson({ accessToken: "EAAG-secret-token", appSecret: "app-secret-value", phoneNumberId: "1", verifyToken: "v" }) } });
    const { key } = await createApiKey(users.ORG_ADMIN.ctx, { name: "Export key", scopes: ["leads:read"] });
    const text = await new Response(await exportOrganizationStream(users.ORG_ADMIN.ctx)).text();
    const data = JSON.parse(text) as Record<string, unknown[]>;
    expect((data.leads as { email: string }[]).map((l) => l.email)).toContain("export@example.com");
    expect(data.integrations).toHaveLength(1);
    for (const secret of ["EAAG-secret-token", "app-secret-value", key, "encryptedCredentials", "keyHash", "passwordHash"]) expect(text).not.toContain(secret);
  });

  it("erases a person's records but keeps the suppression entry", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const ctx = users.ORG_ADMIN.ctx;
    const { lead } = await createLead(ctx, { firstName: "Erase", lastName: "Me", email: "erase.me@example.com", phone: "+919877700011" });
    await receiveInboundMessage({ organizationId: org.id, channel: "EMAIL", from: "erase.me@example.com", body: "Please delete my data", provider: "test", providerMessageId: "erase-1" });
    await prisma.suppressionEntry.create({ data: { organizationId: org.id, channel: "EMAIL", value: "erase.me@example.com", reason: "UNSUBSCRIBED" } });
    await prisma.formSubmission.create({ data: { organizationId: org.id, formId: (await prisma.form.create({ data: { organizationId: org.id, name: "f", slug: `f-${org.id}`, fields: [] } })).id, leadId: lead.id, data: { email: "erase.me@example.com" }, status: "ACCEPTED" } });

    const found = await findDataSubject(ctx, { identifier: "Erase.Me@example.com" });
    expect(found.leads).toHaveLength(1);
    const res = await eraseDataSubject(ctx, { identifier: "erase.me@example.com" });
    expect(res.leads).toBe(1);
    expect(res.conversations).toBe(1);
    expect(res.formSubmissions).toBe(1);
    expect(await prisma.lead.count({ where: { id: lead.id } })).toBe(0);
    expect(await prisma.message.count({ where: { organizationId: org.id, providerMessageId: "erase-1" } })).toBe(0);
    expect(await prisma.suppressionEntry.count({ where: { organizationId: org.id } })).toBe(1);
    const auditRow = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: org.id, action: "data.subject_erased" } });
    expect(JSON.stringify(auditRow)).not.toContain("erase.me@example.com");
  });

  it("deletes an organisation (including deals and leads) only with the right name and password", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const ctx = users.ORG_ADMIN.ctx;
    await prisma.user.update({ where: { id: users.ORG_ADMIN.id }, data: { passwordHash: await hashPassword("Correct-Horse-42") } });
    await createLead(ctx, { firstName: "Gone" });
    const pipeline = await prisma.pipeline.findFirstOrThrow({ where: { organizationId: org.id }, include: { stages: true } });
    await prisma.deal.create({ data: { organizationId: org.id, title: "Deal", value: 1000, pipelineId: pipeline.id, stageId: pipeline.stages[0]!.id } });
    await expect(deleteOrganization(ctx, { confirmName: "wrong", password: "Correct-Horse-42" })).rejects.toThrow(/exactly/);
    await expect(deleteOrganization(ctx, { confirmName: org.name, password: "nope" })).rejects.toThrow(/Incorrect password/);
    await deleteOrganization(ctx, { confirmName: org.name, password: "Correct-Horse-42" });
    expect(await prisma.organization.count({ where: { id: org.id } })).toBe(0);
    expect(await prisma.lead.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await prisma.deal.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "organization.deleted", entityId: org.id } })).toBe(1);
  });
});

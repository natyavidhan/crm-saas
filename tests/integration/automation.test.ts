import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createWorkflow, publishWorkflow, saveDraft, testWorkflow, runWorkflowNow } from "@/server/services/workflow.service";
import { changeLeadStage, createLead } from "@/server/services/lead.service";
import { processDomainEvent, retryExecution } from "@/server/automation/engine";
import { processOverdueTasks, runScheduledWorkflow, sweepStalledExecutions, sweepStalledMessages } from "@/server/automation/maintenance";
import { getQueue, jobId } from "@/server/queue/queues";
import { createIncomingWebhook, receiveIncomingWebhook } from "@/server/services/webhook.service";
import { queueMessage, suppressAddress } from "@/server/messaging/outbound";
import { hmacSha256Hex } from "@/server/security/crypto";
import { ValidationError } from "@/server/errors";
import type { WorkflowDefinition } from "@/server/automation/graph";
import { createOrgWithUsers } from "./factories";
import { clearQueues, delayedJobs, drainQueues } from "./queue-helpers";

async function publish(ctx: Parameters<typeof publishWorkflow>[0], name: string, definition: WorkflowDefinition, extra: Partial<{ maxRunsPerEntityPerHour: number }> = {}) {
  const wf = await createWorkflow(ctx, { name });
  await saveDraft(ctx, wf.id, { definition });
  if (extra.maxRunsPerEntityPerHour) await prisma.workflow.update({ where: { id: wf.id }, data: { maxRunsPerEntityPerHour: extra.maxRunsPerEntityPerHour } });
  await publishWorkflow(ctx, wf.id, { activate: true });
  return wf;
}

const pos = { x: 0, y: 0 };

beforeEach(async () => {
  await clearQueues();
});

describe("automation engine", () => {
  it("converts a lead into a customer when it moves to Won (template)", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const admin = users.ORG_ADMIN.ctx;
    const wf = await createWorkflow(admin, { name: "Convert won", template: "won-lead-convert" });
    await publishWorkflow(admin, wf.id, { activate: true });

    const { lead } = await createLead(admin, { firstName: "Ravi", email: "ravi@example.com", estimatedValue: 75000, ownerId: users.SALES_EXECUTIVE.id });
    await drainQueues();
    const won = await prisma.leadStage.findFirstOrThrow({ where: { organizationId: org.id, type: "WON" } });
    await changeLeadStage(users.SALES_EXECUTIVE.ctx, lead.id, won.id);
    const res = await drainQueues();
    expect(res.errors).toEqual([]);

    const exec = await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: wf.id }, include: { steps: true } });
    expect(exec.status).toBe("COMPLETED");
    expect(exec.steps.map((s) => s.kind).sort()).toEqual(["condition", "convert_lead", "lead.stage_changed", "notify_user"]);
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { convertedContact: true, convertedDeal: true } });
    expect(updated.status).toBe("CONVERTED");
    expect(updated.convertedContact?.lifecycleStage).toBe("CUSTOMER");
    expect(Number(updated.convertedDeal?.value)).toBe(75000);
    expect(await prisma.notification.count({ where: { userId: users.SALES_EXECUTIVE.id, type: "automation" } })).toBe(1);
  });

  it("sends a sandboxed welcome email, waits, then nudges the owner", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const admin = users.ORG_ADMIN.ctx;
    const wf = await createWorkflow(admin, { name: "Welcome", template: "welcome-lead" });
    await publishWorkflow(admin, wf.id, { activate: true });
    const { lead } = await createLead(admin, { firstName: "Meera", email: "meera@example.com", ownerId: users.SALES_EXECUTIVE.id });
    const first = await drainQueues();
    expect(first.errors).toEqual([]);

    const message = await prisma.message.findFirstOrThrow({ where: { conversation: { leadId: lead.id } } });
    expect(message.status).toBe("SANDBOX"); // no provider configured → never reported as delivered
    expect(message.subject).toContain("Meera");
    const task = await prisma.task.findFirstOrThrow({ where: { leadId: lead.id, type: "FOLLOW_UP" } });
    expect(task.assigneeId).toBe(users.SALES_EXECUTIVE.id);
    const exec = await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: wf.id } });
    expect(exec.status).toBe("WAITING");
    expect(exec.nextResumeAt!.getTime()).toBeGreaterThan(Date.now() + 47 * 3600_000);
    expect(await delayedJobs("workflows")).toHaveLength(1);

    const second = await drainQueues({ promoteDelayed: true });
    expect(second.errors).toEqual([]);
    const done = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: exec.id }, include: { steps: true } });
    expect(done.status).toBe("COMPLETED");
    expect(done.steps.find((s) => s.nodeKey === "nudge")?.status).toBe("COMPLETED");
  });

  it("resumes a waiting execution whose delayed job was lost (e.g. Redis restored from an older state)", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    const admin = users.ORG_ADMIN.ctx;
    const wf = await createWorkflow(admin, { name: "Welcome (lost job)", template: "welcome-lead" });
    await publishWorkflow(admin, wf.id, { activate: true });
    await createLead(admin, { firstName: "Kavya", email: "kavya@example.com", ownerId: users.SALES_EXECUTIVE.id });
    expect((await drainQueues()).errors).toEqual([]);
    const exec = await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: wf.id } });
    expect(exec.status).toBe("WAITING");

    // Simulate the delayed job disappearing and the resume time having passed.
    for (const job of await delayedJobs("workflows")) if ((job.data as { executionId?: string }).executionId === exec.id) await job.remove();
    await prisma.workflowExecution.update({ where: { id: exec.id }, data: { nextResumeAt: new Date(Date.now() - 10 * 60_000) } });
    expect(await sweepStalledExecutions()).toMatchObject({ requeued: 1 });
    expect(await sweepStalledExecutions()).toMatchObject({ requeued: 0 }); // idempotent: job already queued

    expect((await drainQueues()).errors).toEqual([]);
    const done = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: exec.id }, include: { steps: true } });
    expect(done.status).toBe("COMPLETED");
    expect(done.steps.filter((s) => s.nodeKey === "replied")).toHaveLength(1);
  });

  it("re-queues an outbound message whose job was lost, without sending it twice", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const { lead } = await createLead(admin, { firstName: "Isha", email: "isha@example.com" });
    const msg = await queueMessage(admin.organizationId, { channel: "EMAIL", leadId: lead.id, subject: "Hello", body: "Hi Isha", purpose: "transactional" });
    expect(msg.status).toBe("QUEUED");
    await (await getQueue("messages").getJob(jobId("msg", msg.id, 0)))?.remove();
    await prisma.message.update({ where: { id: msg.id }, data: { queuedAt: new Date(Date.now() - 20 * 60_000) } });
    const swept = await sweepStalledMessages();
    expect(swept.requeued).toBeGreaterThanOrEqual(1);
    expect((await drainQueues({ only: ["messages"] })).errors).toEqual([]);
    expect((await prisma.message.findUniqueOrThrow({ where: { id: msg.id } })).status).toBe("SANDBOX");
    await prisma.message.update({ where: { id: msg.id }, data: { queuedAt: new Date(Date.now() - 20 * 60_000) } });
    await sweepStalledMessages(); // delivered messages are not picked up again
    expect(await prisma.message.count({ where: { id: msg.id, status: "SANDBOX" } })).toBe(1);
  });

  it("never runs twice for the same event and replays completed steps without side effects", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const def: WorkflowDefinition = {
      nodes: [
        { key: "t", type: "TRIGGER", kind: "lead.created", config: {}, position: pos },
        { key: "task", type: "ACTION", kind: "create_task", config: { title: "Call {{lead.firstName}}", taskType: "CALL", dueAmount: 1, dueUnit: "hours", assignTo: "owner" }, position: pos },
      ],
      edges: [{ key: "e", source: "t", target: "task" }],
    };
    const wf = await publish(admin, "Call new leads", def);
    const { lead } = await createLead(admin, { firstName: "Dup", ownerId: users.ORG_ADMIN.id });
    const event = await prisma.domainEvent.findFirstOrThrow({ where: { type: "lead.created", entityId: lead.id } });
    await drainQueues();
    // Duplicate delivery of the same event (e.g. sweeper + original job).
    await prisma.domainEvent.update({ where: { id: event.id }, data: { processedAt: null } });
    await processDomainEvent(event.id);
    await drainQueues();
    expect(await prisma.workflowExecution.count({ where: { workflowId: wf.id } })).toBe(1);
    expect(await prisma.task.count({ where: { leadId: lead.id, title: "Call Dup" } })).toBe(1);
  });

  it("stops ping-pong loops between workflows (cycle protection)", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const stages = await prisma.leadStage.findMany({ where: { organizationId: org.id }, orderBy: { position: "asc" } });
    const [a, b] = [stages[1]!, stages[2]!];
    const flip = (from: string, to: string): WorkflowDefinition => ({
      nodes: [
        { key: "t", type: "TRIGGER", kind: "lead.stage_changed", config: { toStageId: from }, position: pos },
        { key: "move", type: "ACTION", kind: "update_lead_stage", config: { stageId: to }, position: pos },
      ],
      edges: [{ key: "e", source: "t", target: "move" }],
    });
    await publish(admin, "A→B", flip(a.id, b.id), { maxRunsPerEntityPerHour: 50 });
    await publish(admin, "B→A", flip(b.id, a.id), { maxRunsPerEntityPerHour: 50 });
    const { lead } = await createLead(admin, { firstName: "Loop", ownerId: null });
    await changeLeadStage(admin, lead.id, a.id);
    await drainQueues({ maxRounds: 60 });
    const execs = await prisma.workflowExecution.findMany({ where: { organizationId: org.id }, orderBy: { createdAt: "asc" } });
    expect(execs.length).toBeLessThanOrEqual(8);
    expect(execs.some((e) => e.status === "SKIPPED" && /depth/.test(e.error ?? ""))).toBe(true);
  });

  it("throttles repeated runs for the same record", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const def: WorkflowDefinition = {
      nodes: [
        { key: "t", type: "TRIGGER", kind: "lead.stage_changed", config: {}, position: pos },
        { key: "n", type: "ACTION", kind: "add_tag", config: { tagId: "placeholder" }, position: pos },
      ],
      edges: [{ key: "e", source: "t", target: "n" }],
    };
    const tag = await prisma.tag.create({ data: { organizationId: org.id, name: "Moved" } });
    def.nodes[1]!.config = { tagId: tag.id };
    const wf = await publish(admin, "Tag moves", def, { maxRunsPerEntityPerHour: 1 });
    const stages = await prisma.leadStage.findMany({ where: { organizationId: org.id }, orderBy: { position: "asc" } });
    const { lead } = await createLead(admin, { firstName: "Busy", ownerId: null });
    await changeLeadStage(admin, lead.id, stages[1]!.id);
    await changeLeadStage(admin, lead.id, stages[2]!.id);
    await drainQueues();
    const execs = await prisma.workflowExecution.findMany({ where: { workflowId: wf.id }, orderBy: { createdAt: "asc" } });
    expect(execs.map((e) => e.status)).toEqual(["COMPLETED", "SKIPPED"]);
  });

  describe("webhooks and retries", () => {
    let server: http.Server;
    let url = "";
    let fail = true;
    const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
    beforeAll(async () => {
      server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          received.push({ headers: req.headers, body });
          res.writeHead(fail ? 500 : 200).end(fail ? "nope" : "ok");
        });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    });
    afterAll(() => server.close());

    it("marks a failing webhook step FAILED and succeeds on manual retry, with an HMAC signature", async () => {
      const { users } = await createOrgWithUsers(["ORG_ADMIN"]);
      const admin = users.ORG_ADMIN.ctx;
      const def: WorkflowDefinition = {
        nodes: [
          { key: "t", type: "TRIGGER", kind: "lead.created", config: {}, position: pos },
          { key: "w", type: "ACTION", kind: "send_webhook", config: { url, secret: "s3cret" }, position: pos },
        ],
        edges: [{ key: "e", source: "t", target: "w" }],
      };
      const wf = await publish(admin, "Webhook", def);
      await createLead(admin, { firstName: "Hook", email: "hook@example.com", ownerId: null });
      const run1 = await drainQueues();
      expect(run1.errors.some((e) => /HTTP 500/.test(e.error))).toBe(true);
      const exec = await prisma.workflowExecution.findFirstOrThrow({ where: { workflowId: wf.id } });
      expect(exec.status).toBe("FAILED");

      fail = false;
      await retryExecution(exec.organizationId, exec.id);
      const run2 = await drainQueues();
      expect(run2.errors).toEqual([]);
      expect((await prisma.workflowExecution.findUniqueOrThrow({ where: { id: exec.id } })).status).toBe("COMPLETED");
      const last = received.at(-1)!;
      const expected = `sha256=${hmacSha256Hex("s3cret", `${last.headers["x-crm-timestamp"]}.${last.body}`)}`;
      expect(last.headers["x-crm-signature"]).toBe(expected);
      expect(JSON.parse(last.body).entity.data.firstName).toBe("Hook");
    });

    it("verifies incoming webhook signatures and triggers workflows from the payload", async () => {
      const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
      const admin = users.ORG_ADMIN.ctx;
      const hook = await createIncomingWebhook(admin, "Website", true);
      const def: WorkflowDefinition = {
        nodes: [
          { key: "t", type: "TRIGGER", kind: "webhook.received", config: { incomingWebhookId: hook.id }, position: pos },
          { key: "l", type: "ACTION", kind: "create_lead", config: { firstName: "{{trigger.body.name}}", email: "{{trigger.body.email}}" }, position: pos },
        ],
        edges: [{ key: "e", source: "t", target: "l" }],
      };
      await publish(admin, "Inbound leads", def);
      const token = hook.url.split("/").pop()!;
      const body = JSON.stringify({ name: "Kiran", email: "kiran@example.com" });
      await expect(receiveIncomingWebhook(token, body, "sha256=bad", "application/json")).rejects.toBeInstanceOf(ValidationError);
      await receiveIncomingWebhook(token, body, `sha256=${hmacSha256Hex(hook.secret!, body)}`, "application/json");
      const res = await drainQueues();
      expect(res.errors).toEqual([]);
      expect(await prisma.lead.findFirst({ where: { organizationId: org.id, emailNormalized: "kiran@example.com" } })).not.toBeNull();
    });
  });

  it("dry-runs a draft without side effects and runs it live on demand", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const wf = await createWorkflow(admin, { name: "Welcome dry", template: "welcome-lead" });
    const { lead } = await createLead(admin, { firstName: "Dry", email: "dry@example.com", ownerId: users.ORG_ADMIN.id });
    await clearQueues();
    const res = await testWorkflow(admin, wf.id, { entityType: "lead", entityId: lead.id });
    expect(res.ok).toBe(true);
    expect(res.steps.map((s) => s.nodeKey)).toEqual(["trigger", "has_email", "welcome", "follow_up", "wait", "replied", "nudge"]);
    expect(res.steps.find((s) => s.nodeKey === "welcome")!.output).toMatchObject({ wouldSend: "email" });
    expect(await prisma.message.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await prisma.task.count({ where: { organizationId: org.id } })).toBe(0);

    await publishWorkflow(admin, wf.id, { activate: false });
    const run = await runWorkflowNow(admin, wf.id, { entityType: "lead", entityId: lead.id });
    expect(run.executionId).toBeTruthy();
    await drainQueues();
    expect(await prisma.message.count({ where: { organizationId: org.id } })).toBe(1);
  });

  it("refuses to publish invalid graphs", async () => {
    const { users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const wf = await createWorkflow(admin, { name: "Broken" });
    await saveDraft(admin, wf.id, { definition: { nodes: [{ key: "t", type: "TRIGGER", kind: "lead.created", config: {}, position: pos }], edges: [] } });
    await expect(publishWorkflow(admin, wf.id, {})).rejects.toThrow(/at least one step/);
  });

  it("runs scheduled workflows for matching records and escalates overdue follow-ups", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_MANAGER"]);
    const admin = users.ORG_ADMIN.ctx;
    const tag = await prisma.tag.create({ data: { organizationId: org.id, name: "Weekly" } });
    const scheduled = await publish(admin, "Weekly tag", {
      nodes: [
        { key: "t", type: "TRIGGER", kind: "schedule", config: { mode: "cron", cron: "0 9 * * 1", target: "lead", filter: { match: "all", conditions: [{ field: "lead.city", operator: "equals", value: "Pune" }] } }, position: pos },
        { key: "a", type: "ACTION", kind: "add_tag", config: { tagId: tag.id }, position: pos },
      ],
      edges: [{ key: "e", source: "t", target: "a" }],
    });
    await createLead(admin, { firstName: "P1", city: "Pune", ownerId: null });
    await createLead(admin, { firstName: "M1", city: "Mumbai", ownerId: null });
    await clearQueues();
    const res = await runScheduledWorkflow(scheduled.id, Date.now());
    expect(res.started).toBe(1);
    await drainQueues();
    expect(await prisma.leadTag.count({ where: { tagId: tag.id } })).toBe(1);

    const esc = await createWorkflow(admin, { name: "Escalate", template: "overdue-escalation" });
    await publishWorkflow(admin, esc.id, { activate: true });
    await prisma.task.create({ data: { organizationId: org.id, title: "Overdue call", type: "FOLLOW_UP", dueAt: new Date(Date.now() - 3600_000), assigneeId: users.ORG_ADMIN.id } });
    const flagged = await processOverdueTasks();
    expect(flagged.flagged).toBe(1);
    expect((await processOverdueTasks()).flagged).toBe(0); // only once
    await drainQueues();
    expect(await prisma.notification.count({ where: { userId: users.SALES_MANAGER.id, title: { contains: "Overdue follow-up" } } })).toBe(1);
  });
});

describe("message compliance", () => {
  it("blocks suppressed recipients, missing consent and WhatsApp outside the 24h window", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const admin = users.ORG_ADMIN.ctx;
    const { lead } = await createLead(admin, { firstName: "Opt", email: "opt@example.com", phone: "9876500000", ownerId: null });
    const marketing = await queueMessage(org.id, { channel: "EMAIL", leadId: lead.id, subject: "Offer", body: "Hi", purpose: "marketing" });
    expect(marketing).toMatchObject({ status: "BLOCKED" });
    expect(marketing.error).toMatch(/consent/);

    const wa = await queueMessage(org.id, { channel: "WHATSAPP", leadId: lead.id, body: "Hello", purpose: "transactional" });
    expect(wa.status).toBe("BLOCKED");
    expect(wa.error).toMatch(/24-hour/);

    await suppressAddress(org.id, "EMAIL", "OPT@example.com", "UNSUBSCRIBED");
    const tx = await queueMessage(org.id, { channel: "EMAIL", leadId: lead.id, subject: "Receipt", body: "Hi", purpose: "transactional" });
    expect(tx.status).toBe("BLOCKED");
    expect(tx.error).toMatch(/suppression/);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).emailOptIn).toBe(false);

    const key = `test-${lead.id}`;
    const a = await queueMessage(org.id, { channel: "EMAIL", to: "other@example.com", subject: "x", body: "y", purpose: "transactional", idempotencyKey: key });
    const b = await queueMessage(org.id, { channel: "EMAIL", to: "other@example.com", subject: "x", body: "y", purpose: "transactional", idempotencyKey: key });
    expect(a.id).toBe(b.id);
  });
});

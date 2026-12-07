import { addDays, addHours, addMinutes } from "date-fns";
import type { WorkflowNodeDef } from "@/server/automation/graph";
import type { ExecContext } from "@/server/automation/context";
import { renderTemplate } from "@/server/automation/template";
import type { Ctx } from "@/server/context";
import { prisma, tenantDb } from "@/server/db";
import { IntegrationError, ValidationError } from "@/server/errors";
import { RecipientMissingError, queueMessage } from "@/server/messaging/outbound";
import { assignLead, changeLeadStage, convertLead, createLead, updateLead } from "@/server/services/lead.service";
import { updateContact } from "@/server/services/contact.service";
import { createDeal, updateDeal } from "@/server/services/deal.service";
import { createTask } from "@/server/services/task.service";
import { notifyRoles, notifyUsers } from "@/server/services/notification.service";
import { enrollInCampaign } from "@/server/services/campaign-enroll";
import { safeFetch } from "@/server/security/safe-fetch";
import { hmacSha256Hex } from "@/server/security/crypto";

export interface ActionArgs {
  node: WorkflowNodeDef;
  ctx: Ctx;
  context: ExecContext;
  executionId: string;
  workflow: { id: string; name: string };
  dryRun: boolean;
}

export interface ActionResult {
  output: Record<string, unknown>;
  /** "skipped": the step could not apply (e.g. no email address) – the flow continues. */
  outcome?: "done" | "skipped";
}

type Handler = (args: ActionArgs) => Promise<ActionResult>;

const cfg = (n: WorkflowNodeDef) => (n.config ?? {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
const idOf = (context: ExecContext, key: "lead" | "contact" | "deal" | "company") => (context[key] as { id?: string } | undefined)?.id ?? null;

function dueFrom(amount: number, unit: string) {
  const now = new Date();
  return unit === "minutes" ? addMinutes(now, amount) : unit === "hours" ? addHours(now, amount) : addDays(now, amount);
}

function resolveAssignee(assignTo: string, context: ExecContext): string | null {
  if (!assignTo || assignTo === "owner") return (context.owner as { id?: string } | null)?.id ?? null;
  return assignTo;
}

const skip = (reason: string): ActionResult => ({ output: { skipped: reason }, outcome: "skipped" });

const handlers: Record<string, Handler> = {
  async send_email({ node, ctx, context, executionId, dryRun }) {
    const c = cfg(node);
    const template = c.templateId ? await prisma.messageTemplate.findFirst({ where: { id: str(c.templateId), organizationId: ctx.organizationId, channel: "EMAIL" } }) : null;
    if (c.templateId && !template) throw new IntegrationError("Email template no longer exists.", false);
    const subject = renderTemplate(template?.subject ?? str(c.subject), context);
    const body = renderTemplate(template?.body ?? str(c.body), context);
    const to = c.to ? renderTemplate(str(c.to), context) : null;
    const contactId = idOf(context, "contact");
    const leadId = contactId ? null : idOf(context, "lead");
    if (dryRun) return { output: { wouldSend: "email", to: to ?? (context.contact as { email?: string } | undefined)?.email ?? (context.lead as { email?: string } | undefined)?.email ?? null, subject, body } };
    try {
      const msg = await queueMessage(ctx.organizationId, {
        channel: "EMAIL",
        to,
        contactId,
        leadId,
        subject,
        body,
        templateId: template?.id,
        purpose: "transactional",
        idempotencyKey: `wf:${executionId}:${node.key}`,
        workflowExecutionId: executionId,
      });
      return { output: { messageId: msg.id, status: msg.status, blockedReason: msg.status === "BLOCKED" ? msg.error : undefined }, outcome: msg.status === "BLOCKED" ? "skipped" : "done" };
    } catch (e) {
      if (e instanceof RecipientMissingError) return skip(e.message);
      throw e;
    }
  },

  async send_whatsapp({ node, ctx, context, executionId, dryRun }) {
    const c = cfg(node);
    const template = c.templateId ? await prisma.messageTemplate.findFirst({ where: { id: str(c.templateId), organizationId: ctx.organizationId, channel: "WHATSAPP" } }) : null;
    if (c.templateId && !template) throw new IntegrationError("WhatsApp template no longer exists.", false);
    const params = (template?.variables ?? []).map((v) => renderTemplate(`{{${v}}}`, context) || "-");
    const body = template ? template.body.replace(/\{\{(\d+)\}\}/g, (_m, i: string) => params[Number(i) - 1] ?? "") : renderTemplate(str(c.body), context);
    const contactId = idOf(context, "contact");
    const leadId = contactId ? null : idOf(context, "lead");
    if (dryRun) return { output: { wouldSend: "whatsapp", template: template?.whatsappTemplateName ?? null, body } };
    try {
      const msg = await queueMessage(ctx.organizationId, {
        channel: "WHATSAPP",
        contactId,
        leadId,
        body,
        templateId: template?.id,
        templateParams: params,
        purpose: "transactional",
        idempotencyKey: `wf:${executionId}:${node.key}`,
        workflowExecutionId: executionId,
      });
      return { output: { messageId: msg.id, status: msg.status, blockedReason: msg.status === "BLOCKED" ? msg.error : undefined }, outcome: msg.status === "BLOCKED" ? "skipped" : "done" };
    } catch (e) {
      if (e instanceof RecipientMissingError) return skip(e.message);
      throw e;
    }
  },

  async add_to_campaign({ node, ctx, context, dryRun }) {
    const contactId = idOf(context, "contact");
    const leadId = contactId ? null : idOf(context, "lead");
    if (!contactId && !leadId) return skip("No contact or lead to enrol.");
    if (dryRun) return { output: { wouldEnrol: { contactId, leadId }, campaignId: cfg(node).campaignId } };
    const res = await enrollInCampaign(ctx.organizationId, str(cfg(node).campaignId), { contactId, leadId });
    return { output: res, outcome: res.enrolled ? "done" : "skipped" };
  },

  async assign_lead({ node, ctx, context, dryRun }) {
    const leadId = idOf(context, "lead");
    if (!leadId) return skip("This workflow has no lead to assign.");
    const c = cfg(node);
    const target = c.mode === "user" ? str(c.userId) : "auto";
    if (dryRun) return { output: { wouldAssign: target } };
    const owner = await assignLead(ctx, leadId, target);
    return { output: { ownerId: owner } };
  },

  async update_lead_stage({ node, ctx, context, dryRun }) {
    const leadId = idOf(context, "lead");
    if (!leadId) return skip("This workflow has no lead.");
    const stageId = str(cfg(node).stageId);
    const stage = await prisma.leadStage.findFirst({ where: { id: stageId, organizationId: ctx.organizationId } });
    if (!stage) throw new IntegrationError("The configured stage no longer exists.", false);
    if (dryRun) return { output: { wouldMoveTo: stage.name } };
    await changeLeadStage(ctx, leadId, stageId);
    return { output: { stage: stage.name } };
  },

  async convert_lead({ node, ctx, context, dryRun }) {
    const leadId = idOf(context, "lead");
    if (!leadId) return skip("This workflow has no lead.");
    const lead = context.lead as { status?: string };
    if (lead.status === "CONVERTED") return skip("Lead is already converted.");
    const c = cfg(node);
    if (dryRun) return { output: { wouldConvert: true, createDeal: c.createDeal !== false, markAsCustomer: c.markAsCustomer !== false } };
    const res = await convertLead(ctx, leadId, { createDeal: c.createDeal !== false, markAsCustomer: c.markAsCustomer !== false, createCompany: true });
    return { output: res };
  },

  async update_record({ node, ctx, context, dryRun }) {
    const updates = (cfg(node).updates as { field: string; value: unknown }[]) ?? [];
    const groups: Record<string, Record<string, unknown>> = {};
    for (const u of updates) {
      const [entity, ...rest] = u.field.split(".");
      const key = rest.join(".");
      if (!entity || !key) continue;
      const value = typeof u.value === "string" ? renderTemplate(u.value, context) : u.value;
      groups[entity] ??= {};
      if (key.startsWith("customFields.")) {
        const cf = (groups[entity].customFields as Record<string, unknown>) ?? {};
        cf[key.slice("customFields.".length)] = value;
        groups[entity].customFields = cf;
      } else groups[entity][key] = value;
    }
    if (dryRun) return { output: { wouldUpdate: groups } };
    const allowed = {
      lead: ["estimatedValue", "city", "state", "country", "jobTitle", "companyName", "website", "description", "emailOptIn", "whatsappOptIn", "customFields"],
      contact: ["lifecycleStage", "city", "state", "country", "jobTitle", "description", "emailOptIn", "whatsappOptIn", "customFields"],
      deal: ["value", "probability", "expectedCloseDate", "description", "customFields"],
    } as const;
    const done: string[] = [];
    for (const [entity, patch] of Object.entries(groups)) {
      const keys = allowed[entity as keyof typeof allowed];
      if (!keys) throw new ValidationError(`Unknown record type ${entity}`);
      const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => (keys as readonly string[]).includes(k)));
      if (!Object.keys(clean).length) continue;
      const id = idOf(context, entity as "lead" | "contact" | "deal");
      if (!id) continue;
      if (entity === "lead") await updateLead(ctx, id, clean);
      else if (entity === "contact") await updateContact(ctx, id, clean);
      else await updateDeal(ctx, id, clean);
      done.push(entity);
    }
    return done.length ? { output: { updated: done } } : skip("No matching record to update.");
  },

  async add_tag({ node, ctx, context, dryRun }) {
    return tagAction(node, ctx, context, dryRun, "add");
  },
  async remove_tag({ node, ctx, context, dryRun }) {
    return tagAction(node, ctx, context, dryRun, "remove");
  },

  async create_deal({ node, ctx, context, dryRun }) {
    const c = cfg(node);
    const contactId = idOf(context, "contact");
    const leadId = idOf(context, "lead");
    const companyId = idOf(context, "company") ?? (context.contact as { companyId?: string } | undefined)?.companyId ?? null;
    const title = renderTemplate(str(c.title), context);
    const value = Number(renderTemplate(str(c.value ?? "0"), context).replace(/[^\d.]/g, "")) || 0;
    if (dryRun) return { output: { wouldCreateDeal: { title, value } } };
    const deal = await createDeal(ctx, {
      title,
      value,
      pipelineId: c.pipelineId ? str(c.pipelineId) : undefined,
      contactId,
      companyId,
      leadId,
      ownerId: (context.owner as { id?: string } | null)?.id ?? null,
    });
    return { output: { dealId: deal.id } };
  },

  async create_lead({ node, ctx, context, dryRun }) {
    const c = cfg(node);
    const r = (k: string) => (c[k] ? renderTemplate(str(c[k]), context) : undefined);
    const input = {
      firstName: r("firstName") || "Unknown",
      lastName: r("lastName") || null,
      email: r("email") || null,
      phone: r("phone") || null,
      companyName: r("companyName") || null,
      description: r("description") || null,
      ownerId: "auto",
    };
    if (dryRun) return { output: { wouldCreateLead: input } };
    const res = await createLead(ctx, input, { origin: "automation", trusted: true });
    return { output: { leadId: res.lead.id, duplicateOf: res.lead.duplicateOfId } };
  },

  async create_task({ node, ctx, context, executionId, dryRun }) {
    const c = cfg(node);
    return taskAction(ctx, context, executionId, dryRun, {
      title: renderTemplate(str(c.title), context),
      type: str(c.taskType) || "TODO",
      priority: str(c.priority) || "MEDIUM",
      dueAt: dueFrom(Number(c.dueAmount ?? 1), str(c.dueUnit) || "days"),
      assignTo: str(c.assignTo) || "owner",
      description: c.description ? renderTemplate(str(c.description), context) : null,
    });
  },

  async schedule_follow_up({ node, ctx, context, executionId, dryRun }) {
    const c = cfg(node);
    return taskAction(ctx, context, executionId, dryRun, {
      title: renderTemplate(str(c.title), context),
      type: "FOLLOW_UP",
      priority: str(c.priority) || "HIGH",
      dueAt: dueFrom(Number(c.dueAmount ?? 2), str(c.dueUnit) || "days"),
      assignTo: str(c.assignTo) || "owner",
      description: c.description ? renderTemplate(str(c.description), context) : null,
    });
  },

  async notify_user({ node, ctx, context, dryRun }) {
    const c = cfg(node);
    const title = renderTemplate(str(c.title), context);
    const message = renderTemplate(str(c.message), context);
    const entity = context.entity;
    const link = entity ? `/${entity.type === "company" ? "companies" : `${entity.type}s`}/${entity.id}`.replace("/tasks/", "/tasks?task=") : undefined;
    const to = str(c.to);
    if (dryRun) return { output: { wouldNotify: to, title, message } };
    if (to.startsWith("role:")) await notifyRoles(ctx.organizationId, [to.slice(5)], { type: "automation", title, body: message, link, email: Boolean(c.email) });
    else {
      const userId = resolveAssignee(to, context);
      if (!userId) return skip("The record has no owner to notify.");
      await notifyUsers(ctx.organizationId, [userId], { type: "automation", title, body: message, link, email: Boolean(c.email) });
    }
    return { output: { notified: to } };
  },

  async send_webhook({ node, ctx, context, executionId, workflow, dryRun }) {
    const c = cfg(node);
    const url = str(c.url);
    const entity = context.entity;
    const snapshot = entity ? (context[entity.type] as Record<string, unknown> | undefined) : undefined;
    const payload = {
      event: "workflow.webhook",
      workflow: { id: workflow.id, name: workflow.name },
      executionId,
      organizationId: ctx.organizationId,
      entity: entity ? { type: entity.type, id: entity.id, data: sanitizeForWebhook(snapshot) } : null,
      trigger: context.trigger,
      sentAt: new Date().toISOString(),
    };
    if (dryRun) return { output: { wouldPost: url, payload } };
    const body = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000).toString();
    const headers: Record<string, string> = { "Content-Type": "application/json", "X-CRM-Timestamp": ts, "X-CRM-Delivery": `${executionId}:${node.key}` };
    if (c.secret) headers["X-CRM-Signature"] = `sha256=${hmacSha256Hex(str(c.secret), `${ts}.${body}`)}`;
    const idempotencyKey = `wf:${executionId}:${node.key}`;
    const existing = await prisma.webhookDelivery.findUnique({ where: { idempotencyKey } });
    if (existing?.status === "SUCCESS") return { output: { deliveryId: existing.id, status: existing.responseStatus, deduplicated: true } };
    const delivery =
      existing ??
      (await tenantDb(ctx.organizationId).webhookDelivery.create({
        data: { organizationId: ctx.organizationId, url, event: "workflow.webhook", payload: payload as never, status: "PENDING", workflowExecutionId: executionId, idempotencyKey },
      }));
    const started = Date.now();
    try {
      const res = await safeFetch(url, { method: "POST", headers, body, timeoutMs: 10_000 });
      const ok = res.status >= 200 && res.status < 300;
      await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: ok ? "SUCCESS" : "FAILED", responseStatus: res.status, responseBody: res.body.slice(0, 2000), attempts: { increment: 1 }, durationMs: Date.now() - started, deliveredAt: ok ? new Date() : null, error: ok ? null : `HTTP ${res.status}` },
      });
      if (!ok) throw new IntegrationError(`Webhook returned HTTP ${res.status}`, res.status >= 500 || res.status === 429);
      return { output: { deliveryId: delivery.id, status: res.status } };
    } catch (e) {
      if (!(e instanceof IntegrationError)) {
        await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { status: "FAILED", attempts: { increment: 1 }, error: (e as Error).message.slice(0, 500), durationMs: Date.now() - started } });
        if (e instanceof ValidationError) throw new IntegrationError(e.message, false);
        throw new IntegrationError(`Webhook request failed: ${(e as Error).message}`, true);
      }
      throw e;
    }
  },
};

function sanitizeForWebhook(data: Record<string, unknown> | undefined) {
  if (!data) return null;
  const { customFields, owner, ...rest } = data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (k.endsWith("Normalized") || k === "organizationId") continue;
    if (v instanceof Date) out[k] = v.toISOString();
    else if (v === null || ["string", "number", "boolean"].includes(typeof v) || Array.isArray(v)) out[k] = v;
  }
  out.customFields = customFields ?? {};
  out.owner = owner ? { id: (owner as { id: string }).id, name: (owner as { name: string }).name } : null;
  return out;
}

async function tagAction(node: WorkflowNodeDef, ctx: Ctx, context: ExecContext, dryRun: boolean, mode: "add" | "remove"): Promise<ActionResult> {
  const tagId = str(cfg(node).tagId);
  const tag = await prisma.tag.findFirst({ where: { id: tagId, organizationId: ctx.organizationId } });
  if (!tag) throw new IntegrationError("The configured tag no longer exists.", false);
  const contactId = idOf(context, "contact");
  const leadId = idOf(context, "lead");
  if (!contactId && !leadId) return skip("No lead or contact to tag.");
  if (dryRun) return { output: { [mode === "add" ? "wouldAdd" : "wouldRemove"]: tag.name } };
  if (leadId) {
    if (mode === "add") await prisma.leadTag.createMany({ data: [{ leadId, tagId }], skipDuplicates: true });
    else await prisma.leadTag.deleteMany({ where: { leadId, tagId } });
  }
  if (contactId) {
    if (mode === "add") await prisma.contactTag.createMany({ data: [{ contactId, tagId }], skipDuplicates: true });
    else await prisma.contactTag.deleteMany({ where: { contactId, tagId } });
  }
  return { output: { tag: tag.name, mode } };
}

async function taskAction(
  ctx: Ctx,
  context: ExecContext,
  executionId: string,
  dryRun: boolean,
  t: { title: string; type: string; priority: string; dueAt: Date; assignTo: string; description: string | null },
): Promise<ActionResult> {
  const assigneeId = resolveAssignee(t.assignTo, context);
  const related = {
    leadId: idOf(context, "lead"),
    contactId: idOf(context, "contact"),
    dealId: idOf(context, "deal"),
  };
  if (dryRun) return { output: { wouldCreateTask: { ...t, dueAt: t.dueAt.toISOString(), assigneeId } } };
  const existing = await prisma.task.findFirst({ where: { organizationId: ctx.organizationId, workflowExecutionId: executionId, title: t.title } });
  if (existing) return { output: { taskId: existing.id, deduplicated: true } };
  const task = await createTask(
    ctx,
    {
      title: t.title,
      type: t.type,
      priority: t.priority,
      dueAt: t.type === "MEETING" ? undefined : t.dueAt,
      startAt: t.type === "MEETING" ? t.dueAt : undefined,
      description: t.description,
      assigneeId,
      reminderMinutesBefore: 60,
      ...related,
    },
    { system: true, executionId },
  );
  return { output: { taskId: task.id, assigneeId, dueAt: t.dueAt.toISOString() } };
}

export async function runAction(args: ActionArgs): Promise<ActionResult> {
  const handler = handlers[args.node.kind];
  if (!handler) throw new IntegrationError(`Unknown action ${args.node.kind}`, false);
  return handler(args);
}

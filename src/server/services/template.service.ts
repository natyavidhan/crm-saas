import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { tenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ConflictError, IntegrationError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { templateVariables } from "@/server/automation/template";
import { getConnectedCredentials, WHATSAPP_DEFAULT_API_VERSION } from "@/server/integrations/credentials";
import { logIntegration } from "@/server/integrations/log";
import { MERGE_TAG_ROOTS, whatsappPlaceholderCount } from "@/lib/merge-tags";

/**
 * Message templates for email and WhatsApp. Email templates use `{{ path }}` merge tags.
 * WhatsApp templates mirror templates approved in Meta's WhatsApp Manager: the body keeps Meta's
 * positional placeholders ({{1}}, {{2}} …) and `variables` maps each position to a merge tag.
 */

const mergePath = z
  .string()
  .trim()
  .regex(/^[a-zA-Z][a-zA-Z0-9_.]*$/, "Invalid merge tag")
  .refine((p) => (MERGE_TAG_ROOTS as readonly string[]).includes(p.split(".")[0]!), "Unknown merge tag");

const templateInput = z.object({
  name: z.string({ error: "Name is required." }).trim().min(2, "Name is required.").max(100),
  channel: z.enum(["EMAIL", "WHATSAPP"]),
  category: z.enum(["MARKETING", "UTILITY", "AUTHENTICATION"]).default("UTILITY"),
  subject: z
    .string()
    .trim()
    .max(300)
    .optional()
    .nullable()
    .transform((v) => v || null),
  body: z.string({ error: "Write the message." }).trim().min(1, "Write the message.").max(20_000),
  whatsappTemplateName: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => v || null),
  whatsappLanguage: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => v || null),
  whatsappStatus: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(),
  variables: z.array(mergePath).max(20).default([]),
});

function validateTemplate(d: z.infer<typeof templateInput>) {
  if (d.channel === "EMAIL") {
    if (!d.subject) throw new ValidationError("Add a subject.", { subject: ["Required for email templates"] });
    const unknown = templateVariables(`${d.subject}\n${d.body}`).filter((p) => !(MERGE_TAG_ROOTS as readonly string[]).includes(p.split(".")[0]!));
    if (unknown.length) throw new ValidationError(`Unknown merge tag {{${unknown[0]}}}.`, { body: [`Unknown merge tag {{${unknown[0]}}}`] });
    return { variables: templateVariables(`${d.subject}\n${d.body}`), whatsappStatus: "NOT_REQUIRED" as const };
  }
  if (!d.whatsappTemplateName || !/^[a-z0-9_]{1,512}$/.test(d.whatsappTemplateName)) {
    throw new ValidationError("Use the template name exactly as in WhatsApp Manager (lowercase letters, numbers and underscores).", { whatsappTemplateName: ["Invalid template name"] });
  }
  if (!d.whatsappLanguage || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(d.whatsappLanguage)) {
    throw new ValidationError("Use a WhatsApp language code such as en, en_US or hi.", { whatsappLanguage: ["Invalid language code"] });
  }
  if (d.body.length > 1024) throw new ValidationError("WhatsApp template bodies are limited to 1,024 characters.", { body: ["Too long"] });
  if (templateVariables(d.body).some((p) => !/^\d+$/.test(p))) throw new ValidationError("WhatsApp templates use numbered placeholders like {{1}}; map them to CRM fields below.", { body: ["Use {{1}}, {{2}} …"] });
  const count = whatsappPlaceholderCount(d.body);
  for (let i = 1; i <= count; i++) if (!new RegExp(`\\{\\{\\s*${i}\\s*\\}\\}`).test(d.body)) throw new ValidationError(`Placeholder {{${i}}} is missing – placeholders must be numbered without gaps.`, { body: ["Numbering gap"] });
  if (d.variables.length !== count) throw new ValidationError(`Map all ${count} placeholder(s) to CRM fields.`, { variables: ["Every placeholder needs a value"] });
  return { variables: d.variables, whatsappStatus: d.whatsappStatus ?? ("PENDING" as const) };
}

export async function listTemplates(ctx: Ctx, opts: { channel?: string; archived?: boolean; q?: string } = {}) {
  authorize(ctx, ["templates.manage", "inbox.send", "campaigns.manage", "automations.manage"]);
  const where: Prisma.MessageTemplateWhereInput = {
    archivedAt: opts.archived ? { not: null } : null,
    ...(opts.channel === "EMAIL" || opts.channel === "WHATSAPP" ? { channel: opts.channel } : {}),
    ...(opts.q ? { OR: [{ name: { contains: opts.q, mode: "insensitive" } }, { body: { contains: opts.q, mode: "insensitive" } }] } : {}),
  };
  const rows = await tenantDb(ctx.organizationId).messageTemplate.findMany({
    where,
    orderBy: [{ channel: "asc" }, { name: "asc" }],
    include: { _count: { select: { messages: true, campaigns: true, campaignSteps: true } }, createdBy: { select: { name: true } } },
  });
  return rows.map((t) => ({
    ...t,
    needsMapping: t.channel === "WHATSAPP" && t.variables.length < whatsappPlaceholderCount(t.body),
  }));
}

export async function saveTemplate(ctx: Ctx, id: string | null, input: unknown) {
  authorize(ctx, "templates.manage");
  const d = parseInput(templateInput, input);
  const derived = validateTemplate(d);
  const db = tenantDb(ctx.organizationId);
  const data = {
    name: d.name,
    channel: d.channel,
    category: d.category,
    subject: d.channel === "EMAIL" ? d.subject : null,
    body: d.body,
    whatsappTemplateName: d.channel === "WHATSAPP" ? d.whatsappTemplateName : null,
    whatsappLanguage: d.channel === "WHATSAPP" ? d.whatsappLanguage : null,
    whatsappStatus: derived.whatsappStatus,
    variables: derived.variables,
  };
  try {
    if (id) {
      const existing = await db.messageTemplate.findFirst({ where: { id } });
      if (!existing) throw new NotFoundError("Template");
      const updated = await db.messageTemplate.update({ where: { id }, data });
      await audit(ctx, "template.updated", { type: "MessageTemplate", id });
      return updated;
    }
    const created = await db.messageTemplate.create({ data: { organizationId: ctx.organizationId, createdById: ctx.userId, ...data } });
    await audit(ctx, "template.created", { type: "MessageTemplate", id: created.id }, { channel: d.channel });
    return created;
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") throw new ConflictError(`A ${d.channel === "EMAIL" ? "email" : "WhatsApp"} template named “${d.name}” already exists.`);
    throw error;
  }
}

export async function setTemplateArchived(ctx: Ctx, id: string, archived: boolean) {
  authorize(ctx, "templates.manage");
  const res = await tenantDb(ctx.organizationId).messageTemplate.updateMany({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
  if (!res.count) throw new NotFoundError("Template");
  await audit(ctx, archived ? "template.archived" : "template.restored", { type: "MessageTemplate", id });
}

/** Deletes a template that no campaign uses (sent messages keep their text). */
export async function deleteTemplate(ctx: Ctx, id: string) {
  authorize(ctx, "templates.manage");
  const db = tenantDb(ctx.organizationId);
  const t = await db.messageTemplate.findFirst({ where: { id }, include: { _count: { select: { campaigns: true, campaignSteps: true } } } });
  if (!t) throw new NotFoundError("Template");
  if (t._count.campaigns + t._count.campaignSteps > 0) throw new ConflictError("This template is used by a campaign. Archive it instead.");
  await db.messageTemplate.delete({ where: { id } });
  await audit(ctx, "template.deleted", { type: "MessageTemplate", id }, { name: t.name });
}

const STATUS_MAP: Record<string, "APPROVED" | "PENDING" | "REJECTED"> = {
  APPROVED: "APPROVED",
  PENDING: "PENDING",
  IN_APPEAL: "PENDING",
  PENDING_DELETION: "REJECTED",
  REJECTED: "REJECTED",
  PAUSED: "REJECTED",
  DISABLED: "REJECTED",
  DELETED: "REJECTED",
};

interface MetaTemplate {
  name: string;
  language: string;
  status: string;
  category?: string;
  components?: { type: string; text?: string }[];
}

/**
 * Pulls templates and their approval status from Meta (WhatsApp Business Account). Existing
 * templates keep their variable mappings when the number of placeholders is unchanged.
 */
export async function syncWhatsAppTemplates(ctx: Ctx) {
  authorize(ctx, "templates.manage");
  const wa = await getConnectedCredentials(ctx.organizationId, "WHATSAPP");
  if (!wa) throw new ValidationError("Connect WhatsApp under Integrations first.");
  if (!wa.credentials.wabaId) throw new ValidationError("Add your WhatsApp Business Account ID to the WhatsApp integration to sync templates.");
  const version = wa.credentials.apiVersion || WHATSAPP_DEFAULT_API_VERSION;
  const started = Date.now();
  const all: MetaTemplate[] = [];
  let url: string | null = `https://graph.facebook.com/${version}/${encodeURIComponent(wa.credentials.wabaId)}/message_templates?fields=name,language,status,category,components&limit=100`;
  for (let page = 0; url && page < 10; page++) {
    const res: Response = await fetch(url, { headers: { Authorization: `Bearer ${wa.credentials.accessToken}` }, signal: AbortSignal.timeout(20_000) });
    const json = (await res.json().catch(() => ({}))) as { data?: MetaTemplate[]; paging?: { next?: string }; error?: { message?: string } };
    if (!res.ok) {
      await logIntegration(ctx.organizationId, { provider: "WHATSAPP", direction: "OUTBOUND", event: "templates.sync", status: "ERROR", message: json.error?.message ?? `HTTP ${res.status}` });
      throw new IntegrationError(`Meta rejected the request: ${json.error?.message ?? res.statusText}`, res.status >= 500);
    }
    all.push(...(json.data ?? []));
    url = json.paging?.next ?? null;
  }
  const db = tenantDb(ctx.organizationId);
  const existing = await db.messageTemplate.findMany({ where: { channel: "WHATSAPP" } });
  let created = 0;
  let updated = 0;
  for (const t of all) {
    const body = t.components?.find((c) => c.type === "BODY")?.text ?? "";
    const status = STATUS_MAP[t.status] ?? "PENDING";
    const category = t.category === "MARKETING" || t.category === "AUTHENTICATION" ? t.category : "UTILITY";
    const match = existing.find((e) => e.whatsappTemplateName === t.name && e.whatsappLanguage === t.language);
    if (match) {
      const keepVars = whatsappPlaceholderCount(match.body) === whatsappPlaceholderCount(body);
      await db.messageTemplate.update({ where: { id: match.id }, data: { body: body || match.body, whatsappStatus: status, category, variables: keepVars ? match.variables : [] } });
      updated++;
    } else {
      const taken = existing.some((e) => e.name === t.name) || all.filter((x) => x.name === t.name).length > 1;
      const row = await db.messageTemplate.create({
        data: { organizationId: ctx.organizationId, createdById: ctx.userId, name: taken ? `${t.name} (${t.language})` : t.name, channel: "WHATSAPP", category, body: body || "(no body text)", whatsappTemplateName: t.name, whatsappLanguage: t.language, whatsappStatus: status, variables: [] },
      });
      existing.push(row);
      created++;
    }
  }
  await logIntegration(ctx.organizationId, { provider: "WHATSAPP", direction: "OUTBOUND", event: "templates.sync", status: "SUCCESS", message: `${all.length} templates (${created} new, ${updated} updated)`, durationMs: Date.now() - started });
  await audit(ctx, "template.whatsapp_synced", { type: "MessageTemplate", id: "*" }, { total: all.length, created, updated });
  return { total: all.length, created, updated };
}

export async function templateCanSync(organizationId: string) {
  const wa = await getConnectedCredentials(organizationId, "WHATSAPP");
  return Boolean(wa?.credentials.wabaId);
}


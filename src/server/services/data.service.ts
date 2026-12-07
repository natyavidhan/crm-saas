import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { sha256 } from "@/server/security/crypto";
import { verifyPassword } from "@/server/security/password";
import { deleteObject } from "@/server/storage/local";
import { normalizeEmail, normalizePhone } from "@/lib/utils-shared";

/**
 * Data portability and erasure.
 *
 * - Export: every business record of the organisation as one JSON document, streamed table by
 *   table. Secrets (integration credentials, API key hashes, webhook secrets and tokens, calendar
 *   tokens, password hashes) are never included.
 * - Erasure: removes a person's leads/contacts and everything that is only about them.
 *   Issued invoices and quotations are kept (tax-law retention) with their frozen billing details.
 * - Organisation deletion: permanent, cascades through every tenant table and stored file.
 */

type Delegate = { findMany: (args: Record<string, unknown>) => Promise<{ id: string }[]> };

interface ExportTable {
  key: string;
  model: keyof typeof prisma & string;
  omit?: Record<string, true>;
  include?: Record<string, unknown>;
}

const EXPORT_TABLES: ExportTable[] = [
  { key: "members", model: "membership", include: { user: { select: { id: true, name: true, email: true, createdAt: true } }, role: { select: { key: true, name: true } } } },
  { key: "leadStages", model: "leadStage" },
  { key: "leadSources", model: "leadSource" },
  { key: "tags", model: "tag" },
  { key: "customFields", model: "customFieldDefinition" },
  { key: "pipelines", model: "pipeline" },
  { key: "pipelineStages", model: "pipelineStage" },
  { key: "lostReasons", model: "lostReason" },
  { key: "companies", model: "company" },
  { key: "contacts", model: "contact", include: { tags: { select: { tagId: true } } } },
  { key: "leads", model: "lead", include: { tags: { select: { tagId: true } } } },
  { key: "deals", model: "deal" },
  { key: "leadStageHistory", model: "leadStageHistory" },
  { key: "dealStageHistory", model: "dealStageHistory" },
  { key: "activities", model: "activity" },
  { key: "attachments", model: "attachment", omit: { storageKey: true } },
  { key: "tasks", model: "task" },
  { key: "assignmentRules", model: "assignmentRule" },
  { key: "conversations", model: "conversation" },
  { key: "messages", model: "message" },
  { key: "messageTemplates", model: "messageTemplate" },
  { key: "suppressionList", model: "suppressionEntry" },
  { key: "segments", model: "segment" },
  { key: "campaigns", model: "campaign" },
  { key: "campaignRecipients", model: "campaignRecipient" },
  { key: "forms", model: "form" },
  { key: "formSubmissions", model: "formSubmission" },
  { key: "productCategories", model: "productCategory" },
  { key: "taxRates", model: "taxRate" },
  { key: "products", model: "product" },
  { key: "quotations", model: "quotation", include: { items: true } },
  { key: "invoices", model: "invoice", include: { items: true } },
  { key: "payments", model: "payment" },
  { key: "workflows", model: "workflow" },
  { key: "workflowVersions", model: "workflowVersion" },
  { key: "integrations", model: "integration", omit: { encryptedCredentials: true } },
  { key: "outgoingWebhooks", model: "outgoingWebhook", omit: { encryptedSecret: true } },
  { key: "incomingWebhooks", model: "incomingWebhook", omit: { token: true, encryptedSecret: true } },
  { key: "apiKeys", model: "apiKey", omit: { keyHash: true } },
  { key: "auditLog", model: "auditLog" },
];

const PAGE = 500;

/** Streams the organisation export as a single JSON object. */
export async function exportOrganizationStream(ctx: Ctx): Promise<ReadableStream<Uint8Array>> {
  authorize(ctx, "data.export");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } });
  await audit(ctx, "data.exported", { type: "Organization", id: ctx.organizationId }, { tables: EXPORT_TABLES.length });
  const encoder = new TextEncoder();
  const organizationId = ctx.organizationId;

  async function* chunks() {
    yield `{"format":"crm-export/v1","exportedAt":${JSON.stringify(new Date().toISOString())},"organization":${JSON.stringify(org)}`;
    for (const table of EXPORT_TABLES) {
      yield `,${JSON.stringify(table.key)}:[`;
      const delegate = prisma[table.model] as unknown as Delegate;
      let cursor: string | undefined;
      let first = true;
      for (;;) {
        const rows = await delegate.findMany({
          where: { organizationId },
          orderBy: { id: "asc" },
          take: PAGE,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          ...(table.omit ? { omit: table.omit } : {}),
          ...(table.include ? { include: table.include } : {}),
        });
        for (const row of rows) {
          yield `${first ? "" : ","}${JSON.stringify(row)}`;
          first = false;
        }
        if (rows.length < PAGE) break;
        cursor = rows[rows.length - 1]!.id;
      }
      yield "]";
    }
    yield "}";
  }

  const iterator = chunks();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (error) {
        console.error("[data-export] failed:", error);
        controller.error(error);
      }
    },
  });
}

// ───────────────────────────── Right to erasure ─────────────────────────────

const identifierInput = z.object({ identifier: z.string().trim().min(5, "Enter an email address or phone number.").max(320) });

function parseIdentifier(raw: string) {
  const isEmail = raw.includes("@");
  const email = isEmail ? normalizeEmail(raw) : null;
  const phone = isEmail ? null : normalizePhone(raw);
  if (!email && !phone) throw new ValidationError("Enter a valid email address or phone number.", { identifier: ["Not recognised"] });
  return { email, phone };
}

async function matchSubject(organizationId: string, email: string | null, phone: string | null) {
  const or = (field: "emailNormalized" | "phoneNormalized") => (field === "emailNormalized" ? (email ? [{ emailNormalized: email }] : []) : phone ? [{ phoneNormalized: phone }] : []);
  const where = { organizationId, OR: [...or("emailNormalized"), ...or("phoneNormalized")] };
  const [leads, contacts] = await Promise.all([
    prisma.lead.findMany({ where, select: { id: true, firstName: true, lastName: true, email: true, phone: true, status: true, createdAt: true } }),
    prisma.contact.findMany({ where, select: { id: true, firstName: true, lastName: true, email: true, phone: true, lifecycleStage: true, createdAt: true } }),
  ]);
  return { leads, contacts };
}

export async function findDataSubject(ctx: Ctx, input: unknown) {
  authorize(ctx, "data.delete");
  const { identifier } = parseInput(identifierInput, input);
  const { email, phone } = parseIdentifier(identifier);
  const { leads, contacts } = await matchSubject(ctx.organizationId, email, phone);
  const leadIds = leads.map((l) => l.id);
  const contactIds = contacts.map((c) => c.id);
  const [conversations, invoices] = await Promise.all([
    prisma.conversation.count({ where: { organizationId: ctx.organizationId, OR: [{ leadId: { in: leadIds } }, { contactId: { in: contactIds } }] } }),
    prisma.invoice.count({ where: { organizationId: ctx.organizationId, contactId: { in: contactIds }, status: { not: "DRAFT" } } }),
  ]);
  return { leads, contacts, conversations, retainedInvoices: invoices };
}

/**
 * Erases a person's personal data: their leads and contacts (with timeline, conversations,
 * messages, attachments, campaign enrolments), form submissions that mention them, and
 * notifications/audit metadata pointing at those records. Suppression entries are kept so that
 * an opt-out continues to be honoured; issued invoices keep their frozen billing details.
 */
export async function eraseDataSubject(ctx: Ctx, input: unknown) {
  authorize(ctx, "data.delete");
  const { identifier } = parseInput(identifierInput, input);
  const { email, phone } = parseIdentifier(identifier);
  const { leads, contacts } = await matchSubject(ctx.organizationId, email, phone);
  if (!leads.length && !contacts.length) throw new NotFoundError("Matching person");
  const leadIds = leads.map((l) => l.id);
  const contactIds = contacts.map((c) => c.id);
  const ids = [...leadIds, ...contactIds];
  const orgId = ctx.organizationId;

  const files = await prisma.attachment.findMany({ where: { organizationId: orgId, OR: [{ leadId: { in: leadIds } }, { contactId: { in: contactIds } }] }, select: { storageKey: true } });

  const counts = await prisma.$transaction(async (tx) => {
    const submissions = await tx.$executeRaw`
      DELETE FROM "FormSubmission"
      WHERE "organizationId" = ${orgId}
        AND ("leadId" = ANY(${leadIds}::text[])
             OR data->>'_contactId' = ANY(${contactIds}::text[])
             ${email ? Prisma.sql`OR lower(data::text) LIKE ${`%${email.replace(/[%_\\]/g, "\\$&")}%`}` : Prisma.empty})`;
    const notifications = await tx.notification.deleteMany({ where: { organizationId: orgId, OR: ids.map((id) => ({ link: { endsWith: id } })) } });
    const auditScrubbed = await tx.auditLog.updateMany({ where: { organizationId: orgId, entityId: { in: ids } }, data: { metadata: Prisma.DbNull } });
    const events = await tx.domainEvent.deleteMany({ where: { organizationId: orgId, entityId: { in: ids }, processedAt: { not: null } } });
    const conversations = await tx.conversation.deleteMany({ where: { organizationId: orgId, OR: [{ leadId: { in: leadIds } }, { contactId: { in: contactIds } }] } });
    // Tasks that only concern this person go too; tasks tied to a deal or company stay (unlinked).
    const tasks = await tx.task.deleteMany({ where: { organizationId: orgId, dealId: null, companyId: null, OR: [{ leadId: { in: leadIds } }, { contactId: { in: contactIds } }] } });
    const leadRows = await tx.lead.deleteMany({ where: { organizationId: orgId, id: { in: leadIds } } });
    const contactRows = await tx.contact.deleteMany({ where: { organizationId: orgId, id: { in: contactIds } } });
    return { leads: leadRows.count, contacts: contactRows.count, conversations: conversations.count, tasks: tasks.count, formSubmissions: submissions, notifications: notifications.count, auditEntriesScrubbed: auditScrubbed.count, events: events.count };
  });
  // Files are removed after the database commit; a failure here is logged, not hidden.
  for (const f of files) {
    try {
      await deleteObject(f.storageKey);
    } catch (error) {
      console.error("[erasure] could not delete stored file:", (error as Error).message);
    }
  }
  // The audit entry records a one-way hash of the identifier, never the identifier itself.
  await audit(ctx, "data.subject_erased", { type: "DataSubject", id: sha256(`${orgId}:${email ?? phone}`).slice(0, 24) }, { ...counts, files: files.length });
  return { ...counts, files: files.length };
}

// ───────────────────────────── Organisation deletion ─────────────────────────────

const deleteOrgInput = z.object({ confirmName: z.string(), password: z.string().min(1, "Enter your password.") });

/** Permanently deletes the organisation and all of its data. */
export async function deleteOrganization(ctx: Ctx, input: unknown) {
  authorize(ctx, "data.delete");
  if (!ctx.userId) throw new ForbiddenError();
  const d = parseInput(deleteOrgInput, input);
  const [org, user] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { id: true, name: true } }),
    prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { passwordHash: true, email: true } }),
  ]);
  if (d.confirmName.trim() !== org.name) throw new ValidationError("Type the organisation name exactly to confirm.", { confirmName: ["Does not match"] });
  if (!(await verifyPassword(d.password, user.passwordHash))) throw new ValidationError("Incorrect password.", { password: ["Incorrect password"] });

  const files = await prisma.attachment.findMany({ where: { organizationId: org.id }, select: { storageKey: true } });
  // Platform-level audit record (organizationId null so it survives the cascade).
  await audit({ organizationId: null, userId: ctx.userId, actorType: "USER", ip: ctx.ip, userAgent: ctx.userAgent }, "organization.deleted", { type: "Organization", id: org.id }, { name: org.name, files: files.length });
  // Deals and leads reference stages with ON DELETE RESTRICT, so remove them before the cascade.
  await prisma.$transaction(
    async (tx) => {
      await tx.deal.deleteMany({ where: { organizationId: org.id } });
      await tx.lead.deleteMany({ where: { organizationId: org.id } });
      await tx.organization.delete({ where: { id: org.id } });
    },
    { timeout: 120_000 },
  );
  for (const f of files) {
    try {
      await deleteObject(f.storageKey);
    } catch (error) {
      console.error("[org-delete] could not delete stored file:", (error as Error).message);
    }
  }
  return { deleted: org.name };
}

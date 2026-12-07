/**
 * Lead capture form management (builder, settings, submissions list). Tenant-scoped and
 * permission-checked: `forms.read` to view, `forms.manage` to change. No next/* imports.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Prisma, SubmissionStatus } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit } from "@/server/audit";
import { getCustomFieldDefs } from "@/server/services/custom-field.service";
import { DEFAULT_SUCCESS_MESSAGE } from "@/server/services/form-submission.service";
import { defaultFormFields, readStoredFields, validateFormFields } from "@/server/forms/fields";
import { parseAllowedDomains } from "@/server/forms/domains";
import { slugify } from "@/lib/utils-shared";

export const SUBMISSION_STATUSES = ["ACCEPTED", "DUPLICATE", "SPAM", "REJECTED"] as const;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

const nameSchema = z.string().trim().min(2, "Name must be at least 2 characters.").max(120, "Name must be at most 120 characters.");

export const createFormSchema = z.object({
  name: nameSchema,
  description: optionalText(1000),
});

export const formSettingsSchema = z
  .object({
    name: nameSchema,
    description: optionalText(1000),
    status: z.enum(["ACTIVE", "INACTIVE"]),
    submitLabel: z.string().trim().min(1, "Button label is required.").max(60, "Must be at most 60 characters."),
    successMessage: optionalText(2000),
    redirectUrl: optionalText(1000).refine((v) => {
      if (!v) return true;
      try {
        return /^https?:$/.test(new URL(v).protocol);
      } catch {
        return false;
      }
    }, "Enter a full URL starting with https://"),
    sourceId: z.string().optional().nullable().transform((v) => v || null),
    defaultStageId: z.string().optional().nullable().transform((v) => v || null),
    defaultTagIds: z.array(z.string()).max(20, "At most 20 tags.").optional().default([]),
    assignment: z.enum(["auto", "user", "none"]),
    assignToUserId: z.string().optional().nullable().transform((v) => v || null),
    enableHoneypot: z.boolean(),
    requireConsent: z.boolean(),
    consentText: optionalText(1000),
    allowedDomains: z.union([z.string().max(5000), z.array(z.string().max(255)).max(100)]).optional().default([]),
  })
  .superRefine((v, ctx) => {
    if (v.requireConsent && !v.consentText) ctx.addIssue({ code: "custom", path: ["consentText"], message: "Write the consent text visitors must accept." });
    if (v.assignment === "user" && !v.assignToUserId) ctx.addIssue({ code: "custom", path: ["assignToUserId"], message: "Choose a team member." });
  });
export type FormSettingsInput = z.input<typeof formSettingsSchema>;

const listSchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional().catch(undefined),
});

const submissionListSchema = z.object({
  status: z.enum(SUBMISSION_STATUSES).optional().catch(undefined),
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce.number().int().min(10).max(100).catch(25),
});

// ───────────────────────────── Helpers ─────────────────────────────

async function getOwnForm(db: TenantDb, id: string) {
  const form = await db.form.findFirst({ where: { id } });
  if (!form) throw new NotFoundError("Form");
  return form;
}

/** Globally unique, unguessable slug: "website-contact-form-k3x9qa". */
async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name, 40) || "form";
  for (let i = 0; i < 8; i++) {
    const suffix = randomBytes(6).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6).padEnd(6, "0");
    const slug = `${base}-${suffix}`;
    if (!(await prisma.form.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
  throw new Error("Could not generate a unique form slug");
}

function firstError(errors: Record<string, string[]>): string {
  const [key, messages] = Object.entries(errors)[0] ?? [];
  if (!key || !messages?.length) return "Please check the form.";
  return messages[0]!;
}

// ───────────────────────────── Queries ─────────────────────────────

export async function listForms(ctx: Ctx, params: Record<string, unknown> = {}) {
  authorize(ctx, "forms.read");
  const p = listSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.FormWhereInput = {
    ...(p.status ? { status: p.status } : {}),
    ...(p.q ? { OR: [{ name: { contains: p.q, mode: "insensitive" } }, { slug: { contains: p.q.toLowerCase() } }] } : {}),
  };
  const forms = await db.form.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true, name: true, slug: true, description: true, status: true, submissionCount: true, createdAt: true, updatedAt: true },
    take: 500,
  });
  const last = forms.length
    ? await db.formSubmission.groupBy({
        by: ["formId"],
        where: { formId: { in: forms.map((f) => f.id) }, status: { in: ["ACCEPTED", "DUPLICATE"] } },
        _max: { createdAt: true },
      })
    : [];
  const lastMap = new Map(last.map((l) => [l.formId, l._max.createdAt]));
  return forms.map((f) => ({ ...f, lastSubmissionAt: lastMap.get(f.id) ?? null }));
}

export async function getForm(ctx: Ctx, id: string) {
  authorize(ctx, "forms.read");
  const form = await getOwnForm(tenantDb(ctx.organizationId), id);
  return { form, fields: readStoredFields(form.fields) };
}

/** Option lists for the builder & settings (stages, sources, tags, members, lead custom fields). */
export async function getFormEditorOptions(ctx: Ctx) {
  authorize(ctx, "forms.read");
  const db = tenantDb(ctx.organizationId);
  const [stages, sources, tags, members, customFields] = await Promise.all([
    db.leadStage.findMany({ orderBy: { position: "asc" }, select: { id: true, name: true, isDefault: true, type: true } }),
    db.leadSource.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.tag.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
    prisma.membership.findMany({
      where: { organizationId: ctx.organizationId, status: "ACTIVE" },
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    getCustomFieldDefs(ctx, "LEAD"),
  ]);
  return {
    stages,
    sources,
    tags,
    members: members.map((m) => ({ id: m.userId, name: m.user.name })),
    customFields: customFields.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, required: d.required })),
  };
}

export async function listFormSubmissions(ctx: Ctx, formId: string, params: Record<string, unknown> = {}) {
  authorize(ctx, "forms.read");
  const p = submissionListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  await getOwnForm(db, formId);
  const where: Prisma.FormSubmissionWhereInput = { formId, ...(p.status ? { status: p.status } : {}) };
  const [rows, total, grouped] = await Promise.all([
    db.formSubmission.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: { lead: { select: { id: true, firstName: true, lastName: true, status: true } } },
    }),
    db.formSubmission.count({ where }),
    db.formSubmission.groupBy({ by: ["status"], where: { formId }, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(SUBMISSION_STATUSES.map((s) => [s, 0])) as Record<SubmissionStatus, number>;
  for (const g of grouped) counts[g.status] = g._count._all;
  return { rows, total, page: p.page, pageSize: p.pageSize, status: p.status ?? null, counts };
}

// ───────────────────────────── Mutations ─────────────────────────────

export async function createForm(ctx: Ctx, input: unknown) {
  authorize(ctx, "forms.manage");
  const data = parseInput(createFormSchema, input);
  const db = tenantDb(ctx.organizationId);
  const source = await db.leadSource.findFirst({ where: { name: "Website Form" }, select: { id: true } });
  const form = await db.form.create({
    data: {
      organizationId: ctx.organizationId,
      name: data.name,
      description: data.description,
      slug: await uniqueSlug(data.name),
      fields: defaultFormFields() as unknown as Prisma.InputJsonValue,
      submitLabel: "Submit",
      successMessage: DEFAULT_SUCCESS_MESSAGE,
      sourceId: source?.id ?? null,
      autoAssign: true,
      enableHoneypot: true,
      createdById: ctx.userId,
    },
  });
  await audit(ctx, "form.created", { type: "Form", id: form.id }, { name: form.name, slug: form.slug });
  return form;
}

export async function saveFormFields(ctx: Ctx, id: string, fieldsInput: unknown) {
  authorize(ctx, "forms.manage");
  const db = tenantDb(ctx.organizationId);
  await getOwnForm(db, id);
  const defs = await getCustomFieldDefs(ctx, "LEAD");
  const { fields, errors } = validateFormFields(fieldsInput, defs);
  if (Object.keys(errors).length) throw new ValidationError(firstError(errors), errors);
  const form = await db.form.update({ where: { id }, data: { fields: fields as unknown as Prisma.InputJsonValue } });
  await audit(ctx, "form.fields_updated", { type: "Form", id }, { fields: fields.length });
  return { form, fields };
}

export async function saveFormSettings(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "forms.manage");
  const data = parseInput(formSettingsSchema, input);
  const db = tenantDb(ctx.organizationId);
  await getOwnForm(db, id);

  const { domains, invalid } = parseAllowedDomains(data.allowedDomains);
  if (invalid.length) throw new ValidationError(`Not a valid domain: ${invalid[0]}`, { allowedDomains: [`Not a valid domain: ${invalid.join(", ")}`] });
  if (domains.length > 50) throw new ValidationError("At most 50 allowed domains.", { allowedDomains: ["At most 50 allowed domains."] });

  const tagIds = [...new Set(data.defaultTagIds)];
  const [source, stage, tagCount, member] = await Promise.all([
    data.sourceId ? db.leadSource.findFirst({ where: { id: data.sourceId }, select: { id: true } }) : null,
    data.defaultStageId ? db.leadStage.findFirst({ where: { id: data.defaultStageId }, select: { id: true } }) : null,
    tagIds.length ? db.tag.count({ where: { id: { in: tagIds } } }) : 0,
    data.assignment === "user" && data.assignToUserId
      ? prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: data.assignToUserId, status: "ACTIVE" }, select: { userId: true } })
      : null,
  ]);
  if (data.sourceId && !source) throw new ValidationError("Unknown lead source.", { sourceId: ["Unknown lead source"] });
  if (data.defaultStageId && !stage) throw new ValidationError("Unknown stage.", { defaultStageId: ["Unknown stage"] });
  if (tagCount !== tagIds.length) throw new ValidationError("Unknown tag.", { defaultTagIds: ["Unknown tag"] });
  if (data.assignment === "user" && !member) throw new ValidationError("Choose an active team member.", { assignToUserId: ["Not an active member"] });

  const form = await db.form.update({
    where: { id },
    data: {
      name: data.name,
      description: data.description,
      status: data.status,
      submitLabel: data.submitLabel,
      successMessage: data.successMessage,
      redirectUrl: data.redirectUrl,
      sourceId: data.sourceId,
      defaultStageId: data.defaultStageId,
      defaultTagIds: tagIds,
      assignToUserId: data.assignment === "user" ? data.assignToUserId : null,
      autoAssign: data.assignment === "auto",
      enableHoneypot: data.enableHoneypot,
      requireConsent: data.requireConsent,
      consentText: data.consentText,
      allowedDomains: domains,
    },
  });
  await audit(ctx, "form.settings_updated", { type: "Form", id }, { status: form.status, allowedDomains: domains.length });
  return form;
}

export async function setFormStatus(ctx: Ctx, id: string, status: "ACTIVE" | "INACTIVE") {
  authorize(ctx, "forms.manage");
  const value = z.enum(["ACTIVE", "INACTIVE"]).parse(status);
  const db = tenantDb(ctx.organizationId);
  await getOwnForm(db, id);
  const form = await db.form.update({ where: { id }, data: { status: value } });
  await audit(ctx, value === "ACTIVE" ? "form.activated" : "form.deactivated", { type: "Form", id });
  return form;
}

/** Copies a form's fields and settings into a new, inactive form. */
export async function duplicateForm(ctx: Ctx, id: string) {
  authorize(ctx, "forms.manage");
  const db = tenantDb(ctx.organizationId);
  const src = await getOwnForm(db, id);
  const name = `${src.name} (copy)`.slice(0, 120);
  const copy = await db.form.create({
    data: {
      organizationId: ctx.organizationId,
      name,
      slug: await uniqueSlug(src.name),
      description: src.description,
      status: "INACTIVE",
      fields: src.fields as Prisma.InputJsonValue,
      submitLabel: src.submitLabel,
      successMessage: src.successMessage,
      redirectUrl: src.redirectUrl,
      sourceId: src.sourceId,
      defaultStageId: src.defaultStageId,
      defaultTagIds: src.defaultTagIds,
      assignToUserId: src.assignToUserId,
      autoAssign: src.autoAssign,
      enableHoneypot: src.enableHoneypot,
      requireConsent: src.requireConsent,
      consentText: src.consentText,
      allowedDomains: src.allowedDomains,
      createdById: ctx.userId,
    },
  });
  await audit(ctx, "form.duplicated", { type: "Form", id: copy.id }, { from: id });
  return copy;
}

/** Deletes a form and its submissions. Leads created from it are kept. */
export async function deleteForm(ctx: Ctx, id: string) {
  authorize(ctx, "forms.manage");
  const db = tenantDb(ctx.organizationId);
  const form = await getOwnForm(db, id);
  await db.form.delete({ where: { id } });
  await audit(ctx, "form.deleted", { type: "Form", id }, { name: form.name, slug: form.slug, submissions: form.submissionCount });
}

import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb } from "@/server/db";
import { authorize, can, type Ctx } from "@/server/context";
import { NotFoundError, ValidationError } from "@/server/errors";
import { parseInput } from "@/server/validation";
import { audit, diffFields } from "@/server/audit";
import { withEvents } from "@/server/events/events";
import { logActivity } from "@/server/services/activity.service";
import { getCustomFieldDefs, sanitizeCustomFields } from "@/server/services/custom-field.service";
import { normalizeEmail, normalizePhone } from "@/lib/utils-shared";
import { validateGstin } from "@/lib/gst";

const str = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const email = z
  .string()
  .trim()
  .max(320)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null))
  .refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email.");
const gstin = str(15)
  .transform((v) => (v ? v.toUpperCase() : null))
  .refine((v) => !v || validateGstin(v).valid, "Invalid GSTIN.");

export const contactInputSchema = z.object({
  firstName: z.string({ error: "First name is required." }).trim().min(1, "First name is required.").max(100),
  lastName: str(100),
  email,
  phone: str(32),
  jobTitle: str(120),
  companyId: z.string().optional().nullable(),
  ownerId: z.string().optional().nullable(),
  sourceId: z.string().optional().nullable(),
  addressLine1: str(200),
  addressLine2: str(200),
  city: str(100),
  state: str(100),
  country: str(100),
  postalCode: str(20),
  stateCode: str(2),
  gstin,
  lifecycleStage: z.enum(["PROSPECT", "CUSTOMER", "CHURNED"]).optional(),
  emailOptIn: z.boolean().optional(),
  whatsappOptIn: z.boolean().optional(),
  description: str(5000),
  customFields: z.record(z.string(), z.unknown()).optional(),
  tagIds: z.array(z.string()).max(50).optional(),
});

export const companyInputSchema = z.object({
  name: z.string({ error: "Company name is required." }).trim().min(1, "Company name is required.").max(200),
  domain: str(200),
  industry: str(100),
  size: str(40),
  annualRevenue: z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === "" || v === null || v === undefined ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "Must be a positive number."),
  email,
  phone: str(32),
  website: str(300),
  addressLine1: str(200),
  addressLine2: str(200),
  city: str(100),
  state: str(100),
  country: str(100),
  postalCode: str(20),
  stateCode: str(2),
  gstin,
  ownerId: z.string().optional().nullable(),
  lifecycleStage: z.enum(["PROSPECT", "CUSTOMER", "CHURNED"]).optional(),
  description: str(5000),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

export const contactListSchema = z.object({
  q: z.string().trim().max(200).optional(),
  companyId: z.string().optional(),
  ownerId: z.string().optional(),
  lifecycle: z.enum(["PROSPECT", "CUSTOMER", "CHURNED"]).optional(),
  tagId: z.string().optional(),
  archived: z.enum(["1"]).optional(),
  sort: z.enum(["createdAt", "updatedAt", "firstName", "lastActivityAt"]).default("createdAt"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25),
});

export const companyListSchema = z.object({
  q: z.string().trim().max(200).optional(),
  ownerId: z.string().optional(),
  lifecycle: z.enum(["PROSPECT", "CUSTOMER", "CHURNED"]).optional(),
  industry: z.string().optional(),
  archived: z.enum(["1"]).optional(),
  sort: z.enum(["createdAt", "updatedAt", "name", "lastActivityAt"]).default("name"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(25),
});

async function assertMember(ctx: Ctx, userId: string | null | undefined) {
  if (!userId) return;
  const m = await prisma.membership.findFirst({ where: { organizationId: ctx.organizationId, userId, status: "ACTIVE" } });
  if (!m) throw new ValidationError("Owner must be an active team member.", { ownerId: ["Not an active member"] });
}

async function assertCompany(db: TenantDb, id: string | null | undefined) {
  if (id && !(await db.company.findFirst({ where: { id }, select: { id: true } }))) {
    throw new ValidationError("Unknown company.", { companyId: ["Unknown company"] });
  }
}

/** Lifetime value (payments received) and outstanding balance for a contact or company. */
export async function customerFinancials(db: TenantDb, where: { contactId: string } | { companyId: string }) {
  const [paid, outstanding, invoiceCount] = await Promise.all([
    db.payment.aggregate({ where: { invoice: where }, _sum: { amount: true } }),
    db.invoice.aggregate({ where: { ...where, status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, _sum: { balanceDue: true } }),
    db.invoice.count({ where: { ...where, status: { not: "VOID" } } }),
  ]);
  return {
    lifetimeValue: Number(paid._sum.amount ?? 0),
    outstanding: Number(outstanding._sum.balanceDue ?? 0),
    invoiceCount,
  };
}

// ───────────────────────────── Contacts ─────────────────────────────

export function buildContactWhere(ctx: Ctx, p: z.infer<typeof contactListSchema>): Prisma.ContactWhereInput {
  const where: Prisma.ContactWhereInput = { archivedAt: p.archived ? { not: null } : null };
  if (p.companyId) where.companyId = p.companyId;
  if (p.ownerId === "me") where.ownerId = ctx.userId;
  else if (p.ownerId === "unassigned") where.ownerId = null;
  else if (p.ownerId) where.ownerId = p.ownerId;
  if (p.lifecycle) where.lifecycleStage = p.lifecycle;
  if (p.tagId) where.tags = { some: { tagId: p.tagId } };
  if (p.q) {
    const digits = p.q.replace(/\D/g, "");
    where.OR = [
      { firstName: { contains: p.q, mode: "insensitive" } },
      { lastName: { contains: p.q, mode: "insensitive" } },
      { email: { contains: p.q, mode: "insensitive" } },
      { city: { contains: p.q, mode: "insensitive" } },
      { company: { name: { contains: p.q, mode: "insensitive" } } },
      ...(digits.length >= 4 ? [{ phoneNormalized: { contains: digits } }] : []),
    ];
  }
  return where;
}

export async function listContacts(ctx: Ctx, params: z.input<typeof contactListSchema>) {
  authorize(ctx, "contacts.read");
  const p = contactListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where = buildContactWhere(ctx, p);
  const [rows, total] = await Promise.all([
    db.contact.findMany({
      where,
      orderBy: [{ [p.sort]: p.sort === "lastActivityAt" ? { sort: p.dir, nulls: "last" } : p.dir }, { id: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        company: { select: { id: true, name: true } },
        owner: { select: { id: true, name: true } },
        tags: { include: { tag: { select: { id: true, name: true, color: true } } } },
        _count: { select: { deals: true } },
      },
    }),
    db.contact.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize, params: p };
}

export async function getContact(ctx: Ctx, id: string) {
  authorize(ctx, "contacts.read");
  const db = tenantDb(ctx.organizationId);
  const contact = await db.contact.findFirst({
    where: { id },
    include: {
      company: true,
      owner: { select: { id: true, name: true, email: true } },
      source: true,
      tags: { include: { tag: true } },
      convertedFromLead: { select: { id: true, createdAt: true } },
      deals: {
        include: { stage: { select: { name: true, color: true } }, owner: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      },
      invoices: { orderBy: { issueDate: "desc" }, take: 20 },
      quotations: { orderBy: { issueDate: "desc" }, take: 20 },
    },
  });
  if (!contact) throw new NotFoundError("Contact");
  const financials = await customerFinancials(db, { contactId: id });
  return { contact, financials };
}

export async function createContact(ctx: Ctx, input: unknown) {
  authorize(ctx, "contacts.write");
  const data = parseInput(contactInputSchema, input);
  const db = tenantDb(ctx.organizationId);
  await Promise.all([assertMember(ctx, data.ownerId), assertCompany(db, data.companyId)]);
  const defs = await getCustomFieldDefs(ctx, "CONTACT");
  const customFields = sanitizeCustomFields(defs, data.customFields);
  const { tagIds, customFields: _cf, ...fields } = data;
  const isCustomer = fields.lifecycleStage === "CUSTOMER";
  const contact = await withEvents(ctx, async (tx, emit) => {
    const c = await tx.contact.create({
      data: {
        ...fields,
        organizationId: ctx.organizationId,
        ownerId: fields.ownerId ?? ctx.userId,
        emailNormalized: normalizeEmail(fields.email),
        phoneNormalized: normalizePhone(fields.phone),
        emailOptInAt: fields.emailOptIn ? new Date() : null,
        whatsappOptInAt: fields.whatsappOptIn ? new Date() : null,
        customerSince: isCustomer ? new Date() : null,
        customFields: customFields as Prisma.InputJsonValue,
        createdById: ctx.userId,
        tags: tagIds?.length ? { create: [...new Set(tagIds)].map((tagId) => ({ tagId })) } : undefined,
      },
    });
    await logActivity(tx, ctx, { type: "CREATED", title: "Contact created", contactId: c.id });
    await emit({ type: "contact.created", entityType: "contact", entityId: c.id, payload: { contactId: c.id } });
    if (isCustomer) await emit({ type: "customer.created", entityType: "contact", entityId: c.id, payload: { contactId: c.id, companyId: c.companyId } });
    return c;
  });
  return contact;
}

const CONTACT_FIELDS = [
  "firstName", "lastName", "email", "phone", "jobTitle", "companyId", "ownerId", "sourceId", "addressLine1", "addressLine2",
  "city", "state", "country", "postalCode", "stateCode", "gstin", "lifecycleStage", "emailOptIn", "whatsappOptIn", "description",
] as const;

export async function updateContact(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "contacts.write");
  const data = parseInput(contactInputSchema.partial(), input);
  const db = tenantDb(ctx.organizationId);
  const before = await db.contact.findFirst({ where: { id } });
  if (!before) throw new NotFoundError("Contact");
  await Promise.all([assertMember(ctx, data.ownerId), assertCompany(db, data.companyId)]);
  const patch: Record<string, unknown> = {};
  for (const k of CONTACT_FIELDS) if (k in data) patch[k] = (data as Record<string, unknown>)[k];
  if ("email" in patch) patch.emailNormalized = normalizeEmail(patch.email as string | null);
  if ("phone" in patch) patch.phoneNormalized = normalizePhone(patch.phone as string | null);
  if (data.emailOptIn && !before.emailOptIn) patch.emailOptInAt = new Date();
  if (data.whatsappOptIn && !before.whatsappOptIn) patch.whatsappOptInAt = new Date();
  const becameCustomer = data.lifecycleStage === "CUSTOMER" && before.lifecycleStage !== "CUSTOMER";
  if (becameCustomer) patch.customerSince = before.customerSince ?? new Date();
  if (data.customFields) {
    const defs = await getCustomFieldDefs(ctx, "CONTACT");
    patch.customFields = sanitizeCustomFields(defs, data.customFields, { partial: true, existing: before.customFields as Record<string, unknown> });
  }
  return withEvents(ctx, async (tx, emit) => {
    const c = await tx.contact.update({ where: { id }, data: patch as Prisma.ContactUncheckedUpdateInput });
    if (data.tagIds) {
      await tx.contactTag.deleteMany({ where: { contactId: id, tagId: { notIn: data.tagIds } } });
      if (data.tagIds.length) await tx.contactTag.createMany({ data: data.tagIds.map((tagId) => ({ contactId: id, tagId })), skipDuplicates: true });
    }
    const changes = diffFields(before as unknown as Record<string, unknown>, c as unknown as Record<string, unknown>, [...CONTACT_FIELDS]);
    if (Object.keys(changes).length) {
      await logActivity(tx, ctx, {
        type: "UPDATED",
        title: `Updated ${Object.keys(changes).map((k) => k.replace(/([A-Z])/g, " $1").toLowerCase()).join(", ")}`,
        contactId: id,
        metadata: { changes },
      });
      await emit({ type: "contact.updated", entityType: "contact", entityId: id, payload: { contactId: id, changes: Object.keys(changes) } });
    }
    if (becameCustomer) await emit({ type: "customer.created", entityType: "contact", entityId: id, payload: { contactId: id, companyId: c.companyId } });
    return c;
  });
}

export async function archiveContact(ctx: Ctx, id: string, archived: boolean) {
  authorize(ctx, "contacts.delete");
  const db = tenantDb(ctx.organizationId);
  const res = await db.contact.updateMany({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
  if (!res.count) throw new NotFoundError("Contact");
  await audit(ctx, archived ? "contact.archived" : "contact.restored", { type: "Contact", id });
}

/** Permanently deletes a contact and its personal data (conversations, messages, timeline). */
export async function deleteContact(ctx: Ctx, id: string) {
  authorize(ctx, "contacts.delete");
  const db = tenantDb(ctx.organizationId);
  const c = await db.contact.findFirst({ where: { id } });
  if (!c) throw new NotFoundError("Contact");
  await db.$transaction(async (tx) => {
    // Unlink the originating lead's PII copy is kept on the lead record; remove the link only.
    await tx.lead.updateMany({ where: { convertedContactId: id }, data: { convertedContactId: null } });
    await tx.contact.delete({ where: { id } });
  });
  await audit(ctx, "contact.deleted", { type: "Contact", id }, { email: c.email });
}

export async function exportContactRows(ctx: Ctx, params: z.input<typeof contactListSchema>) {
  authorize(ctx, "contacts.export");
  const p = contactListSchema.parse({ ...params, page: 1, pageSize: 200 });
  const db = tenantDb(ctx.organizationId);
  const all = await db.contact.findMany({
    where: buildContactWhere(ctx, p),
    include: { company: { select: { name: true } }, owner: { select: { name: true } }, tags: { include: { tag: true } } },
    orderBy: { createdAt: "asc" },
    take: 50_000,
  });
  await audit(ctx, "contact.exported", { type: "Contact" }, { count: all.length });
  return all.map((c) => ({
    id: c.id,
    firstName: c.firstName,
    lastName: c.lastName ?? "",
    email: c.email ?? "",
    phone: c.phone ?? "",
    company: c.company?.name ?? "",
    jobTitle: c.jobTitle ?? "",
    city: c.city ?? "",
    state: c.state ?? "",
    country: c.country ?? "",
    lifecycle: c.lifecycleStage,
    owner: c.owner?.name ?? "",
    emailOptIn: c.emailOptIn,
    whatsappOptIn: c.whatsappOptIn,
    tags: c.tags.map((t) => t.tag.name).join(", "),
    createdAt: c.createdAt.toISOString(),
  }));
}

// ───────────────────────────── Companies ─────────────────────────────

export async function listCompanies(ctx: Ctx, params: z.input<typeof companyListSchema>) {
  authorize(ctx, "contacts.read");
  const p = companyListSchema.parse(params);
  const db = tenantDb(ctx.organizationId);
  const where: Prisma.CompanyWhereInput = { archivedAt: p.archived ? { not: null } : null };
  if (p.ownerId === "me") where.ownerId = ctx.userId;
  else if (p.ownerId) where.ownerId = p.ownerId;
  if (p.lifecycle) where.lifecycleStage = p.lifecycle;
  if (p.industry) where.industry = p.industry;
  if (p.q) {
    where.OR = [
      { name: { contains: p.q, mode: "insensitive" } },
      { domain: { contains: p.q, mode: "insensitive" } },
      { city: { contains: p.q, mode: "insensitive" } },
      { gstin: { contains: p.q, mode: "insensitive" } },
    ];
  }
  const [rows, total] = await Promise.all([
    db.company.findMany({
      where,
      orderBy: [{ [p.sort]: p.sort === "lastActivityAt" ? { sort: p.dir, nulls: "last" } : p.dir }, { id: "asc" }],
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      include: {
        owner: { select: { id: true, name: true } },
        _count: { select: { contacts: true, deals: { where: { status: "OPEN" } } } },
      },
    }),
    db.company.count({ where }),
  ]);
  return { rows, total, page: p.page, pageSize: p.pageSize, params: p };
}

export async function getCompany(ctx: Ctx, id: string) {
  authorize(ctx, "contacts.read");
  const db = tenantDb(ctx.organizationId);
  const company = await db.company.findFirst({
    where: { id },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      contacts: { where: { archivedAt: null }, orderBy: { firstName: "asc" } },
      deals: { include: { stage: { select: { name: true, color: true } }, owner: { select: { name: true } } }, orderBy: { createdAt: "desc" } },
      invoices: { orderBy: { issueDate: "desc" }, take: 20 },
      quotations: { orderBy: { issueDate: "desc" }, take: 20 },
    },
  });
  if (!company) throw new NotFoundError("Company");
  const financials = await customerFinancials(db, { companyId: id });
  return { company, financials };
}

const COMPANY_FIELDS = [
  "name", "domain", "industry", "size", "annualRevenue", "email", "phone", "website", "addressLine1", "addressLine2", "city",
  "state", "country", "postalCode", "stateCode", "gstin", "ownerId", "lifecycleStage", "description",
] as const;

export async function createCompany(ctx: Ctx, input: unknown) {
  authorize(ctx, "contacts.write");
  const data = parseInput(companyInputSchema, input);
  await assertMember(ctx, data.ownerId);
  const defs = await getCustomFieldDefs(ctx, "COMPANY");
  const customFields = sanitizeCustomFields(defs, data.customFields);
  const { customFields: _cf, ...fields } = data;
  return withEvents(ctx, async (tx, emit) => {
    const c = await tx.company.create({
      data: {
        ...fields,
        organizationId: ctx.organizationId,
        stateCode: fields.stateCode ?? (fields.gstin ? fields.gstin.slice(0, 2) : null),
        ownerId: fields.ownerId ?? ctx.userId,
        customerSince: fields.lifecycleStage === "CUSTOMER" ? new Date() : null,
        customFields: customFields as Prisma.InputJsonValue,
        createdById: ctx.userId,
      },
    });
    await logActivity(tx, ctx, { type: "CREATED", title: "Company created", companyId: c.id });
    await emit({ type: "company.created", entityType: "company", entityId: c.id, payload: { companyId: c.id } });
    return c;
  });
}

export async function updateCompany(ctx: Ctx, id: string, input: unknown) {
  authorize(ctx, "contacts.write");
  const data = parseInput(companyInputSchema.partial(), input);
  const db = tenantDb(ctx.organizationId);
  const before = await db.company.findFirst({ where: { id } });
  if (!before) throw new NotFoundError("Company");
  await assertMember(ctx, data.ownerId);
  const patch: Record<string, unknown> = {};
  for (const k of COMPANY_FIELDS) if (k in data) patch[k] = (data as Record<string, unknown>)[k];
  if (data.gstin && !data.stateCode) patch.stateCode = data.gstin.slice(0, 2);
  if (data.lifecycleStage === "CUSTOMER" && before.lifecycleStage !== "CUSTOMER") patch.customerSince = before.customerSince ?? new Date();
  if (data.customFields) {
    const defs = await getCustomFieldDefs(ctx, "COMPANY");
    patch.customFields = sanitizeCustomFields(defs, data.customFields, { partial: true, existing: before.customFields as Record<string, unknown> });
  }
  return withEvents(ctx, async (tx) => {
    const c = await tx.company.update({ where: { id }, data: patch as Prisma.CompanyUncheckedUpdateInput });
    const changes = diffFields(before as unknown as Record<string, unknown>, c as unknown as Record<string, unknown>, [...COMPANY_FIELDS]);
    if (Object.keys(changes).length) {
      await logActivity(tx, ctx, {
        type: "UPDATED",
        title: `Updated ${Object.keys(changes).map((k) => k.replace(/([A-Z])/g, " $1").toLowerCase()).join(", ")}`,
        companyId: id,
        metadata: { changes },
      });
    }
    return c;
  });
}

export async function archiveCompany(ctx: Ctx, id: string, archived: boolean) {
  authorize(ctx, "contacts.delete");
  const res = await tenantDb(ctx.organizationId).company.updateMany({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
  if (!res.count) throw new NotFoundError("Company");
  await audit(ctx, archived ? "company.archived" : "company.restored", { type: "Company", id });
}

export async function deleteCompany(ctx: Ctx, id: string) {
  authorize(ctx, "contacts.delete");
  const db = tenantDb(ctx.organizationId);
  const c = await db.company.findFirst({ where: { id } });
  if (!c) throw new NotFoundError("Company");
  await db.company.delete({ where: { id } });
  await audit(ctx, "company.deleted", { type: "Company", id }, { name: c.name });
}

export async function companyOptions(ctx: Ctx, q?: string) {
  if (!can(ctx, "contacts.read")) return [];
  return tenantDb(ctx.organizationId).company.findMany({
    where: { archivedAt: null, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: 50,
  });
}

export async function contactOptions(ctx: Ctx, q?: string) {
  if (!can(ctx, "contacts.read")) return [];
  return tenantDb(ctx.organizationId).contact.findMany({
    where: {
      archivedAt: null,
      ...(q
        ? { OR: [{ firstName: { contains: q, mode: "insensitive" } }, { lastName: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] }
        : {}),
    },
    select: { id: true, firstName: true, lastName: true, email: true, companyId: true },
    orderBy: { firstName: "asc" },
    take: 50,
  });
}

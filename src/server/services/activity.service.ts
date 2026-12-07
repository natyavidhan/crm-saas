import type { ActivityType, Prisma } from "@/generated/prisma/client";
import { tenantDb, type TenantDb, type TenantTx } from "@/server/db";
import { can, ownershipFilter, type Ctx } from "@/server/context";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { audit } from "@/server/audit";

export interface ActivityInput {
  type: ActivityType;
  title: string;
  body?: string | null;
  metadata?: Record<string, unknown>;
  leadId?: string | null;
  contactId?: string | null;
  companyId?: string | null;
  dealId?: string | null;
  occurredAt?: Date;
}

/** Appends to the unified timeline and bumps `lastActivityAt` on the related records. */
export async function logActivity(tx: TenantTx | TenantDb, ctx: Ctx, input: ActivityInput) {
  const now = input.occurredAt ?? new Date();
  const activity = await tx.activity.create({
    data: {
      type: input.type,
      title: input.title.slice(0, 300),
      body: input.body ?? null,
      metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      actorId: ctx.userId,
      actorType: ctx.actorType,
      leadId: input.leadId ?? null,
      contactId: input.contactId ?? null,
      companyId: input.companyId ?? null,
      dealId: input.dealId ?? null,
      occurredAt: now,
    } as Prisma.ActivityUncheckedCreateInput,
  });
  const touch = { lastActivityAt: now };
  // Sequential on purpose: `tx` may be an interactive transaction, which runs one query at a time.
  if (input.leadId) await tx.lead.updateMany({ where: { id: input.leadId }, data: touch });
  if (input.contactId) await tx.contact.updateMany({ where: { id: input.contactId }, data: touch });
  if (input.companyId) await tx.company.updateMany({ where: { id: input.companyId }, data: touch });
  if (input.dealId) await tx.deal.updateMany({ where: { id: input.dealId }, data: touch });
  return activity;
}

export type TimelineTarget = { leadId: string } | { contactId: string } | { companyId: string } | { dealId: string };

/** Verifies the caller may see the record the timeline/note belongs to. */
export async function assertTargetAccess(ctx: Ctx, target: TimelineTarget) {
  const db = tenantDb(ctx.organizationId);
  if ("leadId" in target) {
    const lead = await db.lead.findFirst({ where: { id: target.leadId, ...ownershipFilter(ctx, "leads") }, select: { id: true } });
    if (!lead) throw new NotFoundError("Lead");
  } else if ("dealId" in target) {
    const deal = await db.deal.findFirst({ where: { id: target.dealId, ...ownershipFilter(ctx, "deals") }, select: { id: true } });
    if (!deal) throw new NotFoundError("Deal");
  } else if ("contactId" in target) {
    if (!can(ctx, "contacts.read")) throw new ForbiddenError();
    if (!(await db.contact.findFirst({ where: { id: target.contactId }, select: { id: true } }))) throw new NotFoundError("Contact");
  } else {
    if (!can(ctx, "contacts.read")) throw new ForbiddenError();
    if (!(await db.company.findFirst({ where: { id: target.companyId }, select: { id: true } }))) throw new NotFoundError("Company");
  }
}

export async function listTimeline(ctx: Ctx, target: TimelineTarget, opts: { type?: ActivityType; limit?: number } = {}) {
  await assertTargetAccess(ctx, target);
  const db = tenantDb(ctx.organizationId);
  // A contact's timeline also includes activity on its deals and its originating lead; a company's
  // timeline includes its contacts and deals.
  let where: Prisma.ActivityWhereInput = target;
  if ("contactId" in target) {
    const contact = await db.contact.findFirst({
      where: { id: target.contactId },
      select: { convertedFromLead: { select: { id: true } }, deals: { select: { id: true } } },
    });
    where = {
      OR: [
        { contactId: target.contactId },
        ...(contact?.convertedFromLead ? [{ leadId: contact.convertedFromLead.id }] : []),
        ...(contact?.deals.length ? [{ dealId: { in: contact.deals.map((d) => d.id) } }] : []),
      ],
    };
  } else if ("companyId" in target) {
    const company = await db.company.findFirst({
      where: { id: target.companyId },
      select: { contacts: { select: { id: true } }, deals: { select: { id: true } } },
    });
    where = {
      OR: [
        { companyId: target.companyId },
        ...(company?.contacts.length ? [{ contactId: { in: company.contacts.map((c) => c.id) } }] : []),
        ...(company?.deals.length ? [{ dealId: { in: company.deals.map((d) => d.id) } }] : []),
      ],
    };
  }
  return db.activity.findMany({
    where: { ...where, ...(opts.type ? { type: opts.type } : {}) },
    orderBy: [{ isPinned: "desc" }, { occurredAt: "desc" }],
    take: Math.min(opts.limit ?? 100, 500),
    include: { actor: { select: { id: true, name: true } } },
  });
}

// ─────────────────────────────── Notes & logged interactions ───────────────────────────────

const LOGGABLE: ActivityType[] = ["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"];

export async function addNote(
  ctx: Ctx,
  target: TimelineTarget,
  input: { body: string; type?: ActivityType; title?: string; occurredAt?: Date },
) {
  await assertTargetAccess(ctx, target);
  const body = input.body.trim();
  if (!body) throw new ValidationError("Write something first.", { body: ["Required"] });
  if (body.length > 20_000) throw new ValidationError("Notes are limited to 20,000 characters.");
  const type = input.type && LOGGABLE.includes(input.type) ? input.type : "NOTE";
  const db = tenantDb(ctx.organizationId);
  const titles: Record<string, string> = {
    NOTE: "Note added",
    CALL: "Call logged",
    MEETING: "Meeting logged",
    EMAIL: "Email logged",
    WHATSAPP: "WhatsApp conversation logged",
  };
  return logActivity(db, ctx, {
    type,
    title: input.title?.trim() || titles[type]!,
    body,
    occurredAt: input.occurredAt,
    ...target,
  });
}

export async function updateNote(ctx: Ctx, activityId: string, body: string) {
  const db = tenantDb(ctx.organizationId);
  const note = await db.activity.findFirst({ where: { id: activityId } });
  if (!note || !LOGGABLE.includes(note.type)) throw new NotFoundError("Note");
  if (note.actorId !== ctx.userId && !can(ctx, "settings.manage")) throw new ForbiddenError("You can only edit your own notes.");
  if (!body.trim()) throw new ValidationError("Note cannot be empty.");
  return db.activity.update({ where: { id: activityId }, data: { body: body.trim(), metadata: { edited: true } } });
}

export async function deleteNote(ctx: Ctx, activityId: string) {
  const db = tenantDb(ctx.organizationId);
  const note = await db.activity.findFirst({ where: { id: activityId } });
  if (!note || !LOGGABLE.includes(note.type)) throw new NotFoundError("Note");
  if (note.actorId !== ctx.userId && !can(ctx, "settings.manage")) throw new ForbiddenError("You can only delete your own notes.");
  await db.activity.delete({ where: { id: activityId } });
  await audit(ctx, "note.deleted", { type: "Activity", id: activityId });
}

export async function togglePin(ctx: Ctx, activityId: string) {
  const db = tenantDb(ctx.organizationId);
  const note = await db.activity.findFirst({ where: { id: activityId } });
  if (!note) throw new NotFoundError("Activity");
  return db.activity.update({ where: { id: activityId }, data: { isPinned: !note.isPinned } });
}

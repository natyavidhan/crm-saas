import { prisma } from "@/server/db";
import { fullName, toNumber } from "@/lib/utils-shared";

export type EntityRef = { type: "lead" | "contact" | "deal" | "task" | "company"; id: string } | null;

export type ExecContext = Record<string, unknown> & {
  organization: { id: string; name: string };
  trigger: Record<string, unknown>;
  entity: EntityRef;
};

const hours = (from: Date | null | undefined, now: Date) => (from ? Math.round(((now.getTime() - from.getTime()) / 3_600_000) * 10) / 10 : null);

async function loadLead(organizationId: string, id: string) {
  const lead = await prisma.lead.findFirst({
    where: { id, organizationId },
    include: { stage: true, source: true, owner: { select: { id: true, name: true, email: true } }, tags: { include: { tag: true } } },
  });
  if (!lead) return null;
  return {
    raw: lead,
    value: {
      ...lead,
      fullName: fullName(lead.firstName, lead.lastName),
      stage: lead.stage.name,
      stageType: lead.stage.type,
      source: lead.source?.name ?? null,
      tags: lead.tags.map((t) => t.tag.name),
      tagIds: lead.tags.map((t) => t.tagId),
      estimatedValue: lead.estimatedValue ? toNumber(lead.estimatedValue) : null,
      owner: lead.owner,
    },
  };
}

async function loadContact(organizationId: string, id: string) {
  const contact = await prisma.contact.findFirst({
    where: { id, organizationId },
    include: { company: true, owner: { select: { id: true, name: true, email: true } }, tags: { include: { tag: true } } },
  });
  if (!contact) return null;
  return {
    raw: contact,
    value: {
      ...contact,
      fullName: fullName(contact.firstName, contact.lastName),
      tags: contact.tags.map((t) => t.tag.name),
      tagIds: contact.tags.map((t) => t.tagId),
      companyName: contact.company?.name ?? null,
      owner: contact.owner,
    },
  };
}

async function loadDeal(organizationId: string, id: string) {
  const deal = await prisma.deal.findFirst({
    where: { id, organizationId },
    include: { stage: true, pipeline: true, owner: { select: { id: true, name: true, email: true } } },
  });
  if (!deal) return null;
  return {
    raw: deal,
    value: { ...deal, value: toNumber(deal.value), stage: deal.stage.name, stageType: deal.stage.type, pipeline: deal.pipeline.name, probability: deal.probability ?? deal.stage.probability, owner: deal.owner },
  };
}

/** Communication signals for conditions ("previous communication status"). */
async function communication(organizationId: string, where: { contactId?: string; leadId?: string }, now: Date) {
  const conversations = await prisma.conversation.findMany({ where: { organizationId, ...where }, select: { id: true } });
  if (!conversations.length) return { lastOutboundStatus: null, hasReplied: false, outboundCount: 0, daysSinceLastContact: null };
  const ids = conversations.map((c) => c.id);
  const [lastOut, outboundCount] = await Promise.all([
    prisma.message.findFirst({ where: { conversationId: { in: ids }, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } }),
    prisma.message.count({ where: { conversationId: { in: ids }, direction: "OUTBOUND", status: { in: ["SENT", "DELIVERED", "READ", "SANDBOX"] } } }),
  ]);
  const replied = lastOut ? await prisma.message.count({ where: { conversationId: { in: ids }, direction: "INBOUND", createdAt: { gt: lastOut.createdAt } } }) : 0;
  const lastContact = lastOut?.sentAt ?? lastOut?.createdAt ?? null;
  return {
    lastOutboundStatus: lastOut?.status ?? null,
    hasReplied: replied > 0,
    outboundCount,
    daysSinceLastContact: lastContact ? Math.floor((now.getTime() - lastContact.getTime()) / 86_400_000) : null,
  };
}

/**
 * Loads a fresh snapshot of the records a workflow step can reference: lead/contact/deal/company,
 * their owner, the trigger payload, time-elapsed and communication signals.
 */
export async function buildContext(organizationId: string, entity: EntityRef, trigger: Record<string, unknown>, startedAt: Date, actorUserId?: string | null): Promise<ExecContext> {
  const now = new Date();
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { id: true, name: true } });
  const ctx: ExecContext = { organization: org, trigger, entity, now: now.toISOString() };
  let anchor: { createdAt: Date; lastActivityAt?: Date | null; stageChangedAt?: Date | null } | null = null;
  let owner: { id: string; name: string; email: string } | null = null;

  if (entity?.type === "lead") {
    const lead = await loadLead(organizationId, entity.id);
    if (lead) {
      ctx.lead = lead.value;
      owner = lead.raw.owner;
      anchor = lead.raw;
      if (lead.raw.convertedContactId) {
        const c = await loadContact(organizationId, lead.raw.convertedContactId);
        if (c) ctx.contact = c.value;
      }
      ctx.communication = await communication(organizationId, { leadId: entity.id }, now);
    }
  } else if (entity?.type === "contact") {
    const c = await loadContact(organizationId, entity.id);
    if (c) {
      ctx.contact = c.value;
      owner = c.raw.owner;
      anchor = c.raw;
      if (c.raw.company) ctx.company = c.raw.company;
      ctx.communication = await communication(organizationId, { contactId: entity.id }, now);
    }
  } else if (entity?.type === "deal") {
    const d = await loadDeal(organizationId, entity.id);
    if (d) {
      ctx.deal = d.value;
      owner = d.raw.owner;
      anchor = d.raw;
      if (d.raw.contactId) {
        const c = await loadContact(organizationId, d.raw.contactId);
        if (c) {
          ctx.contact = c.value;
          ctx.communication = await communication(organizationId, { contactId: d.raw.contactId }, now);
        }
      }
      if (d.raw.companyId) ctx.company = await prisma.company.findFirst({ where: { id: d.raw.companyId, organizationId } });
      if (d.raw.leadId) {
        const l = await loadLead(organizationId, d.raw.leadId);
        if (l) ctx.lead = l.value;
      }
    }
  } else if (entity?.type === "task") {
    const task = await prisma.task.findFirst({ where: { id: entity.id, organizationId }, include: { assignee: { select: { id: true, name: true, email: true } } } });
    if (task) {
      ctx.task = task;
      owner = task.assignee;
      anchor = task;
      if (task.leadId) {
        const l = await loadLead(organizationId, task.leadId);
        if (l) ctx.lead = l.value;
      }
      if (task.contactId) {
        const c = await loadContact(organizationId, task.contactId);
        if (c) ctx.contact = c.value;
      }
      if (task.dealId) {
        const d = await loadDeal(organizationId, task.dealId);
        if (d) ctx.deal = d.value;
      }
    }
  } else if (entity?.type === "company") {
    const company = await prisma.company.findFirst({ where: { id: entity.id, organizationId }, include: { owner: { select: { id: true, name: true, email: true } } } });
    if (company) {
      ctx.company = company;
      owner = company.owner;
      anchor = company;
    }
  }
  ctx.owner = owner;
  if (actorUserId) ctx.user = await prisma.user.findUnique({ where: { id: actorUserId }, select: { id: true, name: true, email: true } });
  else ctx.user = owner;
  ctx.elapsed = {
    sinceCreatedHours: hours(anchor?.createdAt, now),
    sinceLastActivityHours: hours(anchor?.lastActivityAt ?? null, now),
    sinceStageChangeHours: hours(anchor?.stageChangedAt ?? null, now),
    sinceTriggerHours: hours(startedAt, now),
  };
  return ctx;
}

/** Determines the primary record an event is about. */
export function entityForEvent(type: string, entityType: string | null, entityId: string | null, payload: Record<string, unknown>): EntityRef {
  const s = (k: string) => (typeof payload[k] === "string" ? (payload[k] as string) : null);
  if (type.startsWith("lead.")) return { type: "lead", id: s("leadId") ?? entityId! };
  if (type === "form.submitted") return s("leadId") ? { type: "lead", id: s("leadId")! } : s("contactId") ? { type: "contact", id: s("contactId")! } : null;
  if (type === "customer.created" || type.startsWith("contact.")) return { type: "contact", id: s("contactId") ?? entityId! };
  if (type.startsWith("deal.")) return { type: "deal", id: s("dealId") ?? entityId! };
  if (type.startsWith("task.")) return { type: "task", id: s("taskId") ?? entityId! };
  if (type === "email.received" || type === "whatsapp.received" || type.startsWith("message.") || type.startsWith("invoice.") || type.startsWith("quotation.")) {
    if (s("contactId")) return { type: "contact", id: s("contactId")! };
    if (s("leadId")) return { type: "lead", id: s("leadId")! };
    if (s("companyId")) return { type: "company", id: s("companyId")! };
    return null;
  }
  if (entityType && entityId && ["lead", "contact", "deal", "task", "company"].includes(entityType)) return { type: entityType as "lead", id: entityId };
  return null;
}

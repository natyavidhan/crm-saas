import type { Prisma, SegmentEntity } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { evaluateGroup, type ConditionGroup } from "@/server/automation/conditions";
import { fullName, toNumber } from "@/lib/utils-shared";

/** Fields offered by the segment builder (paths resolve against the record context). */
export const SEGMENT_FIELDS: Record<SegmentEntity, { path: string; label: string; type: "text" | "number" | "date" | "boolean" | "tags" | "select"; options?: string[] }[]> = {
  CONTACT: [
    { path: "contact.lifecycleStage", label: "Lifecycle stage", type: "select", options: ["PROSPECT", "CUSTOMER", "CHURNED"] },
    { path: "contact.tags", label: "Tags", type: "tags" },
    { path: "contact.city", label: "City", type: "text" },
    { path: "contact.state", label: "State", type: "text" },
    { path: "contact.country", label: "Country", type: "text" },
    { path: "contact.source", label: "Source", type: "text" },
    { path: "contact.companyName", label: "Company", type: "text" },
    { path: "contact.industry", label: "Company industry", type: "text" },
    { path: "contact.emailOptIn", label: "Email opt-in", type: "boolean" },
    { path: "contact.whatsappOptIn", label: "WhatsApp opt-in", type: "boolean" },
    { path: "contact.ownerName", label: "Relationship manager", type: "text" },
    { path: "contact.createdAt", label: "Created", type: "date" },
    { path: "contact.lastActivityAt", label: "Last activity", type: "date" },
    { path: "contact.customerSince", label: "Customer since", type: "date" },
    { path: "contact.lifetimeValue", label: "Lifetime value (₹)", type: "number" },
  ],
  LEAD: [
    { path: "lead.stage", label: "Stage", type: "text" },
    { path: "lead.source", label: "Source", type: "text" },
    { path: "lead.score", label: "Score", type: "number" },
    { path: "lead.tags", label: "Tags", type: "tags" },
    { path: "lead.city", label: "City", type: "text" },
    { path: "lead.state", label: "State", type: "text" },
    { path: "lead.country", label: "Country", type: "text" },
    { path: "lead.emailOptIn", label: "Email opt-in", type: "boolean" },
    { path: "lead.whatsappOptIn", label: "WhatsApp opt-in", type: "boolean" },
    { path: "lead.utmCampaign", label: "UTM campaign", type: "text" },
    { path: "lead.ownerName", label: "Owner", type: "text" },
    { path: "lead.createdAt", label: "Created", type: "date" },
    { path: "lead.lastActivityAt", label: "Last activity", type: "date" },
  ],
};

export interface SegmentMember {
  contactId: string | null;
  leadId: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  context: Record<string, unknown>;
}

const MAX_SCAN = 50_000;

/**
 * Evaluates a dynamic segment at call time. Records are scanned in batches and matched with the
 * shared condition evaluator, so segments are always up to date when a campaign launches.
 */
export async function evaluateSegment(organizationId: string, entity: SegmentEntity, rules: ConditionGroup, opts: { limit?: number } = {}): Promise<SegmentMember[]> {
  const limit = opts.limit ?? MAX_SCAN;
  const out: SegmentMember[] = [];
  let cursor: string | undefined;
  for (let scanned = 0; scanned < MAX_SCAN && out.length < limit; ) {
    if (entity === "CONTACT") {
      const rows = await prisma.contact.findMany({
        where: { organizationId, archivedAt: null },
        include: { tags: { include: { tag: true } }, company: true, source: true, owner: { select: { name: true } } },
        orderBy: { id: "asc" },
        take: 1000,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      });
      if (!rows.length) break;
      const ltv = await prisma.payment.groupBy({
        by: ["invoiceId"],
        where: { organizationId, invoice: { contactId: { in: rows.map((r) => r.id) } } },
        _sum: { amount: true },
      });
      const invoices = ltv.length
        ? await prisma.invoice.findMany({ where: { id: { in: ltv.map((l) => l.invoiceId) } }, select: { id: true, contactId: true } })
        : [];
      const ltvByContact = new Map<string, number>();
      for (const l of ltv) {
        const cid = invoices.find((i) => i.id === l.invoiceId)?.contactId;
        if (cid) ltvByContact.set(cid, (ltvByContact.get(cid) ?? 0) + toNumber(l._sum.amount));
      }
      for (const c of rows) {
        const context = {
          contact: {
            ...c,
            tags: c.tags.map((t) => t.tag.name),
            companyName: c.company?.name ?? null,
            industry: c.company?.industry ?? null,
            source: c.source?.name ?? null,
            ownerName: c.owner?.name ?? null,
            lifetimeValue: ltvByContact.get(c.id) ?? 0,
          },
        };
        if (evaluateGroup(rules, context)) {
          out.push({ contactId: c.id, leadId: null, name: fullName(c.firstName, c.lastName), email: c.email, phone: c.phone, emailOptIn: c.emailOptIn, whatsappOptIn: c.whatsappOptIn, context });
          if (out.length >= limit) break;
        }
      }
      scanned += rows.length;
      cursor = rows[rows.length - 1]!.id;
      if (rows.length < 1000) break;
    } else {
      const rows = await prisma.lead.findMany({
        where: { organizationId, status: "ACTIVE" },
        include: { tags: { include: { tag: true } }, stage: true, source: true, owner: { select: { name: true } } },
        orderBy: { id: "asc" },
        take: 1000,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      });
      if (!rows.length) break;
      for (const l of rows) {
        const context = {
          lead: { ...l, tags: l.tags.map((t) => t.tag.name), stage: l.stage.name, source: l.source?.name ?? null, ownerName: l.owner?.name ?? null, estimatedValue: l.estimatedValue ? toNumber(l.estimatedValue) : null },
        };
        if (evaluateGroup(rules, context)) {
          out.push({ contactId: null, leadId: l.id, name: fullName(l.firstName, l.lastName), email: l.email, phone: l.phone, emailOptIn: l.emailOptIn, whatsappOptIn: l.whatsappOptIn, context });
          if (out.length >= limit) break;
        }
      }
      scanned += rows.length;
      cursor = rows[rows.length - 1]!.id;
      if (rows.length < 1000) break;
    }
  }
  return out;
}

export function parseRules(rules: Prisma.JsonValue | null | undefined): ConditionGroup {
  const r = rules as ConditionGroup | null;
  return r && Array.isArray(r.conditions) ? { match: r.match === "any" ? "any" : "all", conditions: r.conditions } : { match: "all", conditions: [] };
}

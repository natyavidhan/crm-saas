import { tenantDb } from "@/server/db";
import { can, ownershipFilter, type Ctx } from "@/server/context";
import { fullName } from "@/lib/utils-shared";

export interface SearchResult {
  type: "lead" | "contact" | "company" | "deal";
  id: string;
  title: string;
  subtitle?: string;
  href: string;
}

/** Cross-entity search used by the command palette. Respects permissions and record ownership. */
export async function globalSearch(ctx: Ctx, rawQuery: string, limitPerType = 5): Promise<SearchResult[]> {
  const q = rawQuery.trim().slice(0, 100);
  if (q.length < 2) return [];
  const db = tenantDb(ctx.organizationId);
  const contains = { contains: q, mode: "insensitive" as const };
  const digits = q.replace(/\D/g, "");
  const tasks: Promise<SearchResult[]>[] = [];

  if (can(ctx, "leads.read.all") || can(ctx, "leads.read.own")) {
    tasks.push(
      db.lead
        .findMany({
          where: {
            ...ownershipFilter(ctx, "leads"),
            status: { not: "ARCHIVED" },
            OR: [
              { firstName: contains },
              { lastName: contains },
              { email: contains },
              { companyName: contains },
              ...(digits.length >= 4 ? [{ phoneNormalized: { contains: digits } }] : []),
            ],
          },
          take: limitPerType,
          orderBy: { updatedAt: "desc" },
          select: { id: true, firstName: true, lastName: true, email: true, companyName: true },
        })
        .then((rows) =>
          rows.map((r) => ({
            type: "lead" as const,
            id: r.id,
            title: fullName(r.firstName, r.lastName),
            subtitle: r.companyName ?? r.email ?? undefined,
            href: `/leads/${r.id}`,
          })),
        ),
    );
  }
  if (can(ctx, "contacts.read")) {
    tasks.push(
      db.contact
        .findMany({
          where: {
            archivedAt: null,
            OR: [
              { firstName: contains },
              { lastName: contains },
              { email: contains },
              ...(digits.length >= 4 ? [{ phoneNormalized: { contains: digits } }] : []),
            ],
          },
          take: limitPerType,
          orderBy: { updatedAt: "desc" },
          select: { id: true, firstName: true, lastName: true, email: true, company: { select: { name: true } } },
        })
        .then((rows) =>
          rows.map((r) => ({
            type: "contact" as const,
            id: r.id,
            title: fullName(r.firstName, r.lastName),
            subtitle: r.company?.name ?? r.email ?? undefined,
            href: `/contacts/${r.id}`,
          })),
        ),
      db.company
        .findMany({
          where: { archivedAt: null, OR: [{ name: contains }, { domain: contains }, { gstin: contains }] },
          take: limitPerType,
          orderBy: { updatedAt: "desc" },
          select: { id: true, name: true, city: true, domain: true },
        })
        .then((rows) =>
          rows.map((r) => ({
            type: "company" as const,
            id: r.id,
            title: r.name,
            subtitle: r.domain ?? r.city ?? undefined,
            href: `/companies/${r.id}`,
          })),
        ),
    );
  }
  if (can(ctx, "deals.read.all") || can(ctx, "deals.read.own")) {
    tasks.push(
      db.deal
        .findMany({
          where: { ...ownershipFilter(ctx, "deals"), archivedAt: null, title: contains },
          take: limitPerType,
          orderBy: { updatedAt: "desc" },
          select: { id: true, title: true, status: true, stage: { select: { name: true } } },
        })
        .then((rows) =>
          rows.map((r) => ({
            type: "deal" as const,
            id: r.id,
            title: r.title,
            subtitle: r.status === "OPEN" ? r.stage.name : r.status.toLowerCase(),
            href: `/deals/${r.id}`,
          })),
        ),
    );
  }
  return (await Promise.all(tasks)).flat();
}

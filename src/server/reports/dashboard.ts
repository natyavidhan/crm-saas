import { addDays, differenceInCalendarDays, endOfDay, format, startOfDay, startOfMonth, startOfQuarter, startOfYear, subDays, subMonths } from "date-fns";
import { Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { can, type Ctx } from "@/server/context";
import { toNumber } from "@/lib/utils-shared";

export type RangePreset = "7d" | "30d" | "90d" | "mtd" | "qtd" | "ytd" | "custom";

export interface DateRange {
  preset: RangePreset;
  from: Date;
  to: Date;
  prevFrom: Date;
  prevTo: Date;
  label: string;
}

/** Resolves a preset/custom range plus the equal-length previous period for comparisons. */
export function resolveRange(preset: string | undefined, fromRaw?: string, toRaw?: string, now = new Date()): DateRange {
  const p = (["7d", "30d", "90d", "mtd", "qtd", "ytd", "custom"].includes(preset ?? "") ? preset : "30d") as RangePreset;
  let from: Date;
  let to = endOfDay(now);
  let label: string;
  switch (p) {
    case "7d":
      from = startOfDay(subDays(now, 6));
      label = "Last 7 days";
      break;
    case "90d":
      from = startOfDay(subDays(now, 89));
      label = "Last 90 days";
      break;
    case "mtd":
      from = startOfMonth(now);
      label = "Month to date";
      break;
    case "qtd":
      from = startOfQuarter(now);
      label = "Quarter to date";
      break;
    case "ytd":
      from = startOfYear(now);
      label = "Year to date";
      break;
    case "custom": {
      const f = fromRaw ? new Date(fromRaw) : subDays(now, 29);
      const t = toRaw ? new Date(toRaw) : now;
      from = startOfDay(Number.isNaN(f.getTime()) ? subDays(now, 29) : f);
      to = endOfDay(Number.isNaN(t.getTime()) ? now : t);
      if (from > to) [from, to] = [startOfDay(to), endOfDay(from)];
      label = `${format(from, "d MMM yyyy")} – ${format(to, "d MMM yyyy")}`;
      break;
    }
    default:
      from = startOfDay(subDays(now, 29));
      label = "Last 30 days";
  }
  const days = differenceInCalendarDays(to, from) + 1;
  const prevTo = endOfDay(subDays(from, 1));
  const prevFrom = startOfDay(subDays(from, days));
  return { preset: p, from, to, prevFrom, prevTo, label };
}

function pct(curr: number, prev: number): number | null {
  if (prev === 0) return curr === 0 ? 0 : null;
  return ((curr - prev) / prev) * 100;
}

/**
 * All dashboard figures, computed from stored records at request time.
 * Users without org-wide read permissions see their personal numbers.
 */
export async function getDashboard(ctx: Ctx, range: DateRange, opts: { ownerId?: string } = {}) {
  const db = tenantDb(ctx.organizationId);
  const orgWide = can(ctx, "leads.read.all") && can(ctx, "deals.read.all");
  const ownerId = orgWide ? opts.ownerId || undefined : ctx.userId!;
  const leadOwner = ownerId ? { ownerId } : {};
  const dealOwner = ownerId ? { ownerId } : {};
  const taskOwner = ownerId ? { assigneeId: ownerId } : {};
  const inRange = { gte: range.from, lte: range.to };
  const inPrev = { gte: range.prevFrom, lte: range.prevTo };
  const now = new Date();

  const invoiceScope: Prisma.InvoiceWhereInput = ownerId ? { OR: [{ deal: { ownerId } }, { createdById: ownerId }] } : {};

  const [
    totalLeads,
    newLeads,
    newLeadsPrev,
    convertedInRange,
    activeCustomers,
    newCustomers,
    wonAgg,
    wonPrevAgg,
    lostCount,
    revenueAgg,
    revenuePrevAgg,
    outstandingAgg,
    pendingFollowUps,
    overdueTasks,
    upcomingMeetings,
    overdueList,
  ] = await Promise.all([
    db.lead.count({ where: { ...leadOwner, status: { not: "ARCHIVED" } } }),
    db.lead.count({ where: { ...leadOwner, createdAt: inRange } }),
    db.lead.count({ where: { ...leadOwner, createdAt: inPrev } }),
    db.lead.count({ where: { ...leadOwner, createdAt: inRange, OR: [{ status: "CONVERTED" }, { stage: { type: "WON" } }] } }),
    db.contact.count({ where: { ...(ownerId ? { ownerId } : {}), lifecycleStage: "CUSTOMER", archivedAt: null } }),
    db.contact.count({ where: { ...(ownerId ? { ownerId } : {}), lifecycleStage: "CUSTOMER", customerSince: inRange } }),
    db.deal.aggregate({ where: { ...dealOwner, status: "WON", wonAt: inRange }, _sum: { value: true }, _count: { _all: true } }),
    db.deal.aggregate({ where: { ...dealOwner, status: "WON", wonAt: inPrev }, _sum: { value: true }, _count: { _all: true } }),
    db.deal.count({ where: { ...dealOwner, status: "LOST", lostAt: inRange } }),
    db.payment.aggregate({ where: { paidAt: inRange, invoice: { status: { not: "VOID" }, ...invoiceScope } }, _sum: { amount: true } }),
    db.payment.aggregate({ where: { paidAt: inPrev, invoice: { status: { not: "VOID" }, ...invoiceScope } }, _sum: { amount: true } }),
    db.invoice.aggregate({ where: { status: { in: ["ISSUED", "PARTIALLY_PAID"] }, ...invoiceScope }, _sum: { balanceDue: true } }),
    db.task.count({ where: { ...taskOwner, type: "FOLLOW_UP", status: { in: ["OPEN", "IN_PROGRESS"] } } }),
    db.task.count({ where: { ...taskOwner, status: { in: ["OPEN", "IN_PROGRESS"] }, dueAt: { lt: now } } }),
    db.task.findMany({
      where: { ...taskOwner, type: "MEETING", status: { in: ["OPEN", "IN_PROGRESS"] }, startAt: { gte: now, lte: addDays(now, 7) } },
      orderBy: { startAt: "asc" },
      take: 6,
      include: { assignee: { select: { name: true } }, lead: { select: { id: true, firstName: true, lastName: true } }, contact: { select: { id: true, firstName: true, lastName: true } }, deal: { select: { id: true, title: true } } },
    }),
    db.task.findMany({
      where: { ...taskOwner, status: { in: ["OPEN", "IN_PROGRESS"] }, dueAt: { lt: now } },
      orderBy: { dueAt: "asc" },
      take: 6,
      include: { assignee: { select: { name: true } } },
    }),
  ]);

  const wonCount = wonAgg._count._all;
  const winRate = wonCount + lostCount > 0 ? (wonCount / (wonCount + lostCount)) * 100 : null;

  // ── Pipeline by stage (default pipeline, open deals) ──
  const pipeline = await db.pipeline.findFirst({ where: { isDefault: true }, include: { stages: { orderBy: { position: "asc" } } } });
  const stageGroups = pipeline
    ? await db.deal.groupBy({
        by: ["stageId"],
        where: { ...dealOwner, pipelineId: pipeline.id, status: "OPEN", archivedAt: null },
        _sum: { value: true },
        _count: { _all: true },
      })
    : [];
  const pipelineStages = (pipeline?.stages ?? [])
    .filter((s) => s.type === "OPEN")
    .map((s) => {
      const g = stageGroups.find((x) => x.stageId === s.id);
      const value = toNumber(g?._sum.value);
      return { stage: s.name, color: s.color, count: g?._count._all ?? 0, value, weighted: (value * s.probability) / 100 };
    });

  // ── Lead sources in range ──
  const [sourceGroups, sourceConverted, sources] = await Promise.all([
    db.lead.groupBy({ by: ["sourceId"], where: { ...leadOwner, createdAt: inRange }, _count: { _all: true } }),
    db.lead.groupBy({
      by: ["sourceId"],
      where: { ...leadOwner, createdAt: inRange, OR: [{ status: "CONVERTED" }, { stage: { type: "WON" } }] },
      _count: { _all: true },
    }),
    db.leadSource.findMany({ select: { id: true, name: true } }),
  ]);
  const leadSources = sourceGroups
    .map((g) => {
      const converted = sourceConverted.find((c) => c.sourceId === g.sourceId)?._count._all ?? 0;
      return {
        source: sources.find((s) => s.id === g.sourceId)?.name ?? "Unknown",
        leads: g._count._all,
        converted,
        rate: g._count._all ? (converted / g._count._all) * 100 : 0,
      };
    })
    .sort((a, b) => b.leads - a.leads);

  // ── Employee performance (org-wide view only) ──
  let team: { userId: string; name: string; leads: number; converted: number; won: number; wonValue: number; tasksDone: number; activities: number }[] = [];
  if (!ownerId || orgWide) {
    const members = await prisma.membership.findMany({
      where: { organizationId: ctx.organizationId, status: "ACTIVE", ...(ownerId ? { userId: ownerId } : {}) },
      select: { userId: true, user: { select: { name: true } }, role: { select: { key: true } } },
    });
    const ids = members.map((m) => m.userId);
    const [assigned, converted, won, done, acts] = await Promise.all([
      db.lead.groupBy({ by: ["ownerId"], where: { ownerId: { in: ids }, assignedAt: inRange }, _count: { _all: true } }),
      db.lead.groupBy({ by: ["ownerId"], where: { ownerId: { in: ids }, convertedAt: inRange }, _count: { _all: true } }),
      db.deal.groupBy({ by: ["ownerId"], where: { ownerId: { in: ids }, status: "WON", wonAt: inRange }, _count: { _all: true }, _sum: { value: true } }),
      db.task.groupBy({ by: ["completedById"], where: { completedById: { in: ids }, completedAt: inRange }, _count: { _all: true } }),
      db.activity.groupBy({ by: ["actorId"], where: { actorId: { in: ids }, occurredAt: inRange, type: { in: ["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"] } }, _count: { _all: true } }),
    ]);
    team = members
      .map((m) => ({
        userId: m.userId,
        name: m.user.name,
        leads: assigned.find((x) => x.ownerId === m.userId)?._count._all ?? 0,
        converted: converted.find((x) => x.ownerId === m.userId)?._count._all ?? 0,
        won: won.find((x) => x.ownerId === m.userId)?._count._all ?? 0,
        wonValue: toNumber(won.find((x) => x.ownerId === m.userId)?._sum.value),
        tasksDone: done.find((x) => x.completedById === m.userId)?._count._all ?? 0,
        activities: acts.find((x) => x.actorId === m.userId)?._count._all ?? 0,
      }))
      .filter((r) => r.leads + r.won + r.tasksDone + r.activities + r.converted > 0 || ["SALES_EXECUTIVE", "SALES_MANAGER"].includes(members.find((m) => m.userId === r.userId)!.role.key))
      .sort((a, b) => b.wonValue - a.wonValue || b.won - a.won || b.leads - a.leads);
  }

  // ── Revenue trend: last 12 months (payments collected vs. won deal value) ──
  const trendStart = startOfMonth(subMonths(now, 11));
  const ownerSql = ownerId ? Prisma.sql`AND (d."ownerId" = ${ownerId} OR i."createdById" = ${ownerId})` : Prisma.empty;
  const [paymentsByMonth, wonByMonth, leadsByMonth] = await Promise.all([
    prisma.$queryRaw<{ month: Date; total: Prisma.Decimal }[]>`
      SELECT date_trunc('month', p."paidAt") AS month, SUM(p.amount) AS total
      FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" LEFT JOIN "Deal" d ON d.id = i."dealId"
      WHERE p."organizationId" = ${ctx.organizationId} AND i.status <> 'VOID' AND p."paidAt" >= ${trendStart} ${ownerSql}
      GROUP BY 1`,
    prisma.$queryRaw<{ month: Date; total: Prisma.Decimal; count: bigint }[]>`
      SELECT date_trunc('month', "wonAt") AS month, SUM(value) AS total, COUNT(*) AS count
      FROM "Deal" WHERE "organizationId" = ${ctx.organizationId} AND status = 'WON' AND "wonAt" >= ${trendStart}
      ${ownerId ? Prisma.sql`AND "ownerId" = ${ownerId}` : Prisma.empty}
      GROUP BY 1`,
    prisma.$queryRaw<{ month: Date; count: bigint }[]>`
      SELECT date_trunc('month', "createdAt") AS month, COUNT(*) AS count
      FROM "Lead" WHERE "organizationId" = ${ctx.organizationId} AND "createdAt" >= ${trendStart}
      ${ownerId ? Prisma.sql`AND "ownerId" = ${ownerId}` : Prisma.empty}
      GROUP BY 1`,
  ]);
  const key = (d: Date) => format(d, "yyyy-MM");
  const revenueTrend = Array.from({ length: 12 }, (_, i) => {
    const m = startOfMonth(subMonths(now, 11 - i));
    const k = key(m);
    return {
      month: k,
      label: format(m, "MMM yy"),
      collected: toNumber(paymentsByMonth.find((r) => key(new Date(r.month)) === k)?.total),
      won: toNumber(wonByMonth.find((r) => key(new Date(r.month)) === k)?.total),
      leads: Number(leadsByMonth.find((r) => key(new Date(r.month)) === k)?.count ?? 0),
    };
  });

  // ── Recent activity ──
  const activityScope: Prisma.ActivityWhereInput = ownerId
    ? { OR: [{ actorId: ownerId }, { lead: { ownerId } }, { deal: { ownerId } }, { contact: { ownerId } }] }
    : {};
  const recent = await db.activity.findMany({
    where: activityScope,
    orderBy: { occurredAt: "desc" },
    take: 12,
    include: {
      actor: { select: { name: true } },
      lead: { select: { id: true, firstName: true, lastName: true } },
      contact: { select: { id: true, firstName: true, lastName: true } },
      company: { select: { id: true, name: true } },
      deal: { select: { id: true, title: true } },
    },
  });

  const name = (x: { firstName: string; lastName: string | null }) => [x.firstName, x.lastName].filter(Boolean).join(" ");
  return {
    scope: ownerId ? (ownerId === ctx.userId ? "personal" : "member") : "organization",
    kpis: {
      totalLeads,
      newLeads,
      newLeadsChange: pct(newLeads, newLeadsPrev),
      conversionRate: newLeads ? (convertedInRange / newLeads) * 100 : null,
      convertedInRange,
      activeCustomers,
      newCustomers,
      wonCount,
      wonValue: toNumber(wonAgg._sum.value),
      wonValueChange: pct(toNumber(wonAgg._sum.value), toNumber(wonPrevAgg._sum.value)),
      winRate,
      revenue: toNumber(revenueAgg._sum.amount),
      revenueChange: pct(toNumber(revenueAgg._sum.amount), toNumber(revenuePrevAgg._sum.amount)),
      outstanding: toNumber(outstandingAgg._sum.balanceDue),
      pendingFollowUps,
      overdueTasks,
      upcomingMeetingCount: upcomingMeetings.length,
    },
    pipeline: { name: pipeline?.name ?? null, stages: pipelineStages },
    leadSources,
    team,
    revenueTrend,
    upcomingMeetings: upcomingMeetings.map((t) => ({
      id: t.id,
      title: t.title,
      startAt: t.startAt!.toISOString(),
      assignee: t.assignee?.name ?? null,
      related: t.deal ? { href: `/deals/${t.deal.id}`, label: t.deal.title } : t.lead ? { href: `/leads/${t.lead.id}`, label: name(t.lead) } : t.contact ? { href: `/contacts/${t.contact.id}`, label: name(t.contact) } : null,
    })),
    overdue: overdueList.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt!.toISOString(), type: t.type, assignee: t.assignee?.name ?? null })),
    recent: recent.map((a) => ({
      id: a.id,
      type: a.type,
      title: a.title,
      actor: a.actorType === "WORKFLOW" ? "Automation" : a.actorType === "PUBLIC" ? "Website" : (a.actor?.name ?? "System"),
      occurredAt: a.occurredAt.toISOString(),
      record: a.deal
        ? { href: `/deals/${a.deal.id}`, label: a.deal.title }
        : a.lead
          ? { href: `/leads/${a.lead.id}`, label: name(a.lead) }
          : a.contact
            ? { href: `/contacts/${a.contact.id}`, label: name(a.contact) }
            : a.company
              ? { href: `/companies/${a.company.id}`, label: a.company.name }
              : null,
    })),
  };
}

export type DashboardData = Awaited<ReturnType<typeof getDashboard>>;

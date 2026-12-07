import { prisma } from "@/server/db";
import { roleLabel } from "@/server/rbac/permissions";
import type { ReportContext } from "./filters";
import { round } from "./math";
import { andEq, query, sql, userNames } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

/** Activity types that count as "logged activity" (same set as the dashboard). */
const LOGGED = sql`('NOTE', 'CALL', 'MEETING', 'EMAIL', 'WHATSAPP')`;

/** Employee performance: per member leads, conversions, wins, tasks, activities and response time. */
export async function employeesReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, now } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;
  const leadOwner = andEq(sql`l."ownerId"`, f.ownerId);

  const [members, assigned, overallResponse, converted, won, done, overdue, activities] = await Promise.all([
    prisma.membership.findMany({
      where: { organizationId: org, status: "ACTIVE", ...(f.ownerId ? { userId: f.ownerId } : {}) },
      select: { userId: true, user: { select: { name: true } }, role: { select: { key: true } } },
    }),
    query<{ user_id: string; assigned: number; touched: number; median_seconds: number | null }>(sql`
      WITH assigned AS (
        SELECT l.id, l."ownerId", l."assignedAt" FROM "Lead" l
        WHERE l."organizationId" = ${org} AND l."ownerId" IS NOT NULL AND l."assignedAt" BETWEEN ${from} AND ${to} ${leadOwner}
      ), first_touch AS (
        SELECT a."ownerId", a."assignedAt",
          (SELECT min(ac."occurredAt") FROM "Activity" ac
            WHERE ac."organizationId" = ${org} AND ac."leadId" = a.id AND ac."actorId" = a."ownerId" AND ac.type IN ${LOGGED} AND ac."occurredAt" >= a."assignedAt") AS first_at
        FROM assigned a
      )
      SELECT "ownerId" AS user_id, count(*)::int AS assigned, count(first_at)::int AS touched,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_at - "assignedAt"))) FILTER (WHERE first_at IS NOT NULL))::float8 AS median_seconds
      FROM first_touch GROUP BY 1`),
    query<{ median_seconds: number | null }>(sql`
      SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (t.first_at - t."assignedAt"))))::float8 AS median_seconds
      FROM (
        SELECT l."assignedAt",
          (SELECT min(ac."occurredAt") FROM "Activity" ac
            WHERE ac."organizationId" = ${org} AND ac."leadId" = l.id AND ac."actorId" = l."ownerId" AND ac.type IN ${LOGGED} AND ac."occurredAt" >= l."assignedAt") AS first_at
        FROM "Lead" l
        WHERE l."organizationId" = ${org} AND l."ownerId" IS NOT NULL AND l."assignedAt" BETWEEN ${from} AND ${to} ${leadOwner}
      ) t WHERE t.first_at IS NOT NULL`),
    query<{ user_id: string; converted: number }>(sql`
      SELECT l."ownerId" AS user_id, count(*)::int AS converted
      FROM "Lead" l JOIN "LeadStage" s ON s.id = l."stageId" AND s."organizationId" = ${org}
      WHERE l."organizationId" = ${org} AND l."ownerId" IS NOT NULL ${leadOwner}
        AND (l.status = 'CONVERTED' OR s.type = 'WON')
        AND COALESCE(l."convertedAt", CASE WHEN s.type = 'WON' THEN l."stageChangedAt" END) BETWEEN ${from} AND ${to}
      GROUP BY 1`),
    query<{ user_id: string; won: number; won_value: number }>(sql`
      SELECT d."ownerId" AS user_id, count(*)::int AS won, COALESCE(sum(d.value), 0)::float8 AS won_value
      FROM "Deal" d
      WHERE d."organizationId" = ${org} AND d."ownerId" IS NOT NULL AND d.status = 'WON' AND d."wonAt" BETWEEN ${from} AND ${to} ${andEq(sql`d."ownerId"`, f.ownerId)}
      GROUP BY 1`),
    query<{ user_id: string; done: number; on_time: number }>(sql`
      SELECT t."completedById" AS user_id, count(*)::int AS done,
        count(*) FILTER (WHERE t."dueAt" IS NULL OR t."completedAt" <= t."dueAt")::int AS on_time
      FROM "Task" t
      WHERE t."organizationId" = ${org} AND t."completedById" IS NOT NULL AND t.status = 'COMPLETED' AND t."completedAt" BETWEEN ${from} AND ${to} ${andEq(sql`t."completedById"`, f.ownerId)}
      GROUP BY 1`),
    query<{ user_id: string; overdue: number }>(sql`
      SELECT t."assigneeId" AS user_id, count(*)::int AS overdue
      FROM "Task" t
      WHERE t."organizationId" = ${org} AND t."assigneeId" IS NOT NULL AND t.status IN ('OPEN', 'IN_PROGRESS') AND t."dueAt" < ${now} ${andEq(sql`t."assigneeId"`, f.ownerId)}
      GROUP BY 1`),
    query<{ user_id: string; activities: number }>(sql`
      SELECT a."actorId" AS user_id, count(*)::int AS activities
      FROM "Activity" a
      WHERE a."organizationId" = ${org} AND a."actorId" IS NOT NULL AND a."actorType" = 'USER' AND a.type IN ${LOGGED} AND a."occurredAt" BETWEEN ${from} AND ${to} ${andEq(sql`a."actorId"`, f.ownerId)}
      GROUP BY 1`),
  ]);

  // Active members, plus former members who still have activity in the period.
  const ids = new Set<string>(members.map((m) => m.userId));
  for (const list of [assigned, converted, won, done, overdue, activities]) for (const r of list) if (r.user_id) ids.add(r.user_id);
  const former = [...ids].filter((id) => !members.some((m) => m.userId === id));
  const formerNames = await userNames(former);

  const rows = [...ids]
    .map((id) => {
      const m = members.find((x) => x.userId === id);
      const a = assigned.find((x) => x.user_id === id);
      const t = done.find((x) => x.user_id === id);
      return {
        member: m ? m.user.name : `${formerNames.get(id) ?? "Former member"} (inactive)`,
        role: m ? roleLabel(m.role.key) : "—",
        assigned: a?.assigned ?? 0,
        converted: converted.find((x) => x.user_id === id)?.converted ?? 0,
        won: won.find((x) => x.user_id === id)?.won ?? 0,
        won_value: round(won.find((x) => x.user_id === id)?.won_value ?? 0),
        tasks_done: t?.done ?? 0,
        tasks_on_time: t?.on_time ?? 0,
        overdue: overdue.find((x) => x.user_id === id)?.overdue ?? 0,
        activities: activities.find((x) => x.user_id === id)?.activities ?? 0,
        response_hours: a?.median_seconds === null || a?.median_seconds === undefined ? null : round(a.median_seconds / 3600, 1),
        untouched: a ? a.assigned - a.touched : 0,
      };
    })
    .sort((x, y) => y.won_value - x.won_value || y.won - x.won || y.assigned - x.assigned || x.member.localeCompare(y.member));

  const total = (k: "assigned" | "converted" | "won" | "won_value" | "tasks_done" | "overdue" | "activities" | "untouched") => rows.reduce((s, r) => s + r[k], 0);
  const medianAll = overallResponse[0]?.median_seconds ?? null;

  return baseReport(rc, "employees", {
    empty: total("assigned") + total("converted") + total("won") + total("tasks_done") + total("activities") + total("overdue") === 0,
    kpis: [
      { id: "members", label: "Members", value: rows.length, format: "count", hint: f.ownerId ? undefined : "Active members (plus former members with activity)" },
      { id: "assigned", label: "Leads assigned", value: total("assigned"), format: "count", hint: `${total("converted")} lead(s) converted` },
      { id: "won", label: "Deals won", value: total("won"), format: "count", hint: "Won by these members in the period" },
      { id: "won_value", label: "Won value", value: round(total("won_value")), format: "money" },
      { id: "tasks", label: "Tasks completed", value: total("tasks_done"), format: "count", hint: `${total("overdue")} overdue right now` },
      { id: "response", label: "Median time to first activity", value: medianAll === null ? null : round(medianAll / 3600, 1), format: "hours", hint: "From lead assignment" },
    ],
    sections: [
      {
        id: "members",
        title: "Performance by member",
        description: "Leads assigned and converted, deals won, tasks, logged activities and response time in the period.",
        width: "full",
        chart: { kind: "bar-list", labelKey: "member", valueKey: "won_value", format: "money", valueLabel: "Won value" },
        table: {
          columns: [
            { key: "member", label: "Member", format: "text" },
            { key: "role", label: "Role", format: "text" },
            { key: "assigned", label: "Leads assigned", format: "count" },
            { key: "converted", label: "Leads converted", format: "count" },
            { key: "won", label: "Deals won", format: "count" },
            { key: "won_value", label: "Won value", format: "money" },
            { key: "tasks_done", label: "Tasks completed", format: "count" },
            { key: "tasks_on_time", label: "Completed on time", format: "count" },
            { key: "overdue", label: "Overdue tasks (now)", format: "count" },
            { key: "activities", label: "Activities logged", format: "count" },
            { key: "response_hours", label: "Median time to first activity", format: "hours" },
            { key: "untouched", label: "Assigned leads without activity", format: "count" },
          ],
          rows,
          total: rows.length > 1
            ? {
                member: "Total",
                role: "",
                assigned: total("assigned"),
                converted: total("converted"),
                won: total("won"),
                won_value: round(total("won_value")),
                tasks_done: total("tasks_done"),
                tasks_on_time: rows.reduce((s, r) => s + r.tasks_on_time, 0),
                overdue: total("overdue"),
                activities: total("activities"),
                response_hours: medianAll === null ? null : round(medianAll / 3600, 1),
                untouched: total("untouched"),
              }
            : null,
          emptyText: "No team members found.",
        },
      },
    ],
    notes: [
      "Leads assigned: leads whose current owner was assigned in the period. Leads converted: the member's leads converted (or moved to a won stage) in the period.",
      "Deals won: by deal owner and win date. Tasks completed: completed by the member in the period (on time = by the due date). Overdue tasks: open tasks assigned to the member that are past due right now.",
      "Activities logged: notes, calls, meetings, emails and WhatsApp messages recorded by the member. Time to first activity: from lead assignment to the owner's first logged activity on that lead (median, in hours).",
    ],
  });
}

import type { ReportContext } from "./filters";
import { RESPONSE_BUCKETS, ratePct, responseBucketIndex, round } from "./math";
import { andEq, query, sql, userNames } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

/** Follow-up effectiveness: follow-up tasks on time/late/overdue, time to first follow-up, and its effect on conversion. */
export async function followUpReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f, now } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;
  const tasks = sql`t."organizationId" = ${org} AND t.type = 'FOLLOW_UP' AND t."dueAt" BETWEEN ${from} AND ${to} ${andEq(sql`t."assigneeId"`, f.ownerId)}`;
  const outcome = sql`
    count(*) FILTER (WHERE t.status = 'COMPLETED' AND t."completedAt" <= t."dueAt")::int AS on_time,
    count(*) FILTER (WHERE t.status = 'COMPLETED' AND t."completedAt" > t."dueAt")::int AS late,
    count(*) FILTER (WHERE t.status IN ('OPEN', 'IN_PROGRESS') AND t."dueAt" < ${now})::int AS overdue,
    count(*) FILTER (WHERE t.status IN ('OPEN', 'IN_PROGRESS') AND t."dueAt" >= ${now})::int AS upcoming,
    count(*) FILTER (WHERE t.status = 'CANCELLED')::int AS cancelled`;
  // First follow-up: first call/email/WhatsApp/meeting logged on the lead by a team member, or a completed follow-up-type task.
  const firstTouch = sql`
    WITH cohort AS (
      SELECT l.id, l."createdAt", (l.status = 'CONVERTED' OR s.type = 'WON') AS converted
      FROM "Lead" l JOIN "LeadStage" s ON s.id = l."stageId" AND s."organizationId" = ${org}
      WHERE l."organizationId" = ${org} AND l."createdAt" BETWEEN ${from} AND ${to} ${andEq(sql`l."ownerId"`, f.ownerId)} ${andEq(sql`l."sourceId"`, f.source?.id)}
    ), touch AS (
      SELECT c.converted,
        EXTRACT(EPOCH FROM ((
          SELECT min(a."occurredAt") FROM "Activity" a
          WHERE a."organizationId" = ${org} AND a."leadId" = c.id AND a."actorType" = 'USER' AND a."occurredAt" >= c."createdAt"
            AND (a.type IN ('CALL', 'EMAIL', 'WHATSAPP', 'MEETING')
              OR (a.type = 'TASK_COMPLETED' AND a.metadata ->> 'type' IN ('FOLLOW_UP', 'CALL', 'EMAIL', 'MEETING')))
        ) - c."createdAt")) / 3600.0 AS hours
      FROM cohort c
    )`;

  const [taskTotals, byAssignee, response, median] = await Promise.all([
    query<{ due: number; on_time: number; late: number; overdue: number; upcoming: number; cancelled: number }>(sql`
      SELECT count(*)::int AS due, ${outcome} FROM "Task" t WHERE ${tasks}`),
    query<{ user_id: string | null; due: number; on_time: number; late: number; overdue: number; upcoming: number; cancelled: number }>(sql`
      SELECT t."assigneeId" AS user_id, count(*)::int AS due, ${outcome} FROM "Task" t WHERE ${tasks} GROUP BY 1`),
    // Integer hour ceilings keep the bucket boundaries (1, 4, 24, 72 h) exact while bounding the row count.
    query<{ hour_ceil: number | null; leads: number; converted: number }>(sql`
      ${firstTouch}
      SELECT CASE WHEN hours IS NULL THEN NULL ELSE LEAST(ceil(hours), 73)::int END AS hour_ceil, count(*)::int AS leads, count(*) FILTER (WHERE converted)::int AS converted
      FROM touch GROUP BY 1`),
    query<{ median_hours: number | null }>(sql`
      ${firstTouch}
      SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY hours))::float8 AS median_hours FROM touch WHERE hours IS NOT NULL`),
  ]);

  const t = taskTotals[0]!;
  const judged = t.on_time + t.late + t.overdue;
  const names = await userNames(byAssignee.map((r) => r.user_id));
  const assigneeRows = byAssignee
    .map((r) => ({
      member: r.user_id ? (names.get(r.user_id) ?? "Former member") : "Unassigned",
      due: r.due - r.cancelled,
      on_time: r.on_time,
      late: r.late,
      overdue: r.overdue,
      upcoming: r.upcoming,
      rate: ratePct(r.on_time, r.on_time + r.late + r.overdue),
    }))
    .sort((a, b) => b.due - a.due || a.member.localeCompare(b.member));

  const buckets = RESPONSE_BUCKETS.map((label) => ({ bucket: label, leads: 0, converted: 0 }));
  const classes = [
    { group: "Within 24 hours", leads: 0, converted: 0 },
    { group: "After 24 hours", leads: 0, converted: 0 },
    { group: "Not followed up yet", leads: 0, converted: 0 },
  ];
  for (const r of response) {
    const b = buckets[responseBucketIndex(r.hour_ceil)]!;
    b.leads += r.leads;
    b.converted += r.converted;
    const c = classes[r.hour_ceil === null ? 2 : r.hour_ceil <= 24 ? 0 : 1]!;
    c.leads += r.leads;
    c.converted += r.converted;
  }
  const newLeads = buckets.reduce((s, b) => s + b.leads, 0);
  const followed = newLeads - buckets[5]!.leads;
  const within24 = classes[0]!;
  const after24 = classes[1]!;
  const never = classes[2]!;
  const medianHours = median[0]?.median_hours ?? null;

  return baseReport(rc, "follow-up", {
    empty: t.due === 0 && newLeads === 0,
    kpis: [
      { id: "due", label: "Follow-ups due", value: t.due - t.cancelled, format: "count", hint: t.cancelled ? `${t.cancelled} cancelled (excluded)` : "Follow-up tasks due in the period" },
      { id: "on_time", label: "Completed on time", value: ratePct(t.on_time, judged), format: "percent", hint: `${t.on_time} on time · ${t.late} late · ${t.overdue} overdue` },
      { id: "overdue", label: "Overdue now", value: t.overdue, format: "count", hint: "Due in the period, still open" },
      { id: "median", label: "Median time to first follow-up", value: medianHours === null ? null : round(medianHours, 1), format: "hours", hint: `${followed} of ${newLeads} new lead(s) followed up` },
      { id: "within24", label: "Followed up within 24 h", value: ratePct(within24.leads, newLeads), format: "percent", hint: `${within24.leads} new lead(s)` },
      {
        id: "conv24",
        label: "Conversion if followed up within 24 h",
        value: ratePct(within24.converted, within24.leads),
        format: "percent",
        hint: `vs ${ratePct(after24.converted, after24.leads)?.toFixed(1) ?? "—"}% later · ${ratePct(never.converted, never.leads)?.toFixed(1) ?? "—"}% never`,
      },
    ],
    sections: [
      {
        id: "tasks",
        title: "Follow-up task outcomes",
        description: "Follow-up tasks due in the period.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "outcome", valueKey: "tasks", format: "count", valueLabel: "Tasks" },
        table: {
          columns: [
            { key: "outcome", label: "Outcome", format: "text" },
            { key: "tasks", label: "Tasks", format: "count" },
            { key: "share", label: "Share", format: "percent" },
          ],
          rows:
            t.due - t.cancelled > 0
              ? [
                  { outcome: "Completed on time", tasks: t.on_time, share: ratePct(t.on_time, t.due - t.cancelled) },
                  { outcome: "Completed late", tasks: t.late, share: ratePct(t.late, t.due - t.cancelled) },
                  { outcome: "Overdue (still open)", tasks: t.overdue, share: ratePct(t.overdue, t.due - t.cancelled) },
                  { outcome: "Open, not yet due", tasks: t.upcoming, share: ratePct(t.upcoming, t.due - t.cancelled) },
                ]
              : [],
          emptyText: "No follow-up tasks were due in this period.",
        },
      },
      {
        id: "assignees",
        title: "By assignee",
        width: "half",
        chart: { kind: "bar-list", labelKey: "member", valueKey: "rate", format: "percent", valueLabel: "On-time rate" },
        table: {
          columns: [
            { key: "member", label: "Assignee", format: "text" },
            { key: "due", label: "Due", format: "count" },
            { key: "on_time", label: "On time", format: "count" },
            { key: "late", label: "Late", format: "count" },
            { key: "overdue", label: "Overdue", format: "count" },
            { key: "upcoming", label: "Not yet due", format: "count" },
            { key: "rate", label: "On-time rate", format: "percent" },
          ],
          rows: assigneeRows.filter((r) => r.due > 0),
          emptyText: "No follow-up tasks were due in this period.",
        },
      },
      {
        id: "response",
        title: "Time to first follow-up",
        description: "New leads in the period by how soon a team member first followed up.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "bucket", valueKey: "leads", format: "count", valueLabel: "New leads" },
        table: {
          columns: [
            { key: "bucket", label: "First follow-up", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "share", label: "Share", format: "percent" },
          ],
          rows: newLeads ? buckets.map((b) => ({ bucket: b.bucket, leads: b.leads, share: ratePct(b.leads, newLeads) })) : [],
          emptyText: "No new leads in this period.",
        },
      },
      {
        id: "conversion",
        title: "Conversion by response time",
        description: "Share of new leads converted, by whether they were followed up within 24 hours.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "group", valueKey: "rate", format: "percent", valueLabel: "Conversion rate" },
        table: {
          columns: [
            { key: "group", label: "First follow-up", format: "text" },
            { key: "leads", label: "New leads", format: "count" },
            { key: "converted", label: "Converted", format: "count" },
            { key: "rate", label: "Conversion rate", format: "percent" },
          ],
          rows: newLeads ? classes.map((c) => ({ ...c, rate: ratePct(c.converted, c.leads) })) : [],
          emptyText: "No new leads in this period.",
        },
      },
    ],
    notes: [
      "Follow-up tasks: tasks of type Follow-up with a due date in the period (cancelled tasks excluded). On time = completed by the due date; overdue = still open after the due date.",
      "First follow-up: the first call, email, WhatsApp message or meeting logged on the lead by a team member, or a completed follow-up/call/email/meeting task on the lead. Automated messages and notes do not count.",
      "Conversion uses leads created in the period (converted to a contact or in a won stage). Recent leads may still convert, so recent figures can rise.",
    ],
  });
}

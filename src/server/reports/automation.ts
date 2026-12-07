import { format } from "date-fns";
import type { Prisma } from "@/generated/prisma/client";
import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { ratePct, round } from "./math";
import { empty, query, sql } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";
import { formatDuration } from "./format";

const STATUS_LABEL: Record<string, string> = {
  COMPLETED: "Completed",
  FAILED: "Failed",
  RUNNING: "Running",
  WAITING: "Waiting (delay)",
  PENDING: "Pending",
  CANCELLED: "Cancelled",
  SKIPPED: "Skipped (loop / throttle protection)",
};
const STATUS_ORDER = ["COMPLETED", "FAILED", "RUNNING", "WAITING", "PENDING", "CANCELLED", "SKIPPED"];
const WORKFLOW_STATUS: Record<string, string> = { ACTIVE: "Active", INACTIVE: "Inactive", DRAFT: "Draft" };

/** Executions on records owned by (or tasks assigned to) one member. Expects alias `e` (WorkflowExecution). */
function executionOwner(org: string, ownerId: string | null): Prisma.Sql {
  if (!ownerId) return empty;
  return sql`AND (
    (e."entityType" = 'lead' AND EXISTS (SELECT 1 FROM "Lead" x WHERE x.id = e."entityId" AND x."organizationId" = ${org} AND x."ownerId" = ${ownerId}))
    OR (e."entityType" = 'deal' AND EXISTS (SELECT 1 FROM "Deal" x WHERE x.id = e."entityId" AND x."organizationId" = ${org} AND x."ownerId" = ${ownerId}))
    OR (e."entityType" = 'contact' AND EXISTS (SELECT 1 FROM "Contact" x WHERE x.id = e."entityId" AND x."organizationId" = ${org} AND x."ownerId" = ${ownerId}))
    OR (e."entityType" = 'company' AND EXISTS (SELECT 1 FROM "Company" x WHERE x.id = e."entityId" AND x."organizationId" = ${org} AND x."ownerId" = ${ownerId}))
    OR (e."entityType" = 'task' AND EXISTS (SELECT 1 FROM "Task" x WHERE x.id = e."entityId" AND x."organizationId" = ${org} AND x."assigneeId" = ${ownerId}))
  )`;
}

/** Run time of a finished execution, in seconds. */
const DURATION = sql`EXTRACT(EPOCH FROM (e."finishedAt" - COALESCE(e."startedAt", e."createdAt")))`;

/** Automation performance: runs by status, success rate, top errors, run time, top workflows, automated messages. */
export async function automationReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;
  const runs = sql`e."organizationId" = ${org} AND e."isTest" = false AND e."createdAt" BETWEEN ${from} AND ${to} ${executionOwner(org, f.ownerId)}`;
  const messageOwner = f.ownerId
    ? sql`AND (EXISTS (SELECT 1 FROM "Lead" x WHERE x.id = cv."leadId" AND x."organizationId" = ${org} AND x."ownerId" = ${f.ownerId})
          OR EXISTS (SELECT 1 FROM "Contact" x WHERE x.id = cv."contactId" AND x."organizationId" = ${org} AND x."ownerId" = ${f.ownerId}))`
    : empty;
  const messages = sql`
    FROM "Message" m
    JOIN "WorkflowExecution" e ON e.id = m."workflowExecutionId" AND e."organizationId" = ${org}
    JOIN "Conversation" cv ON cv.id = m."conversationId" AND cv."organizationId" = ${org}
    WHERE m."organizationId" = ${org} AND m.direction = 'OUTBOUND' AND m."createdAt" BETWEEN ${from} AND ${to} AND e."isTest" = false
      ${f.channel ? sql`AND m.channel::text = ${f.channel}` : empty} ${messageOwner}`;
  const messageCounts = sql`
    count(*) FILTER (WHERE m.status IN ('SENT', 'DELIVERED', 'READ'))::int AS sent,
    count(*) FILTER (WHERE m.status = 'SANDBOX')::int AS sandbox,
    count(*) FILTER (WHERE m.status IN ('FAILED', 'BLOCKED'))::int AS failed,
    count(*) FILTER (WHERE m.status NOT IN ('SENT', 'DELIVERED', 'READ', 'SANDBOX', 'FAILED', 'BLOCKED'))::int AS pending`;

  const [byStatus, timing, byWorkflow, errors, byChannel, messagesByWorkflow, workflows] = await Promise.all([
    query<{ status: string; runs: number }>(sql`SELECT e.status::text AS status, count(*)::int AS runs FROM "WorkflowExecution" e WHERE ${runs} GROUP BY 1`),
    query<{ completed: number; avg_seconds: number | null; median_seconds: number | null }>(sql`
      SELECT count(*)::int AS completed, avg(${DURATION})::float8 AS avg_seconds,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${DURATION}))::float8 AS median_seconds
      FROM "WorkflowExecution" e
      WHERE ${runs} AND e.status = 'COMPLETED' AND e."finishedAt" IS NOT NULL`),
    query<{ workflow_id: string; runs: number; completed: number; failed: number; avg_seconds: number | null; last_run: Date }>(sql`
      SELECT e."workflowId" AS workflow_id, count(*)::int AS runs,
        count(*) FILTER (WHERE e.status = 'COMPLETED')::int AS completed,
        count(*) FILTER (WHERE e.status = 'FAILED')::int AS failed,
        avg(${DURATION}) FILTER (WHERE e.status = 'COMPLETED' AND e."finishedAt" IS NOT NULL)::float8 AS avg_seconds,
        max(e."createdAt") AS last_run
      FROM "WorkflowExecution" e
      WHERE ${runs}
      GROUP BY 1`),
    query<{ error: string; failures: number; workflows: number; last_seen: Date }>(sql`
      SELECT left(COALESCE(NULLIF(trim(e.error), ''), 'No error message recorded'), 200) AS error, count(*)::int AS failures,
        count(DISTINCT e."workflowId")::int AS workflows, max(COALESCE(e."finishedAt", e."createdAt")) AS last_seen
      FROM "WorkflowExecution" e
      WHERE ${runs} AND e.status = 'FAILED'
      GROUP BY 1
      ORDER BY failures DESC, last_seen DESC
      LIMIT 10`),
    query<{ channel: string; sent: number; sandbox: number; failed: number; pending: number }>(sql`SELECT m.channel::text AS channel, ${messageCounts} ${messages} GROUP BY 1`),
    query<{ workflow_id: string; sent: number; sandbox: number; failed: number; pending: number }>(sql`SELECT e."workflowId" AS workflow_id, ${messageCounts} ${messages} GROUP BY 1`),
    tenantDb(org).workflow.findMany({ select: { id: true, name: true, status: true } }),
  ]);

  const count = (status: string) => byStatus.find((r) => r.status === status)?.runs ?? 0;
  const total = byStatus.reduce((s, r) => s + r.runs, 0);
  const completed = count("COMPLETED");
  const failed = count("FAILED");
  const t = timing[0]!;

  const statusRows = STATUS_ORDER.filter((st) => count(st) > 0 || st === "COMPLETED" || st === "FAILED").map((st) => ({ status: STATUS_LABEL[st]!, runs: count(st), share: ratePct(count(st), total) }));

  const workflowRows = byWorkflow
    .map((r) => {
      const wf = workflows.find((w) => w.id === r.workflow_id);
      const msg = messagesByWorkflow.find((m) => m.workflow_id === r.workflow_id);
      return {
        workflow: wf?.name ?? "Deleted workflow",
        status: wf ? (WORKFLOW_STATUS[wf.status] ?? wf.status) : "—",
        runs: r.runs,
        completed: r.completed,
        failed: r.failed,
        success: ratePct(r.completed, r.completed + r.failed),
        avg_seconds: r.avg_seconds === null ? null : round(r.avg_seconds, 3),
        sent: msg?.sent ?? 0,
        sandbox: msg?.sandbox ?? 0,
        last_run: format(new Date(r.last_run), "d MMM yyyy, HH:mm"),
      };
    })
    .sort((a, b) => b.runs - a.runs || a.workflow.localeCompare(b.workflow))
    .slice(0, 15);

  const channelRows = ["EMAIL", "WHATSAPP"]
    .filter((c) => !f.channel || f.channel === c)
    .map((c) => {
      const r = byChannel.find((x) => x.channel === c);
      return { channel: c === "EMAIL" ? "Email" : "WhatsApp", sent: r?.sent ?? 0, sandbox: r?.sandbox ?? 0, failed: r?.failed ?? 0, pending: r?.pending ?? 0, total: (r?.sent ?? 0) + (r?.sandbox ?? 0) + (r?.failed ?? 0) + (r?.pending ?? 0) };
    });
  const msgTotal = channelRows.reduce((s, r) => s + r.total, 0);
  const sandboxTotal = channelRows.reduce((s, r) => s + r.sandbox, 0);

  return baseReport(rc, "automation", {
    empty: total === 0 && msgTotal === 0,
    callouts: sandboxTotal
      ? [{ tone: "warning", text: `${sandboxTotal} automated message(s) were created in sandbox mode and were not delivered (no provider connected).` }]
      : [],
    kpis: [
      { id: "runs", label: "Workflow runs", value: total, format: "count", hint: "Test runs excluded" },
      { id: "success", label: "Success rate", value: ratePct(completed, completed + failed), format: "percent", hint: `${completed} completed · ${failed} failed` },
      { id: "failed", label: "Failed runs", value: failed, format: "count" },
      { id: "avg", label: "Average run time", value: t.avg_seconds === null ? null : round(t.avg_seconds, 3), format: "duration", hint: `Median ${t.median_seconds === null ? "—" : formatDuration(t.median_seconds)} · includes delays` },
      { id: "messages", label: "Messages sent by automations", value: channelRows.reduce((s, r) => s + r.sent, 0), format: "count", hint: `${sandboxTotal} sandbox – not delivered` },
    ],
    sections: [
      {
        id: "status",
        title: "Runs by status",
        description: "Workflow runs started in the period, by their current status.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "status", valueKey: "runs", format: "count", valueLabel: "Runs" },
        table: {
          columns: [
            { key: "status", label: "Status", format: "text" },
            { key: "runs", label: "Runs", format: "count" },
            { key: "share", label: "Share", format: "percent" },
          ],
          rows: total ? statusRows : [],
          total: total ? { status: "Total", runs: total, share: 100 } : null,
          emptyText: "No workflow runs in this period.",
        },
      },
      {
        id: "messages",
        title: "Messages sent by automations",
        description: "Outbound messages created by workflow runs in the period.",
        width: "half",
        table: {
          columns: [
            { key: "channel", label: "Channel", format: "text" },
            { key: "sent", label: "Sent", format: "count" },
            { key: "sandbox", label: "Sandbox (not delivered)", format: "count" },
            { key: "failed", label: "Failed / blocked", format: "count" },
            { key: "pending", label: "Queued / awaiting approval", format: "count" },
            { key: "total", label: "Total", format: "count" },
          ],
          rows: msgTotal ? channelRows : [],
          emptyText: "No automated messages in this period.",
        },
      },
      {
        id: "workflows",
        title: "Top workflows",
        description: "Busiest workflows in the period (top 15 by runs).",
        width: "full",
        chart: { kind: "bar-list", labelKey: "workflow", valueKey: "runs", format: "count", valueLabel: "Runs", limit: 10 },
        table: {
          columns: [
            { key: "workflow", label: "Workflow", format: "text" },
            { key: "status", label: "Status", format: "text" },
            { key: "runs", label: "Runs", format: "count" },
            { key: "completed", label: "Completed", format: "count" },
            { key: "failed", label: "Failed", format: "count" },
            { key: "success", label: "Success rate", format: "percent" },
            { key: "avg_seconds", label: "Avg. run time", format: "duration" },
            { key: "sent", label: "Messages sent", format: "count" },
            { key: "sandbox", label: "Sandbox messages", format: "count" },
            { key: "last_run", label: "Last run", format: "text" },
          ],
          rows: workflowRows,
          emptyText: "No workflow runs in this period.",
        },
      },
      {
        id: "errors",
        title: "Top errors",
        description: "Most frequent failure messages of runs started in the period.",
        width: "full",
        table: {
          columns: [
            { key: "error", label: "Error", format: "text" },
            { key: "failures", label: "Failed runs", format: "count" },
            { key: "workflows", label: "Workflows affected", format: "count" },
            { key: "last_seen", label: "Last seen", format: "text" },
          ],
          rows: errors.map((e) => ({ error: e.error, failures: e.failures, workflows: e.workflows, last_seen: format(new Date(e.last_seen), "d MMM yyyy, HH:mm") })),
          emptyText: "No failed runs in this period.",
        },
      },
    ],
    notes: [
      "Runs started in the period; test (dry) runs are excluded. Success rate = completed ÷ (completed + failed); runs still waiting, skipped or cancelled are not part of the rate.",
      "Run time = start to finish of completed runs, including any delay steps (so workflows with waits show long run times).",
      "Messages: outbound messages created by workflow runs. Sent = accepted by a provider; sandbox messages were never delivered.",
      ...(f.ownerId ? ["For one person: runs on leads, deals, contacts and companies they own or tasks assigned to them, and messages to their leads/contacts."] : []),
    ],
  });
}

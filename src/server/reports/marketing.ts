import { tenantDb } from "@/server/db";
import type { ReportContext } from "./filters";
import { ratePct, round } from "./math";
import { empty, query, raw, sql } from "./sql";
import type { ReportData } from "./types";
import { baseReport } from "./base";

type CampaignRow = {
  campaign_id: string;
  recipients: number;
  skipped: number;
  live_messages: number;
  sandbox_messages: number;
  failed_messages: number;
  reached: number;
  sandbox_only: number;
  delivered: number;
  opened: number;
  clicked: number;
  replied: number;
  converted: number;
};

/** "12.5% of reached recipients", or why there is no rate. */
function ofReached(n: number, reached: number): string {
  const rate = ratePct(n, reached);
  return rate === null ? "No recipients reached with a live message" : `${rate.toFixed(1)}% of reached recipients`;
}

const STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", SCHEDULED: "Scheduled", RUNNING: "Running", PAUSED: "Paused", COMPLETED: "Completed", CANCELLED: "Cancelled" };

/** Marketing: campaign delivery/engagement (sandbox sends separate), form submissions and UTM performance. */
export async function marketingReport(rc: ReportContext): Promise<ReportData> {
  const { ctx, f } = rc;
  const org = ctx.organizationId;
  const { from, to } = f.range;
  const owner = f.ownerId;
  const recipientOwner = owner ? sql`AND (l."ownerId" = ${owner} OR ct."ownerId" = ${owner})` : empty;
  const channel = f.channel ? sql`AND c.channel::text = ${f.channel}` : empty;
  const converted = sql`(l.status = 'CONVERTED' OR st.type = 'WON')`;
  const utmCohort = sql`l."organizationId" = ${org} AND l."createdAt" BETWEEN ${from} AND ${to} ${owner ? sql`AND l."ownerId" = ${owner}` : empty}`;

  const utmQuery = (column: "utmCampaign" | "utmSource") =>
    query<{ value: string | null; leads: number; converted: number; won_value: number }>(sql`
      SELECT NULLIF(lower(trim(${raw(`l."${column}"`)})), '') AS value,
        count(*)::int AS leads,
        count(*) FILTER (WHERE ${converted})::int AS converted,
        COALESCE(sum(w.value), 0)::float8 AS won_value
      FROM "Lead" l
      JOIN "LeadStage" st ON st.id = l."stageId" AND st."organizationId" = ${org}
      LEFT JOIN LATERAL (
        SELECT sum(d.value) AS value FROM "Deal" d WHERE d."organizationId" = ${org} AND d."leadId" = l.id AND d.status = 'WON'
      ) w ON true
      WHERE ${utmCohort}
      GROUP BY 1`);

  const [campaignRows, forms, utmCampaigns, utmSources, campaigns, formList] = await Promise.all([
    query<CampaignRow>(sql`
      WITH rec AS (
        SELECT r.id, r."campaignId", r.status, r."deliveredAt", r."openedAt", r."clickedAt", r."repliedAt", r."convertedAt"
        FROM "CampaignRecipient" r
        JOIN "Campaign" c ON c.id = r."campaignId" AND c."organizationId" = ${org}
        LEFT JOIN "Lead" l ON l.id = r."leadId" AND l."organizationId" = ${org}
        LEFT JOIN "Contact" ct ON ct.id = r."contactId" AND ct."organizationId" = ${org}
        WHERE r."organizationId" = ${org} AND r."createdAt" BETWEEN ${from} AND ${to} ${channel} ${recipientOwner}
      ), msg AS (
        SELECT m."campaignRecipientId" AS rid,
          count(*) FILTER (WHERE m.status IN ('SENT', 'DELIVERED', 'READ'))::int AS live,
          count(*) FILTER (WHERE m.status = 'SANDBOX')::int AS sandbox,
          count(*) FILTER (WHERE m.status IN ('FAILED', 'BLOCKED'))::int AS failed
        FROM "Message" m
        WHERE m."organizationId" = ${org} AND m.direction = 'OUTBOUND' AND m."campaignRecipientId" IN (SELECT id FROM rec)
        GROUP BY 1
      )
      SELECT rec."campaignId" AS campaign_id,
        count(*)::int AS recipients,
        count(*) FILTER (WHERE rec.status = 'SKIPPED')::int AS skipped,
        COALESCE(sum(msg.live), 0)::int AS live_messages,
        COALESCE(sum(msg.sandbox), 0)::int AS sandbox_messages,
        COALESCE(sum(msg.failed), 0)::int AS failed_messages,
        count(*) FILTER (WHERE msg.live > 0)::int AS reached,
        count(*) FILTER (WHERE COALESCE(msg.live, 0) = 0 AND msg.sandbox > 0)::int AS sandbox_only,
        count(*) FILTER (WHERE msg.live > 0 AND rec."deliveredAt" IS NOT NULL)::int AS delivered,
        count(*) FILTER (WHERE msg.live > 0 AND rec."openedAt" IS NOT NULL)::int AS opened,
        count(*) FILTER (WHERE msg.live > 0 AND rec."clickedAt" IS NOT NULL)::int AS clicked,
        count(*) FILTER (WHERE msg.live > 0 AND rec."repliedAt" IS NOT NULL)::int AS replied,
        count(*) FILTER (WHERE msg.live > 0 AND rec."convertedAt" IS NOT NULL)::int AS converted
      FROM rec LEFT JOIN msg ON msg.rid = rec.id
      GROUP BY 1`),
    query<{ form_id: string; submissions: number; accepted: number; duplicates: number; spam: number; rejected: number; leads: number; converted: number }>(sql`
      SELECT s."formId" AS form_id,
        count(*)::int AS submissions,
        count(*) FILTER (WHERE s.status = 'ACCEPTED')::int AS accepted,
        count(*) FILTER (WHERE s.status = 'DUPLICATE')::int AS duplicates,
        count(*) FILTER (WHERE s.status = 'SPAM')::int AS spam,
        count(*) FILTER (WHERE s.status = 'REJECTED')::int AS rejected,
        count(DISTINCT s."leadId")::int AS leads,
        count(DISTINCT s."leadId") FILTER (WHERE ${converted})::int AS converted
      FROM "FormSubmission" s
      LEFT JOIN "Lead" l ON l.id = s."leadId" AND l."organizationId" = ${org}
      LEFT JOIN "LeadStage" st ON st.id = l."stageId" AND st."organizationId" = ${org}
      WHERE s."organizationId" = ${org} AND s."createdAt" BETWEEN ${from} AND ${to} ${owner ? sql`AND l."ownerId" = ${owner}` : empty}
      GROUP BY 1`),
    utmQuery("utmCampaign"),
    utmQuery("utmSource"),
    tenantDb(org).campaign.findMany({ select: { id: true, name: true, channel: true, status: true } }),
    tenantDb(org).form.findMany({ select: { id: true, name: true } }),
  ]);

  const campaignTable = campaignRows
    .map((r) => {
      const c = campaigns.find((x) => x.id === r.campaign_id);
      return {
        campaign: c?.name ?? "Deleted campaign",
        channel: c ? (c.channel === "EMAIL" ? "Email" : "WhatsApp") : "—",
        status: c ? (STATUS_LABEL[c.status] ?? c.status) : "—",
        recipients: r.recipients,
        sent: r.live_messages,
        sandbox: r.sandbox_messages,
        failed: r.failed_messages,
        reached: r.reached,
        delivered: r.delivered,
        opened: r.opened,
        clicked: r.clicked,
        replied: r.replied,
        converted: r.converted,
        conversion: ratePct(r.converted, r.reached),
      };
    })
    .sort((a, b) => b.recipients - a.recipients || a.campaign.localeCompare(b.campaign));
  const sum = (k: keyof CampaignRow) => campaignRows.reduce((s, r) => s + (r[k] as number), 0);
  const totals = { sent: sum("live_messages"), sandbox: sum("sandbox_messages"), reached: sum("reached"), replied: sum("replied"), converted: sum("converted"), recipients: sum("recipients") };

  const formTable = forms
    .map((r) => ({
      form: formList.find((x) => x.id === r.form_id)?.name ?? "Deleted form",
      submissions: r.submissions,
      accepted: r.accepted,
      duplicates: r.duplicates,
      spam: r.spam + r.rejected,
      leads: r.leads,
      converted: r.converted,
      conversion: ratePct(r.converted, r.leads),
    }))
    .sort((a, b) => b.submissions - a.submissions || a.form.localeCompare(b.form));
  const formTotals = {
    submissions: forms.reduce((s, r) => s + r.submissions, 0),
    leads: forms.reduce((s, r) => s + r.leads, 0),
    converted: forms.reduce((s, r) => s + r.converted, 0),
  };

  const utmRows = (rows: { value: string | null; leads: number; converted: number; won_value: number }[]) => {
    const tagged = rows
      .filter((r) => r.value !== null)
      .map((r) => ({ value: r.value!, leads: r.leads, converted: r.converted, conversion: ratePct(r.converted, r.leads), won_value: round(r.won_value) }))
      .sort((a, b) => b.leads - a.leads || b.won_value - a.won_value || a.value.localeCompare(b.value));
    const top = tagged.slice(0, 20);
    const rest = tagged.slice(20);
    const untagged = rows.find((r) => r.value === null);
    return [
      ...top,
      ...(rest.length
        ? [{ value: `Other (${rest.length})`, leads: rest.reduce((s, r) => s + r.leads, 0), converted: rest.reduce((s, r) => s + r.converted, 0), conversion: ratePct(rest.reduce((s, r) => s + r.converted, 0), rest.reduce((s, r) => s + r.leads, 0)), won_value: round(rest.reduce((s, r) => s + r.won_value, 0)) }]
        : []),
      ...(untagged ? [{ value: "(no UTM value)", leads: untagged.leads, converted: untagged.converted, conversion: ratePct(untagged.converted, untagged.leads), won_value: round(untagged.won_value) }] : []),
    ];
  };
  const utmColumns = (label: string) => [
    { key: "value", label, format: "text" as const },
    { key: "leads", label: "New leads", format: "count" as const },
    { key: "converted", label: "Converted", format: "count" as const },
    { key: "conversion", label: "Conversion rate", format: "percent" as const },
    { key: "won_value", label: "Won deal value", format: "money" as const },
  ];
  const utmCampaignRows = utmRows(utmCampaigns);
  const utmSourceRows = utmRows(utmSources);
  const anyUtm = utmCampaignRows.some((r) => r.value !== "(no UTM value)") || utmSourceRows.some((r) => r.value !== "(no UTM value)");

  return baseReport(rc, "marketing", {
    empty: campaignRows.length === 0 && forms.length === 0 && !anyUtm,
    callouts: totals.sandbox
      ? [{ tone: "warning", text: `${totals.sandbox} campaign message(s) were created in sandbox mode and were not delivered (no provider connected). They are listed separately and excluded from reach, engagement and conversions.` }]
      : [],
    kpis: [
      { id: "sent", label: "Campaign messages sent", value: totals.sent, format: "count", hint: "Accepted by the email/WhatsApp provider" },
      { id: "sandbox", label: "Sandbox – not delivered", value: totals.sandbox, format: "count", hint: "Messages created without a connected provider" },
      { id: "reached", label: "Recipients reached", value: totals.reached, format: "count", hint: `of ${totals.recipients} enrolled` },
      { id: "replied", label: "Replies", value: totals.replied, format: "count", hint: ofReached(totals.replied, totals.reached) },
      { id: "converted", label: "Campaign conversions", value: totals.converted, format: "count", hint: ofReached(totals.converted, totals.reached) },
      { id: "forms", label: "Form submissions", value: formTotals.submissions, format: "count", hint: `${formTotals.leads} lead(s) · ${formTotals.converted} converted` },
    ],
    sections: [
      {
        id: "campaigns",
        title: "Campaign performance",
        description: "Recipients enrolled in the period and their outcomes to date. Engagement counts only recipients who received a live (non-sandbox) message.",
        width: "full",
        table: {
          columns: [
            { key: "campaign", label: "Campaign", format: "text" },
            { key: "channel", label: "Channel", format: "text" },
            { key: "status", label: "Status", format: "text" },
            { key: "recipients", label: "Recipients", format: "count" },
            { key: "sent", label: "Sent", format: "count" },
            { key: "sandbox", label: "Sandbox (not delivered)", format: "count" },
            { key: "failed", label: "Failed / blocked", format: "count" },
            { key: "reached", label: "Reached", format: "count" },
            { key: "delivered", label: "Delivered", format: "count" },
            { key: "opened", label: "Opened", format: "count" },
            { key: "clicked", label: "Clicked", format: "count" },
            { key: "replied", label: "Replied", format: "count" },
            { key: "converted", label: "Converted", format: "count" },
            { key: "conversion", label: "Conversion rate", format: "percent" },
          ],
          rows: campaignTable,
          emptyText: "No campaign recipients were enrolled in this period.",
        },
      },
      {
        id: "forms",
        title: "Form submissions",
        description: "Submissions received in the period, the leads they created or matched, and how many of those leads converted.",
        width: "full",
        chart: { kind: "bar-list", labelKey: "form", valueKey: "submissions", format: "count", valueLabel: "Submissions" },
        table: {
          columns: [
            { key: "form", label: "Form", format: "text" },
            { key: "submissions", label: "Submissions", format: "count" },
            { key: "accepted", label: "New leads", format: "count" },
            { key: "duplicates", label: "Matched existing lead", format: "count" },
            { key: "spam", label: "Spam / rejected", format: "count" },
            { key: "leads", label: "Leads linked", format: "count" },
            { key: "converted", label: "Converted", format: "count" },
            { key: "conversion", label: "Conversion rate", format: "percent" },
          ],
          rows: formTable,
          total: formTable.length
            ? {
                form: "Total",
                submissions: formTotals.submissions,
                accepted: forms.reduce((s, r) => s + r.accepted, 0),
                duplicates: forms.reduce((s, r) => s + r.duplicates, 0),
                spam: forms.reduce((s, r) => s + r.spam + r.rejected, 0),
                leads: formTotals.leads,
                converted: formTotals.converted,
                conversion: ratePct(formTotals.converted, formTotals.leads),
              }
            : null,
          emptyText: "No form submissions in this period.",
        },
      },
      {
        id: "utm-campaigns",
        title: "UTM campaign performance",
        description: "Leads created in the period by utm_campaign.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "value", valueKey: "leads", format: "count", valueLabel: "New leads", limit: 10 },
        table: { columns: utmColumns("utm_campaign"), rows: anyUtm ? utmCampaignRows : [], emptyText: "No leads with UTM tags in this period." },
      },
      {
        id: "utm-sources",
        title: "UTM source performance",
        description: "Leads created in the period by utm_source.",
        width: "half",
        chart: { kind: "bar-list", labelKey: "value", valueKey: "leads", format: "count", valueLabel: "New leads", limit: 10 },
        table: { columns: utmColumns("utm_source"), rows: anyUtm ? utmSourceRows : [], emptyText: "No leads with UTM tags in this period." },
      },
    ],
    notes: [
      "Campaigns: recipients enrolled in the period. Sent = messages accepted by a provider; sandbox messages were never delivered and are shown separately. Reached = recipients with at least one live message; delivered/opened/clicked/replied/converted count only reached recipients.",
      "Opens are only tracked for emails with open tracking on (and WhatsApp read receipts). Conversions are attributed when the recipient's lead converts, they become a customer or a deal is won within the campaign's conversion window.",
      "Forms: a submission either creates a new lead or is matched to an existing one; a linked lead counts as converted when it was converted or is in a won stage.",
      "UTM: values are compared case-insensitively. Won deal value = deals won from those leads (any date).",
      ...(f.ownerId ? ["For one person, campaign recipients, form submissions and leads owned by them are included."] : []),
    ],
  });
}

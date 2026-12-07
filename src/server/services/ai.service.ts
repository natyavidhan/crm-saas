import { z } from "zod";
import { format, addDays, subDays } from "date-fns";
import { authorize, can, canAny, type Ctx } from "@/server/context";
import { prisma, tenantDb } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { runAi } from "@/server/ai/provider";
import { firstNameOnly, promptText, redactPII } from "@/server/ai/redact";
import { getConversation } from "@/server/services/inbox.service";
import { getLead } from "@/server/services/lead.service";
import { getDeal } from "@/server/services/deal.service";
import { getContact } from "@/server/services/contact.service";
import { listTimeline } from "@/server/services/activity.service";
import { getDashboard, resolveRange } from "@/server/reports/dashboard";
import { toNumber } from "@/lib/utils-shared";

/**
 * AI assistance features. All of them are advisory: nothing is changed or sent automatically.
 * Drafts for customers are returned to the composer and AI-written messages are held for
 * approval by default (see inbox.service sendFromInbox). Each function enforces the same record
 * access as the corresponding page before anything is sent to the provider.
 */

const scope = (ctx: Ctx) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const day = (d: Date | string | null | undefined) => (d ? format(new Date(d), "yyyy-MM-dd") : "unknown");

async function orgName(ctx: Ctx) {
  const org = await prisma.organization.findUnique({ where: { id: ctx.organizationId }, select: { name: true, currency: true } });
  return { name: org?.name ?? "our company", currency: org?.currency ?? "INR" };
}

// ───────────────────────────── Inbox: draft reply ─────────────────────────────

const VISIBLE_TO_CUSTOMER = new Set(["SENT", "DELIVERED", "READ", "QUEUED", "SENDING", "SCHEDULED", "SANDBOX", "RECEIVED"]);

export async function draftReply(ctx: Ctx, conversationId: string) {
  authorize(ctx, "ai.use");
  authorize(ctx, "inbox.send");
  const convo = await getConversation(ctx, conversationId);
  const [{ name: company }, me] = await Promise.all([orgName(ctx), ctx.userId ? prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }) : null]);
  // Internal notes are never included in a customer-facing draft.
  const transcript = convo.messages
    .filter((m) => m.direction !== "INTERNAL" && (m.direction === "INBOUND" || VISIBLE_TO_CUSTOMER.has(m.status)))
    .slice(-12)
    .map((m) => `${m.direction === "INBOUND" ? "Customer" : "Us"} (${day(m.createdAt)}): ${promptText(m.body, 1500)}`)
    .join("\n\n");
  if (!convo.messages.some((m) => m.direction === "INBOUND")) throw new ValidationError("There is no customer message to reply to yet.");
  const customer = firstNameOnly(convo.contact?.firstName ?? convo.lead?.firstName ?? null);
  const agent = firstNameOnly(me?.name ?? null);
  const channelRules =
    convo.channel === "WHATSAPP"
      ? "This is a WhatsApp message: keep it under 600 characters, conversational, no subject line, no markdown, no formal sign-off."
      : `This is an email body in plain text: include a short greeting${customer ? ` using the name ${customer}` : ""} and sign off as ${agent ?? "the team"} from ${company}. No subject line.`;
  const { output } = await runAi(scope(ctx), {
    feature: "inbox.draft",
    system: [
      `You draft replies for the sales and support team at ${company}.`,
      "Reply in the language of the customer's latest message. Be concise, warm and professional.",
      "Never invent facts: prices, discounts, availability, dates, delivery times, policies or commitments that do not appear in the conversation. If something needs checking, say the team will confirm.",
      "Some details were replaced with placeholders such as [email] or [phone]; never write those placeholders in the reply.",
      "Output only the message text.",
      channelRules,
    ].join("\n"),
    prompt: `Conversation so far (oldest first):\n\n${transcript}\n\nWrite our next reply to the customer.`,
  });
  const draft = output.replace(/\[(email|phone|card number|gstin|pan)\]/gi, "").trim().slice(0, convo.channel === "WHATSAPP" ? 1000 : 6000);
  return { draft };
}

// ───────────────────────────── Inbox: summary & sentiment ─────────────────────────────

const SENTIMENTS = ["positive", "neutral", "negative", "mixed"] as const;
const conversationSummarySchema = z.object({
  summary: z.string().transform((s) => s.trim().slice(0, 1500)),
  sentiment: z.enum(SENTIMENTS),
  sentimentReason: z.string().transform((s) => s.trim().slice(0, 300)),
  customerIntent: z.string().transform((s) => s.trim().slice(0, 300)),
  suggestedNextStep: z.string().transform((s) => s.trim().slice(0, 300)),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
const conversationSummaryJson = {
  type: "object",
  properties: {
    summary: { type: "string", description: "3-5 sentence summary of the conversation" },
    sentiment: { type: "string", enum: [...SENTIMENTS], description: "The customer's current sentiment" },
    sentimentReason: { type: "string", description: "One sentence explaining the sentiment" },
    customerIntent: { type: "string", description: "What the customer wants, in one sentence" },
    suggestedNextStep: { type: "string", description: "The most useful next action for our team" },
  },
  required: ["summary", "sentiment", "sentimentReason", "customerIntent", "suggestedNextStep"],
  additionalProperties: false,
};

export async function summarizeConversation(ctx: Ctx, conversationId: string): Promise<ConversationSummary> {
  authorize(ctx, "ai.use");
  const convo = await getConversation(ctx, conversationId);
  const lines = convo.messages
    .filter((m) => m.status !== "CANCELLED")
    .slice(-30)
    .map((m) => `${m.direction === "INBOUND" ? "Customer" : m.direction === "INTERNAL" ? "Internal note" : "Us"} (${day(m.createdAt)}): ${promptText(m.body, 1200)}`)
    .join("\n\n");
  if (!lines) throw new ValidationError("This conversation has no messages yet.");
  const { output } = await runAi(scope(ctx), {
    feature: "inbox.summary",
    system: "You summarise customer conversations for a CRM. Be factual and brief; do not speculate beyond the messages. Placeholders such as [email] stand for redacted details.",
    prompt: `Channel: ${convo.channel.toLowerCase()}\n\n${lines}`,
    schema: { json: conversationSummaryJson, parse: conversationSummarySchema },
  });
  return output;
}

// ───────────────────────────── Record insights (lead / contact / deal) ─────────────────────────────

const PRIORITIES = ["high", "medium", "low"] as const;
const insightSchema = z.object({
  summary: z.string().transform((s) => s.trim().slice(0, 1500)),
  priority: z.enum(PRIORITIES),
  priorityReason: z.string().transform((s) => s.trim().slice(0, 400)),
  nextSteps: z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, 300)).filter(Boolean).slice(0, 4)),
  risks: z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, 300)).filter(Boolean).slice(0, 4)),
  followUpInDays: z.number().transform((n) => Math.max(0, Math.min(60, Math.round(n)))),
});
export type RecordInsight = z.infer<typeof insightSchema> & { generatedAt: string };
const insightJson = {
  type: "object",
  properties: {
    summary: { type: "string", description: "Short overview of where this relationship stands (3-5 sentences)" },
    priority: { type: "string", enum: [...PRIORITIES], description: "How urgently the owner should act on this record" },
    priorityReason: { type: "string", description: "One or two sentences justifying the priority using the data given" },
    nextSteps: { type: "array", items: { type: "string" }, description: "Up to 4 concrete next actions, most important first" },
    risks: { type: "array", items: { type: "string" }, description: "Up to 4 risks or gaps (empty if none)" },
    followUpInDays: { type: "integer", description: "Recommended days until the next follow-up (0 = today)" },
  },
  required: ["summary", "priority", "priorityReason", "nextSteps", "risks", "followUpInDays"],
  additionalProperties: false,
};

type TimelineEntry = Awaited<ReturnType<typeof listTimeline>>[number];
function timelineLines(items: TimelineEntry[]) {
  return items
    .slice(0, 30)
    .map((a) => `- ${day(a.occurredAt)} ${a.type.toLowerCase()}: ${promptText(a.title, 200)}${a.body ? ` — ${promptText(a.body, 500)}` : ""}`)
    .join("\n");
}

const INSIGHT_SYSTEM =
  "You are a sales assistant inside a CRM. Analyse the record and recommend what the owner should do next. Base every statement on the data provided; if information is missing, say so rather than guessing. Today is {today}. Amounts are in {currency}. Placeholders such as [email] stand for redacted details.";

export async function recordInsights(ctx: Ctx, type: "lead" | "contact" | "deal", id: string): Promise<RecordInsight> {
  authorize(ctx, "ai.use");
  const { currency } = await orgName(ctx);
  let facts: string;
  let timeline: TimelineEntry[];
  if (type === "lead") {
    const { lead, scoring } = await getLead(ctx, id);
    timeline = await listTimeline(ctx, { leadId: lead.id }, { limit: 30 });
    facts = [
      `Record: lead`,
      `Stage: ${lead.stage?.name ?? "unknown"} (status ${lead.status.toLowerCase()})`,
      `Source: ${lead.source?.name ?? "unknown"}`,
      `Lead score: ${lead.score}/100${scoring.factors.length ? ` (factors: ${scoring.factors.map((f) => `${f.label} ${f.points > 0 ? "+" : ""}${f.points}`).join(", ")})` : ""}`,
      `Created: ${day(lead.createdAt)}; last activity: ${day(lead.lastActivityAt)}`,
      lead.estimatedValue ? `Estimated value: ${toNumber(lead.estimatedValue)}` : null,
      lead.jobTitle ? `Job title: ${promptText(lead.jobTitle, 100)}` : null,
      lead.city || lead.state ? `Location: ${[lead.city, lead.state].filter(Boolean).join(", ")}` : null,
      `Has email: ${lead.email ? "yes" : "no"}; has phone: ${lead.phone ? "yes" : "no"}; email opt-in: ${lead.emailOptIn ? "yes" : "no"}; WhatsApp opt-in: ${lead.whatsappOptIn ? "yes" : "no"}`,
      lead.stageHistory.length ? `Stage changes: ${lead.stageHistory.slice(0, 8).map((h) => `${day(h.changedAt)} ${h.fromStage?.name ?? "—"}→${h.toStage?.name ?? "—"}`).join("; ")}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  } else if (type === "deal") {
    const deal = await getDeal(ctx, id);
    timeline = await listTimeline(ctx, { dealId: deal.id }, { limit: 30 });
    const stages = deal.pipeline.stages.map((s) => `${s.name} (${s.probability}%)`).join(" → ");
    facts = [
      `Record: deal`,
      `Pipeline stages: ${stages}`,
      `Current stage: ${deal.stage.name} (${deal.stage.probability}% probability); status ${deal.status.toLowerCase()}`,
      `Value: ${toNumber(deal.value)}; expected close: ${day(deal.expectedCloseDate)}`,
      `Created: ${day(deal.createdAt)}; days in current stage: ${Math.floor((Date.now() - new Date(deal.stageChangedAt ?? deal.createdAt).getTime()) / 86_400_000)}`,
      deal.lostReason ? `Lost reason: ${deal.lostReason.name}` : null,
      `Quotations: ${deal.quotations.map((q) => `${q.status.toLowerCase()} ${toNumber(q.total)}`).join(", ") || "none"}`,
      `Invoices: ${deal.invoices.map((i) => `${i.status.toLowerCase()} ${toNumber(i.total)} (due ${toNumber(i.balanceDue)})`).join(", ") || "none"}`,
      deal.stageHistory.length ? `Stage changes: ${deal.stageHistory.slice(0, 8).map((h) => `${day(h.changedAt)} ${h.fromStage?.name ?? "—"}→${h.toStage?.name ?? "—"}`).join("; ")}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  } else {
    const { contact: c, financials } = await getContact(ctx, id);
    timeline = await listTimeline(ctx, { contactId: c.id }, { limit: 30 });
    facts = [
      `Record: contact (${c.companyId ? "business contact (B2B)" : "individual customer (B2C)"})`,
      `Lifecycle stage: ${c.lifecycleStage.toLowerCase()}${c.customerSince ? `; customer since ${day(c.customerSince)}` : ""}`,
      `Lifetime value (payments received): ${financials.lifetimeValue}; outstanding invoices: ${financials.outstanding} across ${financials.invoiceCount} invoices`,
      `Deals: ${c.deals.map((d) => `${d.status.toLowerCase()} ${toNumber(d.value)} (${d.stage.name})`).join(", ") || "none"}`,
      `Last activity: ${day(c.lastActivityAt)}; email opt-in: ${c.emailOptIn ? "yes" : "no"}; WhatsApp opt-in: ${c.whatsappOptIn ? "yes" : "no"}`,
    ].join("\n");
  }
  const tl = timelineLines(timeline);
  const { output } = await runAi(scope(ctx), {
    feature: `insights.${type}`,
    system: INSIGHT_SYSTEM.replace("{today}", day(new Date())).replace("{currency}", currency),
    prompt: `${facts}\n\nRecent activity (newest first):\n${tl || "- none recorded"}`,
    schema: { json: insightJson, parse: insightSchema },
  });
  return { ...output, generatedAt: new Date().toISOString() };
}

// ───────────────────────────── Performance summary ─────────────────────────────

const performanceSchema = z.object({
  headline: z.string().transform((s) => s.trim().slice(0, 300)),
  highlights: z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, 300)).filter(Boolean).slice(0, 5)),
  concerns: z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, 300)).filter(Boolean).slice(0, 5)),
  recommendations: z.array(z.string()).transform((a) => a.map((s) => s.trim().slice(0, 300)).filter(Boolean).slice(0, 5)),
});
export type PerformanceSummary = z.infer<typeof performanceSchema> & { rangeLabel: string; generatedAt: string };
const performanceJson = {
  type: "object",
  properties: {
    headline: { type: "string", description: "One-sentence takeaway for the period" },
    highlights: { type: "array", items: { type: "string" }, description: "Up to 5 positive developments, each citing numbers" },
    concerns: { type: "array", items: { type: "string" }, description: "Up to 5 problems or risks, each citing numbers" },
    recommendations: { type: "array", items: { type: "string" }, description: "Up to 5 specific actions" },
  },
  required: ["headline", "highlights", "concerns", "recommendations"],
  additionalProperties: false,
};

export async function performanceSummary(ctx: Ctx, input: { range?: string; from?: string; to?: string; owner?: string }): Promise<PerformanceSummary> {
  authorize(ctx, "ai.use");
  if (!canAny(ctx, ["reports.read.all", "reports.read.own"])) throw new ForbiddenError();
  const range = resolveRange(input.range, input.from, input.to);
  // Same scoping as the dashboard: users without org-wide access always get their own numbers.
  const data = await getDashboard(ctx, range, { ownerId: input.owner });
  const { currency } = await orgName(ctx);
  const k = data.kpis;
  const pctText = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : `${v.toFixed(1)}%`);
  const lines = [
    `Scope: ${data.scope === "organization" ? "whole organisation" : data.scope === "personal" ? "my own records" : "one team member's records"}; period: ${range.label} (${day(range.from)} to ${day(range.to)}), compared with the previous period of equal length.`,
    `New leads: ${k.newLeads} (change ${pctText(k.newLeadsChange)}); converted: ${k.convertedInRange}; conversion rate ${pctText(k.conversionRate)}`,
    `Deals won: ${k.wonCount} worth ${k.wonValue} (change ${pctText(k.wonValueChange)}); win rate ${pctText(k.winRate)}`,
    `Payments collected: ${k.revenue} (change ${pctText(k.revenueChange)}); outstanding invoices: ${k.outstanding}`,
    `Active customers: ${k.activeCustomers} (+${k.newCustomers} new); pending follow-ups: ${k.pendingFollowUps}; overdue tasks: ${k.overdueTasks}`,
    `Open pipeline by stage: ${data.pipeline.stages.map((s) => `${s.stage} ${s.count} deals / ${s.value}`).join("; ") || "no open deals"}`,
    `Lead sources: ${data.leadSources.map((s) => `${s.source} ${s.leads} leads, ${s.converted} converted`).join("; ") || "none"}`,
    data.team.length ? `Team (first names): ${data.team.map((t) => `${firstNameOnly(t.name) ?? "Member"}: ${t.leads} leads assigned, ${t.converted} converted, ${t.won} won (${t.wonValue}), ${t.tasksDone} tasks done, ${t.activities} logged activities`).join("; ")}` : null,
    `Revenue trend (month: collected / won value): ${data.revenueTrend.map((m) => `${m.month}: ${m.collected} / ${m.won}`).join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
  const { output } = await runAi(scope(ctx), {
    feature: "reports.performance",
    system: `You are a sales operations analyst. Summarise CRM performance for a manager using only the figures provided. Amounts are in ${currency}. Be specific and brief; when a figure is unavailable, don't guess.`,
    prompt: lines,
    schema: { json: performanceJson, parse: performanceSchema },
  });
  return { ...output, rangeLabel: range.label, generatedAt: new Date().toISOString() };
}

// ───────────────────────────── Natural-language search ─────────────────────────────

const ENTITIES = ["leads", "deals", "contacts", "tasks"] as const;
const SORTS = ["newest", "oldest", "highest_score", "highest_value", "recent_activity", "due_soonest", "closing_soonest"] as const;
const nlSchema = z.object({
  entity: z.enum(ENTITIES),
  searchText: z.string().transform((s) => s.trim().slice(0, 100)),
  stage: z.string(),
  source: z.string(),
  tag: z.string(),
  onlyMine: z.boolean(),
  leadStatus: z.enum(["ACTIVE", "ARCHIVED", "CONVERTED", "ALL"]),
  dealStatus: z.enum(["OPEN", "WON", "LOST", "ALL"]),
  lifecycle: z.enum(["PROSPECT", "CUSTOMER", "CHURNED", "ANY"]),
  taskView: z.enum(["mine", "team", "overdue", "today", "upcoming", "completed", "all"]),
  minScore: z.number(),
  createdWithinDays: z.number(),
  closingWithinDays: z.number(),
  sort: z.enum(SORTS),
  explanation: z.string().transform((s) => s.trim().slice(0, 300)),
});
const nlJson = {
  type: "object",
  properties: {
    entity: { type: "string", enum: [...ENTITIES] },
    searchText: { type: "string", description: "Free-text name/email/company search term, or empty string" },
    stage: { type: "string", description: "Exact stage name from the provided lists, or empty string" },
    source: { type: "string", description: "Exact lead source name from the provided list, or empty string" },
    tag: { type: "string", description: "Exact tag name from the provided list, or empty string" },
    onlyMine: { type: "boolean", description: "True when the user asks for their own records" },
    leadStatus: { type: "string", enum: ["ACTIVE", "ARCHIVED", "CONVERTED", "ALL"] },
    dealStatus: { type: "string", enum: ["OPEN", "WON", "LOST", "ALL"] },
    lifecycle: { type: "string", enum: ["PROSPECT", "CUSTOMER", "CHURNED", "ANY"] },
    taskView: { type: "string", enum: ["mine", "team", "overdue", "today", "upcoming", "completed", "all"] },
    minScore: { type: "integer", description: "Minimum lead score 0-100, or -1 for none" },
    createdWithinDays: { type: "integer", description: "Only records created in the last N days, or 0 for none" },
    closingWithinDays: { type: "integer", description: "Deals expected to close within N days, or 0 for none" },
    sort: { type: "string", enum: [...SORTS] },
    explanation: { type: "string", description: "One short sentence describing the filters applied" },
  },
  required: ["entity", "searchText", "stage", "source", "tag", "onlyMine", "leadStatus", "dealStatus", "lifecycle", "taskView", "minScore", "createdWithinDays", "closingWithinDays", "sort", "explanation"],
  additionalProperties: false,
};

const nlInput = z.object({ query: z.string().trim().min(3, "Describe what you're looking for.").max(300) });

/**
 * Turns a plain-language request ("my hot leads from the website this month") into the filters of
 * an existing list page. Only the query and the organisation's stage/source/tag names are sent;
 * the actual search runs in the database with the user's normal permissions.
 */
export async function naturalLanguageSearch(ctx: Ctx, input: unknown) {
  authorize(ctx, "ai.use");
  const { query } = nlInput.parse(input);
  const db = tenantDb(ctx.organizationId);
  const [leadStages, sources, tags, pipelines] = await Promise.all([
    db.leadStage.findMany({ select: { id: true, name: true }, orderBy: { position: "asc" } }),
    db.leadSource.findMany({ select: { id: true, name: true } }),
    db.tag.findMany({ select: { id: true, name: true }, take: 100 }),
    db.pipeline.findMany({ select: { id: true, name: true, isDefault: true, stages: { select: { id: true, name: true }, orderBy: { position: "asc" } } } }),
  ]);
  const { output } = await runAi(scope(ctx), {
    feature: "search.natural_language",
    system: `You convert CRM search requests into filters. Today is ${day(new Date())}. Choose the entity that best matches the request. Use only names from the lists provided (exact spelling) and leave fields empty, -1 or 0 when not requested. "Hot" leads means a minimum score of 70; "warm" 40.`,
    prompt: [
      `Lead stages: ${leadStages.map((s) => s.name).join(", ")}`,
      `Deal stages: ${[...new Set(pipelines.flatMap((p) => p.stages.map((s) => s.name)))].join(", ")}`,
      `Lead sources: ${sources.map((s) => s.name).join(", ") || "none"}`,
      `Tags: ${tags.map((t) => t.name).join(", ") || "none"}`,
      "",
      `Request: ${redactPII(query)}`,
    ].join("\n"),
    schema: { json: nlJson, parse: nlSchema },
  });
  const o = output;
  const match = <T extends { name: string }>(list: T[], name: string) => (name ? list.find((x) => x.name.toLowerCase() === name.toLowerCase()) : undefined);
  const params = new URLSearchParams();
  const today = new Date();
  const mine = o.onlyMine && ctx.userId ? ctx.userId : null;
  let path: string;
  switch (o.entity) {
    case "leads": {
      if (!canAny(ctx, ["leads.read.all", "leads.read.own"])) throw new ForbiddenError();
      path = "/leads";
      if (o.searchText) params.set("q", o.searchText);
      const st = match(leadStages, o.stage);
      if (st) params.set("stageId", st.id);
      const src = match(sources, o.source);
      if (src) params.set("sourceId", src.id);
      const tag = match(tags, o.tag);
      if (tag) params.set("tagId", tag.id);
      if (mine) params.set("ownerId", mine);
      if (o.leadStatus !== "ACTIVE") params.set("status", o.leadStatus);
      if (o.minScore >= 0) params.set("scoreMin", String(Math.min(100, Math.round(o.minScore))));
      if (o.createdWithinDays > 0) params.set("createdFrom", day(subDays(today, Math.round(o.createdWithinDays))));
      const sort = { newest: ["createdAt", "desc"], oldest: ["createdAt", "asc"], highest_score: ["score", "desc"], highest_value: ["estimatedValue", "desc"], recent_activity: ["lastActivityAt", "desc"] }[o.sort as string];
      if (sort) {
        params.set("sort", sort[0]!);
        params.set("dir", sort[1]!);
      }
      break;
    }
    case "deals": {
      if (!canAny(ctx, ["deals.read.all", "deals.read.own"])) throw new ForbiddenError();
      path = "/deals";
      params.set("view", "list");
      if (o.searchText) params.set("q", o.searchText);
      for (const p of pipelines) {
        const st = match(p.stages, o.stage);
        if (st) {
          params.set("pipelineId", p.id);
          params.set("stageId", st.id);
          break;
        }
      }
      if (mine) params.set("ownerId", mine);
      if (o.dealStatus !== "ALL") params.set("status", o.dealStatus);
      if (o.closingWithinDays > 0) {
        params.set("closeFrom", day(today));
        params.set("closeTo", day(addDays(today, Math.round(o.closingWithinDays))));
      }
      const sort = { newest: ["createdAt", "desc"], oldest: ["createdAt", "asc"], highest_value: ["value", "desc"], closing_soonest: ["expectedCloseDate", "asc"] }[o.sort as string];
      if (sort) {
        params.set("sort", sort[0]!);
        params.set("dir", sort[1]!);
      }
      break;
    }
    case "contacts": {
      if (!can(ctx, "contacts.read")) throw new ForbiddenError();
      path = "/contacts";
      if (o.searchText) params.set("q", o.searchText);
      if (mine) params.set("ownerId", mine);
      if (o.lifecycle !== "ANY") params.set("lifecycle", o.lifecycle);
      const tag = match(tags, o.tag);
      if (tag) params.set("tagId", tag.id);
      const sort = { newest: ["createdAt", "desc"], oldest: ["createdAt", "asc"], recent_activity: ["lastActivityAt", "desc"] }[o.sort as string];
      if (sort) {
        params.set("sort", sort[0]!);
        params.set("dir", sort[1]!);
      }
      break;
    }
    default: {
      if (!can(ctx, "tasks.write") && !can(ctx, "tasks.read.all")) throw new ForbiddenError();
      path = "/tasks";
      params.set("view", o.taskView === "all" && mine ? "mine" : o.taskView);
      if (o.searchText) params.set("q", o.searchText);
      if (o.sort === "due_soonest") {
        params.set("sort", "dueAt");
        params.set("dir", "asc");
      }
    }
  }
  const qs = params.toString();
  return { href: qs ? `${path}?${qs}` : path, entity: o.entity, explanation: o.explanation };
}

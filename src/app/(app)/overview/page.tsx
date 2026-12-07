import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDownRightIcon, ArrowUpRightIcon, CalendarClockIcon, ClockAlertIcon, ReceiptIcon, BellRingIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { getDashboard, resolveRange } from "@/server/reports/dashboard";
import { memberOptions } from "@/server/services/options.service";
import { aiAvailability } from "@/server/ai/provider";
import { AiPerformanceSummary } from "@/components/ai/ai-performance-summary";
import { PageHeader } from "@/components/shared/page-header";
import { RevenueTrendChart } from "@/components/charts/revenue-trend-chart";

import { formatDue, formatMoney, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RangePicker } from "./range-picker";
import { PipelineChart, SourcesChart } from "./dashboard-charts";

export const metadata: Metadata = { title: "Overview" };

export default async function OverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx, user } = await requirePageSession();
  const sp = await searchParams;
  const range = resolveRange(sp.range, sp.from, sp.to);
  const orgWide = can(ctx, "leads.read.all") && can(ctx, "deals.read.all");
  const [data, users, ai] = await Promise.all([getDashboard(ctx, range, { ownerId: sp.owner }), orgWide ? memberOptions(ctx) : Promise.resolve([]), aiAvailability(ctx.organizationId)]);
  const aiOn = ai.enabled && can(ctx, "ai.use") && (can(ctx, "reports.read.all") || can(ctx, "reports.read.own"));
  const k = data.kpis;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <>
      <PageHeader
        title={`${greeting}, ${user.name.split(" ")[0]}`}
        description={
          data.scope === "personal" ? `Your numbers · ${range.label}` : data.scope === "member" ? `${users.find((u) => u.id === sp.owner)?.name ?? "Member"} · ${range.label}` : `Whole organisation · ${range.label}`
        }
        actions={<RangePicker preset={range.preset} from={sp.from} to={sp.to} owner={sp.owner} users={orgWide ? users : undefined} />}
      />
      <div className="grid grid-cols-1 gap-4 px-4 py-4 sm:px-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi label="New leads" value={k.newLeads.toLocaleString("en-IN")} change={k.newLeadsChange} href="/leads?sort=createdAt" />
          <Kpi label="Conversion rate" value={k.conversionRate === null ? "—" : `${k.conversionRate.toFixed(1)}%`} hint={`${k.convertedInRange} of ${k.newLeads} new leads converted`} />
          <Kpi label="Deals won" value={formatMoney(k.wonValue, "INR", { compact: true })} change={k.wonValueChange} hint={`${k.wonCount} deal(s)${k.winRate !== null ? ` · ${k.winRate.toFixed(0)}% win rate` : ""}`} href="/deals?view=list&status=WON" />
          <Kpi label="Revenue collected" value={formatMoney(k.revenue, "INR", { compact: true })} change={k.revenueChange} hint="Payments received" href="/invoices" />
          <Kpi label="Active customers" value={k.activeCustomers.toLocaleString("en-IN")} hint={`${k.newCustomers} new in period`} href="/contacts?lifecycle=CUSTOMER" />
          <Kpi label="Total leads" value={k.totalLeads.toLocaleString("en-IN")} hint="All non-archived leads" href="/leads?status=ALL" />
        </div>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Attention icon={BellRingIcon} label="Pending follow-ups" value={k.pendingFollowUps} href="/tasks?view=mine&type=FOLLOW_UP" />
          <Attention icon={CalendarClockIcon} label="Meetings in next 7 days" value={k.upcomingMeetingCount} href="/calendar?view=agenda" />
          <Attention icon={ClockAlertIcon} label="Overdue tasks" value={k.overdueTasks} href="/tasks?view=overdue" tone={k.overdueTasks ? "danger" : undefined} />
          <Attention icon={ReceiptIcon} label="Outstanding invoices" value={formatMoney(k.outstanding, "INR", { compact: true })} href="/invoices?status=OVERDUE" />
        </div>
        {aiOn ? <AiPerformanceSummary range={sp.range} from={sp.from} to={sp.to} owner={sp.owner} /> : null}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <RevenueTrendChart data={data.revenueTrend} />
          </div>
          <PipelineChart stages={data.pipeline.stages} pipelineName={data.pipeline.name} />
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <SourcesChart sources={data.leadSources} />
          <section className="rounded-lg border bg-card xl:col-span-2" aria-label="Team performance">
            <header className="px-4 pt-3 pb-2">
              <h2 className="text-sm font-semibold">{data.scope === "organization" ? "Team performance" : "Performance"}</h2>
              <p className="text-xs text-muted-foreground">{range.label} · leads assigned, conversions, deals won, tasks completed and logged activities</p>
            </header>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-y">
                    <th className="px-4 py-2 text-left font-medium">Member</th>
                    <th className="px-2 py-2 text-right font-medium">Leads</th>
                    <th className="px-2 py-2 text-right font-medium">Converted</th>
                    <th className="px-2 py-2 text-right font-medium">Won</th>
                    <th className="px-2 py-2 text-right font-medium">Won value</th>
                    <th className="px-2 py-2 text-right font-medium">Tasks done</th>
                    <th className="px-4 py-2 text-right font-medium">Activities</th>
                  </tr>
                </thead>
                <tbody>
                  {data.team.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-muted-foreground">
                        No activity in this period.
                      </td>
                    </tr>
                  ) : (
                    data.team.map((t) => (
                      <tr key={t.userId} className="border-b last:border-0">
                        <td className="px-4 py-2 font-medium">{t.name}</td>
                        <td className="px-2 py-2 text-right tabular">{t.leads}</td>
                        <td className="px-2 py-2 text-right tabular">{t.converted}</td>
                        <td className="px-2 py-2 text-right tabular">{t.won}</td>
                        <td className="px-2 py-2 text-right tabular">{formatMoney(t.wonValue, "INR", { compact: true })}</td>
                        <td className="px-2 py-2 text-right tabular">{t.tasksDone}</td>
                        <td className="px-4 py-2 text-right tabular">{t.activities}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <ListCard title="Upcoming meetings" empty="No meetings in the next 7 days." href="/calendar?view=agenda">
            {data.upcomingMeetings.map((m) => (
              <li key={m.id} className="flex items-start gap-3 px-4 py-2">
                <span className="w-24 shrink-0 text-xs text-muted-foreground tabular">{formatDue(m.startAt)}</span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{m.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {m.related ? (
                      <Link href={m.related.href} className="hover:underline">
                        {m.related.label}
                      </Link>
                    ) : null}
                    {m.assignee ? `${m.related ? " · " : ""}${m.assignee}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ListCard>
          <ListCard title="Overdue tasks" empty="Nothing overdue." href="/tasks?view=overdue">
            {data.overdue.map((t) => (
              <li key={t.id} className="flex items-start gap-3 px-4 py-2">
                <span className="w-24 shrink-0 text-xs font-medium text-destructive tabular">{formatDue(t.dueAt)}</span>
                <div className="min-w-0">
                  <Link href={`/tasks?task=${t.id}`} className="block truncate text-sm font-medium hover:underline">
                    {t.title}
                  </Link>
                  <p className="truncate text-xs text-muted-foreground">{t.assignee ?? "Unassigned"}</p>
                </div>
              </li>
            ))}
          </ListCard>
          <ListCard title="Recent activity" empty="No activity yet.">
            {data.recent.map((a) => (
              <li key={a.id} className="px-4 py-2">
                <p className="truncate text-sm">
                  <span className="font-medium">{a.actor}</span> <span className="text-muted-foreground">·</span> {a.title}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {a.record ? (
                    <Link href={a.record.href} className="hover:underline">
                      {a.record.label}
                    </Link>
                  ) : null}
                  {a.record ? " · " : ""}
                  {formatRelative(a.occurredAt)}
                </p>
              </li>
            ))}
          </ListCard>
        </div>
      </div>
    </>
  );
}

function Kpi({ label, value, change, hint, href }: { label: string; value: string; change?: number | null; hint?: string; href?: string }) {
  const body = (
    <>
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 flex items-baseline gap-2">
        <span className="text-xl font-semibold tracking-tight tabular">{value}</span>
        {change !== undefined && change !== null ? (
          <span
            className={cn("inline-flex items-center gap-0.5 text-xs font-medium tabular", change > 0 ? "text-success" : change < 0 ? "text-destructive" : "text-muted-foreground")}
            title="Compared with the previous period of the same length"
          >
            {change > 0 ? <ArrowUpRightIcon className="size-3" aria-hidden /> : change < 0 ? <ArrowDownRightIcon className="size-3" aria-hidden /> : null}
            <span className="sr-only">{change > 0 ? "up" : change < 0 ? "down" : "unchanged"} versus previous period:</span>
            {Math.abs(change).toFixed(0)}%
          </span>
        ) : null}
      </p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground" title={hint}>
        {hint ?? (change === null ? "No data in previous period" : change !== undefined ? "vs. previous period" : "")}
      </p>
    </>
  );
  return href ? (
    <Link href={href} className="min-w-0 rounded-lg border bg-card px-4 py-3 transition-colors hover:bg-accent/40">
      {body}
    </Link>
  ) : (
    <div className="min-w-0 rounded-lg border bg-card px-4 py-3">{body}</div>
  );
}

function Attention({ icon: Icon, label, value, href, tone }: { icon: typeof BellRingIcon; label: string; value: number | string; href: string; tone?: "danger" }) {
  return (
    <Link href={href} className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 transition-colors hover:bg-accent/40">
      <span className={cn("grid size-8 place-items-center rounded-md bg-muted text-muted-foreground", tone === "danger" && "bg-destructive/10 text-destructive")}>
        <Icon className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-muted-foreground">{label}</span>
        <span className={cn("block text-lg font-semibold tabular", tone === "danger" && "text-destructive")}>{value}</span>
      </span>
    </Link>
  );
}

function ListCard({ title, empty, href, children }: { title: string; empty: string; href?: string; children: React.ReactNode[] }) {
  return (
    <section className="flex flex-col rounded-lg border bg-card" aria-label={title}>
      <header className="flex items-center justify-between px-4 pt-3 pb-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {href ? (
          <Link href={href} className="text-xs text-muted-foreground hover:text-foreground">
            View all
          </Link>
        ) : null}
      </header>
      {children.length ? <ul className="divide-y border-t">{children}</ul> : <p className="border-t px-4 py-6 text-center text-sm text-muted-foreground">{empty}</p>}
    </section>
  );
}



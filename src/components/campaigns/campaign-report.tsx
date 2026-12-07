"use client";

import { format, parseISO } from "date-fns";
import { AlertTriangleIcon } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BarListChart } from "@/components/charts/bar-list-chart";
import { ChartCard, ChartTooltipBox } from "@/components/charts/chart-card";
import { SectionCard } from "@/components/shared/section-card";
import { formatPct, pct, RECIPIENT_STATUS_LABEL, type CampaignChannel, type CampaignKind, type RecipientStatusKey } from "@/components/campaigns/campaign-logic";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface ReportDay {
  day: string;
  sent: number;
  sandbox: number;
  blocked: number;
  failed: number;
  queued: number;
  cancelled: number;
  opened: number;
  clicked: number;
  replied: number;
  converted: number;
}

export interface ReportStep {
  index: number;
  when: string;
  content: string;
  total: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  sandbox: number;
  blocked: number;
  failed: number;
  queued: number;
  waiting: number;
}

export interface ReportData {
  mode: "live" | "sandbox";
  channel: CampaignChannel;
  type: CampaignKind;
  trackOpens: boolean;
  trackClicks: boolean;
  conversionWindowDays: number;
  recipientsByStatus: Record<RecipientStatusKey, number>;
  messages: { total: number; sent: number; delivered: number; read: number; opened: number; clicked: number; sandbox: number; blocked: number; failed: number; queued: number; held: number; cancelled: number };
  recipients: { total: number; reached: number; delivered: number; opened: number; clicked: number; replied: number; converted: number; unsubscribed: number; unsubscribedReached: number; bounced: number };
  steps: ReportStep[];
  daily: ReportDay[];
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: React.ReactNode; tone?: "warning" }) {
  return (
    <div className={cn("rounded-lg border bg-card px-4 py-3", tone === "warning" && "border-warning/40 bg-warning/5")}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {tone === "warning" ? <AlertTriangleIcon className="size-3.5 text-warning" aria-hidden /> : null}
        {label}
      </p>
      <p className="mt-0.5 text-xl font-semibold">{value}</p>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

const OUTCOMES = [
  { key: "sent", label: "Sent", color: "var(--chart-1)" },
  { key: "sandbox", label: "Sandbox – not delivered", color: "var(--chart-2)" },
  { key: "blocked", label: "Blocked", color: "var(--chart-3)" },
  { key: "failed", label: "Failed", color: "var(--chart-4)" },
  { key: "queued", label: "Queued", color: "var(--chart-5)" },
  { key: "cancelled", label: "Cancelled", color: "var(--chart-6)" },
] as const;

const dayLabel = (day: string) => format(parseISO(day), "d MMM");

function DailyOutcomesChart({ days }: { days: ReportDay[] }) {
  // Colours stay attached to an outcome; outcomes that never occur are simply not drawn.
  const visible = OUTCOMES.filter((o) => days.some((d) => d[o.key] > 0));
  const data = days.map((d) => ({ ...d, label: dayLabel(d.day) }));
  return (
    <ChartCard
      title="Messages per day"
      subtitle="Day the message was created · current outcome"
      legend={visible.map((o) => ({ label: o.label, color: o.color }))}
      table={
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 text-left font-medium">Day</th>
              {OUTCOMES.map((o) => (
                <th key={o.key} className="py-1 text-right font-medium">
                  {o.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.day} className="border-t">
                <td className="py-1 whitespace-nowrap">{d.label}</td>
                {OUTCOMES.map((o) => (
                  <td key={o.key} className="py-1 text-right tabular">
                    {formatNumber(d[o.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      {!visible.length ? (
        <p className="grid h-56 place-items-center px-4 text-center text-sm text-muted-foreground">No messages yet.</p>
      ) : (
        <div className="h-60" role="img" aria-label="Stacked column chart of campaign messages per day by outcome">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} interval="preserveStartEnd" minTickGap={16} />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
              <Tooltip
                cursor={{ fill: "var(--accent)" }}
                content={({ active, payload, label }) => {
                  const row = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                  return row ? <ChartTooltipBox label={label} rows={visible.map((o) => ({ name: o.label, color: o.color, value: formatNumber(row[o.key]) }))} /> : null;
                }}
              />
              {visible.map((o) => (
                <Bar key={o.key} dataKey={o.key} name={o.label} stackId="outcome" fill={o.color} stroke="var(--card)" strokeWidth={1} maxBarSize={24} isAnimationActive={false} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}

function EngagementChart({ days, channel, mode }: { days: ReportDay[]; channel: CampaignChannel; mode: "live" | "sandbox" }) {
  const series = [
    { key: "opened" as const, label: channel === "WHATSAPP" ? "Read" : "Opened", color: "var(--chart-1)" },
    ...(channel === "EMAIL" ? [{ key: "clicked" as const, label: "Clicked", color: "var(--chart-2)" }] : []),
    { key: "replied" as const, label: "Replied", color: "var(--chart-3)" },
    { key: "converted" as const, label: "Converted", color: "var(--chart-4)" },
  ];
  const data = days.map((d) => ({ ...d, label: dayLabel(d.day) }));
  const empty = data.every((d) => series.every((s) => d[s.key] === 0));
  return (
    <ChartCard
      title="Engagement per day"
      subtitle="Recipients who were actually sent a message"
      legend={series.map((s) => ({ label: s.label, color: s.color }))}
      table={
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 text-left font-medium">Day</th>
              {series.map((s) => (
                <th key={s.key} className="py-1 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.day} className="border-t">
                <td className="py-1 whitespace-nowrap">{d.label}</td>
                {series.map((s) => (
                  <td key={s.key} className="py-1 text-right tabular">
                    {formatNumber(d[s.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      {empty ? (
        <p className="grid h-56 place-items-center px-4 text-center text-sm text-muted-foreground">
          {mode === "sandbox" ? "No engagement – sandbox messages are never delivered, so they can't be opened, clicked or replied to." : "No engagement recorded yet."}
        </p>
      ) : (
        <div className="h-60" role="img" aria-label="Line chart of opens, clicks, replies and conversions per day">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} interval="preserveStartEnd" minTickGap={16} />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={36} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
              <Tooltip
                cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
                content={({ active, payload, label }) => {
                  const row = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                  return row ? <ChartTooltipBox label={label} rows={series.map((s) => ({ name: s.label, color: s.color, value: formatNumber(row[s.key]) }))} /> : null;
                }}
              />
              {series.map((s) => (
                <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }} strokeLinecap="round" strokeLinejoin="round" isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}

export function CampaignReport({ data }: { data: ReportData }) {
  const m = data.messages;
  const r = data.recipients;
  const rate = (n: number) => (r.reached ? `${formatPct(pct(n, r.reached))} of recipients sent` : "No live sends yet");
  const wa = data.channel === "WHATSAPP";
  const funnel = [
    { name: "Recipients", value: r.total },
    { name: "Sent to", value: r.reached },
    { name: "Delivered", value: r.delivered },
    { name: wa ? "Read" : "Opened", value: r.opened },
    ...(wa ? [] : [{ name: "Clicked", value: r.clicked }]),
    { name: "Replied", value: r.replied },
    { name: "Converted", value: r.converted },
  ].map((d) => ({ ...d, extra: { "Of recipients": formatPct(pct(d.value, r.total)) } }));
  const statusOrder: RecipientStatusKey[] = ["PENDING", "ACTIVE", "COMPLETED", "SKIPPED", "UNSUBSCRIBED", "EXITED", "FAILED"];
  const sandboxShare = m.sandbox > 0;

  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <Tile label="Recipients" value={formatNumber(r.total)} hint={`${formatNumber(data.recipientsByStatus.SKIPPED)} skipped (no address, consent or suppressed)`} />
        {sandboxShare || data.mode === "sandbox" ? <Tile label="Sandbox – not delivered" value={formatNumber(m.sandbox)} tone="warning" hint="Recorded only – no provider was connected" /> : null}
        <Tile label="Sent" value={formatNumber(m.sent)} hint={m.sent ? `to ${formatNumber(r.reached)} recipient${r.reached === 1 ? "" : "s"}` : "Handed to a live provider"} />
        <Tile label="Delivered" value={formatNumber(m.delivered)} hint={m.sent ? `${formatPct(pct(m.delivered, m.sent))} of sent (provider receipts)` : "—"} />
        <Tile label={wa ? "Read" : "Opened"} value={formatNumber(r.opened)} hint={!wa && !data.trackOpens ? "Open tracking is off" : rate(r.opened)} />
        {wa ? null : <Tile label="Clicked" value={formatNumber(r.clicked)} hint={!data.trackClicks ? "Click tracking is off" : rate(r.clicked)} />}
        <Tile label="Replied" value={formatNumber(r.replied)} hint={rate(r.replied)} />
        <Tile label="Converted" value={formatNumber(r.converted)} hint={r.reached ? `${formatPct(pct(r.converted, r.reached))} within ${data.conversionWindowDays} days` : "No live sends yet"} />
        <Tile label="Unsubscribed" value={formatNumber(r.unsubscribed)} hint={`${formatNumber(r.bounced)} bounced`} />
        <Tile label="Blocked or failed" value={formatNumber(m.blocked + m.failed)} hint={`${formatNumber(m.blocked)} blocked by compliance checks`} />
        {m.queued || m.cancelled ? <Tile label="Queued" value={formatNumber(m.queued)} hint={m.held ? `${formatNumber(m.held)} held while paused` : m.cancelled ? `${formatNumber(m.cancelled)} cancelled before delivery` : "Waiting for delivery"} /> : null}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BarListChart title="Recipient journey" subtitle="Unique recipients reaching each stage" valueLabel="Recipients" format={(v) => formatNumber(v)} extraColumns={["Of recipients"]} emptyText="No recipients yet." data={funnel} />
        <BarListChart
          title="Where recipients are now"
          subtitle={data.type === "DRIP" ? "Status in the sequence" : "Status of each recipient"}
          valueLabel="Recipients"
          format={(v) => formatNumber(v)}
          emptyText="No recipients yet."
          data={statusOrder.map((s) => ({ name: RECIPIENT_STATUS_LABEL[s], value: data.recipientsByStatus[s] ?? 0 })).filter((d) => d.value > 0)}
        />
        <DailyOutcomesChart days={data.daily} />
        <EngagementChart days={data.daily} channel={data.channel} mode={data.mode} />
      </div>

      <SectionCard title={data.type === "DRIP" ? "Messages in the sequence" : "Message"} description="Counts per step from stored messages. Sandbox messages are recorded but never delivered.">
        <div className="-mx-4 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">#</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Content</TableHead>
                <TableHead className="text-right">Messages</TableHead>
                <TableHead className="text-right">Sent</TableHead>
                <TableHead className="text-right">Sandbox</TableHead>
                <TableHead className="text-right">Blocked</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Delivered</TableHead>
                <TableHead className="text-right">{wa ? "Read" : "Opened"}</TableHead>
                {wa ? null : <TableHead className="text-right">Clicked</TableHead>}
                <TableHead className="pr-4 text-right">{data.type === "DRIP" ? "Waiting" : "Queued"}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.steps.map((s) => (
                <TableRow key={s.index}>
                  <TableCell className="pl-4 tabular">{s.index + 1}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{s.when}</TableCell>
                  <TableCell className="max-w-64 truncate text-sm" title={s.content}>
                    {s.content}
                  </TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.total)}</TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.sent)}</TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.sandbox)}</TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.blocked)}</TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.failed)}</TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.delivered)}</TableCell>
                  <TableCell className="text-right tabular">{formatNumber(s.opened)}</TableCell>
                  {wa ? null : <TableCell className="text-right tabular">{formatNumber(s.clicked)}</TableCell>}
                  <TableCell className="pr-4 text-right tabular">{formatNumber(data.type === "DRIP" ? s.waiting : s.queued)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </SectionCard>
    </div>
  );
}

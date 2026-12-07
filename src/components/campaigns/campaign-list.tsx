import Link from "next/link";
import { AlertTriangleIcon, MegaphoneIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/data/empty-state";
import { RelativeTime } from "@/components/shared/relative-time";
import { CampaignStatusBadge, ChannelIcon } from "@/components/campaigns/campaign-ui";
import { CHANNEL_LABEL, formatPct, pct, TYPE_LABEL, type CampaignChannel, type CampaignKind, type CampaignStatusKey } from "@/components/campaigns/campaign-logic";
import { formatDateTime, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface CampaignListRow {
  id: string;
  name: string;
  goal: string | null;
  channel: CampaignChannel;
  type: CampaignKind;
  status: CampaignStatusKey;
  segmentName: string | null;
  steps: number;
  /** Scheduled time has passed – the worker is starting it. */
  due: boolean;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  stats: { recipients: number; reached: number; opened: number; clicked: number; converted: number; sent: number; sandbox: number; blocked: number; queued: number };
}

const TABS: { status: CampaignStatusKey | ""; label: string }[] = [
  { status: "", label: "All" },
  { status: "DRAFT", label: "Drafts" },
  { status: "SCHEDULED", label: "Scheduled" },
  { status: "RUNNING", label: "Running" },
  { status: "PAUSED", label: "Paused" },
  { status: "COMPLETED", label: "Completed" },
  { status: "CANCELLED", label: "Cancelled" },
];

export function CampaignStatusTabs({ active, counts, all, q }: { active: string; counts: Record<string, number>; all: number; q?: string }) {
  return (
    <nav aria-label="Filter by status" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
      {TABS.map((t) => {
        const params = new URLSearchParams();
        if (t.status) params.set("status", t.status);
        if (q) params.set("q", q);
        const href = params.size ? `/campaigns?${params.toString()}` : "/campaigns";
        const current = active === t.status;
        const n = t.status ? (counts[t.status] ?? 0) : all;
        return (
          <Link
            key={t.label}
            href={href}
            aria-current={current ? "page" : undefined}
            className={cn("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground", current && "bg-secondary font-medium text-foreground")}
          >
            {t.label}
            <span className="rounded bg-background/60 px-1 text-xs tabular text-muted-foreground">{formatNumber(n)}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function Delivery({ row }: { row: CampaignListRow }) {
  const s = row.stats;
  if (row.status === "DRAFT" || (row.status === "SCHEDULED" && !row.startedAt)) return <span className="text-muted-foreground">—</span>;
  const parts: React.ReactNode[] = [];
  if (s.sent) parts.push(<span key="sent">{formatNumber(s.sent)} sent</span>);
  if (s.sandbox)
    parts.push(
      <span key="sandbox" className="inline-flex items-center gap-1" title="No provider was connected, so these messages were recorded but not delivered.">
        <AlertTriangleIcon className="size-3.5 text-warning" aria-hidden />
        {formatNumber(s.sandbox)} sandbox – not delivered
      </span>,
    );
  if (s.queued) parts.push(<span key="queued" className="text-muted-foreground">{formatNumber(s.queued)} queued</span>);
  if (s.blocked) parts.push(<span key="blocked" className="text-muted-foreground">{formatNumber(s.blocked)} blocked</span>);
  return parts.length ? <span className="grid gap-0.5 text-xs">{parts}</span> : <span className="text-xs text-muted-foreground">No messages yet</span>;
}

function When({ row }: { row: CampaignListRow }) {
  if (row.status === "SCHEDULED" && row.scheduledAt) return <span title={formatDateTime(row.scheduledAt)}>{row.due ? "Starting…" : `Sends ${formatDateTime(row.scheduledAt)}`}</span>;
  if (row.status === "COMPLETED" && row.completedAt) return <span>Completed <RelativeTime date={row.completedAt} /></span>;
  if ((row.status === "RUNNING" || row.status === "PAUSED") && row.startedAt) return <span>Started <RelativeTime date={row.startedAt} /></span>;
  return <span>Edited <RelativeTime date={row.updatedAt} /></span>;
}

function rate(n: number, d: number) {
  return d > 0 ? formatPct(pct(n, d)) : "—";
}

export function CampaignTable({ rows, canManage, filtered }: { rows: CampaignListRow[]; canManage: boolean; filtered: boolean }) {
  if (!rows.length) {
    return (
      <EmptyState
        icon={MegaphoneIcon}
        title={filtered ? "No campaigns match" : "No campaigns yet"}
        description={filtered ? "Try another status or search." : "Send a one-time email or WhatsApp campaign to a segment, or build a drip sequence that nurtures contacts over days."}
        action={
          !filtered && canManage ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/campaigns/new">
                <PlusIcon /> New campaign
              </Link>
            </Button>
          ) : null
        }
      />
    );
  }
  return (
    <>
      <ul className="grid grid-cols-1 gap-2 sm:hidden" aria-label="Campaigns">
        {rows.map((r) => (
          <li key={r.id} className="rounded-lg border bg-card p-3">
            <div className="flex items-start justify-between gap-2">
              <Link href={`/campaigns/${r.id}`} className="min-w-0 font-medium hover:underline">
                <span className="line-clamp-2">{r.name}</span>
              </Link>
              <CampaignStatusBadge status={r.status} />
            </div>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <ChannelIcon channel={r.channel} className="size-3.5" />
              {CHANNEL_LABEL[r.channel]} · {TYPE_LABEL[r.type]}
              {r.segmentName ? ` · ${r.segmentName}` : ""}
            </p>
            <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
              <div>
                <dt className="text-muted-foreground">Recipients</dt>
                <dd className="font-medium tabular">{r.status === "DRAFT" ? "—" : formatNumber(r.stats.recipients)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Open rate</dt>
                <dd className="font-medium tabular">{rate(r.stats.opened, r.stats.reached)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Converted</dt>
                <dd className="font-medium tabular">{r.stats.reached ? formatNumber(r.stats.converted) : "—"}</dd>
              </div>
            </dl>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <Delivery row={r} />
              <When row={r} />
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto rounded-lg border sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Campaign</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Recipients</TableHead>
              <TableHead>Delivery</TableHead>
              <TableHead className="text-right" title="Recipients who opened, out of those actually sent a message">
                Open rate
              </TableHead>
              <TableHead className="text-right" title="Recipients who clicked a link, out of those actually sent a message">
                Click rate
              </TableHead>
              <TableHead className="text-right">Converted</TableHead>
              <TableHead className="pr-4">When</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="max-w-80 pl-4">
                  <Link href={`/campaigns/${r.id}`} className="group flex min-w-0 items-start gap-2">
                    <ChannelIcon channel={r.channel} className="mt-0.5" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium group-hover:underline">{r.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {TYPE_LABEL[r.type]}
                        {r.type === "DRIP" ? ` · ${r.steps} message${r.steps === 1 ? "" : "s"}` : ""}
                        {r.segmentName ? ` · ${r.segmentName}` : " · No segment"}
                      </span>
                    </span>
                  </Link>
                </TableCell>
                <TableCell>
                  <CampaignStatusBadge status={r.status} />
                </TableCell>
                <TableCell className="text-right tabular">{r.status === "DRAFT" ? "—" : formatNumber(r.stats.recipients)}</TableCell>
                <TableCell>
                  <Delivery row={r} />
                </TableCell>
                <TableCell className="text-right tabular">{rate(r.stats.opened, r.stats.reached)}</TableCell>
                <TableCell className="text-right tabular">{rate(r.stats.clicked, r.stats.reached)}</TableCell>
                <TableCell className="text-right tabular">{r.stats.reached ? formatNumber(r.stats.converted) : "—"}</TableCell>
                <TableCell className="pr-4 text-xs whitespace-nowrap text-muted-foreground">
                  <When row={r} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

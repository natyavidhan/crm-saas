"use client";

import Link from "next/link";
import { CheckIcon, MousePointerClickIcon, ReplyIcon, TrophyIcon, UsersIcon } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearFilters, FilterSelect, Pagination, SearchInput } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { RelativeTime } from "@/components/shared/relative-time";
import { MessageStatusLabel, RecipientStatusBadge } from "@/components/campaigns/campaign-ui";
import { RECIPIENT_STATUS_LABEL, type CampaignChannel, type RecipientStatusKey } from "@/components/campaigns/campaign-logic";

export interface RecipientRow {
  id: string;
  name: string;
  href: string | null;
  address: string;
  status: RecipientStatusKey;
  error: string | null;
  currentStep: number;
  messages: number;
  reached: boolean;
  last: { status: string; error: string | null; at: string } | null;
  openedAt: string | null;
  clickedAt: string | null;
  repliedAt: string | null;
  convertedAt: string | null;
  createdAt: string;
}

const ENGAGEMENT_OPTIONS = [
  { value: "reached", label: "Sent a message" },
  { value: "not_reached", label: "Never sent" },
  { value: "opened", label: "Opened / read" },
  { value: "clicked", label: "Clicked" },
  { value: "replied", label: "Replied" },
  { value: "converted", label: "Converted" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "bounced", label: "Bounced" },
];

function Engagement({ row, channel }: { row: RecipientRow; channel: CampaignChannel }) {
  if (!row.reached) return <span className="text-xs text-muted-foreground">—</span>;
  const items = [
    { at: row.openedAt, label: channel === "WHATSAPP" ? "Read" : "Opened", icon: CheckIcon },
    { at: row.clickedAt, label: "Clicked", icon: MousePointerClickIcon },
    { at: row.repliedAt, label: "Replied", icon: ReplyIcon },
    { at: row.convertedAt, label: "Converted", icon: TrophyIcon },
  ].filter((i) => i.at);
  if (!items.length) return <span className="text-xs text-muted-foreground">No engagement</span>;
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1">
          <i.icon className="size-3 text-muted-foreground" aria-hidden />
          {i.label}
        </span>
      ))}
    </span>
  );
}

export function RecipientsTable({ rows, total, page, pageSize, channel, steps, filtered }: { rows: RecipientRow[]; total: number; page: number; pageSize: number; channel: CampaignChannel; steps: number; filtered: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput placeholder="Search name, email or phone…" />
        <FilterSelect param="status" label="Status" allLabel="All statuses" options={Object.entries(RECIPIENT_STATUS_LABEL).map(([value, label]) => ({ value, label }))} />
        <FilterSelect param="engagement" label="Engagement" allLabel="Any engagement" options={ENGAGEMENT_OPTIONS} />
        <ClearFilters keys={["q", "status", "engagement"]} />
      </div>
      {rows.length ? (
        <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Recipient</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Progress</TableHead>
                <TableHead>Last message</TableHead>
                <TableHead>Engagement</TableHead>
                <TableHead className="pr-4">Added</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="max-w-64 pl-4">
                    {r.href ? (
                      <Link href={r.href} className="block truncate font-medium hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      <span className="block truncate font-medium">{r.name}</span>
                    )}
                    <span className="block truncate font-mono text-xs text-muted-foreground">{r.address}</span>
                  </TableCell>
                  <TableCell>
                    <RecipientStatusBadge status={r.status} />
                    {r.error ? <span className="mt-0.5 block max-w-56 text-xs text-muted-foreground">{r.error}</span> : null}
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {Math.min(r.currentStep, steps)} of {steps} processed
                  </TableCell>
                  <TableCell>
                    {r.last ? (
                      <span className="grid gap-0.5">
                        <MessageStatusLabel status={r.last.status} title={r.last.error} />
                        <span className="text-xs text-muted-foreground">
                          <RelativeTime date={r.last.at} />
                        </span>
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">No message</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Engagement row={r} channel={channel} />
                  </TableCell>
                  <TableCell className="pr-4 text-xs whitespace-nowrap text-muted-foreground">
                    <RelativeTime date={r.createdAt} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <EmptyState
          icon={UsersIcon}
          title={filtered ? "No recipients match" : "No recipients yet"}
          description={filtered ? "Try another filter or search." : "Recipients appear when the campaign starts and the segment is evaluated."}
          className="border border-dashed py-10"
        />
      )}
      {total > rows.length || page > 1 ? <Pagination page={page} pageSize={pageSize} total={total} /> : null}
    </div>
  );
}

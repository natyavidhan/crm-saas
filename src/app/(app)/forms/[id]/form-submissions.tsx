"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, InboxIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/data/empty-state";
import { FilterSelect, Pagination } from "@/components/data/list-controls";
import { SUBMISSION_STATUS_LABELS, SubmissionStatusBadge } from "@/components/forms/form-badges";
import { keyValues, submissionEntries } from "@/server/forms/mapping";
import type { FormField } from "@/server/forms/fields";
import { formatDateTime } from "@/lib/format";
import { RelativeTime } from "@/components/shared/relative-time";

export interface SubmissionRow {
  id: string;
  status: string;
  spamReason: string | null;
  data: Record<string, unknown>;
  lead: { id: string; name: string; status: string } | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  referrer: string | null;
  pageUrl: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface SubmissionsData {
  rows: SubmissionRow[];
  total: number;
  page: number;
  pageSize: number;
  status: string | null;
  counts: Record<string, number>;
}

const isHttp = (v: string | null): v is string => Boolean(v && /^https?:\/\//i.test(v));

function SafeLink({ href }: { href: string | null }) {
  if (!href) return <span className="text-muted-foreground">—</span>;
  if (!isHttp(href)) return <span className="break-all">{href}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline-offset-2 hover:underline">
      {href}
    </a>
  );
}

function RecordLink({ row }: { row: SubmissionRow }) {
  if (row.lead) {
    return (
      <Link href={`/leads/${row.lead.id}`} className="font-medium hover:underline">
        {row.lead.name || "Lead"}
      </Link>
    );
  }
  const contactId = typeof row.data._contactId === "string" ? row.data._contactId : null;
  if (contactId) {
    return (
      <Link href={`/contacts/${contactId}`} className="font-medium hover:underline">
        Existing contact
      </Link>
    );
  }
  return <span className="text-muted-foreground">No lead</span>;
}

export function FormSubmissions({ data, fields }: { data: SubmissionsData; fields: FormField[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const total = Object.values(data.counts).reduce((s, n) => s + n, 0);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect
          param="status"
          label="Status"
          allLabel={`All statuses (${total.toLocaleString("en-IN")})`}
          options={Object.entries(SUBMISSION_STATUS_LABELS).map(([value, label]) => ({ value, label: `${label} (${(data.counts[value] ?? 0).toLocaleString("en-IN")})` }))}
        />
        <p className="text-xs text-muted-foreground">Spam is kept for review but never creates leads. Rejected submissions were blocked or couldn&apos;t create a lead.</p>
      </div>

      {!data.rows.length ? (
        <EmptyState
          icon={InboxIcon}
          title={data.status ? `No ${SUBMISSION_STATUS_LABELS[data.status]?.toLowerCase() ?? ""} submissions` : "No submissions yet"}
          description={data.status ? "Try another status." : "Share the public link or embed the form – submissions show up here instantly."}
        />
      ) : (
        <>
          <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8 pl-4">
                    <span className="sr-only">Details</span>
                  </TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Lead</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead className="pr-4">UTM source</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => {
                  const expanded = open.has(row.id);
                  // The lead column already shows the name.
                  const values = keyValues(fields, row.data, 3, row.lead ? ["firstName", "lastName", "fullName"] : []);
                  return (
                    <Fragment key={row.id}>
                      <TableRow data-state={expanded ? "selected" : undefined}>
                        <TableCell className="pl-4">
                          <Button variant="ghost" size="icon-xs" aria-expanded={expanded} aria-controls={`sub-${row.id}`} aria-label={expanded ? "Hide details" : "Show details"} onClick={() => toggle(row.id)}>
                            {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          </Button>
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          {/* Relative/local times differ between server render and hydration by design. */}
                          <time dateTime={row.createdAt} title={formatDateTime(row.createdAt)} suppressHydrationWarning>
                            <RelativeTime date={row.createdAt} />
                          </time>
                          <span className="block text-xs text-muted-foreground" suppressHydrationWarning>
                            {formatDateTime(row.createdAt)}
                          </span>
                        </TableCell>
                        <TableCell>
                          <SubmissionStatusBadge status={row.status} />
                          {row.spamReason ? <span className="mt-0.5 block max-w-56 truncate text-xs text-muted-foreground" title={row.spamReason}>{row.spamReason}</span> : null}
                        </TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          <RecordLink row={row} />
                        </TableCell>
                        <TableCell className="max-w-96 text-sm">
                          {values.length ? (
                            <span className="grid gap-0.5">
                              {values.map((v) => (
                                <span key={v.label} className="truncate">
                                  <span className="text-muted-foreground">{v.label}:</span> {v.value}
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="pr-4 text-sm">
                          {row.utmSource ?? <span className="text-muted-foreground">—</span>}
                          {row.utmCampaign ? <span className="block text-xs text-muted-foreground">{row.utmCampaign}</span> : null}
                        </TableCell>
                      </TableRow>
                      {expanded ? (
                        <TableRow id={`sub-${row.id}`} className="bg-muted/30 hover:bg-muted/30">
                          <TableCell />
                          <TableCell colSpan={5} className="pr-4 whitespace-normal">
                            <div className="grid gap-4 py-2 lg:grid-cols-2">
                              <dl className="grid content-start gap-1.5 text-sm">
                                {submissionEntries(fields, row.data).map((e) => (
                                  <div key={e.id} className="grid grid-cols-[minmax(0,160px)_1fr] gap-3">
                                    <dt className="text-muted-foreground">{e.label}</dt>
                                    <dd className="min-w-0 break-words whitespace-pre-wrap">{e.value}</dd>
                                  </div>
                                ))}
                                {row.data._consent === true ? (
                                  <div className="grid grid-cols-[minmax(0,160px)_1fr] gap-3">
                                    <dt className="text-muted-foreground">Consent</dt>
                                    <dd>Given</dd>
                                  </div>
                                ) : null}
                              </dl>
                              <dl className="grid content-start gap-1.5 text-sm">
                                <div className="grid grid-cols-[minmax(0,120px)_1fr] gap-3">
                                  <dt className="text-muted-foreground">Page</dt>
                                  <dd className="min-w-0">
                                    <SafeLink href={row.pageUrl} />
                                  </dd>
                                </div>
                                <div className="grid grid-cols-[minmax(0,120px)_1fr] gap-3">
                                  <dt className="text-muted-foreground">Referrer</dt>
                                  <dd className="min-w-0">
                                    <SafeLink href={row.referrer} />
                                  </dd>
                                </div>
                                <div className="grid grid-cols-[minmax(0,120px)_1fr] gap-3">
                                  <dt className="text-muted-foreground">UTM</dt>
                                  <dd className="min-w-0 break-words">{[row.utmSource, row.utmMedium, row.utmCampaign].filter(Boolean).join(" / ") || "—"}</dd>
                                </div>
                                <div className="grid grid-cols-[minmax(0,120px)_1fr] gap-3">
                                  <dt className="text-muted-foreground">Browser</dt>
                                  <dd className="min-w-0 break-words text-xs text-muted-foreground">{row.userAgent ?? "—"}</dd>
                                </div>
                              </dl>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} />
        </>
      )}
    </div>
  );
}

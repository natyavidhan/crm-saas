import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { KanbanIcon, ListIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { dealForecast, getBoard, getDealFormOptions, listDeals } from "@/server/services/deal.service";
import { memberOptions } from "@/server/services/options.service";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FilterSelect, Pagination, SearchInput, SortableHead } from "@/components/data/list-controls";
import { DealStatusBadge, StageBadge } from "@/components/crm/badges";
import { OwnerCell } from "@/components/crm/user-avatar";
import { formatDate, formatMoney } from "@/lib/format";
import { toNumber } from "@/lib/utils-shared";
import { DealBoard } from "./deal-board";
import { DealFormDialog } from "./deal-form-dialog";

export const metadata: Metadata = { title: "Deals" };

export default async function DealsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!canAny(ctx, ["deals.read.all", "deals.read.own"])) notFound();
  const sp = await searchParams;
  const view = sp.view === "list" ? "list" : "board";
  const [options, users, board, forecast] = await Promise.all([
    getDealFormOptions(ctx),
    memberOptions(ctx),
    getBoard(ctx, { pipelineId: sp.pipelineId, ownerId: sp.ownerId, q: sp.q }),
    dealForecast(ctx, { pipelineId: sp.pipelineId, months: 3 }),
  ]);
  const list = view === "list" ? await listDeals(ctx, { ...sp, pipelineId: sp.pipelineId ?? board.pipeline?.id }) : null;
  const pipeline = board.pipeline;
  const openColumns = board.columns.filter((c) => c.stage.type === "OPEN");
  const openValue = openColumns.reduce((s, c) => s + c.total, 0);
  const weightedValue = openColumns.reduce((s, c) => s + c.weighted, 0);
  const wonColumn = board.columns.find((c) => c.stage.type === "WON");
  const lostColumn = board.columns.find((c) => c.stage.type === "LOST");
  const closed = (wonColumn?.deals.length ?? 0) + (lostColumn?.deals.length ?? 0);
  const viewHref = (v: string) => {
    const p = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1])));
    p.set("view", v);
    return `/deals?${p.toString()}`;
  };

  return (
    <>
      <PageHeader
        title="Deals"
        description={pipeline ? `${pipeline.name} · drag cards between stages to update them.` : "Create a pipeline in Settings to start tracking deals."}
        actions={
          <>
            <div className="flex rounded-lg border p-0.5" role="group" aria-label="View">
              <Button asChild size="xs" variant={view === "board" ? "secondary" : "ghost"}>
                <Link href={viewHref("board")} aria-current={view === "board"}>
                  <KanbanIcon />
                  Board
                </Link>
              </Button>
              <Button asChild size="xs" variant={view === "list" ? "secondary" : "ghost"}>
                <Link href={viewHref("list")} aria-current={view === "list"}>
                  <ListIcon />
                  List
                </Link>
              </Button>
            </div>
            {can(ctx, "deals.write") && pipeline ? (
              <DealFormDialog
                mode="create"
                pipelines={options.pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => ({ id: s.id, name: s.name, type: s.type, probability: s.probability })) }))}
                users={users}
                customFields={options.customFields}
                defaultPipelineId={pipeline.id}
                canAssign={can(ctx, "deals.read.all")}
              />
            ) : null}
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Summary label="Open pipeline" value={formatMoney(openValue, "INR", { compact: true })} hint={`${openColumns.reduce((s, c) => s + c.deals.length, 0)} open deals`} />
          <Summary label="Weighted forecast" value={formatMoney(weightedValue, "INR", { compact: true })} hint="Value × probability" />
          <Summary
            label="Win rate (last 90 days)"
            value={closed ? `${Math.round(((wonColumn?.deals.length ?? 0) / closed) * 100)}%` : "—"}
            hint={`${wonColumn?.deals.length ?? 0} won · ${lostColumn?.deals.length ?? 0} lost`}
          />
          <Summary
            label="Expected to close (3 months)"
            value={formatMoney(forecast.buckets.reduce((s, b) => s + b.weighted, 0), "INR", { compact: true })}
            hint={forecast.buckets.map((b) => `${b.label.slice(0, 3)} ${formatMoney(b.weighted, "INR", { compact: true })}`).join(" · ")}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search deals…" />
          {board.pipelines.length > 1 ? (
            <FilterSelect param="pipelineId" label="Pipeline" options={board.pipelines.map((p) => ({ value: p.id, label: p.name }))} allLabel="Default pipeline" />
          ) : null}
          {can(ctx, "deals.read.all") ? (
            <FilterSelect param="ownerId" label="Owner" options={[{ value: "me", label: "My deals" }, ...users.map((u) => ({ value: u.id, label: u.name }))]} allLabel="All owners" />
          ) : null}
          {view === "list" ? (
            <FilterSelect param="status" label="Status" options={[{ value: "OPEN", label: "Open" }, { value: "WON", label: "Won" }, { value: "LOST", label: "Lost" }]} allLabel="All statuses" />
          ) : null}
        </div>
      </PageHeader>
      {pipeline && view === "board" ? (
        <div className="pt-4">
          <DealBoard
            stages={pipeline.stages.map((s) => ({ id: s.id, name: s.name, color: s.color, type: s.type, probability: s.probability }))}
            initial={Object.fromEntries(
              board.columns.map((c) => [
                c.stage.id,
                c.deals.map((d) => ({
                  id: d.id,
                  title: d.title,
                  value: toNumber(d.value),
                  currency: d.currency,
                  probability: d.probability,
                  expectedCloseDate: d.expectedCloseDate?.toISOString() ?? null,
                  status: d.status,
                  owner: d.owner?.name ?? null,
                  contact: d.contact ? [d.contact.firstName, d.contact.lastName].filter(Boolean).join(" ") : null,
                  company: d.company?.name ?? null,
                })),
              ]),
            )}
            lostReasons={options.lostReasons.map((r) => ({ id: r.id, name: r.name }))}
            canWrite={can(ctx, "deals.write")}
          />
          <p className="px-6 pb-4 text-xs text-muted-foreground">Won and lost columns show deals closed in the last 90 days. Use the list view for older deals.</p>
        </div>
      ) : null}
      {list ? (
        <div className="px-4 pt-4 sm:px-6">
          <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead field="title" defaultDir="asc" className="pl-4">
                    Deal
                  </SortableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead>Status</TableHead>
                  <SortableHead field="value" className="text-right">
                    Value
                  </SortableHead>
                  <TableHead>Owner</TableHead>
                  <SortableHead field="expectedCloseDate" defaultDir="asc" className="pr-4">
                    Close date
                  </SortableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.rows.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="max-w-72 pl-4">
                      <Link className="block truncate font-medium hover:underline" href={`/deals/${d.id}`}>
                        {d.title}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">{d.company?.name ?? (d.contact ? [d.contact.firstName, d.contact.lastName].filter(Boolean).join(" ") : "—")}</span>
                    </TableCell>
                    <TableCell>
                      <StageBadge name={d.stage.name} color={d.stage.color} />
                    </TableCell>
                    <TableCell>
                      <DealStatusBadge status={d.status} />
                    </TableCell>
                    <TableCell className="text-right tabular">{formatMoney(d.value.toString())}</TableCell>
                    <TableCell>
                      <OwnerCell name={d.owner?.name} />
                    </TableCell>
                    <TableCell className="pr-4 text-sm text-muted-foreground">{formatDate(d.expectedCloseDate)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination page={list.page} pageSize={list.pageSize} total={list.total} />
        </div>
      ) : null}
    </>
  );
}

function Summary({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="min-w-0 rounded-md border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-base font-semibold tabular">{value}</p>
      <p className="truncate text-xs text-muted-foreground" title={hint}>
        {hint}
      </p>
    </div>
  );
}

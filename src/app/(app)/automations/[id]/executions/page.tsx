import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, CheckCircle2Icon, CircleDashedIcon, ClockIcon, LoaderIcon, XCircleIcon, BanIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getExecution, getWorkflow, listExecutions } from "@/server/services/workflow.service";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FilterSelect, Pagination } from "@/components/data/list-controls";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { WorkflowDefinition } from "@/server/automation/graph";
import { ExecutionActions } from "./execution-actions";

export const metadata: Metadata = { title: "Executions" };

const STATUS: Record<string, { icon: typeof CheckCircle2Icon; className: string }> = {
  COMPLETED: { icon: CheckCircle2Icon, className: "text-success" },
  FAILED: { icon: XCircleIcon, className: "text-destructive" },
  RUNNING: { icon: LoaderIcon, className: "text-info" },
  PENDING: { icon: LoaderIcon, className: "text-muted-foreground" },
  WAITING: { icon: ClockIcon, className: "text-warning" },
  CANCELLED: { icon: BanIcon, className: "text-muted-foreground" },
  SKIPPED: { icon: CircleDashedIcon, className: "text-muted-foreground" },
};

function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? STATUS.PENDING!;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", s.className)}>
      <s.icon className="size-3.5" />
      {status.toLowerCase()}
    </span>
  );
}

const entityHref = (type: string | null, id: string | null) => (type && id ? (type === "task" ? `/tasks?task=${id}` : `/${type === "company" ? "companies" : `${type}s`}/${id}`) : null);

export default async function ExecutionsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx } = await requirePageSession();
  if (!can(ctx, "automations.read")) notFound();
  let wf;
  try {
    wf = await getWorkflow(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const page = Number(sp.page ?? 1) || 1;
  const list = await listExecutions(ctx, id, { status: sp.status, page });
  const selectedId = sp.e ?? list.rows[0]?.id;
  const selected = selectedId ? await getExecution(ctx, selectedId).catch(() => null) : null;
  const labels = new Map(((selected?.version.definition as unknown as WorkflowDefinition | undefined)?.nodes ?? []).map((n) => [n.key, n.label ?? n.kind]));
  const qs = (extra: Record<string, string>) => {
    const p = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1])));
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `?${p.toString()}`;
  };

  return (
    <>
      <PageHeader
        title={`Executions · ${wf.workflow.name}`}
        description="Every run with its trigger, path taken, outputs and errors."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={`/automations/${id}`}>
              <ArrowLeftIcon />
              Back to builder
            </Link>
          </Button>
        }
      >
        <div className="flex flex-wrap gap-2">
          <FilterSelect
            param="status"
            label="Status"
            options={["COMPLETED", "FAILED", "WAITING", "RUNNING", "PENDING", "SKIPPED", "CANCELLED"].map((s) => ({ value: s, label: s.toLowerCase() }))}
            allLabel="All statuses"
          />
        </div>
      </PageHeader>
      <div className="grid gap-4 px-4 py-4 sm:px-6 lg:grid-cols-[minmax(0,420px)_1fr]">
        <div className="min-w-0">
          {list.rows.length === 0 ? (
            <p className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">No executions yet. Activate the workflow or use “Run on record”.</p>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {list.rows.map((e) => (
                <li key={e.id}>
                  <Link href={qs({ e: e.id })} className={cn("flex items-center gap-3 px-3 py-2.5 hover:bg-accent/50", e.id === selectedId && "bg-accent")}>
                    <StatusBadge status={e.status} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">
                        {e.triggerType === "manual" ? "Manual run" : e.triggerType}
                        {e.isTest ? <Badge variant="outline" className="ml-2">test</Badge> : null}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        v{e.version.version} · {e.entityType ? `${e.entityType}` : "no record"} · {formatRelative(e.createdAt)}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Pagination page={list.page} pageSize={list.pageSize} total={list.total} />
        </div>
        {selected ? (
          <section className="min-w-0 rounded-lg border bg-card" aria-label="Execution detail">
            <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
              <StatusBadge status={selected.status} />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">
                  Execution {selected.id.slice(-8)} · version {selected.version.version}
                </p>
                <p className="text-xs text-muted-foreground">
                  Started {formatDateTime(selected.startedAt ?? selected.createdAt)}
                  {selected.finishedAt ? ` · finished ${formatDateTime(selected.finishedAt)}` : ""}
                  {selected.nextResumeAt ? ` · resumes ${formatDateTime(selected.nextResumeAt)}` : ""}
                  {selected.depth ? ` · chain depth ${selected.depth}` : ""}
                </p>
              </div>
              {entityHref(selected.entityType, selected.entityId) ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={entityHref(selected.entityType, selected.entityId)!}>Open {selected.entityType}</Link>
                </Button>
              ) : null}
              {can(ctx, "automations.manage") ? <ExecutionActions workflowId={id} executionId={selected.id} status={selected.status} /> : null}
            </header>
            {selected.error ? <p className="border-b bg-destructive/5 px-4 py-2 text-sm text-destructive">{selected.error}</p> : null}
            <ol className="grid gap-0 p-4">
              {selected.steps.map((s, i) => (
                <li key={s.id} className="relative flex gap-3 pb-4 last:pb-0">
                  {i < selected.steps.length - 1 ? <span className="absolute top-6 bottom-0 left-[9px] w-px bg-border" aria-hidden /> : null}
                  <StatusIcon status={s.status} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {labels.get(s.nodeKey) ?? s.kind}{" "}
                      <span className="text-xs font-normal text-muted-foreground">
                        {s.nodeType.toLowerCase()} · attempt {s.attempt} · {formatDateTime(s.startedAt)}
                      </span>
                    </p>
                    {s.error ? <p className="mt-0.5 text-xs text-destructive">{s.error}</p> : null}
                    {s.output ? (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-muted-foreground">Output</summary>
                        <pre className="mt-1 max-h-56 overflow-auto rounded bg-muted p-2 text-[11px] leading-snug whitespace-pre-wrap">
                          {JSON.stringify(Object.fromEntries(Object.entries(s.output as Record<string, unknown>).filter(([k]) => !k.startsWith("__"))), null, 2)}
                        </pre>
                      </details>
                    ) : null}
                  </div>
                </li>
              ))}
              {selected.steps.length === 0 ? <li className="text-sm text-muted-foreground">No steps recorded{selected.status === "SKIPPED" ? " – the run was skipped." : " yet."}</li> : null}
            </ol>
            <details className="border-t px-4 py-3">
              <summary className="cursor-pointer text-xs text-muted-foreground">Trigger data</summary>
              <pre className="mt-1 max-h-56 overflow-auto rounded bg-muted p-2 text-[11px] whitespace-pre-wrap">{JSON.stringify(selected.triggerData, null, 2)}</pre>
            </details>
          </section>
        ) : null}
      </div>
    </>
  );
}

function StatusIcon({ status }: { status: string }) {
  const Icon = status === "COMPLETED" ? CheckCircle2Icon : status === "FAILED" ? XCircleIcon : status === "SKIPPED" ? CircleDashedIcon : LoaderIcon;
  return <Icon className={cn("mt-0.5 size-[18px] shrink-0 bg-card", status === "COMPLETED" ? "text-success" : status === "FAILED" ? "text-destructive" : "text-muted-foreground")} />;
}

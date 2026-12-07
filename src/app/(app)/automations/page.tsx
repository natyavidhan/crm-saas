import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { WorkflowIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listWorkflows } from "@/server/services/workflow.service";
import { WORKFLOW_TEMPLATES } from "@/server/automation/templates";
import { triggerDef } from "@/server/automation/catalog";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/data/empty-state";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRelative } from "@/lib/format";
import { NewWorkflowDialog, WorkflowRowActions } from "./workflow-list-client";

export const metadata: Metadata = { title: "Automations" };

export default async function AutomationsPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "automations.read")) notFound();
  const workflows = await listWorkflows(ctx);
  const canManage = can(ctx, "automations.manage");
  return (
    <>
      <PageHeader
        title="Automations"
        description="Trigger → condition → action workflows that run in the background, even when nobody is signed in."
        actions={canManage ? <NewWorkflowDialog templates={WORKFLOW_TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description }))} /> : null}
      />
      <div className="px-4 py-4 sm:px-6">
        {workflows.length === 0 ? (
          <EmptyState icon={WorkflowIcon} title="No automations yet" description="Start from a template such as “Welcome new leads” or build your own flow." />
        ) : (
          <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Workflow</TableHead>
                  <TableHead>Trigger</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead className="text-right">Runs (7d)</TableHead>
                  <TableHead className="text-right">Success</TableHead>
                  <TableHead>Last run</TableHead>
                  <TableHead className="w-10 pr-4" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {workflows.map((w) => {
                  const finished = w.completed7d + w.failed7d;
                  return (
                    <TableRow key={w.id}>
                      <TableCell className="max-w-80 pl-4">
                        <Link href={`/automations/${w.id}`} className="block truncate font-medium hover:underline">
                          {w.name}
                        </Link>
                        <span className="block truncate text-xs text-muted-foreground">{w.description ?? "—"}</span>
                      </TableCell>
                      <TableCell className="text-sm">{w.triggerType ? (triggerDef(w.triggerType)?.label ?? w.triggerType) : <span className="text-muted-foreground">Not published</span>}</TableCell>
                      <TableCell>
                        {w.status === "ACTIVE" ? (
                          <Badge className="bg-success/15 text-success hover:bg-success/15">Active</Badge>
                        ) : w.status === "INACTIVE" ? (
                          <Badge variant="outline">Inactive</Badge>
                        ) : (
                          <Badge variant="secondary">Draft</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-sm tabular">{w.activeVersion ? `v${w.activeVersion.version}` : "—"}</TableCell>
                      <TableCell className="text-right tabular">
                        <Link href={`/automations/${w.id}/executions`} className="hover:underline">
                          {w.runs7d}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right tabular">
                        {finished ? (
                          <span className={w.failed7d ? "text-destructive" : undefined}>{Math.round((w.completed7d / finished) * 100)}%</span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{w.lastRunAt ? formatRelative(w.lastRunAt) : "Never"}</TableCell>
                      <TableCell className="pr-4">{canManage ? <WorkflowRowActions id={w.id} name={w.name} status={w.status} published={Boolean(w.activeVersionId)} /> : null}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </>
  );
}

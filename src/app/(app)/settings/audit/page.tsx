import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { auditFacets, listAuditLogs } from "@/server/services/audit.service";
import { memberOptions } from "@/server/services/options.service";
import { SectionCard } from "@/components/shared/section-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FilterSelect, Pagination } from "@/components/data/list-controls";
import { formatDateTime } from "@/lib/format";
import { DateRangeFilter } from "./date-range-filter";

export const metadata: Metadata = { title: "Audit log" };

const ENTITY_HREF: Record<string, (id: string) => string> = {
  Lead: (id) => `/leads/${id}`,
  Contact: (id) => `/contacts/${id}`,
  Company: (id) => `/companies/${id}`,
  Deal: (id) => `/deals/${id}`,
  Workflow: (id) => `/automations/${id}`,
  Quotation: (id) => `/quotations/${id}`,
  Invoice: (id) => `/invoices/${id}`,
  Form: (id) => `/forms/${id}`,
};

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "audit.read")) notFound();
  const sp = await searchParams;
  const [list, facets, users] = await Promise.all([listAuditLogs(ctx, sp), auditFacets(ctx), memberOptions(ctx)]);
  return (
    <SectionCard title="Audit log" description="Security-relevant and administrative actions in this organisation: sign-ins, permission changes, exports, deletions, integration changes and more.">
      <div className="mb-3 flex flex-wrap gap-2">
        <FilterSelect param="action" label="Action" allLabel="All actions" options={facets.groups.map((g) => ({ value: g, label: `${g.slice(0, -1)}.*` }))} />
        <FilterSelect param="entityType" label="Record type" allLabel="All record types" options={facets.entityTypes.map((t) => ({ value: t, label: t }))} />
        <FilterSelect param="actorId" label="Person" allLabel="Everyone" options={users.map((u) => ({ value: u.id, label: u.name }))} />
        <DateRangeFilter from={sp.from} to={sp.to} />
      </div>
      {list.rows.length ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Record</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((r) => {
                const href = r.entityType && r.entityId && ENTITY_HREF[r.entityType] ? ENTITY_HREF[r.entityType]!(r.entityId) : null;
                const meta = r.metadata && typeof r.metadata === "object" && Object.keys(r.metadata as object).length ? JSON.stringify(r.metadata, null, 2) : null;
                return (
                  <TableRow key={r.id} className="align-top">
                    <TableCell className="text-xs whitespace-nowrap">{formatDateTime(r.createdAt)}</TableCell>
                    <TableCell className="text-xs">
                      {r.actor ? r.actor.name : r.actorType === "API" ? "API key" : r.actorType === "WORKFLOW" ? "Automation" : r.actorType === "PUBLIC" ? "Public" : r.actorType.toLowerCase()}
                      {r.ipAddress ? <span className="block text-muted-foreground">{r.ipAddress}</span> : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{r.action}</TableCell>
                    <TableCell className="text-xs">
                      {r.entityType ? (
                        href ? (
                          <Link href={href} className="hover:underline">
                            {r.entityType}
                          </Link>
                        ) : (
                          r.entityType
                        )
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="max-w-md text-xs">
                      {meta ? (
                        <details>
                          <summary className="cursor-pointer text-muted-foreground">View</summary>
                          <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-2 text-[11px] whitespace-pre-wrap">{meta}</pre>
                        </details>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No audit entries match these filters.</p>
      )}
      <Pagination page={list.page} pageSize={list.pageSize} total={list.total} />
    </SectionCard>
  );
}

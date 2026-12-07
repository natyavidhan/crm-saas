import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DownloadIcon, UploadIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny, ownershipFilter } from "@/server/context";
import { getLeadFormOptions, listLeads } from "@/server/services/lead.service";
import { memberOptions } from "@/server/services/options.service";
import { tenantDb } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { ClearFilters, FilterSelect, Pagination, SearchInput } from "@/components/data/list-controls";
import { LeadsTable } from "./leads-table";
import { LeadFormDialog } from "./lead-form-dialog";
import { StageSummary } from "./stage-summary";

export const metadata: Metadata = { title: "Leads" };

type SP = Record<string, string | undefined>;

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx } = await requirePageSession();
  if (!canAny(ctx, ["leads.read.all", "leads.read.own"])) notFound();
  const sp = await searchParams;
  const [data, options, users, stageCounts] = await Promise.all([
    listLeads(ctx, sp),
    getLeadFormOptions(ctx),
    memberOptions(ctx),
    tenantDb(ctx.organizationId).lead.groupBy({
      by: ["stageId"],
      where: { ...ownershipFilter(ctx, "leads"), status: "ACTIVE" },
      _count: { _all: true },
    }),
  ]);
  const exportQuery = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1]))).toString();

  const serialized = data.rows.map((l) => ({
    id: l.id,
    name: [l.firstName, l.lastName].filter(Boolean).join(" "),
    email: l.email,
    phone: l.phone,
    companyName: l.companyName,
    city: l.city,
    score: l.score,
    status: l.status,
    stage: l.stage,
    source: l.source?.name ?? null,
    owner: l.owner?.name ?? null,
    tags: l.tags.map((t) => t.tag),
    isDuplicate: Boolean(l.duplicateOfId),
    createdAt: l.createdAt.toISOString(),
    lastActivityAt: l.lastActivityAt?.toISOString() ?? null,
  }));

  return (
    <>
      <PageHeader
        title="Leads"
        description="Capture, qualify and route new business."
        actions={
          <>
            {can(ctx, "leads.import") ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/leads/import">
                  <UploadIcon />
                  Import
                </Link>
              </Button>
            ) : null}
            {can(ctx, "leads.export") ? (
              <Button asChild variant="outline" size="sm">
                <a href={`/api/export/leads${exportQuery ? `?${exportQuery}` : ""}`}>
                  <DownloadIcon />
                  Export
                </a>
              </Button>
            ) : null}
            {can(ctx, "leads.create") ? (
              <LeadFormDialog
                mode="create"
                options={{
                  stages: options.stages.map((s) => ({ id: s.id, name: s.name })),
                  sources: options.sources.map((s) => ({ id: s.id, name: s.name })),
                  tags: options.tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
                  customFields: options.customFields,
                  users,
                }}
                canAssign={can(ctx, "leads.assign")}
              />
            ) : null}
          </>
        }
      >
        <StageSummary
          stages={options.stages.map((s) => ({
            id: s.id,
            name: s.name,
            color: s.color,
            count: stageCounts.find((c) => c.stageId === s.id)?._count._all ?? 0,
          }))}
        />
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search name, email, phone, company…" />
          <FilterSelect param="stageId" label="Stage" options={options.stages.map((s) => ({ value: s.id, label: s.name }))} allLabel="All stages" />
          <FilterSelect param="sourceId" label="Source" options={options.sources.map((s) => ({ value: s.id, label: s.name }))} allLabel="All sources" />
          {can(ctx, "leads.read.all") ? (
            <FilterSelect
              param="ownerId"
              label="Owner"
              options={[{ value: "me", label: "Assigned to me" }, { value: "unassigned", label: "Unassigned" }, ...users.map((u) => ({ value: u.id, label: u.name }))]}
              allLabel="All owners"
            />
          ) : null}
          <FilterSelect param="tagId" label="Tag" options={options.tags.map((t) => ({ value: t.id, label: t.name }))} allLabel="All tags" />
          <FilterSelect
            param="status"
            label="Status"
            options={[
              { value: "CONVERTED", label: "Converted" },
              { value: "ARCHIVED", label: "Archived" },
              { value: "ALL", label: "All statuses" },
            ]}
            allLabel="Active"
          />
          <FilterSelect param="duplicates" label="Duplicates" options={[{ value: "1", label: "Possible duplicates only" }]} allLabel="Duplicates: any" />
          <ClearFilters keys={["q", "stageId", "sourceId", "ownerId", "tagId", "status", "duplicates"]} />
        </div>
      </PageHeader>
      <div className="px-4 sm:px-6">
        <LeadsTable
          rows={serialized}
          stages={options.stages.map((s) => ({ id: s.id, name: s.name }))}
          tags={options.tags.map((t) => ({ id: t.id, name: t.name }))}
          users={users}
          permissions={{
            update: can(ctx, "leads.update"),
            assign: can(ctx, "leads.assign"),
            remove: can(ctx, "leads.delete"),
            create: can(ctx, "leads.create"),
          }}
          filtered={Object.keys(sp).some((k) => !["page", "pageSize", "sort", "dir"].includes(k) && sp[k])}
        />
        <Pagination page={data.page} pageSize={data.pageSize} total={data.total} />
      </div>
    </>
  );
}

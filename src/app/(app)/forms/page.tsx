import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { appUrl } from "@/server/env";
import { listForms } from "@/server/services/form.service";
import { PageHeader } from "@/components/shared/page-header";
import { ClearFilters, FilterSelect, SearchInput } from "@/components/data/list-controls";
import { FormsTable } from "./forms-table";
import { NewFormDialog } from "./new-form-dialog";

export const metadata: Metadata = { title: "Forms" };

type SP = Record<string, string | undefined>;

export default async function FormsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "forms.read")) notFound();
  const sp = await searchParams;
  const forms = await listForms(ctx, sp);
  const canManage = can(ctx, "forms.manage");

  return (
    <>
      <PageHeader
        title="Forms"
        description="Capture leads from your website with hosted or embedded forms."
        actions={canManage ? <NewFormDialog /> : null}
      >
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search forms…" />
          <FilterSelect
            param="status"
            label="Status"
            options={[
              { value: "ACTIVE", label: "Active" },
              { value: "INACTIVE", label: "Inactive" },
            ]}
            allLabel="All statuses"
          />
          <ClearFilters keys={["q", "status"]} />
        </div>
      </PageHeader>
      <div className="px-4 py-4 sm:px-6">
        <FormsTable
          origin={appUrl()}
          canManage={canManage}
          filtered={Boolean(sp.q || sp.status)}
          rows={forms.map((f) => ({
            id: f.id,
            name: f.name,
            slug: f.slug,
            description: f.description,
            status: f.status,
            submissionCount: f.submissionCount,
            lastSubmissionAt: f.lastSubmissionAt?.toISOString() ?? null,
            createdAt: f.createdAt.toISOString(),
          }))}
        />
      </div>
    </>
  );
}

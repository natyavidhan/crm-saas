import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Building2Icon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listCompanies } from "@/server/services/contact.service";
import { getCustomFieldDefs } from "@/server/services/custom-field.service";
import { memberOptions } from "@/server/services/options.service";
import { tenantDb } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearFilters, FilterSelect, Pagination, SearchInput, SortableHead } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { LifecycleBadge } from "@/components/crm/badges";
import { OwnerCell } from "@/components/crm/user-avatar";
import { formatRelative } from "@/lib/format";
import { CompanyFormDialog } from "./company-form-dialog";

export const metadata: Metadata = { title: "Companies" };

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "contacts.read")) notFound();
  const sp = await searchParams;
  const [data, users, customFields, industries] = await Promise.all([
    listCompanies(ctx, sp),
    memberOptions(ctx),
    getCustomFieldDefs(ctx, "COMPANY"),
    tenantDb(ctx.organizationId).company.findMany({ where: { industry: { not: null } }, distinct: ["industry"], select: { industry: true }, orderBy: { industry: "asc" } }),
  ]);
  const filtered = ["q", "lifecycle", "ownerId", "industry", "archived"].some((k) => sp[k]);
  return (
    <>
      <PageHeader
        title="Companies"
        description="Business accounts with their contacts, deals and billing details."
        actions={can(ctx, "contacts.write") ? <CompanyFormDialog mode="create" users={users} customFields={customFields} /> : null}
      >
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search name, domain, city, GSTIN…" />
          <FilterSelect param="lifecycle" label="Lifecycle" options={[{ value: "PROSPECT", label: "Prospects" }, { value: "CUSTOMER", label: "Customers" }, { value: "CHURNED", label: "Churned" }]} allLabel="All lifecycles" />
          <FilterSelect param="industry" label="Industry" options={industries.map((i) => ({ value: i.industry!, label: i.industry! }))} allLabel="All industries" />
          <FilterSelect param="ownerId" label="Owner" options={[{ value: "me", label: "My companies" }, ...users.map((u) => ({ value: u.id, label: u.name }))]} allLabel="All owners" />
          <FilterSelect param="archived" label="Archived" options={[{ value: "1", label: "Archived" }]} allLabel="Active" />
          <ClearFilters keys={["q", "lifecycle", "ownerId", "industry", "archived"]} />
        </div>
      </PageHeader>
      <div className="px-4 sm:px-6">
        {data.rows.length === 0 ? (
          <div className="py-6">
            <EmptyState icon={Building2Icon} title={filtered ? "No companies match these filters" : "No companies yet"} description={filtered ? "Try a different search." : "Companies are created when you convert leads with a company name, or add them here."} />
          </div>
        ) : (
          <div className="-mx-4 mt-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead field="name" defaultDir="asc" className="pl-4">
                    Company
                  </SortableHead>
                  <TableHead>Industry</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Lifecycle</TableHead>
                  <TableHead>Relationship manager</TableHead>
                  <TableHead className="text-right">Contacts</TableHead>
                  <TableHead className="text-right">Open deals</TableHead>
                  <SortableHead field="lastActivityAt" className="pr-4">
                    Last activity
                  </SortableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-64 pl-4">
                      <Link href={`/companies/${c.id}`} className="group block">
                        <span className="block truncate font-medium group-hover:underline">{c.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c.domain ?? c.gstin ?? "—"}</span>
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{c.industry ?? "—"}</TableCell>
                    <TableCell className="text-sm">{[c.city, c.state].filter(Boolean).join(", ") || "—"}</TableCell>
                    <TableCell>
                      <LifecycleBadge stage={c.lifecycleStage} />
                    </TableCell>
                    <TableCell>
                      <OwnerCell name={c.owner?.name} />
                    </TableCell>
                    <TableCell className="text-right tabular">{c._count.contacts}</TableCell>
                    <TableCell className="text-right tabular">{c._count.deals}</TableCell>
                    <TableCell className="pr-4 text-sm whitespace-nowrap text-muted-foreground">{c.lastActivityAt ? formatRelative(c.lastActivityAt) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <Pagination page={data.page} pageSize={data.pageSize} total={data.total} />
      </div>
    </>
  );
}

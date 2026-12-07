import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ContactIcon, DownloadIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listContacts } from "@/server/services/contact.service";
import { getCustomFieldDefs } from "@/server/services/custom-field.service";
import { memberOptions } from "@/server/services/options.service";
import { tenantDb } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearFilters, FilterSelect, Pagination, SearchInput, SortableHead } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { LifecycleBadge, TagChips } from "@/components/crm/badges";
import { OwnerCell } from "@/components/crm/user-avatar";
import { formatRelative } from "@/lib/format";
import { ContactFormDialog } from "./contact-form-dialog";

export const metadata: Metadata = { title: "Contacts" };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "contacts.read")) notFound();
  const sp = await searchParams;
  const db = tenantDb(ctx.organizationId);
  const [data, users, tags, customFields] = await Promise.all([
    listContacts(ctx, sp),
    memberOptions(ctx),
    db.tag.findMany({ orderBy: { name: "asc" } }),
    getCustomFieldDefs(ctx, "CONTACT"),
  ]);
  const filtered = ["q", "lifecycle", "ownerId", "tagId", "archived", "companyId"].some((k) => sp[k]);
  const exportQuery = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1]))).toString();

  return (
    <>
      <PageHeader
        title="Contacts"
        description="People you do business with – B2B contacts and individual customers."
        actions={
          <>
            {can(ctx, "contacts.export") ? (
              <Button asChild variant="outline" size="sm">
                <a href={`/api/export/contacts${exportQuery ? `?${exportQuery}` : ""}`}>
                  <DownloadIcon />
                  Export
                </a>
              </Button>
            ) : null}
            {can(ctx, "contacts.write") ? (
              <ContactFormDialog mode="create" users={users} tags={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))} customFields={customFields} />
            ) : null}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search name, email, phone, company…" />
          <FilterSelect
            param="lifecycle"
            label="Lifecycle"
            options={[
              { value: "PROSPECT", label: "Prospects" },
              { value: "CUSTOMER", label: "Customers" },
              { value: "CHURNED", label: "Churned" },
            ]}
            allLabel="All lifecycles"
          />
          <FilterSelect param="ownerId" label="Owner" options={[{ value: "me", label: "My contacts" }, ...users.map((u) => ({ value: u.id, label: u.name }))]} allLabel="All owners" />
          <FilterSelect param="tagId" label="Tag" options={tags.map((t) => ({ value: t.id, label: t.name }))} allLabel="All tags" />
          <FilterSelect param="archived" label="Archived" options={[{ value: "1", label: "Archived" }]} allLabel="Active" />
          <ClearFilters keys={["q", "lifecycle", "ownerId", "tagId", "archived", "companyId"]} />
        </div>
      </PageHeader>
      <div className="px-4 sm:px-6">
        {data.rows.length === 0 ? (
          <div className="py-6">
            <EmptyState
              icon={ContactIcon}
              title={filtered ? "No contacts match these filters" : "No contacts yet"}
              description={filtered ? "Try a different search or filter." : "Contacts are created when you convert leads, or you can add them directly."}
            />
          </div>
        ) : (
          <div className="-mx-4 mt-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead field="firstName" defaultDir="asc" className="pl-4">
                    Name
                  </SortableHead>
                  <TableHead>Company</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Lifecycle</TableHead>
                  <TableHead>Relationship manager</TableHead>
                  <TableHead>Tags</TableHead>
                  <TableHead className="text-right">Deals</TableHead>
                  <SortableHead field="lastActivityAt" className="pr-4">
                    Last activity
                  </SortableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-64 pl-4">
                      <Link href={`/contacts/${c.id}`} className="group block min-w-0">
                        <span className="block truncate font-medium group-hover:underline">{[c.firstName, c.lastName].filter(Boolean).join(" ")}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c.email ?? "—"}</span>
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-48 truncate text-sm">
                      {c.company ? (
                        <Link className="hover:underline" href={`/companies/${c.company.id}`}>
                          {c.company.name}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">Individual</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{c.phone ?? "—"}</TableCell>
                    <TableCell>
                      <LifecycleBadge stage={c.lifecycleStage} />
                    </TableCell>
                    <TableCell>
                      <OwnerCell name={c.owner?.name} />
                    </TableCell>
                    <TableCell>
                      <TagChips tags={c.tags.map((t) => t.tag)} max={2} />
                    </TableCell>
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

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FileTextIcon, PlusIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listQuotations } from "@/server/services/quotation.service";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearFilters, FilterSelect, Pagination, SearchInput, SortableHead } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { Stat } from "@/components/crm/detail";
import { QUOTATION_STATUS_OPTIONS, QuotationStatusBadge } from "@/components/commerce/status-badges";
import { money } from "@/components/commerce/totals-table";
import { toPaise } from "@/server/commerce/money";
import { formatDate } from "@/lib/format";
import { fullName } from "@/lib/utils-shared";

export const metadata: Metadata = { title: "Quotations" };

export default async function QuotationsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "quotations.read")) notFound();
  const sp = await searchParams;
  const data = await listQuotations(ctx, sp);
  const filtered = ["q", "status", "contactId", "companyId", "dealId"].some((k) => sp[k]);
  const canManage = can(ctx, "quotations.manage");

  return (
    <>
      <PageHeader
        title="Quotations"
        description="Price quotes with GST for your customers. Accepted quotations convert into invoices."
        actions={
          canManage ? (
            <Button asChild size="sm">
              <Link href="/quotations/new">
                <PlusIcon />
                New quotation
              </Link>
            </Button>
          ) : null
        }
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Open quotes" value={money(data.summary.open.total)} hint={`${data.summary.open.count} draft or sent, not expired`} />
          <Stat label="Accepted – to invoice" value={money(data.summary.accepted.total)} hint={`${data.summary.accepted.count} awaiting conversion`} />
          <Stat label="Invoiced" value={money(data.summary.converted.total)} hint={`${data.summary.converted.count} converted to invoices`} />
          <Stat label={filtered ? "Total of matching quotes" : "Total of all quotes"} value={money(data.summary.filteredTotal)} hint={`${data.total} quotation${data.total === 1 ? "" : "s"}`} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search number, customer, GSTIN…" />
          <FilterSelect param="status" label="Status" options={QUOTATION_STATUS_OPTIONS} allLabel="All statuses" />
          <ClearFilters keys={["q", "status", "contactId", "companyId", "dealId"]} />
        </div>
      </PageHeader>
      <div className="px-4 sm:px-6">
        {data.rows.length === 0 ? (
          <div className="py-6">
            <EmptyState
              icon={FileTextIcon}
              title={filtered ? "No quotations match these filters" : "No quotations yet"}
              description={filtered ? "Try a different search or status." : "Create a quotation from scratch or from a deal."}
            />
          </div>
        ) : (
          <div className="-mx-4 mt-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead field="number" className="pl-4">
                    Number
                  </SortableHead>
                  <SortableHead field="customerName" defaultDir="asc">
                    Customer
                  </SortableHead>
                  <SortableHead field="issueDate">Date</SortableHead>
                  <SortableHead field="validUntil" defaultDir="asc">
                    Valid until
                  </SortableHead>
                  <TableHead>Status</TableHead>
                  <SortableHead field="total" className="text-right">
                    Total
                  </SortableHead>
                  <TableHead className="pr-4">Linked</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((q) => (
                  <TableRow key={q.id}>
                    <TableCell className="pl-4">
                      <Link href={`/quotations/${q.id}`} className="font-medium tabular hover:underline">
                        {q.number}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-64">
                      <span className="block truncate">{q.customerName}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {q.contact ? fullName(q.contact.firstName, q.contact.lastName) : q.company ? "Company" : "No CRM record"}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{formatDate(q.issueDate)}</TableCell>
                    <TableCell className={q.displayStatus === "EXPIRED" ? "text-sm whitespace-nowrap text-warning" : "text-sm whitespace-nowrap"}>{formatDate(q.validUntil)}</TableCell>
                    <TableCell>
                      <QuotationStatusBadge status={q.displayStatus} />
                    </TableCell>
                    <TableCell className="text-right font-medium tabular">{money(toPaise(q.total), q.currency)}</TableCell>
                    <TableCell className="max-w-56 pr-4 text-sm">
                      {q.invoice ? (
                        <Link className="block truncate hover:underline" href={`/invoices/${q.invoice.id}`}>
                          Invoice {q.invoice.number ?? "(draft)"}
                        </Link>
                      ) : null}
                      {q.deal ? (
                        <Link className="block truncate text-xs text-muted-foreground hover:underline" href={`/deals/${q.deal.id}`}>
                          {q.deal.title}
                        </Link>
                      ) : null}
                      {!q.invoice && !q.deal ? <span className="text-muted-foreground">—</span> : null}
                    </TableCell>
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

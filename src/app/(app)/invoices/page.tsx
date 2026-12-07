import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PlusIcon, ReceiptIndianRupeeIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listInvoices } from "@/server/services/invoice.service";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearFilters, FilterSelect, Pagination, SearchInput, SortableHead } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { Stat } from "@/components/crm/detail";
import { InvoiceStatusBadge, OverdueBadge } from "@/components/commerce/status-badges";
import { money } from "@/components/commerce/totals-table";
import { toPaise } from "@/server/commerce/money";
import { formatDate } from "@/lib/format";
import { fullName } from "@/lib/utils-shared";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Invoices" };

const STATUS_OPTIONS = [
  { value: "UNPAID", label: "Unpaid (issued & partially paid)" },
  { value: "OVERDUE", label: "Overdue" },
  { value: "DRAFT", label: "Draft" },
  { value: "ISSUED", label: "Issued" },
  { value: "PARTIALLY_PAID", label: "Partially paid" },
  { value: "PAID", label: "Paid" },
  { value: "VOID", label: "Void" },
];

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "invoices.read")) notFound();
  const sp = await searchParams;
  const data = await listInvoices(ctx, sp);
  const filtered = ["q", "status", "contactId", "companyId", "dealId"].some((k) => sp[k]);
  const canManage = can(ctx, "invoices.manage");

  return (
    <>
      <PageHeader
        title="Invoices"
        description="GST invoices, payments and outstanding balances."
        actions={
          canManage ? (
            <Button asChild size="sm">
              <Link href="/invoices/new">
                <PlusIcon />
                New invoice
              </Link>
            </Button>
          ) : null
        }
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Link href="/invoices?status=UNPAID" className="rounded-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <Stat label="Outstanding" value={money(data.summary.outstanding.total)} hint={`${data.summary.outstanding.count} unpaid invoice${data.summary.outstanding.count === 1 ? "" : "s"}`} />
          </Link>
          <Link href="/invoices?status=OVERDUE" className="rounded-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <Stat
              label="Overdue"
              value={<span className={data.summary.overdue.count ? "text-destructive" : undefined}>{money(data.summary.overdue.total)}</span>}
              hint={`${data.summary.overdue.count} past the due date`}
            />
          </Link>
          <Stat label="Received this month" value={money(data.summary.paidThisMonth.total)} hint={`${data.summary.paidThisMonth.count} payment${data.summary.paidThisMonth.count === 1 ? "" : "s"}`} />
          <Link href="/invoices?status=DRAFT" className="rounded-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            <Stat label="Drafts" value={data.summary.drafts} hint="Not yet issued – no number assigned" />
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search number, customer, GSTIN…" />
          <FilterSelect param="status" label="Status" options={STATUS_OPTIONS} allLabel="All statuses" />
          <ClearFilters keys={["q", "status", "contactId", "companyId", "dealId"]} />
        </div>
      </PageHeader>
      <div className="px-4 sm:px-6">
        {data.rows.length === 0 ? (
          <div className="py-6">
            <EmptyState
              icon={ReceiptIndianRupeeIcon}
              title={filtered ? "No invoices match these filters" : "No invoices yet"}
              description={filtered ? "Try a different search or status." : "Create an invoice directly, or convert an accepted quotation."}
            />
          </div>
        ) : (
          <>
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
                    <SortableHead field="dueDate" defaultDir="asc">
                      Due
                    </SortableHead>
                    <TableHead>Status</TableHead>
                    <SortableHead field="total" className="text-right">
                      Total
                    </SortableHead>
                    <SortableHead field="balanceDue" className="pr-4 text-right">
                      Balance due
                    </SortableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((inv) => (
                    <TableRow key={inv.id} className={cn(inv.status === "VOID" && "text-muted-foreground")}>
                      <TableCell className="pl-4">
                        <Link href={`/invoices/${inv.id}`} className="font-medium tabular hover:underline">
                          {inv.number ?? "Draft"}
                        </Link>
                        {inv.quotation ? <span className="block text-xs text-muted-foreground">from {inv.quotation.number}</span> : null}
                      </TableCell>
                      <TableCell className="max-w-64">
                        <span className="block truncate">{inv.customerName}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {inv.contact ? fullName(inv.contact.firstName, inv.contact.lastName) : inv.company ? "Company" : inv.customerGstin ? `GSTIN ${inv.customerGstin}` : "—"}
                        </span>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">{formatDate(inv.issueDate)}</TableCell>
                      <TableCell className={cn("text-sm whitespace-nowrap", inv.overdue && "text-destructive")}>{inv.dueDate ? formatDate(inv.dueDate) : "—"}</TableCell>
                      <TableCell>
                        <span className="flex flex-wrap gap-1">
                          <InvoiceStatusBadge status={inv.status} />
                          {inv.overdue ? <OverdueBadge days={inv.daysOverdue} /> : null}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular">{money(toPaise(inv.total), inv.currency)}</TableCell>
                      <TableCell className="pr-4 text-right font-medium tabular">
                        {inv.status === "DRAFT" || inv.status === "VOID" ? <span className="text-muted-foreground">—</span> : money(toPaise(inv.balanceDue), inv.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {data.params.status !== "DRAFT" ? (
              <p className="px-1 pt-2 text-xs text-muted-foreground">
                {filtered ? "Matching invoices" : "All invoices"} (excluding drafts): invoiced {money(data.summary.filteredTotal)} · balance due {money(data.summary.filteredBalance)}
              </p>
            ) : null}
          </>
        )}
        <Pagination page={data.page} pageSize={data.pageSize} total={data.total} />
      </div>
    </>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getInvoice } from "@/server/services/invoice.service";
import { toPaise } from "@/server/commerce/money";
import { dateOnlyString, fiscalYearOf } from "@/server/commerce/numbering";
import { PageHeader } from "@/components/shared/page-header";
import { DetailItem, DetailList, Panel } from "@/components/crm/detail";
import { DocumentView, storedSupplyType } from "@/components/commerce/document-view";
import { CompliancePanel } from "@/components/commerce/compliance-panel";
import { InvoiceStatusBadge, OverdueBadge } from "@/components/commerce/status-badges";
import { money } from "@/components/commerce/totals-table";
import { formatDate, formatDateTime } from "@/lib/format";
import { fullName } from "@/lib/utils-shared";
import { InvoiceActions } from "./invoice-actions";
import { PaymentsPanel } from "./payments-panel";

export const metadata: Metadata = { title: "Invoice" };

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requirePageSession();
  let data;
  try {
    data = await getInvoice(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { invoice: inv, supplier, compliance, overdue, daysOverdue, org, today } = data;
  const isDraft = inv.status === "DRAFT";
  const title = isDraft ? "Draft invoice" : compliance.isTaxInvoice ? "Tax invoice" : "Invoice";
  const contactName = inv.contact ? fullName(inv.contact.firstName, inv.contact.lastName) : null;
  const total = toPaise(inv.total);
  const paid = toPaise(inv.amountPaid);
  const balance = toPaise(inv.balanceDue);

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {isDraft ? "Draft invoice" : `Invoice ${inv.number}`}
            <InvoiceStatusBadge status={inv.status} />
            {overdue ? <OverdueBadge days={daysOverdue} /> : null}
          </span>
        }
        description={`${inv.customerName} · ${money(total, inv.currency)}${!isDraft && inv.status !== "VOID" && inv.status !== "PAID" ? ` · ${money(balance, inv.currency)} due${inv.dueDate ? ` ${formatDate(inv.dueDate)}` : ""}` : ""}`}
        actions={
          <InvoiceActions
            id={inv.id}
            number={inv.number}
            status={inv.status}
            issueDate={dateOnlyString(inv.issueDate)}
            dueDate={inv.dueDate ? dateOnlyString(inv.dueDate) : null}
            dueDays={org.invoiceDueDays}
            fiscalYearHint={fiscalYearOf(inv.issueDate)}
            complianceIssues={isDraft ? compliance.issues : []}
            hasPayments={inv.payments.length > 0}
            canManage={can(ctx, "invoices.manage")}
          />
        }
      />
      <div className="grid gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          <DocumentView
            title={title}
            number={inv.number ?? "Not yet numbered"}
            doc={inv}
            supplier={supplier}
            supplyType={storedSupplyType(inv, supplier.stateCode)}
            banner={
              isDraft ? (
                <p className="border-b bg-muted px-4 py-2 text-sm text-muted-foreground sm:px-6">Draft – the invoice number and supplier details are fixed when you issue it.</p>
              ) : inv.status === "VOID" ? (
                <p className="border-b bg-destructive/10 px-4 py-2 text-sm text-destructive sm:px-6">Void{inv.voidedAt ? ` since ${formatDate(inv.voidedAt)}` : ""} – this invoice is no longer payable.</p>
              ) : null
            }
            meta={[
              { label: "Invoice date", value: formatDate(inv.issueDate) },
              {
                label: "Due date",
                value: inv.dueDate ? <span className={overdue ? "text-destructive" : undefined}>{formatDate(inv.dueDate)}</span> : isDraft ? `Invoice date + ${org.invoiceDueDays} days` : "—",
              },
              { label: "Place of supply", value: inv.placeOfSupply ?? <span className="text-warning">Not determined</span> },
              ...(inv.quotation ? [{ label: "Quotation", value: <Link className="hover:underline" href={`/quotations/${inv.quotation.id}`}>{inv.quotation.number}</Link> }] : []),
            ]}
            extraTotals={
              !isDraft && inv.status !== "VOID" && paid > 0
                ? [
                    { label: "Amount received", value: paid, tone: "success" },
                    { label: "Balance due", value: balance, strong: true },
                  ]
                : undefined
            }
          />
        </div>
        <aside className="grid content-start gap-4">
          <CompliancePanel issues={compliance.issues} preview={compliance.preview} canFixSettings={can(ctx, "settings.manage")} />
          <PaymentsPanel
            invoiceId={inv.id}
            number={inv.number}
            status={inv.status}
            currency={inv.currency}
            total={total}
            amountPaid={paid}
            balanceDue={balance}
            today={dateOnlyString(today)}
            payments={inv.payments.map((p) => ({
              id: p.id,
              amount: toPaise(p.amount),
              method: p.method,
              reference: p.reference,
              notes: p.notes,
              paidAt: p.paidAt.toISOString(),
              recordedBy: p.recordedBy?.name ?? null,
            }))}
            canRecord={can(ctx, "payments.record")}
            canDelete={can(ctx, "payments.record") && can(ctx, "invoices.manage")}
          />
          <Panel title="Details">
            <DetailList>
              <DetailItem label="Contact">{inv.contact ? <Link className="hover:underline" href={`/contacts/${inv.contact.id}`}>{contactName}</Link> : null}</DetailItem>
              <DetailItem label="Company">{inv.company ? <Link className="hover:underline" href={`/companies/${inv.company.id}`}>{inv.company.name}</Link> : null}</DetailItem>
              <DetailItem label="Deal">{inv.deal ? <Link className="hover:underline" href={`/deals/${inv.deal.id}`}>{inv.deal.title}</Link> : null}</DetailItem>
              <DetailItem label="Quotation">{inv.quotation ? <Link className="hover:underline" href={`/quotations/${inv.quotation.id}`}>{inv.quotation.number}</Link> : null}</DetailItem>
              <DetailItem label="Issued">{inv.issuedAt ? formatDateTime(inv.issuedAt) : null}</DetailItem>
              <DetailItem label="Paid in full">{inv.paidAt ? formatDate(inv.paidAt) : null}</DetailItem>
              <DetailItem label="Created">{`${formatDateTime(inv.createdAt)}${inv.createdBy ? ` by ${inv.createdBy.name}` : ""}`}</DetailItem>
            </DetailList>
          </Panel>
        </aside>
      </div>
    </>
  );
}

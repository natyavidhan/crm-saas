import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getQuotation } from "@/server/services/quotation.service";
import { toPaise } from "@/server/commerce/money";
import { PageHeader } from "@/components/shared/page-header";
import { DetailItem, DetailList, Panel } from "@/components/crm/detail";
import { DocumentView, storedSupplyType } from "@/components/commerce/document-view";
import { InvoiceStatusBadge, QuotationStatusBadge } from "@/components/commerce/status-badges";
import { money } from "@/components/commerce/totals-table";
import { formatDate, formatDateTime } from "@/lib/format";
import { fullName } from "@/lib/utils-shared";
import { QuotationActions } from "./quotation-actions";

export const metadata: Metadata = { title: "Quotation" };

export default async function QuotationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requirePageSession();
  let data;
  try {
    data = await getQuotation(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { quotation: q, supplier, displayStatus, expired } = data;
  const contactName = q.contact ? fullName(q.contact.firstName, q.contact.lastName) : null;

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            Quotation {q.number}
            <QuotationStatusBadge status={displayStatus} />
          </span>
        }
        description={`${q.customerName} · ${money(toPaise(q.total), q.currency)}${q.validUntil ? ` · ${expired ? "expired" : "valid until"} ${formatDate(q.validUntil)}` : ""}`}
        actions={<QuotationActions id={q.id} number={q.number} status={q.status} expired={expired} canManage={can(ctx, "quotations.manage")} canConvert={can(ctx, "invoices.manage")} />}
      />
      <div className="grid gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <DocumentView
            title="Quotation"
            number={q.number}
            doc={q}
            supplier={supplier}
            supplyType={storedSupplyType(q, supplier.stateCode)}
            meta={[
              { label: "Date", value: formatDate(q.issueDate) },
              { label: "Valid until", value: q.validUntil ? <span className={expired ? "text-warning" : undefined}>{formatDate(q.validUntil)}</span> : "—" },
              { label: "Place of supply", value: q.placeOfSupply ?? <span className="text-warning">Not determined</span> },
            ]}
          />
        </div>
        <aside className="grid content-start gap-4">
          {q.invoice ? (
            <Panel title="Invoice">
              <div className="flex items-center justify-between gap-2 text-sm">
                <Link href={`/invoices/${q.invoice.id}`} className="font-medium hover:underline">
                  {q.invoice.number ?? "Draft invoice"}
                </Link>
                <InvoiceStatusBadge status={q.invoice.status} />
              </div>
            </Panel>
          ) : null}
          <Panel title="Details">
            <DetailList>
              <DetailItem label="Status">
                <QuotationStatusBadge status={displayStatus} />
              </DetailItem>
              <DetailItem label="Contact">{q.contact ? <Link className="hover:underline" href={`/contacts/${q.contact.id}`}>{contactName}</Link> : null}</DetailItem>
              <DetailItem label="Company">{q.company ? <Link className="hover:underline" href={`/companies/${q.company.id}`}>{q.company.name}</Link> : null}</DetailItem>
              <DetailItem label="Deal">{q.deal ? <Link className="hover:underline" href={`/deals/${q.deal.id}`}>{q.deal.title}</Link> : null}</DetailItem>
              <DetailItem label="Sent">{q.sentAt ? formatDateTime(q.sentAt) : null}</DetailItem>
              <DetailItem label="Accepted">{q.acceptedAt ? formatDateTime(q.acceptedAt) : null}</DetailItem>
              <DetailItem label="Created">{`${formatDateTime(q.createdAt)}${q.createdBy ? ` by ${q.createdBy.name}` : ""}`}</DetailItem>
            </DetailList>
          </Panel>
          {expired ? (
            <Panel title="Expired">
              <p className="text-sm text-muted-foreground">This quotation passed its validity date. Edit it to extend “Valid until” before marking it accepted or converting it.</p>
            </Panel>
          ) : null}
        </aside>
      </div>
    </>
  );
}

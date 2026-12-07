import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getInvoice } from "@/server/services/invoice.service";
import { getEditorOptions } from "@/server/services/quotation.service";
import { PageHeader } from "@/components/shared/page-header";
import { initialFromDocument } from "@/components/commerce/editor-initial";
import { InvoiceForm } from "../../invoice-form";

export const metadata: Metadata = { title: "Edit draft invoice" };

export default async function EditInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requirePageSession();
  if (!can(ctx, "invoices.manage")) notFound();
  let data;
  try {
    data = await getInvoice(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { invoice } = data;
  if (invoice.status !== "DRAFT") redirect(`/invoices/${id}`);
  const options = await getEditorOptions(ctx, { includeTaxRateIds: invoice.items.flatMap((i) => (i.taxRateId ? [i.taxRateId] : [])) });
  return (
    <>
      <PageHeader title="Edit draft invoice" description={invoice.quotation ? `Created from quotation ${invoice.quotation.number}.` : "Drafts can be edited freely until they are issued."} />
      <InvoiceForm mode="edit" invoiceId={id} options={options} initial={initialFromDocument(invoice, invoice.dueDate)} canLinkDeals={canAny(ctx, ["deals.read.all", "deals.read.own"])} />
    </>
  );
}

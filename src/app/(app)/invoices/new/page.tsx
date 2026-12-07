import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { getDocumentPrefill, getEditorOptions } from "@/server/services/quotation.service";
import { PageHeader } from "@/components/shared/page-header";
import { initialFromPrefill } from "@/components/commerce/editor-initial";
import { InvoiceForm } from "../invoice-form";

export const metadata: Metadata = { title: "New invoice" };

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "invoices.manage")) notFound();
  const sp = await searchParams;
  const [options, prefill] = await Promise.all([getEditorOptions(ctx), getDocumentPrefill(ctx, { dealId: sp.dealId, contactId: sp.contactId, companyId: sp.companyId })]);
  return (
    <>
      <PageHeader
        title="New invoice"
        description={
          prefill.deal
            ? `Prefilled from the deal “${prefill.deal.title}”. Saved as a draft – the invoice number is assigned when you issue it.`
            : "Saved as a draft – the invoice number is assigned when you issue it."
        }
      />
      <InvoiceForm mode="create" options={options} initial={initialFromPrefill("invoice", options, prefill)} canLinkDeals={canAny(ctx, ["deals.read.all", "deals.read.own"])} />
    </>
  );
}

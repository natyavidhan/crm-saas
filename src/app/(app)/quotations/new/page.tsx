import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { getDocumentPrefill, getEditorOptions } from "@/server/services/quotation.service";
import { PageHeader } from "@/components/shared/page-header";
import { initialFromPrefill } from "@/components/commerce/editor-initial";
import { QuotationForm } from "../quotation-form";

export const metadata: Metadata = { title: "New quotation" };

export default async function NewQuotationPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "quotations.manage")) notFound();
  const sp = await searchParams;
  const [options, prefill] = await Promise.all([getEditorOptions(ctx), getDocumentPrefill(ctx, { dealId: sp.dealId, contactId: sp.contactId, companyId: sp.companyId })]);
  return (
    <>
      <PageHeader
        title="New quotation"
        description={prefill.deal ? `Prefilled from the deal “${prefill.deal.title}” – review the line items and prices.` : "Quote prices with GST computed automatically from the place of supply."}
      />
      <QuotationForm mode="create" options={options} initial={initialFromPrefill("quotation", options, prefill)} canLinkDeals={canAny(ctx, ["deals.read.all", "deals.read.own"])} />
    </>
  );
}

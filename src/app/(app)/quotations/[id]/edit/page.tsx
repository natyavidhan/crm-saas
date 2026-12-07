import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { NotFoundError } from "@/server/errors";
import { getEditorOptions, getQuotation } from "@/server/services/quotation.service";
import { PageHeader } from "@/components/shared/page-header";
import { initialFromDocument } from "@/components/commerce/editor-initial";
import { QuotationForm } from "../../quotation-form";

export const metadata: Metadata = { title: "Edit quotation" };

export default async function EditQuotationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requirePageSession();
  if (!can(ctx, "quotations.manage")) notFound();
  let data;
  try {
    data = await getQuotation(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { quotation } = data;
  if (quotation.status !== "DRAFT" && quotation.status !== "SENT") redirect(`/quotations/${id}`);
  const options = await getEditorOptions(ctx, { includeTaxRateIds: quotation.items.flatMap((i) => (i.taxRateId ? [i.taxRateId] : [])) });
  return (
    <>
      <PageHeader title={`Edit quotation ${quotation.number}`} description={data.expired ? "This quotation has expired – extend “Valid until” to use it again." : "Changes are re-priced when you save."} />
      <QuotationForm mode="edit" quotationId={id} options={options} initial={initialFromDocument(quotation, quotation.validUntil)} canLinkDeals={canAny(ctx, ["deals.read.all", "deals.read.own"])} />
    </>
  );
}

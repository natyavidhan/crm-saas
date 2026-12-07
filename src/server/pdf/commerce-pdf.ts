import type { Ctx } from "@/server/context";
import { getInvoice } from "@/server/services/invoice.service";
import { getQuotation } from "@/server/services/quotation.service";
import { buildInvoiceModel, buildQuotationModel } from "./document-model";
import { renderDocumentPdf } from "./render-document";

function fileName(base: string) {
  return `${base.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")}.pdf`;
}

/** Invoice PDF (permission `invoices.read`, enforced by getInvoice). */
export async function renderInvoicePdf(ctx: Ctx, id: string) {
  const data = await getInvoice(ctx, id);
  const model = buildInvoiceModel({ invoice: data.invoice, supplier: data.supplier, complianceIssues: data.compliance.issues });
  const buffer = await renderDocumentPdf(model);
  const base = data.invoice.number ? `Invoice-${data.invoice.number}` : `Invoice-draft-${data.invoice.id.slice(-6)}`;
  return { buffer, fileName: fileName(base) };
}

/** Quotation PDF (permission `quotations.read`, enforced by getQuotation). */
export async function renderQuotationPdf(ctx: Ctx, id: string) {
  const data = await getQuotation(ctx, id);
  const model = buildQuotationModel({ quotation: data.quotation, supplier: data.supplier, expired: data.expired });
  const buffer = await renderDocumentPdf(model);
  return { buffer, fileName: fileName(`Quotation-${data.quotation.number}`) };
}

"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  acceptQuotation,
  createQuotation,
  deleteQuotation,
  getCustomerProfile,
  markQuotationSent,
  rejectQuotation,
  updateQuotation,
} from "@/server/services/quotation.service";
import { createInvoiceFromQuotation } from "@/server/services/invoice.service";

const refresh = (id?: string) => {
  revalidatePath("/quotations");
  if (id) revalidatePath(`/quotations/${id}`);
};

export async function createQuotationAction(input: unknown) {
  return withCtx(async (ctx) => {
    const q = await createQuotation(ctx, input);
    refresh();
    return { id: q.id, number: q.number };
  }, "Quotation created.");
}

export async function updateQuotationAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const q = await updateQuotation(ctx, String(id), input);
    refresh(q.id);
    return { id: q.id, number: q.number };
  }, "Quotation saved.");
}

export async function markQuotationSentAction(id: string) {
  return withCtx(async (ctx) => {
    await markQuotationSent(ctx, String(id));
    refresh(id);
    return null;
  }, "Marked as sent.");
}

export async function acceptQuotationAction(id: string) {
  return withCtx(async (ctx) => {
    await acceptQuotation(ctx, String(id));
    refresh(id);
    return null;
  }, "Quotation accepted.");
}

export async function rejectQuotationAction(id: string) {
  return withCtx(async (ctx) => {
    await rejectQuotation(ctx, String(id));
    refresh(id);
    return null;
  }, "Quotation marked as rejected.");
}

export async function deleteQuotationAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteQuotation(ctx, String(id));
    refresh();
    return null;
  }, "Quotation deleted.");
}

export async function convertQuotationAction(id: string) {
  return withCtx(async (ctx) => {
    const invoice = await createInvoiceFromQuotation(ctx, String(id));
    refresh(id);
    revalidatePath("/invoices");
    return { invoiceId: invoice.id };
  }, "Draft invoice created from the quotation.");
}

/** Billing details for a picked contact/company (prefills the document editor). */
export async function customerProfileAction(input: { contactId?: string | null; companyId?: string | null; suggestCompany?: boolean }) {
  return withCtx((ctx) =>
    getCustomerProfile(ctx, {
      contactId: input?.contactId ? String(input.contactId) : null,
      companyId: input?.companyId ? String(input.companyId) : null,
      suggestCompany: input?.suggestCompany !== false,
    }),
  );
}

"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  createInvoice,
  deleteInvoice,
  deletePayment,
  duplicateInvoice,
  issueInvoice,
  recordPayment,
  updateInvoice,
  voidInvoice,
} from "@/server/services/invoice.service";

const refresh = (id?: string) => {
  revalidatePath("/invoices");
  if (id) revalidatePath(`/invoices/${id}`);
};

export async function createInvoiceAction(input: unknown) {
  return withCtx(async (ctx) => {
    const inv = await createInvoice(ctx, input);
    refresh();
    return { id: inv.id };
  }, "Draft invoice created.");
}

export async function updateInvoiceAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const inv = await updateInvoice(ctx, String(id), input);
    refresh(inv.id);
    return { id: inv.id };
  }, "Draft saved.");
}

export async function deleteInvoiceAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteInvoice(ctx, String(id));
    refresh();
    revalidatePath("/quotations");
    return null;
  }, "Draft deleted.");
}

export async function duplicateInvoiceAction(id: string) {
  return withCtx(async (ctx) => {
    const inv = await duplicateInvoice(ctx, String(id));
    refresh();
    return { id: inv.id };
  }, "Copied into a new draft.");
}

export async function issueInvoiceAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const inv = await issueInvoice(ctx, String(id), input);
    refresh(inv.id);
    return { number: inv.number, isTaxInvoice: inv.isTaxInvoice };
  });
}

export async function voidInvoiceAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await voidInvoice(ctx, String(id), input);
    refresh(id);
    return null;
  }, "Invoice voided.");
}

export async function recordPaymentAction(invoiceId: string, input: unknown) {
  return withCtx(async (ctx) => {
    const p = await recordPayment(ctx, String(invoiceId), input);
    refresh(invoiceId);
    return { id: p.id };
  }, "Payment recorded.");
}

export async function deletePaymentAction(paymentId: string, invoiceId: string) {
  return withCtx(async (ctx) => {
    await deletePayment(ctx, String(paymentId));
    refresh(String(invoiceId));
    return null;
  }, "Payment deleted.");
}

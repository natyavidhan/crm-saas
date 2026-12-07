"use client";

import { DocumentEditor, type EditorInitial, type EditorOptions } from "@/components/commerce/document-editor";
import { createInvoiceAction, updateInvoiceAction } from "@/server/actions/invoice.actions";

export function InvoiceForm({
  mode,
  invoiceId,
  options,
  initial,
  canLinkDeals,
}: {
  mode: "create" | "edit";
  invoiceId?: string;
  options: EditorOptions;
  initial: EditorInitial;
  canLinkDeals: boolean;
}) {
  return (
    <DocumentEditor
      kind="invoice"
      mode={mode}
      options={options}
      initial={initial}
      canLinkDeals={canLinkDeals}
      cancelHref={invoiceId ? `/invoices/${invoiceId}` : "/invoices"}
      submitLabel={mode === "create" ? "Create draft" : "Save draft"}
      onSave={(payload) => (mode === "create" ? createInvoiceAction(payload) : updateInvoiceAction(invoiceId!, payload))}
    />
  );
}

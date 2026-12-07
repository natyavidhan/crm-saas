"use client";

import { DocumentEditor, type EditorInitial, type EditorOptions } from "@/components/commerce/document-editor";
import { createQuotationAction, updateQuotationAction } from "@/server/actions/quotation.actions";

export function QuotationForm({
  mode,
  quotationId,
  options,
  initial,
  canLinkDeals,
}: {
  mode: "create" | "edit";
  quotationId?: string;
  options: EditorOptions;
  initial: EditorInitial;
  canLinkDeals: boolean;
}) {
  return (
    <DocumentEditor
      kind="quotation"
      mode={mode}
      options={options}
      initial={initial}
      canLinkDeals={canLinkDeals}
      cancelHref={quotationId ? `/quotations/${quotationId}` : "/quotations"}
      submitLabel={mode === "create" ? "Create quotation" : "Save changes"}
      onSave={(payload) => (mode === "create" ? createQuotationAction(payload) : updateQuotationAction(quotationId!, payload))}
    />
  );
}

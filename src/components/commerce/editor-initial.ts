import type { EditorInitial, EditorLineValues, EditorOptions } from "./document-editor";
import { addDaysUtc, dateOnlyString, parseDateOnly } from "@/server/commerce/numbering";
import { decimalString } from "@/server/commerce/documents";
import { fullName } from "@/lib/utils-shared";

/** Server-side helpers that turn service data into the editor's serialisable initial state. */

type Prefill = {
  deal: { id: string; title: string; value: string } | null;
  contact: { id: string; label: string } | null;
  company: { id: string; label: string } | null;
  profile: { name: string | null; email: string | null; gstin: string | null; stateCode: string | null; address: string | null };
};

export function initialFromPrefill(kind: "quotation" | "invoice", options: EditorOptions, prefill: Prefill): EditorInitial {
  const today = parseDateOnly(options.today)!;
  const items: EditorLineValues[] =
    prefill.deal && Number(prefill.deal.value) > 0
      ? [
          {
            productId: null,
            description: prefill.deal.title,
            hsnSac: "",
            quantity: "1",
            unit: "",
            unitPrice: Number(prefill.deal.value).toFixed(2),
            discountPercent: "",
            taxRateId: options.defaultTaxRateId ?? "",
          },
        ]
      : [];
  return {
    contact: prefill.contact,
    company: prefill.company,
    deal: prefill.deal ? { id: prefill.deal.id, title: prefill.deal.title } : null,
    customerName: prefill.profile.name ?? "",
    customerEmail: prefill.profile.email ?? "",
    customerGstin: prefill.profile.gstin ?? "",
    customerStateCode: prefill.profile.stateCode ?? "",
    billingAddress: prefill.profile.address ?? "",
    issueDate: options.today,
    secondaryDate: kind === "quotation" ? dateOnlyString(addDaysUtc(today, options.validityDays)) : "",
    notes: "",
    terms: options.defaultTerms,
    items,
  };
}

type StoredDoc = {
  contact: { id: string; firstName: string; lastName: string | null } | null;
  company: { id: string; name: string } | null;
  deal: { id: string; title: string } | null;
  customerName: string;
  customerEmail: string | null;
  customerGstin: string | null;
  customerStateCode: string | null;
  billingAddress: string | null;
  issueDate: Date;
  notes: string | null;
  terms: string | null;
  items: {
    productId: string | null;
    description: string;
    hsnSac: string | null;
    quantity: unknown;
    unit: string | null;
    unitPrice: unknown;
    discountPercent: unknown;
    taxRateId: string | null;
  }[];
};

const trimZeros = (v: unknown) => {
  const s = decimalString(v);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
};

export function initialFromDocument(doc: StoredDoc, secondaryDate: Date | null): EditorInitial {
  return {
    contact: doc.contact ? { id: doc.contact.id, label: fullName(doc.contact.firstName, doc.contact.lastName) } : null,
    company: doc.company ? { id: doc.company.id, label: doc.company.name } : null,
    deal: doc.deal,
    customerName: doc.customerName,
    customerEmail: doc.customerEmail ?? "",
    customerGstin: doc.customerGstin ?? "",
    customerStateCode: doc.customerStateCode ?? "",
    billingAddress: doc.billingAddress ?? "",
    issueDate: dateOnlyString(doc.issueDate),
    secondaryDate: secondaryDate ? dateOnlyString(secondaryDate) : "",
    notes: doc.notes ?? "",
    terms: doc.terms ?? "",
    items: doc.items.map((i) => ({
      productId: i.productId,
      description: i.description,
      hsnSac: i.hsnSac ?? "",
      quantity: trimZeros(i.quantity),
      unit: i.unit ?? "",
      unitPrice: decimalString(i.unitPrice),
      discountPercent: Number(decimalString(i.discountPercent)) > 0 ? trimZeros(i.discountPercent) : "",
      taxRateId: i.taxRateId ?? "",
    })),
  };
}

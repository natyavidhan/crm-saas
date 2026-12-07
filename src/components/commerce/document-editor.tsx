"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { CircleAlertIcon, InfoIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { SectionCard } from "@/components/shared/section-card";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { RecordPicker } from "@/components/crm/record-picker";
import { useServerAction } from "@/hooks/use-server-action";
import type { ActionResult } from "@/server/actions/action";
import { customerProfileAction } from "@/server/actions/quotation.actions";
// Pure, isomorphic modules: the preview uses exactly the maths the server stores.
import { calculateLine, determineSupplyType, sumLines, type GstLineAmounts } from "@/server/commerce/gst";
import { amountInWords } from "@/server/commerce/amount-in-words";
import { INDIAN_STATES, stateName, validateGstin } from "@/lib/gst";
import { cn } from "@/lib/utils";
import { ProductPicker, type PickedProduct } from "./product-picker";
import { money, TotalsTable } from "./totals-table";

export interface EditorOptions {
  supplierStateCode: string | null;
  supplierStateName: string | null;
  taxRates: { id: string; name: string; rate: string; isGst: boolean; isActive: boolean }[];
  defaultTaxRateId: string | null;
  defaultTerms: string;
  invoiceDueDays: number;
  validityDays: number;
  today: string;
  currency: string;
}

export interface EditorLineValues {
  productId: string | null;
  description: string;
  hsnSac: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  discountPercent: string;
  /** "" = no tax rate chosen */
  taxRateId: string;
}

type Option = { id: string; label: string };

export interface EditorInitial {
  contact: Option | null;
  company: Option | null;
  deal: { id: string; title: string } | null;
  customerName: string;
  customerEmail: string;
  customerGstin: string;
  customerStateCode: string;
  billingAddress: string;
  issueDate: string;
  /** Valid until (quotation) or due date (invoice), yyyy-mm-dd or "". */
  secondaryDate: string;
  notes: string;
  terms: string;
  items: EditorLineValues[];
}

type EditorLine = EditorLineValues & { key: string };


function blankLine(options: EditorOptions): EditorLineValues {
  return { productId: null, description: "", hsnSac: "", quantity: "1", unit: "", unitPrice: "", discountPercent: "", taxRateId: options.defaultTaxRateId ?? "" };
}

export function DocumentEditor({
  kind,
  mode,
  options,
  initial,
  canLinkDeals,
  cancelHref,
  submitLabel,
  onSave,
}: {
  kind: "quotation" | "invoice";
  mode: "create" | "edit";
  options: EditorOptions;
  initial: EditorInitial;
  canLinkDeals: boolean;
  cancelHref: string;
  submitLabel: string;
  onSave: (payload: Record<string, unknown>) => Promise<ActionResult<{ id: string }>>;
}) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [contact, setContact] = useState<Option | null>(initial.contact);
  const [company, setCompany] = useState<Option | null>(initial.company);
  const [companyPickerKey, setCompanyPickerKey] = useState(0);
  const [deals, setDeals] = useState<{ id: string; title: string; status?: string }[]>(initial.deal ? [initial.deal] : []);
  const [dealId, setDealId] = useState(initial.deal?.id ?? "");
  const [billing, setBilling] = useState({
    name: initial.customerName,
    email: initial.customerEmail,
    gstin: initial.customerGstin,
    stateCode: initial.customerStateCode,
    address: initial.billingAddress,
  });
  const [issueDate, setIssueDate] = useState(initial.issueDate);
  const [secondaryDate, setSecondaryDate] = useState(initial.secondaryDate);
  const [notes, setNotes] = useState(initial.notes);
  const [terms, setTerms] = useState(initial.terms);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    (initial.items.length ? initial.items : [blankLine(options)]).map((item, i) => ({ ...item, key: `init-${i}` })),
  );
  const keySeq = useRef(0);
  const [loadingProfile, startProfile] = useTransition();
  const currency = options.currency;

  const rateById = useMemo(() => new Map(options.taxRates.map((r) => [r.id, r])), [options.taxRates]);
  const supply = determineSupplyType(options.supplierStateCode, billing.stateCode);
  const computed = lines.map((l): { amounts: GstLineAmounts | null; error: string | null } => {
    const rate = l.taxRateId ? rateById.get(l.taxRateId) : undefined;
    try {
      return {
        amounts: calculateLine(
          {
            quantity: l.quantity.trim() || "0",
            unitPrice: l.unitPrice.trim() || "0",
            discountPercent: l.discountPercent.trim() || "0",
            taxRate: rate?.rate ?? "0",
            isGst: rate?.isGst ?? true,
          },
          supply.supplyType,
        ),
        error: null,
      };
    } catch (error) {
      return { amounts: null, error: (error as Error).message };
    }
  });
  const totals = sumLines(computed.flatMap((c) => (c.amounts ? [c.amounts] : [])));
  const gstinCheck = billing.gstin.trim() ? validateGstin(billing.gstin) : null;

  function updateLine(key: string, patch: Partial<EditorLineValues>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function pickProduct(key: string, p: PickedProduct) {
    updateLine(key, {
      productId: p.id,
      description: p.description ? `${p.name}\n${p.description}` : p.name,
      hsnSac: p.hsnSac ?? "",
      unit: p.unit === "unit" ? "" : p.unit,
      unitPrice: p.unitPrice,
      taxRateId: p.taxRateId && rateById.has(p.taxRateId) ? p.taxRateId : (options.defaultTaxRateId ?? ""),
    });
  }

  function loadCustomer(next: { contact: Option | null; company: Option | null }, opts: { suggestCompany: boolean }) {
    if (!next.contact && !next.company) {
      setDeals((ds) => ds.filter((d) => d.id === dealId));
      return;
    }
    startProfile(async () => {
      const res = await customerProfileAction({ contactId: next.contact?.id ?? null, companyId: next.company?.id ?? null, suggestCompany: opts.suggestCompany });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const { profile, suggestedCompany, deals: found } = res.data;
      if (suggestedCompany && !next.company) {
        setCompany(suggestedCompany);
        setCompanyPickerKey((k) => k + 1);
      }
      setBilling({ name: profile.name ?? "", email: profile.email ?? "", gstin: profile.gstin ?? "", stateCode: profile.stateCode ?? "", address: profile.address ?? "" });
      setDeals((current) => {
        const keep = current.filter((d) => d.id === dealId);
        return [...keep, ...found.filter((d) => !keep.some((k) => k.id === d.id))];
      });
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      contactId: contact?.id ?? null,
      companyId: company?.id ?? null,
      dealId: dealId || null,
      customerName: billing.name,
      customerEmail: billing.email,
      customerGstin: billing.gstin,
      customerStateCode: billing.stateCode,
      billingAddress: billing.address,
      issueDate,
      [kind === "quotation" ? "validUntil" : "dueDate"]: secondaryDate || null,
      notes,
      terms,
      items: lines.map((l) => ({
        productId: l.productId,
        description: l.description,
        hsnSac: l.hsnSac,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
        taxRateId: l.taxRateId || null,
      })),
    };
    run(() => onSave(payload), {
      onSuccess: (data) => {
        router.push(`/${kind === "quotation" ? "quotations" : "invoices"}/${data.id}`);
        router.refresh();
      },
    });
  }

  const err = (key: string) => fieldErrors[key];
  const lineErrors = Object.entries(fieldErrors).filter(([k]) => k.startsWith("items"));
  const formError = fieldErrors._form?.[0] ?? (fieldErrors.items ? fieldErrors.items[0] : undefined);
  const supplierState = options.supplierStateName ? `${options.supplierStateName}` : null;
  const customerState = stateName(billing.stateCode);

  return (
    <form onSubmit={submit} noValidate className="grid gap-4 px-4 py-4 sm:px-6" aria-busy={pending}>
      <SectionCard
        title="Customer"
        description={kind === "quotation" ? "Pick a contact or company to prefill the billing details – you can edit them for this quotation." : "Pick a contact or company to prefill the billing details – you can edit them for this invoice."}
        actions={loadingProfile ? <Spinner className="size-4" aria-label="Loading customer details" /> : null}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label>Contact</Label>
            <RecordPicker
              kind="contact"
              name="contactId"
              initial={contact}
              onChange={(o) => {
                setContact(o);
                loadCustomer({ contact: o, company }, { suggestCompany: true });
              }}
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label>Company</Label>
            <RecordPicker
              key={companyPickerKey}
              kind="company"
              name="companyId"
              initial={company}
              onChange={(o) => {
                setCompany(o);
                loadCustomer({ contact, company: o }, { suggestCompany: false });
              }}
            />
          </div>
          {canLinkDeals ? (
            <div className="grid content-start gap-1.5 md:col-span-2">
              <Label htmlFor="dealId">Deal</Label>
              <NativeSelect id="dealId" value={dealId} onChange={(e) => setDealId(e.target.value)}>
                <option value="">No deal</option>
                {deals.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                    {d.status && d.status !== "OPEN" ? ` (${d.status.toLowerCase()})` : ""}
                  </option>
                ))}
              </NativeSelect>
              <FieldErrorText errors={err("dealId")} />
            </div>
          ) : null}
          <div className="grid content-start gap-1.5">
            <Label htmlFor="customerName">Bill to (name) *</Label>
            <Input id="customerName" value={billing.name} onChange={(e) => setBilling((b) => ({ ...b, name: e.target.value }))} aria-invalid={Boolean(err("customerName"))} autoComplete="off" />
            <FieldErrorText errors={err("customerName")} />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="customerEmail">Email</Label>
            <Input id="customerEmail" type="email" value={billing.email} onChange={(e) => setBilling((b) => ({ ...b, email: e.target.value }))} aria-invalid={Boolean(err("customerEmail"))} />
            <FieldErrorText errors={err("customerEmail")} />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="customerGstin">GSTIN</Label>
            <Input
              id="customerGstin"
              value={billing.gstin}
              maxLength={15}
              placeholder="Leave blank for unregistered / B2C customers"
              className="font-mono uppercase placeholder:font-sans placeholder:normal-case"
              onChange={(e) => setBilling((b) => ({ ...b, gstin: e.target.value.toUpperCase() }))}
              onBlur={() => {
                const check = billing.gstin.trim() ? validateGstin(billing.gstin) : null;
                if (check?.valid && !billing.stateCode) setBilling((b) => ({ ...b, stateCode: check.stateCode }));
              }}
              aria-invalid={Boolean(err("customerGstin")) || (gstinCheck ? !gstinCheck.valid : false)}
              aria-describedby="gstin-hint"
            />
            <p id="gstin-hint" className={cn("text-xs", gstinCheck && !gstinCheck.valid ? "text-destructive" : "text-muted-foreground")}>
              {gstinCheck ? (gstinCheck.valid ? `Valid format · state ${stateName(gstinCheck.stateCode) ?? gstinCheck.stateCode}` : gstinCheck.reason) : "Required on tax invoices for business (B2B) customers."}
            </p>
            <FieldErrorText errors={err("customerGstin")} />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="customerStateCode">Place of supply (state)</Label>
            <NativeSelect id="customerStateCode" value={billing.stateCode} onChange={(e) => setBilling((b) => ({ ...b, stateCode: e.target.value }))} aria-describedby="pos-hint">
              <option value="">Not set</option>
              {INDIAN_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} – {s.name}
                </option>
              ))}
            </NativeSelect>
            <p id="pos-hint" className={cn("text-xs", supply.placeOfSupplyKnown ? "text-muted-foreground" : "text-warning")}>
              {supply.placeOfSupplyKnown
                ? supply.supplyType === "INTRA_STATE"
                  ? `Intra-state supply within ${supplierState}: CGST + SGST.`
                  : `Inter-state supply (${supplierState} → ${customerState}): IGST.`
                : !options.supplierStateCode
                  ? "Your organisation's state is not set (Settings → Organisation) – tax is computed as CGST + SGST."
                  : "Choose the customer's state – until then tax is computed as CGST + SGST."}
            </p>
            <FieldErrorText errors={err("customerStateCode")} />
          </div>
          <div className="grid content-start gap-1.5 md:col-span-2">
            <Label htmlFor="billingAddress">Billing address</Label>
            <Textarea id="billingAddress" rows={3} value={billing.address} onChange={(e) => setBilling((b) => ({ ...b, address: e.target.value }))} aria-invalid={Boolean(err("billingAddress"))} />
            <FieldErrorText errors={err("billingAddress")} />
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={kind === "quotation" ? "Quotation details" : "Invoice details"}
        description={
          kind === "quotation"
            ? mode === "create"
              ? "A quotation number is assigned when you save."
              : undefined
            : "The invoice number is assigned when you issue the invoice – drafts never use up a number."
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="grid content-start gap-1.5">
            <Label htmlFor="issueDate">{kind === "quotation" ? "Quotation date" : "Invoice date"}</Label>
            <Input id="issueDate" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} aria-invalid={Boolean(err("issueDate"))} />
            <FieldErrorText errors={err("issueDate")} />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="secondaryDate">{kind === "quotation" ? "Valid until" : "Due date"}</Label>
            <Input
              id="secondaryDate"
              type="date"
              value={secondaryDate}
              min={issueDate || undefined}
              onChange={(e) => setSecondaryDate(e.target.value)}
              aria-invalid={Boolean(err(kind === "quotation" ? "validUntil" : "dueDate"))}
              aria-describedby="secondary-hint"
            />
            <p id="secondary-hint" className="text-xs text-muted-foreground">
              {kind === "quotation" ? `Default: ${options.validityDays} days after the quotation date.` : `Blank = invoice date + ${options.invoiceDueDays} days when issued.`}
            </p>
            <FieldErrorText errors={err(kind === "quotation" ? "validUntil" : "dueDate")} />
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Line items" description="Pick catalogue products or type free-text lines. Amounts update as you type.">
        <div className="hidden gap-2 px-1 pb-2 text-xs font-medium text-muted-foreground xl:grid xl:grid-cols-[minmax(0,1fr)_88px_80px_72px_112px_68px_136px_116px_32px]" aria-hidden>
          <span>Description *</span>
          <span>HSN/SAC</span>
          <span className="text-right">Qty</span>
          <span>Unit</span>
          <span className="text-right">Rate (₹)</span>
          <span className="text-right">Disc. %</span>
          <span>Tax</span>
          <span className="text-right">Amount</span>
          <span />
        </div>
        <ol className="grid gap-3">
          {lines.map((line, i) => {
            const c = computed[i]!;
            const id = (f: string) => `line-${i}-${f}`;
            const lineErr = (f: string) => fieldErrors[`items.${i}.${f}`];
            const rate = line.taxRateId ? rateById.get(line.taxRateId) : undefined;
            return (
              <li key={line.key} className="rounded-lg border p-3 xl:rounded-none xl:border-0 xl:border-t xl:px-1 xl:pt-2 xl:pb-0 xl:first:border-t-0 xl:first:pt-0">
                <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">Line {i + 1}</span>
                  <div className="flex items-center gap-1">
                    {line.productId ? (
                      <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        Catalogue item
                        <button type="button" className="hover:text-foreground" aria-label={`Unlink catalogue product from line ${i + 1}`} onClick={() => updateLine(line.key, { productId: null })}>
                          <XIcon className="size-3" />
                        </button>
                      </span>
                    ) : null}
                    <ProductPicker lineNumber={i + 1} onPick={(p) => pickProduct(line.key, p)} label={line.productId ? "Change product" : "Pick product"} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-6 xl:grid-cols-[minmax(0,1fr)_88px_80px_72px_112px_68px_136px_116px_32px] xl:items-start">
                  <div className="col-span-2 grid content-start gap-1 sm:col-span-6 xl:col-span-1">
                    <Label htmlFor={id("description")} className="text-xs xl:sr-only">
                      Line {i + 1} description *
                    </Label>
                    <Textarea
                      id={id("description")}
                      rows={line.description.includes("\n") ? 2 : 1}
                      className="min-h-8 resize-y py-1.5"
                      value={line.description}
                      placeholder="Product or service description"
                      onChange={(e) => updateLine(line.key, { description: e.target.value })}
                      aria-invalid={Boolean(lineErr("description"))}
                    />
                    <FieldErrorText errors={lineErr("description")} />
                  </div>
                  <Field label="HSN/SAC" htmlFor={id("hsn")} errors={lineErr("hsnSac")}>
                    <Input id={id("hsn")} inputMode="numeric" maxLength={8} value={line.hsnSac} onChange={(e) => updateLine(line.key, { hsnSac: e.target.value.replace(/\D/g, "") })} aria-invalid={Boolean(lineErr("hsnSac"))} />
                  </Field>
                  <Field label="Qty" htmlFor={id("qty")} errors={lineErr("quantity")}>
                    <Input id={id("qty")} inputMode="decimal" className="text-right tabular" value={line.quantity} onChange={(e) => updateLine(line.key, { quantity: e.target.value })} aria-invalid={Boolean(lineErr("quantity"))} />
                  </Field>
                  <Field label="Unit" htmlFor={id("unit")} errors={lineErr("unit")}>
                    <Input id={id("unit")} list="commerce-units" placeholder="pcs" value={line.unit} maxLength={20} onChange={(e) => updateLine(line.key, { unit: e.target.value })} />
                  </Field>
                  <Field label="Rate (₹)" htmlFor={id("rate")} errors={lineErr("unitPrice")}>
                    <Input id={id("rate")} inputMode="decimal" className="text-right tabular" value={line.unitPrice} placeholder="0.00" onChange={(e) => updateLine(line.key, { unitPrice: e.target.value })} aria-invalid={Boolean(lineErr("unitPrice"))} />
                  </Field>
                  <Field label="Disc. %" htmlFor={id("disc")} errors={lineErr("discountPercent")}>
                    <Input id={id("disc")} inputMode="decimal" className="text-right tabular" value={line.discountPercent} placeholder="0" onChange={(e) => updateLine(line.key, { discountPercent: e.target.value })} aria-invalid={Boolean(lineErr("discountPercent"))} />
                  </Field>
                  <Field label="Tax" htmlFor={id("tax")} errors={lineErr("taxRateId")}>
                    <NativeSelect id={id("tax")} value={line.taxRateId} onChange={(e) => updateLine(line.key, { taxRateId: e.target.value })}>
                      <option value="">No tax rate</option>
                      {options.taxRates.map((r) => (
                        <option key={r.id} value={r.id} disabled={!r.isActive && r.id !== line.taxRateId}>
                          {r.name}
                          {r.isActive ? "" : " (inactive)"}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                  <div className="col-span-1 grid content-start gap-1 text-right sm:col-span-5 xl:col-span-1">
                    <span className="text-xs text-muted-foreground xl:sr-only">Amount</span>
                    <span className="pt-1.5 text-sm font-medium tabular" aria-live="polite">
                      {c.amounts ? money(c.amounts.total, currency) : "—"}
                    </span>
                    {c.amounts && c.amounts.tax > 0 ? (
                      <span className="text-[11px] text-muted-foreground tabular">
                        incl. {money(c.amounts.tax, currency)} {rate?.isGst === false ? "tax" : supply.supplyType === "INTER_STATE" ? "IGST" : "CGST+SGST"}
                      </span>
                    ) : null}
                    {c.error ? (
                      <span className="flex items-center justify-end gap-1 text-[11px] text-destructive">
                        <CircleAlertIcon className="size-3" />
                        {c.error}
                      </span>
                    ) : null}
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((l) => l.key !== line.key))}>
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        <datalist id="commerce-units">
          {["pcs", "nos", "hrs", "days", "months", "year", "kg", "ltr", "m", "sq.ft", "set", "box", "licence", "user"].map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { ...blankLine(options), key: `new-${++keySeq.current}` }])}>
            <PlusIcon />
            Add line
          </Button>
          {lineErrors.length ? <p className="text-xs text-destructive">Some lines need attention – see the highlighted fields.</p> : null}
        </div>
      </SectionCard>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <SectionCard title="Notes & terms">
          <div className="grid gap-4">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="notes">Notes (shown on the document)</Label>
              <Textarea id="notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="terms">Terms & conditions</Label>
              <Textarea id="terms" rows={4} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={options.defaultTerms || undefined} />
            </div>
          </div>
        </SectionCard>
        <SectionCard title="Summary">
          <TotalsTable
            currency={currency}
            supplyType={supply.supplyType}
            totals={{
              subtotal: totals.subtotal,
              discountTotal: totals.discountTotal,
              taxableAmount: totals.taxableAmount,
              cgstTotal: totals.cgstTotal,
              sgstTotal: totals.sgstTotal,
              igstTotal: totals.igstTotal,
              otherTaxTotal: totals.otherTaxTotal,
              total: totals.total,
            }}
          />
          <p className="mt-3 text-xs text-muted-foreground">{amountInWords(totals.total)}</p>
        </SectionCard>
      </div>

      {formError ? <FormMessage>{formError}</FormMessage> : null}
      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <p className="mr-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
          <InfoIcon className="size-3.5" />
          Total {money(totals.total, currency)} · {lines.length} line{lines.length === 1 ? "" : "s"}
        </p>
        <Button asChild variant="outline">
          <Link href={cancelHref}>Cancel</Link>
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : null}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function Field({ label, htmlFor, errors, children }: { label: string; htmlFor: string; errors?: string[]; children: React.ReactNode }) {
  return (
    <div className="grid content-start gap-1">
      <Label htmlFor={htmlFor} className="text-xs xl:sr-only">
        {label}
      </Label>
      {children}
      <FieldErrorText errors={errors} />
    </div>
  );
}

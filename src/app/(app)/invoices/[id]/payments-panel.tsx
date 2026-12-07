"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PlusIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Panel } from "@/components/crm/detail";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText } from "@/components/shared/form-message";
import { PAYMENT_METHOD_LABELS } from "@/components/commerce/status-badges";
import { money } from "@/components/commerce/totals-table";
import { useServerAction } from "@/hooks/use-server-action";
import { deletePaymentAction, recordPaymentAction } from "@/server/actions/invoice.actions";
import { formatDate } from "@/lib/format";

export interface PaymentRow {
  id: string;
  amount: number;
  method: string;
  reference: string | null;
  notes: string | null;
  paidAt: string;
  recordedBy: string | null;
}

export function PaymentsPanel({
  invoiceId,
  number,
  status,
  currency,
  total,
  amountPaid,
  balanceDue,
  payments,
  today,
  canRecord,
  canDelete,
}: {
  invoiceId: string;
  number: string | null;
  status: string;
  currency: string;
  total: number;
  amountPaid: number;
  balanceDue: number;
  payments: PaymentRow[];
  today: string;
  canRecord: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const { pending, run, fieldErrors, setFieldErrors } = useServerAction();
  const [open, setOpen] = useState(false);
  const blank = { amount: (balanceDue / 100).toFixed(2), method: "BANK_TRANSFER", paidAt: today, reference: "", notes: "" };
  const [form, setForm] = useState(blank);
  const payable = status === "ISSUED" || status === "PARTIALLY_PAID";

  return (
    <Panel
      title="Payments"
      actions={
        canRecord && payable ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setForm(blank);
              setFieldErrors({});
              setOpen(true);
            }}
          >
            <PlusIcon />
            Record payment
          </Button>
        ) : null
      }
    >
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Total</dt>
          <dd className="font-medium tabular">{money(total, currency)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Received</dt>
          <dd className="font-medium text-success tabular">{money(amountPaid, currency)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Balance</dt>
          <dd className="font-medium tabular">{status === "DRAFT" || status === "VOID" ? "—" : money(balanceDue, currency)}</dd>
        </div>
      </dl>
      {payments.length ? (
        <ul className="mt-3 divide-y border-t">
          {payments.map((p) => (
            <li key={p.id} className="flex items-start gap-2 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium tabular">{money(p.amount, currency)}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(p.paidAt)} · {PAYMENT_METHOD_LABELS[p.method] ?? p.method}
                  {p.reference ? ` · Ref ${p.reference}` : ""}
                </p>
                {p.notes ? <p className="text-xs text-muted-foreground">{p.notes}</p> : null}
                {p.recordedBy ? <p className="text-xs text-muted-foreground">Recorded by {p.recordedBy}</p> : null}
              </div>
              {canDelete ? (
                <ConfirmButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Delete payment of ${money(p.amount, currency)}`}
                  title="Delete this payment?"
                  description={`The ${money(p.amount, currency)} payment is removed from ${number ?? "this invoice"} and the balance due goes back up. The deletion is recorded in the audit log.`}
                  confirmLabel="Delete payment"
                  destructive
                  onConfirm={() => run(() => deletePaymentAction(p.id, invoiceId), { onSuccess: () => router.refresh() })}
                >
                  <TrashIcon />
                </ConfirmButton>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">{status === "DRAFT" ? "Payments can be recorded once the invoice is issued." : status === "VOID" ? "This invoice is void." : "No payments recorded yet."}</p>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Record payment</DialogTitle>
            <DialogDescription>
              {number} · balance due {money(balanceDue, currency)}
            </DialogDescription>
          </DialogHeader>
          <form
            id="payment-form"
            className="grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              run(() => recordPaymentAction(invoiceId, { ...form, reference: form.reference || null, notes: form.notes || null }), {
                onSuccess: () => {
                  setOpen(false);
                  router.refresh();
                },
              });
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="pay-amount">Amount (₹) *</Label>
                <Input id="pay-amount" inputMode="decimal" className="tabular" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} aria-invalid={Boolean(fieldErrors.amount)} autoFocus />
                <FieldErrorText errors={fieldErrors.amount} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="pay-date">Payment date *</Label>
                <Input id="pay-date" type="date" max={today} value={form.paidAt} onChange={(e) => setForm((f) => ({ ...f, paidAt: e.target.value }))} aria-invalid={Boolean(fieldErrors.paidAt)} />
                <FieldErrorText errors={fieldErrors.paidAt} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="pay-method">Method *</Label>
                <NativeSelect id="pay-method" value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
                  {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </NativeSelect>
                <FieldErrorText errors={fieldErrors.method} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="pay-ref">Reference</Label>
                <Input id="pay-ref" value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} placeholder="UTR / cheque no." maxLength={120} />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pay-notes">Notes</Label>
              <Textarea id="pay-notes" rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="payment-form" disabled={pending}>
              {pending ? <Spinner /> : null}
              Record payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

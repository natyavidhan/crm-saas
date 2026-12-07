"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PencilIcon, PlusIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteTaxRateAction, saveTaxRateAction } from "@/server/actions/product.actions";

export interface TaxRateRow {
  id: string;
  name: string;
  rate: string;
  isGst: boolean;
  isDefault: boolean;
  isActive: boolean;
  usage: number;
}

export function TaxRatesManager({ rates }: { rates: TaxRateRow[] }) {
  const router = useRouter();
  const { run } = useServerAction();
  return (
    <SectionCard
      title="Tax rates"
      description="GST rates are split into CGST + SGST within your state and charged as IGST across states. Non-GST rates (e.g. a cess) are shown as other taxes. Changing a rate never alters existing documents."
      actions={<TaxRateDialog />}
    >
      <div className="-mx-4 -my-4 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Name</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">In use</TableHead>
              <TableHead className="pr-4 text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rates.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="pl-4 font-medium">
                  {r.name}
                  {r.isDefault ? <Badge className="ml-2 rounded-md bg-brand/12 text-brand">Default</Badge> : null}
                </TableCell>
                <TableCell className="text-right tabular">{Number(r.rate)}%</TableCell>
                <TableCell className="text-sm">{r.isGst ? "GST" : "Other tax"}</TableCell>
                <TableCell className="text-sm">{r.isActive ? "Active" : <span className="text-muted-foreground">Inactive</span>}</TableCell>
                <TableCell className="text-right text-sm text-muted-foreground tabular">{r.usage}</TableCell>
                <TableCell className="pr-4 text-right">
                  <div className="flex justify-end gap-1">
                    <TaxRateDialog rate={r} />
                    <ConfirmButton
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete ${r.name}`}
                      title={`Delete “${r.name}”?`}
                      description={r.usage ? "This rate is used by products or document lines – deactivate it instead." : "This rate is not used anywhere."}
                      confirmLabel="Delete"
                      destructive
                      disabled={r.isDefault}
                      onConfirm={() => run(() => deleteTaxRateAction(r.id), { onSuccess: () => router.refresh() })}
                    >
                      <TrashIcon />
                    </ConfirmButton>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </SectionCard>
  );
}

function TaxRateDialog({ rate }: { rate?: TaxRateRow }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState({ name: rate?.name ?? "", rate: rate ? String(Number(rate.rate)) : "", isGst: rate?.isGst ?? true, isDefault: rate?.isDefault ?? false, isActive: rate?.isActive ?? true });
  const { pending, run, fieldErrors, setFieldErrors } = useServerAction();
  const prefix = rate ? `tax-${rate.id}` : "tax-new";
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setFieldErrors({});
          setValues({ name: rate?.name ?? "", rate: rate ? String(Number(rate.rate)) : "", isGst: rate?.isGst ?? true, isDefault: rate?.isDefault ?? false, isActive: rate?.isActive ?? true });
        }
      }}
    >
      <DialogTrigger asChild>
        {rate ? (
          <Button size="icon-sm" variant="ghost" aria-label={`Edit ${rate.name}`}>
            <PencilIcon />
          </Button>
        ) : (
          <Button size="sm" variant="outline">
            <PlusIcon />
            Add tax rate
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{rate ? `Edit ${rate.name}` : "New tax rate"}</DialogTitle>
          <DialogDescription>{rate?.usage ? "Existing quotations and invoices keep the rate they were created with." : "Rates apply to new quotation and invoice lines."}</DialogDescription>
        </DialogHeader>
        <form
          id={`${prefix}-form`}
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveTaxRateAction(rate?.id ?? null, values), {
              onSuccess: () => {
                setOpen(false);
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={`${prefix}-name`}>Name *</Label>
            <Input id={`${prefix}-name`} value={values.name} onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))} placeholder="GST 18%" aria-invalid={Boolean(fieldErrors.name)} />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${prefix}-rate`}>Rate (%) *</Label>
            <Input id={`${prefix}-rate`} inputMode="decimal" value={values.rate} onChange={(e) => setValues((v) => ({ ...v, rate: e.target.value }))} className="tabular" aria-invalid={Boolean(fieldErrors.rate)} />
            <FieldErrorText errors={fieldErrors.rate} />
          </div>
          <div className="flex items-center gap-2">
            <Switch id={`${prefix}-gst`} checked={values.isGst} onCheckedChange={(c) => setValues((v) => ({ ...v, isGst: c }))} />
            <Label htmlFor={`${prefix}-gst`}>GST rate (split into CGST + SGST / IGST)</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id={`${prefix}-active`} checked={values.isActive} onCheckedChange={(c) => setValues((v) => ({ ...v, isActive: c, isDefault: c ? v.isDefault : false }))} />
            <Label htmlFor={`${prefix}-active`}>Active</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id={`${prefix}-default`} checked={values.isDefault} disabled={!values.isActive} onCheckedChange={(c) => setValues((v) => ({ ...v, isDefault: c }))} />
            <Label htmlFor={`${prefix}-default`}>Default for new products and lines</Label>
          </div>
          <FieldErrorText errors={fieldErrors.isDefault} />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form={`${prefix}-form`} disabled={pending}>
            {pending ? <Spinner /> : null}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PencilIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { createProductAction, updateProductAction } from "@/server/actions/product.actions";

export interface ProductFormValues {
  id: string;
  name: string;
  sku: string;
  categoryId: string | null;
  description: string | null;
  unitPrice: string;
  unit: string;
  hsnSac: string | null;
  taxRateId: string | null;
  isActive: boolean;
}

export interface ProductFormOptions {
  categories: { id: string; name: string }[];
  taxRates: { id: string; name: string; isDefault: boolean; isActive: boolean }[];
}

const UNITS = ["unit", "pcs", "nos", "hrs", "days", "months", "year", "kg", "ltr", "m", "sq.ft", "set", "box", "licence", "user"];

export function ProductFormDialog({ mode, product, options }: { mode: "create" | "edit"; product?: ProductFormValues; options: ProductFormOptions }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(product?.isActive ?? true);
  const { pending, run, fieldErrors, setFieldErrors } = useServerAction();
  const defaultTax = options.taxRates.find((t) => t.isDefault)?.id ?? "";
  const formId = mode === "create" ? "product-form-new" : `product-form-${product!.id}`;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setFieldErrors({});
      }}
    >
      <DialogTrigger asChild>
        {mode === "create" ? (
          <Button size="sm">
            <PlusIcon />
            New product
          </Button>
        ) : (
          <Button size="icon-sm" variant="ghost" aria-label={`Edit ${product!.name}`}>
            <PencilIcon />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "New product" : `Edit ${product!.name}`}</DialogTitle>
          <DialogDescription>Prices are per unit and exclude GST. The tax rate is suggested when the product is added to a quotation or invoice.</DialogDescription>
        </DialogHeader>
        <form
          id={formId}
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const s = (k: string) => String(fd.get(k) ?? "");
            const payload = {
              name: s("name"),
              sku: s("sku"),
              categoryId: s("categoryId") || null,
              unitPrice: s("unitPrice"),
              unit: s("unit"),
              hsnSac: s("hsnSac") || null,
              taxRateId: s("taxRateId") || null,
              description: s("description") || null,
              isActive: active,
            };
            run(() => (mode === "create" ? createProductAction(payload) : updateProductAction(product!.id, payload)), {
              onSuccess: () => {
                setOpen(false);
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${formId}-name`}>Name *</Label>
              <Input id={`${formId}-name`} name="name" defaultValue={product?.name} required autoFocus aria-invalid={Boolean(fieldErrors.name)} />
              <FieldErrorText errors={fieldErrors.name} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-sku`}>SKU *</Label>
              <Input id={`${formId}-sku`} name="sku" defaultValue={product?.sku} required className="font-mono" aria-invalid={Boolean(fieldErrors.sku)} />
              <FieldErrorText errors={fieldErrors.sku} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-category`}>Category</Label>
              <NativeSelect id={`${formId}-category`} name="categoryId" defaultValue={product?.categoryId ?? ""}>
                <option value="">Uncategorised</option>
                {options.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-price`}>Unit price (₹, excl. GST) *</Label>
              <Input id={`${formId}-price`} name="unitPrice" inputMode="decimal" defaultValue={product?.unitPrice ?? ""} className="tabular" aria-invalid={Boolean(fieldErrors.unitPrice)} />
              <FieldErrorText errors={fieldErrors.unitPrice} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-unit`}>Unit</Label>
              <Input id={`${formId}-unit`} name="unit" list={`${formId}-units`} defaultValue={product?.unit ?? "pcs"} maxLength={20} />
              <datalist id={`${formId}-units`}>
                {UNITS.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-hsn`}>HSN/SAC code</Label>
              <Input id={`${formId}-hsn`} name="hsnSac" inputMode="numeric" maxLength={8} defaultValue={product?.hsnSac ?? ""} placeholder="4, 6 or 8 digits" className="font-mono" aria-invalid={Boolean(fieldErrors.hsnSac)} />
              <FieldErrorText errors={fieldErrors.hsnSac} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-tax`}>Default tax rate</Label>
              <NativeSelect id={`${formId}-tax`} name="taxRateId" defaultValue={product ? (product.taxRateId ?? "") : defaultTax}>
                <option value="">No tax rate</option>
                {options.taxRates
                  .filter((t) => t.isActive || t.id === product?.taxRateId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </NativeSelect>
              <FieldErrorText errors={fieldErrors.taxRateId} />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${formId}-description`}>Description</Label>
              <Textarea id={`${formId}-description`} name="description" rows={3} defaultValue={product?.description ?? ""} placeholder="Shown under the product name on quotations and invoices" />
            </div>
            <div className="flex items-center gap-2 sm:col-span-2">
              <Switch id={`${formId}-active`} checked={active} onCheckedChange={setActive} />
              <Label htmlFor={`${formId}-active`}>Active (available in the line-item picker)</Label>
            </div>
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            {pending ? <Spinner /> : null}
            {mode === "create" ? "Create product" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

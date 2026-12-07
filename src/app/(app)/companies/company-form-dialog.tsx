"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { PencilIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { CustomFieldInputs, collectCustomFields, type CustomFieldDef } from "@/components/crm/custom-fields";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { createCompanyAction, updateCompanyAction } from "@/server/actions/contact.actions";
import { INDIAN_STATES } from "@/lib/gst";

export type CompanyFormValues = Record<string, string | null> & { id: string; name: string; customFields?: never };

const TEXT_FIELDS: [string, string, string?][] = [
  ["domain", "Domain"],
  ["website", "Website"],
  ["email", "Email", "email"],
  ["phone", "Phone", "tel"],
  ["industry", "Industry"],
  ["size", "Company size"],
  ["annualRevenue", "Annual revenue (₹)", "number"],
  ["addressLine1", "Address line 1"],
  ["addressLine2", "Address line 2"],
  ["city", "City"],
  ["state", "State"],
  ["country", "Country"],
  ["postalCode", "PIN code"],
];

export function CompanyFormDialog({
  mode,
  company,
  custom,
  users,
  customFields,
}: {
  mode: "create" | "edit";
  company?: Record<string, string | null> & { id: string };
  custom?: Record<string, unknown>;
  users: { id: string; name: string }[];
  customFields: CustomFieldDef[];
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [open, setOpen] = useState(mode === "create" && search.get("new") === "1");
  const { pending, run, fieldErrors } = useServerAction();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o && search.get("new")) router.replace("/companies");
      }}
    >
      <DialogTrigger asChild>
        {mode === "create" ? (
          <Button size="sm">
            <PlusIcon />
            New company
          </Button>
        ) : (
          <Button size="sm" variant="outline">
            <PencilIcon />
            Edit
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "New company" : "Edit company"}</DialogTitle>
          <DialogDescription>Companies group multiple contacts, deals and invoices for B2B customers.</DialogDescription>
        </DialogHeader>
        <form
          id="company-form"
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const payload: Record<string, unknown> = { customFields: collectCustomFields(fd, customFields) };
            for (const k of ["name", "ownerId", "lifecycleStage", "stateCode", "gstin", "description", ...TEXT_FIELDS.map((f) => f[0])]) {
              const v = fd.get(k);
              payload[k] = v === null || v === "" ? null : String(v);
            }
            run(() => (mode === "create" ? createCompanyAction(payload) : updateCompanyAction(company!.id, payload)), {
              onSuccess: (res) => {
                setOpen(false);
                if (res && typeof res === "object" && "id" in res) {
                  toast.success("Company created", { action: { label: "Open", onClick: () => router.push(`/companies/${(res as { id: string }).id}`) } });
                }
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="name">Company name *</Label>
            <Input id="name" name="name" defaultValue={company?.name ?? ""} required autoFocus />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {TEXT_FIELDS.map(([key, label, type]) => (
              <div key={key} className="grid gap-1.5">
                <Label htmlFor={key}>{label}</Label>
                <Input id={key} name={key} type={type ?? "text"} defaultValue={company?.[key] ?? (key === "country" ? "India" : "")} />
                <FieldErrorText errors={fieldErrors[key]} />
              </div>
            ))}
            <div className="grid gap-1.5">
              <Label htmlFor="gstin">GSTIN</Label>
              <Input id="gstin" name="gstin" defaultValue={company?.gstin ?? ""} maxLength={15} className="font-mono uppercase" />
              <FieldErrorText errors={fieldErrors.gstin} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="stateCode">GST state</Label>
              <NativeSelect id="stateCode" name="stateCode" defaultValue={company?.stateCode ?? ""}>
                <option value="">Derive from GSTIN</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ownerId">Relationship manager</Label>
              <UserSelect id="ownerId" name="ownerId" users={users} defaultValue={company?.ownerId ?? ""} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="lifecycleStage">Lifecycle</Label>
              <NativeSelect id="lifecycleStage" name="lifecycleStage" defaultValue={company?.lifecycleStage ?? "PROSPECT"}>
                <option value="PROSPECT">Prospect</option>
                <option value="CUSTOMER">Customer</option>
                <option value="CHURNED">Churned</option>
              </NativeSelect>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="description">Description</Label>
            <Textarea id="description" name="description" rows={3} defaultValue={company?.description ?? ""} />
          </div>
          <CustomFieldInputs defs={customFields} values={custom} errors={fieldErrors} />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="company-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            {mode === "create" ? "Create company" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

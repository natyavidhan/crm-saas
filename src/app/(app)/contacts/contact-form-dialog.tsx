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
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { CustomFieldInputs, collectCustomFields, type CustomFieldDef } from "@/components/crm/custom-fields";
import { TagPicker, type TagOption } from "@/components/crm/tag-picker";
import { RecordPicker } from "@/components/crm/record-picker";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { createContactAction, updateContactAction } from "@/server/actions/contact.actions";
import { INDIAN_STATES } from "@/lib/gst";

export interface ContactFormValues {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  company: { id: string; label: string } | null;
  ownerId: string | null;
  lifecycleStage: string;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
  stateCode: string | null;
  gstin: string | null;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
  description: string | null;
  customFields: Record<string, unknown>;
  tagIds: string[];
}

function F({ id, label, errors, children, className }: { id: string; label: string; errors?: string[]; children: React.ReactNode; className?: string }) {
  return (
    <div className={`grid gap-1.5 ${className ?? ""}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      <FieldErrorText errors={errors} />
    </div>
  );
}

export function ContactFormDialog({
  mode,
  contact,
  users,
  tags,
  customFields,
  defaultCompany,
}: {
  mode: "create" | "edit";
  contact?: ContactFormValues;
  users: { id: string; name: string }[];
  tags: TagOption[];
  customFields: CustomFieldDef[];
  defaultCompany?: { id: string; label: string };
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [open, setOpen] = useState(mode === "create" && search.get("new") === "1" && !defaultCompany);
  const [tagIds, setTagIds] = useState(contact?.tagIds ?? []);
  const { pending, run, fieldErrors } = useServerAction();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const s = (k: string) => {
      const v = fd.get(k);
      return v === null || v === "" ? null : String(v);
    };
    const payload = {
      firstName: s("firstName") ?? "",
      lastName: s("lastName"),
      email: s("email"),
      phone: s("phone"),
      jobTitle: s("jobTitle"),
      companyId: s("companyId"),
      ownerId: s("ownerId"),
      lifecycleStage: s("lifecycleStage") ?? "PROSPECT",
      addressLine1: s("addressLine1"),
      addressLine2: s("addressLine2"),
      city: s("city"),
      state: s("state"),
      country: s("country"),
      postalCode: s("postalCode"),
      stateCode: s("stateCode"),
      gstin: s("gstin"),
      emailOptIn: fd.get("emailOptIn") === "on",
      whatsappOptIn: fd.get("whatsappOptIn") === "on",
      description: s("description"),
      customFields: collectCustomFields(fd, customFields),
      tagIds,
    };
    run(() => (mode === "create" ? createContactAction(payload) : updateContactAction(contact!.id, payload)), {
      onSuccess: (res) => {
        setOpen(false);
        if (mode === "create" && res && typeof res === "object" && "id" in res) {
          toast.success("Contact created", { action: { label: "Open", onClick: () => router.push(`/contacts/${(res as { id: string }).id}`) } });
        }
        router.refresh();
      },
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o && search.get("new")) router.replace("/contacts");
      }}
    >
      <DialogTrigger asChild>
        {mode === "create" ? (
          <Button size="sm">
            <PlusIcon />
            New contact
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
          <DialogTitle>{mode === "create" ? "New contact" : "Edit contact"}</DialogTitle>
          <DialogDescription>Link a company for B2B customers; leave it empty for individual (B2C) customers.</DialogDescription>
        </DialogHeader>
        <form id="contact-form" onSubmit={onSubmit} className="grid gap-5" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <F id="firstName" label="First name *" errors={fieldErrors.firstName}>
              <Input id="firstName" name="firstName" defaultValue={contact?.firstName} required autoFocus />
            </F>
            <F id="lastName" label="Last name">
              <Input id="lastName" name="lastName" defaultValue={contact?.lastName ?? ""} />
            </F>
            <F id="email" label="Email" errors={fieldErrors.email}>
              <Input id="email" name="email" type="email" defaultValue={contact?.email ?? ""} />
            </F>
            <F id="phone" label="Phone / WhatsApp" errors={fieldErrors.phone}>
              <Input id="phone" name="phone" type="tel" defaultValue={contact?.phone ?? ""} />
            </F>
            <F id="company" label="Company">
              <RecordPicker kind="company" name="companyId" initial={contact?.company ?? defaultCompany ?? null} placeholder="No company (B2C)" />
            </F>
            <F id="jobTitle" label="Job title">
              <Input id="jobTitle" name="jobTitle" defaultValue={contact?.jobTitle ?? ""} />
            </F>
            <F id="ownerId" label="Relationship manager" errors={fieldErrors.ownerId}>
              <UserSelect id="ownerId" name="ownerId" users={users} defaultValue={contact?.ownerId ?? ""} />
            </F>
            <F id="lifecycleStage" label="Lifecycle">
              <NativeSelect id="lifecycleStage" name="lifecycleStage" defaultValue={contact?.lifecycleStage ?? "PROSPECT"}>
                <option value="PROSPECT">Prospect</option>
                <option value="CUSTOMER">Customer</option>
                <option value="CHURNED">Churned</option>
              </NativeSelect>
            </F>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <F id="addressLine1" label="Address line 1">
              <Input id="addressLine1" name="addressLine1" defaultValue={contact?.addressLine1 ?? ""} />
            </F>
            <F id="addressLine2" label="Address line 2">
              <Input id="addressLine2" name="addressLine2" defaultValue={contact?.addressLine2 ?? ""} />
            </F>
          </div>
          <div className="grid gap-4 sm:grid-cols-4">
            <F id="city" label="City">
              <Input id="city" name="city" defaultValue={contact?.city ?? ""} />
            </F>
            <F id="state" label="State">
              <Input id="state" name="state" defaultValue={contact?.state ?? ""} />
            </F>
            <F id="country" label="Country">
              <Input id="country" name="country" defaultValue={contact?.country ?? "India"} />
            </F>
            <F id="postalCode" label="PIN code">
              <Input id="postalCode" name="postalCode" defaultValue={contact?.postalCode ?? ""} />
            </F>
            <F id="stateCode" label="GST state" className="sm:col-span-2">
              <NativeSelect id="stateCode" name="stateCode" defaultValue={contact?.stateCode ?? ""}>
                <option value="">—</option>
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </NativeSelect>
            </F>
            <F id="gstin" label="GSTIN (if registered)" errors={fieldErrors.gstin} className="sm:col-span-2">
              <Input id="gstin" name="gstin" defaultValue={contact?.gstin ?? ""} maxLength={15} className="font-mono uppercase" />
            </F>
          </div>
          <div className="grid gap-1.5">
            <Label>Tags</Label>
            <TagPicker tags={tags} value={tagIds} onChange={setTagIds} />
          </div>
          <F id="description" label="Notes">
            <Textarea id="description" name="description" rows={3} defaultValue={contact?.description ?? ""} />
          </F>
          <CustomFieldInputs defs={customFields} values={contact?.customFields} errors={fieldErrors} />
          <fieldset className="grid gap-2 rounded-md border px-3 py-2.5">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Consent</legend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="emailOptIn" defaultChecked={contact?.emailOptIn} />
              Agreed to receive marketing email
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="whatsappOptIn" defaultChecked={contact?.whatsappOptIn} />
              Opted in to WhatsApp messages
            </label>
          </fieldset>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="contact-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            {mode === "create" ? "Create contact" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

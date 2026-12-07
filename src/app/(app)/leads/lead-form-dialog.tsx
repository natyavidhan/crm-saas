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
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { CustomFieldInputs, collectCustomFields, type CustomFieldDef } from "@/components/crm/custom-fields";
import { TagPicker, type TagOption } from "@/components/crm/tag-picker";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { createLeadAction, updateLeadAction } from "@/server/actions/lead.actions";

export interface LeadFormOptions {
  stages: { id: string; name: string }[];
  sources: { id: string; name: string }[];
  tags: TagOption[];
  customFields: CustomFieldDef[];
  users: { id: string; name: string }[];
}

export interface LeadFormValues {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  jobTitle: string | null;
  website: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
  stageId: string;
  sourceId: string | null;
  ownerId: string | null;
  estimatedValue: string | null;
  description: string | null;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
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

export function LeadFormDialog({
  mode,
  options,
  lead,
  canAssign,
}: {
  mode: "create" | "edit";
  options: LeadFormOptions;
  lead?: LeadFormValues;
  canAssign: boolean;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [open, setOpen] = useState(mode === "create" && search.get("new") === "1");
  const [tagIds, setTagIds] = useState<string[]>(lead?.tagIds ?? []);
  const [warning, setWarning] = useState<string | null>(null);
  const { pending, run, fieldErrors } = useServerAction();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const get = (k: string) => {
      const v = fd.get(k);
      return v === null ? undefined : String(v);
    };
    const payload = {
      firstName: get("firstName"),
      lastName: get("lastName") || null,
      email: get("email") || null,
      phone: get("phone") || null,
      companyName: get("companyName") || null,
      jobTitle: get("jobTitle") || null,
      website: get("website") || null,
      city: get("city") || null,
      state: get("state") || null,
      country: get("country") || null,
      postalCode: get("postalCode") || null,
      stageId: get("stageId") || undefined,
      sourceId: get("sourceId") || null,
      estimatedValue: get("estimatedValue") || null,
      description: get("description") || null,
      emailOptIn: fd.get("emailOptIn") === "on",
      whatsappOptIn: fd.get("whatsappOptIn") === "on",
      customFields: collectCustomFields(fd, options.customFields),
      tagIds,
      ...(canAssign ? { ownerId: get("ownerId") === "" ? null : get("ownerId") } : {}),
    };
    if (mode === "create") {
      run(() => createLeadAction(payload), {
        onSuccess: (res) => {
          setOpen(false);
          toast.success("Lead created", {
            description: res.duplicates ? `Possible duplicate of ${res.duplicates} existing record(s) – review on the lead page.` : undefined,
            action: { label: "Open", onClick: () => router.push(`/leads/${res.id}`) },
          });
          router.refresh();
        },
      });
    } else if (lead) {
      run(() => updateLeadAction(lead.id, payload), {
        onSuccess: () => {
          setOpen(false);
          router.refresh();
        },
      });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setWarning(null);
        if (!o && search.get("new")) router.replace("/leads");
      }}
    >
      <DialogTrigger asChild>
        {mode === "create" ? (
          <Button size="sm">
            <PlusIcon />
            New lead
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
          <DialogTitle>{mode === "create" ? "New lead" : "Edit lead"}</DialogTitle>
          <DialogDescription>Email or phone is used for duplicate detection and messaging.</DialogDescription>
        </DialogHeader>
        {warning ? <FormMessage type="info">{warning}</FormMessage> : null}
        <form id="lead-form" onSubmit={onSubmit} className="grid gap-5" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <F id="firstName" label="First name *" errors={fieldErrors.firstName}>
              <Input id="firstName" name="firstName" defaultValue={lead?.firstName} required autoFocus />
            </F>
            <F id="lastName" label="Last name" errors={fieldErrors.lastName}>
              <Input id="lastName" name="lastName" defaultValue={lead?.lastName ?? ""} />
            </F>
            <F id="email" label="Email" errors={fieldErrors.email}>
              <Input id="email" name="email" type="email" defaultValue={lead?.email ?? ""} />
            </F>
            <F id="phone" label="Phone" errors={fieldErrors.phone}>
              <Input id="phone" name="phone" type="tel" defaultValue={lead?.phone ?? ""} placeholder="+91 98765 43210" />
            </F>
            <F id="companyName" label="Company" errors={fieldErrors.companyName}>
              <Input id="companyName" name="companyName" defaultValue={lead?.companyName ?? ""} />
            </F>
            <F id="jobTitle" label="Job title" errors={fieldErrors.jobTitle}>
              <Input id="jobTitle" name="jobTitle" defaultValue={lead?.jobTitle ?? ""} />
            </F>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <F id="stageId" label="Stage">
              <NativeSelect id="stageId" name="stageId" defaultValue={lead?.stageId ?? ""}>
                {mode === "create" ? <option value="">Default stage</option> : null}
                {options.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </F>
            <F id="sourceId" label="Source">
              <NativeSelect id="sourceId" name="sourceId" defaultValue={lead?.sourceId ?? ""}>
                <option value="">—</option>
                {options.sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </F>
            {canAssign ? (
              <F id="ownerId" label="Owner" errors={fieldErrors.ownerId}>
                <UserSelect
                  id="ownerId"
                  name="ownerId"
                  users={options.users}
                  includeAuto={mode === "create"}
                  defaultValue={mode === "create" ? "auto" : (lead?.ownerId ?? "")}
                />
              </F>
            ) : null}
            <F id="estimatedValue" label="Estimated value (₹)" errors={fieldErrors.estimatedValue}>
              <Input id="estimatedValue" name="estimatedValue" type="number" min={0} step="any" defaultValue={lead?.estimatedValue ?? ""} />
            </F>
            <F id="website" label="Website" errors={fieldErrors.website} className="sm:col-span-2">
              <Input id="website" name="website" defaultValue={lead?.website ?? ""} />
            </F>
          </div>
          <div className="grid gap-4 sm:grid-cols-4">
            <F id="city" label="City">
              <Input id="city" name="city" defaultValue={lead?.city ?? ""} />
            </F>
            <F id="state" label="State">
              <Input id="state" name="state" defaultValue={lead?.state ?? ""} />
            </F>
            <F id="country" label="Country">
              <Input id="country" name="country" defaultValue={lead?.country ?? "India"} />
            </F>
            <F id="postalCode" label="PIN code">
              <Input id="postalCode" name="postalCode" defaultValue={lead?.postalCode ?? ""} />
            </F>
          </div>
          <div className="grid gap-1.5">
            <Label>Tags</Label>
            <TagPicker tags={options.tags} value={tagIds} onChange={setTagIds} />
          </div>
          <F id="description" label="Description">
            <Textarea id="description" name="description" rows={3} defaultValue={lead?.description ?? ""} />
          </F>
          <CustomFieldInputs defs={options.customFields} values={lead?.customFields} errors={fieldErrors} />
          <fieldset className="grid gap-2 rounded-md border px-3 py-2.5">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Marketing consent</legend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="emailOptIn" defaultChecked={lead?.emailOptIn} />
              Agreed to receive marketing email
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="whatsappOptIn" defaultChecked={lead?.whatsappOptIn} />
              Opted in to WhatsApp messages
            </label>
          </fieldset>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="lead-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            {mode === "create" ? "Create lead" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

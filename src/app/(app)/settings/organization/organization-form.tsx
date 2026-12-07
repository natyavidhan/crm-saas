"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { SectionCard } from "@/components/shared/section-card";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { updateOrganizationAction } from "@/server/actions/organization.actions";
import { INDIAN_STATES, validateGstin } from "@/lib/gst";

type Org = Record<string, string | number>;

function Field({ id, label, errors, children, hint }: { id: string; label: string; errors?: string[]; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <FieldErrorText errors={errors} />
    </div>
  );
}

export function OrganizationForm({ org }: { org: Org }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [gstin, setGstin] = useState(String(org.gstin));
  const gstCheck = gstin.trim() ? validateGstin(gstin) : null;

  return (
    <form
      className="grid max-w-3xl gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateOrganizationAction(Object.fromEntries(new FormData(e.currentTarget))), { onSuccess: () => router.refresh() });
      }}
    >
      <SectionCard title="General">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="name" label="Organisation name" errors={fieldErrors.name}>
            <Input id="name" name="name" defaultValue={org.name} required />
          </Field>
          <Field id="timezone" label="Time zone" errors={fieldErrors.timezone}>
            <Input id="timezone" name="timezone" defaultValue={org.timezone} required />
          </Field>
          <Field id="currency" label="Currency" errors={fieldErrors.currency} hint="ISO 4217 code. INR is fully supported for GST invoicing.">
            <Input id="currency" name="currency" defaultValue={org.currency} maxLength={3} required />
          </Field>
          <Field id="website" label="Website" errors={fieldErrors.website}>
            <Input id="website" name="website" defaultValue={org.website} />
          </Field>
          <Field id="email" label="Billing email" errors={fieldErrors.email}>
            <Input id="email" name="email" type="email" defaultValue={org.email} />
          </Field>
          <Field id="phone" label="Phone" errors={fieldErrors.phone}>
            <Input id="phone" name="phone" defaultValue={org.phone} />
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="Business & GST details"
        description="Printed on quotations and invoices. An invoice is only labelled a GST tax invoice when these details are complete and valid."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="legalName" label="Legal business name" errors={fieldErrors.legalName}>
            <Input id="legalName" name="legalName" defaultValue={org.legalName} />
          </Field>
          <Field
            id="gstin"
            label="GSTIN"
            errors={fieldErrors.gstin}
            hint={gstCheck ? (gstCheck.valid ? `Valid · state code ${gstCheck.stateCode}` : gstCheck.reason) : "15-character GST identification number"}
          >
            <Input
              id="gstin"
              name="gstin"
              value={gstin}
              onChange={(e) => setGstin(e.target.value.toUpperCase())}
              maxLength={15}
              aria-invalid={gstCheck ? !gstCheck.valid : undefined}
              className="font-mono uppercase"
            />
          </Field>
          <Field id="pan" label="PAN" errors={fieldErrors.pan}>
            <Input id="pan" name="pan" defaultValue={org.pan} maxLength={10} className="font-mono uppercase" />
          </Field>
          <Field id="stateCode" label="State (place of business)" errors={fieldErrors.stateCode}>
            <NativeSelect id="stateCode" name="stateCode" defaultValue={String(org.stateCode)}>
              <option value="">Select state</option>
              {INDIAN_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} · {s.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field id="addressLine1" label="Address line 1" errors={fieldErrors.addressLine1}>
            <Input id="addressLine1" name="addressLine1" defaultValue={org.addressLine1} />
          </Field>
          <Field id="addressLine2" label="Address line 2" errors={fieldErrors.addressLine2}>
            <Input id="addressLine2" name="addressLine2" defaultValue={org.addressLine2} />
          </Field>
          <Field id="city" label="City" errors={fieldErrors.city}>
            <Input id="city" name="city" defaultValue={org.city} />
          </Field>
          <Field id="state" label="State / region" errors={fieldErrors.state}>
            <Input id="state" name="state" defaultValue={org.state} />
          </Field>
          <Field id="postalCode" label="PIN / postal code" errors={fieldErrors.postalCode}>
            <Input id="postalCode" name="postalCode" defaultValue={org.postalCode} />
          </Field>
        </div>
      </SectionCard>

      <SectionCard title="Documents" description="Numbering and default terms for quotations and invoices.">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="quotationPrefix" label="Quotation prefix" errors={fieldErrors.quotationPrefix}>
            <Input id="quotationPrefix" name="quotationPrefix" defaultValue={org.quotationPrefix} required />
          </Field>
          <Field id="invoicePrefix" label="Invoice prefix" errors={fieldErrors.invoicePrefix}>
            <Input id="invoicePrefix" name="invoicePrefix" defaultValue={org.invoicePrefix} required />
          </Field>
          <Field id="invoiceDueDays" label="Payment terms (days)" errors={fieldErrors.invoiceDueDays}>
            <Input id="invoiceDueDays" name="invoiceDueDays" type="number" min={0} max={365} defaultValue={org.invoiceDueDays} required />
          </Field>
          <div className="sm:col-span-3">
            <Field id="invoiceTerms" label="Default terms & conditions" errors={fieldErrors.invoiceTerms}>
              <Textarea id="invoiceTerms" name="invoiceTerms" rows={3} defaultValue={org.invoiceTerms} />
            </Field>
          </div>
        </div>
      </SectionCard>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : null}
          Save changes
        </Button>
      </div>
    </form>
  );
}

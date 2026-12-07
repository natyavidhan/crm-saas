import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { getOrganization } from "@/server/services/organization.service";
import { OrganizationForm } from "./organization-form";

export const metadata: Metadata = { title: "Organisation settings" };

export default async function OrganizationSettingsPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "settings.manage")) notFound();
  const org = await getOrganization(ctx);
  return (
    <OrganizationForm
      org={{
        name: org.name,
        timezone: org.timezone,
        currency: org.currency,
        legalName: org.legalName ?? "",
        gstin: org.gstin ?? "",
        pan: org.pan ?? "",
        stateCode: org.stateCode ?? "",
        addressLine1: org.addressLine1 ?? "",
        addressLine2: org.addressLine2 ?? "",
        city: org.city ?? "",
        state: org.state ?? "",
        postalCode: org.postalCode ?? "",
        email: org.email ?? "",
        phone: org.phone ?? "",
        website: org.website ?? "",
        invoicePrefix: org.invoicePrefix,
        quotationPrefix: org.quotationPrefix,
        invoiceDueDays: org.invoiceDueDays,
        invoiceTerms: org.invoiceTerms ?? "",
      }}
    />
  );
}

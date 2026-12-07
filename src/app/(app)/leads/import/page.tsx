import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { IMPORT_FIELDS, getLeadFormOptions } from "@/server/services/lead.service";
import { memberOptions } from "@/server/services/options.service";
import { PageHeader } from "@/components/shared/page-header";
import { ImportWizard } from "./import-wizard";

export const metadata: Metadata = { title: "Import leads" };

export default async function ImportLeadsPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "leads.import")) notFound();
  const [options, users] = await Promise.all([getLeadFormOptions(ctx), memberOptions(ctx)]);
  return (
    <>
      <PageHeader title="Import leads" description="Upload a CSV file (up to 5,000 rows), map its columns and choose how duplicates are handled." />
      <ImportWizard
        fields={[...IMPORT_FIELDS.map((f) => ({ key: f.key, label: f.label })), ...options.customFields.map((d) => ({ key: `cf:${d.key}`, label: `Custom: ${d.label}` }))]}
        sources={options.sources.map((s) => ({ id: s.id, name: s.name }))}
        tags={options.tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
        users={users}
        canAssign={can(ctx, "leads.assign")}
      />
    </>
  );
}

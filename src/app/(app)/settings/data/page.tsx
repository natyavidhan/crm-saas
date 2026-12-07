import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DownloadIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { ErasurePanel, DeleteOrganizationPanel } from "./data-panels";

export const metadata: Metadata = { title: "Data & privacy" };

export default async function DataPage() {
  const { ctx, organization } = await requirePageSession();
  if (!can(ctx, "data.export") && !can(ctx, "data.delete")) notFound();
  return (
    <div className="grid max-w-3xl gap-6">
      {can(ctx, "data.export") ? (
        <SectionCard title="Export your data" description="Download everything your organisation has stored, for backups or to move to another system.">
          <div className="grid gap-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5">
              <div>
                <p className="font-medium">Full export (JSON)</p>
                <p className="text-xs text-muted-foreground">All records, history, documents, automations and settings. Credentials, API key hashes and webhook secrets are never included. Attachment files are listed but not bundled.</p>
              </div>
              <Button asChild size="sm" variant="outline">
                <a href="/api/export/organization" download>
                  <DownloadIcon /> Download
                </a>
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5">
              <div>
                <p className="font-medium">Spreadsheet exports (CSV)</p>
                <p className="text-xs text-muted-foreground">Leads and contacts, with the same filters as their list pages.</p>
              </div>
              <div className="flex gap-2">
                <Button asChild size="sm" variant="outline">
                  <a href="/api/export/leads?status=ALL" download>
                    Leads
                  </a>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <a href="/api/export/contacts" download>
                    Contacts
                  </a>
                </Button>
              </div>
            </div>
          </div>
        </SectionCard>
      ) : null}
      {can(ctx, "data.delete") ? (
        <>
          <ErasurePanel />
          <DeleteOrganizationPanel organizationName={organization?.name ?? ""} />
        </>
      ) : null}
    </div>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { appUrl } from "@/server/env";
import { NotFoundError } from "@/server/errors";
import { getForm, getFormEditorOptions, listFormSubmissions } from "@/server/services/form.service";
import { DEFAULT_SUCCESS_MESSAGE } from "@/server/services/form-submission.service";
import { embedSnippets } from "@/server/forms/embed";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { FormStatusBadge } from "@/components/forms/form-badges";
import { FormActionsMenu } from "../form-actions-menu";
import { FormEditor, type EditorTab } from "./form-editor";

export const metadata: Metadata = { title: "Form" };

type SP = Record<string, string | undefined>;
const TABS: EditorTab[] = ["build", "settings", "share", "submissions"];

export default async function FormDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "forms.read")) notFound();
  const { id } = await params;
  const sp = await searchParams;
  let data;
  try {
    data = await getForm(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { form, fields } = data;
  const [options, submissions] = await Promise.all([getFormEditorOptions(ctx), listFormSubmissions(ctx, id, sp)]);
  const snippets = embedSnippets({ origin: appUrl(), slug: form.slug, title: form.name });
  const canManage = can(ctx, "forms.manage");
  const tab = TABS.includes(sp.tab as EditorTab) ? (sp.tab as EditorTab) : "build";

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Button asChild variant="ghost" size="icon-sm" className="-ml-1.5">
              <Link href="/forms" aria-label="Back to forms">
                <ArrowLeftIcon />
              </Link>
            </Button>
            <span className="truncate">{form.name}</span>
            <FormStatusBadge status={form.status} />
          </span>
        }
        description={
          <a href={snippets.publicUrl} target="_blank" rel="noopener noreferrer" className="break-all underline-offset-2 hover:underline">
            {snippets.publicUrl}
          </a>
        }
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <a href={snippets.publicUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLinkIcon />
                Open form
              </a>
            </Button>
            <FormActionsMenu
              form={{ id: form.id, name: form.name, status: form.status, submissionCount: form.submissionCount }}
              publicUrl={snippets.publicUrl}
              canManage={canManage}
              showEdit={false}
              afterDelete="list"
              triggerVariant="outline"
            />
          </>
        }
      />
      <FormEditor
        key={form.id}
        initialTab={tab}
        canManage={canManage}
        form={{
          id: form.id,
          name: form.name,
          slug: form.slug,
          description: form.description,
          status: form.status,
          submitLabel: form.submitLabel,
          successMessage: form.successMessage ?? DEFAULT_SUCCESS_MESSAGE,
          redirectUrl: form.redirectUrl,
          sourceId: form.sourceId,
          defaultStageId: form.defaultStageId,
          defaultTagIds: form.defaultTagIds,
          assignToUserId: form.assignToUserId,
          autoAssign: form.autoAssign,
          enableHoneypot: form.enableHoneypot,
          requireConsent: form.requireConsent,
          consentText: form.consentText,
          allowedDomains: form.allowedDomains,
          submissionCount: form.submissionCount,
        }}
        fields={fields}
        options={{
          stages: options.stages.map((s) => ({ id: s.id, name: s.name, isDefault: s.isDefault })),
          sources: options.sources,
          tags: options.tags,
          members: options.members,
          customFields: options.customFields,
        }}
        snippets={snippets}
        submissions={{
          total: submissions.total,
          page: submissions.page,
          pageSize: submissions.pageSize,
          status: submissions.status,
          counts: submissions.counts,
          rows: submissions.rows.map((s) => ({
            id: s.id,
            status: s.status,
            spamReason: s.spamReason,
            data: (s.data as Record<string, unknown> | null) ?? {},
            lead: s.lead ? { id: s.lead.id, name: [s.lead.firstName, s.lead.lastName].filter(Boolean).join(" "), status: s.lead.status } : null,
            utmSource: s.utmSource,
            utmMedium: s.utmMedium,
            utmCampaign: s.utmCampaign,
            referrer: s.referrer,
            pageUrl: s.pageUrl,
            userAgent: s.userAgent,
            createdAt: s.createdAt.toISOString(),
          })),
        }}
      />
    </>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { campaignEditorOptions } from "@/server/services/campaign.service";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { CampaignEditor } from "@/components/campaigns/campaign-editor";

export const metadata: Metadata = { title: "New campaign" };

export default async function NewCampaignPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx, user, organization } = await requirePageSession();
  if (!can(ctx, "campaigns.manage")) notFound();
  const sp = await searchParams;
  const options = await campaignEditorOptions(ctx);
  const segmentId = options.segments.some((s) => s.id === sp.segment) ? sp.segment! : "";
  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Button asChild variant="ghost" size="icon-sm" className="-ml-1.5">
              <Link href="/campaigns" aria-label="Back to campaigns">
                <ArrowLeftIcon />
              </Link>
            </Button>
            New campaign
          </span>
        }
        description="Draft the campaign, check the preview, then launch it now or schedule it."
      />
      <CampaignEditor
        initial={{ id: null, name: "", description: "", goal: "", channel: "EMAIL", type: "ONE_TIME", segmentId, trackClicks: true, trackOpens: false, conversionWindowDays: 30, steps: [] }}
        segments={options.segments}
        templates={options.templates}
        providers={options.providers}
        canManageTemplates={can(ctx, "templates.manage")}
        orgName={organization.name}
        userName={user.name}
      />
    </>
  );
}

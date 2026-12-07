import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PlusIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listCampaigns } from "@/server/services/campaign.service";
import { emailProviderStatus, whatsappStatus } from "@/server/messaging/providers";
import { PageBody, PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Pagination, SearchInput } from "@/components/data/list-controls";
import { CampaignsNav, ChannelModeBanner } from "@/components/campaigns/campaign-ui";
import { CampaignStatusTabs, CampaignTable } from "@/components/campaigns/campaign-list";
import type { CampaignChannel } from "@/components/campaigns/campaign-logic";

export const metadata: Metadata = { title: "Campaigns" };

export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "campaigns.read")) notFound();
  const sp = await searchParams;
  const [list, email, wa] = await Promise.all([listCampaigns(ctx, sp), emailProviderStatus(ctx.organizationId), whatsappStatus(ctx.organizationId)]);
  const canManage = can(ctx, "campaigns.manage");
  const now = new Date();
  const sandbox: CampaignChannel[] = [...(email.mode === "sandbox" ? (["EMAIL"] as const) : []), ...(wa.mode === "sandbox" ? (["WHATSAPP"] as const) : [])];
  const status = ["DRAFT", "SCHEDULED", "RUNNING", "PAUSED", "COMPLETED", "CANCELLED"].includes(sp.status ?? "") ? sp.status! : "";

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Email and WhatsApp campaigns for your segments – one-time sends and drip sequences."
        actions={
          canManage ? (
            <Button asChild size="sm">
              <Link href="/campaigns/new">
                <PlusIcon /> New campaign
              </Link>
            </Button>
          ) : null
        }
      >
        <CampaignsNav active="campaigns" />
      </PageHeader>
      <PageBody className="grid grid-cols-1 gap-4">
        <ChannelModeBanner channels={sandbox} canConnect={can(ctx, "integrations.manage")} />
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <CampaignStatusTabs active={status} counts={list.counts} all={list.all} q={sp.q} />
          <SearchInput placeholder="Search campaigns…" />
        </div>
        <CampaignTable
          canManage={canManage}
          filtered={Boolean(sp.q || sp.status)}
          rows={list.rows.map((r) => ({
            id: r.id,
            name: r.name,
            goal: r.goal,
            channel: r.channel,
            type: r.type,
            status: r.status,
            segmentName: r.segment?.name ?? null,
            steps: r._count.steps,
            due: r.status === "SCHEDULED" && Boolean(r.scheduledAt && r.scheduledAt <= now),
            scheduledAt: r.scheduledAt?.toISOString() ?? null,
            startedAt: r.startedAt?.toISOString() ?? null,
            completedAt: r.completedAt?.toISOString() ?? null,
            updatedAt: r.updatedAt.toISOString(),
            stats: r.stats,
          }))}
        />
        {list.total > list.pageSize ? <Pagination page={list.page} pageSize={list.pageSize} total={list.total} /> : null}
      </PageBody>
    </>
  );
}

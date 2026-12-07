import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listSuppressions } from "@/server/services/campaign.service";
import { PageBody, PageHeader } from "@/components/shared/page-header";
import { CampaignsNav } from "@/components/campaigns/campaign-ui";
import { SuppressionManager } from "@/components/campaigns/suppression-manager";

export const metadata: Metadata = { title: "Suppression list" };

export default async function SuppressionPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "campaigns.read")) notFound();
  const sp = await searchParams;
  const list = await listSuppressions(ctx, sp);
  return (
    <>
      <PageHeader title="Suppression list" description="Email addresses and phone numbers that must not receive marketing messages.">
        <CampaignsNav active="suppression" />
      </PageHeader>
      <PageBody>
        <SuppressionManager
          canManage={can(ctx, "campaigns.manage")}
          filtered={Boolean(sp.q || sp.channel || sp.reason)}
          total={list.total}
          page={list.page}
          pageSize={list.pageSize}
          summary={list.summary}
          rows={list.rows.map((r) => ({ id: r.id, channel: r.channel, value: r.value, reason: r.reason, note: r.note, createdAt: r.createdAt.toISOString() }))}
        />
      </PageBody>
    </>
  );
}

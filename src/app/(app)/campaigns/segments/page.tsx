import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listSegments, segmentBuilderFields } from "@/server/services/segment.service";
import { PageBody, PageHeader } from "@/components/shared/page-header";
import { CampaignsNav } from "@/components/campaigns/campaign-ui";
import { SegmentsManager } from "@/components/campaigns/segments-manager";

export const metadata: Metadata = { title: "Segments" };

export default async function SegmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "campaigns.read")) notFound();
  const sp = await searchParams;
  const [segments, fields] = await Promise.all([listSegments(ctx, { q: sp.q }), segmentBuilderFields(ctx)]);
  return (
    <>
      <PageHeader title="Segments" description="Saved audiences for campaigns. Conditions are evaluated when a campaign starts, so a segment always reflects your current data.">
        <CampaignsNav active="segments" />
      </PageHeader>
      <PageBody>
        <SegmentsManager
          canManage={can(ctx, "campaigns.manage")}
          filtered={Boolean(sp.q)}
          fields={fields}
          segments={segments.map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            entity: s.entity,
            rules: s.rules,
            createdBy: s.createdBy?.name ?? null,
            updatedAt: s.updatedAt.toISOString(),
            campaigns: s.campaigns.map((c) => ({ id: c.id, name: c.name, status: c.status })),
          }))}
        />
      </PageBody>
    </>
  );
}

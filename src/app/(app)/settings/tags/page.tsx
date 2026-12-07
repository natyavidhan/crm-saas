import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listTaxonomies } from "@/server/services/config.service";
import { TaxonomyList } from "./taxonomy-list";

export const metadata: Metadata = { title: "Tags, sources & reasons" };

export default async function TagsPage() {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "settings.manage")) notFound();
  const { tags, sources, lostReasons } = await listTaxonomies(ctx);
  return (
    <div className="grid max-w-3xl gap-6">
      <TaxonomyList
        kind="tag"
        title="Tags"
        description="Labels for leads and contacts, usable in filters, segments and automations."
        items={tags.map((t) => ({ id: t.id, name: t.name, color: t.color, usage: t._count.leads + t._count.contacts }))}
        withColor
      />
      <TaxonomyList kind="leadSource" title="Lead sources" description="Where leads come from. Used for source tracking, reports and source-based assignment." items={sources.map((s) => ({ id: s.id, name: s.name, usage: s._count.leads }))} />
      <TaxonomyList kind="lostReason" title="Lost reasons" description="Required when a deal is marked as lost." items={lostReasons.map((r) => ({ id: r.id, name: r.name, usage: r._count.deals }))} />
    </div>
  );
}

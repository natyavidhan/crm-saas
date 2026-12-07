import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { canAny } from "@/server/context";
import { listAssignmentRules } from "@/server/services/assignment.service";
import { listMembers } from "@/server/services/team.service";
import { tenantDb } from "@/server/db";
import { DistributionRules } from "./distribution-rules";

export const metadata: Metadata = { title: "Lead distribution" };

export default async function DistributionPage() {
  const { ctx } = await requirePageSession();
  if (!canAny(ctx, ["distribution.manage", "settings.manage"])) notFound();
  const db = tenantDb(ctx.organizationId);
  const [rules, members, sources, stages, tags] = await Promise.all([
    listAssignmentRules(ctx),
    listMembers({ ...ctx, permissions: new Set([...ctx.permissions, "team.read"]) }),
    db.leadSource.findMany({ orderBy: { name: "asc" } }),
    db.leadStage.findMany({ orderBy: { position: "asc" } }),
    db.tag.findMany({ orderBy: { name: "asc" } }),
  ]);
  return (
    <div className="grid max-w-4xl gap-6">
      <DistributionRules
        rules={rules.map((r) => ({
          id: r.id,
          name: r.name,
          strategy: r.strategy,
          isActive: r.isActive,
          priority: r.priority,
          conditions: r.conditions as never,
          sourceMappings: ((r.config as { sourceMappings?: { sourceId: string; userIds: string[] }[] })?.sourceMappings ?? []),
          memberIds: r.members.map((m) => m.userId),
        }))}
        users={members.filter((m) => m.status === "ACTIVE").map((m) => ({ id: m.userId, name: m.name, role: m.roleName }))}
        sources={sources.map((s) => ({ id: s.id, name: s.name }))}
        stages={stages.map((s) => s.name)}
        tags={tags.map((t) => t.name)}
      />
      <section className="rounded-lg border bg-card">
        <header className="flex items-center justify-between border-b px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Availability & capacity</h2>
            <p className="text-sm text-muted-foreground">Unavailable members and members at capacity are skipped by every rule.</p>
          </div>
          <Link href="/team" className="text-sm font-medium underline-offset-4 hover:underline">
            Manage on Team page
          </Link>
        </header>
        <ul className="divide-y">
          {members
            .filter((m) => m.status === "ACTIVE")
            .map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
                <span className="min-w-40 font-medium">{m.name}</span>
                <span className="text-muted-foreground">{m.roleName}</span>
                <span className={m.isAvailable ? "text-success" : "text-muted-foreground"}>{m.isAvailable ? "Available" : "Unavailable"}</span>
                <span className="text-muted-foreground tabular">
                  {m.openLeads}
                  {m.maxOpenLeads ? ` / ${m.maxOpenLeads}` : ""} open leads
                </span>
                {m.territories.length ? <span className="text-muted-foreground capitalize">Territories: {m.territories.join(", ")}</span> : null}
              </li>
            ))}
        </ul>
      </section>
    </div>
  );
}

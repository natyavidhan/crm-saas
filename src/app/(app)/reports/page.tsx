import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowRightIcon,
  BellRingIcon,
  FunnelIcon,
  HandshakeIcon,
  MegaphoneIcon,
  ReceiptIndianRupeeIcon,
  RepeatIcon,
  SignpostIcon,
  TrendingUpIcon,
  UserPlusIcon,
  UsersIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { REPORT_GROUPS, REPORTS, type ReportKey } from "@/server/reports/types";
import { PageHeader } from "@/components/shared/page-header";

export const metadata: Metadata = { title: "Reports" };

const ICONS: Record<ReportKey, LucideIcon> = {
  sales: HandshakeIcon,
  forecast: TrendingUpIcon,
  conversion: FunnelIcon,
  "lead-sources": SignpostIcon,
  marketing: MegaphoneIcon,
  acquisition: UserPlusIcon,
  revenue: ReceiptIndianRupeeIcon,
  retention: RepeatIcon,
  employees: UsersIcon,
  "follow-up": BellRingIcon,
  automation: WorkflowIcon,
};

export default async function ReportsPage() {
  const { ctx } = await requirePageSession();
  if (!canAny(ctx, ["reports.read.all", "reports.read.own"])) notFound();
  const orgWide = can(ctx, "reports.read.all");
  const reports = Object.values(REPORTS);

  return (
    <>
      <PageHeader
        title="Reports"
        description={
          orgWide
            ? "Organisation-wide reports computed from your CRM data. Every report can be filtered and downloaded as CSV or PDF."
            : "Your reports cover only the records you own or are assigned to. Every report can be filtered and downloaded as CSV or PDF."
        }
      />
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6">
        {REPORT_GROUPS.map((group) => (
          <section key={group} aria-labelledby={`group-${group}`} className="grid gap-3">
            <h2 id={`group-${group}`} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {group}
            </h2>
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {reports
                .filter((r) => r.group === group)
                .map((r) => {
                  const Icon = ICONS[r.key];
                  return (
                    <li key={r.key} className="min-w-0">
                      <Link
                        href={`/reports/${r.key}`}
                        className="group flex h-full items-start gap-3 rounded-lg border bg-card px-4 py-3 transition-colors outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                          <Icon className="size-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1 text-sm font-semibold">
                            {r.title}
                            <ArrowRightIcon className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />
                          </span>
                          <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">{r.description}</span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

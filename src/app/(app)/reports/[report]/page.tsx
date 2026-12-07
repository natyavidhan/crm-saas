import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { ChevronLeftIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can, canAny } from "@/server/context";
import { tenantDb } from "@/server/db";
import { memberOptions } from "@/server/services/options.service";
import { runReport } from "@/server/reports/registry";
import { REPORTS, isReportKey } from "@/server/reports/types";
import { PageHeader } from "@/components/shared/page-header";
import { ReportFilters } from "@/components/reports/report-filters";
import { ExportButtons } from "@/components/reports/export-buttons";
import { ReportView } from "@/components/reports/report-view";

export async function generateMetadata({ params }: { params: Promise<{ report: string }> }): Promise<Metadata> {
  const { report } = await params;
  return { title: isReportKey(report) ? `${REPORTS[report].title} report` : "Report" };
}

export default async function ReportPage({ params, searchParams }: { params: Promise<{ report: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { ctx } = await requirePageSession();
  const { report } = await params;
  if (!isReportKey(report) || !canAny(ctx, ["reports.read.all", "reports.read.own"])) notFound();
  const meta = REPORTS[report];
  const orgWide = can(ctx, "reports.read.all");
  const db = tenantDb(ctx.organizationId);

  const [{ data, rc }, owners, pipelines, sources] = await Promise.all([
    runReport(ctx, report, await searchParams),
    orgWide && meta.filters.includes("owner") ? memberOptions(ctx) : Promise.resolve(null),
    meta.filters.includes("pipeline") ? db.pipeline.findMany({ orderBy: [{ position: "asc" }, { name: "asc" }], select: { id: true, name: true } }) : Promise.resolve(null),
    meta.filters.includes("source") ? db.leadSource.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }) : Promise.resolve(null),
  ]);
  const f = rc.f;
  const query = new URLSearchParams(f.params).toString();

  return (
    <>
      <PageHeader
        title={meta.title}
        description={
          <>
            <Link href="/reports" className="inline-flex items-center gap-0.5 hover:text-foreground hover:underline">
              <ChevronLeftIcon className="size-3.5" aria-hidden />
              Reports
            </Link>
            <span aria-hidden> · </span>
            {f.scope.label} · {f.range.label}
          </>
        }
        actions={<ExportButtons reportKey={report} query={query} />}
      >
        <ReportFilters
          key={query}
          preset={f.range.preset}
          from={format(f.range.from, "yyyy-MM-dd")}
          to={format(f.range.to, "yyyy-MM-dd")}
          rangeHint={`${meta.rangeHint} · ${format(f.range.from, "d MMM yyyy")} – ${format(f.range.to, "d MMM yyyy")}`}
          owner={f.scope.kind === "member" ? (f.ownerId ?? undefined) : undefined}
          owners={owners?.map((o) => ({ value: o.id, label: o.name }))}
          pipeline={f.pipeline?.id}
          pipelines={pipelines?.map((p) => ({ value: p.id, label: p.name }))}
          source={f.source?.id}
          sources={sources?.map((s) => ({ value: s.id, label: s.name }))}
          channel={f.channel ?? undefined}
          showChannel={meta.filters.includes("channel")}
        />
      </PageHeader>
      <div className="px-4 py-4 sm:px-6">
        <ReportView data={data} />
      </div>
    </>
  );
}

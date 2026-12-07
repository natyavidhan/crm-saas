import { BarChart3Icon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { EmptyState } from "@/components/data/empty-state";
import type { ReportData, ReportSection } from "@/server/reports/types";
import { cn } from "@/lib/utils";
import { KpiTiles } from "./kpi-tiles";
import { ReportChart } from "./report-chart";
import { ReportTable } from "./report-table";

/** Body of a report page: callouts, KPI row, chart + table sections and metric definitions. */
export function ReportView({ data }: { data: ReportData }) {
  return (
    <div className="grid grid-cols-1 gap-4">
      {data.callouts.map((c, i) => (
        <div
          key={i}
          role="note"
          className={cn(
            "flex items-start gap-2 rounded-lg border px-4 py-3 text-sm",
            c.tone === "warning" ? "border-warning/40 bg-warning/10 text-foreground" : "border-info/30 bg-info/10 text-foreground",
          )}
        >
          {c.tone === "warning" ? <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden /> : <InfoIcon className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />}
          <p className="text-pretty">{c.text}</p>
        </div>
      ))}
      <KpiTiles kpis={data.kpis} currency={data.currency} />
      {data.empty ? (
        <EmptyState icon={BarChart3Icon} title="No data for these filters" description="Nothing was recorded for this period and selection. Try a longer period or clear the filters." />
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {data.sections.map((s) => (
            <Section key={s.id} section={s} currency={data.currency} />
          ))}
        </div>
      )}
      {data.notes.length ? (
        <section aria-labelledby="report-definitions" className="rounded-lg border bg-card px-4 py-3">
          <h2 id="report-definitions" className="text-sm font-semibold">
            How these figures are calculated
          </h2>
          <ul className="mt-2 grid list-disc gap-1 pl-5 text-xs text-pretty text-muted-foreground">
            {data.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function Section({ section, currency }: { section: ReportSection; currency: string }) {
  const headingId = `section-${section.id}`;
  return (
    <section aria-labelledby={headingId} className={cn("flex min-w-0 flex-col rounded-lg border bg-card", section.width !== "half" && "xl:col-span-2")}>
      <header className="px-4 pt-3 pb-2">
        <h2 id={headingId} className="text-sm font-semibold">
          {section.title}
        </h2>
        {section.description ? <p className="text-xs text-pretty text-muted-foreground">{section.description}</p> : null}
      </header>
      {section.chart && section.table.rows.length ? (
        <div className="px-2 pb-3">
          <ReportChart chart={section.chart} rows={section.table.rows} currency={currency} title={section.title} />
        </div>
      ) : null}
      <ReportTable table={section.table} caption={section.title} currency={currency} />
    </section>
  );
}

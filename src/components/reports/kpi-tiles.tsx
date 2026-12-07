import { ArrowDownRightIcon, ArrowUpRightIcon } from "lucide-react";
import { formatValue } from "@/server/reports/format";
import type { ReportKpi } from "@/server/reports/types";
import { cn } from "@/lib/utils";

/** KPI row: label, value, optional change vs the previous period (direction + whether that is good) and a hint. */
export function KpiTiles({ kpis, currency }: { kpis: ReportKpi[]; currency: string }) {
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label="Key figures">
      {kpis.map((k) => {
        const good = k.change !== undefined && k.change !== null && k.change !== 0 ? (k.change > 0) === (k.upIsGood ?? true) : null;
        return (
          <li key={k.id} className="min-w-0 rounded-lg border bg-card px-4 py-3">
            <p className="text-xs text-muted-foreground">{k.label}</p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
              <span className={cn("text-xl font-semibold tracking-tight", k.value === null && k.emptyText && "text-base text-muted-foreground")}>
                {k.value === null ? (k.emptyText ?? "—") : formatValue(k.value, k.format, currency, { compact: k.format === "money" })}
              </span>
              {k.change !== undefined && k.change !== null ? (
                <span
                  className={cn("inline-flex items-center gap-0.5 text-xs font-medium tabular", good === null ? "text-muted-foreground" : good ? "text-success" : "text-destructive")}
                  title="Compared with the previous period of the same length"
                >
                  {k.change > 0 ? <ArrowUpRightIcon className="size-3" aria-hidden /> : k.change < 0 ? <ArrowDownRightIcon className="size-3" aria-hidden /> : null}
                  <span className="sr-only">{k.change > 0 ? "up" : k.change < 0 ? "down" : "unchanged"} versus the previous period:</span>
                  {Math.abs(k.change).toFixed(0)}%
                </span>
              ) : null}
            </p>
            {k.value !== null && k.format === "money" && Math.abs(k.value) >= 100_000 ? (
              <p className="text-xs text-muted-foreground tabular">{formatValue(k.value, "money", currency)}</p>
            ) : null}
            {k.hint || k.change === null ? (
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{[k.change === null ? "No data in the previous period" : null, k.hint].filter(Boolean).join(" · ")}</p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

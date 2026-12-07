"use client";

import { useState } from "react";
import { Table2Icon, BarChart3Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Card wrapper for charts with a chart/table toggle. The table view is the accessible
 * alternative (and the contrast "relief" for lighter series colours).
 */
export function ChartCard({
  title,
  subtitle,
  legend,
  table,
  children,
  className,
  actions,
}: {
  title: string;
  subtitle?: React.ReactNode;
  legend?: { label: string; color: string }[];
  table: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  actions?: React.ReactNode;
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    <section className={cn("flex min-w-0 flex-col rounded-lg border bg-card", className)} aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 pt-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle ? <p className="text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {legend && legend.length > 1 && !showTable ? (
            <ul className="flex flex-wrap gap-3 text-xs text-muted-foreground" aria-label="Legend">
              {legend.map((l) => (
                <li key={l.label} className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: l.color }} aria-hidden />
                  {l.label}
                </li>
              ))}
            </ul>
          ) : null}
          {actions}
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => setShowTable((s) => !s)}
            aria-label={showTable ? `Show ${title} as chart` : `Show ${title} as table`}
            aria-pressed={showTable}
            title={showTable ? "Show chart" : "Show table"}
          >
            {showTable ? <BarChart3Icon /> : <Table2Icon />}
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 px-2 pt-2 pb-3">{showTable ? <div className="max-h-72 overflow-auto px-2">{table}</div> : children}</div>
    </section>
  );
}

export function ChartTooltipBox({ label, rows }: { label?: React.ReactNode; rows: { name: string; value: string; color?: string }[] }) {
  return (
    <div className="rounded-md border bg-popover px-2.5 py-2 text-xs shadow-md">
      {label ? <p className="mb-1 font-medium">{label}</p> : null}
      <ul className="grid gap-0.5">
        {rows.map((r) => (
          <li key={r.name} className="flex items-center gap-2">
            {r.color ? <span className="size-2 rounded-full" style={{ backgroundColor: r.color }} aria-hidden /> : null}
            <span className="text-muted-foreground">{r.name}</span>
            <span className="ml-auto pl-3 font-medium tabular">{r.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function compactInr(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 10_000_000) return `₹${(v / 10_000_000).toFixed(abs >= 100_000_000 ? 0 : 1)}Cr`;
  if (abs >= 100_000) return `₹${(v / 100_000).toFixed(abs >= 1_000_000 ? 0 : 1)}L`;
  if (abs >= 1000) return `₹${Math.round(v / 1000)}K`;
  return `₹${Math.round(v)}`;
}

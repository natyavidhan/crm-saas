"use client";

import { BarListChart } from "@/components/charts/bar-list-chart";
import { compactInr } from "@/components/charts/chart-card";

export function PipelineChart({ stages, pipelineName }: { stages: { stage: string; count: number; value: number; weighted: number }[]; pipelineName: string | null }) {
  return (
    <BarListChart
      title="Open pipeline by stage"
      subtitle={pipelineName ? `${pipelineName} · deal value per stage` : undefined}
      valueLabel="Value"
      format={compactInr}
      extraColumns={["Deals", "Weighted"]}
      emptyText="No open deals."
      data={stages.map((s) => ({ name: s.stage, value: s.value, extra: { Deals: String(s.count), Weighted: compactInr(s.weighted) } }))}
    />
  );
}

export function SourcesChart({ sources }: { sources: { source: string; leads: number; converted: number; rate: number }[] }) {
  return (
    <BarListChart
      title="Lead sources"
      subtitle="New leads per source in the period"
      valueLabel="Leads"
      format={(v) => v.toLocaleString("en-IN")}
      extraColumns={["Converted", "Conversion"]}
      emptyText="No new leads in this period."
      data={sources.slice(0, 8).map((s) => ({ name: s.source, value: s.leads, extra: { Converted: String(s.converted), Conversion: `${s.rate.toFixed(0)}%` } }))}
    />
  );
}

"use client";

import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltipBox } from "@/components/charts/chart-card";
import { formatTick, formatValue } from "@/server/reports/format";
import type { CellValue, ReportChart as ChartSpec } from "@/server/reports/types";

/** Categorical slots in fixed order (validated palette in globals.css: --chart-1…8). */
const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)"];

type Row = Record<string, CellValue>;

const num = (v: CellValue | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function truncate(label: string, max = 22) {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/** Renders a report section's chart from the same rows as its table (the table is the accessible twin). */
export function ReportChart({ chart, rows, currency, title }: { chart: ChartSpec; rows: Row[]; currency: string; title: string }) {
  if (chart.kind === "columns") return <ColumnsChart chart={chart} rows={rows} currency={currency} title={title} />;
  return <HorizontalBars chart={chart} rows={rows} currency={currency} title={title} />;
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  if (items.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-1 pb-2 text-xs text-muted-foreground" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label} className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ backgroundColor: i.color }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

function ColumnsChart({ chart, rows, currency, title }: { chart: Extract<ChartSpec, { kind: "columns" }>; rows: Row[]; currency: string; title: string }) {
  const series = chart.series.slice(0, SERIES_COLORS.length).map((s, i) => ({ ...s, color: SERIES_COLORS[i]! }));
  const allZero = rows.every((r) => series.every((s) => num(r[s.key]) === 0));
  if (!rows.length || allZero) return <p className="grid h-32 place-items-center text-sm text-muted-foreground">Nothing to chart for this period.</p>;
  const data = rows.map((r) => ({ ...r, ...Object.fromEntries(series.map((s) => [s.key, num(r[s.key])])) }));
  const summary = `${chart.stacked ? "Stacked column" : "Column"} chart: ${title}. ${series.map((s) => s.label).join(", ")} by ${chart.xKey}. The table below lists every value.`;
  return (
    <div>
      <Legend items={series} />
      <div className="h-64" role="img" aria-label={summary}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="18%">
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey={chart.xKey} tickLine={false} axisLine={{ stroke: "var(--border)" }} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} interval="preserveStartEnd" minTickGap={14} />
            <YAxis
              tickFormatter={(v: number) => formatTick(v, chart.format, currency)}
              tickLine={false}
              axisLine={false}
              width={60}
              allowDecimals={chart.format !== "count"}
              tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
            />
            <Tooltip
              cursor={{ fill: "var(--accent)", opacity: 0.6 }}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <ChartTooltipBox
                    label={String(label ?? "")}
                    rows={series.map((s) => ({ name: s.label, color: s.color, value: formatValue(num(payload.find((p) => p.dataKey === s.key)?.value as CellValue), chart.format, currency) }))}
                  />
                ) : null
              }
            />
            {series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.label}
                fill={s.color}
                stackId={chart.stacked ? "stack" : undefined}
                maxBarSize={24}
                radius={chart.stacked ? (i === series.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]) : [4, 4, 0, 0]}
                stroke={chart.stacked ? "var(--card)" : undefined}
                strokeWidth={chart.stacked ? 2 : 0}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function HorizontalBars({ chart, rows, currency, title }: { chart: Extract<ChartSpec, { kind: "bar-list" | "funnel" }>; rows: Row[]; currency: string; title: string }) {
  const limit = chart.kind === "bar-list" ? (chart.limit ?? 12) : rows.length;
  const data = rows.slice(0, limit).map((r) => ({ name: String(r[chart.labelKey] ?? "—"), value: num(r[chart.valueKey]) }));
  if (!data.length || data.every((d) => d.value === 0)) return <p className="grid h-24 place-items-center text-sm text-muted-foreground">Nothing to chart for this period.</p>;
  const first = data[0]?.value ?? 0;
  const label = (v: number) => {
    const text = formatValue(v, chart.format, currency, { compact: chart.format === "money" });
    return chart.kind === "funnel" && first > 0 ? `${text} · ${Math.round((v / first) * 100)}%` : text;
  };
  const valueLabel = chart.kind === "bar-list" ? chart.valueLabel : "Leads";
  const height = Math.max(96, data.length * 30 + 16);
  const summary = `${chart.kind === "funnel" ? "Funnel" : "Bar"} chart: ${title}. ${data.length} ${data.length === 1 ? "bar" : "bars"}${rows.length > data.length ? ` (top ${data.length} of ${rows.length})` : ""}. The table below lists every value.`;
  return (
    <div style={{ height }} role="img" aria-label={summary}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 76, bottom: 4, left: 4 }} barCategoryGap={6}>
          <CartesianGrid horizontal={false} stroke="var(--border)" />
          <XAxis type="number" hide domain={[0, "dataMax"]} />
          <YAxis type="category" dataKey="name" width={128} tickLine={false} axisLine={false} tick={{ fill: "var(--foreground)", fontSize: 12 }} tickFormatter={(v: string) => truncate(v)} />
          <Tooltip
            cursor={{ fill: "var(--accent)", opacity: 0.6 }}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as { name: string; value: number } | undefined) : undefined;
              return row ? <ChartTooltipBox label={row.name} rows={[{ name: valueLabel, value: formatValue(row.value, chart.format, currency), color: SERIES_COLORS[0] }]} /> : null;
            }}
          />
          <Bar dataKey="value" fill={SERIES_COLORS[0]} radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
            <LabelList dataKey="value" position="right" formatter={(v: unknown) => label(Number(v))} style={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

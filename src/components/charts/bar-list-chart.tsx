"use client";

import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartCard, ChartTooltipBox } from "@/components/charts/chart-card";

/** Horizontal single-series bar chart (ranked categories) with value labels at the bar tips. */
export function BarListChart({
  title,
  subtitle,
  data,
  valueLabel,
  format,
  extraColumns = [],
  emptyText,
  color = "var(--chart-1)",
}: {
  title: string;
  subtitle?: string;
  data: { name: string; value: number; extra?: Record<string, string> }[];
  valueLabel: string;
  format: (v: number) => string;
  extraColumns?: string[];
  emptyText: string;
  color?: string;
}) {
  const height = Math.max(120, data.length * 34 + 16);
  return (
    <ChartCard
      title={title}
      subtitle={subtitle}
      table={
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 text-left font-medium">Name</th>
              <th className="py-1 text-right font-medium">{valueLabel}</th>
              {extraColumns.map((c) => (
                <th key={c} className="py-1 text-right font-medium">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.name} className="border-t">
                <td className="py-1">{d.name}</td>
                <td className="py-1 text-right tabular">{format(d.value)}</td>
                {extraColumns.map((c) => (
                  <td key={c} className="py-1 text-right tabular">
                    {d.extra?.[c] ?? "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      {data.length === 0 || data.every((d) => d.value === 0) ? (
        <p className="grid h-40 place-items-center text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        <div style={{ height }} role="img" aria-label={`Bar chart: ${title}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} layout="vertical" margin={{ top: 4, right: 64, bottom: 4, left: 4 }} barCategoryGap={8}>
              <CartesianGrid horizontal={false} stroke="var(--border)" />
              <XAxis type="number" hide domain={[0, "dataMax"]} />
              <YAxis type="category" dataKey="name" width={112} tickLine={false} axisLine={false} tick={{ fill: "var(--foreground)", fontSize: 12 }} />
              <Tooltip
                cursor={{ fill: "var(--accent)" }}
                content={({ active, payload }) => {
                  const row = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                  return row ? (
                    <ChartTooltipBox
                      label={row.name}
                      rows={[{ name: valueLabel, value: format(row.value), color }, ...extraColumns.map((c) => ({ name: c, value: row.extra?.[c] ?? "—" }))]}
                    />
                  ) : null;
                }}
              />
              <Bar dataKey="value" fill={color} radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
                <LabelList dataKey="value" position="right" formatter={(v: unknown) => format(Number(v))} style={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}

"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartCard, ChartTooltipBox, compactInr } from "@/components/charts/chart-card";
import { formatMoney } from "@/lib/format";

interface Point {
  month: string;
  label: string;
  collected: number;
  won: number;
}

const SERIES = [
  { key: "collected" as const, label: "Revenue collected", color: "var(--chart-1)" },
  { key: "won" as const, label: "Deals won (value)", color: "var(--chart-2)" },
];

export function RevenueTrendChart({ data }: { data: Point[] }) {
  const empty = data.every((d) => d.collected === 0 && d.won === 0);
  return (
    <ChartCard
      title="Revenue trend"
      subtitle="Last 12 months · payments received vs. value of deals won"
      legend={SERIES.map((s) => ({ label: s.label, color: s.color }))}
      table={
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 text-left font-medium">Month</th>
              <th className="py-1 text-right font-medium">Collected</th>
              <th className="py-1 text-right font-medium">Deals won</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.month} className="border-t">
                <td className="py-1">{d.label}</td>
                <td className="py-1 text-right tabular">{formatMoney(d.collected)}</td>
                <td className="py-1 text-right tabular">{formatMoney(d.won)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      {empty ? (
        <p className="grid h-64 place-items-center text-sm text-muted-foreground">No payments or won deals in the last 12 months yet.</p>
      ) : (
        <div className="h-64" role="img" aria-label="Line chart of monthly revenue collected and deals won over the last 12 months">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} interval="preserveStartEnd" minTickGap={16} />
              <YAxis tickFormatter={compactInr} tickLine={false} axisLine={false} width={56} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
              <Tooltip
                cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
                content={({ active, payload, label }) =>
                  active && payload?.length ? (
                    <ChartTooltipBox
                      label={label}
                      rows={SERIES.map((s) => ({ name: s.label, color: s.color, value: formatMoney(Number(payload.find((p) => p.dataKey === s.key)?.value ?? 0)) }))}
                    />
                  ) : null
                }
              />
              {SERIES.map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={s.color}
                  strokeWidth={2}
                  fill={s.color}
                  fillOpacity={0.1}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}

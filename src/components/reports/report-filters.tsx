"use client";

import { useState } from "react";
import { CalendarRangeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { useUrlParams } from "@/hooks/use-url-params";
import { cn } from "@/lib/utils";

export interface FilterOption {
  value: string;
  label: string;
}

const PRESETS = [
  { value: "7d", label: "7D", title: "Last 7 days" },
  { value: "30d", label: "30D", title: "Last 30 days" },
  { value: "90d", label: "90D", title: "Last 90 days" },
  { value: "mtd", label: "MTD", title: "Month to date" },
  { value: "qtd", label: "QTD", title: "Quarter to date" },
  { value: "ytd", label: "YTD", title: "Year to date" },
  { value: "12m", label: "12M", title: "Last 12 months" },
];

/**
 * One filter row for a report: date range presets + custom range, then the report's dimension
 * filters. Everything lives in the URL, so the page, the CSV and the PDF use the same slice.
 */
export function ReportFilters({
  preset,
  from,
  to,
  rangeHint,
  owner,
  owners,
  pipeline,
  pipelines,
  source,
  sources,
  channel,
  showChannel,
}: {
  preset: string;
  from: string;
  to: string;
  rangeHint: string;
  owner?: string;
  owners?: FilterOption[];
  pipeline?: string;
  pipelines?: FilterOption[];
  source?: string;
  sources?: FilterOption[];
  channel?: string;
  showChannel?: boolean;
}) {
  const { set, pending } = useUrlParams();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState({ from, to });
  const invalid = Boolean(custom.from && custom.to && custom.from > custom.to);

  return (
    <div className={cn("flex flex-wrap items-center gap-2", pending && "opacity-70")} aria-busy={pending}>
      <div className="flex max-w-full flex-wrap rounded-lg border p-0.5" role="group" aria-label="Date range">
        {PRESETS.map((p) => (
          <Button
            key={p.value}
            size="xs"
            variant={preset === p.value ? "secondary" : "ghost"}
            aria-pressed={preset === p.value}
            title={p.title}
            aria-label={p.title}
            onClick={() => set({ range: p.value, from: null, to: null })}
          >
            {p.label}
          </Button>
        ))}
        <Popover
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (o) setCustom({ from, to });
          }}
        >
          <PopoverTrigger asChild>
            <Button size="xs" variant={preset === "custom" ? "secondary" : "ghost"} aria-pressed={preset === "custom"}>
              <CalendarRangeIcon aria-hidden />
              Custom
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="grid w-64 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="report-range-from">From</Label>
              <Input id="report-range-from" type="date" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="report-range-to">To</Label>
              <Input id="report-range-to" type="date" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            </div>
            {invalid ? (
              <p className="text-xs text-destructive" role="alert">
                The start date must be on or before the end date.
              </p>
            ) : null}
            <Button
              size="sm"
              disabled={!custom.from || !custom.to || invalid}
              onClick={() => {
                set({ range: "custom", from: custom.from, to: custom.to });
                setOpen(false);
              }}
            >
              Apply
            </Button>
          </PopoverContent>
        </Popover>
      </div>
      {owners ? (
        <NativeSelect aria-label="Records of" className="w-auto min-w-40" value={owner ?? ""} onChange={(e) => set({ owner: e.target.value || null })}>
          <option value="">Whole organisation</option>
          {owners.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {pipelines ? (
        <NativeSelect aria-label="Pipeline" className="w-auto min-w-36" value={pipeline ?? ""} onChange={(e) => set({ pipeline: e.target.value || null })}>
          <option value="">All pipelines</option>
          {pipelines.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {sources ? (
        <NativeSelect aria-label="Lead source" className="w-auto min-w-36" value={source ?? ""} onChange={(e) => set({ source: e.target.value || null })}>
          <option value="">All sources</option>
          {sources.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {showChannel ? (
        <NativeSelect aria-label="Channel" className="w-auto min-w-32" value={channel ?? ""} onChange={(e) => set({ channel: e.target.value || null })}>
          <option value="">All channels</option>
          <option value="EMAIL">Email</option>
          <option value="WHATSAPP">WhatsApp</option>
        </NativeSelect>
      ) : null}
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        {pending ? <Spinner className="size-3" /> : null}
        {rangeHint}
      </span>
    </div>
  );
}

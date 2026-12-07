"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useUrlParams } from "@/hooks/use-url-params";
import { cn } from "@/lib/utils";

const PRESETS = [
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "90d", label: "90D" },
  { value: "mtd", label: "MTD" },
  { value: "qtd", label: "QTD" },
  { value: "ytd", label: "YTD" },
];

export function RangePicker({ preset, from, to, owner, users }: { preset: string; from?: string; to?: string; owner?: string; users?: { id: string; name: string }[] }) {
  const { set, pending } = useUrlParams();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState({ from: from ?? "", to: to ?? "" });
  return (
    <div className={cn("flex flex-wrap items-center gap-2", pending && "opacity-70")}>
      {users ? (
        <NativeSelect aria-label="Show numbers for" className="w-44" value={owner ?? ""} onChange={(e) => set({ owner: e.target.value || null })}>
          <option value="">Whole organisation</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <div className="flex rounded-lg border p-0.5" role="group" aria-label="Date range">
        {PRESETS.map((p) => (
          <Button
            key={p.value}
            size="xs"
            variant={preset === p.value ? "secondary" : "ghost"}
            aria-pressed={preset === p.value}
            onClick={() => set({ range: p.value === "30d" ? null : p.value, from: null, to: null })}
          >
            {p.label}
          </Button>
        ))}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button size="xs" variant={preset === "custom" ? "secondary" : "ghost"} aria-pressed={preset === "custom"}>
              Custom
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="grid w-64 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="range-from">From</Label>
              <Input id="range-from" type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="range-to">To</Label>
              <Input id="range-to" type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            </div>
            <Button
              size="sm"
              disabled={!custom.from || !custom.to}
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
    </div>
  );
}

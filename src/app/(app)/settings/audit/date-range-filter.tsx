"use client";

import { Input } from "@/components/ui/input";
import { useUrlParams } from "@/hooks/use-url-params";

export function DateRangeFilter({ from, to }: { from?: string; to?: string }) {
  const { set } = useUrlParams();
  return (
    <div className="flex items-center gap-1.5">
      <Input type="date" aria-label="From date" className="h-8 w-40" defaultValue={from} onChange={(e) => set({ from: e.target.value || null })} />
      <span className="text-xs text-muted-foreground">to</span>
      <Input type="date" aria-label="To date" className="h-8 w-40" defaultValue={to} onChange={(e) => set({ to: e.target.value || null })} />
    </div>
  );
}

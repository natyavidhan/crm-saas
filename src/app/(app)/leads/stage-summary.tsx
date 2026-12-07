"use client";

import { useUrlParams } from "@/hooks/use-url-params";
import { cn } from "@/lib/utils";

/** Horizontal stage strip with active-lead counts; clicking filters the list. */
export function StageSummary({ stages }: { stages: { id: string; name: string; color: string; count: number }[] }) {
  const { get, set } = useUrlParams();
  const active = get("stageId");
  const total = stages.reduce((s, x) => s + x.count, 0);
  return (
    <div className="flex gap-1 overflow-x-auto pb-1" role="group" aria-label="Filter leads by stage">
      {stages.map((s) => (
        <button
          key={s.id}
          type="button"
          onClick={() => set({ stageId: active === s.id ? null : s.id })}
          className={cn(
            "flex min-w-28 flex-1 flex-col gap-1 rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent",
            active === s.id && "border-foreground/30 bg-accent",
          )}
          aria-pressed={active === s.id}
        >
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-2 rounded-full" style={{ backgroundColor: s.color }} />
            {s.name}
          </span>
          <span className="text-base font-semibold tabular">{s.count}</span>
          <span className="h-1 overflow-hidden rounded-full bg-muted">
            <span className="block h-full rounded-full" style={{ width: `${total ? (s.count / total) * 100 : 0}%`, backgroundColor: s.color }} />
          </span>
        </button>
      ))}
    </div>
  );
}

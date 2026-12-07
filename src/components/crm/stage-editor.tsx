"use client";

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";

export interface EditableStage {
  key: string;
  id?: string;
  name: string;
  color: string;
  type: "OPEN" | "WON" | "LOST";
  probability?: number;
  isDefault?: boolean;
}

const PALETTE = ["#6366f1", "#0ea5e9", "#14b8a6", "#22c55e", "#f59e0b", "#f97316", "#ef4444", "#a855f7", "#64748b"];

/** Ordered list editor for lead stages and pipeline stages. */
export function StageEditor({
  stages,
  onChange,
  withProbability,
  withDefault,
}: {
  stages: EditableStage[];
  onChange: (stages: EditableStage[]) => void;
  withProbability?: boolean;
  withDefault?: boolean;
}) {
  const update = (i: number, patch: Partial<EditableStage>) => onChange(stages.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= stages.length) return;
    const next = [...stages];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="grid gap-2">
      <div className="hidden grid-cols-[auto_1fr_110px_90px_auto_auto] items-center gap-2 px-1 text-xs text-muted-foreground sm:grid">
        <span className="w-8">Colour</span>
        <span>Name</span>
        <span>Type</span>
        <span>{withProbability ? "Probability" : withDefault ? "Default" : ""}</span>
        <span className="w-16" />
        <span className="w-8" />
      </div>
      {stages.map((s, i) => (
        <div key={s.key} className="grid grid-cols-[auto_1fr] items-center gap-2 rounded-md border p-2 sm:grid-cols-[auto_1fr_110px_90px_auto_auto] sm:border-0 sm:p-0">
          <label className="relative size-8 cursor-pointer overflow-hidden rounded-md border" style={{ backgroundColor: s.color }} title="Colour">
            <span className="sr-only">Colour for {s.name || "stage"}</span>
            <input type="color" value={s.color} onChange={(e) => update(i, { color: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0" />
          </label>
          <Input aria-label={`Stage ${i + 1} name`} value={s.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="Stage name" />
          <NativeSelect aria-label={`Stage ${i + 1} type`} value={s.type} onChange={(e) => update(i, { type: e.target.value as EditableStage["type"], ...(e.target.value === "WON" ? { probability: 100 } : e.target.value === "LOST" ? { probability: 0 } : {}) })}>
            <option value="OPEN">Open</option>
            <option value="WON">Won</option>
            <option value="LOST">Lost</option>
          </NativeSelect>
          {withProbability ? (
            <Input aria-label={`Stage ${i + 1} probability`} type="number" min={0} max={100} value={s.probability ?? 0} onChange={(e) => update(i, { probability: Number(e.target.value) })} />
          ) : withDefault ? (
            <label className="flex items-center gap-1.5 text-sm">
              <input type="radio" name="defaultStage" checked={Boolean(s.isDefault)} disabled={s.type !== "OPEN"} onChange={() => onChange(stages.map((x, idx) => ({ ...x, isDefault: idx === i })))} />
              Default
            </label>
          ) : (
            <span />
          )}
          <div className="flex w-16 gap-0.5">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUpIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Move down" disabled={i === stages.length - 1} onClick={() => move(i, 1)}>
              <ArrowDownIcon />
            </Button>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${s.name || "stage"}`} onClick={() => onChange(stages.filter((_, idx) => idx !== i))}>
            <TrashIcon />
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange([
              ...stages.filter((s) => s.type === "OPEN"),
              { key: `new-${Date.now()}`, name: "", color: PALETTE[stages.length % PALETTE.length]!, type: "OPEN", probability: 50 },
              ...stages.filter((s) => s.type !== "OPEN"),
            ])
          }
        >
          <PlusIcon />
          Add stage
        </Button>
      </div>
    </div>
  );
}

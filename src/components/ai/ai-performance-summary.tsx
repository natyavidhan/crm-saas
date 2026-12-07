"use client";

import { useState } from "react";
import { BotIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useServerAction } from "@/hooks/use-server-action";
import { aiPerformanceSummaryAction } from "@/server/actions/ai.actions";
import type { PerformanceSummary } from "@/server/services/ai.service";

/** On-demand narrative of the dashboard figures for the selected period (aggregates only). */
export function AiPerformanceSummary({ range, from, to, owner }: { range?: string; from?: string; to?: string; owner?: string }) {
  const { pending, run } = useServerAction();
  const [summary, setSummary] = useState<PerformanceSummary | null>(null);
  const key = `${range}|${from}|${to}|${owner}`;
  const [forKey, setForKey] = useState(key);
  const current = summary && forKey === key ? summary : null;
  return (
    <section className="rounded-lg border bg-card" aria-label="AI performance summary">
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <BotIcon className="size-4" aria-hidden /> AI performance summary
        </h2>
        <Button
          size="xs"
          variant="outline"
          disabled={pending}
          onClick={() =>
            run(() => aiPerformanceSummaryAction({ range, from, to, owner }), {
              onSuccess: (s) => {
                setSummary(s);
                setForKey(key);
              },
            })
          }
        >
          {pending ? <Spinner /> : null}
          {current ? "Regenerate" : "Summarise this period"}
        </Button>
      </header>
      {current ? (
        <div className="grid gap-3 border-t px-4 py-3 text-sm md:grid-cols-3" aria-live="polite">
          <p className="font-medium md:col-span-3">{current.headline}</p>
          <List title="Highlights" items={current.highlights} />
          <List title="Concerns" items={current.concerns} />
          <List title="Recommendations" items={current.recommendations} />
          <p className="text-[11px] text-muted-foreground md:col-span-3">
            AI-generated from the aggregated figures on this page ({current.rangeLabel}). No customer records are shared. Verify before acting.
          </p>
        </div>
      ) : null}
    </section>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {items.length ? (
        <ul className="mt-1 list-disc space-y-1 pl-4">
          {items.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-muted-foreground">None noted.</p>
      )}
    </div>
  );
}

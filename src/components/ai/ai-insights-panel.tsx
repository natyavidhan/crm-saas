"use client";

import { useState } from "react";
import { BotIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Panel } from "@/components/crm/detail";
import { useServerAction } from "@/hooks/use-server-action";
import { aiRecordInsightsAction } from "@/server/actions/ai.actions";
import type { RecordInsight } from "@/server/services/ai.service";
import { RelativeTime } from "@/components/shared/relative-time";

const PRIORITY_LABEL = { high: "High priority", medium: "Medium priority", low: "Low priority" } as const;
const INTRO = {
  lead: "Summarise this lead, assess how hot it is and get recommended next steps.",
  contact: "Summarise the relationship and get recommended next steps.",
  deal: "Analyse this opportunity: risks, likelihood and the next steps to move it forward.",
} as const;

/**
 * On-demand AI analysis of a record. Nothing is generated until the user asks, and the result is
 * advisory only: it never changes the record.
 */
export function AiInsightsPanel({ type, id }: { type: "lead" | "contact" | "deal"; id: string }) {
  const { pending, run } = useServerAction();
  const [insight, setInsight] = useState<RecordInsight | null>(null);
  return (
    <Panel
      title={
        <span className="flex items-center gap-1.5">
          <BotIcon className="size-4" aria-hidden /> {type === "deal" ? "AI opportunity analysis" : "AI insights"}
        </span>
      }
      actions={
        <Button size="xs" variant="outline" disabled={pending} onClick={() => run(() => aiRecordInsightsAction(type, id), { onSuccess: setInsight })}>
          {pending ? <Spinner /> : null}
          {insight ? "Refresh" : "Analyse"}
        </Button>
      }
    >
      {insight ? (
        <div className="grid gap-3 text-sm" aria-live="polite">
          <p className="leading-relaxed">{insight.summary}</p>
          <div>
            <Badge variant={insight.priority === "high" ? "default" : "outline"}>{PRIORITY_LABEL[insight.priority]}</Badge>
            <p className="mt-1 text-xs text-muted-foreground">{insight.priorityReason}</p>
          </div>
          {insight.nextSteps.length ? (
            <div>
              <p className="text-xs font-medium">Recommended next steps</p>
              <ol className="mt-1 list-decimal space-y-1 pl-4 text-sm">
                {insight.nextSteps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
              <p className="mt-1 text-xs text-muted-foreground">Suggested follow-up: {insight.followUpInDays === 0 ? "today" : `in ${insight.followUpInDays} day${insight.followUpInDays === 1 ? "" : "s"}`}</p>
            </div>
          ) : null}
          {insight.risks.length ? (
            <div>
              <p className="text-xs font-medium">Risks and gaps</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-sm">
                {insight.risks.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-[11px] text-muted-foreground">AI-generated <RelativeTime date={insight.generatedAt} /> from this record’s data. Contact details are not shared with the AI provider. Verify before acting.</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{INTRO[type]}</p>
      )}
    </Panel>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { CheckCircle2Icon, CircleDashedIcon, XCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormMessage } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { globalSearchAction, type SearchResult } from "@/server/actions/search.actions";
import { runWorkflowNowAction, testWorkflowAction } from "@/server/actions/workflow.actions";
import { cn } from "@/lib/utils";

interface Step {
  nodeKey: string;
  label: string;
  type: string;
  kind: string;
  status: "completed" | "skipped" | "failed";
  output: Record<string, unknown>;
  error?: string;
}

export function RunDialog({ mode, workflowId, onClose }: { mode: "test" | "live"; workflowId: string; onClose: () => void }) {
  const [entityType, setEntityType] = useState<"lead" | "contact" | "deal" | "none">("lead");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [picked, setPicked] = useState<SearchResult | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [liveId, setLiveId] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const { pending, run } = useServerAction();

  useEffect(() => {
    if (entityType === "none" || query.trim().length < 2) return;
    const t = setTimeout(() => startSearch(async () => {
      const res = await globalSearchAction(query);
      setResults(res.ok ? res.data.filter((r) => r.type === entityType) : []);
    }), 250);
    return () => clearTimeout(t);
  }, [query, entityType]);

  function go() {
    const input = { entityType, entityId: picked?.id };
    if (mode === "test") {
      run(() => testWorkflowAction(workflowId, input), {
        onSuccess: (res) => {
          setIssues(res.issues.map((i) => i.message));
          setSteps(res.steps);
        },
      });
    } else {
      run(() => runWorkflowNowAction(workflowId, input), { onSuccess: (res) => setLiveId(res.executionId), success: "Execution started." });
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === "test" ? "Test run (dry run)" : "Run on a record"}</DialogTitle>
          <DialogDescription>
            {mode === "test"
              ? "Runs the current draft against a real record. Conditions are evaluated for real; actions only describe what they would do. Nothing is sent or changed."
              : "Starts a real execution of the published version for one record. Messages follow the normal sandbox/live rules."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5 sm:grid-cols-[160px_1fr] sm:items-end sm:gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="run-type">Record type</Label>
              <NativeSelect
                id="run-type"
                value={entityType}
                onChange={(e) => {
                  setEntityType(e.target.value as typeof entityType);
                  setPicked(null);
                  setResults([]);
                }}
              >
                <option value="lead">Lead</option>
                <option value="contact">Contact</option>
                <option value="deal">Deal</option>
                <option value="none">No record</option>
              </NativeSelect>
            </div>
            {entityType !== "none" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="run-search">Find {entityType}</Label>
                <Input id="run-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type a name or email…" />
              </div>
            ) : null}
          </div>
          {entityType !== "none" && (results.length || searching) ? (
            <ul className="max-h-40 overflow-y-auto rounded-md border text-sm">
              {searching ? (
                <li className="p-2">
                  <Spinner />
                </li>
              ) : null}
              {results.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setPicked(r)} className={cn("flex w-full gap-2 px-3 py-1.5 text-left hover:bg-accent", picked?.id === r.id && "bg-accent font-medium")}>
                    {r.title}
                    <span className="truncate text-xs text-muted-foreground">{r.subtitle}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {issues.length ? (
            <FormMessage type="error">
              Fix these problems first:
              <ul className="list-disc pl-5">
                {issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </FormMessage>
          ) : null}
          {steps ? (
            <ol className="grid gap-2" aria-label="Test run steps">
              {steps.map((s, i) => (
                <li key={s.nodeKey} className="rounded-md border p-2.5 text-sm">
                  <p className="flex items-center gap-2 font-medium">
                    {s.status === "completed" ? <CheckCircle2Icon className="size-4 text-success" /> : s.status === "skipped" ? <CircleDashedIcon className="size-4 text-muted-foreground" /> : <XCircleIcon className="size-4 text-destructive" />}
                    {i + 1}. {s.label}
                    <span className="text-xs font-normal text-muted-foreground">{s.status}</span>
                  </p>
                  {s.error ? <p className="mt-1 text-xs text-destructive">{s.error}</p> : null}
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 text-[11px] leading-snug whitespace-pre-wrap">{JSON.stringify(s.output, null, 2)}</pre>
                </li>
              ))}
            </ol>
          ) : null}
          {liveId ? (
            <FormMessage type="success">
              Execution started.{" "}
              <Link className="font-medium underline" href={`/automations/${workflowId}/executions?e=${liveId}`}>
                Follow it in the execution history
              </Link>
              .
            </FormMessage>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button disabled={pending || (entityType !== "none" && !picked)} onClick={go}>
            {pending ? <Spinner /> : null}
            {mode === "test" ? "Run test" : "Start execution"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

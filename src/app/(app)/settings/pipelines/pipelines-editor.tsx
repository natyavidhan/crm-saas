"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { StageEditor, type EditableStage } from "@/components/crm/stage-editor";
import { useServerAction } from "@/hooks/use-server-action";
import { deletePipelineAction, savePipelineAction } from "@/server/actions/config.actions";

interface P {
  id: string | null;
  name: string;
  isDefault: boolean;
  dealCount: number;
  stages: EditableStage[];
}

const TEMPLATE: EditableStage[] = [
  { key: "t1", name: "Qualification", color: "#6366f1", type: "OPEN", probability: 10 },
  { key: "t2", name: "Proposal", color: "#14b8a6", type: "OPEN", probability: 50 },
  { key: "t3", name: "Negotiation", color: "#f59e0b", type: "OPEN", probability: 75 },
  { key: "t4", name: "Closed Won", color: "#22c55e", type: "WON", probability: 100 },
  { key: "t5", name: "Closed Lost", color: "#ef4444", type: "LOST", probability: 0 },
];

export function PipelinesEditor({ pipelines }: { pipelines: P[] }) {
  const [creating, setCreating] = useState(false);
  return (
    <div className="grid max-w-4xl gap-6">
      {pipelines.map((p) => (
        <PipelineCard key={p.id} pipeline={p} />
      ))}
      {creating ? (
        <PipelineCard pipeline={{ id: null, name: "", isDefault: false, dealCount: 0, stages: TEMPLATE }} onDone={() => setCreating(false)} />
      ) : (
        <div>
          <Button variant="outline" onClick={() => setCreating(true)}>
            <PlusIcon />
            New pipeline
          </Button>
        </div>
      )}
    </div>
  );
}

function PipelineCard({ pipeline, onDone }: { pipeline: P; onDone?: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(pipeline.name);
  const [isDefault, setIsDefault] = useState(pipeline.isDefault);
  const [stages, setStages] = useState(pipeline.stages);
  const { pending, run } = useServerAction();
  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          {pipeline.id ? pipeline.name : "New pipeline"}
          {pipeline.isDefault ? <Badge variant="secondary">Default</Badge> : null}
          {pipeline.id ? <span className="text-xs font-normal text-muted-foreground">{pipeline.dealCount} deal(s)</span> : null}
        </span>
      }
      description="Each pipeline needs open stages plus exactly one Won and one Lost stage. Probabilities drive the weighted forecast."
      footer={
        <>
          {pipeline.id ? (
            <ConfirmButton
              variant="ghost"
              disabled={pending}
              title={`Delete ${pipeline.name}?`}
              description="Only pipelines without deals can be deleted."
              confirmLabel="Delete"
              destructive
              onConfirm={() => run(() => deletePipelineAction(pipeline.id!), { onSuccess: () => router.refresh() })}
            >
              Delete pipeline
            </ConfirmButton>
          ) : (
            <Button variant="ghost" onClick={onDone}>
              Cancel
            </Button>
          )}
          <Button
            disabled={pending}
            onClick={() =>
              run(
                () =>
                  savePipelineAction(pipeline.id, {
                    name,
                    isDefault,
                    stages: stages.map(({ id, name, color, type, probability }) => ({ id, name, color, type, probability: probability ?? 0 })),
                  }),
                {
                  onSuccess: () => {
                    onDone?.();
                    router.refresh();
                  },
                },
              )
            }
          >
            {pending ? <Spinner /> : null}
            Save pipeline
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="grid min-w-64 flex-1 gap-1.5">
            <Label htmlFor={`pname-${pipeline.id ?? "new"}`}>Name</Label>
            <Input id={`pname-${pipeline.id ?? "new"}`} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <Checkbox checked={isDefault} onCheckedChange={(v) => setIsDefault(v === true)} />
            Default pipeline
          </label>
        </div>
        <StageEditor stages={stages} onChange={setStages} withProbability />
      </div>
    </SectionCard>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SectionCard } from "@/components/shared/section-card";
import { StageEditor, type EditableStage } from "@/components/crm/stage-editor";
import { useServerAction } from "@/hooks/use-server-action";
import { saveLeadStagesAction } from "@/server/actions/config.actions";

export function LeadStagesForm({ stages: initial }: { stages: (EditableStage & { count: number })[] }) {
  const router = useRouter();
  const [stages, setStages] = useState<EditableStage[]>(initial);
  const { pending, run } = useServerAction();
  const counts = new Map(initial.map((s) => [s.id, s.count]));
  return (
    <SectionCard
      className="max-w-3xl"
      title="Lead stages"
      description="The qualification steps every lead moves through. Exactly one open stage is the default for new leads; Won/Lost stages mark the outcome."
      footer={
        <Button
          disabled={pending}
          onClick={() =>
            run(() => saveLeadStagesAction({ stages: stages.map(({ id, name, color, type, isDefault }) => ({ id, name, color, type, isDefault: Boolean(isDefault) })) }), {
              onSuccess: () => router.refresh(),
            })
          }
        >
          {pending ? <Spinner /> : null}
          Save stages
        </Button>
      }
    >
      <StageEditor stages={stages} onChange={setStages} withDefault />
      <p className="mt-3 text-xs text-muted-foreground">
        Stages that still contain leads can&apos;t be deleted.{" "}
        {initial.map((s) => `${s.name}: ${counts.get(s.id) ?? 0}`).join(" · ")}
      </p>
    </SectionCard>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { BanIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { cancelExecutionAction, retryExecutionAction } from "@/server/actions/workflow.actions";

export function ExecutionActions({ workflowId, executionId, status }: { workflowId: string; executionId: string; status: string }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  if (status === "FAILED") {
    return (
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => retryExecutionAction(workflowId, executionId), { onSuccess: () => router.refresh() })}>
        <RotateCcwIcon />
        Retry failed step
      </Button>
    );
  }
  if (["PENDING", "RUNNING", "WAITING"].includes(status)) {
    return (
      <ConfirmButton
        size="sm"
        variant="outline"
        disabled={pending}
        title="Cancel this execution?"
        description="Remaining steps (including waiting delays) will not run."
        confirmLabel="Cancel execution"
        destructive
        onConfirm={() => run(() => cancelExecutionAction(workflowId, executionId), { onSuccess: () => router.refresh() })}
      >
        <BanIcon />
        Cancel
      </ConfirmButton>
    );
  }
  return null;
}

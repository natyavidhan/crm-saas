"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckIcon, MoreHorizontalIcon, RotateCcwIcon, TrashIcon, TrophyIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteDealAction, markDealLostAction, markDealWonAction, moveDealAction, reopenDealAction } from "@/server/actions/deal.actions";
import { LostReasonDialog } from "../lost-reason-dialog";
import { cn } from "@/lib/utils";

export function DealStageBar({
  dealId,
  currentStageId,
  stages,
  lostReasons,
  canWrite,
}: {
  dealId: string;
  currentStageId: string;
  stages: { id: string; name: string; color: string; type: string }[];
  lostReasons: { id: string; name: string }[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [lostStage, setLostStage] = useState<string | null>(null);
  const currentIdx = stages.findIndex((s) => s.id === currentStageId);
  const current = stages[currentIdx];

  function move(stageId: string, extra: Record<string, unknown> = {}) {
    run(() => moveDealAction(dealId, { stageId, ...extra }), { success: "Stage updated.", onSuccess: () => router.refresh() });
  }

  return (
    <>
      <ol className="flex gap-1 overflow-x-auto" aria-label="Deal stages">
        {stages.map((s, i) => {
          const reached = current?.type === "OPEN" ? i <= currentIdx && s.type === "OPEN" : s.id === currentStageId || (s.type === "OPEN" && current?.type === "WON");
          const isCurrent = s.id === currentStageId;
          return (
            <li key={s.id} className="min-w-28 flex-1">
              <button
                type="button"
                disabled={!canWrite || pending || isCurrent}
                onClick={() => (s.type === "LOST" ? setLostStage(s.id) : move(s.id))}
                aria-current={isCurrent ? "step" : undefined}
                className={cn(
                  "flex w-full items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors enabled:hover:bg-accent disabled:cursor-default",
                  isCurrent && "border-transparent text-white",
                  !isCurrent && reached && "bg-muted",
                )}
                style={isCurrent ? { backgroundColor: s.color } : undefined}
              >
                {reached && !isCurrent ? <CheckIcon className="size-3" /> : null}
                <span className="truncate">{s.name}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <LostReasonDialog
        open={Boolean(lostStage)}
        reasons={lostReasons}
        onCancel={() => setLostStage(null)}
        onConfirm={(reasonId, note) => {
          if (lostStage) move(lostStage, { lostReasonId: reasonId, lostReasonNote: note });
          setLostStage(null);
        }}
      />
    </>
  );
}

export function DealOutcomeActions({
  dealId,
  status,
  lostReasons,
  canWrite,
  canDelete,
}: {
  dealId: string;
  status: string;
  lostReasons: { id: string; name: string }[];
  canWrite: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [lostOpen, setLostOpen] = useState(false);
  return (
    <>
      {canWrite && status === "OPEN" ? (
        <>
          <Button size="sm" className="bg-success text-white hover:bg-success/90" disabled={pending} onClick={() => run(() => markDealWonAction(dealId), { onSuccess: () => router.refresh() })}>
            <TrophyIcon />
            Won
          </Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setLostOpen(true)}>
            <XIcon />
            Lost
          </Button>
        </>
      ) : null}
      {canWrite && status !== "OPEN" ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => reopenDealAction(dealId), { onSuccess: () => router.refresh() })}>
          <RotateCcwIcon />
          Reopen
        </Button>
      ) : null}
      {canDelete ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label="More actions">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild variant="destructive">
              <ConfirmButton
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                title="Delete this deal?"
                description="The deal and its history are deleted permanently. Quotations and invoices are kept but unlinked."
                confirmLabel="Delete"
                destructive
                onConfirm={() =>
                  run(() => deleteDealAction(dealId), {
                    onSuccess: () => {
                      router.push("/deals");
                      router.refresh();
                    },
                  })
                }
              >
                <TrashIcon />
                Delete deal
              </ConfirmButton>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <LostReasonDialog
        open={lostOpen}
        reasons={lostReasons}
        onCancel={() => setLostOpen(false)}
        onConfirm={(reasonId, note) => {
          setLostOpen(false);
          run(() => markDealLostAction(dealId, reasonId, note), { onSuccess: () => router.refresh() });
        }}
      />
    </>
  );
}

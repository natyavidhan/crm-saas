"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { BanIcon, CopyIcon, PauseIcon, PencilIcon, PlayIcon, RefreshCwIcon, RocketIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { cancelCampaignAction, duplicateCampaignAction, launchCampaignAction, pauseCampaignAction, resumeCampaignAction, unscheduleCampaignAction } from "@/server/actions/campaign.actions";
import type { CampaignKind, CampaignStatusKey } from "@/components/campaigns/campaign-logic";

/** Lifecycle controls for a campaign that is no longer a draft. */
export function CampaignActions({ id, status, type, started, canManage }: { id: string; status: CampaignStatusKey; type: CampaignKind; started: boolean; canManage: boolean }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const refresh = () => router.refresh();
  const live = status === "RUNNING" || status === "PAUSED" || status === "SCHEDULED";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <AutoRefresh active={live} />
      <Button size="sm" variant="ghost" onClick={refresh} aria-label="Refresh results" title="Refresh results">
        <RefreshCwIcon />
      </Button>
      {canManage && status === "SCHEDULED" && !started ? (
        <>
          <ConfirmButton size="sm" disabled={pending} title="Launch now?" description="The campaign starts immediately instead of at the scheduled time." confirmLabel="Launch now" onConfirm={() => run(() => launchCampaignAction(id), { onSuccess: refresh })}>
            <RocketIcon /> Launch now
          </ConfirmButton>
          <ConfirmButton
            size="sm"
            variant="outline"
            disabled={pending}
            title="Unschedule and edit?"
            description="The campaign goes back to draft so you can change it. Nothing has been sent yet."
            confirmLabel="Unschedule"
            onConfirm={() => run(() => unscheduleCampaignAction(id), { onSuccess: refresh })}
          >
            <PencilIcon /> Unschedule
          </ConfirmButton>
        </>
      ) : null}
      {canManage && status === "RUNNING" ? (
        <ConfirmButton
          size="sm"
          variant="outline"
          disabled={pending}
          title="Pause this campaign?"
          description={
            type === "DRIP"
              ? "No further messages start and recipients stay at their current step. Messages still waiting for delivery are held until you resume."
              : "Messages still waiting for delivery are held until you resume."
          }
          confirmLabel="Pause"
          onConfirm={() => run(() => pauseCampaignAction(id), { success: (r) => (r.heldMessages ? `Campaign paused – ${r.heldMessages} queued message${r.heldMessages === 1 ? "" : "s"} held.` : "Campaign paused."), onSuccess: refresh })}
        >
          <PauseIcon /> Pause
        </ConfirmButton>
      ) : null}
      {canManage && status === "PAUSED" ? (
        <Button
          size="sm"
          disabled={pending}
          onClick={() =>
            run(() => resumeCampaignAction(id), {
              success: (r) => (r.releasedMessages ? `Campaign resumed – ${r.releasedMessages} held message${r.releasedMessages === 1 ? " is" : "s are"} released within about two minutes.` : "Campaign resumed."),
              onSuccess: refresh,
            })
          }
        >
          {pending ? <Spinner /> : <PlayIcon />} Resume
        </Button>
      ) : null}
      {canManage && live ? (
        <ConfirmButton
          size="sm"
          variant="outline"
          className="text-destructive"
          destructive
          disabled={pending}
          title="Cancel this campaign?"
          description="All remaining steps and undelivered messages are stopped for everyone, and automations can no longer enrol contacts. Results so far stay available. This can't be undone."
          confirmLabel="Cancel campaign"
          onConfirm={() =>
            run(() => cancelCampaignAction(id), {
              success: (r) => `Campaign cancelled – ${r.exitedRecipients} recipient${r.exitedRecipients === 1 ? "" : "s"} stopped, ${r.cancelledMessages} undelivered message${r.cancelledMessages === 1 ? "" : "s"} cancelled.`,
              onSuccess: refresh,
            })
          }
        >
          <BanIcon /> Cancel
        </ConfirmButton>
      ) : null}
      {canManage ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => duplicateCampaignAction(id), { onSuccess: (r) => router.push(`/campaigns/${r.id}`) })}>
          <CopyIcon /> Duplicate
        </Button>
      ) : null}
    </div>
  );
}

/** Refreshes server data periodically while a campaign is in progress (only when the tab is visible). */
function AutoRefresh({ active, intervalMs = 20_000 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs, router]);
  return null;
}

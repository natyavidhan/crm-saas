"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { disconnectGoogleAction } from "@/server/actions/calendar.actions";
import { RelativeTime } from "@/components/shared/relative-time";

export function GoogleCalendarControls({ mine }: { mine: { status: string; accountEmail: string | null; lastSyncAt: string | null; lastError: string | null } | null }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  if (mine && mine.status === "CONNECTED") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          Your calendar: <span className="font-medium">{mine.accountEmail ?? "connected"}</span>
          {mine.lastSyncAt ? <span className="text-muted-foreground"> · last sync <RelativeTime date={mine.lastSyncAt} /></span> : null}
          {mine.lastError ? <span className="text-destructive"> · last sync failed: {mine.lastError}</span> : null}
        </span>
        <ConfirmButton
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={pending}
          title="Disconnect your Google Calendar?"
          description="New and updated meetings will no longer be copied to your calendar. Existing events stay in Google Calendar."
          confirmLabel="Disconnect"
          onConfirm={() => run(() => disconnectGoogleAction(), { onSuccess: () => router.refresh() })}
        >
          Disconnect
        </ConfirmButton>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">{mine?.lastError ? `Your connection needs attention: ${mine.lastError}` : "Your calendar is not connected."}</span>
      <Button asChild size="sm" variant="outline" className="ml-auto">
        <Link href="/api/integrations/google/connect" prefetch={false} onClick={() => toast.info("Redirecting to Google…")}>
          Connect my Google Calendar
        </Link>
      </Button>
    </div>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { setOrganizationStatusAction } from "@/server/actions/platform.actions";

export function OrgStatusButton({ id, name, status }: { id: string; name: string; status: "ACTIVE" | "SUSPENDED" }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const suspending = status === "ACTIVE";
  return (
    <ConfirmButton
      size="sm"
      variant={suspending ? "ghost" : "outline"}
      disabled={pending}
      destructive={suspending}
      title={suspending ? `Suspend ${name}?` : `Reactivate ${name}?`}
      description={suspending ? "Members lose access immediately. Data is kept and automations stop matching new events." : "Members regain access."}
      confirmLabel={suspending ? "Suspend" : "Reactivate"}
      onConfirm={() => run(() => setOrganizationStatusAction(id, suspending ? "SUSPENDED" : "ACTIVE"), { onSuccess: () => router.refresh() })}
    >
      {suspending ? "Suspend" : "Reactivate"}
    </ConfirmButton>
  );
}

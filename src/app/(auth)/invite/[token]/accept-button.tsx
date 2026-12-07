"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { acceptInvitationAction } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export function AcceptInviteButton({ token, organizationName }: { token: string; organizationName: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="lg"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await acceptInvitationAction(token);
          if (!res.ok) {
            toast.error(res.error);
            return;
          }
          toast.success(`You joined ${organizationName}.`);
          router.push("/overview");
          router.refresh();
        })
      }
    >
      {pending ? <Spinner /> : null}
      Accept invitation
    </Button>
  );
}

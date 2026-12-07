"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createOrganizationAction } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { FormMessage } from "@/components/shared/form-message";

export function OnboardingForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name") ?? "");
        start(async () => {
          const res = await createOrganizationAction(name);
          if (!res.ok) setError(res.error);
          else {
            router.push("/overview");
            router.refresh();
          }
        });
      }}
    >
      {error ? <FormMessage type="error">{error}</FormMessage> : null}
      <div className="grid gap-1.5">
        <Label htmlFor="name">Organisation name</Label>
        <Input id="name" name="name" required minLength={2} autoFocus />
      </div>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <Spinner /> : null}
        Create organisation
      </Button>
    </form>
  );
}

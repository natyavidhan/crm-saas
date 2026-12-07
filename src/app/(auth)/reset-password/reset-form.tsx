"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { resetPasswordAction } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { FormMessage } from "@/components/shared/form-message";

export function ResetPasswordForm({ token }: { token: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const password = String(fd.get("password") ?? "");
    if (password !== String(fd.get("confirm") ?? "")) {
      setError("Passwords do not match.");
      return;
    }
    start(async () => {
      const res = await resetPasswordAction(token, password);
      if (!res.ok) setError(res.error);
      else router.push("/login?notice=reset");
    });
  }

  if (!token) return <FormMessage type="error">This reset link is incomplete. Request a new one.</FormMessage>;

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {error ? <FormMessage type="error">{error}</FormMessage> : null}
      <div className="grid gap-1.5">
        <Label htmlFor="password">New password</Label>
        <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={8} autoFocus />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="confirm">Confirm password</Label>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={8} />
      </div>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <Spinner /> : null}
        Update password
      </Button>
    </form>
  );
}

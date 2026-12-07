"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { toast } from "sonner";
import { loginAction, resendVerificationAction, type LoginState } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { FormMessage } from "@/components/shared/form-message";

export function LoginForm({ callbackUrl, defaultEmail }: { callbackUrl?: string; defaultEmail?: string }) {
  const [state, formAction, pending] = useActionState<LoginState, FormData>(loginAction, undefined);
  const [resending, startResend] = useTransition();
  const [email, setEmail] = useState(defaultEmail ?? "");

  function resend() {
    startResend(async () => {
      const res = await resendVerificationAction(state?.email ?? email);
      if (!res.ok) toast.error(res.error);
      else if (res.data.sandbox) toast.info("Email is in sandbox mode – the verification link was written to the server log.");
      else toast.success("If the account exists and is unverified, a new link is on its way.");
    });
  }

  return (
    <form action={formAction} className="grid gap-4" noValidate>
      <input type="hidden" name="callbackUrl" value={callbackUrl ?? ""} />
      {state?.error ? (
        <FormMessage type="error">
          {state.error}
          {state.code === "email_not_verified" ? (
            <Button type="button" variant="link" size="sm" className="h-auto p-0 pl-1" onClick={resend} disabled={resending}>
              Resend verification email
            </Button>
          ) : null}
        </FormMessage>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          <Link href="/forgot-password" className="text-xs text-muted-foreground hover:text-foreground">
            Forgot password?
          </Link>
        </div>
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </div>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <Spinner /> : null}
        Sign in
      </Button>
    </form>
  );
}

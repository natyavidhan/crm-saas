"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { forgotPasswordAction } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { FormMessage } from "@/components/shared/form-message";

export default function ForgotPasswordPage() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "");
    start(async () => {
      const res = await forgotPasswordAction(email);
      if (!res.ok) setResult({ type: "error", text: res.error });
      else if (res.data.sandbox)
        setResult({
          type: "info",
          text: "Platform email is in sandbox mode, so nothing was sent. If the account exists, the reset link was written to the server log.",
        });
      else setResult({ type: "success", text: "If an account exists for that email, a reset link is on its way." });
    });
  }

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Reset your password</h1>
        <p className="text-sm text-muted-foreground">Enter your account email and we&apos;ll send a reset link.</p>
      </div>
      {result ? <FormMessage type={result.type}>{result.text}</FormMessage> : null}
      <form onSubmit={onSubmit} className="grid gap-4">
        <div className="grid gap-1.5">
          <Label htmlFor="email">Email</Label>
          <Input id="email" name="email" type="email" autoComplete="email" required autoFocus />
        </div>
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? <Spinner /> : null}
          Send reset link
        </Button>
      </form>
      <p className="text-center text-sm text-muted-foreground">
        <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}

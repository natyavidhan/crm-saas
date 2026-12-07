"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { MailCheckIcon } from "lucide-react";
import { registerAction } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";

export function RegisterForm({ invite }: { invite?: { token: string; email: string; organizationName: string } }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [done, setDone] = useState<{ email: string; sandbox: boolean } | null>(null);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const input = {
      name: String(fd.get("name") ?? ""),
      email: invite?.email ?? String(fd.get("email") ?? ""),
      password: String(fd.get("password") ?? ""),
      organizationName: invite ? undefined : String(fd.get("organizationName") ?? ""),
      inviteToken: invite?.token,
    };
    start(async () => {
      setError(undefined);
      setFieldErrors({});
      const res = await registerAction(input);
      if (!res.ok) {
        setError(res.error);
        setFieldErrors(res.fieldErrors ?? {});
        return;
      }
      if (res.data.verificationRequired) {
        setDone({ email: input.email, sandbox: res.data.emailSandboxed });
      } else {
        router.push("/overview");
        router.refresh();
      }
    });
  }

  if (done) {
    return (
      <div className="grid gap-4 rounded-lg border bg-card p-6 text-sm">
        <MailCheckIcon className="size-6 text-muted-foreground" />
        <div className="grid gap-1">
          <h2 className="text-base font-semibold">Verify your email</h2>
          <p className="text-muted-foreground">
            We created your account for <span className="font-medium text-foreground">{done.email}</span>. Open the
            verification link to activate it.
          </p>
        </div>
        {done.sandbox ? (
          <FormMessage type="info">
            Platform email is in <strong>sandbox mode</strong> (PLATFORM_MAIL_TRANSPORT=log), so no email was sent. The
            verification link was written to the server log and <code>.data/outbox</code>.
          </FormMessage>
        ) : null}
        <Button asChild variant="outline">
          <Link href={`/login?email=${encodeURIComponent(done.email)}`}>Go to sign in</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      {error ? <FormMessage type="error">{error}</FormMessage> : null}
      <div className="grid gap-1.5">
        <Label htmlFor="name">Full name</Label>
        <Input id="name" name="name" autoComplete="name" required autoFocus aria-invalid={!!fieldErrors.name} />
        <FieldErrorText errors={fieldErrors.name} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="email">Work email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={invite?.email}
          readOnly={!!invite}
          aria-invalid={!!fieldErrors.email}
        />
        <FieldErrorText errors={fieldErrors.email} />
      </div>
      {invite ? null : (
        <div className="grid gap-1.5">
          <Label htmlFor="organizationName">Company / organisation name</Label>
          <Input id="organizationName" name="organizationName" required aria-invalid={!!fieldErrors.organizationName} />
          <FieldErrorText errors={fieldErrors.organizationName} />
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          aria-invalid={!!fieldErrors.password}
          aria-describedby="password-hint"
        />
        <p id="password-hint" className="text-xs text-muted-foreground">
          At least 8 characters. Avoid common passwords.
        </p>
        <FieldErrorText errors={fieldErrors.password} />
      </div>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <Spinner /> : null}
        {invite ? `Join ${invite.organizationName}` : "Create account"}
      </Button>
    </form>
  );
}

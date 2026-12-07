import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppSession } from "@/server/auth/session";
import { getInvitationPreview } from "@/server/services/auth.service";
import { getEnv } from "@/server/env";
import { FormMessage } from "@/components/shared/form-message";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Create account" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const { invite: inviteToken } = await searchParams;
  const session = await getAppSession();
  if (session && !inviteToken) redirect("/overview");

  const preview = inviteToken ? await getInvitationPreview(inviteToken) : null;
  const registrationOpen = getEnv().ALLOW_REGISTRATION;

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">
          {preview ? `Join ${preview.organizationName}` : "Create your workspace"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {preview
            ? `You've been invited as ${preview.roleName}.`
            : "Set up your organisation. You'll be its administrator."}
        </p>
      </div>
      {inviteToken && !preview ? (
        <FormMessage type="error">This invitation is invalid or has expired. Ask your administrator for a new one.</FormMessage>
      ) : null}
      {preview?.hasAccount ? (
        <FormMessage type="info">
          An account already exists for {preview.email}.{" "}
          <Link className="font-medium underline" href={`/login?callbackUrl=${encodeURIComponent(`/invite/${inviteToken}`)}`}>
            Sign in to accept the invitation
          </Link>
          .
        </FormMessage>
      ) : !preview && !registrationOpen ? (
        <FormMessage type="info">Self-service registration is disabled. Ask an administrator for an invitation.</FormMessage>
      ) : (
        <RegisterForm
          invite={preview ? { token: inviteToken!, email: preview.email, organizationName: preview.organizationName } : undefined}
        />
      )}
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}

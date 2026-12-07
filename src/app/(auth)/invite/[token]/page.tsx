import type { Metadata } from "next";
import Link from "next/link";
import { getAppSession } from "@/server/auth/session";
import { getInvitationPreview } from "@/server/services/auth.service";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/shared/form-message";
import { AcceptInviteButton } from "./accept-button";

export const metadata: Metadata = { title: "Invitation" };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [preview, session] = await Promise.all([getInvitationPreview(token), getAppSession()]);

  if (!preview) {
    return (
      <div className="grid gap-4">
        <h1 className="text-xl font-semibold tracking-tight">Invitation unavailable</h1>
        <FormMessage type="error">This invitation is invalid, was revoked, or has expired.</FormMessage>
        <Button asChild variant="outline">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </div>
    );
  }

  const callback = encodeURIComponent(`/invite/${token}`);
  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Join {preview.organizationName}</h1>
        <p className="text-sm text-muted-foreground">
          Invitation for <span className="font-medium text-foreground">{preview.email}</span> as {preview.roleName}.
        </p>
      </div>
      {session ? (
        session.user.email === preview.email ? (
          <AcceptInviteButton token={token} organizationName={preview.organizationName} />
        ) : (
          <FormMessage type="error">
            You&apos;re signed in as {session.user.email}. Sign out and sign in as {preview.email} to accept.
          </FormMessage>
        )
      ) : preview.hasAccount ? (
        <Button asChild size="lg">
          <Link href={`/login?callbackUrl=${callback}&email=${encodeURIComponent(preview.email)}`}>Sign in to accept</Link>
        </Button>
      ) : (
        <Button asChild size="lg">
          <Link href={`/register?invite=${encodeURIComponent(token)}`}>Create your account</Link>
        </Button>
      )}
    </div>
  );
}

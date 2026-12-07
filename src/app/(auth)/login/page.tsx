import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getAppSession } from "@/server/auth/session";
import { FormMessage } from "@/components/shared/form-message";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

const NOTICES: Record<string, { type: "success" | "info" | "error"; text: string }> = {
  verified: { type: "success", text: "Email verified. You can sign in now." },
  reset: { type: "success", text: "Password updated. Sign in with your new password." },
  "verify-failed": { type: "error", text: "That verification link is invalid or expired. Sign in to request a new one." },
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string; notice?: string; email?: string }>;
}) {
  const params = await searchParams;
  const session = await getAppSession();
  if (session) redirect(session.ctx ? "/overview" : "/onboarding");
  const notice = params.notice ? NOTICES[params.notice] : undefined;

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-muted-foreground">Welcome back. Sign in to your workspace.</p>
      </div>
      {notice ? <FormMessage type={notice.type}>{notice.text}</FormMessage> : null}
      <LoginForm callbackUrl={params.callbackUrl} defaultEmail={params.email} />
      <p className="text-center text-sm text-muted-foreground">
        New here?{" "}
        <Link href="/register" className="font-medium text-foreground underline-offset-4 hover:underline">
          Create an account
        </Link>
      </p>
    </div>
  );
}

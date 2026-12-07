import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { verifyEmailToken } from "@/server/services/auth.service";

export const metadata: Metadata = { title: "Verify email" };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  const result = token ? await verifyEmailToken(token) : { ok: false as const };
  redirect(result.ok ? "/login?notice=verified" : "/login?notice=verify-failed");
}

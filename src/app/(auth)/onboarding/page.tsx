import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUserSession } from "@/server/auth/session";
import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Create organisation" };

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const session = await requireUserSession();
  const { new: creatingAnother } = await searchParams;
  if (session.ctx && !creatingAnother) redirect("/overview");
  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Create an organisation</h1>
        <p className="text-sm text-muted-foreground">
          {session.ctx
            ? "Create another workspace. You'll be its administrator."
            : "You're not a member of any active organisation yet. Create one, or ask a teammate to invite you."}
        </p>
      </div>
      <OnboardingForm />
    </div>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { formatDistanceToNow } from "date-fns";
import { LaptopIcon, LogOutIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { SectionCard } from "@/components/shared/section-card";
import { FieldErrorText } from "@/components/shared/form-message";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import {
  changePasswordAction,
  revokeOtherSessionsAction,
  revokeSessionAction,
  updateProfileAction,
} from "@/server/actions/profile.actions";

const TIMEZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"];

export function ProfileForm({ profile }: { profile: { name: string; email: string; phone: string; jobTitle: string; timezone: string } }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const zones = TIMEZONES.includes(profile.timezone) ? TIMEZONES : [profile.timezone, ...TIMEZONES];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        run(() => updateProfileAction(Object.fromEntries(fd)), { onSuccess: () => router.refresh() });
      }}
    >
      <SectionCard
        title="Profile"
        description="How you appear to teammates."
        footer={
          <Button type="submit" disabled={pending}>
            {pending ? <Spinner /> : null}
            Save profile
          </Button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="name">Full name</Label>
            <Input id="name" name="name" defaultValue={profile.name} required aria-invalid={!!fieldErrors.name} />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" value={profile.email} readOnly disabled />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="phone">Phone</Label>
            <Input id="phone" name="phone" defaultValue={profile.phone} autoComplete="tel" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="jobTitle">Job title</Label>
            <Input id="jobTitle" name="jobTitle" defaultValue={profile.jobTitle} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="timezone">Time zone</Label>
            <NativeSelect id="timezone" name="timezone" defaultValue={profile.timezone}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </NativeSelect>
            <FieldErrorText errors={fieldErrors.timezone} />
          </div>
        </div>
      </SectionCard>
    </form>
  );
}

export function PasswordForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const { pending, run, fieldErrors } = useServerAction();
  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        run(() => changePasswordAction({ currentPassword: fd.get("currentPassword"), newPassword: fd.get("newPassword") }), {
          success: (d) => `Password changed. ${d.revokedSessions} other session(s) signed out.`,
          onSuccess: () => formRef.current?.reset(),
        });
      }}
    >
      <SectionCard
        title="Password"
        description="Changing your password signs out all other sessions."
        footer={
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? <Spinner /> : null}
            Change password
          </Button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="currentPassword">Current password</Label>
            <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
            <FieldErrorText errors={fieldErrors.currentPassword} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="newPassword">New password</Label>
            <Input id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={8} required />
            <FieldErrorText errors={fieldErrors.newPassword} />
          </div>
        </div>
      </SectionCard>
    </form>
  );
}

function describeAgent(ua: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
  return [browser, os].filter(Boolean).join(" on ");
}

export function SessionsList({
  sessions,
  currentSessionId,
}: {
  currentSessionId: string;
  sessions: { id: string; ipAddress: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string }[];
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const others = sessions.filter((s) => s.id !== currentSessionId).length;
  return (
    <SectionCard
      title="Active sessions"
      description="Devices currently signed in to your account."
      actions={
        <ConfirmButton
          variant="outline"
          size="sm"
          disabled={!others || pending}
          title="Sign out all other sessions?"
          description="Every other device will be signed out immediately."
          confirmLabel="Sign out others"
          onConfirm={() =>
            run(() => revokeOtherSessionsAction(), {
              success: (n) => `${n} session(s) signed out.`,
              onSuccess: () => router.refresh(),
            })
          }
        >
          Sign out other sessions
        </ConfirmButton>
      }
    >
      <ul className="divide-y">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
            <LaptopIcon className="size-4 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-sm font-medium">
                {describeAgent(s.userAgent)}
                {s.id === currentSessionId ? <Badge variant="secondary">This device</Badge> : null}
              </p>
              <p className="text-xs text-muted-foreground">
                {s.ipAddress ?? "Unknown IP"} · signed in {formatDistanceToNow(new Date(s.createdAt), { addSuffix: true })} · active{" "}
                {formatDistanceToNow(new Date(s.lastSeenAt), { addSuffix: true })}
              </p>
            </div>
            {s.id !== currentSessionId ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => run(() => revokeSessionAction(s.id), { onSuccess: () => router.refresh() })}
              >
                <LogOutIcon />
                Sign out
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

import type { Metadata } from "next";
import { requirePageSession } from "@/server/auth/session";
import { getProfile } from "@/server/services/user.service";
import { listActiveSessions } from "@/server/services/auth.service";
import { ProfileForm, PasswordForm, SessionsList } from "./profile-forms";

export const metadata: Metadata = { title: "Profile & security" };

export default async function ProfilePage() {
  const session = await requirePageSession();
  const [profile, sessions] = await Promise.all([getProfile(session.user.id), listActiveSessions(session.user.id)]);
  return (
    <div className="grid max-w-3xl gap-6">
      <ProfileForm
        profile={{
          name: profile.name,
          email: profile.email,
          phone: profile.phone ?? "",
          jobTitle: profile.jobTitle ?? "",
          timezone: profile.timezone,
        }}
      />
      <PasswordForm />
      <SessionsList
        currentSessionId={session.sessionId}
        sessions={sessions.map((s) => ({
          id: s.id,
          ipAddress: s.ipAddress,
          userAgent: s.userAgent,
          createdAt: s.createdAt.toISOString(),
          lastSeenAt: s.lastSeenAt.toISOString(),
        }))}
      />
    </div>
  );
}

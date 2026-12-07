"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAppSession } from "@/server/auth/session";
import { parseInput, publicAction } from "@/server/actions/action";
import { UnauthorizedError } from "@/server/errors";
import { updateProfile } from "@/server/services/user.service";
import { changePassword, revokeOtherSessions, revokeSession } from "@/server/services/auth.service";

async function requireUser() {
  const s = await getAppSession();
  if (!s) throw new UnauthorizedError();
  return s;
}

export async function updateProfileAction(input: unknown) {
  return publicAction(async () => {
    const s = await requireUser();
    await updateProfile(s.user.id, input);
    revalidatePath("/settings/profile");
    return null;
  }, "Profile saved.");
}

const passwordSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password."),
  newPassword: z.string().min(8, "Use at least 8 characters.").max(128),
});

export async function changePasswordAction(input: unknown) {
  return publicAction(async () => {
    const s = await requireUser();
    const data = parseInput(passwordSchema, input);
    return changePassword(s.user.id, data.currentPassword, data.newPassword, s.sessionId);
  });
}

export async function revokeSessionAction(sessionId: string) {
  return publicAction(async () => {
    const s = await requireUser();
    await revokeSession(s.user.id, String(sessionId));
    revalidatePath("/settings/profile");
    return null;
  }, "Session signed out.");
}

export async function revokeOtherSessionsAction() {
  return publicAction(async () => {
    const s = await requireUser();
    const count = await revokeOtherSessions(s.user.id, s.sessionId);
    revalidatePath("/settings/profile");
    return count;
  });
}

"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthError, CredentialsSignin } from "next-auth";
import { z } from "zod";
import { auth, signIn, signOut, unstable_update } from "@/auth";
import {
  acceptInvitation,
  createOrganizationForUser,
  registerAccount,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  revokeSession,
} from "@/server/services/auth.service";
import { enforceRateLimit, clientIp } from "@/server/security/rate-limit";
import { parseInput, publicAction, type ActionResult } from "@/server/actions/action";
import { UnauthorizedError } from "@/server/errors";

const LOGIN_MESSAGES: Record<string, string> = {
  invalid_credentials: "Incorrect email or password.",
  email_not_verified: "Verify your email address before signing in. Check your inbox or resend the link below.",
  account_locked: "Too many failed attempts. Your account is locked for 15 minutes.",
  account_disabled: "This account has been disabled. Contact your administrator.",
  rate_limited: "Too many sign-in attempts. Please wait a few minutes and try again.",
};

function safeCallback(url: unknown): string {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) return "/overview";
  return url;
}

export type LoginState = { error?: string; code?: string; email?: string } | undefined;

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const callbackUrl = safeCallback(formData.get("callbackUrl"));
  try {
    await signIn("credentials", { email, password, redirect: false });
  } catch (error) {
    if (error instanceof CredentialsSignin) {
      const code = error.code ?? "invalid_credentials";
      return { error: LOGIN_MESSAGES[code] ?? LOGIN_MESSAGES.invalid_credentials, code, email };
    }
    if (error instanceof AuthError) {
      console.error("[auth] sign-in failed:", error);
      return { error: "Sign-in failed. Please try again.", email };
    }
    throw error;
  }
  redirect(callbackUrl);
}

const registerSchema = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(100),
  email: z.string().trim().email("Enter a valid email.").max(320),
  password: z.string().min(8, "Use at least 8 characters.").max(128),
  organizationName: z.string().trim().max(120).optional(),
  inviteToken: z.string().max(200).optional(),
});

export async function registerAction(input: z.infer<typeof registerSchema>) {
  return publicAction(async () => {
    const data = parseInput(registerSchema, input);
    const h = await headers();
    const ip = clientIp(h);
    await enforceRateLimit(`register:${ip}`, 10, 60 * 60, "Too many sign-up attempts from this network. Try again later.");
    const result = await registerAccount(data, { ip, userAgent: h.get("user-agent") ?? undefined });
    if (!result.verificationRequired) {
      // Invited users (or deployments without verification) are signed in straight away.
      await signIn("credentials", { email: data.email, password: data.password, redirect: false });
    }
    return {
      verificationRequired: result.verificationRequired,
      emailSandboxed: result.verification ? !result.verification.delivered : false,
    };
  });
}

export async function resendVerificationAction(email: string): Promise<ActionResult<{ sandbox: boolean }>> {
  return publicAction(async () => {
    const h = await headers();
    await enforceRateLimit(`verify-resend:${clientIp(h)}`, 5, 15 * 60);
    return resendVerification(String(email ?? ""));
  });
}

export async function forgotPasswordAction(email: string): Promise<ActionResult<{ sandbox: boolean }>> {
  return publicAction(async () => {
    const h = await headers();
    await enforceRateLimit(`pwreset:${clientIp(h)}`, 5, 15 * 60);
    return requestPasswordReset(String(email ?? ""));
  });
}

export async function resetPasswordAction(token: string, password: string): Promise<ActionResult<null>> {
  return publicAction(async () => {
    const h = await headers();
    await enforceRateLimit(`pwreset-submit:${clientIp(h)}`, 10, 15 * 60);
    await resetPassword(String(token ?? ""), String(password ?? ""));
    return null;
  });
}

export async function logoutAction() {
  const session = await auth();
  if (session?.user?.id && session.sid) {
    await revokeSession(session.user.id, session.sid);
  }
  await signOut({ redirectTo: "/login" });
}

export async function switchOrganizationAction(organizationId: string): Promise<ActionResult<null>> {
  return publicAction(async () => {
    const session = await auth();
    if (!session?.user?.id) throw new UnauthorizedError();
    const updated = await unstable_update({ orgId: organizationId } as never);
    if (!updated || (updated as { orgId?: string }).orgId !== organizationId) {
      throw new UnauthorizedError("You are not a member of that organisation.");
    }
    return null;
  });
}

export async function acceptInvitationAction(token: string): Promise<ActionResult<null>> {
  return publicAction(async () => {
    const session = await auth();
    if (!session?.user?.id) throw new UnauthorizedError();
    const { organizationId } = await acceptInvitation(session.user.id, token);
    await unstable_update({ orgId: organizationId } as never);
    return null;
  });
}

export async function createOrganizationAction(name: string): Promise<ActionResult<null>> {
  return publicAction(async () => {
    const session = await auth();
    if (!session?.user?.id) throw new UnauthorizedError();
    const org = await createOrganizationForUser(session.user.id, String(name ?? ""));
    await unstable_update({ orgId: org.id } as never);
    return null;
  });
}

import { addDays, addHours, addMinutes } from "date-fns";
import { prisma } from "@/server/db";
import { getEnv, appUrl } from "@/server/env";
import { audit } from "@/server/audit";
import { randomToken, sha256 } from "@/server/security/crypto";
import { hashPassword, needsRehash, passwordPolicyError, verifyPassword } from "@/server/security/password";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import {
  invitationEmail,
  passwordResetEmail,
  sendPlatformEmail,
  verificationEmail,
  type PlatformSendResult,
} from "@/server/mail/platform-mailer";
import { createOrganizationDefaults } from "@/server/services/org-defaults";
import { getRoleByKey } from "@/server/rbac/roles";
import { ASSIGNABLE_ROLES, ROLE_DEFINITIONS, type RoleKey } from "@/server/rbac/permissions";
import { authorize, type Ctx } from "@/server/context";
import { normalizeEmail, slugify } from "@/lib/utils-shared";

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_FAILED_LOGINS = 10;
const LOCK_MINUTES = 15;

export class AuthFailure extends Error {
  constructor(public readonly code: "invalid_credentials" | "email_not_verified" | "account_locked" | "account_disabled") {
    super(code);
  }
}

async function uniqueOrgSlug(name: string): Promise<string> {
  const base = slugify(name, 40) || "org";
  for (let i = 0; i < 5; i++) {
    const candidate = i === 0 ? base : `${base}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "")}`;
    const exists = await prisma.organization.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!exists) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function createAuthToken(userId: string, type: "EMAIL_VERIFICATION" | "PASSWORD_RESET") {
  const token = randomToken(32);
  // Invalidate earlier unused tokens of the same type.
  await prisma.authToken.updateMany({
    where: { userId, type, usedAt: null },
    data: { usedAt: new Date() },
  });
  await prisma.authToken.create({
    data: {
      userId,
      type,
      tokenHash: sha256(token),
      expiresAt: type === "EMAIL_VERIFICATION" ? addHours(new Date(), 24) : addHours(new Date(), 1),
    },
  });
  return token;
}

export async function sendVerificationEmail(user: { id: string; email: string; name: string }): Promise<PlatformSendResult> {
  const token = await createAuthToken(user.id, "EMAIL_VERIFICATION");
  const url = appUrl(`/verify-email?token=${encodeURIComponent(token)}`);
  return sendPlatformEmail({ to: user.email, ...verificationEmail(user.name, url) });
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  organizationName?: string;
  inviteToken?: string;
}

/**
 * Creates a user. Without an invitation a new organisation is created with the user as
 * Organization Admin. With a valid invitation the user joins the inviting organisation and their
 * email is considered verified (they received the invitation link).
 */
export async function registerAccount(input: RegisterInput, meta: { ip?: string; userAgent?: string } = {}) {
  const env = getEnv();
  const email = normalizeEmail(input.email);
  if (!email) throw new ValidationError("Enter a valid email.", { email: ["Enter a valid email."] });
  const policy = passwordPolicyError(input.password, email);
  if (policy) throw new ValidationError(policy, { password: [policy] });

  const invitation = input.inviteToken ? await findValidInvitation(input.inviteToken) : null;
  if (input.inviteToken && !invitation) {
    throw new ValidationError("This invitation is invalid or has expired.");
  }
  if (invitation && invitation.email !== email) {
    throw new ValidationError("Use the email address the invitation was sent to.", {
      email: ["Use the email address the invitation was sent to."],
    });
  }
  if (!invitation && !env.ALLOW_REGISTRATION) {
    throw new ForbiddenError("Self-service registration is disabled. Ask an administrator for an invitation.");
  }
  if (!invitation && !input.organizationName?.trim()) {
    throw new ValidationError("Enter your organisation name.", { organizationName: ["Enter your organisation name."] });
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    throw new ConflictError("An account with this email already exists. Sign in instead.");
  }

  const passwordHash = await hashPassword(input.password);
  const verifyRequired = env.AUTH_REQUIRE_EMAIL_VERIFICATION && !invitation;

  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email,
        name: input.name.trim(),
        passwordHash,
        emailVerifiedAt: verifyRequired ? null : new Date(),
      },
    });

    let organizationId: string;
    if (invitation) {
      organizationId = invitation.organizationId;
      await tx.membership.create({
        data: { userId: user.id, organizationId, roleId: invitation.roleId },
      });
      await tx.invitation.update({ where: { id: invitation.id }, data: { acceptedAt: new Date() } });
    } else {
      const adminRole = await tx.role.findUnique({ where: { key: "ORG_ADMIN" } });
      if (!adminRole) throw new Error("Roles are not seeded. Run `npm run db:seed`.");
      const org = await tx.organization.create({
        data: { name: input.organizationName!.trim(), slug: await uniqueOrgSlug(input.organizationName!) },
      });
      organizationId = org.id;
      await tx.membership.create({ data: { userId: user.id, organizationId, roleId: adminRole.id } });
      await createOrganizationDefaults(tx, organizationId);
    }
    await tx.user.update({ where: { id: user.id }, data: { lastActiveOrgId: organizationId } });
    await audit(
      { organizationId, userId: user.id, ip: meta.ip, userAgent: meta.userAgent },
      invitation ? "member.joined" : "organization.created",
      { type: "User", id: user.id },
      undefined,
      tx,
    );
    return { user, organizationId };
  });

  let verification: PlatformSendResult | null = null;
  if (verifyRequired) {
    verification = await sendVerificationEmail(result.user);
  }
  return { userId: result.user.id, organizationId: result.organizationId, verificationRequired: verifyRequired, verification };
}

export async function verifyEmailToken(token: string) {
  const record = await prisma.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "EMAIL_VERIFICATION" || record.usedAt || record.expiresAt < new Date()) {
    return { ok: false as const };
  }
  await prisma.$transaction([
    prisma.authToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } }),
  ]);
  await audit({ organizationId: null, userId: record.userId }, "user.email_verified", { type: "User", id: record.userId });
  return { ok: true as const };
}

/** Always resolves the same way regardless of whether the account exists (no enumeration). */
export async function resendVerification(rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  if (!email) return { sandbox: false };
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.emailVerifiedAt) return { sandbox: false };
  const res = await sendVerificationEmail(user);
  return { sandbox: !res.delivered };
}

export async function requestPasswordReset(rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  if (!email) return { sandbox: false };
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.status !== "ACTIVE") return { sandbox: false };
  const token = await createAuthToken(user.id, "PASSWORD_RESET");
  const url = appUrl(`/reset-password?token=${encodeURIComponent(token)}`);
  const res = await sendPlatformEmail({ to: user.email, ...passwordResetEmail(user.name, url) });
  await audit({ organizationId: null, userId: user.id }, "user.password_reset_requested", { type: "User", id: user.id });
  return { sandbox: !res.delivered };
}

export async function resetPassword(token: string, newPassword: string) {
  const record = await prisma.authToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!record || record.type !== "PASSWORD_RESET" || record.usedAt || record.expiresAt < new Date()) {
    throw new ValidationError("This reset link is invalid or has expired. Request a new one.");
  }
  const policy = passwordPolicyError(newPassword, record.user.email);
  if (policy) throw new ValidationError(policy, { password: [policy] });
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction([
    prisma.authToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.user.update({
      where: { id: record.userId },
      data: {
        passwordHash,
        failedLoginCount: 0,
        lockedUntil: null,
        // Completing a reset proves control of the mailbox.
        emailVerifiedAt: record.user.emailVerifiedAt ?? new Date(),
      },
    }),
    prisma.userSession.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
  await audit({ organizationId: null, userId: record.userId }, "user.password_reset", { type: "User", id: record.userId });
}

/** Verifies credentials and opens a revocable session. Throws AuthFailure with a safe code. */
export async function authenticate(rawEmail: string, password: string, meta: { ip?: string; userAgent?: string }) {
  const email = normalizeEmail(rawEmail);
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  if (!user || !user.passwordHash) {
    // Equalise timing with the hashing path.
    await verifyPassword(password, "scrypt$32768$8$3$AAAAAAAAAAAAAAAAAAAAAA==$AAAA");
    throw new AuthFailure("invalid_credentials");
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) throw new AuthFailure("account_locked");
  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    const failed = user.failedLoginCount + 1;
    await prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginCount: failed,
        lockedUntil: failed >= MAX_FAILED_LOGINS ? addMinutes(new Date(), LOCK_MINUTES) : null,
      },
    });
    await audit({ organizationId: null, userId: user.id, ip: meta.ip, userAgent: meta.userAgent }, "auth.login_failed", { type: "User", id: user.id });
    throw new AuthFailure(failed >= MAX_FAILED_LOGINS ? "account_locked" : "invalid_credentials");
  }
  if (user.status !== "ACTIVE") throw new AuthFailure("account_disabled");
  if (getEnv().AUTH_REQUIRE_EMAIL_VERIFICATION && !user.emailVerifiedAt) throw new AuthFailure("email_not_verified");

  const memberships = await prisma.membership.findMany({
    where: { userId: user.id, status: "ACTIVE", organization: { status: "ACTIVE" } },
    select: { organizationId: true },
    orderBy: { joinedAt: "asc" },
  });
  const orgId =
    memberships.find((m) => m.organizationId === user.lastActiveOrgId)?.organizationId ??
    memberships[0]?.organizationId ??
    null;

  const session = await prisma.userSession.create({
    data: {
      userId: user.id,
      organizationId: orgId,
      ipAddress: meta.ip?.slice(0, 64),
      userAgent: meta.userAgent?.slice(0, 500),
      expiresAt: addDays(new Date(), SESSION_MAX_AGE_SECONDS / 86400),
    },
  });
  await prisma.user.update({
    where: { id: user.id },
    data: {
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: new Date(),
      ...(needsRehash(user.passwordHash) ? { passwordHash: await hashPassword(password) } : {}),
    },
  });
  await audit({ organizationId: orgId, userId: user.id, ip: meta.ip, userAgent: meta.userAgent }, "auth.login", { type: "User", id: user.id });
  return { user, sessionId: session.id, organizationId: orgId };
}

/** Session validity check used by the Auth.js jwt callback on every request. */
export async function validateSession(sessionId: string, userId: string) {
  const session = await prisma.userSession.findUnique({
    where: { id: sessionId },
    select: { userId: true, revokedAt: true, expiresAt: true, lastSeenAt: true, user: { select: { status: true } } },
  });
  if (!session || session.userId !== userId || session.revokedAt || session.expiresAt < new Date()) return false;
  if (session.user.status !== "ACTIVE") return false;
  if (Date.now() - session.lastSeenAt.getTime() > 5 * 60_000) {
    await prisma.userSession
      .update({ where: { id: sessionId }, data: { lastSeenAt: new Date() } })
      .catch((e: Error) => console.error("[auth] failed to touch session:", e.message));
  }
  return true;
}

export async function revokeSession(userId: string, sessionId: string) {
  await prisma.userSession.updateMany({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function revokeOtherSessions(userId: string, currentSessionId: string) {
  const res = await prisma.userSession.updateMany({
    where: { userId, revokedAt: null, id: { not: currentSessionId } },
    data: { revokedAt: new Date() },
  });
  return res.count;
}

export async function listActiveSessions(userId: string) {
  return prisma.userSession.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastSeenAt: "desc" },
    select: { id: true, ipAddress: true, userAgent: true, createdAt: true, lastSeenAt: true },
  });
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string, currentSessionId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new NotFoundError("User");
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    throw new ValidationError("Current password is incorrect.", { currentPassword: ["Current password is incorrect."] });
  }
  const policy = passwordPolicyError(newPassword, user.email);
  if (policy) throw new ValidationError(policy, { newPassword: [policy] });
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(newPassword) } });
  const revoked = await revokeOtherSessions(userId, currentSessionId);
  await audit({ organizationId: null, userId }, "user.password_changed", { type: "User", id: userId }, { revokedSessions: revoked });
  return { revokedSessions: revoked };
}

/** Creates an additional organisation for an existing user (onboarding / "new workspace"). */
export async function createOrganizationForUser(userId: string, name: string) {
  const trimmed = name.trim();
  if (trimmed.length < 2) throw new ValidationError("Enter an organisation name.", { name: ["Enter an organisation name."] });
  const adminRole = await getRoleByKey("ORG_ADMIN");
  const org = await prisma.$transaction(async (tx) => {
    const created = await tx.organization.create({ data: { name: trimmed, slug: await uniqueOrgSlug(trimmed) } });
    await tx.membership.create({ data: { userId, organizationId: created.id, roleId: adminRole.id } });
    await createOrganizationDefaults(tx, created.id);
    await tx.user.update({ where: { id: userId }, data: { lastActiveOrgId: created.id } });
    await audit({ organizationId: created.id, userId }, "organization.created", { type: "Organization", id: created.id }, undefined, tx);
    return created;
  });
  return org;
}

// ───────────────────────────── Invitations ─────────────────────────────

async function findValidInvitation(token: string) {
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: sha256(token) },
    include: { organization: { select: { id: true, name: true, status: true } }, role: true },
  });
  if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt < new Date()) return null;
  if (invitation.organization.status !== "ACTIVE") return null;
  return invitation;
}

export async function getInvitationPreview(token: string) {
  const inv = await findValidInvitation(token);
  if (!inv) return null;
  const existingUser = await prisma.user.findUnique({ where: { email: inv.email }, select: { id: true } });
  return {
    email: inv.email,
    organizationName: inv.organization.name,
    roleName: inv.role.name,
    hasAccount: Boolean(existingUser),
  };
}

export async function createInvitation(ctx: Ctx, rawEmail: string, roleKey: RoleKey) {
  authorize(ctx, "team.manage");
  const email = normalizeEmail(rawEmail);
  if (!email) throw new ValidationError("Enter a valid email.", { email: ["Enter a valid email."] });
  if (!ASSIGNABLE_ROLES.includes(roleKey)) throw new ValidationError("Choose a valid role.", { role: ["Choose a valid role."] });
  // Only Org Admins can invite other admins.
  if (roleKey === "ORG_ADMIN" && ctx.role !== "ORG_ADMIN" && ctx.role !== "SUPER_ADMIN" && ctx.role !== "SYSTEM") {
    throw new ForbiddenError("Only organisation admins can invite admins.");
  }
  const existingMember = await prisma.membership.findFirst({
    where: { organizationId: ctx.organizationId, user: { email } },
    select: { id: true },
  });
  if (existingMember) throw new ConflictError("This person is already a member of the organisation.");

  const role = await getRoleByKey(roleKey);
  const token = randomToken(32);
  await prisma.invitation.updateMany({
    where: { organizationId: ctx.organizationId, email, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const invitation = await prisma.invitation.create({
    data: {
      organizationId: ctx.organizationId,
      email,
      roleId: role.id,
      tokenHash: sha256(token),
      invitedById: ctx.userId,
      expiresAt: addDays(new Date(), 7),
    },
  });
  const [org, inviter] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true } }),
    ctx.userId ? prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }) : null,
  ]);
  const url = appUrl(`/invite/${encodeURIComponent(token)}`);
  const delivery = await sendPlatformEmail({
    to: email,
    ...invitationEmail(org.name, inviter?.name ?? "A teammate", ROLE_DEFINITIONS[roleKey].name, url),
  });
  await audit(ctx, "member.invited", { type: "Invitation", id: invitation.id }, { email, role: roleKey });
  return { invitationId: invitation.id, delivered: delivery.delivered, url: delivery.delivered ? undefined : url };
}

export async function acceptInvitation(userId: string, token: string) {
  const inv = await findValidInvitation(token);
  if (!inv) throw new ValidationError("This invitation is invalid or has expired.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.email !== inv.email) {
    throw new ForbiddenError(`This invitation was sent to ${inv.email}. Sign in with that account to accept it.`);
  }
  await prisma.$transaction(async (tx) => {
    await tx.membership.upsert({
      where: { userId_organizationId: { userId, organizationId: inv.organizationId } },
      update: { status: "ACTIVE", roleId: inv.roleId },
      create: { userId, organizationId: inv.organizationId, roleId: inv.roleId },
    });
    await tx.invitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } });
    await tx.user.update({
      where: { id: userId },
      data: { lastActiveOrgId: inv.organizationId, emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
    });
    await audit({ organizationId: inv.organizationId, userId }, "member.joined", { type: "User", id: userId }, undefined, tx);
  });
  return { organizationId: inv.organizationId };
}

export async function revokeInvitation(ctx: Ctx, invitationId: string) {
  authorize(ctx, "team.manage");
  const res = await prisma.invitation.updateMany({
    where: { id: invitationId, organizationId: ctx.organizationId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (res.count === 0) throw new NotFoundError("Invitation");
  await audit(ctx, "member.invitation_revoked", { type: "Invitation", id: invitationId });
}

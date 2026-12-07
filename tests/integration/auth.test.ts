import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  AuthFailure,
  acceptInvitation,
  authenticate,
  createInvitation,
  registerAccount,
  requestPasswordReset,
  resetPassword,
  revokeOtherSessions,
  validateSession,
  verifyEmailToken,
} from "@/server/services/auth.service";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { createOrgWithUsers, uid } from "./factories";
import { latestOutboxLink, tokenFromUrl } from "./helpers";

const PASSWORD = "Sup3r-secure-pass";

describe("registration and email verification", () => {
  it("creates an organisation with defaults and an admin membership", async () => {
    const email = `${uid("owner")}@test.local`;
    const res = await registerAccount({ name: "Owner", email, password: PASSWORD, organizationName: "Test Co" });
    expect(res.verificationRequired).toBe(true);
    expect(res.verification?.delivered).toBe(false); // sandbox transport

    const membership = await prisma.membership.findFirstOrThrow({
      where: { userId: res.userId },
      include: { role: true, organization: true },
    });
    expect(membership.role.key).toBe("ORG_ADMIN");
    expect(membership.organization.name).toBe("Test Co");
    const [stages, pipelines, taxRates] = await Promise.all([
      prisma.leadStage.count({ where: { organizationId: res.organizationId } }),
      prisma.pipeline.count({ where: { organizationId: res.organizationId } }),
      prisma.taxRate.count({ where: { organizationId: res.organizationId } }),
    ]);
    expect(stages).toBe(7);
    expect(pipelines).toBe(1);
    expect(taxRates).toBeGreaterThan(0);
  });

  it("blocks sign-in until the email is verified", async () => {
    const email = `${uid("verify")}@test.local`;
    await registerAccount({ name: "Verify Me", email, password: PASSWORD, organizationName: "Verify Co" });
    await expect(authenticate(email, PASSWORD, {})).rejects.toMatchObject({ code: "email_not_verified" });

    const link = await latestOutboxLink(email, "/verify-email");
    expect((await verifyEmailToken(tokenFromUrl(link))).ok).toBe(true);
    // Tokens are single-use.
    expect((await verifyEmailToken(tokenFromUrl(link))).ok).toBe(false);

    const session = await authenticate(email, PASSWORD, { ip: "127.0.0.1" });
    expect(session.sessionId).toBeTruthy();
    expect(await validateSession(session.sessionId, session.user.id)).toBe(true);
  });

  it("rejects duplicate accounts and weak passwords", async () => {
    const email = `${uid("dup")}@test.local`;
    await registerAccount({ name: "Dup", email, password: PASSWORD, organizationName: "Dup Co" });
    await expect(registerAccount({ name: "Dup", email: email.toUpperCase(), password: PASSWORD, organizationName: "X" })).rejects.toBeInstanceOf(ConflictError);
    await expect(registerAccount({ name: "Weak", email: `${uid("weak")}@test.local`, password: "password123", organizationName: "X" })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("credentials, lockout and sessions", () => {
  async function verifiedUser() {
    const email = `${uid("login")}@test.local`;
    const res = await registerAccount({ name: "Login", email, password: PASSWORD, organizationName: "Login Co" });
    await prisma.user.update({ where: { id: res.userId }, data: { emailVerifiedAt: new Date() } });
    return { email, userId: res.userId };
  }

  it("locks the account after repeated failures", async () => {
    const { email } = await verifiedUser();
    for (let i = 0; i < 9; i++) {
      await expect(authenticate(email, "wrong-password", {})).rejects.toMatchObject({ code: "invalid_credentials" });
    }
    await expect(authenticate(email, "wrong-password", {})).rejects.toMatchObject({ code: "account_locked" });
    // Even the right password is refused while locked.
    await expect(authenticate(email, PASSWORD, {})).rejects.toBeInstanceOf(AuthFailure);
  });

  it("does not reveal whether an email exists", async () => {
    await expect(authenticate(`${uid("nobody")}@test.local`, PASSWORD, {})).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("revokes other sessions and resets passwords via single-use links", async () => {
    const { email, userId } = await verifiedUser();
    const a = await authenticate(email, PASSWORD, {});
    const b = await authenticate(email, PASSWORD, {});
    expect(await revokeOtherSessions(userId, a.sessionId)).toBe(1);
    expect(await validateSession(b.sessionId, userId)).toBe(false);
    expect(await validateSession(a.sessionId, userId)).toBe(true);

    await requestPasswordReset(email);
    const token = tokenFromUrl(await latestOutboxLink(email, "/reset-password"));
    await resetPassword(token, "An0ther-strong-pass");
    expect(await validateSession(a.sessionId, userId)).toBe(false); // all sessions revoked
    await expect(resetPassword(token, "Yet-another-pass-1")).rejects.toBeInstanceOf(ValidationError);
    await expect(authenticate(email, PASSWORD, {})).rejects.toMatchObject({ code: "invalid_credentials" });
    expect((await authenticate(email, "An0ther-strong-pass", {})).sessionId).toBeTruthy();
  });
});

describe("team invitations", () => {
  it("lets admins invite and new users join with the invited role", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN", "SALES_EXECUTIVE"]);
    await expect(createInvitation(users.SALES_EXECUTIVE.ctx, "x@test.local", "SALES_EXECUTIVE")).rejects.toBeInstanceOf(ForbiddenError);

    const email = `${uid("invitee")}@test.local`;
    const invite = await createInvitation(users.ORG_ADMIN.ctx, email, "MARKETING_EXECUTIVE");
    expect(invite.delivered).toBe(false);
    const token = tokenFromUrl(invite.url!);

    await expect(registerAccount({ name: "Wrong", email: `${uid("other")}@test.local`, password: PASSWORD, inviteToken: token })).rejects.toBeInstanceOf(ValidationError);
    const res = await registerAccount({ name: "Invitee", email, password: PASSWORD, inviteToken: token });
    expect(res.organizationId).toBe(org.id);
    expect(res.verificationRequired).toBe(false);
    const m = await prisma.membership.findFirstOrThrow({ where: { userId: res.userId }, include: { role: true } });
    expect(m.role.key).toBe("MARKETING_EXECUTIVE");
    // The invitation cannot be reused.
    await expect(registerAccount({ name: "Again", email, password: PASSWORD, inviteToken: token })).rejects.toBeInstanceOf(ValidationError);
  });

  it("lets existing users accept invitations only for their own email", async () => {
    const { org, users } = await createOrgWithUsers(["ORG_ADMIN"]);
    const other = await createOrgWithUsers(["SALES_EXECUTIVE", "SUPPORT_EXECUTIVE"]);
    const invite = await createInvitation(users.ORG_ADMIN.ctx, other.users.SALES_EXECUTIVE.email, "SALES_MANAGER");
    const token = tokenFromUrl(invite.url!);
    await expect(acceptInvitation(other.users.SUPPORT_EXECUTIVE.id, token)).rejects.toBeInstanceOf(ForbiddenError);
    const accepted = await acceptInvitation(other.users.SALES_EXECUTIVE.id, token);
    expect(accepted.organizationId).toBe(org.id);
  });
});

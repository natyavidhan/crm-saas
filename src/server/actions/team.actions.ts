"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseInput, withCtx } from "@/server/actions/action";
import { createInvitation, revokeInvitation } from "@/server/services/auth.service";
import { changeMemberRole, removeMember, setMemberStatus, updateMemberDistribution } from "@/server/services/team.service";
import { ROLE_KEYS, type RoleKey } from "@/server/rbac/permissions";

const inviteSchema = z.object({ email: z.string().trim().email("Enter a valid email."), role: z.enum(ROLE_KEYS) });

export async function inviteMemberAction(input: unknown) {
  return withCtx(async (ctx) => {
    const data = parseInput(inviteSchema, input);
    const res = await createInvitation(ctx, data.email, data.role);
    revalidatePath("/team");
    return res;
  });
}

export async function revokeInvitationAction(id: string) {
  return withCtx(async (ctx) => {
    await revokeInvitation(ctx, String(id));
    revalidatePath("/team");
    return null;
  }, "Invitation revoked.");
}

export async function changeMemberRoleAction(membershipId: string, role: string) {
  return withCtx(async (ctx) => {
    await changeMemberRole(ctx, String(membershipId), role as RoleKey);
    revalidatePath("/team");
    return null;
  }, "Role updated.");
}

export async function setMemberStatusAction(membershipId: string, status: "ACTIVE" | "SUSPENDED") {
  return withCtx(async (ctx) => {
    await setMemberStatus(ctx, String(membershipId), status === "SUSPENDED" ? "SUSPENDED" : "ACTIVE");
    revalidatePath("/team");
    return null;
  }, status === "SUSPENDED" ? "Member suspended." : "Member reactivated.");
}

export async function removeMemberAction(membershipId: string, reassignToUserId?: string | null) {
  return withCtx(async (ctx) => {
    await removeMember(ctx, String(membershipId), reassignToUserId ? String(reassignToUserId) : null);
    revalidatePath("/team");
    return null;
  }, "Member removed.");
}

export async function updateMemberDistributionAction(membershipId: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateMemberDistribution(ctx, String(membershipId), input);
    revalidatePath("/team");
    revalidatePath("/settings/distribution");
    return null;
  }, "Availability updated.");
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listMembers, listPendingInvitations } from "@/server/services/team.service";
import { PageHeader } from "@/components/shared/page-header";
import { ASSIGNABLE_ROLES, ROLE_DEFINITIONS } from "@/server/rbac/permissions";
import { TeamView } from "./team-view";

export const metadata: Metadata = { title: "Team" };

export default async function TeamPage() {
  const { ctx, user } = await requirePageSession();
  if (!can(ctx, "team.read")) notFound();
  const [members, invitations] = await Promise.all([listMembers(ctx), listPendingInvitations(ctx)]);
  const canManage = can(ctx, "team.manage");
  const canDistribute = can(ctx, "distribution.manage") || canManage;

  return (
    <>
      <PageHeader
        title="Team"
        description={`${members.filter((m) => m.status === "ACTIVE").length} active members · roles control what each person can see and do.`}
      />
      <TeamView
        currentUserId={user.id}
        canManage={canManage}
        canDistribute={canDistribute}
        roles={ASSIGNABLE_ROLES.map((key) => ({ key, name: ROLE_DEFINITIONS[key].name, description: ROLE_DEFINITIONS[key].description }))}
        members={members.map((m) => ({
          ...m,
          unavailableUntil: m.unavailableUntil?.toISOString() ?? null,
          lastLoginAt: m.lastLoginAt?.toISOString() ?? null,
          joinedAt: m.joinedAt.toISOString(),
        }))}
        invitations={invitations.map((i) => ({
          id: i.id,
          email: i.email,
          roleName: i.role.name,
          invitedBy: i.invitedBy?.name ?? null,
          expiresAt: i.expiresAt.toISOString(),
          createdAt: i.createdAt.toISOString(),
        }))}
      />
    </>
  );
}

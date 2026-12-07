import { z } from "zod";
import type { AssignmentRule, AssignmentStrategy, Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb, type TenantDb, type TenantTx } from "@/server/db";
import { authorize, type Ctx } from "@/server/context";
import { evaluateGroup, type ConditionGroup } from "@/server/automation/conditions";
import { parseInput } from "@/server/validation";
import { NotFoundError, ValidationError } from "@/server/errors";
import { audit } from "@/server/audit";

export interface AssignmentDecision {
  userId: string | null;
  ruleId: string | null;
  ruleName: string | null;
  strategy: AssignmentStrategy | null;
  reason: string;
}

interface Candidate {
  userId: string;
  name: string;
  territories: string[];
  openLeads: number;
  maxOpenLeads: number | null;
}

const SALES_ROLES = ["SALES_EXECUTIVE", "SALES_MANAGER"];

/** Lead attributes visible to assignment conditions. */
export async function leadConditionContext(db: TenantDb | TenantTx, leadId: string) {
  const lead = await db.lead.findFirst({
    where: { id: leadId },
    include: {
      source: { select: { id: true, name: true } },
      stage: { select: { name: true } },
      tags: { select: { tag: { select: { name: true } } } },
    },
  });
  if (!lead) return null;
  return {
    lead: {
      ...lead,
      ...((lead.customFields as Record<string, unknown>) ?? {}),
      customFields: lead.customFields,
      source: lead.source?.name ?? null,
      sourceId: lead.sourceId,
      stage: lead.stage.name,
      tags: lead.tags.map((t) => t.tag.name),
      estimatedValue: lead.estimatedValue ? Number(lead.estimatedValue) : null,
    },
  };
}

async function eligibleCandidates(db: TenantDb | TenantTx, organizationId: string, rule: { members: { userId: string }[] }): Promise<Candidate[]> {
  const now = new Date();
  const memberships = await prisma.membership.findMany({
    where: {
      organizationId,
      status: "ACTIVE",
      ...(rule.members.length ? { userId: { in: rule.members.map((m) => m.userId) } } : { role: { key: { in: SALES_ROLES } } }),
      OR: [{ isAvailable: true }, { unavailableUntil: { lt: now } }],
    },
    select: { userId: true, territories: true, maxOpenLeads: true, user: { select: { name: true } } },
    orderBy: { userId: "asc" },
  });
  if (!memberships.length) return [];
  const counts = await db.lead.groupBy({
    by: ["ownerId"],
    where: { ownerId: { in: memberships.map((m) => m.userId) }, status: "ACTIVE" },
    _count: { _all: true },
  });
  const countMap = new Map(counts.map((c) => [c.ownerId, c._count._all]));
  return memberships
    .map((m) => ({
      userId: m.userId,
      name: m.user.name,
      territories: m.territories,
      openLeads: countMap.get(m.userId) ?? 0,
      maxOpenLeads: m.maxOpenLeads,
    }))
    .filter((c) => c.maxOpenLeads === null || c.openLeads < c.maxOpenLeads);
}

function nextRoundRobin(candidates: Candidate[], lastUserId: string | null): Candidate {
  const sorted = [...candidates].sort((a, b) => a.userId.localeCompare(b.userId));
  if (!lastUserId) return sorted[0]!;
  return sorted.find((c) => c.userId > lastUserId) ?? sorted[0]!;
}

interface RuleConfig {
  sourceMappings?: { sourceId: string; userIds: string[] }[];
}

/**
 * Decides who should own a lead by evaluating active assignment rules in priority order.
 * Must run inside a transaction: round-robin pointers are locked with SELECT … FOR UPDATE so
 * concurrent submissions never pick the same pointer value.
 */
export async function decideAssignee(tx: TenantTx, ctx: Ctx, leadId: string): Promise<AssignmentDecision> {
  const context = await leadConditionContext(tx, leadId);
  if (!context) throw new NotFoundError("Lead");
  const rules = await tx.assignmentRule.findMany({
    where: { isActive: true },
    include: { members: { select: { userId: true } } },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
  });

  for (const rule of rules) {
    const conditions = rule.conditions as unknown as ConditionGroup | ConditionGroup["conditions"];
    const group: ConditionGroup = Array.isArray(conditions) ? { match: "all", conditions } : conditions;
    if (!evaluateGroup(group, context)) continue;

    if (rule.strategy === "MANUAL") {
      return { userId: null, ruleId: rule.id, ruleName: rule.name, strategy: rule.strategy, reason: `Rule "${rule.name}" requires manual assignment` };
    }

    // Serialise pointer updates for this rule.
    await tx.$queryRaw`SELECT id FROM "AssignmentRule" WHERE id = ${rule.id} FOR UPDATE`;
    const fresh = await tx.assignmentRule.findFirstOrThrow({ where: { id: rule.id }, select: { lastAssignedUserId: true } });
    let candidates = await eligibleCandidates(tx, ctx.organizationId, rule);

    if (rule.strategy === "LOCATION") {
      const places = [context.lead.city, context.lead.state, context.lead.country]
        .filter((p): p is string => Boolean(p))
        .map((p) => p.trim().toLowerCase());
      candidates = candidates.filter((c) => c.territories.some((t) => places.includes(t)));
    } else if (rule.strategy === "SOURCE") {
      const mapping = ((rule.config as RuleConfig).sourceMappings ?? []).find((m) => m.sourceId === context.lead.sourceId);
      candidates = mapping ? candidates.filter((c) => mapping.userIds.includes(c.userId)) : [];
    }
    if (!candidates.length) continue;

    let chosen: Candidate;
    if (rule.strategy === "WORKLOAD") {
      const min = Math.min(...candidates.map((c) => c.openLeads));
      chosen = nextRoundRobin(candidates.filter((c) => c.openLeads === min), fresh.lastAssignedUserId);
    } else {
      chosen = nextRoundRobin(candidates, fresh.lastAssignedUserId);
    }
    await tx.assignmentRule.update({ where: { id: rule.id }, data: { lastAssignedUserId: chosen.userId } });
    const label: Record<AssignmentStrategy, string> = {
      ROUND_ROBIN: "round robin",
      WORKLOAD: "lowest workload",
      LOCATION: "location match",
      SOURCE: "source mapping",
      RULE_BASED: "custom rule",
      MANUAL: "manual",
    };
    return {
      userId: chosen.userId,
      ruleId: rule.id,
      ruleName: rule.name,
      strategy: rule.strategy,
      reason: `Assigned to ${chosen.name} by "${rule.name}" (${label[rule.strategy]})`,
    };
  }
  return { userId: null, ruleId: null, ruleName: null, strategy: null, reason: "No assignment rule matched; lead left unassigned" };
}

// ───────────────────────────── Rule management ─────────────────────────────

const conditionSchema = z.object({
  field: z.string().min(1).max(100),
  operator: z.string().min(1).max(40),
  value: z.unknown().optional(),
});

export const ruleSchema = z.object({
  name: z.string().trim().min(2).max(100),
  strategy: z.enum(["ROUND_ROBIN", "WORKLOAD", "LOCATION", "SOURCE", "RULE_BASED", "MANUAL"]),
  isActive: z.boolean().default(true),
  conditions: z.object({ match: z.enum(["all", "any"]), conditions: z.array(conditionSchema).max(20) }).default({ match: "all", conditions: [] }),
  memberIds: z.array(z.string()).max(200).default([]),
  sourceMappings: z.array(z.object({ sourceId: z.string(), userIds: z.array(z.string()).min(1) })).max(50).default([]),
});

export async function listAssignmentRules(ctx: Ctx) {
  authorize(ctx, ["distribution.manage", "settings.manage"]);
  return tenantDb(ctx.organizationId).assignmentRule.findMany({
    include: { members: { include: { user: { select: { id: true, name: true } } } } },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
  });
}

async function validateMembers(ctx: Ctx, userIds: string[]) {
  if (!userIds.length) return;
  const count = await prisma.membership.count({ where: { organizationId: ctx.organizationId, userId: { in: userIds } } });
  if (count !== new Set(userIds).size) throw new ValidationError("Some selected members are not part of this organisation.");
}

export async function saveAssignmentRule(ctx: Ctx, id: string | null, input: unknown) {
  authorize(ctx, ["distribution.manage", "settings.manage"]);
  const data = parseInput(ruleSchema, input);
  const allUsers = [...data.memberIds, ...data.sourceMappings.flatMap((m) => m.userIds)];
  await validateMembers(ctx, allUsers);
  if (data.strategy === "SOURCE" && data.sourceMappings.length === 0) {
    throw new ValidationError("Map at least one lead source to team members.");
  }
  if (data.sourceMappings.length) {
    const sources = await tenantDb(ctx.organizationId).leadSource.count({ where: { id: { in: data.sourceMappings.map((m) => m.sourceId) } } });
    if (sources !== new Set(data.sourceMappings.map((m) => m.sourceId)).size) throw new ValidationError("Unknown lead source.");
  }
  const db = tenantDb(ctx.organizationId);
  const payload = {
    name: data.name,
    strategy: data.strategy,
    isActive: data.isActive,
    conditions: data.conditions as unknown as Prisma.InputJsonValue,
    config: { sourceMappings: data.sourceMappings } as Prisma.InputJsonValue,
  };
  const rule = await db.$transaction(async (tx) => {
    let r: AssignmentRule;
    if (id) {
      const existing = await tx.assignmentRule.findFirst({ where: { id } });
      if (!existing) throw new NotFoundError("Rule");
      r = await tx.assignmentRule.update({ where: { id }, data: payload });
      await tx.assignmentRuleMember.deleteMany({ where: { ruleId: id } });
    } else {
      const max = await tx.assignmentRule.aggregate({ _max: { priority: true } });
      r = await tx.assignmentRule.create({ data: { ...payload, priority: (max._max.priority ?? 0) + 10 } as never });
    }
    if (data.memberIds.length) {
      await tx.assignmentRuleMember.createMany({ data: [...new Set(data.memberIds)].map((userId) => ({ ruleId: r.id, userId })) });
    }
    return r;
  });
  await audit(ctx, id ? "assignment_rule.updated" : "assignment_rule.created", { type: "AssignmentRule", id: rule.id }, { strategy: data.strategy });
  return rule;
}

export async function deleteAssignmentRule(ctx: Ctx, id: string) {
  authorize(ctx, ["distribution.manage", "settings.manage"]);
  const res = await tenantDb(ctx.organizationId).assignmentRule.deleteMany({ where: { id } });
  if (!res.count) throw new NotFoundError("Rule");
  await audit(ctx, "assignment_rule.deleted", { type: "AssignmentRule", id });
}

export async function reorderAssignmentRules(ctx: Ctx, orderedIds: string[]) {
  authorize(ctx, ["distribution.manage", "settings.manage"]);
  const db = tenantDb(ctx.organizationId);
  await db.$transaction(orderedIds.map((id, i) => db.assignmentRule.updateMany({ where: { id }, data: { priority: (i + 1) * 10 } })));
}

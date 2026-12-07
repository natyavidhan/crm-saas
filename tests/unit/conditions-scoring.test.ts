import { describe, expect, it } from "vitest";
import { evaluateCondition, evaluateGroup } from "@/server/automation/conditions";
import { computeLeadScore } from "@/server/services/lead-scoring";
import { sanitizeCustomFields } from "@/server/services/custom-field.service";
import { ValidationError } from "@/server/errors";

const ctx = {
  lead: {
    source: "Website Form",
    score: 72,
    city: "Pune",
    state: "Maharashtra",
    tags: ["Hot", "SME"],
    estimatedValue: 250000,
    createdAt: new Date(Date.now() - 3 * 86400000).toISOString(),
    email: "",
    customFields: { budget_range: "₹1L–5L" },
  },
};

describe("condition evaluator", () => {
  it("handles equality, membership and text operators case-insensitively", () => {
    expect(evaluateCondition({ field: "lead.source", operator: "equals", value: "website form" }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.state", operator: "in", value: ["Karnataka", "maharashtra"] }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.state", operator: "not_in", value: "Karnataka, Delhi" }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.city", operator: "starts_with", value: "pu" }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.customFields.budget_range", operator: "contains", value: "1L" }, ctx)).toBe(true);
  });

  it("treats arrays (tags) as sets", () => {
    expect(evaluateCondition({ field: "lead.tags", operator: "equals", value: "hot" }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.tags", operator: "not_equals", value: "VIP" }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.tags", operator: "in", value: ["VIP", "SME"] }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.tags", operator: "is_empty" }, ctx)).toBe(false);
  });

  it("compares numbers and dates", () => {
    expect(evaluateCondition({ field: "lead.score", operator: "gte", value: "70" }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.estimatedValue", operator: "lt", value: 100000 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: "lead.createdAt", operator: "within_last_days", value: 7 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.createdAt", operator: "older_than_days", value: 2 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.missing", operator: "gt", value: 1 }, ctx)).toBe(false);
  });

  it("evaluates all/any groups", () => {
    const conditions = [
      { field: "lead.score", operator: "gt" as const, value: 90 },
      { field: "lead.city", operator: "equals" as const, value: "Pune" },
    ];
    expect(evaluateGroup({ match: "all", conditions }, ctx)).toBe(false);
    expect(evaluateGroup({ match: "any", conditions }, ctx)).toBe(true);
    expect(evaluateGroup({ match: "all", conditions: [] }, ctx)).toBe(true);
    expect(evaluateCondition({ field: "lead.email", operator: "is_empty" }, ctx)).toBe(true);
  });
});

describe("lead scoring", () => {
  it("rewards complete, engaged, high-value leads and explains each factor", () => {
    const strong = computeLeadScore({
      email: "a@b.c",
      phone: "1",
      companyName: "X",
      jobTitle: "CEO",
      sourceName: "Referral",
      stageType: "OPEN",
      stageProgress: 1,
      estimatedValue: 1_500_000,
      activityCount: 10,
      inboundMessages: 3,
      lastActivityAt: new Date(),
    });
    expect(strong.score).toBe(100);
    expect(strong.factors.map((f) => f.label)).toContain("Source: Referral");
    const weak = computeLeadScore({ lastActivityAt: new Date(Date.now() - 40 * 86400000) });
    expect(weak.score).toBe(0);
    expect(weak.factors).toEqual([{ label: "No activity for 30+ days", points: -10 }]);
    expect(computeLeadScore({ email: "x", stageType: "LOST" }).score).toBe(0);
  });
});

describe("custom field sanitisation", () => {
  const defs = [
    { key: "budget", label: "Budget", type: "NUMBER" as const, options: [], required: true },
    { key: "tier", label: "Tier", type: "SELECT" as const, options: ["Gold", "Silver"], required: false },
    { key: "vip", label: "VIP", type: "BOOLEAN" as const, options: [], required: false },
    { key: "renewal", label: "Renewal", type: "DATE" as const, options: [], required: false },
  ];

  it("coerces and validates values and drops unknown keys", () => {
    expect(sanitizeCustomFields(defs, { budget: "1,50,000", tier: "Gold", vip: "on", renewal: "2027-01-15T00:00:00Z", hack: "x" })).toEqual({
      budget: 150000,
      tier: "Gold",
      vip: true,
      renewal: "2027-01-15",
    });
  });

  it("rejects invalid options and missing required values", () => {
    expect(() => sanitizeCustomFields(defs, { budget: 1, tier: "Bronze" })).toThrow(ValidationError);
    expect(() => sanitizeCustomFields(defs, { tier: "Gold" })).toThrow(/Budget is required/);
    expect(() => sanitizeCustomFields(defs, { budget: "abc" })).toThrow(/number/);
  });

  it("merges partial updates into existing values", () => {
    expect(sanitizeCustomFields(defs, { tier: "Silver" }, { partial: true, existing: { budget: 10, tier: "Gold" } })).toEqual({ budget: 10, tier: "Silver" });
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, ROLE_DEFINITIONS, ROLE_KEYS } from "@/server/rbac/permissions";
import { authorize, can, ownershipFilter, systemContext, type Ctx } from "@/server/context";
import { ForbiddenError } from "@/server/errors";
import { TENANT_MODELS } from "@/server/db";

function ctx(role: keyof typeof ROLE_DEFINITIONS, userId = "u1"): Ctx {
  return { organizationId: "o1", userId, role, permissions: new Set(ROLE_DEFINITIONS[role].permissions), actorType: "USER", isSuperAdmin: false };
}

describe("role definitions", () => {
  it("only reference known permissions", () => {
    for (const key of ROLE_KEYS) {
      for (const p of ROLE_DEFINITIONS[key].permissions) expect(ALL_PERMISSIONS).toContain(p);
    }
  });

  it("restrict platform administration to Super Admin", () => {
    for (const key of ROLE_KEYS) {
      expect(ROLE_DEFINITIONS[key].permissions.includes("platform.admin")).toBe(key === "SUPER_ADMIN");
    }
  });

  it("give each role a sensible scope", () => {
    expect(can(ctx("SALES_EXECUTIVE"), "leads.read.all")).toBe(false);
    expect(can(ctx("SALES_EXECUTIVE"), "leads.read.own")).toBe(true);
    expect(can(ctx("SALES_EXECUTIVE"), "team.manage")).toBe(false);
    expect(can(ctx("MARKETING_EXECUTIVE"), "campaigns.manage")).toBe(true);
    expect(can(ctx("MARKETING_EXECUTIVE"), "invoices.manage")).toBe(false);
    expect(can(ctx("SUPPORT_EXECUTIVE"), "inbox.read.all")).toBe(true);
    expect(can(ctx("SUPPORT_EXECUTIVE"), "deals.write")).toBe(false);
    expect(can(ctx("SALES_MANAGER"), "distribution.manage")).toBe(true);
    expect(can(ctx("ORG_ADMIN"), "integrations.manage")).toBe(true);
  });

  it("authorize() throws ForbiddenError", () => {
    expect(() => authorize(ctx("SALES_EXECUTIVE"), "settings.manage")).toThrow(ForbiddenError);
    expect(() => authorize(ctx("ORG_ADMIN"), "settings.manage")).not.toThrow();
  });

  it("builds record ownership filters", () => {
    expect(ownershipFilter(ctx("SALES_EXECUTIVE", "me"), "leads")).toEqual({ ownerId: "me" });
    expect(ownershipFilter(ctx("SALES_MANAGER"), "leads")).toEqual({});
    expect(ownershipFilter(ctx("SALES_EXECUTIVE", "me"), "deals")).toEqual({ ownerId: "me" });
    expect(() => ownershipFilter(ctx("MARKETING_EXECUTIVE"), "deals")).toThrow(ForbiddenError);
    expect(ownershipFilter(systemContext("o1"), "leads")).toEqual({});
  });
});

describe("tenant model registry", () => {
  it("matches every schema model that has an organizationId column", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const models = [...schema.matchAll(/model (\w+) \{([\s\S]*?)\n\}/g)];
    const withOrg = models.filter(([, , body]) => /\n\s+organizationId\s+String\b/.test(body!)).map(([, name]) => name!);
    const exempt = new Set(["UserSession"]); // per-user, organisation is informational only
    const expected = withOrg.filter((m) => !exempt.has(m)).sort();
    expect([...TENANT_MODELS].sort()).toEqual(expected);
  });
});

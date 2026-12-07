"use client";

import { createContext, useContext, useMemo } from "react";
import type { Permission } from "@/server/rbac/permissions";

export interface ClientAppContext {
  user: { id: string; name: string; email: string; image: string | null; isSuperAdmin: boolean; timezone: string };
  organization: { id: string; name: string; slug: string; currency: string; timezone: string };
  role: string;
  roleName: string;
  permissions: string[];
  memberships: { organizationId: string; organizationName: string; roleKey: string; roleName: string }[];
  /** AI provider connected and the user may use AI features. */
  aiEnabled: boolean;
}

const Ctx = createContext<(ClientAppContext & { can: (p: Permission | Permission[]) => boolean }) | null>(null);

export function AppContextProvider({ value, children }: { value: ClientAppContext; children: React.ReactNode }) {
  const memo = useMemo(() => {
    const set = new Set(value.permissions);
    return {
      ...value,
      can: (p: Permission | Permission[]) => (Array.isArray(p) ? p.some((x) => set.has(x)) : set.has(p)),
    };
  }, [value]);
  return <Ctx.Provider value={memo}>{children}</Ctx.Provider>;
}

export function useApp() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp must be used inside AppContextProvider");
  return ctx;
}

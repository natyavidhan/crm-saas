import { prisma } from "@/server/db";
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  ROLE_DEFINITIONS,
  ROLE_KEYS,
  type Permission,
  type RoleKey,
} from "@/server/rbac/permissions";

type Cache = { loadedAt: number; map: Map<string, Set<Permission>> };
const TTL_MS = 60_000;
const g = globalThis as unknown as { __crmRoleCache?: Cache };

/** Permission set for a role, loaded from the database (cached 60s) with code defaults as fallback. */
export async function permissionsForRole(roleKey: string): Promise<Set<Permission>> {
  const now = Date.now();
  if (!g.__crmRoleCache || now - g.__crmRoleCache.loadedAt > TTL_MS) {
    try {
      const roles = await prisma.role.findMany({
        select: { key: true, permissions: { select: { permission: { select: { key: true } } } } },
      });
      const map = new Map<string, Set<Permission>>();
      for (const role of roles) {
        map.set(
          role.key,
          new Set(
            role.permissions
              .map((rp) => rp.permission.key)
              .filter((k): k is Permission => k in PERMISSIONS),
          ),
        );
      }
      g.__crmRoleCache = { loadedAt: now, map };
    } catch (error) {
      console.error("[rbac] failed to load roles from database, using defaults:", (error as Error).message);
    }
  }
  const fromDb = g.__crmRoleCache?.map.get(roleKey);
  if (fromDb && fromDb.size > 0) return fromDb;
  const def = ROLE_DEFINITIONS[roleKey as RoleKey];
  return new Set(def ? def.permissions : []);
}

export function clearRoleCache() {
  g.__crmRoleCache = undefined;
}

/** Idempotently writes the role/permission catalogue into the database. */
export async function syncRbac(client = prisma) {
  for (const key of ALL_PERMISSIONS) {
    await client.permission.upsert({
      where: { key },
      update: { description: PERMISSIONS[key] },
      create: { key, description: PERMISSIONS[key] },
    });
  }
  const permissionRows = await client.permission.findMany({ select: { id: true, key: true } });
  const idByKey = new Map(permissionRows.map((p) => [p.key, p.id]));

  for (const key of ROLE_KEYS) {
    const def = ROLE_DEFINITIONS[key];
    const role = await client.role.upsert({
      where: { key },
      update: { name: def.name, description: def.description, rank: def.rank, isSystem: true },
      create: { key, name: def.name, description: def.description, rank: def.rank, isSystem: true },
    });
    await client.rolePermission.deleteMany({ where: { roleId: role.id } });
    await client.rolePermission.createMany({
      data: def.permissions.map((p) => ({ roleId: role.id, permissionId: idByKey.get(p)! })),
      skipDuplicates: true,
    });
  }
  clearRoleCache();
}

export async function getRoleByKey(key: RoleKey) {
  const role = await prisma.role.findUnique({ where: { key } });
  if (!role) throw new Error(`Role ${key} missing – run the database seed (npm run db:seed).`);
  return role;
}

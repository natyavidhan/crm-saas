import { prisma } from "@/server/db";
import { getRedis } from "@/server/redis";

export const dynamic = "force-dynamic";

/** Liveness/readiness probe for load balancers and container health checks. */
export async function GET() {
  const checks = await Promise.allSettled([prisma.$queryRaw`SELECT 1`, getRedis().ping()]);
  const [database, redis] = checks.map((c) => c.status === "fulfilled");
  const ok = database && redis;
  if (!ok) console.error("[health] failing:", checks.map((c) => (c.status === "rejected" ? String(c.reason) : "ok")).join(" | "));
  return Response.json({ ok, database, redis }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

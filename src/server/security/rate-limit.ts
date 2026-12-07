import { getRedis } from "@/server/redis";
import { RateLimitError } from "@/server/errors";

// Atomic fixed-window counter: INCR, set expiry on first hit, return count + TTL.
const SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return { current, ttl }
`;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window rate limiter backed by Redis. When Redis is unavailable the request is allowed
 * (fail-open) and the failure is logged, so an infrastructure outage cannot lock every user out.
 */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  try {
    const redis = getRedis();
    const [count, ttl] = (await redis.eval(SCRIPT, 1, `rl:${key}`, String(windowSeconds * 1000))) as [number, number];
    const allowed = count <= limit;
    return {
      allowed,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(ttl / 1000)),
    };
  } catch (error) {
    console.error(`[rate-limit] Redis unavailable, allowing request for ${key}:`, (error as Error).message);
    return { allowed: true, remaining: limit, retryAfterSeconds: 0 };
  }
}

export async function enforceRateLimit(key: string, limit: number, windowSeconds: number, message?: string) {
  const result = await rateLimit(key, limit, windowSeconds);
  if (!result.allowed) throw new RateLimitError(result.retryAfterSeconds, message);
  return result;
}

export async function resetRateLimit(key: string) {
  try {
    await getRedis().del(`rl:${key}`);
  } catch (error) {
    console.error(`[rate-limit] failed to reset ${key}:`, (error as Error).message);
  }
}

/** Best-effort client IP extraction from proxy headers. */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return headers.get("x-real-ip") ?? "unknown";
}

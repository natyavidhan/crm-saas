import IORedis, { type RedisOptions } from "ioredis";

/** Creates a new Redis connection. BullMQ workers require `maxRetriesPerRequest: null`. */
export function createRedisConnection(options: RedisOptions = {}): IORedis {
  const url = process.env.REDIS_URL ?? "redis://127.0.0.1:6379/0";
  const conn = new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    ...options,
  });
  conn.on("error", (err) => {
    // Surface connection problems; ioredis reconnects automatically.
    console.error(`[redis] ${err.message}`);
  });
  return conn;
}

const globalForRedis = globalThis as unknown as { __crmRedis?: IORedis };

/** Shared general-purpose connection (rate limiting, publishing, caching). */
export function getRedis(): IORedis {
  if (!globalForRedis.__crmRedis) {
    globalForRedis.__crmRedis = createRedisConnection({ maxRetriesPerRequest: 2 });
  }
  return globalForRedis.__crmRedis;
}

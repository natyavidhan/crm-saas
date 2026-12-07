import { applyTestEnv } from "./test-env";

applyTestEnv();

import { afterAll } from "vitest";

afterAll(async () => {
  const [{ closeQueues }, { getRedis }, { prisma }] = await Promise.all([
    import("@/server/queue/queues"),
    import("@/server/redis"),
    import("@/server/db"),
  ]);
  await closeQueues();
  await getRedis().quit().catch(() => undefined);
  await prisma.$disconnect();
});

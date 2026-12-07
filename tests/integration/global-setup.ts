import { execSync } from "node:child_process";
import pg from "pg";
import { TEST_DATABASE_URL, TEST_REDIS_URL, applyTestEnv } from "./test-env";

/** Creates/migrates the integration test database and wipes data from previous runs. */
export default async function setup() {
  applyTestEnv();
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL.replace(`/${dbName}`, "/postgres") });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL }, stdio: "pipe" });

  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  const tables = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
  );
  if (tables.rowCount) {
    await client.query(`TRUNCATE ${tables.rows.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  }
  await client.end();

  // Seed the RBAC catalogue.
  const { syncRbac } = await import("../../src/server/rbac/roles");
  const { prisma } = await import("../../src/server/db");
  await syncRbac();
  await prisma.$disconnect();

  // Flush the dedicated Redis test database.
  const { default: IORedis } = await import("ioredis");
  const redis = new IORedis(TEST_REDIS_URL, { maxRetriesPerRequest: 1 });
  await redis.flushdb();
  await redis.quit();
}

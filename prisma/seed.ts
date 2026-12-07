/**
 * Seed script: syncs the RBAC catalogue and (unless SEED_DEMO=false) creates a demo organisation
 * with one user per role plus realistic sample CRM data. Idempotent: re-running skips existing demo data.
 *
 *   npm run db:seed
 */
import { prisma } from "../src/server/db";
import { syncRbac } from "../src/server/rbac/roles";
import { seedDemo } from "./seed-demo";

async function main() {
  console.info("→ Syncing roles and permissions");
  await syncRbac();
  if (process.env.SEED_DEMO === "false") {
    console.info("SEED_DEMO=false – skipping demo organisation");
    return;
  }
  await seedDemo();
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });

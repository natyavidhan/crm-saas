/**
 * Seed script: syncs the RBAC catalogue and (unless SEED_DEMO=false) creates a demo organisation
 * with one user per role plus realistic sample CRM data. Idempotent: re-running skips existing demo data.
 *
 *   npm run db:seed
 */
import { prisma } from "../src/server/db";
import { syncRbac } from "../src/server/rbac/roles";
import { DEMO_ORG_SLUG, DEMO_USERS, seedDemo } from "./seed-demo";

async function main() {
  console.info("→ Syncing roles and permissions");
  await syncRbac();
  if (process.argv.includes("--reset-demo")) {
    // Removes only the demo organisation (cascades to its data) and the demo users.
    const org = await prisma.organization.findUnique({ where: { slug: DEMO_ORG_SLUG } });
    if (org) await prisma.organization.delete({ where: { id: org.id } });
    await prisma.user.deleteMany({ where: { email: { in: DEMO_USERS.map((u) => u.email) } } });
    console.info("→ Removed existing demo organisation and demo users");
  }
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

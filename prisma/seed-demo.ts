import { prisma } from "../src/server/db";
import { hashPassword } from "../src/server/security/password";
import { createOrganizationDefaults } from "../src/server/services/org-defaults";
import { seedSampleData } from "./seed-sample-data";
import { seedCommerceData } from "./seed-commerce";
import { seedFormsData } from "./seed-forms";
import { seedCampaignsData } from "./seed-campaigns";

export const DEMO_ORG_SLUG = "acme-demo";

export const DEMO_USERS = [
  { email: "superadmin@demo.local", name: "Sam Super", role: "ORG_ADMIN", superAdmin: true },
  { email: "admin@demo.local", name: "Anita Rao", role: "ORG_ADMIN" },
  { email: "manager@demo.local", name: "Vikram Iyer", role: "SALES_MANAGER" },
  { email: "sales@demo.local", name: "Priya Sharma", role: "SALES_EXECUTIVE", territories: ["maharashtra", "gujarat"] },
  { email: "sales2@demo.local", name: "Arjun Mehta", role: "SALES_EXECUTIVE", territories: ["karnataka", "tamil nadu", "delhi"] },
  { email: "marketing@demo.local", name: "Neha Kapoor", role: "MARKETING_EXECUTIVE" },
  { email: "support@demo.local", name: "Rohan Das", role: "SUPPORT_EXECUTIVE" },
] as const;

export async function seedDemo() {
  const password = process.env.SEED_DEMO_PASSWORD ?? (process.env.NODE_ENV === "production" ? undefined : "Demo@12345");
  if (!password) {
    throw new Error("Refusing to seed demo users in production without SEED_DEMO_PASSWORD.");
  }

  const existing = await prisma.organization.findUnique({ where: { slug: DEMO_ORG_SLUG } });
  if (existing) {
    console.info(`Demo organisation already exists (${existing.id}) – skipping demo data.`);
    return;
  }

  console.info("→ Creating demo organisation and users");
  const passwordHash = await hashPassword(password);
  const roles = await prisma.role.findMany();
  const roleId = (key: string) => roles.find((r) => r.key === key)!.id;

  const org = await prisma.$transaction(async (tx) => {
    const created = await tx.organization.create({
      data: {
        name: "Acme Industries",
        slug: DEMO_ORG_SLUG,
        legalName: "Acme Industries Private Limited",
        gstin: "27AAPCA1234A1Z5",
        pan: "AAPCA1234A",
        stateCode: "27",
        addressLine1: "4th Floor, Lotus Business Park",
        addressLine2: "Andheri East",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400069",
        email: "accounts@acme.example",
        phone: "+91 22 4000 1234",
        website: "https://acme.example",
        invoiceTerms: "Payment due within 15 days. Late payments attract 1.5% interest per month.",
      },
    });
    await createOrganizationDefaults(tx, created.id);
    return created;
  });

  const users: Record<string, string> = {};
  for (const u of DEMO_USERS) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        email: u.email,
        name: u.name,
        passwordHash,
        emailVerifiedAt: new Date(),
        isSuperAdmin: "superAdmin" in u ? u.superAdmin : false,
        lastActiveOrgId: org.id,
      },
    });
    await prisma.membership.upsert({
      where: { userId_organizationId: { userId: user.id, organizationId: org.id } },
      update: {},
      create: {
        userId: user.id,
        organizationId: org.id,
        roleId: roleId(u.role),
        territories: "territories" in u ? [...u.territories] : [],
      },
    });
    users[u.email] = user.id;
  }

  await seedSampleData(org.id, users);
  // Lead capture forms with submissions linked to the website leads.
  await seedFormsData(org.id, users);
  // Products, quotations, invoices and payments (needs the deals created above).
  await seedCommerceData(org.id, users);
  // Segments and campaigns (sandbox sends; needs the contacts and leads above).
  await seedCampaignsData(org.id, users);
  console.info(`✓ Demo organisation ready. Sign in with any demo user (password: ${process.env.SEED_DEMO_PASSWORD ? "<SEED_DEMO_PASSWORD>" : password}).`);
}

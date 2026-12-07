/**
 * Deterministic, realistic sample data for the demo organisation (Indian SMB context).
 * Uses a seeded PRNG so repeated runs produce the same dataset. All dashboard numbers are
 * computed from these rows at query time – nothing here is a pre-computed statistic.
 */
import { addDays, addHours, subDays } from "date-fns";
import { prisma } from "../src/server/db";
import { gstinCheckChar } from "../src/lib/gst";
import { computeLeadScore } from "../src/server/services/lead-scoring";
import { normalizeEmail, normalizePhone } from "../src/lib/utils-shared";

let seed = 42;
function rand() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;
const int = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
const minDate = (a: Date, b: Date) => (a < b ? a : b);

const FIRST = ["Aarav", "Vivaan", "Aditya", "Ishaan", "Rohit", "Kavya", "Ananya", "Diya", "Meera", "Sneha", "Rahul", "Pooja", "Nikhil", "Riya", "Karan", "Tanvi", "Siddharth", "Neha", "Varun", "Aisha", "Manish", "Shreya", "Harsh", "Divya", "Arjun", "Ira", "Yash", "Nisha", "Kunal", "Sanya"];
const LAST = ["Sharma", "Verma", "Iyer", "Nair", "Reddy", "Patel", "Gupta", "Mehta", "Rao", "Kapoor", "Joshi", "Desai", "Menon", "Bose", "Chopra", "Kulkarni", "Pillai", "Bhat", "Saxena", "Agarwal"];
const PLACES = [
  { city: "Mumbai", state: "Maharashtra", code: "27" },
  { city: "Pune", state: "Maharashtra", code: "27" },
  { city: "Bengaluru", state: "Karnataka", code: "29" },
  { city: "Chennai", state: "Tamil Nadu", code: "33" },
  { city: "New Delhi", state: "Delhi", code: "07" },
  { city: "Ahmedabad", state: "Gujarat", code: "24" },
  { city: "Hyderabad", state: "Telangana", code: "36" },
  { city: "Kochi", state: "Kerala", code: "32" },
];
const TITLES = ["Founder", "Director", "Purchase Manager", "Operations Head", "CFO", "Marketing Manager", "Owner", "Procurement Lead", "IT Manager", "General Manager"];
const COMPANIES = [
  { name: "Sharma Textiles", industry: "Manufacturing", size: "51-200", pan: "AAFCS1234K" },
  { name: "Bluewave Logistics", industry: "Logistics", size: "201-500", pan: "AABCB5678L" },
  { name: "Greenleaf Organics", industry: "Food & Beverage", size: "11-50", pan: "AAGCG2345M" },
  { name: "Nimbus Software", industry: "Technology", size: "51-200", pan: "AAHCN6789N" },
  { name: "Kaveri Hospitals", industry: "Healthcare", size: "500+", pan: "AAJCK3456P" },
  { name: "Deccan Motors", industry: "Automotive", size: "201-500", pan: "AAKCD7890Q" },
  { name: "Saffron Hotels", industry: "Hospitality", size: "51-200", pan: "AALCS4567R" },
  { name: "Indus Pharma", industry: "Pharmaceuticals", size: "201-500", pan: "AAMCI8901S" },
  { name: "Lotus Interiors", industry: "Real Estate", size: "11-50", pan: "AANCL5678T" },
  { name: "Metro Builders", industry: "Construction", size: "51-200", pan: "AAPCM9012U" },
];

export async function seedSampleData(organizationId: string, users: Record<string, string>) {
  console.info("→ Generating sample CRM data");
  const now = new Date();
  const sales = [users["sales@demo.local"]!, users["sales2@demo.local"]!];
  const manager = users["manager@demo.local"]!;
  const owners = [...sales, manager];
  const marketing = users["marketing@demo.local"]!;

  const [stages, sources, pipeline, lostReasons] = await Promise.all([
    prisma.leadStage.findMany({ where: { organizationId }, orderBy: { position: "asc" } }),
    prisma.leadSource.findMany({ where: { organizationId } }),
    prisma.pipeline.findFirstOrThrow({ where: { organizationId, isDefault: true }, include: { stages: { orderBy: { position: "asc" } } } }),
    prisma.lostReason.findMany({ where: { organizationId } }),
  ]);
  const src = (name: string) => sources.find((s) => s.name === name)!;

  // Tags & custom fields
  const tagDefs = [
    ["Hot", "#ef4444"],
    ["Enterprise", "#6366f1"],
    ["SME", "#14b8a6"],
    ["VIP", "#f59e0b"],
    ["Newsletter", "#0ea5e9"],
    ["Follow up", "#a855f7"],
  ] as const;
  const tags = await Promise.all(tagDefs.map(([name, color]) => prisma.tag.create({ data: { organizationId, name, color } })));
  await prisma.customFieldDefinition.createMany({
    data: [
      { organizationId, entity: "LEAD", key: "budget_range", label: "Budget range", type: "SELECT", options: ["Under ₹1L", "₹1L–5L", "₹5L–25L", "₹25L+"], position: 0 },
      { organizationId, entity: "LEAD", key: "industry", label: "Industry", type: "TEXT", position: 1 },
      { organizationId, entity: "CONTACT", key: "birthday", label: "Birthday", type: "DATE", position: 0 },
      { organizationId, entity: "DEAL", key: "contract_months", label: "Contract length (months)", type: "NUMBER", position: 0 },
    ],
  });

  // Companies with valid GSTINs
  const companies = [];
  for (const [i, c] of COMPANIES.entries()) {
    const place = PLACES[i % PLACES.length]!;
    const first14 = `${place.code}${c.pan}1Z`;
    const company = await prisma.company.create({
      data: {
        organizationId,
        name: c.name,
        industry: c.industry,
        size: c.size,
        domain: `${c.name.toLowerCase().replace(/[^a-z]/g, "")}.example`,
        website: `https://${c.name.toLowerCase().replace(/[^a-z]/g, "")}.example`,
        phone: `+91 ${int(70000, 99999)} ${int(10000, 99999)}`,
        city: place.city,
        state: place.state,
        stateCode: place.code,
        country: "India",
        gstin: `${first14}${gstinCheckChar(first14)}`,
        ownerId: pick(owners),
        createdAt: subDays(now, int(120, 200)),
        createdById: manager,
      },
    });
    companies.push(company);
  }

  // Contacts (B2B linked to companies, plus some B2C individuals)
  const contacts = [];
  for (let i = 0; i < 26; i++) {
    const company = i < 20 ? companies[i % companies.length]! : null;
    const place = company ? PLACES.find((p) => p.city === company.city)! : pick(PLACES);
    const firstName = FIRST[(i * 7) % FIRST.length]!;
    const lastName = LAST[(i * 3) % LAST.length]!;
    const email = `${firstName}.${lastName}${i}`.toLowerCase() + (company ? `@${company.domain}` : "@mail.example");
    const phone = `+91 9${int(100000000, 999999999)}`;
    const contact = await prisma.contact.create({
      data: {
        organizationId,
        companyId: company?.id ?? null,
        firstName,
        lastName,
        email,
        emailNormalized: normalizeEmail(email),
        phone,
        phoneNormalized: normalizePhone(phone),
        jobTitle: company ? pick(TITLES) : null,
        city: place.city,
        state: place.state,
        stateCode: place.code,
        country: "India",
        ownerId: company?.ownerId ?? pick(owners),
        sourceId: pick(sources).id,
        emailOptIn: rand() > 0.3,
        emailOptInAt: subDays(now, 90),
        whatsappOptIn: rand() > 0.5,
        whatsappOptInAt: subDays(now, 90),
        lastActivityAt: subDays(now, int(1, 80)),
        createdAt: subDays(now, int(30, 180)),
        createdById: manager,
        tags: { create: rand() > 0.5 ? [{ tagId: pick(tags).id }] : [] },
      },
    });
    contacts.push(contact);
  }

  // Deals: a mix of open, won (spread over 6 months) and lost
  const openStages = pipeline.stages.filter((s) => s.type === "OPEN");
  const wonStage = pipeline.stages.find((s) => s.type === "WON")!;
  const lostStage = pipeline.stages.find((s) => s.type === "LOST")!;
  const dealTitles = ["Annual maintenance contract", "ERP rollout", "Fleet tracking", "Website revamp", "Bulk order", "Cloud migration", "Staff training", "Interior fit-out", "Supply agreement", "Equipment upgrade"];
  let position = 0;
  for (let i = 0; i < 28; i++) {
    const contact = contacts[i % contacts.length]!;
    const outcome = i < 11 ? "WON" : i < 15 ? "LOST" : "OPEN";
    const stage = outcome === "WON" ? wonStage : outcome === "LOST" ? lostStage : openStages[i % openStages.length]!;
    const createdAt = subDays(now, int(20, 175));
    const closedAt = outcome === "OPEN" ? null : addDays(createdAt, int(5, 40));
    const closed = closedAt && closedAt > now ? subDays(now, int(1, 10)) : closedAt;
    const value = int(4, 60) * 25_000;
    const deal = await prisma.deal.create({
      data: {
        organizationId,
        pipelineId: pipeline.id,
        stageId: stage.id,
        title: `${contact.companyId ? companies.find((c) => c.id === contact.companyId)!.name : `${contact.firstName} ${contact.lastName}`} – ${pick(dealTitles)}`,
        value,
        probability: null,
        expectedCloseDate: outcome === "OPEN" ? addDays(now, int(-10, 120)) : closed,
        ownerId: contact.ownerId,
        contactId: contact.id,
        companyId: contact.companyId,
        status: outcome,
        wonAt: outcome === "WON" ? closed : null,
        lostAt: outcome === "LOST" ? closed : null,
        closedAt: closed,
        lostReasonId: outcome === "LOST" ? pick(lostReasons).id : null,
        position: position++,
        stageChangedAt: closed ?? subDays(now, int(1, 15)),
        customFields: { contract_months: pick([6, 12, 24, 36]) },
        createdAt,
        createdById: contact.ownerId,
      },
    });
    // Stage history walks through the open stages up to the current one.
    const path = outcome === "OPEN" ? openStages.slice(0, openStages.indexOf(stage) + 1) : [...openStages.slice(0, int(1, openStages.length)), stage];
    let t = createdAt;
    let prev: string | null = null;
    for (const s of path) {
      await prisma.dealStageHistory.create({ data: { organizationId, dealId: deal.id, fromStageId: prev, toStageId: s.id, changedById: deal.ownerId, changedAt: t } });
      prev = s.id;
      t = addDays(t, int(1, 7));
    }
    if (outcome === "WON") {
      await prisma.contact.update({ where: { id: contact.id }, data: { lifecycleStage: "CUSTOMER", customerSince: closed } });
      if (contact.companyId) await prisma.company.update({ where: { id: contact.companyId }, data: { lifecycleStage: "CUSTOMER", customerSince: closed } });
      await prisma.activity.create({ data: { organizationId, type: "DEAL_WON", title: `Deal won · INR ${value.toLocaleString("en-IN")}`, dealId: deal.id, contactId: contact.id, actorId: deal.ownerId, occurredAt: closed! } });
    }
  }

  // Leads across stages, sources and the last ~4 months
  const leadSourceWeights = ["Website Form", "Website Form", "Website", "Referral", "Social Media", "Advertisement", "Email Campaign", "WhatsApp", "Event", "Cold Call"];
  const budget = ["Under ₹1L", "₹1L–5L", "₹5L–25L", "₹25L+"];
  const leads = [];
  for (let i = 0; i < 64; i++) {
    const place = pick(PLACES);
    const firstName = FIRST[(i * 11 + 3) % FIRST.length]!;
    const lastName = LAST[(i * 5 + 1) % LAST.length]!;
    const source = src(pick(leadSourceWeights));
    const stage = i < 18 ? stages[0]! : i < 30 ? stages[1]! : i < 40 ? stages[2]! : i < 48 ? stages[3]! : i < 54 ? stages[4]! : i < 58 ? stages[5]! : stages[6]!;
    const createdAt = subDays(now, Math.floor(Math.pow(rand(), 1.4) * 120));
    const email = rand() > 0.1 ? `${firstName}.${lastName}.${i}@example.in`.toLowerCase() : null;
    const phone = rand() > 0.2 ? `+91 9${int(100000000, 999999999)}` : null;
    const companyName = rand() > 0.3 ? `${pick(LAST)} ${pick(["Traders", "Enterprises", "Industries", "Solutions", "Foods", "Retail"])}` : null;
    const owner = stage.position === 0 && rand() > 0.6 ? null : pick(sales);
    const estimatedValue = rand() > 0.4 ? int(1, 40) * 25_000 : null;
    const score = computeLeadScore({
      email,
      phone,
      companyName,
      jobTitle: companyName ? "Owner" : null,
      sourceName: source.name,
      stageType: stage.type,
      stageProgress: stage.type === "OPEN" ? stage.position / 4 : 0,
      estimatedValue,
      activityCount: int(0, 4),
      lastActivityAt: subDays(now, int(0, 40)),
    }).score;
    const lead = await prisma.lead.create({
      data: {
        organizationId,
        firstName,
        lastName,
        email,
        emailNormalized: normalizeEmail(email),
        phone,
        phoneNormalized: normalizePhone(phone),
        companyName,
        jobTitle: companyName ? "Owner" : null,
        city: place.city,
        state: place.state,
        country: "India",
        stageId: stage.id,
        sourceId: source.id,
        ownerId: owner,
        assignedAt: owner ? createdAt : null,
        score,
        estimatedValue,
        customFields: { budget_range: pick(budget) },
        utmSource: source.name === "Advertisement" ? "google" : source.name === "Social Media" ? "instagram" : null,
        utmMedium: source.name === "Advertisement" ? "cpc" : source.name === "Social Media" ? "social" : null,
        utmCampaign: source.name === "Advertisement" || source.name === "Social Media" ? "diwali-2026" : null,
        emailOptIn: rand() > 0.4,
        whatsappOptIn: rand() > 0.5,
        stageChangedAt: minDate(addDays(createdAt, int(0, 10)), now),
        lastActivityAt: minDate(addDays(createdAt, int(0, 20)), now),
        createdAt,
        createdById: marketing,
        tags: { create: rand() > 0.6 ? [{ tagId: pick(tags).id }] : [] },
      },
    });
    leads.push(lead);
    await prisma.leadStageHistory.create({ data: { organizationId, leadId: lead.id, toStageId: stages[0]!.id, changedAt: createdAt } });
    if (stage.id !== stages[0]!.id) {
      await prisma.leadStageHistory.create({ data: { organizationId, leadId: lead.id, fromStageId: stages[0]!.id, toStageId: stage.id, changedById: owner, changedAt: lead.stageChangedAt! } });
    }
    await prisma.activity.create({ data: { organizationId, type: "CREATED", title: source.name === "Website Form" ? "Lead captured from form" : "Lead created", leadId: lead.id, actorId: marketing, occurredAt: createdAt } });
    if (rand() > 0.5) {
      await prisma.activity.create({
        data: {
          organizationId,
          type: pick(["CALL", "NOTE", "EMAIL"] as const),
          title: "Call logged",
          body: pick([
            "Discussed requirements; wants a proposal by next week.",
            "Interested in the annual plan. Asked for GST invoice details.",
            "Not reachable, left a voicemail.",
            "Requested a demo for their operations team.",
          ]),
          leadId: lead.id,
          actorId: owner ?? manager,
          occurredAt: minDate(addDays(createdAt, int(1, 6)), now),
        },
      });
    }
  }
  // A known duplicate pair for the duplicate-detection demo
  const dupSource = leads[5]!;
  if (dupSource.email) {
    const dup = await prisma.lead.create({
      data: {
        organizationId,
        firstName: dupSource.firstName,
        lastName: dupSource.lastName,
        email: dupSource.email.toUpperCase(),
        emailNormalized: dupSource.emailNormalized,
        stageId: stages[0]!.id,
        sourceId: src("Website").id,
        duplicateOfId: dupSource.id,
        createdAt: subDays(now, 2),
      },
    });
    await prisma.leadStageHistory.create({ data: { organizationId, leadId: dup.id, toStageId: stages[0]!.id } });
  }

  // Tasks: follow-ups, calls and meetings (some overdue, some done)
  const taskTitles = ["Call back about pricing", "Send proposal", "Follow up on quotation", "Product demo", "Collect GST details", "Check-in call", "Contract review meeting"];
  for (let i = 0; i < 34; i++) {
    const lead = leads[i]!;
    const type = pick(["FOLLOW_UP", "CALL", "MEETING", "TODO", "FOLLOW_UP"] as const);
    const offsetH = int(-96, 240);
    const when = addHours(now, offsetH);
    const done = offsetH < -24 && rand() > 0.4;
    await prisma.task.create({
      data: {
        organizationId,
        title: `${pick(taskTitles)} – ${lead.firstName}`,
        type,
        priority: pick(["LOW", "MEDIUM", "MEDIUM", "HIGH", "URGENT"] as const),
        status: done ? "COMPLETED" : "OPEN",
        dueAt: type === "MEETING" ? null : when,
        startAt: type === "MEETING" ? when : null,
        endAt: type === "MEETING" ? addHours(when, 1) : null,
        meetingUrl: type === "MEETING" ? "https://meet.example.com/abc-defg" : null,
        assigneeId: lead.ownerId ?? pick(sales),
        createdById: manager,
        leadId: lead.id,
        completedAt: done ? addHours(when, 2) : null,
        completedById: done ? (lead.ownerId ?? sales[0]) : null,
        reminderMinutesBefore: 15,
        reminderAt: addHours(when, -0.25),
        reminderSentAt: offsetH < 0 ? when : null,
        overdueNotifiedAt: offsetH < 0 && !done ? when : null,
        createdAt: subDays(when, 3),
      },
    });
  }
  console.info(`  ${companies.length} companies, ${contacts.length} contacts, 28 deals, ${leads.length + 1} leads, 34 tasks`);
}

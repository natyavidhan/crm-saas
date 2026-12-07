import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

export const DEFAULT_LEAD_STAGES = [
  { name: "New", color: "#6366f1", type: "OPEN" as const, isDefault: true },
  { name: "Contacted", color: "#0ea5e9", type: "OPEN" as const },
  { name: "Qualified", color: "#14b8a6", type: "OPEN" as const },
  { name: "Interested", color: "#f59e0b", type: "OPEN" as const },
  { name: "Negotiation", color: "#f97316", type: "OPEN" as const },
  { name: "Won", color: "#22c55e", type: "WON" as const },
  { name: "Lost", color: "#ef4444", type: "LOST" as const },
];

export const DEFAULT_LEAD_SOURCES = [
  "Website",
  "Website Form",
  "Referral",
  "Social Media",
  "Email Campaign",
  "WhatsApp",
  "Cold Call",
  "Event",
  "Advertisement",
  "Partner",
  "Import",
  "Other",
];

export const DEFAULT_PIPELINE_STAGES = [
  { name: "Qualification", probability: 10, type: "OPEN" as const, color: "#6366f1" },
  { name: "Needs Analysis", probability: 25, type: "OPEN" as const, color: "#0ea5e9" },
  { name: "Proposal", probability: 50, type: "OPEN" as const, color: "#14b8a6" },
  { name: "Negotiation", probability: 75, type: "OPEN" as const, color: "#f59e0b" },
  { name: "Closed Won", probability: 100, type: "WON" as const, color: "#22c55e" },
  { name: "Closed Lost", probability: 0, type: "LOST" as const, color: "#ef4444" },
];

export const DEFAULT_LOST_REASONS = [
  "Price too high",
  "Chose a competitor",
  "No budget",
  "Unresponsive",
  "Bad timing",
  "Product not a fit",
  "Other",
];

// GST slabs after the September 2025 rationalisation. Rates are fully editable per organisation.
export const DEFAULT_TAX_RATES = [
  { name: "GST 0%", rate: "0", isGst: true, isDefault: false },
  { name: "GST 5%", rate: "5", isGst: true, isDefault: false },
  { name: "GST 18%", rate: "18", isGst: true, isDefault: true },
  { name: "GST 40%", rate: "40", isGst: true, isDefault: false },
];

/** Creates the baseline configuration every new organisation starts with. */
export async function createOrganizationDefaults(tx: Tx, organizationId: string) {
  await tx.leadStage.createMany({
    data: DEFAULT_LEAD_STAGES.map((s, i) => ({ ...s, organizationId, position: i, isDefault: s.isDefault ?? false })),
  });
  await tx.leadSource.createMany({ data: DEFAULT_LEAD_SOURCES.map((name) => ({ organizationId, name })) });
  const pipeline = await tx.pipeline.create({
    data: { organizationId, name: "Sales Pipeline", isDefault: true, position: 0 },
  });
  await tx.pipelineStage.createMany({
    data: DEFAULT_PIPELINE_STAGES.map((s, i) => ({ ...s, organizationId, pipelineId: pipeline.id, position: i })),
  });
  await tx.lostReason.createMany({ data: DEFAULT_LOST_REASONS.map((name) => ({ organizationId, name })) });
  await tx.taxRate.createMany({ data: DEFAULT_TAX_RATES.map((t) => ({ ...t, organizationId })) });
  await tx.messageTemplate.createMany({
    data: [
      {
        organizationId,
        name: "Welcome email",
        channel: "EMAIL",
        category: "UTILITY",
        subject: "Thanks for reaching out, {{lead.firstName}}",
        body: "Hi {{lead.firstName}},\n\nThanks for getting in touch with {{organization.name}}. {{owner.name}} from our team will contact you shortly.\n\nRegards,\n{{organization.name}}",
        variables: ["lead.firstName", "organization.name", "owner.name"],
      },
      {
        organizationId,
        name: "Follow-up email",
        channel: "EMAIL",
        category: "UTILITY",
        subject: "Following up on your enquiry",
        body: "Hi {{contact.firstName}},\n\nI wanted to follow up on our recent conversation. Is there a good time this week to talk?\n\nBest,\n{{user.name}}",
        variables: ["contact.firstName", "user.name"],
      },
      {
        organizationId,
        name: "welcome_message",
        channel: "WHATSAPP",
        category: "UTILITY",
        body: "Hi {{1}}, thanks for contacting {{2}}! Our team will reach out to you shortly.",
        whatsappTemplateName: "welcome_message",
        whatsappLanguage: "en",
        whatsappStatus: "PENDING",
        variables: ["lead.firstName", "organization.name"],
      },
    ],
  });
  await tx.assignmentRule.create({
    data: {
      organizationId,
      name: "Round robin – sales team",
      strategy: "ROUND_ROBIN",
      priority: 100,
      isActive: true,
    },
  });
}

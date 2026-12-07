/**
 * Merge tags available in message templates and workflow messages (client-safe). They resolve
 * against the record the message is about – see src/server/automation/context.ts.
 */
export const MERGE_TAG_GROUPS: { label: string; tags: { path: string; label: string }[] }[] = [
  {
    label: "Lead",
    tags: [
      { path: "lead.firstName", label: "First name" },
      { path: "lead.lastName", label: "Last name" },
      { path: "lead.fullName", label: "Full name" },
      { path: "lead.companyName", label: "Company" },
      { path: "lead.jobTitle", label: "Job title" },
      { path: "lead.city", label: "City" },
      { path: "lead.stage", label: "Stage" },
      { path: "lead.source", label: "Source" },
    ],
  },
  {
    label: "Contact",
    tags: [
      { path: "contact.firstName", label: "First name" },
      { path: "contact.lastName", label: "Last name" },
      { path: "contact.fullName", label: "Full name" },
      { path: "contact.companyName", label: "Company" },
      { path: "contact.jobTitle", label: "Job title" },
      { path: "contact.city", label: "City" },
    ],
  },
  {
    label: "Deal",
    tags: [
      { path: "deal.title", label: "Title" },
      { path: "deal.value", label: "Value" },
      { path: "deal.stage", label: "Stage" },
      { path: "deal.expectedCloseDate", label: "Expected close" },
    ],
  },
  {
    label: "Team",
    tags: [
      { path: "owner.name", label: "Record owner" },
      { path: "owner.email", label: "Owner email" },
      { path: "user.name", label: "Sender" },
      { path: "organization.name", label: "Organisation" },
    ],
  },
];

export const MERGE_TAG_ROOTS = ["lead", "contact", "company", "deal", "task", "owner", "user", "organization", "trigger", "communication", "elapsed", "now"] as const;

/** Clearly fictional values used only for template previews. */
export const SAMPLE_CONTEXT: Record<string, unknown> = {
  lead: { firstName: "Asha", lastName: "Rao", fullName: "Asha Rao", companyName: "Sample Traders", jobTitle: "Purchase Manager", city: "Pune", stage: "New", source: "Website" },
  contact: { firstName: "Asha", lastName: "Rao", fullName: "Asha Rao", companyName: "Sample Traders", jobTitle: "Purchase Manager", city: "Pune" },
  deal: { title: "Annual maintenance contract", value: 120000, stage: "Proposal", expectedCloseDate: "2027-01-15" },
  owner: { name: "Your teammate", email: "teammate@example.com" },
  user: { name: "You", email: "you@example.com" },
  organization: { name: "Your company" },
};

/** Number of positional WhatsApp placeholders ({{1}}, {{2}}, …) in a body. */
export function whatsappPlaceholderCount(body: string): number {
  const nums = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
}

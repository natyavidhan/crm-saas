/**
 * Campaign rules shared by the campaign service (server) and the campaign editor (client):
 * launch-readiness checks, merge tags that resolve in campaign messages, delay formatting and
 * status labels. Pure and client-safe – no server imports.
 */
import { templateVariables } from "@/server/automation/template";
import { whatsappPlaceholderCount } from "@/lib/merge-tags";

export type CampaignChannel = "EMAIL" | "WHATSAPP";
export type CampaignKind = "ONE_TIME" | "DRIP";
export type CampaignStatusKey = "DRAFT" | "SCHEDULED" | "RUNNING" | "PAUSED" | "COMPLETED" | "CANCELLED";
export type RecipientStatusKey = "PENDING" | "ACTIVE" | "COMPLETED" | "SKIPPED" | "FAILED" | "UNSUBSCRIBED" | "EXITED";
export type TemplateApproval = "NOT_REQUIRED" | "PENDING" | "APPROVED" | "REJECTED";

export const MAX_STEPS = 10;
export const MAX_DELAY_MINUTES = 365 * 24 * 60;

/**
 * Merge-tag roots that resolve when a campaign message is rendered (see `recipientMergeContext`
 * in src/server/marketing/campaign-runner.ts). `contact` and `lead` both point at the recipient.
 */
export const CAMPAIGN_MERGE_ROOTS = ["contact", "lead", "company", "owner", "user", "organization"] as const;

/** Merge tags offered by the campaign editor. */
export const CAMPAIGN_MERGE_TAG_GROUPS: { label: string; tags: { path: string; label: string }[] }[] = [
  {
    label: "Recipient",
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
    label: "Team",
    tags: [
      { path: "owner.name", label: "Relationship owner" },
      { path: "owner.email", label: "Owner email" },
      { path: "user.name", label: "Campaign creator" },
      { path: "organization.name", label: "Organisation" },
    ],
  },
];

export interface CampaignTemplateRef {
  id: string;
  name: string;
  channel: CampaignChannel;
  subject: string | null;
  body: string;
  bodyHtml: string | null;
  whatsappTemplateName: string | null;
  whatsappStatus: TemplateApproval;
  variables: string[];
  archived: boolean;
}

export interface CampaignStepDraft {
  delayMinutes: number;
  subject: string | null;
  body: string;
  bodyHtml: string | null;
  templateId: string | null;
}

export interface CampaignDraftShape {
  channel: CampaignChannel;
  type: CampaignKind;
  segmentId: string | null;
  steps: CampaignStepDraft[];
}

export interface CampaignIssue {
  /** Field the issue belongs to: "segmentId", "steps", "steps.<i>.subject" … */
  path: string;
  message: string;
}

function unknownMergeRoots(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    for (const path of templateVariables(text)) {
      const root = path.split(".")[0]!;
      if (!/^\d+$/.test(path) && !(CAMPAIGN_MERGE_ROOTS as readonly string[]).includes(root)) out.add(path);
    }
  }
  return [...out];
}

function mergeTagHint(paths: string[]) {
  const shown = paths.slice(0, 2).map((p) => `{{${p}}}`).join(", ");
  return `${shown}${paths.length > 2 ? "…" : ""} ${paths.length === 1 ? "isn't" : "aren't"} available in campaigns – use recipient, owner, campaign creator or organisation fields`;
}

/**
 * Everything that must be fixed before a campaign can be scheduled or launched. Drafts may be saved
 * with open issues; the service re-runs this check on launch so the client is never trusted.
 */
export function campaignIssues(draft: CampaignDraftShape, templates: ReadonlyMap<string, CampaignTemplateRef>): CampaignIssue[] {
  const issues: CampaignIssue[] = [];
  if (!draft.segmentId) issues.push({ path: "segmentId", message: "Choose the audience segment." });
  if (draft.steps.length === 0) issues.push({ path: "steps", message: "Add the message to send." });
  if (draft.type === "ONE_TIME" && draft.steps.length > 1) {
    issues.push({ path: "steps", message: "One-time campaigns send a single message – remove the extra steps or switch to a drip sequence." });
  }
  if (draft.steps.length > MAX_STEPS) issues.push({ path: "steps", message: `A sequence can have at most ${MAX_STEPS} messages.` });

  draft.steps.forEach((step, i) => {
    const n = i + 1;
    const at = (field: string) => `steps.${i}.${field}`;
    const tpl = step.templateId ? templates.get(step.templateId) : undefined;
    if (step.templateId && !tpl) {
      issues.push({ path: at("templateId"), message: `Message ${n}: the selected template no longer exists – choose another one.` });
      return;
    }
    if (tpl?.archived) issues.push({ path: at("templateId"), message: `Message ${n}: template “${tpl.name}” is archived – restore it or choose another one.` });
    if (tpl && tpl.channel !== draft.channel) {
      issues.push({ path: at("templateId"), message: `Message ${n}: “${tpl.name}” is ${tpl.channel === "EMAIL" ? "an email" : "a WhatsApp"} template – choose ${draft.channel === "EMAIL" ? "an email" : "a WhatsApp"} template.` });
      return;
    }

    if (draft.channel === "EMAIL") {
      const subject = step.subject?.trim() || tpl?.subject?.trim() || "";
      const body = step.body.trim() || step.bodyHtml?.trim() || tpl?.body.trim() || tpl?.bodyHtml?.trim() || "";
      if (!subject) issues.push({ path: at("subject"), message: `Message ${n}: add a subject line.` });
      if (!body) issues.push({ path: at("body"), message: `Message ${n}: write the message or choose an email template.` });
      const unknown = unknownMergeRoots(step.subject, step.body, step.bodyHtml, ...(tpl ? [tpl.subject, tpl.body, tpl.bodyHtml] : []));
      if (unknown.length) issues.push({ path: at("body"), message: `Message ${n}: ${mergeTagHint(unknown)}.` });
    } else {
      if (!tpl) {
        issues.push({ path: at("templateId"), message: `Message ${n}: choose an approved WhatsApp template – WhatsApp only allows pre-approved templates for marketing messages.` });
      } else {
        if (!tpl.whatsappTemplateName) issues.push({ path: at("templateId"), message: `Message ${n}: “${tpl.name}” has no WhatsApp template name.` });
        if (tpl.whatsappStatus !== "APPROVED") {
          const state = tpl.whatsappStatus === "REJECTED" ? "was rejected by Meta" : "is not approved by Meta yet";
          issues.push({ path: at("templateId"), message: `Message ${n}: template “${tpl.name}” ${state} – only approved templates can be used in campaigns.` });
        }
        const placeholders = whatsappPlaceholderCount(tpl.body);
        if (tpl.variables.filter(Boolean).length < placeholders) {
          issues.push({ path: at("templateId"), message: `Message ${n}: map every placeholder of “${tpl.name}” to a CRM field (Settings → Message templates).` });
        } else {
          const unknown = tpl.variables.filter((v) => !(CAMPAIGN_MERGE_ROOTS as readonly string[]).includes(v.split(".")[0]!));
          if (unknown.length) issues.push({ path: at("templateId"), message: `Message ${n}: ${mergeTagHint(unknown)}.` });
        }
      }
    }

    if (step.delayMinutes > MAX_DELAY_MINUTES) issues.push({ path: at("delayMinutes"), message: `Message ${n}: delays can be at most 365 days.` });
    if (draft.type === "DRIP" && i > 0 && step.delayMinutes <= 0) {
      issues.push({ path: at("delayMinutes"), message: `Message ${n}: set a wait after message ${i} so the sequence moves forward in time.` });
    }
  });
  return issues;
}

// ───────────────────────────── Delays ─────────────────────────────

export const DELAY_UNITS = [
  { value: "minutes", label: "minutes", minutes: 1 },
  { value: "hours", label: "hours", minutes: 60 },
  { value: "days", label: "days", minutes: 1440 },
] as const;
export type DelayUnit = (typeof DELAY_UNITS)[number]["value"];

/** Largest unit that represents the delay exactly (2880 → 2 days). */
export function splitDelay(minutes: number): { amount: number; unit: DelayUnit } {
  if (minutes > 0 && minutes % 1440 === 0) return { amount: minutes / 1440, unit: "days" };
  if (minutes > 0 && minutes % 60 === 0) return { amount: minutes / 60, unit: "hours" };
  return { amount: minutes, unit: "minutes" };
}

export function toMinutes(amount: number, unit: DelayUnit): number {
  const factor = DELAY_UNITS.find((u) => u.value === unit)?.minutes ?? 1;
  return Math.round((Number.isFinite(amount) ? amount : 0) * factor);
}

export function formatDuration(minutes: number): string {
  if (minutes <= 0) return "no wait";
  const parts: string[] = [];
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days) parts.push(`${days} day${days === 1 ? "" : "s"}`);
  if (hours) parts.push(`${hours} hour${hours === 1 ? "" : "s"}`);
  if (mins) parts.push(`${mins} minute${mins === 1 ? "" : "s"}`);
  return parts.join(" ");
}

/** Cumulative time from enrolment/launch to each step (delays are relative to the previous step). */
export function stepOffsets(steps: { delayMinutes: number }[]): number[] {
  let total = 0;
  return steps.map((s) => (total += Math.max(0, s.delayMinutes)));
}

/** "At launch", "After 3 hours", "Day 2", "Day 2 + 4 hours" – when a step goes out relative to enrolment. */
export function formatOffset(minutes: number, type: CampaignKind): string {
  if (minutes <= 0) return type === "DRIP" ? "Right after enrolment" : "At launch";
  const days = Math.floor(minutes / 1440);
  const rest = minutes % 1440;
  if (!days) return `After ${formatDuration(minutes)}`;
  return `Day ${days}${rest ? ` + ${formatDuration(rest)}` : ""}`;
}

// ───────────────────────────── Labels ─────────────────────────────

export const CAMPAIGN_STATUS_LABEL: Record<CampaignStatusKey, string> = {
  DRAFT: "Draft",
  SCHEDULED: "Scheduled",
  RUNNING: "Running",
  PAUSED: "Paused",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export const RECIPIENT_STATUS_LABEL: Record<RecipientStatusKey, string> = {
  PENDING: "Waiting to send",
  ACTIVE: "In sequence",
  COMPLETED: "Finished",
  SKIPPED: "Skipped",
  FAILED: "Failed",
  UNSUBSCRIBED: "Unsubscribed",
  EXITED: "Exited",
};

export const MESSAGE_STATUS_LABEL: Record<string, string> = {
  QUEUED: "Queued",
  SENDING: "Sending",
  SCHEDULED: "Scheduled",
  SENT: "Sent",
  DELIVERED: "Delivered",
  READ: "Read",
  FAILED: "Failed",
  SANDBOX: "Sandbox – not delivered",
  BLOCKED: "Blocked (compliance)",
  CANCELLED: "Cancelled",
  PENDING_APPROVAL: "Awaiting approval",
};

export const SUPPRESSION_REASON_LABEL: Record<string, string> = {
  UNSUBSCRIBED: "Unsubscribed",
  COMPLAINED: "Spam complaint",
  BOUNCED: "Bounced",
  INVALID: "Invalid address",
  MANUAL: "Added manually",
};

export const CHANNEL_LABEL: Record<CampaignChannel, string> = { EMAIL: "Email", WHATSAPP: "WhatsApp" };
export const TYPE_LABEL: Record<CampaignKind, string> = { ONE_TIME: "One-time", DRIP: "Drip sequence" };

/** Percentage (0–100) or null when there is no denominator. */
export function pct(numerator: number, denominator: number): number | null {
  return denominator > 0 ? (numerator / denominator) * 100 : null;
}

export function formatPct(value: number | null, digits = 1): string {
  if (value === null) return "—";
  return `${value >= 10 || value === 0 ? value.toFixed(0) : value.toFixed(digits)}%`;
}

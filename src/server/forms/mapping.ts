/**
 * Maps validated submission values onto lead fields and renders readable summaries.
 * Pure & client-safe.
 */
import { parseMapTo, type FormField, type PublicFormField } from "@/server/forms/fields";
import type { SubmissionValue, SubmissionValues } from "@/server/forms/validation";

export interface MappedLead {
  firstName: string;
  lastName?: string;
  email?: string;
  phone?: string;
  companyName?: string;
  jobTitle?: string;
  website?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  description?: string;
  estimatedValue?: number;
  customFields: Record<string, unknown>;
  emailOptIn: boolean;
  whatsappOptIn: boolean;
}

type StringLeadKey = Exclude<keyof MappedLead, "firstName" | "estimatedValue" | "customFields" | "emailOptIn" | "whatsappOptIn">;

/** "Asha Rao Kulkarni" → { firstName: "Asha", lastName: "Rao Kulkarni" }. */
export function splitFullName(name: string): { firstName: string; lastName?: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const firstName = parts.shift() ?? "";
  return parts.length ? { firstName, lastName: parts.join(" ") } : { firstName };
}

function asText(v: SubmissionValue | undefined): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v.length ? v.join(", ") : undefined;
  const s = String(v).trim();
  return s ? s : undefined;
}

/**
 * Converts validated values into a lead payload (for `createLead`). Unmapped fields stay in the
 * submission data only. `firstName` is always set: first name → full name → email local part.
 */
export function mapSubmissionToLead(fields: Pick<FormField, "id" | "type" | "mapTo">[], values: SubmissionValues): MappedLead {
  const lead: Partial<MappedLead> = {};
  const customFields: Record<string, unknown> = {};
  let emailOptIn = false;
  let whatsappOptIn = false;
  let fullName: string | undefined;

  for (const f of fields) {
    const v = values[f.id];
    if (v === undefined) continue;
    const target = parseMapTo(f.mapTo);
    switch (target.kind) {
      case "lead": {
        if (target.key === "fullName") fullName = asText(v);
        else if (target.key === "estimatedValue") {
          const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s₹]/g, ""));
          if (Number.isFinite(n)) lead.estimatedValue = n;
        } else {
          const s = asText(v);
          if (s) lead[target.key as StringLeadKey | "firstName"] = s;
        }
        break;
      }
      case "consent":
        if (target.key === "emailOptIn") emailOptIn = v === true;
        else whatsappOptIn = v === true;
        break;
      case "custom":
        if (Array.isArray(v) ? v.length : v !== "") customFields[target.key] = v;
        break;
      default:
        break;
    }
  }

  if (fullName) {
    const split = splitFullName(fullName);
    if (!lead.firstName) lead.firstName = split.firstName;
    if (!lead.lastName && split.lastName) lead.lastName = split.lastName;
  }
  if (!lead.firstName && lead.email) lead.firstName = lead.email.split("@")[0]!.slice(0, 100);
  if (!lead.firstName) lead.firstName = "Website visitor";

  return { ...(lead as MappedLead), customFields, emailOptIn, whatsappOptIn };
}

/** Formats one stored value for display ("Yes"/"No", comma-joined lists, …). */
export function formatSubmissionValue(type: FormField["type"] | undefined, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (type === "checkbox" || typeof value === "boolean") return value === true || value === "true" ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(String).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

type LabelledField = Pick<PublicFormField, "id" | "type" | "label" | "mapTo">;

/** Ordered label/value pairs for stored submission data (unknown keys are shown by id). */
export function submissionEntries(fields: LabelledField[], data: Record<string, unknown>): { id: string; label: string; value: string }[] {
  const entries: { id: string; label: string; value: string }[] = [];
  const known = new Set<string>();
  for (const f of fields) {
    known.add(f.id);
    const value = formatSubmissionValue(f.type, data[f.id]);
    if (value) entries.push({ id: f.id, label: f.label || f.id, value });
  }
  for (const [k, v] of Object.entries(data)) {
    if (known.has(k) || k.startsWith("_")) continue;
    const value = formatSubmissionValue(undefined, v);
    if (value) entries.push({ id: k, label: k, value });
  }
  return entries;
}

/** Plain-text summary used as the timeline entry body. */
export function submissionSummary(fields: LabelledField[], data: Record<string, unknown>, opts: { consent?: boolean } = {}): string {
  const lines = submissionEntries(fields, data).map((e) => `${e.label}: ${e.value}`);
  if (opts.consent) lines.push("Consent: given");
  return lines.join("\n");
}

const KEY_PRIORITY = ["fullName", "firstName", "lastName", "email", "phone", "companyName"];

/** The few most identifying values of a submission (for tables). `skip` drops fields mapped to those targets. */
export function keyValues(fields: LabelledField[], data: Record<string, unknown>, max = 3, skip: string[] = []): { label: string; value: string }[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const entries = submissionEntries(fields, data).filter((e) => !skip.includes(byId.get(e.id)?.mapTo ?? ""));
  const rank = (id: string) => {
    const i = KEY_PRIORITY.indexOf(byId.get(id)?.mapTo ?? "");
    return i === -1 ? KEY_PRIORITY.length : i;
  };
  return [...entries]
    .sort((a, b) => rank(a.id) - rank(b.id))
    .slice(0, max)
    .map(({ label, value }) => ({ label, value: value.length > 80 ? `${value.slice(0, 79)}…` : value }));
}

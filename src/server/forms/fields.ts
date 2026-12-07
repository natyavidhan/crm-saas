/**
 * Lead capture form field model: types, mapping targets, definition validation and defaults.
 * Pure & client-safe (zod only, no server imports) – shared by the builder UI, the public form
 * renderer and the submission service.
 */
import { z } from "zod";

// ───────────────────────────── Field types ─────────────────────────────

export const FIELD_TYPES = ["text", "email", "phone", "textarea", "number", "date", "select", "radio", "checkbox", "multiselect", "hidden"] as const;
export type FormFieldType = (typeof FIELD_TYPES)[number];

export const FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  text: "Short text",
  email: "Email",
  phone: "Phone",
  textarea: "Long text",
  number: "Number",
  date: "Date",
  select: "Dropdown",
  radio: "Radio buttons",
  checkbox: "Checkbox",
  multiselect: "Multi-select",
  hidden: "Hidden value",
};

export const OPTION_TYPES: readonly FormFieldType[] = ["select", "radio", "multiselect"];
export const hasOptions = (type: FormFieldType) => OPTION_TYPES.includes(type);

/** Maximum accepted length per field type (further capped by the mapping target). */
export const TYPE_MAX_LENGTH: Partial<Record<FormFieldType, number>> = {
  text: 500,
  email: 320,
  phone: 32,
  textarea: 5000,
  select: 100,
  radio: 100,
  hidden: 1000,
};

// ───────────────────────────── Mapping targets ─────────────────────────────

export const LEAD_TARGETS = [
  "firstName",
  "lastName",
  "fullName",
  "email",
  "phone",
  "companyName",
  "jobTitle",
  "website",
  "city",
  "state",
  "country",
  "postalCode",
  "description",
  "estimatedValue",
] as const;
export type LeadTarget = (typeof LEAD_TARGETS)[number];

export const CONSENT_TARGETS = ["emailOptIn", "whatsappOptIn"] as const;
export type ConsentTarget = (typeof CONSENT_TARGETS)[number];

const TEXTUAL: FormFieldType[] = ["text", "select", "radio", "hidden"];

export const LEAD_TARGET_META: Record<LeadTarget, { label: string; maxLength?: number; types: FormFieldType[] }> = {
  firstName: { label: "First name", maxLength: 100, types: TEXTUAL },
  lastName: { label: "Last name", maxLength: 100, types: TEXTUAL },
  fullName: { label: "Full name (split into first & last)", maxLength: 200, types: TEXTUAL },
  email: { label: "Email", maxLength: 320, types: ["email"] },
  phone: { label: "Phone", maxLength: 32, types: ["phone"] },
  companyName: { label: "Company", maxLength: 200, types: TEXTUAL },
  jobTitle: { label: "Job title", maxLength: 120, types: TEXTUAL },
  website: { label: "Website", maxLength: 300, types: ["text", "hidden"] },
  city: { label: "City", maxLength: 100, types: TEXTUAL },
  state: { label: "State", maxLength: 100, types: TEXTUAL },
  country: { label: "Country", maxLength: 100, types: TEXTUAL },
  postalCode: { label: "Postal code", maxLength: 20, types: ["text", "hidden"] },
  description: { label: "Description / message", maxLength: 5000, types: ["textarea", "text", "select", "radio", "hidden"] },
  estimatedValue: { label: "Estimated value", types: ["number", "hidden"] },
};

export const CONSENT_TARGET_META: Record<ConsentTarget, { label: string }> = {
  emailOptIn: { label: "Email marketing consent" },
  whatsappOptIn: { label: "WhatsApp consent" },
};

/** Lead identity targets – a form must map at least one of these. */
export const IDENTITY_TARGETS: readonly string[] = ["firstName", "fullName", "email"];

/** Lead custom field types (mirrors the Prisma `CustomFieldType` enum, kept as strings to stay client-safe). */
export type CustomFieldKind = "TEXT" | "TEXTAREA" | "NUMBER" | "DATE" | "BOOLEAN" | "SELECT" | "MULTISELECT" | "URL" | "EMAIL" | "PHONE";

export interface LeadCustomFieldDef {
  key: string;
  label: string;
  type: CustomFieldKind | string;
  options: string[];
  required: boolean;
}

export const CUSTOM_FIELD_COMPAT: Record<CustomFieldKind, FormFieldType[]> = {
  TEXT: ["text", "textarea", "select", "radio", "hidden"],
  TEXTAREA: ["textarea", "text", "select", "radio", "hidden"],
  URL: ["text", "hidden"],
  EMAIL: ["email", "hidden"],
  PHONE: ["phone", "hidden"],
  NUMBER: ["number", "hidden"],
  DATE: ["date", "hidden"],
  BOOLEAN: ["checkbox", "hidden"],
  SELECT: ["select", "radio", "hidden"],
  MULTISELECT: ["multiselect"],
};

export type ParsedTarget =
  | { kind: "none" }
  | { kind: "lead"; key: LeadTarget }
  | { kind: "consent"; key: ConsentTarget }
  | { kind: "custom"; key: string }
  | { kind: "invalid" };

export function parseMapTo(mapTo: string | null | undefined): ParsedTarget {
  if (!mapTo) return { kind: "none" };
  if ((LEAD_TARGETS as readonly string[]).includes(mapTo)) return { kind: "lead", key: mapTo as LeadTarget };
  if ((CONSENT_TARGETS as readonly string[]).includes(mapTo)) return { kind: "consent", key: mapTo as ConsentTarget };
  if (mapTo.startsWith("cf:") && /^cf:[a-z0-9_]{1,60}$/.test(mapTo)) return { kind: "custom", key: mapTo.slice(3) };
  return { kind: "invalid" };
}

/** Human-readable description of a mapping target. */
export function targetLabel(mapTo: string, customFields: Pick<LeadCustomFieldDef, "key" | "label">[] = []): string {
  const t = parseMapTo(mapTo);
  switch (t.kind) {
    case "none":
      return "Not mapped";
    case "lead":
      return LEAD_TARGET_META[t.key].label;
    case "consent":
      return CONSENT_TARGET_META[t.key].label;
    case "custom":
      return customFields.find((c) => c.key === t.key)?.label ?? `Custom field “${t.key}”`;
    default:
      return mapTo;
  }
}

/** Field types allowed for a mapping target (null = unknown target). */
export function compatibleTypes(mapTo: string, customFields: LeadCustomFieldDef[] = []): FormFieldType[] | null {
  const t = parseMapTo(mapTo);
  switch (t.kind) {
    case "none":
      return [...FIELD_TYPES];
    case "lead":
      return LEAD_TARGET_META[t.key].types;
    case "consent":
      return ["checkbox"];
    case "custom": {
      const def = customFields.find((c) => c.key === t.key);
      return def ? (CUSTOM_FIELD_COMPAT[def.type as CustomFieldKind] ?? null) : null;
    }
    default:
      return null;
  }
}

// ───────────────────────────── Field definition ─────────────────────────────

/** Keys used by the submission protocol; field ids can never take these names. */
export const META_KEYS = {
  token: "_t",
  honeypot: "_hp",
  consent: "_consent",
  embed: "_e",
  utmSource: "utm_source",
  utmMedium: "utm_medium",
  utmCampaign: "utm_campaign",
  utmTerm: "utm_term",
  utmContent: "utm_content",
  referrer: "referrer",
  pageUrl: "page_url",
} as const;

export const RESERVED_FIELD_IDS: readonly string[] = [...Object.values(META_KEYS), "_contactId"];

export const FIELD_ID_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .optional()
    .nullable()
    .transform((v) => v ?? "");

export const formFieldSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(FIELD_ID_PATTERN, "Use lowercase letters, numbers and underscores (max 40, starting with a letter).")
    .refine((v) => !RESERVED_FIELD_IDS.includes(v), "This name is reserved."),
  type: z.enum(FIELD_TYPES, { error: "Choose a field type." }),
  label: z.string().trim().min(1, "Label is required.").max(300, "Must be at most 300 characters."),
  placeholder: text(200),
  helpText: text(500),
  required: z.boolean().optional().default(false),
  options: z
    .array(z.string().trim().min(1, "Options can't be empty.").max(100, "Options are limited to 100 characters."))
    .max(100, "At most 100 options.")
    .optional()
    .default([]),
  defaultValue: text(1000),
  mapTo: z.string().trim().max(80).optional().nullable().transform((v) => v ?? ""),
});

export type FormField = z.output<typeof formFieldSchema>;
export type FormFieldInput = z.input<typeof formFieldSchema>;

export const formFieldsSchema = z.array(formFieldSchema).min(1, "Add at least one field.").max(50, "Forms are limited to 50 fields.");

export interface FieldDefinitionResult {
  fields: FormField[];
  errors: Record<string, string[]>;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * Validates a whole form definition (structure + mapping rules). Errors are keyed by
 * `fields.<index>.<prop>` (or `fields` for form-level problems). Returns normalised fields.
 */
export function validateFormFields(input: unknown, customFields: LeadCustomFieldDef[] = []): FieldDefinitionResult {
  const errors: Record<string, string[]> = {};
  const add = (key: string, message: string) => {
    (errors[key] ??= []).push(message);
  };
  const parsed = formFieldsSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) add(["fields", ...issue.path.map(String)].join("."), issue.message);
    return { fields: [], errors };
  }

  const fields = parsed.data.map((f) => normalizeField(f));
  const seenIds = new Map<string, number>();
  const seenTargets = new Map<string, number>();

  fields.forEach((f, i) => {
    const key = (prop: string) => `fields.${i}.${prop}`;
    if (seenIds.has(f.id)) add(key("id"), `“${f.id}” is used by another field.`);
    seenIds.set(f.id, i);

    if (hasOptions(f.type)) {
      if (!f.options.length) add(key("options"), "Add at least one option.");
      if (new Set(f.options.map((o) => o.toLowerCase())).size !== f.options.length) add(key("options"), "Options must be unique.");
    }

    if (f.type === "hidden" && !f.defaultValue) add(key("defaultValue"), "Hidden fields need a value.");

    const target = parseMapTo(f.mapTo);
    if (target.kind === "invalid") {
      add(key("mapTo"), "Unknown mapping target.");
      return;
    }
    if (target.kind === "none") return;
    if (seenTargets.has(f.mapTo)) add(key("mapTo"), `${targetLabel(f.mapTo, customFields)} is already mapped by another field.`);
    seenTargets.set(f.mapTo, i);

    const allowed = compatibleTypes(f.mapTo, customFields);
    if (!allowed) {
      add(key("mapTo"), "This custom field no longer exists.");
      return;
    }
    if (!allowed.includes(f.type)) {
      add(key("mapTo"), `${FIELD_TYPE_LABELS[f.type]} fields can't be saved to ${targetLabel(f.mapTo, customFields)}.`);
      return;
    }

    if (target.kind === "custom") {
      const def = customFields.find((c) => c.key === target.key)!;
      if ((def.type === "SELECT" || def.type === "MULTISELECT") && def.options.length && hasOptions(f.type)) {
        const invalid = f.options.filter((o) => !def.options.includes(o));
        if (invalid.length) add(key("options"), `Options must match the custom field's options (${def.options.join(", ")}).`);
      }
    }

    if (f.type === "hidden" && f.defaultValue) {
      const v = f.defaultValue;
      if (target.kind === "lead" && target.key === "estimatedValue" && !NUMERIC.test(v)) add(key("defaultValue"), "Enter a number.");
      else if (target.kind === "custom") {
        const def = customFields.find((c) => c.key === target.key)!;
        if (def.type === "NUMBER" && !NUMERIC.test(v)) add(key("defaultValue"), "Enter a number.");
        if (def.type === "DATE" && !isIsoDate(v)) add(key("defaultValue"), "Use the format YYYY-MM-DD.");
        if (def.type === "BOOLEAN" && !["true", "false"].includes(v)) add(key("defaultValue"), "Use true or false.");
        if (def.type === "SELECT" && def.options.length && !def.options.includes(v)) add(key("defaultValue"), `Use one of: ${def.options.join(", ")}.`);
        if (def.type === "URL" && !/^https?:\/\/\S+$/i.test(v)) add(key("defaultValue"), "Enter a URL starting with http(s)://");
        if (def.type === "EMAIL" && !z.email().safeParse(v).success) add(key("defaultValue"), "Enter a valid email.");
      }
    }
  });

  const targets = new Set(fields.map((f) => f.mapTo).filter(Boolean));
  if (!IDENTITY_TARGETS.some((t) => targets.has(t))) {
    add("fields", "Map at least one field to First name, Full name or Email so submissions can create leads.");
  }
  if (targets.has("fullName") && (targets.has("firstName") || targets.has("lastName"))) {
    add("fields", "Use either Full name or First/Last name, not both.");
  }
  return { fields, errors };
}

/** Drops settings that don't apply to the field's type. */
export function normalizeField(f: FormField): FormField {
  const out: FormField = { ...f, options: hasOptions(f.type) ? f.options : [] };
  if (f.type === "hidden") {
    out.required = false;
    out.placeholder = "";
    out.helpText = "";
  } else {
    out.defaultValue = "";
  }
  if (f.type === "checkbox" || f.type === "radio" || f.type === "multiselect" || f.type === "date") out.placeholder = "";
  return out;
}

/** Non-blocking warnings shown in the builder. */
export function formFieldWarnings(fields: FormField[], customFields: LeadCustomFieldDef[] = []): string[] {
  const warnings: string[] = [];
  for (const def of customFields.filter((d) => d.required)) {
    const f = fields.find((x) => x.mapTo === `cf:${def.key}`);
    if (!f || (!f.required && f.type !== "hidden")) {
      warnings.push(
        `“${def.label}” is a required lead field. Add it to the form as a required field – otherwise submissions are stored but no lead is created.`,
      );
    }
  }
  if (!fields.some((f) => f.mapTo === "email" || f.mapTo === "phone")) {
    warnings.push("Without an email or phone field, repeat visitors can't be matched to existing leads.");
  }
  return warnings;
}

export function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Derives a unique, stable field id from a label. */
export function fieldIdFromLabel(label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let base = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  if (!base || !/^[a-z]/.test(base)) base = `field_${base}`.replace(/_+$/g, "").slice(0, 32);
  if (RESERVED_FIELD_IDS.includes(base)) base = `${base}_field`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
  return id;
}

export function defaultFormFields(): FormField[] {
  const f = (p: Partial<FormField> & Pick<FormField, "id" | "type" | "label">): FormField => ({
    placeholder: "",
    helpText: "",
    required: false,
    options: [],
    defaultValue: "",
    mapTo: "",
    ...p,
  });
  return [
    f({ id: "first_name", type: "text", label: "First name", required: true, mapTo: "firstName" }),
    f({ id: "last_name", type: "text", label: "Last name", mapTo: "lastName" }),
    f({ id: "email", type: "email", label: "Email", required: true, mapTo: "email", placeholder: "you@company.com" }),
    f({ id: "phone", type: "phone", label: "Phone", mapTo: "phone", placeholder: "+91 98765 43210" }),
    f({ id: "company", type: "text", label: "Company", mapTo: "companyName" }),
    f({ id: "message", type: "textarea", label: "Message", mapTo: "description", placeholder: "How can we help?" }),
  ];
}

/** Reads stored JSON leniently (rows written before a schema change never break rendering). */
export function readStoredFields(json: unknown): FormField[] {
  if (!Array.isArray(json)) return [];
  const out: FormField[] = [];
  for (const raw of json) {
    const parsed = formFieldSchema.safeParse(raw);
    if (parsed.success) out.push(normalizeField(parsed.data));
  }
  return out;
}

/**
 * The subset of a field the public renderer needs. Hidden fields are included (so client-side
 * validation knows which lead fields they fill) but their values never leave the server – the
 * submission service always applies the stored default.
 */
export type PublicFormField = Pick<FormField, "id" | "type" | "label" | "placeholder" | "helpText" | "required" | "options" | "mapTo">;

export function toPublicFields(fields: FormField[]): PublicFormField[] {
  return fields.map(({ id, type, label, placeholder, helpText, required, options, mapTo }) => ({
    id,
    type,
    label: type === "hidden" ? "" : label,
    placeholder,
    helpText,
    required,
    options,
    mapTo,
  }));
}

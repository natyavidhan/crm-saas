/**
 * Dynamic submission validation built from a form's field definitions. Pure & client-safe: the
 * public form runs exactly the same coercion + zod schema in the browser that the submission
 * service runs on the server, so client and server error messages always agree.
 */
import { z } from "zod";
import { IDENTITY_TARGETS, LEAD_TARGET_META, META_KEYS, TYPE_MAX_LENGTH, isIsoDate, parseMapTo, type FormField } from "@/server/forms/fields";

export type SubmissionValue = string | number | boolean | string[];
export type SubmissionValues = Record<string, SubmissionValue>;

/** Minimal field shape needed for validation (public fields have no `defaultValue`). */
export type ValidatableField = Pick<FormField, "id" | "type" | "label" | "required" | "options" | "mapTo"> & { defaultValue?: string };

export interface ValidationOptions {
  requireConsent?: boolean;
}

export type ValidationResult =
  | { ok: true; values: SubmissionValues; consent: boolean }
  | { ok: false; fieldErrors: Record<string, string[]> };

export const MESSAGES = {
  required: "This field is required.",
  email: "Enter a valid email address.",
  phone: "Enter a valid phone number (at least 7 digits).",
  number: "Enter a number.",
  positive: "Enter a positive number.",
  date: "Enter a valid date.",
  option: "Choose one of the options.",
  options: "Choose from the listed options.",
  atLeastOne: "Choose at least one option.",
  tick: "Please tick this box to continue.",
  consent: "Please accept to continue.",
} as const;

const TRUE_VALUES = new Set(["true", "on", "1", "yes"]);

function first(v: unknown): unknown {
  return Array.isArray(v) ? v[0] : v;
}

export function isTruthy(v: unknown): boolean {
  const x = first(v);
  if (typeof x === "boolean") return x;
  if (typeof x === "number") return x === 1;
  return typeof x === "string" && TRUE_VALUES.has(x.trim().toLowerCase());
}

function toStringArray(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
  return arr
    .filter((x) => typeof x === "string" || typeof x === "number")
    .map((x) => String(x).trim())
    .filter(Boolean)
    .slice(0, 100);
}

/**
 * Normalises raw input (JSON body, urlencoded/multipart form data or browser FormData) into the
 * shapes the schema expects: trimmed strings (empty → absent), booleans for checkboxes and string
 * arrays for multi-selects. Hidden fields are ignored – their value comes from the definition.
 */
export function coerceSubmissionValues(fields: ValidatableField[], raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = raw[f.id];
    switch (f.type) {
      case "hidden":
        break;
      case "checkbox":
        out[f.id] = isTruthy(v);
        break;
      case "multiselect":
        out[f.id] = toStringArray(v);
        break;
      default: {
        const x = first(v);
        if (typeof x === "number" && Number.isFinite(x)) out[f.id] = f.type === "number" ? x : String(x);
        else if (typeof x === "string" && x.trim() !== "") out[f.id] = x.trim();
      }
    }
  }
  return out;
}

export function maxLengthFor(field: Pick<FormField, "type" | "mapTo">): number | undefined {
  const typeMax = TYPE_MAX_LENGTH[field.type];
  const target = parseMapTo(field.mapTo);
  const targetMax = target.kind === "lead" ? LEAD_TARGET_META[target.key].maxLength : undefined;
  if (typeMax === undefined) return targetMax;
  return targetMax === undefined ? typeMax : Math.min(typeMax, targetMax);
}

const digitCount = (v: string) => v.replace(/\D/g, "").length;

/** zod error option: "required" when the value is missing, otherwise `message`. */
const err = (message: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined || issue.input === null ? MESSAGES.required : message),
});

function fieldSchema(field: ValidatableField): z.ZodType {
  const max = maxLengthFor(field);
  const tooLong = `Must be at most ${max} characters.`;
  let schema: z.ZodType;
  switch (field.type) {
    case "email":
      schema = z.email(err(MESSAGES.email)).max(max ?? 320, tooLong);
      break;
    case "phone":
      schema = z
        .string(err(MESSAGES.phone))
        .max(max ?? 32, tooLong)
        .regex(/^\+?[0-9\s().-]+$/, MESSAGES.phone)
        .refine((v) => digitCount(v) >= 7 && digitCount(v) <= 15, MESSAGES.phone);
      break;
    case "number": {
      const positive = field.mapTo === "estimatedValue";
      schema = z.preprocess(
        (v) => (typeof v === "string" ? Number(v.replace(/[,\s₹]/g, "")) : v),
        z
          .number(err(MESSAGES.number))
          .min(positive ? 0 : -1e12, positive ? MESSAGES.positive : MESSAGES.number)
          .max(1e12, "That number is too large."),
      );
      break;
    }
    case "date":
      schema = z.string(err(MESSAGES.date)).refine(isIsoDate, MESSAGES.date);
      break;
    case "select":
    case "radio":
      schema = field.options.length ? z.enum(field.options as [string, ...string[]], err(MESSAGES.option)) : z.string(err(MESSAGES.option)).max(100);
      break;
    case "checkbox":
      return field.required ? z.literal(true, { error: MESSAGES.tick }) : z.boolean();
    case "multiselect": {
      const items = field.options.length ? z.enum(field.options as [string, ...string[]], { error: MESSAGES.options }) : z.string().max(100);
      const arr = z.array(items).max(Math.max(1, field.options.length), MESSAGES.options);
      return field.required ? arr.min(1, MESSAGES.atLeastOne) : arr;
    }
    default:
      schema = z
        .string(err(MESSAGES.required))
        .max(max ?? 500, tooLong);
  }
  return field.required ? schema : schema.optional();
}

/** Builds the zod object schema for a form's visitor-editable fields. */
export function buildSubmissionSchema(fields: ValidatableField[], opts: ValidationOptions = {}) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of fields) if (f.type !== "hidden") shape[f.id] = fieldSchema(f);
  if (opts.requireConsent) shape[META_KEYS.consent] = z.literal(true, { error: MESSAGES.consent });
  return z.object(shape);
}

function identityError(fields: ValidatableField[], values: Record<string, unknown>): [string, string] | null {
  const identity = fields.filter((f) => IDENTITY_TARGETS.includes(f.mapTo));
  if (!identity.length || identity.some((f) => f.type === "hidden")) return null;
  const filled = identity.some((f) => {
    const v = values[f.id];
    return typeof v === "string" ? v.trim() !== "" : v !== undefined && v !== null;
  });
  if (filled) return null;
  const labels = identity.map((f) => f.label || f.id);
  return [identity[0]!.id, `Please fill in ${labels.join(" or ")}.`];
}

/**
 * Coerces + validates raw input. On success returns typed values (including hidden-field defaults
 * when the definition carries them) and whether consent was given.
 */
export function validateSubmission(fields: ValidatableField[], raw: Record<string, unknown>, opts: ValidationOptions = {}): ValidationResult {
  const input = coerceSubmissionValues(fields, raw);
  const consent = isTruthy(raw[META_KEYS.consent]);
  if (opts.requireConsent) input[META_KEYS.consent] = consent;
  const parsed = buildSubmissionSchema(fields, opts).safeParse(input);
  const fieldErrors: Record<string, string[]> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path.length ? String(issue.path[0]) : "_form";
      if (!fieldErrors[key]) fieldErrors[key] = [issue.message];
    }
  }
  const identity = identityError(fields, input);
  if (identity && !fields.some((f) => IDENTITY_TARGETS.includes(f.mapTo) && fieldErrors[f.id])) {
    fieldErrors[identity[0]] = [identity[1]];
  }
  if (Object.keys(fieldErrors).length) return { ok: false, fieldErrors };

  const values: SubmissionValues = {};
  for (const [k, v] of Object.entries(parsed.data as Record<string, unknown>)) {
    if (k === META_KEYS.consent || v === undefined) continue;
    values[k] = v as SubmissionValue;
  }
  for (const f of fields) if (f.type === "hidden" && f.defaultValue) values[f.id] = f.defaultValue;
  return { ok: true, values, consent };
}

/** Validates a single field (used for live re-validation in the browser). */
export function validateField(field: ValidatableField, raw: Record<string, unknown>): string | null {
  if (field.type === "hidden") return null;
  const input = coerceSubmissionValues([field], raw);
  const parsed = fieldSchema(field).safeParse(input[field.id]);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? MESSAGES.required);
}

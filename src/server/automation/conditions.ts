/**
 * Generic condition evaluator shared by workflows, assignment rules and segments.
 * Pure & client-safe (no server imports).
 */
export const OPERATORS = {
  equals: "is",
  not_equals: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  in: "is any of",
  not_in: "is none of",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  is_true: "is true",
  is_false: "is false",
  within_last_days: "within the last (days)",
  older_than_days: "more than (days) ago",
  before: "is before",
  after: "is after",
} as const;

export type Operator = keyof typeof OPERATORS;

export interface Condition {
  field: string;
  operator: Operator;
  value?: unknown;
}

export interface ConditionGroup {
  match: "all" | "any";
  conditions: Condition[];
}

export const VALUELESS_OPERATORS: Operator[] = ["is_empty", "is_not_empty", "is_true", "is_false"];

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function norm(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object" && "toString" in (v as object)) return String(v).trim().toLowerCase();
  return String(v).trim().toLowerCase();
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "object" && v !== null && "toNumber" in v) return (v as { toNumber: () => number }).toNumber();
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toDate(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(norm);
  if (typeof value === "string") return value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return value === undefined || value === null ? [] : [norm(value)];
}

const DAY = 86_400_000;

export function evaluateCondition(cond: Condition, context: Record<string, unknown>, now = new Date()): boolean {
  const actual = getPath(context, cond.field);
  const expected = cond.value;
  const actualIsArray = Array.isArray(actual);
  switch (cond.operator) {
    case "equals":
      return actualIsArray ? (actual as unknown[]).map(norm).includes(norm(expected)) : norm(actual) === norm(expected);
    case "not_equals":
      return actualIsArray ? !(actual as unknown[]).map(norm).includes(norm(expected)) : norm(actual) !== norm(expected);
    case "contains":
      return actualIsArray
        ? (actual as unknown[]).map(norm).some((a) => a.includes(norm(expected)))
        : norm(actual).includes(norm(expected));
    case "not_contains":
      return actualIsArray
        ? !(actual as unknown[]).map(norm).some((a) => a.includes(norm(expected)))
        : !norm(actual).includes(norm(expected));
    case "starts_with":
      return norm(actual).startsWith(norm(expected));
    case "in": {
      const options = listOf(expected);
      return actualIsArray ? (actual as unknown[]).map(norm).some((a) => options.includes(a)) : options.includes(norm(actual));
    }
    case "not_in": {
      const options = listOf(expected);
      return actualIsArray ? !(actual as unknown[]).map(norm).some((a) => options.includes(a)) : !options.includes(norm(actual));
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const a = toNum(actual);
      const b = toNum(expected);
      if (a === null || b === null) return false;
      return cond.operator === "gt" ? a > b : cond.operator === "gte" ? a >= b : cond.operator === "lt" ? a < b : a <= b;
    }
    case "is_empty":
      return actualIsArray ? (actual as unknown[]).length === 0 : norm(actual) === "";
    case "is_not_empty":
      return actualIsArray ? (actual as unknown[]).length > 0 : norm(actual) !== "";
    case "is_true":
      return actual === true || norm(actual) === "true" || norm(actual) === "yes";
    case "is_false":
      return !(actual === true || norm(actual) === "true" || norm(actual) === "yes");
    case "within_last_days": {
      const d = toDate(actual);
      const days = toNum(expected);
      if (!d || days === null) return false;
      return now.getTime() - d.getTime() <= days * DAY && d.getTime() <= now.getTime();
    }
    case "older_than_days": {
      const d = toDate(actual);
      const days = toNum(expected);
      if (!d || days === null) return false;
      return now.getTime() - d.getTime() > days * DAY;
    }
    case "before": {
      const a = toDate(actual);
      const b = toDate(expected);
      return Boolean(a && b && a < b);
    }
    case "after": {
      const a = toDate(actual);
      const b = toDate(expected);
      return Boolean(a && b && a > b);
    }
    default:
      return false;
  }
}

export function evaluateGroup(group: ConditionGroup | null | undefined, context: Record<string, unknown>, now = new Date()): boolean {
  if (!group || !group.conditions?.length) return true;
  const results = group.conditions.map((c) => evaluateCondition(c, context, now));
  return group.match === "any" ? results.some(Boolean) : results.every(Boolean);
}

/** Field catalogue used by condition builders in the UI (label, path, input type). */
export interface FieldOption {
  path: string;
  label: string;
  type: "text" | "number" | "date" | "boolean" | "select" | "tags";
  options?: { value: string; label: string }[];
}

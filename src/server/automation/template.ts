import { getPath } from "@/server/automation/conditions";

/**
 * Minimal, safe template rendering: `{{ path.to.value }}` with optional fallback
 * `{{ lead.firstName | there }}`. No code execution, no helpers. HTML-escapes values when
 * `html` is set.
 */
const TOKEN = /\{\{\s*([a-zA-Z0-9_.]+)\s*(?:\|\s*([^}]*?))?\s*\}\}/g;

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) return value.map(stringify).join(", ");
  if (typeof value === "object") {
    if ("toFixed" in (value as object) && typeof (value as { toString: () => string }).toString === "function") return String(value);
    return JSON.stringify(value);
  }
  return String(value);
}

export function renderTemplate(template: string | null | undefined, context: Record<string, unknown>, opts: { html?: boolean } = {}): string {
  if (!template) return "";
  return template.replace(TOKEN, (_m, path: string, fallback?: string) => {
    const raw = stringify(getPath(context, path));
    const value = raw === "" ? (fallback ?? "") : raw;
    return opts.html ? escapeHtml(value) : value;
  });
}

/** Variables referenced in a template (for validation / UI hints). */
export function templateVariables(template: string | null | undefined): string[] {
  if (!template) return [];
  return [...new Set([...template.matchAll(TOKEN)].map((m) => m[1]!))];
}

/** Converts plain text to simple HTML paragraphs (used for emails written as text). */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

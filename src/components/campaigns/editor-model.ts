/**
 * Client-side model of the campaign editor: converts between the stored step shape and the form
 * state, and renders previews with sample data. Pure – no React.
 */
import { renderTemplate, escapeHtml } from "@/server/automation/template";
import { SAMPLE_CONTEXT } from "@/lib/merge-tags";
import { splitDelay, toMinutes, type CampaignChannel, type CampaignKind, type CampaignStepDraft, type CampaignTemplateRef, type DelayUnit } from "@/components/campaigns/campaign-logic";

export interface TemplateOption extends CampaignTemplateRef {
  category: string;
  whatsappLanguage: string | null;
}

export type StepMode = "text" | "html" | "template";

export interface StepState {
  key: string;
  amount: number;
  unit: DelayUnit;
  mode: StepMode;
  subject: string;
  body: string;
  bodyHtml: string;
  templateId: string;
}

let counter = 0;
/** Keys of steps added in the browser (initial steps use their position so server and client render the same ids). */
export const stepKey = () => `step-new-${(counter++).toString(36)}`;

export function newStep(channel: CampaignChannel, previous?: StepState, key = stepKey()): StepState {
  return {
    key,
    amount: previous ? 2 : 0,
    unit: "days",
    mode: channel === "WHATSAPP" ? "template" : "text",
    subject: "",
    body: "",
    bodyHtml: "",
    templateId: "",
  };
}

export function fromDraft(step: CampaignStepDraft, index: number): StepState {
  const { amount, unit } = splitDelay(step.delayMinutes);
  return {
    key: `step-${index}`,
    amount,
    unit,
    mode: step.templateId ? "template" : step.bodyHtml ? "html" : "text",
    subject: step.subject ?? "",
    body: step.body,
    bodyHtml: step.bodyHtml ?? "",
    templateId: step.templateId ?? "",
  };
}

export function toDraft(step: StepState, channel: CampaignChannel, type: CampaignKind): CampaignStepDraft {
  const delayMinutes = type === "ONE_TIME" ? 0 : toMinutes(step.amount, step.unit);
  if (channel === "WHATSAPP") return { delayMinutes, subject: null, body: "", bodyHtml: null, templateId: step.templateId || null };
  if (step.mode === "template") return { delayMinutes, subject: step.subject.trim() || null, body: "", bodyHtml: null, templateId: step.templateId || null };
  if (step.mode === "html") return { delayMinutes, subject: step.subject.trim() || null, body: "", bodyHtml: step.bodyHtml.trim() || null, templateId: null };
  return { delayMinutes, subject: step.subject.trim() || null, body: step.body, bodyHtml: null, templateId: null };
}

export function sampleContext(orgName: string, userName: string): Record<string, unknown> {
  return {
    ...SAMPLE_CONTEXT,
    company: { name: "Sample Traders" },
    user: { name: userName },
    organization: { name: orgName },
  };
}

export interface RenderedPreview {
  channel: CampaignChannel;
  subject: string;
  text: string;
  html: string | null;
  templateLabel: string | null;
  missing: string | null;
}

/** Renders one step the way the campaign runner will, using sample recipient data. */
export function renderStep(step: StepState, channel: CampaignChannel, templates: TemplateOption[], ctx: Record<string, unknown>): RenderedPreview {
  const tpl = step.templateId ? templates.find((t) => t.id === step.templateId) : undefined;
  if (channel === "WHATSAPP") {
    if (!tpl) return { channel, subject: "", text: "", html: null, templateLabel: null, missing: "Choose an approved WhatsApp template to see the message." };
    const text = tpl.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n: string) => {
      const path = tpl.variables[Number(n) - 1];
      return path ? renderTemplate(`{{${path}}}`, ctx) || "-" : `{{${n}}}`;
    });
    return { channel, subject: "", text, html: null, templateLabel: `${tpl.whatsappTemplateName ?? tpl.name} · ${tpl.whatsappLanguage ?? "en"}`, missing: null };
  }
  if (step.mode === "template") {
    if (!tpl) return { channel, subject: "", text: "", html: null, templateLabel: null, missing: "Choose an email template to see the message." };
    const subject = renderTemplate(step.subject.trim() || tpl.subject || "", ctx);
    return { channel, subject, text: renderTemplate(tpl.body, ctx), html: tpl.bodyHtml ? renderTemplate(tpl.bodyHtml, ctx, { html: true }) : null, templateLabel: tpl.name, missing: null };
  }
  if (step.mode === "html") {
    return { channel, subject: renderTemplate(step.subject, ctx), text: "", html: step.bodyHtml.trim() ? renderTemplate(step.bodyHtml, ctx, { html: true }) : null, templateLabel: null, missing: step.bodyHtml.trim() ? null : "Write the HTML to see the message." };
  }
  return { channel, subject: renderTemplate(step.subject, ctx), text: renderTemplate(step.body, ctx), html: null, templateLabel: null, missing: step.body.trim() ? null : "Write the message to see a preview." };
}

/** Email preview document (shown in a sandboxed iframe), including the footer every campaign email gets. */
export function emailPreviewDocument(html: string, orgName: string) {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:16px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.6;color:#18181b;background:#fff">${html}<hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0 12px"><p style="font-size:12px;color:#71717a">Sent by ${escapeHtml(orgName)} · <u>Unsubscribe</u></p></body></html>`;
}

/** Inserts text at the caret of an input/textarea and returns the new value and caret position. */
export function insertAtCaret(el: HTMLInputElement | HTMLTextAreaElement | null, value: string, insert: string): { next: string; caret: number } {
  const start = el?.selectionStart ?? value.length;
  const end = el?.selectionEnd ?? value.length;
  return { next: value.slice(0, start) + insert + value.slice(end), caret: start + insert.length };
}

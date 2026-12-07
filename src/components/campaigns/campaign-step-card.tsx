"use client";

import { useRef } from "react";
import Link from "next/link";
import { ArrowDownIcon, ArrowUpIcon, CircleAlertIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { FieldErrorText } from "@/components/shared/form-message";
import { CAMPAIGN_MERGE_TAG_GROUPS, DELAY_UNITS, type CampaignChannel, type CampaignIssue, type CampaignKind, type DelayUnit } from "@/components/campaigns/campaign-logic";
import { insertAtCaret, type StepMode, type StepState, type TemplateOption } from "@/components/campaigns/editor-model";
import { whatsappPlaceholderCount } from "@/lib/merge-tags";
import { cn } from "@/lib/utils";

const APPROVAL_LABEL: Record<string, string> = { APPROVED: "approved", PENDING: "pending approval", REJECTED: "rejected", NOT_REQUIRED: "not submitted" };
const MERGE_LABEL = new Map(CAMPAIGN_MERGE_TAG_GROUPS.flatMap((g) => g.tags.map((t) => [t.path, `${g.label}: ${t.label}`] as const)));

function MergeTagSelect({ label, onPick }: { label: string; onPick: (path: string) => void }) {
  return (
    <NativeSelect
      aria-label={label}
      className="h-7 w-44 text-xs"
      value=""
      onChange={(e) => {
        if (e.target.value) onPick(e.target.value);
      }}
    >
      <option value="">Insert merge tag…</option>
      {CAMPAIGN_MERGE_TAG_GROUPS.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.tags.map((t) => (
            <option key={t.path} value={t.path}>
              {t.label}
            </option>
          ))}
        </optgroup>
      ))}
    </NativeSelect>
  );
}

const MODES: { value: StepMode; label: string }[] = [
  { value: "text", label: "Write" },
  { value: "html", label: "HTML" },
  { value: "template", label: "Template" },
];

export function StepCard({
  index,
  count,
  step,
  channel,
  type,
  offsetLabel,
  templates,
  issues,
  fieldErrors,
  canManageTemplates,
  onChange,
  onRemove,
  onMove,
}: {
  index: number;
  count: number;
  step: StepState;
  channel: CampaignChannel;
  type: CampaignKind;
  offsetLabel: string;
  templates: TemplateOption[];
  issues: CampaignIssue[];
  fieldErrors: Record<string, string[]>;
  canManageTemplates: boolean;
  onChange: (patch: Partial<StepState>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const id = (field: string) => `${step.key}-${field}`;
  const errorsFor = (field: string) => fieldErrors[`steps.${index}.${field}`];
  const issueFor = (field: string) => issues.filter((i) => i.path === `steps.${index}.${field}`);
  const channelTemplates = templates.filter((t) => t.channel === channel);
  const selected = step.templateId ? templates.find((t) => t.id === step.templateId) : undefined;
  const mode: StepMode = channel === "WHATSAPP" ? "template" : step.mode;

  function insert(field: "subject" | "body" | "bodyHtml", path: string) {
    const el = field === "subject" ? subjectRef.current : bodyRef.current;
    const current = step[field];
    const { next, caret } = insertAtCaret(el, current, `{{${path}}}`);
    onChange({ [field]: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  }

  const stepIssues = issues.filter((i) => i.path.startsWith(`steps.${index}.`));

  return (
    <li className={cn("rounded-lg border bg-card", stepIssues.length && "border-warning/50")} aria-label={`Message ${index + 1}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <p className="text-sm font-medium">
          Message {index + 1}
          <span className="ml-2 text-xs font-normal text-muted-foreground">{offsetLabel}</span>
        </p>
        {type === "DRIP" ? (
          <div className="flex items-center gap-0.5">
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move message ${index + 1} up`} disabled={index === 0} onClick={() => onMove(-1)}>
              <ArrowUpIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move message ${index + 1} down`} disabled={index === count - 1} onClick={() => onMove(1)}>
              <ArrowDownIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" className="text-destructive" aria-label={`Remove message ${index + 1}`} disabled={count === 1} onClick={onRemove}>
              <Trash2Icon />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-3 p-3">
        {type === "DRIP" ? (
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">{index === 0 ? "Send after enrolment" : `Wait after message ${index}`}</legend>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={id("amount")}
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                className="w-24"
                aria-label="Delay amount"
                aria-invalid={Boolean(issueFor("delayMinutes").length || errorsFor("delayMinutes"))}
                value={Number.isFinite(step.amount) ? step.amount : 0}
                onChange={(e) => onChange({ amount: e.target.value === "" ? 0 : Math.max(0, Number(e.target.value)) })}
              />
              <NativeSelect aria-label="Delay unit" className="w-32" value={step.unit} onChange={(e) => onChange({ unit: e.target.value as DelayUnit })}>
                {DELAY_UNITS.map((u) => (
                  <option key={u.value} value={u.value}>
                    {u.label}
                  </option>
                ))}
              </NativeSelect>
              <span className="text-xs text-muted-foreground">{index === 0 ? "0 sends immediately when someone is enrolled." : `after message ${index} is sent`}</span>
            </div>
            <FieldErrorText errors={errorsFor("delayMinutes")} />
          </fieldset>
        ) : null}

        {channel === "EMAIL" ? (
          <div role="group" aria-label={`Content type for message ${index + 1}`} className="inline-flex w-fit rounded-lg border p-0.5">
            {MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                aria-pressed={mode === m.value}
                className={cn("rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none", mode === m.value && "bg-secondary text-foreground")}
                onClick={() => onChange({ mode: m.value, ...(m.value !== "template" ? { templateId: "" } : {}) })}
              >
                {m.label}
              </button>
            ))}
          </div>
        ) : null}

        {mode === "template" ? (
          <div className="grid gap-1.5">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor={id("template")}>{channel === "WHATSAPP" ? "Approved WhatsApp template" : "Email template"}</Label>
              {canManageTemplates ? (
                <Link href="/settings/templates" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                  Manage templates
                </Link>
              ) : null}
            </div>
            <NativeSelect id={id("template")} value={step.templateId} onChange={(e) => onChange({ templateId: e.target.value })} aria-invalid={Boolean(issueFor("templateId").length || errorsFor("templateId"))}>
              <option value="">{channelTemplates.length ? "Choose a template…" : "No templates for this channel yet"}</option>
              {channelTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {channel === "WHATSAPP" ? ` (${APPROVAL_LABEL[t.whatsappStatus] ?? t.whatsappStatus.toLowerCase()}${t.variables.filter(Boolean).length < whatsappPlaceholderCount(t.body) ? ", placeholders not mapped" : ""})` : ""}
                </option>
              ))}
            </NativeSelect>
            <FieldErrorText errors={errorsFor("templateId")} />
            {channel === "WHATSAPP" && selected ? (
              <div className="grid gap-1 rounded-md bg-muted/40 px-3 py-2 text-xs">
                <p className="font-mono text-muted-foreground">
                  {selected.whatsappTemplateName ?? "—"} · {selected.whatsappLanguage ?? "en"} · {APPROVAL_LABEL[selected.whatsappStatus] ?? selected.whatsappStatus}
                </p>
                <p className="whitespace-pre-wrap">{selected.body}</p>
                {whatsappPlaceholderCount(selected.body) ? (
                  <ul className="grid gap-0.5 text-muted-foreground">
                    {Array.from({ length: whatsappPlaceholderCount(selected.body) }, (_, i) => (
                      <li key={i}>
                        <code>{`{{${i + 1}}}`}</code> → {selected.variables[i] ? (MERGE_LABEL.get(selected.variables[i]!) ?? selected.variables[i]) : <span className="text-destructive">not mapped</span>}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {channel === "EMAIL" ? (
              <div className="grid gap-1.5">
                <div className="flex items-end justify-between gap-2">
                  <Label htmlFor={id("subject")}>Subject override (optional)</Label>
                  <MergeTagSelect label={`Insert merge tag into the subject of message ${index + 1}`} onPick={(p) => insert("subject", p)} />
                </div>
                <Input id={id("subject")} ref={subjectRef} value={step.subject} placeholder={selected?.subject ?? "Uses the template's subject"} onChange={(e) => onChange({ subject: e.target.value })} />
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div className="grid gap-1.5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <Label htmlFor={id("subject")}>Subject</Label>
                <MergeTagSelect label={`Insert merge tag into the subject of message ${index + 1}`} onPick={(p) => insert("subject", p)} />
              </div>
              <Input id={id("subject")} ref={subjectRef} value={step.subject} maxLength={300} onChange={(e) => onChange({ subject: e.target.value })} aria-invalid={Boolean(issueFor("subject").length || errorsFor("subject"))} placeholder="e.g. {{contact.firstName}}, your year-end offer" />
              <FieldErrorText errors={errorsFor("subject")} />
            </div>
            <div className="grid gap-1.5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <Label htmlFor={id("body")}>{mode === "html" ? "HTML body" : "Message"}</Label>
                <MergeTagSelect label={`Insert merge tag into message ${index + 1}`} onPick={(p) => insert(mode === "html" ? "bodyHtml" : "body", p)} />
              </div>
              <Textarea
                id={id("body")}
                ref={bodyRef}
                rows={mode === "html" ? 10 : 8}
                className="font-mono text-sm"
                value={mode === "html" ? step.bodyHtml : step.body}
                onChange={(e) => onChange(mode === "html" ? { bodyHtml: e.target.value } : { body: e.target.value })}
                aria-invalid={Boolean(issueFor("body").length || errorsFor("body"))}
                aria-describedby={id("body-help")}
                placeholder={mode === "html" ? "<p>Hi {{contact.firstName}},</p>" : "Hi {{contact.firstName | there}},\n\n…"}
              />
              <p id={id("body-help")} className="text-xs text-muted-foreground">
                {mode === "html"
                  ? "Scripts are not allowed by email clients. Links are tracked when click tracking is on; a plain-text version is generated automatically."
                  : "Add a fallback after “|” for empty fields. An unsubscribe link is added to every campaign email automatically."}
              </p>
              <FieldErrorText errors={errorsFor("body")} />
            </div>
          </>
        )}

        {stepIssues.length ? (
          <ul className="grid gap-1">
            {stepIssues.map((i) => (
              <li key={i.message} className="flex items-start gap-1.5 text-xs text-foreground">
                <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                {i.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

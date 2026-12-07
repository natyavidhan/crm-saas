"use client";

import { PlusIcon, TrashIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ConditionBuilder, type FieldGroup } from "@/components/automation/condition-builder";
import { ACTIONS, CONDITION_FIELDS, TEMPLATE_VARIABLES, TRIGGERS, type NodeType } from "@/server/automation/catalog";
import type { ConditionGroup } from "@/server/automation/conditions";
import { nodeTitle, type WfNode } from "./wf-node";

export interface BuilderOptions {
  leadStages: { id: string; name: string }[];
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
  templates: { id: string; name: string; channel: "EMAIL" | "WHATSAPP"; whatsappStatus: string }[];
  tags: { id: string; name: string }[];
  campaigns: { id: string; name: string; status: string }[];
  forms: { id: string; name: string }[];
  incomingWebhooks: { id: string; name: string }[];
  users: { id: string; name: string }[];
  sources: string[];
}

const UNIT_LABEL: Record<string, string> = { minutes: "minute(s)", hours: "hour(s)", days: "day(s)" };

/** One-line description shown on the canvas card. */
export function summarize(type: NodeType, kind: string, c: Record<string, unknown>, o: BuilderOptions): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  const stage = (id: unknown) => o.leadStages.find((x) => x.id === id)?.name ?? o.pipelines.flatMap((p) => p.stages).find((x) => x.id === id)?.name;
  const tpl = (id: unknown) => o.templates.find((t) => t.id === id)?.name;
  const user = (id: unknown) => (id === "owner" ? "record owner" : typeof id === "string" && id.startsWith("role:") ? id.slice(5).replace("_", " ").toLowerCase() + "s" : o.users.find((u) => u.id === id)?.name);
  if (type === "CONDITION") {
    const n = ((c.conditions as unknown[]) ?? []).length;
    return n ? `${n} condition${n > 1 ? "s" : ""} (${c.match === "any" ? "any" : "all"})` : "No conditions yet";
  }
  if (type === "BRANCH") return `${((c.branches as unknown[]) ?? []).length} path(s) + else`;
  if (type === "DELAY") return c.mode === "until" ? `Until ${s(c.until).replace("T", " ")}` : `Wait ${c.amount ?? "?"} ${UNIT_LABEL[s(c.unit)] ?? ""}`;
  switch (kind) {
    case "lead.stage_changed":
      return c.toStageId ? `To ${stage(c.toStageId) ?? "?"}` : "Any stage change";
    case "deal.stage_changed":
      return c.toStageId ? `To ${stage(c.toStageId) ?? "?"}` : "Any stage change";
    case "form.submitted":
      return c.formId ? (o.forms.find((f) => f.id === c.formId)?.name ?? "Form") : "Any form";
    case "schedule":
      return c.mode === "once" ? `Once at ${s(c.at).replace("T", " ")}` : `Cron ${s(c.cron)}`;
    case "customer.inactive":
      return `No activity for ${c.days ?? "?"} days`;
    case "task.overdue":
      return `${s(c.taskType) || "FOLLOW_UP"} tasks`;
    case "send_email":
      return c.templateId ? `Template: ${tpl(c.templateId) ?? "?"}` : s(c.subject) || "Custom email";
    case "send_whatsapp":
      return c.templateId ? `Template: ${tpl(c.templateId) ?? "?"}` : "Free-text (24h window only)";
    case "assign_lead":
      return c.mode === "user" ? `To ${user(c.userId) ?? "?"}` : "Via distribution rules";
    case "update_lead_stage":
      return `To ${stage(c.stageId) ?? "?"}`;
    case "add_tag":
    case "remove_tag":
      return o.tags.find((t) => t.id === c.tagId)?.name ?? "Choose a tag";
    case "create_task":
    case "schedule_follow_up":
      return `${s(c.title)} · in ${c.dueAmount ?? "?"} ${UNIT_LABEL[s(c.dueUnit)] ?? ""}`;
    case "notify_user":
      return `${user(c.to) ?? "?"}: ${s(c.title)}`;
    case "send_webhook":
      return s(c.url) || "Set a URL";
    case "add_to_campaign":
      return o.campaigns.find((x) => x.id === c.campaignId)?.name ?? "Choose a campaign";
    default:
      return "";
  }
}

function conditionFields(o: BuilderOptions): FieldGroup[] {
  return CONDITION_FIELDS.map((g) => ({
    group: g.group,
    fields: g.fields.map((f) => ({
      path: f.path,
      label: f.label,
      type: f.type,
      options:
        f.type === "stage"
          ? o.leadStages.map((s) => ({ value: s.name, label: s.name }))
          : f.type === "source"
            ? o.sources.map((s) => ({ value: s, label: s }))
            : f.type === "user"
              ? o.users.map((u) => ({ value: u.id, label: u.name }))
              : f.type === "tags"
                ? o.tags.map((t) => ({ value: t.name, label: t.name }))
                : undefined,
    })),
  }));
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Variables({ onInsert }: { onInsert: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {TEMPLATE_VARIABLES.map((v) => (
        <button key={v} type="button" onClick={() => onInsert(`{{${v}}}`)} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-foreground">
          {v}
        </button>
      ))}
    </div>
  );
}

function AssigneeSelect({ value, onChange, users, allowRoles }: { value: string; onChange: (v: string) => void; users: { id: string; name: string }[]; allowRoles?: boolean }) {
  return (
    <NativeSelect value={value} onChange={(e) => onChange(e.target.value)} aria-label="Assignee">
      <option value="owner">Record owner</option>
      {allowRoles ? (
        <optgroup label="Roles">
          <option value="role:ORG_ADMIN">All organisation admins</option>
          <option value="role:SALES_MANAGER">All sales managers</option>
          <option value="role:MARKETING_EXECUTIVE">All marketing executives</option>
        </optgroup>
      ) : null}
      <optgroup label="People">
        {users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </optgroup>
    </NativeSelect>
  );
}

const UPDATE_FIELDS = [
  ["lead.estimatedValue", "Lead · estimated value"],
  ["lead.city", "Lead · city"],
  ["lead.state", "Lead · state"],
  ["lead.jobTitle", "Lead · job title"],
  ["lead.companyName", "Lead · company"],
  ["lead.emailOptIn", "Lead · email opt-in (true/false)"],
  ["lead.whatsappOptIn", "Lead · WhatsApp opt-in (true/false)"],
  ["contact.lifecycleStage", "Contact · lifecycle (PROSPECT/CUSTOMER/CHURNED)"],
  ["contact.city", "Contact · city"],
  ["contact.jobTitle", "Contact · job title"],
  ["contact.emailOptIn", "Contact · email opt-in (true/false)"],
  ["deal.value", "Deal · value"],
  ["deal.probability", "Deal · probability"],
  ["deal.expectedCloseDate", "Deal · expected close (YYYY-MM-DD)"],
] as const;

export function Inspector({
  node,
  options,
  readOnly,
  onChange,
  onDelete,
  issues,
}: {
  node: WfNode;
  options: BuilderOptions;
  readOnly: boolean;
  onChange: (patch: { label?: string; config?: Record<string, unknown>; kind?: string }) => void;
  onDelete: () => void;
  issues: string[];
}) {
  const { type, kind } = node.data;
  const c = node.data.config;
  const set = (patch: Record<string, unknown>) => onChange({ config: { ...c, ...patch } });
  const str = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : c[k] === undefined || c[k] === null ? "" : String(c[k]));
  const emailTemplates = options.templates.filter((t) => t.channel === "EMAIL");
  const waTemplates = options.templates.filter((t) => t.channel === "WHATSAPP");
  const fields = conditionFields(options);

  return (
    <fieldset disabled={readOnly} className="grid gap-4 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{type.toLowerCase()}</p>
          <h2 className="truncate text-sm font-semibold">{nodeTitle(node.data)}</h2>
        </div>
        {type !== "TRIGGER" && !readOnly ? (
          <Button variant="ghost" size="icon-sm" aria-label="Delete step" onClick={onDelete}>
            <TrashIcon />
          </Button>
        ) : null}
      </div>
      {issues.length ? (
        <ul className="grid gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
          {issues.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      ) : null}
      <Field label="Step name (optional)">
        <Input value={node.data.label ?? ""} placeholder={nodeTitle({ ...node.data, label: undefined })} onChange={(e) => onChange({ label: e.target.value || undefined })} />
      </Field>

      {type === "TRIGGER" ? (
        <>
          <Field label="When" hint={TRIGGERS.find((t) => t.kind === kind)?.description}>
            <NativeSelect value={kind} onChange={(e) => onChange({ kind: e.target.value, config: {} })}>
              {TRIGGERS.filter((t) => t.kind !== "manual").map((t) => (
                <option key={t.kind} value={t.kind}>
                  {t.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {kind === "lead.stage_changed" ? (
            <>
              <Field label="To stage">
                <NativeSelect value={str("toStageId")} onChange={(e) => set({ toStageId: e.target.value || null })}>
                  <option value="">Any stage</option>
                  {options.leadStages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="From stage">
                <NativeSelect value={str("fromStageId")} onChange={(e) => set({ fromStageId: e.target.value || null })}>
                  <option value="">Any stage</option>
                  {options.leadStages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </>
          ) : null}
          {kind === "deal.stage_changed" ? (
            <Field label="To stage">
              <NativeSelect value={str("toStageId")} onChange={(e) => set({ toStageId: e.target.value || null })}>
                <option value="">Any stage</option>
                {options.pipelines.map((p) => (
                  <optgroup key={p.id} label={p.name}>
                    {p.stages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "form.submitted" ? (
            <Field label="Form">
              <NativeSelect value={str("formId")} onChange={(e) => set({ formId: e.target.value || null })}>
                <option value="">Any form</option>
                {options.forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "whatsapp.received" ? (
            <Field label="Only when the message contains (optional)">
              <Input value={str("keyword")} onChange={(e) => set({ keyword: e.target.value || null })} placeholder="e.g. price" />
            </Field>
          ) : null}
          {kind === "task.overdue" || kind === "task.completed" ? (
            <Field label="Task type">
              <NativeSelect value={str("taskType") || (kind === "task.overdue" ? "FOLLOW_UP" : "")} onChange={(e) => set({ taskType: e.target.value || null })}>
                {kind === "task.completed" ? <option value="">Any type</option> : <option value="ANY">Any type</option>}
                <option value="FOLLOW_UP">Follow-up</option>
                <option value="CALL">Call</option>
                <option value="EMAIL">Email</option>
                <option value="MEETING">Meeting</option>
                <option value="TODO">To-do</option>
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "customer.inactive" ? (
            <Field label="Days without activity">
              <Input type="number" min={1} value={str("days") || "30"} onChange={(e) => set({ days: Number(e.target.value) })} />
            </Field>
          ) : null}
          {kind === "webhook.received" ? (
            <Field label="Incoming webhook" hint="Create webhook URLs in Integrations → Webhooks.">
              <NativeSelect value={str("incomingWebhookId")} onChange={(e) => set({ incomingWebhookId: e.target.value })}>
                <option value="">Choose…</option>
                {options.incomingWebhooks.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "schedule" ? (
            <>
              <Field label="Repeat">
                <NativeSelect value={str("mode") || "cron"} onChange={(e) => set({ mode: e.target.value })}>
                  <option value="cron">On a schedule (cron)</option>
                  <option value="once">Once at a date/time</option>
                </NativeSelect>
              </Field>
              {(str("mode") || "cron") === "cron" ? (
                <Field label="Cron expression" hint="minute hour day month weekday · e.g. 0 9 * * 1 = Mondays 09:00">
                  <Input value={str("cron")} onChange={(e) => set({ cron: e.target.value, mode: "cron" })} placeholder="0 9 * * 1" className="font-mono" />
                  <div className="flex flex-wrap gap-1">
                    {[
                      ["0 9 * * *", "Daily 9am"],
                      ["0 9 * * 1", "Mondays 9am"],
                      ["0 10 1 * *", "1st of month"],
                    ].map(([v, l]) => (
                      <button key={v} type="button" className="rounded bg-muted px-1.5 py-0.5 text-[11px] hover:text-foreground" onClick={() => set({ cron: v, mode: "cron" })}>
                        {l}
                      </button>
                    ))}
                  </div>
                </Field>
              ) : (
                <Field label="Run at">
                  <Input type="datetime-local" value={str("at").slice(0, 16)} onChange={(e) => set({ at: e.target.value ? new Date(e.target.value).toISOString() : null, mode: "once" })} />
                </Field>
              )}
              <Field label="Run for">
                <NativeSelect value={str("target") || "none"} onChange={(e) => set({ target: e.target.value })}>
                  <option value="none">Once (no record)</option>
                  <option value="lead">Every matching active lead</option>
                  <option value="contact">Every matching contact</option>
                </NativeSelect>
              </Field>
              {str("target") === "lead" || str("target") === "contact" ? (
                <Field label="Only records where">
                  <ConditionBuilder
                    value={(c.filter as ConditionGroup) ?? { match: "all", conditions: [] }}
                    onChange={(g) => set({ filter: g })}
                    fields={fields.filter((g) => (str("target") === "lead" ? g.group === "Lead" : g.group === "Contact / customer"))}
                  />
                </Field>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {type === "CONDITION" ? (
        <Field label="Continue on the Yes path when" hint="Values are read fresh from the record when the step runs.">
          <ConditionBuilder value={{ match: (c.match as "all" | "any") ?? "all", conditions: (c.conditions as ConditionGroup["conditions"]) ?? [] }} onChange={(g) => onChange({ config: { ...g } })} fields={fields} />
        </Field>
      ) : null}

      {type === "BRANCH" ? (
        <div className="grid gap-3">
          <p className="text-xs text-muted-foreground">Paths are checked in order; the first match wins, otherwise the Else path runs.</p>
          {((c.branches as ({ id: string; label: string } & ConditionGroup)[]) ?? []).map((b, i, all) => (
            <div key={b.id} className="grid gap-2 rounded-md border p-2">
              <div className="flex gap-1.5">
                <Input value={b.label} aria-label="Path name" onChange={(e) => set({ branches: all.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)) })} />
                <Button variant="ghost" size="icon-sm" aria-label="Remove path" disabled={all.length === 1} onClick={() => set({ branches: all.filter((_, idx) => idx !== i) })}>
                  <XIcon />
                </Button>
              </div>
              <ConditionBuilder value={b} onChange={(g) => set({ branches: all.map((x, idx) => (idx === i ? { ...x, ...g } : x)) })} fields={fields} />
            </div>
          ))}
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={((c.branches as unknown[]) ?? []).length >= 8}
              onClick={() => {
                const all = (c.branches as { id: string }[]) ?? [];
                set({ branches: [...all, { id: `b${Date.now().toString(36)}`, label: `Path ${String.fromCharCode(65 + all.length)}`, match: "all", conditions: [] }] });
              }}
            >
              <PlusIcon />
              Add path
            </Button>
          </div>
        </div>
      ) : null}

      {type === "DELAY" ? (
        <>
          <Field label="Wait">
            <NativeSelect value={str("mode") || "duration"} onChange={(e) => set({ mode: e.target.value })}>
              <option value="duration">For a duration</option>
              <option value="until">Until a date/time</option>
            </NativeSelect>
          </Field>
          {(str("mode") || "duration") === "duration" ? (
            <div className="grid grid-cols-2 gap-2">
              <Input aria-label="Amount" type="number" min={1} value={str("amount")} onChange={(e) => set({ amount: Number(e.target.value) })} />
              <NativeSelect aria-label="Unit" value={str("unit") || "days"} onChange={(e) => set({ unit: e.target.value })}>
                <option value="minutes">Minutes</option>
                <option value="hours">Hours</option>
                <option value="days">Days</option>
              </NativeSelect>
            </div>
          ) : (
            <Input type="datetime-local" aria-label="Until" value={str("until").slice(0, 16)} onChange={(e) => set({ until: e.target.value ? new Date(e.target.value).toISOString() : null })} />
          )}
          <p className="text-xs text-muted-foreground">Delays are stored durably in the queue and survive restarts.</p>
        </>
      ) : null}

      {type === "ACTION" ? (
        <>
          <p className="text-xs text-muted-foreground">{ACTIONS.find((a) => a.kind === kind)?.description}</p>
          {kind === "send_email" ? (
            <>
              <Field label="Template">
                <NativeSelect value={str("templateId")} onChange={(e) => set({ templateId: e.target.value || null })}>
                  <option value="">Write a custom email</option>
                  {emailTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {!str("templateId") ? (
                <>
                  <Field label="Subject">
                    <Input value={str("subject")} onChange={(e) => set({ subject: e.target.value })} />
                  </Field>
                  <Field label="Body">
                    <Textarea rows={6} value={str("body")} onChange={(e) => set({ body: e.target.value })} />
                    <Variables onInsert={(v) => set({ body: `${str("body")}${v}` })} />
                  </Field>
                </>
              ) : null}
              <Field label="Send to (optional)" hint="Defaults to the contact's or lead's email.">
                <Input value={str("to")} onChange={(e) => set({ to: e.target.value || null })} placeholder="{{owner.email}}" />
              </Field>
            </>
          ) : null}
          {kind === "send_whatsapp" ? (
            <>
              <Field label="Template" hint="Business-initiated messages need an approved template and the customer's opt-in. Free text is only allowed within 24 h of their last message.">
                <NativeSelect value={str("templateId")} onChange={(e) => set({ templateId: e.target.value || null })}>
                  <option value="">Free-text message</option>
                  {waTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.whatsappStatus.toLowerCase()})
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {!str("templateId") ? (
                <Field label="Message">
                  <Textarea rows={4} value={str("body")} onChange={(e) => set({ body: e.target.value })} />
                  <Variables onInsert={(v) => set({ body: `${str("body")}${v}` })} />
                </Field>
              ) : null}
            </>
          ) : null}
          {kind === "add_to_campaign" ? (
            <Field label="Drip campaign">
              <NativeSelect value={str("campaignId")} onChange={(e) => set({ campaignId: e.target.value })}>
                <option value="">Choose…</option>
                {options.campaigns.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.status.toLowerCase()})
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "assign_lead" ? (
            <>
              <Field label="Assign using">
                <NativeSelect value={str("mode") || "rules"} onChange={(e) => set({ mode: e.target.value })}>
                  <option value="rules">Lead distribution rules</option>
                  <option value="user">A specific person</option>
                </NativeSelect>
              </Field>
              {str("mode") === "user" ? (
                <NativeSelect aria-label="User" value={str("userId")} onChange={(e) => set({ userId: e.target.value })}>
                  <option value="">Choose…</option>
                  {options.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </NativeSelect>
              ) : null}
            </>
          ) : null}
          {kind === "update_lead_stage" ? (
            <Field label="Stage">
              <NativeSelect value={str("stageId")} onChange={(e) => set({ stageId: e.target.value })}>
                <option value="">Choose…</option>
                {options.leadStages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "convert_lead" ? (
            <div className="grid gap-2 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={c.createDeal !== false} onCheckedChange={(v) => set({ createDeal: v === true })} />
                Create a deal in the default pipeline
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={c.markAsCustomer !== false} onCheckedChange={(v) => set({ markAsCustomer: v === true })} />
                Mark the new contact as a customer
              </label>
            </div>
          ) : null}
          {kind === "update_record" ? (
            <div className="grid gap-2">
              {((c.updates as { field: string; value: unknown }[]) ?? []).map((u, i, all) => (
                <div key={i} className="grid gap-1.5 rounded-md border p-2">
                  <div className="flex gap-1.5">
                    <NativeSelect aria-label="Field" value={u.field} onChange={(e) => set({ updates: all.map((x, idx) => (idx === i ? { ...x, field: e.target.value } : x)) })}>
                      <option value="">Choose field…</option>
                      {UPDATE_FIELDS.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => set({ updates: all.filter((_, idx) => idx !== i) })}>
                      <XIcon />
                    </Button>
                  </div>
                  <Input aria-label="Value" value={String(u.value ?? "")} placeholder="Value or {{variable}}" onChange={(e) => set({ updates: all.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)) })} />
                </div>
              ))}
              <div>
                <Button variant="outline" size="sm" onClick={() => set({ updates: [...((c.updates as unknown[]) ?? []), { field: "", value: "" }] })}>
                  <PlusIcon />
                  Add field
                </Button>
              </div>
            </div>
          ) : null}
          {kind === "add_tag" || kind === "remove_tag" ? (
            <Field label="Tag">
              <NativeSelect value={str("tagId")} onChange={(e) => set({ tagId: e.target.value })}>
                <option value="">Choose…</option>
                {options.tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {kind === "create_deal" ? (
            <>
              <Field label="Title">
                <Input value={str("title")} onChange={(e) => set({ title: e.target.value })} />
              </Field>
              <Field label="Value (₹ or variable)">
                <Input value={str("value")} onChange={(e) => set({ value: e.target.value })} />
              </Field>
              <Field label="Pipeline">
                <NativeSelect value={str("pipelineId")} onChange={(e) => set({ pipelineId: e.target.value || null })}>
                  <option value="">Default pipeline</option>
                  {options.pipelines.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </>
          ) : null}
          {kind === "create_lead" ? (
            <>
              {(["firstName", "lastName", "email", "phone", "companyName", "description"] as const).map((k) => (
                <Field key={k} label={k.replace(/([A-Z])/g, " $1").replace(/^./, (x) => x.toUpperCase())}>
                  <Input value={str(k)} onChange={(e) => set({ [k]: e.target.value })} placeholder={`{{trigger.body.${k}}}`} className="font-mono text-xs" />
                </Field>
              ))}
            </>
          ) : null}
          {kind === "create_task" || kind === "schedule_follow_up" ? (
            <>
              <Field label="Title">
                <Input value={str("title")} onChange={(e) => set({ title: e.target.value })} />
              </Field>
              {kind === "create_task" ? (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Type">
                    <NativeSelect value={str("taskType") || "TODO"} onChange={(e) => set({ taskType: e.target.value })}>
                      <option value="TODO">To-do</option>
                      <option value="CALL">Call</option>
                      <option value="EMAIL">Email</option>
                      <option value="FOLLOW_UP">Follow-up</option>
                      <option value="MEETING">Meeting</option>
                    </NativeSelect>
                  </Field>
                  <Field label="Priority">
                    <NativeSelect value={str("priority") || "MEDIUM"} onChange={(e) => set({ priority: e.target.value })}>
                      <option value="LOW">Low</option>
                      <option value="MEDIUM">Medium</option>
                      <option value="HIGH">High</option>
                      <option value="URGENT">Urgent</option>
                    </NativeSelect>
                  </Field>
                </div>
              ) : null}
              <Field label="Due in">
                <div className="grid grid-cols-2 gap-2">
                  <Input aria-label="Due amount" type="number" min={0} value={str("dueAmount")} onChange={(e) => set({ dueAmount: Number(e.target.value) })} />
                  <NativeSelect aria-label="Due unit" value={str("dueUnit") || "days"} onChange={(e) => set({ dueUnit: e.target.value })}>
                    <option value="minutes">Minutes</option>
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                  </NativeSelect>
                </div>
              </Field>
              <Field label="Assign to">
                <AssigneeSelect value={str("assignTo") || "owner"} onChange={(v) => set({ assignTo: v })} users={options.users} />
              </Field>
            </>
          ) : null}
          {kind === "notify_user" ? (
            <>
              <Field label="Notify">
                <AssigneeSelect value={str("to") || "owner"} onChange={(v) => set({ to: v })} users={options.users} allowRoles />
              </Field>
              <Field label="Title">
                <Input value={str("title")} onChange={(e) => set({ title: e.target.value })} />
              </Field>
              <Field label="Message">
                <Textarea rows={3} value={str("message")} onChange={(e) => set({ message: e.target.value })} />
                <Variables onInsert={(v) => set({ message: `${str("message")}${v}` })} />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={Boolean(c.email)} onCheckedChange={(v) => set({ email: v === true })} />
                Also send an email
              </label>
            </>
          ) : null}
          {kind === "send_webhook" ? (
            <>
              <Field label="URL" hint="POSTs JSON with the record and trigger data. Private network addresses are blocked.">
                <Input value={str("url")} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/hooks/crm" />
              </Field>
              <Field label="Signing secret (optional)" hint="Adds X-CRM-Signature: sha256=HMAC(secret, timestamp + '.' + body).">
                <Input value={str("secret")} onChange={(e) => set({ secret: e.target.value || null })} />
              </Field>
            </>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}

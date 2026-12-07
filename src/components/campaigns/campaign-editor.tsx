"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarClockIcon, CheckCircle2Icon, CircleAlertIcon, CopyIcon, PlusIcon, RocketIcon, SaveIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteCampaignAction, duplicateCampaignAction, launchCampaignAction, saveCampaignDraftAction, scheduleCampaignAction } from "@/server/actions/campaign.actions";
import { AudiencePreview } from "@/components/campaigns/audience-preview";
import { StepCard } from "@/components/campaigns/campaign-step-card";
import { emailPreviewDocument, fromDraft, newStep, renderStep, sampleContext, toDraft, type StepState, type TemplateOption } from "@/components/campaigns/editor-model";
import {
  CHANNEL_LABEL,
  campaignIssues,
  formatOffset,
  MAX_STEPS,
  stepOffsets,
  type CampaignChannel,
  type CampaignKind,
  type CampaignStepDraft,
} from "@/components/campaigns/campaign-logic";
import { cn } from "@/lib/utils";

export interface EditorSegment {
  id: string;
  name: string;
  entity: "CONTACT" | "LEAD";
  description: string | null;
}

export interface EditorInitial {
  id: string | null;
  name: string;
  description: string;
  goal: string;
  channel: CampaignChannel;
  type: CampaignKind;
  segmentId: string;
  trackClicks: boolean;
  trackOpens: boolean;
  conversionWindowDays: number;
  steps: CampaignStepDraft[];
}

function ChoiceCards<T extends string>({
  name,
  legend,
  value,
  options,
  onChange,
}: {
  name: string;
  legend: string;
  value: T;
  options: { value: T; title: string; description: string; meta?: React.ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors hover:bg-muted/40 has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50"
          >
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className="mt-0.5 size-4 shrink-0 accent-primary" />
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium">{o.title}</span>
              <span className="text-xs text-muted-foreground">{o.description}</span>
              {o.meta}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ModeChip({ mode }: { mode: "live" | "sandbox" }) {
  return (
    <span className={cn("mt-1 inline-flex w-fit items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] font-medium", mode === "live" ? "bg-success/15 text-foreground" : "bg-warning/15 text-foreground")}>
      <span className={cn("size-1.5 rounded-full", mode === "live" ? "bg-success" : "bg-warning")} aria-hidden />
      {mode === "live" ? "Provider connected" : "Sandbox – not delivered"}
    </span>
  );
}

export function CampaignEditor({
  initial,
  segments,
  templates,
  providers,
  canManageTemplates,
  orgName,
  userName,
}: {
  initial: EditorInitial;
  segments: EditorSegment[];
  templates: TemplateOption[];
  providers: Record<CampaignChannel, "live" | "sandbox">;
  canManageTemplates: boolean;
  orgName: string;
  userName: string;
}) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [id, setId] = useState(initial.id);
  const [name, setName] = useState(initial.name);
  const [goal, setGoal] = useState(initial.goal);
  const [description, setDescription] = useState(initial.description);
  const [channel, setChannel] = useState<CampaignChannel>(initial.channel);
  const [type, setType] = useState<CampaignKind>(initial.type);
  const [segmentId, setSegmentId] = useState(initial.segmentId);
  const [trackClicks, setTrackClicks] = useState(initial.trackClicks);
  const [trackOpens, setTrackOpens] = useState(initial.trackOpens);
  const [conversionWindowDays, setConversionWindowDays] = useState(initial.conversionWindowDays);
  const [steps, setSteps] = useState<StepState[]>(() => (initial.steps.length ? initial.steps.map((s, i) => fromDraft(s, i)) : [newStep(initial.channel, undefined, "step-0")]));
  const [previewIndex, setPreviewIndex] = useState(0);
  const [scheduleAt, setScheduleAt] = useState("");
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  const payload = useMemo(
    () => ({
      name: name.trim(),
      description: description.trim() || null,
      goal: goal.trim() || null,
      channel,
      type,
      segmentId: segmentId || null,
      steps: steps.map((s) => toDraft(s, channel, type)),
      trackClicks: channel === "EMAIL" ? trackClicks : false,
      trackOpens: channel === "EMAIL" ? trackOpens : false,
      conversionWindowDays,
    }),
    [name, description, goal, channel, type, segmentId, steps, trackClicks, trackOpens, conversionWindowDays],
  );
  const json = JSON.stringify(payload);
  // A pristine new form is not "dirty"; whether it was saved is tracked by `id`.
  const [savedJson, setSavedJson] = useState(json);
  const dirty = json !== savedJson;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const templateMap = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const issues = useMemo(() => campaignIssues({ channel, type, segmentId: segmentId || null, steps: payload.steps }, templateMap), [channel, type, segmentId, payload.steps, templateMap]);
  const offsets = stepOffsets(payload.steps);
  const segment = segments.find((s) => s.id === segmentId);
  const ctx = useMemo(() => sampleContext(orgName, userName), [orgName, userName]);
  const shownIndex = Math.min(previewIndex, steps.length - 1);
  const preview = steps[shownIndex] ? renderStep(steps[shownIndex]!, channel, templates, ctx) : null;
  const ready = issues.length === 0 && payload.name.length >= 2;

  function updateStep(index: number, patch: Partial<StepState>) {
    setSteps((ss) => ss.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function changeChannel(next: CampaignChannel) {
    setChannel(next);
    setSteps((ss) =>
      ss.map((s) => {
        const keep = s.templateId && templateMap.get(s.templateId)?.channel === next;
        return { ...s, templateId: keep ? s.templateId : "", mode: next === "WHATSAPP" ? "template" : s.mode === "template" && !keep ? "text" : s.mode };
      }),
    );
  }

  function persist(then?: (campaignId: string) => void) {
    run(() => saveCampaignDraftAction(id, payload), {
      success: then ? () => undefined : undefined,
      onSuccess: (res) => {
        setSavedJson(json);
        const isNew = !id;
        setId(res.id);
        if (then) then(res.id);
        else if (isNew) router.replace(`/campaigns/${res.id}`);
        else router.refresh();
      },
    });
  }

  function withSaved(fn: (campaignId: string) => void) {
    if (id && !dirty) fn(id);
    else persist(fn);
  }

  function launch() {
    withSaved((cid) =>
      run(() => launchCampaignAction(cid), {
        onSuccess: () => {
          router.replace(`/campaigns/${cid}`);
          router.refresh();
        },
      }),
    );
  }

  function schedule() {
    const at = scheduleAt ? new Date(scheduleAt) : null;
    if (!at || Number.isNaN(at.getTime())) return setScheduleError("Pick a date and time.");
    if (at.getTime() < Date.now() + 60_000) return setScheduleError("Pick a time at least a minute from now, or use “Launch now”.");
    setScheduleError(null);
    withSaved((cid) =>
      run(() => scheduleCampaignAction(cid, at.toISOString()), {
        onSuccess: () => {
          router.replace(`/campaigns/${cid}`);
          router.refresh();
        },
      }),
    );
  }

  return (
    <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
      <form
        id="campaign-form"
        className="grid min-w-0 grid-cols-1 content-start gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          persist();
        }}
      >
        <SectionCard title="Details">
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="cmp-name">Name</Label>
              <Input id="cmp-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-invalid={Boolean(fieldErrors.name)} placeholder="e.g. Year-end offer for customers" required />
              <FieldErrorText errors={fieldErrors.name} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cmp-goal">Goal (optional)</Label>
              <Input id="cmp-goal" value={goal} maxLength={300} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Book 20 AMC renewals before 31 March" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cmp-description">Internal notes (optional)</Label>
              <Textarea id="cmp-description" rows={2} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Channel and type">
          <div className="grid gap-4">
            <ChoiceCards
              name="channel"
              legend="Channel"
              value={channel}
              onChange={changeChannel}
              options={[
                { value: "EMAIL", title: "Email", description: "Your own content or an email template. Recipients need marketing email consent.", meta: <ModeChip mode={providers.EMAIL} /> },
                { value: "WHATSAPP", title: "WhatsApp", description: "Approved WhatsApp templates only. Recipients need WhatsApp opt-in.", meta: <ModeChip mode={providers.WHATSAPP} /> },
              ]}
            />
            <ChoiceCards
              name="type"
              legend="Type"
              value={type}
              onChange={setType}
              options={[
                { value: "ONE_TIME", title: "One-time", description: "One message to everyone in the segment, now or at a scheduled time." },
                { value: "DRIP", title: "Drip sequence", description: "Up to 10 messages spaced out over time. Automations can enrol new contacts while it runs." },
              ]}
            />
            {type === "ONE_TIME" && steps.length > 1 ? (
              <FormMessage type="info">
                One-time campaigns send a single message.{" "}
                <Button type="button" size="xs" variant="outline" className="ml-1" onClick={() => setSteps((ss) => ss.slice(0, 1))}>
                  Keep only message 1
                </Button>
              </FormMessage>
            ) : null}
          </div>
        </SectionCard>

        <SectionCard
          title="Audience"
          actions={
            <Link href="/campaigns/segments" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
              Manage segments
            </Link>
          }
        >
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="cmp-segment">Segment</Label>
              <NativeSelect id="cmp-segment" value={segmentId} onChange={(e) => setSegmentId(e.target.value)} aria-invalid={Boolean(fieldErrors.segmentId)}>
                <option value="">{segments.length ? "Choose a segment…" : "No segments yet – create one first"}</option>
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.entity === "CONTACT" ? "contacts" : "leads"})
                  </option>
                ))}
              </NativeSelect>
              <FieldErrorText errors={fieldErrors.segmentId} />
              {segment?.description ? <p className="text-xs text-muted-foreground">{segment.description}</p> : null}
            </div>
            <AudiencePreview request={segmentId ? { segmentId } : null} channel={channel} />
            <p className="text-xs text-muted-foreground">
              Segments are evaluated when the campaign starts. People without consent or on the suppression list are skipped and listed in the report.
            </p>
          </div>
        </SectionCard>

        <SectionCard title={type === "DRIP" ? "Sequence" : "Message"} description={channel === "WHATSAPP" ? "WhatsApp only allows templates approved by Meta for messages outside a customer conversation." : undefined}>
          <ol className="grid gap-3">
            {steps.map((s, i) => (
              <StepCard
                key={s.key}
                index={i}
                count={steps.length}
                step={s}
                channel={channel}
                type={type}
                offsetLabel={formatOffset(offsets[i] ?? 0, type)}
                templates={templates}
                issues={issues}
                fieldErrors={fieldErrors}
                canManageTemplates={canManageTemplates}
                onChange={(patch) => updateStep(i, patch)}
                onRemove={() => {
                  setSteps((ss) => ss.filter((_, idx) => idx !== i));
                  setPreviewIndex(0);
                }}
                onMove={(dir) =>
                  setSteps((ss) => {
                    const next = [...ss];
                    const j = i + dir;
                    [next[i], next[j]] = [next[j]!, next[i]!];
                    return next;
                  })
                }
              />
            ))}
          </ol>
          {type === "DRIP" ? (
            <Button type="button" variant="outline" size="sm" className="mt-3" disabled={steps.length >= MAX_STEPS} onClick={() => setSteps((ss) => [...ss, newStep(channel, ss[ss.length - 1])])}>
              <PlusIcon /> Add message
            </Button>
          ) : null}
        </SectionCard>

        <SectionCard title="Tracking and conversions">
          <div className="grid gap-4">
            {channel === "EMAIL" ? (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div className="grid gap-0.5">
                    <Label htmlFor="cmp-clicks">Track link clicks</Label>
                    <p className="text-xs text-muted-foreground">Links are sent through a redirect so clicks can be counted per recipient.</p>
                  </div>
                  <Switch id="cmp-clicks" checked={trackClicks} onCheckedChange={setTrackClicks} />
                </div>
                <div className="flex items-start justify-between gap-4">
                  <div className="grid gap-0.5">
                    <Label htmlFor="cmp-opens">Track opens</Label>
                    <p className="text-xs text-muted-foreground">Adds an invisible image. Opens are approximate: many mail apps block or pre-load images.</p>
                  </div>
                  <Switch id="cmp-opens" checked={trackOpens} onCheckedChange={setTrackOpens} />
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">WhatsApp reports delivery and read receipts itself once the Cloud API is connected; link and open tracking apply to email only.</p>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="cmp-window">Conversion window (days)</Label>
              <Input
                id="cmp-window"
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                className="w-28"
                value={conversionWindowDays}
                onChange={(e) => setConversionWindowDays(Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))))}
                aria-describedby="cmp-window-help"
              />
              <p id="cmp-window-help" className="text-xs text-muted-foreground">
                A recipient counts as converted when their lead converts, they become a customer or a deal is won within this many days of the last message actually sent to them.
              </p>
              <FieldErrorText errors={fieldErrors.conversionWindowDays} />
            </div>
          </div>
        </SectionCard>
      </form>

      <aside className="grid min-w-0 grid-cols-1 content-start gap-4 lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)] lg:self-start lg:overflow-y-auto">
        <SectionCard title="Launch" description={dirty ? "You have unsaved changes." : id ? "All changes saved." : "Not saved yet."}>
          <div className="grid gap-3">
            {issues.length ? (
              <ul className="grid gap-1.5" aria-label="Before you can launch">
                {issues.map((i) => (
                  <li key={`${i.path}-${i.message}`} className="flex items-start gap-1.5 text-xs">
                    <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                    {i.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex items-start gap-1.5 text-xs">
                <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden />
                Ready: {steps.length} {CHANNEL_LABEL[channel].toLowerCase()} message{steps.length === 1 ? "" : "s"} to “{segment?.name}”.
              </p>
            )}
            {providers[channel] === "sandbox" ? (
              <p className="rounded-md bg-warning/10 px-2 py-1.5 text-xs">
                {CHANNEL_LABEL[channel]} is in sandbox mode: messages are recorded as “Sandbox – not delivered” and nothing reaches customers.
              </p>
            ) : null}
            <div className="grid gap-2">
              <Button type="submit" form="campaign-form" variant="outline" disabled={pending}>
                {pending ? <Spinner /> : <SaveIcon />}
                Save draft
              </Button>
              <ConfirmButton
                disabled={pending || !ready}
                title={`Launch “${payload.name || "this campaign"}” now?`}
                description={
                  <>
                    {type === "DRIP" ? "Everyone in" : "Messages go to everyone in"} the “{segment?.name}” segment who has an address, consent and is not suppressed
                    {type === "DRIP" ? " is enrolled in the sequence" : ""}. Content can’t be edited after launch, but you can pause or cancel.
                    {providers[channel] === "sandbox" ? " Sandbox mode: nothing is delivered to customers." : ""}
                  </>
                }
                confirmLabel="Launch now"
                onConfirm={launch}
              >
                <RocketIcon /> Launch now
              </ConfirmButton>
            </div>
            <div className="grid gap-1.5 border-t pt-3">
              <Label htmlFor="cmp-schedule">Or schedule for later</Label>
              <div className="flex gap-2">
                <Input id="cmp-schedule" type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} aria-invalid={Boolean(scheduleError)} aria-describedby="cmp-schedule-help" className="min-w-0" />
                <Button type="button" variant="outline" disabled={pending || !ready || !scheduleAt} onClick={schedule}>
                  <CalendarClockIcon /> Schedule
                </Button>
              </div>
              <p id="cmp-schedule-help" className="text-xs text-muted-foreground">
                Your local time. The background worker starts it on time, even if nobody is signed in.
              </p>
              <FieldErrorText errors={scheduleError ? [scheduleError] : fieldErrors.scheduledAt} />
            </div>
            {id ? (
              <div className="flex flex-wrap gap-2 border-t pt-3">
                <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => run(() => duplicateCampaignAction(id), { onSuccess: (r) => router.push(`/campaigns/${r.id}`) })}>
                  <CopyIcon /> Duplicate
                </Button>
                <ConfirmButton
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  disabled={pending}
                  title="Delete this draft?"
                  description="The draft and its messages are removed. This can't be undone."
                  confirmLabel="Delete draft"
                  destructive
                  onConfirm={() =>
                    run(() => deleteCampaignAction(id), {
                      onSuccess: () => {
                        setSavedJson(json);
                        router.push("/campaigns");
                      },
                    })
                  }
                >
                  <Trash2Icon /> Delete draft
                </ConfirmButton>
              </div>
            ) : null}
          </div>
        </SectionCard>

        <SectionCard title="Preview" description="Sample recipient data – real messages use each recipient’s record.">
          <div className="grid gap-3">
            {steps.length > 1 ? (
              <div role="group" aria-label="Message to preview" className="flex flex-wrap gap-1">
                {steps.map((s, i) => (
                  <Button key={s.key} type="button" size="xs" variant={i === shownIndex ? "secondary" : "ghost"} aria-pressed={i === shownIndex} onClick={() => setPreviewIndex(i)}>
                    {i + 1}
                  </Button>
                ))}
              </div>
            ) : null}
            {preview ? (
              preview.missing ? (
                <p className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">{preview.missing}</p>
              ) : channel === "WHATSAPP" ? (
                <div className="grid gap-1.5">
                  <div className="max-w-[90%] rounded-lg rounded-tl-none border bg-success/10 px-3 py-2 text-sm whitespace-pre-wrap">{preview.text}</div>
                  <p className="text-[11px] text-muted-foreground">Sent as the approved template {preview.templateLabel}.</p>
                </div>
              ) : (
                <div className="grid gap-1.5 rounded-md border">
                  <div className="grid gap-0.5 border-b px-3 py-2 text-xs">
                    <p className="text-muted-foreground">To: Asha Rao (sample)</p>
                    <p className="font-medium text-foreground">{preview.subject || <span className="text-muted-foreground">(no subject)</span>}</p>
                  </div>
                  {preview.html ? (
                    <iframe title="Email preview" sandbox="" srcDoc={emailPreviewDocument(preview.html, orgName)} className="h-72 w-full rounded-b-md bg-white" />
                  ) : (
                    <div className="px-3 pb-3 text-sm">
                      <p className="break-words whitespace-pre-wrap">{preview.text}</p>
                      <p className="mt-4 border-t pt-2 text-[11px] text-muted-foreground">Sent by {orgName} · Unsubscribe</p>
                    </div>
                  )}
                </div>
              )
            ) : null}
            <p className="text-[11px] text-muted-foreground">Sample values (Asha Rao, Sample Traders, Pune) are fictional. Empty fields fall back to the text after “|”.</p>
          </div>
        </SectionCard>
      </aside>
    </div>
  );
}

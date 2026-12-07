"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { NativeSelect } from "@/components/ui/native-select";
import { SectionCard } from "@/components/shared/section-card";
import { FieldErrorText } from "@/components/shared/form-message";
import { TagPicker } from "@/components/crm/tag-picker";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { saveFormSettingsAction } from "@/server/actions/form.actions";
import { parseAllowedDomains } from "@/server/forms/domains";
import type { EditorForm, EditorOptions } from "./form-editor";

interface SettingsState {
  name: string;
  description: string;
  status: "ACTIVE" | "INACTIVE";
  submitLabel: string;
  successMessage: string;
  redirectUrl: string;
  sourceId: string;
  defaultStageId: string;
  defaultTagIds: string[];
  assignment: "auto" | "user" | "none";
  assignToUserId: string;
  enableHoneypot: boolean;
  requireConsent: boolean;
  consentText: string;
  allowedDomains: string;
}

function fromForm(form: EditorForm): SettingsState {
  return {
    name: form.name,
    description: form.description ?? "",
    status: form.status === "ACTIVE" ? "ACTIVE" : "INACTIVE",
    submitLabel: form.submitLabel,
    successMessage: form.successMessage ?? "",
    redirectUrl: form.redirectUrl ?? "",
    sourceId: form.sourceId ?? "",
    defaultStageId: form.defaultStageId ?? "",
    defaultTagIds: form.defaultTagIds,
    assignment: form.assignToUserId ? "user" : form.autoAssign ? "auto" : "none",
    assignToUserId: form.assignToUserId ?? "",
    enableHoneypot: form.enableHoneypot,
    requireConsent: form.requireConsent,
    consentText: form.consentText ?? "",
    allowedDomains: form.allowedDomains.join("\n"),
  };
}

function SwitchRow({ id, label, description, checked, onChange, disabled }: { id: string; label: string; description: React.ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label htmlFor={id} className="flex items-start justify-between gap-4 rounded-md border px-3 py-2.5">
      <span className="grid gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} className="mt-0.5" />
    </label>
  );
}

export function FormSettings({ form, options, canManage, onDirtyChange }: { form: EditorForm; options: EditorOptions; canManage: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const router = useRouter();
  const [state, setState] = useState<SettingsState>(() => fromForm(form));
  const [baseline, setBaseline] = useState(() => JSON.stringify(fromForm(form)));
  const { pending, run, fieldErrors } = useServerAction();
  const dirty = JSON.stringify(state) !== baseline;
  const domains = useMemo(() => parseAllowedDomains(state.allowedDomains), [state.allowedDomains]);
  const set = <K extends keyof SettingsState>(key: K, value: SettingsState[K]) => setState((s) => ({ ...s, [key]: value }));
  const disabled = !canManage || pending;

  // Pick up changes made elsewhere (e.g. activate/deactivate from the menu) when not editing.
  const [prevForm, setPrevForm] = useState(form);
  if (prevForm !== form) {
    setPrevForm(form);
    if (!dirty) {
      const next = fromForm(form);
      setState(next);
      setBaseline(JSON.stringify(next));
    }
  }

  const onDirtyRef = useRef(onDirtyChange);
  useEffect(() => {
    onDirtyRef.current = onDirtyChange;
  });
  useEffect(() => {
    onDirtyRef.current(dirty);
  }, [dirty]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    run(
      () =>
        saveFormSettingsAction(form.id, {
          ...state,
          sourceId: state.sourceId || null,
          defaultStageId: state.defaultStageId || null,
          assignToUserId: state.assignment === "user" ? state.assignToUserId || null : null,
          allowedDomains: state.allowedDomains,
        }),
      {
        onSuccess: () => {
          setBaseline(JSON.stringify(state));
          router.refresh();
        },
      },
    );
  }

  const defaultStage = options.stages.find((s) => s.isDefault) ?? options.stages[0];

  return (
    <form onSubmit={submit} className="grid max-w-3xl gap-4" aria-label="Form settings">
      <SectionCard title="General" description="Shown to visitors above the form.">
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="fs-name">Name</Label>
            <Input id="fs-name" value={state.name} disabled={disabled} maxLength={120} onChange={(e) => set("name", e.target.value)} />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fs-description">Description</Label>
            <Textarea id="fs-description" rows={2} value={state.description} disabled={disabled} maxLength={1000} onChange={(e) => set("description", e.target.value)} />
            <FieldErrorText errors={fieldErrors.description} />
          </div>
          <SwitchRow
            id="fs-active"
            label="Accepting submissions"
            description={state.status === "ACTIVE" ? "The form is live on its public link and wherever it is embedded." : "Inactive forms show “not available” and reject submissions."}
            checked={state.status === "ACTIVE"}
            disabled={disabled}
            onChange={(v) => set("status", v ? "ACTIVE" : "INACTIVE")}
          />
        </div>
      </SectionCard>

      <SectionCard title="After submitting" description="What visitors see once their details are sent.">
        <div className="grid gap-4">
          <div className="grid gap-1.5 sm:max-w-xs">
            <Label htmlFor="fs-submit">Submit button label</Label>
            <Input id="fs-submit" value={state.submitLabel} disabled={disabled} maxLength={60} onChange={(e) => set("submitLabel", e.target.value)} />
            <FieldErrorText errors={fieldErrors.submitLabel} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fs-success">Success message</Label>
            <Textarea id="fs-success" rows={3} value={state.successMessage} disabled={disabled} maxLength={2000} onChange={(e) => set("successMessage", e.target.value)} />
            <FieldErrorText errors={fieldErrors.successMessage} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fs-redirect">
              Redirect URL <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input id="fs-redirect" type="url" inputMode="url" placeholder="https://www.example.com/thank-you" value={state.redirectUrl} disabled={disabled} maxLength={1000} onChange={(e) => set("redirectUrl", e.target.value)} />
            <p className="text-xs text-muted-foreground">When set, visitors are sent to this page instead of seeing the message (embedded forms redirect the whole page).</p>
            <FieldErrorText errors={fieldErrors.redirectUrl} />
          </div>
        </div>
      </SectionCard>

      <SectionCard title="New leads" description="How leads created by this form are set up.">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="fs-source">Lead source</Label>
            <NativeSelect id="fs-source" value={state.sourceId} disabled={disabled} onChange={(e) => set("sourceId", e.target.value)}>
              <option value="">“Website Form” (default)</option>
              {options.sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
            <FieldErrorText errors={fieldErrors.sourceId} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fs-stage">Stage</Label>
            <NativeSelect id="fs-stage" value={state.defaultStageId} disabled={disabled} onChange={(e) => set("defaultStageId", e.target.value)}>
              <option value="">{defaultStage ? `Default stage (${defaultStage.name})` : "Default stage"}</option>
              {options.stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
            <FieldErrorText errors={fieldErrors.defaultStageId} />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium" id="fs-tags-label">
              Tags
            </span>
            <div aria-labelledby="fs-tags-label">
              <TagPicker tags={options.tags} value={state.defaultTagIds} onChange={(ids) => set("defaultTagIds", ids)} disabled={disabled} />
            </div>
            <FieldErrorText errors={fieldErrors.defaultTagIds} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fs-assignment">Assignment</Label>
            <NativeSelect
              id="fs-assignment"
              value={state.assignment}
              disabled={disabled}
              onChange={(e) => {
                const assignment = e.target.value as SettingsState["assignment"];
                setState((s) => ({ ...s, assignment, assignToUserId: assignment === "user" ? s.assignToUserId || options.members[0]?.id || "" : s.assignToUserId }));
              }}
            >
              <option value="auto">Auto-assign (distribution rules)</option>
              <option value="user">Specific team member</option>
              <option value="none">Leave unassigned</option>
            </NativeSelect>
          </div>
          {state.assignment === "user" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="fs-owner">Team member</Label>
              <UserSelect id="fs-owner" users={options.members} includeUnassigned={false} value={state.assignToUserId} disabled={disabled} onChange={(v) => set("assignToUserId", v)} />
              <FieldErrorText errors={fieldErrors.assignToUserId} />
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Submissions from people who already exist as an active lead or contact (same email or phone) are added to that record instead of creating a new lead.
          </p>
        </div>
      </SectionCard>

      <SectionCard title="Spam protection & consent">
        <div className="grid gap-3">
          <SwitchRow
            id="fs-honeypot"
            label="Honeypot field"
            description="Adds a hidden field that only bots fill in. Submissions are also rejected when sent within 2 seconds of the form loading."
            checked={state.enableHoneypot}
            disabled={disabled}
            onChange={(v) => set("enableHoneypot", v)}
          />
          <SwitchRow
            id="fs-consent"
            label="Require consent"
            description="Visitors must tick a box with your consent text before submitting."
            checked={state.requireConsent}
            disabled={disabled}
            onChange={(v) => set("requireConsent", v)}
          />
          {state.requireConsent ? (
            <div className="grid gap-1.5">
              <Label htmlFor="fs-consent-text">Consent text</Label>
              <Textarea
                id="fs-consent-text"
                rows={3}
                placeholder="I agree to Acme storing my details to respond to my enquiry, as described in the privacy policy."
                value={state.consentText}
                disabled={disabled}
                maxLength={1000}
                onChange={(e) => set("consentText", e.target.value)}
              />
              <FieldErrorText errors={fieldErrors.consentText} />
            </div>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard title="Embedding" description="Limit which websites may embed this form or post to it directly.">
        <div className="grid gap-1.5">
          <Label htmlFor="fs-domains">Allowed domains</Label>
          <Textarea
            id="fs-domains"
            rows={3}
            placeholder={"example.com\nshop.example.in"}
            value={state.allowedDomains}
            disabled={disabled}
            onChange={(e) => set("allowedDomains", e.target.value)}
            aria-describedby="fs-domains-help"
          />
          <p id="fs-domains-help" className="text-xs text-muted-foreground">
            One per line. Subdomains are included (example.com also allows www.example.com and blog.example.com). Leave empty to allow any website. The public link
            always works.
          </p>
          {domains.invalid.length ? <FieldErrorText errors={[`Not a valid domain: ${domains.invalid.join(", ")}`]} /> : <FieldErrorText errors={fieldErrors.allowedDomains} />}
        </div>
      </SectionCard>

      {canManage ? (
        <div className="sticky bottom-0 z-10 -mx-4 flex items-center justify-end gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
          {dirty ? <span className="mr-auto text-xs text-muted-foreground">Unsaved changes</span> : null}
          <Button
            type="button"
            variant="ghost"
            disabled={!dirty || pending}
            onClick={() => setState(JSON.parse(baseline) as SettingsState)}
          >
            Discard
          </Button>
          <Button type="submit" disabled={!dirty || pending || domains.invalid.length > 0}>
            {pending ? <Spinner /> : null}
            Save settings
          </Button>
        </div>
      ) : null}
    </form>
  );
}

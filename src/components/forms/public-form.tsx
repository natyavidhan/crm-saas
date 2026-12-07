"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { META_KEYS, type PublicFormField } from "@/server/forms/fields";
import { MESSAGES, maxLengthFor, validateSubmission, type ValidatableField } from "@/server/forms/validation";
import { EMBED_HOST_SOURCE, EMBED_MESSAGE_SOURCE } from "@/server/forms/protocol";
import { cn } from "@/lib/utils";

export type PublicFormMode = "hosted" | "embed" | "preview";

export interface PublicFormMeta {
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_term?: string | null;
  utm_content?: string | null;
  referrer?: string | null;
  page_url?: string | null;
}

export interface PublicFormProps {
  slug: string;
  fields: PublicFormField[];
  submitLabel: string;
  requireConsent: boolean;
  consentText: string | null;
  enableHoneypot: boolean;
  successMessage: string;
  redirectUrl?: string | null;
  mode: PublicFormMode;
  /** Signed render-time token (`_t`). */
  token?: string;
  /** Signed parent-site token for embedded forms (`_e`). */
  embedToken?: string | null;
  meta?: PublicFormMeta;
  /** "submitted" when returning from a no-JS post. */
  initialState?: "submitted" | null;
  initialError?: string | null;
  className?: string;
}

const AUTOCOMPLETE: Record<string, string> = {
  firstName: "given-name",
  lastName: "family-name",
  fullName: "name",
  email: "email",
  phone: "tel",
  companyName: "organization",
  jobTitle: "organization-title",
  website: "url",
  city: "address-level2",
  state: "address-level1",
  country: "country-name",
  postalCode: "postal-code",
};

/** FormData → plain object (repeated keys become arrays), the same shape the server parses. */
function readForm(form: HTMLFormElement): Record<string, unknown> {
  const fd = new FormData(form);
  const out: Record<string, unknown> = {};
  for (const key of new Set(fd.keys())) {
    const values = fd.getAll(key).filter((v): v is string => typeof v === "string");
    out[key] = values.length > 1 ? values : (values[0] ?? "");
  }
  return out;
}

function flatten(errors: Record<string, string[]>): Record<string, string> {
  return Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, v[0] ?? MESSAGES.required]));
}

function postToParent(message: Record<string, unknown>) {
  if (typeof window === "undefined" || window.parent === window) return;
  window.parent.postMessage({ source: EMBED_MESSAGE_SOURCE, ...message }, "*");
}

/** Asks embed.js to navigate the parent page; falls back to top/self navigation. */
function redirectFromEmbed(slug: string, url: string) {
  if (window.parent === window) {
    window.location.assign(url);
    return;
  }
  let acknowledged = false;
  const onMessage = (e: MessageEvent) => {
    if (e.source === window.parent && e.data?.source === EMBED_HOST_SOURCE && e.data?.type === "redirect-ack") acknowledged = true;
  };
  window.addEventListener("message", onMessage);
  postToParent({ slug, type: "redirect", url });
  window.setTimeout(() => {
    window.removeEventListener("message", onMessage);
    if (acknowledged) return;
    try {
      window.top!.location.href = url;
    } catch {
      window.location.assign(url);
    }
  }, 600);
}

type Status = "idle" | "submitting" | "success" | "preview-success";

/**
 * Public lead capture form renderer. Progressive enhancement: without JavaScript it is a plain
 * HTML form posting to the submit endpoint (native validation); with JavaScript it validates with
 * the same rules as the server, posts JSON and shows inline errors / the success message.
 */
export function PublicForm(props: PublicFormProps) {
  const { slug, fields, mode } = props;
  const prefix = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const successRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const [hydrated, setHydrated] = useState(false);
  const [status, setStatus] = useState<Status>(props.initialState === "submitted" ? "success" : "idle");
  const [message, setMessage] = useState(props.successMessage);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attempted, setAttempted] = useState(false);
  const [formError, setFormError] = useState<string | null>(props.initialError ?? null);

  const visible = fields.filter((f) => f.type !== "hidden");
  const validatable = fields as ValidatableField[];
  const action = mode === "preview" ? undefined : `/api/public/forms/${slug}/submit`;
  const inputId = (id: string) => `${prefix}-${id}`;

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- switch from native validation once JS runs
    setHydrated(true);
    if (mode !== "hosted" || !formRef.current) return;
    // The browser knows the real page URL / referrer better than the server render.
    const form = formRef.current;
    const page = form.elements.namedItem(META_KEYS.pageUrl) as HTMLInputElement | null;
    const ref = form.elements.namedItem(META_KEYS.referrer) as HTMLInputElement | null;
    if (page) page.value = window.location.href.slice(0, 1000);
    if (ref && document.referrer && !ref.value) ref.value = document.referrer.slice(0, 1000);
  }, [mode]);

  useEffect(() => {
    if (status === "success" || status === "preview-success") successRef.current?.focus();
  }, [status]);

  function focusField(id: string) {
    const form = formRef.current;
    if (!form) return;
    const el = form.querySelector<HTMLElement>(`[data-field="${CSS.escape(id)}"] input, [data-field="${CSS.escape(id)}"] select, [data-field="${CSS.escape(id)}"] textarea`);
    el?.focus();
  }

  function showErrors(next: Record<string, string>) {
    setErrors(next);
    const order = [...visible.map((f) => f.id), META_KEYS.consent];
    const firstKey = order.find((k) => next[k]);
    if (firstKey) window.setTimeout(() => focusField(firstKey), 0);
    else if (next._form) setFormError(next._form);
  }

  function onChange() {
    if (!attempted || !formRef.current) return;
    const result = validateSubmission(validatable, readForm(formRef.current), { requireConsent: props.requireConsent });
    setErrors(result.ok ? {} : flatten(result.fieldErrors));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "submitting") return;
    const form = e.currentTarget;
    const raw = readForm(form);
    setAttempted(true);
    setFormError(null);
    const result = validateSubmission(validatable, raw, { requireConsent: props.requireConsent });
    if (!result.ok) {
      showErrors(flatten(result.fieldErrors));
      return;
    }
    setErrors({});
    if (mode === "preview") {
      setStatus("preview-success");
      return;
    }

    setStatus("submitting");
    try {
      const res = await fetch(action!, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(raw),
        credentials: "omit",
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; redirectUrl?: string | null; error?: string; fieldErrors?: Record<string, string[]> };
      if (res.ok && body.ok) {
        if (body.redirectUrl) {
          if (mode === "embed") redirectFromEmbed(slug, body.redirectUrl);
          else window.location.assign(body.redirectUrl);
        }
        setMessage(body.message || props.successMessage);
        setStatus("success");
        if (mode === "embed") postToParent({ slug, type: "submitted" });
        return;
      }
      setStatus("idle");
      if (res.status === 400 && body.fieldErrors && Object.keys(body.fieldErrors).length) {
        const flat = flatten(body.fieldErrors);
        showErrors(flat);
        if (!visible.some((f) => flat[f.id]) && !flat[META_KEYS.consent]) setFormError(body.error ?? "Please check the form and try again.");
        return;
      }
      if (res.status === 429) {
        const wait = Number(res.headers.get("Retry-After") ?? "0");
        const minutes = wait > 60 ? ` in about ${Math.ceil(wait / 60)} minutes` : wait > 0 ? " in a minute" : " later";
        setFormError(`You've sent several submissions in a short time. Please try again${minutes}.`);
        return;
      }
      if (res.status === 404) {
        setFormError("This form is no longer accepting submissions.");
        return;
      }
      setFormError(body.error ?? "Something went wrong. Please try again.");
    } catch {
      setStatus("idle");
      setFormError("We couldn't reach the server. Check your connection and try again.");
    }
  }

  if (status === "success" || status === "preview-success") {
    return (
      <div
        ref={successRef}
        tabIndex={-1}
        role="status"
        className={cn("flex flex-col items-center gap-3 rounded-lg border border-success/30 bg-success/5 px-6 py-10 text-center outline-none", props.className)}
      >
        <CircleCheckIcon className="size-8 text-success" aria-hidden />
        <p className="max-w-prose text-sm whitespace-pre-line text-foreground">
          {status === "preview-success" ? "All fields are valid. In preview mode nothing is submitted." : message}
        </p>
        {status === "preview-success" ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setStatus("idle")}>
            Back to the form
          </Button>
        ) : null}
      </div>
    );
  }

  const errorKeys = [...visible.map((f) => f.id), META_KEYS.consent].filter((k) => errors[k]);
  const meta = props.meta ?? {};

  return (
    <form
      ref={formRef}
      action={action}
      method="post"
      noValidate={hydrated}
      onSubmit={onSubmit}
      onChange={onChange}
      className={cn("relative grid gap-5", props.className)}
      aria-describedby={errorKeys.length ? `${prefix}-summary` : undefined}
    >
      {errorKeys.length > 1 ? (
        <div ref={summaryRef} id={`${prefix}-summary`} role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <p className="font-medium">Please fix {errorKeys.length} fields:</p>
          <ul className="mt-1 list-disc pl-5">
            {errorKeys.map((k) => (
              <li key={k}>
                <a
                  href={`#${inputId(k)}`}
                  className="underline underline-offset-2"
                  onClick={(e) => {
                    e.preventDefault();
                    focusField(k);
                  }}
                >
                  {k === META_KEYS.consent ? "Consent" : (visible.find((f) => f.id === k)?.label ?? k)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {formError ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{formError}</span>
        </div>
      ) : null}

      {visible.map((field) => (
        <FieldControl key={`${field.id}:${field.type}`} field={field} id={inputId(field.id)} error={errors[field.id]} />
      ))}

      {props.requireConsent ? (
        <div data-field={META_KEYS.consent} className="grid gap-1.5">
          <label htmlFor={inputId(META_KEYS.consent)} className="flex items-start gap-2.5 text-sm leading-snug">
            <input
              id={inputId(META_KEYS.consent)}
              type="checkbox"
              name={META_KEYS.consent}
              value="true"
              required
              aria-invalid={errors[META_KEYS.consent] ? true : undefined}
              aria-describedby={errors[META_KEYS.consent] ? `${inputId(META_KEYS.consent)}-error` : undefined}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="whitespace-pre-line">
              {props.consentText || "I agree to be contacted about my enquiry."}
              <span aria-hidden className="text-destructive"> *</span>
            </span>
          </label>
          <ErrorText id={`${inputId(META_KEYS.consent)}-error`} message={errors[META_KEYS.consent]} />
        </div>
      ) : null}

      {/* Spam protection & attribution (not visible to people). */}
      {props.enableHoneypot ? (
        <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", top: "auto", width: 1, height: 1, overflow: "hidden" }}>
          <label htmlFor={inputId(META_KEYS.honeypot)}>Leave this field empty</label>
          <input id={inputId(META_KEYS.honeypot)} type="text" name={META_KEYS.honeypot} tabIndex={-1} autoComplete="off" defaultValue="" />
        </div>
      ) : null}
      {mode !== "preview" ? (
        <>
          <input type="hidden" name={META_KEYS.token} value={props.token ?? ""} />
          {props.embedToken ? <input type="hidden" name={META_KEYS.embed} value={props.embedToken} /> : null}
          {(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const).map((k) =>
            meta[k] ? <input key={k} type="hidden" name={k} value={meta[k] ?? ""} /> : null,
          )}
          <input type="hidden" name={META_KEYS.referrer} defaultValue={meta.referrer ?? ""} />
          <input type="hidden" name={META_KEYS.pageUrl} defaultValue={meta.page_url ?? ""} />
        </>
      ) : null}

      <div>
        <Button type="submit" size="lg" className="w-full sm:w-auto sm:min-w-32" disabled={status === "submitting"}>
          {status === "submitting" ? <Spinner /> : null}
          {status === "submitting" ? "Sending…" : props.submitLabel || "Submit"}
        </Button>
      </div>
      <p className="sr-only" aria-live="polite">
        {status === "submitting" ? "Sending your submission…" : ""}
      </p>
    </form>
  );
}

function ErrorText({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  );
}

function RequiredMark() {
  return (
    <>
      <span aria-hidden className="text-destructive">
        {" "}
        *
      </span>
      <span className="sr-only"> (required)</span>
    </>
  );
}

function FieldControl({ field, id, error }: { field: PublicFormField; id: string; error?: string }) {
  const helpId = field.helpText ? `${id}-help` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    name: field.id,
    required: field.required,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy,
  } as const;
  const help = field.helpText ? (
    <p id={helpId} className="text-xs text-muted-foreground">
      {field.helpText}
    </p>
  ) : null;
  const max = maxLengthFor(field);

  if (field.type === "checkbox") {
    return (
      <div data-field={field.id} className="grid gap-1.5">
        <label htmlFor={id} className="flex items-start gap-2.5 text-sm leading-snug">
          <input {...common} type="checkbox" value="true" className="mt-0.5 size-4 shrink-0 accent-primary" />
          <span>
            {field.label}
            {field.required ? <RequiredMark /> : null}
          </span>
        </label>
        {help}
        <ErrorText id={`${id}-error`} message={error} />
      </div>
    );
  }

  if (field.type === "radio" || field.type === "multiselect") {
    const multi = field.type === "multiselect";
    return (
      <fieldset data-field={field.id} className="grid gap-2" aria-describedby={describedBy} aria-invalid={error ? true : undefined}>
        <legend className="mb-1 text-sm font-medium">
          {field.label}
          {field.required ? <RequiredMark /> : null}
        </legend>
        {help}
        <div className="grid gap-2 sm:grid-cols-2">
          {field.options.map((option, i) => (
            <label key={option} htmlFor={i === 0 ? id : `${id}-${i}`} className="flex items-center gap-2.5 text-sm">
              <input
                id={i === 0 ? id : `${id}-${i}`}
                type={multi ? "checkbox" : "radio"}
                name={field.id}
                value={option}
                required={!multi && field.required}
                className="size-4 shrink-0 accent-primary"
              />
              {option}
            </label>
          ))}
        </div>
        <ErrorText id={`${id}-error`} message={error} />
      </fieldset>
    );
  }

  return (
    <div data-field={field.id} className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {field.label}
        {field.required ? <RequiredMark /> : null}
      </label>
      {field.type === "textarea" ? (
        <Textarea {...common} rows={4} maxLength={max} placeholder={field.placeholder || undefined} className="min-h-24" />
      ) : field.type === "select" ? (
        <div className="relative">
          <select
            {...common}
            defaultValue=""
            className="h-9 w-full min-w-0 appearance-none rounded-lg border border-input bg-transparent py-1 pr-8 pl-2.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 [&>option]:bg-popover [&>option]:text-popover-foreground"
          >
            <option value="">{field.placeholder || "Select…"}</option>
            {field.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          <svg aria-hidden viewBox="0 0 24 24" className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </div>
      ) : (
        <Input
          {...common}
          type={field.type === "email" ? "email" : field.type === "phone" ? "tel" : field.type === "date" ? "date" : "text"}
          inputMode={field.type === "number" ? "decimal" : field.type === "phone" ? "tel" : field.type === "email" ? "email" : undefined}
          autoComplete={AUTOCOMPLETE[field.mapTo] ?? (field.type === "email" ? "email" : field.type === "phone" ? "tel" : undefined)}
          maxLength={field.type === "date" || field.type === "number" ? undefined : max}
          placeholder={field.placeholder || undefined}
          className="h-9"
        />
      )}
      {help}
      <ErrorText id={`${id}-error`} message={error} />
    </div>
  );
}

import type { Metadata } from "next";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { appUrl } from "@/server/env";
import { DEFAULT_SUCCESS_MESSAGE, getPublicForm } from "@/server/services/form-submission.service";
import { createTimingToken } from "@/server/forms/spam";
import { toPublicFields } from "@/server/forms/fields";
import { PublicForm } from "@/components/forms/public-form";
import { APP_NAME } from "@/lib/config";

type SP = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<SP> };

const loadForm = cache(getPublicForm);

const ERRORS: Record<string, string> = {
  invalid: "Some fields were missing or invalid. Please check your entries and try again.",
  rate_limited: "You've sent several submissions in a short time. Please try again later.",
  forbidden: "This form can't be submitted from that website.",
  server: "Something went wrong. Please try again.",
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const found = await loadForm(slug);
  return {
    title: { absolute: found ? `${found.form.name} · ${found.organization.name}` : "Form not available" },
    description: found?.form.description ?? undefined,
    robots: { index: false, follow: false },
  };
}

function one(sp: SP, key: string, max = 200): string | null {
  const v = sp[key];
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function httpUrl(v: string | null): string | null {
  return v && /^https?:\/\//i.test(v) ? v.slice(0, 1000) : null;
}

export default async function HostedFormPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const found = await loadForm(slug);
  if (!found) notFound();
  const { form, fields, organization } = found;
  const h = await headers();
  const query = new URLSearchParams(
    Object.entries(sp).flatMap(([k, v]) => (typeof v === "string" && !["submitted", "error"].includes(k) ? [[k, v] as [string, string]] : [])),
  ).toString();
  const errorCode = one(sp, "error");

  return (
    <main className="px-4 py-8 sm:py-14">
      <div className="mx-auto w-full max-w-xl">
        <p className="mb-3 text-sm font-medium text-muted-foreground">{organization.name}</p>
        <div className="rounded-xl border bg-card p-5 shadow-xs sm:p-8">
          <h1 className="text-xl font-semibold tracking-tight text-balance">{form.name}</h1>
          {form.description ? <p className="mt-1.5 text-sm whitespace-pre-line text-muted-foreground">{form.description}</p> : null}
          <PublicForm
            className="mt-6"
            slug={form.slug}
            mode="hosted"
            fields={toPublicFields(fields)}
            submitLabel={form.submitLabel}
            requireConsent={form.requireConsent}
            consentText={form.consentText}
            enableHoneypot={form.enableHoneypot}
            successMessage={form.successMessage?.trim() || DEFAULT_SUCCESS_MESSAGE}
            redirectUrl={form.redirectUrl}
            token={createTimingToken(form.id)}
            meta={{
              utm_source: one(sp, "utm_source"),
              utm_medium: one(sp, "utm_medium"),
              utm_campaign: one(sp, "utm_campaign"),
              utm_term: one(sp, "utm_term"),
              utm_content: one(sp, "utm_content"),
              referrer: httpUrl(h.get("referer")),
              page_url: appUrl(`/f/${form.slug}${query ? `?${query}` : ""}`),
            }}
            initialState={one(sp, "submitted") === "1" ? "submitted" : null}
            initialError={errorCode ? (ERRORS[errorCode] ?? ERRORS.server) : null}
          />
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground">Powered by {APP_NAME}</p>
      </div>
    </main>
  );
}

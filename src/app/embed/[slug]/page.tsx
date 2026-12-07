import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { appUrl } from "@/server/env";
import { DEFAULT_SUCCESS_MESSAGE, getPublicForm } from "@/server/services/form-submission.service";
import { createTimingToken } from "@/server/forms/spam";
import { createEmbedToken } from "@/server/forms/embed";
import { toPublicFields } from "@/server/forms/fields";
import { hostOf, hostnameOf, isHostAllowed } from "@/server/forms/domains";
import { firstPartyHosts } from "@/server/forms/http";
import { EMBED_THEMES, type EmbedTheme } from "@/server/forms/protocol";
import { PublicForm } from "@/components/forms/public-form";
import { EmbedFrame } from "@/components/forms/embed-frame";

type SP = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<SP> };

export const metadata: Metadata = { title: { absolute: "Form" }, robots: { index: false, follow: false } };

function one(sp: SP, key: string, max = 200): string | null {
  const v = sp[key];
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function httpUrl(v: string | null): string | null {
  return v && /^https?:\/\//i.test(v) ? v.slice(0, 1000) : null;
}

/**
 * Forces the requested colour scheme on <html> even though the app-wide theme provider manages
 * it (a dark visitor OS must not turn the form white-on-transparent on a light website).
 */
function themeScript(theme: Exclude<EmbedTheme, "auto">) {
  return `(function(){try{var m=${JSON.stringify(theme)},d=document.documentElement;function f(){var k=d.classList.contains("dark");if(m==="dark"&&!k)d.classList.add("dark");if(m==="light"&&k)d.classList.remove("dark");if(d.style.colorScheme!==m)d.style.colorScheme=m}f();new MutationObserver(f).observe(d,{attributes:true,attributeFilter:["class","style"]})}catch(e){}})();`;
}

export default async function EmbeddedFormPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const requested = one(sp, "theme");
  const theme: EmbedTheme = (EMBED_THEMES as readonly string[]).includes(requested ?? "") ? (requested as EmbedTheme) : "light";
  const found = await getPublicForm(slug);
  if (!found) notFound();
  const { form, fields } = found;

  // The iframe request's Referer is the embedding page (origin only under the default policy).
  const h = await headers();
  const referer = h.get("referer");
  const parentHost = hostnameOf(referer);
  const appHosts = firstPartyHosts(h, appUrl());
  const appHostnames = appHosts.map((x) => x.replace(/:\d+$/, ""));
  const sameApp = Boolean(referer && appHosts.includes(hostOf(referer) ?? ""));
  // The app's own hostname (previews inside the CRM) is always allowed.
  const blocked = form.allowedDomains.length > 0 && !(parentHost && (appHostnames.includes(parentHost) || isHostAllowed(parentHost, form.allowedDomains)));

  return (
    <>
      {theme !== "auto" ? <script nonce={h.get("x-nonce") ?? undefined} dangerouslySetInnerHTML={{ __html: themeScript(theme) }} /> : null}
      <EmbedFrame slug={form.slug}>
        {blocked ? (
          <div role="alert" className="rounded-lg border bg-card px-4 py-6 text-center text-sm">
            <p className="font-medium">This form can&apos;t be displayed on this website.</p>
            <p className="mt-1 text-muted-foreground">
              Open it on{" "}
              <a className="underline underline-offset-2" href={appUrl(`/f/${form.slug}`)} target="_blank" rel="noopener">
                its own page
              </a>{" "}
              instead.
            </p>
          </div>
        ) : (
          <PublicForm
            slug={form.slug}
            mode="embed"
            fields={toPublicFields(fields)}
            submitLabel={form.submitLabel}
            requireConsent={form.requireConsent}
            consentText={form.consentText}
            enableHoneypot={form.enableHoneypot}
            successMessage={form.successMessage?.trim() || DEFAULT_SUCCESS_MESSAGE}
            redirectUrl={form.redirectUrl}
            token={createTimingToken(form.id)}
            embedToken={parentHost && !sameApp ? createEmbedToken(form.id, parentHost) : null}
            meta={{
              utm_source: one(sp, "utm_source"),
              utm_medium: one(sp, "utm_medium"),
              utm_campaign: one(sp, "utm_campaign"),
              utm_term: one(sp, "utm_term"),
              utm_content: one(sp, "utm_content"),
              referrer: httpUrl(one(sp, "ref", 1000)),
              page_url: httpUrl(one(sp, "url", 1000)),
            }}
          />
        )}
      </EmbedFrame>
    </>
  );
}

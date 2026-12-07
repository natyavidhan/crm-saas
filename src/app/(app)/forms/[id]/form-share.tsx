"use client";

import { useMemo, useState } from "react";
import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SectionCard } from "@/components/shared/section-card";
import { CopyButton } from "@/components/forms/copy-button";
import { META_KEYS, type FormField } from "@/server/forms/fields";
import type { EditorForm, EditorSnippets } from "./form-editor";

const EXAMPLES: Record<string, string | number> = {
  firstName: "Asha",
  lastName: "Rao",
  fullName: "Asha Rao",
  email: "asha.rao@example.com",
  phone: "+91 98765 43210",
  companyName: "Rao Traders",
  jobTitle: "Purchase Manager",
  website: "https://example.com",
  city: "Pune",
  state: "Maharashtra",
  country: "India",
  postalCode: "411001",
  description: "Please share a quote for 50 units.",
  estimatedValue: 250000,
};

function exampleValue(f: FormField): unknown {
  if (EXAMPLES[f.mapTo] !== undefined) return EXAMPLES[f.mapTo];
  switch (f.type) {
    case "select":
    case "radio":
      return f.options[0] ?? "";
    case "multiselect":
      return f.options.slice(0, 1);
    case "checkbox":
      return true;
    case "number":
      return 10;
    case "date":
      return "2026-12-31";
    case "email":
      return "asha.rao@example.com";
    case "phone":
      return "+91 98765 43210";
    default:
      return "…";
  }
}

function Code({ children, label }: { children: string; label: string }) {
  return (
    <pre aria-label={label} tabIndex={0} className="max-h-80 overflow-auto rounded-md border bg-muted/50 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
      <code>{children}</code>
    </pre>
  );
}

export function FormShare({ form, fields, snippets, onOpenSettings }: { form: EditorForm; fields: FormField[]; snippets: EditorSnippets; onOpenSettings: () => void }) {
  const [theme, setTheme] = useState<"light" | "dark" | "auto">("light");
  const script = theme === "light" ? snippets.script : snippets.script.replace(`data-crm-form="${form.slug}"`, `data-crm-form="${form.slug}" data-theme="${theme}"`);
  const payload = useMemo(() => {
    const body: Record<string, unknown> = {};
    for (const f of fields) if (f.type !== "hidden") body[f.id] = exampleValue(f);
    if (form.requireConsent) body[META_KEYS.consent] = true;
    body[META_KEYS.token] = "<token from the GET request>";
    body[META_KEYS.utmSource] = "newsletter";
    body[META_KEYS.pageUrl] = "https://www.example.com/contact";
    return JSON.stringify(body, null, 2);
  }, [fields, form.requireConsent]);
  const curl = `curl -X POST '${snippets.submitUrl}' \\\n  -H 'Content-Type: application/json' \\\n  -H 'Origin: https://www.example.com' \\\n  -d '${payload.replace(/'/g, "'\\''")}'`;

  return (
    <div className="grid max-w-3xl gap-4">
      {form.status !== "ACTIVE" ? (
        <div role="status" className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <p>
            This form is inactive: the link and embeds show “not available” and submissions are refused.{" "}
            <button type="button" className="font-medium underline underline-offset-2" onClick={onOpenSettings}>
              Activate it in Settings
            </button>
          </p>
        </div>
      ) : null}

      <SectionCard title="Public link" description="A hosted page with your organisation name – share it in emails, WhatsApp or social posts. UTM parameters on the link are recorded.">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input readOnly value={snippets.publicUrl} aria-label="Public link" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <div className="flex gap-2">
            <CopyButton value={snippets.publicUrl} label="Copy link" />
            <Button asChild variant="outline" size="sm">
              <a href={snippets.publicUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLinkIcon />
                Open
              </a>
            </Button>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Embed with JavaScript (recommended)"
        description="Paste where the form should appear. It resizes automatically, records the page's UTM parameters, referrer and URL, and redirects the whole page when a redirect URL is set."
        actions={
          <NativeSelect aria-label="Embed theme" className="w-auto" value={theme} onChange={(e) => setTheme(e.target.value as typeof theme)}>
            <option value="light">Light theme</option>
            <option value="dark">Dark theme</option>
            <option value="auto">Match visitor&apos;s device</option>
          </NativeSelect>
        }
      >
        <div className="grid gap-2">
          <Code label="JavaScript embed snippet">{script}</Code>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {form.allowedDomains.length ? (
                <>Embedding allowed on {form.allowedDomains.join(", ")} (and their subdomains).</>
              ) : (
                <>Can be embedded on any website. </>
              )}{" "}
              <button type="button" className="underline underline-offset-2" onClick={onOpenSettings}>
                Change
              </button>
            </p>
            <CopyButton value={script} label="Copy snippet" />
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Embed with an iframe" description="For website builders that don't allow scripts. Uses a fixed height and can't read the page's UTM parameters.">
        <div className="grid gap-2">
          <Code label="Iframe embed snippet">{snippets.iframe}</Code>
          <div className="flex justify-end">
            <CopyButton value={snippets.iframe} label="Copy iframe" />
          </div>
        </div>
      </SectionCard>

      <SectionCard title="API (headless forms)" description="Build your own form and post to the same pipeline – spam checks, duplicate matching and assignment all apply.">
        <ol className="grid list-decimal gap-3 pl-5 text-sm">
          <li>
            <p>
              <span className="font-medium">GET</span> <code className="rounded bg-muted px-1 py-0.5 text-xs break-all">{snippets.definitionUrl}</code> – returns the
              visible fields and a timing token <code className="rounded bg-muted px-1 py-0.5 text-xs">{META_KEYS.token}</code>. Send the token back no sooner than 2 seconds
              and within 24 hours.
            </p>
          </li>
          <li className="grid gap-2">
            <p>
              <span className="font-medium">POST</span> <code className="rounded bg-muted px-1 py-0.5 text-xs break-all">{snippets.submitUrl}</code> as JSON (or as a
              regular HTML form post, which redirects to the success page). Field keys:
            </p>
            <Code label="Example request">{curl}</Code>
            <p className="text-xs text-muted-foreground">
              Responses: <code>200</code> <code>{`{ ok, message, redirectUrl }`}</code> · <code>400</code> with <code>fieldErrors</code> per field key · <code>403</code> website
              not allowed · <code>404</code> form inactive · <code>429</code> too many submissions (see <code>Retry-After</code>).
            </p>
          </li>
        </ol>
      </SectionCard>
    </div>
  );
}

"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { FormField, LeadCustomFieldDef } from "@/server/forms/fields";
import { FormBuilder } from "./form-builder";
import { FormSettings } from "./form-settings";
import { FormShare } from "./form-share";
import { FormSubmissions, type SubmissionsData } from "./form-submissions";

export type EditorTab = "build" | "settings" | "share" | "submissions";

export interface EditorForm {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  submitLabel: string;
  successMessage: string;
  redirectUrl: string | null;
  sourceId: string | null;
  defaultStageId: string | null;
  defaultTagIds: string[];
  assignToUserId: string | null;
  autoAssign: boolean;
  enableHoneypot: boolean;
  requireConsent: boolean;
  consentText: string | null;
  allowedDomains: string[];
  submissionCount: number;
}

export interface EditorOptions {
  stages: { id: string; name: string; isDefault: boolean }[];
  sources: { id: string; name: string }[];
  tags: { id: string; name: string; color: string }[];
  members: { id: string; name: string }[];
  customFields: LeadCustomFieldDef[];
}

export interface EditorSnippets {
  publicUrl: string;
  embedUrl: string;
  scriptUrl: string;
  submitUrl: string;
  definitionUrl: string;
  script: string;
  iframe: string;
}

/** URL-synced tabs without a server round trip (history.replaceState keeps useSearchParams in sync). */
function syncTab(tab: EditorTab) {
  const url = new URL(window.location.href);
  if (tab === "build") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  // Passing null lets Next.js sync useSearchParams with the new URL (its own state would bypass that).
  window.history.replaceState(null, "", url.toString());
}

export function FormEditor({
  form,
  fields,
  options,
  snippets,
  submissions,
  initialTab,
  canManage,
}: {
  form: EditorForm;
  fields: FormField[];
  options: EditorOptions;
  snippets: EditorSnippets;
  submissions: SubmissionsData;
  initialTab: EditorTab;
  canManage: boolean;
}) {
  const [tab, setTab] = useState<EditorTab>(initialTab);
  const [dirty, setDirty] = useState<{ build: boolean; settings: boolean }>({ build: false, settings: false });
  const total = Object.values(submissions.counts).reduce((s, n) => s + n, 0);

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        setTab(v as EditorTab);
        syncTab(v as EditorTab);
      }}
      className="min-w-0 gap-0"
    >
      <div className="border-b px-4 pt-3 sm:px-6">
        <TabsList variant="line" className="h-9 max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="build" className="flex-none px-2.5">
            Build{dirty.build ? <span className="size-1.5 rounded-full bg-warning" aria-label="unsaved changes" /> : null}
          </TabsTrigger>
          <TabsTrigger value="settings" className="flex-none px-2.5">
            Settings{dirty.settings ? <span className="size-1.5 rounded-full bg-warning" aria-label="unsaved changes" /> : null}
          </TabsTrigger>
          <TabsTrigger value="share" className="flex-none px-2.5">
            Share &amp; embed
          </TabsTrigger>
          <TabsTrigger value="submissions" className="flex-none px-2.5">
            Submissions <span className="text-xs text-muted-foreground tabular">{total.toLocaleString("en-IN")}</span>
          </TabsTrigger>
        </TabsList>
      </div>
      {/* Build and Settings stay mounted so unsaved edits survive tab switches. */}
      <TabsContent value="build" forceMount className="px-4 py-4 data-[state=inactive]:hidden sm:px-6">
        <FormBuilder
          formId={form.id}
          initialFields={fields}
          customFields={options.customFields}
          canManage={canManage}
          preview={{
            slug: form.slug,
            submitLabel: form.submitLabel,
            requireConsent: form.requireConsent,
            consentText: form.consentText,
            enableHoneypot: form.enableHoneypot,
            successMessage: form.successMessage,
            name: form.name,
            description: form.description,
          }}
          onDirtyChange={(d) => setDirty((s) => (s.build === d ? s : { ...s, build: d }))}
        />
      </TabsContent>
      <TabsContent value="settings" forceMount className="px-4 py-4 data-[state=inactive]:hidden sm:px-6">
        <FormSettings form={form} options={options} canManage={canManage} onDirtyChange={(d) => setDirty((s) => (s.settings === d ? s : { ...s, settings: d }))} />
      </TabsContent>
      <TabsContent value="share" className="px-4 py-4 sm:px-6">
        <FormShare form={form} fields={fields} snippets={snippets} onOpenSettings={() => {
          setTab("settings");
          syncTab("settings");
        }} />
      </TabsContent>
      <TabsContent value="submissions" className="px-4 py-4 sm:px-6">
        <FormSubmissions data={submissions} fields={fields} />
      </TabsContent>
    </Tabs>
  );
}

"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArchiveIcon, ArchiveRestoreIcon, MailIcon, MessageCircleIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { SectionCard } from "@/components/shared/section-card";
import { EmptyState } from "@/components/data/empty-state";
import { useServerAction } from "@/hooks/use-server-action";
import { useUrlParams } from "@/hooks/use-url-params";
import { deleteTemplateAction, saveTemplateAction, setTemplateArchivedAction, syncWhatsAppTemplatesAction } from "@/server/actions/template.actions";
import { renderTemplate } from "@/server/automation/template";
import { MERGE_TAG_GROUPS, SAMPLE_CONTEXT, whatsappPlaceholderCount } from "@/lib/merge-tags";
import { cn } from "@/lib/utils";

export interface TemplateRow {
  id: string;
  name: string;
  channel: "EMAIL" | "WHATSAPP";
  category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
  subject: string | null;
  body: string;
  whatsappTemplateName: string | null;
  whatsappLanguage: string | null;
  whatsappStatus: "NOT_REQUIRED" | "PENDING" | "APPROVED" | "REJECTED";
  variables: string[];
  needsMapping: boolean;
  usage: { messages: number; campaigns: number };
  updatedAt: string;
}

const STATUS_STYLE: Record<string, string> = {
  APPROVED: "border-success/40 text-success",
  PENDING: "border-warning/50 text-warning",
  REJECTED: "border-destructive/40 text-destructive",
};

function preview(channel: "EMAIL" | "WHATSAPP", subject: string, body: string, variables: string[]) {
  if (channel === "EMAIL") return { subject: renderTemplate(subject, SAMPLE_CONTEXT), body: renderTemplate(body, SAMPLE_CONTEXT) };
  const text = body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n: string) => {
    const path = variables[Number(n) - 1];
    return path ? renderTemplate(`{{${path}}}`, SAMPLE_CONTEXT) || `[${path}]` : `{{${n}}}`;
  });
  return { subject: "", body: text };
}

function Editor({ template, open, onOpenChange }: { template: TemplateRow | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [channel, setChannel] = useState<"EMAIL" | "WHATSAPP">(template?.channel ?? "EMAIL");
  const [name, setName] = useState(template?.name ?? "");
  const [category, setCategory] = useState(template?.category ?? "UTILITY");
  const [subject, setSubject] = useState(template?.subject ?? "");
  const [body, setBody] = useState(template?.body ?? "");
  const [waName, setWaName] = useState(template?.whatsappTemplateName ?? "");
  const [waLang, setWaLang] = useState(template?.whatsappLanguage ?? "en");
  const [waStatus, setWaStatus] = useState(template?.whatsappStatus === "NOT_REQUIRED" ? "PENDING" : (template?.whatsappStatus ?? "PENDING"));
  const [variables, setVariables] = useState<string[]>(template?.variables ?? []);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const placeholders = channel === "WHATSAPP" ? whatsappPlaceholderCount(body) : 0;
  const pv = useMemo(() => preview(channel, subject, body, variables), [channel, subject, body, variables]);

  function insertTag(path: string) {
    const el = bodyRef.current;
    const tag = `{{${path}}}`;
    if (!el) return setBody((b) => b + tag);
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + tag + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    });
  }

  function save() {
    run(
      () =>
        saveTemplateAction(template?.id ?? null, {
          name,
          channel,
          category,
          subject: channel === "EMAIL" ? subject : null,
          body,
          whatsappTemplateName: channel === "WHATSAPP" ? waName : null,
          whatsappLanguage: channel === "WHATSAPP" ? waLang : null,
          whatsappStatus: channel === "WHATSAPP" ? waStatus : undefined,
          variables: channel === "WHATSAPP" ? variables.slice(0, placeholders) : [],
        }),
      {
        onSuccess: () => {
          onOpenChange(false);
          router.refresh();
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{template ? `Edit “${template.name}”` : "New template"}</DialogTitle>
          <DialogDescription>
            {channel === "EMAIL"
              ? "Use merge tags like {{contact.firstName}}; add a fallback with {{contact.firstName | there}}."
              : "Copy the template exactly as approved in WhatsApp Manager, then map each numbered placeholder to a CRM field."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="grid content-start gap-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-channel">Channel</Label>
                <NativeSelect id="tpl-channel" value={channel} onChange={(e) => setChannel(e.target.value as "EMAIL" | "WHATSAPP")} disabled={Boolean(template)}>
                  <option value="EMAIL">Email</option>
                  <option value="WHATSAPP">WhatsApp</option>
                </NativeSelect>
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="tpl-name">Name</Label>
                <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={channel === "EMAIL" ? "e.g. Quote follow-up" : "e.g. Order update"} />
                <FieldErrorText errors={fieldErrors.name} />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-category">Category</Label>
              <NativeSelect id="tpl-category" value={category} onChange={(e) => setCategory(e.target.value as TemplateRow["category"])}>
                <option value="UTILITY">Utility (transactional)</option>
                <option value="MARKETING">Marketing (requires consent)</option>
                <option value="AUTHENTICATION">Authentication</option>
              </NativeSelect>
            </div>
            {channel === "WHATSAPP" ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="tpl-wa-name">Template name in Meta</Label>
                  <Input id="tpl-wa-name" value={waName} onChange={(e) => setWaName(e.target.value)} placeholder="order_update" className="font-mono" />
                  <FieldErrorText errors={fieldErrors.whatsappTemplateName} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="tpl-wa-lang">Language code</Label>
                  <Input id="tpl-wa-lang" value={waLang} onChange={(e) => setWaLang(e.target.value)} placeholder="en" className="font-mono" />
                  <FieldErrorText errors={fieldErrors.whatsappLanguage} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="tpl-wa-status">Approval status</Label>
                  <NativeSelect id="tpl-wa-status" value={waStatus} onChange={(e) => setWaStatus(e.target.value as "PENDING" | "APPROVED" | "REJECTED")}>
                    <option value="PENDING">Pending</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                  </NativeSelect>
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-3">
                  Set the status shown in WhatsApp Manager, or use “Sync from WhatsApp” to read it from Meta. Only approved templates can be sent in live mode.
                </p>
              </div>
            ) : (
              <div className="grid gap-1.5">
                <Label htmlFor="tpl-subject">Subject</Label>
                <Input id="tpl-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
                <FieldErrorText errors={fieldErrors.subject} />
              </div>
            )}
            <div className="grid gap-1.5">
              <div className="flex items-end justify-between gap-2">
                <Label htmlFor="tpl-body">Message</Label>
                {channel === "EMAIL" ? (
                  <NativeSelect
                    aria-label="Insert merge tag"
                    className="h-7 w-44 text-xs"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) insertTag(e.target.value);
                    }}
                  >
                    <option value="">Insert merge tag…</option>
                    {MERGE_TAG_GROUPS.map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.tags.map((t) => (
                          <option key={t.path} value={t.path}>
                            {t.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </NativeSelect>
                ) : null}
              </div>
              <Textarea id="tpl-body" ref={bodyRef} rows={channel === "EMAIL" ? 10 : 6} value={body} onChange={(e) => setBody(e.target.value)} className="font-mono text-sm" />
              <FieldErrorText errors={fieldErrors.body} />
              {channel === "WHATSAPP" ? <p className="text-xs text-muted-foreground">{body.length}/1024 characters</p> : null}
            </div>
            {channel === "WHATSAPP" && placeholders > 0 ? (
              <fieldset className="grid gap-2">
                <legend className="text-sm font-medium">Placeholder values</legend>
                {Array.from({ length: placeholders }, (_, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <code className="w-12 shrink-0 text-xs">{`{{${i + 1}}}`}</code>
                    <NativeSelect
                      aria-label={`Value for placeholder ${i + 1}`}
                      value={variables[i] ?? ""}
                      onChange={(e) =>
                        setVariables((v) => {
                          const next = [...v];
                          next[i] = e.target.value;
                          return next;
                        })
                      }
                    >
                      <option value="">Choose a CRM field…</option>
                      {MERGE_TAG_GROUPS.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.tags.map((t) => (
                            <option key={t.path} value={t.path}>
                              {g.label}: {t.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </NativeSelect>
                  </div>
                ))}
                <FieldErrorText errors={fieldErrors.variables} />
              </fieldset>
            ) : null}
          </div>
          <aside className="grid content-start gap-2">
            <p className="text-xs font-medium text-muted-foreground">Preview with sample data</p>
            <div className={cn("rounded-lg border p-3 text-sm", channel === "WHATSAPP" ? "bg-success/5" : "bg-muted/30")}>
              {pv.subject ? <p className="mb-2 border-b pb-2 font-medium">{pv.subject}</p> : null}
              <p className="whitespace-pre-wrap break-words">{pv.body || <span className="text-muted-foreground">Start typing to see a preview.</span>}</p>
            </div>
            <p className="text-[11px] text-muted-foreground">Sample values only. Real messages use the recipient’s record; empty fields fall back to the text after “|”.</p>
          </aside>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={pending}>
            {pending ? <Spinner /> : null}
            Save template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TemplatesManager({ templates, archived, channel, canSync, waConnected }: { templates: TemplateRow[]; archived: boolean; channel: string; canSync: boolean; waConnected: boolean }) {
  const router = useRouter();
  const { set } = useUrlParams();
  const { pending, run } = useServerAction();
  const [editing, setEditing] = useState<TemplateRow | null>(null);
  const [open, setOpen] = useState(false);

  return (
    <div className="grid max-w-4xl grid-cols-1 gap-4">
      <SectionCard
        title="Message templates"
        description="Reusable email and WhatsApp messages for the inbox, automations and campaigns."
        actions={
          <>
            {waConnected ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending || !canSync}
                title={canSync ? undefined : "Add the WhatsApp Business Account ID to the WhatsApp integration to enable sync"}
                onClick={() => run(() => syncWhatsAppTemplatesAction(), { onSuccess: (r) => { toast.success(`Synced ${r.total} WhatsApp templates (${r.created} new, ${r.updated} updated).`); router.refresh(); } })}
              >
                {pending ? <Spinner /> : <RefreshCwIcon />}
                Sync from WhatsApp
              </Button>
            ) : null}
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <PlusIcon /> New template
            </Button>
          </>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {[
            { value: "", label: "All" },
            { value: "EMAIL", label: "Email" },
            { value: "WHATSAPP", label: "WhatsApp" },
          ].map((c) => (
            <Button key={c.value} size="xs" variant={channel === c.value ? "secondary" : "ghost"} onClick={() => set({ channel: c.value || null })}>
              {c.label}
            </Button>
          ))}
          <Button size="xs" variant="ghost" className="ml-auto" onClick={() => set({ archived: archived ? null : "1" })}>
            {archived ? "Show active templates" : "Show archived"}
          </Button>
        </div>
        {!waConnected ? (
          <FormMessage type="info" className="mb-3">
            WhatsApp is in sandbox mode. Templates can be prepared now; connect the Cloud API under{" "}
            <Link href="/integrations" className="underline">
              Integrations
            </Link>{" "}
            to send them and sync their approval status.
          </FormMessage>
        ) : null}
        {templates.length ? (
          <ul className="divide-y rounded-md border">
            {templates.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
                {t.channel === "EMAIL" ? <MailIcon className="mt-0.5 size-4 text-muted-foreground" aria-label="Email" /> : <MessageCircleIcon className="mt-0.5 size-4 text-muted-foreground" aria-label="WhatsApp" />}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {t.name}
                    <Badge variant="outline" className="text-[10px] capitalize">
                      {t.category.toLowerCase()}
                    </Badge>
                    {t.channel === "WHATSAPP" ? (
                      <Badge variant="outline" className={cn("text-[10px]", STATUS_STYLE[t.whatsappStatus])}>
                        {t.whatsappStatus.toLowerCase()}
                      </Badge>
                    ) : null}
                    {t.needsMapping ? (
                      <Badge variant="outline" className="border-warning/50 text-[10px] text-warning">
                        placeholders not mapped
                      </Badge>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {t.channel === "WHATSAPP" ? `${t.whatsappTemplateName} · ${t.whatsappLanguage} · ` : t.subject ? `${t.subject} · ` : ""}
                    used in {t.usage.messages} message{t.usage.messages === 1 ? "" : "s"}
                    {t.usage.campaigns ? `, ${t.usage.campaigns} campaign(s)` : ""}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs whitespace-pre-wrap text-muted-foreground">{t.body}</p>
                </div>
                <div className="flex gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setEditing(t);
                      setOpen(true);
                    }}
                  >
                    Edit
                  </Button>
                  <Button size="xs" variant="ghost" aria-label={archived ? "Restore" : "Archive"} title={archived ? "Restore" : "Archive"} disabled={pending} onClick={() => run(() => setTemplateArchivedAction(t.id, !archived), { onSuccess: () => router.refresh() })}>
                    {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                  </Button>
                  <ConfirmButton
                    size="xs"
                    variant="ghost"
                    className="text-destructive"
                    disabled={pending}
                    title={`Delete “${t.name}”?`}
                    description="Messages already sent keep their text. Templates used by campaigns cannot be deleted – archive them instead."
                    confirmLabel="Delete"
                    destructive
                    onConfirm={() => run(() => deleteTemplateAction(t.id), { onSuccess: () => router.refresh() })}
                  >
                    Delete
                  </ConfirmButton>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={MailIcon} title={archived ? "No archived templates" : "No templates yet"} description={archived ? "Archived templates appear here." : "Create your first email or WhatsApp template."} />
        )}
      </SectionCard>
      {open ? <Editor key={editing?.id ?? "new"} template={editing} open={open} onOpenChange={setOpen} /> : null}
    </div>
  );
}

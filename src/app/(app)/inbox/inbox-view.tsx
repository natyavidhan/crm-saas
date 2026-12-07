"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BanIcon,
  BotIcon,
  CheckCheckIcon,
  CheckIcon,
  ClockIcon,
  InboxIcon,
  LoaderIcon,
  MailIcon,
  MessageCircleIcon,
  PenSquareIcon,
  SendIcon,
  StickyNoteIcon,
  XCircleIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/data/empty-state";
import { SearchInput, FilterSelect } from "@/components/data/list-controls";
import { RecordPicker } from "@/components/crm/record-picker";
import { useServerAction } from "@/hooks/use-server-action";
import { useUrlParams } from "@/hooks/use-url-params";
import {
  addInternalNoteAction,
  approveMessageAction,
  assignConversationAction,
  cancelMessageAction,
  markReadAction,
  sendMessageAction,
  setConversationStatusAction,
} from "@/server/actions/inbox.actions";
import { aiDraftReplyAction, aiSummarizeConversationAction } from "@/server/actions/ai.actions";
import type { ConversationSummary } from "@/server/services/ai.service";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RelativeTime } from "@/components/shared/relative-time";

interface ConvRow {
  id: string;
  channel: "EMAIL" | "WHATSAPP";
  participant: string;
  subject: string | null;
  status: string;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  assignee: { id: string; name: string } | null;
  name: string | null;
}

interface Msg {
  id: string;
  direction: "INBOUND" | "OUTBOUND" | "INTERNAL";
  status: string;
  subject: string | null;
  body: string;
  bodyHtml: string | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  scheduledAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  sentBy: string | null;
  approvedBy: string | null;
  isAiGenerated: boolean;
  template: string | null;
  campaignId: string | null;
  workflowExecutionId: string | null;
}

interface Selected {
  id: string;
  channel: "EMAIL" | "WHATSAPP";
  participant: string;
  subject: string | null;
  status: string;
  unreadCount: number;
  assigneeId: string | null;
  lastInboundAt: string | null;
  inWindow: boolean;
  contact: { id: string; firstName: string; lastName: string | null; email: string | null; phone: string | null; whatsappOptIn: boolean; emailOptIn: boolean } | null;
  lead: { id: string; firstName: string; lastName: string | null; email: string | null; phone: string | null; whatsappOptIn: boolean; emailOptIn: boolean } | null;
  messages: Msg[];
}

interface Template {
  id: string;
  name: string;
  channel: "EMAIL" | "WHATSAPP";
  subject: string | null;
  body: string;
  whatsappStatus: string;
  whatsappTemplateName: string | null;
}

export function InboxView({
  conversations,
  selected,
  users,
  templates,
  providers,
  canSend,
  aiEnabled,
  unreadTotal,
}: {
  conversations: ConvRow[];
  selected: Selected | null;
  users: { id: string; name: string }[];
  templates: Template[];
  providers: { email: "live" | "sandbox"; whatsapp: "live" | "sandbox" };
  canSend: boolean;
  aiEnabled: boolean;
  unreadTotal: number;
  currentUserId: string;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const { set } = useUrlParams();
  const [composeOpen, setComposeOpen] = useState(false);

  useEffect(() => {
    if (selected?.unreadCount) void markReadAction(selected.id).then(() => router.refresh());
  }, [selected?.id, selected?.unreadCount, router]);

  const open = (id: string) => set({ c: id }, { resetPage: false });

  return (
    <div className="grid h-[calc(100svh-3rem)] min-h-0 grid-cols-1 md:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[340px_minmax(0,1fr)_300px]">
      <aside className={cn("flex min-h-0 flex-col border-r", selected && "hidden md:flex")} aria-label="Conversations">
        <div className="grid gap-2 border-b p-3">
          <div className="flex items-center justify-between">
            <h1 className="text-base font-semibold">
              Inbox {unreadTotal ? <Badge className="ml-1 tabular">{unreadTotal}</Badge> : null}
            </h1>
            {canSend ? (
              <Button size="sm" variant="outline" onClick={() => setComposeOpen(true)}>
                <PenSquareIcon />
                New
              </Button>
            ) : null}
          </div>
          <SearchInput placeholder="Search conversations…" className="w-full sm:w-full" />
          <div className="grid grid-cols-3 gap-1.5">
            <FilterSelect param="channel" label="Channel" options={[{ value: "EMAIL", label: "Email" }, { value: "WHATSAPP", label: "WhatsApp" }]} allLabel="All" className="min-w-0" />
            <FilterSelect param="status" label="Status" options={[{ value: "PENDING", label: "Pending" }, { value: "CLOSED", label: "Closed" }, { value: "ALL", label: "All" }]} allLabel="Open" className="min-w-0" />
            <FilterSelect param="assigned" label="Assigned" options={[{ value: "me", label: "Mine" }, { value: "unassigned", label: "Unassigned" }]} allLabel="Anyone" className="min-w-0" />
          </div>
          {providers.email === "sandbox" || providers.whatsapp === "sandbox" ? (
            <p className="flex items-start gap-1.5 rounded-md bg-warning/10 px-2 py-1.5 text-xs text-foreground">
              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>
                Sandbox mode for {[providers.email === "sandbox" ? "email" : null, providers.whatsapp === "sandbox" ? "WhatsApp" : null].filter(Boolean).join(" and ")}: messages are recorded but not delivered.{" "}
                <Link href="/integrations" className="underline">
                  Connect a provider
                </Link>
              </span>
            </p>
          ) : null}
        </div>
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
          {conversations.length === 0 ? <li className="p-6 text-center text-sm text-muted-foreground">No conversations match.</li> : null}
          {conversations.map((c) => {
            const Icon = c.channel === "WHATSAPP" ? MessageCircleIcon : MailIcon;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => open(c.id)}
                  className={cn("flex w-full gap-3 px-3 py-2.5 text-left hover:bg-accent/50", selected?.id === c.id && "bg-accent")}
                  aria-current={selected?.id === c.id}
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={cn("truncate text-sm", c.unreadCount ? "font-semibold" : "font-medium")}>{c.name ?? c.participant}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{c.lastMessageAt ? <RelativeTime date={c.lastMessageAt} /> : ""}</span>
                    </div>
                    {c.subject ? <p className="truncate text-xs">{c.subject}</p> : null}
                    <p className={cn("truncate text-xs text-muted-foreground", c.unreadCount && "text-foreground")}>{c.lastMessagePreview ?? "No messages yet"}</p>
                  </div>
                  {c.unreadCount ? (
                    <span className="mt-1 grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[10px] font-semibold text-brand-foreground tabular" aria-label={`${c.unreadCount} unread`}>
                      {c.unreadCount}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {selected ? (
        <Thread key={selected.id} convo={selected} templates={templates.filter((t) => t.channel === selected.channel)} canSend={canSend} aiEnabled={aiEnabled} providers={providers} onBack={() => set({ c: null }, { resetPage: false })} />
      ) : (
        <div className="hidden min-h-0 md:grid md:place-items-center">
          <EmptyState icon={InboxIcon} title="Select a conversation" description="Emails and WhatsApp messages from leads and customers appear here." className="border-0" />
        </div>
      )}

      {selected ? <Details key={selected.id} convo={selected} users={users} canSend={canSend} aiEnabled={aiEnabled} /> : <aside className="hidden border-l xl:block" />}

      {composeOpen ? (
        <NewConversationDialog
          templates={templates}
          onClose={() => setComposeOpen(false)}
          onSent={(conversationId) => {
            setComposeOpen(false);
            const p = new URLSearchParams(search.toString());
            p.set("c", conversationId);
            router.push(`/inbox?${p.toString()}`);
          }}
        />
      ) : null}
    </div>
  );
}

function StatusLine({ m }: { m: Msg }) {
  const map: Record<string, { label: string; icon: typeof CheckIcon; className: string }> = {
    SANDBOX: { label: "Sandbox – not delivered", icon: AlertTriangleIcon, className: "text-warning" },
    QUEUED: { label: "Queued", icon: LoaderIcon, className: "text-muted-foreground" },
    SENDING: { label: "Sending…", icon: LoaderIcon, className: "text-muted-foreground" },
    SENT: { label: "Sent", icon: CheckIcon, className: "text-muted-foreground" },
    DELIVERED: { label: "Delivered", icon: CheckCheckIcon, className: "text-muted-foreground" },
    READ: { label: "Read", icon: CheckCheckIcon, className: "text-info" },
    FAILED: { label: "Failed", icon: XCircleIcon, className: "text-destructive" },
    BLOCKED: { label: "Not sent", icon: BanIcon, className: "text-destructive" },
    SCHEDULED: { label: "Scheduled", icon: ClockIcon, className: "text-info" },
    PENDING_APPROVAL: { label: "Awaiting approval", icon: BotIcon, className: "text-warning" },
    CANCELLED: { label: "Cancelled", icon: BanIcon, className: "text-muted-foreground" },
  };
  const s = map[m.status];
  if (!s) return null;
  return (
    <span className={cn("inline-flex items-center gap-1", s.className)} title={m.status === "SANDBOX" ? "No email/WhatsApp provider is connected, so this message was recorded but not sent." : undefined}>
      <s.icon className="size-3" />
      {s.label}
      {m.status === "SCHEDULED" && m.scheduledAt ? ` for ${formatDateTime(m.scheduledAt)}` : ""}
    </span>
  );
}

function Thread({
  convo,
  templates,
  canSend,
  aiEnabled,
  providers,
  onBack,
}: {
  convo: Selected;
  templates: Template[];
  canSend: boolean;
  aiEnabled: boolean;
  providers: { email: "live" | "sandbox"; whatsapp: "live" | "sandbox" };
  onBack: () => void;
}) {
  const router = useRouter();
  const end = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [subject, setSubject] = useState(convo.subject ? (convo.subject.startsWith("Re:") ? convo.subject : `Re: ${convo.subject}`) : "");
  const [body, setBody] = useState("");
  // True while the composer holds text that came from an AI draft (even if edited): the message is
  // then recorded as AI-written and held for approval when the organisation requires it.
  const [aiDrafted, setAiDrafted] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [schedule, setSchedule] = useState("");
  const [showHtml, setShowHtml] = useState<Record<string, boolean>>({});
  const { pending, run } = useServerAction();
  const name = convo.contact ? [convo.contact.firstName, convo.contact.lastName].filter(Boolean).join(" ") : convo.lead ? [convo.lead.firstName, convo.lead.lastName].filter(Boolean).join(" ") : convo.participant;
  const inWindow = convo.inWindow;
  const waNeedsTemplate = convo.channel === "WHATSAPP" && !inWindow;
  const selectedTemplate = templates.find((t) => t.id === templateId);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [convo.messages.length]);

  function send() {
    if (mode === "note") {
      run(() => addInternalNoteAction(convo.id, body), { onSuccess: () => { setBody(""); router.refresh(); } });
      return;
    }
    run(
      () =>
        sendMessageAction({
          conversationId: convo.id,
          subject: convo.channel === "EMAIL" ? subject : null,
          body,
          templateId: templateId || null,
          scheduledAt: schedule ? new Date(schedule).toISOString() : null,
          isAiGenerated: aiDrafted && !templateId,
        }),
      {
        onSuccess: (res) => {
          if (res.status === "BLOCKED") toast.error(`Not sent: ${res.error}`);
          else if (res.status === "PENDING_APPROVAL") toast.info("AI-written message held for approval. Approve it in the thread to send it.");
          else if (res.status === "SCHEDULED") toast.success("Message scheduled.");
          else toast.success((convo.channel === "EMAIL" ? providers.email : providers.whatsapp) === "sandbox" ? "Recorded in sandbox mode – not delivered." : "Message queued for delivery.");
          setBody("");
          setAiDrafted(false);
          setTemplateId("");
          setSchedule("");
          router.refresh();
        },
      },
    );
  }

  function aiDraft() {
    run(() => aiDraftReplyAction(convo.id), {
      onSuccess: (r) => {
        setBody(r.draft);
        setAiDrafted(true);
        toast.info("AI draft inserted. Review and edit it before sending.");
      },
    });
  }

  return (
    <section className="flex min-h-0 flex-col" aria-label={`Conversation with ${name}`}>
      <header className="flex items-center gap-2 border-b px-3 py-2.5">
        <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={onBack} aria-label="Back to conversations">
          <ArrowLeftIcon />
        </Button>
        {convo.channel === "WHATSAPP" ? <MessageCircleIcon className="size-4 text-muted-foreground" /> : <MailIcon className="size-4 text-muted-foreground" />}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {convo.participant}
            {convo.subject ? ` · ${convo.subject}` : ""}
          </p>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <ol className="mx-auto grid max-w-3xl gap-3">
          {convo.messages.map((m) => {
            if (m.direction === "INTERNAL") {
              return (
                <li key={m.id} className="mx-auto w-full max-w-xl rounded-md border border-dashed border-warning/50 bg-warning/5 px-3 py-2 text-sm">
                  <p className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <StickyNoteIcon className="size-3" /> Internal note · {m.sentBy ?? "Someone"} · <RelativeTime date={m.createdAt} />
                  </p>
                  <p className="whitespace-pre-wrap">{m.body}</p>
                </li>
              );
            }
            const inbound = m.direction === "INBOUND";
            return (
              <li key={m.id} className={cn("flex", inbound ? "justify-start" : "justify-end")}>
                <div className={cn("max-w-[85%] rounded-lg border px-3 py-2 text-sm", inbound ? "bg-card" : "bg-accent/60", m.status === "SANDBOX" && "border-warning/40", (m.status === "FAILED" || m.status === "BLOCKED") && "border-destructive/40")}>
                  {m.subject ? <p className="mb-1 text-xs font-semibold">{m.subject}</p> : null}
                  {m.bodyHtml && showHtml[m.id] ? (
                    <iframe title="Email content" sandbox="" srcDoc={m.bodyHtml} className="h-80 w-[min(640px,70vw)] rounded border bg-white" />
                  ) : (
                    <p className="whitespace-pre-wrap">{m.body}</p>
                  )}
                  {m.bodyHtml ? (
                    <button type="button" className="mt-1 text-xs text-muted-foreground underline" onClick={() => setShowHtml((s) => ({ ...s, [m.id]: !s[m.id] }))}>
                      {showHtml[m.id] ? "Show plain text" : "Show formatted email"}
                    </button>
                  ) : null}
                  {m.error && (m.status === "FAILED" || m.status === "BLOCKED") ? <p className="mt-1 text-xs text-destructive">{m.error}</p> : null}
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                    <RelativeTime date={m.sentAt ?? m.createdAt} />
                    {!inbound ? <span>· {m.sentBy ?? (m.workflowExecutionId ? "Automation" : m.campaignId ? "Campaign" : "System")}</span> : null}
                    {m.template ? <span>· template {m.template}</span> : null}
                    {m.isAiGenerated ? <span className="inline-flex items-center gap-0.5">· <BotIcon className="size-3" /> AI-drafted{m.approvedBy ? `, approved by ${m.approvedBy}` : ""}</span> : null}
                    {!inbound ? <span>·</span> : null}
                    {!inbound ? <StatusLine m={m} /> : null}
                  </p>
                  {m.status === "PENDING_APPROVAL" && canSend ? (
                    <div className="mt-2 flex gap-2">
                      <Button size="xs" disabled={pending} onClick={() => run(() => approveMessageAction(m.id), { onSuccess: () => router.refresh() })}>
                        Approve & send
                      </Button>
                      <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(() => cancelMessageAction(m.id), { onSuccess: () => router.refresh() })}>
                        Discard
                      </Button>
                    </div>
                  ) : null}
                  {m.status === "SCHEDULED" && canSend ? (
                    <Button size="xs" variant="ghost" className="mt-1" disabled={pending} onClick={() => run(() => cancelMessageAction(m.id), { onSuccess: () => router.refresh() })}>
                      Cancel scheduled message
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
          <div ref={end} />
        </ol>
      </div>
      {canSend ? (
        <div className="border-t p-3">
          <div className="mx-auto grid max-w-3xl gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Tabs value={mode} onValueChange={(v) => setMode(v as "reply" | "note")}>
                <TabsList>
                  <TabsTrigger value="reply">Reply</TabsTrigger>
                  <TabsTrigger value="note">Internal note</TabsTrigger>
                </TabsList>
              </Tabs>
              {mode === "reply" ? (
                <>
                  <NativeSelect aria-label="Template" className="w-48" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                    <option value="">{waNeedsTemplate ? "Choose a template…" : "No template"}</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.channel === "WHATSAPP" ? ` (${t.whatsappStatus.toLowerCase()})` : ""}
                      </option>
                    ))}
                  </NativeSelect>
                  <Input aria-label="Schedule for" type="datetime-local" className="w-52" value={schedule} onChange={(e) => setSchedule(e.target.value)} title="Schedule (optional)" />
                  {aiEnabled && convo.channel ? (
                    <Button size="sm" variant="ghost" disabled={pending} onClick={aiDraft}>
                      <BotIcon />
                      AI draft
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
            {mode === "reply" && convo.channel === "WHATSAPP" ? (
              <p className={cn("text-xs", waNeedsTemplate ? "text-warning" : "text-muted-foreground")}>
                {waNeedsTemplate
                  ? "Outside the 24-hour customer service window – WhatsApp only allows approved templates, and the customer must have opted in."
                  : `Customer service window open until ${formatDateTime(new Date(new Date(convo.lastInboundAt!).getTime() + 24 * 3600_000))}.`}
              </p>
            ) : null}
            {mode === "reply" && convo.channel === "EMAIL" && !selectedTemplate ? <Input aria-label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" /> : null}
            {mode === "reply" && selectedTemplate ? (
              <div className="rounded-md border bg-muted/40 p-2 text-xs">
                <p className="mb-1 font-medium">Template preview (variables are filled in when sent)</p>
                {selectedTemplate.subject ? <p className="font-medium">{selectedTemplate.subject}</p> : null}
                <p className="whitespace-pre-wrap text-muted-foreground">{selectedTemplate.body}</p>
              </div>
            ) : (
              <Textarea
                aria-label={mode === "note" ? "Internal note" : "Message"}
                rows={4}
                value={body}
                disabled={mode === "reply" && waNeedsTemplate}
                placeholder={mode === "note" ? "Visible to your team only…" : waNeedsTemplate ? "Choose an approved template above" : "Write a reply…"}
                onChange={(e) => {
                  setBody(e.target.value);
                  if (!e.target.value.trim()) setAiDrafted(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
                }}
              />
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {aiDrafted && mode === "reply" ? (
                  <span className="inline-flex items-center gap-1">
                    <BotIcon className="size-3" /> AI-drafted – check facts before sending
                  </span>
                ) : (
                  "⌘↵ to send"
                )}
              </span>
              <Button size="sm" disabled={pending || (mode === "note" ? !body.trim() : !(body.trim() || templateId))} onClick={send}>
                {pending ? <Spinner /> : mode === "note" ? <StickyNoteIcon /> : schedule ? <ClockIcon /> : <SendIcon />}
                {mode === "note" ? "Add note" : schedule ? "Schedule" : "Send"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Details({ convo, users, canSend, aiEnabled }: { convo: Selected; users: { id: string; name: string }[]; canSend: boolean; aiEnabled: boolean }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const ai = useServerAction();
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  const record = convo.contact ?? convo.lead;
  const href = convo.contact ? `/contacts/${convo.contact.id}` : convo.lead ? `/leads/${convo.lead.id}` : null;
  return (
    <aside className="hidden min-h-0 overflow-y-auto border-l xl:block" aria-label="Conversation details">
      <div className="grid gap-4 p-4">
        <div>
          <p className="text-xs text-muted-foreground">{convo.contact ? "Contact" : convo.lead ? "Lead" : "Unknown sender"}</p>
          {record && href ? (
            <Link href={href} className="text-sm font-semibold hover:underline">
              {[record.firstName, record.lastName].filter(Boolean).join(" ")}
            </Link>
          ) : (
            <p className="text-sm font-semibold">{convo.participant}</p>
          )}
          {record ? (
            <dl className="mt-2 grid gap-1 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">Email</dt>
                <dd className="truncate">{record.email ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">Phone</dt>
                <dd>{record.phone ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">Email consent</dt>
                <dd>{record.emailOptIn ? "Yes" : "No"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">WhatsApp opt-in</dt>
                <dd>{record.whatsappOptIn ? "Yes" : "No"}</dd>
              </div>
            </dl>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">Not linked to a contact or lead yet. Create a lead with this address to link future messages.</p>
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="conv-assignee">Assigned to</Label>
          <NativeSelect
            id="conv-assignee"
            disabled={!canSend || pending}
            value={convo.assigneeId ?? ""}
            onChange={(e) => run(() => assignConversationAction(convo.id, e.target.value || null), { onSuccess: () => router.refresh() })}
          >
            <option value="">Unassigned</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="conv-status">Status</Label>
          <NativeSelect
            id="conv-status"
            disabled={!canSend || pending}
            value={convo.status}
            onChange={(e) => run(() => setConversationStatusAction(convo.id, e.target.value as "OPEN" | "PENDING" | "CLOSED"), { onSuccess: () => router.refresh() })}
          >
            <option value="OPEN">Open</option>
            <option value="PENDING">Pending</option>
            <option value="CLOSED">Closed</option>
          </NativeSelect>
        </div>
        {aiEnabled ? (
          <div className="grid gap-2 border-t pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium">
                <BotIcon className="size-3.5" /> AI summary
              </p>
              <Button size="xs" variant="outline" disabled={ai.pending} onClick={() => ai.run(() => aiSummarizeConversationAction(convo.id), { onSuccess: setSummary })}>
                {ai.pending ? <Spinner /> : null}
                {summary ? "Refresh" : "Summarize"}
              </Button>
            </div>
            {summary ? (
              <div className="grid gap-2 text-xs">
                <p className="leading-relaxed">{summary.summary}</p>
                <p>
                  <span className="text-muted-foreground">Sentiment: </span>
                  <Badge variant="outline" className="capitalize">
                    {summary.sentiment}
                  </Badge>{" "}
                  <span className="text-muted-foreground">{summary.sentimentReason}</span>
                </p>
                <p>
                  <span className="text-muted-foreground">Customer wants: </span>
                  {summary.customerIntent}
                </p>
                <p>
                  <span className="text-muted-foreground">Suggested next step: </span>
                  {summary.suggestedNextStep}
                </p>
                <p className="text-[11px] text-muted-foreground">AI-generated from this conversation. Verify before acting.</p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Summarise the thread, read the customer’s sentiment and get a suggested next step.</p>
            )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}

function NewConversationDialog({ templates, onClose, onSent }: { templates: Template[]; onClose: () => void; onSent: (conversationId: string) => void }) {
  const [channel, setChannel] = useState<"EMAIL" | "WHATSAPP">("EMAIL");
  const [contactId, setContactId] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [templateId, setTemplateId] = useState("");
  const { pending, run } = useServerAction();
  const list = useMemo(() => templates.filter((t) => t.channel === channel), [templates, channel]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Start an email or WhatsApp conversation with a contact.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="nc-channel">Channel</Label>
              <NativeSelect id="nc-channel" value={channel} onChange={(e) => { setChannel(e.target.value as "EMAIL" | "WHATSAPP"); setTemplateId(""); }}>
                <option value="EMAIL">Email</option>
                <option value="WHATSAPP">WhatsApp</option>
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label>Contact</Label>
              <RecordPicker kind="contact" name="contactId" onChange={(o) => setContactId(o?.id ?? null)} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="nc-template">Template</Label>
            <NativeSelect id="nc-template" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">{channel === "WHATSAPP" ? "Choose an approved template…" : "No template"}</option>
              {list.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
            {channel === "WHATSAPP" ? <p className="text-xs text-muted-foreground">Business-initiated WhatsApp messages require an approved template and the contact&apos;s opt-in.</p> : null}
          </div>
          {!templateId ? (
            <>
              {channel === "EMAIL" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="nc-subject">Subject</Label>
                  <Input id="nc-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
                </div>
              ) : null}
              <div className="grid gap-1.5">
                <Label htmlFor="nc-body">Message</Label>
                <Textarea id="nc-body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
              </div>
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={pending || !contactId}
            onClick={() =>
              run(() => sendMessageAction({ channel, contactId, subject: channel === "EMAIL" ? subject : null, body, templateId: templateId || null }), {
                onSuccess: (res) => {
                  if (res.status === "BLOCKED") toast.error(`Not sent: ${res.error}`);
                  onSent(res.conversationId);
                },
              })
            }
          >
            {pending ? <Spinner /> : <SendIcon />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

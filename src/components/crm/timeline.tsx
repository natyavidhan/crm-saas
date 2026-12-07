"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  ArrowRightLeftIcon,
  BotIcon,
  CalendarIcon,
  CheckCircle2Icon,
  CircleDotIcon,
  FileTextIcon,
  FormInputIcon,
  MailIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PencilIcon,
  PhoneIcon,
  PinIcon,
  PlusCircleIcon,
  ReceiptIcon,
  StickyNoteIcon,
  TrashIcon,
  TrophyIcon,
  UserCheckIcon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useServerAction } from "@/hooks/use-server-action";
import { addNoteAction, deleteNoteAction, togglePinAction, updateNoteAction } from "@/server/actions/timeline.actions";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RelativeTime } from "@/components/shared/relative-time";

export interface TimelineItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  actorName: string | null;
  actorId: string | null;
  actorType: string;
  occurredAt: string;
  isPinned: boolean;
  edited?: boolean;
}

const ICONS: Record<string, LucideIcon> = {
  NOTE: StickyNoteIcon,
  CALL: PhoneIcon,
  EMAIL: MailIcon,
  WHATSAPP: MessageCircleIcon,
  MEETING: CalendarIcon,
  CREATED: PlusCircleIcon,
  UPDATED: PencilIcon,
  STAGE_CHANGED: ArrowRightLeftIcon,
  STATUS_CHANGED: CircleDotIcon,
  ASSIGNED: UserCheckIcon,
  CONVERTED: CheckCircle2Icon,
  DEAL_WON: TrophyIcon,
  DEAL_LOST: XCircleIcon,
  TASK_CREATED: CheckCircle2Icon,
  TASK_COMPLETED: CheckCircle2Icon,
  FILE_UPLOADED: PaperclipIcon,
  FORM_SUBMITTED: FormInputIcon,
  AUTOMATION: BotIcon,
  CAMPAIGN: MailIcon,
  QUOTATION: FileTextIcon,
  INVOICE: ReceiptIcon,
  PAYMENT: ReceiptIcon,
  SYSTEM: CircleDotIcon,
};

const NOTE_TYPES = ["NOTE", "CALL", "MEETING", "EMAIL", "WHATSAPP"];
const FILTERS = [
  { value: "all", label: "All" },
  { value: "notes", label: "Notes & calls" },
  { value: "changes", label: "Changes" },
];

export type TimelineTarget = { leadId: string } | { contactId: string } | { companyId: string } | { dealId: string };

export function Timeline({
  items,
  target,
  path,
  currentUserId,
  canWrite,
}: {
  items: TimelineItem[];
  target: TimelineTarget;
  path: string;
  currentUserId: string;
  canWrite: boolean;
}) {
  const [filter, setFilter] = useState("all");
  const visible = items.filter((i) =>
    filter === "notes" ? NOTE_TYPES.includes(i.type) : filter === "changes" ? !NOTE_TYPES.includes(i.type) : true,
  );
  return (
    <div className="grid gap-4">
      {canWrite ? <NoteComposer target={target} /> : null}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Activity</h3>
        <ToggleGroup type="single" size="sm" variant="outline" value={filter} onValueChange={(v) => v && setFilter(v)}>
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} className="px-2.5 text-xs">
              {f.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {visible.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No activity yet.</p>
      ) : (
        <ol className="relative grid gap-0">
          {visible.map((item, idx) => (
            <TimelineEntry key={item.id} item={item} last={idx === visible.length - 1} path={path} mine={item.actorId === currentUserId} canWrite={canWrite} />
          ))}
        </ol>
      )}
    </div>
  );
}

function TimelineEntry({ item, last, path, mine, canWrite }: { item: TimelineItem; last: boolean; path: string; mine: boolean; canWrite: boolean }) {
  const router = useRouter();
  const Icon = ICONS[item.type] ?? CircleDotIcon;
  const isNote = NOTE_TYPES.includes(item.type);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.body ?? "");
  const { pending, run } = useServerAction();
  const actor = item.actorType === "WORKFLOW" ? "Automation" : item.actorType === "PUBLIC" ? "Website" : item.actorType === "SYSTEM" ? "System" : item.actorName;

  return (
    <li className="relative flex gap-3 pb-4">
      {!last ? <span className="absolute top-7 bottom-0 left-[13px] w-px bg-border" aria-hidden /> : null}
      <span
        className={cn(
          "relative z-10 grid size-7 shrink-0 place-items-center rounded-full border bg-background",
          item.type === "DEAL_WON" && "border-success/40 text-success",
          item.type === "DEAL_LOST" && "border-destructive/40 text-destructive",
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <div className={cn("min-w-0 flex-1", isNote && "rounded-lg border bg-card px-3 py-2")}>
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-medium">{item.title}</span>
            {item.isPinned ? <PinIcon className="ml-1 inline size-3 text-brand" aria-label="Pinned" /> : null}
            <span className="ml-2 text-xs text-muted-foreground" title={formatDateTime(item.occurredAt)}>
              {actor ? `${actor} · ` : ""}
              <RelativeTime date={item.occurredAt} />
              {item.edited ? " · edited" : ""}
            </span>
          </p>
          {isNote && canWrite ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label="Note actions">
                  <MoreHorizontalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => run(() => togglePinAction(item.id, path), { onSuccess: () => router.refresh() })}>
                  <PinIcon />
                  {item.isPinned ? "Unpin" : "Pin to top"}
                </DropdownMenuItem>
                {mine ? (
                  <DropdownMenuItem onSelect={() => setEditing(true)}>
                    <PencilIcon />
                    Edit
                  </DropdownMenuItem>
                ) : null}
                {mine ? (
                  <DropdownMenuItem variant="destructive" onSelect={() => run(() => deleteNoteAction(item.id, path), { onSuccess: () => router.refresh() })}>
                    <TrashIcon />
                    Delete
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        {editing ? (
          <div className="mt-2 grid gap-2">
            <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={4} autoFocus />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  run(() => updateNoteAction(item.id, draft, path), {
                    onSuccess: () => {
                      setEditing(false);
                      router.refresh();
                    },
                  })
                }
              >
                Save
              </Button>
            </div>
          </div>
        ) : item.body ? (
          <p className="mt-1 text-sm whitespace-pre-wrap text-foreground/90">{item.body}</p>
        ) : null}
      </div>
    </li>
  );
}

function NoteComposer({ target }: { target: TimelineTarget }) {
  const router = useRouter();
  const [type, setType] = useState("NOTE");
  const [body, setBody] = useState("");
  const [when, setWhen] = useState("");
  const { pending, run } = useServerAction();
  return (
    <form
      className="grid gap-2 rounded-lg border bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addNoteAction({ target, body, type, occurredAt: when ? new Date(when).toISOString() : undefined }), {
          onSuccess: () => {
            setBody("");
            setWhen("");
            router.refresh();
          },
        });
      }}
    >
      <Textarea
        aria-label="Note"
        placeholder={type === "NOTE" ? "Add an internal note…" : `Summarise the ${type === "WHATSAPP" ? "WhatsApp conversation" : type.toLowerCase()}…`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={3}
        className="resize-y border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Entry type" value={type} onChange={(e) => setType(e.target.value)} className="w-auto">
          <option value="NOTE">Note</option>
          <option value="CALL">Log call</option>
          <option value="MEETING">Log meeting</option>
          <option value="EMAIL">Log email</option>
          <option value="WHATSAPP">Log WhatsApp</option>
        </NativeSelect>
        {type !== "NOTE" ? (
          <Input aria-label="When" type="datetime-local" className="w-auto" value={when} onChange={(e) => setWhen(e.target.value)} />
        ) : null}
        <span className="ml-auto text-xs text-muted-foreground">⌘↵ to save</span>
        <Button type="submit" size="sm" disabled={pending || !body.trim()}>
          {pending ? <Spinner /> : null}
          Save
        </Button>
      </div>
    </form>
  );
}

"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { addDays, addMonths, addWeeks, format, isSameMonth, isToday, parseISO, startOfDay } from "date-fns";
import { CalendarCheckIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TaskFormDialog } from "@/components/crm/task-form-dialog";
import { TASK_ICONS } from "@/components/crm/task-row";
import { useServerAction } from "@/hooks/use-server-action";
import { disconnectGoogleAction } from "@/server/actions/calendar.actions";
import { cn } from "@/lib/utils";
import type { SerializedTask } from "@/server/services/task.service";

const HOUR_START = 7;
const HOUR_END = 21;
const HOUR_PX = 48;

function itemStart(t: SerializedTask) {
  return parseISO((t.startAt ?? t.dueAt)!);
}

const TYPE_STYLES: Record<string, string> = {
  MEETING: "border-l-chart-1 bg-chart-1/10",
  FOLLOW_UP: "border-l-chart-2 bg-chart-2/10",
  CALL: "border-l-chart-3 bg-chart-3/10",
  EMAIL: "border-l-chart-7 bg-chart-7/10",
  TODO: "border-l-muted-foreground/60 bg-muted",
};

export function CalendarView({
  view,
  anchor,
  rangeStart,
  items,
  users,
  currentUserId,
  canWrite,
  canSeeTeam,
  scope,
  google,
}: {
  view: "month" | "week" | "agenda";
  anchor: string;
  rangeStart: string;
  items: SerializedTask[];
  users: { id: string; name: string }[];
  currentUserId: string;
  canWrite: boolean;
  canSeeTeam: boolean;
  scope: "me" | "all";
  google: { configured: boolean; connected: boolean; accountEmail: string | null; lastSyncAt: string | null; lastError: string | null };
}) {
  const router = useRouter();
  const search = useSearchParams();
  const anchorDate = parseISO(anchor);
  const [editing, setEditing] = useState<SerializedTask | null>(null);
  const [creating, setCreating] = useState<{ type: string; at: string } | null>(null);
  const { pending, run } = useServerAction();
  const googleNotice = search.get("google");

  function nav(updates: Record<string, string | null>) {
    const p = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    p.delete("google");
    p.delete("reason");
    router.push(`/calendar?${p.toString()}`);
  }

  const step = (dir: 1 | -1) => {
    const next = view === "month" ? addMonths(anchorDate, dir) : view === "week" ? addWeeks(anchorDate, dir) : addDays(anchorDate, dir * 14);
    nav({ date: format(next, "yyyy-MM-dd") });
  };

  const byDay = useMemo(() => {
    const map = new Map<string, SerializedTask[]>();
    for (const t of items) {
      const key = format(itemStart(t), "yyyy-MM-dd");
      map.set(key, [...(map.get(key) ?? []), t]);
    }
    for (const list of map.values()) list.sort((a, b) => itemStart(a).getTime() - itemStart(b).getTime());
    return map;
  }, [items]);

  const start = parseISO(rangeStart);
  const title = view === "month" ? format(anchorDate, "MMMM yyyy") : `${format(start, "d MMM")} – ${format(addDays(start, view === "week" ? 6 : 13), "d MMM yyyy")}`;

  function createAt(day: Date, type = "MEETING") {
    if (!canWrite) return;
    const at = new Date(day);
    if (at.getHours() === 0) at.setHours(10, 0, 0, 0);
    setCreating({ type, at: at.toISOString() });
  }

  return (
    <div className="grid gap-4 px-4 py-4 sm:px-6">
      {googleNotice === "connected" ? (
        <p role="status" className="rounded-md border border-success/40 bg-success/5 px-3 py-2 text-sm">Google Calendar connected. New and updated meetings assigned to you will sync.</p>
      ) : googleNotice === "error" ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">Google Calendar connection failed: {search.get("reason")}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous" onClick={() => step(-1)}>
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" size="sm" onClick={() => nav({ date: null })}>
            Today
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next" onClick={() => step(1)}>
            <ChevronRightIcon />
          </Button>
        </div>
        <h2 className="min-w-44 text-base font-semibold" aria-live="polite">
          {title}
        </h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canSeeTeam ? (
            <NativeSelect aria-label="Whose calendar" className="w-40" value={scope} onChange={(e) => nav({ scope: e.target.value === "all" ? "all" : null })}>
              <option value="me">My calendar</option>
              <option value="all">Whole team</option>
            </NativeSelect>
          ) : null}
          <ToggleGroup type="single" size="sm" variant="outline" value={view} onValueChange={(v) => v && nav({ view: v === "month" ? null : v })}>
            <ToggleGroupItem value="month" className="px-3 text-xs">
              Month
            </ToggleGroupItem>
            <ToggleGroupItem value="week" className="px-3 text-xs">
              Week
            </ToggleGroupItem>
            <ToggleGroupItem value="agenda" className="px-3 text-xs">
              Agenda
            </ToggleGroupItem>
          </ToggleGroup>
          {canWrite ? (
            <Button size="sm" onClick={() => createAt(new Date())}>
              <PlusIcon />
              Meeting
            </Button>
          ) : null}
        </div>
      </div>

      {view === "month" ? (
        <div className="overflow-hidden rounded-lg border" role="grid" aria-label={title}>
          <div className="grid grid-cols-7 border-b bg-muted/40 text-xs font-medium text-muted-foreground" role="row">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <div key={d} role="columnheader" className="px-2 py-1.5">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: 42 }).map((_, i) => {
              const day = addDays(start, i);
              if (i >= 35 && !isSameMonth(day, anchorDate) && !isSameMonth(addDays(start, 35), anchorDate)) return null;
              const key = format(day, "yyyy-MM-dd");
              const list = byDay.get(key) ?? [];
              return (
                <div
                  key={key}
                  role="gridcell"
                  aria-label={format(day, "EEEE d MMMM")}
                  className={cn("group min-h-28 border-r border-b p-1.5 last:border-r-0 [&:nth-child(7n)]:border-r-0", !isSameMonth(day, anchorDate) && "bg-muted/30 text-muted-foreground")}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span className={cn("grid size-6 place-items-center rounded-full text-xs tabular", isToday(day) && "bg-primary font-semibold text-primary-foreground")}>{format(day, "d")}</span>
                    {canWrite ? (
                      <button
                        type="button"
                        aria-label={`Add meeting on ${format(day, "d MMMM")}`}
                        onClick={() => createAt(day)}
                        className="rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent focus-visible:opacity-100"
                      >
                        <PlusIcon className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                  <ul className="grid gap-0.5">
                    {list.slice(0, 3).map((t) => (
                      <li key={t.id}>
                        <CalendarChip task={t} onClick={() => setEditing(t)} />
                      </li>
                    ))}
                    {list.length > 3 ? (
                      <li>
                        <button type="button" className="px-1 text-[11px] text-muted-foreground hover:text-foreground" onClick={() => nav({ view: "agenda", date: key })}>
                          +{list.length - 3} more
                        </button>
                      </li>
                    ) : null}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      ) : view === "week" ? (
        <div className="overflow-x-auto rounded-lg border">
          <div className="grid min-w-[760px] grid-cols-[56px_repeat(7,minmax(0,1fr))]">
            <div className="border-b bg-muted/40" />
            {Array.from({ length: 7 }).map((_, i) => {
              const day = addDays(start, i);
              return (
                <div key={i} className={cn("border-b border-l bg-muted/40 px-2 py-1.5 text-xs", isToday(day) && "font-semibold text-foreground")}>
                  {format(day, "EEE d")}
                </div>
              );
            })}
            {/* All-day / untimed row */}
            <div className="border-b px-1 py-1 text-[10px] text-muted-foreground">all-day</div>
            {Array.from({ length: 7 }).map((_, i) => {
              const day = addDays(start, i);
              const untimed = (byDay.get(format(day, "yyyy-MM-dd")) ?? []).filter((t) => t.allDay || (!t.startAt && t.dueAt && parseISO(t.dueAt).getHours() === 0));
              return (
                <div key={i} className="grid min-h-8 gap-0.5 border-b border-l p-1">
                  {untimed.map((t) => (
                    <CalendarChip key={t.id} task={t} onClick={() => setEditing(t)} />
                  ))}
                </div>
              );
            })}
            <div className="relative" style={{ height: (HOUR_END - HOUR_START) * HOUR_PX }}>
              {Array.from({ length: HOUR_END - HOUR_START }).map((_, h) => (
                <span key={h} className="absolute right-1.5 -translate-y-1/2 text-[10px] text-muted-foreground tabular" style={{ top: h * HOUR_PX }}>
                  {format(new Date(2000, 0, 1, HOUR_START + h), "h a")}
                </span>
              ))}
            </div>
            {Array.from({ length: 7 }).map((_, i) => {
              const day = addDays(start, i);
              const timed = (byDay.get(format(day, "yyyy-MM-dd")) ?? []).filter((t) => !t.allDay && !( !t.startAt && t.dueAt && parseISO(t.dueAt).getHours() === 0));
              return (
                <div
                  key={i}
                  className="relative border-l"
                  style={{ height: (HOUR_END - HOUR_START) * HOUR_PX, backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px, var(--border) ${HOUR_PX}px)` }}
                  onDoubleClick={(e) => {
                    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                    const hour = HOUR_START + Math.floor((e.clientY - rect.top) / HOUR_PX);
                    const at = startOfDay(day);
                    at.setHours(hour, 0, 0, 0);
                    createAt(at);
                  }}
                >
                  {timed.map((t) => {
                    const s = itemStart(t);
                    const e = t.endAt ? parseISO(t.endAt) : new Date(s.getTime() + 30 * 60_000);
                    const top = Math.max(0, (s.getHours() + s.getMinutes() / 60 - HOUR_START) * HOUR_PX);
                    const height = Math.max(20, ((e.getTime() - s.getTime()) / 3_600_000) * HOUR_PX);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setEditing(t)}
                        className={cn("absolute inset-x-1 overflow-hidden rounded border-l-2 px-1.5 py-0.5 text-left text-[11px] leading-tight hover:brightness-95", TYPE_STYLES[t.type])}
                        style={{ top, height }}
                        title={t.title}
                      >
                        <span className={cn("block truncate font-medium", t.status === "COMPLETED" && "line-through opacity-60")}>{t.title}</span>
                        <span className="block truncate text-muted-foreground">{format(s, "h:mm a")}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">Double-click a time slot to schedule a meeting.</p>
        </div>
      ) : (
        <div className="grid gap-4">
          {Array.from({ length: 14 }).map((_, i) => {
            const day = addDays(start, i);
            const list = byDay.get(format(day, "yyyy-MM-dd")) ?? [];
            if (!list.length) return null;
            return (
              <section key={i} aria-label={format(day, "EEEE d MMMM")}>
                <h3 className={cn("mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase", isToday(day) && "text-foreground")}>
                  {isToday(day) ? "Today · " : ""}
                  {format(day, "EEEE d MMMM")}
                </h3>
                <ul className="divide-y rounded-lg border bg-card">
                  {list.map((t) => {
                    const Icon = TASK_ICONS[t.type] ?? CalendarCheckIcon;
                    return (
                      <li key={t.id}>
                        <button type="button" onClick={() => setEditing(t)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/50">
                          <span className="w-16 shrink-0 text-xs text-muted-foreground tabular">{t.allDay ? "All day" : format(itemStart(t), "h:mm a")}</span>
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <span className={cn("min-w-0 flex-1 truncate text-sm font-medium", t.status === "COMPLETED" && "line-through opacity-60")}>{t.title}</span>
                          <span className="truncate text-xs text-muted-foreground">{t.related?.label ?? ""}</span>
                          <span className="hidden text-xs text-muted-foreground sm:inline">{t.assignee?.name ?? "Unassigned"}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          {items.length === 0 ? <p className="py-10 text-center text-sm text-muted-foreground">Nothing scheduled in this period.</p> : null}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 text-sm">
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {[
            ["MEETING", "Meeting"],
            ["FOLLOW_UP", "Follow-up"],
            ["CALL", "Call"],
            ["EMAIL", "Email"],
            ["TODO", "To-do"],
          ].map(([k, l]) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className={cn("h-3 w-1 rounded-sm border-l-2", TYPE_STYLES[k])} />
              {l}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {!google.configured ? (
            <span className="text-xs text-muted-foreground">Google Calendar sync is not configured on this server.</span>
          ) : google.connected ? (
            <>
              <span className="text-xs text-muted-foreground">
                Google Calendar: {google.accountEmail ?? "connected"}
                {google.lastError ? <span className="text-destructive"> · last sync failed: {google.lastError}</span> : null}
              </span>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => disconnectGoogleAction(), { onSuccess: () => router.refresh() })}>
                Disconnect
              </Button>
            </>
          ) : (
            <Button asChild size="sm" variant="outline">
              <Link href="/api/integrations/google/connect" prefetch={false} onClick={() => toast.info("Redirecting to Google…")}>
                Connect Google Calendar
              </Link>
            </Button>
          )}
        </div>
      </div>

      {editing ? <TaskFormDialog key={editing.id} open onOpenChange={(o) => !o && setEditing(null)} users={users} task={editing} /> : null}
      {creating ? (
        <TaskFormDialog
          key={creating.at}
          open
          onOpenChange={(o) => !o && setCreating(null)}
          users={users}
          currentUserId={currentUserId}
          defaults={{ type: creating.type, startAt: creating.at, dueAt: creating.at }}
        />
      ) : null}
    </div>
  );
}

function CalendarChip({ task, onClick }: { task: SerializedTask; onClick: () => void }) {
  const s = itemStart(task);
  const timed = !task.allDay && !(task.dueAt && !task.startAt && s.getHours() === 0 && s.getMinutes() === 0);
  return (
    <button
      type="button"
      onClick={onClick}
      title={task.title}
      className={cn("flex w-full items-center gap-1 truncate rounded-sm border-l-2 px-1 py-0.5 text-left text-[11px] leading-tight hover:brightness-95", TYPE_STYLES[task.type], task.status === "COMPLETED" && "opacity-60")}
    >
      {timed ? <span className="shrink-0 text-muted-foreground tabular">{format(s, "h:mma").toLowerCase()}</span> : null}
      <span className={cn("truncate", task.status === "COMPLETED" && "line-through")}>{task.title}</span>
    </button>
  );
}



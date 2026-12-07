"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { CheckSquareIcon, PlusIcon } from "lucide-react";
import { isToday, isTomorrow } from "date-fns";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/data/empty-state";
import { TaskFormDialog } from "@/components/crm/task-form-dialog";
import { TaskRow } from "@/components/crm/task-row";
import type { SerializedTask } from "@/server/services/task.service";

function groupOf(t: SerializedTask): string {
  if (t.status === "COMPLETED") return "Completed";
  const when = t.type === "MEETING" ? t.startAt : t.dueAt;
  if (!when) return "No due date";
  const d = new Date(when);
  if (d < new Date() && !isToday(d)) return "Overdue";
  if (isToday(d)) return "Today";
  if (isTomorrow(d)) return "Tomorrow";
  return "Later";
}
const ORDER = ["Overdue", "Today", "Tomorrow", "Later", "No due date", "Completed"];

export function TasksView({
  tasks,
  view,
  users,
  currentUserId,
  canWrite,
  focused,
}: {
  tasks: SerializedTask[];
  view: string;
  users: { id: string; name: string }[];
  currentUserId: string;
  canWrite: boolean;
  focused: SerializedTask | null;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [creating, setCreating] = useState(search.get("new") === "1");
  const [editing, setEditing] = useState<SerializedTask | null>(focused);

  const groups = new Map<string, SerializedTask[]>();
  for (const t of tasks) {
    const g = groupOf(t);
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }

  function closeParam(key: string) {
    if (!search.get(key)) return;
    const p = new URLSearchParams(search.toString());
    p.delete(key);
    router.replace(`/tasks${p.toString() ? `?${p}` : ""}`, { scroll: false });
  }

  return (
    <div className="grid grid-cols-1 gap-4">
      {canWrite ? (
        <div>
          <Button size="sm" onClick={() => setCreating(true)}>
            <PlusIcon />
            New task
          </Button>
        </div>
      ) : null}
      {tasks.length === 0 ? (
        <EmptyState
          icon={CheckSquareIcon}
          title={view === "overdue" ? "Nothing overdue" : view === "completed" ? "No completed tasks yet" : "No tasks here"}
          description={view === "overdue" ? "Every task is on schedule." : "Create a task, or schedule follow-ups from any lead, contact or deal."}
        />
      ) : (
        ORDER.filter((g) => groups.has(g)).map((g) => (
          <section key={g} aria-label={g}>
            <h2 className={`mb-1.5 text-xs font-semibold tracking-wide uppercase ${g === "Overdue" ? "text-destructive" : "text-muted-foreground"}`}>
              {g} <span className="font-normal tabular">({groups.get(g)!.length})</span>
            </h2>
            <ul className="divide-y rounded-lg border bg-card">
              {groups.get(g)!.map((t) => (
                <TaskRow key={t.id} task={t} onEdit={setEditing} canWrite={canWrite} />
              ))}
            </ul>
          </section>
        ))
      )}
      {creating ? (
        <TaskFormDialog
          open
          onOpenChange={(o) => {
            if (!o) {
              setCreating(false);
              closeParam("new");
            }
          }}
          users={users}
          currentUserId={currentUserId}
        />
      ) : null}
      {editing ? (
        <TaskFormDialog
          key={editing.id}
          open
          onOpenChange={(o) => {
            if (!o) {
              setEditing(null);
              closeParam("task");
            }
          }}
          users={users}
          task={editing}
        />
      ) : null}
    </div>
  );
}

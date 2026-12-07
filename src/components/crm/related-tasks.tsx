"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TaskFormDialog, type TaskTarget } from "@/components/crm/task-form-dialog";
import { TaskRow } from "@/components/crm/task-row";
import { useApp } from "@/components/app-shell/app-context";
import type { SerializedTask } from "@/server/services/task.service";

/** Tasks, follow-ups and meetings attached to a record, with quick creation. */
export function RelatedTasks({
  target,
  tasks,
  users,
  canWrite,
}: {
  target: TaskTarget;
  tasks: SerializedTask[];
  users: { id: string; name: string }[];
  canWrite: boolean;
}) {
  const app = useApp();
  const [editing, setEditing] = useState<SerializedTask | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const open = tasks.filter((t) => t.status !== "COMPLETED" && t.status !== "CANCELLED");
  const done = tasks.filter((t) => t.status === "COMPLETED");
  const path = target.leadId ? `/leads/${target.leadId}` : target.dealId ? `/deals/${target.dealId}` : target.contactId ? `/contacts/${target.contactId}` : `/companies/${target.companyId}`;

  return (
    <div className="grid gap-3">
      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setCreating("TODO")}>
            <PlusIcon />
            Task
          </Button>
          <Button size="sm" variant="outline" onClick={() => setCreating("FOLLOW_UP")}>
            <PlusIcon />
            Follow-up
          </Button>
          <Button size="sm" variant="outline" onClick={() => setCreating("MEETING")}>
            <PlusIcon />
            Meeting
          </Button>
        </div>
      ) : null}
      {open.length === 0 && done.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No tasks yet.</p> : null}
      {open.length ? (
        <ul className="divide-y rounded-lg border">
          {open.map((t) => (
            <TaskRow key={t.id} task={t} onEdit={setEditing} path={path} showRelated={false} canWrite={canWrite} />
          ))}
        </ul>
      ) : null}
      {done.length ? (
        <details className="rounded-lg border">
          <summary className="cursor-pointer px-3 py-2 text-sm text-muted-foreground">Completed ({done.length})</summary>
          <ul className="divide-y border-t">
            {done.map((t) => (
              <TaskRow key={t.id} task={t} onEdit={setEditing} path={path} showRelated={false} canWrite={canWrite} />
            ))}
          </ul>
        </details>
      ) : null}
      {creating ? (
        <TaskFormDialog
          key={creating}
          open
          onOpenChange={(o) => !o && setCreating(null)}
          users={users}
          target={target}
          defaults={{ type: creating }}
          path={path}
          currentUserId={app.user.id}
        />
      ) : null}
      {editing ? <TaskFormDialog key={editing.id} open onOpenChange={(o) => !o && setEditing(null)} users={users} task={editing} path={path} /> : null}
    </div>
  );
}

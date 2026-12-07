"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { createTaskAction, updateTaskAction } from "@/server/actions/task.actions";
import { toDateTimeInput } from "@/lib/format";
import type { SerializedTask } from "@/server/services/task.service";

export type TaskTarget = { leadId?: string; contactId?: string; companyId?: string; dealId?: string };

const TYPES = [
  { value: "TODO", label: "To-do" },
  { value: "CALL", label: "Call" },
  { value: "EMAIL", label: "Email" },
  { value: "FOLLOW_UP", label: "Follow-up" },
  { value: "MEETING", label: "Meeting" },
];

export function TaskFormDialog({
  open,
  onOpenChange,
  users,
  task,
  target,
  defaults,
  path,
  currentUserId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  users: { id: string; name: string }[];
  task?: SerializedTask | null;
  target?: TaskTarget;
  defaults?: { type?: string; dueAt?: string; startAt?: string };
  path?: string;
  currentUserId?: string;
}) {
  const router = useRouter();
  const [type, setType] = useState(task?.type ?? defaults?.type ?? "TODO");
  const [recurring, setRecurring] = useState(Boolean(task?.recurrence));
  const { pending, run, fieldErrors } = useServerAction();
  const isMeeting = type === "MEETING";

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const s = (k: string) => {
      const v = fd.get(k);
      return v === null || v === "" ? null : String(v);
    };
    const toIso = (v: string | null) => (v ? new Date(v).toISOString() : null);
    const payload = {
      title: s("title") ?? "",
      description: s("description"),
      type,
      priority: s("priority") ?? "MEDIUM",
      dueAt: isMeeting ? null : toIso(s("dueAt")),
      startAt: isMeeting ? toIso(s("startAt")) : null,
      endAt: isMeeting ? toIso(s("endAt")) : null,
      location: isMeeting ? s("location") : null,
      meetingUrl: isMeeting ? s("meetingUrl") : null,
      attendees: isMeeting ? (s("attendees") ?? "").split(",").map((a) => a.trim()).filter(Boolean) : [],
      assigneeId: s("assigneeId"),
      recurrence: recurring ? s("recurrence") : null,
      recurrenceInterval: recurring ? Number(s("recurrenceInterval") ?? 1) : 1,
      recurrenceEndsAt: recurring ? toIso(s("recurrenceEndsAt")) : null,
      reminderMinutesBefore: s("reminder") === null ? null : Number(s("reminder")),
      ...(task ? {} : target),
    };
    run(() => (task ? updateTaskAction(task.id, payload, path) : createTaskAction(payload, path)), {
      onSuccess: () => {
        onOpenChange(false);
        router.refresh();
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{task ? "Edit task" : isMeeting ? "Schedule meeting" : "New task"}</DialogTitle>
          <DialogDescription>{isMeeting ? "Meetings appear on the calendar and can sync to Google Calendar." : "Tasks with a due date appear on the calendar."}</DialogDescription>
        </DialogHeader>
        <form id="task-form" className="grid gap-4" onSubmit={onSubmit} noValidate>
          <div className="grid gap-1.5">
            <Label htmlFor="task-title">Title *</Label>
            <Input id="task-title" name="title" defaultValue={task?.title} required autoFocus />
            <FieldErrorText errors={fieldErrors.title} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="task-type">Type</Label>
              <NativeSelect id="task-type" value={type} onChange={(e) => setType(e.target.value)}>
                {TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="task-priority">Priority</Label>
              <NativeSelect id="task-priority" name="priority" defaultValue={task?.priority ?? "MEDIUM"}>
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="task-assignee">Assignee</Label>
              <UserSelect id="task-assignee" name="assigneeId" users={users} defaultValue={task ? (task.assignee?.id ?? "") : (currentUserId ?? "")} />
              <FieldErrorText errors={fieldErrors.assigneeId} />
            </div>
          </div>
          {isMeeting ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="task-start">Starts *</Label>
                <Input id="task-start" name="startAt" type="datetime-local" defaultValue={toDateTimeInput(task?.startAt ?? defaults?.startAt)} required />
                <FieldErrorText errors={fieldErrors.startAt} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="task-end">Ends</Label>
                <Input id="task-end" name="endAt" type="datetime-local" defaultValue={toDateTimeInput(task?.endAt)} />
                <FieldErrorText errors={fieldErrors.endAt} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="task-location">Location</Label>
                <Input id="task-location" name="location" defaultValue={task?.location ?? ""} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="task-url">Meeting link</Label>
                <Input id="task-url" name="meetingUrl" type="url" defaultValue={task?.meetingUrl ?? ""} placeholder="https://meet…" />
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="task-attendees">Attendee emails</Label>
                <Input id="task-attendees" name="attendees" defaultValue={task?.attendees.join(", ") ?? ""} placeholder="name@example.com, …" />
                <FieldErrorText errors={fieldErrors.attendees} />
              </div>
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="task-due">Due</Label>
              <Input id="task-due" name="dueAt" type="datetime-local" defaultValue={toDateTimeInput(task?.dueAt ?? defaults?.dueAt)} />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="task-reminder">Reminder</Label>
              <NativeSelect id="task-reminder" name="reminder" defaultValue={task?.reminderMinutesBefore?.toString() ?? ""}>
                <option value="">No reminder</option>
                <option value="0">At due time</option>
                <option value="15">15 minutes before</option>
                <option value="60">1 hour before</option>
                <option value="1440">1 day before</option>
              </NativeSelect>
            </div>
            <label className="flex items-center gap-2 pt-6 text-sm">
              <Checkbox checked={recurring} onCheckedChange={(v) => setRecurring(v === true)} />
              Repeat
            </label>
          </div>
          {recurring ? (
            <div className="grid gap-4 rounded-md border p-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor="task-rec">Every</Label>
                <Input id="task-rec-int" name="recurrenceInterval" type="number" min={1} max={365} defaultValue={task?.recurrenceInterval ?? 1} aria-label="Interval" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="task-rec">Frequency</Label>
                <NativeSelect id="task-rec" name="recurrence" defaultValue={task?.recurrence ?? "WEEKLY"}>
                  <option value="DAILY">Day(s)</option>
                  <option value="WEEKLY">Week(s)</option>
                  <option value="MONTHLY">Month(s)</option>
                  <option value="YEARLY">Year(s)</option>
                </NativeSelect>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="task-rec-end">Until</Label>
                <Input id="task-rec-end" name="recurrenceEndsAt" type="date" />
              </div>
              <p className="text-xs text-muted-foreground sm:col-span-3">The next occurrence is created when this one is completed.</p>
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="task-desc">Notes</Label>
            <Textarea id="task-desc" name="description" rows={3} defaultValue={task?.description ?? ""} />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="task-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            {task ? "Save" : isMeeting ? "Schedule" : "Create task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

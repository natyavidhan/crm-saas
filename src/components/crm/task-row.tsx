"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarIcon, MailIcon, MoreHorizontalIcon, PhoneIcon, RepeatIcon, UsersIcon, CheckSquareIcon, BellRingIcon, type LucideIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { UserAvatar } from "@/components/crm/user-avatar";
import { useServerAction } from "@/hooks/use-server-action";
import { completeTaskAction, deleteTaskAction, reopenTaskAction } from "@/server/actions/task.actions";
import { formatDue } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SerializedTask } from "@/server/services/task.service";

export const TASK_ICONS: Record<string, LucideIcon> = {
  TODO: CheckSquareIcon,
  CALL: PhoneIcon,
  EMAIL: MailIcon,
  FOLLOW_UP: BellRingIcon,
  MEETING: UsersIcon,
};

const PRIORITY: Record<string, string> = {
  LOW: "text-muted-foreground",
  MEDIUM: "text-info",
  HIGH: "text-warning",
  URGENT: "text-destructive",
};

export function TaskRow({
  task,
  onEdit,
  path,
  showRelated = true,
  canWrite,
}: {
  task: SerializedTask;
  onEdit: (t: SerializedTask) => void;
  path?: string;
  showRelated?: boolean;
  canWrite: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const Icon = TASK_ICONS[task.type] ?? CheckSquareIcon;
  const done = task.status === "COMPLETED";
  const when = task.type === "MEETING" ? task.startAt : task.dueAt;
  const overdue = !done && when && new Date(when) < new Date();
  const relatedHref = task.related ? `/${task.related.type === "company" ? "companies" : `${task.related.type}s`}/${task.related.id}` : null;

  return (
    <li className={cn("group flex items-start gap-3 px-3 py-2.5", done && "opacity-60")}>
      <Checkbox
        className="mt-0.5"
        aria-label={done ? `Reopen ${task.title}` : `Complete ${task.title}`}
        checked={done}
        disabled={!canWrite || pending}
        onCheckedChange={() =>
          run(() => (done ? reopenTaskAction(task.id, path) : completeTaskAction(task.id, path)), { onSuccess: () => router.refresh() })
        }
      />
      <div className="min-w-0 flex-1">
        <button type="button" onClick={() => onEdit(task)} className={cn("block max-w-full truncate text-left text-sm font-medium hover:underline", done && "line-through")}>
          {task.title}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Icon className="size-3" />
            {task.type.replace("_", "-").toLowerCase()}
          </span>
          <span className={cn("inline-flex items-center gap-1", overdue && "font-medium text-destructive")}>
            <CalendarIcon className="size-3" />
            {done ? `Done ${formatDue(task.completedAt)}` : when ? formatDue(when, !task.allDay) : "No due date"}
            {overdue ? " · overdue" : ""}
          </span>
          <span className={cn("font-medium", PRIORITY[task.priority])}>{task.priority.toLowerCase()}</span>
          {task.recurrence ? (
            <span className="inline-flex items-center gap-1">
              <RepeatIcon className="size-3" />
              {task.recurrence.toLowerCase()}
            </span>
          ) : null}
          {showRelated && task.related && relatedHref ? (
            <Link href={relatedHref} className="truncate underline-offset-2 hover:text-foreground hover:underline">
              {task.related.label}
            </Link>
          ) : null}
        </div>
      </div>
      {task.assignee ? (
        <span title={task.assignee.name}>
          <UserAvatar name={task.assignee.name} className="size-6" />
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">Unassigned</span>
      )}
      {canWrite ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${task.title}`}>
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onEdit(task)}>Edit</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => run(() => deleteTaskAction(task.id, path), { onSuccess: () => router.refresh() })}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

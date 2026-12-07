import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listTasks, serializeTask, taskCounts, taskWorkload, getTask } from "@/server/services/task.service";
import { memberOptions } from "@/server/services/options.service";
import { PageHeader } from "@/components/shared/page-header";
import { ClearFilters, FilterSelect, Pagination, SearchInput } from "@/components/data/list-controls";
import { cn } from "@/lib/utils";
import { TasksView } from "./tasks-view";

export const metadata: Metadata = { title: "Tasks" };

const VIEWS = [
  { value: "mine", label: "My tasks" },
  { value: "today", label: "Today" },
  { value: "overdue", label: "Overdue" },
  { value: "upcoming", label: "Upcoming" },
  { value: "team", label: "All open" },
  { value: "completed", label: "Completed" },
] as const;

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx, user } = await requirePageSession();
  if (!can(ctx, "tasks.write") && !can(ctx, "tasks.read.all")) notFound();
  const sp = await searchParams;
  const [data, counts, users, workload, focused] = await Promise.all([
    listTasks(ctx, sp),
    taskCounts(ctx),
    memberOptions(ctx),
    can(ctx, "tasks.read.all") ? taskWorkload(ctx) : Promise.resolve(null),
    sp.task ? getTask(ctx, sp.task).catch(() => null) : Promise.resolve(null),
  ]);
  const view = data.params.view;
  const countFor: Record<string, number | undefined> = { mine: counts.mine, overdue: counts.overdue, today: counts.today, team: counts.team };
  const href = (v: string) => {
    const p = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => Boolean(e[1]) && e[0] !== "page" && e[0] !== "task"));
    p.set("view", v);
    return `/tasks?${p.toString()}`;
  };

  return (
    <>
      <PageHeader title="Tasks" description="To-dos, calls, follow-ups and meetings across your records.">
        <nav aria-label="Task views" className="-mb-1 flex gap-1 overflow-x-auto">
          {VIEWS.filter((v) => v.value !== "team" || can(ctx, "tasks.read.all")).map((v) => (
            <Link
              key={v.value}
              href={href(v.value)}
              aria-current={view === v.value ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground",
                view === v.value && "bg-accent font-medium text-foreground",
              )}
            >
              {v.label}
              {countFor[v.value] !== undefined ? (
                <span className={cn("rounded px-1 text-xs tabular", v.value === "overdue" && countFor[v.value] ? "bg-destructive/10 text-destructive" : "bg-muted")}>{countFor[v.value]}</span>
              ) : null}
            </Link>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput placeholder="Search tasks…" />
          <FilterSelect
            param="type"
            label="Type"
            options={[
              { value: "TODO", label: "To-do" },
              { value: "CALL", label: "Call" },
              { value: "EMAIL", label: "Email" },
              { value: "FOLLOW_UP", label: "Follow-up" },
              { value: "MEETING", label: "Meeting" },
            ]}
            allLabel="All types"
          />
          <FilterSelect
            param="priority"
            label="Priority"
            options={[
              { value: "URGENT", label: "Urgent" },
              { value: "HIGH", label: "High" },
              { value: "MEDIUM", label: "Medium" },
              { value: "LOW", label: "Low" },
            ]}
            allLabel="All priorities"
          />
          {can(ctx, "tasks.read.all") && view !== "mine" ? (
            <FilterSelect param="assigneeId" label="Assignee" options={[{ value: "unassigned", label: "Unassigned" }, ...users.map((u) => ({ value: u.id, label: u.name }))]} allLabel="All assignees" />
          ) : null}
          <ClearFilters keys={["q", "type", "priority", "assigneeId"]} />
        </div>
      </PageHeader>
      <div className="grid grid-cols-1 gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <TasksView
            tasks={data.rows.map(serializeTask)}
            view={view}
            users={users}
            currentUserId={user.id}
            canWrite={can(ctx, "tasks.write")}
            focused={focused ? serializeTask(focused) : null}
          />
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} />
        </div>
        {workload ? (
          <aside className="grid content-start gap-3">
            <section className="rounded-lg border bg-card">
              <header className="border-b px-4 py-2.5">
                <h2 className="text-sm font-semibold">Team workload</h2>
                <p className="text-xs text-muted-foreground">Open tasks per member</p>
              </header>
              <ul className="grid gap-2.5 px-4 py-3">
                {workload.map((w) => {
                  const max = Math.max(1, ...workload.map((x) => x.open));
                  return (
                    <li key={w.userId} className="grid gap-1 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <Link href={`/tasks?view=team&assigneeId=${w.userId}`} className="truncate hover:underline">
                          {w.name}
                        </Link>
                        <span className="text-xs text-muted-foreground tabular">
                          {w.open} open{w.overdue ? <span className="text-destructive"> · {w.overdue} overdue</span> : null}
                        </span>
                      </div>
                      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                        <span className="h-full rounded-full bg-destructive" style={{ width: `${(w.overdue / max) * 100}%` }} />
                        <span className="h-full rounded-full bg-chart-1" style={{ width: `${((w.open - w.overdue) / max) * 100}%` }} />
                      </div>
                      <p className="text-xs text-muted-foreground tabular">
                        {w.dueThisWeek} due this week · {w.completed30d} completed in 30 days
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
          </aside>
        ) : null}
      </div>
    </>
  );
}

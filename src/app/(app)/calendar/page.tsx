import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { addDays, endOfMonth, endOfWeek, format, isValid, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listCalendarItems } from "@/server/services/task.service";
import { memberOptions } from "@/server/services/options.service";
import { PageHeader } from "@/components/shared/page-header";
import { CalendarView } from "./calendar-view";
import { getCalendarConnectionStatus } from "@/server/services/calendar-sync.service";

export const metadata: Metadata = { title: "Calendar" };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx, user } = await requirePageSession();
  if (!can(ctx, "tasks.write") && !can(ctx, "tasks.read.all")) notFound();
  const sp = await searchParams;
  const view = sp.view === "week" ? "week" : sp.view === "agenda" ? "agenda" : "month";
  const parsed = sp.date ? parseISO(sp.date) : new Date();
  const anchor = isValid(parsed) ? parsed : new Date();
  const from = view === "month" ? startOfWeek(startOfMonth(anchor), { weekStartsOn: 1 }) : startOfWeek(anchor, { weekStartsOn: 1 });
  const to = view === "month" ? addDays(endOfWeek(endOfMonth(anchor), { weekStartsOn: 1 }), 1) : addDays(from, view === "agenda" ? 14 : 7);
  const scope = sp.scope === "all" && can(ctx, "tasks.read.all") ? undefined : sp.scope === "all" ? undefined : "me";
  const [items, users, google] = await Promise.all([
    listCalendarItems(ctx, { from, to, assigneeId: sp.assignee || scope, types: sp.types ? sp.types.split(",") : undefined }),
    memberOptions(ctx),
    getCalendarConnectionStatus(ctx),
  ]);

  return (
    <>
      <PageHeader title="Calendar" description="Meetings, follow-ups and task due dates." />
      <CalendarView
        view={view}
        anchor={format(anchor, "yyyy-MM-dd")}
        rangeStart={from.toISOString()}
        items={items}
        users={users}
        currentUserId={user.id}
        canWrite={can(ctx, "tasks.write")}
        canSeeTeam={can(ctx, "tasks.read.all")}
        scope={sp.scope === "all" ? "all" : "me"}
        google={google}
      />
    </>
  );
}

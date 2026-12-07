"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CalendarIcon, GripVerticalIcon, MoreHorizontalIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { UserAvatar } from "@/components/crm/user-avatar";
import { LostReasonDialog } from "./lost-reason-dialog";
import { moveDealAction } from "@/server/actions/deal.actions";
import { formatDue, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface BoardDeal {
  id: string;
  title: string;
  value: number;
  currency: string;
  probability: number | null;
  expectedCloseDate: string | null;
  status: string;
  owner: string | null;
  contact: string | null;
  company: string | null;
}

export interface BoardStage {
  id: string;
  name: string;
  color: string;
  type: "OPEN" | "WON" | "LOST";
  probability: number;
}

type Columns = Record<string, BoardDeal[]>;

export function DealBoard({
  stages,
  initial,
  lostReasons,
  canWrite,
}: {
  stages: BoardStage[];
  initial: Columns;
  lostReasons: { id: string; name: string }[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [columns, setColumns] = useState<Columns>(initial);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pendingLost, setPendingLost] = useState<{ dealId: string; stageId: string; beforeDealId: string | null } | null>(null);
  const snapshot = useRef<Columns>(initial);
  const startStage = useRef<string | null>(null);

  // Re-sync when the server sends fresh data (router.refresh / realtime).
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setColumns(initial);
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const stageById = useMemo(() => new Map(stages.map((s) => [s.id, s])), [stages]);

  function containerOf(id: string, cols: Columns = columns): string | null {
    if (id in cols) return id;
    return Object.keys(cols).find((k) => cols[k]!.some((d) => d.id === id)) ?? null;
  }

  function persist(dealId: string, stageId: string, beforeDealId: string | null, extra: { lostReasonId?: string; lostReasonNote?: string } = {}) {
    const previous = snapshot.current;
    void moveDealAction(dealId, { stageId, beforeDealId, ...extra }).then((res) => {
      if (!res.ok) {
        toast.error(res.error);
        setColumns(previous);
        return;
      }
      const stage = stageById.get(stageId);
      if (stage?.type === "WON") toast.success("Deal won 🎉");
      else if (stage?.type === "LOST") toast("Deal marked as lost");
      router.refresh();
    });
  }

  function onDragStart(e: DragStartEvent) {
    snapshot.current = columns;
    setActiveId(String(e.active.id));
    startStage.current = containerOf(String(e.active.id));
  }

  function onDragOver(e: DragOverEvent) {
    const { active, over } = e;
    if (!over) return;
    const from = containerOf(String(active.id));
    const to = containerOf(String(over.id));
    if (!from || !to || from === to) return;
    setColumns((cols) => {
      const fromItems = cols[from]!;
      const toItems = cols[to]!;
      const moving = fromItems.find((d) => d.id === active.id);
      if (!moving) return cols;
      const overIndex = toItems.findIndex((d) => d.id === over.id);
      const insertAt = overIndex >= 0 ? overIndex : toItems.length;
      return {
        ...cols,
        [from]: fromItems.filter((d) => d.id !== active.id),
        [to]: [...toItems.slice(0, insertAt), moving, ...toItems.slice(insertAt)],
      };
    });
  }

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    setActiveId(null);
    if (!over) {
      setColumns(snapshot.current);
      return;
    }
    const container = containerOf(String(active.id));
    if (!container) return;
    let items = columns[container]!;
    const oldIndex = items.findIndex((d) => d.id === active.id);
    const overIndex = items.findIndex((d) => d.id === over.id);
    if (overIndex >= 0 && oldIndex !== overIndex) {
      items = arrayMove(items, oldIndex, overIndex);
      setColumns((cols) => ({ ...cols, [container]: items }));
    }
    const finalIndex = items.findIndex((d) => d.id === active.id);
    const beforeDealId = items[finalIndex + 1]?.id ?? null;
    const stageChanged = startStage.current !== container;
    if (!stageChanged && oldIndex === finalIndex) return;
    if (stageChanged && stageById.get(container)?.type === "LOST") {
      setPendingLost({ dealId: String(active.id), stageId: container, beforeDealId });
      return;
    }
    persist(String(active.id), container, beforeDealId);
  }

  function moveViaMenu(deal: BoardDeal, stageId: string) {
    const from = containerOf(deal.id);
    if (!from || from === stageId) return;
    snapshot.current = columns;
    setColumns((cols) => ({ ...cols, [from]: cols[from]!.filter((d) => d.id !== deal.id), [stageId]: [...cols[stageId]!, deal] }));
    if (stageById.get(stageId)?.type === "LOST") setPendingLost({ dealId: deal.id, stageId, beforeDealId: null });
    else persist(deal.id, stageId, null);
  }

  const activeDeal = activeId ? Object.values(columns).flat().find((d) => d.id === activeId) : null;

  return (
    <>
      <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setColumns(snapshot.current)}>
        <div className="flex min-h-[60vh] gap-3 overflow-x-auto px-4 pb-4 sm:px-6" role="list" aria-label="Pipeline stages">
          {stages.map((stage) => {
            const deals = columns[stage.id] ?? [];
            const total = deals.reduce((s, d) => s + d.value, 0);
            const weighted = deals.reduce((s, d) => s + (d.value * (d.probability ?? stage.probability)) / 100, 0);
            return (
              <Column key={stage.id} stage={stage} count={deals.length} total={total} weighted={weighted}>
                <SortableContext items={deals.map((d) => d.id)} strategy={verticalListSortingStrategy}>
                  {deals.map((deal) => (
                    <SortableCard key={deal.id} deal={deal} stage={stage} stages={stages} canWrite={canWrite} onMove={moveViaMenu} />
                  ))}
                </SortableContext>
                {deals.length === 0 ? <p className="px-2 py-6 text-center text-xs text-muted-foreground">Drop deals here</p> : null}
              </Column>
            );
          })}
        </div>
        <DragOverlay>{activeDeal ? <DealCard deal={activeDeal} stage={stageById.get(containerOf(activeDeal.id) ?? "")!} overlay /> : null}</DragOverlay>
      </DndContext>
      <LostReasonDialog
        open={Boolean(pendingLost)}
        reasons={lostReasons}
        onCancel={() => {
          setPendingLost(null);
          setColumns(snapshot.current);
        }}
        onConfirm={(reasonId, note) => {
          if (pendingLost) persist(pendingLost.dealId, pendingLost.stageId, pendingLost.beforeDealId, { lostReasonId: reasonId, lostReasonNote: note });
          setPendingLost(null);
        }}
      />
    </>
  );
}

function Column({ stage, count, total, weighted, children }: { stage: BoardStage; count: number; total: number; weighted: number; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  return (
    <section role="listitem" aria-label={`${stage.name}: ${count} deals`} className="flex w-72 shrink-0 flex-col rounded-lg bg-muted/50">
      <header className="sticky top-0 grid gap-0.5 px-3 pt-3 pb-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <span className="size-2 rounded-full" style={{ backgroundColor: stage.color }} />
          <span className="truncate">{stage.name}</span>
          <span className="text-xs text-muted-foreground tabular">{count}</span>
          {stage.type === "OPEN" ? <span className="ml-auto text-[11px] text-muted-foreground tabular">{stage.probability}%</span> : null}
        </div>
        <p className="text-xs text-muted-foreground tabular">
          {formatMoney(total, "INR", { compact: true })}
          {stage.type === "OPEN" ? ` · weighted ${formatMoney(weighted, "INR", { compact: true })}` : ""}
        </p>
      </header>
      <div ref={setNodeRef} className={cn("grid flex-1 content-start gap-2 rounded-b-lg px-2 pb-2 transition-colors", isOver && "bg-accent/60")}>
        {children}
      </div>
    </section>
  );
}

function SortableCard({ deal, stage, stages, canWrite, onMove }: { deal: BoardDeal; stage: BoardStage; stages: BoardStage[]; canWrite: boolean; onMove: (d: BoardDeal, stageId: string) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: deal.id, disabled: !canWrite });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn(isDragging && "opacity-40")}>
      <DealCard deal={deal} stage={stage} handleProps={canWrite ? { ...attributes, ...listeners } : undefined} stages={stages} onMove={canWrite ? onMove : undefined} />
    </div>
  );
}

function DealCard({
  deal,
  stage,
  overlay,
  handleProps,
  stages,
  onMove,
}: {
  deal: BoardDeal;
  stage: BoardStage;
  overlay?: boolean;
  handleProps?: Record<string, unknown>;
  stages?: BoardStage[];
  onMove?: (d: BoardDeal, stageId: string) => void;
}) {
  const overdue = deal.status === "OPEN" && deal.expectedCloseDate && new Date(deal.expectedCloseDate) < new Date();
  return (
    <article className={cn("group rounded-md border bg-card p-2.5 shadow-xs", overlay && "rotate-1 shadow-lg")}>
      <div className="flex items-start gap-1">
        {handleProps ? (
          <button type="button" aria-label={`Drag ${deal.title}`} className="-ml-1 cursor-grab touch-none rounded p-0.5 text-muted-foreground opacity-40 group-hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing" {...handleProps}>
            <GripVerticalIcon className="size-3.5" />
          </button>
        ) : null}
        <Link href={`/deals/${deal.id}`} className="min-w-0 flex-1 text-sm leading-snug font-medium hover:underline">
          {deal.title}
        </Link>
        {onMove && stages ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={`Move ${deal.title}`} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100">
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Move to stage</DropdownMenuLabel>
              {stages
                .filter((s) => s.id !== stage.id)
                .map((s) => (
                  <DropdownMenuItem key={s.id} onSelect={() => onMove(deal, s.id)}>
                    <span className="size-2 rounded-full" style={{ backgroundColor: s.color }} />
                    {s.name}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {deal.company || deal.contact ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{deal.company ?? deal.contact}</p> : null}
      <div className="mt-2 flex items-center gap-2 text-xs">
        <span className="font-semibold tabular">{formatMoney(deal.value, deal.currency, { compact: true })}</span>
        {deal.expectedCloseDate && deal.status === "OPEN" ? (
          <span className={cn("inline-flex items-center gap-1 text-muted-foreground", overdue && "text-destructive")}>
            <CalendarIcon className="size-3" />
            {formatDue(deal.expectedCloseDate, false)}
          </span>
        ) : null}
        <span className="ml-auto">{deal.owner ? <UserAvatar name={deal.owner} className="size-5" /> : null}</span>
      </div>
    </article>
  );
}

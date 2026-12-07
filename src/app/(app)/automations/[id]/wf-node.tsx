"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  BellIcon,
  BoltIcon,
  CircleAlertIcon,
  ClockIcon,
  GitBranchIcon,
  GitForkIcon,
  MailIcon,
  MegaphoneIcon,
  MessageCircleIcon,
  PencilIcon,
  PlusCircleIcon,
  SendIcon,
  TagIcon,
  UserCheckIcon,
  ArrowRightLeftIcon,
  CheckSquareIcon,
  CalendarClockIcon,
  HandshakeIcon,
  UserPlusIcon,
  UserRoundCheckIcon,
  type LucideIcon,
} from "lucide-react";
import { ACTIONS, TRIGGERS, type NodeType } from "@/server/automation/catalog";
import { cn } from "@/lib/utils";

export interface WfNodeData extends Record<string, unknown> {
  type: NodeType;
  kind: string;
  label?: string;
  config: Record<string, unknown>;
  issues?: string[];
  summary?: string;
}

export type WfNode = Node<WfNodeData, "wf">;

export const ACTION_ICONS: Record<string, LucideIcon> = {
  send_email: MailIcon,
  send_whatsapp: MessageCircleIcon,
  add_to_campaign: MegaphoneIcon,
  assign_lead: UserCheckIcon,
  update_lead_stage: ArrowRightLeftIcon,
  convert_lead: UserRoundCheckIcon,
  update_record: PencilIcon,
  add_tag: TagIcon,
  remove_tag: TagIcon,
  create_deal: HandshakeIcon,
  create_lead: UserPlusIcon,
  create_task: CheckSquareIcon,
  schedule_follow_up: CalendarClockIcon,
  notify_user: BellIcon,
  send_webhook: SendIcon,
};

const TYPE_STYLE: Record<NodeType, { icon: LucideIcon; accent: string; label: string }> = {
  TRIGGER: { icon: BoltIcon, accent: "bg-chart-1", label: "Trigger" },
  CONDITION: { icon: GitBranchIcon, accent: "bg-chart-4", label: "Condition" },
  BRANCH: { icon: GitForkIcon, accent: "bg-chart-7", label: "Branch" },
  DELAY: { icon: ClockIcon, accent: "bg-muted-foreground", label: "Delay" },
  ACTION: { icon: PlusCircleIcon, accent: "bg-chart-3", label: "Action" },
};

export function nodeTitle(data: WfNodeData) {
  if (data.label) return data.label;
  if (data.type === "TRIGGER") return TRIGGERS.find((t) => t.kind === data.kind)?.label ?? data.kind;
  if (data.type === "ACTION") return ACTIONS.find((a) => a.kind === data.kind)?.label ?? data.kind;
  return TYPE_STYLE[data.type].label;
}

const handleClass = "!size-2.5 !border-2 !border-background !bg-muted-foreground";

export function WorkflowNodeCard({ data, selected }: NodeProps<WfNode>) {
  const style = TYPE_STYLE[data.type];
  const Icon = data.type === "ACTION" ? (ACTION_ICONS[data.kind] ?? style.icon) : style.icon;
  const branches = data.type === "BRANCH" ? ((data.config.branches as { id: string; label: string }[] | undefined) ?? []) : [];
  const hasIssues = Boolean(data.issues?.length);
  return (
    <div
      className={cn(
        "relative w-60 rounded-lg border bg-card text-card-foreground shadow-xs transition-shadow",
        selected && "ring-2 ring-ring",
        hasIssues && "border-destructive/60",
      )}
    >
      {data.type !== "TRIGGER" ? <Handle type="target" position={Position.Top} className={handleClass} /> : null}
      <span className={cn("absolute inset-y-0 left-0 w-1 rounded-l-lg", style.accent)} aria-hidden />
      <div className="flex items-start gap-2 py-2.5 pr-3 pl-3.5">
        <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Icon className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{style.label}</p>
          <p className="truncate text-sm font-medium">{nodeTitle(data)}</p>
          {data.summary ? <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{data.summary}</p> : null}
        </div>
        {hasIssues ? <CircleAlertIcon className="size-4 shrink-0 text-destructive" aria-label={data.issues!.join("; ")} /> : null}
      </div>
      {data.type === "CONDITION" ? (
        <>
          <div className="flex justify-between border-t px-3 py-1 text-[10px] font-medium text-muted-foreground">
            <span>Yes</span>
            <span>No</span>
          </div>
          <Handle id="true" type="source" position={Position.Bottom} style={{ left: "18%" }} className={cn(handleClass, "!bg-success")} />
          <Handle id="false" type="source" position={Position.Bottom} style={{ left: "82%" }} className={cn(handleClass, "!bg-destructive")} />
        </>
      ) : data.type === "BRANCH" ? (
        <>
          <div className="flex justify-between gap-1 border-t px-2 py-1 text-[10px] font-medium text-muted-foreground">
            {[...branches, { id: "default", label: "Else" }].map((b) => (
              <span key={b.id} className="truncate">
                {b.label}
              </span>
            ))}
          </div>
          {[...branches, { id: "default", label: "Else" }].map((b, i, all) => (
            <Handle key={b.id} id={b.id} type="source" position={Position.Bottom} style={{ left: `${((i + 0.5) / all.length) * 100}%` }} className={handleClass} />
          ))}
        </>
      ) : (
        <Handle type="source" position={Position.Bottom} className={handleClass} />
      )}
    </div>
  );
}

export const nodeTypes = { wf: WorkflowNodeCard };

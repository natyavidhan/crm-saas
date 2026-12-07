"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
} from "@xyflow/react";
import { ArrowLeftIcon, CircleAlertIcon, ClockIcon, GitBranchIcon, GitForkIcon, HistoryIcon, PauseIcon, PlayIcon, RocketIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useServerAction } from "@/hooks/use-server-action";
import { publishWorkflowAction, restoreVersionAction, saveDraftAction, setWorkflowStatusAction } from "@/server/actions/workflow.actions";
import { ACTIONS, type NodeType } from "@/server/automation/catalog";
import { validateWorkflowGraph, type WorkflowDefinition } from "@/server/automation/graph";
import { ACTION_ICONS, nodeTypes, type WfNode } from "./wf-node";
import { Inspector, summarize, type BuilderOptions } from "./inspector";
import { RunDialog } from "./run-dialog";
import { cn } from "@/lib/utils";
import { RelativeTime } from "@/components/shared/relative-time";

interface Props {
  workflow: {
    id: string;
    name: string;
    status: "DRAFT" | "ACTIVE" | "INACTIVE";
    activeVersion: number | null;
    versions: { id: string; version: number; createdAt: string; createdBy: string | null; note: string | null }[];
  };
  definition: WorkflowDefinition;
  options: BuilderOptions;
  canManage: boolean;
}

function toNodes(def: WorkflowDefinition, options: BuilderOptions): WfNode[] {
  return def.nodes.map((n) => ({
    id: n.key,
    type: "wf",
    position: n.position,
    data: { type: n.type, kind: n.kind, label: n.label, config: n.config, summary: summarize(n.type, n.kind, n.config, options) },
    deletable: n.type !== "TRIGGER",
  }));
}

function toEdges(def: WorkflowDefinition): Edge[] {
  return def.edges.map((e) => ({ id: e.key, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null, type: "smoothstep" }));
}

function toDefinition(nodes: WfNode[], edges: Edge[]): WorkflowDefinition {
  return {
    nodes: nodes.map((n) => ({ key: n.id, type: n.data.type, kind: n.data.kind, label: n.data.label, config: n.data.config, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } })),
    edges: edges.map((e) => ({ key: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })),
  };
}

function newKey(kind: string) {
  return `${kind.replace(/[^a-z0-9]/gi, "_").toLowerCase()}_${Math.random().toString(36).slice(2, 7)}`;
}

function defaultConfig(type: NodeType, kind: string): Record<string, unknown> {
  if (type === "CONDITION") return { match: "all", conditions: [] };
  if (type === "BRANCH") return { branches: [{ id: "b1", label: "Path A", match: "all", conditions: [] }] };
  if (type === "DELAY") return { mode: "duration", amount: 1, unit: "days" };
  switch (kind) {
    case "create_task":
      return { title: "Follow up with {{lead.fullName}}", taskType: "TODO", priority: "MEDIUM", dueAmount: 1, dueUnit: "days", assignTo: "owner" };
    case "schedule_follow_up":
      return { title: "Follow up with {{lead.fullName}}", dueAmount: 2, dueUnit: "days", assignTo: "owner" };
    case "notify_user":
      return { to: "owner", title: "Update on {{lead.fullName}}", message: "", email: false };
    case "assign_lead":
      return { mode: "rules" };
    case "convert_lead":
      return { createDeal: true, markAsCustomer: true };
    case "update_record":
      return { updates: [] };
    case "create_deal":
      return { title: "{{lead.companyName}} – new deal", value: "{{lead.estimatedValue}}" };
    case "create_lead":
      return { firstName: "{{trigger.body.name}}", email: "{{trigger.body.email}}" };
    default:
      return {};
  }
}

export function WorkflowBuilder(props: Props) {
  return (
    <ReactFlowProvider>
      <BuilderInner {...props} />
    </ReactFlowProvider>
  );
}

function BuilderInner({ workflow, definition, options, canManage }: Props) {
  const router = useRouter();
  const [nodes, setNodes, onNodesChange] = useNodesState<WfNode>(toNodes(definition, options));
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(toEdges(definition));
  const [selectedId, setSelectedId] = useState<string | null>(definition.nodes.find((n) => n.type === "TRIGGER")?.key ?? null);
  const [name, setName] = useState(workflow.name);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [runMode, setRunMode] = useState<"test" | "live" | null>(null);
  const { pending, run } = useServerAction();
  const first = useRef(true);
  const lastSaved = useRef(JSON.stringify({ name: workflow.name, def: definition }));

  const def = useMemo(() => toDefinition(nodes, edges), [nodes, edges]);
  const issues = useMemo(() => validateWorkflowGraph(def), [def]);
  const issuesByNode = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const i of issues) if (i.nodeKey) m.set(i.nodeKey, [...(m.get(i.nodeKey) ?? []), i.message]);
    return m;
  }, [issues]);
  const displayNodes = useMemo(() => nodes.map((n) => ({ ...n, data: { ...n.data, issues: issuesByNode.get(n.id) } })), [nodes, issuesByNode]);
  const selected = nodes.find((n) => n.id === selectedId) ?? null;

  // Debounced autosave of the draft (positions, config, connections, name).
  useEffect(() => {
    if (!canManage) return;
    const snapshot = JSON.stringify({ name, def });
    if (first.current) {
      first.current = false;
      return;
    }
    if (snapshot === lastSaved.current) return;
    setSaveState("dirty");
    const t = setTimeout(async () => {
      setSaveState("saving");
      const res = await saveDraftAction(workflow.id, { name, definition: def });
      if (res.ok) {
        lastSaved.current = snapshot;
        setSaveState("saved");
      } else {
        setSaveState("error");
        toast.error(res.error);
      }
    }, 900);
    return () => clearTimeout(t);
  }, [name, def, workflow.id, canManage]);

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      if (edges.some((e) => e.target === c.target)) {
        toast.error("A step can only have one incoming connection. Remove the existing one first.");
        return;
      }
      const src = nodes.find((n) => n.id === c.source);
      const branching = src?.data.type === "CONDITION" || src?.data.type === "BRANCH";
      if (branching && edges.some((e) => e.source === c.source && (e.sourceHandle ?? null) === (c.sourceHandle ?? null))) {
        toast.error("That path already has a next step.");
        return;
      }
      setEdges((eds) => [...eds, { id: `${c.source}-${c.sourceHandle ?? "out"}-${c.target}`, source: c.source!, target: c.target!, sourceHandle: c.sourceHandle ?? null, type: "smoothstep" }]);
    },
    [edges, nodes, setEdges],
  );

  function freeHandle(source: WfNode): string | null | undefined {
    const used = new Set(edges.filter((e) => e.source === source.id).map((e) => e.sourceHandle ?? null));
    if (source.data.type === "CONDITION") return ["true", "false"].find((h) => !used.has(h));
    if (source.data.type === "BRANCH") {
      const ids = [...((source.data.config.branches as { id: string }[] | undefined) ?? []).map((b) => b.id), "default"];
      return ids.find((h) => !used.has(h));
    }
    return null;
  }

  function addNode(type: NodeType, kind: string) {
    const anchor = selected ?? nodes[nodes.length - 1] ?? null;
    const key = newKey(kind);
    const handle = anchor ? freeHandle(anchor) : undefined;
    const siblings = anchor ? edges.filter((e) => e.source === anchor.id).length : 0;
    const position = anchor ? { x: anchor.position.x + (anchor.data.type === "CONDITION" ? (handle === "false" ? 160 : -160) : siblings * 40), y: anchor.position.y + 150 } : { x: 0, y: 0 };
    const config = defaultConfig(type, kind);
    const node: WfNode = { id: key, type: "wf", position, data: { type, kind, config, summary: summarize(type, kind, config, options) }, deletable: true };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
    const canAttach = anchor && (anchor.data.type === "CONDITION" || anchor.data.type === "BRANCH" ? handle !== undefined : true);
    if (anchor && canAttach) {
      setEdges((es) => [...es, { id: `${anchor.id}-${handle ?? "out"}-${key}`, source: anchor.id, target: key, sourceHandle: handle ?? null, type: "smoothstep" }]);
    }
    setSelectedId(key);
  }

  function updateNode(id: string, patch: { label?: string; config?: Record<string, unknown>; kind?: string }) {
    setNodes((ns) =>
      ns.map((n) => {
        if (n.id !== id) return n;
        const data = { ...n.data, ...patch, config: patch.config ?? n.data.config };
        return { ...n, data: { ...data, summary: summarize(data.type, data.kind, data.config, options) } };
      }),
    );
    if (patch.config && nodes.find((n) => n.id === id)?.data.type === "BRANCH") {
      // Drop connections from branches that were removed.
      const ids = new Set([...((patch.config.branches as { id: string }[] | undefined) ?? []).map((b) => b.id), "default"]);
      setEdges((es) => es.filter((e) => e.source !== id || ids.has(e.sourceHandle ?? "")));
    }
  }

  function deleteNode(id: string) {
    if (nodes.find((n) => n.id === id)?.data.type === "TRIGGER") return;
    setNodes((ns) => ns.filter((n) => n.id !== id));
    setEdges((es) => es.filter((e) => e.source !== id && e.target !== id));
    setSelectedId(null);
  }

  function publish() {
    if (issues.length) {
      toast.error(`Fix ${issues.length} problem(s) before publishing.`);
      return;
    }
    run(
      async () => {
        const saved = await saveDraftAction(workflow.id, { name, definition: def });
        if (!saved.ok) return saved;
        lastSaved.current = JSON.stringify({ name, def });
        return publishWorkflowAction(workflow.id, { activate: true });
      },
      {
        success: (r) => (r && typeof r === "object" && "version" in r ? `Published version ${(r as { version: number }).version} – workflow is active.` : "Published."),
        onSuccess: () => router.refresh(),
      },
    );
  }

  const palette: { group: string; items: { type: NodeType; kind: string; label: string; icon: typeof ClockIcon }[] }[] = [
    {
      group: "Logic",
      items: [
        { type: "CONDITION", kind: "condition", label: "Condition (if / else)", icon: GitBranchIcon },
        { type: "BRANCH", kind: "branch", label: "Branch (multiple paths)", icon: GitForkIcon },
        { type: "DELAY", kind: "delay", label: "Wait / delay", icon: ClockIcon },
      ],
    },
    ...(["Communication", "Records", "Tasks", "Team", "Integrations"] as const).map((group) => ({
      group,
      items: ACTIONS.filter((a) => a.group === group).map((a) => ({ type: "ACTION" as NodeType, kind: a.kind, label: a.label, icon: ACTION_ICONS[a.kind] ?? ClockIcon })),
    })),
  ];

  return (
    <div className="flex h-[calc(100svh-3rem)] min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Button asChild variant="ghost" size="icon-sm" aria-label="Back to automations">
          <Link href="/automations">
            <ArrowLeftIcon />
          </Link>
        </Button>
        <Input aria-label="Workflow name" value={name} onChange={(e) => setName(e.target.value)} disabled={!canManage} className="h-8 w-64 font-medium" />
        {workflow.status === "ACTIVE" ? (
          <Badge className="bg-success/15 text-success hover:bg-success/15">Active · v{workflow.activeVersion}</Badge>
        ) : workflow.status === "INACTIVE" ? (
          <Badge variant="outline">Inactive{workflow.activeVersion ? ` · v${workflow.activeVersion}` : ""}</Badge>
        ) : (
          <Badge variant="secondary">Draft</Badge>
        )}
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes" : saveState === "error" ? "Save failed" : "Draft saved"}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {issues.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="text-destructive">
                  <CircleAlertIcon />
                  {issues.length} issue{issues.length > 1 ? "s" : ""}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-w-sm">
                {issues.map((i, idx) => (
                  <DropdownMenuItem key={idx} onSelect={() => i.nodeKey && setSelectedId(i.nodeKey)} className="text-xs whitespace-normal">
                    {i.message}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button asChild variant="ghost" size="sm">
            <Link href={`/automations/${workflow.id}/executions`}>
              <HistoryIcon />
              Executions
            </Link>
          </Button>
          {workflow.versions.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  Versions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                <DropdownMenuLabel className="text-xs text-muted-foreground">Restore a version into the draft</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {workflow.versions.map((v) => (
                  <DropdownMenuItem
                    key={v.id}
                    disabled={!canManage}
                    onSelect={() =>
                      run(() => restoreVersionAction(workflow.id, v.id), {
                        success: `Version ${v.version} restored into the draft.`,
                        onSuccess: () => window.location.reload(),
                      })
                    }
                  >
                    <span className="font-medium">v{v.version}</span>
                    {v.version === workflow.activeVersion ? <Badge variant="secondary">live</Badge> : null}
                    <span className="ml-auto text-xs text-muted-foreground">
                      <RelativeTime date={v.createdAt} />
                      {v.createdBy ? ` · ${v.createdBy}` : ""}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {canManage ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setRunMode("test")}>
                Test run
              </Button>
              {workflow.activeVersion ? (
                <Button variant="outline" size="sm" onClick={() => setRunMode("live")}>
                  Run on record
                </Button>
              ) : null}
              {workflow.activeVersion ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => run(() => setWorkflowStatusAction(workflow.id, workflow.status === "ACTIVE" ? "INACTIVE" : "ACTIVE"), { onSuccess: () => router.refresh() })}
                >
                  {workflow.status === "ACTIVE" ? <PauseIcon /> : <PlayIcon />}
                  {workflow.status === "ACTIVE" ? "Deactivate" : "Activate"}
                </Button>
              ) : null}
              <Button size="sm" disabled={pending} onClick={publish}>
                {pending ? <Spinner /> : <RocketIcon />}
                Publish
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_340px]">
        {canManage ? (
          <aside className="hidden min-h-0 border-r lg:block" aria-label="Add steps">
            <ScrollArea className="h-full">
              <div className="grid gap-4 p-3">
                <p className="text-xs text-muted-foreground">Click to add a step after the selected one.</p>
                {palette.map((g) => (
                  <div key={g.group} className="grid gap-1">
                    <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{g.group}</p>
                    {g.items.map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        onClick={() => addNode(item.type, item.kind)}
                        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                      >
                        <item.icon className="size-3.5 text-muted-foreground" />
                        {item.label}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </ScrollArea>
          </aside>
        ) : null}
        <div className={cn("relative min-h-[420px]", !canManage && "lg:col-span-2")}>
          <ReactFlow<WfNode, Edge>
            nodes={displayNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => setSelectedId(n.id)}
            onPaneClick={() => setSelectedId(null)}
            onBeforeDelete={async ({ nodes: ns, edges: es }) => ({ nodes: ns.filter((n) => n.data.type !== "TRIGGER"), edges: es })}
            nodesDraggable={canManage}
            nodesConnectable={canManage}
            elementsSelectable
            fitView
            fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
            defaultEdgeOptions={{ type: "smoothstep" }}
            proOptions={{ hideAttribution: true }}
            deleteKeyCode={canManage ? ["Backspace", "Delete"] : null}
          >
            <Background gap={20} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable className="hidden sm:block" />
          </ReactFlow>
        </div>
        <aside className="min-h-0 border-t lg:border-t-0 lg:border-l" aria-label="Step settings">
          <ScrollArea className="h-full">
            {selected ? (
              <Inspector
                key={selected.id}
                node={selected}
                options={options}
                readOnly={!canManage}
                onChange={(patch) => updateNode(selected.id, patch)}
                onDelete={() => deleteNode(selected.id)}
                issues={issuesByNode.get(selected.id) ?? []}
              />
            ) : (
              <div className="grid gap-2 p-4 text-sm text-muted-foreground">
                <p className="font-medium text-foreground">Select a step to edit it</p>
                <p>Drag from a step&apos;s bottom handle to another step&apos;s top handle to connect them. Conditions have separate Yes and No paths.</p>
                <p>Changes are saved to the draft automatically; publish to make them live. Running executions keep using the version they started with.</p>
              </div>
            )}
          </ScrollArea>
        </aside>
      </div>
      {runMode ? <RunDialog mode={runMode} workflowId={workflow.id} onClose={() => setRunMode(null)} /> : null}
    </div>
  );
}

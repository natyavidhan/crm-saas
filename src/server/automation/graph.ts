import { z } from "zod";
import { ACTIONS, TRIGGERS, type NodeType } from "@/server/automation/catalog";

/** Serialised workflow definition (stored as draft JSON and snapshotted per version). Client-safe. */
export interface WorkflowNodeDef {
  key: string;
  type: NodeType;
  kind: string;
  label?: string;
  config: Record<string, unknown>;
  position: { x: number; y: number };
}

export interface WorkflowEdgeDef {
  key: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
}

export interface WorkflowDefinition {
  nodes: WorkflowNodeDef[];
  edges: WorkflowEdgeDef[];
}

/** Required string with the same friendly message for "missing" and "empty". */
const req = (msg: string) => z.string({ error: msg }).min(1, msg);

const conditionSchema = z.object({
  field: req("Choose a field"),
  operator: z.string().min(1),
  value: z.unknown().optional(),
});
const groupSchema = z.object({ match: z.enum(["all", "any"]).default("all"), conditions: z.array(conditionSchema).max(25) });
const unitSchema = z.enum(["minutes", "hours", "days"]);

/** Per-kind config validation. Unknown keys are kept (forward compatible) but required ones are checked. */
export const CONFIG_SCHEMAS: Record<string, z.ZodType> = {
  // Triggers
  "lead.stage_changed": z.object({ toStageId: z.string().optional().nullable(), fromStageId: z.string().optional().nullable() }).passthrough(),
  "deal.stage_changed": z.object({ toStageId: z.string().optional().nullable() }).passthrough(),
  "form.submitted": z.object({ formId: z.string().optional().nullable() }).passthrough(),
  "whatsapp.received": z.object({ keyword: z.string().optional().nullable() }).passthrough(),
  "task.overdue": z.object({ taskType: z.string().optional().nullable() }).passthrough(),
  "task.completed": z.object({ taskType: z.string().optional().nullable() }).passthrough(),
  schedule: z
    .object({
      mode: z.enum(["cron", "once"]),
      cron: z.string().optional().nullable(),
      at: z.string().optional().nullable(),
      timezone: z.string().default("Asia/Kolkata"),
      target: z.enum(["none", "lead", "contact"]).default("none"),
      filter: groupSchema.optional(),
      limit: z.coerce.number().int().min(1).max(5000).default(500),
    })
    .passthrough()
    .refine((c) => (c.mode === "cron" ? Boolean(c.cron && c.cron.trim().split(/\s+/).length >= 5) : Boolean(c.at)), "Set a valid cron expression or date/time"),
  "webhook.received": z.object({ incomingWebhookId: req("Choose an incoming webhook") }).passthrough(),
  "customer.inactive": z.object({ days: z.coerce.number().int().min(1).max(3650) }).passthrough(),
  // Logic
  condition: groupSchema.passthrough(),
  branch: z
    .object({
      branches: z
        .array(z.object({ id: z.string().min(1), label: z.string().min(1).max(40), match: z.enum(["all", "any"]).default("all"), conditions: z.array(conditionSchema).max(25) }))
        .min(1)
        .max(8),
    })
    .passthrough(),
  delay: z
    .object({
      mode: z.enum(["duration", "until"]).default("duration"),
      amount: z.coerce.number().min(1).max(365 * 24 * 60).optional(),
      unit: unitSchema.optional(),
      until: z.string().optional().nullable(),
    })
    .passthrough()
    .refine((c) => (c.mode === "until" ? Boolean(c.until) : Boolean(c.amount && c.unit)), "Set how long to wait"),
  // Actions
  send_email: z
    .object({ templateId: z.string().optional().nullable(), subject: z.string().max(300).optional().nullable(), body: z.string().max(20000).optional().nullable(), to: z.string().optional().nullable() })
    .passthrough()
    .refine((c) => Boolean(c.templateId || (c.subject && c.body)), "Choose a template or write a subject and body"),
  send_whatsapp: z
    .object({ templateId: z.string().optional().nullable(), body: z.string().max(4096).optional().nullable() })
    .passthrough()
    .refine((c) => Boolean(c.templateId || c.body), "Choose a WhatsApp template or write a message"),
  add_to_campaign: z.object({ campaignId: req("Choose a campaign") }).passthrough(),
  assign_lead: z.object({ mode: z.enum(["rules", "user"]), userId: z.string().optional().nullable() }).passthrough().refine((c) => c.mode === "rules" || Boolean(c.userId), "Choose a user"),
  update_lead_stage: z.object({ stageId: req("Choose a stage") }).passthrough(),
  convert_lead: z.object({ createDeal: z.boolean().default(true), markAsCustomer: z.boolean().default(true) }).passthrough(),
  update_record: z
    .object({ updates: z.array(z.object({ field: z.string().min(1), value: z.unknown() })).min(1, "Add at least one field").max(20) })
    .passthrough(),
  add_tag: z.object({ tagId: req("Choose a tag") }).passthrough(),
  remove_tag: z.object({ tagId: req("Choose a tag") }).passthrough(),
  create_deal: z.object({ title: z.string().min(1).max(200), value: z.union([z.string(), z.number()]).optional(), pipelineId: z.string().optional().nullable() }).passthrough(),
  create_lead: z.object({ firstName: req("Map at least a first name"), email: z.string().optional(), phone: z.string().optional() }).passthrough(),
  create_task: z
    .object({
      title: z.string().min(1).max(200),
      taskType: z.enum(["TODO", "CALL", "EMAIL", "FOLLOW_UP", "MEETING"]).default("TODO"),
      priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
      dueAmount: z.coerce.number().min(0).max(365 * 24).default(1),
      dueUnit: unitSchema.default("days"),
      assignTo: z.string().default("owner"),
    })
    .passthrough(),
  schedule_follow_up: z
    .object({ title: z.string().min(1).max(200), dueAmount: z.coerce.number().min(0).max(365 * 24).default(2), dueUnit: unitSchema.default("days"), assignTo: z.string().default("owner") })
    .passthrough(),
  notify_user: z.object({ to: z.string().min(1), title: z.string().min(1).max(200), message: z.string().max(2000).optional(), email: z.boolean().default(false) }).passthrough(),
  send_webhook: z.object({ url: z.string().url("Enter a valid URL"), secret: z.string().max(200).optional().nullable() }).passthrough(),
};

export interface GraphIssue {
  nodeKey?: string;
  message: string;
}

/**
 * Validates a workflow graph before publishing:
 * exactly one trigger, every other node has exactly one parent (tree-shaped flows), no cycles,
 * everything reachable from the trigger, handles valid for the node type, configs valid.
 */
export function validateWorkflowGraph(def: WorkflowDefinition): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const nodes = new Map(def.nodes.map((n) => [n.key, n]));
  if (nodes.size !== def.nodes.length) issues.push({ message: "Duplicate node keys." });
  const triggers = def.nodes.filter((n) => n.type === "TRIGGER");
  if (triggers.length !== 1) issues.push({ message: triggers.length === 0 ? "Add a trigger." : "A workflow can only have one trigger." });
  if (def.nodes.length < 2) issues.push({ message: "Add at least one step after the trigger." });

  const incoming = new Map<string, number>();
  const outgoing = new Map<string, WorkflowEdgeDef[]>();
  for (const e of def.edges) {
    if (!nodes.has(e.source) || !nodes.has(e.target)) {
      issues.push({ message: `Connection ${e.key} points to a missing step.` });
      continue;
    }
    if (e.source === e.target) issues.push({ nodeKey: e.source, message: "A step cannot connect to itself." });
    incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1);
    outgoing.set(e.source, [...(outgoing.get(e.source) ?? []), e]);
  }

  for (const n of def.nodes) {
    const label = n.label || n.kind;
    if (n.type === "TRIGGER") {
      if (!TRIGGERS.some((t) => t.kind === n.kind)) issues.push({ nodeKey: n.key, message: `Unknown trigger "${n.kind}".` });
      if (incoming.get(n.key)) issues.push({ nodeKey: n.key, message: "The trigger cannot have incoming connections." });
    } else {
      const inc = incoming.get(n.key) ?? 0;
      if (inc === 0) issues.push({ nodeKey: n.key, message: `“${label}” is not connected.` });
      if (inc > 1) issues.push({ nodeKey: n.key, message: `“${label}” has more than one incoming connection. Duplicate the step for each path instead.` });
    }
    if (n.type === "ACTION" && !ACTIONS.some((a) => a.kind === n.kind)) issues.push({ nodeKey: n.key, message: `Unknown action "${n.kind}".` });

    const outs = outgoing.get(n.key) ?? [];
    if (n.type === "CONDITION") {
      for (const e of outs) if (e.sourceHandle !== "true" && e.sourceHandle !== "false") issues.push({ nodeKey: n.key, message: `“${label}” connections must leave from the Yes or No handle.` });
      if (!outs.length) issues.push({ nodeKey: n.key, message: `“${label}” has no Yes/No path.` });
    } else if (n.type === "BRANCH") {
      const ids = new Set([...(((n.config.branches as { id: string }[] | undefined) ?? []).map((b) => b.id)), "default"]);
      for (const e of outs) if (!e.sourceHandle || !ids.has(e.sourceHandle)) issues.push({ nodeKey: n.key, message: `“${label}” has a connection from an unknown branch.` });
      if (!outs.length) issues.push({ nodeKey: n.key, message: `“${label}” has no branch paths.` });
    } else {
      const seenHandles = outs.filter((e) => e.sourceHandle && e.sourceHandle !== "out");
      if (seenHandles.length) issues.push({ nodeKey: n.key, message: `“${label}” has an invalid connection handle.` });
    }

    const schema = CONFIG_SCHEMAS[n.kind];
    if (schema) {
      const parsed = schema.safeParse(n.config ?? {});
      if (!parsed.success) issues.push({ nodeKey: n.key, message: `“${label}”: ${parsed.error.issues[0]?.message ?? "invalid settings"}` });
    }
  }

  // Cycle detection (DFS with colours) and reachability from the trigger.
  const state = new Map<string, 0 | 1 | 2>();
  let cycle = false;
  const visit = (key: string) => {
    state.set(key, 1);
    for (const e of outgoing.get(key) ?? []) {
      const s = state.get(e.target) ?? 0;
      if (s === 1) cycle = true;
      else if (s === 0) visit(e.target);
    }
    state.set(key, 2);
  };
  for (const n of def.nodes) if (!state.get(n.key)) visit(n.key);
  if (cycle) issues.push({ message: "The workflow contains a loop. Loops are not allowed." });

  if (triggers[0]) {
    const reachable = new Set<string>();
    const stack = [triggers[0].key];
    while (stack.length) {
      const k = stack.pop()!;
      if (reachable.has(k)) continue;
      reachable.add(k);
      for (const e of outgoing.get(k) ?? []) stack.push(e.target);
    }
    for (const n of def.nodes) if (!reachable.has(n.key)) issues.push({ nodeKey: n.key, message: `“${n.label || n.kind}” can't be reached from the trigger.` });
  }
  return issues;
}

/** Next node keys for a node given the handle(s) chosen at runtime. */
export function nextNodes(def: Pick<WorkflowDefinition, "edges">, nodeKey: string, handle?: string | null): string[] {
  return def.edges.filter((e) => e.source === nodeKey && (handle === undefined || (e.sourceHandle ?? null) === handle || (!handle && !e.sourceHandle))).map((e) => e.target);
}

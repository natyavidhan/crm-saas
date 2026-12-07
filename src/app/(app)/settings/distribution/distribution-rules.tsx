"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { ConditionBuilder, type FieldGroup } from "@/components/automation/condition-builder";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteAssignmentRuleAction, reorderAssignmentRulesAction, saveAssignmentRuleAction } from "@/server/actions/config.actions";
import type { ConditionGroup } from "@/server/automation/conditions";

type Strategy = "ROUND_ROBIN" | "WORKLOAD" | "LOCATION" | "SOURCE" | "RULE_BASED" | "MANUAL";
interface Rule {
  id: string;
  name: string;
  strategy: Strategy;
  isActive: boolean;
  priority: number;
  conditions: ConditionGroup | ConditionGroup["conditions"];
  sourceMappings: { sourceId: string; userIds: string[] }[];
  memberIds: string[];
}

const STRATEGIES: { value: Strategy; label: string; description: string }[] = [
  { value: "ROUND_ROBIN", label: "Round robin", description: "Rotate through the selected members in turn." },
  { value: "WORKLOAD", label: "Workload based", description: "Assign to the member with the fewest open leads." },
  { value: "LOCATION", label: "Location based", description: "Match the lead's city, state or country to members' territories." },
  { value: "SOURCE", label: "Source based", description: "Route each lead source to specific members." },
  { value: "RULE_BASED", label: "Custom rule", description: "Assign leads matching the conditions to the selected members." },
  { value: "MANUAL", label: "Manual", description: "Leave matching leads unassigned and notify managers." },
];

const asGroup = (c: Rule["conditions"]): ConditionGroup => (Array.isArray(c) ? { match: "all", conditions: c } : (c ?? { match: "all", conditions: [] }));

export function DistributionRules({ rules, users, sources, stages, tags }: { rules: Rule[]; users: { id: string; name: string; role: string }[]; sources: { id: string; name: string }[]; stages: string[]; tags: string[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const { pending, run } = useServerAction();
  const fields: FieldGroup[] = [
    {
      group: "Lead",
      fields: [
        { path: "lead.source", label: "Source", type: "source", options: sources.map((s) => ({ value: s.name, label: s.name })) },
        { path: "lead.state", label: "State", type: "text" },
        { path: "lead.city", label: "City", type: "text" },
        { path: "lead.country", label: "Country", type: "text" },
        { path: "lead.score", label: "Score", type: "number" },
        { path: "lead.estimatedValue", label: "Estimated value", type: "number" },
        { path: "lead.stage", label: "Stage", type: "stage", options: stages.map((s) => ({ value: s, label: s })) },
        { path: "lead.tags", label: "Tags", type: "tags", options: tags.map((t) => ({ value: t, label: t })) },
        { path: "lead.utmCampaign", label: "UTM campaign", type: "text" },
        { path: "lead.companyName", label: "Company", type: "text" },
      ],
    },
  ];
  function move(i: number, dir: -1 | 1) {
    const ids = rules.map((r) => r.id);
    const j = i + dir;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    run(() => reorderAssignmentRulesAction(ids), { onSuccess: () => router.refresh() });
  }
  return (
    <SectionCard
      title="Assignment rules"
      description="New leads set to auto-assign (forms, imports, API, “Auto” button, workflows) are checked against these rules from top to bottom. The first rule whose conditions match and has an eligible member wins; if none applies, the lead stays unassigned and managers are notified."
      actions={
        <Button size="sm" onClick={() => setEditing("new")}>
          <PlusIcon />
          New rule
        </Button>
      }
    >
      {rules.length === 0 ? <p className="text-sm text-muted-foreground">No rules yet – every auto-assigned lead will stay unassigned.</p> : null}
      <ol className="grid gap-2">
        {rules.map((r, i) => {
          const group = asGroup(r.conditions);
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5">
              <span className="grid size-6 place-items-center rounded bg-muted text-xs font-medium tabular">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium">
                  {r.name}
                  {!r.isActive ? <Badge variant="outline">Paused</Badge> : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {STRATEGIES.find((s) => s.value === r.strategy)?.label}
                  {group.conditions.length ? ` · when ${group.conditions.length} condition(s) match` : " · all leads"}
                  {r.memberIds.length ? ` · ${r.memberIds.length} member(s)` : r.strategy === "SOURCE" ? ` · ${r.sourceMappings.length} source mapping(s)` : " · all sales members"}
                </p>
              </div>
              <Button variant="ghost" size="icon-sm" aria-label="Move up" disabled={i === 0 || pending} onClick={() => move(i, -1)}>
                <ArrowUpIcon />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="Move down" disabled={i === rules.length - 1 || pending} onClick={() => move(i, 1)}>
                <ArrowDownIcon />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                <PencilIcon />
              </Button>
              <ConfirmButton
                variant="ghost"
                size="icon-sm"
                aria-label={`Delete ${r.name}`}
                title={`Delete rule “${r.name}”?`}
                confirmLabel="Delete"
                destructive
                onConfirm={() => run(() => deleteAssignmentRuleAction(r.id), { onSuccess: () => router.refresh() })}
              >
                <TrashIcon />
              </ConfirmButton>
            </li>
          );
        })}
      </ol>
      {editing ? <RuleDialog rule={editing === "new" ? null : editing} users={users} sources={sources} fields={fields} onClose={() => setEditing(null)} /> : null}
    </SectionCard>
  );
}

function RuleDialog({ rule, users, sources, fields, onClose }: { rule: Rule | null; users: { id: string; name: string; role: string }[]; sources: { id: string; name: string }[]; fields: FieldGroup[]; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(rule?.name ?? "");
  const [strategy, setStrategy] = useState<Strategy>(rule?.strategy ?? "ROUND_ROBIN");
  const [isActive, setIsActive] = useState(rule?.isActive ?? true);
  const [conditions, setConditions] = useState<ConditionGroup>(asGroup(rule?.conditions ?? []));
  const [memberIds, setMemberIds] = useState<string[]>(rule?.memberIds ?? []);
  const [mappings, setMappings] = useState(rule?.sourceMappings ?? []);
  const { pending, run } = useServerAction();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{rule ? "Edit rule" : "New assignment rule"}</DialogTitle>
          <DialogDescription>{STRATEGIES.find((s) => s.value === strategy)?.description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="rule-name">Name</Label>
              <Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. West region" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="rule-strategy">Strategy</Label>
              <NativeSelect id="rule-strategy" value={strategy} onChange={(e) => setStrategy(e.target.value as Strategy)}>
                {STRATEGIES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>Apply to leads where</Label>
            <ConditionBuilder value={conditions} onChange={setConditions} fields={fields} emptyText="No conditions – applies to every lead." />
          </div>
          {strategy === "SOURCE" ? (
            <div className="grid gap-2">
              <Label>Source mappings</Label>
              {mappings.map((m, i) => (
                <div key={i} className="grid gap-2 rounded-md border p-2">
                  <div className="flex gap-2">
                    <NativeSelect aria-label="Source" value={m.sourceId} onChange={(e) => setMappings(mappings.map((x, idx) => (idx === i ? { ...x, sourceId: e.target.value } : x)))}>
                      <option value="">Choose source…</option>
                      {sources.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button variant="ghost" size="icon-sm" aria-label="Remove mapping" onClick={() => setMappings(mappings.filter((_, idx) => idx !== i))}>
                      <XIcon />
                    </Button>
                  </div>
                  <MemberPicker users={users} value={m.userIds} onChange={(ids) => setMappings(mappings.map((x, idx) => (idx === i ? { ...x, userIds: ids } : x)))} />
                </div>
              ))}
              <div>
                <Button variant="outline" size="sm" onClick={() => setMappings([...mappings, { sourceId: "", userIds: [] }])}>
                  <PlusIcon />
                  Add mapping
                </Button>
              </div>
            </div>
          ) : strategy !== "MANUAL" ? (
            <div className="grid gap-1.5">
              <Label>Members</Label>
              <MemberPicker users={users} value={memberIds} onChange={setMemberIds} />
              <p className="text-xs text-muted-foreground">
                {strategy === "LOCATION" ? "Members are matched by their territories (Team page). " : ""}Leave empty to use all active sales executives and managers.
              </p>
            </div>
          ) : null}
          <label className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
            Rule is active
            <Switch checked={isActive} onCheckedChange={setIsActive} />
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={() =>
              run(
                () =>
                  saveAssignmentRuleAction(rule?.id ?? null, {
                    name,
                    strategy,
                    isActive,
                    conditions: { match: conditions.match, conditions: conditions.conditions.filter((c) => c.field) },
                    memberIds: strategy === "SOURCE" || strategy === "MANUAL" ? [] : memberIds,
                    sourceMappings: strategy === "SOURCE" ? mappings.filter((m) => m.sourceId && m.userIds.length) : [],
                  }),
                {
                  onSuccess: () => {
                    onClose();
                    router.refresh();
                  },
                },
              )
            }
          >
            {pending ? <Spinner /> : null}
            Save rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MemberPicker({ users, value, onChange }: { users: { id: string; name: string; role: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Members">
      {users.map((u) => {
        const on = value.includes(u.id);
        return (
          <button
            key={u.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== u.id) : [...value, u.id])}
            className={`rounded-md border px-2 py-1 text-xs ${on ? "border-foreground/40 bg-accent font-medium" : "text-muted-foreground hover:text-foreground"}`}
            title={u.role}
          >
            {u.name}
          </button>
        );
      })}
    </div>
  );
}

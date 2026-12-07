"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EyeIcon, FilterIcon, MegaphoneIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { RelativeTime } from "@/components/shared/relative-time";
import { EmptyState } from "@/components/data/empty-state";
import { SearchInput } from "@/components/data/list-controls";
import { ConditionBuilder, type FieldGroup } from "@/components/automation/condition-builder";
import { VALUELESS_OPERATORS, type Condition, type ConditionGroup } from "@/server/automation/conditions";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteSegmentAction, saveSegmentAction } from "@/server/actions/campaign.actions";
import { AudiencePreview } from "@/components/campaigns/audience-preview";
import { CampaignStatusBadge } from "@/components/campaigns/campaign-ui";
import type { CampaignStatusKey } from "@/components/campaigns/campaign-logic";
import { cn } from "@/lib/utils";

type Entity = "CONTACT" | "LEAD";

export interface SegmentRow {
  id: string;
  name: string;
  description: string | null;
  entity: Entity;
  rules: ConditionGroup;
  createdBy: string | null;
  updatedAt: string;
  campaigns: { id: string; name: string; status: CampaignStatusKey }[];
}

const OP_PHRASE: Record<string, string> = {
  equals: "is",
  not_equals: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  in: "is any of",
  not_in: "is none of",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  before: "is before",
  after: "is after",
};

/** Plain-language summary of one condition, e.g. "Tags is Newsletter" or "Created in the last 30 days". */
export function describeCondition(c: Condition, fields: FieldGroup[]): string {
  const spec = fields.flatMap((g) => g.fields).find((f) => f.path === c.field);
  const label = spec?.label ?? c.field;
  const optionLabel = (v: unknown) => spec?.options?.find((o) => o.value === String(v))?.label ?? String(v);
  const value = Array.isArray(c.value) ? c.value.map(optionLabel).join(", ") : optionLabel(c.value ?? "");
  switch (c.operator) {
    case "is_true":
      return `${label} is yes`;
    case "is_false":
      return `${label} is no`;
    case "within_last_days":
      return `${label} in the last ${value} days`;
    case "older_than_days":
      return `${label} more than ${value} days ago`;
    default:
      return VALUELESS_OPERATORS.includes(c.operator) ? `${label} ${OP_PHRASE[c.operator]}` : `${label} ${OP_PHRASE[c.operator] ?? c.operator} ${value}`;
  }
}

function RulesSummary({ rules, fields, entity }: { rules: ConditionGroup; fields: FieldGroup[]; entity: Entity }) {
  if (!rules.conditions.length) return <p className="text-xs text-muted-foreground">Every {entity === "CONTACT" ? "contact" : "active lead"} (no conditions)</p>;
  return (
    <p className="flex flex-wrap items-center gap-1 text-xs">
      {rules.conditions.map((c, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 ? <span className="text-muted-foreground">{rules.match === "any" ? "or" : "and"}</span> : null}
          <span className="rounded bg-muted px-1.5 py-0.5">{describeCondition(c, fields)}</span>
        </span>
      ))}
    </p>
  );
}

function Builder({ segment, fields, open, onOpenChange }: { segment: SegmentRow | null; fields: Record<Entity, FieldGroup[]>; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [name, setName] = useState(segment?.name ?? "");
  const [description, setDescription] = useState(segment?.description ?? "");
  const [entity, setEntity] = useState<Entity>(segment?.entity ?? "CONTACT");
  const [rules, setRules] = useState<ConditionGroup>(segment?.rules ?? { match: "all", conditions: [] });
  const request = useMemo(() => ({ entity, rules }), [entity, rules]);
  const ruleErrors = Object.entries(fieldErrors).filter(([k]) => k.startsWith("rules"));
  const locked = segment?.campaigns.filter((c) => c.status === "SCHEDULED") ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{segment ? `Edit “${segment.name}”` : "New segment"}</DialogTitle>
          <DialogDescription>Combine conditions on CRM fields. The audience is recalculated whenever a campaign using this segment starts.</DialogDescription>
        </DialogHeader>
        <form
          id="segment-form"
          className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px]"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveSegmentAction(segment?.id ?? null, { name, description, entity, rules }), {
              onSuccess: () => {
                onOpenChange(false);
                router.refresh();
              },
            });
          }}
        >
          <div className="grid content-start gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="seg-name">Name</Label>
              <Input id="seg-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-invalid={Boolean(fieldErrors.name)} placeholder="e.g. Customers in Maharashtra" required />
              <FieldErrorText errors={fieldErrors.name} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="seg-description">Description (optional)</Label>
              <Textarea id="seg-description" rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">Who is in this segment</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(["CONTACT", "LEAD"] as const).map((e) => (
                  <label key={e} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50">
                    <input
                      type="radio"
                      name="entity"
                      value={e}
                      checked={entity === e}
                      className="mt-0.5 size-4 accent-primary"
                      onChange={() => {
                        setEntity(e);
                        setRules({ match: rules.match, conditions: [] });
                      }}
                    />
                    <span className="grid gap-0.5">
                      <span className="font-medium">{e === "CONTACT" ? "Contacts" : "Leads"}</span>
                      <span className="text-xs text-muted-foreground">{e === "CONTACT" ? "People in your contact book (archived contacts excluded)." : "Active leads that have not been converted or closed."}</span>
                    </span>
                  </label>
                ))}
              </div>
              {segment && entity !== segment.entity ? <p className="text-xs text-muted-foreground">Switching the record type clears the conditions.</p> : null}
            </fieldset>
            <div className="grid gap-2">
              <p className="text-sm font-medium">Conditions</p>
              <ConditionBuilder value={rules} onChange={setRules} fields={fields[entity]} emptyText={`No conditions – every ${entity === "CONTACT" ? "contact" : "active lead"} matches.`} />
              {ruleErrors.length ? (
                <FormMessage>
                  {ruleErrors.map(([k, v]) => (
                    <span key={k} className="block">
                      {v[0]}
                    </span>
                  ))}
                </FormMessage>
              ) : null}
            </div>
            {locked.length ? (
              <FormMessage type="info">
                Used by {locked.length} scheduled campaign{locked.length === 1 ? "" : "s"}: changes apply when {locked.length === 1 ? "it starts" : "they start"}.
              </FormMessage>
            ) : null}
          </div>
          <aside className="grid content-start gap-2">
            <p className="text-xs font-medium text-muted-foreground">Live preview</p>
            <AudiencePreview request={request} showSample />
          </aside>
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="segment-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            Save segment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Viewer({ segment, fields, onOpenChange }: { segment: SegmentRow; fields: Record<Entity, FieldGroup[]>; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{segment.name}</DialogTitle>
          <DialogDescription>{segment.description ?? `${segment.entity === "CONTACT" ? "Contacts" : "Leads"} matching these conditions.`}</DialogDescription>
        </DialogHeader>
        <RulesSummary rules={segment.rules} fields={fields[segment.entity]} entity={segment.entity} />
        <AudiencePreview request={{ segmentId: segment.id }} showSample />
      </DialogContent>
    </Dialog>
  );
}

export function SegmentsManager({ segments, fields, canManage, filtered }: { segments: SegmentRow[]; fields: Record<Entity, FieldGroup[]>; canManage: boolean; filtered: boolean }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [editing, setEditing] = useState<SegmentRow | "new" | null>(null);
  const [viewing, setViewing] = useState<SegmentRow | null>(null);

  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchInput placeholder="Search segments…" />
        {canManage ? (
          <Button size="sm" onClick={() => setEditing("new")}>
            <PlusIcon /> New segment
          </Button>
        ) : null}
      </div>
      {segments.length ? (
        <ul className="divide-y rounded-lg border bg-card">
          {segments.map((s) => {
            const sent = s.campaigns.filter((c) => c.status !== "DRAFT");
            const drafts = s.campaigns.length - sent.length;
            return (
              <li key={s.id} className="grid grid-cols-1 gap-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
                <div className="grid min-w-0 gap-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <FilterIcon className="size-4 text-muted-foreground" aria-hidden />
                    {s.name}
                    <Badge variant="outline" className="text-[10px]">
                      {s.entity === "CONTACT" ? "Contacts" : "Leads"}
                    </Badge>
                  </p>
                  {s.description ? <p className="text-xs text-muted-foreground">{s.description}</p> : null}
                  <RulesSummary rules={s.rules} fields={fields[s.entity]} entity={s.entity} />
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    {s.campaigns.length ? (
                      <>
                        <span>Used by</span>
                        {s.campaigns.slice(0, 4).map((c) => (
                          <Link key={c.id} href={`/campaigns/${c.id}`} className="inline-flex items-center gap-1 hover:text-foreground hover:underline">
                            {c.name}
                            <CampaignStatusBadge status={c.status} className="px-1 py-0 text-[10px]" />
                          </Link>
                        ))}
                        {s.campaigns.length > 4 ? <span>+{s.campaigns.length - 4} more</span> : null}
                      </>
                    ) : (
                      <span>Not used by any campaign</span>
                    )}
                    <span aria-hidden>·</span>
                    <span>
                      Updated <RelativeTime date={s.updatedAt} />
                      {s.createdBy ? ` · created by ${s.createdBy}` : ""}
                    </span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-1 md:justify-end">
                  {canManage ? (
                    <>
                      <Button asChild size="xs" variant="outline">
                        <Link href={`/campaigns/new?segment=${s.id}`}>
                          <MegaphoneIcon /> Use in campaign
                        </Link>
                      </Button>
                      <Button size="xs" variant="outline" onClick={() => setEditing(s)}>
                        <PencilIcon /> Edit
                      </Button>
                      <ConfirmButton
                        size="xs"
                        variant="ghost"
                        className="text-destructive"
                        disabled={pending || sent.length > 0}
                        title={`Delete “${s.name}”?`}
                        description={drafts ? `${drafts} draft campaign${drafts === 1 ? " uses" : "s use"} this segment and will need a new audience.` : "This can't be undone."}
                        confirmLabel="Delete segment"
                        destructive
                        aria-label={sent.length ? `“${s.name}” can't be deleted: campaigns that were scheduled or sent use it` : `Delete “${s.name}”`}
                        onConfirm={() => run(() => deleteSegmentAction(s.id), { onSuccess: () => router.refresh() })}
                      >
                        <Trash2Icon /> Delete
                      </ConfirmButton>
                    </>
                  ) : (
                    <Button size="xs" variant="outline" onClick={() => setViewing(s)}>
                      <EyeIcon /> Preview
                    </Button>
                  )}
                </div>
                {canManage && sent.length ? <p className={cn("text-[11px] text-muted-foreground md:col-span-2")}>Can&apos;t be deleted while scheduled or sent campaigns use it – their reports refer to it.</p> : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          icon={FilterIcon}
          title={filtered ? "No segments match" : "No segments yet"}
          description={filtered ? "Try a different search." : "A segment is a saved set of conditions – for example customers in Maharashtra with email consent – that campaigns send to."}
          action={!filtered && canManage ? (
            <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
              <PlusIcon /> New segment
            </Button>
          ) : null}
        />
      )}
      {editing ? <Builder key={editing === "new" ? "new" : editing.id} segment={editing === "new" ? null : editing} fields={fields} open onOpenChange={(o) => !o && setEditing(null)} /> : null}
      {viewing ? <Viewer segment={viewing} fields={fields} onOpenChange={(o) => !o && setViewing(null)} /> : null}
    </div>
  );
}

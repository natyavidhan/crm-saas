"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArchiveIcon, ArchiveRestoreIcon, ArrowRightCircleIcon, CopyIcon, MoreHorizontalIcon, TrashIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Panel } from "@/components/crm/detail";
import { ScoreBadge } from "@/components/crm/badges";
import { TagPicker, type TagOption } from "@/components/crm/tag-picker";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import {
  assignLeadAction,
  bulkLeadAction,
  changeLeadStageAction,
  convertLeadAction,
  deleteLeadAction,
  dismissDuplicateAction,
  mergeLeadsAction,
  setLeadTagsAction,
} from "@/server/actions/lead.actions";

export function LeadActions({
  lead,
  pipelines,
  permissions,
}: {
  lead: { id: string; name: string; status: string; companyName: string | null; estimatedValue: string | null };
  pipelines: { id: string; name: string; isDefault: boolean }[];
  permissions: { update: boolean; remove: boolean; convert: boolean; deals: boolean };
}) {
  const router = useRouter();
  const [convertOpen, setConvertOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { pending, run } = useServerAction();
  const archived = lead.status === "ARCHIVED";

  return (
    <>
      {permissions.convert && lead.status === "ACTIVE" ? (
        <Button size="sm" onClick={() => setConvertOpen(true)}>
          <ArrowRightCircleIcon />
          Convert
        </Button>
      ) : null}
      {permissions.remove ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label="More actions">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={pending || lead.status === "CONVERTED"}
              onSelect={() =>
                run(() => bulkLeadAction({ ids: [lead.id], action: archived ? "restore" : "archive" }), {
                  success: archived ? "Lead restored." : "Lead archived.",
                  onSuccess: () => router.refresh(),
                })
              }
            >
              {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
              {archived ? "Restore" : "Archive"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
              <TrashIcon />
              Delete permanently
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {lead.name}?</AlertDialogTitle>
            <AlertDialogDescription>The lead, its notes, files and history are deleted permanently. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                run(() => deleteLeadAction(lead.id), {
                  onSuccess: () => {
                    router.push("/leads");
                    router.refresh();
                  },
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ConvertDialog open={convertOpen} onOpenChange={setConvertOpen} lead={lead} pipelines={pipelines} canCreateDeal={permissions.deals} />
    </>
  );
}

function ConvertDialog({
  open,
  onOpenChange,
  lead,
  pipelines,
  canCreateDeal,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  lead: { id: string; name: string; companyName: string | null; estimatedValue: string | null };
  pipelines: { id: string; name: string; isDefault: boolean }[];
  canCreateDeal: boolean;
}) {
  const router = useRouter();
  const [createDeal, setCreateDeal] = useState(canCreateDeal);
  const { pending, run } = useServerAction();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Convert {lead.name}</DialogTitle>
          <DialogDescription>Creates a contact{lead.companyName ? `, links or creates the company “${lead.companyName}”` : ""} and optionally a deal. Notes, tasks and conversations stay linked.</DialogDescription>
        </DialogHeader>
        <form
          id="convert-form"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            run(
              () =>
                convertLeadAction(lead.id, {
                  createCompany: fd.get("createCompany") === "on",
                  createDeal,
                  dealTitle: fd.get("dealTitle") || undefined,
                  dealValue: fd.get("dealValue") || undefined,
                  pipelineId: fd.get("pipelineId") || undefined,
                  markAsCustomer: fd.get("markAsCustomer") === "on",
                }),
              {
                onSuccess: (res) => {
                  onOpenChange(false);
                  toast.success("Lead converted", {
                    action: res.dealId ? { label: "Open deal", onClick: () => router.push(`/deals/${res.dealId}`) } : { label: "Open contact", onClick: () => router.push(`/contacts/${res.contactId}`) },
                  });
                  router.refresh();
                },
              },
            );
          }}
        >
          {lead.companyName ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="createCompany" defaultChecked />
              Link to company “{lead.companyName}” (created if it doesn&apos;t exist)
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="markAsCustomer" />
            Mark contact as a customer now (otherwise when a deal is won)
          </label>
          {canCreateDeal ? (
            <div className="grid gap-3 rounded-md border p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox checked={createDeal} onCheckedChange={(v) => setCreateDeal(v === true)} />
                Create a deal
              </label>
              {createDeal ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5 sm:col-span-2">
                    <Label htmlFor="dealTitle">Deal title</Label>
                    <Input id="dealTitle" name="dealTitle" placeholder={`${lead.companyName || lead.name} – new deal`} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="dealValue">Value (₹)</Label>
                    <Input id="dealValue" name="dealValue" type="number" min={0} defaultValue={lead.estimatedValue ?? ""} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="pipelineId">Pipeline</Label>
                    <NativeSelect id="pipelineId" name="pipelineId" defaultValue={pipelines.find((p) => p.isDefault)?.id}>
                      {pipelines.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="convert-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            Convert lead
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LeadPipelinePanel({
  lead,
  stages,
  users,
  factors,
  canUpdate,
  canAssign,
}: {
  lead: { id: string; stageId: string; ownerId: string | null; score: number };
  stages: { id: string; name: string; color: string }[];
  users: { id: string; name: string }[];
  factors: { label: string; points: number }[];
  canUpdate: boolean;
  canAssign: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [showFactors, setShowFactors] = useState(false);
  const currentIdx = stages.findIndex((s) => s.id === lead.stageId);
  return (
    <Panel title="Pipeline">
      <div className="grid gap-3">
        <div className="flex gap-0.5" aria-hidden>
          {stages.map((s, i) => (
            <span key={s.id} className="h-1.5 flex-1 rounded-full" style={{ backgroundColor: i <= currentIdx ? s.color : "var(--muted)" }} />
          ))}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="lead-stage">Stage</Label>
          <NativeSelect
            id="lead-stage"
            value={lead.stageId}
            disabled={!canUpdate || pending}
            onChange={(e) => run(() => changeLeadStageAction(lead.id, e.target.value), { onSuccess: () => router.refresh() })}
          >
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="lead-owner">Owner</Label>
          <div className="flex gap-2">
            <UserSelect
              id="lead-owner"
              users={users}
              value={lead.ownerId ?? ""}
              disabled={!canAssign || pending}
              onChange={(v) =>
                run(() => assignLeadAction(lead.id, v || null), {
                  success: "Owner updated.",
                  onSuccess: () => router.refresh(),
                })
              }
            />
            {canAssign ? (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                title="Run the lead distribution rules"
                onClick={() =>
                  run(() => assignLeadAction(lead.id, "auto"), {
                    success: (uid) => (uid ? "Assigned by distribution rules." : "No rule matched – lead left unassigned."),
                    onSuccess: () => router.refresh(),
                  })
                }
              >
                Auto
              </Button>
            ) : null}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">Lead score</span>
          <button type="button" className="flex items-center gap-2 text-sm" onClick={() => setShowFactors((s) => !s)} aria-expanded={showFactors}>
            <ScoreBadge score={lead.score} />
            <span className="text-xs text-muted-foreground underline-offset-2 hover:underline">{showFactors ? "Hide" : "Why?"}</span>
          </button>
        </div>
        {showFactors ? (
          <ul className="grid gap-1 rounded-md bg-muted/50 p-2 text-xs">
            {factors.length === 0 ? <li className="text-muted-foreground">No scoring signals yet.</li> : null}
            {factors.map((f) => (
              <li key={f.label} className="flex justify-between gap-2">
                <span>{f.label}</span>
                <span className={f.points < 0 ? "text-destructive tabular" : "text-success tabular"}>
                  {f.points > 0 ? "+" : ""}
                  {f.points}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Panel>
  );
}

export function LeadTagsPanel({ leadId, tags, value, canWrite }: { leadId: string; tags: TagOption[]; value: string[]; canWrite: boolean }) {
  const router = useRouter();
  const [ids, setIds] = useState(value);
  const { run } = useServerAction();
  return (
    <Panel title="Tags">
      <TagPicker
        tags={tags}
        value={ids}
        disabled={!canWrite}
        onChange={(next) => {
          setIds(next);
          run(() => setLeadTagsAction(leadId, next), { onSuccess: () => router.refresh() });
        }}
      />
    </Panel>
  );
}

export function DuplicateBanner({
  leadId,
  flagged,
  canMerge,
  leads,
  contacts,
}: {
  leadId: string;
  flagged: boolean;
  canMerge: boolean;
  leads: { id: string; name: string; email: string | null; phone: string | null }[];
  contacts: { id: string; name: string; email: string | null; phone: string | null }[];
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  return (
    <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <CopyIcon className="size-4 text-warning" />
        Possible duplicate{leads.length + contacts.length > 1 ? "s" : ""} found (same email or phone)
      </p>
      <ul className="mt-2 grid gap-1.5">
        {leads.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2">
            <Link href={`/leads/${d.id}`} className="font-medium underline-offset-2 hover:underline">
              Lead: {d.name}
            </Link>
            <span className="text-xs text-muted-foreground">{[d.email, d.phone].filter(Boolean).join(" · ")}</span>
            {canMerge ? (
              <Button
                size="xs"
                variant="outline"
                className="ml-auto"
                disabled={pending}
                onClick={() =>
                  run(() => mergeLeadsAction(d.id, leadId), {
                    onSuccess: () => {
                      router.push(`/leads/${d.id}`);
                      router.refresh();
                    },
                  })
                }
              >
                Merge into this lead
              </Button>
            ) : null}
          </li>
        ))}
        {contacts.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2">
            <Link href={`/contacts/${d.id}`} className="font-medium underline-offset-2 hover:underline">
              Contact: {d.name}
            </Link>
            <span className="text-xs text-muted-foreground">{[d.email, d.phone].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
      {flagged && canMerge ? (
        <Button size="xs" variant="ghost" className="mt-2" disabled={pending} onClick={() => run(() => dismissDuplicateAction(leadId), { onSuccess: () => router.refresh() })}>
          Not a duplicate
        </Button>
      ) : null}
    </div>
  );
}

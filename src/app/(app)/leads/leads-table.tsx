"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyIcon, UserPlusIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { BulkBar, SortableHead } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { ScoreBadge, StageBadge, TagChips, LeadStatusBadge } from "@/components/crm/badges";
import { OwnerCell } from "@/components/crm/user-avatar";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { bulkLeadAction } from "@/server/actions/lead.actions";
import { RelativeTime } from "@/components/shared/relative-time";

export interface LeadRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  city: string | null;
  score: number;
  status: string;
  stage: { id: string; name: string; color: string };
  source: string | null;
  owner: string | null;
  tags: { id: string; name: string; color: string }[];
  isDuplicate: boolean;
  createdAt: string;
  lastActivityAt: string | null;
}

export function LeadsTable({
  rows,
  stages,
  tags,
  users,
  permissions,
  filtered,
}: {
  rows: LeadRow[];
  stages: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  users: { id: string; name: string }[];
  permissions: { update: boolean; assign: boolean; remove: boolean; create: boolean };
  filtered: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { pending, run } = useServerAction();
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const canBulk = permissions.update || permissions.assign || permissions.remove;

  function bulk(action: string, value?: string | null) {
    run(() => bulkLeadAction({ ids: [...selected], action, value }), {
      success: (r) => `${r.affected} lead(s) updated.`,
      onSuccess: () => {
        setSelected(new Set());
        router.refresh();
      },
    });
  }

  if (!rows.length) {
    return (
      <div className="py-6">
        <EmptyState
          icon={UserPlusIcon}
          title={filtered ? "No leads match these filters" : "No leads yet"}
          description={
            filtered
              ? "Try removing a filter or searching for something else."
              : "Create a lead, import a CSV, or publish a lead capture form to start filling your pipeline."
          }
          action={
            !filtered && permissions.create ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/forms">Set up a lead capture form</Link>
              </Button>
            ) : null
          }
        />
      </div>
    );
  }

  return (
    <>
      <div className="-mx-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
        <Table>
          <TableHeader>
            <TableRow>
              {canBulk ? (
                <TableHead className="w-8 pl-4">
                  <Checkbox
                    aria-label="Select all leads on this page"
                    checked={allSelected ? true : selected.size ? "indeterminate" : false}
                    onCheckedChange={(v) => setSelected(v ? new Set(rows.map((r) => r.id)) : new Set())}
                  />
                </TableHead>
              ) : null}
              <SortableHead field="firstName" defaultDir="asc" className={canBulk ? "" : "pl-4"}>
                Name
              </SortableHead>
              <TableHead>Company</TableHead>
              <TableHead>Stage</TableHead>
              <SortableHead field="score">Score</SortableHead>
              <TableHead>Source</TableHead>
              <TableHead>Owner</TableHead>
              <TableHead>Tags</TableHead>
              <SortableHead field="lastActivityAt">Last activity</SortableHead>
              <SortableHead field="createdAt" className="pr-4">
                Created
              </SortableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} data-state={selected.has(r.id) ? "selected" : undefined}>
                {canBulk ? (
                  <TableCell className="pl-4">
                    <Checkbox
                      aria-label={`Select ${r.name}`}
                      checked={selected.has(r.id)}
                      onCheckedChange={(v) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (v) next.add(r.id);
                          else next.delete(r.id);
                          return next;
                        })
                      }
                    />
                  </TableCell>
                ) : null}
                <TableCell className={canBulk ? "max-w-64" : "max-w-64 pl-4"}>
                  <Link href={`/leads/${r.id}`} className="group block min-w-0">
                    <span className="flex items-center gap-1.5 font-medium group-hover:underline">
                      <span className="truncate">{r.name}</span>
                      {r.isDuplicate ? (
                        <CopyIcon className="size-3 shrink-0 text-warning" aria-label="Possible duplicate" />
                      ) : null}
                      <LeadStatusBadge status={r.status} />
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{r.email ?? r.phone ?? "No contact details"}</span>
                  </Link>
                </TableCell>
                <TableCell className="max-w-48 truncate text-sm">
                  {r.companyName ?? <span className="text-muted-foreground">—</span>}
                  {r.city ? <span className="block text-xs text-muted-foreground">{r.city}</span> : null}
                </TableCell>
                <TableCell>
                  <StageBadge name={r.stage.name} color={r.stage.color} />
                </TableCell>
                <TableCell>
                  <ScoreBadge score={r.score} />
                </TableCell>
                <TableCell className="text-sm">{r.source ?? <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell>
                  <OwnerCell name={r.owner} />
                </TableCell>
                <TableCell>
                  <TagChips tags={r.tags} max={2} />
                </TableCell>
                <TableCell className="text-sm whitespace-nowrap text-muted-foreground">{r.lastActivityAt ? <RelativeTime date={r.lastActivityAt} /> : "—"}</TableCell>
                <TableCell className="pr-4 text-sm whitespace-nowrap text-muted-foreground"><RelativeTime date={r.createdAt} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
        {permissions.update ? (
          <NativeSelect aria-label="Move to stage" className="w-36" value="" disabled={pending} onChange={(e) => e.target.value && bulk("stage", e.target.value)}>
            <option value="">Move to stage…</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        {permissions.assign ? (
          <NativeSelect aria-label="Assign to" className="w-40" value="" disabled={pending} onChange={(e) => e.target.value && bulk("assign", e.target.value === "none" ? null : e.target.value)}>
            <option value="">Assign to…</option>
            <option value="auto">Auto-assign (rules)</option>
            <option value="none">Unassign</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        {permissions.update ? (
          <NativeSelect aria-label="Add tag" className="w-32" value="" disabled={pending} onChange={(e) => e.target.value && bulk("addTag", e.target.value)}>
            <option value="">Add tag…</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        {permissions.remove ? (
          <>
            <Button variant="outline" size="sm" disabled={pending} onClick={() => bulk("archive")}>
              Archive
            </Button>
            <ConfirmButton
              variant="destructive"
              size="sm"
              disabled={pending}
              title={`Delete ${selected.size} lead(s)?`}
              description="This permanently deletes the leads with their notes, files and history. Archive instead if you may need them later."
              confirmLabel="Delete permanently"
              destructive
              onConfirm={() => bulk("delete")}
            >
              Delete
            </ConfirmButton>
          </>
        ) : null}
      </BulkBar>
    </>
  );
}

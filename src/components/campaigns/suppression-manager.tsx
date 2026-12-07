"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon, ShieldBanIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { FieldErrorText } from "@/components/shared/form-message";
import { RelativeTime } from "@/components/shared/relative-time";
import { EmptyState } from "@/components/data/empty-state";
import { ClearFilters, FilterSelect, Pagination, SearchInput } from "@/components/data/list-controls";
import { useServerAction } from "@/hooks/use-server-action";
import { addSuppressionAction, removeSuppressionAction } from "@/server/actions/campaign.actions";
import { ChannelIcon, SuppressionReasonBadge } from "@/components/campaigns/campaign-ui";
import { CHANNEL_LABEL, SUPPRESSION_REASON_LABEL, type CampaignChannel } from "@/components/campaigns/campaign-logic";
import { formatNumber } from "@/lib/format";

export interface SuppressionRow {
  id: string;
  channel: CampaignChannel;
  value: string;
  reason: string;
  note: string | null;
  createdAt: string;
}

const REASONS = ["MANUAL", "UNSUBSCRIBED", "COMPLAINED", "BOUNCED", "INVALID"] as const;

function AddDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [channel, setChannel] = useState<CampaignChannel>("EMAIL");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState<(typeof REASONS)[number]>("MANUAL");
  const [note, setNote] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add to the suppression list</DialogTitle>
          <DialogDescription>
            The address stops receiving campaign and automated marketing messages on this channel. Marketing consent on matching contacts and leads is withdrawn and their active campaign enrolments end.
          </DialogDescription>
        </DialogHeader>
        <form
          id="suppression-form"
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => addSuppressionAction({ channel, value, reason, note }), {
              success: (r) => {
                const parts = [r.effects.contacts ? `consent withdrawn on ${r.effects.contacts} contact${r.effects.contacts === 1 ? "" : "s"}` : null, r.effects.leads ? `${r.effects.leads} lead${r.effects.leads === 1 ? "" : "s"}` : null, r.effects.enrolments ? `${r.effects.enrolments} active campaign enrolment${r.effects.enrolments === 1 ? "" : "s"} stopped` : null].filter(Boolean);
                return `Added to the suppression list${parts.length ? ` – ${parts.join(", ")}` : ""}.`;
              },
              onSuccess: () => {
                onOpenChange(false);
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
            <div className="grid gap-1.5">
              <Label htmlFor="sup-channel">Channel</Label>
              <NativeSelect id="sup-channel" value={channel} onChange={(e) => setChannel(e.target.value as CampaignChannel)}>
                <option value="EMAIL">Email</option>
                <option value="WHATSAPP">WhatsApp</option>
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sup-value">{channel === "EMAIL" ? "Email address" : "Mobile number"}</Label>
              <Input
                id="sup-value"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                type={channel === "EMAIL" ? "email" : "tel"}
                inputMode={channel === "EMAIL" ? "email" : "tel"}
                autoComplete="off"
                placeholder={channel === "EMAIL" ? "name@example.com" : "+91 98765 43210"}
                aria-invalid={Boolean(fieldErrors.value)}
                required
              />
              <FieldErrorText errors={fieldErrors.value} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sup-reason">Reason</Label>
            <NativeSelect id="sup-reason" value={reason} onChange={(e) => setReason(e.target.value as (typeof REASONS)[number])}>
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {SUPPRESSION_REASON_LABEL[r]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sup-note">Note (optional)</Label>
            <Textarea id="sup-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Asked on a call on 7 Dec not to receive offers" />
          </div>
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="suppression-form" disabled={pending || !value.trim()}>
            {pending ? <Spinner /> : null}
            Add to list
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoveButton({ row, onDone }: { row: SuppressionRow; onDone: () => void }) {
  const { pending, run } = useServerAction();
  const [open, setOpen] = useState(false);
  const [ack, setAck] = useState(false);
  const optOut = row.reason === "UNSUBSCRIBED" || row.reason === "COMPLAINED";
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setAck(false);
      }}
    >
      <Button size="xs" variant="ghost" className="text-destructive" disabled={pending} onClick={() => setOpen(true)} aria-label={`Remove ${row.value} from the suppression list`}>
        {pending ? <Spinner /> : <Trash2Icon />} Remove
      </Button>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {row.value} from the suppression list?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2 text-sm text-muted-foreground">
              {optOut ? (
                <p className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-foreground">
                  <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
                  <span>
                    {row.reason === "UNSUBSCRIBED" ? "This person unsubscribed." : "This person reported your messages as spam."} You may only message them again after they have given their consent again – for example by opting in on a form.
                  </span>
                </p>
              ) : null}
              <p>Removing the entry does not turn consent back on: marketing messages still need consent recorded on the contact or lead. The change is recorded in the audit log.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {optOut ? (
          <label className="flex items-start gap-2 text-sm" htmlFor={`ack-${row.id}`}>
            <Checkbox id={`ack-${row.id}`} checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" />
            I confirm that consent has been obtained again from this person.
          </label>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep entry</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={optOut && !ack}
            onClick={() => {
              run(() => removeSuppressionAction(row.id, ack), { onSuccess: onDone });
            }}
          >
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function SuppressionManager({
  rows,
  total,
  page,
  pageSize,
  summary,
  canManage,
  filtered,
}: {
  rows: SuppressionRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: { channel: CampaignChannel; reason: string; count: number }[];
  canManage: boolean;
  filtered: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const byChannel = (c: CampaignChannel) => summary.filter((s) => s.channel === c).reduce((n, s) => n + s.count, 0);
  const optOuts = summary.filter((s) => s.reason === "UNSUBSCRIBED" || s.reason === "COMPLAINED").reduce((n, s) => n + s.count, 0);

  return (
    <div className="grid grid-cols-1 gap-4">
      <p className="text-sm text-muted-foreground">
        Addresses here never receive campaign or automated marketing messages on that channel, whatever consent is recorded. Unsubscribe links, WhatsApp STOP replies, bounces and spam complaints add entries automatically.
      </p>
      <dl className="grid grid-cols-3 gap-2 sm:max-w-lg">
        {[
          { label: "Email", value: byChannel("EMAIL") },
          { label: "WhatsApp", value: byChannel("WHATSAPP") },
          { label: "Opt-outs", value: optOuts },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border bg-card px-3 py-2">
            <dt className="text-xs text-muted-foreground">{s.label}</dt>
            <dd className="text-lg font-semibold">{formatNumber(s.value)}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput placeholder="Search address or note…" />
        <FilterSelect param="channel" label="Channel" allLabel="All channels" options={[{ value: "EMAIL", label: "Email" }, { value: "WHATSAPP", label: "WhatsApp" }]} />
        <FilterSelect param="reason" label="Reason" allLabel="All reasons" options={REASONS.map((r) => ({ value: r, label: SUPPRESSION_REASON_LABEL[r]! }))} />
        <ClearFilters keys={["q", "channel", "reason"]} />
        {canManage ? (
          <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
            <PlusIcon /> Add address
          </Button>
        ) : null}
      </div>
      {rows.length ? (
        <>
          <ul className="grid grid-cols-1 gap-2 sm:hidden" aria-label="Suppressed addresses">
            {rows.map((r) => (
              <li key={r.id} className="grid gap-1 rounded-lg border bg-card p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ChannelIcon channel={r.channel} className="size-3.5" />
                    <span className="truncate font-mono text-xs">{r.value}</span>
                  </span>
                  <SuppressionReasonBadge reason={r.reason} />
                </div>
                {r.note ? <p className="text-xs text-muted-foreground">{r.note}</p> : null}
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    Added <RelativeTime date={r.createdAt} />
                  </span>
                  {canManage ? <RemoveButton row={r} onDone={() => router.refresh()} /> : null}
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-lg border sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Address</TableHead>
                  <TableHead>Channel</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Note</TableHead>
                  <TableHead>Added</TableHead>
                  {canManage ? (
                    <TableHead className="pr-4">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="pl-4 font-mono text-xs">{r.value}</TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 text-sm">
                        <ChannelIcon channel={r.channel} className="size-3.5" />
                        {CHANNEL_LABEL[r.channel]}
                      </span>
                    </TableCell>
                    <TableCell>
                      <SuppressionReasonBadge reason={r.reason} />
                    </TableCell>
                    <TableCell className="max-w-72 text-xs text-muted-foreground">
                      <span className="line-clamp-2" title={r.note ?? undefined}>
                        {r.note ?? "—"}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                      <RelativeTime date={r.createdAt} />
                    </TableCell>
                    {canManage ? (
                      <TableCell className="pr-4 text-right">
                        <RemoveButton row={r} onDone={() => router.refresh()} />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      ) : (
        <EmptyState
          icon={ShieldBanIcon}
          title={filtered ? "No entries match" : "The suppression list is empty"}
          description={filtered ? "Try another search or filter." : "Unsubscribes, STOP replies, bounces and complaints will appear here automatically. You can also add addresses manually."}
        />
      )}
      {total > rows.length || page > 1 ? <Pagination page={page} pageSize={pageSize} total={total} /> : null}
      {adding ? <AddDialog open onOpenChange={(o) => !o && setAdding(false)} /> : null}
    </div>
  );
}

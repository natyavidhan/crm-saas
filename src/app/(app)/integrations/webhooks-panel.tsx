"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon, RotateCcwIcon, SendIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText } from "@/components/shared/form-message";
import { SectionCard } from "@/components/shared/section-card";
import { CopyButton } from "@/components/forms/copy-button";
import { useServerAction } from "@/hooks/use-server-action";
import {
  createIncomingWebhookAction,
  deleteIncomingWebhookAction,
  deleteOutgoingWebhookAction,
  retryWebhookDeliveryAction,
  rotateOutgoingSecretAction,
  saveOutgoingWebhookAction,
  sendTestWebhookAction,
} from "@/server/actions/integration.actions";
import { formatDateTime } from "@/lib/format";
import { RelativeTime } from "@/components/shared/relative-time";

export interface OutgoingRow {
  id: string;
  name: string;
  url: string;
  events: string[];
  isActive: boolean;
  failureCount: number;
  lastDeliveryAt: string | null;
}
export interface DeliveryRow {
  id: string;
  webhookName: string | null;
  url: string;
  event: string;
  status: string;
  responseStatus: number | null;
  attempts: number;
  error: string | null;
  createdAt: string;
  durationMs: number | null;
}
export interface IncomingRow {
  id: string;
  name: string;
  url: string;
  signed: boolean;
  isActive: boolean;
  receivedCount: number;
  lastReceivedAt: string | null;
}

function SecretOnce({ secret, onClose, title }: { secret: string | null; onClose: () => void; title: string }) {
  return (
    <Dialog open={Boolean(secret)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Copy it now – it is stored encrypted and won’t be shown again.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly value={secret ?? ""} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton value={secret ?? ""} />
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OutgoingDialog({ events, hook, open, onOpenChange, onSecret }: { events: string[]; hook: OutgoingRow | null; open: boolean; onOpenChange: (o: boolean) => void; onSecret: (s: string) => void }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [selected, setSelected] = useState<string[]>(hook?.events ?? []);
  const [active, setActive] = useState(hook?.isActive ?? true);
  const all = selected.includes("*");
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    run(() => saveOutgoingWebhookAction(hook?.id ?? null, { name: fd.get("name"), url: fd.get("url"), events: selected, isActive: active }), {
      onSuccess: (r) => {
        onOpenChange(false);
        if (r.secret) onSecret(r.secret);
        else toast.success("Webhook saved.");
        router.refresh();
      },
    });
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{hook ? "Edit webhook" : "New outgoing webhook"}</DialogTitle>
          <DialogDescription>Events are POSTed as JSON and signed with HMAC-SHA256. Private network addresses are refused.</DialogDescription>
        </DialogHeader>
        <form id="outgoing-form" onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="wh-name">Name</Label>
            <Input id="wh-name" name="name" defaultValue={hook?.name} required />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="wh-url">Endpoint URL</Label>
            <Input id="wh-url" name="url" type="url" defaultValue={hook?.url} placeholder="https://example.com/crm-webhook" required />
            <FieldErrorText errors={fieldErrors.url} />
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Events</legend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={all} onCheckedChange={(c) => setSelected(c ? ["*"] : [])} /> All events
            </label>
            {!all ? (
              <div className="grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
                {events.map((ev) => (
                  <label key={ev} className="flex items-center gap-2 font-mono text-xs">
                    <Checkbox checked={selected.includes(ev)} onCheckedChange={(c) => setSelected((s) => (c ? [...s, ev] : s.filter((x) => x !== ev)))} />
                    {ev}
                  </label>
                ))}
              </div>
            ) : null}
            <FieldErrorText errors={fieldErrors.events} />
          </fieldset>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={active} onCheckedChange={setActive} /> Active
          </label>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="outgoing-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WebhooksPanel({ outgoing, deliveries, incoming, events }: { outgoing: OutgoingRow[]; deliveries: DeliveryRow[]; incoming: IncomingRow[]; events: string[] }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [editing, setEditing] = useState<OutgoingRow | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [incomingSecret, setIncomingSecret] = useState<string | null>(null);
  const [newIncoming, setNewIncoming] = useState({ name: "", signed: true });

  return (
    <div className="grid grid-cols-1 gap-6">
      <SectionCard
        title="Outgoing webhooks"
        description="Notify external systems when things happen in the CRM. Failed deliveries are retried with exponential backoff (up to 8 attempts)."
        actions={
          <Button
            size="sm"
            onClick={() => {
              setEditing(null);
              setDialogOpen(true);
            }}
          >
            <PlusIcon /> Add webhook
          </Button>
        }
      >
        {outgoing.length ? (
          <ul className="divide-y rounded-md border">
            {outgoing.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {h.name}
                    {h.isActive ? <Badge variant="outline">active</Badge> : <Badge variant="secondary">paused</Badge>}
                    {h.failureCount ? <Badge variant="outline" className="border-destructive/40 text-destructive">{h.failureCount} recent failures</Badge> : null}
                  </p>
                  <p className="truncate font-mono text-xs text-muted-foreground">{h.url}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {h.events.includes("*") ? "All events" : h.events.join(", ")}
                    {h.lastDeliveryAt ? <> · last delivered <RelativeTime date={h.lastDeliveryAt} /></> : null}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      run(() => sendTestWebhookAction(h.id), {
                        onSuccess: (r) => {
                          if (r.status === "SUCCESS") toast.success(`Test delivered (HTTP ${r.responseStatus}).`);
                          else toast.error(`Test failed: ${r.error ?? `HTTP ${r.responseStatus}`}`);
                          router.refresh();
                        },
                      })
                    }
                  >
                    <SendIcon /> Send test
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setEditing(h);
                      setDialogOpen(true);
                    }}
                  >
                    Edit
                  </Button>
                  <ConfirmButton
                    size="xs"
                    variant="outline"
                    title="Rotate signing secret?"
                    description="The receiver must be updated with the new secret; deliveries signed with the new secret start immediately."
                    confirmLabel="Rotate"
                    onConfirm={() => run(() => rotateOutgoingSecretAction(h.id), { onSuccess: (r) => setSecret(r.secret) })}
                  >
                    Rotate secret
                  </ConfirmButton>
                  <ConfirmButton
                    size="xs"
                    variant="ghost"
                    className="text-destructive"
                    title={`Delete “${h.name}”?`}
                    description="No further events will be sent to this endpoint. The delivery history is kept."
                    confirmLabel="Delete"
                    destructive
                    onConfirm={() => run(() => deleteOutgoingWebhookAction(h.id), { onSuccess: () => router.refresh() })}
                  >
                    Delete
                  </ConfirmButton>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No outgoing webhooks yet.</p>
        )}
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Verifying signatures</summary>
          <p className="mt-1">
            Each request carries <code>X-CRM-Event</code>, <code>X-CRM-Delivery</code>, <code>X-CRM-Timestamp</code> and <code>X-CRM-Signature: sha256=&lt;hex&gt;</code>, where the
            signature is HMAC-SHA256 of <code>{"`${timestamp}.${rawBody}`"}</code> using the endpoint’s secret. Reject requests whose timestamp is more than 5 minutes old and compare
            signatures in constant time.
          </p>
        </details>
      </SectionCard>

      <SectionCard title="Recent deliveries" description="The last 50 outgoing webhook deliveries.">
        {deliveries.length ? (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Event</TableHead>
                  <TableHead>Endpoint</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead className="sr-only">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deliveries.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="font-mono text-xs">{d.event}</TableCell>
                    <TableCell className="max-w-56 truncate text-xs" title={d.url}>
                      {d.webhookName ?? d.url}
                    </TableCell>
                    <TableCell className="text-xs">
                      <span className={d.status === "SUCCESS" ? "text-success" : d.status === "FAILED" ? "text-destructive" : "text-muted-foreground"}>{d.status.toLowerCase()}</span>
                      {d.responseStatus ? ` · HTTP ${d.responseStatus}` : ""}
                      {d.error && d.status !== "SUCCESS" ? <span className="block max-w-64 truncate text-muted-foreground" title={d.error}>{d.error}</span> : null}
                    </TableCell>
                    <TableCell className="text-xs tabular">{d.attempts}</TableCell>
                    <TableCell className="text-xs" title={formatDateTime(d.createdAt)}>
                      <RelativeTime date={d.createdAt} />
                    </TableCell>
                    <TableCell className="text-right">
                      {d.status === "FAILED" ? (
                        <Button size="xs" variant="outline" disabled={pending} onClick={() => run(() => retryWebhookDeliveryAction(d.id), { onSuccess: () => router.refresh() })}>
                          <RotateCcwIcon /> Retry
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No deliveries yet.</p>
        )}
      </SectionCard>

      <SectionCard title="Incoming webhooks" description="Give external systems a URL to start automations (use the “Incoming webhook” trigger in a workflow).">
        <form
          className="mb-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => createIncomingWebhookAction(newIncoming.name, newIncoming.signed), {
              onSuccess: (r) => {
                setNewIncoming({ name: "", signed: true });
                if (r.secret) setIncomingSecret(r.secret);
                else toast.success("Incoming webhook created.");
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="in-name">Name</Label>
            <Input id="in-name" value={newIncoming.name} onChange={(e) => setNewIncoming((s) => ({ ...s, name: e.target.value }))} placeholder="e.g. Website chat" className="w-56" />
          </div>
          <label className="flex h-9 items-center gap-2 text-sm">
            <Checkbox checked={newIncoming.signed} onCheckedChange={(c) => setNewIncoming((s) => ({ ...s, signed: Boolean(c) }))} /> Require signature
          </label>
          <Button type="submit" size="sm" disabled={pending || newIncoming.name.trim().length < 2}>
            <PlusIcon /> Create
          </Button>
        </form>
        {incoming.length ? (
          <ul className="divide-y rounded-md border">
            {incoming.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {w.name} {w.signed ? <Badge variant="outline">signed</Badge> : <Badge variant="secondary">unsigned</Badge>}
                  </p>
                  <p className="truncate font-mono text-xs text-muted-foreground">{w.url}</p>
                  <p className="text-xs text-muted-foreground">
                    {w.receivedCount} received{w.lastReceivedAt ? <> · last <RelativeTime date={w.lastReceivedAt} /></> : null}
                  </p>
                </div>
                <CopyButton value={w.url} size="xs" label="Copy URL" />
                <ConfirmButton
                  size="xs"
                  variant="ghost"
                  className="text-destructive"
                  title={`Delete “${w.name}”?`}
                  description="Requests to this URL will be rejected. Workflows using it stop receiving events."
                  confirmLabel="Delete"
                  destructive
                  onConfirm={() => run(() => deleteIncomingWebhookAction(w.id), { onSuccess: () => router.refresh() })}
                >
                  Delete
                </ConfirmButton>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No incoming webhooks yet.</p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Signed webhooks require <code>X-Signature-256: sha256=&lt;hex HMAC-SHA256 of the raw body&gt;</code>. Unsigned URLs rely on the secrecy of the URL token alone.
        </p>
      </SectionCard>

      {dialogOpen ? <OutgoingDialog key={editing?.id ?? "new"} events={events} hook={editing} open={dialogOpen} onOpenChange={setDialogOpen} onSecret={setSecret} /> : null}
      <SecretOnce secret={secret} onClose={() => setSecret(null)} title="Webhook signing secret" />
      <SecretOnce secret={incomingSecret} onClose={() => setIncomingSecret(null)} title="Incoming webhook secret" />
    </div>
  );
}

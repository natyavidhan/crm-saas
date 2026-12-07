"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SearchIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText, FormMessage } from "@/components/shared/form-message";
import { SectionCard } from "@/components/shared/section-card";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteOrganizationAction, eraseDataSubjectAction, findDataSubjectAction } from "@/server/actions/data.actions";
import { formatDate } from "@/lib/format";

type Found = Awaited<ReturnType<typeof findDataSubjectAction>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never;

export function ErasurePanel() {
  const { pending, run, fieldErrors } = useServerAction();
  const [identifier, setIdentifier] = useState("");
  const [found, setFound] = useState<{ query: string; data: Found } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const total = found ? found.data.leads.length + found.data.contacts.length : 0;
  return (
    <SectionCard title="Erase a person’s data" description="Handle deletion requests (right to erasure). Find every lead and contact for an email address or phone number, then erase them.">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setDone(null);
          run(() => findDataSubjectAction(identifier), { onSuccess: (d) => setFound({ query: identifier, data: d }) });
        }}
      >
        <div className="grid min-w-64 flex-1 gap-1.5">
          <Label htmlFor="erase-id">Email or phone</Label>
          <Input id="erase-id" value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder="person@example.com or +91 98…" />
          <FieldErrorText errors={fieldErrors.identifier} />
        </div>
        <Button type="submit" variant="outline" disabled={pending || identifier.trim().length < 5}>
          {pending ? <Spinner /> : <SearchIcon />}
          Find records
        </Button>
      </form>
      {done ? (
        <FormMessage type="success" className="mt-3">
          {done}
        </FormMessage>
      ) : null}
      {found ? (
        <div className="mt-4 grid gap-3 text-sm">
          {total === 0 ? (
            <p className="text-muted-foreground">No leads or contacts match “{found.query}”.</p>
          ) : (
            <>
              <ul className="divide-y rounded-md border">
                {[...found.data.leads.map((l) => ({ ...l, kind: "Lead" })), ...found.data.contacts.map((c) => ({ ...c, kind: "Contact" }))].map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span>
                      <span className="font-medium">{r.name}</span> <span className="text-xs text-muted-foreground">· {r.kind} · {r.status.toLowerCase()} · created {formatDate(r.createdAt)}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">{[r.email, r.phone].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
              </ul>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                <li>Erases these records with their timeline, notes, attachments, tasks that only concern them, {found.data.conversations} conversation(s) with their messages, campaign enrolments and form submissions.</li>
                <li>Deals, and tasks linked to a deal or company, are business records: they are kept and unlinked from the person.</li>
                <li>Opt-out and bounce entries on the suppression list are kept so the person is not contacted again.</li>
                {found.data.retainedInvoices ? <li>{found.data.retainedInvoices} issued invoice(s) are retained for tax-law compliance with their billing details; they are unlinked from the deleted contact.</li> : null}
              </ul>
              <div>
                <ConfirmButton
                  variant="destructive"
                  size="sm"
                  disabled={pending}
                  title={`Erase ${total} record(s) permanently?`}
                  description="This cannot be undone. The audit log records that an erasure happened, without the person’s details."
                  confirmLabel="Erase permanently"
                  destructive
                  onConfirm={() =>
                    run(() => eraseDataSubjectAction(found.query), {
                      onSuccess: (r) => {
                        setFound(null);
                        setIdentifier("");
                        setDone(`Erased ${r.leads} lead(s), ${r.contacts} contact(s), ${r.conversations} conversation(s), ${r.formSubmissions} form submission(s) and ${r.files} file(s).`);
                        toast.success("Personal data erased.");
                      },
                    })
                  }
                >
                  <Trash2Icon /> Erase {total} record(s)
                </ConfirmButton>
              </div>
            </>
          )}
        </div>
      ) : null}
    </SectionCard>
  );
}

export function DeleteOrganizationPanel({ organizationName }: { organizationName: string }) {
  const router = useRouter();
  const { pending, run, fieldErrors } = useServerAction();
  const [open, setOpen] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [password, setPassword] = useState("");
  return (
    <SectionCard title="Delete organisation" description="Permanently delete this organisation, its members’ access and all of its data." className="border-destructive/40">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="destructive" size="sm">
            Delete organisation…
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {organizationName} permanently?</DialogTitle>
            <DialogDescription>Every lead, contact, deal, message, document, automation and setting is deleted immediately. Download an export first if you may need the data. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <form
            id="delete-org"
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => deleteOrganizationAction({ confirmName, password }), {
                onSuccess: () => {
                  toast.success("Organisation deleted.");
                  router.replace("/login");
                },
              });
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="del-name">
                Type <span className="font-semibold">{organizationName}</span> to confirm
              </Label>
              <Input id="del-name" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoComplete="off" />
              <FieldErrorText errors={fieldErrors.confirmName} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="del-password">Your password</Label>
              <Input id="del-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              <FieldErrorText errors={fieldErrors.password} />
            </div>
          </form>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="delete-org" variant="destructive" disabled={pending || confirmName !== organizationName || !password}>
              {pending ? <Spinner /> : null}
              Delete permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

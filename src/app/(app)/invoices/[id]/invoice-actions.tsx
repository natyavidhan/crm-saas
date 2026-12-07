"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BanIcon, CopyIcon, DownloadIcon, MoreHorizontalIcon, PencilIcon, StampIcon, TrashIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteInvoiceAction, duplicateInvoiceAction, issueInvoiceAction, voidInvoiceAction } from "@/server/actions/invoice.actions";

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "";
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function InvoiceActions({
  id,
  number,
  status,
  issueDate,
  dueDate,
  dueDays,
  fiscalYearHint,
  complianceIssues,
  hasPayments,
  canManage,
}: {
  id: string;
  number: string | null;
  status: string;
  issueDate: string;
  dueDate: string | null;
  dueDays: number;
  fiscalYearHint: string;
  complianceIssues: string[];
  hasPayments: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const { pending, run, fieldErrors, setFieldErrors } = useServerAction();
  const [issueOpen, setIssueOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [dates, setDates] = useState({ issueDate, dueDate: dueDate ?? addDays(issueDate, dueDays), dueTouched: Boolean(dueDate) });
  const [reason, setReason] = useState("");
  const isDraft = status === "DRAFT";
  const canVoid = canManage && (status === "ISSUED" || status === "PARTIALLY_PAID" || status === "PAID");

  return (
    <>
      {pending ? <Spinner className="size-4" aria-label="Working" /> : null}
      {canManage && isDraft ? (
        <>
          <Button asChild size="sm" variant="outline">
            <Link href={`/invoices/${id}/edit`}>
              <PencilIcon />
              Edit draft
            </Link>
          </Button>
          <Button
            size="sm"
            disabled={pending}
            onClick={() => {
              setFieldErrors({});
              setDates({ issueDate, dueDate: dueDate ?? addDays(issueDate, dueDays), dueTouched: Boolean(dueDate) });
              setIssueOpen(true);
            }}
          >
            <StampIcon />
            Issue invoice
          </Button>
        </>
      ) : null}
      <Button asChild size="sm" variant="outline">
        <a href={`/api/invoices/${id}/pdf`} download>
          <DownloadIcon />
          PDF
        </a>
      </Button>
      {canManage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label="More actions">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() =>
                run(() => duplicateInvoiceAction(id), {
                  onSuccess: (data) => {
                    router.push(`/invoices/${data.id}`);
                    router.refresh();
                  },
                })
              }
            >
              <CopyIcon />
              Duplicate as new draft
            </DropdownMenuItem>
            {canVoid ? (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  if (hasPayments) {
                    toast.error("Delete the recorded payments before voiding this invoice.");
                    return;
                  }
                  setReason("");
                  setVoidOpen(true);
                }}
              >
                <BanIcon />
                Void invoice
              </DropdownMenuItem>
            ) : null}
            {isDraft ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                <TrashIcon />
                Delete draft
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Issue this invoice?</DialogTitle>
            <DialogDescription>
              The next invoice number for financial year {fiscalYearHint} is assigned and the supplier details are frozen on the invoice. Issued invoices cannot be edited – only voided.
            </DialogDescription>
          </DialogHeader>
          <form
            id="issue-form"
            className="grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              run(() => issueInvoiceAction(id, { issueDate: dates.issueDate, dueDate: dates.dueDate || null }), {
                success: (data) => (data.isTaxInvoice ? `Tax invoice ${data.number} issued.` : `Invoice ${data.number} issued (GST details missing – not a tax invoice).`),
                onSuccess: () => {
                  setIssueOpen(false);
                  router.refresh();
                },
              });
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="issue-date">Invoice date</Label>
                <Input
                  id="issue-date"
                  type="date"
                  value={dates.issueDate}
                  onChange={(e) => {
                    const v = e.target.value;
                    setDates((d) => ({ ...d, issueDate: v, dueDate: d.dueTouched ? d.dueDate : addDays(v, dueDays) }));
                  }}
                  aria-invalid={Boolean(fieldErrors.issueDate)}
                />
                <FieldErrorText errors={fieldErrors.issueDate} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="issue-due">Due date</Label>
                <Input id="issue-due" type="date" min={dates.issueDate} value={dates.dueDate} onChange={(e) => setDates((d) => ({ ...d, dueDate: e.target.value, dueTouched: true }))} aria-invalid={Boolean(fieldErrors.dueDate)} />
                <FieldErrorText errors={fieldErrors.dueDate} />
              </div>
            </div>
            {complianceIssues.length ? (
              <div role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
                <p className="flex items-center gap-1.5 font-medium">
                  <TriangleAlertIcon className="size-4 text-warning" />
                  {complianceIssues.length} GST detail{complianceIssues.length === 1 ? " is" : "s are"} missing
                </p>
                <p className="mt-1 text-muted-foreground">It will be issued as a plain “Invoice”, not a “Tax Invoice”. Fix these first if you need a tax invoice:</p>
                <ul className="mt-1 list-disc pl-5">
                  {complianceIssues.slice(0, 6).map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                  {complianceIssues.length > 6 ? <li>…and {complianceIssues.length - 6} more</li> : null}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-success">Required GST fields present.</p>
            )}
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="issue-form" disabled={pending}>
              {pending ? <Spinner /> : null}
              {complianceIssues.length ? "Issue as plain invoice" : "Issue invoice"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={voidOpen} onOpenChange={setVoidOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Void invoice {number}?</DialogTitle>
            <DialogDescription>The invoice keeps its number (numbers are never reused) but is no longer payable. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <form
            id="void-form"
            className="grid gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => voidInvoiceAction(id, { reason: reason || null }), {
                onSuccess: () => {
                  setVoidOpen(false);
                  router.refresh();
                },
              });
            }}
          >
            <Label htmlFor="void-reason">Reason (recorded in the audit log)</Label>
            <Textarea id="void-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Billed to the wrong entity" />
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoidOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="void-form" variant="destructive" disabled={pending}>
              {pending ? <Spinner /> : null}
              Void invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
            <AlertDialogDescription>Drafts have no invoice number, so nothing is skipped. A quotation it was created from becomes available for conversion again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleteOpen(false);
                run(() => deleteInvoiceAction(id), {
                  onSuccess: () => {
                    router.push("/invoices");
                    router.refresh();
                  },
                });
              }}
            >
              Delete draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckIcon, DownloadIcon, FileOutputIcon, MoreHorizontalIcon, PencilIcon, SendIcon, TrashIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { ConfirmButton } from "@/components/shared/confirm-button";
import { Spinner } from "@/components/ui/spinner";
import { useServerAction } from "@/hooks/use-server-action";
import {
  acceptQuotationAction,
  convertQuotationAction,
  deleteQuotationAction,
  markQuotationSentAction,
  rejectQuotationAction,
} from "@/server/actions/quotation.actions";

export function QuotationActions({
  id,
  number,
  status,
  expired,
  canManage,
  canConvert,
}: {
  id: string;
  number: string;
  status: string;
  expired: boolean;
  canManage: boolean;
  canConvert: boolean;
}) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  const [confirm, setConfirm] = useState<"reject" | "delete" | null>(null);
  const open = status === "DRAFT" || status === "SENT";
  const refresh = () => router.refresh();
  const showConvert = canConvert && (status === "ACCEPTED" || (status === "SENT" && !expired));
  const showMenu = canManage && status !== "CONVERTED";

  return (
    <>
      {pending ? <Spinner className="size-4" aria-label="Working" /> : null}
      {canManage && open ? (
        <Button asChild size="sm" variant="outline">
          <Link href={`/quotations/${id}/edit`}>
            <PencilIcon />
            Edit
          </Link>
        </Button>
      ) : null}
      {canManage && status === "DRAFT" && !expired ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => markQuotationSentAction(id), { onSuccess: refresh })}>
          <SendIcon />
          Mark as sent
        </Button>
      ) : null}
      {canManage && open && !expired ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => acceptQuotationAction(id), { onSuccess: refresh })}>
          <CheckIcon />
          Mark accepted
        </Button>
      ) : null}
      {showConvert ? (
        <ConfirmButton
          size="sm"
          disabled={pending}
          title={`Convert ${number} into an invoice?`}
          description={
            status === "SENT"
              ? "This marks the quotation as accepted and creates a draft invoice with the same customer and lines. Nothing is numbered until you issue the invoice."
              : "A draft invoice is created with the same customer and lines. Nothing is numbered until you issue the invoice."
          }
          confirmLabel="Create draft invoice"
          onConfirm={() =>
            run(() => convertQuotationAction(id), {
              onSuccess: (data) => {
                router.push(`/invoices/${data.invoiceId}`);
                router.refresh();
              },
            })
          }
        >
          <FileOutputIcon />
          Convert to invoice
        </ConfirmButton>
      ) : null}
      <Button asChild size="sm" variant="outline">
        <a href={`/api/quotations/${id}/pdf`} download>
          <DownloadIcon />
          PDF
        </a>
      </Button>
      {showMenu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label="More actions">
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {status === "DRAFT" || status === "SENT" || status === "ACCEPTED" ? (
              <DropdownMenuItem onSelect={() => setConfirm("reject")}>
                <XIcon />
                Mark rejected
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirm("delete")}>
              <TrashIcon />
              Delete quotation
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "delete" ? `Delete quotation ${number}?` : `Mark ${number} as rejected?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "delete"
                ? "The quotation and its lines are deleted permanently. Its number is not reused."
                : "Use this when the customer declined the quote. It can no longer be converted to an invoice."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm === "delete" ? "destructive" : "default"}
              onClick={() => {
                const action = confirm;
                setConfirm(null);
                if (action === "delete") {
                  run(() => deleteQuotationAction(id), {
                    onSuccess: () => {
                      router.push("/quotations");
                      router.refresh();
                    },
                  });
                } else if (action === "reject") {
                  run(() => rejectQuotationAction(id), { onSuccess: refresh });
                }
              }}
            >
              {confirm === "delete" ? "Delete" : "Mark rejected"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArchiveIcon, ArchiveRestoreIcon, MoreHorizontalIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
import { useServerAction } from "@/hooks/use-server-action";
import { archiveCompanyAction, archiveContactAction, deleteCompanyAction, deleteContactAction } from "@/server/actions/contact.actions";

/** Archive / restore / permanently delete menu for contacts and companies. */
export function RecordMenu({ kind, id, name, archived }: { kind: "contact" | "company"; id: string; name: string; archived: boolean }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const { pending, run } = useServerAction();
  const archive = kind === "contact" ? archiveContactAction : archiveCompanyAction;
  const remove = kind === "contact" ? deleteContactAction : deleteCompanyAction;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon-sm" aria-label="More actions">
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={pending} onSelect={() => run(() => archive(id, !archived), { onSuccess: () => router.refresh() })}>
            {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            {archived ? "Restore" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}>
            <TrashIcon />
            Delete permanently
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {kind === "contact"
                ? "This erases the contact with their conversations, messages, notes, files and campaign history (right-to-erasure). Deals and invoices are kept but unlinked."
                : "This deletes the company, its notes and files. Contacts, deals and invoices are kept but unlinked."}{" "}
              Type the name to confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name} aria-label="Type the name to confirm" />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={typed.trim() !== name.trim()}
              onClick={() =>
                run(() => remove(id), {
                  onSuccess: () => {
                    router.push(kind === "contact" ? "/contacts" : "/companies");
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
    </>
  );
}

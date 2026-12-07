"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyIcon, ExternalLinkIcon, FilesIcon, MoreHorizontalIcon, PencilIcon, PowerIcon, PowerOffIcon, TrashIcon } from "lucide-react";
import { toast } from "sonner";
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
import { useServerAction } from "@/hooks/use-server-action";
import { deleteFormAction, duplicateFormAction, setFormStatusAction } from "@/server/actions/form.actions";

/** Row / header menu: open, copy link, duplicate, (de)activate, delete with confirmation. */
export function FormActionsMenu({
  form,
  publicUrl,
  canManage,
  showEdit = true,
  afterDelete = "refresh",
  triggerVariant = "ghost",
}: {
  form: { id: string; name: string; status: string; submissionCount: number };
  publicUrl: string;
  canManage: boolean;
  showEdit?: boolean;
  afterDelete?: "refresh" | "list";
  triggerVariant?: "ghost" | "outline";
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { pending, run } = useServerAction();
  const active = form.status === "ACTIVE";

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      toast.success("Public link copied.");
    } catch {
      toast.error("Couldn't copy the link.");
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant={triggerVariant} size="icon-sm" aria-label={`Actions for ${form.name}`} disabled={pending}>
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {showEdit ? (
            <DropdownMenuItem asChild>
              <Link href={`/forms/${form.id}`}>
                <PencilIcon />
                {canManage ? "Edit" : "Open"}
              </Link>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem asChild>
            <a href={publicUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLinkIcon />
              Open public page
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={copyLink}>
            <CopyIcon />
            Copy public link
          </DropdownMenuItem>
          {canManage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() =>
                  run(() => duplicateFormAction(form.id), {
                    onSuccess: (res) => router.push(`/forms/${res.id}`),
                  })
                }
              >
                <FilesIcon />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => run(() => setFormStatusAction(form.id, active ? "INACTIVE" : "ACTIVE"), { onSuccess: () => router.refresh() })}>
                {active ? <PowerOffIcon /> : <PowerIcon />}
                {active ? "Deactivate" : "Activate"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
                <TrashIcon />
                Delete
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{form.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The form stops working immediately on every website it is embedded on, and its {form.submissionCount.toLocaleString("en-IN")} submission
              {form.submissionCount === 1 ? "" : "s"} are deleted. Leads created from it are kept. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                run(() => deleteFormAction(form.id), {
                  onSuccess: () => {
                    if (afterDelete === "list") router.push("/forms");
                    router.refresh();
                  },
                })
              }
            >
              Delete form
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyIcon, HistoryIcon, MoreHorizontalIcon, PauseIcon, PlayIcon, PlusIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { createWorkflowAction, deleteWorkflowAction, duplicateWorkflowAction, setWorkflowStatusAction } from "@/server/actions/workflow.actions";
import { cn } from "@/lib/utils";

export function NewWorkflowDialog({ templates }: { templates: { key: string; name: string; description: string }[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [template, setTemplate] = useState<string>("");
  const [name, setName] = useState("");
  const { pending, run } = useServerAction();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon />
          New workflow
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New workflow</DialogTitle>
          <DialogDescription>Start from a template or a blank canvas. Nothing runs until you publish and activate it.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Template">
            {[{ key: "", name: "Blank workflow", description: "Start with just a trigger." }, ...templates].map((t) => (
              <button
                key={t.key || "blank"}
                type="button"
                role="radio"
                aria-checked={template === t.key}
                onClick={() => {
                  setTemplate(t.key);
                  if (!name || templates.some((x) => x.name === name) || name === "Blank workflow") setName(t.key ? t.name : "");
                }}
                className={cn("rounded-lg border p-3 text-left transition-colors hover:bg-accent/50", template === t.key && "border-foreground/40 bg-accent")}
              >
                <p className="text-sm font-medium">{t.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p>
              </button>
            ))}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="wf-name">Name</Label>
            <Input id="wf-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Welcome new leads" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={pending || name.trim().length < 2}
            onClick={() => run(() => createWorkflowAction({ name, template: template || undefined }), { onSuccess: (r) => router.push(`/automations/${r.id}`) })}
          >
            {pending ? <Spinner /> : null}
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WorkflowRowActions({ id, name, status, published }: { id: string; name: string; status: string; published: boolean }) {
  const router = useRouter();
  const { pending, run } = useServerAction();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`} disabled={pending}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {published ? (
          <DropdownMenuItem onSelect={() => run(() => setWorkflowStatusAction(id, status === "ACTIVE" ? "INACTIVE" : "ACTIVE"), { onSuccess: () => router.refresh() })}>
            {status === "ACTIVE" ? <PauseIcon /> : <PlayIcon />}
            {status === "ACTIVE" ? "Deactivate" : "Activate"}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem asChild>
          <Link href={`/automations/${id}/executions`}>
            <HistoryIcon />
            Execution history
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run(() => duplicateWorkflowAction(id), { onSuccess: (r) => router.push(`/automations/${r.id}`) })}>
          <CopyIcon />
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild variant="destructive">
          <ConfirmButton
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            title={`Delete “${name}”?`}
            description="The workflow, its versions and execution history are deleted. Running executions stop."
            confirmLabel="Delete"
            destructive
            onConfirm={() => run(() => deleteWorkflowAction(id), { onSuccess: () => router.refresh() })}
          >
            <TrashIcon />
            Delete
          </ConfirmButton>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

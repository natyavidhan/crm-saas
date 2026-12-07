"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { createFormAction } from "@/server/actions/form.actions";

export function NewFormDialog({ variant = "default" }: { variant?: "default" | "outline" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { pending, run, fieldErrors, setFieldErrors } = useServerAction();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setFieldErrors({});
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant={variant}>
          <PlusIcon />
          New form
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New form</DialogTitle>
          <DialogDescription>Starts with first name, last name, email, phone, company and message fields – you can change everything next.</DialogDescription>
        </DialogHeader>
        <form
          id="new-form"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            run(() => createFormAction({ name: fd.get("name"), description: fd.get("description") }), {
              onSuccess: (res) => {
                setOpen(false);
                router.push(`/forms/${res.id}`);
              },
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="nf-name">Name</Label>
            <Input id="nf-name" name="name" placeholder="Website contact form" required minLength={2} maxLength={120} autoFocus />
            <FieldErrorText errors={fieldErrors.name} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="nf-description">
              Description <span className="font-normal text-muted-foreground">(optional, shown above the form)</span>
            </Label>
            <Textarea id="nf-description" name="description" rows={3} maxLength={1000} />
            <FieldErrorText errors={fieldErrors.description} />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="new-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            Create form
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

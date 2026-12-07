"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { PencilIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { FieldErrorText } from "@/components/shared/form-message";
import { CustomFieldInputs, collectCustomFields, type CustomFieldDef } from "@/components/crm/custom-fields";
import { RecordPicker } from "@/components/crm/record-picker";
import { UserSelect } from "@/components/crm/user-select";
import { useServerAction } from "@/hooks/use-server-action";
import { createDealAction, updateDealAction } from "@/server/actions/deal.actions";
import { toDateInput } from "@/lib/format";

export interface DealFormValues {
  id: string;
  title: string;
  value: string;
  pipelineId: string;
  stageId: string;
  probability: number | null;
  expectedCloseDate: string | null;
  ownerId: string | null;
  contact: { id: string; label: string } | null;
  company: { id: string; label: string } | null;
  description: string | null;
  customFields: Record<string, unknown>;
}

export function DealFormDialog({
  mode,
  deal,
  pipelines,
  users,
  customFields,
  defaultPipelineId,
  canAssign,
}: {
  mode: "create" | "edit";
  deal?: DealFormValues;
  pipelines: { id: string; name: string; stages: { id: string; name: string; type: string; probability: number }[] }[];
  users: { id: string; name: string }[];
  customFields: CustomFieldDef[];
  defaultPipelineId?: string;
  canAssign: boolean;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [open, setOpen] = useState(mode === "create" && search.get("new") === "1");
  const [pipelineId, setPipelineId] = useState(deal?.pipelineId ?? defaultPipelineId ?? pipelines[0]?.id ?? "");
  const { pending, run, fieldErrors } = useServerAction();
  const pipeline = pipelines.find((p) => p.id === pipelineId);
  const openStages = pipeline?.stages.filter((s) => s.type === "OPEN") ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o && search.get("new")) router.replace("/deals");
      }}
    >
      <DialogTrigger asChild>
        {mode === "create" ? (
          <Button size="sm">
            <PlusIcon />
            New deal
          </Button>
        ) : (
          <Button size="sm" variant="outline">
            <PencilIcon />
            Edit
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "New deal" : "Edit deal"}</DialogTitle>
          <DialogDescription>Probability defaults to the stage probability unless overridden.</DialogDescription>
        </DialogHeader>
        <form
          id="deal-form"
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const s = (k: string) => {
              const v = fd.get(k);
              return v === null || v === "" ? null : String(v);
            };
            const payload = {
              title: s("title") ?? "",
              value: s("value") ?? "0",
              ...(mode === "create" ? { pipelineId, stageId: s("stageId") ?? undefined } : {}),
              probability: s("probability") === null ? null : Number(s("probability")),
              expectedCloseDate: s("expectedCloseDate"),
              ...(canAssign ? { ownerId: s("ownerId") } : {}),
              contactId: s("contactId"),
              companyId: s("companyId"),
              description: s("description"),
              customFields: collectCustomFields(fd, customFields),
            };
            run(() => (mode === "create" ? createDealAction(payload) : updateDealAction(deal!.id, payload)), {
              onSuccess: (res) => {
                setOpen(false);
                if (res && typeof res === "object" && "id" in res) {
                  toast.success("Deal created", { action: { label: "Open", onClick: () => router.push(`/deals/${(res as { id: string }).id}`) } });
                }
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="title">Title *</Label>
            <Input id="title" name="title" defaultValue={deal?.title} required autoFocus />
            <FieldErrorText errors={fieldErrors.title} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="value">Value (₹)</Label>
              <Input id="value" name="value" type="number" min={0} step="any" defaultValue={deal?.value ?? ""} />
              <FieldErrorText errors={fieldErrors.value} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="expectedCloseDate">Expected close</Label>
              <Input id="expectedCloseDate" name="expectedCloseDate" type="date" defaultValue={toDateInput(deal?.expectedCloseDate)} />
            </div>
            {mode === "create" ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="pipeline">Pipeline</Label>
                  <NativeSelect id="pipeline" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
                    {pipelines.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="stageId">Stage</Label>
                  <NativeSelect id="stageId" name="stageId" key={pipelineId}>
                    {openStages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.probability}%)
                      </option>
                    ))}
                  </NativeSelect>
                  <FieldErrorText errors={fieldErrors.stageId} />
                </div>
              </>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="probability">Probability override (%)</Label>
              <Input id="probability" name="probability" type="number" min={0} max={100} defaultValue={deal?.probability ?? ""} placeholder="Use stage default" />
            </div>
            {canAssign ? (
              <div className="grid gap-1.5">
                <Label htmlFor="ownerId">Owner</Label>
                <UserSelect id="ownerId" name="ownerId" users={users} defaultValue={deal?.ownerId ?? ""} />
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label>Contact</Label>
              <RecordPicker kind="contact" name="contactId" initial={deal?.contact ?? null} />
            </div>
            <div className="grid gap-1.5">
              <Label>Company</Label>
              <RecordPicker kind="company" name="companyId" initial={deal?.company ?? null} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="description">Description</Label>
            <Textarea id="description" name="description" rows={3} defaultValue={deal?.description ?? ""} />
          </div>
          <CustomFieldInputs defs={customFields} values={deal?.customFields} errors={fieldErrors} />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="deal-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            {mode === "create" ? "Create deal" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

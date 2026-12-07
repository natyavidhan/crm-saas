"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { createCustomFieldAction, deleteCustomFieldAction, reorderCustomFieldsAction, updateCustomFieldAction } from "@/server/actions/config.actions";

type Entity = "LEAD" | "CONTACT" | "COMPANY" | "DEAL";
interface Field {
  id: string;
  entity: Entity;
  key: string;
  label: string;
  type: string;
  options: string[];
  required: boolean;
}
const ENTITIES: { value: Entity; label: string }[] = [
  { value: "LEAD", label: "Leads" },
  { value: "CONTACT", label: "Contacts" },
  { value: "COMPANY", label: "Companies" },
  { value: "DEAL", label: "Deals" },
];
const TYPES = ["TEXT", "TEXTAREA", "NUMBER", "DATE", "BOOLEAN", "SELECT", "MULTISELECT", "URL", "EMAIL", "PHONE"];

export function FieldsManager({ fields }: { fields: Field[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ entity: Entity; field?: Field } | null>(null);
  const { pending, run } = useServerAction();
  return (
    <SectionCard className="max-w-3xl" title="Custom fields" description="Add your own fields to records. They appear on forms, detail pages, imports/exports and automation conditions.">
      <Tabs defaultValue="LEAD">
        <TabsList>
          {ENTITIES.map((e) => (
            <TabsTrigger key={e.value} value={e.value}>
              {e.label} ({fields.filter((f) => f.entity === e.value).length})
            </TabsTrigger>
          ))}
        </TabsList>
        {ENTITIES.map((e) => {
          const list = fields.filter((f) => f.entity === e.value);
          return (
            <TabsContent key={e.value} value={e.value} className="grid grid-cols-1 gap-3 pt-3">
              {list.length === 0 ? <p className="text-sm text-muted-foreground">No custom fields for {e.label.toLowerCase()} yet.</p> : null}
              <ul className="divide-y rounded-lg border empty:hidden">
                {list.map((f, i) => (
                  <li key={f.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {f.label} {f.required ? <span className="text-destructive">*</span> : null}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <code>{f.key}</code> · {f.type.toLowerCase()}
                        {f.options.length ? ` · ${f.options.join(", ")}` : ""}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Move up"
                      disabled={i === 0 || pending}
                      onClick={() => {
                        const ids = list.map((x) => x.id);
                        [ids[i - 1], ids[i]] = [ids[i]!, ids[i - 1]!];
                        run(() => reorderCustomFieldsAction(e.value, ids), { onSuccess: () => router.refresh() });
                      }}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Move down"
                      disabled={i === list.length - 1 || pending}
                      onClick={() => {
                        const ids = list.map((x) => x.id);
                        [ids[i + 1], ids[i]] = [ids[i]!, ids[i + 1]!];
                        run(() => reorderCustomFieldsAction(e.value, ids), { onSuccess: () => router.refresh() });
                      }}
                    >
                      <ArrowDownIcon />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit ${f.label}`} onClick={() => setEditing({ entity: e.value, field: f })}>
                      <PencilIcon />
                    </Button>
                    <ConfirmButton
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${f.label}`}
                      title={`Delete “${f.label}”?`}
                      description="Values stored in this field will no longer be shown or exported."
                      confirmLabel="Delete"
                      destructive
                      onConfirm={() => run(() => deleteCustomFieldAction(f.id), { onSuccess: () => router.refresh() })}
                    >
                      <TrashIcon />
                    </ConfirmButton>
                  </li>
                ))}
              </ul>
              <div>
                <Button variant="outline" size="sm" onClick={() => setEditing({ entity: e.value })}>
                  <PlusIcon />
                  Add field
                </Button>
              </div>
            </TabsContent>
          );
        })}
      </Tabs>
      {editing ? <FieldDialog key={editing.field?.id ?? editing.entity} entity={editing.entity} field={editing.field} onClose={() => setEditing(null)} /> : null}
    </SectionCard>
  );
}

function FieldDialog({ entity, field, onClose }: { entity: Entity; field?: Field; onClose: () => void }) {
  const router = useRouter();
  const [type, setType] = useState(field?.type ?? "TEXT");
  const { pending, run, fieldErrors } = useServerAction();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{field ? "Edit field" : "New field"}</DialogTitle>
          <DialogDescription>The field key is generated from the label and can&apos;t be changed later.</DialogDescription>
        </DialogHeader>
        <form
          id="field-form"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const options = String(fd.get("options") ?? "")
              .split("\n")
              .map((o) => o.trim())
              .filter(Boolean);
            const payload = { entity, label: fd.get("label"), type, options, required: fd.get("required") === "on" };
            run(() => (field ? updateCustomFieldAction(field.id, payload) : createCustomFieldAction(payload)), {
              onSuccess: () => {
                onClose();
                router.refresh();
              },
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="f-label">Label</Label>
            <Input id="f-label" name="label" defaultValue={field?.label} required autoFocus />
            <FieldErrorText errors={fieldErrors.label} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="f-type">Type</Label>
            <NativeSelect id="f-type" value={type} disabled={Boolean(field)} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t.charAt(0) + t.slice(1).toLowerCase()}
                </option>
              ))}
            </NativeSelect>
          </div>
          {type === "SELECT" || type === "MULTISELECT" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="f-options">Options (one per line)</Label>
              <textarea id="f-options" name="options" rows={5} defaultValue={field?.options.join("\n")} className="rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm dark:bg-input/30" />
              <FieldErrorText errors={fieldErrors.options} />
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="required" defaultChecked={field?.required} />
            Required
          </label>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="field-form" disabled={pending}>
            {pending ? <Spinner /> : null}
            Save field
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

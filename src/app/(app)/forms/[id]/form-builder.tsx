"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlignLeftIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  AtSignIcon,
  CalendarIcon,
  CircleAlertIcon,
  CircleDotIcon,
  EyeOffIcon,
  GripVerticalIcon,
  HashIcon,
  InfoIcon,
  ListChecksIcon,
  PhoneIcon,
  PlusIcon,
  RotateCcwIcon,
  SquareCheckIcon,
  SquareChevronDownIcon,
  TrashIcon,
  TypeIcon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { NativeSelect } from "@/components/ui/native-select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldErrorText } from "@/components/shared/form-message";
import { PublicForm } from "@/components/forms/public-form";
import { useServerAction } from "@/hooks/use-server-action";
import { saveFormFieldsAction } from "@/server/actions/form.actions";
import {
  CONSENT_TARGETS,
  CONSENT_TARGET_META,
  CUSTOM_FIELD_COMPAT,
  FIELD_TYPES,
  FIELD_TYPE_LABELS,
  LEAD_TARGETS,
  LEAD_TARGET_META,
  compatibleTypes,
  fieldIdFromLabel,
  formFieldWarnings,
  hasOptions,
  targetLabel,
  toPublicFields,
  validateFormFields,
  type CustomFieldKind,
  type FormField,
  type FormFieldType,
  type LeadCustomFieldDef,
} from "@/server/forms/fields";
import { cn } from "@/lib/utils";

const TYPE_ICONS: Record<FormFieldType, LucideIcon> = {
  text: TypeIcon,
  email: AtSignIcon,
  phone: PhoneIcon,
  textarea: AlignLeftIcon,
  number: HashIcon,
  date: CalendarIcon,
  select: SquareChevronDownIcon,
  radio: CircleDotIcon,
  checkbox: SquareCheckIcon,
  multiselect: ListChecksIcon,
  hidden: EyeOffIcon,
};

/** Quick-add presets for lead fields and consent checkboxes. */
const LEAD_PRESETS: { mapTo: string; type: FormFieldType; label: string; placeholder?: string }[] = [
  { mapTo: "firstName", type: "text", label: "First name" },
  { mapTo: "lastName", type: "text", label: "Last name" },
  { mapTo: "fullName", type: "text", label: "Full name" },
  { mapTo: "email", type: "email", label: "Email", placeholder: "you@company.com" },
  { mapTo: "phone", type: "phone", label: "Phone", placeholder: "+91 98765 43210" },
  { mapTo: "companyName", type: "text", label: "Company" },
  { mapTo: "jobTitle", type: "text", label: "Job title" },
  { mapTo: "website", type: "text", label: "Website", placeholder: "https://" },
  { mapTo: "city", type: "text", label: "City" },
  { mapTo: "state", type: "text", label: "State" },
  { mapTo: "country", type: "text", label: "Country" },
  { mapTo: "postalCode", type: "text", label: "PIN code" },
  { mapTo: "description", type: "textarea", label: "Message", placeholder: "How can we help?" },
  { mapTo: "estimatedValue", type: "number", label: "Budget (₹)" },
];
const CONSENT_PRESETS: { mapTo: string; type: FormFieldType; label: string }[] = [
  { mapTo: "emailOptIn", type: "checkbox", label: "Email me news and offers" },
  { mapTo: "whatsappOptIn", type: "checkbox", label: "You can contact me on WhatsApp" },
];
const CF_TYPE: Record<CustomFieldKind, FormFieldType> = {
  TEXT: "text",
  TEXTAREA: "textarea",
  NUMBER: "number",
  DATE: "date",
  BOOLEAN: "checkbox",
  SELECT: "select",
  MULTISELECT: "multiselect",
  URL: "text",
  EMAIL: "email",
  PHONE: "phone",
};

type Draft = FormField & { key: string; isNew?: boolean };

let keySeq = 0;
/** Client-only keys for fields added/restored in the browser. */
const newKey = () => `k${Date.now().toString(36)}${(keySeq++).toString(36)}`;
const toDraft = (f: FormField): Draft => ({ ...f, key: newKey() });
/** Deterministic keys for the server-rendered initial list (avoids hydration mismatches). */
const toInitialDraft = (f: FormField, i: number): Draft => ({ ...f, key: `init-${i}-${f.id}` });
const strip = ({ key: _key, isNew: _isNew, ...f }: Draft): FormField => f;
const serialize = (fields: FormField[]) => JSON.stringify(fields);

export interface BuilderPreview {
  slug: string;
  name: string;
  description: string | null;
  submitLabel: string;
  requireConsent: boolean;
  consentText: string | null;
  enableHoneypot: boolean;
  successMessage: string;
}

export function FormBuilder({
  formId,
  initialFields,
  customFields,
  canManage,
  preview,
  onDirtyChange,
}: {
  formId: string;
  initialFields: FormField[];
  customFields: LeadCustomFieldDef[];
  canManage: boolean;
  preview: BuilderPreview;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const [fields, setFields] = useState<Draft[]>(() => initialFields.map(toInitialDraft));
  const [baseline, setBaseline] = useState(() => serialize(initialFields));
  const [selectedKey, setSelectedKey] = useState<string | null>(() => fields[0]?.key ?? null);
  const [activeKey, setActiveKey] = useState<UniqueIdentifier | null>(null);
  const { pending, run } = useServerAction();

  const plain = useMemo(() => fields.map(strip), [fields]);
  const dirty = serialize(plain) !== baseline;
  const check = useMemo(() => validateFormFields(plain, customFields), [plain, customFields]);
  const warnings = useMemo(() => formFieldWarnings(plain, customFields), [plain, customFields]);
  const hasErrors = Object.keys(check.errors).length > 0;
  const selectedIndex = fields.findIndex((f) => f.key === selectedKey);
  const selected = selectedIndex >= 0 ? fields[selectedIndex]! : null;
  const fieldErrors = (i: number) =>
    Object.fromEntries(
      Object.entries(check.errors)
        .filter(([k]) => k.startsWith(`fields.${i}.`))
        .map(([k, v]) => [k.slice(`fields.${i}.`.length), v]),
    ) as Record<string, string[]>;
  const usedTargets = useMemo(() => new Map(fields.filter((f) => f.mapTo).map((f) => [f.mapTo, f.key])), [fields]);

  const onDirtyRef = useRef(onDirtyChange);
  useEffect(() => {
    onDirtyRef.current = onDirtyChange;
  });
  useEffect(() => {
    onDirtyRef.current(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const labelOf = (id: UniqueIdentifier) => fields.find((f) => f.key === id)?.label || "Field";
  const positionOf = (id: UniqueIdentifier) => fields.findIndex((f) => f.key === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${labelOf(active.id)}. It is at position ${positionOf(active.id)} of ${fields.length}.`,
    onDragOver: ({ active, over }) => (over ? `${labelOf(active.id)} moved to position ${positionOf(over.id)} of ${fields.length}.` : `${labelOf(active.id)} is not over a position.`),
    onDragEnd: ({ active, over }) => (over ? `${labelOf(active.id)} dropped at position ${positionOf(over.id)} of ${fields.length}.` : `${labelOf(active.id)} dropped.`),
    onDragCancel: ({ active }) => `Reordering cancelled. ${labelOf(active.id)} went back to its position.`,
  };

  function onDragStart(e: DragStartEvent) {
    setActiveKey(e.active.id);
  }
  function onDragEnd(e: DragEndEvent) {
    setActiveKey(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    setFields((prev) => {
      const from = prev.findIndex((f) => f.key === active.id);
      const to = prev.findIndex((f) => f.key === over.id);
      return from < 0 || to < 0 ? prev : arrayMove(prev, from, to);
    });
  }
  function move(key: string, delta: -1 | 1) {
    setFields((prev) => {
      const from = prev.findIndex((f) => f.key === key);
      const to = from + delta;
      return from < 0 || to < 0 || to >= prev.length ? prev : arrayMove(prev, from, to);
    });
  }

  function update(key: string, patch: Partial<FormField>) {
    setFields((prev) =>
      prev.map((f) => {
        if (f.key !== key) return f;
        const next: Draft = { ...f, ...patch };
        // Unsaved fields get their key from the label; saved keys never change.
        if (f.isNew && patch.label !== undefined) {
          next.id = fieldIdFromLabel(patch.label || FIELD_TYPE_LABELS[next.type], prev.filter((x) => x.key !== key).map((x) => x.id));
        }
        return next;
      }),
    );
  }

  function changeType(key: string, type: FormFieldType) {
    const f = fields.find((x) => x.key === key);
    if (!f) return;
    const allowed = compatibleTypes(f.mapTo, customFields);
    update(key, {
      type,
      mapTo: allowed && allowed.includes(type) ? f.mapTo : "",
      options: hasOptions(type) && !f.options.length ? ["Option 1", "Option 2"] : f.options,
      required: type === "hidden" ? false : f.required,
    });
  }

  function addField(type: FormFieldType, preset: Partial<FormField> = {}) {
    const label = preset.label ?? FIELD_TYPE_LABELS[type];
    const draft: Draft = {
      key: newKey(),
      isNew: true,
      id: fieldIdFromLabel(label, fields.map((f) => f.id)),
      type,
      label,
      placeholder: "",
      helpText: "",
      required: false,
      options: hasOptions(type) ? ["Option 1", "Option 2"] : [],
      defaultValue: "",
      mapTo: "",
      ...preset,
    };
    setFields((prev) => {
      const at = prev.findIndex((f) => f.key === selectedKey);
      return at < 0 ? [...prev, draft] : [...prev.slice(0, at + 1), draft, ...prev.slice(at + 1)];
    });
    setSelectedKey(draft.key);
  }

  function remove(key: string) {
    const index = fields.findIndex((f) => f.key === key);
    const removed = fields[index];
    if (!removed) return;
    setFields((prev) => prev.filter((f) => f.key !== key));
    if (selectedKey === key) setSelectedKey(fields[index + 1]?.key ?? fields[index - 1]?.key ?? null);
    toast(`Removed “${removed.label || removed.id}”`, {
      description: "Not saved yet.",
      action: {
        label: "Undo",
        onClick: () =>
          setFields((prev) => (prev.some((f) => f.key === key) ? prev : [...prev.slice(0, index), removed, ...prev.slice(index)])),
      },
    });
  }

  function discard() {
    const restored = (JSON.parse(baseline) as FormField[]).map(toDraft);
    setFields(restored);
    setSelectedKey(restored[0]?.key ?? null);
  }

  function save() {
    if (hasErrors) {
      const firstIndex = Number(Object.keys(check.errors).find((k) => /^fields\.\d+\./.test(k))?.split(".")[1] ?? NaN);
      if (Number.isInteger(firstIndex) && fields[firstIndex]) setSelectedKey(fields[firstIndex]!.key);
      toast.error("Fix the highlighted problems before saving.");
      return;
    }
    run(() => saveFormFieldsAction(formId, plain), {
      onSuccess: (res) => {
        setFields((prev) => prev.map((f, i) => ({ ...f, ...(res.fields[i] ?? {}), isNew: false })));
        setBaseline(serialize(res.fields));
        router.refresh();
      },
    });
  }

  const activeField = activeKey ? fields.find((f) => f.key === activeKey) : null;

  return (
    <div className="grid gap-4">
      {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <AddFieldMenu customFields={customFields} used={usedTargets} onAdd={addField} />
          <div className="ml-auto flex items-center gap-2">
            {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
            <Button variant="ghost" size="sm" disabled={!dirty || pending} onClick={discard}>
              <RotateCcwIcon />
              Discard
            </Button>
            <Button size="sm" disabled={!dirty || pending} onClick={save}>
              {pending ? <Spinner /> : null}
              Save changes
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">You can view this form&apos;s fields. Editing requires the “Manage lead capture forms” permission.</p>
      )}

      {check.errors.fields?.length ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <ul className="grid gap-0.5">
            {check.errors.fields.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {warnings.length ? (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
          <InfoIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <ul className="grid gap-0.5">
            {warnings.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)] 2xl:grid-cols-[320px_minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="fields-heading" className="min-w-0 rounded-lg border bg-card lg:row-span-2 2xl:row-span-1">
          <header className="flex items-center justify-between border-b px-3 py-2.5">
            <h2 id="fields-heading" className="text-sm font-semibold">
              Fields <span className="font-normal text-muted-foreground tabular">({fields.length})</span>
            </h2>
            {canManage ? <span className="text-xs text-muted-foreground">Drag to reorder</span> : null}
          </header>
          <DndContext
            id="form-builder-fields"
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onDragCancel={() => setActiveKey(null)}
            accessibility={{ announcements, screenReaderInstructions: { draggable: "To reorder a field, press space or enter to pick it up, use the arrow keys to move it and press space or enter again to drop it. Press escape to cancel." } }}
          >
            <SortableContext items={fields.map((f) => f.key)} strategy={verticalListSortingStrategy}>
              <ol className="grid grid-cols-[minmax(0,1fr)] gap-1.5 p-2">
                {fields.map((f, i) => (
                  <SortableFieldItem
                    key={f.key}
                    field={f}
                    index={i}
                    count={fields.length}
                    selected={f.key === selectedKey}
                    invalid={Object.keys(fieldErrors(i)).length > 0}
                    mapping={targetLabel(f.mapTo, customFields)}
                    canManage={canManage}
                    onSelect={() => setSelectedKey(f.key)}
                    onRemove={() => remove(f.key)}
                    onMove={(d) => move(f.key, d)}
                  />
                ))}
              </ol>
            </SortableContext>
            <DragOverlay>{activeField ? <FieldCard field={activeField} mapping={targetLabel(activeField.mapTo, customFields)} overlay /> : null}</DragOverlay>
          </DndContext>
          {!fields.length ? <p className="px-3 pb-4 text-sm text-muted-foreground">No fields yet – add one to get started.</p> : null}
        </section>

        <section aria-label="Field settings" className="min-w-0 rounded-lg border bg-card">
          {selected ? (
            <FieldSettings
              key={selected.key}
              field={selected}
              errors={fieldErrors(selectedIndex)}
              customFields={customFields}
              usedTargets={usedTargets}
              disabled={!canManage}
              onChange={(patch) => update(selected.key, patch)}
              onTypeChange={(t) => changeType(selected.key, t)}
              onRemove={() => remove(selected.key)}
            />
          ) : (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">Select a field to edit its settings.</p>
          )}
        </section>

        <section aria-labelledby="preview-heading" className="min-w-0 rounded-lg border bg-card lg:col-start-2 2xl:col-start-3 2xl:row-start-1">
          <header className="flex items-center justify-between border-b px-4 py-2.5">
            <h2 id="preview-heading" className="text-sm font-semibold">
              Live preview
            </h2>
            <span className="text-xs text-muted-foreground">Nothing is submitted from here</span>
          </header>
          <div className="bg-muted/40 p-4 sm:p-6">
            <div className="mx-auto max-w-xl rounded-xl border bg-background p-5 shadow-xs sm:p-6">
              <p className="text-lg font-semibold tracking-tight">{preview.name}</p>
              {preview.description ? <p className="mt-1 text-sm whitespace-pre-line text-muted-foreground">{preview.description}</p> : null}
              <PublicForm
                className="mt-5"
                mode="preview"
                slug={preview.slug}
                fields={toPublicFields(plain)}
                submitLabel={preview.submitLabel}
                requireConsent={preview.requireConsent}
                consentText={preview.consentText}
                enableHoneypot={false}
                successMessage={preview.successMessage}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function AddFieldMenu({ customFields, used, onAdd }: { customFields: LeadCustomFieldDef[]; used: Map<string, string>; onAdd: (type: FormFieldType, preset?: Partial<FormField>) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          <PlusIcon />
          Add field
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Lead field</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
            {LEAD_PRESETS.map((p) => (
              <DropdownMenuItem key={p.mapTo} disabled={used.has(p.mapTo)} onSelect={() => onAdd(p.type, { label: p.label, mapTo: p.mapTo, placeholder: p.placeholder ?? "" })}>
                {(() => {
                  const Icon = TYPE_ICONS[p.type];
                  return <Icon />;
                })()}
                {p.label}
                {used.has(p.mapTo) ? <span className="ml-auto text-xs text-muted-foreground">added</span> : null}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Consent</DropdownMenuLabel>
            {CONSENT_PRESETS.map((p) => (
              <DropdownMenuItem key={p.mapTo} disabled={used.has(p.mapTo)} onSelect={() => onAdd(p.type, { label: p.label, mapTo: p.mapTo })}>
                <SquareCheckIcon />
                {CONSENT_TARGET_META[p.mapTo as (typeof CONSENT_TARGETS)[number]].label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {customFields.length ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Custom lead field</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
              {customFields.map((d) => {
                const mapTo = `cf:${d.key}`;
                const type = CF_TYPE[d.type as CustomFieldKind] ?? "text";
                return (
                  <DropdownMenuItem
                    key={d.key}
                    disabled={used.has(mapTo)}
                    onSelect={() => onAdd(type, { label: d.label, mapTo, required: d.required, options: hasOptions(type) ? [...d.options] : [] })}
                  >
                    {(() => {
                      const Icon = TYPE_ICONS[type];
                      return <Icon />;
                    })()}
                    {d.label}
                    {used.has(mapTo) ? <span className="ml-auto text-xs text-muted-foreground">added</span> : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs text-muted-foreground">Field type</DropdownMenuLabel>
          {FIELD_TYPES.map((t) => {
            const Icon = TYPE_ICONS[t];
            return (
              <DropdownMenuItem key={t} onSelect={() => onAdd(t)}>
                <Icon />
                {FIELD_TYPE_LABELS[t]}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FieldCard({
  field,
  mapping,
  selected,
  invalid,
  overlay,
  handle,
  onSelect,
  children,
}: {
  field: FormField;
  mapping: string;
  selected?: boolean;
  invalid?: boolean;
  overlay?: boolean;
  handle?: React.ReactNode;
  onSelect?: () => void;
  children?: React.ReactNode;
}) {
  const Icon = TYPE_ICONS[field.type];
  const body = (
    <>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {field.label || <span className="text-muted-foreground italic">Untitled</span>}
          {field.required ? <span className="text-destructive"> *</span> : null}
        </span>
        <span className={cn("block truncate text-xs", field.mapTo ? "text-muted-foreground" : "text-muted-foreground/70")}>
          {FIELD_TYPE_LABELS[field.type]} · {field.mapTo ? `→ ${mapping}` : "submission only"}
        </span>
      </span>
      {invalid ? <CircleAlertIcon className="size-4 shrink-0 text-destructive" aria-label="Has problems" /> : null}
    </>
  );
  return (
    <div
      className={cn(
        "group flex items-center gap-1.5 rounded-md border bg-card py-1.5 pr-1.5 pl-1 text-left",
        selected && "border-ring ring-2 ring-ring/25",
        invalid && !selected && "border-destructive/50",
        overlay && "shadow-lg",
      )}
    >
      {handle ?? <span className="w-1" />}
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {body}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5">{body}</span>
      )}
      {children}
    </div>
  );
}

function SortableFieldItem({
  field,
  index,
  count,
  selected,
  invalid,
  mapping,
  canManage,
  onSelect,
  onRemove,
  onMove,
}: {
  field: Draft;
  index: number;
  count: number;
  selected: boolean;
  invalid: boolean;
  mapping: string;
  canManage: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: field.key, disabled: !canManage });
  const label = field.label || "Untitled field";
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn(isDragging && "opacity-40")}>
      <FieldCard
        field={field}
        mapping={mapping}
        selected={selected}
        invalid={invalid}
        onSelect={onSelect}
        handle={
          canManage ? (
            <button
              type="button"
              aria-label={`Reorder ${label} (position ${index + 1} of ${count})`}
              className="grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground hover:bg-muted active:cursor-grabbing"
              {...attributes}
              {...listeners}
            >
              <GripVerticalIcon className="size-3.5" />
            </button>
          ) : undefined
        }
      >
        {canManage ? (
          <span className="flex shrink-0 items-center opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => onMove(-1)}>
              <ArrowUpIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Move ${label} down`} disabled={index === count - 1} onClick={() => onMove(1)}>
              <ArrowDownIcon />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${label}`} onClick={onRemove}>
              <TrashIcon />
            </Button>
          </span>
        ) : null}
      </FieldCard>
    </li>
  );
}

function OptionsEditor({ value, onChange, disabled, id, describedBy }: { value: string[]; onChange: (options: string[]) => void; disabled?: boolean; id: string; describedBy?: string }) {
  const [text, setText] = useState(value.join("\n"));
  return (
    <Textarea
      id={id}
      rows={Math.min(8, Math.max(3, value.length + 1))}
      value={text}
      disabled={disabled}
      aria-describedby={describedBy}
      onChange={(e) => {
        setText(e.target.value);
        onChange(
          e.target.value
            .split("\n")
            .map((o) => o.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

function FieldSettings({
  field,
  errors,
  customFields,
  usedTargets,
  disabled,
  onChange,
  onTypeChange,
  onRemove,
}: {
  field: Draft;
  errors: Record<string, string[]>;
  customFields: LeadCustomFieldDef[];
  usedTargets: Map<string, string>;
  disabled: boolean;
  onChange: (patch: Partial<FormField>) => void;
  onTypeChange: (type: FormFieldType) => void;
  onRemove: () => void;
}) {
  const [optionsKey, setOptionsKey] = useState(0);
  const id = (p: string) => `field-${field.key}-${p}`;
  const isHidden = field.type === "hidden";
  const leadTargets = LEAD_TARGETS.filter((t) => LEAD_TARGET_META[t].types.includes(field.type));
  const cfTargets = customFields.filter((d) => (CUSTOM_FIELD_COMPAT[d.type as CustomFieldKind] ?? []).includes(field.type));
  const takenByOther = (t: string) => usedTargets.has(t) && usedTargets.get(t) !== field.key;
  const mappedCf = field.mapTo.startsWith("cf:") ? customFields.find((d) => `cf:${d.key}` === field.mapTo) : undefined;
  const knownTarget =
    !field.mapTo ||
    (leadTargets as readonly string[]).includes(field.mapTo) ||
    (field.type === "checkbox" && (CONSENT_TARGETS as readonly string[]).includes(field.mapTo)) ||
    cfTargets.some((d) => `cf:${d.key}` === field.mapTo);

  return (
    <div className="grid gap-4 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Field settings</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Key <code className="rounded bg-muted px-1 py-0.5">{field.id}</code>
            {field.isNew ? " · follows the label until you save" : " · used in API payloads, can't change"}
          </p>
        </div>
        {!disabled ? (
          <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={onRemove}>
            <TrashIcon />
            Remove
          </Button>
        ) : null}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={id("label")}>{field.type === "checkbox" ? "Checkbox text" : isHidden ? "Name (internal)" : "Label"}</Label>
        {field.type === "checkbox" ? (
          <Textarea id={id("label")} rows={2} value={field.label} disabled={disabled} maxLength={300} onChange={(e) => onChange({ label: e.target.value })} />
        ) : (
          <Input id={id("label")} value={field.label} disabled={disabled} maxLength={300} onChange={(e) => onChange({ label: e.target.value })} />
        )}
        <FieldErrorText errors={errors.label ?? errors.id} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={id("type")}>Type</Label>
          <NativeSelect id={id("type")} value={field.type} disabled={disabled} onChange={(e) => onTypeChange(e.target.value as FormFieldType)}>
            {FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {FIELD_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id("mapTo")}>Save to</Label>
          <NativeSelect id={id("mapTo")} value={field.mapTo} disabled={disabled} aria-invalid={errors.mapTo ? true : undefined} onChange={(e) => onChange({ mapTo: e.target.value })}>
            <option value="">Submission only (not on the lead)</option>
            {!knownTarget ? <option value={field.mapTo}>{targetLabel(field.mapTo, customFields)}</option> : null}
            {leadTargets.length ? (
              <optgroup label="Lead fields">
                {leadTargets.map((t) => (
                  <option key={t} value={t} disabled={takenByOther(t)}>
                    {LEAD_TARGET_META[t].label}
                    {takenByOther(t) ? " (used)" : ""}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {field.type === "checkbox" ? (
              <optgroup label="Consent">
                {CONSENT_TARGETS.map((t) => (
                  <option key={t} value={t} disabled={takenByOther(t)}>
                    {CONSENT_TARGET_META[t].label}
                    {takenByOther(t) ? " (used)" : ""}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {cfTargets.length ? (
              <optgroup label="Custom lead fields">
                {cfTargets.map((d) => (
                  <option key={d.key} value={`cf:${d.key}`} disabled={takenByOther(`cf:${d.key}`)}>
                    {d.label}
                    {takenByOther(`cf:${d.key}`) ? " (used)" : ""}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </NativeSelect>
          <FieldErrorText errors={errors.mapTo} />
        </div>
      </div>

      {hasOptions(field.type) ? (
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={id("options")}>Options</Label>
            {mappedCf?.options.length && !disabled ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto px-0"
                onClick={() => {
                  onChange({ options: [...mappedCf.options] });
                  setOptionsKey((k) => k + 1);
                }}
              >
                Use “{mappedCf.label}” options
              </Button>
            ) : null}
          </div>
          <OptionsEditor key={optionsKey} id={id("options")} value={field.options} disabled={disabled} describedBy={id("options-help")} onChange={(options) => onChange({ options })} />
          <p id={id("options-help")} className="text-xs text-muted-foreground">
            One option per line.
          </p>
          <FieldErrorText errors={errors.options} />
        </div>
      ) : null}

      {isHidden ? (
        <div className="grid gap-1.5">
          <Label htmlFor={id("defaultValue")}>Value</Label>
          <Input id={id("defaultValue")} value={field.defaultValue} disabled={disabled} maxLength={1000} onChange={(e) => onChange({ defaultValue: e.target.value })} />
          <p className="text-xs text-muted-foreground">Sent with every submission. Visitors never see or change it.</p>
          <FieldErrorText errors={errors.defaultValue} />
        </div>
      ) : (
        <>
          {field.type !== "checkbox" && field.type !== "radio" && field.type !== "multiselect" && field.type !== "date" ? (
            <div className="grid gap-1.5">
              <Label htmlFor={id("placeholder")}>{field.type === "select" ? "Empty choice text" : "Placeholder"}</Label>
              <Input id={id("placeholder")} value={field.placeholder} disabled={disabled} maxLength={200} onChange={(e) => onChange({ placeholder: e.target.value })} />
              <FieldErrorText errors={errors.placeholder} />
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor={id("helpText")}>Help text</Label>
            <Input id={id("helpText")} value={field.helpText} disabled={disabled} maxLength={500} onChange={(e) => onChange({ helpText: e.target.value })} />
            <FieldErrorText errors={errors.helpText} />
          </div>
          <label htmlFor={id("required")} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5">
            <span className="grid gap-0.5">
              <span className="text-sm font-medium">Required</span>
              <span className="text-xs text-muted-foreground">{field.type === "checkbox" ? "Visitors must tick this box." : "Visitors must fill this in."}</span>
            </span>
            <Switch id={id("required")} checked={field.required} disabled={disabled} onCheckedChange={(v) => onChange({ required: v })} />
          </label>
        </>
      )}
    </div>
  );
}

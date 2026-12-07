"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { OPERATORS, VALUELESS_OPERATORS, type Condition, type ConditionGroup, type Operator } from "@/server/automation/conditions";

export type FieldType = "text" | "number" | "date" | "boolean" | "tags" | "stage" | "source" | "user" | "select";

export interface FieldSpec {
  path: string;
  label: string;
  type: FieldType;
  options?: { value: string; label: string }[];
}

export interface FieldGroup {
  group: string;
  fields: FieldSpec[];
}

const OPS_BY_TYPE: Record<FieldType, Operator[]> = {
  text: ["equals", "not_equals", "contains", "not_contains", "starts_with", "in", "not_in", "is_empty", "is_not_empty"],
  number: ["equals", "not_equals", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"],
  date: ["within_last_days", "older_than_days", "before", "after", "is_empty", "is_not_empty"],
  boolean: ["is_true", "is_false"],
  tags: ["equals", "not_equals", "in", "not_in", "is_empty", "is_not_empty"],
  stage: ["equals", "not_equals", "in", "not_in"],
  source: ["equals", "not_equals", "in", "not_in", "is_empty"],
  user: ["equals", "not_equals", "is_empty", "is_not_empty"],
  select: ["equals", "not_equals", "in", "not_in"],
};

const OP_LABEL: Partial<Record<Operator, string>> = { equals: "is", not_equals: "is not", in: "is any of", not_in: "is none of" };

/** Rule editor (all/any + field/operator/value rows) shared by workflows, segments and assignment rules. */
export function ConditionBuilder({
  value,
  onChange,
  fields,
  emptyText = "No conditions – always matches.",
}: {
  value: ConditionGroup;
  onChange: (g: ConditionGroup) => void;
  fields: FieldGroup[];
  emptyText?: string;
}) {
  const flat = fields.flatMap((g) => g.fields);
  const specFor = (path: string) => flat.find((f) => f.path === path);
  const update = (i: number, patch: Partial<Condition>) => onChange({ ...value, conditions: value.conditions.map((c, idx) => (idx === i ? { ...c, ...patch } : c)) });

  return (
    <div className="grid gap-2">
      {value.conditions.length > 1 ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          Match
          <NativeSelect aria-label="Match mode" className="w-24" value={value.match} onChange={(e) => onChange({ ...value, match: e.target.value as "all" | "any" })}>
            <option value="all">all</option>
            <option value="any">any</option>
          </NativeSelect>
          of these conditions
        </div>
      ) : null}
      {value.conditions.length === 0 ? <p className="text-xs text-muted-foreground">{emptyText}</p> : null}
      {value.conditions.map((c, i) => {
        const spec = specFor(c.field);
        const type = spec?.type ?? "text";
        const ops = OPS_BY_TYPE[type];
        return (
          <div key={i} className="grid gap-1.5 rounded-md border p-2">
            <div className="flex gap-1.5">
              <NativeSelect
                aria-label="Field"
                value={c.field}
                onChange={(e) => {
                  const next = specFor(e.target.value);
                  update(i, { field: e.target.value, operator: OPS_BY_TYPE[next?.type ?? "text"][0]!, value: "" });
                }}
              >
                <option value="">Choose field…</option>
                {fields.map((g) => (
                  <optgroup key={g.group} label={g.group}>
                    {g.fields.map((f) => (
                      <option key={f.path} value={f.path}>
                        {f.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove condition" onClick={() => onChange({ ...value, conditions: value.conditions.filter((_, idx) => idx !== i) })}>
                <XIcon />
              </Button>
            </div>
            <div className="flex gap-1.5">
              <NativeSelect aria-label="Operator" className="w-40 shrink-0" value={c.operator} onChange={(e) => update(i, { operator: e.target.value as Operator })}>
                {ops.map((op) => (
                  <option key={op} value={op}>
                    {OP_LABEL[op] ?? OPERATORS[op]}
                  </option>
                ))}
              </NativeSelect>
              {VALUELESS_OPERATORS.includes(c.operator) ? null : <ValueInput spec={spec} operator={c.operator} value={c.value} onChange={(v) => update(i, { value: v })} />}
            </div>
          </div>
        );
      })}
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...value, conditions: [...value.conditions, { field: "", operator: "equals", value: "" }] })}>
          <PlusIcon />
          Add condition
        </Button>
      </div>
    </div>
  );
}

function ValueInput({ spec, operator, value, onChange }: { spec?: FieldSpec; operator: Operator; value: unknown; onChange: (v: unknown) => void }) {
  const multi = operator === "in" || operator === "not_in";
  const options = spec?.options;
  if (options && !multi) {
    return (
      <NativeSelect aria-label="Value" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    );
  }
  if (options && multi) {
    const selected = Array.isArray(value) ? (value as string[]) : String(value ?? "").split(",").filter(Boolean);
    return (
      <div className="flex min-w-0 flex-1 flex-wrap gap-1 rounded-lg border px-2 py-1">
        {options.map((o) => {
          const on = selected.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((s) => s !== o.value) : [...selected, o.value])}
              className={`rounded px-1.5 py-0.5 text-xs ${on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    );
  }
  const type = spec?.type;
  const inputType = operator === "within_last_days" || operator === "older_than_days" || type === "number" ? "number" : operator === "before" || operator === "after" ? "date" : "text";
  return (
    <Input
      aria-label="Value"
      type={inputType}
      value={Array.isArray(value) ? value.join(", ") : String(value ?? "")}
      placeholder={multi ? "comma, separated, values" : operator.includes("days") ? "days" : "value"}
      onChange={(e) => onChange(inputType === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value)}
    />
  );
}

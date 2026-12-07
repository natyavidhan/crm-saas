"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { FieldErrorText } from "@/components/shared/form-message";

export interface CustomFieldDef {
  id: string;
  key: string;
  label: string;
  type: string;
  options: string[];
  required: boolean;
}

/** Inputs named `cf.<key>`; collect with `collectCustomFields(formData)`. */
export function CustomFieldInputs({
  defs,
  values,
  errors,
}: {
  defs: CustomFieldDef[];
  values?: Record<string, unknown>;
  errors?: Record<string, string[]>;
}) {
  if (!defs.length) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {defs.map((d) => {
        const id = `cf-${d.key}`;
        const name = `cf.${d.key}`;
        const v = values?.[d.key];
        const err = errors?.[`customFields.${d.key}`];
        const label = (
          <Label htmlFor={id}>
            {d.label}
            {d.required ? <span className="text-destructive">*</span> : null}
          </Label>
        );
        let input: React.ReactNode;
        switch (d.type) {
          case "TEXTAREA":
            input = <Textarea id={id} name={name} defaultValue={String(v ?? "")} rows={3} required={d.required} />;
            break;
          case "NUMBER":
            input = <Input id={id} name={name} type="number" step="any" defaultValue={v === undefined || v === null ? "" : String(v)} required={d.required} />;
            break;
          case "DATE":
            input = <Input id={id} name={name} type="date" defaultValue={String(v ?? "")} required={d.required} />;
            break;
          case "BOOLEAN":
            return (
              <div key={d.key} className="flex items-center gap-2 pt-5">
                <Checkbox id={id} name={name} defaultChecked={v === true} value="true" />
                {label}
              </div>
            );
          case "SELECT":
            input = (
              <NativeSelect id={id} name={name} defaultValue={String(v ?? "")} required={d.required}>
                <option value="">—</option>
                {d.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </NativeSelect>
            );
            break;
          case "MULTISELECT":
            return (
              <fieldset key={d.key} className="grid gap-1.5 sm:col-span-2">
                <legend className="mb-1 text-sm font-medium">{d.label}</legend>
                <div className="flex flex-wrap gap-3">
                  {d.options.map((o) => (
                    <label key={o} className="flex items-center gap-1.5 text-sm">
                      <Checkbox name={name} value={o} defaultChecked={Array.isArray(v) && v.includes(o)} />
                      {o}
                    </label>
                  ))}
                </div>
                <FieldErrorText errors={err} />
              </fieldset>
            );
          default:
            input = (
              <Input
                id={id}
                name={name}
                type={d.type === "EMAIL" ? "email" : d.type === "URL" ? "url" : d.type === "PHONE" ? "tel" : "text"}
                defaultValue={String(v ?? "")}
                required={d.required}
              />
            );
        }
        return (
          <div key={d.key} className="grid gap-1.5">
            {label}
            {input}
            <FieldErrorText errors={err} />
          </div>
        );
      })}
    </div>
  );
}

export function collectCustomFields(fd: FormData, defs: CustomFieldDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const d of defs) {
    const name = `cf.${d.key}`;
    if (d.type === "MULTISELECT") out[d.key] = fd.getAll(name).map(String);
    else if (d.type === "BOOLEAN") out[d.key] = fd.get(name) === "true" || fd.get(name) === "on";
    else out[d.key] = fd.get(name) ?? "";
  }
  return out;
}

export function CustomFieldValue({ def, value }: { def: CustomFieldDef; value: unknown }) {
  if (value === undefined || value === null || value === "") return null;
  if (def.type === "BOOLEAN") return <>{value ? "Yes" : "No"}</>;
  if (Array.isArray(value)) return <>{value.join(", ")}</>;
  if (def.type === "URL")
    return (
      <a href={String(value)} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        {String(value)}
      </a>
    );
  return <>{String(value)}</>;
}

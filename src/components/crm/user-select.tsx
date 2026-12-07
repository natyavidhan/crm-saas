"use client";

import { NativeSelect } from "@/components/ui/native-select";

export interface UserOption {
  id: string;
  name: string;
}

export function UserSelect({
  users,
  name,
  defaultValue,
  value,
  onChange,
  includeAuto,
  includeUnassigned = true,
  id,
  disabled,
  className,
}: {
  users: UserOption[];
  name?: string;
  defaultValue?: string;
  value?: string;
  onChange?: (v: string) => void;
  includeAuto?: boolean;
  includeUnassigned?: boolean;
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <NativeSelect
      id={id}
      name={name}
      defaultValue={value === undefined ? defaultValue : undefined}
      value={value}
      onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      disabled={disabled}
      className={className}
    >
      {includeAuto ? <option value="auto">Auto-assign (distribution rules)</option> : null}
      {includeUnassigned ? <option value="">Unassigned</option> : null}
      {users.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name}
        </option>
      ))}
    </NativeSelect>
  );
}

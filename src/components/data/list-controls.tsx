"use client";

import { useEffect, useState } from "react";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { TableHead } from "@/components/ui/table";
import { useUrlParams } from "@/hooks/use-url-params";
import { cn } from "@/lib/utils";

export function SearchInput({ placeholder = "Search…", param = "q", className }: { placeholder?: string; param?: string; className?: string }) {
  const { get, set, pending } = useUrlParams();
  const [value, setValue] = useState(get(param));
  useEffect(() => {
    const current = get(param);
    if (value === current) return;
    const t = setTimeout(() => set({ [param]: value.trim() || null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <InputGroup className={cn("h-8 w-full sm:w-64", className)}>
      <InputGroupAddon>{pending ? <Spinner className="size-3.5" /> : <SearchIcon className="size-3.5" />}</InputGroupAddon>
      <InputGroupInput aria-label={placeholder} placeholder={placeholder} value={value} onChange={(e) => setValue(e.target.value)} />
      {value ? (
        <InputGroupAddon align="inline-end">
          <button type="button" aria-label="Clear search" onClick={() => setValue("")} className="text-muted-foreground hover:text-foreground">
            <XIcon className="size-3.5" />
          </button>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}

export function FilterSelect({
  param,
  label,
  options,
  allLabel,
  className,
}: {
  param: string;
  label: string;
  options: { value: string; label: string }[];
  allLabel?: string;
  className?: string;
}) {
  const { get, set } = useUrlParams();
  return (
    <NativeSelect aria-label={label} value={get(param)} onChange={(e) => set({ [param]: e.target.value || null })} className={cn("w-auto min-w-36", className)}>
      <option value="">{allLabel ?? `All ${label.toLowerCase()}`}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </NativeSelect>
  );
}

export function ClearFilters({ keys }: { keys: string[] }) {
  const { params, set } = useUrlParams();
  const active = keys.some((k) => params.get(k));
  if (!active) return null;
  return (
    <Button variant="ghost" size="sm" onClick={() => set(Object.fromEntries(keys.map((k) => [k, null])))}>
      <XIcon />
      Clear filters
    </Button>
  );
}

export function SortableHead({ field, children, className, defaultDir = "desc" }: { field: string; children: React.ReactNode; className?: string; defaultDir?: "asc" | "desc" }) {
  const { get, set } = useUrlParams();
  const active = get("sort") === field;
  const dir = active ? get("dir") || defaultDir : null;
  const Icon = !active ? ArrowUpDownIcon : dir === "asc" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <TableHead className={className} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}
        onClick={() => set({ sort: field, dir: active ? (dir === "asc" ? "desc" : "asc") : defaultDir })}
      >
        {children}
        <Icon className="size-3 opacity-60" />
      </button>
    </TableHead>
  );
}

export function Pagination({ page, pageSize, total }: { page: number; pageSize: number; total: number }) {
  const { set } = useUrlParams();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-3 text-sm text-muted-foreground">
      <span className="tabular">
        {from.toLocaleString("en-IN")}–{to.toLocaleString("en-IN")} of {total.toLocaleString("en-IN")}
      </span>
      <div className="flex items-center gap-2">
        <NativeSelect aria-label="Rows per page" className="w-auto" value={String(pageSize)} onChange={(e) => set({ pageSize: e.target.value })}>
          {[25, 50, 100].map((n) => (
            <option key={n} value={n}>
              {n} / page
            </option>
          ))}
        </NativeSelect>
        <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page <= 1} onClick={() => set({ page: page - 1 }, { resetPage: false })}>
          <ChevronLeftIcon />
        </Button>
        <span className="tabular">
          {page} / {pages}
        </span>
        <Button variant="outline" size="icon-sm" aria-label="Next page" disabled={page >= pages} onClick={() => set({ page: page + 1 }, { resetPage: false })}>
          <ChevronRightIcon />
        </Button>
      </div>
    </div>
  );
}

export function BulkBar({ count, onClear, children }: { count: number; onClear: () => void; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <div role="region" aria-label="Bulk actions" className="sticky bottom-4 z-20 mx-auto flex w-fit flex-wrap items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg">
      <span className="font-medium tabular">{count} selected</span>
      <span className="h-4 w-px bg-border" />
      {children}
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

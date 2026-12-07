"use client";

import { useEffect, useState, useTransition } from "react";
import { CheckIcon, ChevronsUpDownIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Spinner } from "@/components/ui/spinner";
import { searchCompaniesAction, searchContactsAction } from "@/server/actions/contact.actions";

type Option = { id: string; label: string; hint?: string };

/** Async searchable picker for contacts or companies. Renders a hidden input named `name`. */
export function RecordPicker({
  kind,
  name,
  initial,
  placeholder,
  onChange,
}: {
  kind: "contact" | "company";
  name: string;
  initial?: Option | null;
  placeholder?: string;
  onChange?: (option: Option | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<Option | null>(initial ?? null);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      start(async () => {
        if (kind === "company") {
          const res = await searchCompaniesAction(query);
          setOptions(res.ok ? res.data.map((c) => ({ id: c.id, label: c.name })) : []);
        } else {
          const res = await searchContactsAction(query);
          setOptions(res.ok ? res.data.map((c) => ({ id: c.id, label: [c.firstName, c.lastName].filter(Boolean).join(" "), hint: c.email ?? undefined })) : []);
        }
      });
    }, 200);
    return () => clearTimeout(t);
  }, [query, open, kind]);

  function select(o: Option | null) {
    setValue(o);
    onChange?.(o);
    setOpen(false);
  }

  return (
    <div className="flex gap-1">
      <input type="hidden" name={name} value={value?.id ?? ""} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" className="min-w-0 flex-1 justify-between font-normal" role="combobox" aria-expanded={open}>
            <span className={value ? "truncate" : "truncate text-muted-foreground"}>{value?.label ?? placeholder ?? `Select ${kind}`}</span>
            <ChevronsUpDownIcon className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput placeholder={`Search ${kind === "company" ? "companies" : "contacts"}…`} value={query} onValueChange={setQuery} />
            <CommandList>
              <CommandEmpty>{loading ? <Spinner className="mx-auto" /> : "No matches."}</CommandEmpty>
              <CommandGroup>
                {options.map((o) => (
                  <CommandItem key={o.id} value={o.id} onSelect={() => select(o)}>
                    <span className="flex-1 truncate">{o.label}</span>
                    {o.hint ? <span className="truncate text-xs text-muted-foreground">{o.hint}</span> : null}
                    {value?.id === o.id ? <CheckIcon className="size-4" /> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value ? (
        <Button type="button" variant="ghost" size="icon" aria-label={`Clear ${kind}`} onClick={() => select(null)}>
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}

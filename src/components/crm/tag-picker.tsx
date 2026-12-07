"use client";

import { useState } from "react";
import { CheckIcon, PlusIcon, TagIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { upsertTaxonomyAction } from "@/server/actions/config.actions";
import { TagChips } from "@/components/crm/badges";

export interface TagOption {
  id: string;
  name: string;
  color: string;
}

/** Multi-select tag picker with inline tag creation. Controlled via `value` / `onChange`. */
export function TagPicker({
  tags: initial,
  value,
  onChange,
  disabled,
}: {
  tags: TagOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const [tags, setTags] = useState(initial);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = tags.filter((t) => value.includes(t.id));
  const exact = tags.some((t) => t.name.toLowerCase() === query.trim().toLowerCase());

  async function create() {
    const name = query.trim();
    if (!name) return;
    const res = await upsertTaxonomyAction("tag", null, { name, color: "#6366f1" });
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    const tag = { id: res.data.id, name: res.data.name, color: "#6366f1" };
    setTags((t) => [...t, tag]);
    onChange([...value, tag.id]);
    setQuery("");
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled} className="h-auto min-h-8 justify-start py-1 font-normal">
          <TagIcon className="text-muted-foreground" />
          {selected.length ? <TagChips tags={selected} max={6} /> : <span className="text-muted-foreground">Add tags</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search or create…" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>No tags found.</CommandEmpty>
            <CommandGroup>
              {tags.map((t) => {
                const on = value.includes(t.id);
                return (
                  <CommandItem key={t.id} value={t.name} onSelect={() => onChange(on ? value.filter((v) => v !== t.id) : [...value, t.id])}>
                    <span className="size-2 rounded-full" style={{ backgroundColor: t.color }} />
                    <span className="flex-1">{t.name}</span>
                    {on ? <CheckIcon className="size-4" /> : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
            {query.trim() && !exact ? (
              <CommandGroup>
                <CommandItem value={`create ${query}`} onSelect={create}>
                  <PlusIcon />
                  Create “{query.trim()}”
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

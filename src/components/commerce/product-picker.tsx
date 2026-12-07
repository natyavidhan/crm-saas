"use client";

import { useEffect, useState, useTransition } from "react";
import { PackageSearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Spinner } from "@/components/ui/spinner";
import { searchProductsAction } from "@/server/actions/product.actions";
import { formatMoney } from "@/lib/format";

export interface PickedProduct {
  id: string;
  name: string;
  sku: string;
  description: string | null;
  unitPrice: string;
  unit: string;
  hsnSac: string | null;
  taxRateId: string | null;
}

/** Searchable catalogue picker for a line item (active products only). */
export function ProductPicker({ onPick, label = "Pick from catalogue", lineNumber }: { onPick: (p: PickedProduct) => void; label?: string; lineNumber: number }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<PickedProduct[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      start(async () => {
        const res = await searchProductsAction(query);
        if (res.ok) {
          setOptions(res.data);
          setError(null);
        } else {
          setOptions([]);
          setError(res.error);
        }
      });
    }, 200);
    return () => clearTimeout(t);
  }, [query, open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="xs" className="h-6 px-1.5 text-xs text-muted-foreground" aria-label={`${label} for line ${lineNumber}`}>
          <PackageSearchIcon />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search name, SKU or HSN…" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>{loading ? <Spinner className="mx-auto" /> : (error ?? "No active products match.")}</CommandEmpty>
            <CommandGroup>
              {options.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.id}
                  onSelect={() => {
                    onPick(p);
                    setOpen(false);
                  }}
                  className="flex-col items-start gap-0.5"
                >
                  <span className="flex w-full items-baseline justify-between gap-2">
                    <span className="truncate font-medium">{p.name}</span>
                    <span className="shrink-0 text-xs tabular">{formatMoney(p.unitPrice, "INR", { decimals: 2 })}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {p.sku}
                    {p.hsnSac ? ` · HSN/SAC ${p.hsnSac}` : ""} · per {p.unit}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteTaxonomyAction, upsertTaxonomyAction } from "@/server/actions/config.actions";

interface Item {
  id: string;
  name: string;
  color?: string;
  usage: number;
}

export function TaxonomyList({ kind, title, description, items, withColor }: { kind: string; title: string; description: string; items: Item[]; withColor?: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", color: "#6366f1" });
  const [newItem, setNewItem] = useState({ name: "", color: "#6366f1" });
  const { pending, run } = useServerAction();
  const save = (id: string | null, value: { name: string; color: string }, done: () => void) =>
    run(() => upsertTaxonomyAction(kind, id, withColor ? value : { name: value.name }), {
      success: "Saved.",
      onSuccess: () => {
        done();
        router.refresh();
      },
    });

  return (
    <SectionCard title={title} description={description}>
      <ul className="mb-3 divide-y rounded-lg border empty:hidden">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-2 px-3 py-1.5">
            {editing === item.id ? (
              <>
                {withColor ? <input type="color" aria-label="Colour" value={draft.color} onChange={(e) => setDraft((d) => ({ ...d, color: e.target.value }))} className="size-7 rounded" /> : null}
                <Input value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} className="h-7" autoFocus aria-label="Name" />
                <Button size="icon-sm" variant="ghost" aria-label="Save" disabled={pending} onClick={() => save(item.id, draft, () => setEditing(null))}>
                  <CheckIcon />
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label="Cancel" onClick={() => setEditing(null)}>
                  <XIcon />
                </Button>
              </>
            ) : (
              <>
                {withColor ? <span className="size-3 rounded-full" style={{ backgroundColor: item.color }} /> : null}
                <span className="flex-1 text-sm">{item.name}</span>
                <span className="text-xs text-muted-foreground tabular">{item.usage} in use</span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Rename ${item.name}`}
                  onClick={() => {
                    setEditing(item.id);
                    setDraft({ name: item.name, color: item.color ?? "#6366f1" });
                  }}
                >
                  <PencilIcon />
                </Button>
                <ConfirmButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Delete ${item.name}`}
                  title={`Delete “${item.name}”?`}
                  description={item.usage ? `It is used by ${item.usage} record(s); they will simply lose this value.` : undefined}
                  confirmLabel="Delete"
                  destructive
                  onConfirm={() => run(() => deleteTaxonomyAction(kind, item.id), { onSuccess: () => router.refresh() })}
                >
                  <TrashIcon />
                </ConfirmButton>
              </>
            )}
          </li>
        ))}
      </ul>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (newItem.name.trim()) save(null, newItem, () => setNewItem({ name: "", color: "#6366f1" }));
        }}
      >
        {withColor ? <input type="color" aria-label="Colour" value={newItem.color} onChange={(e) => setNewItem((d) => ({ ...d, color: e.target.value }))} className="size-8 rounded" /> : null}
        <Input placeholder={`Add ${title.toLowerCase().replace(/s$/, "")}…`} value={newItem.name} onChange={(e) => setNewItem((d) => ({ ...d, name: e.target.value }))} aria-label={`New ${title}`} />
        <Button type="submit" variant="outline" disabled={pending || !newItem.name.trim()}>
          <PlusIcon />
          Add
        </Button>
      </form>
    </SectionCard>
  );
}

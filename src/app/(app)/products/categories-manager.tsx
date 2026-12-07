"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SectionCard } from "@/components/shared/section-card";
import { ConfirmButton } from "@/components/shared/confirm-button";
import { FieldErrorText } from "@/components/shared/form-message";
import { useServerAction } from "@/hooks/use-server-action";
import { deleteCategoryAction, saveCategoryAction } from "@/server/actions/product.actions";

interface Category {
  id: string;
  name: string;
  description: string | null;
  products: number;
}

export function CategoriesManager({ categories }: { categories: Category[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", description: "" });
  const [fresh, setFresh] = useState({ name: "", description: "" });
  const { pending, run, fieldErrors } = useServerAction();

  const save = (id: string | null, value: { name: string; description: string }, done: () => void) =>
    run(() => saveCategoryAction(id, { name: value.name, description: value.description || null }), {
      onSuccess: () => {
        done();
        router.refresh();
      },
    });

  return (
    <SectionCard title="Categories" description="Group products for filtering. Deleting a category leaves its products uncategorised.">
      {categories.length ? (
        <ul className="mb-4 divide-y rounded-lg border">
          {categories.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              {editing === c.id ? (
                <>
                  <Input aria-label="Category name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} className="h-8 w-48" autoFocus />
                  <Input aria-label="Description" value={draft.description} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} className="h-8 min-w-40 flex-1" placeholder="Description (optional)" />
                  <Button size="icon-sm" variant="ghost" aria-label="Save category" disabled={pending} onClick={() => save(c.id, draft, () => setEditing(null))}>
                    <CheckIcon />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label="Cancel editing" onClick={() => setEditing(null)}>
                    <XIcon />
                  </Button>
                </>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{c.name}</p>
                    {c.description ? <p className="truncate text-xs text-muted-foreground">{c.description}</p> : null}
                  </div>
                  <span className="text-xs text-muted-foreground tabular">
                    {c.products} product{c.products === 1 ? "" : "s"}
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Edit ${c.name}`}
                    onClick={() => {
                      setEditing(c.id);
                      setDraft({ name: c.name, description: c.description ?? "" });
                    }}
                  >
                    <PencilIcon />
                  </Button>
                  <ConfirmButton
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Delete ${c.name}`}
                    title={`Delete “${c.name}”?`}
                    description={c.products ? `${c.products} product(s) will become uncategorised.` : "This category is not used by any product."}
                    confirmLabel="Delete"
                    destructive
                    onConfirm={() => run(() => deleteCategoryAction(c.id), { onSuccess: () => router.refresh() })}
                  >
                    <TrashIcon />
                  </ConfirmButton>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-muted-foreground">No categories yet.</p>
      )}
      <form
        className="flex flex-wrap items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (fresh.name.trim()) save(null, fresh, () => setFresh({ name: "", description: "" }));
        }}
      >
        <div className="grid gap-1">
          <Input aria-label="New category name" placeholder="New category…" value={fresh.name} onChange={(e) => setFresh((d) => ({ ...d, name: e.target.value }))} className="w-48" />
          <FieldErrorText errors={editing ? undefined : fieldErrors.name} />
        </div>
        <Input aria-label="New category description" placeholder="Description (optional)" value={fresh.description} onChange={(e) => setFresh((d) => ({ ...d, description: e.target.value }))} className="min-w-40 flex-1" />
        <Button type="submit" variant="outline" disabled={pending || !fresh.name.trim()}>
          <PlusIcon />
          Add category
        </Button>
      </form>
    </SectionCard>
  );
}

"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { deleteTemplate, saveTemplate, setTemplateArchived, syncWhatsAppTemplates } from "@/server/services/template.service";

const refresh = () => revalidatePath("/settings/templates");

export async function saveTemplateAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const t = await saveTemplate(ctx, id ? String(id) : null, input);
    refresh();
    return { id: t.id };
  }, "Template saved.");
}

export async function setTemplateArchivedAction(id: string, archived: boolean) {
  return withCtx(async (ctx) => {
    await setTemplateArchived(ctx, String(id), Boolean(archived));
    refresh();
    return null;
  }, archived ? "Template archived." : "Template restored.");
}

export async function deleteTemplateAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteTemplate(ctx, String(id));
    refresh();
    return null;
  }, "Template deleted.");
}

export async function syncWhatsAppTemplatesAction() {
  return withCtx(async (ctx) => {
    const res = await syncWhatsAppTemplates(ctx);
    refresh();
    return res;
  });
}

"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { createForm, deleteForm, duplicateForm, saveFormFields, saveFormSettings, setFormStatus } from "@/server/services/form.service";

const refresh = (id?: string) => {
  revalidatePath("/forms");
  if (id) revalidatePath(`/forms/${id}`);
};

export async function createFormAction(input: unknown) {
  return withCtx(async (ctx) => {
    const form = await createForm(ctx, input);
    refresh();
    return { id: form.id };
  }, "Form created.");
}

export async function saveFormFieldsAction(id: string, fields: unknown) {
  return withCtx(async (ctx) => {
    const res = await saveFormFields(ctx, String(id), fields);
    refresh(String(id));
    return { fields: res.fields };
  }, "Form fields saved.");
}

export async function saveFormSettingsAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await saveFormSettings(ctx, String(id), input);
    refresh(String(id));
    return null;
  }, "Form settings saved.");
}

export async function setFormStatusAction(id: string, status: "ACTIVE" | "INACTIVE") {
  return withCtx(async (ctx) => {
    const form = await setFormStatus(ctx, String(id), status === "ACTIVE" ? "ACTIVE" : "INACTIVE");
    refresh(String(id));
    return { status: form.status };
  }, status === "ACTIVE" ? "Form activated." : "Form deactivated.");
}

export async function duplicateFormAction(id: string) {
  return withCtx(async (ctx) => {
    const copy = await duplicateForm(ctx, String(id));
    refresh();
    return { id: copy.id };
  }, "Form duplicated as an inactive copy.");
}

export async function deleteFormAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteForm(ctx, String(id));
    refresh();
    return null;
  }, "Form deleted.");
}

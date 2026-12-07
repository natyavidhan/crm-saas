"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { deletePipeline, deleteTaxonomy, saveLeadStages, savePipeline, upsertTaxonomy } from "@/server/services/config.service";
import { createCustomField, deleteCustomField, reorderCustomFields, updateCustomField } from "@/server/services/custom-field.service";
import { deleteAssignmentRule, reorderAssignmentRules, saveAssignmentRule } from "@/server/services/assignment.service";

type Kind = "tag" | "leadSource" | "lostReason";
const kinds: Kind[] = ["tag", "leadSource", "lostReason"];
const asKind = (k: string): Kind => (kinds.includes(k as Kind) ? (k as Kind) : "tag");

export async function saveLeadStagesAction(input: unknown) {
  return withCtx(async (ctx) => {
    await saveLeadStages(ctx, input);
    revalidatePath("/settings/lead-stages");
    revalidatePath("/leads");
    return null;
  }, "Lead stages saved.");
}

export async function savePipelineAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const p = await savePipeline(ctx, id ? String(id) : null, input);
    revalidatePath("/settings/pipelines");
    revalidatePath("/deals");
    return { id: p.id };
  }, "Pipeline saved.");
}

export async function deletePipelineAction(id: string) {
  return withCtx(async (ctx) => {
    await deletePipeline(ctx, String(id));
    revalidatePath("/settings/pipelines");
    revalidatePath("/deals");
    return null;
  }, "Pipeline deleted.");
}

export async function upsertTaxonomyAction(kind: string, id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const row = await upsertTaxonomy(ctx, asKind(kind), id ? String(id) : null, input);
    revalidatePath("/settings/tags");
    return { id: row.id, name: row.name };
  });
}

export async function deleteTaxonomyAction(kind: string, id: string) {
  return withCtx(async (ctx) => {
    await deleteTaxonomy(ctx, asKind(kind), String(id));
    revalidatePath("/settings/tags");
    return null;
  }, "Deleted.");
}

export async function createCustomFieldAction(input: unknown) {
  return withCtx(async (ctx) => {
    await createCustomField(ctx, input);
    revalidatePath("/settings/fields");
    return null;
  }, "Field created.");
}

export async function updateCustomFieldAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateCustomField(ctx, String(id), input);
    revalidatePath("/settings/fields");
    return null;
  }, "Field updated.");
}

export async function deleteCustomFieldAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteCustomField(ctx, String(id));
    revalidatePath("/settings/fields");
    return null;
  }, "Field deleted. Existing values are no longer shown.");
}

export async function reorderCustomFieldsAction(entity: "LEAD" | "CONTACT" | "COMPANY" | "DEAL", ids: string[]) {
  return withCtx(async (ctx) => {
    await reorderCustomFields(ctx, entity, ids.map(String));
    revalidatePath("/settings/fields");
    return null;
  });
}

export async function saveAssignmentRuleAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const r = await saveAssignmentRule(ctx, id ? String(id) : null, input);
    revalidatePath("/settings/distribution");
    return { id: r.id };
  }, "Rule saved.");
}

export async function deleteAssignmentRuleAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteAssignmentRule(ctx, String(id));
    revalidatePath("/settings/distribution");
    return null;
  }, "Rule deleted.");
}

export async function reorderAssignmentRulesAction(ids: string[]) {
  return withCtx(async (ctx) => {
    await reorderAssignmentRules(ctx, ids.map(String));
    revalidatePath("/settings/distribution");
    return null;
  });
}

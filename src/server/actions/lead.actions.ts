"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  assignLead,
  bulkLeadAction as bulkLead,
  changeLeadStage,
  convertLead,
  createLead,
  deleteLead,
  dismissDuplicate,
  importLeads,
  mergeLeads,
  setLeadTags,
  updateLead,
} from "@/server/services/lead.service";

const refresh = (id?: string) => {
  revalidatePath("/leads");
  if (id) revalidatePath(`/leads/${id}`);
};

export async function createLeadAction(input: unknown) {
  return withCtx(async (ctx) => {
    const res = await createLead(ctx, input, { origin: "manual" });
    refresh();
    return {
      id: res.lead.id,
      assignedTo: res.assignedTo,
      duplicates: res.duplicates.leads.length + res.duplicates.contacts.length,
    };
  });
}

export async function updateLeadAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateLead(ctx, String(id), input);
    refresh(id);
    return null;
  }, "Lead updated.");
}

export async function changeLeadStageAction(id: string, stageId: string) {
  return withCtx(async (ctx) => {
    await changeLeadStage(ctx, String(id), String(stageId));
    refresh(id);
    return null;
  }, "Stage updated.");
}

export async function assignLeadAction(id: string, ownerId: string | null) {
  return withCtx(async (ctx) => {
    const res = await assignLead(ctx, String(id), ownerId === "auto" ? "auto" : ownerId ? String(ownerId) : null);
    refresh(id);
    return res;
  });
}

export async function setLeadTagsAction(id: string, tagIds: string[]) {
  return withCtx(async (ctx) => {
    await setLeadTags(ctx, String(id), Array.isArray(tagIds) ? tagIds.map(String) : []);
    refresh(id);
    return null;
  });
}

export async function bulkLeadAction(input: unknown) {
  return withCtx(async (ctx) => {
    const res = await bulkLead(ctx, input);
    refresh();
    return res;
  });
}

export async function deleteLeadAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteLead(ctx, String(id));
    refresh();
    return null;
  }, "Lead deleted.");
}

export async function convertLeadAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const res = await convertLead(ctx, String(id), input);
    refresh(id);
    revalidatePath("/contacts");
    revalidatePath("/deals");
    return res;
  }, "Lead converted.");
}

export async function mergeLeadsAction(primaryId: string, duplicateId: string) {
  return withCtx(async (ctx) => {
    await mergeLeads(ctx, String(primaryId), String(duplicateId));
    refresh(primaryId);
    return null;
  }, "Leads merged.");
}

export async function dismissDuplicateAction(id: string) {
  return withCtx(async (ctx) => {
    await dismissDuplicate(ctx, String(id));
    refresh(id);
    return null;
  }, "Marked as not a duplicate.");
}

export async function importLeadsAction(input: unknown) {
  return withCtx(async (ctx) => {
    const summary = await importLeads(ctx, input);
    refresh();
    return summary;
  });
}

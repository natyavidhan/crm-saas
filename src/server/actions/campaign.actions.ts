"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  addSuppression,
  cancelCampaign,
  deleteCampaign,
  duplicateCampaign,
  launchCampaignNow,
  pauseCampaign,
  removeSuppression,
  resumeCampaign,
  saveCampaignDraft,
  scheduleCampaign,
  unscheduleCampaign,
} from "@/server/services/campaign.service";
import { deleteSegment, previewSegment, saveSegment } from "@/server/services/segment.service";

const refresh = (id?: string) => {
  revalidatePath("/campaigns");
  if (id) revalidatePath(`/campaigns/${id}`);
};

// ───────────────────────────── Campaigns ─────────────────────────────

export async function saveCampaignDraftAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const c = await saveCampaignDraft(ctx, id ? String(id) : null, input);
    refresh(c.id);
    return { id: c.id };
  }, "Draft saved.");
}

export async function launchCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    const res = await launchCampaignNow(ctx, String(id));
    refresh(String(id));
    return { scheduledAt: res.scheduledAt.toISOString() };
  }, "Campaign launched – the worker is starting it now.");
}

export async function scheduleCampaignAction(id: string, scheduledAt: string) {
  return withCtx(async (ctx) => {
    const res = await scheduleCampaign(ctx, String(id), { scheduledAt: String(scheduledAt) });
    refresh(String(id));
    return { scheduledAt: res.scheduledAt.toISOString() };
  }, "Campaign scheduled.");
}

export async function unscheduleCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    await unscheduleCampaign(ctx, String(id));
    refresh(String(id));
    return null;
  }, "Schedule removed – the campaign is a draft again.");
}

export async function pauseCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    const res = await pauseCampaign(ctx, String(id));
    refresh(String(id));
    return res;
  }, "Campaign paused.");
}

export async function resumeCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    const res = await resumeCampaign(ctx, String(id));
    refresh(String(id));
    return { releasedMessages: res.releasedMessages, releaseAt: res.releaseAt.toISOString(), requeuedRecipients: res.requeuedRecipients };
  }, "Campaign resumed.");
}

export async function cancelCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    const res = await cancelCampaign(ctx, String(id));
    refresh(String(id));
    return res;
  }, "Campaign cancelled.");
}

export async function duplicateCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    const copy = await duplicateCampaign(ctx, String(id));
    refresh();
    return { id: copy.id };
  }, "Campaign duplicated as a draft.");
}

export async function deleteCampaignAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteCampaign(ctx, String(id));
    refresh();
    return null;
  }, "Draft deleted.");
}

// ───────────────────────────── Segments ─────────────────────────────

export async function saveSegmentAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const s = await saveSegment(ctx, id ? String(id) : null, input);
    revalidatePath("/campaigns/segments");
    revalidatePath("/campaigns");
    return { id: s.id };
  }, "Segment saved.");
}

export async function deleteSegmentAction(id: string) {
  return withCtx(async (ctx) => {
    const res = await deleteSegment(ctx, String(id));
    revalidatePath("/campaigns/segments");
    revalidatePath("/campaigns");
    return res;
  }, "Segment deleted.");
}

/** Read-only: live audience preview for the segment builder and the campaign editor. */
export async function previewSegmentAction(input: unknown) {
  return withCtx(async (ctx) => {
    const p = await previewSegment(ctx, input);
    return { total: p.total, channels: p.channels, sample: p.sample };
  });
}

// ───────────────────────────── Suppression list ─────────────────────────────

export async function addSuppressionAction(input: unknown) {
  return withCtx(async (ctx) => {
    const res = await addSuppression(ctx, input);
    revalidatePath("/campaigns/suppression");
    return { id: res.entry.id, effects: res.effects };
  });
}

export async function removeSuppressionAction(id: string, consentReobtained: boolean) {
  return withCtx(async (ctx) => {
    await removeSuppression(ctx, String(id), { consentReobtained: Boolean(consentReobtained) });
    revalidatePath("/campaigns/suppression");
    return null;
  }, "Removed from the suppression list.");
}

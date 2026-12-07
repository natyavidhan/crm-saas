"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import { createDeal, deleteDeal, markDealLost, markDealWon, moveDeal, reopenDeal, updateDeal } from "@/server/services/deal.service";

const refresh = (id?: string) => {
  revalidatePath("/deals");
  if (id) revalidatePath(`/deals/${id}`);
};

export async function createDealAction(input: unknown) {
  return withCtx(async (ctx) => {
    const d = await createDeal(ctx, input);
    refresh();
    return { id: d.id };
  }, "Deal created.");
}

export async function updateDealAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateDeal(ctx, String(id), input);
    refresh(id);
    return null;
  }, "Deal updated.");
}

export async function moveDealAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    const d = await moveDeal(ctx, String(id), input);
    refresh(id);
    return { status: d.status };
  });
}

export async function markDealWonAction(id: string) {
  return withCtx(async (ctx) => {
    await markDealWon(ctx, String(id));
    refresh(id);
    return null;
  }, "Deal marked as won.");
}

export async function markDealLostAction(id: string, lostReasonId: string, note?: string) {
  return withCtx(async (ctx) => {
    await markDealLost(ctx, String(id), String(lostReasonId), note ? String(note) : null);
    refresh(id);
    return null;
  }, "Deal marked as lost.");
}

export async function reopenDealAction(id: string) {
  return withCtx(async (ctx) => {
    await reopenDeal(ctx, String(id));
    refresh(id);
    return null;
  }, "Deal reopened.");
}

export async function deleteDealAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteDeal(ctx, String(id));
    refresh();
    return null;
  }, "Deal deleted.");
}
